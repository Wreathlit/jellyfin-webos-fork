const assert = require('assert');
const vm = require('vm');
const { loadInjectedRuntime } = require('../helpers/injectedRuntime');

// Reproduce the 12.4 player call site and libbitsub 1.11's event order.
// The real render loop starts only once loadSubtitles() has resolved, even
// though the parser publishes an index after each successful feed().
function player() {
    const runtime = loadInjectedRuntime({ featureOverrides: { playbackDiagnosticsEnabled: true } });
    runtime.events = [];
    runtime.context.console.debug = (label, event) => runtime.events.push(event.type);
    const script = runtime.createElement('script');
    script.src = 'https://server.example/web/htmlVideoPlayer-plugin.123.chunk.js';
    runtime.document.head.appendChild(script);
    const source = 'function renderPgs(e,o){o.onEvent=function(e){console.debug("[libbitsub] pgs",e)};'
        + 'return new e.PgsRenderer(o)};function renderVobSub(e,o){return new e.VobSubRenderer(o)}';
    runtime.state.xhrRequests[0].respond(200, source);
    const inline = runtime.document.head.children.find(node => node.tagName === 'script' && !node.src);
    vm.runInContext(inline ? inline.text : source, runtime.context);
    return runtime;
}

class Renderer {
    constructor(options) {
        this.format = 'pgs';
        this.streamingLoad = true;
        this.onEvent = options.onEvent;
        this.animationFrameId = null;
        this.disposed = false;
        this.starts = 0;
        this.timestamps = [];
    }
    startRenderLoop() {
        this.starts++;
        this.animationFrameId = 0; // zero is a valid rAF handle
    }
    findCurrentIndex(time) {
        return this.timestamps.findLastIndex(start => start <= time);
    }
    frame(time) {
        const index = this.findCurrentIndex(time);
        if (index !== this.lastRenderedIndex) {
            this.lastRenderedIndex = index;
            this.lastRenderedData = index < 0 ? null : { index };
        }
        return this.lastRenderedData;
    }
    applyPgsIndexState(timestamps, partial) {
        this.timestamps = timestamps;
        this.onEvent({ type: 'indexed', format: 'pgs', partial, metadata: { cueCount: timestamps.length } });
    }
    dispose() {
        this.disposed = true;
        this.animationFrameId = null;
    }
}

// Exercise just the 1.11 generator boundaries where a track can be discarded.
// The initial download and retry share a per-renderer signal, never VobSub's.
module.exports = async function checkInterruptedDownloads() {
    const runtime = player();
    runtime.window.AbortController = AbortController;
    const patches = runtime.window.__JellyfinWebOSPatchRuntime.get('subtitles.scriptPatches');
    const source = 'var methods=["loadPgsStreaming","beginPgs","appendPgs","finishPgs"];'
        + 'function load(url,get){return get(url,{preferRange:this.rangeRequests,onProgress:function(e){return r.emitLoadProgress("pgs",e,r.state.timestamps.length)}})}'
        + 'function retry(e,t,get){var v,r=false;switch(e.n){case 15:return e.p=15,v=e.v,r&&(this.state.useWorker=!1),this.emitWarning(f("RANGE_FALLBACK","retry",{format:"pgs"})),e.n=16,get(t,{preferRange:this.rangeRequests});case 16:return e.a(2)}}'
        + 'function idle(r,t){return new Promise((function(done){("undefined"!=typeof requestIdleCallback?function(e){return requestIdleCallback(e)}:function(e){return setTimeout(e,0)})((function(){var n=r.pgsParser.load(t);r.count=n,done()}))}))}'
        + 'function other(){return {preferRange:this.rangeRequests,onProgress:function(e){return r.emitLoadProgress("vobsub",e,r.state.timestamps.length)}}}';
    const patch = text => patches.patchSubtitleRendererScriptText(text, { url: '/libbitsub.abc.js' }).text;
    const output = patch(source);
    assert.strictEqual(patch(output), output);
    vm.runInContext(output, runtime.context);
    const calls = [];
    class Loader extends Renderer {
        onLoaded() { calls.push('loaded'); }
        onError() { calls.push('error'); }
        emitWarning() { calls.push('retry'); }
    }
    const open = () => runtime.context.renderPgs({ PgsRenderer: Loader }, {});
    const first = open();
    const next = open();
    const get = (_, options) => options.signal;
    const signal = runtime.context.load.call(first, 'a', get);
    const otherSignal = runtime.context.load.call(next, 'b', get);
    assert.ok(signal && !signal.aborted);
    assert.strictEqual(runtime.context.other.call(first).signal, undefined);
    runtime.context.f = () => 'retry';
    const retry = () => runtime.context.retry.call(first, { n: 15, a: () => 'done' }, 'a', get);
    assert.strictEqual(retry(), signal);
    let scheduled;
    runtime.context.requestIdleCallback = cb => { scheduled = cb; };
    const parser = { load: () => 12 };
    first.pgsParser = parser;
    const cancelled = runtime.context.idle(first, 'data');
    first.dispose();
    first.pgsParser = null;
    assert.ok(signal.aborted && !otherSignal.aborted);
    assert.strictEqual(retry(), 'done');
    scheduled();
    await cancelled;
    assert.strictEqual(first.count, undefined);
    first.onLoaded();
    first.onError();
    next.onLoaded();
    assert.deepStrictEqual(calls, ['retry', 'loaded']);
    next.pgsParser = parser;
    const completed = runtime.context.idle(next, 'data');
    scheduled();
    await completed;
    assert.strictEqual(next.count, 12);
};

