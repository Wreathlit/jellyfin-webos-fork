const assert = require('assert');
const { loadInjectedRuntime, bundleConstant } = require('../helpers/injectedRuntime');

// Separate dispatch from response so each race has a deterministic order.
function request(runtime, path) {
    const xhr = new runtime.window.XMLHttpRequest();
    xhr.open('GET', 'https://server.example/' + path);
    xhr.send();
    return (payload) => xhr.respond(200, JSON.stringify(payload));
}

function playbackInfo(runtime, sourceId = 'a', item = 'movie') {
    const respond = request(runtime, 'Items/' + item + '/PlaybackInfo?MediaSourceId=' + sourceId);
    return (range, method = 'DirectPlay') => respond({
        MediaSourceId: sourceId,
        MediaSources: [{ Id: sourceId, VideoRangeType: range, PlayMethod: method }]
    });
}

function sessions(runtime) {
    const respond = request(runtime, 'Sessions');
    return (isVideoDirect) => respond([{
        DeviceId: 'test-device',
        NowPlayingItem: { Id: 'movie' },
        PlayState: { MediaSourceId: 'a', PlayMethod: 'Transcode' },
        TranscodingInfo: { IsVideoDirect: isVideoDirect }
    }]);
}

// Jellyfin can finish selecting a version before entering fullscreen.
for (const [previous, selected, dim] of [['HDR10', 'SDR', false], ['SDR', 'HDR10', true]]) {
    const runtime = loadInjectedRuntime();
    const first = playbackInfo(runtime, 'a');
    const second = playbackInfo(runtime, 'b');
    second(selected);
    first(previous);
    runtime.nativeShell.enableFullscreen();
    assert.strictEqual(runtime.isHdrDimmed(), dim, 'startup must use the selected ' + selected + ' version');
}

{
    const runtime = loadInjectedRuntime();
    runtime.nativeShell.enableFullscreen();
    const first = playbackInfo(runtime);
    const second = playbackInfo(runtime);
    second('HDR10');
    assert.strictEqual(runtime.isHdrDimmed(), true, 'the latest request predicts direct HDR playback');
    first('HDR10', 'Transcode');
    assert.strictEqual(runtime.isHdrDimmed(), true, 'a late transcode prediction must not override direct play');
}

{
    const runtime = loadInjectedRuntime();
    const shell = runtime.nativeShell;
    playbackInfo(runtime)('HDR10');
    shell.enableFullscreen();
    assert.strictEqual(runtime.isHdrDimmed(), true, 'version A is direct HDR');
    shell.updateMediaSession({ itemId: 'movie' });
    assert.strictEqual(runtime.isHdrDimmed(), true, 'omitting the source must keep the current verdict');
    shell.updateMediaSession({ itemId: 'movie', mediaSourceId: 'a' });
    assert.strictEqual(runtime.isHdrDimmed(), true, 'confirming version A must keep the current verdict');
    shell.updateMediaSession({ itemId: 'movie', mediaSourceId: 'b', VideoRangeType: 'SDR' });
    assert.strictEqual(runtime.isHdrDimmed(), false, 'switching to version B must release the HDR hold immediately');
}

{
    const runtime = loadInjectedRuntime();
    const shell = runtime.nativeShell;
    playbackInfo(runtime)('HDR10');
    shell.enableFullscreen();
    const oldSessions = sessions(runtime);
    shell.hideMediaSession();
    playbackInfo(runtime)('HDR10');
    shell.enableFullscreen();
    assert.strictEqual(runtime.isHdrDimmed(), true, 'replay begins with a direct play prediction');
    sessions(runtime)(false);
    assert.strictEqual(runtime.isHdrDimmed(), false, 'the new playback transcodes video');
    oldSessions(true);
    assert.strictEqual(runtime.isHdrDimmed(), false, 'an old session must not re-dim a replay of the same source');
}

{
    const runtime = loadInjectedRuntime();
    const shell = runtime.nativeShell;
    playbackInfo(runtime)('HDR10');
    shell.enableFullscreen();
    shell.disableFullscreen();
    shell.enableFullscreen();
    assert.strictEqual(runtime.isHdrDimmed(), true, 'briefly leaving fullscreen keeps the same playback');
    shell.disableFullscreen();
    playbackInfo(runtime, 'b', 'episode2')('SDR');
    shell.enableFullscreen();
    assert.strictEqual(runtime.isHdrDimmed(), false, 'new playback during the exit delay must replace the old title');
}

