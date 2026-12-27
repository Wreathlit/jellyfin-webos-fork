/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 *
*/

var appInfo = {
    deviceId: null,
    deviceName: 'LG Smart TV',
    appName: 'Jellyfin for WebOS',
    appVersion: '0.0.0'
};
var featureOverrideStorageKey = 'feature_overrides';
var DEBUG_LOG = false;

function debugLog() {
    if (!DEBUG_LOG || !window.console || !console.log) {
        return;
    }
    console.log.apply(console, arguments);
}

function debugJsonLog(prefix, data) {
    if (!DEBUG_LOG) {
        return;
    }

    var serialized = '';
    try {
        serialized = JSON.stringify(data);
    } catch (error) {
        serialized = '[unserializable]';
    }

    debugLog(prefix, serialized);
}

var injectedScriptUrls = [
    'js/injected/core/runtime.js',
    'js/injected/core/urls.js',
    'js/injected/core/features.js',
    'js/injected/core/mediaStreams.js',
    'js/injected/playback/profilePatches.js',
    'js/injected/playback/hdrDecisions.js',
    'js/injected/playback/playbackInfoPatches.js',
    'js/injected/playback/hdrHlsPlaylist.js',
    'js/injected/playback/hdrHls.js',
    'js/injected/diagnostics/subtitleFetch.js',
    'js/injected/playback/networkHooks.js',
    'js/injected/playback/playbackInfoSummary.js',
    'js/injected/playback/sessionState.js',
    'js/injected/playback/sessionProbe.js',
    'js/injected/subtitles/scriptPatches.js',
    'js/injected/subtitles/assWarmup.js',
    'js/injected/subtitles/scriptLoader.js',
    'js/injected/subtitles/pgsRuntime.js',
    'js/injected/subtitles/assRuntime.js',
    'js/injected/subtitles/runtime.js',
    'js/injected/ui/pointerFirstClick.js',
    'js/injected/ui/headerPin.js',
    'js/injected/ui/qualityMenu.js',
    'js/injected/ui/settingsInjection.js',
    'js/injected/diagnostics/overlay.js',
    'js/webOS.js'
];
var injectedStyleUrls = [
    'css/webOS.css'
];

var deviceInfo;
var deviceInfoReady = false;
var deviceInfoCallbacks = [];
var deviceInfoTimeout = null;
var DEVICE_INFO_WAIT_TIMEOUT_MS = 5000;

var serverList = window.WebOSShell.createServerList({
    normalizeUrl: normalizeUrl,
    validURL: validURL,
    debugLog: debugLog,
    debugJsonLog: debugJsonLog,
    onSelect: handleServerSelect
});

var frameHandoff = window.WebOSShell.createHandoff({
    scripts: injectedScriptUrls,
    styles: injectedStyleUrls,
    normalizeUrl: normalizeUrl,
    debugLog: debugLog,
    appInfo: appInfo,
    waitForDeviceInfo: waitForDeviceInfo,
    getDeviceInfo: function () { return deviceInfo; },
    getFeatureOverrides: getEffectiveFeatureOverrides,
    setFeatureOverrides: function (data) {
        storage.set(featureOverrideStorageKey, sanitizeFeatureOverrides(data));
    },
    hidePicker: function () {
        serverList.stopDiscovery();
        document.querySelector('.container').style.display = 'none';
    },
    showPicker: function (error) {
        serverList.startDiscovery();
        // A server connected during this session may have replaced an older card.
        if (!error) {
            serverList.refresh();
        }
        document.querySelector('.container').style.display = '';
        hideConnecting();
        if (error) {
            displayError(error);
        }
    }
});

var connection = window.WebOSShell.createConnection({
    servers: serverList,
    frame: frameHandoff,
    normalizeUrl: normalizeUrl,
    validURL: validURL,
    debugLog: debugLog,
    displayConnecting: displayConnecting,
    hideConnecting: hideConnecting,
    displayError: displayError,
    hideError: hideError
});

function flushDeviceInfoCallbacks() {
    var callbacks = deviceInfoCallbacks;
    deviceInfoCallbacks = [];

    for (var i = 0; i < callbacks.length; i++) {
        callbacks[i](deviceInfo);
    }
}

function waitForDeviceInfo(callback) {
    if (deviceInfoReady) {
        callback(deviceInfo);
        return;
    }

    deviceInfoCallbacks.push(callback);
}

function completeDeviceInfo(info) {
    deviceInfo = info && typeof info === 'object' ? info : {};

    // A real callback may arrive after the fallback fired. Keep the newer
    // information for future handoffs, but only flush the waiters once.
    if (deviceInfoReady) {
        frameHandoff.updateDeviceInfo(deviceInfo);
        return;
    }

    deviceInfoReady = true;
    if (deviceInfoTimeout !== null) {
        clearTimeout(deviceInfoTimeout);
        deviceInfoTimeout = null;
    }
    flushDeviceInfoCallbacks();
}

