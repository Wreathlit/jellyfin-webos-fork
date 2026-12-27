/* global window */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime;
    var STREAM = '#EXT-X-STREAM-INF:';
    var MAIN10 = /^"(?:hvc1|hev1)\.2\.[\w.]+(?:,(?:mp4a\.[\w.]+|ac-3|ec-3|opus|flac|alac))?"$/i;

    // Read complete attributes. Commas inside CODECS and quoted group names
    // are data, even when followed by something that looks like another key.
    function attributes(text) {
        if (/,$/.test(text)) return null;
        var fields = Object.create(null);
        while (text) {
            var field = /^([A-Z0-9-]+)=("[^"]*"|[^",\s]+)(?:,|$)/.exec(text);
            if (!field || fields[field[1]] !== undefined) return null;
            fields[field[1]] = field[2];
            text = text.slice(field[0].length);
        }
        return fields;
    }

    // Jellyfin binds names case-insensitively. Compare decoded parameters,
    // but never rebuild the child query or append the master's credentials.
    function parameters(url) {
        var values = Object.create(null);
        var valid = true;
        url.searchParams.forEach(function (value, name) {
            name = name.toLowerCase();
            if (values[name] !== undefined) valid = false;
            values[name] = value;
        });
        return valid ? values : null;
    }

    function canCopy(query) {
        return (query.allowvideostreamcopy === undefined || /^(true|1)$/i.test(query.allowvideostreamcopy))
            && !/^(false|0)$/i.test(query.enableautostreamcopy)
            && !/^(encode|hls)$/i.test(query.subtitlemethod)
            && (/^copy$/i.test(query.videocodec) || /(^|,)(hevc|h265)(,|$)/i.test(query.videocodec));
    }

    function sameRequest(master, child) {
        // The server may narrow AudioCodec (e.g. aac,ac3 to aac) or
        // re-encode the query when generating the child URL.
        var keys = ['mediasourceid', 'playsessionid', 'deviceid', 'livestreamid',
            'audiostreamindex', 'subtitlestreamindex', 'subtitlemethod', 'starttimeticks',
            'videobitrate', 'audiobitrate', 'transcodereasons', 'segmentcontainer', 'api_key', 'apikey'];
        for (var i = 0; i < keys.length; i++) {
            if (master[keys[i]] !== child[keys[i]]) return false;
        }
        return true;
    }

    function select(masterUrl, text) {
        if (!text || typeof text !== 'string' || typeof masterUrl !== 'string') return null;
        var lines = text.trim().split(/\r?\n/);
        if (lines[0] !== '#EXTM3U') return null;

        try {
            var master = new window.URL(masterUrl);
            if (!/^https?:$/.test(master.protocol) || master.username || master.password
                || !/\/videos\/[^/]+\/master\.m3u8$/i.test(master.pathname)) return null;
            var path = new window.URL('main.m3u8', master).pathname;
            var request = parameters(master);
            if (!request || !canCopy(request)) return null;

            // G6 received one HEVC Main 10 PQ stream and one or more forced
            // SDR encodes at the same bandwidth. Leave genuine ABR ladders,
            // separate audio/video renditions and ambiguous masters alone.
            var selected = null;
            var forcedSdr = false;
            var bandwidth = null;
            for (var i = 1; i < lines.length; i++) {
                var line = lines[i].trim();
                if (!line) continue;
                if (line.charAt(0) !== '#') return null;
                if (line.indexOf(STREAM) !== 0) continue;
                var attrs = attributes(line.slice(STREAM.length));
                if (!attrs || attrs.AUDIO || attrs.VIDEO || !/^[1-9]\d*$/.test(attrs.BANDWIDTH)
                    || (bandwidth && attrs.BANDWIDTH !== bandwidth)) return null;
                bandwidth = attrs.BANDWIDTH;

                var uri = lines[++i];
                if (!uri || /[\s\\#]/.test(uri)) return null;
                var child = new window.URL(uri, master);
                if (child.origin !== master.origin || child.pathname !== path
                    || child.username || child.password) return null;
                var query = parameters(child);
                if (!query || !sameRequest(request, query)) return null;

                if (attrs['VIDEO-RANGE'] === 'SDR' && /^(false|0)$/i.test(query.allowvideostreamcopy)) {
                    forcedSdr = true;
                } else if (!selected && attrs['VIDEO-RANGE'] === 'PQ' && MAIN10.test(attrs.CODECS) && canCopy(query)) {
                    selected = child.href;
                } else {
                    return null;
                }
            }
            return forcedSdr ? selected : null;
        } catch (error) {
            // A malformed URI must leave the original master playable.
            return null;
        }
    }

    Runtime.define('playback.hdrHlsPlaylist', {
        acceptsMaster: function (master) {
            var request = parameters(master);
            return !!request && canCopy(request);
        },
        select: select
    });
})(window);