for (const timing of ['before', 'after', 'cancelled']) {
    const runtime = loadInjectedRuntime();
    const shell = runtime.nativeShell;
    shell.enableFullscreen();
    shell.disableFullscreen();
    const respond = playbackInfo(runtime);
    if (timing !== 'after') respond('HDR10', 'Transcode');
    runtime.clock.tick(bundleConstant('EXIT_TO_IDLE_TIMEOUT') + 1);
    if (timing === 'after') respond('HDR10', 'Transcode');
    if (timing === 'cancelled') shell.hideMediaSession();
    shell.enableFullscreen();
    sessions(runtime)(true);
    assert.strictEqual(runtime.isHdrDimmed(), timing !== 'cancelled',
        'keep the new PlaybackInfo across the old exit timer until explicitly stopped: ' + timing);
}

for (const reverse of [false, true]) {
    const runtime = loadInjectedRuntime();
    playbackInfo(runtime)('HDR10');
    runtime.nativeShell.enableFullscreen();
    const first = sessions(runtime);
    const second = sessions(runtime);
    if (reverse) second(false);
    first(true);
    if (!reverse) second(false);
    assert.strictEqual(runtime.isHdrDimmed(), false, 'a newer valid Sessions verdict must win in either order');
}

for (const boundary of ['continuous', 'fullscreen', 'idle']) {
    const runtime = loadInjectedRuntime();
    playbackInfo(runtime)('SDR');
    runtime.nativeShell.enableFullscreen();
    playbackInfo(runtime, 'b', 'episode2')('HDR10');
    assert.strictEqual(runtime.isHdrDimmed(), false, 'a prefetch cannot change the playing title');
    if (boundary === 'idle') runtime.nativeShell.hideMediaSession();
    if (boundary === 'fullscreen') {
        runtime.nativeShell.disableFullscreen();
        runtime.nativeShell.enableFullscreen();
    }
    runtime.nativeShell.updateMediaSession({ itemId: 'episode2', mediaSourceId: 'b' });
    assert.strictEqual(runtime.isHdrDimmed(), true, 'the prefetched decision applies after ' + boundary);
}

{
    const runtime = loadInjectedRuntime();
    playbackInfo(runtime, 'a')('HDR10');
    playbackInfo(runtime, 'b')('SDR');
    runtime.nativeShell.updateMediaSession({ itemId: 'movie', mediaSourceId: 'a' });
    assert.strictEqual(runtime.isHdrDimmed(), true, 'an explicit version takes priority over a later candidate');
}

{
    const runtime = loadInjectedRuntime();
    playbackInfo(runtime)('HDR10');
    runtime.nativeShell.enableFullscreen();
    runtime.nativeShell.disableFullscreen();
    runtime.nativeShell.updateMediaSession({ itemId: 'episode2', mediaSourceId: 'b', VideoRangeType: 'SDR' });
    runtime.nativeShell.enableFullscreen();
    playbackInfo(runtime, 'b', 'episode2')('SDR');
    assert.strictEqual(runtime.isHdrDimmed(), false, 'accept a new title announced during exit');
}

for (const exit of ['idle', 'fullscreen', 'continuous', 'announcement']) {
    const runtime = loadInjectedRuntime();
    const shell = runtime.nativeShell;
    playbackInfo(runtime)('SDR');
    shell.enableFullscreen();
    playbackInfo(runtime, 'b', 'episode2')('HDR10');
    if (exit === 'idle') shell.hideMediaSession();
    else if (exit === 'fullscreen') shell.disableFullscreen();
    if (exit !== 'announcement') playbackInfo(runtime, 'c', 'other')('SDR');
    if (exit === 'idle' || exit === 'fullscreen') {
        shell.enableFullscreen();
        shell.hideMediaSession();
    } else {
        shell.updateMediaSession({ itemId: 'other', mediaSourceId: 'c' });
    }
    shell.updateMediaSession({ itemId: 'episode2', mediaSourceId: 'b' });
    assert.strictEqual(runtime.isHdrDimmed(), false, 'a skipped prefetch must expire after another title via ' + exit);
}

{
    const runtime = loadInjectedRuntime();
    const shell = runtime.nativeShell;
    playbackInfo(runtime)('SDR');
    shell.enableFullscreen();
    playbackInfo(runtime, 'b', 'episode2')('HDR10');
    shell.hideMediaSession();
    playbackInfo(runtime, 'c', 'episode3')('SDR');
    shell.updateMediaSession({ itemId: 'episode2', mediaSourceId: 'b' });
    assert.strictEqual(runtime.isHdrDimmed(), true, 'a candidate lookup alone cannot discard the announced episode');
}

