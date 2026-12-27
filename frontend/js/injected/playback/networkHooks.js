/* global window */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime;
    var patches = Runtime.get('playback.playbackInfoPatches');
    var subtitleFetch = Runtime.get('diagnostics.subtitleFetch');
    var callbacks;
    var originalFetch;

    // Match the path only. Query values and hash routes can also end in /sessions.
    function isPlaybackSessionsUrl(url) {
        return /\/sessions\/?$/i.test(patches.getUrlPathname(url));
    }

    function patchBurnedInSubtitleDelivery(payload, source, request) {
        // Only servers that advertise burn-in in TranscodingUrl can do it.
        // Using the client preference alone could suppress the only subtitles.
        var burnInFromResponse = patches.hasAlwaysBurnInSubtitleTranscodingUrl(payload);
        if (!burnInFromResponse) {
            request.burn = 'off';
            return false;
        }

        var changed = patches.patchBurnedInSubtitleDelivery(payload, {
            source: source,
            debugLog: callbacks.debugLog
        });
        request.burn = (changed ? 'on/fixed:' : 'on/skip:') + source;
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
            callbacks.debugLog('Failed to rebuild patched PlaybackInfo response:', error);
            return response;
        }
    }

    // Preserve the status-zero fallback for opaque responses.
    function isSuccessfulResponseStatus(response) {
        var status = response && typeof response.status === 'number' ? response.status : 0;
        return !status || (status >= 200 && status < 300);
    }

    function inspectPlaybackInfoFetchResult(fetchResult, context) {
        if (!fetchResult || typeof fetchResult.then !== 'function') {
            return fetchResult;
        }

        return fetchResult.then(function (response) {
            // ProblemDetails is also JSON. Never let an error stand in for a
            // playback response and start a Sessions probe.
            if (!response || typeof response.clone !== 'function' || !isSuccessfulResponseStatus(response)) {
                return response;
            }

            var body;
            try {
                body = response.clone().json();
            } catch (error) {
                callbacks.debugLog('Failed to read PlaybackInfo response:', error);
                return response;
            }

            return body.then(function (payload) {
                // A local inspection error must not reject the player's request.
                try {
                    callbacks.inspectPlayback(payload, context, 'playbackinfo-fetch');
                    return patchBurnedInSubtitleDelivery(payload, 'fetch', context)
                        ? rebuildPlaybackInfoResponse(response, payload)
                        : response;
                } catch (error) {
                    callbacks.debugLog('Failed to inspect fetch PlaybackInfo response:', error);
                    return response;
                }
            }, function () {
                // Ignore payload parse errors.
                return response;
            });
        });
    }

    function inspectPlaybackSessionsFetchResult(fetchResult, probe, reason) {
        if (!fetchResult || typeof fetchResult.then !== 'function') {
            return fetchResult;
        }

        // Skip the dashboard's large periodic Sessions responses outside playback.
        var read = callbacks.beginSessionRead();
        if (!read) {
            return fetchResult;
        }

        return fetchResult.then(function (response) {
            try {
                if (callbacks.isCurrentSessionRead(read) && response
                    && typeof response.clone === 'function' && isSuccessfulResponseStatus(response)) {
                    response.clone().json().then(function (payload) {
                        try {
                            callbacks.applySessions(payload, probe, reason, read);
                        } catch (error) {
                            callbacks.debugLog('Failed to apply Sessions payload:', error);
                        }
                    }, function () {
                        // Ignore payload parse errors.
                    });
                }
            } catch (error) {
                callbacks.debugLog('Failed to inspect Sessions response:', error);
            }
            return response;
        });
    }

    function fetchSessions(probe) {
        if (!originalFetch || !probe.url) {
            return;
        }
        var inspected = inspectPlaybackSessionsFetchResult(
            originalFetch.call(window, probe.url, probe.fetchInit),
            probe,
            'sessions-probe'
        );
        if (inspected && typeof inspected.then === 'function') {
            inspected.then(null, function (error) {
                callbacks.debugLog('Playback Sessions probe failed:', error);
            });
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

    // A Sessions probe inherits authentication and fetch policy, never the
    // PlaybackInfo body or its request-specific AbortSignal.
    var sessionInitKeys = ['headers', 'mode', 'credentials', 'cache', 'redirect', 'referrer', 'referrerPolicy', 'integrity'];
    var requestInitKeys = sessionInitKeys.concat(['method', 'keepalive', 'signal']);

    function buildFetchInitFromRequest(request, init) {
        var nextInit = Runtime.cloneShallowObject(init);
        if (isFetchRequest(request)) {
            for (var i = 0; i < requestInitKeys.length; i++) {
                var key = requestInitKeys[i];
                if (typeof nextInit[key] === 'undefined' && typeof request[key] !== 'undefined') {
                    nextInit[key] = request[key];
                }
            }
        }
        return nextInit;
    }

    function createPlaybackSessionFetchInit(input, init) {
        var inherited = buildFetchInitFromRequest(input, init);
        var result = { method: 'GET' };
        for (var i = 0; i < sessionInitKeys.length; i++) {
            var key = sessionInitKeys[i];
            if (typeof inherited[key] !== 'undefined') {
                result[key] = inherited[key];
            }
        }
        return result;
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
            nextInit.body = callbacks.patchBody(bodyText, targetBitrate, 'fetch-request');
            return new window.Request(url, nextInit);
        }, function () {
            return null;
        });
    }

    function getFetchRequestUrl(input) {
        try {
            if (typeof input === 'string') {
                return input;
            }
            if (input && typeof input.url === 'string') {
                return input.url;
            }
            if (input && typeof input.href === 'string') {
                return input.href;
            }
        } catch (error) {
            // Leave unrecognised input to the native fetch.
        }
        return '';
    }

    function rewriteFetchInput(input, url, nextUrl) {
        if (nextUrl === url) {
            return input;
        }
        if (isFetchRequest(input)) {
            try {
                return new window.Request(nextUrl, input);
            } catch (error) {
                return nextUrl;
            }
        }
        return nextUrl;
    }

    function handlePlaybackInfoFetch(fetchThis, input, init, hasInitArgument, url) {
        var prepared = callbacks.prepareUrl(url, 'fetch');
        var context = callbacks.beginPlayback(prepared.url);
        context.sessionFetchInit = createPlaybackSessionFetchInit(input, init);

        if (initHasBody(init)) {
            init = Runtime.cloneShallowObject(init);
            init.body = callbacks.patchBody(init.body, prepared.targetBitrate, 'fetch');
        }

        // A Request with its own body must be cloned and read asynchronously.
        // Both paths use the context captured before reading the body.
        function dispatch(patchedRequest) {
            var args;
            if (patchedRequest) {
                args = [patchedRequest];
            } else {
                args = [rewriteFetchInput(input, url, prepared.url)];
                if (hasInitArgument) {
                    args.push(init);
                }
            }
            return inspectPlaybackInfoFetchResult(originalFetch.apply(fetchThis, args), context);
        }

        var pending = createFetchRequestFromPatchedBody(input, init, prepared.url, prepared.targetBitrate);
        return pending ? pending.then(dispatch) : dispatch(null);
    }

    function installFetch() {
        // Internal probes use the original transport to avoid double inspection.
        originalFetch = window.fetch;
        window.fetch = function (input, init) {
            var url = getFetchRequestUrl(input);
            if (isPlaybackSessionsUrl(url)) {
                return inspectPlaybackSessionsFetchResult(originalFetch.apply(this, arguments), null, 'sessions-existing-fetch');
            }
            if (subtitleFetch.matches(url)) {
                var subtitle = subtitleFetch.begin(url);
                return subtitleFetch.inspectFetch(originalFetch.apply(this, arguments), subtitle);
            }
            if (patches.isPlaybackInfoUrl(url)) {
                return handlePlaybackInfoFetch(this, input, init, arguments.length > 1, url);
            }
            return originalFetch.apply(this, arguments);
        };
    }

    function readXhrPayload(xhr) {
        try {
            var type = xhr.responseType || '';
            if (type === 'json') {
                var payload = xhr.response;
                return payload && typeof payload === 'object' ? { payload: payload, live: true } : null;
            }
            if (type !== '' && type !== 'text') {
                return null;
            }
            var text = xhr.responseText;
            return text ? { payload: JSON.parse(text), live: false } : null;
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

        Object.defineProperty(xhr, 'response', descriptor);
        xhr.__webOsPlaybackInfoShadowedResponse = true;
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
            callbacks.debugLog('Failed to clear patched XHR PlaybackInfo response:', error);
        }
    }

    function handlePlaybackInfoXhrReadyStateChange(xhr) {
        var context = xhr.__webOsPlaybackInfoContext;
        if (!context || xhr.readyState !== 4 || xhr.__webOsPlaybackInfoInspected || !isSuccessfulResponseStatus(xhr)) {
            return;
        }

        // Parse once at DONE. Diagnostics need the server's original delivery
        // method, while the player's next handler must see the corrected one.
        var read = readXhrPayload(xhr);
        if (!read) {
            return;
        }
        xhr.__webOsPlaybackInfoInspected = true;
        try {
            callbacks.inspectPlayback(read.payload, context, 'playbackinfo-xhr');
        } catch (error) {
            callbacks.debugLog('Failed to inspect XHR PlaybackInfo response:', error);
        }

        try {
            // responseType=json exposes the edited object directly.
            if (patchBurnedInSubtitleDelivery(read.payload, 'xhr', context) && !read.live) {
                shadowXhrTextResponse(xhr, JSON.stringify(read.payload));
            }
        } catch (error) {
            callbacks.debugLog('Failed to patch XHR PlaybackInfo response:', error);
        }
    }

    function inspectPlaybackSessionsXhrResponse(xhr) {
        try {
            var token = xhr.__webOsSessionRead;
            if (!token || !callbacks.isCurrentSessionRead(token) || !isSuccessfulResponseStatus(xhr)) {
                return;
            }
            var read = readXhrPayload(xhr);
            if (read) {
                callbacks.applySessions(read.payload, null, 'sessions-existing-xhr', token);
            }
        } catch (error) {
            callbacks.debugLog('Failed to inspect XHR Sessions response:', error);
        }
    }

    function installXhr(xhrProto) {
        if (xhrProto.__webOsPlaybackInfoHooked) {
            return;
        }
        xhrProto.__webOsPlaybackInfoHooked = true;
        var originalOpen = xhrProto.open;
        var originalSend = xhrProto.send;
        var originalSetRequestHeader = xhrProto.setRequestHeader;

        xhrProto.open = function () {
            var requestUrl = '';
            try {
                requestUrl = arguments.length > 1 ? (arguments[1] || '').toString() : '';
            } catch (error) {
                requestUrl = '';
            }

            var openArgs = arguments;
            clearXhrResponseShadow(this);
            this.__webOsPlaybackInfoContext = null;
            this.__webOsSessionRead = null;
            this.__webOsSubtitleRequest = null;

            if (patches.isPlaybackInfoUrl(requestUrl)) {
                var prepared = callbacks.prepareUrl(requestUrl, 'xhr');
                requestUrl = prepared.url;
                var context = callbacks.beginPlayback(requestUrl);
                context.sessionFetchInit = { method: 'GET', headers: {} };
                this.__webOsPlaybackInfoContext = context;
                this.__webOsPlaybackInfoInspected = false;
                this.__webOsPlaybackInfoMaxBitrate = prepared.targetBitrate;

                // Register on open so a player handler added before send sees
                // an already corrected response at readystatechange(DONE).
                if (!this.__webOsPlaybackInfoReadyStateHooked && this.addEventListener) {
                    this.__webOsPlaybackInfoReadyStateHooked = true;
                    this.addEventListener('readystatechange', function () {
                        handlePlaybackInfoXhrReadyStateChange(this);
                    });
                }

                openArgs = Array.prototype.slice.call(arguments);
                openArgs[1] = requestUrl;
            }

            this.__webOsIsPlaybackSessions = isPlaybackSessionsUrl(requestUrl);
            this.__webOsSubtitleUrl = subtitleFetch.matches(requestUrl) ? requestUrl : null;
            return originalOpen.apply(this, openArgs);
        };

        if (originalSetRequestHeader) {
            xhrProto.setRequestHeader = function (name, value) {
                var context = this.__webOsPlaybackInfoContext;
                if (context && name) {
                    var normalizedName = name.toString();
                    if (normalizedName) {
                        context.sessionFetchInit.headers[normalizedName] = value;
                    }
                }
                return originalSetRequestHeader.apply(this, arguments);
            };
        }

        xhrProto.send = function () {
            var sendArgs = arguments;
            if (this.__webOsPlaybackInfoContext && arguments.length) {
                sendArgs = Array.prototype.slice.call(arguments);
                sendArgs[0] = callbacks.patchBody(sendArgs[0], this.__webOsPlaybackInfoMaxBitrate, 'xhr');
            }
            if (this.__webOsSubtitleUrl) {
                subtitleFetch.sendXhr(this, this.__webOsSubtitleUrl);
            }
            if (this.__webOsIsPlaybackSessions) {
                this.__webOsSessionRead = callbacks.beginSessionRead();
                if (!this.__webOsPlaybackSessionsLoadendHooked && this.addEventListener) {
                    this.__webOsPlaybackSessionsLoadendHooked = true;
                    this.addEventListener('loadend', function () {
                        inspectPlaybackSessionsXhrResponse(this);
                    });
                }
            }

            return originalSend.apply(this, sendArgs);
        };
    }

    // Playback state stays with the caller. Each transport carries the request
    // context or Sessions read token through to its reply.
    function init(handlers) {
        if (callbacks) {
            return;
        }
        callbacks = handlers;
        if (window.fetch) {
            installFetch();
        }
        if (window.XMLHttpRequest && window.XMLHttpRequest.prototype) {
            installXhr(window.XMLHttpRequest.prototype);
        }
    }

    Runtime.define('playback.networkHooks', {
        init: init,
        fetchSessions: fetchSessions
    });
})(window);
