/* global window */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime;
    var createRateTracker = Runtime.createRateTracker;
    var cloneShallowObject = Runtime.cloneShallowObject;
    var assTimeSync = Runtime.get('subtitles.assTimeSync');
    var assWarmup = Runtime.get('subtitles.assWarmup');

    var ASS_RENDER_AHEAD_LIMIT_MIB = 0;
    var deps;
    var assScriptPatchCount = 0;
    var assScriptLastPatchInfo = 'none';
    var assWorkerTimeSyncClampCount = 0;
    var assWorkerVideoStates = new WeakMap();
    var assWorkerVideoMessagePatchCount = 0;
    var assWorkerVideoMessageDisplayCount = 0;
    var assWorkerVideoMessageRateTracker = createRateTracker();

    function syncAssRendererOptions() {
        window.WebOSAssRendererOptions = {
            limitRenderAhead: !!deps.getDisableAssRenderAhead(),
            renderAheadMiB: ASS_RENDER_AHEAD_LIMIT_MIB
        };
    }

    function recordPatch(ass, url) {
        if (ass && ass.patched) {
            assScriptPatchCount++;
            assScriptLastPatchInfo = 'patched ' + (url || 'script');
            deps.debugLog('Patched ASS renderer script:', url || 'inline');
        }

        if (ass && ass.mayPatch && !ass.patched) {
            // Only a diagnostic: mayPatch means the script mentions renderAhead,
            // which any chunk carrying the option does, not that this one was
            // supposed to match. Warning unconditionally turned every such chunk
            // into a permanent scary line in the console.
            deps.debugLog('ASS renderAhead patch did not match ' + (url || 'script')
                + ': the option is present but not in a form this patches');
        }
    }

    function isAssWorkerInitMessage(message) {
        if (!message || typeof message !== 'object' || message.target !== 'worker-init') {
            return false;
        }

        return message.renderMode === 'wasm-blend'
            || message.renderMode === 'js-blend'
            || message.renderMode === 'lossy'
            || typeof message.subUrl === 'string'
            || typeof message.subContent === 'string'
            || typeof message.targetFps !== 'undefined'
            || typeof message.libassMemoryLimit !== 'undefined'
            || typeof message.libassGlyphLimit !== 'undefined';
    }

    function markAssWorker(worker) {
        try {
            worker.__webOsAssWorker = true;
        } catch (error) {
            // Ignore non-extensible worker objects.
        }
    }

    function unmarkAssWorker(worker) {
        try {
            worker.__webOsAssWorker = false;
        } catch (error) {
            // Ignore non-extensible worker objects.
        }
    }

    function isKnownAssWorker(worker) {
        return !!(worker && worker.__webOsAssWorker);
    }

    function getAssWorkerVideoStateEntry(worker) {
        var entry = assWorkerVideoStates.get(worker);
        if (entry) {
            return entry;
        }

        entry = {
            lastPostedCurrentTime: null,
            lastPostedAt: 0,
            lastPostedPaused: true,
            lastPostedRate: 1
        };
        assWorkerVideoStates.set(worker, entry);
        return entry;
    }

    function updateAssWorkerVideoMessageStats(now) {
        var assMsgRate = assWorkerVideoMessageRateTracker.record(now);
        if (assMsgRate !== null) {
            assWorkerVideoMessageDisplayCount = assMsgRate;
        }
    }

    function patchWorkerMessage(worker, message) {
        if (isAssWorkerInitMessage(message)) {
            markAssWorker(worker);
            return message;
        }
        if (!isKnownAssWorker(worker) || !message || typeof message !== 'object' || message.target !== 'video') {
            return message;
        }

        var entry = getAssWorkerVideoStateEntry(worker);
        var now = Date.now();
        var patched = message;
        var timeSample = assTimeSync.evaluateVideoTimeSample(entry, message, now, {
            enabled: !!deps.getAssTimeSyncFixEnabled()
        });

        updateAssWorkerVideoMessageStats(now);

        if (timeSample.hasCurrentTime) {
            if (timeSample.clamped) {
                patched = cloneShallowObject(message);
                patched.currentTime = timeSample.currentTime;
                assWorkerTimeSyncClampCount++;
                assWorkerVideoMessagePatchCount++;
            }

            entry.lastPostedCurrentTime = timeSample.currentTime;
            entry.lastPostedAt = now;
            // Tracks how long the clamp has been holding continuously so it can
            // resync instead of carrying a lead forever.
            entry.clampRunStartedAt = timeSample.clampRunStartedAt || 0;
        } else if (timeSample.resetAnchor) {
            // A control-only pause/rate change has no authoritative switch
            // timestamp. Let the next real time sample establish a new anchor
            // instead of applying the new clock slope to the previous period.
            entry.lastPostedCurrentTime = null;
            entry.lastPostedAt = now;
            entry.clampRunStartedAt = 0;
        }

        entry.lastPostedPaused = timeSample.isPaused;
        entry.lastPostedRate = timeSample.rate;

        return patched;
    }

    function forgetWorker(worker) {
        unmarkAssWorker(worker);
        assWorkerVideoStates.delete(worker);
    }

    function afterPost(worker, message, post) {
        if (!isKnownAssWorker(worker)) return;
        // A time-sync prediction can advance even when the source clock is
        // stalled. Only the original message can authorize warmup.
        assWarmup.observe(worker, message, post);
        if (message && message.target === 'destroy') {
            // The warmup listener must still consume any private replies.
            forgetWorker(worker);
        }
    }

    function terminateWorker(worker) {
        assWarmup.detach(worker);
        forgetWorker(worker);
    }

    function resetTimingState() {
        assWorkerVideoStates = new WeakMap();
    }

    function getDiagnostics() {
        return {
            assScriptPatchCount: assScriptPatchCount,
            assScriptLastPatchInfo: assScriptLastPatchInfo,
            assWorkerVideoMessagePatchCount: assWorkerVideoMessagePatchCount,
            assWorkerVideoMessageDisplayCount: assWorkerVideoMessageDisplayCount,
            assWorkerTimeSyncClampCount: assWorkerTimeSyncClampCount,
            assWarmup: assWarmup.status(),
            assTimeSyncFixEnabled: !!deps.getAssTimeSyncFixEnabled()
        };
    }

    Runtime.define('subtitles.assRuntime', {
        init: function (options) { deps = options; },
        syncAssRendererOptions: syncAssRendererOptions,
        recordPatch: recordPatch,
        prepareWorker: assWarmup.prepare,
        patchWorkerMessage: patchWorkerMessage,
        afterPost: afterPost,
        terminateWorker: terminateWorker,
        resetTimingState: resetTimingState,
        getDiagnostics: getDiagnostics
    });
})(window);
