const assert = require('assert');
const vm = require('vm');
const { loadInjectedRuntime } = require('../helpers/injectedRuntime');

// Reproduce the 12.4 player call site and libbitsub 1.11's event order.
// The real render loop starts only once loadSubtitles() has resolved, even
// though the parser publishes an index after each successful feed().
function player(extraSource = '') {
    const runtime = loadInjectedRuntime({ featureOverrides: { playbackDiagnosticsEnabled: true } });
    runtime.events = [];
    runtime.context.console.debug = (label, event) => runtime.events.push(event.type);
    const script = runtime.createElement('script');
    script.src = 'https://server.example/web/htmlVideoPlayer-plugin.123.chunk.js';
    runtime.document.head.appendChild(script);
    const source = 'function renderPgs(e,o){o.onEvent=function(e){console.debug("[libbitsub] pgs",e)};'
        + 'return new e.PgsRenderer(o)};function renderVobSub(e,o){return new e.VobSubRenderer(o)}' + extraSource;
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

// A continuous title switch can skip idle. The old renderer may already
// have been replaced when the new media session is announced.
for (const earlyRenderer of [false, true]) {
    const runtime = player();
    const { nativeShell, context, clock, document, window } = runtime;
    nativeShell.updateMediaSession({ itemId: 'movie', mediaSourceId: 'a' });
    const info = new window.XMLHttpRequest();
    info.open('GET', 'https://server.example/Items/movie/PlaybackInfo?MediaSourceId=a');
    info.send();
    info.respond(200, JSON.stringify({ MediaSources: [{ Id: 'a', MediaStreams: [
        { Type: 'Video', Codec: 'hevc' }, { Type: 'Subtitle', Codec: 'pgs', DeliveryMethod: 'External' }
    ] }] }));
    const first = context.renderPgs({ PgsRenderer: Renderer }, {});
    first.applyPgsIndexState([1, 2, 3], false);
    first.dispose();
    clock.tick(600);
    const overlay = document.querySelector('.webos-playback-diagnostics-overlay');
    assert.match(overlay.textContent, /indexed=3/);
    assert.match(overlay.textContent, /pgs=External/);
    if (earlyRenderer) {
        const next = context.renderPgs({ PgsRenderer: Renderer }, {});
        next.applyPgsIndexState([5, 7], false);
    }
    nativeShell.updateMediaSession({ itemId: 'movie2', mediaSourceId: 'b' });
    clock.tick(600);
    assert.doesNotMatch(overlay.textContent, /indexed=3|pgs=External|vid=hevc|why=direct/);
    if (earlyRenderer) assert.match(overlay.textContent, /indexed=2/);
}

{
    const runtime = player();
    const { nativeShell, context, clock, document } = runtime;
    nativeShell.updateMediaSession({ itemId: 'movie', mediaSourceId: 'a' });
    class TrackRenderer extends Renderer {
        constructor(options) {
            super(options);
            this.subUrl = 'https://server.example/Videos/movie/a/Subtitles/3/Stream.sup?ApiKey=omit-this-marker';
        }
    }
    const late = context.renderPgs({ PgsRenderer: TrackRenderer }, {});
    late.applyPgsIndexState([1, 3], false);
    nativeShell.updateMediaSession({ itemId: 'movie', mediaSourceId: 'b' });
    late.dispose();
    clock.tick(600);
    const overlay = document.querySelector('.webos-playback-diagnostics-overlay');
    assert.doesNotMatch(overlay.textContent, /indexed=2|omit-this-marker/,
        'a late disposal cannot carry the last version’s index across a version switch');
}

// A single player chunk can provide the renderer and the native HLS path.
// Exercise the inserted code so one patch cannot overwrite the other.
{
    const runtime = player('var opts={renderAhead:90},p={key:"setCurrentSrc",value:function(t,n){'
        + 'var i=n.url,c=this;if(n.playerStartPositionTicks)i+="#t="+n.playerStartPositionTicks/1e7;'
        + 'if(n.useHlsJs)return this.setSrcWithHlsJs(t,n,i);'
        + 'return (0,S.n8)(t,i,n).then((function(){return G(Ae,c,i),(0,S.Oy)(t,c.onError)}))}};');
    assert.strictEqual(runtime.state.xhrRequests.length, 1, 'inspect the player once');
    assert.strictEqual(runtime.document.head.children.filter(node => node.tagName === 'script').length, 1);
    const pgs = runtime.context.renderPgs({ PgsRenderer: Renderer }, {});
    pgs.applyPgsIndexState([1, 3], true);
    assert.strictEqual(pgs.starts, 1);
    assert.strictEqual(runtime.context.opts.renderAhead, 0);
    runtime.window.WebOSPlayHdrHls = (video, url) => 'selected ' + url;
    assert.strictEqual(runtime.context.p.value({}, { url: 'master.m3u8' }), 'selected master.m3u8');
}

// Keep the generator boundaries in one chunk, as they ship in 1.11. Each
// function remains separately callable so the tests can suspend at a precise
// point without a real decoder, network request or frame loop.
const loaderSource = 'var methods=["loadPgsStreaming","beginPgs","appendPgs","finishPgs"];'
    + 'function requestPgs(url,get){return get(url,{preferRange:this.rangeRequests,onProgress:function(e){return r.emitLoadProgress("pgs",e,r.state.timestamps.length)}})}'
    + 'function requestFull(url,get){return get(url,{preferRange:this.rangeRequests,onProgress:function(e){return b.emitLoadProgress("pgs",e,b.state.timestamps.length)}})}'
    + 'function requestRetry(e,t,get){var v,r=false;switch(e.n){case 15:return e.p=15,v=e.v,r&&(this.state.useWorker=!1),this.emitWarning(f("RANGE_FALLBACK","retry",{format:"pgs"})),e.n=16,get(t,{preferRange:this.rangeRequests});case 16:return e.a(2)}}'
    + 'function idle(r,t){return new Promise((function(done){("undefined"!=typeof requestIdleCallback?function(e){return requestIdleCallback(e)}:function(e){return setTimeout(e,0)})((function(){var n=r.pgsParser.load(t);r.count=n,done()}))}))}'
    + 'function other(){return {preferRange:this.rangeRequests,onProgress:function(e){return r.emitLoadProgress("vobsub",e,r.state.timestamps.length)}}}'
    + 'function load(e){var a,s,o,u,c,r=true;if(a=e.v,s=a.data,o=a.strategy,u=a.rangeSupported,c=a.total,!r||!this.state.sessionId)return;'
    + 'return [s.byteLength,o,u,c]}'
    + 'function retry(e){var h,p;return h=e.v,p=h.data,e.n=17,this.loadPgsBuffer(p,!1)}'
    + 'function regular(e){var t,r,n,i,a;return t=e.v,r=t.data,n=t.strategy,i=t.rangeSupported,a=t.total,this.emitLoadProgress("pgs",{loaded:r.byteLength})}'
    + 'function vobsub(e){var t,r,n,i,a;return t=e.v,r=t.data,n=t.strategy,i=t.rangeSupported,a=t.total,this.emitLoadProgress("vobsub",{loaded:r.byteLength})}'
    + 'function resume(ctx,send){switch(ctx.n){case 2:return this.emitWorkerState(!0,!1,this.state.sessionId),'
    + 'ctx.n=3,send({type:"beginPgs",sessionId:this.state.sessionId});case 3:return ctx.a(2)}}'
    + 'function fallback(ctx,Parser){switch(ctx.n){case 0:return ctx.n=1,this.yieldToMain();'
    + 'case 1:this.pgsParser=new Parser();case 2:return ctx.a(2)}}'
    + 'function mainFallback(ctx,Parser){switch(ctx.n){case 0:return ctx.n=1,this.yieldToMain();'
    + 'case 1:return this.pgsParser=new Parser();case 2:return ctx.a(2)}}';

function playerWithLoader() {
    const runtime = player();
    const script = runtime.createElement('script');
    script.src = 'https://server.example/web/node_modules.libbitsub.123abc.chunk.js';
    runtime.document.head.appendChild(script);
    const xhr = runtime.state.xhrRequests[1];
    assert.ok(xhr, 'the 12.4 player needs the vendor download path inspected too');
    xhr.respond(200, loaderSource);
    const inline = runtime.document.head.children.find(node => node.text && node.text.includes('function retry'));
    assert.ok(inline, 'the compiled loader should have been patched');
    vm.runInContext(inline.text, runtime.context);
    return runtime;
}

{
    const runtime = player();
    const patches = runtime.window.__JellyfinWebOSPatchRuntime.get('subtitles.scriptPatches');
    const patch = text => patches.patchSubtitleRendererScriptText(text, { url: '/libbitsub.abc.js' });
    const expected = {
        workerResume: 1, parserResume: 2, retryResume: 1, downloadSignal: 2,
        retrySignal: 1, idleGuard: 1, downloadRelease: 2, retryRelease: 1
    };
    const output = patch(loaderSource);
    const report = output.pgs.matchReport;
    assert.ok(report, 'a recognized PGS loader should report each applied rule');
    assert.strictEqual(report.kind, 'loader');
    assert.strictEqual(report.matched, true);
    assert.deepStrictEqual({ ...report.expected }, expected);
    assert.deepStrictEqual({ ...report.counts }, expected);
    assert.strictEqual(output.pgs.missing.length, 0);
    const again = patch(output.text);
    assert.strictEqual(again.text, output.text);
    assert.strictEqual(again.pgs.missing.length, 0);
    assert.strictEqual(again.pgs.matchReport, undefined);

    // A bundler may ship the constructor and its download code together.
    const combined = 'function renderPgs(e,o){console.debug("[libbitsub] pgs");return new e.PgsRenderer(o)}' + loaderSource;
    const both = patch(combined);
    assert.ok(both.pgs.progressivePlayer);
    assert.deepStrictEqual({ ...both.pgs.matchReport.counts }, { pgsConstructor: 1, ...expected });
    assert.strictEqual(patch(both.text).text, both.text);
    const outdated = combined.replace('yieldToMain();case', 'yieldToMain(); case');
    const result = patch(outdated);
    assert.strictEqual(result.text, outdated);
    assert.strictEqual(result.pgs.progressivePlayer, false, 'a rejected loader must not activate a bundled constructor');
    const changedProtocol = combined.replace('appendPgs', 'appendSegment');
    const incompatible = patch(changedProtocol);
    assert.strictEqual(incompatible.text, changedProtocol, 'a renamed worker message must reject even an otherwise matching loader');
    assert.strictEqual(incompatible.pgs.matchReport.matched, false);
    assert.ok(incompatible.pgs.missing.length);

    // All inputs still compile. A change in one rule must roll back every
    // PGS edit, including changes that would have matched earlier in the file.
    for (const [name, actual, input] of [
        ['workerResume', 0, loaderSource.replace('(!0,!1,', '(true,false,')],
        ['workerResume', 0, loaderSource.replaceAll('beginPgs', 'startPgs')],
        ['parserResume', 1, loaderSource.replace('yieldToMain();case', 'yieldToMain(); case')],
        ['retryResume', 0, loaderSource.replace('return e.p=15', 'return e.p = 15')],
        ['downloadSignal', 1, loaderSource.replace('onProgress:function', 'onProgress: function')],
        ['retrySignal', 0, loaderSource.replace('get(t,{preferRange:', 'get(t,{preferRange: ')],
        ['idleGuard', 0, loaderSource.replace('var n=r.pgsParser', 'var n = r.pgsParser')],
        ['downloadRelease', 1, loaderSource.replace('a.rangeSupported,c', 'a.rangeSupported, c')],
        ['retryRelease', 0, loaderSource.replace('this.loadPgsBuffer(p,!1)', 'this.loadPgsBuffer(p,false)')],
        ['workerResume', 0, loaderSource.replaceAll('return ctx.a(2)', 'return ctx.a( 2 )')],
        ['downloadSignal', 3, loaderSource + 'function extra(){return {preferRange:this.rangeRequests,onProgress:function(e){return x.emitLoadProgress("pgs",e)}}}']
    ]) {
        new vm.Script(input);
        const rejected = patch(input);
        assert.strictEqual(rejected.text, input, name);
        assert.strictEqual(rejected.pgs.patched, false);
        assert.strictEqual(rejected.pgs.matchReport.matched, false);
        assert.strictEqual(rejected.pgs.matchReport.counts[name], actual);
        assert.strictEqual(rejected.pgs.matchReport.expected[name], expected[name]);
        assert.ok(rejected.pgs.missing.some(label => label.includes(name)), name);
    }

    const script = runtime.createElement('script');
    script.src = 'https://server.example/web/node_modules.libbitsub.changed.chunk.js';
    runtime.document.head.appendChild(script);
    runtime.state.xhrRequests[1].respond(200, loaderSource.replace('(!0,!1,', '(true,false,'));
    assert.ok(runtime.document.head.children.includes(script), 'load the original vendor script on mismatch');
}

// The initial download and retry share a per-renderer signal, never VobSub's.
module.exports = async function checkInterruptedDownloads() {
    const runtime = playerWithLoader();
    runtime.window.AbortController = AbortController;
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
    const signal = runtime.context.requestPgs.call(first, 'a', get);
    const otherSignal = runtime.context.requestPgs.call(next, 'b', get);
    assert.ok(signal && !signal.aborted);
    assert.strictEqual(runtime.context.requestFull.call(first, 'a', get), signal);
    assert.strictEqual(runtime.context.other.call(first).signal, undefined);
    runtime.context.f = () => 'retry';
    const retry = () => runtime.context.requestRetry.call(first, { n: 15, a: () => 'done' }, 'a', get);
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
    const runtime = playerWithLoader();
    // A transpiled generator retains its last result in a module closure.
    // Keep that reference alive across disposal as it was on the TV.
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
    const runtime = playerWithLoader();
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
    runtime.context.mainFallback.call(renderer, { n: 1, a: op => calls.push(op) },
        class { constructor() { calls.push('retry'); } });
    assert.deepStrictEqual(calls, [2, 2, 2], 'the main-thread retry also yields before parser allocation');
    renderer.disposed = false;
    renderer.state.sessionId = 'active';
    resume();
    fallback();
    assert.deepStrictEqual(calls, [2, 2, 2, 'starting', 'beginPgs', 'active', 'main', 2]);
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
    runtime.clock.tick(600);
    assert.match(overlay.textContent, /done=cancelled/);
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
