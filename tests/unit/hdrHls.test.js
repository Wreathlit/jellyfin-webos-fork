const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadInjectedRuntime, bundleConstant } = require('../helpers/injectedRuntime');

// Native branch from Jellyfin Web 12.4. The other backends return before
// applySrc. Exercise the actual injected chunk, including currentSrc tracking.
const nativeCall = '(0,S.n8)(t,i,n).then((function(){return G(Ae,c,i),(0,S.Oy)(t,c.onError)}))';
const source = 'var p={key:"setCurrentSrc",value:function(t,n){var i=n.url,c=this;'
    + 'if(n.playerStartPositionTicks)i+="#t="+n.playerStartPositionTicks/1e7;'
    + 'if(n.useHlsJs)return this.setSrcWithHlsJs(t,n,i);return ' + nativeCall + '}};';
const dir = 'https://server.example/jellyfin/Videos/movie/';
const params = '?MediaSourceId=src&PlaySessionId=play&AudioStreamIndex=2&SubtitleStreamIndex=0'
    + '&VideoBitrate=119360000&AudioBitrate=640000&TranscodeReasons=AudioCodecNotSupported'
    + '&hevc-profile=main10&hevc-level=153&alwaysBurnInSubtitleWhenTranscoding=true&api_key=a%2Bb';
const master = dir + 'master.m3u8' + params + '&VideoCodec=av1,hevc,h264&AudioCodec=aac,ac3';
const child = 'main.m3u8' + params + '&VideoCodec=av1%2Chevc%2Ch264&AudioCodec=aac';
const manifest = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=48058591,VIDEO-RANGE=SDR,CODECS="avc1.640033,mp4a.40.2"\n'
    + 'main.m3u8' + params + '&VideoCodec=h264&AllowVideoStreamCopy=false\n'
    + '#EXT-X-STREAM-INF:BANDWIDTH=48058591,VIDEO-RANGE=PQ,CODECS="hvc1.2.4.L153.B0,mp4a.40.2"\n' + child;
