/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 *
*/

window.WebOSShell = window.WebOSShell || {};
window.WebOSShell.createHandoff = function (options) {
    function serializeInjectJson(value) {
        // JSON.stringify does not escape U+2028/U+2029, which pre-ES2019
        // Chromium (webOS 4.x/5.x) rejects inside string literals. Escape them
        // so injected `window.X = {...};` scripts parse on every platform.
        // JSON.stringify(undefined) returns the undefined value rather than a
        // string, so mirror the old string-concatenation behavior and emit
        // `undefined` instead of throwing.
        if (value === undefined) {
            return 'undefined';
        }
        return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    }

    function loadUrl(url, success, failure) {
        var xhr = new XMLHttpRequest();

        xhr.open('GET', url);

        xhr.onload = function () {
            if ((xhr.status >= 200 && xhr.status < 300) || xhr.status === 0) {
                success(xhr.responseText);
            } else {
                failure("Failed to load '" + url + "' (HTTP " + xhr.status + ")");
            }
        };

        xhr.onerror = function () {
            failure("Failed to load '" + url + "'");
        };

        xhr.send();
    }

    var injectBundleCache = null;
    var activeHandoffCleanup = null;
    // Published by handoff() once a document has passed the origin gate and been
    // injected; cleared by that handoff's cleanup. Read by updateFrameDeviceInfo.
    var activeHandoffDeviceInfoUpdater = null;
    var activeHandoffMessageOrigin = '';
    var activeHandoffMessageToken = '';
    var handoffMessageTokenSequence = 0;
    var HANDOFF_INJECTION_TIMEOUT_MS = 45000;

    function updateFrameDeviceInfo(info) {
        // A deviceInfo callback that lands after the 5s fallback already injected
        // an empty window.DeviceInfo into the frame: re-inject the real one so the
        // session does not run with degraded capability data. The injected runtime
        // reads window.DeviceInfo at use time via getLiveDeviceInfo() in webOS.js —
        // it never keeps a value bound when the bundle ran, so this reassignment
        // is picked up.
        //
        // Route it through the updater the active handoff publishes instead of
        // resolving the frame's current document here. The TV's capability
        // fingerprint (model, firmware, panel, HDR/DV/Atmos support) must only
        // reach a document the handoff origin gate already accepted; a frame
        // parked on a redirected origin that is still being validated — or one
        // that failed and is waiting out the 45s injection timeout — must not be
        // handed it.
        if (!activeHandoffDeviceInfoUpdater) {
            return;
        }

        try {
            activeHandoffDeviceInfoUpdater(info);
        } catch (error) {
            // Ignore cross-origin or detached document errors.
        }
    }

    function getTextToInject(success, failure) {
        if (injectBundleCache) {
            // Local app assets never change at runtime; reuse the first load
            // instead of re-fetching injected JS/CSS on every (re)connect.
            success(injectBundleCache);
            return;
        }

        var bundle = {};

        var urls = [];
        for (var scriptIndex = 0; scriptIndex < options.scripts.length; scriptIndex++) {
            urls.push({
                url: options.scripts[scriptIndex],
                type: 'js'
            });
        }
        for (var styleIndex = 0; styleIndex < options.styles.length; styleIndex++) {
            urls.push({
                url: options.styles[styleIndex],
                type: 'css'
            });
        }

        // Fetch all files in parallel, then assemble each bundle in manifest order.
        var parts = new Array(urls.length);
        var remaining = urls.length;
        var failed = false;

        var finish = function () {
            for (var partIndex = 0; partIndex < urls.length; partIndex++) {
                var part = urls[partIndex];
                var separator = part.type === 'js' ? '\n;\n' : '\n';
                bundle[part.type] = (bundle[part.type] || '') + parts[partIndex] + separator;
            }
            injectBundleCache = bundle;
            success(bundle);
        };

        if (!remaining) {
            finish();
            return;
        }

        var onPartFailed = function (error) {
            if (failed) {
                return;
            }
            // One failure fails the bundle; the rest are in flight and their
            // callbacks are ignored from here.
            failed = true;
            failure(error);
        };

        var onPartLoaded = function (index, data) {
            if (failed) {
                return;
            }
            parts[index] = data;
            remaining--;
            if (remaining === 0) {
                finish();
            }
        };

        for (var loadIndex = 0; loadIndex < urls.length; loadIndex++) {
            (function (index) {
                loadUrl(urls[index].url, function (data) {
                    onPartLoaded(index, data);
                }, onPartFailed);
            })(loadIndex);
        }
    }

    function injectScriptText(document, text) {
        var script = document.createElement('script');
        script.type = 'text/javascript';
        script.text = text;
        (document.head || document.documentElement).appendChild(script);
    }

    function injectStyleText(document, text) {
        var style = document.createElement('style');
        style.textContent = text;
        (document.body || document.head || document.documentElement).appendChild(style);
    }

    function parseHandoffUrl(value) {
        var anchor = document.createElement('a');
        anchor.href = value;
        return {
            protocol: anchor.protocol,
            host: anchor.host
        };
    }

    function getHandoffUrlOrigin(value) {
        var parsed = parseHandoffUrl(value);
        if (!parsed.protocol || !parsed.host) {
            return '';
        }

        // MessageEvent.origin follows WHATWG origin serialization, which omits
        // default ports ('https://host:443' -> 'https://host'), while anchor.host
        // preserves an explicit ':443'/':80'. Normalize here so the origin stored
        // at setActiveHandoffMessageAuthorization matches the frame's event.origin
        // even when the saved server URL spells out the default port.
        var host = parsed.host;
        if (parsed.protocol === 'https:' && host.slice(-4) === ':443') {
            host = host.slice(0, -4);
        } else if (parsed.protocol === 'http:' && host.slice(-3) === ':80') {
            host = host.slice(0, -3);
        }

        return parsed.protocol + '//' + host;
    }

    function createHandoffMessageToken() {
        handoffMessageTokenSequence++;

        var cryptoObject = window.crypto;
        if (cryptoObject && cryptoObject.getRandomValues) {
            try {
                var values = new Uint32Array(4);
                cryptoObject.getRandomValues(values);
                return 'webos-' + handoffMessageTokenSequence + '-'
                    + values[0].toString(16) + '-'
                    + values[1].toString(16) + '-'
                    + values[2].toString(16) + '-'
                    + values[3].toString(16);
            } catch (error) {
                options.debugLog('Unable to generate bridge token with crypto:', error);
            }
        }

        return 'webos-' + handoffMessageTokenSequence + '-'
            + new Date().getTime().toString(36) + '-'
            + Math.floor(Math.random() * 0x100000000).toString(16) + '-'
            + Math.floor(Math.random() * 0x100000000).toString(16);
    }

    function setActiveHandoffMessageAuthorization(origin, token) {
        activeHandoffMessageOrigin = origin && token ? origin : '';
        activeHandoffMessageToken = origin && token ? token : '';
    }

    function clearActiveHandoffMessageAuthorization() {
        activeHandoffMessageOrigin = '';
        activeHandoffMessageToken = '';
    }

    function isMessageFromActiveHandoff(event, contentFrame) {
        var message = event && event.data;
        return !!contentFrame
            && !!activeHandoffMessageOrigin
            && !!activeHandoffMessageToken
            && event.source === contentFrame.contentWindow
            && event.origin === activeHandoffMessageOrigin
            && message && typeof message === 'object'
            && message.webOSBridgeToken === activeHandoffMessageToken;
    }

    function getHandoffDocumentHref(contentDocument) {
        var href = '';
        try {
            href = contentDocument && contentDocument.location ? contentDocument.location.href : '';
        } catch (error) {
            return '';
        }
        return href;
    }

    function shouldValidateRedirectedHandoffDocument(contentDocument, targetUrl) {
        var currentOrigin = getHandoffDocumentOrigin(contentDocument);
        var current = parseHandoffUrl(currentOrigin);
        var target = parseHandoffUrl(targetUrl);
        return !!currentOrigin
            && currentOrigin !== getHandoffUrlOrigin(targetUrl)
            && !(target.protocol === 'https:' && current.protocol === 'http:');
    }

    function getHandoffDocumentOrigin(contentDocument) {
        var href = getHandoffDocumentHref(contentDocument);
        if (!href || href === 'about:blank' || href.indexOf('about:') === 0) {
            return '';
        }
        return getHandoffUrlOrigin(href);
    }

    function isRemoteHandoffDocument(contentDocument) {
        var href = getHandoffDocumentHref(contentDocument);

        if (!href || href === 'about:blank' || href.indexOf('about:') === 0) {
            return false;
        }

        var current = parseHandoffUrl(href);
        return current.protocol === 'http:' || current.protocol === 'https:';
    }

    function handoff(url, bundle, expectedServerId) {
        options.debugLog("Handoff called with: ", url);

        if (activeHandoffCleanup) {
            activeHandoffCleanup();
        }

        options.hidePicker();

        var contentFrame = document.querySelector('#contentFrame');

        var timer;
        var injectedDocument = null;
        var domContentLoadedDocument = null;
        var handoffCleanedUp = false;
        var acceptedHandoffOrigin = '';
        var injectionFailureTimer = null;
        var validatedRedirectOrigins = {};
        var validatingRedirectOrigins = {};
        var redirectValidationRequests = [];
        var frameNavigationStarted = false;
        var unloadWindow = null;

        function clearLoadPollTimer() {
            if (timer) {
                clearInterval(timer);
                timer = null;
            }
        }

        function clearInjectionFailureTimer() {
            if (injectionFailureTimer) {
                clearTimeout(injectionFailureTimer);
                injectionFailureTimer = null;
            }
        }

        function scheduleInjectionFailureTimer(message) {
            if (injectionFailureTimer) {
                return;
            }

            injectionFailureTimer = setTimeout(function () {
                failHandoff(message);
            }, HANDOFF_INJECTION_TIMEOUT_MS);
        }

        function abortRedirectValidationRequests() {
            for (var i = 0; i < redirectValidationRequests.length; i++) {
                var request = redirectValidationRequests[i];
                if (request && request.abort) {
                    try {
                        request.abort();
                    } catch (error) {
                        options.debugLog('Failed to abort handoff redirect validation:', error);
                    }
                }
            }
            redirectValidationRequests = [];
        }

        function getContentDocument() {
            try {
                return contentFrame.contentDocument;
            } catch (error) {
                return null;
            }
        }

        function getContentWindow() {
            try {
                return contentFrame.contentWindow;
            } catch (error) {
                return null;
            }
        }

        function removeUnloadListener() {
            if (unloadWindow) {
                unloadWindow.removeEventListener('unload', onUnload);
                unloadWindow = null;
            }
        }

        function addUnloadListener() {
            var nextWindow = getContentWindow();
            if (!nextWindow || nextWindow === unloadWindow) {
                return;
            }

            removeUnloadListener();
            unloadWindow = nextWindow;
            unloadWindow.addEventListener('unload', onUnload);
        }

        function ensureLoadPollTimer() {
            if (timer) {
                return;
            }

            timer = setInterval(function () {
                var contentDocument = getContentDocument();
                if (!contentDocument) {
                    return;
                }

                switch (contentDocument.readyState) {
                    case 'loading':
                        if (domContentLoadedDocument !== contentDocument) {
                            if (domContentLoadedDocument) {
                                domContentLoadedDocument.removeEventListener('DOMContentLoaded', onDomContentLoaded);
                            }
                            domContentLoadedDocument = contentDocument;
                            contentDocument.addEventListener('DOMContentLoaded', onDomContentLoaded);
                        }
                        break;

                    // In the case of "loading" is not caught
                    case 'interactive':
                    case 'complete':
                        onLoad(false);
                        break;
                }
            }, 50);
        }

        function onDomContentLoaded() {
            onLoad(false);
        }

        function onFrameLoad() {
            if (!frameNavigationStarted) {
                return;
            }
            onLoad(true);
        }

        function validateRedirectedHandoffOrigin(origin) {
            if (!origin || validatedRedirectOrigins[origin] || validatingRedirectOrigins[origin]) {
                return;
            }

            validatingRedirectOrigins[origin] = true;
            var request = new XMLHttpRequest();
            var validationUrl = options.normalizeUrl(origin + "/System/Info/Public");

            request.open('GET', validationUrl);
            request.timeout = 5000;
            request.onreadystatechange = function () {
                if (request.readyState !== XMLHttpRequest.DONE) {
                    return;
                }

                validatingRedirectOrigins[origin] = false;
                if (request.status !== 200 || !request.responseURL || getHandoffUrlOrigin(request.responseURL) !== origin) {
                    return;
                }

                var data = null;
                try {
                    data = JSON.parse(request.responseText);
                } catch (error) {
                    data = null;
                }

                if (data && data.ProductName == "Jellyfin Server"
                    && (!expectedServerId || data.Id === expectedServerId)) {
                    validatedRedirectOrigins[origin] = true;
                    if (!handoffCleanedUp && getHandoffDocumentOrigin(getContentDocument()) === origin) {
                        onLoad(true);
                    }
                }
            };
            request.onerror = function () {
                validatingRedirectOrigins[origin] = false;
            };
            request.ontimeout = function () {
                validatingRedirectOrigins[origin] = false;
            };
            request.onabort = function () {
                validatingRedirectOrigins[origin] = false;
            };
            request.send();
            redirectValidationRequests.push(request);
        }

        function onLoad(allowRedirectedDocument) {
            if (handoffCleanedUp) {
                return;
            }
            if (!frameNavigationStarted) {
                return;
            }

            var contentDocument = getContentDocument();
            if (!contentDocument || contentDocument === injectedDocument) {
                return;
            }

            // Redirects and about:blank transitions can briefly expose intermediate
            // documents. Polling injects only into the selected origin. Other
            // origins must first validate as the same Jellyfin server via
            // /System/Info/Public before receiving the privileged webOS bundle.
            var currentOrigin = getHandoffDocumentOrigin(contentDocument);
            var targetOrigin = getHandoffUrlOrigin(url);
            var isTargetOrigin = currentOrigin && currentOrigin === targetOrigin;
            var isAcceptedOrigin = acceptedHandoffOrigin && currentOrigin === acceptedHandoffOrigin;
            var isInitialRedirectedOrigin = !acceptedHandoffOrigin
                && allowRedirectedDocument
                && isRemoteHandoffDocument(contentDocument)
                && !!validatedRedirectOrigins[currentOrigin];

            if (!isTargetOrigin && !isAcceptedOrigin && !isInitialRedirectedOrigin) {
                if (!acceptedHandoffOrigin
                    && allowRedirectedDocument
                    && isRemoteHandoffDocument(contentDocument)
                    && shouldValidateRedirectedHandoffDocument(contentDocument, url)) {
                    validateRedirectedHandoffOrigin(currentOrigin);
                }
                scheduleInjectionFailureTimer("Failed to load Jellyfin Web in the webOS frame. The server may have redirected to an unsupported origin.");
                ensureLoadPollTimer();
                return;
            }

            clearLoadPollTimer();
            clearInjectionFailureTimer();
            if (domContentLoadedDocument) {
                domContentLoadedDocument.removeEventListener('DOMContentLoaded', onDomContentLoaded);
                domContentLoadedDocument = null;
            }
            contentDocument.removeEventListener('DOMContentLoaded', onDomContentLoaded);
            injectedDocument = contentDocument;
            if (!acceptedHandoffOrigin) {
                acceptedHandoffOrigin = currentOrigin;
            }
            var documentMessageToken = createHandoffMessageToken();
            injectScriptText(contentDocument, 'window.WebOSBridgeToken = ' + serializeInjectJson(documentMessageToken) + ';');
            setActiveHandoffMessageAuthorization(currentOrigin, documentMessageToken);
            addUnloadListener();

            injectScriptText(contentDocument, 'window.AppInfo = ' + serializeInjectJson(options.appInfo) + ';');
            injectScriptText(contentDocument, 'window.DeviceInfo = ' + serializeInjectJson(options.getDeviceInfo()) + ';');
            injectScriptText(contentDocument, 'window.WebOSFeatureOverrides = ' + serializeInjectJson(options.getFeatureOverrides()) + ';');

            // Only an accepted document may receive a late deviceInfo answer.
            // injectedDocument is read live, so a same-origin reload updates the
            // newest accepted document while a document the frame moved on to
            // without passing the origin gate is skipped.
            activeHandoffDeviceInfoUpdater = function (info) {
                if (handoffCleanedUp
                    || !injectedDocument
                    || getContentDocument() !== injectedDocument
                    || !injectedDocument.head) {
                    return;
                }
                injectScriptText(injectedDocument, 'window.DeviceInfo = ' + serializeInjectJson(info) + ';');
            };

            if (bundle.js) {
                injectScriptText(contentDocument, bundle.js);
            }

            if (bundle.css) {
                injectStyleText(contentDocument, bundle.css);
            }
        }

        function onUnload() {
            if (activeHandoffCleanup === cleanupHandoff) {
                clearActiveHandoffMessageAuthorization();
            }
            removeUnloadListener();
            clearLoadPollTimer();
            ensureLoadPollTimer();
            scheduleInjectionFailureTimer("Failed to reload Jellyfin Web in the webOS frame.");
        }

        function cleanupHandoff() {
            handoffCleanedUp = true;
            clearLoadPollTimer();
            clearInjectionFailureTimer();
            abortRedirectValidationRequests();
            if (domContentLoadedDocument) {
                domContentLoadedDocument.removeEventListener('DOMContentLoaded', onDomContentLoaded);
                domContentLoadedDocument = null;
            }
            removeUnloadListener();
            contentFrame.removeEventListener('load', onFrameLoad);
            if (activeHandoffCleanup === cleanupHandoff) {
                clearActiveHandoffMessageAuthorization();
                activeHandoffDeviceInfoUpdater = null;
                activeHandoffCleanup = null;
            }
        }

        function failHandoff(message) {
            cleanupHandoff();
            contentFrame.style.display = 'none';
            contentFrame.src = '';
            options.showPicker(message);
        }

        activeHandoffCleanup = cleanupHandoff;

        // In the case of "loading" and "interactive" are not caught
        contentFrame.addEventListener('load', onFrameLoad);

        options.waitForDeviceInfo(function () {
            if (handoffCleanedUp) {
                return;
            }
            frameNavigationStarted = true;
            // Arm the injection failure timer from navigation start so the 45s
            // budget is not shortened by the device-info wait above.
            scheduleInjectionFailureTimer("Failed to load Jellyfin Web in the webOS frame. The server did not finish loading in time.");
            addUnloadListener();
            contentFrame.style.display = '';
            contentFrame.src = url;
            contentFrame.focus();
        });

        return cleanupHandoff;
    }

    window.addEventListener('message', function (event) {
        var contentFrame = document.querySelector('#contentFrame');
        if (!isMessageFromActiveHandoff(event, contentFrame)) {
            return;
        }

        var msg = event.data;
        if (!msg || typeof msg.type !== 'string') {
            return;
        }

        switch (msg.type) {
            case 'WebOS.featureOverrides':
                options.setFeatureOverrides(msg.data);
                break;
            case 'selectServer':
                if (activeHandoffCleanup) {
                    activeHandoffCleanup();
                }
                options.showPicker();
                contentFrame.style.display = 'none';
                contentFrame.src = '';
                break;
            case 'AppHost.exit':
                webOS.platformBack();
                break;
            case 'openUrl':
                // AppHost advertises 'targetblank' and 'externallinkdisplay', so
                // jellyfin-web does route external links here. Without a handler the
                // message was dropped and the link silently did nothing.
                openExternalUrl(msg.data && msg.data.url);
                break;
            case 'downloadFile':
                // 'filedownload' is deliberately absent from AppHost.supports, so
                // jellyfin-web should never offer a download on this client. Warn
                // rather than dropping it, to catch the day that stops being true.
                console.warn('Ignoring downloadFile request; downloads are unsupported on webOS.');
                break;
            default:
                options.debugLog('Unhandled bridge message type:', msg.type);
                break;
        }
    });

    // Hand an external link to the TV browser. The URL comes from the server page,
    // so only http(s) is accepted -- anything else could target a luna:// service
    // or another app.
    function openExternalUrl(url) {
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
            console.warn('Refusing to open a non-http(s) external URL.');
            return;
        }

        try {
            webOS.service.request('luna://com.webos.applicationManager', {
                method: 'launch',
                parameters: {
                    id: 'com.webos.app.browser',
                    params: { target: url }
                },
                onFailure: function (error) {
                    console.warn('Failed to open external URL:', error);
                }
            });
        } catch (error) {
            console.warn('Failed to open external URL:', error);
        }
    }

    return {
        loadBundle: getTextToInject,
        start: handoff,
        updateDeviceInfo: updateFrameDeviceInfo
    };
};
