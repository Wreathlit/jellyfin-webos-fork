const assert = require('assert');
const { loadInjectedRuntime } = require('../helpers/injectedRuntime');

function url(track) {
    return 'https://server.example/Videos/movie/source/Subtitles/' + track + '/Stream.sup?ApiKey=omit-this-marker';
}

module.exports = async function () {
    const runtime = loadInjectedRuntime({ featureOverrides: { playbackDiagnosticsEnabled: true } });
    const { window, nativeShell, clock } = runtime;
    nativeShell.enableFullscreen();

    function request(track) {
        const xhr = new window.XMLHttpRequest();
        xhr.open('GET', url(track));
        xhr.send();
        return xhr;
    }

    function expectOverlay(status, track) {
        clock.tick(600); // Cross the next overlay refresh on the simulated clock.
        const text = runtime.document.querySelector('.webos-playback-diagnostics-overlay').textContent;
        const line = text.split('\n').find((entry) => entry.includes(' sup='));
        assert.ok(line.includes('sup=' + status), 'expected ' + status + ', got ' + line);
        if (track !== undefined) {
            assert.ok(line.includes('/Subtitles/' + track + '/Stream.sup'), 'wrong subtitle track: ' + line);
        }
        assert.doesNotMatch(text, /ApiKey|omit-this-marker/, 'subtitle queries must stay off screen');
    }

    const range = request(14);
    clock.tick(42000);
    expectOverlay('waiting 42s', 14);
    range.readyState = 2;
    range.status = 206;
    range.dispatch('readystatechange');
    clock.tick(8000);
    range.response = new ArrayBuffer(524288);
    range.respond(206);
    expectOverlay('206 524288b wait=42600ms', 14);

    request(14).respond(404, 'No stream at ' + url(14));
    expectOverlay('404', 14);

    const previous = request(14);
    await window.fetch(url(15));
    previous.respond(404, 'old track');
    expectOverlay('200', 15);

    // The older fetch and its error body resolve after the newer cancellation.
    runtime.respondToFetch(() => ({ status: 400, bodyText: 'old error' }));
    const delayed = window.fetch(url(15));
    request(16).abort();
    await delayed;
    await runtime.flushPromises();
    expectOverlay('cancelled', 16);

    const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' });
    runtime.respondToFetch(() => ({ reject: abort }));
    await assert.rejects(window.fetch(url(17)), (error) => error === abort);
    expectOverlay('cancelled', 17);

    const stopped = request(18);
    nativeShell.hideMediaSession();
    stopped.respond(200);
    expectOverlay('none');

    nativeShell.enableFullscreen();
    const oldPlay = request(19);
    nativeShell.hideMediaSession();
    nativeShell.enableFullscreen();
    request(19).respond(206, 'ok');
    oldPlay.respond(500);
    expectOverlay('206 2b', 19);

    const reused = request(20);
    reused.respond(206, 'first');
    reused.open('GET', 'https://server.example/Items/movie');
    reused.send();
    reused.respond(404, 'other response');
    expectOverlay('206 5b', 20);
    reused.open('GET', url(21));
    reused.send();
    reused.abort();
    expectOverlay('cancelled', 21);
    assert.strictEqual(reused.listeners.loadend.length, 1, 'a reused subtitle XHR installs one observer');

    function playbackInfo() {
        const xhr = new window.XMLHttpRequest();
        xhr.open('POST', 'https://server.example/Items/movie/PlaybackInfo');
        xhr.send();
        return xhr;
    }
    const oldInfo = playbackInfo();
    playbackInfo().respond(200, JSON.stringify({ MediaSources: [{ Id: 'source' }] }));
    oldInfo.respond(200, JSON.stringify({ MediaSources: [{
        Id: 'source', TranscodingUrl: '/master.m3u8?alwaysBurnInSubtitleWhenTranscoding=true'
    }] }));
    clock.tick(600);
    const overlay = runtime.document.querySelector('.webos-playback-diagnostics-overlay');
    assert.match(overlay.textContent, /burn=off/, 'stale PlaybackInfo cannot replace the current burn-in diagnosis');

    function loadScript(filename, source) {
        const script = runtime.createElement('script');
        script.src = 'https://server.example/web/' + filename;
        runtime.document.head.appendChild(script);
        runtime.state.xhrRequests.at(-1).respond(200, source);
    }
    loadScript('htmlVideoPlayer-plugin.123.chunk.js',
        'function renderPgs(e,o){console.debug("[libbitsub] pgs",o);return new e.PgsRenderer(o)}');
    loadScript('node_modules.libbitsub.123abc.chunk.js',
        'var methods=["loadPgsStreaming","beginPgs","appendPgs","finishPgs"];');
    clock.tick(600);
    assert.match(overlay.textContent, /PGS backend=libbitsub player=ok loader=miss glue=-/);

    nativeShell.updateMediaSession({ itemId: 'before', mediaSourceId: 'a' });
    const earlyTrack = request(22);
    nativeShell.updateMediaSession({ itemId: 'movie', mediaSourceId: 'source' });
    earlyTrack.respond(206, 'new');
    expectOverlay('206 3b', 22);
    nativeShell.updateMediaSession({ itemId: 'movie', mediaSourceId: 'other-version' });
    expectOverlay('none');
};