function media() {
    return {
        url: master, playMethod: 'Transcode', item: { Id: 'movie' },
        mediaSource: {
            Id: 'src', RunTimeTicks: 101440000000, Container: 'mkv', SupportsDirectStream: false,
            DefaultSubtitleStreamIndex: 0,
            MediaStreams: [
                { Type: 'Subtitle', Index: 0, Codec: 'ass', IsExternal: true, DeliveryMethod: 'External' },
                { Type: 'Video', Index: 1, Codec: 'hevc', Profile: 'Main 10', Level: 153, BitDepth: 10,
                    VideoRangeType: 'HDR10', BitRate: 45160563, Width: 3840, Height: 2160 },
                { Type: 'Audio', Index: 2, Codec: 'dts' }
            ]
        }
    };
}
function setup(enabled = true, chunk = source) {
    const env = loadInjectedRuntime({ featureOverrides: { preferHdrHlsEnabled: enabled, playbackDiagnosticsEnabled: true } });
    const { window, context, document } = env;
    const video = Object.assign(new EventTarget(), { isConnected: true, src: '', error: null });
    const starts = [], requests = [];
    window.AbortController = AbortController;
    window.fetch = async (url, init) => {
        requests.push({ url, init });
        return new Response(manifest);
    };
    context.S = {
        n8(v, url) { v.src = url; starts.push(url); return Promise.resolve(); },
        Oy(v, handler) { return player.play(v, handler); }
    };
    context.Ae = 'currentSrc';
    context.G = (k, obj, url) => { obj[k] = url; };
    const player = { play: () => Promise.resolve('played'), onError() {}, setSrcWithHlsJs: () => 'hls.js' };
    const script = env.createElement('script');
    script.src = 'https://server.example/web/htmlVideoPlayer-plugin.123.chunk.js';
    document.head.appendChild(script);
    env.state.xhrRequests[0].respond(200, chunk);
    const inline = document.head.children.find(node => node.tagName === 'script' && !node.src);
    vm.runInContext(inline?.text || chunk, context);
    const run = (options = media()) => {
        player._currentPlayOptions = options;
        return context.p.value.call(player, video, options);
    };
    return { ...env, video, player, starts, requests, run };
}
module.exports = async function () {
    {
        const t = setup(), m = media();
        t.nativeShell.enableFullscreen();
        m.playerStartPositionTicks = 123450000;
        assert.equal(await t.run(m), 'played');
        assert.deepEqual(t.starts, [dir + child + '#t=12.345'], 'prefer the advertised PQ branch, preserving resume time');
        assert.equal(t.player.currentSrc, master + '#t=12.345');
        assert.equal(t.requests[0].url, master);
        assert.equal(t.requests[0].init.redirect, 'error');
        assert.equal(m.mediaSource.MediaStreams[0].DeliveryMethod, 'External');
        assert.equal(m.url, master);
        t.clock.tick(600);
        const overlay = t.document.querySelector('.webos-playback-diagnostics-overlay').textContent;
        assert.match(overlay, /hls=selected/);
        assert.doesNotMatch(overlay, /api_key|a%2Bb/);
    }
    {
        const t = setup(), m = media();
        m.mediaSource.MediaStreams[0] = { Type: 'Subtitle', Index: 0, Codec: 'PGSSUB', DeliveryMethod: 'External' };
        await t.run(m);
        assert.deepEqual(t.starts, [dir + child]);
    }
    for (const change of [
        m => { m.playMethod = 'DirectPlay'; },
        m => { m.mediaSource.MediaStreams[1].VideoRangeType = 'SDR'; },
        m => { m.mediaSource.MediaStreams[1].Codec = 'h264'; },
        m => { m.mediaSource.MediaStreams[1].BitRate = 130000000; },
        m => { m.mediaSource.MediaStreams[0].DeliveryMethod = 'Encode'; },
        m => { m.mediaSource.MediaStreams[0].DeliveryMethod = 'Hls'; },
        m => { m.mediaSource.IsInfiniteStream = true; },
        m => { m.url += '&AllowVideoStreamCopy=false'; },
        m => { m.url = master.replace('src&', 'different&'); },
        m => { m.url = master.replace('server.example', 'other.example'); },
        m => { m.url = master.replace('master.m3u8', 'main.m3u8'); },
        m => { m.url = master.replace('AudioCodecNotSupported', 'AudioCodecNotSupported,ContainerBitrateExceedsLimit'); }
    ]) {
        const t = setup(), m = media();
        change(m);
        await t.run(m);
        assert.deepEqual(t.starts, [m.url], String(change));
        assert.equal(t.requests.length, 0, String(change));
    }
    for (const t of [setup(false), setup(true, source.replace('S.Oy)(t,c.onError', 'S.Oy)(t, c.onError'))]) {
        await t.run();
        assert.deepEqual(t.starts, [master]);
        assert.equal(t.requests.length, 0);
    }
    {
        const t = setup();
        assert.equal(t.run({ ...media(), useHlsJs: true }), 'hls.js');
        assert.equal(t.requests.length, 0);
    }
    for (const fetch of [
        () => Promise.reject(new Error('offline')),
        () => Promise.resolve(new Response(manifest, { status: 404 })),
        () => Promise.resolve(new Response('not an HLS playlist')),
        () => { throw Error('fetch not available'); }
    ]) {
        const t = setup();
        t.window.fetch = fetch;
        await t.run();
        assert.deepEqual(t.starts, [master]);
    }
    {
        const t = setup();
        const failure = Error('master failed too');
        t.player.play = () => Promise.reject(t.starts.length === 1 ? Error('decoder') : failure);
        await assert.rejects(t.run(), e => e === failure);
        assert.deepEqual(t.starts, [dir + child, master], 'one retry, leave the final failure to Jellyfin');
    }
    {
        const t = setup();
        const apply = t.context.S.n8;
        t.context.S.n8 = (v, url) => {
            if (url === dir + child) throw Error('cannot assign source');
            return apply(v, url);
        };
        assert.equal(await t.run(), 'played');
        assert.deepEqual(t.starts, [master], 'a synchronous error before setting src still starts the master');
    }
    {
        const t = setup();
        const active = t.run();
        // An earlier getIncludeCorsCredentials() can finish after the new request.
        await t.context.p.value.call(t.player, t.video, { ...media(), url: 'old.mp4' });
        assert.equal(await active, 'played');
        assert.deepEqual(t.starts, [dir + child], 'a stale callback cannot cancel the new lookup');
    }
    for (const reason of ['startup timeout', 'aborted', 'blocked', 'already playing', 'replaced']) {
        const t = setup();
        let reject;
        t.player.play = () => t.starts.length === 1 ? new Promise((_, r) => { reject = r; }) : Promise.resolve();
        const playing = t.run();
        await t.flushPromises();
        const error = Error(reason);
        if (reason === 'aborted') error.name = 'AbortError';
        if (reason === 'blocked') error.name = 'NotAllowedError';
        if (reason === 'already playing') t.video.dispatchEvent(new Event('playing'));
        if (reason === 'replaced') t.video.src = 'next.mp4';
        if (reason === 'startup timeout') t.clock.tick(bundleConstant('HDR_HLS_START_TIMEOUT_MS') + 1);
        reject(error);
        if (reason === 'startup timeout' || reason === 'replaced') await playing;
        else await assert.rejects(playing, e => e === error);
        assert.deepEqual(t.starts, reason === 'startup timeout' ? [dir + child, master] : [dir + child], reason);
    }
    {
        const t = setup();
        let reject;
        t.player.play = () => t.starts.length === 1 ? new Promise((_, r) => { reject = r; }) : Promise.resolve();
        const playing = t.run();
        await t.flushPromises();
        t.video.error = { code: 4 };
        t.video.dispatchEvent(new Event('error'));
        reject(Error('same error delivered twice'));
        await playing;
        t.video.dispatchEvent(new Event('error'));
        assert.deepEqual(t.starts, [dir + child, master], 'one native error cannot launch multiple fallback plays');
    }
    for (const reason of ['switch', 'exit', 'timeout', 'detach']) {
        const t = setup();
        t.nativeShell.enableFullscreen();
        let deliver, signal;
        t.window.fetch = (_, init) => new Promise(resolve => { deliver = resolve; signal = init.signal; });
        const playing = t.run();
        await t.flushPromises();
        if (reason === 'exit') t.nativeShell.hideMediaSession();
        if (reason === 'switch') await t.run({ ...media(), playMethod: 'DirectPlay', url: 'next.mp4' });
        if (reason === 'timeout') t.clock.tick(bundleConstant('HDR_HLS_LOOKUP_TIMEOUT_MS') + 1);
        if (reason === 'detach') t.video.isConnected = false;
        if (reason !== 'detach') assert.ok(signal.aborted, reason + ' aborts the lookup');
        deliver(new Response(manifest));
        await playing;
        await t.flushPromises();
        assert.deepEqual(t.starts, reason === 'switch' ? ['next.mp4'] : reason === 'timeout' ? [master] : [], reason);
    }
};
