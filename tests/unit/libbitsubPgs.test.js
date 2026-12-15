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
    fallback.onEvent({ type: 'worker-state', enabled: false, ready: false, fallback: true });
    runtime.clock.tick(600);
    assert.match(overlay.textContent, /worker=fallback/);
}
