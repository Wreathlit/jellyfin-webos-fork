/* global window, document, PerformanceObserver */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime = window.__JellyfinWebOSPatchRuntime || {};
    var createRateTracker = Runtime.createRateTracker;
    var findActiveVideo = Runtime.findActiveVideo;

    var PLAYBACK_DIAGNOSTICS_UPDATE_INTERVAL = 500;

    var overlayEl = null;
    var retryTimer = null;
    var rafId = null;
    var lastRafTs = 0;
    var rafFps = 0;
    var lastUpdateTs = 0;
    var trackedVideo = null;
    var videoFrameCallbackId = null;
    var videoFrameFps = 0;
    var videoFrameDelta = 0;
    var longTaskObserver = null;
    var longTaskSupported = false;
    var longTaskUnavailable = false;
    var longTaskWindowDuration = 0;
    var longTaskWindowMax = 0;
    var longTaskDisplayCount = 0;
    var longTaskDisplayDuration = 0;
    var longTaskDisplayMax = 0;

    var rafTracker = createRateTracker();
    var videoFrameTracker = createRateTracker();
    var longTaskCountTracker = createRateTracker();

    var deps = {
        isEnabled: function () { return false; },
        getSnapshot: function () { return null; }
    };

    function resetVideoFrameStats(video) {
        if (trackedVideo
            && videoFrameCallbackId
            && trackedVideo.cancelVideoFrameCallback) {
            try {
                trackedVideo.cancelVideoFrameCallback(videoFrameCallbackId);
            } catch (error) {
                // Ignore stale callback IDs.
            }
        }

        trackedVideo = video || null;
        videoFrameCallbackId = null;
        videoFrameTracker.reset();
        videoFrameFps = 0;
        videoFrameDelta = 0;
    }

    function scheduleVideoFrameCallback() {
        var video = trackedVideo;
        if (!deps.isEnabled() || !video || !video.requestVideoFrameCallback) {
            videoFrameCallbackId = null;
            return;
        }

        videoFrameCallbackId = video.requestVideoFrameCallback(function (now, metadata) {
            if (!deps.isEnabled() || trackedVideo !== video) {
                videoFrameCallbackId = null;
                return;
            }

            var frameFps = videoFrameTracker.record(now);
            if (frameFps !== null) {
                videoFrameFps = frameFps;
            }

            if (metadata && typeof metadata.expectedDisplayTime === 'number') {
                videoFrameDelta = Math.round((metadata.expectedDisplayTime - now) * 10) / 10;
            }

            scheduleVideoFrameCallback();
        });
    }

    function ensureVideoFrameCallback(video) {
        if (trackedVideo !== video) {
            resetVideoFrameStats(video);
            if (video && video.requestVideoFrameCallback) {
                scheduleVideoFrameCallback();
            }
        } else if (video && video.requestVideoFrameCallback && !videoFrameCallbackId) {
            scheduleVideoFrameCallback();
        }
    }

    function resetLongTaskStats() {
        longTaskCountTracker.reset();
        longTaskWindowDuration = 0;
        longTaskWindowMax = 0;
        longTaskDisplayCount = 0;
        longTaskDisplayDuration = 0;
        longTaskDisplayMax = 0;
    }

    function disconnectLongTaskObserver(markUnavailable) {
        if (longTaskObserver) {
            try {
                longTaskObserver.disconnect();
            } catch (error) {
                // Ignore observer teardown failures on older WebViews.
            }
        }
        longTaskObserver = null;
        longTaskSupported = false;
        longTaskUnavailable = !!markUnavailable;
        resetLongTaskStats();
    }

    function ensureLongTaskObserver() {
        if (longTaskObserver || longTaskUnavailable || !window.PerformanceObserver) {
            return;
        }

        try {
            longTaskObserver = new PerformanceObserver(function (list) {
                var entries = list.getEntries ? list.getEntries() : [];
                for (var i = 0; i < entries.length; i++) {
                    var duration = typeof entries[i].duration === 'number' ? entries[i].duration : 0;
                    longTaskCountTracker.increment();
                    longTaskWindowDuration += duration;
                    longTaskWindowMax = Math.max(longTaskWindowMax, duration);
                }
            });
            longTaskObserver.observe({ entryTypes: ['longtask'] });
            longTaskSupported = true;
        } catch (error) {
            disconnectLongTaskObserver(true);
        }
    }

    function formatLongTaskInfo(now) {
        if (!longTaskSupported) {
            return window.PerformanceObserver ? 'unavailable' : 'unsupported';
        }

        var longTaskRate = longTaskCountTracker.check(now);
        if (longTaskRate !== null) {
            longTaskDisplayCount = longTaskRate;
            longTaskDisplayDuration = Math.round(longTaskWindowDuration);
            longTaskDisplayMax = Math.round(longTaskWindowMax);
            longTaskWindowDuration = 0;
            longTaskWindowMax = 0;
        }

        return longTaskDisplayCount
            + '/s total=' + longTaskDisplayDuration
            + 'ms max=' + longTaskDisplayMax + 'ms';
    }

    function createOverlayElement() {
        if (overlayEl || !document.body) {
            return overlayEl;
        }

        if (retryTimer) {
            clearTimeout(retryTimer);
            retryTimer = null;
        }

        overlayEl = document.createElement('div');
        overlayEl.className = 'webos-playback-diagnostics-overlay';
        overlayEl.style.position = 'fixed';
        overlayEl.style.left = '1rem';
        overlayEl.style.top = '1rem';
        overlayEl.style.zIndex = '2147483647';
        overlayEl.style.pointerEvents = 'none';
        overlayEl.style.background = 'rgba(0, 0, 0, 0.76)';
        overlayEl.style.color = '#d6f6ff';
        overlayEl.style.font = '12px/1.35 monospace';
        overlayEl.style.whiteSpace = 'pre';
        overlayEl.style.padding = '0.55rem 0.7rem';
        overlayEl.style.border = '1px solid rgba(0, 164, 220, 0.65)';
        overlayEl.style.borderRadius = '4px';
        overlayEl.style.maxWidth = '38rem';
        overlayEl.textContent = 'webOS diagnostics';
        document.body.appendChild(overlayEl);

        return overlayEl;
    }

    function scheduleOverlayRetry() {
        if (retryTimer || !deps.isEnabled()) {
            return;
        }

        retryTimer = setTimeout(function () {
            retryTimer = null;
            update();
        }, 250);
    }

    function formatNumber(value, fallback) {
        if (typeof value !== 'number' || isNaN(value)) {
            return fallback || 'n/a';
        }
        return value.toString();
    }

    function getAssCanvasInfo() {
        var canvases = document.querySelectorAll(
            '.videoPlayerContainer .libassjs-canvas-parent canvas,'
            + ' .videoPlayerContainer [class*="libass" i] canvas,'
            + ' .videoPlayerContainer canvas[class*="libass" i],'
            + ' .videoPlayerContainer [class*="jassub" i] canvas,'
            + ' .videoPlayerContainer canvas[class*="jassub" i]'
        );
        if (!canvases || !canvases.length) {
            return 'none';
        }

        var canvas = canvases[0];
        var size = (canvas.width || 0).toString() + 'x' + (canvas.height || 0).toString();
        var cssSize = 'n/a';
        try {
            var rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
            if (rect) {
                cssSize = Math.round(rect.width).toString() + 'x' + Math.round(rect.height).toString();
            }
        } catch (error) {
            cssSize = 'n/a';
        }
        return canvases.length.toString() + ' ' + size + '/' + cssSize;
    }

    function formatHdrDetectionHint(hint) {
        if (hint === 'hdr') {
            return 'h';
        }
        if (hint === 'sdr') {
            return 's';
        }
        return '?';
    }

    function formatAssWorkerInfo(subtitles) {
        return 'patch=' + subtitles.assScriptPatchCount.toString()
            + '/' + subtitles.assWorkerVideoMessagePatchCount.toString()
            + ' msg=' + subtitles.assWorkerVideoMessageDisplayCount.toString() + '/s'
            + ' clamp=' + subtitles.assWorkerTimeSyncClampCount.toString()
            + ' timeFix=' + (subtitles.assTimeSyncFixEnabled ? 'on' : 'off')
            + ' warm=' + subtitles.assWarmup;
    }

    function formatPgsInfo(subtitles) {
        return 'patch=' + subtitles.pgsScriptPatchCount.toString()
            + '(t' + subtitles.pgsScriptTimePatchCount.toString()
            + '/a' + subtitles.pgsScriptAsyncPatchCount.toString()
            + '/r' + subtitles.pgsScriptRenderPatchCount.toString()
            + '/m' + subtitles.pgsScriptMainThreadPatchCount.toString()
            + '/o' + subtitles.pgsScriptObjectPatchCount.toString()
            + '/mode' + subtitles.pgsScriptModePatchCount.toString() + ')'
            + ' target=' + (subtitles.pgsForceMainThread ? 'main' : 'auto')
            + ' obj=' + (subtitles.pgsPatchObjectReuse ? 'on' : 'off')
            + ' time=' + subtitles.pgsTimeSampleDisplayCount.toString() + '/s'
            + ' back=' + subtitles.pgsTimeBackwardCount.toString()
            + ' max=' + subtitles.pgsTimeMaxBackwardMs.toString() + 'ms'
            + ' clamp=' + subtitles.pgsTimeClampCount.toString()
            + '\nPGS ctr'
            + ' async=' + subtitles.pgsAsyncRequestCount.toString()
            + '/' + subtitles.pgsAsyncDrawCount.toString()
            + '/' + subtitles.pgsAsyncStaleDropCount.toString()
            + ' render=' + subtitles.pgsRenderRequestCount.toString()
            + '/' + subtitles.pgsRenderPostCount.toString()
            + '/' + subtitles.pgsRenderBackwardCount.toString()
            + '/' + subtitles.pgsRenderDropCount.toString()
            + ' main=' + subtitles.pgsMainThreadRequestCount.toString()
            + '/' + subtitles.pgsMainThreadDrawCount.toString()
            + '/' + subtitles.pgsMainThreadDropCount.toString()
            // The counters say how often something happened; these say what
            // happened last. On a TV there is no debugger to attach, so the
            // most recent clamp/drop is often the only way to tell which
            // subtitle path misbehaved.
            + '\nPGS last'
            + ' clamp=' + subtitles.pgsTimeLastClampInfo
            + ' async=' + subtitles.pgsAsyncLastInfo
            + ' render=' + subtitles.pgsRenderLastInfo
            + ' main=' + subtitles.pgsMainThreadLastInfo;
    }

    function formatPgsLine(subtitles) {
        if (!subtitles.showLegacyPgsFeatures) {
            var line = 'PGS backend=' + subtitles.pgsRendererBackend;
            var patches = subtitles.libbitsubPatches;
            if (patches) {
                line += ' player=' + patches.player + ' loader=' + patches.loader + ' glue=' + patches.glue;
            }
            var load = subtitles.libbitsubPgsLoad;
            if (load) {
                var done = load.doneMs === null ? 'loading' : load.doneMs + 'ms';
                if (load.cancelled) done = 'cancelled';
                if (load.failed) done = 'error';
                line += ' indexed=' + load.count
                    + ' first=' + (load.firstMs === null ? '-' : load.firstMs + 'ms')
                    + ' done=' + done
                    + ' worker=' + load.worker;
            }
            return line;
        }
        return 'PGS backend=' + subtitles.pgsRendererBackend + ' ' + formatPgsInfo(subtitles);
    }

    function updateOverlayText(now) {
        var overlay = createOverlayElement();
        if (!overlay) {
            return;
        }

        var snapshot = deps.getSnapshot();
        if (!snapshot) {
            return;
        }

        var video = findActiveVideo();
        ensureVideoFrameCallback(video);
        ensureLongTaskObserver();

        var quality = null;
        if (video && video.getVideoPlaybackQuality) {
            try {
                quality = video.getVideoPlaybackQuality();
            } catch (error) {
                quality = null;
            }
        }

        var dropped = quality && typeof quality.droppedVideoFrames === 'number' ? quality.droppedVideoFrames : null;
        var total = quality && typeof quality.totalVideoFrames === 'number' ? quality.totalVideoFrames : null;

        // getVideoPlaybackQuality() is Chromium 80. webOS 5 runs Chromium 68 and
        // webOS 6 runs 79, so on every panel this fork targets the frame-drop
        // readout was permanently 'n/a' -- on exactly the TVs a stutter
        // investigation would be run on. Both engines carry the prefixed
        // counters, which read the same two values the unprefixed API exposes.
        if (dropped === null && video && typeof video.webkitDroppedFrameCount === 'number') {
            dropped = video.webkitDroppedFrameCount;
        }
        if (total === null && video && typeof video.webkitDecodedFrameCount === 'number') {
            total = video.webkitDecodedFrameCount;
        }
        var currentTime = video && typeof video.currentTime === 'number' ? video.currentTime.toFixed(3) : 'n/a';
        var dimensions = video ? ((video.videoWidth || 0).toString() + 'x' + (video.videoHeight || 0).toString()) : 'n/a';
        var rVfcSupported = !!(video && video.requestVideoFrameCallback);
        var hdrDimClassActive = !!(document.body && document.body.classList.contains(snapshot.hdrDimClassName));
        var subtitles = snapshot.subtitles;

        overlay.textContent = [
            'webOS diagnostics',
            'state=' + snapshot.playbackState + ' range=' + snapshot.playbackDynamicRange + ' video=' + snapshot.playbackVideoDelivery + '(' + (snapshot.playbackVideoDeliveryReason || '-') + ')' + ' dim=' + (hdrDimClassActive ? 'on' : 'off') + '/' + (snapshot.hdrDimDecision ? 'allow' : 'block') + '@' + snapshot.hdrDimBrightnessFormatted + ' rAF=' + rafFps + ' rVFC=' + (rVfcSupported ? videoFrameFps : 'n/a') + ' delta=' + (rVfcSupported ? videoFrameDelta + 'ms' : 'n/a'),
            'HDR via=' + (snapshot.playbackDynamicRangeReason || '-') + ' ms=' + formatHdrDetectionHint(snapshot.hdrMediaSessionLastHint) + ' pi=' + formatHdrDetectionHint(snapshot.hdrPlaybackInfoLastHint) + '/' + snapshot.hdrPlaybackInfoCount + ' pend=' + (snapshot.pendingPlaybackInfoHint ? formatHdrDetectionHint(snapshot.pendingPlaybackInfoHint) : '-') + ' im=' + formatHdrDetectionHint(snapshot.hdrItemMetadataLastHint) + ' ui=' + formatHdrDetectionHint(snapshot.hdrPlaybackUiLastHint)
                + ' hls=' + snapshot.hdrHlsStatus,
            'long=' + formatLongTaskInfo(now) + ' video=' + dimensions + ' t=' + currentTime + ' drop=' + formatNumber(dropped) + '/' + formatNumber(total),
            'ASS canvas=' + getAssCanvasInfo() + ' worker=' + formatAssWorkerInfo(subtitles),
            'ASS script ' + subtitles.assScriptLastPatchInfo,
            formatPgsLine(subtitles),
            'subs pgs=' + snapshot.pgsSubtitleDeliveryDiagnostic + ' sup=' + snapshot.pgsSubtitleFetchDiagnostic + ' burn=' + snapshot.subtitleBurnInFixDiagnostic,
            'why=' + snapshot.playbackTranscodeReasonsDiagnostic + ' vid=' + snapshot.playbackVideoStreamDiagnostic
        ].join('\n');

        lastUpdateTs = now;
    }

    function runFrame(now) {
        if (!deps.isEnabled()) {
            rafId = null;
            return;
        }

        if (lastRafTs) {
            var nextRafFps = rafTracker.record(now);
            if (nextRafFps !== null) {
                rafFps = nextRafFps;
            }
        }
        lastRafTs = now;

        if (!lastUpdateTs || (now - lastUpdateTs) >= PLAYBACK_DIAGNOSTICS_UPDATE_INTERVAL) {
            updateOverlayText(now);
        }

        rafId = window.requestAnimationFrame(runFrame);
    }

    function update() {
        if (!deps.isEnabled()) {
            if (rafId) {
                if (window.cancelAnimationFrame) {
                    window.cancelAnimationFrame(rafId);
                }
                rafId = null;
            }
            resetVideoFrameStats(null);
            disconnectLongTaskObserver(false);
            lastRafTs = 0;
            rafTracker.reset();
            rafFps = 0;
            lastUpdateTs = 0;
            if (overlayEl && overlayEl.parentNode) {
                overlayEl.parentNode.removeChild(overlayEl);
            }
            overlayEl = null;
            if (retryTimer) {
                clearTimeout(retryTimer);
                retryTimer = null;
            }
            return;
        }

        if (!createOverlayElement()) {
            scheduleOverlayRetry();
            return;
        }
        if (!rafId && window.requestAnimationFrame) {
            rafId = window.requestAnimationFrame(runFrame);
        }
    }

    function init(options) {
        if (!options) {
            return;
        }
        deps = {
            isEnabled: options.isEnabled || deps.isEnabled,
            getSnapshot: options.getSnapshot || deps.getSnapshot
        };
    }

    Runtime.define('diagnostics.overlay', {
        init: init,
        update: update
    });
})(window);