deviceInfoTimeout = setTimeout(function () {
    deviceInfoTimeout = null;
    if (window.console && console.warn) {
        console.warn('webOS deviceInfo timed out; continuing with conservative capabilities.');
    }
    completeDeviceInfo({});
}, DEVICE_INFO_WAIT_TIMEOUT_MS);

try {
    webOS.deviceInfo(completeDeviceInfo);
} catch (error) {
    if (window.console && console.warn) {
        console.warn('webOS deviceInfo failed; continuing with conservative capabilities.', error);
    }
    completeDeviceInfo({});
}

function isVisible(element) {
    return element.offsetWidth > 0 && element.offsetHeight > 0;
}

function findIndex(array, currentNode) {
    // Identity, not isEqualNode: activeElement is itself a member of the
    // candidate list, and structural equality would match whichever equivalent
    // element came first -- two cards for servers with the same name and
    // address are structurally identical.
    for (var i = 0; i < array.length; i++) {
        if (array[i] === currentNode) {
            return i;
        }
    }
    return -1;
}

var FOCUSABLE_SELECTOR = 'input, button, a, area, object, select, textarea, [contenteditable]';

// Hidden elements must not occupy a slot in the ordering. The Abort button sits
// inside the hidden busy overlay but last in document order, so an unfiltered
// list clamped "one past the last card" onto it -- and focus() on a
// display:none element silently does nothing, which read as a dead key.
function getFocusCandidates() {
    var all = document.querySelectorAll(FOCUSABLE_SELECTOR);
    var visible = [];
    for (var i = 0; i < all.length; i++) {
        if (isVisible(all[i])) {
            visible.push(all[i]);
        }
    }
    return visible;
}

function navigate(amount) {
    debugLog("Navigating " + amount.toString() + "...")
    var element = document.activeElement;
    if (element === null) {
        navigationInit();
    } else if (!isVisible(element) || element.tagName == 'BODY') {
        navigationInit();
    } else {
        var allElements = getFocusCandidates();

        //Find the current tab index.
        var currentIndex = findIndex(allElements, element);
        if (currentIndex < 0) {
            navigationInit();
            return;
        }

        //focus the following element, clamped to the list bounds so the
        //first/last element does not dead-end focus
        var nextIndex = currentIndex + amount;
        if (nextIndex < 0) {
            nextIndex = 0;
        } else if (nextIndex > allElements.length - 1) {
            nextIndex = allElements.length - 1;
        }
        if (allElements[nextIndex])
            allElements[nextIndex].focus();
    }
}


function upArrowPressed() {
    navigate(-1);
}

function downArrowPressed() {
    navigate(1);
}
function getFocusCandidateBox(element) {
    if (!element || typeof element.getBoundingClientRect !== 'function') {
        return null;
    }

    var rect = element.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) {
        return null;
    }

    return {
        centerX: rect.left + rect.width / 2,
        top: rect.top,
        bottom: rect.top + rect.height
    };
}

// The server cards wrap in a flex row, so neighbours on the same line are only
// reachable left/right. Pick the nearest visible candidate on that side whose
// vertical extent still overlaps the current one, so focus stays on its row.
function navigateHorizontally(direction) {
    var element = document.activeElement;
    if (!element || element.tagName == 'BODY' || !isVisible(element)) {
        navigationInit();
        return;
    }

    var origin = getFocusCandidateBox(element);
    if (!origin) {
        // No layout information available; fall back to document order.
        navigate(direction);
        return;
    }

    var candidates = getFocusCandidates();
    var best = null;
    var bestDistance = -1;

    for (var i = 0; i < candidates.length; i++) {
        var candidate = candidates[i];
        if (candidate === element) {
            continue;
        }

        var box = getFocusCandidateBox(candidate);
        if (!box) {
            continue;
        }

        var offset = box.centerX - origin.centerX;
        if (direction > 0 ? offset <= 0 : offset >= 0) {
            continue;
        }

        if (box.bottom <= origin.top || box.top >= origin.bottom) {
            continue;
        }

        var distance = offset < 0 ? -offset : offset;
        if (bestDistance < 0 || distance < bestDistance) {
            bestDistance = distance;
            best = candidate;
        }
    }

    if (best) {
        best.focus();
    }
}

function leftArrowPressed() {
    navigateHorizontally(-1);
}

function rightArrowPressed() {
    navigateHorizontally(1);
}

function backPressed() {
    webOS.platformBack();
}

