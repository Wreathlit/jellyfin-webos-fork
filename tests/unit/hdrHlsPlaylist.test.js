const assert = require('node:assert/strict');
const { loadInjectedModules } = require('../helpers/injectedRuntime');
const { select } = loadInjectedModules('hdrHlsPlaylist.js').get('playback.hdrHlsPlaylist');

// Sanitized Jellyfin 12.4 G6 master. The server narrows the audio codec
// list and escapes commas in its child URLs. All three variants advertise
// exactly the same bandwidth, including the two that tone-map to SDR.
const dir = 'https://server.example/proxy/Videos/movie/';
const session = 'MediaSourceId=source&PlaySessionId=play&AudioStreamIndex=2&SubtitleStreamIndex=0'
    + '&VideoBitrate=119360000&AudioBitrate=640000&TranscodeReasons=AudioCodecNotSupported'
    + '&alwaysBurnInSubtitleWhenTranscoding=true&api_key=a%2Bb';
const master = dir + 'master.m3u8?' + session + '&VideoCodec=av1,hevc,h264&AudioCodec=aac,ac3,eac3,opus&Tag=extra';
const base = 'main.m3u8?' + session.replace('%2B', '%2b') + '&AudioCodec=aac&';
const copy = base + 'VideoCodec=av1%2Chevc%2Ch264&hevc-profile=main10';
const forced = base + 'VideoCodec=hevc&hevc-profile=main&AllowVideoStreamCopy=false';

function variant(range, codec, uri) {
    return '#EXT-X-STREAM-INF:BANDWIDTH=48058591,AVERAGE-BANDWIDTH=48058591,VIDEO-RANGE=' + range
        + ',CODECS="' + codec + ',mp4a.40.2",RESOLUTION=3840x2160,FRAME-RATE=23.976\r\n' + uri;
}
const pq = variant('PQ', 'hvc1.2.4.L153.B0', copy);
const sdr = variant('SDR', 'hvc1.2.4.L150.B0', forced);
const avc = variant('SDR', 'avc1.640033', forced.replace('VideoCodec=hevc', 'VideoCodec=h264'));
const list = (...rows) => ['#EXTM3U', ...rows, ''].join('\r\n');

assert.equal(select(master, list(sdr, pq, avc)), dir + copy);
assert.equal(select(master.replace('api_key', 'ApiKey'), list(sdr, pq, avc).replaceAll('api_key', 'apikey')),
    dir + copy.replace('api_key', 'apikey'), 'Jellyfin 12 ApiKey binding is case insensitive');
assert.equal(select(master, list(
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English, SDH",URI="subs.m3u8"',
    '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=105,VIDEO-RANGE=PQ,URI="trickplay.m3u8"',
    pq.replace(',CODECS=', ',SUBTITLES="subs",CODECS=').replace(copy, dir + copy), avc
)), dir + copy, 'preserve the exact selected child URL, including escapes');

for (const [from, to] of [
    ['main.m3u8', 'https://other.example/proxy/Videos/movie/main.m3u8'],
    ['main.m3u8', '//user@server.example/proxy/Videos/movie/main.m3u8'],
    ['main.m3u8', '../other/main.m3u8'],
    ['main.m3u8', 'live.m3u8'],
    ['MediaSourceId=source', 'MediaSourceId=other'],
    ['PlaySessionId=play', 'PlaySessionId=other'],
    ['PlaySessionId=play&', ''],
    ['VideoBitrate=119360000', 'VideoBitrate=5000000'],
    ['AudioBitrate=640000', 'AudioBitrate=128000'],
    ['TranscodeReasons=AudioCodecNotSupported', 'TranscodeReasons=VideoCodecNotSupported'],
    ['AudioStreamIndex=2', 'AudioStreamIndex=3'],
    ['SubtitleStreamIndex=0', 'SubtitleStreamIndex=4'],
    ['api_key=a%2bb', 'api_key=other'],
    ['hevc-profile=main10', 'AllowVideoStreamCopy=false'],
    ['hevc-profile=main10', 'AllowVideoStreamCopy=true&allowvideostreamcopy=0'],
    ['hevc-profile=main10', 'enableAutoStreamCopy=0'],
    ['hevc-profile=main10', 'SubtitleMethod=Encode'],
    ['hevc-profile=main10', 'SubtitleMethod=Hls'],
    ['hevc-profile=main10', 'StartTimeTicks=30000000'],
    ['VideoCodec=av1%2Chevc%2Ch264', 'VideoCodec=h264'],
    ['VIDEO-RANGE=PQ', 'VIDEO-RANGE=SDR'],
    ['VIDEO-RANGE=PQ', 'VIDEO-RANGE=PQ,VIDEO-RANGE=SDR'],
    ['VIDEO-RANGE=PQ', 'NAME="quoted,VIDEO-RANGE=PQ"'],
    ['hvc1.2.4.L153.B0', 'avc1.640033'],
    ['mp4a.40.2', 'avc1.640033'],
    ['CODECS=', 'AUDIO="external",CODECS='],
    ['CODECS=', 'VIDEO="angles",CODECS=']
]) {
    assert.ok(pq.includes(from));
    assert.equal(select(master, list(pq.replace(from, to), sdr)), null, to);
}

for (const text of [
    '', '<html>login</html>', pq + '\n' + sdr, list(sdr), list(pq), list(pq, sdr, pq),
    list(pq, sdr.replace('AllowVideoStreamCopy=false', 'AllowVideoStreamCopy=true')),
    list(pq, sdr.replaceAll('48058591', '20000000')),
    list(pq, sdr.replace('PlaySessionId=play', 'PlaySessionId=other')),
    list(pq, sdr, '#EXT-X-STREAM-INF:BANDWIDTH=1'),
    list(pq.replace('\r\n', ',\r\n'), sdr),
    list(sdr, pq.replace('mp4a.40.2"', 'mp4a.40.2'))
]) {
    assert.equal(select(master, text), null);
}
assert.equal(select('invalid', list(pq, sdr)), null);
assert.equal(select(master + '&AllowVideoStreamCopy=false', list(pq, sdr)), null);