module.exports = async function checkAsyncPlaybackDecisions() {
    for (const [initial, expectedCalls, dim] of [
        [{ IsVideoDirect: null }, 2, true],
        [{ isVideoDirect: '' }, 2, true],
        [{ IsVideoDirect: false }, 1, false],
        [{ isVideoDirect: 'false' }, 1, false],
        [{ IsVideoDirect: null, VideoCodec: 'copy' }, 1, true]
    ]) {
        const runtime = loadInjectedRuntime();
        let calls = 0;
        runtime.respondToFetch(() => [{
            DeviceId: 'test-device', NowPlayingItem: { Id: 'movie' },
            PlayState: { MediaSourceId: 'a', PlayMethod: 'Transcode' },
            TranscodingInfo: ++calls === 1 ? initial : { IsVideoDirect: true }
        }]);
        playbackInfo(runtime)('HDR10', 'Transcode');
        runtime.nativeShell.enableFullscreen();
        await runtime.settle(800);
        await runtime.settle(2000);
        assert.strictEqual(calls, expectedCalls, 'only a confirmed verdict stops probing: ' + JSON.stringify(initial));
        assert.strictEqual(runtime.isHdrDimmed(), dim, 'use the confirmed verdict: ' + JSON.stringify(initial));
    }
    for (const switchTitle of [false, true]) {
        const runtime = loadInjectedRuntime();
        const probe = Promise.withResolvers();
        let calls = 0;
        runtime.window.ApiClient = {
            getSessions: () => { calls++; return probe.promise; }
        };
        playbackInfo(runtime)('HDR10', 'Transcode');
        runtime.nativeShell.enableFullscreen();
        await runtime.settle(800);
        assert.strictEqual(calls, 1, 'first session read must be in flight');
        if (switchTitle) {
            runtime.nativeShell.updateMediaSession({ itemId: 'episode2', mediaSourceId: 'b', VideoRangeType: 'SDR' });
        }
        probe.reject(new Error('getSessions unavailable'));
        await runtime.settle(20);
        const fallback = runtime.state.fetchCalls.filter(call => call.url.includes('/Sessions'));
        assert.strictEqual(fallback.length, switchTitle ? 0 : 1,
            'only a live session may retry a failed API read via fetch');
    }
    {
        const runtime = loadInjectedRuntime();
        runtime.respondToFetch(() => [{
            DeviceId: 'test-device', NowPlayingItem: { Id: 'movie' },
            PlayState: { MediaSourceId: 'a', PlayMethod: 'Transcode' }, TranscodingInfo: { IsVideoDirect: true }
        }]);
        playbackInfo(runtime)('HDR10', 'Transcode');
        runtime.nativeShell.enableFullscreen();
        playbackInfo(runtime, 'b', 'episode2')('SDR');
        await runtime.settle(2600);
        assert.strictEqual(runtime.isHdrDimmed(), true, 'prefetch must leave the playing title’s session probe active');
        runtime.nativeShell.updateMediaSession({ itemId: 'episode2', mediaSourceId: 'b' });
        assert.strictEqual(runtime.isHdrDimmed(), false, 'the next episode must release the old verdict');
    }
    {
        const runtime = loadInjectedRuntime();
        const old = Promise.withResolvers();
        let requested;
        runtime.window.ApiClient = {
            getCurrentUserId: () => 'viewer',
            getItem: (_, id) => { requested = id; return old.promise; }
        };
        playbackInfo(runtime)('SDR');
        runtime.nativeShell.enableFullscreen();
        await runtime.settle(bundleConstant('PLAYBACK_START_FALLBACK_DELAY_MS') + 1);
        assert.strictEqual(requested, 'movie', 'metadata must be in flight when the source changes');
        delete runtime.window.ApiClient;
        runtime.nativeShell.updateMediaSession({ itemId: 'movie', mediaSourceId: 'b', VideoRangeType: 'SDR' });
        playbackInfo(runtime, 'b')('SDR');
        old.resolve({ MediaSources: [{ Id: 'a', VideoRangeType: 'HDR10' }] });
        await runtime.settle(20);
        assert.strictEqual(runtime.isHdrDimmed(), false, 'late fallback metadata cannot cross a version change');
    }
    {
        const runtime = loadInjectedRuntime();
        playbackInfo(runtime)('HDR10');
        runtime.nativeShell.enableFullscreen();
        runtime.respondToFetch(() => [{
            DeviceId: 'test-device', NowPlayingItem: { Id: 'movie' },
            PlayState: { MediaSourceId: 'a', PlayMethod: 'DirectPlay' }
        }]);
        const late = runtime.window.fetch('https://server.example/Sessions');
        runtime.nativeShell.hideMediaSession();
        playbackInfo(runtime)('HDR10', 'Transcode');
        runtime.nativeShell.enableFullscreen();
        await late;
        await runtime.settle(0);
        assert.strictEqual(runtime.isHdrDimmed(), false, 'an outstanding fetch must not report on a later replay');
    }
};