document.onkeydown = function (evt) {
    evt = evt || window.event;
    switch (evt.keyCode) {
        case 37:
            leftArrowPressed();
            break;
        case 39:
            rightArrowPressed();
            break;
        case 38:
            upArrowPressed();
            break;
        case 40:
            downArrowPressed();
            break;
        case 461: // Back
            backPressed();
            break;
    }
};

function handleCheckbox(elem, evt) {
    debugLog(elem);
    if (evt === true) {
        return true; // webos should be capable of toggling the checkbox by itself
    } else {
        evt = evt || window.event; //keydown event
        if (evt.keyCode == 13 || evt.keyCode == 32) { //OK button or Space
            elem.checked = !elem.checked;
        }
    }
    return false;
}

// Similar to jellyfin-web
function generateDeviceId() {
    return btoa([navigator.userAgent, new Date().getTime()].join('|')).replace(/=/g, '1');
}

function getDeviceId() {
    // Use variable '_deviceId2' to mimic jellyfin-web

    var deviceId = storage.get('_deviceId2');

    if (!deviceId) {
        deviceId = generateDeviceId();
        storage.set('_deviceId2', deviceId);
    }

    return deviceId;
}

function navigationInit() {
    if (isVisible(document.querySelector('#connect'))) {
        document.querySelector('#connect').focus()
    } else if (isVisible(document.querySelector('#abort'))) {
        document.querySelector('#abort').focus()
    }
}

function getEffectiveFeatureOverrides() {
    return storage.get(featureOverrideStorageKey) || {};
}

// Only persist the known feature-override flags posted by the content frame,
// coerced to booleans, so a compromised page cannot inject arbitrary state.
function sanitizeFeatureOverrides(data) {
    var allowed = [
        'preferHdrHlsEnabled',
        'playbackDiagnosticsEnabled',
        'disableAssRenderAhead',
        'assTimeSyncFixEnabled',
        'pgsForceMainThread',
        'pgsPatchObjectReuse',
        'lpcmAudioCopyEnabled'
    ];
    var result = {};
    if (data && typeof data === 'object') {
        for (var i = 0; i < allowed.length; i++) {
            var key = allowed[i];
            if (Object.prototype.hasOwnProperty.call(data, key)) {
                result[key] = !!data[key];
            }
        }
    }
    return result;
}

function Init() {
    appInfo.deviceId = getDeviceId();

    webOS.fetchAppInfo(function (info) {
        if (info) {
            appInfo.appVersion = info.version;
        } else {
            console.error('Error occurs while getting appinfo.json.');
        }
    });

    navigationInit();

    var saved = serverList.getSaved();
    var first = saved[Object.keys(saved)[0]];
    if (first) {
        document.querySelector('#baseurl').value = first.baseurl;
        document.querySelector('#auto_connect').checked = first.auto_connect;
        if (window.performance && window.performance.navigation.type == window.performance.navigation.TYPE_BACK_FORWARD) {
            debugLog('Got here using the browser "Back" or "Forward" button, inhibiting auto connect.');
        } else if (first.auto_connect) {
            debugLog('Auto connecting...');
            handleServerSelect();
        }
    }
    serverList.refresh(saved);
}

// Just ensure that the string has no spaces, and begins with either http:// or https:// (case insensitively), and isn't empty after the ://
function validURL(str) {
    var pattern = /^https?:\/\/\S+$/i;
    return !!pattern.test(str);
}

function normalizeUrl(url) {
    url = url.trimStart();
    if (url.indexOf("http://") != 0 && url.indexOf("https://") != 0) {
        // assume http
        url = "http://" + url;
    }
    // normalize multiple slashes as this trips WebOS in some cases
    var parts = url.split("://");
    for (var i = 1; i < parts.length; i++) {
        var part = parts[i];
        while (true) {
            var newpart = part.replace("//", "/");
            if (newpart.length == part.length) break;
            part = newpart;
        }
        parts[i] = part;
    }
    return parts.join("://");
}

function handleServerSelect() {
    connection.start(document.querySelector('#baseurl').value, document.querySelector('#auto_connect').checked);
}

function abort() {
    connection.abort();
}

function displayError(error) {
    var errorElem = document.querySelector('#error')
    errorElem.style.display = '';
    errorElem.textContent = error;
}
function hideError() {
    var errorElem = document.querySelector('#error')
    errorElem.style.display = 'none';
    errorElem.textContent = '\u00A0';
}

function displayConnecting() {
    document.querySelector('#serverInfoForm').style.display = 'none';
    document.querySelector('#busy').style.display = '';
    navigationInit();
}
function hideConnecting() {
    document.querySelector('#serverInfoForm').style.display = '';
    document.querySelector('#busy').style.display = 'none';
    navigationInit();
}

serverList.startDiscovery();
