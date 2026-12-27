/* global window */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime;
    var urls = Runtime.get('core.urls');
    var latestSubtitleRequest = null;

    function isSubtitleDeliveryUrl(url) {
        return urls.getUrlPathname(url).toLowerCase().indexOf('/subtitles/') !== -1;
    }

    function beginSubtitleRequest(url) {
        // Only the most recently started request can update the overlay.
        // Retain neither the query string nor the response/renderer.
        var path = urls.getUrlPathname(url);
        var videos = path.toLowerCase().indexOf('/videos/');
        latestSubtitleRequest = {
            path: videos === -1 ? path : path.substring(videos),
            started: Date.now(),
            received: null,
            status: null,
            bytes: -1,
            detail: ''
        };
        return latestSubtitleRequest;
    }

    function formatSubtitleRequest() {
        var request = latestSubtitleRequest;
        if (!request) return 'none';
        var wait = Math.max(0, (request.received === null ? Date.now() : request.received) - request.started);
        var parts = [];
        if (!request.status) {
            parts.push('waiting', Math.floor(wait / 1000) + 's');
        } else {
            parts.push(request.status);
            if (request.bytes >= 0) parts.push(request.bytes + 'b');
            parts.push('wait=' + wait + 'ms');
        }
        parts.push(request.path);
        if (request.detail) parts.push('| ' + request.detail);
        return parts.join(' ');
    }

    function recordSubtitleError(request, text) {
        if (request !== latestSubtitleRequest || !text) return;
        request.detail = text.replace(/\s+/g, ' ').replace(/[?#]\S*/g, '').substring(0, 80);
    }

    function inspectSubtitleFetchResult(fetchResult, request) {
        if (!fetchResult || typeof fetchResult.then !== 'function') return fetchResult;
        return fetchResult.then(function (response) {
            if (request !== latestSubtitleRequest) return response;
            request.received = Date.now();
            request.status = response && response.status || 'err';
            try {
                if (response && response.headers && typeof response.headers.get === 'function') {
                    request.bytes = parseInt(response.headers.get('Content-Length'), 10);
                }
                if (request.status >= 400 && typeof response.clone === 'function') {
                    response.clone().text().then(function (text) {
                        recordSubtitleError(request, text);
                    }, function () { /* The error body is optional. */ });
                }
            } catch (error) { /* Response metadata is optional. */ }
            return response;
        }, function (error) {
            request.received = Date.now();
            request.status = error && error.name === 'AbortError' ? 'cancelled' : 'err';
            throw error;
        });
    }

    function inspectSubtitleXhrResponse(xhr) {
        var request = xhr.__webOsSubtitleRequest;
        if (!request || request !== latestSubtitleRequest) return;
        if (request.received === null) request.received = Date.now();
        if (request.status === 'cancelled') return;
        request.status = xhr.status || 'err';
        try {
            var response = xhr.response;
            if (response && typeof response.byteLength === 'number') {
                request.bytes = response.byteLength;
            } else if (response && typeof response.size === 'number') {
                request.bytes = response.size;
            } else if (typeof xhr.responseText === 'string') {
                request.bytes = xhr.responseText.length;
                if (xhr.status >= 400) recordSubtitleError(request, xhr.responseText);
            }
        } catch (error) { /* Some binary responses have no readable length. */ }
    }

    function sendXhr(xhr, url) {
        xhr.__webOsSubtitleRequest = beginSubtitleRequest(url);
        if (xhr.__webOsSubtitleLoadendHooked || !xhr.addEventListener) return;
        xhr.__webOsSubtitleLoadendHooked = true;
        xhr.addEventListener('readystatechange', function () {
            var request = this.__webOsSubtitleRequest;
            if (request && this.readyState === 2) {
                request.received = Date.now();
                request.status = this.status || 'receiving';
            }
        });
        xhr.addEventListener('abort', function () {
            if (this.__webOsSubtitleRequest) this.__webOsSubtitleRequest.status = 'cancelled';
        });
        xhr.addEventListener('loadend', function () {
            inspectSubtitleXhrResponse(this);
        });
    }

    function reset(itemId, sourceId) {
        if (itemId && latestSubtitleRequest
            && urls.matchesSubtitleTarget(urls.getSubtitleTarget(latestSubtitleRequest.path), itemId, sourceId)) return;
        latestSubtitleRequest = null;
    }

    Runtime.define('diagnostics.subtitleFetch', {
        matches: isSubtitleDeliveryUrl,
        begin: beginSubtitleRequest,
        inspectFetch: inspectSubtitleFetchResult,
        sendXhr: sendXhr,
        format: formatSubtitleRequest,
        reset: reset
    });
})(window);
