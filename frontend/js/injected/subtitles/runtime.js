/* global window */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime;
    var scriptPatches = Runtime.get('subtitles.scriptPatches');
    var scriptLoader = Runtime.get('subtitles.scriptLoader');
    var pgs = Runtime.get('subtitles.pgsRuntime');
    var ass = Runtime.get('subtitles.assRuntime');
    var workerInterceptionInitialized = false;
    var deps = {
        patchNativePlayer: null,
        getDisableAssRenderAhead: function () { return true; },
        getAssTimeSyncFixEnabled: function () { return true; },
        getPgsForceMainThread: function () { return true; },
        getPgsPatchObjectReuse: function () { return true; },
        isDuringPlaybackScriptWindow: function () { return false; },
        onLegacyPgsVisibilityChanged: function () {},
        debugLog: function () {},
        warnLog: function () {}
    };

    // Keep the same callbacks object for settings and hooks installed once.
    pgs.init(deps);
    ass.init(deps);
    function init(options) {
        if (!options) return;
        Object.keys(deps).forEach(function (name) {
            if (options[name]) deps[name] = options[name];
        });
    }

    // A Web player chunk can contain both libbitsub and native HDR HLS.
    // Apply the transforms in order to the same download and insert it once.
    function patchSubtitleRendererScriptText(text, url) {
        var result = scriptPatches.patchSubtitleRendererScriptText(text, {
            forceMainThread: !!deps.getPgsForceMainThread(),
            patchObjectReuse: !!deps.getPgsPatchObjectReuse(),
            url: url || ''
        });
        if (!result || result.text === undefined) {
            return text;
        }

        pgs.recordPatch(result, url);
        ass.recordPatch(result.ass, url);
        return deps.patchNativePlayer ? deps.patchNativePlayer(result.text) : result.text;
    }

    function initScriptInterception() {
        scriptLoader.install(deps, {
            inspectStandalone: pgs.inspectStandalone,
            onCandidate: pgs.noteScriptUrl,
            onInspected: pgs.retireScriptHint,
            transform: patchSubtitleRendererScriptText
        });
    }

    function initWorkerInterception() {
        if (workerInterceptionInitialized || !window.Worker || !window.Worker.prototype || !window.Worker.prototype.postMessage) {
            return;
        }
        workerInterceptionInitialized = true;

        var originalPostMessage = window.Worker.prototype.postMessage;
        var originalTerminate = window.Worker.prototype.terminate;
        if (originalPostMessage.__webOsAssWorkerHooked) {
            return;
        }

        // Octopus subscribes to messages before it posts worker-init.
        // Preserve native construction, options and subclass prototypes.
        if (typeof Proxy === 'function' && typeof Reflect !== 'undefined' && Reflect.construct) {
            window.Worker = new Proxy(window.Worker, {
                construct: function (target, args, newTarget) {
                    var worker = Reflect.construct(target, args, newTarget);
                    ass.prepareWorker(worker, args[0], originalPostMessage);
                    return worker;
                }
            });
        }

        var patchedPostMessage = function () {
            var message = arguments.length ? arguments[0] : null;
            if (pgs.interceptWorkerInit(this, message, originalPostMessage)) return;
            var patchedMessage = ass.patchWorkerMessage(this, message);
            var args = arguments;
            if (patchedMessage !== message) {
                args = Array.prototype.slice.call(arguments);
                args[0] = patchedMessage;
            }
            var patchedResult = originalPostMessage.apply(this, args);
            ass.afterPost(this, message, originalPostMessage);
            return patchedResult;
        };
        patchedPostMessage.__webOsAssWorkerHooked = true;
        patchedPostMessage.__webOsOriginalPostMessage = originalPostMessage;
        window.Worker.prototype.postMessage = patchedPostMessage;

        if (originalTerminate && !originalTerminate.__webOsAssWorkerHooked) {
            var patchedTerminate = function () {
                pgs.terminateWorker(this);
                ass.terminateWorker(this);
                return originalTerminate.apply(this, arguments);
            };
            patchedTerminate.__webOsAssWorkerHooked = true;
            patchedTerminate.__webOsOriginalTerminate = originalTerminate;
            window.Worker.prototype.terminate = patchedTerminate;
        }
    }

    function resetTimingState(reason, itemId, sourceId) {
        pgs.resetTimingState(itemId, sourceId);
        ass.resetTimingState();
        deps.debugLog('Reset subtitle timing state (' + reason + ')');
    }

    function getDiagnostics() {
        return Object.assign(ass.getDiagnostics(), pgs.getDiagnostics());
    }

    Runtime.define('subtitles.runtime', {
        init: init,
        syncAssRendererOptions: ass.syncAssRendererOptions,
        syncMonotonicMediaTimeHelper: pgs.syncMonotonicMediaTimeHelper,
        syncPgsAsyncStatsHelper: pgs.syncPgsAsyncStatsHelper,
        syncPgsMainThreadStatsHelper: pgs.syncPgsMainThreadStatsHelper,
        syncPgsRenderGuard: pgs.syncPgsRenderGuard,
        syncPgsRendererOptions: pgs.syncPgsRendererOptions,
        initScriptInterception: initScriptInterception,
        initWorkerInterception: initWorkerInterception,
        resetTimingState: resetTimingState,
        shouldShowLegacyPgsFeatures: pgs.shouldShowLegacyPgsFeatures,
        getDiagnostics: getDiagnostics
    });
})(window);
