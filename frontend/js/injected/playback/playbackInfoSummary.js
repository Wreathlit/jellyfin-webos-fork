/* global window */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime;
    var patches = Runtime.get('playback.playbackInfoPatches');
    var hdr = Runtime.get('playback.hdrDecisions');
    var mediaStreams = Runtime.get('core.mediaStreams');
    var toArray = Runtime.toArray;

    function getBitmapSubtitleFormat(stream) {
        // A bitmap codec is a useful diagnostic hint when Type is missing.
        if (!stream || (mediaStreams.hasDeclaredStreamType(stream) && !mediaStreams.isSubtitleMediaStream(stream))) {
            return null;
        }
        var codec = stream.Codec || stream.codec || stream.Format || stream.format || '';
        codec = codec.toString().toLowerCase();
        if (codec === 'pgssub' || codec === 'pgs' || codec === 'hdmv_pgs_subtitle') {
            return 'pgssub';
        }

        if (codec === 'vobsub' || codec === 'dvdsub' || codec === 'dvd_subtitle') {
            return 'vobsub';
        }

        return null;
    }

    function getVideoStreamDiagnostic(selectedSource) {
        // VideoProfileNotSupported and friends are decided from these exact
        // fields, so print them next to the reason instead of guessing.
        if (!selectedSource) {
            return 'none';
        }

        var streams = toArray(selectedSource.MediaStreams || selectedSource.mediaStreams);
        for (var i = 0; i < streams.length; i++) {
            var stream = streams[i];
            if (!mediaStreams.isVideoMediaStream(stream)) {
                continue;
            }

            var parts = [(stream.Codec || stream.codec || '?').toString()];
            parts.push((stream.Profile || stream.profile || '?').toString());
            var bitDepth = stream.BitDepth || stream.bitDepth;
            parts.push(bitDepth ? bitDepth.toString() + 'bit' : '?bit');
            var level = stream.Level || stream.level;
            parts.push(level ? 'L' + level.toString() : 'L?');
            return parts.join('/');
        }

        return 'novideo';
    }

    function getTranscodeReasonsDiagnostic(selectedSource) {
        // Jellyfin puts the decision it actually made in the transcoding URL, so
        // this is the authoritative answer to "why is this transcoding".
        if (!selectedSource) {
            return 'none';
        }

        var transcodingUrl = selectedSource.TranscodingUrl || selectedSource.transcodingUrl;
        if (!transcodingUrl) {
            return 'direct';
        }

        var reasons = patches.getQueryParameterValue(transcodingUrl, 'TranscodeReasons');
        return reasons || 'unlisted';
    }

    function formatBitmapSubtitleDeliverySummary(stream) {
        var method = (stream.DeliveryMethod || stream.deliveryMethod || '?').toString();
        var flags = [];
        if (stream.DeliveryUrl || stream.deliveryUrl) {
            flags.push('u');
        }
        if (stream.SupportsExternalStream || stream.supportsExternalStream) {
            flags.push('x');
        }
        if (stream.IsExternal || stream.isExternal) {
            flags.push('e');
        }
        return method + (flags.length ? '/' + flags.join('') : '');
    }

    function getPgsSubtitleDeliveryDiagnostic(selectedSource) {
        if (!selectedSource) {
            return 'none';
        }

        var streams = toArray(selectedSource.MediaStreams || selectedSource.mediaStreams);
        var pgsCount = 0;
        var summary = 'no-pgs';
        var vobSubCount = 0;
        var vobSubSummary = '';
        for (var j = 0; j < streams.length; j++) {
            var stream = streams[j];
            var subtitleFormat = getBitmapSubtitleFormat(stream);
            if (subtitleFormat === 'pgssub') {
                pgsCount++;
                if (pgsCount === 1) {
                    summary = formatBitmapSubtitleDeliverySummary(stream);
                }
                continue;
            }
            if (subtitleFormat === 'vobsub') {
                vobSubCount++;
                if (vobSubCount === 1) {
                    vobSubSummary = 'vobsub:' + formatBitmapSubtitleDeliverySummary(stream);
                }
            }
        }

        if (pgsCount > 1) {
            summary += ' x' + pgsCount.toString();
        } else if (!pgsCount && vobSubCount > 0) {
            summary = vobSubCount > 1 ? vobSubSummary + ' x' + vobSubCount.toString() : vobSubSummary;
        }

        return summary;
    }

    function summarize(payload, id, reason) {
        var source = hdr.getSelectedPlaybackInfoMediaSource(payload, id);
        // Keep only a compact decision until fullscreen or a matching
        // media-session update. Never retain the full MediaStreams payload.
        return {
            reason: reason,
            hint: hdr.getDynamicRangeHintFromPlaybackInfoPayload(payload, id),
            delivery: hdr.getPlaybackVideoDeliveryFromPlaybackInfoPayload(payload, id),
            transcodingUrl: source && (source.TranscodingUrl || source.transcodingUrl),
            pgs: getPgsSubtitleDeliveryDiagnostic(source),
            reasons: getTranscodeReasonsDiagnostic(source),
            video: getVideoStreamDiagnostic(source)
        };
    }

    Runtime.define('playback.playbackInfoSummary', { summarize: summarize });
})(window);
