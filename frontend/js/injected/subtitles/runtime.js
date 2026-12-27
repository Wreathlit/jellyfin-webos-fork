/* global window, document, XMLHttpRequest, Event */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime = window.__JellyfinWebOSPatchRuntime || {};
    var createRateTracker = Runtime.createRateTracker;
    var cloneShallowObject = Runtime.cloneShallowObject;
    var findActiveVideo = Runtime.findActiveVideo;
    var assTimeSync = Runtime.get('subtitles.assTimeSync');
    var assWarmup = Runtime.get('subtitles.assWarmup');
    var scriptPatches = Runtime.get('subtitles.scriptPatches');

    var ASS_RENDER_AHEAD_LIMIT_MIB = 0;
    var ASS_TIME_SYNC_BACKWARD_TOLERANCE_SECONDS = 0.03;
    var ASS_TIME_SYNC_SEEK_BACK_SECONDS = 0.75;
    // Upper bound on how far the extrapolated subtitle clock may lead the
    // observed one, measured in wall-clock seconds. Roughly one worst-case
    // currentTime update interval: beyond that the media clock genuinely moved
    // and the clamp must resync instead of carrying the lead forward.
    var ASS_TIME_SYNC_MAX_CLAMP_LEAD_SECONDS = 0.25;
    // Jitter is transient, so a clamp that has been holding continuously for
    // this long is bridging something else and must let the real clock through.
    var ASS_TIME_SYNC_MAX_CLAMP_RUN_SECONDS = 1;
    var SCRIPT_PATCH_FETCH_TIMEOUT_MS = 8000;
    var SCRIPT_PATCH_SPECULATIVE_FETCH_TIMEOUT_MS = 750;
    var SCRIPT_PATCH_EARLY_INSPECT_WINDOW_MS = 30000;
    var SCRIPT_PATCH_EARLY_INSPECT_LIMIT = 4;
    // How many inspection fetches may be in flight at once. It used to be one,
    // which put every lazily loaded chunk behind the previous one's full
    // download: at playback start Jellyfin Web imports several chunks (the
    // player plugin, the OSD view, the renderer chunks), and one slow chunk
    // delayed all of them by up to its whole timeout -- 8s during playback --
    // before the OSD or the first frame could appear. Ordering was never a
    // reason to serialise: dynamically inserted scripts are async, so the
    // un-intercepted path gives no order guarantee either. Bounded rather than
    // unbounded so a TV is not asked to hold a dozen bundle downloads open.
    var SCRIPT_PATCH_MAX_CONCURRENT_INSPECTIONS = 3;

    var deps = {
        patchNativePlayer: null,
        getDisableAssRenderAhead: function () { return true; },
        getAssTimeSyncFixEnabled: function () { return true; },
        getPgsForceMainThread: function () { return true; },
        getPgsPatchObjectReuse: function () { return true; },
        isDuringPlaybackScriptWindow: function () { return false; },
        onLegacyPgsHidden: function () {},
        debugLog: function () {},
        warnLog: function () {}
    };

    var assRendererInterceptionInitialized = false;
    var assScriptInterceptionInitialized = false;
    var assScriptPatchCount = 0;
    var assScriptLastPatchInfo = 'none';
    var externalScriptPatchQueue = [];
    var externalScriptPatchActiveCount = 0;
    var externalScriptPatchStartTs = Date.now();
    var externalScriptPatchEarlyInspectCount = 0;
    // URLs fetched and inspected once with no patch applied. Re-intercepting
    // them would only pay the download twice for a known no-op.
    var externalScriptPatchNoOpUrls = {};
    var assWorkerTimeSyncClampCount = 0;
    var assWorkerVideoStateEntries = [];
    var assWorkerVideoMessagePatchCount = 0;
    var assWorkerVideoMessageDisplayCount = 0;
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
    var assWorkerVideoMessageRateTracker = createRateTracker();

    function syncAssRendererOptions() {
        window.WebOSAssRendererOptions = {
            limitRenderAhead: !!deps.getDisableAssRenderAhead(),
            renderAheadMiB: ASS_RENDER_AHEAD_LIMIT_MIB
        };
    }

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
            if (rawTime + ASS_TIME_SYNC_BACKWARD_TOLERANCE_SECONDS < entry.lastTime
                && !shouldBypassMonotonicMediaTimeClamp(video)
                && backwardsBy < ASS_TIME_SYNC_SEEK_BACK_SECONDS) {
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
                    && videoTime + ASS_TIME_SYNC_SEEK_BACK_SECONDS < entry.lastVideoTime) {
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

    function resetTimingState(reason) {
        monotonicMediaTimeEntries = [];
        assWorkerVideoStateEntries = [];
        libbitsubPgsLoad = null;
        syncPgsRenderGuard();
        deps.debugLog('Reset subtitle timing state (' + reason + ')');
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
            pgsRendererBackend = 'unknown';
            pgsRendererBackendSource = '';
            pgsRendererBackendHintUrl = '';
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

        pgsRendererBackend = backend;
        pgsRendererBackendSource = normalizedSource;
        pgsRendererBackendHintUrl = normalizedSource === 'url' ? (reason || '') : '';
        deps.debugLog('Detected PGS renderer backend:', backend, reason || 'script');

        if (!shouldShowLegacyPgsFeatures()) {
            deps.onLegacyPgsHidden();
        }
    }

    function patchSubtitleRendererScriptText(text, url) {
        var result = scriptPatches.patchSubtitleRendererScriptText(text, {
            forceMainThread: !!deps.getPgsForceMainThread(),
            patchObjectReuse: !!deps.getPgsPatchObjectReuse(),
            url: url || ''
        });
        if (!result || result.text === undefined) {
            return text;
        }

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

        if (result.ass && result.ass.patched) {
            assScriptPatchCount++;
            assScriptLastPatchInfo = 'patched ' + (url || 'script');
            deps.debugLog('Patched ASS renderer script:', url || 'inline');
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

        if (result.ass && result.ass.mayPatch && !result.ass.patched) {
            // Only a diagnostic: mayPatch means the script mentions renderAhead,
            // which any chunk carrying the option does, not that this one was
            // supposed to match. Warning unconditionally turned every such chunk
            // into a permanent scary line in the console.
            deps.debugLog('ASS renderAhead patch did not match ' + (url || 'script')
                + ': the option is present but not in a form this patches');
        }

        if (result.pgs && result.pgs.criticalMissing) {
            var missingInfo = 'missing critical PGS patch ' + (url || 'script')
                + ' mode=' + (result.pgs.mode ? '1' : '0')
                + ' obj=' + (result.pgs.objectData ? '1' : '0');
            deps.warnLog('PGS renderer critical patch did not match:', missingInfo);
        }

        return deps.patchNativePlayer ? deps.patchNativePlayer(result.text) : result.text;
    }

    function dispatchScriptLoadEvent(script, type) {
        var dispatched = false;
        try {
            var event;
            if (typeof Event === 'function') {
                event = new Event(type);
            } else {
                event = document.createEvent('Event');
                event.initEvent(type, false, false);
            }
            script.dispatchEvent(event);
            dispatched = true;
        } catch (error) {
            // Ignore synthetic event failures on older WebViews.
        }

        var handler = type === 'load' ? script.onload : script.onerror;
        if (!dispatched && typeof handler === 'function') {
            try {
                handler.call(script);
            } catch (handlerError) {
                setTimeout(function () {
                    throw handlerError;
                }, 0);
            }
        }
    }

    function copyScriptAttributes(source, target) {
        if (!source || !target || !source.attributes) {
            return;
        }

        for (var i = 0; i < source.attributes.length; i++) {
            var attribute = source.attributes[i];
            if (!attribute || !attribute.name || attribute.name.toLowerCase() === 'src') {
                continue;
            }
            if (attribute.name.toLowerCase() === 'integrity') {
                continue;
            }
            // webpack 5 locates an already-pending chunk script by this
            // attribute. The inline replacement stays in the document for good,
            // so copying it made a retry after a failed chunk install adopt the
            // spent copy and wait for a load event that can never fire again.
            if (attribute.name.toLowerCase() === 'data-webpack') {
                continue;
            }
            try {
                target.setAttribute(attribute.name, attribute.value);
            } catch (error) {
                // Ignore attributes unsupported by the current WebView.
            }
        }
    }

    function isLikelySubtitleRendererScriptUrl(src) {
        if (!src || typeof src !== 'string') {
            return false;
        }

        var normalizedSrc = src.toLowerCase();
        return normalizedSrc.indexOf('libass') !== -1
            || normalizedSrc.indexOf('jassub') !== -1
            || normalizedSrc.indexOf('libbitsub') !== -1
            || /(^|[\/._-])ass([\/._-]|$)/.test(normalizedSrc)
            || normalizedSrc.indexOf('htmlvideoplayer') !== -1
            || normalizedSrc.indexOf('html-video-player') !== -1
            || normalizedSrc.indexOf('pgs') !== -1
            || normalizedSrc.indexOf('subtitle') !== -1
            || normalizedSrc.indexOf('octopus') !== -1
            || normalizedSrc.indexOf('subtitles') !== -1;
    }

    function isSameOriginOrRelativeScriptUrl(src) {
        if (!src || typeof src !== 'string') {
            return false;
        }

        if (/^(?:blob|data|javascript):/i.test(src)) {
            return false;
        }

        var anchor = document.createElement('a');
        anchor.href = src;
        if (!anchor.hostname) {
            return true;
        }

        return anchor.protocol === window.location.protocol
            && anchor.hostname === window.location.hostname
            && (anchor.port || '') === (window.location.port || '');
    }

    function shouldSpeculativelyInspectEarlyScript(src) {
        if ((Date.now() - externalScriptPatchStartTs) > SCRIPT_PATCH_EARLY_INSPECT_WINDOW_MS) {
            return false;
        }

        if (externalScriptPatchEarlyInspectCount >= SCRIPT_PATCH_EARLY_INSPECT_LIMIT) {
            return false;
        }

        if (!isSameOriginOrRelativeScriptUrl(src)) {
            return false;
        }

        externalScriptPatchEarlyInspectCount++;
        return true;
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

    function shouldInspectExternalScriptForSubtitlePatches(src) {
        if (externalScriptPatchNoOpUrls[src]) {
            // Already fetched and inspected this exact URL in this session and
            // no patch applied. Re-inspecting only costs a second download.
            return false;
        }

        if (pgsRendererBackend === scriptPatches.PGS_BACKEND_LIBBITSUB
            && pgsRendererBackendSource === 'text'
            && isStandaloneLibbitsubScriptUrl(src)) {
            // Only the recognized player needs the standalone vendor's
            // download-result cleanup. Keep the fast path on other builds.
            return inspectLibbitsubDownloads && isSameOriginOrRelativeScriptUrl(src);
        }

        if (isLikelySubtitleRendererScriptUrl(src)) {
            return true;
        }

        // The playback-window net exists because a renderer chunk may ship
        // under a hashed name the URL heuristic cannot recognise. Those chunks
        // come from the Jellyfin server, so restrict the net to same-origin
        // scripts: it keeps the safety net while sparing third-party scripts a
        // serialized re-download during playback.
        if (deps.isDuringPlaybackScriptWindow()) {
            return isSameOriginOrRelativeScriptUrl(src);
        }

        return shouldSpeculativelyInspectEarlyScript(src);
    }

    function canPatchExternalScript(script) {
        if (!script || !script.tagName || script.tagName.toLowerCase() !== 'script') {
            return false;
        }
        if (script.__webOsAssScriptIntercepted) {
            return false;
        }

        // Rewriting a subresource-integrity script as an inline one silently
        // drops the hash check (integrity is ignored on inline scripts), so
        // leave any script that carries one untouched.
        if (script.getAttribute && script.getAttribute('integrity')) {
            return false;
        }

        var src = script.src || script.getAttribute('src');
        if (!src || !/\.js(?:[?#]|$)/i.test(src)) {
            return false;
        }

        return src.indexOf('blob:') !== 0
            && src.indexOf('data:') !== 0
            && shouldInspectExternalScriptForSubtitlePatches(src);
    }

    // Exactly one release per slot taken. This used to be a boolean, where a
    // second "release" was idempotent; with a counter it would hand out a slot
    // that is still in use, so every caller has to know whether the task it
    // holds has already been released.
    function releaseExternalScriptPatchSlot() {
        if (externalScriptPatchActiveCount > 0) {
            externalScriptPatchActiveCount--;
        }
    }

    function finishExternalScriptPatchTask(task) {
        if (!task || task.finished) {
            return;
        }

        task.finished = true;
        releaseExternalScriptPatchSlot();
        processExternalScriptPatchQueue();
    }

    function insertScriptNode(task, node) {
        if (!task || !node) {
            return false;
        }

        try {
            task.originalInsert.call(task.parent, node, task.refNode || null);
            task.inserted = true;
            return true;
        } catch (error) {
            if (!task.refNode) {
                deps.debugLog('Failed to insert intercepted script:', error);
                return false;
            }

            try {
                task.originalInsert.call(task.parent, node, null);
                task.inserted = true;
                return true;
            } catch (fallbackError) {
                deps.debugLog('Failed to append intercepted script:', fallbackError);
                return false;
            }
        }
    }

    function insertOriginalScriptTask(task) {
        // Release the queue as soon as the node is in the DOM instead of
        // waiting for the script to finish loading. Dynamically inserted
        // scripts are async, so waiting never bought an execution-order
        // guarantee the un-intercepted path had -- it only serialized every
        // lazy-loaded chunk behind the previous one's full download (and made a
        // detached parent cost a silent 8s stall).
        insertScriptNode(task, task.script);
        finishExternalScriptPatchTask(task);
    }

    // Last-resort recovery for the patch pipeline. Everything between clearing
    // the fetch timeout and finishing the task runs unguarded patch code
    // (multiple full-bundle regex passes plus a large string concat), and an
    // exception there used to strand the in-flight count above zero,
    // which silently blocks every dynamically inserted script from that point
    // on until the app is restarted. Recover by inserting the untouched script
    // when nothing made it into the DOM yet, and always release the queue.
    function recoverExternalScriptPatchTask(task, error) {
        deps.warnLog('Recovering from intercepted script patch failure:', error);

        if (!task) {
            // No task to finish, but the slot this call occupies was taken
            // before the failure, so give it back.
            releaseExternalScriptPatchSlot();
            processExternalScriptPatchQueue();
            return;
        }

        if (task.finished) {
            // finishExternalScriptPatchTask already released this task's slot.
            // Releasing again would let a fourth inspection start while three
            // are still running, and enough of them would strand the counter at
            // zero with work still in flight.
            processExternalScriptPatchQueue();
            return;
        }

        if (task.inserted) {
            finishExternalScriptPatchTask(task);
            return;
        }

        try {
            insertOriginalScriptTask(task);
        } catch (fallbackError) {
            deps.debugLog('Failed to insert original script during recovery:', fallbackError);
            finishExternalScriptPatchTask(task);
        }
    }

    function insertPatchedScriptTask(task, patchedText) {
        var inlineScript = document.createElement('script');
        copyScriptAttributes(task.script, inlineScript);
        inlineScript.text = patchedText + '\n//# sourceURL=' + task.src;
        inlineScript.__webOsAssScriptIntercepted = true;

        if (!insertScriptNode(task, inlineScript)) {
            insertOriginalScriptTask(task);
            return;
        }

        setTimeout(function () {
            dispatchScriptLoadEvent(task.script, 'load');
            finishExternalScriptPatchTask(task);
        }, 0);
    }

    function processExternalScriptPatchQueue() {
        if (externalScriptPatchActiveCount >= SCRIPT_PATCH_MAX_CONCURRENT_INSPECTIONS
            || !externalScriptPatchQueue.length) {
            return;
        }

        externalScriptPatchActiveCount++;
        var task = externalScriptPatchQueue.shift();
        var xhr = new XMLHttpRequest();
        var fetchCompleted = false;

        function finishFetchWithOriginal() {
            if (fetchCompleted) {
                return;
            }
            fetchCompleted = true;
            // The original script node is about to be inserted, which downloads
            // the same URL again. Drop the inspection request so a slow bundle
            // that outran the (750ms speculative / 8s playback) timeout is not
            // pulled twice in parallel. The fetchCompleted guard already
            // neutralizes the callbacks abort() triggers.
            try {
                xhr.abort();
            } catch (error) {
                deps.debugLog('Failed to abort intercepted script fetch:', error);
            }
            try {
                retireUnconfirmedPgsRendererUrlHint(task.src, false);
                insertOriginalScriptTask(task);
            } catch (error) {
                recoverExternalScriptPatchTask(task, error);
            }
        }

        var timeoutId = setTimeout(function () {
            deps.debugLog('Timed out fetching intercepted script:', task.src);
            finishFetchWithOriginal();
        }, task.fetchTimeout || SCRIPT_PATCH_FETCH_TIMEOUT_MS);

        // A malformed src makes open() throw synchronously; without this the
        // queue would stall until the fetch timeout instead of failing over.
        try {
            xhr.open('GET', task.src, true);
        } catch (error) {
            clearTimeout(timeoutId);
            fetchCompleted = true;
            recoverExternalScriptPatchTask(task, error);
            return;
        }
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4 || fetchCompleted) {
                return;
            }

            clearTimeout(timeoutId);
            fetchCompleted = true;

            // The timeout fallback is gone by this point, so any exception from
            // here on would otherwise strand the queue permanently.
            try {
                // CORS failures commonly finish at readyState 4 with status 0 and
                // an empty response before firing onerror. Treat status 0 as
                // inspectable only when it actually exposed script content.
                var contentInspected = scriptPatches.hasUsableFetchedScriptContent(xhr.status, xhr.responseText);
                if (contentInspected) {
                    var patchedText = patchSubtitleRendererScriptText(xhr.responseText, task.src);
                    if (patchedText !== xhr.responseText) {
                        // The content was seen, so a URL hint from this script that
                        // its content did not confirm is noise even when another
                        // patch (ASS) applied. Retire it so it cannot stay
                        // correctable by a marker in some later bundle. No-op when
                        // the content confirmed or replaced the hint.
                        retireUnconfirmedPgsRendererUrlHint(task.src, true);
                        insertPatchedScriptTask(task, patchedText);
                        return;
                    }
                }

                // Only a usable response can disprove the URL hint. An HTTP error
                // leaves it intact because the original script may still load.
                retireUnconfirmedPgsRendererUrlHint(task.src, contentInspected);
                if (contentInspected && task.src) {
                    // Content was read in full and nothing matched, so this URL
                    // can never need patching in this session.
                    externalScriptPatchNoOpUrls[task.src] = true;
                }
                insertOriginalScriptTask(task);
            } catch (error) {
                recoverExternalScriptPatchTask(task, error);
            }
        };
        xhr.onerror = function () {
            clearTimeout(timeoutId);
            finishFetchWithOriginal();
        };

        try {
            xhr.send();
        } catch (error) {
            clearTimeout(timeoutId);
            finishFetchWithOriginal();
        }
    }

    function fetchAndInjectPatchedScript(parent, script, refNode, originalInsert) {
        var src = script.src || script.getAttribute('src');
        setPgsRendererBackend(scriptPatches.detectPgsRendererBackend('', src), src, 'url');
        var speculative = !isLikelySubtitleRendererScriptUrl(src)
            && !deps.isDuringPlaybackScriptWindow();
        script.__webOsAssScriptIntercepted = true;
        externalScriptPatchQueue.push({
            parent: parent,
            script: script,
            refNode: refNode || null,
            originalInsert: originalInsert,
            src: src,
            fetchTimeout: speculative ? SCRIPT_PATCH_SPECULATIVE_FETCH_TIMEOUT_MS : SCRIPT_PATCH_FETCH_TIMEOUT_MS
        });
        processExternalScriptPatchQueue();
    }

    function initScriptInterception() {
        if (assScriptInterceptionInitialized || !window.Node || !window.Node.prototype) {
            return;
        }
        assScriptInterceptionInitialized = true;

        var originalAppendChild = window.Node.prototype.appendChild;
        var originalInsertBefore = window.Node.prototype.insertBefore;
        if (!originalAppendChild || !originalInsertBefore || originalAppendChild.__webOsAssScriptHooked) {
            return;
        }

        // Interception defers the insertion until the inspection fetch finishes,
        // so the parent has to still be part of the document by then. Appending
        // to a DocumentFragment or a detached container and attaching that right
        // away used to lose the script: it was inserted into the now-orphaned
        // parent, where an inline script never executes, while the synthetic load
        // event told the caller it had run.
        function canDeferScriptInsertion(parent) {
            return !!(parent && parent.isConnected !== false && parent.nodeType !== 11);
        }

        window.Node.prototype.appendChild = function (node) {
            if (canDeferScriptInsertion(this) && canPatchExternalScript(node)) {
                fetchAndInjectPatchedScript(this, node, null, originalInsertBefore);
                return node;
            }
            return originalAppendChild.apply(this, arguments);
        };

        window.Node.prototype.insertBefore = function (node, referenceNode) {
            if (canDeferScriptInsertion(this) && canPatchExternalScript(node)) {
                fetchAndInjectPatchedScript(this, node, referenceNode || null, originalInsertBefore);
                return node;
            }
            return originalInsertBefore.apply(this, arguments);
        };

        window.Node.prototype.appendChild.__webOsAssScriptHooked = true;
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

    function patchAssWorkerInitMessage(worker, message) {
        if (!isAssWorkerInitMessage(message)) {
            return message;
        }

        markAssWorker(worker);
        return message;
    }

    function findAssWorkerVideoStateEntry(worker) {
        for (var i = 0; i < assWorkerVideoStateEntries.length; i++) {
            if (assWorkerVideoStateEntries[i].worker === worker) {
                return assWorkerVideoStateEntries[i];
            }
        }
        return null;
    }

    function getAssWorkerVideoStateEntry(worker) {
        var entry = findAssWorkerVideoStateEntry(worker);
        if (entry) {
            return entry;
        }

        entry = {
            worker: worker,
            lastPostedCurrentTime: null,
            lastPostedAt: 0,
            lastPostedPaused: true,
            lastPostedRate: 1
        };
        assWorkerVideoStateEntries.push(entry);
        return entry;
    }

    function removeAssWorkerVideoStateEntry(worker) {
        for (var i = 0; i < assWorkerVideoStateEntries.length; i++) {
            if (assWorkerVideoStateEntries[i].worker === worker) {
                assWorkerVideoStateEntries.splice(i, 1);
                return;
            }
        }
    }

    function updateAssWorkerVideoMessageStats(now) {
        var assMsgRate = assWorkerVideoMessageRateTracker.record(now);
        if (assMsgRate !== null) {
            assWorkerVideoMessageDisplayCount = assMsgRate;
        }
    }

    function evaluateAssWorkerVideoTimeSample(entry, message, now) {
        return assTimeSync.evaluateVideoTimeSample(entry, message, now, {
            enabled: !!deps.getAssTimeSyncFixEnabled(),
            backwardToleranceSeconds: ASS_TIME_SYNC_BACKWARD_TOLERANCE_SECONDS,
            seekBackSeconds: ASS_TIME_SYNC_SEEK_BACK_SECONDS,
            maxClampLeadSeconds: ASS_TIME_SYNC_MAX_CLAMP_LEAD_SECONDS,
            maxClampRunSeconds: ASS_TIME_SYNC_MAX_CLAMP_RUN_SECONDS
        });
    }

    function patchAssWorkerVideoMessage(worker, message) {
        if (!isKnownAssWorker(worker) || !message || typeof message !== 'object' || message.target !== 'video') {
            return message;
        }

        var entry = getAssWorkerVideoStateEntry(worker);
        var now = Date.now();
        var patched = message;
        var timeSample = evaluateAssWorkerVideoTimeSample(entry, message, now);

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

    function getLibbitsubWorkerAssets(message) {
        if (!message || message.type !== 'init' || typeof message._id !== 'number'
            || typeof message.glueUrl !== 'string' || typeof message.wasmUrl !== 'string'
            || pgsRendererBackend !== scriptPatches.PGS_BACKEND_LIBBITSUB || pgsRendererBackendSource !== 'text'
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
        var timer = setTimeout(fallback, SCRIPT_PATCH_FETCH_TIMEOUT_MS);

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

    function initWorkerInterception() {
        if (assRendererInterceptionInitialized || !window.Worker || !window.Worker.prototype || !window.Worker.prototype.postMessage) {
            return;
        }
        assRendererInterceptionInitialized = true;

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
                    assWarmup.prepare(worker, args[0], originalPostMessage);
                    return worker;
                }
            });
        }

        var patchedPostMessage = function () {
            var message = arguments.length ? arguments[0] : null;
            var assets = getLibbitsubWorkerAssets(message);
            if (assets) {
                return initLibbitsubWorker(this, message, originalPostMessage, assets);
            }
            var patchedMessage = patchAssWorkerInitMessage(this, message);
            patchedMessage = patchAssWorkerVideoMessage(this, patchedMessage);
            var args = arguments;
            if (patchedMessage !== message) {
                args = Array.prototype.slice.call(arguments);
                args[0] = patchedMessage;
            }
            var patchedResult = originalPostMessage.apply(this, args);
            if (isKnownAssWorker(this)) {
                // A time-sync prediction may advance even when the source
                // clock is stalled. Only real playback can authorize warmup.
                assWarmup.observe(this, message, originalPostMessage);
            }
            if (patchedMessage && typeof patchedMessage === 'object' && patchedMessage.target === 'destroy') {
                unmarkAssWorker(this);
                removeAssWorkerVideoStateEntry(this);
            }
            return patchedResult;
        };
        patchedPostMessage.__webOsAssWorkerHooked = true;
        patchedPostMessage.__webOsOriginalPostMessage = originalPostMessage;
        window.Worker.prototype.postMessage = patchedPostMessage;

        if (originalTerminate && !originalTerminate.__webOsAssWorkerHooked) {
            var patchedTerminate = function () {
                var cleanup = libbitsubInitCleanups.get(this);
                if (cleanup) cleanup();
                assWarmup.detach(this);
                unmarkAssWorker(this);
                removeAssWorkerVideoStateEntry(this);
                return originalTerminate.apply(this, arguments);
            };
            patchedTerminate.__webOsAssWorkerHooked = true;
            patchedTerminate.__webOsOriginalTerminate = originalTerminate;
            window.Worker.prototype.terminate = patchedTerminate;
        }
    }

    function getDiagnostics() {
        return {
            assScriptPatchCount: assScriptPatchCount,
            assScriptLastPatchInfo: assScriptLastPatchInfo,
            assWorkerVideoMessagePatchCount: assWorkerVideoMessagePatchCount,
            assWorkerVideoMessageDisplayCount: assWorkerVideoMessageDisplayCount,
            assWorkerTimeSyncClampCount: assWorkerTimeSyncClampCount,
            assWarmup: assWarmup.status(),
            assTimeSyncFixEnabled: !!deps.getAssTimeSyncFixEnabled(),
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

    function init(options) {
        if (!options) {
            return;
        }
        deps = {
            patchNativePlayer: options.patchNativePlayer || deps.patchNativePlayer,
            getDisableAssRenderAhead: options.getDisableAssRenderAhead || deps.getDisableAssRenderAhead,
            getAssTimeSyncFixEnabled: options.getAssTimeSyncFixEnabled || deps.getAssTimeSyncFixEnabled,
            getPgsForceMainThread: options.getPgsForceMainThread || deps.getPgsForceMainThread,
            getPgsPatchObjectReuse: options.getPgsPatchObjectReuse || deps.getPgsPatchObjectReuse,
            isDuringPlaybackScriptWindow: options.isDuringPlaybackScriptWindow || deps.isDuringPlaybackScriptWindow,
            onLegacyPgsHidden: options.onLegacyPgsHidden || deps.onLegacyPgsHidden,
            debugLog: options.debugLog || deps.debugLog,
            warnLog: options.warnLog || deps.warnLog
        };
    }

    Runtime.define('subtitles.runtime', {
        init: init,
        syncAssRendererOptions: syncAssRendererOptions,
        syncMonotonicMediaTimeHelper: syncMonotonicMediaTimeHelper,
        syncPgsAsyncStatsHelper: syncPgsAsyncStatsHelper,
        syncPgsMainThreadStatsHelper: syncPgsMainThreadStatsHelper,
        syncPgsRenderGuard: syncPgsRenderGuard,
        syncPgsRendererOptions: syncPgsRendererOptions,
        initScriptInterception: initScriptInterception,
        initWorkerInterception: initWorkerInterception,
        resetTimingState: resetTimingState,
        shouldShowLegacyPgsFeatures: shouldShowLegacyPgsFeatures,
        getDiagnostics: getDiagnostics
    });
})(window);
