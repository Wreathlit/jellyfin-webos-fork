/* global window */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime;
    var patches = Runtime.get('playback.playbackInfoPatches');
    var hdr = Runtime.get('playback.hdrDecisions');
    var summary = Runtime.get('playback.playbackInfoSummary');
    var PlaybackState = {
        IDLE: 'idle',
        PLAYING: 'playing',
        EXITING: 'exiting'
    };

    function matchesPlayback(request, itemId, sourceId) {
        return !!request && (!itemId || !request.itemId || request.itemId === itemId)
            && (!sourceId || !request.sourceId || request.sourceId === sourceId);
    }

    function create() {
        // Keep one active request and at most one candidate for the next title
        // or version. Object identity distinguishes replays of the same URL.
        var playback = { state: PlaybackState.IDLE, itemId: null, sourceId: null, request: null, prefetch: null };

        function transition(next, reason) {
            var previous = playback.state;
            // An explicit exit can precede fullscreen. The old title's exit timer
            // can fire after the next lookup, so it must leave that lookup intact.
            var explicitExit = next !== PlaybackState.PLAYING && reason !== 'exit-timeout';
            if (explicitExit) playback.request = null;
            if (next !== previous) {
                playback.state = next;
                if (next === PlaybackState.IDLE) {
                    playback.itemId = null;
                    playback.sourceId = null;
                }
                // Only a resolved prefetch may cross the playback boundary.
                if (next !== PlaybackState.PLAYING && playback.prefetch) {
                    if (!playback.prefetch.pending) playback.prefetch = null;
                    else if (previous === PlaybackState.PLAYING) playback.prefetch.fromPreviousPlay = true;
                }
            }
            return { previous: previous, explicitExit: explicitExit };
        }

        function acceptsNextItem(itemId, sourceId) {
            return itemId && (itemId !== playback.itemId || (sourceId && playback.sourceId !== sourceId))
                && (!playback.request || matchesPlayback(playback.request, itemId, sourceId));
        }

        function selectItem(itemId, sourceId) {
            var itemChanged = playback.itemId !== itemId;
            // A sparse update can omit the source without switching versions.
            if (!itemChanged && (!sourceId || playback.sourceId === sourceId)) return;

            var switching = !!playback.itemId && (itemChanged || !!playback.sourceId);
            playback.itemId = itemId;
            playback.sourceId = sourceId;
            if (!matchesPlayback(playback.request, itemId, sourceId)) {
                playback.request = matchesPlayback(playback.prefetch, itemId, sourceId) ? playback.prefetch : null;
                playback.prefetch = null;
            } else if (playback.prefetch && playback.prefetch.fromPreviousPlay && playback.prefetch.itemId !== itemId) {
                // A different title won the handoff. Release the old candidate
                // and its request headers, keeping alternatives from this play.
                playback.prefetch = null;
            }
            return { switching: switching, itemChanged: itemChanged };
        }

        function beginRequest(url) {
            var request = {
                itemId: patches.extractItemIdFromPlaybackInfoUrl(url),
                sourceId: patches.getQueryParameterValue(url, 'MediaSourceId'),
                url: url,
                sessionFetchInit: null,
                pending: null
            };
            if (playback.state === PlaybackState.PLAYING && !matchesPlayback(request, playback.itemId, playback.sourceId)) {
                // Requesting the next episode must not cancel the active HLS probe.
                playback.prefetch = request;
            } else {
                // The picker can query two candidates before telling us which
                // one it selected. Keep a completed alternative for that event.
                if (playback.state !== PlaybackState.PLAYING && playback.request && playback.request.pending
                    && !matchesPlayback(playback.request, request.itemId, request.sourceId)) {
                    playback.prefetch = playback.request;
                } else if (matchesPlayback(playback.prefetch, request.itemId, request.sourceId)) {
                    playback.prefetch = null;
                }
                if (playback.state === PlaybackState.PLAYING && !request.sourceId) request.sourceId = playback.sourceId;
                playback.request = request;
            }
            return request;
        }

        function activePlaybackItemId() {
            return playback.itemId || (playback.request && playback.request.itemId);
        }

        function completeRequest(payload, request, reason) {
            if (!request || (request !== playback.request && request !== playback.prefetch)) return;
            var id = hdr.getSelectedMediaSourceId(payload) || request.sourceId;
            if (!id && playback.itemId === request.itemId) id = playback.sourceId;
            request.sourceId = id;
            request.pending = summary.summarize(payload, id, reason);
            if (request !== playback.request) return;
            if (playback.state === PlaybackState.PLAYING && !matchesPlayback(request, playback.itemId, playback.sourceId)) {
                playback.prefetch = request;
                playback.request = null;
                return;
            }
            return true;
        }

        function takePending() {
            var request = playback.request;
            if (playback.state !== PlaybackState.PLAYING || !request || !request.pending) return null;
            var info = request.pending;
            request.pending = null;
            return info;
        }

        return {
            get state() { return playback.state; },
            get itemId() { return playback.itemId; },
            get sourceId() { return playback.sourceId; },
            get request() { return playback.request; },
            activeItemId: activePlaybackItemId,
            transition: transition,
            acceptsNextItem: acceptsNextItem,
            selectItem: selectItem,
            beginRequest: beginRequest,
            completeRequest: completeRequest,
            takePending: takePending
        };
    }

    Runtime.define('playback.sessionState', { states: PlaybackState, create: create });
})(window);
