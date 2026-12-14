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

    var webOSPatchRuntime = window.__JellyfinWebOSPatchRuntime || null;
    var webOSFeatureRegistry = webOSPatchRuntime && webOSPatchRuntime.get
        ? webOSPatchRuntime.get('core.features')
        : null;
    var webOSProfilePatches = webOSPatchRuntime && webOSPatchRuntime.get
        ? webOSPatchRuntime.get('playback.profilePatches')
        : null;
    var webOSHdrDecisions = webOSPatchRuntime && webOSPatchRuntime.get
        ? webOSPatchRuntime.get('playback.hdrDecisions')
        : null;
    var webOSPlaybackInfoPatches = webOSPatchRuntime && webOSPatchRuntime.get
        ? webOSPatchRuntime.get('playback.playbackInfoPatches')
        : null;
    var webOSAssTimeSync = webOSPatchRuntime && webOSPatchRuntime.get
        ? webOSPatchRuntime.get('subtitles.assTimeSync')
        : null;
    var webOSSubtitleScriptPatches = webOSPatchRuntime && webOSPatchRuntime.get
        ? webOSPatchRuntime.get('subtitles.scriptPatches')
        : null;
    var hdrDecisionModuleWarned = false;
    var playbackInfoPatchModuleWarned = false;
    var assTimeSyncModuleWarned = false;
    var subtitleScriptPatchModuleWarned = false;

    function getRegisteredFeatureStorageKey(key, fallback) {
        return webOSFeatureRegistry && webOSFeatureRegistry.getStorageKey
            ? webOSFeatureRegistry.getStorageKey(key, fallback)
            : fallback;
    }

    function getRegisteredFeatureDefault(key, fallback) {
        return webOSFeatureRegistry && webOSFeatureRegistry.getDefaultValue
            ? webOSFeatureRegistry.getDefaultValue(key, fallback)
            : !!fallback;
    }

    function getRegisteredInitialFeatureValue(key, fallback) {
        return webOSFeatureRegistry && webOSFeatureRegistry.getInitialBooleanValue
            ? webOSFeatureRegistry.getInitialBooleanValue(key, featureOverrides, fallback)
            : featureOverrides && typeof featureOverrides[key] === 'boolean' ? featureOverrides[key] : !!fallback;
    }

    function getRegisteredBooleanFeatureDefinition(key) {
        return webOSFeatureRegistry && webOSFeatureRegistry.getBooleanDefinition
            ? webOSFeatureRegistry.getBooleanDefinition(key)
            : null;
    }

    function getRegisteredNumberFeatureDefinition(key) {
        return webOSFeatureRegistry && webOSFeatureRegistry.getNumberDefinition
            ? webOSFeatureRegistry.getNumberDefinition(key)
            : null;
    }

    function getRegisteredFeatureDefinition(key) {
        return getRegisteredBooleanFeatureDefinition(key)
            || getRegisteredNumberFeatureDefinition(key);
    }

    function getRegisteredNumberFeatureStorageKey(key, fallback) {
        var definition = getRegisteredNumberFeatureDefinition(key);
        return definition && definition.storageKey ? definition.storageKey : fallback;
    }

    function getRegisteredNumberFeatureDefault(key, fallback) {
        var definition = getRegisteredNumberFeatureDefinition(key);
        return definition && typeof definition.defaultValue === 'number' ? definition.defaultValue : fallback;
    }

    function getRegisteredNumberFeatureMin(key, fallback) {
        var definition = getRegisteredNumberFeatureDefinition(key);
        return definition && typeof definition.minValue === 'number' ? definition.minValue : fallback;
    }

    function getRegisteredNumberFeatureMax(key, fallback) {
        var definition = getRegisteredNumberFeatureDefinition(key);
        return definition && typeof definition.maxValue === 'number' ? definition.maxValue : fallback;
    }

    function getRegisteredFeatureTitle(key, fallback) {
        var definition = getRegisteredFeatureDefinition(key);
        return definition && definition.title ? definition.title : fallback;
    }

    function getRegisteredFeatureDescription(key, fallback) {
        var definition = getRegisteredFeatureDefinition(key);
        return definition && definition.description ? definition.description : fallback;
    }

    debugLog('WebOS adapter');
    var PlaybackState = {
        IDLE: 'idle',
        PLAYING: 'playing',
        EXITING: 'exiting'
    };
    var playbackState = PlaybackState.IDLE;
    var exitToIdleTimer = null;
    var EXIT_TO_IDLE_TIMEOUT = 2000;
    var HEADER_PIN_INTERVAL = 12000; // fallback heartbeat only; scroll/resize/hashchange drive normal updates
    var MIN_HEADER_HEIGHT = 72;
    var headerPinTimer = null;
    var headerPinningInitialized = false;
    var headerPinScheduled = false;
    var cachedHeaderElement = null;
    var lastHeaderMeasureTs = 0;
    var HEADER_MEASURE_INTERVAL = 1500;
    // Blink round-trips an inline transform through the CSSOM, so a value set as
    // 'translateY(0)' reads back as 'translateY(0px)'. The pin check compared
    // against the literal it had just written and so never matched: every header
    // attribute mutation looked like the pin had been undone, which reset
    // lastHeaderMeasureTs and forced a fresh offsetHeight measurement, defeating
    // HEADER_MEASURE_INTERVAL entirely. The neighbouring top/left/right checks
    // already read back the '0px' form; this one did not. Read tolerantly, since
    // a serializer that keeps the unitless form is equally valid.
    var HEADER_PINNED_TRANSFORM = 'translateY(0px)';
    var qualityMenuPatchTimer = null;
    var QUALITY_MENU_EXTRA_BITRATES = [120000000, 100000000, 95000000, 80000000];
    var QUALITY_MENU_LEGACY_CAP_BITRATE = 60000000;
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
    var settingsInjectionInitialized = false;
    var settingsInjectionObserverRecheckTimer = null;
    // A route change can precede the settings DOM being rendered; re-evaluate
    // once after this delay so the observer is not gated off a stale snapshot.
    var SETTINGS_INJECTION_ROUTE_RECHECK_MS = 750;
    var settingsEnsureTimer = null;
    var settingsEnsureScheduled = false;
    var settingsEnsureAttemptsLeft = 0;
    var settingsEnsureLastRunTs = 0;
    var hdrSettingsPersistTimer = null;
    var SETTINGS_INJECTION_RETRY_DELAY = 250;
    var SETTINGS_INJECTION_MAX_RETRIES = 20;
    var SETTINGS_INJECTION_MUTATION_DELAY = 200;
    var HDR_SETTINGS_PERSIST_DELAY = 500;
    var PLAYBACK_DIAGNOSTICS_KEY = getRegisteredFeatureStorageKey('playbackDiagnosticsEnabled', 'webos_playback_diagnostics_overlay');
    var DISABLE_ASS_RENDER_AHEAD_KEY = getRegisteredFeatureStorageKey('disableAssRenderAhead', 'webos_disable_ass_render_ahead');
    var ASS_TIME_SYNC_FIX_KEY = getRegisteredFeatureStorageKey('assTimeSyncFixEnabled', 'webos_ass_time_sync_fix');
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
    var PLAYBACK_DIAGNOSTICS_UPDATE_INTERVAL = 500;
    var SCRIPT_PATCH_FETCH_TIMEOUT_MS = 8000;
    var SCRIPT_PATCH_SPECULATIVE_FETCH_TIMEOUT_MS = 750;
    var SCRIPT_PATCH_EARLY_INSPECT_WINDOW_MS = 30000;
    var SCRIPT_PATCH_EARLY_INSPECT_LIMIT = 4;
    var PGS_FORCE_MAIN_THREAD_KEY = getRegisteredFeatureStorageKey('pgsForceMainThread', 'webos_pgs_force_main_thread');
    var PGS_PATCH_OBJECT_REUSE_KEY = getRegisteredFeatureStorageKey('pgsPatchObjectReuse', 'webos_pgs_patch_object_reuse');
    var LPCM_AUDIO_COPY_KEY = getRegisteredFeatureStorageKey('lpcmAudioCopyEnabled', 'webos_lpcm_audio_copy');
    var DEFAULT_PGS_FORCE_MAIN_THREAD = getRegisteredFeatureDefault('pgsForceMainThread', true);
    var DEFAULT_PGS_PATCH_OBJECT_REUSE = getRegisteredFeatureDefault('pgsPatchObjectReuse', true);
    var HDR_UI_DIM_BRIGHTNESS_KEY = getRegisteredNumberFeatureStorageKey('hdrUiDimBrightness', 'webos_hdr_ui_dim_brightness');
    var HDR_UI_DIM_DEFAULT_BRIGHTNESS = getRegisteredNumberFeatureDefault('hdrUiDimBrightness', 0.3);
    var HDR_UI_DIM_MIN_BRIGHTNESS = getRegisteredNumberFeatureMin('hdrUiDimBrightness', 0.05);
    var HDR_UI_DIM_MAX_BRIGHTNESS = getRegisteredNumberFeatureMax('hdrUiDimBrightness', 1);
    var HDR_UI_DIM_MIN_PERCENT = Math.round(HDR_UI_DIM_MIN_BRIGHTNESS * 100);
    var HDR_UI_DIM_MAX_PERCENT = Math.round(HDR_UI_DIM_MAX_BRIGHTNESS * 100);
    var HDR_UI_DIM_DEFAULT_PERCENT = Math.round(HDR_UI_DIM_DEFAULT_BRIGHTNESS * 100);
    var HDR_SUBTITLE_OPACITY_KEY = getRegisteredNumberFeatureStorageKey('hdrSubtitleOpacity', 'webos_hdr_subtitle_opacity');
    var HDR_SUBTITLE_DEFAULT_OPACITY = getRegisteredNumberFeatureDefault('hdrSubtitleOpacity', 0.62);
    var HDR_SUBTITLE_MIN_OPACITY = getRegisteredNumberFeatureMin('hdrSubtitleOpacity', 0.25);
    var HDR_SUBTITLE_MAX_OPACITY = getRegisteredNumberFeatureMax('hdrSubtitleOpacity', 1);
    var HDR_SUBTITLE_MIN_OPACITY_PERCENT = Math.round(HDR_SUBTITLE_MIN_OPACITY * 100);
    var HDR_SUBTITLE_MAX_OPACITY_PERCENT = Math.round(HDR_SUBTITLE_MAX_OPACITY * 100);
    var HDR_SUBTITLE_DEFAULT_OPACITY_PERCENT = Math.round(HDR_SUBTITLE_DEFAULT_OPACITY * 100);
    var HDR_UI_INFO_CORRECTION_WINDOW_MS = 8000;
    var HDR_UI_INFO_FALLBACK_SCAN_INTERVAL = 500;
    var PLAYBACK_START_FALLBACK_DELAY_MS = 3000;
    var POINTER_FIRST_CLICK_FOCUS_RESTORE_DELAYS = [0, 40, 120];
    var POINTER_FIRST_CLICK_SUPPRESS_NATIVE_CLICK_MS = 700;
    var POINTER_FIRST_CLICK_MAX_MOVE_PX = 14;
    var POINTER_FIRST_CLICK_LONG_PRESS_CANCEL_MS = 2500;
    var POINTER_FIRST_CLICK_FOCUS_TARGET_SELECTOR = [
        'a[href]',
        'button',
        'input:not([type="hidden"])',
        'select',
        'textarea',
        '[role="button"]',
        '[role="link"]',
        '[role="menuitem"]',
        '[role="option"]',
        '[data-action]',
        '[tabindex]:not([tabindex="-1"])',
        '.card',
        '.cardBox',
        '.listItem',
        '.itemAction',
        '.emby-button'
    ].join(',');
    var playbackDiagnosticsEnabled = getRegisteredInitialFeatureValue('playbackDiagnosticsEnabled', false);
    var disableAssRenderAhead = getRegisteredInitialFeatureValue('disableAssRenderAhead', true);
    var assTimeSyncFixEnabled = getRegisteredInitialFeatureValue('assTimeSyncFixEnabled', true);
    var pgsForceMainThread = getRegisteredInitialFeatureValue('pgsForceMainThread', DEFAULT_PGS_FORCE_MAIN_THREAD);
    var pgsPatchObjectReuse = getRegisteredInitialFeatureValue('pgsPatchObjectReuse', DEFAULT_PGS_PATCH_OBJECT_REUSE);
    var lpcmAudioCopyEnabled = getRegisteredInitialFeatureValue('lpcmAudioCopyEnabled', false);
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
    var playbackDiagnosticsOverlay = null;
    var playbackDiagnosticsOverlayRetryTimer = null;
    var playbackDiagnosticsRafId = null;
    var playbackDiagnosticsLastRafTs = 0;
    var playbackDiagnosticsRafFps = 0;
    var playbackDiagnosticsLastUpdateTs = 0;
    var playbackDiagnosticsVideo = null;
    var playbackDiagnosticsVideoFrameCallbackId = null;
    var playbackDiagnosticsVideoFrameFps = 0;
    var playbackDiagnosticsVideoFrameDelta = 0;
    var playbackDiagnosticsLongTaskObserver = null;
    var playbackDiagnosticsLongTaskSupported = false;
    var playbackDiagnosticsLongTaskUnavailable = false;
    var playbackDiagnosticsLongTaskWindowDuration = 0;
    var playbackDiagnosticsLongTaskWindowMax = 0;
    var playbackDiagnosticsLongTaskDisplayCount = 0;
    var playbackDiagnosticsLongTaskDisplayDuration = 0;
    var playbackDiagnosticsLongTaskDisplayMax = 0;
    var assRendererInterceptionInitialized = false;
    var assScriptInterceptionInitialized = false;
    var assScriptPatchCount = 0;
    var assScriptLastPatchInfo = 'none';
    var externalScriptPatchQueue = [];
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
    var pgsScriptLastPatchInfo = 'none';
    var pgsRendererBackend = 'unknown';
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
    var pgsTimeLastBackwardInfo = 'none';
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
    var pointerFirstClickFocusInitialized = false;
    var pointerFirstClickSuppressTarget = null;
    var pointerFirstClickSuppressUntil = 0;
    var pointerFirstClickLastDirectTarget = null;
    var pointerFirstClickLastDirectTs = 0;
    var pointerFirstClickPending = null;
    var pointerFirstClickLastPointerDownTs = 0;
    var pointerFirstClickSuppressX = null;
    var pointerFirstClickSuppressY = null;
    var pauseKeyCompatInitialized = false;

    function createRateTracker() {
        var windowStartTs = 0;
        var count = 0;
        return {
            record: function (now) {
                if (!windowStartTs) {
                    windowStartTs = now;
                }
                count++;
                var elapsed = now - windowStartTs;
                if (elapsed >= 1000) {
                    var rate = Math.round((count * 1000 / elapsed) * 10) / 10;
                    count = 0;
                    windowStartTs = now;
                    return rate;
                }
                return null;
            },
            increment: function () {
                count++;
            },
            check: function (now) {
                if (!windowStartTs) {
                    windowStartTs = now;
                }
                var elapsed = now - windowStartTs;
                if (elapsed >= 1000) {
                    var rate = Math.round((count * 1000 / elapsed) * 10) / 10;
                    count = 0;
                    windowStartTs = now;
                    return rate;
                }
                return null;
            },
            reset: function () {
                windowStartTs = 0;
                count = 0;
            }
        };
    }
    function createManagedObserver(config) {
        var observer = null;
        var active = false;

        function ensureCreated() {
            if (observer) return true;
            if (!window.MutationObserver) return false;
            if (!config.handler) return false;
            observer = new MutationObserver(config.handler);
            return !!observer;
        }

        function getTargets() {
            var result = config.getTargets ? config.getTargets() : null;
            if (!result) {
                var body = document.body || document.documentElement;
                if (body) return [{ target: body, config: { childList: true, subtree: true } }];
                return [];
            }
            return Array.isArray(result) ? result : [result];
        }

        return {
            setEnabled: function (enabled) {
                if (!window.MutationObserver) return;
                if (!enabled) {
                    if (observer && active) { observer.disconnect(); active = false; }
                    if (config.onDisabled) config.onDisabled();
                    return;
                }
                if (!observer && !ensureCreated()) return;
                if (config.alwaysReconnect || !active) {
                    if (active) { observer.disconnect(); active = false; }
                    var targets = getTargets();
                    for (var i = 0; i < targets.length; i++) {
                        if (targets[i] && targets[i].target) {
                            observer.observe(targets[i].target, targets[i].config);
                        }
                    }
                    active = targets.length > 0;
                }
                if (config.onEnabled) config.onEnabled();
            }
            // create/getObserver/isActive used to be here and had no live
            // caller: setEnabled(true) creates the observer lazily, and the two
            // init steps that pre-allocated one changed nothing observable.
        };
    }

    var rafTracker = createRateTracker();
    var videoFrameTracker = createRateTracker();
    var longTaskCountTracker = createRateTracker();
    var pgsTimeSampleRateTracker = createRateTracker();
    var assWorkerVideoMessageRateTracker = createRateTracker();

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

    function isHeaderPinnedTransform(value) {
        return value === HEADER_PINNED_TRANSFORM || value === 'translateY(0)';
    }

    function headerNeedsPinnedRefresh(header) {
        if (!header || !header.classList || !header.style) {
            return true;
        }

        return header.classList.contains('hide')
            || header.classList.contains('hidden')
            || header.classList.contains('skinHeader-hidden')
            || header.style.position !== 'fixed'
            || !isHeaderPinnedTransform(header.style.transform)
            || header.style.opacity === '0'
            || header.style.visibility === 'hidden';
    }

    // alwaysReconnect: the header element is replaced as jellyfin-web navigates,
    // so every enable re-resolves the targets rather than staying bound to a
    // node that has left the document. getTargets expresses the two-tier
    // arrangement (the header plus its parent, or the body when there is no
    // header yet) that this observer used to open-code.
    var headerPinObserver = createManagedObserver({
        alwaysReconnect: true,
        getTargets: function () {
            var header = getHeaderElement();
            if (header) {
                var targets = [{
                    target: header,
                    config: { attributes: true, attributeFilter: ['class', 'style'] }
                }];
                if (header.parentNode) {
                    targets.push({ target: header.parentNode, config: { childList: true } });
                }
                return targets;
            }

            var body = document.body || document.documentElement;
            return body ? [{ target: body, config: { childList: true, subtree: true } }] : [];
        },
        handler: function (mutations) {
            var shouldRescanHeader = false;
            var shouldSchedule = false;

            for (var i = 0; i < mutations.length; i++) {
                var mutation = mutations[i];
                if (mutation.type === 'childList') {
                    shouldRescanHeader = true;
                    shouldSchedule = true;
                    break;
                }

                if (mutation.type === 'attributes') {
                    if (headerNeedsPinnedRefresh(mutation.target)) {
                        shouldSchedule = true;
                    }
                }
            }

            if (shouldRescanHeader) {
                cachedHeaderElement = null;
                setHeaderPinObserverEnabled(true);
            }

            if (shouldSchedule) {
                lastHeaderMeasureTs = 0;
                scheduleForceHeaderPinned();
            }
        }
    });

    function setHeaderPinObserverEnabled(enabled) {
        headerPinObserver.setEnabled(enabled);
    }

    function setHeaderPinningEnabled(enabled) {
        if (!document.body) {
            return;
        }

        var header = getHeaderElement();

        if (enabled) {
            document.body.classList.add('webos-force-header-pin');
            if (header) {
                header.classList.remove('hide');
                header.classList.remove('hidden');
                header.classList.remove('skinHeader-hidden');
            }
            scheduleForceHeaderPinned();
            updateHeaderPinHeartbeat();
            setHeaderPinObserverEnabled(true);
            return;
        }

        document.body.classList.remove('webos-force-header-pin');
        document.body.style.paddingTop = '';
        document.documentElement.style.removeProperty('--webos-header-offset');
        updateHeaderPinHeartbeat();
        setHeaderPinObserverEnabled(false);

        if (header) {
            header.style.position = '';
            header.style.top = '';
            header.style.left = '';
            header.style.right = '';
            header.style.zIndex = '';
            header.style.transform = '';
            header.style.opacity = '';
            header.style.visibility = '';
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

        setHeaderPinningEnabled(nextState !== PlaybackState.PLAYING);
        // The quality action sheet only exists in the player OSD, so there is
        // nothing for this body-wide subtree observer to find outside playback.
        // It used to be switched on and never off, leaving its per-mutation
        // querySelectorAll running while the user browsed the library.
        setQualityMenuObserverEnabled(nextState === PlaybackState.PLAYING);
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
            resetSubtitleTimingState('playback-idle');
        }

        if (nextState === PlaybackState.IDLE) {
            setCurrentPlaybackItemId(null, null);
            resetPlaybackVideoDelivery('playback-idle');
            setPlaybackDynamicRange('unknown', 'playback-idle');
        } else {
            refreshHdrUiDimming('playback-state');
        }
    }

    function findPlaybackDiagnosticsVideo() {
        var videos = document.querySelectorAll('video');
        var best = null;

        for (var i = 0; i < videos.length; i++) {
            var video = videos[i];
            if (!video) {
                continue;
            }

            if (!best) {
                best = video;
            }

            if (!video.paused && !video.ended) {
                return video;
            }
        }

        return best;
    }

    function resetPlaybackDiagnosticsVideoFrameStats(video) {
        if (playbackDiagnosticsVideo
            && playbackDiagnosticsVideoFrameCallbackId
            && playbackDiagnosticsVideo.cancelVideoFrameCallback) {
            try {
                playbackDiagnosticsVideo.cancelVideoFrameCallback(playbackDiagnosticsVideoFrameCallbackId);
            } catch (error) {
                // Ignore stale callback IDs.
            }
        }

        playbackDiagnosticsVideo = video || null;
        playbackDiagnosticsVideoFrameCallbackId = null;
        videoFrameTracker.reset();
        playbackDiagnosticsVideoFrameFps = 0;
        playbackDiagnosticsVideoFrameDelta = 0;
    }

    function schedulePlaybackDiagnosticsVideoFrameCallback() {
        var video = playbackDiagnosticsVideo;
        if (!playbackDiagnosticsEnabled || !video || !video.requestVideoFrameCallback) {
            playbackDiagnosticsVideoFrameCallbackId = null;
            return;
        }

        playbackDiagnosticsVideoFrameCallbackId = video.requestVideoFrameCallback(function (now, metadata) {
            if (!playbackDiagnosticsEnabled || playbackDiagnosticsVideo !== video) {
                playbackDiagnosticsVideoFrameCallbackId = null;
                return;
            }

            var frameFps = videoFrameTracker.record(now);
            if (frameFps !== null) {
                playbackDiagnosticsVideoFrameFps = frameFps;
            }

            if (metadata && typeof metadata.expectedDisplayTime === 'number') {
                playbackDiagnosticsVideoFrameDelta = Math.round((metadata.expectedDisplayTime - now) * 10) / 10;
            }

            schedulePlaybackDiagnosticsVideoFrameCallback();
        });
    }

    function ensurePlaybackDiagnosticsVideoFrameCallback(video) {
        if (playbackDiagnosticsVideo !== video) {
            resetPlaybackDiagnosticsVideoFrameStats(video);
            if (video && video.requestVideoFrameCallback) {
                schedulePlaybackDiagnosticsVideoFrameCallback();
            }
        } else if (video && video.requestVideoFrameCallback && !playbackDiagnosticsVideoFrameCallbackId) {
            schedulePlaybackDiagnosticsVideoFrameCallback();
        }
    }

    function resetPlaybackDiagnosticsLongTaskStats() {
        longTaskCountTracker.reset();
        playbackDiagnosticsLongTaskWindowDuration = 0;
        playbackDiagnosticsLongTaskWindowMax = 0;
        playbackDiagnosticsLongTaskDisplayCount = 0;
        playbackDiagnosticsLongTaskDisplayDuration = 0;
        playbackDiagnosticsLongTaskDisplayMax = 0;
    }

    function disconnectPlaybackDiagnosticsLongTaskObserver(markUnavailable) {
        if (playbackDiagnosticsLongTaskObserver) {
            try {
                playbackDiagnosticsLongTaskObserver.disconnect();
            } catch (error) {
                // Ignore observer teardown failures on older WebViews.
            }
        }
        playbackDiagnosticsLongTaskObserver = null;
        playbackDiagnosticsLongTaskSupported = false;
        playbackDiagnosticsLongTaskUnavailable = !!markUnavailable;
        resetPlaybackDiagnosticsLongTaskStats();
    }

    function ensurePlaybackDiagnosticsLongTaskObserver() {
        if (playbackDiagnosticsLongTaskObserver || playbackDiagnosticsLongTaskUnavailable || !window.PerformanceObserver) {
            return;
        }

        try {
            playbackDiagnosticsLongTaskObserver = new PerformanceObserver(function (list) {
                var entries = list.getEntries ? list.getEntries() : [];
                for (var i = 0; i < entries.length; i++) {
                    var duration = typeof entries[i].duration === 'number' ? entries[i].duration : 0;
                    longTaskCountTracker.increment();
                    playbackDiagnosticsLongTaskWindowDuration += duration;
                    playbackDiagnosticsLongTaskWindowMax = Math.max(playbackDiagnosticsLongTaskWindowMax, duration);
                }
            });
            playbackDiagnosticsLongTaskObserver.observe({ entryTypes: ['longtask'] });
            playbackDiagnosticsLongTaskSupported = true;
        } catch (error) {
            disconnectPlaybackDiagnosticsLongTaskObserver(true);
        }
    }

    function formatPlaybackDiagnosticsLongTaskInfo(now) {
        if (!playbackDiagnosticsLongTaskSupported) {
            return window.PerformanceObserver ? 'unavailable' : 'unsupported';
        }

        var longTaskRate = longTaskCountTracker.check(now);
        if (longTaskRate !== null) {
            playbackDiagnosticsLongTaskDisplayCount = longTaskRate;
            playbackDiagnosticsLongTaskDisplayDuration = Math.round(playbackDiagnosticsLongTaskWindowDuration);
            playbackDiagnosticsLongTaskDisplayMax = Math.round(playbackDiagnosticsLongTaskWindowMax);
            playbackDiagnosticsLongTaskWindowDuration = 0;
            playbackDiagnosticsLongTaskWindowMax = 0;
        }

        return playbackDiagnosticsLongTaskDisplayCount
            + '/s total=' + playbackDiagnosticsLongTaskDisplayDuration
            + 'ms max=' + playbackDiagnosticsLongTaskDisplayMax + 'ms';
    }

    function createPlaybackDiagnosticsOverlay() {
        if (playbackDiagnosticsOverlay || !document.body) {
            return playbackDiagnosticsOverlay;
        }

        if (playbackDiagnosticsOverlayRetryTimer) {
            clearTimeout(playbackDiagnosticsOverlayRetryTimer);
            playbackDiagnosticsOverlayRetryTimer = null;
        }

        playbackDiagnosticsOverlay = document.createElement('div');
        playbackDiagnosticsOverlay.className = 'webos-playback-diagnostics-overlay';
        playbackDiagnosticsOverlay.style.position = 'fixed';
        playbackDiagnosticsOverlay.style.left = '1rem';
        playbackDiagnosticsOverlay.style.top = '1rem';
        playbackDiagnosticsOverlay.style.zIndex = '2147483647';
        playbackDiagnosticsOverlay.style.pointerEvents = 'none';
        playbackDiagnosticsOverlay.style.background = 'rgba(0, 0, 0, 0.76)';
        playbackDiagnosticsOverlay.style.color = '#d6f6ff';
        playbackDiagnosticsOverlay.style.font = '12px/1.35 monospace';
        playbackDiagnosticsOverlay.style.whiteSpace = 'pre';
        playbackDiagnosticsOverlay.style.padding = '0.55rem 0.7rem';
        playbackDiagnosticsOverlay.style.border = '1px solid rgba(0, 164, 220, 0.65)';
        playbackDiagnosticsOverlay.style.borderRadius = '4px';
        playbackDiagnosticsOverlay.style.maxWidth = '38rem';
        playbackDiagnosticsOverlay.textContent = 'webOS diagnostics';
        document.body.appendChild(playbackDiagnosticsOverlay);

        return playbackDiagnosticsOverlay;
    }

    function schedulePlaybackDiagnosticsOverlayRetry() {
        if (playbackDiagnosticsOverlayRetryTimer || !playbackDiagnosticsEnabled) {
            return;
        }

        playbackDiagnosticsOverlayRetryTimer = setTimeout(function () {
            playbackDiagnosticsOverlayRetryTimer = null;
            updatePlaybackDiagnosticsOverlay();
        }, 250);
    }

    function formatPlaybackDiagnosticsNumber(value, fallback) {
        if (typeof value !== 'number' || isNaN(value)) {
            return fallback || 'n/a';
        }
        return value.toString();
    }

    function getPlaybackDiagnosticsAssCanvasInfo() {
        var canvases = document.querySelectorAll('.videoPlayerContainer .libassjs-canvas-parent canvas, .videoPlayerContainer [class*="libass"] canvas');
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

    function getPlaybackDiagnosticsAssWorkerInfo() {
        return 'patch=' + assScriptPatchCount.toString()
            + '/' + assWorkerVideoMessagePatchCount.toString()
            + ' msg=' + assWorkerVideoMessageDisplayCount.toString() + '/s'
            + ' clamp=' + assWorkerTimeSyncClampCount.toString()
            + ' timeFix=' + (assTimeSyncFixEnabled ? 'on' : 'off');
    }

    function getPlaybackDiagnosticsPgsInfo() {
        return 'patch=' + pgsScriptPatchCount.toString()
            + '(t' + pgsScriptTimePatchCount.toString()
            + '/a' + pgsScriptAsyncPatchCount.toString()
            + '/r' + pgsScriptRenderPatchCount.toString()
            + '/m' + pgsScriptMainThreadPatchCount.toString()
            + '/o' + pgsScriptObjectPatchCount.toString()
            + '/mode' + pgsScriptModePatchCount.toString() + ')'
            + ' target=' + (pgsForceMainThread ? 'main' : 'auto')
            + ' obj=' + (pgsPatchObjectReuse ? 'on' : 'off')
            + ' time=' + pgsTimeSampleDisplayCount.toString() + '/s'
            + ' back=' + pgsTimeBackwardCount.toString()
            + ' max=' + pgsTimeMaxBackwardMs.toString() + 'ms'
            + ' clamp=' + pgsTimeClampCount.toString()
            + '\nPGS ctr'
            + ' async=' + pgsAsyncRequestCount.toString()
            + '/' + pgsAsyncDrawCount.toString()
            + '/' + pgsAsyncStaleDropCount.toString()
            + ' render=' + pgsRenderRequestCount.toString()
            + '/' + pgsRenderPostCount.toString()
            + '/' + pgsRenderBackwardCount.toString()
            + '/' + pgsRenderDropCount.toString()
            + ' main=' + pgsMainThreadRequestCount.toString()
            + '/' + pgsMainThreadDrawCount.toString()
            + '/' + pgsMainThreadDropCount.toString()
            // The counters say how often something happened; these say what
            // happened last. On a TV there is no debugger to attach, so the
            // most recent clamp/drop is often the only way to tell which
            // subtitle path misbehaved. They were tracked all along and simply
            // never surfaced.
            + '\nPGS last'
            + ' clamp=' + pgsTimeLastClampInfo
            + ' async=' + pgsAsyncLastInfo
            + ' render=' + pgsRenderLastInfo
            + ' main=' + pgsMainThreadLastInfo
            + '\nASS script ' + assScriptLastPatchInfo;
    }

    function getPlaybackDiagnosticsPgsLine() {
        if (!shouldShowLegacyPgsFeatures()) {
            return 'PGS backend=' + pgsRendererBackend;
        }
        return 'PGS backend=' + pgsRendererBackend + ' ' + getPlaybackDiagnosticsPgsInfo();
    }

    function updatePlaybackDiagnosticsText(now) {
        var overlay = createPlaybackDiagnosticsOverlay();
        if (!overlay) {
            return;
        }

        var video = findPlaybackDiagnosticsVideo();
        ensurePlaybackDiagnosticsVideoFrameCallback(video);
        ensurePlaybackDiagnosticsLongTaskObserver();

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
        var hdrDimClassActive = !!(document.body && document.body.classList.contains(HDR_UI_DIM_CLASS));
        var hdrDimDecision = isHdrUiDimmingAllowedForCurrentPlayback();

        overlay.textContent = [
            'webOS diagnostics',
            'state=' + playbackState + ' range=' + playbackDynamicRange + ' video=' + playbackVideoDelivery + '(' + (playbackVideoDeliveryReason || '-') + ')' + ' dim=' + (hdrDimClassActive ? 'on' : 'off') + '/' + (hdrDimDecision ? 'allow' : 'block') + '@' + formatHdrUiDimBrightness(hdrUiDimBrightness) + ' rAF=' + playbackDiagnosticsRafFps + ' rVFC=' + (rVfcSupported ? playbackDiagnosticsVideoFrameFps : 'n/a') + ' delta=' + (rVfcSupported ? playbackDiagnosticsVideoFrameDelta + 'ms' : 'n/a'),
            'HDR via=' + (playbackDynamicRangeReason || '-') + ' ms=' + formatHdrDetectionHint(hdrDetectionMediaSessionLastHint) + ' pi=' + formatHdrDetectionHint(hdrDetectionPlaybackInfoLastHint) + '/' + hdrDetectionPlaybackInfoCount + ' pend=' + (pendingPlaybackInfoDynamicRange ? formatHdrDetectionHint(pendingPlaybackInfoDynamicRange.hint) : '-') + ' im=' + formatHdrDetectionHint(hdrDetectionItemMetadataLastHint) + ' ui=' + formatHdrDetectionHint(hdrDetectionPlaybackUiLastHint),
            'long=' + formatPlaybackDiagnosticsLongTaskInfo(now) + ' video=' + dimensions + ' t=' + currentTime + ' drop=' + formatPlaybackDiagnosticsNumber(dropped) + '/' + formatPlaybackDiagnosticsNumber(total),
            'ASS canvas=' + getPlaybackDiagnosticsAssCanvasInfo() + ' worker=' + getPlaybackDiagnosticsAssWorkerInfo(),
            getPlaybackDiagnosticsPgsLine(),
            'subs pgs=' + pgsSubtitleDeliveryDiagnostic + ' sup=' + pgsSubtitleFetchDiagnostic + ' burn=' + subtitleBurnInFixDiagnostic,
            'why=' + playbackTranscodeReasonsDiagnostic + ' vid=' + playbackVideoStreamDiagnostic
        ].join('\n');

        playbackDiagnosticsLastUpdateTs = now;
    }

    function runPlaybackDiagnosticsOverlay(now) {
        if (!playbackDiagnosticsEnabled) {
            playbackDiagnosticsRafId = null;
            return;
        }

        if (playbackDiagnosticsLastRafTs) {
            var rafFps = rafTracker.record(now);
            if (rafFps !== null) {
                playbackDiagnosticsRafFps = rafFps;
            }
        }
        playbackDiagnosticsLastRafTs = now;

        if (!playbackDiagnosticsLastUpdateTs || (now - playbackDiagnosticsLastUpdateTs) >= PLAYBACK_DIAGNOSTICS_UPDATE_INTERVAL) {
            updatePlaybackDiagnosticsText(now);
        }

        playbackDiagnosticsRafId = window.requestAnimationFrame(runPlaybackDiagnosticsOverlay);
    }

    function updatePlaybackDiagnosticsOverlay() {
        if (!playbackDiagnosticsEnabled) {
            if (playbackDiagnosticsRafId) {
                if (window.cancelAnimationFrame) {
                    window.cancelAnimationFrame(playbackDiagnosticsRafId);
                }
                playbackDiagnosticsRafId = null;
            }
            resetPlaybackDiagnosticsVideoFrameStats(null);
            disconnectPlaybackDiagnosticsLongTaskObserver(false);
            playbackDiagnosticsLastRafTs = 0;
            rafTracker.reset();
            playbackDiagnosticsRafFps = 0;
            playbackDiagnosticsLastUpdateTs = 0;
            if (playbackDiagnosticsOverlay && playbackDiagnosticsOverlay.parentNode) {
                playbackDiagnosticsOverlay.parentNode.removeChild(playbackDiagnosticsOverlay);
            }
            playbackDiagnosticsOverlay = null;
            if (playbackDiagnosticsOverlayRetryTimer) {
                clearTimeout(playbackDiagnosticsOverlayRetryTimer);
                playbackDiagnosticsOverlayRetryTimer = null;
            }
            return;
        }

        if (!createPlaybackDiagnosticsOverlay()) {
            schedulePlaybackDiagnosticsOverlayRetry();
            return;
        }
        if (!playbackDiagnosticsRafId && window.requestAnimationFrame) {
            playbackDiagnosticsRafId = window.requestAnimationFrame(runPlaybackDiagnosticsOverlay);
        }
    }

    function scheduleForceHeaderPinned() {
        if (headerPinScheduled) {
            return;
        }

        headerPinScheduled = true;
        var callback = function () {
            headerPinScheduled = false;
            forceHeaderPinned();
        };

        if (window.requestAnimationFrame) {
            window.requestAnimationFrame(callback);
        } else {
            setTimeout(callback, 16);
        }
    }

    function updateHeaderPinHeartbeat() {
        var shouldRun = playbackState !== PlaybackState.PLAYING && !!document.body;

        if (!shouldRun) {
            if (headerPinTimer) {
                clearInterval(headerPinTimer);
                headerPinTimer = null;
            }
            return;
        }

        if (!headerPinTimer) {
            headerPinTimer = setInterval(scheduleForceHeaderPinned, HEADER_PIN_INTERVAL);
        }
    }

    function parseStoredBoolean(value, fallback) {
        if (value === null || value === undefined) {
            return fallback;
        }
        if (value === true || value === 'true' || value === '1') {
            return true;
        }
        if (value === false || value === 'false' || value === '0') {
            return false;
        }
        return fallback;
    }

    function loadRegisteredBooleanFeature(key, storageKey, fallback) {
        if (webOSFeatureRegistry && webOSFeatureRegistry.loadBooleanValue) {
            return webOSFeatureRegistry.loadBooleanValue(key, localStorage, fallback);
        }
        return parseStoredBoolean(localStorage.getItem(storageKey), fallback);
    }

    function saveRegisteredBooleanFeature(key, storageKey, value) {
        if (webOSFeatureRegistry && webOSFeatureRegistry.saveBooleanValue) {
            webOSFeatureRegistry.saveBooleanValue(key, localStorage, value);
            return;
        }
        localStorage.setItem(storageKey, value ? 'true' : 'false');
    }

    function loadRegisteredNumberFeature(key, storageKey, fallback, min, max) {
        if (webOSFeatureRegistry && webOSFeatureRegistry.loadNumberValue) {
            return webOSFeatureRegistry.loadNumberValue(key, localStorage, fallback);
        }
        return parseStoredNumber(localStorage.getItem(storageKey), fallback, min, max);
    }

    function saveRegisteredNumberFeature(key, storageKey, value, formattedValue) {
        if (webOSFeatureRegistry && webOSFeatureRegistry.saveNumberValue) {
            // The registry re-formats via formatStoredNumber (toFixed(2)); formattedValue is
            // only consumed by the fallback below when the injected features module is absent.
            webOSFeatureRegistry.saveNumberValue(key, localStorage, value);
            return;
        }
        localStorage.setItem(storageKey, formattedValue !== undefined ? formattedValue : value.toString());
    }

    function parseStoredNumber(value, fallback, min, max) {
        if (value === null || value === undefined || value === '') {
            return fallback;
        }

        var parsed = parseFloat(value);
        if (isNaN(parsed)) {
            return fallback;
        }

        if (typeof min === 'number' && parsed < min) {
            parsed = min;
        }
        if (typeof max === 'number' && parsed > max) {
            parsed = max;
        }
        return parsed;
    }

    function getPointerFirstClickViewportWidth() {
        return window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || (document.body && document.body.clientWidth) || 0;
    }

    function getPointerFirstClickViewportHeight() {
        return window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || (document.body && document.body.clientHeight) || 0;
    }

    function isNodeConnected(node) {
        if (!node) {
            return false;
        }

        if (typeof node.isConnected === 'boolean') {
            return node.isConnected;
        }

        var root = document.documentElement || document.body;
        return !!(root && root.contains && root.contains(node));
    }

    function isPointerFirstClickEditableElement(element) {
        var current = element && element.nodeType === 1 ? element : element && element.parentNode;
        while (current && current.nodeType === 1) {
            var tagName = current.tagName ? current.tagName.toLowerCase() : '';
            var role = current.getAttribute ? (current.getAttribute('role') || '').toLowerCase() : '';
            var type = current.getAttribute ? (current.getAttribute('type') || '').toLowerCase() : '';

            if (tagName === 'textarea' || current.isContentEditable) {
                return true;
            }

            if (tagName === 'input' && type !== 'button' && type !== 'submit' && type !== 'reset' && type !== 'checkbox' && type !== 'radio') {
                return true;
            }

            if (role === 'textbox' || role === 'spinbutton' || role === 'slider') {
                return true;
            }

            current = current.parentNode;
        }

        return false;
    }

    function isPointerFirstClickVisible(element) {
        if (!element || !element.getBoundingClientRect || !element.getClientRects || !element.getClientRects().length) {
            return false;
        }

        var rect = element.getBoundingClientRect();
        return rect.right > 0
            && rect.bottom > 0
            && rect.left < getPointerFirstClickViewportWidth()
            && rect.top < getPointerFirstClickViewportHeight();
    }

    function closestPointerFirstClickTarget(node) {
        var current = node && node.nodeType === 1 ? node : node && node.parentNode;
        while (current && current.nodeType === 1 && current !== document.body && current !== document.documentElement) {
            if (elementMatchesSelector(current, POINTER_FIRST_CLICK_FOCUS_TARGET_SELECTOR)) {
                return current;
            }
            current = current.parentNode;
        }

        return null;
    }

    function isPointerFirstClickDisabled(element) {
        if (!element) {
            return true;
        }

        if (element.disabled) {
            return true;
        }

        if (element.getAttribute && element.getAttribute('aria-disabled') === 'true') {
            return true;
        }

        return !!(element.classList && (element.classList.contains('disabled') || element.classList.contains('is-disabled')));
    }

    function canPointerFirstClickDirectlyActivate(element) {
        if (!element || !element.click || isPointerFirstClickDisabled(element) || isPointerFirstClickEditableElement(element)) {
            return false;
        }

        var tagName = element.tagName ? element.tagName.toLowerCase() : '';
        var role = element.getAttribute ? (element.getAttribute('role') || '').toLowerCase() : '';

        return tagName === 'a'
            || tagName === 'button'
            || tagName === 'input'
            || role === 'button'
            || role === 'link'
            || role === 'menuitem'
            || role === 'option'
            || !!(element.getAttribute && element.getAttribute('data-action'))
            || !!(element.classList && (
                element.classList.contains('card')
                || element.classList.contains('cardBox')
                || element.classList.contains('listItem')
                || element.classList.contains('itemAction')
                || element.classList.contains('emby-button')
            ));
    }

    function collectPointerFirstClickScrollState(element) {
        var states = [];
        var seen = [];

        function addNode(node) {
            if (!node || seen.indexOf(node) !== -1) {
                return;
            }
            seen.push(node);
            states.push({
                node: node,
                left: node.scrollLeft || 0,
                top: node.scrollTop || 0
            });
        }

        addNode(document.scrollingElement || document.documentElement || document.body);

        var current = element && element.parentNode;
        while (current && current.nodeType === 1) {
            if (current.scrollHeight > current.clientHeight || current.scrollWidth > current.clientWidth) {
                addNode(current);
            }
            current = current.parentNode;
        }

        return states;
    }

    function restorePointerFirstClickScrollState(states) {
        if (!states) {
            return;
        }

        for (var i = 0; i < states.length; i++) {
            if (!states[i].node) {
                continue;
            }
            states[i].node.scrollLeft = states[i].left;
            states[i].node.scrollTop = states[i].top;
        }
    }

    function schedulePointerFirstClickScrollRestore(target, states) {
        for (var i = 0; i < POINTER_FIRST_CLICK_FOCUS_RESTORE_DELAYS.length; i++) {
            setTimeout(function () {
                if (isNodeConnected(target)) {
                    restorePointerFirstClickScrollState(states);
                }
            }, POINTER_FIRST_CLICK_FOCUS_RESTORE_DELAYS[i]);
        }
    }

    function focusPointerFirstClickTargetWithoutScroll(target) {
        if (!target || !target.focus) {
            return;
        }

        var states = collectPointerFirstClickScrollState(target);
        try {
            target.focus({ preventScroll: true });
        } catch (error) {
            try {
                target.focus();
            } catch (focusError) {
                return;
            }
        }

        restorePointerFirstClickScrollState(states);
        schedulePointerFirstClickScrollRestore(target, states);
    }

    function getPointerFirstClickEventPoint(event) {
        return {
            x: event && typeof event.clientX === 'number' ? event.clientX : null,
            y: event && typeof event.clientY === 'number' ? event.clientY : null
        };
    }

    function hasPointerFirstClickMovedTooFar(pending, event) {
        if (!pending || !event || typeof event.clientX !== 'number' || typeof event.clientY !== 'number'
            || typeof pending.x !== 'number' || typeof pending.y !== 'number') {
            return false;
        }

        var dx = event.clientX - pending.x;
        var dy = event.clientY - pending.y;
        return ((dx * dx) + (dy * dy)) > (POINTER_FIRST_CLICK_MAX_MOVE_PX * POINTER_FIRST_CLICK_MAX_MOVE_PX);
    }

    function suppressPointerFirstClickNativeClick(target, event) {
        var point = getPointerFirstClickEventPoint(event);
        pointerFirstClickSuppressTarget = target;
        pointerFirstClickSuppressUntil = Date.now() + POINTER_FIRST_CLICK_SUPPRESS_NATIVE_CLICK_MS;
        pointerFirstClickSuppressX = point.x;
        pointerFirstClickSuppressY = point.y;
    }

    function isPointerFirstClickDuplicateDirectActivation(target) {
        return pointerFirstClickLastDirectTarget === target && (Date.now() - pointerFirstClickLastDirectTs) < 350;
    }

    function markPointerFirstClickDirectActivation(target) {
        pointerFirstClickLastDirectTarget = target;
        pointerFirstClickLastDirectTs = Date.now();
    }

    function stopPointerFirstClickOriginalEvent(event) {
        if (event.preventDefault) {
            event.preventDefault();
        }
        if (event.stopImmediatePropagation) {
            event.stopImmediatePropagation();
        } else if (event.stopPropagation) {
            event.stopPropagation();
        }
    }

    function isPointerFirstClickSuppressedNativeClick(event) {
        if (!pointerFirstClickSuppressTarget || Date.now() > pointerFirstClickSuppressUntil) {
            return false;
        }

        var target = closestPointerFirstClickTarget(event.target);
        var targetMatches = target === pointerFirstClickSuppressTarget
            || (pointerFirstClickSuppressTarget.contains && pointerFirstClickSuppressTarget.contains(event.target));
        if (targetMatches) {
            return true;
        }

        if (typeof pointerFirstClickSuppressX === 'number'
            && typeof pointerFirstClickSuppressY === 'number'
            && typeof event.clientX === 'number'
            && typeof event.clientY === 'number') {
            var dx = event.clientX - pointerFirstClickSuppressX;
            var dy = event.clientY - pointerFirstClickSuppressY;
            return ((dx * dx) + (dy * dy)) <= (POINTER_FIRST_CLICK_MAX_MOVE_PX * POINTER_FIRST_CLICK_MAX_MOVE_PX);
        }

        return false;
    }

    function clearPointerFirstClickSuppression() {
        pointerFirstClickSuppressTarget = null;
        pointerFirstClickSuppressUntil = 0;
        pointerFirstClickSuppressX = null;
        pointerFirstClickSuppressY = null;
    }

    function directlyActivatePointerFirstClickTarget(target, event, scrollStates) {
        if (isPointerFirstClickDuplicateDirectActivation(target)) {
            stopPointerFirstClickOriginalEvent(event);
            return;
        }

        var states = scrollStates || collectPointerFirstClickScrollState(target);
        markPointerFirstClickDirectActivation(target);
        stopPointerFirstClickOriginalEvent(event);
        restorePointerFirstClickScrollState(states);
        target.click();
        suppressPointerFirstClickNativeClick(target, event);
        restorePointerFirstClickScrollState(states);
        schedulePointerFirstClickScrollRestore(target, states);
    }

    function clearPointerFirstClickPending() {
        pointerFirstClickPending = null;
    }

    function isPointerFirstClickPendingLongPress(event) {
        return !!(pointerFirstClickPending
            && pointerFirstClickPending.startedAt
            && (Date.now() - pointerFirstClickPending.startedAt) > POINTER_FIRST_CLICK_LONG_PRESS_CANCEL_MS);
    }

    function eventMatchesPointerFirstClickPending(event) {
        if (!pointerFirstClickPending || !event) {
            return false;
        }

        if (isPointerFirstClickPendingLongPress(event)) {
            return false;
        }

        if (pointerFirstClickPending.eventType === 'pointer'
            && typeof event.pointerId !== 'undefined'
            && event.pointerId !== pointerFirstClickPending.pointerId) {
            return false;
        }

        return !hasPointerFirstClickMovedTooFar(pointerFirstClickPending, event);
    }

    function shouldHandlePointerFirstClickEvent(event) {
        if (!event || event.defaultPrevented) {
            return false;
        }

        if (isModifiedPointerFirstClickEvent(event)) {
            return false;
        }

        if (event.type === 'mousedown' && typeof event.button === 'number' && event.button !== 0) {
            return false;
        }

        if (event.type === 'pointerdown') {
            if (event.isPrimary === false) {
                return false;
            }
            if (typeof event.button === 'number' && event.button !== 0) {
                return false;
            }
            if (event.pointerType && event.pointerType !== 'mouse' && event.pointerType !== 'pen') {
                return false;
            }
            pointerFirstClickLastPointerDownTs = Date.now();
        }

        if (isInsideWebOSSettingsRoot(event.target)) {
            return false;
        }

        return true;
    }

    function isModifiedPointerFirstClickEvent(event) {
        return !!(event && (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey));
    }

    function shouldSuppressPointerFirstClickCompatMouseDown(event) {
        return !!(event
            && event.type === 'mousedown'
            && pointerFirstClickPending
            && pointerFirstClickPending.eventType === 'pointer');
    }

    function handlePointerFirstClickDown(event) {
        if (shouldSuppressPointerFirstClickCompatMouseDown(event)) {
            stopPointerFirstClickOriginalEvent(event);
            return;
        }

        if (!shouldHandlePointerFirstClickEvent(event)) {
            return;
        }

        var target = closestPointerFirstClickTarget(event.target);
        if (!target || !isPointerFirstClickVisible(target) || isPointerFirstClickDisabled(target)) {
            return;
        }

        if (!canPointerFirstClickDirectlyActivate(target)) {
            focusPointerFirstClickTargetWithoutScroll(target);
            return;
        }

        var point = getPointerFirstClickEventPoint(event);
        pointerFirstClickPending = {
            target: target,
            x: point.x,
            y: point.y,
            pointerId: typeof event.pointerId !== 'undefined' ? event.pointerId : null,
            eventType: event.type === 'pointerdown' ? 'pointer' : 'mouse',
            startedAt: Date.now(),
            scrollStates: collectPointerFirstClickScrollState(target)
        };
        stopPointerFirstClickOriginalEvent(event);
    }

    function handlePointerFirstClickUp(event) {
        if (!eventMatchesPointerFirstClickPending(event)) {
            if (pointerFirstClickPending && isPointerFirstClickPendingLongPress(event)) {
                suppressPointerFirstClickNativeClick(pointerFirstClickPending.target, event);
                stopPointerFirstClickOriginalEvent(event);
            }
            clearPointerFirstClickPending();
            return;
        }

        var pending = pointerFirstClickPending;
        clearPointerFirstClickPending();
        if (!pending.target || !isNodeConnected(pending.target) || isPointerFirstClickDisabled(pending.target)) {
            return;
        }

        directlyActivatePointerFirstClickTarget(pending.target, event, pending.scrollStates);
    }

    function handlePointerFirstClickCancel() {
        clearPointerFirstClickPending();
    }

    function handlePointerFirstClickNativeClick(event) {
        if (!pointerFirstClickSuppressTarget || Date.now() > pointerFirstClickSuppressUntil) {
            clearPointerFirstClickSuppression();
            return;
        }

        if (isPointerFirstClickSuppressedNativeClick(event)) {
            stopPointerFirstClickOriginalEvent(event);
            clearPointerFirstClickSuppression();
        }
    }

    function initPointerFirstClickFocusFix() {
        if (pointerFirstClickFocusInitialized) {
            return;
        }
        pointerFirstClickFocusInitialized = true;

        window.addEventListener('pointerdown', handlePointerFirstClickDown, true);
        window.addEventListener('pointerup', handlePointerFirstClickUp, true);
        window.addEventListener('pointercancel', handlePointerFirstClickCancel, true);
        window.addEventListener('mousedown', handlePointerFirstClickDown, true);
        window.addEventListener('mouseup', handlePointerFirstClickUp, true);
        window.addEventListener('click', handlePointerFirstClickNativeClick, true);
    }

    function initPauseKeyCompat() {
        if (pauseKeyCompatInitialized || !window.addEventListener) {
            return;
        }
        pauseKeyCompatInitialized = true;

        // Jellyfin Web 12.0-12.4 removed `19: 'Pause'` from KeyNames and relies
        // on event.code instead. On webOS 6 (Chromium 79), the remote Pause
        // button arrives with keyCode 19 and an empty code string, leaving
        // Pause inert. Filling event.code in the capture phase keeps the same
        // event (no synthetic duplicate) and is a no-op where code is already set.
        window.addEventListener('keydown', function (event) {
            if (!event || event.defaultPrevented || event.keyCode !== 19 || event.code) {
                return;
            }
            if (isPointerFirstClickEditableElement(event.target)) {
                return;
            }
            try {
                Object.defineProperty(event, 'code', {
                    configurable: true,
                    enumerable: true,
                    value: 'Pause'
                });
            } catch (error) {
                // Ignore non-configurable event instances.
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
            hdrUiDimBrightness = clampHdrUiDimBrightness(loadRegisteredNumberFeature(
                'hdrUiDimBrightness',
                HDR_UI_DIM_BRIGHTNESS_KEY,
                hdrUiDimBrightness,
                HDR_UI_DIM_MIN_BRIGHTNESS,
                HDR_UI_DIM_MAX_BRIGHTNESS
            ));
            hdrSubtitleOpacity = clampHdrSubtitleOpacity(loadRegisteredNumberFeature(
                'hdrSubtitleOpacity',
                HDR_SUBTITLE_OPACITY_KEY,
                hdrSubtitleOpacity,
                HDR_SUBTITLE_MIN_OPACITY,
                HDR_SUBTITLE_MAX_OPACITY
            ));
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
            saveRegisteredNumberFeature(
                'hdrUiDimBrightness',
                HDR_UI_DIM_BRIGHTNESS_KEY,
                hdrUiDimBrightness,
                formatHdrUiDimBrightness(hdrUiDimBrightness)
            );
            saveRegisteredNumberFeature(
                'hdrSubtitleOpacity',
                HDR_SUBTITLE_OPACITY_KEY,
                hdrSubtitleOpacity,
                formatHdrSubtitleOpacity(hdrSubtitleOpacity)
            );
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
            storageKey: PLAYBACK_DIAGNOSTICS_KEY,
            get: function () { return playbackDiagnosticsEnabled; },
            set: function (value) { playbackDiagnosticsEnabled = value; },
            checkboxClass: 'chkWebOSPlaybackDiagnostics',
            apply: setPlaybackDiagnosticsEnabled
        },
        disableAssRenderAhead: {
            storageKey: DISABLE_ASS_RENDER_AHEAD_KEY,
            get: function () { return disableAssRenderAhead; },
            set: function (value) { disableAssRenderAhead = value; },
            checkboxClass: 'chkWebOSDisableAssRenderAhead',
            apply: setDisableAssRenderAhead
        },
        assTimeSyncFixEnabled: {
            storageKey: ASS_TIME_SYNC_FIX_KEY,
            get: function () { return assTimeSyncFixEnabled; },
            set: function (value) { assTimeSyncFixEnabled = value; },
            checkboxClass: 'chkWebOSAssTimeSyncFix',
            apply: setAssTimeSyncFixEnabled
        },
        pgsForceMainThread: {
            storageKey: PGS_FORCE_MAIN_THREAD_KEY,
            get: function () { return pgsForceMainThread; },
            set: function (value) { pgsForceMainThread = value; },
            checkboxClass: 'chkWebOSPgsForceMainThread',
            apply: setPgsForceMainThread
        },
        pgsPatchObjectReuse: {
            storageKey: PGS_PATCH_OBJECT_REUSE_KEY,
            get: function () { return pgsPatchObjectReuse; },
            set: function (value) { pgsPatchObjectReuse = value; },
            checkboxClass: 'chkWebOSPgsPatchObjectReuse',
            apply: setPgsPatchObjectReuse
        },
        lpcmAudioCopyEnabled: {
            storageKey: LPCM_AUDIO_COPY_KEY,
            get: function () { return lpcmAudioCopyEnabled; },
            set: function (value) { lpcmAudioCopyEnabled = value; },
            checkboxClass: 'chkWebOSLpcmAudioCopy',
            apply: setLpcmAudioCopyEnabled
        }
    };

    var missingFeatureAccessorsWarned = false;

    function forEachBooleanFeature(callback) {
        var definitions = webOSFeatureRegistry && webOSFeatureRegistry.getBooleanDefinitions
            ? webOSFeatureRegistry.getBooleanDefinitions()
            : [];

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
                accessor.set(loadRegisteredBooleanFeature(definition.key, accessor.storageKey, accessor.get()));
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
                saveRegisteredBooleanFeature(definition.key, accessor.storageKey, accessor.get());
            });
        } catch (error) {
            warnLog('Failed to save webOS diagnostics settings:', error);
        }
    }

    function setFeatureFlag(enabled, reason, config) {
        var nextValue = !!enabled;
        if (config.getValue() === nextValue) {
            if (config.onNoChange) {
                config.onNoChange();
            }
            return;
        }
        config.setValue(nextValue);
        savePersistedPlaybackDiagnosticsSettings();
        if (config.syncFn) {
            config.syncFn();
        }
        emitFeatureOverridesChanged();
        debugLog(config.debugLabel + ' changed (' + reason + '): ' + nextValue);
    }

    function setDisableAssRenderAhead(enabled, reason) {
        setFeatureFlag(enabled, reason, {
            getValue: function () { return disableAssRenderAhead; },
            setValue: function (v) { disableAssRenderAhead = v; },
            syncFn: syncAssRendererOptions,
            debugLabel: 'ASS/libass render-ahead limit'
        });
    }

    function setAssTimeSyncFixEnabled(enabled, reason) {
        setFeatureFlag(enabled, reason, {
            getValue: function () { return assTimeSyncFixEnabled; },
            setValue: function (v) { assTimeSyncFixEnabled = v; },
            debugLabel: 'ASS/libass time rollback fix'
        });
    }

    function setPlaybackDiagnosticsEnabled(enabled, reason) {
        setFeatureFlag(enabled, reason, {
            getValue: function () { return playbackDiagnosticsEnabled; },
            setValue: function (v) { playbackDiagnosticsEnabled = v; },
            syncFn: updatePlaybackDiagnosticsOverlay,
            onNoChange: updatePlaybackDiagnosticsOverlay,
            debugLabel: 'Playback diagnostics overlay'
        });
    }

    function setPgsForceMainThread(enabled, reason) {
        setFeatureFlag(enabled, reason, {
            getValue: function () { return pgsForceMainThread; },
            setValue: function (v) { pgsForceMainThread = v; },
            syncFn: syncPgsRendererOptionsHelper,
            onNoChange: syncPgsRendererOptionsHelper,
            debugLabel: 'PGS force main-thread renderer'
        });
    }

    function setPgsPatchObjectReuse(enabled, reason) {
        setFeatureFlag(enabled, reason, {
            getValue: function () { return pgsPatchObjectReuse; },
            setValue: function (v) { pgsPatchObjectReuse = v; },
            syncFn: syncPgsRendererOptionsHelper,
            onNoChange: syncPgsRendererOptionsHelper,
            debugLabel: 'PGS object reuse patch'
        });
    }

    function setLpcmAudioCopyEnabled(enabled, reason) {
        setFeatureFlag(enabled, reason, {
            getValue: function () { return lpcmAudioCopyEnabled; },
            setValue: function (v) { lpcmAudioCopyEnabled = v; },
            debugLabel: 'LPCM/PCM audio copy'
        });
    }

    function emitFeatureOverridesChanged() {
        var values = {};
        forEachBooleanFeature(function (definition, accessor) {
            values[definition.key] = !!accessor.get();
        });
        postMessage('WebOS.featureOverrides', webOSFeatureRegistry && webOSFeatureRegistry.createOverridePayload
            ? webOSFeatureRegistry.createOverridePayload(values)
            : values);
    }

    function syncAssRendererOptions() {
        window.WebOSAssRendererOptions = {
            limitRenderAhead: !!disableAssRenderAhead,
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
            if (namespace === 'pgs') {
                var backwardsMs = Math.round(backwardsBy * 1000);
                pgsTimeBackwardCount++;
                pgsTimeMaxBackwardMs = Math.max(pgsTimeMaxBackwardMs, backwardsMs);
                pgsTimeLastBackwardInfo = backwardsMs.toString() + 'ms';
            }
            if (rawTime + ASS_TIME_SYNC_BACKWARD_TOLERANCE_SECONDS < entry.lastTime
                && !shouldBypassMonotonicMediaTimeClamp(video)
                && backwardsBy < ASS_TIME_SYNC_SEEK_BACK_SECONDS) {
                nextTime = entry.lastTime;
                if (namespace === 'pgs') {
                    pgsTimeClampCount++;
                    pgsTimeLastClampInfo = pgsTimeLastBackwardInfo;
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

    function syncPgsRendererOptionsHelper() {
        var options = window.WebOSPgsRendererOptions || {};
        options.forceMainThread = !!pgsForceMainThread;
        options.patchObjectReuse = !!pgsPatchObjectReuse;
        window.WebOSPgsRendererOptions = options;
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

        function getVideo() {
            return findPlaybackDiagnosticsVideo();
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
                var video = getVideo();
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

    function resetSubtitleTimingState(reason) {
        monotonicMediaTimeEntries = [];
        assWorkerVideoStateEntries = [];
        syncPgsRenderGuard();
        debugLog('Reset subtitle timing state (' + reason + ')');
    }

    function getSubtitleScriptPatches() {
        if (webOSSubtitleScriptPatches) {
            return webOSSubtitleScriptPatches;
        }

        if (!subtitleScriptPatchModuleWarned) {
            subtitleScriptPatchModuleWarned = true;
            warnLog('webOS subtitle script patch module is unavailable');
        }
        return null;
    }

    function shouldShowLegacyPgsFeatures() {
        var patches = getSubtitleScriptPatches();
        if (patches && patches.shouldShowLegacyPgsFeatures) {
            return patches.shouldShowLegacyPgsFeatures(pgsRendererBackend);
        }
        return pgsRendererBackend !== 'libbitsub';
    }

    function retireUnconfirmedPgsRendererUrlHint(src, contentInspected) {
        var patches = getSubtitleScriptPatches();
        var mayRetire = patches && patches.shouldRetirePgsRendererUrlHint
            ? patches.shouldRetirePgsRendererUrlHint(contentInspected)
            : contentInspected === true;
        if (!mayRetire) {
            return;
        }

        // A URL hint that its successfully fetched script content did not
        // confirm is noise. Fetch failure is not evidence against the hint: a
        // cross-origin script may execute even when XHR cannot read it.
        if (pgsRendererBackendSource === 'url' && pgsRendererBackendHintUrl === src) {
            pgsRendererBackend = 'unknown';
            pgsRendererBackendSource = '';
            pgsRendererBackendHintUrl = '';
            debugLog('Retired unconfirmed PGS renderer URL hint:', src);
        }
    }

    function removeLegacyPgsSettingsGroup() {
        var group = document.querySelector('.webos-settings-group-pgs');
        if (group && group.parentNode) {
            group.parentNode.removeChild(group);
        }
    }

    function setPgsRendererBackend(backend, reason, source) {
        if (!backend || backend === 'unknown') {
            return;
        }

        var patches = getSubtitleScriptPatches();
        var libBitsub = (patches && patches.PGS_BACKEND_LIBBITSUB) || 'libbitsub';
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
        debugLog('Detected PGS renderer backend:', backend, reason || 'script');

        if (!shouldShowLegacyPgsFeatures()) {
            removeLegacyPgsSettingsGroup();
            scheduleSettingsEnsureControls(true);
        }
    }

    function patchSubtitleRendererScriptText(text, url) {
        var patches = getSubtitleScriptPatches();
        if (!patches || !patches.patchSubtitleRendererScriptText) {
            return text;
        }

        var result = patches.patchSubtitleRendererScriptText(text, {
            forceMainThread: !!pgsForceMainThread,
            patchObjectReuse: !!pgsPatchObjectReuse,
            url: url || ''
        });
        if (!result || result.text === undefined) {
            return text;
        }

        setPgsRendererBackend(result.pgsBackend, url || 'inline script', result.pgsBackendSource);

        if (result.ass && result.ass.patched) {
            assScriptPatchCount++;
            assScriptLastPatchInfo = 'patched ' + (url || 'script');
            debugLog('Patched ASS renderer script:', url || 'inline');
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
            pgsScriptLastPatchInfo = 'patched ' + (url || 'script');
            debugLog('Patched PGS renderer script:', url || 'inline');
        }

        if (result.pgs && result.pgs.missing && result.pgs.missing.length) {
            // Not necessarily critical, but always a stale needle: the script
            // carries the marker and no replacement matched.
            warnLog('PGS renderer patch did not match ' + (url || 'script') + ':',
                result.pgs.missing.join(','));
        }

        if (result.ass && result.ass.mayPatch && !result.ass.patched) {
            // Only a diagnostic: mayPatch means the script mentions renderAhead,
            // which any chunk carrying the option does, not that this one was
            // supposed to match. Warning unconditionally turned every such chunk
            // into a permanent scary line in the console.
            debugLog('ASS renderAhead patch did not match ' + (url || 'script')
                + ': the option is present but not in a form this patches');
        }

        if (result.pgs && result.pgs.criticalMissing) {
            pgsScriptLastPatchInfo = 'missing critical PGS patch ' + (url || 'script')
                + ' mode=' + (result.pgs.mode ? '1' : '0')
                + ' obj=' + (result.pgs.objectData ? '1' : '0');
            warnLog('PGS renderer critical patch did not match:', pgsScriptLastPatchInfo);
        }

        return result.text;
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

    function isDuringPlaybackScriptWindow() {
        return playbackState === PlaybackState.PLAYING
            || isPlaybackStarting()
            || !!currentMediaSessionItemId;
    }

    function isStandaloneLibbitsubScriptUrl(src) {
        if (!src || typeof src !== 'string') {
            return false;
        }

        var normalizedSrc = src.toLowerCase();
        if (normalizedSrc.indexOf('libbitsub') === -1) {
            return false;
        }

        // Combined bundles (e.g. htmlVideoPlayer or an ASS-carrying chunk)
        // must still be inspected so the ASS renderAhead patch can run.
        return normalizedSrc.indexOf('libass') === -1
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

        if (pgsRendererBackend === 'libbitsub'
            && pgsRendererBackendSource === 'text'
            && isStandaloneLibbitsubScriptUrl(src)) {
            // htmlVideoPlayer already confirmed libbitsub from bundle content
            // and this fork does not rewrite libbitsub itself, so let the
            // standalone vendor chunk load directly without an extra XHR pass.
            return false;
        }

        if (isLikelySubtitleRendererScriptUrl(src)) {
            return true;
        }

        // The playback-window net exists because a renderer chunk may ship
        // under a hashed name the URL heuristic cannot recognise. Those chunks
        // come from the Jellyfin server, so restrict the net to same-origin
        // scripts: it keeps the safety net while sparing third-party scripts a
        // serialized re-download during playback.
        if (isDuringPlaybackScriptWindow()) {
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

    function finishExternalScriptPatchTask(task) {
        if (!task || task.finished) {
            return;
        }

        task.finished = true;
        releaseExternalScriptPatchSlot();
        processExternalScriptPatchQueue();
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
                debugLog('Failed to insert intercepted script:', error);
                return false;
            }

            try {
                task.originalInsert.call(task.parent, node, null);
                task.inserted = true;
                return true;
            } catch (fallbackError) {
                debugLog('Failed to append intercepted script:', fallbackError);
                return false;
            }
        }
    }

    // Last-resort recovery for the patch pipeline. Everything between clearing
    // the fetch timeout and finishing the task runs unguarded patch code
    // (multiple full-bundle regex passes plus a large string concat), and an
    // exception there used to strand the in-flight count above zero,
    // which silently blocks every dynamically inserted script from that point
    // on until the app is restarted. Recover by inserting the untouched script
    // when nothing made it into the DOM yet, and always release the queue.
    function recoverExternalScriptPatchTask(task, error) {
        warnLog('Recovering from intercepted script patch failure:', error);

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
            debugLog('Failed to insert original script during recovery:', fallbackError);
            finishExternalScriptPatchTask(task);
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
                debugLog('Failed to abort intercepted script fetch:', error);
            }
            try {
                retireUnconfirmedPgsRendererUrlHint(task.src, false);
                insertOriginalScriptTask(task);
            } catch (error) {
                recoverExternalScriptPatchTask(task, error);
            }
        }

        var timeoutId = setTimeout(function () {
            debugLog('Timed out fetching intercepted script:', task.src);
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
                var patches = getSubtitleScriptPatches();
                var contentInspected = patches && patches.hasUsableFetchedScriptContent
                    ? patches.hasUsableFetchedScriptContent(xhr.status, xhr.responseText)
                    : (xhr.status >= 200 && xhr.status < 300)
                        || (xhr.status === 0 && typeof xhr.responseText === 'string' && xhr.responseText.length > 0);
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
        var patches = getSubtitleScriptPatches();
        if (patches && patches.detectPgsRendererBackend) {
            setPgsRendererBackend(patches.detectPgsRendererBackend('', src), src, 'url');
        }
        var speculative = !isLikelySubtitleRendererScriptUrl(src)
            && playbackState !== PlaybackState.PLAYING
            && !isPlaybackStarting()
            && !currentMediaSessionItemId;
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

    function initAssScriptInterception() {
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
        if (webOSAssTimeSync && webOSAssTimeSync.evaluateVideoTimeSample) {
            return webOSAssTimeSync.evaluateVideoTimeSample(entry, message, now, {
                enabled: assTimeSyncFixEnabled,
                backwardToleranceSeconds: ASS_TIME_SYNC_BACKWARD_TOLERANCE_SECONDS,
                seekBackSeconds: ASS_TIME_SYNC_SEEK_BACK_SECONDS,
                maxClampLeadSeconds: ASS_TIME_SYNC_MAX_CLAMP_LEAD_SECONDS,
                maxClampRunSeconds: ASS_TIME_SYNC_MAX_CLAMP_RUN_SECONDS
            });
        }

        if (!assTimeSyncModuleWarned) {
            assTimeSyncModuleWarned = true;
            warnLog('ASS time-sync module is unavailable; rollback correction is disabled.');
        }

        return {
            hasCurrentTime: typeof message.currentTime === 'number' && !isNaN(message.currentTime),
            currentTime: message.currentTime,
            isPaused: typeof message.isPaused === 'boolean' ? message.isPaused : entry.lastPostedPaused,
            rate: typeof message.rate === 'number' && message.rate > 0 ? message.rate : entry.lastPostedRate,
            resetAnchor: false,
            clamped: false
        };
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

    function initAssRendererInterception() {
        if (assRendererInterceptionInitialized || !window.Worker || !window.Worker.prototype || !window.Worker.prototype.postMessage) {
            return;
        }
        assRendererInterceptionInitialized = true;

        var originalPostMessage = window.Worker.prototype.postMessage;
        var originalTerminate = window.Worker.prototype.terminate;
        if (originalPostMessage.__webOsAssWorkerHooked) {
            return;
        }

        var patchedPostMessage = function () {
            var message = arguments.length ? arguments[0] : null;
            var patchedMessage = patchAssWorkerInitMessage(this, message);
            patchedMessage = patchAssWorkerVideoMessage(this, patchedMessage);
            if (patchedMessage === message) {
                var originalResult = originalPostMessage.apply(this, arguments);
                if (message && typeof message === 'object' && message.target === 'destroy') {
                    unmarkAssWorker(this);
                    removeAssWorkerVideoStateEntry(this);
                }
                return originalResult;
            }

            var args = [];
            for (var i = 0; i < arguments.length; i++) {
                args[i] = arguments[i];
            }
            args[0] = patchedMessage;
            var patchedResult = originalPostMessage.apply(this, args);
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
                unmarkAssWorker(this);
                removeAssWorkerVideoStateEntry(this);
                return originalTerminate.apply(this, arguments);
            };
            patchedTerminate.__webOsAssWorkerHooked = true;
            patchedTerminate.__webOsOriginalTerminate = originalTerminate;
            window.Worker.prototype.terminate = patchedTerminate;
        }
    }

    function createWebOSCheckboxControlContainer(checkboxClassName, title, description) {
        var container = document.createElement('div');
        container.className = 'checkboxContainer checkboxContainer-withDescription webos-settings-control';
        container.innerHTML = '<label>' +
            '<input type="checkbox" is="emby-checkbox" class="' + checkboxClassName + '" />' +
            '<span>' + title + '</span>' +
            '</label>' +
            '<div class="fieldDescription checkboxFieldDescription">' + description + '</div>';
        return container;
    }

    function createHdrUiDimControlContainer() {
        var container = document.createElement('div');
        container.className = 'checkboxContainer checkboxContainer-withDescription webos-hdr-ui-dim-control';
        container.innerHTML = '<label class="webos-hdr-ui-dim-header">' +
            '<span>' + getRegisteredFeatureTitle('hdrUiDimBrightness', 'webOS: HDR/DV UI brightness') + '</span>' +
            '<span class="webos-hdr-ui-dim-value"></span>' +
            '</label>' +
            '<div class="webos-hdr-ui-dim-slider-wrap">' +
            '<input type="range" class="webosHdrUiDimSlider" min="' + HDR_UI_DIM_MIN_PERCENT.toString() + '" max="' + HDR_UI_DIM_MAX_PERCENT.toString() + '" step="1" />' +
            '</div>' +
            '<div class="fieldDescription checkboxFieldDescription">' +
            getRegisteredFeatureDescription('hdrUiDimBrightness', 'Adjust overlay UI and ASS/PGS subtitle brightness during HDR/Dolby Vision playback. Lower percentage = darker.') +
            '</div>';
        return container;
    }

    function createHdrSubtitleOpacityControlContainer() {
        var container = document.createElement('div');
        container.className = 'checkboxContainer checkboxContainer-withDescription webos-hdr-ui-dim-control webos-hdr-subtitle-opacity-control';
        container.innerHTML = '<label class="webos-hdr-ui-dim-header">' +
            '<span>' + getRegisteredFeatureTitle('hdrSubtitleOpacity', 'webOS: HDR/DV subtitle opacity') + '</span>' +
            '<span class="webos-hdr-subtitle-opacity-value"></span>' +
            '</label>' +
            '<div class="webos-hdr-ui-dim-slider-wrap">' +
            '<input type="range" class="webosHdrSubtitleOpacitySlider" min="' + HDR_SUBTITLE_MIN_OPACITY_PERCENT.toString() + '" max="' + HDR_SUBTITLE_MAX_OPACITY_PERCENT.toString() + '" step="1" />' +
            '</div>' +
            '<div class="fieldDescription checkboxFieldDescription">' +
            getRegisteredFeatureDescription('hdrSubtitleOpacity', 'Adjust ASS/PGS subtitle opacity during HDR/Dolby Vision playback.') +
            '</div>';
        return container;
    }

    function findParentByClass(element, className) {
        var current = element;
        while (current) {
            if (current.classList && current.classList.contains(className)) {
                return current;
            }
            current = current.parentNode;
        }
        return null;
    }

    function getControlContainerBySelector(selector) {
        var element = document.querySelector(selector);
        if (!element) {
            return null;
        }
        return findParentByClass(element, 'checkboxContainer');
    }

    function getNearestControlContainer(element) {
        if (!element) {
            return null;
        }

        return findParentByClass(element, 'checkboxContainer')
            || findParentByClass(element, 'selectContainer')
            || element;
    }

    function getPlaybackSettingsAnchor() {
        return getNearestControlContainer(document.querySelector('.fldEnableDts'))
            || getNearestControlContainer(document.querySelector('.chkEnableDts'))
            || getNearestControlContainer(document.querySelector('.fldEnableTrueHd'))
            || getNearestControlContainer(document.querySelector('.chkEnableTrueHd'))
            || getNearestControlContainer(document.querySelector('#selectPreferredTranscodeVideoCodec'))
            || getNearestControlContainer(document.querySelector('#selectAllowedAudioChannels'))
            || getNearestControlContainer(document.querySelector('.selectVideoInNetworkQuality'))
            || getNearestControlContainer(document.querySelector('.selectVideoInternetQuality'));
    }

    function isValidPlaybackSettingsRoot(candidate, selector) {
        if (!candidate || candidate === document.body || !candidate.querySelector) {
            return false;
        }

        return !!(candidate.querySelector(selector)
            && candidate.querySelectorAll('.checkboxContainer,.selectContainer,.inputContainer').length >= 3);
    }

    function getPlaybackSettingsRoot(settingsAnchor) {
        var anchorContainer = getNearestControlContainer(settingsAnchor);
        var selector = '.fldEnableDts,.chkEnableDts,.fldEnableTrueHd,.chkEnableTrueHd,#selectPreferredTranscodeVideoCodec,#selectAllowedAudioChannels,.selectVideoInNetworkQuality,.selectVideoInternetQuality';
        var current = anchorContainer ? anchorContainer.parentNode : settingsAnchor && settingsAnchor.parentNode;
        var fallbackRoot = null;
        while (current && current !== document.body) {
            if (current.querySelector && current.querySelector(selector)) {
                if (!fallbackRoot) {
                    fallbackRoot = current;
                }
                if (isValidPlaybackSettingsRoot(current, selector)) {
                    return current;
                }
            }
            current = current.parentNode;
        }

        return fallbackRoot;
    }

    function createWebOSSettingsRoot() {
        var root = document.createElement('div');
        root.className = 'webos-settings-section-root';
        return root;
    }

    function ensureWebOSSettingsRootHeading(root) {
        var heading = root.querySelector('.webos-settings-main-title');
        if (!heading) {
            heading = document.createElement('h2');
            heading.className = 'webos-settings-main-title';
            heading.textContent = 'webOS playback fixes';
        }
        if (root.firstChild !== heading) {
            root.insertBefore(heading, root.firstChild);
        }
    }

    function ensureWebOSSettingsRoot(settingsAnchor) {
        var playbackSettingsRoot = getPlaybackSettingsRoot(settingsAnchor);
        if (!playbackSettingsRoot) {
            removeWebOSSettingsRoot();
            return null;
        }

        var root = document.querySelector('.webos-settings-section-root') || createWebOSSettingsRoot();
        if (root.parentNode !== playbackSettingsRoot || root.nextSibling) {
            playbackSettingsRoot.appendChild(root);
        }
        ensureWebOSSettingsRootHeading(root);
        return root;
    }

    function removeWebOSSettingsRoot() {
        var root = document.querySelector('.webos-settings-section-root');
        if (root && root.parentNode) {
            root.parentNode.removeChild(root);
        }
    }

    function ensureWebOSSettingsGroup(root, groupClassName, title) {
        var group = root.querySelector('.' + groupClassName);
        if (!group) {
            group = document.createElement('div');
            group.className = 'webos-settings-group ' + groupClassName;
            var heading = document.createElement('h3');
            heading.className = 'webos-settings-group-title';
            heading.textContent = title;
            group.appendChild(heading);
        }
        if (group.parentNode !== root) {
            root.appendChild(group);
        }
        return group;
    }

    function appendControlToGroup(group, control) {
        if (group && control && control.parentNode !== group) {
            group.appendChild(control);
        }
    }

    function updateHdrUiDimControlDisplay(container) {
        if (!container) {
            return;
        }

        var slider = container.querySelector('.webosHdrUiDimSlider');
        var valueLabel = container.querySelector('.webos-hdr-ui-dim-value');
        var sliderValue = brightnessToPercent(hdrUiDimBrightness).toString();
        var displayValue = formatHdrUiDimPercentage(hdrUiDimBrightness);

        if (slider) {
            slider.value = sliderValue;
        }
        if (valueLabel) {
            valueLabel.textContent = displayValue;
        }
    }

    function updateHdrSubtitleOpacityControlDisplay(container) {
        if (!container) {
            return;
        }

        var slider = container.querySelector('.webosHdrSubtitleOpacitySlider');
        var valueLabel = container.querySelector('.webos-hdr-subtitle-opacity-value');
        var sliderValue = opacityToPercent(hdrSubtitleOpacity).toString();
        var displayValue = formatHdrSubtitleOpacityPercentage(hdrSubtitleOpacity);

        if (slider) {
            slider.value = sliderValue;
        }
        if (valueLabel) {
            valueLabel.textContent = displayValue;
        }
    }

    function initializeHdrSlider(container, config) {
        if (!container) {
            return;
        }

        var slider = container.querySelector(config.sliderClass);
        if (!slider) {
            return;
        }

        if (slider.getAttribute('data-webos-init') !== 'true') {
            slider.addEventListener('input', function () {
                config.setValue(slider.value, false);
                schedulePersistedHdrSettingsSave();
                config.updateDisplay(container);
            });
            slider.addEventListener('change', function () {
                config.setValue(slider.value, true);
                config.updateDisplay(container);
            });
            slider.addEventListener('blur', function () {
                flushPersistedHdrSettingsSave();
            });
            slider.addEventListener('pointerup', function () {
                flushPersistedHdrSettingsSave();
            });
            slider.addEventListener('keyup', function () {
                flushPersistedHdrSettingsSave();
            });
            slider.setAttribute('data-webos-init', 'true');
        }

        config.updateDisplay(container);
    }

    function initializeHdrUiDimControl(container) {
        initializeHdrSlider(container, {
            sliderClass: '.webosHdrUiDimSlider',
            setValue: function (value, isFinal) {
                setHdrUiDimBrightness(
                    percentToBrightness(value),
                    isFinal ? 'settings-slider-change' : 'settings-slider-input',
                    isFinal
                );
            },
            updateDisplay: updateHdrUiDimControlDisplay
        });
    }

    function initializeHdrSubtitleOpacityControl(container) {
        initializeHdrSlider(container, {
            sliderClass: '.webosHdrSubtitleOpacitySlider',
            setValue: function (value, isFinal) {
                setHdrSubtitleOpacity(
                    percentToOpacity(value),
                    isFinal ? 'settings-opacity-slider-change' : 'settings-opacity-slider-input',
                    isFinal
                );
            },
            updateDisplay: updateHdrSubtitleOpacityControlDisplay
        });
    }

    function getNativeVideoQualitySelects() {
        var result = [];
        var seen = [];
        var nodes = document.querySelectorAll('.selectVideoInNetworkQuality,.selectVideoInternetQuality');

        for (var i = 0; i < nodes.length; i++) {
            var node = nodes[i];
            var select = node && node.tagName && node.tagName.toLowerCase() === 'select'
                ? node
                : node && node.querySelector ? node.querySelector('select') : null;
            if (!select || seen.indexOf(select) !== -1) {
                continue;
            }
            seen.push(select);
            result.push(select);
        }

        return result;
    }

    function hasClassInAncestry(element, className) {
        var current = element;
        while (current && current.nodeType === 1) {
            if (current.classList && current.classList.contains(className)) {
                return true;
            }
            current = current.parentNode;
        }
        return false;
    }

    function getStoredNativeVideoQualityValue(select) {
        if (!select || !window.localStorage) {
            return null;
        }

        var key = null;
        if (hasClassInAncestry(select, 'selectVideoInNetworkQuality')) {
            key = 'maxbitrate-Video-true';
        } else if (hasClassInAncestry(select, 'selectVideoInternetQuality')) {
            key = 'maxbitrate-Video-false';
        }

        if (!key) {
            return null;
        }

        try {
            var value = localStorage.getItem(key);
            return parsePositiveInteger(value) > 0 ? value : null;
        } catch (error) {
            return null;
        }
    }

    function addNativeBitrateSelectOption(select, bitrate) {
        if (!select || !bitrate) {
            return false;
        }

        var value = bitrate.toString();
        for (var i = 0; i < select.options.length; i++) {
            if (select.options[i].value === value) {
                return false;
            }
        }

        var option = document.createElement('option');
        option.value = value;
        option.textContent = formatMbpsLabel(bitrate);
        option.setAttribute('data-webos-added', 'true');

        var insertBefore = null;
        for (var j = 0; j < select.options.length; j++) {
            var optionBitrate = parsePositiveInteger(select.options[j].value);
            if (optionBitrate > 0 && optionBitrate < bitrate) {
                insertBefore = select.options[j];
                break;
            }
        }

        select.insertBefore(option, insertBefore);
        return true;
    }

    function selectHasOptionValue(select, value) {
        if (!select || value === null || value === undefined) {
            return false;
        }

        var normalizedValue = value.toString();
        for (var i = 0; i < select.options.length; i++) {
            if (select.options[i].value === normalizedValue) {
                return true;
            }
        }

        return false;
    }

    function patchNativeVideoQualitySelects() {
        var selects = getNativeVideoQualitySelects();
        var changed = false;

        for (var i = 0; i < selects.length; i++) {
            var select = selects[i];
            var patchedBefore = select.getAttribute('data-webos-quality-patched') === 'true';
            var storedValue = getStoredNativeVideoQualityValue(select);
            var currentValue = select.value;
            var addedForSelect = false;

            for (var j = 0; j < QUALITY_MENU_EXTRA_BITRATES.length; j++) {
                if (addNativeBitrateSelectOption(select, QUALITY_MENU_EXTRA_BITRATES[j])) {
                    changed = true;
                    addedForSelect = true;
                }
            }

            if (storedValue
                && selectHasOptionValue(select, storedValue)
                && (!patchedBefore || addedForSelect || !currentValue || currentValue === storedValue)) {
                select.value = storedValue;
            } else if (currentValue && selectHasOptionValue(select, currentValue)) {
                select.value = currentValue;
            }
            select.setAttribute('data-webos-quality-patched', 'true');
        }

        return changed;
    }

    function ensureWebOSSettingsControls() {
        patchNativeVideoQualitySelects();

        var settingsAnchor = getPlaybackSettingsAnchor();
        if (!settingsAnchor) {
            removeWebOSSettingsRoot();
            return false;
        }

        var settingsRoot = ensureWebOSSettingsRoot(settingsAnchor);
        if (!settingsRoot) {
            return false;
        }

        var hdrGroup = ensureWebOSSettingsGroup(settingsRoot, 'webos-settings-group-hdr', 'webOS HDR UI');
        var audioGroup = ensureWebOSSettingsGroup(settingsRoot, 'webos-settings-group-audio', 'webOS audio');
        var assGroup = ensureWebOSSettingsGroup(settingsRoot, 'webos-settings-group-ass', 'webOS ASS subtitles');
        var showLegacyPgsFeatures = shouldShowLegacyPgsFeatures();
        var pgsGroup = showLegacyPgsFeatures
            ? ensureWebOSSettingsGroup(settingsRoot, 'webos-settings-group-pgs', 'webOS PGS subtitles')
            : null;
        if (!showLegacyPgsFeatures) {
            removeLegacyPgsSettingsGroup();
        }
        var diagnosticsGroup = ensureWebOSSettingsGroup(settingsRoot, 'webos-settings-group-diagnostics', 'webOS diagnostics');
        var hdrDimContainer = getControlContainerBySelector('.webosHdrUiDimSlider');
        var hdrSubtitleOpacityContainer = getControlContainerBySelector('.webosHdrSubtitleOpacitySlider');
        var lpcmAudioCopyContainer = getControlContainerBySelector('.chkWebOSLpcmAudioCopy');
        var assTimeSyncContainer = getControlContainerBySelector('.chkWebOSAssTimeSyncFix');
        var assRenderAheadContainer = getControlContainerBySelector('.chkWebOSDisableAssRenderAhead');
        var diagnosticsContainer = getControlContainerBySelector('.chkWebOSPlaybackDiagnostics');
        var pgsForceMainThreadContainer = getControlContainerBySelector('.chkWebOSPgsForceMainThread');
        var pgsPatchObjectReuseContainer = getControlContainerBySelector('.chkWebOSPgsPatchObjectReuse');

        if (!hdrDimContainer) {
            hdrDimContainer = createHdrUiDimControlContainer();
        }
        appendControlToGroup(hdrGroup, hdrDimContainer);

        if (!hdrSubtitleOpacityContainer) {
            hdrSubtitleOpacityContainer = createHdrSubtitleOpacityControlContainer();
        }
        appendControlToGroup(hdrGroup, hdrSubtitleOpacityContainer);

        if (!lpcmAudioCopyContainer) {
            lpcmAudioCopyContainer = createWebOSCheckboxControlContainer(
                'chkWebOSLpcmAudioCopy',
                getRegisteredFeatureTitle('lpcmAudioCopyEnabled', 'webOS: Allow LPCM/PCM audio copy'),
                getRegisteredFeatureDescription('lpcmAudioCopyEnabled', 'Experimental. Adds Blu-ray/DVD LPCM and common PCM codecs to video direct-play audio codec lists. Enable only when ARC/eARC and the receiver can handle multichannel PCM. Restart playback after changing.')
            );
        }
        appendControlToGroup(audioGroup, lpcmAudioCopyContainer);

        if (!assRenderAheadContainer) {
            assRenderAheadContainer = createWebOSCheckboxControlContainer(
                'chkWebOSDisableAssRenderAhead',
                getRegisteredFeatureTitle('disableAssRenderAhead', 'webOS: Disable ASS render-ahead'),
                getRegisteredFeatureDescription('disableAssRenderAhead', 'Disables Jellyfin/libass-wasm one-shot prerender cache on webOS. This avoids cached ASS animation frames being replayed out of sync. Restart playback after changing.')
            );
        }
        if (!assTimeSyncContainer) {
            assTimeSyncContainer = createWebOSCheckboxControlContainer(
                'chkWebOSAssTimeSyncFix',
                getRegisteredFeatureTitle('assTimeSyncFixEnabled', 'webOS: Fix ASS time rollback'),
                getRegisteredFeatureDescription('assTimeSyncFixEnabled', 'Clamps small backward video-time samples sent to libass on webOS. Takes effect immediately for new worker messages; restart playback if unsure.')
            );
        }
        appendControlToGroup(assGroup, assTimeSyncContainer);
        appendControlToGroup(assGroup, assRenderAheadContainer);

        if (!diagnosticsContainer) {
            diagnosticsContainer = createWebOSCheckboxControlContainer(
                'chkWebOSPlaybackDiagnostics',
                getRegisteredFeatureTitle('playbackDiagnosticsEnabled', 'webOS: Playback diagnostics overlay'),
                getRegisteredFeatureDescription('playbackDiagnosticsEnabled', 'Shows rAF, video-frame callback, video quality, and timing data on top of playback.')
            );
        }

        if (showLegacyPgsFeatures) {
            if (!pgsForceMainThreadContainer) {
                pgsForceMainThreadContainer = createWebOSCheckboxControlContainer(
                    'chkWebOSPgsForceMainThread',
                    getRegisteredFeatureTitle('pgsForceMainThread', 'webOS: Force PGS main-thread renderer'),
                    getRegisteredFeatureDescription('pgsForceMainThread', 'Diagnostic switch for PGS stale-text tests. Restart playback after changing; restart the app for a clean script-load test.')
                );
            }
            appendControlToGroup(pgsGroup, pgsForceMainThreadContainer);

            if (!pgsPatchObjectReuseContainer) {
                pgsPatchObjectReuseContainer = createWebOSCheckboxControlContainer(
                    'chkWebOSPgsPatchObjectReuse',
                    getRegisteredFeatureTitle('pgsPatchObjectReuse', 'webOS: Patch PGS object reuse'),
                    getRegisteredFeatureDescription('pgsPatchObjectReuse', 'Diagnostic switch for reused PGS object ids. Uses the newest ODS sequence when enabled. Restart playback after changing.')
                );
            }
            appendControlToGroup(pgsGroup, pgsPatchObjectReuseContainer);
        }
        appendControlToGroup(diagnosticsGroup, diagnosticsContainer);

        // Wired from the accessor table rather than six hand-written blocks.
        // The blocks were identical apart from the class and the setter, and
        // forgetting one was silent: the checkbox rendered and toggled on
        // screen while nothing ever reached setFeatureFlag, so the setting
        // neither persisted nor broadcast.
        forEachBooleanFeature(function (definition, accessor) {
            if (!accessor.checkboxClass || !accessor.apply) {
                return;
            }

            var checkbox = document.querySelector('.' + accessor.checkboxClass);
            if (!checkbox) {
                return;
            }

            checkbox.checked = !!accessor.get();
            if (checkbox.getAttribute('data-webos-init') === 'true') {
                return;
            }

            checkbox.addEventListener('change', function () {
                accessor.apply(checkbox.checked, 'settings-page');
            });
            checkbox.setAttribute('data-webos-init', 'true');
        });

        initializeHdrUiDimControl(hdrDimContainer);
        initializeHdrSubtitleOpacityControl(hdrSubtitleOpacityContainer);
        return true;
    }

    function runScheduledSettingsEnsure() {
        settingsEnsureTimer = null;
        settingsEnsureScheduled = false;
        settingsEnsureLastRunTs = Date.now();
        var hasPlaybackSettingsAnchor = ensureWebOSSettingsControls();

        // Readiness comes from the same table: a control the registry knows
        // about but the retry loop does not would make runScheduledSettingsEnsure
        // retry its full budget on every visit to the settings page.
        var legacyPgsVisible = shouldShowLegacyPgsFeatures();
        var checkboxesReady = true;
        forEachBooleanFeature(function (definition, accessor) {
            if (!accessor.checkboxClass) {
                return;
            }
            if (!legacyPgsVisible && definition.group === 'pgs') {
                return;
            }
            if (!document.querySelector('.' + accessor.checkboxClass)) {
                checkboxesReady = false;
            }
        });

        if (checkboxesReady
            && document.querySelector('.webosHdrUiDimSlider')
            && document.querySelector('.webosHdrSubtitleOpacitySlider')) {
            settingsEnsureAttemptsLeft = 0;
            return;
        }

        if (hasPlaybackSettingsAnchor && settingsEnsureAttemptsLeft > 0) {
            settingsEnsureAttemptsLeft--;
            scheduleSettingsEnsureControls(false, SETTINGS_INJECTION_RETRY_DELAY);
        }
    }

    function clearScheduledSettingsEnsure() {
        if (settingsEnsureTimer) {
            clearTimeout(settingsEnsureTimer);
            settingsEnsureTimer = null;
        }
        settingsEnsureScheduled = false;
        settingsEnsureAttemptsLeft = 0;
    }

    function scheduleSettingsEnsureControls(resetAttempts, delay) {
        if (resetAttempts) {
            settingsEnsureAttemptsLeft = SETTINGS_INJECTION_MAX_RETRIES;
        }

        if (settingsEnsureScheduled) {
            return;
        }

        var requestedDelay = typeof delay === 'number' ? delay : SETTINGS_INJECTION_MUTATION_DELAY;
        if (!resetAttempts && requestedDelay < SETTINGS_INJECTION_MUTATION_DELAY) {
            requestedDelay = SETTINGS_INJECTION_MUTATION_DELAY;
        }
        var elapsedSinceLastRun = Date.now() - settingsEnsureLastRunTs;
        if (!resetAttempts && elapsedSinceLastRun >= 0 && elapsedSinceLastRun < SETTINGS_INJECTION_MUTATION_DELAY) {
            requestedDelay = Math.max(requestedDelay, SETTINGS_INJECTION_MUTATION_DELAY - elapsedSinceLastRun);
        }

        settingsEnsureScheduled = true;
        settingsEnsureTimer = setTimeout(runScheduledSettingsEnsure, requestedDelay);
    }

    function isLikelyPlaybackSettingsRoute() {
        var locationText = '';
        if (window.location) {
            locationText = [
                window.location.hash || '',
                window.location.pathname || '',
                window.location.search || ''
            ].join(' ').toLowerCase();
        }
        return locationText.indexOf('settings') !== -1 || locationText.indexOf('playback') !== -1;
    }

    function hasPlaybackSettingsDom() {
        // Jellyfin Web caches views rather than unmounting them -- viewManager
        // adds a 'hide' class to the one being left -- so a settings page
        // visited once kept this true, and the body-wide injection observer
        // enabled, for every page visited afterwards. Only a visible anchor
        // counts.
        var anchor = getPlaybackSettingsAnchor();
        return !!anchor && !hasClassInAncestry(anchor, 'hide');
    }

    function elementMatchesSelector(element, selector) {
        if (!element || element.nodeType !== 1) {
            return false;
        }

        var matches = element.matches || element.webkitMatchesSelector || element.msMatchesSelector;
        return !!(matches && matches.call(element, selector));
    }

    function isPlaybackSettingsMutationNode(node) {
        var selector = '.fldEnableDts,.chkEnableDts,.fldEnableTrueHd,.chkEnableTrueHd,#selectPreferredTranscodeVideoCodec,#selectAllowedAudioChannels,.selectVideoInNetworkQuality,.selectVideoInternetQuality';
        if (!node || node.nodeType !== 1) {
            return false;
        }

        if (elementMatchesSelector(node, selector)) {
            return true;
        }

        return !!(node.querySelector && node.querySelector(selector));
    }

    function mutationListHasPlaybackSettingsNode(mutations) {
        if (!mutations) {
            return false;
        }

        for (var i = 0; i < mutations.length; i++) {
            var addedNodes = mutations[i].addedNodes;
            for (var j = 0; j < addedNodes.length; j++) {
                if (isPlaybackSettingsMutationNode(addedNodes[j])) {
                    return true;
                }
            }
        }

        return false;
    }

    function isWebOSSettingsRootNode(node) {
        return !!(node
            && node.nodeType === 1
            && node.classList
            && node.classList.contains('webos-settings-section-root'));
    }

    function nodeContainsWebOSSettingsRoot(node) {
        return !!(node
            && node.nodeType === 1
            && node.querySelector
            && node.querySelector('.webos-settings-section-root'));
    }

    function mutationListTouchesWebOSSettingsRoot(mutations) {
        if (!mutations) {
            return false;
        }

        for (var i = 0; i < mutations.length; i++) {
            var mutation = mutations[i];
            if (isWebOSSettingsRootNode(mutation.target) || nodeContainsWebOSSettingsRoot(mutation.target)) {
                return true;
            }
            for (var j = 0; j < mutation.addedNodes.length; j++) {
                if (isWebOSSettingsRootNode(mutation.addedNodes[j]) || nodeContainsWebOSSettingsRoot(mutation.addedNodes[j])) {
                    return true;
                }
            }
            for (var k = 0; k < mutation.removedNodes.length; k++) {
                if (isWebOSSettingsRootNode(mutation.removedNodes[k]) || nodeContainsWebOSSettingsRoot(mutation.removedNodes[k])) {
                    return true;
                }
            }
        }

        return false;
    }

    function isInsideWebOSSettingsRoot(node) {
        var current = node && node.nodeType === 1 ? node : node && node.parentNode;
        while (current) {
            if (current.classList && current.classList.contains('webos-settings-section-root')) {
                return true;
            }
            current = current.parentNode;
        }
        return false;
    }

    function mutationListOnlyTouchesWebOSSettingsRoot(mutations) {
        if (!mutations || !mutations.length) {
            return false;
        }

        for (var i = 0; i < mutations.length; i++) {
            var mutation = mutations[i];
            if (!isInsideWebOSSettingsRoot(mutation.target)) {
                return false;
            }
            // mutation.target is already guaranteed inside the settings root by the check
            // above; an in-root element with a parent only ever gains/loses in-root nodes.
            if (mutation.target && mutation.target.nodeType === 1
                && mutation.target.parentNode) {
                continue;
            }
            for (var j = 0; j < mutation.addedNodes.length; j++) {
                if (!isInsideWebOSSettingsRoot(mutation.addedNodes[j])) {
                    return false;
                }
            }
            for (var k = 0; k < mutation.removedNodes.length; k++) {
                if (!isInsideWebOSSettingsRoot(mutation.removedNodes[k])) {
                    return false;
                }
            }
        }

        return true;
    }

    function shouldScheduleSettingsInjectionFromMutations(mutations) {
        if (mutationListOnlyTouchesWebOSSettingsRoot(mutations)) {
            return false;
        }

        if (mutationListHasPlaybackSettingsNode(mutations) || mutationListTouchesWebOSSettingsRoot(mutations)) {
            return true;
        }

        return false;
    }

    // Was hand-rolled create/observe/disconnect/active bookkeeping, duplicated
    // from two other observers in this file with small differences that had
    // crept in. createManagedObserver already expressed all of it.
    var settingsInjectionObserver = createManagedObserver({
        handler: function (mutations) {
            if (shouldScheduleSettingsInjectionFromMutations(mutations)) {
                scheduleSettingsEnsureControls(false);
            }
        },
        onEnabled: function () {
            scheduleSettingsEnsureControls(true);
        },
        onDisabled: function () {
            clearScheduledSettingsEnsure();
        }
    });

    function setSettingsInjectionObserverEnabled(enabled) {
        settingsInjectionObserver.setEnabled(enabled);
    }

    // The route hooks below already fire on every navigation, but this used to
    // pass true unconditionally, so a body-wide childList+subtree observer ran
    // for the whole session and every library scroll paid its selector matching.
    // Gate it on the settings route instead -- the predicates for exactly this
    // were already written and simply never wired up.
    function refreshSettingsInjectionObserverState() {
        setSettingsInjectionObserverEnabled(isLikelyPlaybackSettingsRoute() || hasPlaybackSettingsDom());
    }

    // A route change can land before jellyfin-web has rendered the settings DOM,
    // and with the observer off nothing else would notice it appear. Re-check
    // once shortly after navigating so the injection is not missed.
    function scheduleSettingsInjectionObserverRecheck() {
        refreshSettingsInjectionObserverState();
        if (settingsInjectionObserverRecheckTimer) {
            clearTimeout(settingsInjectionObserverRecheckTimer);
        }
        settingsInjectionObserverRecheckTimer = setTimeout(function () {
            settingsInjectionObserverRecheckTimer = null;
            refreshSettingsInjectionObserverState();
        }, SETTINGS_INJECTION_ROUTE_RECHECK_MS);
    }

    function initWebOSSettingsInjection() {
        if (settingsInjectionInitialized || !window.MutationObserver) {
            return;
        }
        settingsInjectionInitialized = true;

        window.addEventListener('hashchange', function () {
            scheduleSettingsInjectionObserverRecheck();
        });
        window.addEventListener('popstate', function () {
            scheduleSettingsInjectionObserverRecheck();
        });
        if (window.history) {
            ['pushState', 'replaceState'].forEach(function (methodName) {
                var originalMethod = window.history[methodName];
                if (!originalMethod || originalMethod.__webOsSettingsRouteHooked) {
                    return;
                }

                window.history[methodName] = function () {
                    var result = originalMethod.apply(this, arguments);
                    setTimeout(scheduleSettingsInjectionObserverRecheck, 0);
                    return result;
                };
                window.history[methodName].__webOsSettingsRouteHooked = true;
            });
        }

        scheduleSettingsInjectionObserverRecheck();
    }

    function getHeaderElement() {
        if (cachedHeaderElement && cachedHeaderElement.isConnected) {
            return cachedHeaderElement;
        }

        cachedHeaderElement = document.querySelector('.skinHeader')
            || document.querySelector('.appHeader')
            || document.querySelector('.headerTabs');
        return cachedHeaderElement;
    }

    function forceHeaderPinned() {
        if (playbackState === PlaybackState.PLAYING || !document.body) {
            return;
        }

        var header = getHeaderElement();
        if (!header) {
            cachedHeaderElement = null;
            return;
        }

        header.classList.remove('hide');
        header.classList.remove('hidden');
        header.classList.remove('skinHeader-hidden');
        if (header.style.position !== 'fixed') {
            header.style.position = 'fixed';
        }
        if (header.style.top !== '0px') {
            header.style.top = '0';
        }
        if (header.style.left !== '0px') {
            header.style.left = '0';
        }
        if (header.style.right !== '0px') {
            header.style.right = '0';
        }
        if (header.style.zIndex !== '9999') {
            header.style.zIndex = '9999';
        }
        if (!isHeaderPinnedTransform(header.style.transform)) {
            header.style.transform = HEADER_PINNED_TRANSFORM;
        }
        if (header.style.opacity !== '1') {
            header.style.opacity = '1';
        }
        if (header.style.visibility !== 'visible') {
            header.style.visibility = 'visible';
        }

        var now = Date.now();
        var currentOffset = document.documentElement.style.getPropertyValue('--webos-header-offset');
        var shouldMeasure = !currentOffset || (now - lastHeaderMeasureTs) >= HEADER_MEASURE_INTERVAL;
        var headerOffset = currentOffset;

        if (shouldMeasure) {
            var headerHeight = header.offsetHeight || MIN_HEADER_HEIGHT;
            if (headerHeight < MIN_HEADER_HEIGHT) {
                headerHeight = MIN_HEADER_HEIGHT;
            }
            headerOffset = headerHeight + 'px';
            lastHeaderMeasureTs = now;
        }

        if (!headerOffset) {
            headerOffset = MIN_HEADER_HEIGHT + 'px';
        }

        if (document.documentElement.style.getPropertyValue('--webos-header-offset') !== headerOffset) {
            document.documentElement.style.setProperty('--webos-header-offset', headerOffset);
        }
        if (document.body.style.paddingTop !== 'var(--webos-header-offset)') {
            document.body.style.paddingTop = 'var(--webos-header-offset)';
        }
    }

    function initHeaderPinning() {
        if (headerPinningInitialized) {
            return;
        }
        headerPinningInitialized = true;

        window.addEventListener('scroll', scheduleForceHeaderPinned, true);
        window.addEventListener('resize', function () {
            lastHeaderMeasureTs = 0;
            scheduleForceHeaderPinned();
        });
        window.addEventListener('hashchange', function () {
            cachedHeaderElement = null;
            lastHeaderMeasureTs = 0;
            scheduleForceHeaderPinned();
        });
        setHeaderPinningEnabled(true);
    }

    function formatMbpsLabel(bitrate) {
        var mbps = (bitrate / 1000000);
        if (mbps % 1 === 0) {
            return mbps.toString() + ' Mbps';
        }
        return mbps.toFixed(1) + ' Mbps';
    }

    function createBitrateOptionButton(templateButton, bitrate) {
        var button = templateButton.cloneNode(true);
        button.removeAttribute('id');
        button.removeAttribute('aria-checked');
        button.removeAttribute('aria-selected');
        button.setAttribute('data-id', bitrate.toString());
        button.setAttribute('data-value', bitrate.toString());
        button.setAttribute('data-webos-added', 'true');
        if (button.classList) {
            button.classList.remove('selected');
            button.classList.remove('listItem-button-selected');
            button.classList.remove('actionSheetMenuItem-selected');
        }

        var textElem = button.querySelector('.actionSheetItemText');
        if (!textElem) {
            textElem = button.querySelector('[class*="ItemText"]') || button.querySelector('[class*="itemText"]');
        }
        if (textElem) {
            textElem.textContent = formatMbpsLabel(bitrate);
        } else {
            button.textContent = formatMbpsLabel(bitrate);
        }

        var asideElem = button.querySelector('.actionSheetItemAsideText');
        if (asideElem) {
            asideElem.textContent = '';
        }

        var iconElem = button.querySelector('.actionsheetMenuItemIcon');
        if (iconElem) {
            iconElem.style.visibility = 'hidden';
            iconElem.classList.remove('check');
        }

        return button;
    }

    function closestActionSheet(node) {
        while (node && node.nodeType === 1) {
            if (node.classList && node.classList.contains('actionSheet')) {
                return node;
            }
            node = node.parentNode;
        }
        return null;
    }

    function getActionSheetMenuItems(dialog) {
        var scroller = dialog.querySelector('.actionSheetScroller');
        if (!scroller) {
            return [];
        }

        return scroller.querySelectorAll('.actionSheetMenuItem');
    }

    function getBitrateFromText(text) {
        var match = /(\d+(?:\.\d+)?)\s*(m(?:bps|bit\/s|b\/s)|k(?:bps|bit\/s|b\/s))/i.exec(text);
        if (!match) {
            return 0;
        }

        var value = parseFloat(match[1]);
        if (isNaN(value) || value <= 0) {
            return 0;
        }

        return match[2].charAt(0).toLowerCase() === 'm' ? Math.round(value * 1000000) : Math.round(value * 1000);
    }

    function getMenuItemVisibleText(item) {
        return [
            item.textContent || '',
            item.getAttribute('aria-label') || '',
            item.getAttribute('title') || ''
        ].join(' ');
    }

    function getMenuItemBitrate(item) {
        var textBitrate = getBitrateFromText(getMenuItemVisibleText(item));
        if (textBitrate > 0) {
            return textBitrate;
        }

        if (item.getAttribute('data-webos-added') !== 'true') {
            return 0;
        }

        var candidates = [
            item.getAttribute('data-id'),
            item.getAttribute('data-value'),
            item.getAttribute('value')
        ];

        for (var i = 0; i < candidates.length; i++) {
            var bitrate = parsePositiveInteger(candidates[i]);
            if (bitrate > 0) {
                return bitrate;
            }
        }

        return 0;
    }

    // Recognising a quality menu and deciding whether it is worth padding with
    // extra options are two different questions. Jellyfin Web derives the menu
    // from the source resolution, so a 720p source tops out well below the
    // legacy 60 Mbps cap: such a menu is still a quality menu whose selection
    // must be honored, it just has nothing to extend.
    function getBitrateActionSheetInfo(menuItems) {
        var bitrateItemCount = 0;
        var hasHighBitrateCap = false;
        var hasBitrateText = false;

        for (var i = 0; i < menuItems.length; i++) {
            var bitrate = getMenuItemBitrate(menuItems[i]);
            if (bitrate <= 0) {
                continue;
            }

            bitrateItemCount++;
            if (bitrate >= QUALITY_MENU_LEGACY_CAP_BITRATE) {
                hasHighBitrateCap = true;
            }

            if (getBitrateFromText(getMenuItemVisibleText(menuItems[i])) > 0) {
                hasBitrateText = true;
            }
        }

        return {
            isBitrateSheet: bitrateItemCount >= 2 && hasBitrateText,
            hasHighBitrateCap: hasHighBitrateCap
        };
    }

    function findBitrateInsertBefore(parent, bitrate) {
        if (!parent) {
            return null;
        }

        for (var i = 0; i < parent.children.length; i++) {
            var child = parent.children[i];
            if (!child.classList || !child.classList.contains('actionSheetMenuItem')) {
                continue;
            }

            var childBitrate = getMenuItemBitrate(child);
            if (childBitrate > 0 && childBitrate < bitrate) {
                return child;
            }
        }

        return null;
    }

    function patchQualityActionSheet(dialog) {
        if (!dialog) {
            return false;
        }
        if (dialog.getAttribute('data-webos-bitrate-patched') === 'true') {
            return false;
        }

        var menuItems = getActionSheetMenuItems(dialog);
        if (!menuItems || !menuItems.length) {
            return false;
        }

        var sheetInfo = getBitrateActionSheetInfo(menuItems);
        if (!sheetInfo.isBitrateSheet) {
            return false;
        }

        // Hook the click on every quality menu, including ones with nothing to
        // extend. markQualitySelected is the only thing that ends the
        // playback-start bitrate force, so gating this on hasHighBitrateCap
        // meant an in-player downgrade on a 720p-or-lower source was silently
        // re-raised for the rest of the force window — exactly the buffering
        // case the user was trying to fix.
        if (dialog.getAttribute('data-webos-quality-click-hooked') !== 'true') {
            dialog.addEventListener('click', function (event) {
                var item = event && event.target ? event.target : null;
                while (item && item !== dialog
                    && (!item.classList || !item.classList.contains('actionSheetMenuItem'))) {
                    item = item.parentNode;
                }
                var selectedItem = item && item !== dialog ? item : null;
                if (selectedItem) {
                    markQualitySelected(getMenuItemBitrate(selectedItem), 'action-sheet');
                }
            }, true);
            dialog.setAttribute('data-webos-quality-click-hooked', 'true');
        }

        // Only menus that show the legacy 60 Mbps ceiling get the extra
        // options; padding a 720p menu with 120 Mbps entries would be nonsense.
        // Left unmarked so a menu still being populated is reclassified on the
        // next mutation.
        if (!sheetInfo.hasHighBitrateCap) {
            return false;
        }

        var bitrateIds = {};
        var templateButton = null;
        var listParent = null;

        for (var i = 0; i < menuItems.length; i++) {
            var item = menuItems[i];
            var bitrate = getMenuItemBitrate(item);
            if (bitrate > 0) {
                bitrateIds[bitrate] = true;
                if (!templateButton) {
                    templateButton = item;
                    listParent = item.parentNode;
                }
            }
        }

        if (!templateButton || !listParent) {
            return false;
        }

        var added = 0;

        for (var j = 0; j < QUALITY_MENU_EXTRA_BITRATES.length; j++) {
            var extraBitrate = QUALITY_MENU_EXTRA_BITRATES[j];
            if (bitrateIds[extraBitrate]) {
                continue;
            }

            var extraButton = createBitrateOptionButton(templateButton, extraBitrate);
            listParent.insertBefore(extraButton, findBitrateInsertBefore(listParent, extraBitrate));
            bitrateIds[extraBitrate] = true;
            added++;
        }

        dialog.setAttribute('data-webos-bitrate-patched', 'true');

        if (added > 0) {
            debugLog('Added extra bitrate options for local network playback:', added);
            return true;
        }

        return false;
    }

    function patchExistingQualityActionSheets() {
        var existingDialogs = document.querySelectorAll('.actionSheet');
        for (var i = 0; i < existingDialogs.length; i++) {
            patchQualityActionSheet(existingDialogs[i]);
        }
    }

    function scheduleQualityActionSheetPatch(delay) {
        if (qualityMenuPatchTimer) {
            return;
        }

        qualityMenuPatchTimer = setTimeout(function () {
            qualityMenuPatchTimer = null;
            patchExistingQualityActionSheets();
        }, typeof delay === 'number' ? delay : 0);
    }

    var qualityMenuObserver = createManagedObserver({
        handler: function (mutations) {
            for (var i = 0; i < mutations.length; i++) {
                var mutation = mutations[i];
                if (!mutation.addedNodes || !mutation.addedNodes.length) {
                    continue;
                }

                for (var j = 0; j < mutation.addedNodes.length; j++) {
                    var node = mutation.addedNodes[j];
                    if (!node || node.nodeType !== 1) {
                        continue;
                    }

                    var dialog = closestActionSheet(node);
                    if (dialog) {
                        patchQualityActionSheet(dialog);
                        scheduleQualityActionSheetPatch(80);
                    }

                    if (node.querySelectorAll) {
                        var dialogs = node.querySelectorAll('.actionSheet');
                        for (var k = 0; k < dialogs.length; k++) {
                            patchQualityActionSheet(dialogs[k]);
                        }
                        if (dialogs.length) {
                            scheduleQualityActionSheetPatch(80);
                        }
                    }
                }
            }
        },
        onEnabled: function () {
            patchExistingQualityActionSheets();
        }
    });

    function setQualityMenuObserverEnabled(enabled) {
        qualityMenuObserver.setEnabled(enabled);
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

    function getHdrDecisions() {
        if (webOSHdrDecisions) {
            return webOSHdrDecisions;
        }

        if (!hdrDecisionModuleWarned) {
            hdrDecisionModuleWarned = true;
            warnLog('webOS HDR decision module is unavailable');
        }
        return null;
    }

    // The OSD scan reads whole containers, title included, so it must not use
    // the permissive metadata-field test.
    function isHdrDynamicRangeUiText(value) {
        var decisions = getHdrDecisions();
        return !!(decisions && decisions.isHdrDynamicRangeUiText && decisions.isHdrDynamicRangeUiText(value));
    }

    function isSdrDynamicRangeText(value) {
        var decisions = getHdrDecisions();
        return !!(decisions && decisions.isSdrDynamicRangeText && decisions.isSdrDynamicRangeText(value));
    }

    function getDynamicRangeHintFromMediaInfo(mediaInfo) {
        var decisions = getHdrDecisions();
        return decisions && decisions.getDynamicRangeHintFromMediaInfo
            ? decisions.getDynamicRangeHintFromMediaInfo(mediaInfo)
            : 'unknown';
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

                if (isHdrDynamicRangeUiText(text)) {
                    return 'hdr';
                }
                if (isSdrDynamicRangeText(text)) {
                    sawSdr = true;
                }
            }
        }

        return sawSdr ? 'sdr' : 'unknown';
    }

    function toArray(value) {
        var decisions = getHdrDecisions();
        return decisions && decisions.toArray ? decisions.toArray(value) : [];
    }

    function getSelectedMediaSourceId(value) {
        var decisions = getHdrDecisions();
        return decisions && decisions.getSelectedMediaSourceId
            ? decisions.getSelectedMediaSourceId(value)
            : null;
    }

    function normalizePlaybackVideoDelivery(value) {
        var decisions = getHdrDecisions();
        return decisions && decisions.normalizePlaybackVideoDelivery
            ? decisions.normalizePlaybackVideoDelivery(value)
            : 'unknown';
    }

    function isPlaybackVideoCopiedOrDirect(delivery) {
        var decisions = getHdrDecisions();
        return !!(decisions && decisions.isPlaybackVideoCopiedOrDirect && decisions.isPlaybackVideoCopiedOrDirect(delivery));
    }

    function getSelectedPlaybackInfoMediaSource(payload, mediaSourceId) {
        var decisions = getHdrDecisions();
        return decisions && decisions.getSelectedPlaybackInfoMediaSource
            ? decisions.getSelectedPlaybackInfoMediaSource(payload, mediaSourceId)
            : null;
    }

    function getPlaybackVideoDeliveryFromPlaybackInfoPayload(payload, mediaSourceId) {
        var decisions = getHdrDecisions();
        return decisions && decisions.getPlaybackVideoDeliveryFromPlaybackInfoPayload
            ? decisions.getPlaybackVideoDeliveryFromPlaybackInfoPayload(payload, mediaSourceId)
            : 'unknown';
    }

    function getPlaybackVideoDeliveryFromSession(session) {
        var decisions = getHdrDecisions();
        return decisions && decisions.getPlaybackVideoDeliveryFromSession
            ? decisions.getPlaybackVideoDeliveryFromSession(session)
            : 'unknown';
    }

    function getDynamicRangeHintFromItem(item, mediaSourceId) {
        var decisions = getHdrDecisions();
        return decisions && decisions.getDynamicRangeHintFromItem
            ? decisions.getDynamicRangeHintFromItem(item, mediaSourceId)
            : 'unknown';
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
        var normalizedVideoDelivery = normalizePlaybackVideoDelivery(videoDelivery);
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
            var hint = getDynamicRangeHintFromItem(item, normalizedMediaSourceId);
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

    function getPlaybackInfoPatches() {
        if (webOSPlaybackInfoPatches) {
            return webOSPlaybackInfoPatches;
        }

        if (!playbackInfoPatchModuleWarned) {
            playbackInfoPatchModuleWarned = true;
            warnLog('webOS PlaybackInfo patch module is unavailable');
        }
        return null;
    }

    function isPlaybackInfoUrl(url) {
        var patches = getPlaybackInfoPatches();
        return !!(patches && patches.isPlaybackInfoUrl && patches.isPlaybackInfoUrl(url));
    }

    // Classify on the path, the way isPlaybackInfoUrl already does. Testing the
    // raw string meant '/Items/x/PlaybackInfo?next=/sessions' and any hash route
    // ending in /sessions answered true here -- and the fetch wrapper checks this
    // first, so such a PlaybackInfo request was parsed as a session list and never
    // reached bitrate forcing, HDR detection or the burned-in subtitle patch.
    function getPlaybackUrlPathname(url) {
        var patches = getPlaybackInfoPatches();
        return patches && patches.getUrlPathname ? patches.getUrlPathname(url) : '';
    }

    function isPlaybackSessionsUrl(url) {
        var pathname = getPlaybackUrlPathname(url).toLowerCase();
        if (pathname.charAt(pathname.length - 1) === '/') {
            pathname = pathname.substring(0, pathname.length - 1);
        }
        return pathname.substring(pathname.length - 9) === '/sessions';
    }

    function getPlaybackQueryParameterValue(url, name) {
        var patches = getPlaybackInfoPatches();
        return patches && patches.getQueryParameterValue
            ? patches.getQueryParameterValue(url, name)
            : null;
    }

    function getPlaybackSessionDeviceId(transcodingUrl) {
        var deviceId = getPlaybackQueryParameterValue(transcodingUrl, 'DeviceId')
            || getPlaybackQueryParameterValue(transcodingUrl, 'deviceId');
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
        var apiKey = getPlaybackQueryParameterValue(playbackInfoUrl, 'ApiKey')
            || getPlaybackQueryParameterValue(playbackInfoUrl, 'api_key');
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
        var delivery = getPlaybackVideoDeliveryFromSession(session);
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

    function parsePositiveInteger(value) {
        var parsed = parseInt(value, 10);
        if (isNaN(parsed) || parsed <= 0) {
            return 0;
        }
        return parsed;
    }

    function getHighestKnownBitrateOption() {
        var maxBitrate = QUALITY_MENU_LEGACY_CAP_BITRATE;
        for (var i = 0; i < QUALITY_MENU_EXTRA_BITRATES.length; i++) {
            var candidate = parsePositiveInteger(QUALITY_MENU_EXTRA_BITRATES[i]);
            if (candidate > maxBitrate) {
                maxBitrate = candidate;
            }
        }
        return maxBitrate;
    }

    function cloneShallowObject(value) {
        if (!value || typeof value !== 'object') {
            return {};
        }

        var clone = {};
        for (var key in value) {
            if (Object.prototype.hasOwnProperty.call(value, key)) {
                clone[key] = value[key];
            }
        }
        return clone;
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
            var patches = getPlaybackInfoPatches();
            return !!(patches
                && patches.hasStoredConcreteVideoQualitySelection
                && patches.hasStoredConcreteVideoQualitySelection(storage));
        } catch (error) {
            debugLog('Failed to read Jellyfin quality selection setting:', error && error.message ? error.message : error);
            return false;
        }
    }

    function applyPlaybackInfoMaxBitrateUrlAndArmForce(url, source) {
        var patches = getPlaybackInfoPatches();
        if (!patches || !patches.enforceMaxBitrateUrl || !patches.isPlaybackInfoUrl || !patches.isPlaybackInfoUrl(url)) {
            return {
                url: url,
                targetBitrate: 0
            };
        }

        var playbackInfoItemId = extractItemIdFromPlaybackInfoUrl(url);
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
        var minimumBitrate = shouldForce ? getHighestKnownBitrateOption() : 0;
        var patched = patches.enforceMaxBitrateUrl(url, minimumBitrate, PLAYBACK_INFO_MAX_BITRATE_PARAM);
        if (shouldForce) {
            markPlaybackStartMaxBitrateForced(source, patched.targetBitrate);
        }

        return {
            url: patched.url,
            targetBitrate: patched.targetBitrate
        };
    }

    function enforcePlaybackInfoMaxBitrateBody(body, targetBitrate, source) {
        var patches = getPlaybackInfoPatches();
        return patches && patches.enforceMaxBitrateBody
            ? patches.enforceMaxBitrateBody(body, targetBitrate, {
                source: source,
                debugLog: debugLog,
                patchProfile: applyPlaybackCompatibilityProfilePatches
            })
            : body;
    }

    function extractItemIdFromPlaybackInfoUrl(url) {
        var patches = getPlaybackInfoPatches();
        return patches && patches.extractItemIdFromPlaybackInfoUrl
            ? patches.extractItemIdFromPlaybackInfoUrl(url)
            : null;
    }

    function createPlaybackInfoRequestContext(url) {
        playbackInfoRequestSequence++;
        latestPlaybackInfoRequestSequence = playbackInfoRequestSequence;
        latestPlaybackInfoRequestItemId = extractItemIdFromPlaybackInfoUrl(url);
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
        var normalizedVideoDelivery = normalizePlaybackVideoDelivery(videoDelivery);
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

    function getDynamicRangeHintFromPlaybackInfoPayload(payload, mediaSourceId) {
        var decisions = getHdrDecisions();
        return decisions && decisions.getDynamicRangeHintFromPlaybackInfoPayload
            ? decisions.getDynamicRangeHintFromPlaybackInfoPayload(payload, mediaSourceId)
            : 'unknown';
    }

    function isSubtitleMediaStream(stream) {
        var streams = getMediaStreamHelpers();
        if (!streams) {
            return false;
        }

        if (streams.hasDeclaredStreamType(stream)) {
            return streams.isSubtitleMediaStream(stream);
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

    function getMediaStreamHelpers() {
        var runtime = window.__JellyfinWebOSPatchRuntime;
        return runtime && runtime.get ? runtime.get('core.mediaStreams') : null;
    }

    function isVideoMediaStream(stream) {
        var streams = getMediaStreamHelpers();
        return streams ? streams.isVideoMediaStream(stream) : false;
    }

    function getVideoStreamDiagnostic(payload, mediaSourceId) {
        // VideoProfileNotSupported and friends are decided from these exact
        // fields, so print them next to the reason instead of guessing.
        var selectedSource = getSelectedPlaybackInfoMediaSource(payload, mediaSourceId);
        if (!selectedSource) {
            return 'none';
        }

        var streams = toArray(selectedSource.MediaStreams || selectedSource.mediaStreams);
        for (var i = 0; i < streams.length; i++) {
            var stream = streams[i];
            if (!isVideoMediaStream(stream)) {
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
        var selectedSource = getSelectedPlaybackInfoMediaSource(payload, mediaSourceId);
        if (!selectedSource) {
            return 'none';
        }

        var transcodingUrl = selectedSource.TranscodingUrl || selectedSource.transcodingUrl;
        if (!transcodingUrl) {
            return 'direct';
        }

        var patches = getPlaybackInfoPatches();
        var reasons = patches && patches.getQueryParameterValue
            ? patches.getQueryParameterValue(transcodingUrl, 'TranscodeReasons')
            : null;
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

        var selectedSource = getSelectedPlaybackInfoMediaSource(payload, mediaSourceId);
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
        if (!isPlaybackInfoUrl(sourceUrl)) {
            return;
        }

        var itemId = extractItemIdFromPlaybackInfoUrl(sourceUrl);
        var mediaSourceId = getSelectedMediaSourceId(payload) || currentPlaybackMediaSourceId;
        var selectedMediaSource = getSelectedPlaybackInfoMediaSource(payload, mediaSourceId);
        var hint = getDynamicRangeHintFromPlaybackInfoPayload(payload, mediaSourceId);
        var videoDelivery = getPlaybackVideoDeliveryFromPlaybackInfoPayload(payload, mediaSourceId);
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
        return getPlaybackUrlPathname(url).toLowerCase().indexOf('/subtitles/') !== -1;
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
        var patches = getPlaybackInfoPatches();
        if (!patches || !patches.patchBurnedInSubtitleDelivery) {
            subtitleBurnInFixDiagnostic = 'nomodule';
            return false;
        }

        // The returned TranscodingUrl is the only honest signal here: a server
        // that can burn the subtitle in announces it (10.10+ MediaInfoHelper
        // appends `&alwaysBurnInSubtitleWhenTranscoding=true`), and a server
        // that does not announce it cannot burn it in either, so there is
        // nothing to de-duplicate. Reading the localStorage setting instead
        // would force Encode on those servers and leave no subtitle at all.
        var burnInFromResponse = patches.hasAlwaysBurnInSubtitleTranscodingUrl
            ? patches.hasAlwaysBurnInSubtitleTranscodingUrl(payload)
            : false;
        if (!burnInFromResponse) {
            subtitleBurnInFixDiagnostic = 'off';
            return false;
        }

        var changed = patches.patchBurnedInSubtitleDelivery(payload, {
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
        if (!isPlaybackInfoUrl(url) || !fetchResult || typeof fetchResult.then !== 'function') {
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
        if (!xhr || xhr.readyState !== 4 || !isPlaybackInfoUrl(xhr.__webOsPlaybackInfoUrl)) {
            return;
        }

        inspectPlaybackInfoXhrResponse(xhr);
        patchPlaybackInfoXhrResponseBody(xhr);
    }

    function inspectPlaybackInfoXhrResponse(xhr) {
        try {
            if (!xhr || !isPlaybackInfoUrl(xhr.__webOsPlaybackInfoUrl)) {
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

                if (isPlaybackInfoUrl(url)) {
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
                    if (isPlaybackInfoUrl(requestUrl)) {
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
                    this.__webOsIsPlaybackInfo = isPlaybackInfoUrl(requestUrl);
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
            && isPlaybackVideoCopiedOrDirect(playbackVideoDelivery);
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
        nextDelivery = normalizePlaybackVideoDelivery(nextDelivery);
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

        if (!webOSProfilePatches || !webOSProfilePatches.applyPlaybackCompatibilityProfilePatches) {
            warnLog('webOS playback profile patch module is unavailable');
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
            maxBitrate: getHighestKnownBitrateOption(),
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
            var mediaSourceId = getSelectedMediaSourceId(mediaInfo);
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

            var dynamicRangeHint = getDynamicRangeHintFromMediaInfo(mediaInfo);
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
        ['header-pinning', initHeaderPinning],
        ['playback-diagnostics-settings', loadPersistedPlaybackDiagnosticsSettings],
        ['hdr-settings', loadPersistedHdrSettings],
        ['ass-renderer-options', syncAssRendererOptions],
        ['monotonic-media-time', syncMonotonicMediaTimeHelper],
        ['pgs-async-stats', syncPgsAsyncStatsHelper],
        ['pgs-main-thread-stats', syncPgsMainThreadStatsHelper],
        ['pgs-render-guard', syncPgsRenderGuard],
        ['pgs-renderer-options', syncPgsRendererOptionsHelper],
        ['pointer-first-click', initPointerFirstClickFocusFix],
        ['pause-key-compat', initPauseKeyCompat],
        ['ass-script-interception', initAssScriptInterception],
        ['ass-renderer-interception', initAssRendererInterception],
        ['hdr-ui-dim-settings', applyHdrUiDimSettings],
        ['feature-overrides', emitFeatureOverridesChanged],
        ['settings-injection', initWebOSSettingsInjection],
        ['quality-menu-observer', function () {
            // Startup is never mid-playback, so leave it off; setPlaybackState
            // switches it on when playback actually begins.
            setQualityMenuObserverEnabled(playbackState === PlaybackState.PLAYING);
        }],
        ['playbackinfo-interception', initPlaybackInfoInterception],
        ['hdr-ui-info-observer', function () {
            hdrUiInfoObserver.setEnabled(false);
        }],
        ['playback-diagnostics-overlay', updatePlaybackDiagnosticsOverlay],
        ['hdr-ui-dimming', function () {
            refreshHdrUiDimming('init');
        }]
    ];

    for (var initStepIndex = 0; initStepIndex < initSteps.length; initStepIndex++) {
        runInitStep(initSteps[initStepIndex][0], initSteps[initStepIndex][1]);
    }
})(window.AppInfo, window.WebOSFeatureOverrides);
