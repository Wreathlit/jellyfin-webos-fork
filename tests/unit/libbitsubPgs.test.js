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
