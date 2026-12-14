/* 
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 *
*/

(function(AppInfo, featureOverrides) {
    'use strict';

    var DEBUG_LOG = false;
    function debugLog() {
        if (!DEBUG_LOG || !window.console || !console.log) {
            return;
        }
        console.log.apply(console, arguments);
    }

    function warnLog() {
        if (!window.console || !console.warn) {
            return;
        }
        console.warn.apply(console, arguments);
    }

    var webOSPatchRuntime = window.__JellyfinWebOSPatchRuntime;
    var parsePositiveInteger = webOSPatchRuntime.parsePositiveInteger;
    var toArray = webOSPatchRuntime.toArray;
    var cloneShallowObject = webOSPatchRuntime.cloneShallowObject;
    var createManagedObserver = webOSPatchRuntime.createManagedObserver;
    var webOSFeatureRegistry = webOSPatchRuntime.get('core.features');
    var parseStoredNumber = webOSFeatureRegistry.parseStoredNumber;
    var webOSMediaStreams = webOSPatchRuntime.get('core.mediaStreams');
    var webOSProfilePatches = webOSPatchRuntime.get('playback.profilePatches');
    var webOSHdrDecisions = webOSPatchRuntime.get('playback.hdrDecisions');
    var webOSPlaybackInfoPatches = webOSPatchRuntime.get('playback.playbackInfoPatches');
    var webOSSubtitleRuntime = webOSPatchRuntime.get('subtitles.runtime');
    var webOSPointerFirstClick = webOSPatchRuntime.get('ui.pointerFirstClick');
    var webOSHeaderPin = webOSPatchRuntime.get('ui.headerPin');
    var webOSQualityMenu = webOSPatchRuntime.get('ui.qualityMenu');
    var webOSSettingsInjection = webOSPatchRuntime.get('ui.settingsInjection');
    var webOSDiagnosticsOverlay = webOSPatchRuntime.get('diagnostics.overlay');

    debugLog('WebOS adapter');
    var PlaybackState = {
        IDLE: 'idle',
        PLAYING: 'playing',
        EXITING: 'exiting'
    };
    var playbackState = PlaybackState.IDLE;
    var exitToIdleTimer = null;
    var EXIT_TO_IDLE_TIMEOUT = 2000;
    var PLAYBACK_INFO_MAX_BITRATE_PARAM = 'MaxStreamingBitrate';
    var PLAYBACK_START_MAX_BITRATE_FORCE_WINDOW_MS = 15000;
    // How long after a playback start the script interceptor still treats an
    // unclassified bundle as worth fetching. Deliberately its own constant: it
    // answers "is playback starting", not "is the bitrate still being forced",
    // and those two stop being true at different moments.
    var PLAYBACK_STARTING_WINDOW_MS = 15000;
    var PLAYBACK_START_MAX_BITRATE_FORCE_REQUEST_LIMIT = 16;
    var forcePlaybackStartMaxBitrateUntil = 0;
    var playbackStartingUntil = 0;
    var forcePlaybackStartMaxBitrateRequestsLeft = 0;
    var lastPlaybackInfoMaxBitrateItemId = null;
    // Set as soon as the user explicitly picks any quality value (including
    // 'Auto') in the player during the current session. Session scoped, never
    // persisted: a pick made in Jellyfin Web's settings page is a different
    // thing and is honored through its stored automatic-detection values.
    var userSelectedPlaybackQualityInSession = false;
    // Snapshot of the stored automatic-detection values taken when the force
    // window arms, so localStorage is not read on every PlaybackInfo request.
    // Re-read at every (re-)arm, when a settings-page change could surface.
    var storedConcreteQualityPickAtArm = false;
    var hdrSettingsPersistTimer = null;
    var HDR_SETTINGS_PERSIST_DELAY = 500;
    var hdrUiDimDef = webOSFeatureRegistry.getNumberDefinition('hdrUiDimBrightness');
    var HDR_UI_DIM_DEFAULT_BRIGHTNESS = hdrUiDimDef.defaultValue;
    var HDR_UI_DIM_MIN_BRIGHTNESS = hdrUiDimDef.minValue;
    var HDR_UI_DIM_MAX_BRIGHTNESS = hdrUiDimDef.maxValue;
    var HDR_UI_DIM_MIN_PERCENT = Math.round(HDR_UI_DIM_MIN_BRIGHTNESS * 100);
    var HDR_UI_DIM_MAX_PERCENT = Math.round(HDR_UI_DIM_MAX_BRIGHTNESS * 100);
    var HDR_UI_DIM_DEFAULT_PERCENT = Math.round(HDR_UI_DIM_DEFAULT_BRIGHTNESS * 100);
    var hdrSubtitleOpacityDef = webOSFeatureRegistry.getNumberDefinition('hdrSubtitleOpacity');
    var HDR_SUBTITLE_DEFAULT_OPACITY = hdrSubtitleOpacityDef.defaultValue;
    var HDR_SUBTITLE_MIN_OPACITY = hdrSubtitleOpacityDef.minValue;
    var HDR_SUBTITLE_MAX_OPACITY = hdrSubtitleOpacityDef.maxValue;
    var HDR_SUBTITLE_MIN_OPACITY_PERCENT = Math.round(HDR_SUBTITLE_MIN_OPACITY * 100);
    var HDR_SUBTITLE_MAX_OPACITY_PERCENT = Math.round(HDR_SUBTITLE_MAX_OPACITY * 100);
    var HDR_SUBTITLE_DEFAULT_OPACITY_PERCENT = Math.round(HDR_SUBTITLE_DEFAULT_OPACITY * 100);
    var HDR_UI_INFO_CORRECTION_WINDOW_MS = 8000;
    var HDR_UI_INFO_FALLBACK_SCAN_INTERVAL = 500;
    var PLAYBACK_START_FALLBACK_DELAY_MS = 3000;
    var playbackDiagnosticsEnabled = webOSFeatureRegistry.getInitialBooleanValue('playbackDiagnosticsEnabled', featureOverrides);
    var disableAssRenderAhead = webOSFeatureRegistry.getInitialBooleanValue('disableAssRenderAhead', featureOverrides);
    var assTimeSyncFixEnabled = webOSFeatureRegistry.getInitialBooleanValue('assTimeSyncFixEnabled', featureOverrides);
    var pgsForceMainThread = webOSFeatureRegistry.getInitialBooleanValue('pgsForceMainThread', featureOverrides);
    var pgsPatchObjectReuse = webOSFeatureRegistry.getInitialBooleanValue('pgsPatchObjectReuse', featureOverrides);
    var lpcmAudioCopyEnabled = webOSFeatureRegistry.getInitialBooleanValue('lpcmAudioCopyEnabled', featureOverrides);
    var hdrUiDimBrightness = HDR_UI_DIM_DEFAULT_BRIGHTNESS;
    var hdrSubtitleOpacity = HDR_SUBTITLE_DEFAULT_OPACITY;
    var HDR_UI_DIM_CLASS = 'webos-hdr-ui-dim';
    var playbackDynamicRange = 'unknown';
    var playbackDynamicRangeReason = null;
    var playbackVideoDelivery = 'unknown';
    var playbackVideoDeliveryReason = null;
    // Whether the current verdict was observed on the running session rather
    // than predicted from a PlaybackInfo response. Without the distinction, the
    // last writer won and a prediction could overwrite an observation.
    var playbackVideoDeliveryAuthoritative = false;
    var hdrDetectionMediaSessionLastHint = 'unknown';
    var hdrDetectionPlaybackInfoLastHint = 'unknown';
    var hdrDetectionItemMetadataLastHint = 'unknown';
    var hdrDetectionPlaybackUiLastHint = 'unknown';
    var hdrDetectionPlaybackInfoCount = 0;
    var hdrUiInfoScanTimer = null;
    var hdrUiInfoFallbackScanTimer = null;
    var hdrUiInfoCorrectionUntil = 0;
    var hdrUiInfoCorrectionTimer = null;
    var hdrUiInfoCorrectedHdrUntil = 0;
    var hdrUiInfoCorrectedHdrReason = null;
    // Provenance of the HDR currently holding the correction window, tracked as
    // a flag rather than parsed back out of the free-form reason string: the
    // reason is descriptive text that callers prefix (e.g.
    // 'playback-start-fallback-playback-ui'), so comparing it to a literal
    // silently missed the very producer the escape hatch exists for.
    var hdrUiInfoCorrectedHdrFromUi = false;
    // Set once an authoritative source has overruled a UI-text HDR for this
    // playback. Accepting that SDR clears the correction window, which is the
    // only thing that had been holding the OSD-text guess accountable, so
    // without this latch the delayed fallback's re-read of the same unchanged
    // title re-applied HDR with nothing left to contradict it.
    var hdrUiInfoTextOverruled = false;
    var hdrUiInfoInitialScanTimer = null;
    var hdrUiInfoObserver = createManagedObserver({
        handler: function () {
            scheduleHdrUiInfoScan(120);
        },
        onEnabled: function () {
            scheduleHdrUiInfoScan(0);
            if (hdrUiInfoInitialScanTimer) {
                clearTimeout(hdrUiInfoInitialScanTimer);
            }
            hdrUiInfoInitialScanTimer = setTimeout(function () {
                hdrUiInfoInitialScanTimer = null;
                scheduleHdrUiInfoScan(0);
            }, 400);
            scheduleHdrUiInfoFallbackScan();
        },
        onDisabled: function () {
            if (hdrUiInfoInitialScanTimer) {
                clearTimeout(hdrUiInfoInitialScanTimer);
                hdrUiInfoInitialScanTimer = null;
            }
            clearHdrUiInfoScanTimer();
            clearHdrUiInfoFallbackScanTimer();
        }
    });
    var currentMediaSessionItemId = null;
    var currentPlaybackMediaSourceId = null;
    var mediaItemDynamicRangeCache = {};
    var MEDIA_DYNAMIC_RANGE_CACHE_LIMIT = 64;
    var mediaItemDynamicRangeInFlight = {};
    var playbackInfoDynamicRangeHints = {};
    var playbackInfoVideoDeliveryHints = {};
    var playbackInfoInterceptionInitialized = false;
    var playbackInfoPlaybackEpoch = 0;
    var playbackInfoRequestSequence = 0;
    var latestPlaybackInfoRequestSequence = 0;
    var latestPlaybackInfoRequestItemId = null;
    // '<itemId>|<mediaSourceId>' cache key written by the most recent
    // PlaybackInfo response, with the playback epoch it belonged to.
    var latestPlaybackInfoCacheKey = null;
    var latestPlaybackInfoCacheEpoch = -1;
    var pendingPlaybackInfoDynamicRange = null;
    var playbackSessionProbeFetch = null;
    var latestPlaybackSessionProbe = null;
    var playbackSessionProbeTimers = [];
    var playbackSessionProbeGeneration = 0;
    var playbackStartFallbackTimers = [];
    var playbackStartFallbackGeneration = 0;
    var pgsSubtitleDeliveryDiagnostic = 'none';
    var pgsSubtitleFetchDiagnostic = 'none';
    var playbackTranscodeReasonsDiagnostic = 'none';
    var playbackVideoStreamDiagnostic = 'none';
    var subtitleBurnInFixDiagnostic = 'none';
    var pauseKeyCompatInitialized = false;

    // Five bridge messages have a handler in the shell: AppHost.exit, openUrl,
    // downloadFile, selectServer and WebOS.featureOverrides. Everything else --
    // updateMediaSession included -- lands in its `default:` branch, which is a
    // debugLog and nothing more.
    //
    // That was not free. appHost.supports() is called from many Jellyfin Web
    // render paths -- header and drawer refresh, item detail, context menus,
    // playback setup -- and each call scheduled a structured clone into the
    // shell realm, a task dispatch and a '#contentFrame' lookup, on the same TV
    // main thread that was laying the page out. The pure getters post only when
    // the log they feed is actually on.
    function postDiagnosticMessage(type, data) {
        if (!DEBUG_LOG) {
            return;
        }
        postMessage(type, data);
    }

    function postMessage(type, data) {
        window.top.postMessage({
            type: type,
            data: data,
            webOSBridgeToken: window.WebOSBridgeToken || ''
        }, '*');
    }

    function clearExitToIdleTimer() {
        if (exitToIdleTimer) {
            clearTimeout(exitToIdleTimer);
            exitToIdleTimer = null;
        }
    }

    function startPlaybackStartMaxBitrateForce(reason) {
        // Two separate facts get established here, and they used to be the same
        // variable: "force the max bitrate on the next few requests" and
        // "playback is starting". Picking a quality clears the first, and while
        // they shared a window that silently changed the second -- the subtitle
        // script interceptor would stop treating an early bundle as worth
        // fetching, so a bitrate tweak moved subtitle patch hit rates.
        playbackStartingUntil = Date.now() + PLAYBACK_STARTING_WINDOW_MS;
        forcePlaybackStartMaxBitrateUntil = Date.now() + PLAYBACK_START_MAX_BITRATE_FORCE_WINDOW_MS;
        forcePlaybackStartMaxBitrateRequestsLeft = PLAYBACK_START_MAX_BITRATE_FORCE_REQUEST_LIMIT;
        storedConcreteQualityPickAtArm = hasStoredConcreteQualitySelection();
        debugLog('Armed playback start max bitrate forcing (' + reason + '): window='
            + PLAYBACK_START_MAX_BITRATE_FORCE_WINDOW_MS + 'ms, requests='
            + PLAYBACK_START_MAX_BITRATE_FORCE_REQUEST_LIMIT);
    }

    function clearPlaybackStartMaxBitrateForce(reason) {
        if (!forcePlaybackStartMaxBitrateUntil && !forcePlaybackStartMaxBitrateRequestsLeft) {
            return;
        }

        forcePlaybackStartMaxBitrateUntil = 0;
        forcePlaybackStartMaxBitrateRequestsLeft = 0;
        debugLog('Cleared playback start max bitrate forcing (' + reason + ')');
    }

    function markQualitySelected(bitrate, source) {
        // Any explicit quality selection in the player ends the force for the
        // rest of the session, including 'Auto'. Session scoped: a
        // settings-page value is a different thing and is honored through its
        // stored automatic-detection value.
        userSelectedPlaybackQualityInSession = true;
        clearPlaybackStartMaxBitrateForce(bitrate
            ? 'manual-' + source + '-quality-' + bitrate
            : 'manual-' + source + '-quality-auto');
    }

    // "Playback is starting", independent of whether the bitrate is still being
    // forced. Consumers that only care about startup timing -- the subtitle
    // script interceptor and its speculative fetch budget -- read this, so a
    // quality pick can end the bitrate force without moving them.
    function isPlaybackStarting() {
        if (!playbackStartingUntil) {
            return false;
        }

        if (Date.now() > playbackStartingUntil) {
            playbackStartingUntil = 0;
            return false;
        }

        return true;
    }

    function shouldForcePlaybackStartMaxBitrate() {
        if (!forcePlaybackStartMaxBitrateUntil || forcePlaybackStartMaxBitrateRequestsLeft <= 0) {
            return false;
        }

        if (Date.now() > forcePlaybackStartMaxBitrateUntil) {
            clearPlaybackStartMaxBitrateForce('expired');
            return false;
        }

        return true;
    }

    function markPlaybackStartMaxBitrateForced(source, bitrate) {
        if (forcePlaybackStartMaxBitrateRequestsLeft > 0) {
            forcePlaybackStartMaxBitrateRequestsLeft--;
        }

        debugLog('Forced playback start max bitrate (' + source + '): ' + bitrate
            + ', remaining=' + forcePlaybackStartMaxBitrateRequestsLeft);

        if (forcePlaybackStartMaxBitrateRequestsLeft <= 0) {
            clearPlaybackStartMaxBitrateForce('request-limit');
        }
    }

    function setPlaybackState(nextState, reason) {
        if (playbackState === nextState) {
            return;
        }

        var previousState = playbackState;
        playbackState = nextState;
        debugLog('Playback state: ' + previousState + ' -> ' + nextState + ' (' + reason + ')');

        clearExitToIdleTimer();
        if (nextState === PlaybackState.EXITING) {
            exitToIdleTimer = setTimeout(function () {
                if (playbackState === PlaybackState.EXITING) {
                    setPlaybackState(PlaybackState.IDLE, 'exit-timeout');
                }
            }, EXIT_TO_IDLE_TIMEOUT);
        }

        webOSHeaderPin.setEnabled(nextState !== PlaybackState.PLAYING);
        // The quality action sheet only exists in the player OSD, so there is
        // nothing for this body-wide subtree observer to find outside playback.
        // It used to be switched on and never off, leaving its per-mutation
        // querySelectorAll running while the user browsed the library.
        webOSQualityMenu.setObserverEnabled(nextState === PlaybackState.PLAYING);
        hdrUiInfoObserver.setEnabled(nextState === PlaybackState.PLAYING && playbackDynamicRange === 'unknown');
        if (nextState === PlaybackState.PLAYING && previousState !== PlaybackState.PLAYING) {
            startPlaybackStartMaxBitrateForce('playback-start');
            armHdrUiInfoCorrectionWindow('playback-start');
            if (!applyPendingPlaybackInfoDynamicRange('playback-start-pending')) {
                applyPendingPlaybackInfoHint();
            }
            schedulePlaybackStartFallbackChecks('playback-start-fallback');
            schedulePlaybackSessionProbes();
        }
        if (nextState !== PlaybackState.PLAYING) {
            clearPlaybackStartFallbackTimers();
            clearPlaybackSessionProbeTimers(true);
            clearPlaybackStartMaxBitrateForce('playback-state-change');
            // Playback is no longer starting either; leaving this armed would
            // keep the script interceptor engaged while the user browses.
            playbackStartingUntil = 0;
            clearHdrUiInfoCorrectionWindow();
        }
        if (nextState === PlaybackState.IDLE) {
            lastPlaybackInfoMaxBitrateItemId = null;
            playbackInfoPlaybackEpoch++;
            latestPlaybackInfoRequestSequence = playbackInfoRequestSequence;
            latestPlaybackInfoRequestItemId = null;
            pendingPlaybackInfoDynamicRange = null;
            pgsSubtitleDeliveryDiagnostic = 'none';
            pgsSubtitleFetchDiagnostic = 'none';
            playbackTranscodeReasonsDiagnostic = 'none';
            playbackVideoStreamDiagnostic = 'none';
            subtitleBurnInFixDiagnostic = 'none';
            webOSSubtitleRuntime.resetTimingState('playback-idle');
        }

        if (nextState === PlaybackState.IDLE) {
            setCurrentPlaybackItemId(null, null);
            resetPlaybackVideoDelivery('playback-idle');
            setPlaybackDynamicRange('unknown', 'playback-idle');
        } else {
            refreshHdrUiDimming('playback-state');
        }
    }

    function getDiagnosticsSnapshot() {
        return {
            playbackState: playbackState,
            playbackDynamicRange: playbackDynamicRange,
            playbackDynamicRangeReason: playbackDynamicRangeReason,
            playbackVideoDelivery: playbackVideoDelivery,
            playbackVideoDeliveryReason: playbackVideoDeliveryReason,
            hdrDimClassName: HDR_UI_DIM_CLASS,
            hdrDimDecision: isHdrUiDimmingAllowedForCurrentPlayback(),
            hdrDimBrightnessFormatted: formatHdrUiDimBrightness(hdrUiDimBrightness),
            hdrMediaSessionLastHint: hdrDetectionMediaSessionLastHint,
            hdrPlaybackInfoLastHint: hdrDetectionPlaybackInfoLastHint,
            hdrPlaybackInfoCount: hdrDetectionPlaybackInfoCount,
            pendingPlaybackInfoHint: pendingPlaybackInfoDynamicRange ? pendingPlaybackInfoDynamicRange.hint : null,
            hdrItemMetadataLastHint: hdrDetectionItemMetadataLastHint,
            hdrPlaybackUiLastHint: hdrDetectionPlaybackUiLastHint,
            pgsSubtitleDeliveryDiagnostic: pgsSubtitleDeliveryDiagnostic,
            pgsSubtitleFetchDiagnostic: pgsSubtitleFetchDiagnostic,
            subtitleBurnInFixDiagnostic: subtitleBurnInFixDiagnostic,
            playbackTranscodeReasonsDiagnostic: playbackTranscodeReasonsDiagnostic,
            playbackVideoStreamDiagnostic: playbackVideoStreamDiagnostic,
            subtitles: webOSSubtitleRuntime.getDiagnostics()
        };
    }

    function isTextInputElement(element) {
        var current = element && element.nodeType === 1 ? element : element && element.parentNode;
        while (current && current.nodeType === 1) {
            var tagName = current.tagName ? current.tagName.toLowerCase() : '';
            var role = current.getAttribute ? (current.getAttribute('role') || '').toLowerCase() : '';
            var type = current.getAttribute ? (current.getAttribute('type') || '').toLowerCase() : '';

            if (tagName === 'textarea' || current.isContentEditable) {
                return true;
            }

            // Exclude range/slider controls: on TV playback the OSD seek bar
            // (<input type="range" is="emby-slider">) and volume slider often
            // hold focus when the user presses Pause on the remote.
            if (tagName === 'input'
                && type !== 'button'
                && type !== 'submit'
                && type !== 'reset'
                && type !== 'checkbox'
                && type !== 'radio'
                && type !== 'range'
                && type !== 'color'
                && type !== 'file'
                && type !== 'image') {
                return true;
            }

            if (role === 'textbox' || role === 'searchbox' || role === 'spinbutton') {
                return true;
            }

            current = current.parentNode;
        }

        return false;
    }

    function initPauseKeyCompat() {
        if (pauseKeyCompatInitialized || !window.addEventListener) {
            return;
        }
        pauseKeyCompatInitialized = true;

        // Jellyfin Web 12.0-12.4 removed `19: 'Pause'` from KeyNames and relies
        // on event.code instead. On webOS 6 (Chromium 79), the remote Pause
        // button arrives with keyCode 19 and an empty/Unidentified code string,
        // leaving Pause inert. Filling event.code (and missing/Unidentified
        // event.key) in the capture phase keeps the same event (no synthetic
        // duplicate) and is a no-op where values are already populated.
        window.addEventListener('keydown', function (event) {
            if (!event || event.defaultPrevented || event.keyCode !== 19) {
                return;
            }
            if (isTextInputElement(event.target)) {
                return;
            }
            if (!event.code || event.code === 'Unidentified') {
                try {
                    Object.defineProperty(event, 'code', {
                        configurable: true,
                        enumerable: true,
                        value: 'Pause'
                    });
                } catch (error) {
                    // Ignore non-configurable event instances.
                }
            }
            if (!event.key || event.key === 'Unidentified') {
                try {
                    Object.defineProperty(event, 'key', {
                        configurable: true,
                        enumerable: true,
                        value: 'Pause'
                    });
                } catch (error) {
                    // Ignore non-configurable event instances.
                }
            }
        }, true);
    }

    function clampHdrUiDimBrightness(value) {
        return parseStoredNumber(value, HDR_UI_DIM_DEFAULT_BRIGHTNESS, HDR_UI_DIM_MIN_BRIGHTNESS, HDR_UI_DIM_MAX_BRIGHTNESS);
    }

    function clampHdrSubtitleOpacity(value) {
        return parseStoredNumber(value, HDR_SUBTITLE_DEFAULT_OPACITY, HDR_SUBTITLE_MIN_OPACITY, HDR_SUBTITLE_MAX_OPACITY);
    }

    function brightnessToPercent(value) {
        return Math.round(clampHdrUiDimBrightness(value) * 100);
    }

    function opacityToPercent(value) {
        return Math.round(clampHdrSubtitleOpacity(value) * 100);
    }

    function percentToBrightness(value) {
        var parsedPercent = parseStoredNumber(value, HDR_UI_DIM_DEFAULT_PERCENT, HDR_UI_DIM_MIN_PERCENT, HDR_UI_DIM_MAX_PERCENT);
        return clampHdrUiDimBrightness(parsedPercent / 100);
    }

    function percentToOpacity(value) {
        var parsedPercent = parseStoredNumber(value, HDR_SUBTITLE_DEFAULT_OPACITY_PERCENT, HDR_SUBTITLE_MIN_OPACITY_PERCENT, HDR_SUBTITLE_MAX_OPACITY_PERCENT);
        return clampHdrSubtitleOpacity(parsedPercent / 100);
    }

    function getHdrDerivedBrightness(offset) {
        var brightness = hdrUiDimBrightness + offset;
        if (brightness > 1) {
            brightness = 1;
        }
        if (brightness < 0.08) {
            brightness = 0.08;
        }
        return brightness;
    }

    function getHdrSubtitleBrightness() {
        return getHdrDerivedBrightness(0.22);
    }

    function getHdrPgsOverlayBrightness() {
        return getHdrDerivedBrightness(0.2);
    }

    function getHdrSubtitleOpacity() {
        return hdrSubtitleOpacity;
    }

    function formatHdrUiDimBrightness(value) {
        return clampHdrUiDimBrightness(value).toFixed(2);
    }

    function formatHdrSubtitleOpacity(value) {
        return clampHdrSubtitleOpacity(value).toFixed(2);
    }

    function formatHdrUiDimPercentage(value) {
        return brightnessToPercent(value).toString() + '%';
    }

    function formatHdrSubtitleOpacityPercentage(value) {
        return opacityToPercent(value).toString() + '%';
    }

    function applyHdrUiDimSettings() {
        if (!document || !document.documentElement || !document.documentElement.style) {
            return;
        }

        document.documentElement.style.setProperty('--webos-hdr-ui-brightness', formatHdrUiDimBrightness(hdrUiDimBrightness));
        document.documentElement.style.setProperty('--webos-hdr-subtitle-brightness', formatHdrUiDimBrightness(getHdrSubtitleBrightness()));
        document.documentElement.style.setProperty('--webos-hdr-pgs-brightness', formatHdrUiDimBrightness(getHdrPgsOverlayBrightness()));
        document.documentElement.style.setProperty('--webos-hdr-subtitle-opacity', formatHdrSubtitleOpacity(getHdrSubtitleOpacity()));
    }

    // Both numeric HDR settings, not just the brightness. These were named for
    // one of them while handling both, so an edit aimed at brightness
    // persistence silently changed opacity persistence too.
    function loadPersistedHdrSettings() {
        try {
            if (!window.localStorage) {
                hdrUiDimBrightness = clampHdrUiDimBrightness(hdrUiDimBrightness);
                hdrSubtitleOpacity = clampHdrSubtitleOpacity(hdrSubtitleOpacity);
                return;
            }
            hdrUiDimBrightness = clampHdrUiDimBrightness(
                webOSFeatureRegistry.loadNumberValue('hdrUiDimBrightness', localStorage, hdrUiDimBrightness)
            );
            hdrSubtitleOpacity = clampHdrSubtitleOpacity(
                webOSFeatureRegistry.loadNumberValue('hdrSubtitleOpacity', localStorage, hdrSubtitleOpacity)
            );
        } catch (error) {
            hdrUiDimBrightness = clampHdrUiDimBrightness(hdrUiDimBrightness);
            hdrSubtitleOpacity = clampHdrSubtitleOpacity(hdrSubtitleOpacity);
            warnLog('Failed to load persisted HDR settings:', error);
        }
    }

    function savePersistedHdrSettings() {
        try {
            if (!window.localStorage) {
                return;
            }
            webOSFeatureRegistry.saveNumberValue('hdrUiDimBrightness', localStorage, hdrUiDimBrightness);
            webOSFeatureRegistry.saveNumberValue('hdrSubtitleOpacity', localStorage, hdrSubtitleOpacity);
        } catch (error) {
            warnLog('Failed to save persisted HDR settings:', error);
        }
    }

    function schedulePersistedHdrSettingsSave() {
        if (hdrSettingsPersistTimer) {
            clearTimeout(hdrSettingsPersistTimer);
        }

        hdrSettingsPersistTimer = setTimeout(function () {
            hdrSettingsPersistTimer = null;
            savePersistedHdrSettings();
        }, HDR_SETTINGS_PERSIST_DELAY);
    }

    function flushPersistedHdrSettingsSave() {
        if (hdrSettingsPersistTimer) {
            clearTimeout(hdrSettingsPersistTimer);
            hdrSettingsPersistTimer = null;
        }
        savePersistedHdrSettings();
    }

    function setHdrUiDimBrightness(value, reason, persist) {
        var nextValue = clampHdrUiDimBrightness(value);
        var shouldPersist = persist !== false;
        if (Math.abs(nextValue - hdrUiDimBrightness) < 0.0001) {
            if (shouldPersist) {
                flushPersistedHdrSettingsSave();
            }
            return;
        }

        hdrUiDimBrightness = nextValue;
        if (shouldPersist) {
            flushPersistedHdrSettingsSave();
        }
        applyHdrUiDimSettings();
        refreshHdrUiDimming('brightness-change');
        debugLog('HDR UI dim brightness changed (' + reason + '): ' + formatHdrUiDimBrightness(hdrUiDimBrightness));
    }

    function setHdrSubtitleOpacity(value, reason, persist) {
        var nextValue = clampHdrSubtitleOpacity(value);
        var shouldPersist = persist !== false;
        if (Math.abs(nextValue - hdrSubtitleOpacity) < 0.0001) {
            if (shouldPersist) {
                flushPersistedHdrSettingsSave();
            }
            return;
        }

        hdrSubtitleOpacity = nextValue;
        if (shouldPersist) {
            flushPersistedHdrSettingsSave();
        }
        applyHdrUiDimSettings();
        refreshHdrUiDimming('subtitle-opacity-change');
        debugLog('HDR subtitle opacity changed (' + reason + '): ' + formatHdrSubtitleOpacity(hdrSubtitleOpacity));
    }

    // The one place that ties a registered feature key to the variable holding
    // its value. Loading, saving and the override broadcast all walk the
    // registry through this table, so adding a feature means writing a
    // definition in core/features.js and one entry here -- rather than editing
    // three parallel enumerations, each of which failed silently and
    // differently when it was the one forgotten.
    var BOOLEAN_FEATURE_ACCESSORS = {
        playbackDiagnosticsEnabled: {
            get: function () { return playbackDiagnosticsEnabled; },
            set: function (value) { playbackDiagnosticsEnabled = value; },
            checkboxClass: 'chkWebOSPlaybackDiagnostics',
            syncFn: webOSDiagnosticsOverlay.update,
            onNoChange: webOSDiagnosticsOverlay.update,
            debugLabel: 'Playback diagnostics overlay'
        },
        disableAssRenderAhead: {
            get: function () { return disableAssRenderAhead; },
            set: function (value) { disableAssRenderAhead = value; },
            checkboxClass: 'chkWebOSDisableAssRenderAhead',
            syncFn: webOSSubtitleRuntime.syncAssRendererOptions,
            debugLabel: 'ASS/libass render-ahead limit'
        },
        assTimeSyncFixEnabled: {
            get: function () { return assTimeSyncFixEnabled; },
            set: function (value) { assTimeSyncFixEnabled = value; },
            checkboxClass: 'chkWebOSAssTimeSyncFix',
            debugLabel: 'ASS/libass time rollback fix'
        },
        pgsForceMainThread: {
            get: function () { return pgsForceMainThread; },
            set: function (value) { pgsForceMainThread = value; },
            checkboxClass: 'chkWebOSPgsForceMainThread',
            syncFn: webOSSubtitleRuntime.syncPgsRendererOptions,
            onNoChange: webOSSubtitleRuntime.syncPgsRendererOptions,
            debugLabel: 'PGS force main-thread renderer'
        },
        pgsPatchObjectReuse: {
            get: function () { return pgsPatchObjectReuse; },
            set: function (value) { pgsPatchObjectReuse = value; },
            checkboxClass: 'chkWebOSPgsPatchObjectReuse',
            syncFn: webOSSubtitleRuntime.syncPgsRendererOptions,
            onNoChange: webOSSubtitleRuntime.syncPgsRendererOptions,
            debugLabel: 'PGS object reuse patch'
        },
        lpcmAudioCopyEnabled: {
            get: function () { return lpcmAudioCopyEnabled; },
            set: function (value) { lpcmAudioCopyEnabled = value; },
            checkboxClass: 'chkWebOSLpcmAudioCopy',
            debugLabel: 'LPCM/PCM audio copy'
        }
    };

    var missingFeatureAccessorsWarned = false;

    function forEachBooleanFeature(callback) {
        var definitions = webOSFeatureRegistry.getBooleanDefinitions();

        // A definition with no accessor would be persisted nowhere and
        // broadcast as undefined, so say so once instead of losing it quietly.
        var unmapped = [];
        for (var i = 0; i < definitions.length; i++) {
            var definition = definitions[i];
            var accessor = BOOLEAN_FEATURE_ACCESSORS[definition.key];
            if (!accessor) {
                unmapped.push(definition.key);
                continue;
            }
            callback(definition, accessor);
        }

        if (unmapped.length && !missingFeatureAccessorsWarned) {
            missingFeatureAccessorsWarned = true;
            warnLog('Registered feature(s) with no webOS.js accessor: ' + unmapped.join(', '));
        }
    }

    function loadPersistedPlaybackDiagnosticsSettings() {
        try {
            if (!window.localStorage) {
                return;
            }
            forEachBooleanFeature(function (definition, accessor) {
                accessor.set(webOSFeatureRegistry.loadBooleanValue(definition.key, localStorage, accessor.get()));
            });
        } catch (error) {
            warnLog('Failed to load persisted webOS diagnostics settings:', error);
        }
    }

    function savePersistedPlaybackDiagnosticsSettings() {
        try {
            if (!window.localStorage) {
                return;
            }
            forEachBooleanFeature(function (definition, accessor) {
                webOSFeatureRegistry.saveBooleanValue(definition.key, localStorage, accessor.get());
            });
        } catch (error) {
            warnLog('Failed to save webOS diagnostics settings:', error);
        }
    }

    function applyBooleanFeature(accessor, enabled, reason) {
        var nextValue = !!enabled;
        if (accessor.get() === nextValue) {
            if (accessor.onNoChange) {
                accessor.onNoChange();
            }
            return;
        }
        accessor.set(nextValue);
        savePersistedPlaybackDiagnosticsSettings();
        if (accessor.syncFn) {
            accessor.syncFn();
        }
        emitFeatureOverridesChanged();
        debugLog(accessor.debugLabel + ' changed (' + reason + '): ' + nextValue);
    }

    function emitFeatureOverridesChanged() {
        var values = {};
        forEachBooleanFeature(function (definition, accessor) {
            values[definition.key] = !!accessor.get();
        });
        postMessage('WebOS.featureOverrides', webOSFeatureRegistry.createOverridePayload(values));
    }

    function clearHdrUiInfoScanTimer() {
        if (hdrUiInfoScanTimer) {
            clearTimeout(hdrUiInfoScanTimer);
            hdrUiInfoScanTimer = null;
        }
    }

    function clearHdrUiInfoFallbackScanTimer() {
        if (hdrUiInfoFallbackScanTimer) {
            clearTimeout(hdrUiInfoFallbackScanTimer);
            hdrUiInfoFallbackScanTimer = null;
        }
    }

    function clearHdrUiInfoCorrectionTimer() {
        if (hdrUiInfoCorrectionTimer) {
            clearTimeout(hdrUiInfoCorrectionTimer);
            hdrUiInfoCorrectionTimer = null;
        }
    }

    function clearPlaybackStartFallbackTimers() {
        playbackStartFallbackGeneration++;
        for (var i = 0; i < playbackStartFallbackTimers.length; i++) {
            clearTimeout(playbackStartFallbackTimers[i]);
        }
        playbackStartFallbackTimers = [];
    }

    function runPlaybackStartFallbackCheck(reason, generation) {
        if (generation !== playbackStartFallbackGeneration || playbackState !== PlaybackState.PLAYING) {
            return;
        }

        var itemId = currentMediaSessionItemId || latestPlaybackInfoRequestItemId;
        var mediaSourceId = currentPlaybackMediaSourceId;
        if (itemId && playbackVideoDelivery === 'unknown') {
            var cachedVideoDelivery = getCachedPlaybackInfoVideoDeliveryHint(itemId, mediaSourceId);
            if (cachedVideoDelivery !== 'unknown') {
                setPlaybackVideoDelivery(cachedVideoDelivery, reason + '-playbackinfo-cache');
            }
        }

        if (itemId && playbackDynamicRange === 'unknown') {
            var cachedHint = getCachedPlaybackInfoDynamicRangeHint(itemId, mediaSourceId);
            if (cachedHint !== 'unknown') {
                setPlaybackDynamicRange(cachedHint, reason + '-playbackinfo-cache');
            }
        }

        if (itemId) {
            var requestedItemId = itemId.toString();
            fetchDynamicRangeHintForItemId(requestedItemId, mediaSourceId).then(function (itemHint) {
                if (generation !== playbackStartFallbackGeneration || playbackState !== PlaybackState.PLAYING) {
                    return;
                }

                var activeItemId = currentMediaSessionItemId || latestPlaybackInfoRequestItemId;
                if (!activeItemId || activeItemId.toString() !== requestedItemId) {
                    return;
                }

                hdrDetectionItemMetadataLastHint = itemHint;
                if (itemHint !== 'unknown') {
                    // Item metadata is authoritative, so its SDR must reach the
                    // arbiter too. Dropping it whenever a verdict already
                    // existed meant a UI-text HDR could never be corrected here
                    // -- and on Jellyfin Web 10.11 this is the only authoritative
                    // corrector left, because NativeShell.updateMediaSession is
                    // never called for local video playback (mediaSessionSubscriber
                    // returns early for isLocalPlayer && isVideo). The
                    // media-session path below uses the same unconditional form.
                    setPlaybackDynamicRange(itemHint, reason + '-item-metadata');
                }
            });
        }

        var uiHint = getDynamicRangeHintFromPlaybackUi();
        hdrDetectionPlaybackUiLastHint = uiHint;
        if (uiHint === 'hdr' || playbackDynamicRange === 'unknown' && uiHint === 'sdr') {
            // Same fallible OSD-text source as the scheduled scanner, so it must
            // be flagged as such: this verdict has to stay correctable by a later
            // authoritative SDR.
            setPlaybackDynamicRange(uiHint, reason + '-playback-ui', true);
        } else {
            refreshHdrUiDimming(reason);
        }
    }

    function schedulePlaybackStartFallbackChecks(reason) {
        clearPlaybackStartFallbackTimers();
        var generation = playbackStartFallbackGeneration;
        playbackStartFallbackTimers.push(setTimeout(function () {
            runPlaybackStartFallbackCheck(reason || 'playback-start-fallback', generation);
        }, PLAYBACK_START_FALLBACK_DELAY_MS));
    }

    function clearHdrUiInfoCorrectionWindow() {
        hdrUiInfoCorrectionUntil = 0;
        hdrUiInfoCorrectedHdrUntil = 0;
        hdrUiInfoCorrectedHdrReason = null;
        hdrUiInfoCorrectedHdrFromUi = false;
        clearHdrUiInfoFallbackScanTimer();
        clearHdrUiInfoCorrectionTimer();
    }

    function armHdrUiInfoCorrectionWindow(reason) {
        hdrUiInfoCorrectionUntil = Date.now() + HDR_UI_INFO_CORRECTION_WINDOW_MS;
        hdrUiInfoTextOverruled = false;
        hdrUiInfoCorrectedHdrUntil = 0;
        hdrUiInfoCorrectedHdrReason = null;
        hdrUiInfoCorrectedHdrFromUi = false;
        clearHdrUiInfoCorrectionTimer();
        hdrUiInfoCorrectionTimer = setTimeout(function () {
            hdrUiInfoCorrectionTimer = null;
            hdrUiInfoCorrectionUntil = 0;
            hdrUiInfoCorrectedHdrUntil = 0;
            hdrUiInfoCorrectedHdrReason = null;
            hdrUiInfoCorrectedHdrFromUi = false;
            hdrUiInfoObserver.setEnabled(shouldUseHdrUiInfoObserver());
        }, HDR_UI_INFO_CORRECTION_WINDOW_MS);

        debugLog('HDR UI info correction window armed (' + reason + ')');
        hdrUiInfoObserver.setEnabled(shouldUseHdrUiInfoObserver());
    }

    function shouldUseHdrUiInfoObserver() {
        return playbackState === PlaybackState.PLAYING
            && (playbackDynamicRange === 'unknown'
                || (playbackDynamicRange === 'sdr' && Date.now() < hdrUiInfoCorrectionUntil));
    }

    function scheduleHdrUiInfoScan(delay) {
        if (hdrUiInfoScanTimer || !shouldUseHdrUiInfoObserver()) {
            return;
        }

        hdrUiInfoScanTimer = setTimeout(function () {
            hdrUiInfoScanTimer = null;
            if (!shouldUseHdrUiInfoObserver()) {
                return;
            }

            var hint = getDynamicRangeHintFromPlaybackUi();
            hdrDetectionPlaybackUiLastHint = hint;
            if (hint === 'hdr' || playbackDynamicRange === 'unknown' && hint === 'sdr') {
                setPlaybackDynamicRange(hint, 'playback-ui', true);
            } else {
                refreshHdrUiDimming('playback-ui-scan');
            }
        }, typeof delay === 'number' ? delay : 0);
    }

    function scheduleHdrUiInfoFallbackScan() {
        if (hdrUiInfoFallbackScanTimer || !shouldUseHdrUiInfoObserver() || Date.now() >= hdrUiInfoCorrectionUntil) {
            return;
        }

        hdrUiInfoFallbackScanTimer = setTimeout(function () {
            hdrUiInfoFallbackScanTimer = null;
            if (!shouldUseHdrUiInfoObserver() || Date.now() >= hdrUiInfoCorrectionUntil) {
                return;
            }

            scheduleHdrUiInfoScan(0);
            scheduleHdrUiInfoFallbackScan();
        }, HDR_UI_INFO_FALLBACK_SCAN_INTERVAL);
    }

    var AUDIO_ONLY_MEDIA_SESSION_TYPES = {
        audio: true,
        audiobook: true,
        book: true,
        musicalbum: true,
        musicartist: true,
        playlist: true
    };

    // jellyfin-web drives the media session for music as well as video, and
    // treating a music session as a video playback start pins the header off,
    // arms the startup bitrate force for audio requests and keeps every dynamic
    // script serialized for the whole listening session.
    //
    // The payload carries no media type -- upstream's mediaSessionSubscriber
    // sends only {action, isLocalPlayer, itemId, title, artist, album, duration,
    // position, imageUrl, canSeek, isPaused} -- so isLocalPlayer is the signal
    // that is actually there. Upstream returns early for a local *video*
    // player ("local players do their own notifications"), which leaves
    // isLocalPlayer === true meaning local audio. Video on this TV announces
    // itself through enableFullscreen instead.
    //
    // Type fields are still consulted for older clients and for remote players,
    // where the payload shape is not guaranteed. Absent every signal the old
    // behaviour stands: guessing "audio" would break video detection outright.
    function isAudioOnlyMediaSession(mediaInfo) {
        if (!mediaInfo || typeof mediaInfo !== 'object') {
            return false;
        }

        var candidates = [
            mediaInfo.MediaType,
            mediaInfo.mediaType,
            mediaInfo.ItemType,
            mediaInfo.itemType,
            mediaInfo.Type,
            mediaInfo.type
        ];

        var nowPlaying = mediaInfo.NowPlayingItem || mediaInfo.nowPlayingItem;
        if (nowPlaying && typeof nowPlaying === 'object') {
            candidates.push(nowPlaying.MediaType, nowPlaying.mediaType, nowPlaying.Type);
        }

        var sawAudio = false;
        for (var i = 0; i < candidates.length; i++) {
            var value = candidates[i];
            if (typeof value !== 'string' || !value) {
                continue;
            }

            var normalized = value.toLowerCase();
            // A single video signal wins: MusicVideo is a video item whose
            // sibling fields ("MusicVideo" contains "music") must not demote it.
            if (normalized === 'video' || normalized === 'musicvideo') {
                return false;
            }
            if (Object.prototype.hasOwnProperty.call(AUDIO_ONLY_MEDIA_SESSION_TYPES, normalized)
                && AUDIO_ONLY_MEDIA_SESSION_TYPES[normalized]) {
                sawAudio = true;
            }
        }

        if (sawAudio) {
            return true;
        }

        return mediaInfo.isLocalPlayer === true || mediaInfo.IsLocalPlayer === true;
    }

    function shouldInspectDynamicRangeUiElement(element) {
        if (!element) {
            return false;
        }

        if (element.classList && element.classList.contains('hide')) {
            return false;
        }

        if (typeof element.getClientRects === 'function' && !element.getClientRects().length) {
            return false;
        }

        return true;
    }

    function getDynamicRangeHintFromPlaybackUi() {
        if (!document || !document.querySelectorAll) {
            return 'unknown';
        }

        var selectors = [
            '.osdSecondaryMediaInfo',
            '.osdMediaInfo',
            '.osdMediaStatus',
            '.videoOsdTop',
            '.videoOsdBottom',
            '.playerStats'
        ];
        var sawSdr = false;

        for (var i = 0; i < selectors.length; i++) {
            var elements = document.querySelectorAll(selectors[i]);
            for (var j = 0; j < elements.length; j++) {
                if (!shouldInspectDynamicRangeUiElement(elements[j])) {
                    continue;
                }

                var text = elements[j] && elements[j].textContent ? elements[j].textContent : '';
                if (!text) {
                    continue;
                }

                // The OSD scan reads whole containers, title included, so it
                // must use the strict UI-label test rather than metadata-field
                // matching.
                if (webOSHdrDecisions.isHdrDynamicRangeUiText(text)) {
                    return 'hdr';
                }
                if (webOSHdrDecisions.isSdrDynamicRangeText(text)) {
                    sawSdr = true;
                }
            }
        }

        return sawSdr ? 'sdr' : 'unknown';
    }

    function getCurrentApiClient() {
        var apiClient = window.ApiClient;
        if (apiClient && typeof apiClient.getItem === 'function') {
            return apiClient;
        }
        return null;
    }

    function resolvedDynamicRangeHint(value) {
        return Promise.resolve(value);
    }

    function getDynamicRangeCacheKey(itemId, mediaSourceId) {
        return itemId.toString() + '|' + (mediaSourceId ? mediaSourceId.toString() : '');
    }

    function cachePlaybackInfoDynamicRangeHint(itemId, mediaSourceId, hint) {
        if (!itemId || (hint !== 'hdr' && hint !== 'sdr')) {
            return;
        }

        // Bound the cache so a long-running session that browses many items cannot grow it
        // without limit (mirrors mediaItemDynamicRangeCache).
        if (Object.keys(playbackInfoDynamicRangeHints).length >= MEDIA_DYNAMIC_RANGE_CACHE_LIMIT) {
            playbackInfoDynamicRangeHints = {};
        }
        playbackInfoDynamicRangeHints[getDynamicRangeCacheKey(itemId, mediaSourceId)] = hint;
    }

    function cachePlaybackInfoVideoDeliveryHint(itemId, mediaSourceId, videoDelivery) {
        var normalizedVideoDelivery = webOSHdrDecisions.normalizePlaybackVideoDelivery(videoDelivery);
        if (!itemId || normalizedVideoDelivery === 'unknown') {
            return;
        }

        // Bound the cache so a long-running session that browses many items cannot grow it
        // without limit (mirrors mediaItemDynamicRangeCache).
        if (Object.keys(playbackInfoVideoDeliveryHints).length >= MEDIA_DYNAMIC_RANGE_CACHE_LIMIT) {
            playbackInfoVideoDeliveryHints = {};
        }
        playbackInfoVideoDeliveryHints[getDynamicRangeCacheKey(itemId, mediaSourceId)] = normalizedVideoDelivery;
    }

    function getCachedPlaybackInfoDynamicRangeHint(itemId, mediaSourceId) {
        if (!itemId) {
            return 'unknown';
        }

        return playbackInfoDynamicRangeHints[getDynamicRangeCacheKey(itemId, mediaSourceId)] || 'unknown';
    }

    function getCachedPlaybackInfoVideoDeliveryHint(itemId, mediaSourceId) {
        if (!itemId) {
            return 'unknown';
        }

        var cacheKey = getDynamicRangeCacheKey(itemId, mediaSourceId);
        var exactHint = playbackInfoVideoDeliveryHints[cacheKey];
        if (exactHint) {
            return exactHint;
        }

        return 'unknown';
    }

    function fetchDynamicRangeHintForItemId(itemId, mediaSourceId) {
        if (!itemId) {
            return resolvedDynamicRangeHint('unknown');
        }

        itemId = itemId.toString();
        var normalizedMediaSourceId = mediaSourceId ? mediaSourceId.toString() : null;
        var cacheKey = getDynamicRangeCacheKey(itemId, normalizedMediaSourceId);
        if (Object.prototype.hasOwnProperty.call(mediaItemDynamicRangeCache, cacheKey)) {
            return resolvedDynamicRangeHint(mediaItemDynamicRangeCache[cacheKey]);
        }

        if (mediaItemDynamicRangeInFlight[cacheKey]) {
            return mediaItemDynamicRangeInFlight[cacheKey];
        }

        var apiClient = getCurrentApiClient();
        if (!apiClient) {
            return resolvedDynamicRangeHint('unknown');
        }

        var userId = null;
        try {
            if (typeof apiClient.getCurrentUserId === 'function') {
                userId = apiClient.getCurrentUserId();
            }
        } catch (error) {
            debugLog('ApiClient.getCurrentUserId failed:', error);
        }

        if (!userId) {
            return resolvedDynamicRangeHint('unknown');
        }

        var request = null;
        try {
            request = apiClient.getItem(userId, itemId);
        } catch (error) {
            try {
                request = apiClient.getItem(itemId);
            } catch (fallbackError) {
                debugLog('ApiClient.getItem failed:', fallbackError);
                request = null;
            }
        }

        if (!request || typeof request.then !== 'function') {
            return resolvedDynamicRangeHint('unknown');
        }

        mediaItemDynamicRangeInFlight[cacheKey] = request.then(function (item) {
            var hint = webOSHdrDecisions.getDynamicRangeHintFromItem(item, normalizedMediaSourceId);
            // Bound the cache so a long-running session that browses many items
            // cannot grow it without limit.
            if (Object.keys(mediaItemDynamicRangeCache).length >= MEDIA_DYNAMIC_RANGE_CACHE_LIMIT) {
                mediaItemDynamicRangeCache = {};
            }
            mediaItemDynamicRangeCache[cacheKey] = hint;
            return hint;
        }, function (error) {
            debugLog('Unable to fetch item metadata for dynamic range detection:', error);
            return 'unknown';
        }).then(function (hint) {
            delete mediaItemDynamicRangeInFlight[cacheKey];
            return hint;
        });

        return mediaItemDynamicRangeInFlight[cacheKey];
    }

    function setCurrentPlaybackItemId(itemId, mediaSourceId, reason) {
        var normalizedItemId = itemId ? itemId.toString() : null;
        var normalizedMediaSourceId = mediaSourceId ? mediaSourceId.toString() : null;

        if (currentMediaSessionItemId === normalizedItemId && currentPlaybackMediaSourceId === normalizedMediaSourceId) {
            return;
        }

        var itemChanged = currentMediaSessionItemId !== normalizedItemId;
        currentMediaSessionItemId = normalizedItemId;
        currentPlaybackMediaSourceId = normalizedMediaSourceId;
        if (normalizedItemId && itemChanged) {
            // Only reset the detected range and re-arm the correction window
            // when the item itself changed. A bare mediaSourceId change (same
            // item, different stream metadata) should not wipe an
            // already-detected HDR signal — that would invite the PlaybackInfo
            // cache key to mismatch on the followup lookup and strand the
            // range at 'unknown', and re-arming the window would also reset
            // hdrUiInfoCorrectedHdrUntil and let later SDR overwrite HDR.
            setPlaybackDynamicRange('unknown', reason || 'item-changed');
            resetPlaybackVideoDelivery(reason || 'item-changed');
            armHdrUiInfoCorrectionWindow(reason || 'item-changed');
        }
    }

    // Classify on the path, the way isPlaybackInfoUrl already does. Testing the
    // raw string meant '/Items/x/PlaybackInfo?next=/sessions' and any hash route
    // ending in /sessions answered true here -- and the fetch wrapper checks this
    // first, so such a PlaybackInfo request was parsed as a session list and never
    // reached bitrate forcing, HDR detection or the burned-in subtitle patch.
    function isPlaybackSessionsUrl(url) {
        var pathname = webOSPlaybackInfoPatches.getUrlPathname(url).toLowerCase();
        if (pathname.charAt(pathname.length - 1) === '/') {
            pathname = pathname.substring(0, pathname.length - 1);
        }
        return pathname.substring(pathname.length - 9) === '/sessions';
    }

    function getPlaybackSessionDeviceId(transcodingUrl) {
        var deviceId = webOSPlaybackInfoPatches.getQueryParameterValue(transcodingUrl, 'DeviceId')
            || webOSPlaybackInfoPatches.getQueryParameterValue(transcodingUrl, 'deviceId');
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
        var apiKey = webOSPlaybackInfoPatches.getQueryParameterValue(playbackInfoUrl, 'ApiKey')
            || webOSPlaybackInfoPatches.getQueryParameterValue(playbackInfoUrl, 'api_key');
        if (apiKey) {
            query.push('ApiKey=' + encodeURIComponent(apiKey));
        }
        return sessionUrl + (query.length ? '?' + query.join('&') : '');
    }

    function createPlaybackSessionFetchInit(input, init) {
        var inherited = buildFetchInitFromRequest(input, init);
        var result = { method: 'GET' };
        var keys = [
            'headers',
            'mode',
            'credentials',
            'cache',
            'redirect',
            'referrer',
            'referrerPolicy',
            'integrity'
        ];
        for (var i = 0; i < keys.length; i++) {
            if (typeof inherited[keys[i]] !== 'undefined') {
                result[keys[i]] = inherited[keys[i]];
            }
        }
        return result;
    }

    function clearPlaybackSessionProbeTimers(clearProbe) {
        playbackSessionProbeGeneration++;
        for (var i = 0; i < playbackSessionProbeTimers.length; i++) {
            clearTimeout(playbackSessionProbeTimers[i]);
        }
        playbackSessionProbeTimers = [];
        if (clearProbe) {
            latestPlaybackSessionProbe = null;
        }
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

    function findCurrentPlaybackSession(payload, probe) {
        var sessions = toArray(payload);
        if (!sessions.length && payload && typeof payload === 'object') {
            sessions = toArray(payload.Items || payload.items);
        }

        var expectedItemId = probe && probe.itemId
            ? probe.itemId.toString()
            : (currentMediaSessionItemId || latestPlaybackInfoRequestItemId);
        var expectedMediaSourceId = probe && probe.mediaSourceId
            ? probe.mediaSourceId.toString()
            : currentPlaybackMediaSourceId;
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

    function applyPlaybackSessionsPayload(payload, probe, reason) {
        if (playbackState !== PlaybackState.PLAYING) {
            return false;
        }

        var expectedItemId = probe && probe.itemId ? probe.itemId.toString() : null;
        var activeItemId = currentMediaSessionItemId || latestPlaybackInfoRequestItemId;
        if (expectedItemId && activeItemId && expectedItemId !== activeItemId.toString()) {
            return false;
        }

        var session = findCurrentPlaybackSession(payload, probe);
        var delivery = webOSHdrDecisions.getPlaybackVideoDeliveryFromSession(session);
        if (delivery === 'unknown') {
            return false;
        }

        var itemId = expectedItemId || (activeItemId ? activeItemId.toString() : null);
        var mediaSourceId = probe && probe.mediaSourceId
            ? probe.mediaSourceId
            : currentPlaybackMediaSourceId;
        cachePlaybackInfoVideoDeliveryHint(itemId, mediaSourceId, delivery);

        var transcodingInfo = session && (session.TranscodingInfo || session.transcodingInfo);
        var hasVideoDirect = !!(transcodingInfo
            && (Object.prototype.hasOwnProperty.call(transcodingInfo, 'IsVideoDirect')
                || Object.prototype.hasOwnProperty.call(transcodingInfo, 'isVideoDirect')));
        // Authoritative exactly when the probe is done: the running session has
        // answered the question the probe was asking.
        var settled = hasVideoDirect || delivery === 'directplay' || delivery === 'directstream';
        setPlaybackVideoDelivery(delivery, (reason || 'sessions') + (hasVideoDirect ? '-is-video-direct' : '-play-method'), settled);
        if (settled) {
            clearPlaybackSessionProbeTimers(false);
        }
        return true;
    }

    function inspectPlaybackSessionsFetchResult(fetchResult, probe, reason) {
        if (!fetchResult || typeof fetchResult.then !== 'function') {
            return fetchResult;
        }

        // applyPlaybackSessionsPayload discards everything outside playback, and
        // Jellyfin Web's dashboard and remote-control views poll /Sessions every
        // few seconds with a payload that carries every session's NowPlayingItem
        // and MediaStreams. Cloning and parsing that a second time only to throw
        // it away is the most expensive no-op in the wrapper.
        if (playbackState !== PlaybackState.PLAYING) {
            return fetchResult;
        }

        return fetchResult.then(function (response) {
            try {
                if (response && typeof response.clone === 'function' && isSuccessfulResponseStatus(response)) {
                    response.clone().json().then(function (payload) {
                        try {
                            applyPlaybackSessionsPayload(payload, probe, reason || 'sessions-fetch');
                        } catch (error) {
                            debugLog('Failed to apply Sessions payload:', error);
                        }
                    }, function () {
                        // Ignore payload parse errors.
                    });
                }
            } catch (error) {
                debugLog('Failed to inspect Sessions response:', error);
            }
            return response;
        });
    }

    function runPlaybackSessionFetchProbe(probe) {
        if (!playbackSessionProbeFetch || !probe.url) {
            return;
        }
        var inspected = inspectPlaybackSessionsFetchResult(
            playbackSessionProbeFetch(probe.url, probe.fetchInit),
            probe,
            'sessions-probe'
        );
        if (inspected && typeof inspected.then === 'function') {
            inspected.then(null, function (error) {
                debugLog('Playback Sessions probe failed:', error);
            });
        }
    }

    function runPlaybackSessionProbe(probe, generation) {
        if (!probe
            || generation !== playbackSessionProbeGeneration
            || playbackState !== PlaybackState.PLAYING
            || latestPlaybackSessionProbe !== probe
            || probe.sequence !== latestPlaybackInfoRequestSequence) {
            return;
        }

        var apiClient = window.ApiClient;
        if (apiClient && typeof apiClient.getSessions === 'function') {
            try {
                var sessionsRequest = apiClient.getSessions({ deviceId: probe.deviceId });
                if (sessionsRequest && typeof sessionsRequest.then === 'function') {
                    sessionsRequest.then(function (payload) {
                        if (generation === playbackSessionProbeGeneration) {
                            applyPlaybackSessionsPayload(payload, probe, 'sessions-api-client');
                        }
                    }, function () {
                        if (generation === playbackSessionProbeGeneration) {
                            runPlaybackSessionFetchProbe(probe);
                        }
                    });
                    return;
                }
            } catch (error) {
                debugLog('ApiClient.getSessions failed:', error);
            }
        }

        runPlaybackSessionFetchProbe(probe);
    }

    function schedulePlaybackSessionProbes() {
        clearPlaybackSessionProbeTimers(false);
        if (playbackState !== PlaybackState.PLAYING
            || !latestPlaybackSessionProbe
            || !latestPlaybackSessionProbe.requiresRuntimeVerdict
            || latestPlaybackSessionProbe.sequence !== latestPlaybackInfoRequestSequence) {
            return;
        }

        var probe = latestPlaybackSessionProbe;
        var generation = playbackSessionProbeGeneration;
        var delays = [750, 2500, 6000];
        for (var i = 0; i < delays.length; i++) {
            (function (delay) {
                playbackSessionProbeTimers.push(setTimeout(function () {
                    runPlaybackSessionProbe(probe, generation);
                }, delay));
            })(delays[i]);
        }
    }

    function rememberPlaybackSessionProbe(itemId, mediaSourceId, mediaSource, videoDelivery, context) {
        if (!context || context.epoch !== playbackInfoPlaybackEpoch) {
            return;
        }
        if (context.sequence && context.sequence !== latestPlaybackInfoRequestSequence) {
            return;
        }

        var transcodingUrl = mediaSource && (mediaSource.TranscodingUrl || mediaSource.transcodingUrl);
        var deviceId = getPlaybackSessionDeviceId(transcodingUrl);
        latestPlaybackSessionProbe = {
            epoch: context.epoch,
            sequence: context.sequence,
            itemId: itemId ? itemId.toString() : null,
            mediaSourceId: mediaSourceId ? mediaSourceId.toString() : null,
            deviceId: deviceId,
            url: buildPlaybackSessionsUrl(context.url, deviceId),
            fetchInit: context.sessionFetchInit || { method: 'GET' },
            // Also re-probe when the new prediction contradicts what the
            // running session last reported: the prediction no longer wins, so
            // the session has to be re-read for the verdict to move at all.
            requiresRuntimeVerdict: videoDelivery === 'transcode'
                || videoDelivery === 'unknown'
                || (playbackVideoDeliveryAuthoritative && playbackVideoDelivery !== videoDelivery)
        };

        if (playbackState === PlaybackState.PLAYING) {
            schedulePlaybackSessionProbes();
        }
    }

    function hasStoredConcreteQualitySelection() {
        // Jellyfin Web stores one flag per network context. The key suffix is
        // IsInNetwork, while the stored value is 'true' for Auto and 'false'
        // for a concrete bitrate. A concrete choice in either context is a
        // durable preference and wins over the startup force.
        //
        // The endpoint's IsInNetwork value is not knowable here, so a pick made
        // in either network context counts as a pick. That errs toward leaving
        // the user's choice alone, which is the safe direction.
        try {
            var storage = window.localStorage;
            if (!storage) {
                return false;
            }
            return !!webOSPlaybackInfoPatches.hasStoredConcreteVideoQualitySelection(storage);
        } catch (error) {
            debugLog('Failed to read Jellyfin quality selection setting:', error && error.message ? error.message : error);
            return false;
        }
    }

    function applyPlaybackInfoMaxBitrateUrlAndArmForce(url, source) {
        if (!webOSPlaybackInfoPatches.isPlaybackInfoUrl(url)) {
            return {
                url: url,
                targetBitrate: 0
            };
        }

        var playbackInfoItemId = webOSPlaybackInfoPatches.extractItemIdFromPlaybackInfoUrl(url);
        if (!shouldForcePlaybackStartMaxBitrate()
            && playbackInfoItemId
            && playbackInfoItemId !== currentMediaSessionItemId
            && playbackInfoItemId !== lastPlaybackInfoMaxBitrateItemId) {
            // Record only when the re-arm fires: a speculative PlaybackInfo for
            // the next item (prefetch) must not mark that item as already
            // handled, or its startup force would never fire.
            lastPlaybackInfoMaxBitrateItemId = playbackInfoItemId;
            startPlaybackStartMaxBitrateForce('playbackinfo-item-change-' + source);
        }

        // The fork only raises the ceiling inside the short playback-start
        // window. Outside it, requests pass through untouched, so a bitrate
        // the player's own bandwidth detection has lowered on a congested
        // network holds instead of being re-raised into a buffering loop.
        // A pick made in the player this session, or a concrete value stored
        // via Jellyfin Web's quality setting, disables the forcing entirely.
        //
        // The stored value is also re-read live, not just snapshotted at arm
        // time: Jellyfin Web writes the concrete-pick flag before it issues the
        // PlaybackInfo for that pick, so this catches a selection whose menu
        // markup the action-sheet click hook did not recognize. It is capped at
        // PLAYBACK_START_MAX_BITRATE_FORCE_REQUEST_LIMIT reads per playback.
        var shouldForce = shouldForcePlaybackStartMaxBitrate()
            && !userSelectedPlaybackQualityInSession
            && !storedConcreteQualityPickAtArm
            && !hasStoredConcreteQualitySelection();
        var minimumBitrate = shouldForce ? webOSQualityMenu.getHighestKnownBitrateOption() : 0;
        var patched = webOSPlaybackInfoPatches.enforceMaxBitrateUrl(url, minimumBitrate, PLAYBACK_INFO_MAX_BITRATE_PARAM);
        if (shouldForce) {
            markPlaybackStartMaxBitrateForced(source, patched.targetBitrate);
        }

        return {
            url: patched.url,
            targetBitrate: patched.targetBitrate
        };
    }

    function enforcePlaybackInfoMaxBitrateBody(body, targetBitrate, source) {
        return webOSPlaybackInfoPatches.enforceMaxBitrateBody(body, targetBitrate, {
            source: source,
            debugLog: debugLog,
            patchProfile: applyPlaybackCompatibilityProfilePatches
        });
    }

    function createPlaybackInfoRequestContext(url) {
        playbackInfoRequestSequence++;
        latestPlaybackInfoRequestSequence = playbackInfoRequestSequence;
        latestPlaybackInfoRequestItemId = webOSPlaybackInfoPatches.extractItemIdFromPlaybackInfoUrl(url);
        return {
            epoch: playbackInfoPlaybackEpoch,
            sequence: playbackInfoRequestSequence,
            itemId: latestPlaybackInfoRequestItemId,
            url: url,
            sessionFetchInit: null
        };
    }

    function shouldApplyPlaybackInfoResponse(itemId, mediaSourceId, context) {
        var normalizedItemId = itemId ? itemId.toString() : null;
        var normalizedMediaSourceId = mediaSourceId ? mediaSourceId.toString() : null;
        var contextEpoch = context && typeof context.epoch === 'number' ? context.epoch : playbackInfoPlaybackEpoch;
        var contextSequence = context && typeof context.sequence === 'number' ? context.sequence : 0;

        if (contextEpoch !== playbackInfoPlaybackEpoch) {
            return false;
        }

        if (playbackState !== PlaybackState.PLAYING) {
            return false;
        }

        if (!normalizedItemId) {
            return true;
        }

        if (currentMediaSessionItemId === normalizedItemId) {
            if (currentPlaybackMediaSourceId
                && normalizedMediaSourceId
                && currentPlaybackMediaSourceId !== normalizedMediaSourceId) {
                return false;
            }

            return true;
        }

        if (currentMediaSessionItemId && currentMediaSessionItemId !== normalizedItemId) {
            return false;
        }

        if (!currentMediaSessionItemId) {
            // Accept the response without waiting for updateMediaSession when this
            // is the most recent PlaybackInfo request. Some Jellyfin Web flows
            // never call updateMediaSession, which would otherwise leave the
            // PlaybackInfo-detected range stranded in the cache forever.
            return !!(contextSequence && contextSequence === latestPlaybackInfoRequestSequence);
        }

        if (contextSequence
            && contextSequence < latestPlaybackInfoRequestSequence
            && latestPlaybackInfoRequestItemId
            && latestPlaybackInfoRequestItemId !== normalizedItemId
            && (!currentMediaSessionItemId || currentMediaSessionItemId !== normalizedItemId)) {
            return false;
        }

        return true;
    }

    function rememberPendingPlaybackInfoDynamicRange(itemId, mediaSourceId, hint, videoDelivery, context, reason) {
        var normalizedVideoDelivery = webOSHdrDecisions.normalizePlaybackVideoDelivery(videoDelivery);
        if (hint !== 'hdr' && hint !== 'sdr' && normalizedVideoDelivery === 'unknown') {
            return;
        }

        var contextEpoch = context && typeof context.epoch === 'number' ? context.epoch : playbackInfoPlaybackEpoch;
        var contextSequence = context && typeof context.sequence === 'number' ? context.sequence : 0;
        if (contextEpoch !== playbackInfoPlaybackEpoch) {
            return;
        }

        pendingPlaybackInfoDynamicRange = {
            epoch: contextEpoch,
            sequence: contextSequence,
            itemId: itemId ? itemId.toString() : null,
            mediaSourceId: mediaSourceId ? mediaSourceId.toString() : null,
            hint: hint === 'hdr' || hint === 'sdr' ? hint : 'unknown',
            videoDelivery: normalizedVideoDelivery,
            reason: reason || 'playbackinfo-pending'
        };
        debugLog('Pending PlaybackInfo dynamic range stored:', pendingPlaybackInfoDynamicRange);
    }

    function applyPendingPlaybackInfoDynamicRange(reason) {
        var pending = pendingPlaybackInfoDynamicRange;
        if (!pending) {
            return false;
        }

        if (pending.epoch !== playbackInfoPlaybackEpoch) {
            pendingPlaybackInfoDynamicRange = null;
            return false;
        }

        if (pending.sequence
            && latestPlaybackInfoRequestSequence
            && pending.sequence < latestPlaybackInfoRequestSequence
            && latestPlaybackInfoRequestItemId
            && latestPlaybackInfoRequestItemId !== pending.itemId) {
            pendingPlaybackInfoDynamicRange = null;
            return false;
        }

        if (currentMediaSessionItemId && pending.itemId && currentMediaSessionItemId !== pending.itemId) {
            pendingPlaybackInfoDynamicRange = null;
            return false;
        }

        pendingPlaybackInfoDynamicRange = null;
        if (pending.itemId) {
            setCurrentPlaybackItemId(pending.itemId, pending.mediaSourceId, 'item-changed-playbackinfo-pending');
        }
        setPlaybackVideoDelivery(pending.videoDelivery, reason || pending.reason);
        if (pending.hint !== 'unknown') {
            setPlaybackDynamicRange(pending.hint, reason || pending.reason);
            return true;
        }
        return false;
    }

    function isSubtitleMediaStream(stream) {
        if (webOSMediaStreams.hasDeclaredStreamType(stream)) {
            return webOSMediaStreams.isSubtitleMediaStream(stream);
        }

        // Diagnostics only: when a stream declares no type at all, a recognised
        // subtitle codec is still a usable signal here. The shared predicate
        // deliberately stops at "did not say", so this extra step stays local
        // rather than changing what the playback decisions classify.
        return !!getClientRenderableSubtitleFormat(stream);
    }

    function getClientRenderableSubtitleFormat(stream) {
        if (!stream || typeof stream !== 'object') {
            return null;
        }

        var codec = stream.Codec || stream.codec || stream.Format || stream.format || '';
        codec = codec.toString().toLowerCase();
        if (codec === 'ass' || codec === 'ssa') {
            return codec;
        }

        if (codec === 'pgssub' || codec === 'pgs' || codec === 'hdmv_pgs_subtitle') {
            return 'pgssub';
        }

        if (codec === 'vobsub' || codec === 'dvdsub' || codec === 'dvd_subtitle') {
            return 'vobsub';
        }

        return null;
    }

    function applyPendingPlaybackInfoHint() {
        // The PlaybackInfo response often arrives before playbackState reaches
        // PLAYING (Jellyfin Web typically fetches PlaybackInfo, then calls
        // enableFullscreen). The XHR/fetch hook caches the hint but
        // shouldApplyPlaybackInfoResponse blocks the immediate apply on
        // playbackState !== PLAYING, and updateMediaSession — the only other
        // consumer of the cache — is not guaranteed to fire. So when we
        // finally enter PLAYING, pull the cached hint for the latest known
        // PlaybackInfo item ourselves.
        if (playbackState !== PlaybackState.PLAYING) {
            return;
        }
        if (playbackDynamicRange !== 'unknown') {
            return;
        }
        if (!latestPlaybackInfoRequestItemId) {
            return;
        }

        var prefix = latestPlaybackInfoRequestItemId.toString() + '|';
        var pendingHint = 'unknown';
        var pendingVideoDelivery = 'unknown';

        // The cache is keyed '<itemId>|<mediaSourceId>' and survives across
        // playbacks, so an item with several versions accumulates one entry per
        // media source. Prefer the key the most recent PlaybackInfo response for
        // this playback actually wrote: scanning by itemId prefix and preferring
        // 'hdr' let another version's hint dim an SDR playback, and because that
        // HDR then latches the correction window, the correct SDR arriving later
        // from PlaybackInfo, the media session or item metadata was discarded.
        var exactCacheKey = latestPlaybackInfoCacheKey
            && latestPlaybackInfoCacheEpoch === playbackInfoPlaybackEpoch
            && latestPlaybackInfoCacheKey.indexOf(prefix) === 0
            ? latestPlaybackInfoCacheKey
            : null;

        if (exactCacheKey) {
            pendingHint = playbackInfoDynamicRangeHints[exactCacheKey] || 'unknown';
            pendingVideoDelivery = playbackInfoVideoDeliveryHints[exactCacheKey] || 'unknown';
        } else {
            // No response recorded for this playback: fall back to the item's
            // cached sources, but only when they agree. A disagreement means we
            // cannot tell which version is playing, and 'unknown' is the safe
            // answer — it keeps the UI scan and the item-metadata fallback armed.
            for (var key in playbackInfoDynamicRangeHints) {
                if (!Object.prototype.hasOwnProperty.call(playbackInfoDynamicRangeHints, key)) {
                    continue;
                }
                if (key.indexOf(prefix) !== 0) {
                    continue;
                }

                var entryHint = playbackInfoDynamicRangeHints[key];
                if (entryHint !== 'hdr' && entryHint !== 'sdr') {
                    continue;
                }
                if (pendingHint !== 'unknown' && pendingHint !== entryHint) {
                    pendingHint = 'unknown';
                    pendingVideoDelivery = 'unknown';
                    break;
                }

                pendingHint = entryHint;
                if (pendingVideoDelivery === 'unknown') {
                    pendingVideoDelivery = playbackInfoVideoDeliveryHints[key] || 'unknown';
                }
            }
        }

        if (pendingHint === 'unknown') {
            return;
        }

        if (!currentMediaSessionItemId) {
            setCurrentPlaybackItemId(latestPlaybackInfoRequestItemId, currentPlaybackMediaSourceId, 'pending-playbackinfo');
        }
        if (pendingVideoDelivery !== 'unknown') {
            setPlaybackVideoDelivery(pendingVideoDelivery, 'playbackinfo-pending');
        }
        setPlaybackDynamicRange(pendingHint, 'playbackinfo-pending');
    }

    function getVideoStreamDiagnostic(payload, mediaSourceId) {
        // VideoProfileNotSupported and friends are decided from these exact
        // fields, so print them next to the reason instead of guessing.
        var selectedSource = webOSHdrDecisions.getSelectedPlaybackInfoMediaSource(payload, mediaSourceId);
        if (!selectedSource) {
            return 'none';
        }

        var streams = toArray(selectedSource.MediaStreams || selectedSource.mediaStreams);
        for (var i = 0; i < streams.length; i++) {
            var stream = streams[i];
            if (!webOSMediaStreams.isVideoMediaStream(stream)) {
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

    function getTranscodeReasonsDiagnostic(payload, mediaSourceId) {
        // Jellyfin puts the decision it actually made in the transcoding URL, so
        // this is the authoritative answer to "why is this transcoding".
        var selectedSource = webOSHdrDecisions.getSelectedPlaybackInfoMediaSource(payload, mediaSourceId);
        if (!selectedSource) {
            return 'none';
        }

        var transcodingUrl = selectedSource.TranscodingUrl || selectedSource.transcodingUrl;
        if (!transcodingUrl) {
            return 'direct';
        }

        var reasons = webOSPlaybackInfoPatches.getQueryParameterValue(transcodingUrl, 'TranscodeReasons');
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

    function getPgsSubtitleDeliveryDiagnostic(payload, mediaSourceId) {
        if (!payload || typeof payload !== 'object') {
            return 'none';
        }

        var selectedSource = webOSHdrDecisions.getSelectedPlaybackInfoMediaSource(payload, mediaSourceId);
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
            if (!stream) {
                continue;
            }
            if (!isSubtitleMediaStream(stream)) {
                continue;
            }
            var subtitleFormat = getClientRenderableSubtitleFormat(stream);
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

    function applyDynamicRangeFromPlaybackInfo(payload, sourceUrl, reason, context) {
        if (!webOSPlaybackInfoPatches.isPlaybackInfoUrl(sourceUrl)) {
            return;
        }

        var itemId = webOSPlaybackInfoPatches.extractItemIdFromPlaybackInfoUrl(sourceUrl);
        var mediaSourceId = webOSHdrDecisions.getSelectedMediaSourceId(payload) || currentPlaybackMediaSourceId;
        var selectedMediaSource = webOSHdrDecisions.getSelectedPlaybackInfoMediaSource(payload, mediaSourceId);
        var hint = webOSHdrDecisions.getDynamicRangeHintFromPlaybackInfoPayload(payload, mediaSourceId);
        var videoDelivery = webOSHdrDecisions.getPlaybackVideoDeliveryFromPlaybackInfoPayload(payload, mediaSourceId);
        var pgsDeliveryDiagnostic = getPgsSubtitleDeliveryDiagnostic(payload, mediaSourceId);
        var transcodeReasonsDiagnostic = getTranscodeReasonsDiagnostic(payload, mediaSourceId);
        var videoStreamDiagnostic = getVideoStreamDiagnostic(payload, mediaSourceId);
        hdrDetectionPlaybackInfoLastHint = hint;
        hdrDetectionPlaybackInfoCount++;
        cachePlaybackInfoDynamicRangeHint(itemId, mediaSourceId, hint);
        cachePlaybackInfoVideoDeliveryHint(itemId, mediaSourceId, videoDelivery);

        // Remember which cache entry this playback's own response wrote, so a
        // later pending-hint apply reads that media source instead of guessing
        // across every version of the item. Responses from a previous playback
        // epoch must not claim the slot.
        var responseEpoch = context && typeof context.epoch === 'number' ? context.epoch : playbackInfoPlaybackEpoch;
        if (itemId && responseEpoch === playbackInfoPlaybackEpoch) {
            latestPlaybackInfoCacheKey = getDynamicRangeCacheKey(itemId, mediaSourceId);
            latestPlaybackInfoCacheEpoch = responseEpoch;
        }
        if (playbackState !== PlaybackState.PLAYING) {
            if (playbackState !== PlaybackState.IDLE) {
                return;
            }
            pgsSubtitleDeliveryDiagnostic = pgsDeliveryDiagnostic;
            playbackTranscodeReasonsDiagnostic = transcodeReasonsDiagnostic;
            playbackVideoStreamDiagnostic = videoStreamDiagnostic;
            rememberPendingPlaybackInfoDynamicRange(itemId, mediaSourceId, hint, videoDelivery, context, reason);
            rememberPlaybackSessionProbe(itemId, mediaSourceId, selectedMediaSource, videoDelivery, context);
            return;
        }
        if (!shouldApplyPlaybackInfoResponse(itemId, mediaSourceId, context)) {
            return;
        }
        pgsSubtitleDeliveryDiagnostic = pgsDeliveryDiagnostic;
        playbackTranscodeReasonsDiagnostic = transcodeReasonsDiagnostic;
        playbackVideoStreamDiagnostic = videoStreamDiagnostic;

        if (itemId) {
            setCurrentPlaybackItemId(itemId, mediaSourceId, 'item-changed-playbackinfo');
        }
        rememberPlaybackSessionProbe(itemId, mediaSourceId, selectedMediaSource, videoDelivery, context);
        setPlaybackVideoDelivery(videoDelivery, reason || 'playbackinfo');

        if (hint !== 'unknown') {
            setPlaybackDynamicRange(hint, reason || 'playbackinfo');
        }
    }

    function isSubtitleDeliveryUrl(url) {
        return webOSPlaybackInfoPatches.getUrlPathname(url).toLowerCase().indexOf('/subtitles/') !== -1;
    }

    function recordSubtitleFetchDiagnostic(url, status, bytes, body) {
        // Full path from /Videos/ onward (query/api_key stripped) so the exact
        // itemId/mediaSourceId/index/format is visible for comparing a working
        // vs failing subtitle fetch. On error, append a short response-body
        // snippet — the server usually states why (e.g. source/stream not found).
        var path = (url || '').toString();
        var videosPos = path.toLowerCase().indexOf('/videos/');
        if (videosPos !== -1) {
            path = path.substring(videosPos);
        }
        var queryPos = path.indexOf('?');
        if (queryPos !== -1) {
            path = path.substring(0, queryPos);
        }

        var parts = [];
        parts.push(status ? status.toString() : 'err');
        if (typeof bytes === 'number' && bytes >= 0) {
            parts.push(bytes.toString() + 'b');
        }
        parts.push(path);
        if (body) {
            var snippet = body.toString().replace(/\s+/g, ' ').substring(0, 80);
            if (snippet) {
                parts.push('| ' + snippet);
            }
        }
        pgsSubtitleFetchDiagnostic = parts.join(' ');
    }

    function inspectSubtitleFetchResult(fetchResult, url) {
        if (!fetchResult || typeof fetchResult.then !== 'function') {
            return fetchResult;
        }

        return fetchResult.then(function (response) {
            try {
                var status = response && typeof response.status === 'number' ? response.status : 0;
                var bytes = -1;
                if (response && response.headers && typeof response.headers.get === 'function') {
                    var lengthHeader = response.headers.get('Content-Length');
                    if (lengthHeader) {
                        var parsedLength = parseInt(lengthHeader, 10);
                        if (!isNaN(parsedLength)) {
                            bytes = parsedLength;
                        }
                    }
                }
                recordSubtitleFetchDiagnostic(url, status, bytes, null);
                if (status >= 400 && response && typeof response.clone === 'function') {
                    try {
                        response.clone().text().then(function (text) {
                            recordSubtitleFetchDiagnostic(url, status, bytes, text);
                        }, function () {
                            // Ignore body read errors.
                        });
                    } catch (cloneError) {
                        // Ignore clone failures.
                    }
                }
            } catch (error) {
                debugLog('Failed to inspect subtitle fetch response:', error);
            }
            return response;
        }, function (error) {
            recordSubtitleFetchDiagnostic(url, 0, -1, null);
            throw error;
        });
    }

    function inspectSubtitleXhrResponse(xhr) {
        try {
            if (!xhr || !isSubtitleDeliveryUrl(xhr.__webOsSubtitleUrl)) {
                return;
            }
            var status = xhr.status || 0;
            var bytes = -1;
            var body = null;
            try {
                if (xhr.response && typeof xhr.response.byteLength === 'number') {
                    bytes = xhr.response.byteLength;
                } else if (xhr.response && typeof xhr.response.size === 'number') {
                    bytes = xhr.response.size;
                } else if (typeof xhr.responseText === 'string') {
                    bytes = xhr.responseText.length;
                }
                if (status >= 400 && typeof xhr.responseText === 'string') {
                    body = xhr.responseText;
                }
            } catch (responseError) {
                bytes = -1;
            }
            recordSubtitleFetchDiagnostic(xhr.__webOsSubtitleUrl, status, bytes, body);
        } catch (error) {
            // Ignore subtitle diagnostic read errors.
        }
    }

    function patchBurnedInSubtitleDelivery(payload, source) {
        // The returned TranscodingUrl is the only honest signal here: a server
        // that can burn the subtitle in announces it (10.10+ MediaInfoHelper
        // appends `&alwaysBurnInSubtitleWhenTranscoding=true`), and a server
        // that does not announce it cannot burn it in either, so there is
        // nothing to de-duplicate. Reading the localStorage setting instead
        // would force Encode on those servers and leave no subtitle at all.
        var burnInFromResponse = webOSPlaybackInfoPatches.hasAlwaysBurnInSubtitleTranscodingUrl(payload);
        if (!burnInFromResponse) {
            subtitleBurnInFixDiagnostic = 'off';
            return false;
        }

        var changed = webOSPlaybackInfoPatches.patchBurnedInSubtitleDelivery(payload, {
            source: source,
            debugLog: debugLog
        });
        subtitleBurnInFixDiagnostic = (changed ? 'on/fixed:' : 'on/skip:') + source;
        return changed;
    }

    function rebuildPlaybackInfoResponse(response, payload) {
        // Response bodies are one-shot, so a patched payload has to be handed
        // back as a fresh Response. Status and headers are carried over so the
        // api client still sees the original result.
        try {
            if (typeof window.Response !== 'function') {
                return response;
            }

            var headers = response.headers;
            if (typeof window.Headers === 'function') {
                // The rewritten body has its own length; a copied Content-Length
                // would describe the server's original payload.
                headers = new window.Headers(response.headers);
                headers['delete']('content-length');
            }

            return new window.Response(JSON.stringify(payload), {
                status: response.status,
                statusText: response.statusText,
                headers: headers
            });
        } catch (error) {
            debugLog('Failed to rebuild patched PlaybackInfo response:', error);
            return response;
        }
    }

    // Same gate the XHR path has always applied. A status of 0 means "no status
    // to judge" (an opaque or not-yet-populated response) and is let through
    // there too.
    function isSuccessfulResponseStatus(response) {
        var status = response && typeof response.status === 'number' ? response.status : 0;
        return !status || (status >= 200 && status < 300);
    }

    function inspectPlaybackInfoFetchResult(fetchResult, url, context) {
        if (!webOSPlaybackInfoPatches.isPlaybackInfoUrl(url) || !fetchResult || typeof fetchResult.then !== 'function') {
            return fetchResult;
        }

        return fetchResult.then(function (response) {
            // An error body still parses as JSON -- ProblemDetails does -- and
            // used to be fed to the state machine as if it described the
            // playback: a 500 could set the current item, record an unknown
            // delivery and arm a Sessions probe. The XHR twin stops here.
            if (!response || typeof response.clone !== 'function' || !isSuccessfulResponseStatus(response)) {
                return response;
            }

            var clone;
            try {
                clone = response.clone();
            } catch (error) {
                debugLog('Failed to clone PlaybackInfo response:', error);
                return response;
            }

            return clone.json().then(function (payload) {
                // Everything here is the fork's own bookkeeping and must never
                // reject the promise Jellyfin Web is awaiting for this request.
                // The outer try only ever covered the synchronous clone(), so a
                // throw in the inspection turned a correct server response into
                // a playback error. The XHR twin wraps the identical calls.
                try {
                    applyDynamicRangeFromPlaybackInfo(payload, url, 'playbackinfo-fetch', context);
                    return patchBurnedInSubtitleDelivery(payload, 'fetch')
                        ? rebuildPlaybackInfoResponse(response, payload)
                        : response;
                } catch (error) {
                    debugLog('Failed to inspect fetch PlaybackInfo response:', error);
                    return response;
                }
            }, function () {
                // Ignore payload parse errors.
                return response;
            });
        });
    }

    function getXhrResponseTypeName(xhr) {
        try {
            return (xhr.responseType || '').toString();
        } catch (error) {
            return '';
        }
    }

    function readPlaybackInfoXhrPayload(xhr) {
        var responseType = getXhrResponseTypeName(xhr);
        if (responseType === 'json') {
            var jsonResponse = null;
            try {
                jsonResponse = xhr.response;
            } catch (error) {
                jsonResponse = null;
            }
            return jsonResponse && typeof jsonResponse === 'object'
                ? { payload: jsonResponse, live: true }
                : null;
        }

        if (responseType !== '' && responseType !== 'text') {
            return null;
        }

        var responseText = '';
        try {
            responseText = xhr.responseText || '';
        } catch (error) {
            responseText = '';
        }
        if (!responseText) {
            return null;
        }

        try {
            return { payload: JSON.parse(responseText), live: false };
        } catch (error) {
            return null;
        }
    }

    function shadowXhrTextResponse(xhr, text) {
        // An XHR body cannot be replaced, so the rewritten JSON is exposed by
        // shadowing the prototype getters with own properties on the instance.
        // They are removed again on the next open() so a reused XHR cannot
        // serve a stale body.
        var descriptor = {
            configurable: true,
            enumerable: false,
            get: function () {
                return text;
            }
        };

        Object.defineProperty(xhr, 'responseText', descriptor);
        xhr.__webOsPlaybackInfoShadowedText = true;

        var responseType = getXhrResponseTypeName(xhr);
        if (responseType === '' || responseType === 'text') {
            Object.defineProperty(xhr, 'response', descriptor);
            xhr.__webOsPlaybackInfoShadowedResponse = true;
        }
    }

    function clearXhrResponseShadow(xhr) {
        try {
            if (xhr.__webOsPlaybackInfoShadowedText) {
                delete xhr.responseText;
                xhr.__webOsPlaybackInfoShadowedText = false;
            }
            if (xhr.__webOsPlaybackInfoShadowedResponse) {
                delete xhr.response;
                xhr.__webOsPlaybackInfoShadowedResponse = false;
            }
        } catch (error) {
            debugLog('Failed to clear patched XHR PlaybackInfo response:', error);
        }
    }

    function patchPlaybackInfoXhrResponseBody(xhr) {
        try {
            if (xhr.__webOsPlaybackInfoBurnInHandled) {
                return;
            }
            if (xhr.status && (xhr.status < 200 || xhr.status >= 300)) {
                return;
            }

            var read = readPlaybackInfoXhrPayload(xhr);
            if (!read) {
                return;
            }

            xhr.__webOsPlaybackInfoBurnInHandled = true;
            if (!patchBurnedInSubtitleDelivery(read.payload, 'xhr')) {
                return;
            }
            if (read.live) {
                // responseType=json hands out the parsed object itself, so the
                // in-place edit is already what Jellyfin Web reads.
                return;
            }

            shadowXhrTextResponse(xhr, JSON.stringify(read.payload));
        } catch (error) {
            debugLog('Failed to patch XHR PlaybackInfo response:', error);
        }
    }

    function handlePlaybackInfoXhrReadyStateChange(xhr) {
        // readystatechange(DONE) is dispatched before load/loadend, and this
        // listener is registered from open(), so it runs before any handler the
        // api client assigns afterwards. That is the only window in which the
        // response body can still be corrected.
        if (!xhr || xhr.readyState !== 4 || !webOSPlaybackInfoPatches.isPlaybackInfoUrl(xhr.__webOsPlaybackInfoUrl)) {
            return;
        }

        inspectPlaybackInfoXhrResponse(xhr);
        patchPlaybackInfoXhrResponseBody(xhr);
    }

    function inspectPlaybackInfoXhrResponse(xhr) {
        try {
            if (!xhr || !webOSPlaybackInfoPatches.isPlaybackInfoUrl(xhr.__webOsPlaybackInfoUrl)) {
                return;
            }
            if (xhr.__webOsPlaybackInfoInspected) {
                return;
            }
            if (xhr.status && (xhr.status < 200 || xhr.status >= 300)) {
                return;
            }

            // Read before patchPlaybackInfoXhrResponseBody rewrites delivery
            // methods, so the diagnostics keep reporting what the server sent.
            var read = readPlaybackInfoXhrPayload(xhr);
            if (!read) {
                return;
            }

            xhr.__webOsPlaybackInfoInspected = true;
            applyDynamicRangeFromPlaybackInfo(read.payload, xhr.__webOsPlaybackInfoUrl, 'playbackinfo-xhr', xhr.__webOsPlaybackInfoContext);
        } catch (error) {
            // Ignore JSON parse errors.
        }
    }

    function inspectPlaybackSessionsXhrResponse(xhr) {
        try {
            if (!xhr || !isPlaybackSessionsUrl(xhr.__webOsPlaybackSessionsUrl)) {
                return;
            }
            if (xhr.status && (xhr.status < 200 || xhr.status >= 300)) {
                return;
            }
            var read = readPlaybackInfoXhrPayload(xhr);
            if (read) {
                applyPlaybackSessionsPayload(read.payload, null, 'sessions-existing-xhr');
            }
        } catch (error) {
            debugLog('Failed to inspect XHR Sessions response:', error);
        }
    }

    function isFetchRequest(input) {
        return typeof window.Request !== 'undefined' && input instanceof window.Request;
    }

    function initHasBody(init) {
        return !!(init && typeof init === 'object' && Object.prototype.hasOwnProperty.call(init, 'body'));
    }

    function getFetchMethod(input, init) {
        if (init && init.method) {
            return init.method.toString().toUpperCase();
        }
        if (isFetchRequest(input) && input.method) {
            return input.method.toString().toUpperCase();
        }
        return 'GET';
    }

    function copyRequestInitValue(target, source, key) {
        if (typeof target[key] === 'undefined' && typeof source[key] !== 'undefined') {
            target[key] = source[key];
        }
    }

    function buildFetchInitFromRequest(request, init) {
        var nextInit = init && typeof init === 'object' ? cloneShallowObject(init) : {};
        if (!isFetchRequest(request)) {
            return nextInit;
        }

        copyRequestInitValue(nextInit, request, 'method');
        copyRequestInitValue(nextInit, request, 'headers');
        copyRequestInitValue(nextInit, request, 'mode');
        copyRequestInitValue(nextInit, request, 'credentials');
        copyRequestInitValue(nextInit, request, 'cache');
        copyRequestInitValue(nextInit, request, 'redirect');
        copyRequestInitValue(nextInit, request, 'referrer');
        copyRequestInitValue(nextInit, request, 'referrerPolicy');
        copyRequestInitValue(nextInit, request, 'integrity');
        copyRequestInitValue(nextInit, request, 'keepalive');
        copyRequestInitValue(nextInit, request, 'signal');
        return nextInit;
    }

    function createFetchRequestFromPatchedBody(input, init, url, targetBitrate) {
        if (!isFetchRequest(input) || initHasBody(init)) {
            return null;
        }

        var method = getFetchMethod(input, init);
        if (method === 'GET' || method === 'HEAD') {
            return null;
        }

        if (input.bodyUsed || typeof input.clone !== 'function') {
            return null;
        }

        var clonedRequest;
        try {
            clonedRequest = input.clone();
        } catch (error) {
            return null;
        }

        if (!clonedRequest || typeof clonedRequest.text !== 'function') {
            return null;
        }

        return clonedRequest.text().then(function (bodyText) {
            var nextInit = buildFetchInitFromRequest(input, init);
            nextInit.body = enforcePlaybackInfoMaxBitrateBody(bodyText, targetBitrate, 'fetch-request');
            return new window.Request(url, nextInit);
        }, function () {
            return null;
        });
    }

    function initPlaybackInfoInterception() {
        if (playbackInfoInterceptionInitialized) {
            return;
        }
        playbackInfoInterceptionInitialized = true;

        if (window.fetch) {
            var originalFetch = window.fetch;
            playbackSessionProbeFetch = function (url, init) {
                return originalFetch.call(window, url, init);
            };
            // fetch() accepts a string, a Request (which carries .url) or a URL
            // (which carries .href and has no .url). Only the first two were
            // recognised, so fetch(new URL(...)) resolved to '' and bypassed
            // bitrate forcing, the burned-in subtitle patch, HDR detection and
            // the Sessions probe. XMLHttpRequest.open() has always stringified
            // its argument, so the two transports disagreed.
            function getFetchRequestUrl(input) {
                if (typeof input === 'string') {
                    return input;
                }
                if (!input) {
                    return '';
                }
                if (typeof input.url === 'string') {
                    return input.url;
                }
                if (typeof input.href === 'string') {
                    return input.href;
                }
                return '';
            }

            window.fetch = function () {
                var fetchThis = this;
                var input = arguments.length ? arguments[0] : null;
                var init = arguments.length > 1 ? arguments[1] : null;
                var hasInitArgument = arguments.length > 1;
                var url = '';
                try {
                    url = getFetchRequestUrl(input);
                } catch (error) {
                    url = '';
                }

                if (isPlaybackSessionsUrl(url)) {
                    return inspectPlaybackSessionsFetchResult(
                        originalFetch.apply(fetchThis, arguments),
                        null,
                        'sessions-existing-fetch'
                    );
                }

                if (isSubtitleDeliveryUrl(url)) {
                    return inspectSubtitleFetchResult(originalFetch.apply(fetchThis, arguments), url);
                }

                if (webOSPlaybackInfoPatches.isPlaybackInfoUrl(url)) {
                    return handlePlaybackInfoFetch(fetchThis, input, init, hasInitArgument, url);
                }

                // Not a PlaybackInfo request: pass it through untouched. This
                // used to fall through to the same call as the PlaybackInfo
                // branch, reading a `var` declared inside that branch and so
                // always undefined here -- harmless only because the callee
                // re-checked the URL.
                return originalFetch.apply(fetchThis, arguments);
            };

            // Rebuilding a Request around a rewritten URL is needed on both the
            // sync and the async path, and the block was duplicated verbatim.
            function rebuildRequestInput(nextInput, input, rewrittenUrl, urlWasRewritten) {
                if (!urlWasRewritten
                    || typeof window.Request === 'undefined'
                    || !(input instanceof window.Request)
                    || nextInput !== input) {
                    return nextInput;
                }

                try {
                    return new window.Request(rewrittenUrl, input);
                } catch (requestError) {
                    return rewrittenUrl;
                }
            }

            function buildFetchArgs(nextInput, nextInit, hasInitArgument) {
                var args = [nextInput];
                if (hasInitArgument || nextInit) {
                    args.push(nextInit);
                }
                return args;
            }

            function handlePlaybackInfoFetch(fetchThis, input, init, hasInitArgument, url) {
                var enforcedFetchBitrate = applyPlaybackInfoMaxBitrateUrlAndArmForce(url, 'fetch');
                var responseUrl = enforcedFetchBitrate.url;
                var urlWasRewritten = responseUrl !== url;
                var nextInput = input;
                var nextInit = init;
                var playbackInfoContext = createPlaybackInfoRequestContext(responseUrl);
                playbackInfoContext.sessionFetchInit = createPlaybackSessionFetchInit(input, init);

                if (urlWasRewritten) {
                    // A Request object keeps its identity here and is rebuilt
                    // later, once it is known whether the body was patched.
                    if (typeof window.Request === 'undefined' || !(input instanceof window.Request)) {
                        nextInput = responseUrl;
                    }
                }

                if (nextInit && typeof nextInit === 'object' && initHasBody(nextInit)) {
                    nextInit = cloneShallowObject(nextInit);
                    nextInit.body = enforcePlaybackInfoMaxBitrateBody(nextInit.body, enforcedFetchBitrate.targetBitrate, 'fetch');
                }

                var patchedRequestPromise = createFetchRequestFromPatchedBody(
                    input,
                    nextInit,
                    responseUrl,
                    enforcedFetchBitrate.targetBitrate
                );

                if (patchedRequestPromise) {
                    return patchedRequestPromise.then(function (patchedRequest) {
                        var asyncRequestArgs = patchedRequest
                            ? [patchedRequest]
                            : buildFetchArgs(
                                rebuildRequestInput(nextInput, input, responseUrl, urlWasRewritten),
                                nextInit,
                                hasInitArgument
                            );
                        return inspectPlaybackInfoFetchResult(
                            originalFetch.apply(fetchThis, asyncRequestArgs),
                            responseUrl,
                            playbackInfoContext
                        );
                    });
                }

                return inspectPlaybackInfoFetchResult(
                    originalFetch.apply(fetchThis, buildFetchArgs(
                        rebuildRequestInput(nextInput, input, responseUrl, urlWasRewritten),
                        nextInit,
                        hasInitArgument
                    )),
                    responseUrl,
                    playbackInfoContext
                );
            }
        }

        if (window.XMLHttpRequest && window.XMLHttpRequest.prototype) {
            var xhrProto = window.XMLHttpRequest.prototype;
            if (!xhrProto.__webOsPlaybackInfoHooked) {
                xhrProto.__webOsPlaybackInfoHooked = true;
                var originalXhrOpen = xhrProto.open;
                var originalXhrSend = xhrProto.send;
                var originalXhrSetRequestHeader = xhrProto.setRequestHeader;

                xhrProto.open = function () {
                    var requestUrl = '';
                    try {
                        requestUrl = arguments.length > 1 ? (arguments[1] || '').toString() : '';
                    } catch (error) {
                        requestUrl = '';
                    }

                    var openArgs = arguments;
                    clearXhrResponseShadow(this);
                    this.__webOsPlaybackInfoInspected = false;
                    this.__webOsPlaybackInfoBurnInHandled = false;
                    this.__webOsPlaybackInfoHeaders = {};
                    if (webOSPlaybackInfoPatches.isPlaybackInfoUrl(requestUrl)) {
                        var enforcedXhrBitrate = applyPlaybackInfoMaxBitrateUrlAndArmForce(requestUrl, 'xhr');
                        requestUrl = enforcedXhrBitrate.url;
                        this.__webOsPlaybackInfoMaxBitrate = enforcedXhrBitrate.targetBitrate;
                        this.__webOsPlaybackInfoContext = createPlaybackInfoRequestContext(requestUrl);
                        this.__webOsPlaybackInfoContext.sessionFetchInit = {
                            method: 'GET',
                            headers: this.__webOsPlaybackInfoHeaders
                        };

                        // Registered here, not in send(), so this listener is
                        // ahead of the onreadystatechange/onloadend handler the
                        // api client assigns between open() and send().
                        if (!this.__webOsPlaybackInfoReadyStateHooked && this.addEventListener) {
                            this.__webOsPlaybackInfoReadyStateHooked = true;
                            this.addEventListener('readystatechange', function () {
                                handlePlaybackInfoXhrReadyStateChange(this);
                            });
                        }

                        var argsCopy = [];
                        for (var i = 0; i < arguments.length; i++) {
                            argsCopy[i] = arguments[i];
                        }
                        if (argsCopy.length > 1) {
                            argsCopy[1] = requestUrl;
                        }
                        openArgs = argsCopy;
                    } else {
                        this.__webOsPlaybackInfoMaxBitrate = 0;
                        this.__webOsPlaybackInfoContext = null;
                    }

                    this.__webOsPlaybackInfoUrl = requestUrl;
                    this.__webOsPlaybackSessionsUrl = isPlaybackSessionsUrl(requestUrl) ? requestUrl : null;
                    // Classified once here rather than re-derived from the URL
                    // in setRequestHeader (called per header) and send().
                    this.__webOsIsPlaybackInfo = webOSPlaybackInfoPatches.isPlaybackInfoUrl(requestUrl);
                    this.__webOsSubtitleUrl = isSubtitleDeliveryUrl(requestUrl) ? requestUrl : null;
                    return originalXhrOpen.apply(this, openArgs);
                };

                if (originalXhrSetRequestHeader) {
                    xhrProto.setRequestHeader = function (name, value) {
                        if (this.__webOsIsPlaybackInfo && this.__webOsPlaybackInfoHeaders) {
                            var normalizedName = name ? name.toString() : '';
                            if (normalizedName) {
                                this.__webOsPlaybackInfoHeaders[normalizedName] = value;
                            }
                        }
                        return originalXhrSetRequestHeader.apply(this, arguments);
                    };
                }

                xhrProto.send = function () {
                    var sendArgs = arguments;
                    if (this.__webOsIsPlaybackInfo && arguments.length) {
                        var sendArgsCopy = [];
                        for (var i = 0; i < arguments.length; i++) {
                            sendArgsCopy[i] = arguments[i];
                        }
                        sendArgsCopy[0] = enforcePlaybackInfoMaxBitrateBody(sendArgsCopy[0], this.__webOsPlaybackInfoMaxBitrate, 'xhr');
                        sendArgs = sendArgsCopy;
                    }

                    if (this.__webOsSubtitleUrl
                        && !this.__webOsSubtitleLoadendHooked
                        && this.addEventListener) {
                        this.__webOsSubtitleLoadendHooked = true;
                        this.addEventListener('loadend', function () {
                            inspectSubtitleXhrResponse(this);
                        });
                    }

                    if (this.__webOsPlaybackSessionsUrl
                        && !this.__webOsPlaybackSessionsLoadendHooked
                        && this.addEventListener) {
                        this.__webOsPlaybackSessionsLoadendHooked = true;
                        this.addEventListener('loadend', function () {
                            inspectPlaybackSessionsXhrResponse(this);
                        });
                    }

                    return originalXhrSend.apply(this, sendArgs);
                };
            }
        }
    }

    function isHdrUiDimmingAllowedForCurrentPlayback() {
        return playbackState === PlaybackState.PLAYING
            && playbackDynamicRange === 'hdr'
            && webOSHdrDecisions.isPlaybackVideoCopiedOrDirect(playbackVideoDelivery);
    }

    function applyPlaybackVideoDelivery(nextDelivery, reason, authoritative) {
        if (playbackVideoDelivery === nextDelivery) {
            if (authoritative) {
                playbackVideoDeliveryAuthoritative = true;
            }
            if (reason) {
                playbackVideoDeliveryReason = reason;
            }
            return;
        }

        var previousDelivery = playbackVideoDelivery;
        playbackVideoDelivery = nextDelivery;
        playbackVideoDeliveryAuthoritative = authoritative;
        playbackVideoDeliveryReason = reason || null;
        debugLog('Playback video delivery: ' + previousDelivery + ' -> ' + nextDelivery + ' (' + reason + ')');
        refreshHdrUiDimming('video-delivery');
    }

    // Playback boundaries clear the verdict outright. Every other caller is
    // either a prediction or an observation and goes through the ranking below.
    function resetPlaybackVideoDelivery(reason) {
        applyPlaybackVideoDelivery('unknown', reason, false);
    }

    function setPlaybackVideoDelivery(nextDelivery, reason, authoritative) {
        nextDelivery = webOSHdrDecisions.normalizePlaybackVideoDelivery(nextDelivery);
        authoritative = !!authoritative;

        // A PlaybackInfo response predicts what the server was asked for; a
        // running /Sessions entry reports what it is actually doing. Applying
        // the prediction unconditionally meant every changeStream request -- a
        // seek on a transcoded stream, an audio or subtitle track pick, all of
        // which re-issue PlaybackInfo -- replaced an observed verdict with a
        // guess and flickered the HDR dimming until the next probe answered,
        // and a payload whose selected source could not be resolved reset a
        // known verdict to 'unknown' outright.
        if (!authoritative && playbackVideoDelivery !== 'unknown'
            && (nextDelivery === 'unknown' || playbackVideoDeliveryAuthoritative)) {
            debugLog('Kept ' + (playbackVideoDeliveryAuthoritative ? 'observed' : 'known')
                + ' video delivery ' + playbackVideoDelivery + ' over ' + nextDelivery
                + ' (' + reason + ')');
            return;
        }

        applyPlaybackVideoDelivery(nextDelivery, reason, authoritative);
    }

    function refreshHdrUiDimming(reason) {
        if (!document.body) {
            return;
        }

        var shouldDim = isHdrUiDimmingAllowedForCurrentPlayback();
        var hasClass = document.body.classList.contains(HDR_UI_DIM_CLASS);
        if (shouldDim === hasClass) {
            return;
        }

        if (shouldDim) {
            document.body.classList.add(HDR_UI_DIM_CLASS);
        } else {
            document.body.classList.remove(HDR_UI_DIM_CLASS);
        }

        debugLog('HDR UI dimming ' + (shouldDim ? 'enabled' : 'disabled') + ' (' + reason + ')');
    }

    function setPlaybackDynamicRange(nextRange, reason, fromPlaybackUi) {
        if (nextRange !== 'hdr' && nextRange !== 'sdr') {
            nextRange = 'unknown';
        }

        var authoritativeSdr = nextRange === 'sdr' && !!reason && !fromPlaybackUi;
        if (nextRange === 'hdr' && fromPlaybackUi && hdrUiInfoTextOverruled) {
            debugLog('Ignored playback UI HDR (' + reason
                + '): an authoritative source already overruled the UI text for this playback');
            hdrUiInfoObserver.setEnabled(shouldUseHdrUiInfoObserver());
            return;
        }

        if (nextRange === 'sdr'
            && playbackDynamicRange === 'hdr'
            && hdrUiInfoCorrectedHdrUntil
            && Date.now() < hdrUiInfoCorrectedHdrUntil) {
            if (hdrUiInfoCorrectedHdrFromUi && authoritativeSdr) {
                debugLog('Accepted authoritative SDR (' + reason + ') after playback UI HDR correction ('
                    + hdrUiInfoCorrectedHdrReason + ')');
                clearHdrUiInfoCorrectionWindow();
                hdrUiInfoTextOverruled = true;
            } else {
                debugLog('Ignored SDR dynamic range during HDR correction window (' + reason + ')');
                hdrUiInfoObserver.setEnabled(shouldUseHdrUiInfoObserver());
                return;
            }
        }

        if (nextRange === 'hdr' && Date.now() < hdrUiInfoCorrectionUntil) {
            var hdrVerdictAlreadyHeld = playbackDynamicRange === 'hdr' && !!hdrUiInfoCorrectedHdrUntil;
            hdrUiInfoCorrectedHdrUntil = Math.max(hdrUiInfoCorrectedHdrUntil, hdrUiInfoCorrectionUntil);
            // An authoritative HDR always takes ownership of the window, which
            // makes it stick against a later SDR. A UI-text guess may only
            // claim it while no HDR verdict holds it yet, so a scan that runs
            // after an authoritative HDR cannot weaken that verdict.
            if (!fromPlaybackUi) {
                hdrUiInfoCorrectedHdrFromUi = false;
                hdrUiInfoCorrectedHdrReason = reason || null;
            } else if (!hdrVerdictAlreadyHeld) {
                hdrUiInfoCorrectedHdrFromUi = true;
                hdrUiInfoCorrectedHdrReason = reason || null;
            }
        } else if (nextRange === 'hdr') {
            if (!hdrUiInfoCorrectedHdrUntil || Date.now() >= hdrUiInfoCorrectedHdrUntil) {
                clearHdrUiInfoCorrectionWindow();
            }
        }

        if (playbackDynamicRange === nextRange) {
            hdrUiInfoObserver.setEnabled(shouldUseHdrUiInfoObserver());
            return;
        }

        var previousRange = playbackDynamicRange;
        playbackDynamicRange = nextRange;
        playbackDynamicRangeReason = reason || null;
        debugLog('Playback dynamic range: ' + previousRange + ' -> ' + nextRange + ' (' + reason + ')');
        refreshHdrUiDimming('dynamic-range');
        hdrUiInfoObserver.setEnabled(shouldUseHdrUiInfoObserver());
    }

    function getLiveDeviceInfo() {
        // The shell always injects window.DeviceInfo (an empty object at
        // worst) before this bundle runs, and re-injects the real data when a
        // late webOS.deviceInfo() callback lands. Read the global so a late
        // answer is still picked up: capability data is only consumed at
        // playback start, which is almost always later than that.
        var live = window.DeviceInfo;
        if (live && typeof live === 'object') {
            return live;
        }
        return null;
    }

    function applyPlaybackCompatibilityProfilePatches(profile) {
        if (!profile || typeof profile !== 'object') {
            return profile;
        }

        return webOSProfilePatches.applyPlaybackCompatibilityProfilePatches(profile, {
            // The profile bitrate fields are a ceiling, not a request: the
            // server's MediaOptions.GetMaxBitrate returns the request's
            // MaxBitrate before it ever looks at MaxStreamingBitrate or
            // MaxStaticBitrate, so raising them here cannot outgrow an explicit
            // user selection. Leaving them alone does hurt, because Jellyfin
            // Web hardcodes MaxStaticBitrate and that cap is what rejects a
            // high bitrate remux for direct play. Raise unconditionally.
            maxBitrate: webOSQualityMenu.getHighestKnownBitrateOption(),
            lpcmAudioCopyEnabled: lpcmAudioCopyEnabled,
            subtitleBurnInMode: getNativeSubtitleBurnInMode(),
            debugLog: debugLog
        });
    }

    // The raw setting, not a pre-filtered one. playback.profilePatches owns the
    // burn-in vocabulary and normalises it in normalizeOptions anyway; this used
    // to collapse anything it did not recognise to '' first, so a new Jellyfin
    // Web mode added to that module alone would pass every module test and stay
    // a no-op on the TV.
    function getNativeSubtitleBurnInMode() {
        try {
            var storage = window.localStorage;
            return storage ? storage.getItem('subtitleburnin') : '';
        } catch (error) {
            debugLog('Failed to read Jellyfin subtitle burn-in setting:', error && error.message ? error.message : error);
            return '';
        }
    }

    // List of supported features
    var SupportedFeatures = [
        'exit',
        'externallinkdisplay',
        'htmlaudioautoplay',
        'htmlvideoautoplay',
        'imageanalysis',
        'physicalvolumecontrol',
        'displaylanguage',
        'otherapppromotions',
        'targetblank',
        'screensaver',
        'subtitleappearancesettings',
        'subtitleburnsettings',
        'chromecast',
        'multiserver'
    ];

    window.NativeShell = {
        AppHost: {
            init: function () {
                postMessage('AppHost.init', AppInfo);
                return Promise.resolve(AppInfo);
            },

            appName: function () {
                postDiagnosticMessage('AppHost.appName', AppInfo.appName);
                return AppInfo.appName;
            },

            appVersion: function () {
                postDiagnosticMessage('AppHost.appVersion', AppInfo.appVersion);
                return AppInfo.appVersion;
            },

            deviceId: function () {
                postDiagnosticMessage('AppHost.deviceId', AppInfo.deviceId);
                return AppInfo.deviceId;
            },

            deviceName: function () {
                postDiagnosticMessage('AppHost.deviceName', AppInfo.deviceName);
                return AppInfo.deviceName;
            },

            exit: function () {
                postMessage('AppHost.exit');
            },

            getDefaultLayout: function () {
                postDiagnosticMessage('AppHost.getDefaultLayout', 'tv');
                return 'tv';
            },

            getDeviceProfile: function (profileBuilder) {
                postDiagnosticMessage('AppHost.getDeviceProfile');
                var info = getLiveDeviceInfo();
                var profile = profileBuilder({
                    enableMkvProgressive: false,
                    enableSsaRender: true,
                    supportsDts: null,
                    supportsDolbyAtmos: info ? info.dolbyAtmos : null,
                    supportsDolbyVision: info ? info.dolbyVision : null,
                    supportsHdr10: info ? info.hdr10 : null
                });

                return applyPlaybackCompatibilityProfilePatches(profile);
            },

            getSyncProfile: function (profileBuilder) {
                postDiagnosticMessage('AppHost.getSyncProfile');
                return profileBuilder({ enableMkvProgressive: false });
            },

            supports: function (command) {
                var normalizedCommand = command && command.toLowerCase();
                var isSupported = normalizedCommand && SupportedFeatures.indexOf(normalizedCommand) != -1;

                postDiagnosticMessage('AppHost.supports', {
                    command: command,
                    isSupported: isSupported
                });
                return isSupported;
            },

            screen: function () {
                var info = getLiveDeviceInfo();
                return info ? {
                    width: info.screenWidth,
                    height: info.screenHeight
                } : null;
            }
        },

        selectServer: function () {
            setPlaybackState(PlaybackState.IDLE, 'select-server');
            postMessage('selectServer');
        },

        downloadFile: function (url) {
            postMessage('downloadFile', { url: url });
        },

        enableFullscreen: function () {
            setPlaybackState(PlaybackState.PLAYING, 'enable-fullscreen');
            postMessage('enableFullscreen');
        },

        disableFullscreen: function () {
            setPlaybackState(PlaybackState.EXITING, 'disable-fullscreen');
            postMessage('disableFullscreen');
        },

        getPlugins: function () {
            postMessage('getPlugins');
            return [];
        },

        openUrl: function (url, target) {
            postMessage('openUrl', {
                url: url,
                target: target
            });
        },

        updateMediaSession: function (mediaInfo) {
            // Music sessions must not drive the video state machine at all:
            // no PLAYING transition, no item tracking (which gates the script
            // interception), and no HDR probing for a stream that has no video.
            if (isAudioOnlyMediaSession(mediaInfo)) {
                // Leaving early is not enough on a video-to-music switch: the
                // state machine would keep the previous video's PLAYING state
                // and item id, holding the header unpinned and the script
                // interception armed for the whole listening session.
                if (playbackState === PlaybackState.PLAYING) {
                    setPlaybackState(PlaybackState.IDLE, 'audio-media-session');
                }
                postMessage('updateMediaSession', { mediaInfo: mediaInfo });
                return;
            }

            var itemId = mediaInfo && mediaInfo.itemId ? mediaInfo.itemId.toString() : null;
            var mediaSourceId = webOSHdrDecisions.getSelectedMediaSourceId(mediaInfo);
            var normalizedMediaSourceId = mediaSourceId ? mediaSourceId.toString() : null;
            var previousItemId = currentMediaSessionItemId;
            if (itemId && playbackState !== PlaybackState.EXITING) {
                if (playbackState === PlaybackState.PLAYING) {
                    if (previousItemId !== itemId) {
                        startPlaybackStartMaxBitrateForce('media-session-item-change');
                    }
                } else {
                    setPlaybackState(PlaybackState.PLAYING, 'media-session');
                }
            }
            setCurrentPlaybackItemId(itemId, mediaSourceId, 'item-changed');

            var dynamicRangeHint = webOSHdrDecisions.getDynamicRangeHintFromMediaInfo(mediaInfo);
            hdrDetectionMediaSessionLastHint = dynamicRangeHint;
            if (dynamicRangeHint !== 'unknown') {
                setPlaybackDynamicRange(dynamicRangeHint, 'media-session');
            }

            if (itemId) {
                if (playbackVideoDelivery === 'unknown') {
                    var playbackInfoVideoDelivery = getCachedPlaybackInfoVideoDeliveryHint(itemId, mediaSourceId);
                    if (playbackInfoVideoDelivery !== 'unknown') {
                        setPlaybackVideoDelivery(playbackInfoVideoDelivery, 'playbackinfo-cache');
                    }
                }

                if (dynamicRangeHint === 'unknown') {
                    var playbackInfoHint = getCachedPlaybackInfoDynamicRangeHint(itemId, mediaSourceId);
                    if (playbackInfoHint !== 'unknown') {
                        setPlaybackDynamicRange(playbackInfoHint, 'playbackinfo-cache');
                    }
                }

                fetchDynamicRangeHintForItemId(itemId, mediaSourceId).then(function (itemHint) {
                    if (currentMediaSessionItemId !== itemId || currentPlaybackMediaSourceId !== normalizedMediaSourceId) {
                        return;
                    }

                    hdrDetectionItemMetadataLastHint = itemHint;
                    if (itemHint !== 'unknown') {
                        setPlaybackDynamicRange(itemHint, 'item-metadata');
                    }
                });
            } else if (dynamicRangeHint === 'unknown') {
                setPlaybackDynamicRange('unknown', 'media-session-no-item');
            }

            scheduleHdrUiInfoScan(60);
            postMessage('updateMediaSession', { mediaInfo: mediaInfo });
        },

        hideMediaSession: function () {
            setPlaybackState(PlaybackState.IDLE, 'hide-media-session');
            postMessage('hideMediaSession');
        }
    };

    // Each step is isolated: this used to be a bare statement list, so a single
    // throw silently disabled every feature after it. A stale call to a
    // function that no longer existed took out the diagnostics overlay and the
    // initial HDR dim pass for a long time, with no symptom other than "the
    // overlay only appears if you toggle the setting".
    function runInitStep(name, step) {
        try {
            step();
        } catch (error) {
            warnLog('webOS init step failed (' + name + '):', error);
        }
    }

    var initSteps = [
        ['header-pinning', function () {
            webOSHeaderPin.init({
                isPlaying: function () { return playbackState === PlaybackState.PLAYING; }
            });
        }],
        ['playback-diagnostics-settings', loadPersistedPlaybackDiagnosticsSettings],
        ['hdr-settings', loadPersistedHdrSettings],
        ['subtitle-runtime-init', function () {
            webOSSubtitleRuntime.init({
                getDisableAssRenderAhead: function () { return disableAssRenderAhead; },
                getAssTimeSyncFixEnabled: function () { return assTimeSyncFixEnabled; },
                getPgsForceMainThread: function () { return pgsForceMainThread; },
                getPgsPatchObjectReuse: function () { return pgsPatchObjectReuse; },
                isDuringPlaybackScriptWindow: function () {
                    return playbackState === PlaybackState.PLAYING
                        || isPlaybackStarting()
                        || !!currentMediaSessionItemId;
                },
                onLegacyPgsHidden: function () {
                    webOSSettingsInjection.removeLegacyPgsGroup();
                    webOSSettingsInjection.scheduleEnsureControls(true);
                },
                debugLog: debugLog,
                warnLog: warnLog
            });
        }],
        ['ass-renderer-options', webOSSubtitleRuntime.syncAssRendererOptions],
        ['monotonic-media-time', webOSSubtitleRuntime.syncMonotonicMediaTimeHelper],
        ['pgs-async-stats', webOSSubtitleRuntime.syncPgsAsyncStatsHelper],
        ['pgs-main-thread-stats', webOSSubtitleRuntime.syncPgsMainThreadStatsHelper],
        ['pgs-render-guard', webOSSubtitleRuntime.syncPgsRenderGuard],
        ['pgs-renderer-options', webOSSubtitleRuntime.syncPgsRendererOptions],
        ['pointer-first-click', function () {
            webOSPointerFirstClick.init({
                shouldIgnoreTarget: webOSSettingsInjection.isInsideSettingsRoot
            });
        }],
        ['pause-key-compat', initPauseKeyCompat],
        ['ass-script-interception', webOSSubtitleRuntime.initScriptInterception],
        ['ass-renderer-interception', webOSSubtitleRuntime.initWorkerInterception],
        ['hdr-ui-dim-settings', applyHdrUiDimSettings],
        ['feature-overrides', emitFeatureOverridesChanged],
        ['quality-menu-observer', function () {
            webOSQualityMenu.init({
                onQualitySelected: markQualitySelected,
                debugLog: debugLog
            });
            // Startup is never mid-playback, so leave it off; setPlaybackState
            // switches it on when playback actually begins.
            webOSQualityMenu.setObserverEnabled(playbackState === PlaybackState.PLAYING);
        }],
        ['settings-injection', function () {
            webOSSettingsInjection.init({
                forEachBooleanFeature: forEachBooleanFeature,
                applyBooleanFeature: applyBooleanFeature,
                shouldShowLegacyPgsFeatures: webOSSubtitleRuntime.shouldShowLegacyPgsFeatures,
                patchNativeVideoQualitySelects: webOSQualityMenu.patchNativeSelects,
                hdrSliders: [
                    {
                        definition: hdrUiDimDef,
                        controlClass: 'webos-hdr-ui-dim-control',
                        sliderClass: 'webosHdrUiDimSlider',
                        valueClass: 'webos-hdr-ui-dim-value',
                        minPercent: HDR_UI_DIM_MIN_PERCENT,
                        maxPercent: HDR_UI_DIM_MAX_PERCENT,
                        getPercent: function () { return brightnessToPercent(hdrUiDimBrightness); },
                        getDisplayText: function () { return formatHdrUiDimPercentage(hdrUiDimBrightness); },
                        setValue: function (value, isFinal) {
                            setHdrUiDimBrightness(
                                percentToBrightness(value),
                                isFinal ? 'settings-slider-change' : 'settings-slider-input',
                                isFinal
                            );
                        },
                        scheduleSave: schedulePersistedHdrSettingsSave,
                        flushSave: flushPersistedHdrSettingsSave
                    },
                    {
                        definition: hdrSubtitleOpacityDef,
                        controlClass: 'webos-hdr-ui-dim-control webos-hdr-subtitle-opacity-control',
                        sliderClass: 'webosHdrSubtitleOpacitySlider',
                        valueClass: 'webos-hdr-subtitle-opacity-value',
                        minPercent: HDR_SUBTITLE_MIN_OPACITY_PERCENT,
                        maxPercent: HDR_SUBTITLE_MAX_OPACITY_PERCENT,
                        getPercent: function () { return opacityToPercent(hdrSubtitleOpacity); },
                        getDisplayText: function () { return formatHdrSubtitleOpacityPercentage(hdrSubtitleOpacity); },
                        setValue: function (value, isFinal) {
                            setHdrSubtitleOpacity(
                                percentToOpacity(value),
                                isFinal ? 'settings-opacity-slider-change' : 'settings-opacity-slider-input',
                                isFinal
                            );
                        },
                        scheduleSave: schedulePersistedHdrSettingsSave,
                        flushSave: flushPersistedHdrSettingsSave
                    }
                ]
            });
        }],
        ['playbackinfo-interception', initPlaybackInfoInterception],
        ['hdr-ui-info-observer', function () {
            hdrUiInfoObserver.setEnabled(false);
        }],
        ['playback-diagnostics-overlay', function () {
            webOSDiagnosticsOverlay.init({
                isEnabled: function () { return playbackDiagnosticsEnabled; },
                getSnapshot: getDiagnosticsSnapshot
            });
            webOSDiagnosticsOverlay.update();
        }],
        ['hdr-ui-dimming', function () {
            refreshHdrUiDimming('init');
        }]
    ];

    for (var initStepIndex = 0; initStepIndex < initSteps.length; initStepIndex++) {
        runInitStep(initSteps[initStepIndex][0], initSteps[initStepIndex][1]);
    }
})(window.AppInfo, window.WebOSFeatureOverrides);
