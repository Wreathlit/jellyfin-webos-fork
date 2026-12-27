/* global window */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime;
    var hdr = Runtime.get('playback.hdrDecisions');
    var streams = Runtime.get('core.mediaStreams');
    var query = Runtime.get('core.urls').getQueryParameterValue;
    var playlist = Runtime.get('playback.hdrHlsPlaylist');
    var HDR_HLS_LOOKUP_TIMEOUT_MS = 2500;
    var HDR_HLS_START_TIMEOUT_MS = 20000;
    var enabled;
    var hook = '-';
    var status = '';
    var pendingCancel = null;

    // Jellyfin Web 12.4's native setCurrentSrc branch, after Hls.js/FLV
    // have returned. Change only applySrc's URL. The player's currentSrc,
    // play promise, error handler and subtitle options keep their semantics.
    function patchPlayer(text) {
        if (!text || text.indexOf('key:"setCurrentSrc"') < 0 || text.indexOf('setSrcWithHlsJs') < 0
            || text.indexOf('playerStartPositionTicks') < 0 || text.indexOf('WebOSPlayHdrHls') >= 0) return text;

        var pattern = /\(0,([\w$]+)\.([\w$]+)\)\(([\w$]+),([\w$]+),([\w$]+)\)\.then\(\(function\(\)\{return ([\w$]+)\(([\w$]+),([\w$]+),\4\),\(0,\1\.([\w$]+)\)\(\3,\8\.onError\)\}\)\)/g;
        var begin = text.indexOf('key:"setCurrentSrc"');
        var end = text.indexOf('key:"', begin + 1);
        if (end < 0) end = text.length;
        var matches = 0;
        var result = text.slice(begin, end).replace(pattern, function (call, helpers, apply, video, url, options, set, field, player) {
            matches++;
            // Minified identifiers may contain $$, which has special meaning
            // in a replacement string.
            var nativeCall = call.replace('(' + video + ',' + url + ',', function () {
                return '(' + video + ',webOsSrc,';
            });
            return '(window.WebOSPlayHdrHls?window.WebOSPlayHdrHls('
                + [video, url, options, player].join(',') + ',function(webOsSrc){return ' + nativeCall + '}):' + call + ')';
        });
        hook = matches === 1 ? 'ready' : 'miss';
        return matches === 1 ? text.slice(0, begin) + result + text.slice(end) : text;
    }

    // Selecting a media playlist bypasses the master's rendition groups.
    // Keep the master for HLS subtitles, burn-in or unknown track delivery.
    function externalOrOff(source, index) {
        if (index == null || String(index) === '-1') return true;
        return source.MediaStreams.some(function (track) {
            return streams.isSubtitleMediaStream(track) && String(track.Index) === String(index)
                && track.DeliveryMethod === 'External';
        });
    }

    function eligibleTracks(source, url) {
        var videos = source.MediaStreams.filter(streams.isVideoMediaStream);
        return videos.length === 1
            && /^HDR10(Plus)?$/i.test(videos[0].VideoRangeType)
            && /^(hevc|h265)$/.test(hdr.getCopyableVideoCodec(source, url))
            && externalOrOff(source, query(url, 'SubtitleStreamIndex'))
            && externalOrOff(source, source.DefaultSubtitleStreamIndex)
            && externalOrOff(source, source.DefaultSecondarySubtitleStreamIndex);
    }

    function candidate(url, options) {
        var source = options.mediaSource;
        if (options.playMethod !== 'Transcode' || !source || !source.Id || !(source.RunTimeTicks > 0)
            || source.IsInfiniteStream || source.LiveStreamId || !Array.isArray(source.MediaStreams)
            || !window.AbortController || !window.fetch) return null;

        var page = new window.URL(window.location.href);
        var master = new window.URL(url, page);
        var path = /\/videos\/([^/]+)\/master\.m3u8$/i.exec(master.pathname);
        if (!path || !/^https?:$/.test(master.protocol) || master.origin !== page.origin
            || master.username || master.password || (master.hash && !/^#t=\d+(?:\.\d+)?$/.test(master.hash))) return null;
        var itemId = options.item && options.item.Id;
        if (itemId && path[1].replace(/-/g, '').toLowerCase() !== itemId.replace(/-/g, '').toLowerCase()) return null;

        var href = master.href;
        if (query(href, 'MediaSourceId') !== source.Id || !query(href, 'PlaySessionId')
            || !/^AudioCodecNotSupported$/i.test(query(href, 'TranscodeReasons'))
            || query(href, 'LiveStreamId') || /^(true|1)$/i.test(query(href, 'Static'))
            || !playlist.acceptsMaster(master)) return null;

        return eligibleTracks(source, href) ? master : null;
    }

    function reset() {
        if (pendingCancel) pendingCancel();
        status = '';
    }

    function play(video, url, options, player, start) {
        // setCurrentSrc awaits the CORS setting after assigning the options.
        // A late callback for the previous item must not cancel its successor.
        if (player._currentPlayOptions && player._currentPlayOptions !== options) return Promise.resolve();
        reset();
        var master;
        try {
            if (enabled() && player._currentPlayOptions === options) master = candidate(url, options);
        } catch (error) { /* Unrecognized options keep normal native playback. */ }
        if (!master) {
            status = enabled() ? 'pass' : 'off';
            return start(url);
        }

        var fragment = master.hash;
        master.hash = '';
        var source = options.mediaSource;
        var sourceId = source.Id;
        var requestUrl = options.url;
        var originalSrc = video.src;
        var expected = originalSrc;
        var controller = new window.AbortController();
        status = 'checking';

        return new Promise(function (resolve, reject) {
            var timer;
            var started = false;
            var awaitingAssignment = false;
            pendingCancel = cancel;

            function current(allowUnassigned) {
                return pendingCancel === cancel && player._currentPlayOptions === options
                    && options.mediaSource === source && source.Id === sourceId && options.url === requestUrl
                    && video.isConnected !== false
                    && (video.src === expected || (allowUnassigned && awaitingAssignment && video.src === originalSrc));
            }

            function finish() {
                if (pendingCancel !== cancel) return;
                pendingCancel = null;
                clearTimeout(timer);
                controller.abort();
                video.removeEventListener('error', onError, true);
                video.removeEventListener('playing', onPlaying);
            }

            function cancel() {
                if (pendingCancel === cancel) status = '';
                finish();
                resolve();
            }

            function fallback(reason) {
                if (!current(true)) return cancel();
                finish();
                status = reason;
                // No second attempt if the master itself fails.
                try { resolve(start(url)); } catch (error) { reject(error); }
            }

            function onError(event) {
                if (!current() || started || !video.error || [2, 3, 4].indexOf(video.error.code) < 0) return;
                event.stopImmediatePropagation();
                fallback('retry');
            }

            function onPlaying() {
                if (!current()) return;
                started = true;
                finish();
            }

            function failed(error) {
                if (started) return reject(error);
                if (pendingCancel !== cancel) return;
                if (!error || (error.name !== 'AbortError' && error.name !== 'NotAllowedError')) {
                    return fallback('retry');
                }
                finish();
                reject(error);
            }

            function choose(text) {
                if (!current()) return cancel();
                var selected = playlist.select(master.href, text);
                // Track selection and delivery can change in place during fetch.
                if (!selected || !eligibleTracks(source, selected)) return fallback('master');
                clearTimeout(timer);
                timer = setTimeout(function () { fallback('retry'); }, HDR_HLS_START_TIMEOUT_MS);
                expected = selected + fragment;
                status = 'selected';
                video.addEventListener('error', onError, true);
                video.addEventListener('playing', onPlaying);
                // A throw, rejection or timeout can precede the src assignment.
                // Once assigned, clearing the source must never revive playback.
                awaitingAssignment = true;
                try {
                    var attempt = start(expected);
                    awaitingAssignment = video.src === originalSrc;
                    Promise.resolve(attempt).then(function (value) {
                        finish();
                        resolve(value);
                    }, failed);
                } catch (error) { failed(error); }
            }

            timer = setTimeout(function () { fallback('timeout'); }, HDR_HLS_LOOKUP_TIMEOUT_MS);
            Promise.resolve().then(function () {
                if (!current()) return null;
                return window.fetch(master.href, {
                    mode: 'same-origin', redirect: 'error', signal: controller.signal
                });
            }).then(function (response) {
                if (!response || !response.ok || response.redirected) return null;
                return response.text();
            }).then(choose).catch(function () { fallback('master'); });
        });
    }

    Runtime.define('playback.hdrHls', {
        init: function (isEnabled) {
            enabled = isEnabled;
            window.WebOSPlayHdrHls = play;
        },
        patchPlayer: patchPlayer,
        reset: reset,
        status: function () { return status || hook; }
    });
})(window);
