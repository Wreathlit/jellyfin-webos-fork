/* global window */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime;
    var patches = Runtime.get('playback.playbackInfoPatches');
    var hdr = Runtime.get('playback.hdrDecisions');
    var PlaybackState = Runtime.get('playback.sessionState').states;
    var networkHooks = Runtime.get('playback.networkHooks');
    var toArray = Runtime.toArray;

    function getPlaybackSessionDeviceId(transcodingUrl) {
        var deviceId = patches.getQueryParameterValue(transcodingUrl, 'DeviceId')
            || patches.getQueryParameterValue(transcodingUrl, 'deviceId');
        if (!deviceId && window.AppInfo) {
            deviceId = window.AppInfo.deviceId || window.AppInfo.DeviceId;
        }
        return deviceId ? deviceId.toString() : null;
    }

    function buildPlaybackSessionsUrl(playbackInfoUrl, deviceId) {
        if (!playbackInfoUrl || typeof playbackInfoUrl !== 'string') {
            return null;
        }

        var hashIndex = playbackInfoUrl.indexOf('#');
        var withoutHash = hashIndex === -1 ? playbackInfoUrl : playbackInfoUrl.substring(0, hashIndex);
        var queryIndex = withoutHash.indexOf('?');
        var path = queryIndex === -1 ? withoutHash : withoutHash.substring(0, queryIndex);
        var itemsIndex = path.toLowerCase().lastIndexOf('/items/');
        if (itemsIndex === -1) {
            return null;
        }

        var sessionUrl = path.substring(0, itemsIndex) + '/Sessions';
        var query = [];
        if (deviceId) {
            query.push('DeviceId=' + encodeURIComponent(deviceId));
        }

        // Some older/custom Jellyfin Web builds authenticate API requests with
        // an ApiKey/api_key query value instead of an Authorization header.
        // Jellyfin 12 disables legacy `api_key` by default while still
        // accepting `ApiKey` (accepted by Jellyfin 10.x too), so preserve only
        // that credential under `ApiKey`.
        var apiKey = patches.getQueryParameterValue(playbackInfoUrl, 'ApiKey')
            || patches.getQueryParameterValue(playbackInfoUrl, 'api_key');
        if (apiKey) {
            query.push('ApiKey=' + encodeURIComponent(apiKey));
        }
        return sessionUrl + (query.length ? '?' + query.join('&') : '');
    }

    function getSessionObjectValue(value, names) {
        if (!value || typeof value !== 'object') {
            return null;
        }
        for (var i = 0; i < names.length; i++) {
            if (Object.prototype.hasOwnProperty.call(value, names[i])) {
                return value[names[i]];
            }
        }
        return null;
    }

    function findCurrentPlaybackSession(payload, probe, playback) {
        var sessions = toArray(payload);
        if (!sessions.length && payload && typeof payload === 'object') {
            sessions = toArray(payload.Items || payload.items);
        }

        var expectedItemId = probe && probe.itemId
            ? probe.itemId.toString()
            : playback.activeItemId();
        var expectedMediaSourceId = probe && probe.mediaSourceId
            ? probe.mediaSourceId.toString()
            : playback.sourceId;
        var expectedDeviceId = probe && probe.deviceId
            ? probe.deviceId.toString()
            : getPlaybackSessionDeviceId(null);
        var best = null;
        var bestScore = -1;

        for (var i = 0; i < sessions.length; i++) {
            var session = sessions[i];
            if (!session || typeof session !== 'object') {
                continue;
            }

            var nowPlayingItem = session.NowPlayingItem || session.nowPlayingItem || {};
            var sessionItemId = getSessionObjectValue(nowPlayingItem, ['Id', 'id']);
            var sessionDeviceId = getSessionObjectValue(session, ['DeviceId', 'deviceId']);
            var playState = session.PlayState || session.playState || {};
            var sessionMediaSourceId = getSessionObjectValue(playState, ['MediaSourceId', 'mediaSourceId'])
                || getSessionObjectValue(nowPlayingItem, ['MediaSourceId', 'mediaSourceId']);

            if (expectedItemId && (!sessionItemId || sessionItemId.toString() !== expectedItemId)) {
                continue;
            }
            if (expectedDeviceId && sessionDeviceId && sessionDeviceId.toString() !== expectedDeviceId) {
                continue;
            }
            if (expectedMediaSourceId
                && sessionMediaSourceId
                && sessionMediaSourceId.toString() !== expectedMediaSourceId) {
                continue;
            }

            var score = 0;
            if (expectedItemId && sessionItemId && sessionItemId.toString() === expectedItemId) {
                score += 8;
            }
            if (expectedDeviceId && sessionDeviceId && sessionDeviceId.toString() === expectedDeviceId) {
                score += 4;
            }
            if (expectedMediaSourceId
                && sessionMediaSourceId
                && sessionMediaSourceId.toString() === expectedMediaSourceId) {
                score += 2;
            }
            if (score > bestScore) {
                best = session;
                bestScore = score;
            }
        }

        return best;
    }

    function create(playback, setPlaybackVideoDelivery, debugLog) {
        var timers = [];
        var generation = 0;
        var issuedSessionRead = 0;
        var appliedSessionRead = 0;

        function reset() {
            generation++;
            stopTimers();
        }

        function stopTimers() {
            for (var i = 0; i < timers.length; i++) clearTimeout(timers[i]);
            timers = [];
        }

        function beginSessionRead() {
            if (playback.state !== PlaybackState.PLAYING) return null;
            return { generation: generation, order: ++issuedSessionRead };
        }

        function isCurrentSessionRead(read) {
            return read && playback.state === PlaybackState.PLAYING
                && read.generation === generation && read.order > appliedSessionRead;
        }

        function applyPlaybackSessionsPayload(payload, probe, reason, read) {
            if (!isCurrentSessionRead(read)) {
                return false;
            }

            var expectedItemId = probe && probe.itemId ? probe.itemId.toString() : null;
            var activeItemId = playback.activeItemId();
            if (expectedItemId && activeItemId && expectedItemId !== activeItemId.toString()) {
                return false;
            }

            var session = findCurrentPlaybackSession(payload, probe, playback);
            var delivery = hdr.getPlaybackVideoDeliveryFromSession(session);
            if (delivery === 'unknown') {
                return false;
            }
            appliedSessionRead = read.order;

            var transcodingInfo = session && (session.TranscodingInfo || session.transcodingInfo);
            var hasVideoDirect = !!(transcodingInfo
                && (Object.prototype.hasOwnProperty.call(transcodingInfo, 'IsVideoDirect')
                    || Object.prototype.hasOwnProperty.call(transcodingInfo, 'isVideoDirect')));
            // Authoritative exactly when the probe is done: the running session has
            // answered the question the probe was asking.
            var settled = hasVideoDirect || delivery === 'directplay' || delivery === 'directstream';
            setPlaybackVideoDelivery(delivery, (reason || 'sessions') + (hasVideoDirect ? '-is-video-direct' : '-play-method'), settled);
            if (settled) {
                // A newer request already in flight may still correct this verdict.
                stopTimers();
            }
            return true;
        }

        function runPlaybackSessionProbe(probe, scheduledGeneration) {
            if (!probe
                || scheduledGeneration !== generation
                || playback.state !== PlaybackState.PLAYING) {
                return;
            }

            var apiClient = window.ApiClient;
            if (apiClient && typeof apiClient.getSessions === 'function') {
                try {
                    var read = beginSessionRead();
                    var sessionsRequest = apiClient.getSessions({ deviceId: probe.deviceId });
                    if (sessionsRequest && typeof sessionsRequest.then === 'function') {
                        sessionsRequest.then(function (payload) {
                            applyPlaybackSessionsPayload(payload, probe, 'sessions-api-client', read);
                        }, function () {
                            if (isCurrentSessionRead(read)) {
                                networkHooks.fetchSessions(probe);
                            }
                        });
                        return;
                    }
                } catch (error) {
                    debugLog('ApiClient.getSessions failed:', error);
                }
            }

            networkHooks.fetchSessions(probe);
        }

        function schedule(context, info, confirmedDelivery) {
            reset();
            if (playback.state !== PlaybackState.PLAYING) return;
            // A contradictory prediction cannot replace a confirmed verdict.
            // Ask the running session again so its verdict can change.
            if (info.delivery !== 'transcode' && info.delivery !== 'unknown'
                && (!confirmedDelivery || confirmedDelivery === info.delivery)) return;

            var deviceId = getPlaybackSessionDeviceId(info.transcodingUrl);
            var probe = {
                itemId: playback.itemId,
                mediaSourceId: playback.sourceId,
                deviceId: deviceId,
                url: buildPlaybackSessionsUrl(context.url, deviceId),
                fetchInit: context.sessionFetchInit || { method: 'GET' }
            };
            var scheduledGeneration = generation;
            [750, 2500, 6000].forEach(function (delay) {
                timers.push(setTimeout(function () {
                    runPlaybackSessionProbe(probe, scheduledGeneration);
                }, delay));
            });
        }

        return {
            reset: reset,
            schedule: schedule,
            beginRead: beginSessionRead,
            isCurrentRead: isCurrentSessionRead,
            apply: applyPlaybackSessionsPayload
        };
    }

    Runtime.define('playback.sessionProbe', { create: create });
})(window);