{
    const runtime = player();
    const script = runtime.createElement('script');
    script.src = 'https://server.example/web/node_modules.libbitsub.123abc.chunk.js';
    runtime.document.head.appendChild(script);
    const xhr = runtime.state.xhrRequests[1];
    assert.ok(xhr, 'the 12.4 player needs the vendor download path inspected too');
    // A transpiled generator retains its last result in a module closure.
    // Keep that reference alive across disposal as it was on the TV.
    const source = 'var formats=["beginPgs","appendPgs","finishPgs","loadPgsStreaming"];'
        + 'function load(e){var a,s,o,u,c,r=true;if(a=e.v,s=a.data,o=a.strategy,u=a.rangeSupported,c=a.total,!r||!this.state.sessionId)return;'
        + 'return [s.byteLength,o,u,c]}'
        + 'function retry(e){var h,p;return h=e.v,p=h.data,e.n=17,this.loadPgsBuffer(p,!1)}'
        + 'function regular(e){var t,r,n,i,a;return t=e.v,r=t.data,n=t.strategy,i=t.rangeSupported,a=t.total,this.emitLoadProgress("pgs",{loaded:r.byteLength})}'
        + 'function vobsub(e){var t,r,n,i,a;return t=e.v,r=t.data,n=t.strategy,i=t.rangeSupported,a=t.total,this.emitLoadProgress("vobsub",{loaded:r.byteLength})}';
    xhr.respond(200, source);
    const inline = runtime.document.head.children.find(node => node.text && node.text.includes('function retry'));
    vm.runInContext(inline ? inline.text : source, runtime.context);
    const bytes = new Uint8Array([8, 9]);
    const result = () => ({ data: bytes, strategy: 'range-chunks', rangeSupported: true, total: 2 });
    const receiver = { state: { sessionId: 'new' }, loadPgsBuffer: p => p, emitLoadProgress: (_, p) => p.loaded };
    const last = result();
    assert.deepStrictEqual(Array.from(runtime.context.load.call(receiver, { v: last })), [2, 'range-chunks', true, 2]);
    assert.notStrictEqual(last.data, bytes, 'completed PGS download must not keep the full SUP buffer alive');
    const fallback = result();
    assert.strictEqual(runtime.context.retry.call(receiver, { v: fallback }), bytes);
    assert.notStrictEqual(fallback.data, bytes);
    const normal = result();
    assert.strictEqual(runtime.context.regular.call(receiver, { v: normal }), 2);
    assert.notStrictEqual(normal.data, bytes);
    const vob = result();
    assert.strictEqual(runtime.context.vobsub.call(receiver, { v: vob }), 2);
    assert.strictEqual(vob.data, bytes);
}

