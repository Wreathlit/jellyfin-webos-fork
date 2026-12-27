/* global window */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime;
    var urls = Runtime.get('core.urls');
    var createRateTracker = Runtime.createRateTracker;
    var cloneShallowObject = Runtime.cloneShallowObject;
    var findActiveVideo = Runtime.findActiveVideo;
    var scriptPatches = Runtime.get('subtitles.scriptPatches');

    var PGS_BACKWARD_TOLERANCE_SECONDS = 0.03;
    var PGS_SEEK_BACK_SECONDS = 0.75;
    var LIBBITSUB_GLUE_FETCH_TIMEOUT_MS = 8000;
    var deps;
    var monotonicMediaTimeEntries = [];
    var pgsScriptPatchCount = 0;
    var pgsScriptTimePatchCount = 0;
    var pgsScriptAsyncPatchCount = 0;
    var pgsScriptRenderPatchCount = 0;
    var pgsScriptMainThreadPatchCount = 0;
    var pgsScriptObjectPatchCount = 0;
    var pgsScriptModePatchCount = 0;
    var pgsRendererBackend = 'unknown';
    var libbitsubPgsLoad = null;
    // The player and loader chunks stay installed across playback sessions.
    var libbitsubPatches = { player: '-', loader: '-', glue: '-' };
    var inspectLibbitsubDownloads = false;
    var libbitsubInitCleanups = new WeakMap();
    // How the current backend was classified: 'url' (script URL hint before the
    // content was fetched) or 'text' (actual bundle content). A URL-hint-only
    // libbitsub latch may be corrected by the fetched content.
    var pgsRendererBackendSource = '';
    // The script URL whose hint produced the current 'url' classification, so a
    // hint can be retired when its own script's content never confirms it.
    var pgsRendererBackendHintUrl = '';
    var pgsTimeSampleDisplayCount = 0;
    var pgsTimeClampCount = 0;
    var pgsTimeLastClampInfo = 'none';
    var pgsTimeBackwardCount = 0;
    var pgsTimeMaxBackwardMs = 0;
    var pgsAsyncRequestCount = 0;
    var pgsAsyncDrawCount = 0;
    var pgsAsyncStaleDropCount = 0;
    var pgsAsyncLastInfo = 'none';
    var pgsRenderRequestCount = 0;
    var pgsRenderPostCount = 0;
    var pgsRenderBackwardCount = 0;
    var pgsRenderDropCount = 0;
    var pgsRenderLastInfo = 'none';
    var pgsMainThreadRequestCount = 0;
    var pgsMainThreadDrawCount = 0;
    var pgsMainThreadDropCount = 0;
    var pgsMainThreadLastInfo = 'none';

    var pgsTimeSampleRateTracker = createRateTracker();

    function findMonotonicMediaTimeEntry(video, namespace) {
        for (var i = 0; i < monotonicMediaTimeEntries.length; i++) {
            var entry = monotonicMediaTimeEntries[i];
            if (entry.video === video && entry.namespace === namespace) {
                return entry;
            }
        }
        return null;
    }

    function getMonotonicMediaTimeEntry(video, namespace) {
        var entry = findMonotonicMediaTimeEntry(video, namespace);
        if (entry) {
            return entry;
        }

        entry = {
            video: video,
            namespace: namespace,
            lastTime: null,
            lastUpdatedAt: 0
        };
        monotonicMediaTimeEntries.push(entry);
        return entry;
    }

    function shouldBypassMonotonicMediaTimeClamp(video) {
        return !!(video && (video.seeking || video.paused || video.ended));
    }

    function updatePgsTimeSampleStats(now) {
        var pgsRate = pgsTimeSampleRateTracker.record(now);
        if (pgsRate !== null) {
            pgsTimeSampleDisplayCount = pgsRate;
        }
    }

    function trackMonotonicMediaTime(video, namespace, rawTime) {
        if (typeof rawTime !== 'number' || isNaN(rawTime) || !video) {
            return rawTime;
        }

        namespace = namespace || 'default';
        var now = Date.now();
        if (namespace === 'pgs') {
            updatePgsTimeSampleStats(now);
        }

        var entry = getMonotonicMediaTimeEntry(video, namespace);
        var nextTime = rawTime;
        if (typeof entry.lastTime === 'number' && rawTime < entry.lastTime) {
            var backwardsBy = entry.lastTime - rawTime;
            var backwardsInfo = 'none';
            if (namespace === 'pgs') {
                var backwardsMs = Math.round(backwardsBy * 1000);
                pgsTimeBackwardCount++;
                pgsTimeMaxBackwardMs = Math.max(pgsTimeMaxBackwardMs, backwardsMs);
                backwardsInfo = backwardsMs.toString() + 'ms';
            }
            if (rawTime + PGS_BACKWARD_TOLERANCE_SECONDS < entry.lastTime
                && !shouldBypassMonotonicMediaTimeClamp(video)
                && backwardsBy < PGS_SEEK_BACK_SECONDS) {
                nextTime = entry.lastTime;
                if (namespace === 'pgs') {
                    pgsTimeClampCount++;
                    pgsTimeLastClampInfo = backwardsInfo;
                }
            }
        }

        entry.lastTime = nextTime;
        entry.lastUpdatedAt = now;
        return nextTime;
    }

    function syncMonotonicMediaTimeHelper() {
        window.WebOSMonotonicMediaTime = {
            get: trackMonotonicMediaTime
        };
    }

    function syncPgsAsyncStatsHelper() {
        window.WebOSPgsAsyncStats = {
            request: function (index) {
                pgsAsyncRequestCount++;
                pgsAsyncLastInfo = 'req=' + index;
            },
            draw: function (index) {
                pgsAsyncDrawCount++;
                pgsAsyncLastInfo = 'draw=' + index;
            },
            drop: function (index, latestIndex) {
                pgsAsyncStaleDropCount++;
                pgsAsyncLastInfo = 'drop=' + index + ' latest=' + latestIndex;
            }
        };
    }

    function syncPgsMainThreadStatsHelper() {
        window.WebOSPgsMainThreadStats = {
            request: function (index) {
                pgsMainThreadRequestCount++;
                pgsMainThreadLastInfo = 'req=' + index;
            },
            draw: function (index) {
                pgsMainThreadDrawCount++;
                pgsMainThreadLastInfo = 'draw=' + index;
            },
            drop: function (index, latestIndex) {
                pgsMainThreadDropCount++;
                pgsMainThreadLastInfo = 'drop=' + index + ' latest=' + latestIndex;
            }
        };
    }

    function syncPgsRendererOptions() {
        var options = window.WebOSPgsRendererOptions || {};
        options.forceMainThread = !!deps.getPgsForceMainThread();
        options.patchObjectReuse = !!deps.getPgsPatchObjectReuse();
        options.enableProgressiveLoad = enableProgressivePgsLoad;
        window.WebOSPgsRendererOptions = options;
    }

    function enableProgressivePgsLoad(renderer) {
        // libbitsub 1.11 publishes an index as it feeds the parser, but its
        // init() waits for the entire track before starting the frame loop.
        // Limit the workaround to instances with that streaming interface.
        if (!renderer || renderer.format !== 'pgs' || !renderer.streamingLoad
            || typeof renderer.applyPgsIndexState !== 'function'
            || typeof renderer.findCurrentIndex !== 'function'
            || typeof renderer.startRenderLoop !== 'function'
            || typeof renderer.onEvent !== 'function'
            || renderer.animationFrameId !== null || renderer.disposed !== false) {
            return renderer;
        }

        var start = renderer.startRenderLoop;
        var find = renderer.findCurrentIndex;
        var onEvent = renderer.onEvent;
        var dispose = renderer.dispose;
        var workerSession = null;
        var startedAt = Date.now();
        var load = { count: 0, firstMs: null, doneMs: null, failed: false, cancelled: false, worker: '-' };
        load.target = urls.getSubtitleTarget(renderer.subUrl);
        libbitsubPgsLoad = load;

        // init() awaits WASM and a timer before mounting and loading. Range
        // retries and prefetches can also resume after a track switch.
        function guardAfterDispose(name) {
            var original = renderer[name];
            if (typeof original !== 'function') return;
            renderer[name] = function () {
                if (!this.disposed) return original.apply(this, arguments);
            };
        }
        guardAfterDispose('createCanvas');
        guardAfterDispose('loadSubtitles');
        guardAfterDispose('loadPgsBuffer');
        guardAfterDispose('renderAtIndex');
        // The player retires its pending-load token before disposing a track.
        // A stale callback could otherwise resize the replacement renderer.
        guardAfterDispose('onLoaded');
        guardAfterDispose('onError');

        // beginPgs allocates before workerReady, and a range failure clears
        // useWorker without freeing that parser. Re-enable the vendor's
        // disposePgs path only for a session we saw this renderer start.
        if (typeof dispose === 'function') {
            var download = window.AbortController ? new window.AbortController() : null;
            if (download) renderer.__webOsPgsSignal = download.signal;
            renderer.dispose = function () {
                if (this.disposed) return;
                load.disposed = true;
                if (load.doneMs === null && !load.failed) load.cancelled = true;
                if (download) download.abort();
                if (workerSession && this.state && this.state.sessionId === workerSession) {
                    this.state.useWorker = true;
                    this.state.workerReady = true;
                }
                return dispose.apply(this, arguments);
            };
        }

        // The normal init() call after the final chunk must not schedule a
        // second rAF chain or resurrect a track discarded during the fetch.
        renderer.startRenderLoop = function () {
            if (!this.disposed && this.animationFrameId === null) {
                return start.call(this);
            }
        };

        function findIndexedCue(time) {
            var index = find.call(this, time);
            // The last partial cue has no known end. Holding it during a
            // forward seek would show old dialogue until the download caught up.
            if (index < 0 || index >= load.count - 1) {
                // seeked resets the index to -1 without clearing the canvas.
                if (this.lastRenderedIndex === -1 && this.lastRenderedData) {
                    this.lastRenderedIndex = null;
                }
                return -1;
            }
            return index;
        }

        renderer.onEvent = function (event) {
            if (!this.disposed && event) {
                if (event.type === 'indexed' && event.format === 'pgs' && event.metadata) {
                    load.count = event.metadata.cueCount;
                    if (event.partial === true && load.count > 1 && this.animationFrameId === null) {
                        this.findCurrentIndex = findIndexedCue;
                        this.startRenderLoop();
                    } else if (event.partial === false) {
                        this.findCurrentIndex = find;
                        load.doneMs = Date.now() - startedAt;
                    }
                } else if (event.type === 'worker-state') {
                    load.worker = event.fallback ? 'fallback' : event.ready ? 'ready' : 'starting';
                    if (event.enabled && event.sessionId) workerSession = event.sessionId;
                } else if (load.firstMs === null && (event.type === 'cue-change' || event.type === 'stats')) {
                    // An async frame can finish after the cue-change event.
                    // libbitsub updates currentCueMetadata without re-emitting it.
                    var cue = event.type === 'stats' ? this.currentCueMetadata : event.cue;
                    if (cue && cue.compositionCount > 0) load.firstMs = Date.now() - startedAt;
                } else if (event.type === 'error') {
                    load.failed = true;
                }
            }
            return onEvent.apply(this, arguments);
        };
        return renderer;
    }

    function createPgsRenderGuard() {
        var entries = [];

        function findEntry(renderer) {
            for (var i = 0; i < entries.length; i++) {
                if (entries[i].renderer === renderer) {
                    return entries[i];
                }
            }
            return null;
        }

        function getEntry(renderer) {
            var entry = findEntry(renderer);
            if (entry) {
                return entry;
            }

            entry = {
                renderer: renderer,
                lastIndex: null,
                lastVideoTime: null,
                lastUpdatedAt: 0
            };
            entries.push(entry);
            return entry;
        }

        return {
            request: function (renderer, index) {
                pgsRenderRequestCount++;
                if (typeof index !== 'number' || isNaN(index)) {
                    pgsRenderPostCount++;
                    pgsRenderLastInfo = 'post=' + index;
                    return true;
                }

                var entry = getEntry(renderer);
                var video = findActiveVideo();
                var videoTime = video && typeof video.currentTime === 'number' ? video.currentTime : null;
                var allowBackward = !!(video && (video.seeking || video.paused || video.ended));
                if (!allowBackward
                    && typeof videoTime === 'number'
                    && typeof entry.lastVideoTime === 'number'
                    && videoTime + PGS_SEEK_BACK_SECONDS < entry.lastVideoTime) {
                    allowBackward = true;
                }

                if (typeof entry.lastIndex === 'number' && index < entry.lastIndex) {
                    pgsRenderBackwardCount++;
                    pgsRenderLastInfo = 'back=' + index + '<' + entry.lastIndex;
                    if (!allowBackward) {
                        pgsRenderDropCount++;
                        return false;
                    }
                }

                entry.lastIndex = index;
                entry.lastVideoTime = videoTime;
                entry.lastUpdatedAt = Date.now();
                pgsRenderPostCount++;
                pgsRenderLastInfo = 'post=' + index;
                return true;
            }
        };
    }

    function syncPgsRenderGuard() {
        window.WebOSPgsRenderGuard = createPgsRenderGuard();
    }

    function resetTimingState(itemId, sourceId) {
        monotonicMediaTimeEntries = [];
        // A new renderer can start indexing before updateMediaSession.
        // With no recognizable URL, keep only a still-active renderer.
        var load = libbitsubPgsLoad;
        if (load && (!itemId || load.disposed || (load.target && !urls.matchesSubtitleTarget(load.target, itemId, sourceId)))) {
            libbitsubPgsLoad = null;
        }
        syncPgsRenderGuard();
    }

    function shouldShowLegacyPgsFeatures() {
        return scriptPatches.shouldShowLegacyPgsFeatures(pgsRendererBackend);
    }

    function retireUnconfirmedPgsRendererUrlHint(src, contentInspected) {
        if (!scriptPatches.shouldRetirePgsRendererUrlHint(contentInspected)) {
            return;
        }

        // A URL hint that its successfully fetched script content did not
        // confirm is noise. Fetch failure is not evidence against the hint: a
        // cross-origin script may execute even when XHR cannot read it.
        if (pgsRendererBackendSource === 'url' && pgsRendererBackendHintUrl === src) {
            var wasVisible = shouldShowLegacyPgsFeatures();
            pgsRendererBackend = 'unknown';
            pgsRendererBackendSource = '';
            pgsRendererBackendHintUrl = '';
            notifyLegacyPgsVisibility(wasVisible);
            deps.debugLog('Retired unconfirmed PGS renderer URL hint:', src);
        }
    }

    function setPgsRendererBackend(backend, reason, source) {
        if (!backend || backend === 'unknown') {
            return;
        }

        var libBitsub = scriptPatches.PGS_BACKEND_LIBBITSUB;
        var normalizedSource = source === 'url' ? 'url' : 'text';
        if (backend === pgsRendererBackend) {
            // Content that confirms the current backend hardens a URL-hint-only
            // classification. Without this the marker would stay 'url' forever
            // and keep the escape hatch below open, so an incidental libpgs
            // marker in some later bundle could still flip a confirmed
            // libbitsub away.
            if (pgsRendererBackendSource === 'url' && normalizedSource === 'text') {
                pgsRendererBackendSource = 'text';
                pgsRendererBackendHintUrl = '';
            }
            return;
        }

        // libbitsub is the Jellyfin 12 replacement. Once positively detected
        // from bundle content it wins over a stale or incidental libpgs marker
        // in another bundle. A URL-hint-only classification may still be
        // corrected by the fetched content of the same script.
        if (pgsRendererBackend === libBitsub && backend !== libBitsub
            && !(pgsRendererBackendSource === 'url' && normalizedSource === 'text')) {
            return;
        }

        var wasVisible = shouldShowLegacyPgsFeatures();
        pgsRendererBackend = backend;
        pgsRendererBackendSource = normalizedSource;
        pgsRendererBackendHintUrl = normalizedSource === 'url' ? (reason || '') : '';
        deps.debugLog('Detected PGS renderer backend:', backend, reason || 'script');

        notifyLegacyPgsVisibility(wasVisible);
    }

    function notifyLegacyPgsVisibility(wasVisible) {
        var visible = shouldShowLegacyPgsFeatures();
        if (visible !== wasVisible) deps.onLegacyPgsVisibilityChanged(visible);
    }

    function noteScriptUrl(src) {
        setPgsRendererBackend(scriptPatches.detectPgsRendererBackend('', src), src, 'url');
    }

    function isStandaloneLibbitsubScriptUrl(src) {
        if (!src || typeof src !== 'string') {
            return false;
        }

        var normalizedSrc = src.toLowerCase();
        if (normalizedSrc.indexOf('libbitsub') === -1) {
            return false;
        }

        // Combined bundles (e.g. htmlVideoPlayer, ASS/jassub, or legacy libpgs
        // chunks) must still be inspected so their patches can run.
        return normalizedSrc.indexOf('libass') === -1
            && normalizedSrc.indexOf('jassub') === -1
            && normalizedSrc.indexOf('libpgs') === -1
            && !/(^|[\/._-])ass([\/._-]|$)/.test(normalizedSrc)
            && normalizedSrc.indexOf('htmlvideoplayer') === -1
            && normalizedSrc.indexOf('html-video-player') === -1
            && normalizedSrc.indexOf('octopus') === -1;
    }

    // Return null for chunks that still need the normal inspection heuristics.
    function inspectStandalone(src) {
        if (isConfirmedLibbitsub() && isStandaloneLibbitsubScriptUrl(src)) {
            // Only the recognized player needs the vendor's download cleanup.
            return inspectLibbitsubDownloads;
        }
        return null;
    }

    function isConfirmedLibbitsub() {
        return pgsRendererBackend === scriptPatches.PGS_BACKEND_LIBBITSUB && pgsRendererBackendSource === 'text';
    }

    function recordPatch(result, url) {
        setPgsRendererBackend(result.pgsBackend, url || 'inline script', result.pgsBackendSource);
        var report = result.pgs && result.pgs.matchReport;
        if (report) {
            var status = report.matched ? 'ok' : 'miss';
            libbitsubPatches[report.kind] = status;
            // A single chunk may carry both the player and the loader.
            if (report.expected.pgsConstructor) libbitsubPatches.player = status;
        }
        if (result.pgs && result.pgs.progressivePlayer) {
            inspectLibbitsubDownloads = true;
        }

        if (result.pgs && result.pgs.patched) {
            pgsScriptPatchCount++;
            if (result.pgs.time) {
                pgsScriptTimePatchCount++;
            }
            if (result.pgs.async) {
                pgsScriptAsyncPatchCount++;
            }
            if (result.pgs.render) {
                pgsScriptRenderPatchCount++;
            }
            if (result.pgs.mainThread) {
                pgsScriptMainThreadPatchCount++;
            }
            if (result.pgs.objectData) {
                pgsScriptObjectPatchCount++;
            }
            if (result.pgs.mode) {
                pgsScriptModePatchCount++;
            }
            deps.debugLog('Patched PGS renderer script:', url || 'inline');
        }

        if (result.pgs && result.pgs.missing && result.pgs.missing.length) {
            // A missing or duplicated rule can indicate a changed Web build.
            deps.warnLog('PGS renderer patch did not match ' + (url || 'script') + ':',
                result.pgs.missing.join(','));
        }

        if (result.pgs && result.pgs.criticalMissing) {
            var missingInfo = 'missing critical PGS patch ' + (url || 'script')
                + ' mode=' + (result.pgs.mode ? '1' : '0')
                + ' obj=' + (result.pgs.objectData ? '1' : '0');
            deps.warnLog('PGS renderer critical patch did not match:', missingInfo);
        }
    }

    function getLibbitsubWorkerAssets(message) {
        if (!message || message.type !== 'init' || typeof message._id !== 'number'
            || typeof message.glueUrl !== 'string' || typeof message.wasmUrl !== 'string'
            || !isConfirmedLibbitsub()
            || !window.fetch || !window.AbortController || !window.Blob || !window.URL || !window.URL.createObjectURL) {
            return null;
        }
        try {
            var base = window.document.baseURI || window.location.href;
            var glue = new window.URL(message.glueUrl, base);
            var wasm = new window.URL(message.wasmUrl, base);
            var origin = new window.URL(window.location.href).origin;
            if (/^https?:$/.test(glue.protocol) && wasm.protocol === glue.protocol
                && glue.origin === origin && wasm.origin === origin
                && /\/libbitsub\.[a-f0-9]+\.js$/i.test(glue.pathname)
                && /\/libbitsub_bg\.[a-f0-9]+\.wasm$/i.test(wasm.pathname)) {
                return { glueUrl: glue.href, wasmUrl: wasm.href };
            }
        } catch (error) {
            // Leave invalid URLs to the original loader.
        }
        return null;
    }

    // libbitsub awaits initComplete before sending any parser messages.
    // Intercept only that handshake, never the transferable subtitle data.
    // The vendor owns the shared worker and releases each parser by sessionId.
    function initLibbitsubWorker(worker, message, post, assets) {
        var previous = libbitsubInitCleanups.get(worker);
        if (previous) previous();
        var controller = new window.AbortController();
        var blobUrl = null;
        var closed = false;
        var timer = setTimeout(fallback, LIBBITSUB_GLUE_FETCH_TIMEOUT_MS);

        function cleanup() {
            if (closed) return;
            closed = true;
            clearTimeout(timer);
            controller.abort();
            worker.removeEventListener('message', onReply);
            worker.removeEventListener('error', cleanup);
            if (libbitsubInitCleanups.get(worker) === cleanup) libbitsubInitCleanups.delete(worker);
            if (blobUrl) window.URL.revokeObjectURL(blobUrl);
        }

        function onReply(event) {
            if (event.data && event.data._id === message._id) cleanup();
        }

        function fallback(reason) {
            if (closed) return;
            libbitsubPatches.glue = reason === 'miss' ? 'miss' : 'original';
            cleanup();
            post.call(worker, message);
        }

        libbitsubInitCleanups.set(worker, cleanup);
        worker.addEventListener('error', cleanup);
        worker.addEventListener('message', onReply);
        Promise.resolve().then(function () {
            if (closed) return null;
            return window.fetch(assets.glueUrl, {
                mode: 'same-origin', redirect: 'error', signal: controller.signal
            });
        }).then(function (response) {
            if (closed || !response.ok || !/^(?:application|text)\/javascript(?:\s*;|$)/i.test(response.headers.get('content-type'))) {
                return null;
            }
            return response.text();
        }).then(function (source) {
            if (closed) return;
            var patched = scriptPatches.patchLibbitsubWorkerGlue(source);
            if (patched === source) {
                return fallback(source && source.indexOf('core-js/modules/') !== -1 ? 'miss' : 'original');
            }

            blobUrl = window.URL.createObjectURL(new window.Blob([patched], { type: 'text/javascript' }));
            var init = cloneShallowObject(message);
            init.glueUrl = blobUrl;
            init.wasmUrl = assets.wasmUrl;
            clearTimeout(timer);
            // Match libbitsub's import timeout. After posting, cleanup must
            // never replay an init that may have succeeded in the worker.
            timer = setTimeout(cleanup, 30000);
            post.call(worker, init);
            libbitsubPatches.glue = 'ok';
        }).catch(fallback);
    }

    function interceptWorkerInit(worker, message, post) {
        var assets = getLibbitsubWorkerAssets(message);
        if (!assets) return false;
        initLibbitsubWorker(worker, message, post, assets);
        return true;
    }

    function terminateWorker(worker) {
        var cleanup = libbitsubInitCleanups.get(worker);
        if (cleanup) cleanup();
    }

    function getDiagnostics() {
        return {
            pgsRendererBackend: pgsRendererBackend,
            libbitsubPatches: libbitsubPatches,
            libbitsubPgsLoad: libbitsubPgsLoad,
            showLegacyPgsFeatures: shouldShowLegacyPgsFeatures(),
            pgsForceMainThread: !!deps.getPgsForceMainThread(),
            pgsPatchObjectReuse: !!deps.getPgsPatchObjectReuse(),
            pgsScriptPatchCount: pgsScriptPatchCount,
            pgsScriptTimePatchCount: pgsScriptTimePatchCount,
            pgsScriptAsyncPatchCount: pgsScriptAsyncPatchCount,
            pgsScriptRenderPatchCount: pgsScriptRenderPatchCount,
            pgsScriptMainThreadPatchCount: pgsScriptMainThreadPatchCount,
            pgsScriptObjectPatchCount: pgsScriptObjectPatchCount,
            pgsScriptModePatchCount: pgsScriptModePatchCount,
            pgsTimeSampleDisplayCount: pgsTimeSampleDisplayCount,
            pgsTimeBackwardCount: pgsTimeBackwardCount,
            pgsTimeMaxBackwardMs: pgsTimeMaxBackwardMs,
            pgsTimeClampCount: pgsTimeClampCount,
            pgsTimeLastClampInfo: pgsTimeLastClampInfo,
            pgsAsyncRequestCount: pgsAsyncRequestCount,
            pgsAsyncDrawCount: pgsAsyncDrawCount,
            pgsAsyncStaleDropCount: pgsAsyncStaleDropCount,
            pgsAsyncLastInfo: pgsAsyncLastInfo,
            pgsRenderRequestCount: pgsRenderRequestCount,
            pgsRenderPostCount: pgsRenderPostCount,
            pgsRenderBackwardCount: pgsRenderBackwardCount,
            pgsRenderDropCount: pgsRenderDropCount,
            pgsRenderLastInfo: pgsRenderLastInfo,
            pgsMainThreadRequestCount: pgsMainThreadRequestCount,
            pgsMainThreadDrawCount: pgsMainThreadDrawCount,
            pgsMainThreadDropCount: pgsMainThreadDropCount,
            pgsMainThreadLastInfo: pgsMainThreadLastInfo
        };
    }

    Runtime.define('subtitles.pgsRuntime', {
        init: function (options) { deps = options; },
        syncMonotonicMediaTimeHelper: syncMonotonicMediaTimeHelper,
        syncPgsAsyncStatsHelper: syncPgsAsyncStatsHelper,
        syncPgsMainThreadStatsHelper: syncPgsMainThreadStatsHelper,
        syncPgsRenderGuard: syncPgsRenderGuard,
        syncPgsRendererOptions: syncPgsRendererOptions,
        shouldShowLegacyPgsFeatures: shouldShowLegacyPgsFeatures,
        inspectStandalone: inspectStandalone,
        noteScriptUrl: noteScriptUrl,
        retireScriptHint: retireUnconfirmedPgsRendererUrlHint,
        recordPatch: recordPatch,
        interceptWorkerInit: interceptWorkerInit,
        terminateWorker: terminateWorker,
        resetTimingState: resetTimingState,
        getDiagnostics: getDiagnostics
    });
})(window);
