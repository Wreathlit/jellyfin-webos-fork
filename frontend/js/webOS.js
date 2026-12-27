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
    var createManagedObserver = webOSPatchRuntime.createManagedObserver;
    var webOSFeatureRegistry = webOSPatchRuntime.get('core.features');
    var parseStoredNumber = webOSFeatureRegistry.parseStoredNumber;
    var webOSProfilePatches = webOSPatchRuntime.get('playback.profilePatches');
    var webOSHdrDecisions = webOSPatchRuntime.get('playback.hdrDecisions');
    var webOSHdrHls = webOSPatchRuntime.get('playback.hdrHls');
    var webOSPlaybackInfoPatches = webOSPatchRuntime.get('playback.playbackInfoPatches');
    var webOSSubtitleFetch = webOSPatchRuntime.get('diagnostics.subtitleFetch');
    var webOSNetworkHooks = webOSPatchRuntime.get('playback.networkHooks');
    var webOSSubtitleRuntime = webOSPatchRuntime.get('subtitles.runtime');
    var webOSPointerFirstClick = webOSPatchRuntime.get('ui.pointerFirstClick');
    var webOSHeaderPin = webOSPatchRuntime.get('ui.headerPin');
    var webOSQualityMenu = webOSPatchRuntime.get('ui.qualityMenu');
    var webOSSettingsInjection = webOSPatchRuntime.get('ui.settingsInjection');
    var webOSDiagnosticsOverlay = webOSPatchRuntime.get('diagnostics.overlay');

    debugLog('WebOS adapter');
    var sessionState = webOSPatchRuntime.get('playback.sessionState');
    var PlaybackState = sessionState.states;
    var playback = sessionState.create();
    var sessionProbe = webOSPatchRuntime.get('playback.sessionProbe').create(playback, setPlaybackVideoDelivery, debugLog);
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
    var preferHdrHlsEnabled = webOSFeatureRegistry.getInitialBooleanValue('preferHdrHlsEnabled', featureOverrides);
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
    var mediaItemDynamicRangeCache = {};
    var MEDIA_DYNAMIC_RANGE_CACHE_LIMIT = 64;
    var mediaItemDynamicRangeInFlight = {};
    var playbackStartFallbackTimers = [];
    var playbackStartFallbackGeneration = 0;
    var pgsSubtitleDeliveryDiagnostic = 'none';
    var playbackTranscodeReasonsDiagnostic = 'none';
    var playbackVideoStreamDiagnostic = 'none';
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
        var change = playback.transition(nextState, reason);
        if (change.explicitExit) webOSHdrHls.reset();
        var previousState = change.previous;
        if (previousState === nextState) return;

        debugLog('Playback state: ' + previousState + ' -> ' + nextState + ' (' + reason + ')');

        clearExitToIdleTimer();
        if (nextState === PlaybackState.EXITING) {
            exitToIdleTimer = setTimeout(function () {
                if (playback.state === PlaybackState.EXITING) {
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
        if (nextState === PlaybackState.PLAYING) {
            startPlaybackStartMaxBitrateForce('playback-start');
            armHdrUiInfoCorrectionWindow('playback-start');
            if (previousState === PlaybackState.EXITING && playback.request && playback.request.itemId) {
                // A fresh request in the exit grace period may be a replay of
                // the same source with a different video delivery method.
                resetPlaybackVideoDelivery('quick-restart');
                setPlaybackDynamicRange('unknown', 'quick-restart');
                setCurrentPlaybackItemId(playback.request.itemId, playback.request.sourceId, 'quick-restart');
            }
            applyPendingPlaybackInfo();
            schedulePlaybackStartFallbackChecks('playback-start-fallback');
        }
        if (nextState !== PlaybackState.PLAYING) {
            webOSSubtitleFetch.reset();
            mediaItemDynamicRangeInFlight = {};
            clearPlaybackStartFallbackTimers();
            sessionProbe.reset();
            clearPlaybackStartMaxBitrateForce('playback-state-change');
            // Playback is no longer starting either; leaving this armed would
            // keep the script interceptor engaged while the user browses.
            playbackStartingUntil = 0;
            clearHdrUiInfoCorrectionWindow();
        }
        if (nextState === PlaybackState.IDLE) {
            lastPlaybackInfoMaxBitrateItemId = null;
            resetPlaybackDiagnostics('playback-idle');
            resetPlaybackVideoDelivery('playback-idle');
            setPlaybackDynamicRange('unknown', 'playback-idle');
        } else {
            refreshHdrUiDimming('playback-state');
        }
    }

    function resetPlaybackDiagnostics(reason) {
        pgsSubtitleDeliveryDiagnostic = 'none';
        playbackTranscodeReasonsDiagnostic = 'none';
        playbackVideoStreamDiagnostic = 'none';
        webOSSubtitleRuntime.resetTimingState(reason, playback.itemId, playback.sourceId);
    }

    function getDiagnosticsSnapshot() {
        return {
            playbackState: playback.state,
            playbackDynamicRange: playbackDynamicRange,
            playbackDynamicRangeReason: playbackDynamicRangeReason,
            hdrHlsStatus: webOSHdrHls.status(),
            playbackVideoDelivery: playbackVideoDelivery,
            playbackVideoDeliveryReason: playbackVideoDeliveryReason,
            hdrDimClassName: HDR_UI_DIM_CLASS,
            hdrDimDecision: isHdrUiDimmingAllowedForCurrentPlayback(),
            hdrDimBrightnessFormatted: formatHdrUiDimBrightness(hdrUiDimBrightness),
            hdrMediaSessionLastHint: hdrDetectionMediaSessionLastHint,
            hdrPlaybackInfoLastHint: hdrDetectionPlaybackInfoLastHint,
            hdrPlaybackInfoCount: hdrDetectionPlaybackInfoCount,
            pendingPlaybackInfoHint: playback.request && playback.request.pending ? playback.request.pending.hint : null,
            hdrItemMetadataLastHint: hdrDetectionItemMetadataLastHint,
            hdrPlaybackUiLastHint: hdrDetectionPlaybackUiLastHint,
            pgsSubtitleDeliveryDiagnostic: pgsSubtitleDeliveryDiagnostic,
            pgsSubtitleFetchDiagnostic: webOSSubtitleFetch.format(),
            subtitleBurnInFixDiagnostic: playback.request && playback.request.burn || 'none',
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
        preferHdrHlsEnabled: {
            get: function () { return preferHdrHlsEnabled; },
            set: function (value) { preferHdrHlsEnabled = value; },
            checkboxClass: 'chkWebOSPreferHdrHls',
            debugLabel: 'HDR video copy over HLS'
        },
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
        if (generation !== playbackStartFallbackGeneration || playback.state !== PlaybackState.PLAYING) {
            return;
        }

        var itemId = playback.activeItemId();
        var mediaSourceId = playback.sourceId;
        if (itemId) {
            var requestedItemId = itemId.toString();
            fetchDynamicRangeHintForItemId(requestedItemId, mediaSourceId).then(function (itemHint) {
                if (generation !== playbackStartFallbackGeneration || playback.state !== PlaybackState.PLAYING) {
                    return;
                }

                var activeItemId = playback.activeItemId();
                if (!activeItemId || activeItemId.toString() !== requestedItemId || playback.sourceId !== mediaSourceId) {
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
        return playback.state === PlaybackState.PLAYING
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

        var inFlight = mediaItemDynamicRangeInFlight;
        inFlight[cacheKey] = request.then(function (item) {
            if (inFlight !== mediaItemDynamicRangeInFlight) return 'unknown';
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
            delete inFlight[cacheKey];
            return hint;
        });

        return inFlight[cacheKey];
    }

    function setCurrentPlaybackItemId(itemId, sourceId, reason) {
        var change = playback.selectItem(itemId, sourceId);
        if (!change) return;
        if (change.switching) {
            resetPlaybackDiagnostics(reason);
            webOSSubtitleFetch.reset(itemId, sourceId);
            mediaItemDynamicRangeInFlight = {};
            sessionProbe.reset();
            if (playback.state === PlaybackState.PLAYING) schedulePlaybackStartFallbackChecks(reason);
        }
        if (change.itemChanged || change.switching) {
            setPlaybackDynamicRange('unknown', reason);
            resetPlaybackVideoDelivery(reason);
            armHdrUiInfoCorrectionWindow(reason);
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
            && playbackInfoItemId !== playback.itemId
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

    function applyPendingPlaybackInfo() {
        var request = playback.request;
        var info = playback.takePending();
        if (!info) return;
        if (request.itemId) setCurrentPlaybackItemId(request.itemId, request.sourceId, 'playbackinfo');
        pgsSubtitleDeliveryDiagnostic = info.pgs;
        playbackTranscodeReasonsDiagnostic = info.reasons;
        playbackVideoStreamDiagnostic = info.video;
        hdrDetectionPlaybackInfoLastHint = info.hint;
        hdrDetectionPlaybackInfoCount++;
        sessionProbe.schedule(request, info, playbackVideoDeliveryAuthoritative && playbackVideoDelivery);
        setPlaybackVideoDelivery(info.delivery, info.reason);
        if (info.hint !== 'unknown') setPlaybackDynamicRange(info.hint, info.reason);
    }

    function initPlaybackInfoInterception() {
        webOSNetworkHooks.init({
            debugLog: debugLog,
            prepareUrl: applyPlaybackInfoMaxBitrateUrlAndArmForce,
            patchBody: enforcePlaybackInfoMaxBitrateBody,
            beginPlayback: playback.beginRequest,
            inspectPlayback: function (payload, request, reason) {
                if (playback.completeRequest(payload, request, reason)) applyPendingPlaybackInfo();
            },
            beginSessionRead: sessionProbe.beginRead,
            isCurrentSessionRead: sessionProbe.isCurrentRead,
            applySessions: sessionProbe.apply
        });
    }

    function isHdrUiDimmingAllowedForCurrentPlayback() {
        return playback.state === PlaybackState.PLAYING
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
                if (playback.state === PlaybackState.PLAYING) {
                    setPlaybackState(PlaybackState.IDLE, 'audio-media-session');
                }
                postMessage('updateMediaSession', { mediaInfo: mediaInfo });
                return;
            }

            var itemId = mediaInfo && mediaInfo.itemId ? mediaInfo.itemId.toString() : null;
            var mediaSourceId = webOSHdrDecisions.getSelectedMediaSourceId(mediaInfo);
            if (playback.state === PlaybackState.EXITING) {
                // A next-episode announcement can precede both fullscreen
                // and PlaybackInfo. Ignore trailing updates for the old title.
                if (playback.acceptsNextItem(itemId, mediaSourceId)) {
                    setCurrentPlaybackItemId(itemId, mediaSourceId, 'next-media-session');
                }
                postMessage('updateMediaSession', { mediaInfo: mediaInfo });
                return;
            }
            var previousItemId = playback.itemId;
            if (itemId) {
                setCurrentPlaybackItemId(itemId, mediaSourceId, 'item-changed');
                if (playback.state === PlaybackState.PLAYING) {
                    if (previousItemId !== itemId) startPlaybackStartMaxBitrateForce('media-session-item-change');
                    applyPendingPlaybackInfo();
                } else {
                    setPlaybackState(PlaybackState.PLAYING, 'media-session');
                }
            }

            var dynamicRangeHint = webOSHdrDecisions.getDynamicRangeHintFromMediaInfo(mediaInfo);
            hdrDetectionMediaSessionLastHint = dynamicRangeHint;
            if (dynamicRangeHint !== 'unknown') {
                setPlaybackDynamicRange(dynamicRangeHint, 'media-session');
            }

            if (itemId) {
                var generation = playbackStartFallbackGeneration;
                var requestedSource = playback.sourceId;
                fetchDynamicRangeHintForItemId(itemId, requestedSource).then(function (itemHint) {
                    if (generation !== playbackStartFallbackGeneration || playback.state !== PlaybackState.PLAYING
                        || playback.itemId !== itemId || playback.sourceId !== requestedSource) {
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
                isPlaying: function () { return playback.state === PlaybackState.PLAYING; }
            });
        }],
        ['playback-diagnostics-settings', loadPersistedPlaybackDiagnosticsSettings],
        ['hdr-settings', loadPersistedHdrSettings],
        ['hdr-hls', function () {
            webOSHdrHls.init(function () { return preferHdrHlsEnabled; });
        }],
        ['subtitle-runtime-init', function () {
            webOSSubtitleRuntime.init({
                patchNativePlayer: webOSHdrHls.patchPlayer,
                getDisableAssRenderAhead: function () { return disableAssRenderAhead; },
                getAssTimeSyncFixEnabled: function () { return assTimeSyncFixEnabled; },
                getPgsForceMainThread: function () { return pgsForceMainThread; },
                getPgsPatchObjectReuse: function () { return pgsPatchObjectReuse; },
                isDuringPlaybackScriptWindow: function () {
                    return playback.state === PlaybackState.PLAYING
                        || isPlaybackStarting()
                        || !!playback.itemId;
                },
                onLegacyPgsVisibilityChanged: function (visible) {
                    if (!visible) webOSSettingsInjection.removeLegacyPgsGroup();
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
            webOSQualityMenu.setObserverEnabled(playback.state === PlaybackState.PLAYING);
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