{
    const runtime = player();
    const script = runtime.createElement('script');
    script.src = 'https://server.example/web/node_modules.libbitsub.123abc.chunk.js';
    runtime.document.head.appendChild(script);
    const source = 'var methods=["loadPgsStreaming","appendPgs","finishPgs"];'
        + 'function resume(ctx,send){switch(ctx.n){case 2:return this.emitWorkerState(!0,!1,this.state.sessionId),'
        + 'ctx.n=3,send({type:"beginPgs",sessionId:this.state.sessionId});case 3:return ctx.a(2)}}'
        + 'function fallback(ctx,Parser){switch(ctx.n){case 0:return ctx.n=1,this.yieldToMain();'
        + 'case 1:this.pgsParser=new Parser();case 2:return ctx.a(2)}}';
    runtime.state.xhrRequests[1].respond(200, source);
    const inline = runtime.document.head.children.find(node => node.text && node.text.includes('function resume'));
    vm.runInContext(inline ? inline.text : source, runtime.context);
    const calls = [];
    const renderer = { state: { sessionId: null }, disposed: true, emitWorkerState() { calls.push('starting'); } };
    const resume = () => runtime.context.resume.call(renderer, { n: 2, a: op => calls.push(op) },
        msg => calls.push(msg.type, msg.sessionId));
    resume();
    assert.deepStrictEqual(calls, [2], 'finish the suspended loader if the track was closed during worker init');
    const fallback = () => runtime.context.fallback.call(renderer, { n: 1, a: op => calls.push(op) },
        class { constructor() { calls.push('main'); } });
    fallback();
    assert.deepStrictEqual(calls, [2, 2], 'worker init failure must not allocate a parser after disposal');
    renderer.disposed = false;
    renderer.state.sessionId = 'active';
    resume();
    fallback();
    assert.deepStrictEqual(calls, [2, 2, 'starting', 'beginPgs', 'active', 'main', 2]);
}

{
    const runtime = player();
    const pgs = runtime.context.renderPgs({ PgsRenderer: Renderer }, {});
    assert.ok(pgs instanceof Renderer);
    pgs.applyPgsIndexState([], true);
    assert.strictEqual(pgs.starts, 0, 'an empty index is not renderable');
    pgs.applyPgsIndexState([1, 3, 6], true);
    assert.strictEqual(pgs.starts, 1, 'start during download, before loadSubtitles resolves');
    assert.deepStrictEqual(runtime.events, ['indexed', 'indexed'], 'keep player callbacks intact');
    assert.strictEqual(pgs.frame(2).index, 0);
    pgs.lastRenderedIndex = -1; // libbitsub seeked handler leaves the previous pixels on screen
    assert.strictEqual(pgs.frame(60), null, 'seeking past the partial index must clear previous pixels');
    pgs.applyPgsIndexState([1, 3, 6, 63], true);
    assert.strictEqual(pgs.frame(60).index, 2, 'resume once the next timestamp covers the seek');
    pgs.onEvent({ type: 'cue-change', cue: { index: 1, compositionCount: 0 } });
    runtime.clock.tick(500);
    pgs.onEvent({ type: 'cue-change', cue: { index: 2, compositionCount: 1 } });
    runtime.clock.tick(600);
    const overlay = runtime.document.querySelector('.webos-playback-diagnostics-overlay');
    assert.match(overlay.textContent, /PGS backend=libbitsub .*first=500ms done=loading/);
    pgs.applyPgsIndexState([1, 3, 6, 63], false);
    pgs.startRenderLoop(); // upstream init() after the final chunk
    assert.strictEqual(pgs.starts, 1, 'later chunks and normal completion must share one render loop');
    assert.strictEqual(pgs.findCurrentIndex(64), 3, 'restore normal last-cue lookup after completion');
    runtime.clock.tick(600);
    assert.match(overlay.textContent, /first=500ms done=1100ms/);
}

{
    const runtime = player();
    const pgs = runtime.context.renderPgs({ PgsRenderer: Renderer }, {});
    pgs.applyPgsIndexState([1, 2], true);
    pgs.dispose();
    pgs.applyPgsIndexState([1, 2, 3], true);
    pgs.startRenderLoop();
    assert.strictEqual(pgs.animationFrameId, null, 'a late response must not restart a discarded track');

    const next = runtime.context.renderPgs({ PgsRenderer: Renderer }, {});
    next.applyPgsIndexState([4], false);
    next.startRenderLoop();
    assert.strictEqual(next.starts, 1, 'a non-progressive response must still start normally');
    assert.strictEqual(next.findCurrentIndex(4), 0);
    const vob = runtime.context.renderVobSub({ VobSubRenderer: Renderer }, {});
    assert.strictEqual(vob.startRenderLoop, Renderer.prototype.startRenderLoop);
}

{
    const runtime = player();
    class OtherRenderer extends Renderer {
        constructor(options) {
            super(options);
            this.applyPgsIndexState = undefined;
        }
    }
    const other = runtime.context.renderPgs({ PgsRenderer: OtherRenderer }, {});
    assert.strictEqual(other.startRenderLoop, OtherRenderer.prototype.startRenderLoop);
    assert.strictEqual(other.findCurrentIndex, OtherRenderer.prototype.findCurrentIndex);
}

{
    const runtime = player();
    const released = [];
    class WorkerRenderer extends Renderer {
        begin(id) {
            this.state = { useWorker: true, workerReady: false, sessionId: id };
            this.onEvent({ type: 'worker-state', enabled: true, ready: false, sessionId: id });
        }
        dispose() {
            // 1.11 creates the worker parser before the first feed but only
            // frees it in dispose() if workerReady has since become true.
            if (this.state.useWorker && this.state.workerReady) released.push(this.state.sessionId);
            this.state.sessionId = null;
            super.dispose();
        }
    }
    const open = () => runtime.context.renderPgs({ PgsRenderer: WorkerRenderer }, {});
    const first = open();
    first.begin('first');
    first.dispose();
    assert.deepStrictEqual(released, ['first'], 'switching before the first index must free the partial parser');
    const next = open();
    next.begin('next');
    next.applyPgsIndexState([1, 3], true);
    next.state.workerReady = true;
    next.onEvent({ type: 'worker-state', enabled: true, ready: true, sessionId: 'next' });
    next.onEvent({ type: 'cue-change', cue: { index: 0, compositionCount: 0 } });
    runtime.clock.tick(150);
    // libbitsub deduplicates cue-change for the completed frame of the same cue.
    next.currentCueMetadata = { index: 0, compositionCount: 1 };
    next.onEvent({ type: 'stats' });
    runtime.clock.tick(600);
    const overlay = runtime.document.querySelector('.webos-playback-diagnostics-overlay');
    assert.match(overlay.textContent, /first=150ms done=loading worker=ready/);
    next.dispose();
    assert.deepStrictEqual(released, ['first', 'next']);

    const fallback = open();
    fallback.begin('interrupted');
    fallback.state.useWorker = false; // libbitsub switches before the full-buffer retry
    fallback.onEvent({ type: 'worker-state', enabled: false, ready: false, fallback: true });
    runtime.clock.tick(600);
    assert.match(overlay.textContent, /worker=fallback/);
    fallback.dispose();
    fallback.dispose();
    assert.deepStrictEqual(released, ['first', 'next', 'interrupted'],
        'a failed stream still owns a worker parser until disposal, even after switching to main-thread loading');

    const unavailable = open();
    unavailable.state = { useWorker: false, workerReady: false, sessionId: 'no-worker' };
    unavailable.onEvent({ type: 'worker-state', enabled: false, fallback: true, sessionId: 'no-worker' });
    unavailable.dispose();
    assert.deepStrictEqual(released, ['first', 'next', 'interrupted'], 'never release an unstarted session');
}

{
    const runtime = player();
    const calls = [];
    class DeferredRenderer extends Renderer {
        createCanvas() { calls.push('canvas'); }
        loadSubtitles() { calls.push('download'); }
        loadPgsBuffer() { calls.push('retry'); }
        renderAtIndex() { calls.push('prefetch'); }
    }
    const open = () => runtime.context.renderPgs({ PgsRenderer: DeferredRenderer }, {});
    const early = open();
    early.dispose();
    // init() resumes after initWasm() and again after a timer. libbitsub
    // normally calls both steps even when the viewer already left the track.
    early.createCanvas();
    early.loadSubtitles();
    assert.deepStrictEqual(calls, [], 'discarded tracks must not remount a canvas or start downloading');

    const active = open();
    active.createCanvas();
    active.loadSubtitles();
    active.renderAtIndex(0);
    active.dispose();
    active.loadPgsBuffer(new Uint8Array([1]), false);
    active.renderAtIndex(1);
    assert.deepStrictEqual(calls, ['canvas', 'download', 'prefetch'],
        'a late retry or prefetch must not restart parsing on the discarded track');
}
