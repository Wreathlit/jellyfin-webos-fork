/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 *
*/

window.WebOSShell = window.WebOSShell || {};
window.WebOSShell.createConnection = function (options) {
    var pendingRequest = false;
    var pickerNeedsRefresh = false;
    // Aborting the current XHR cannot cancel deferred errors or local asset loads.
    // Retire all callbacks from the previous attempt together.
    var connectGeneration = 0;

    function start(address, autoConnect) {
        var baseurl = options.normalizeUrl(address);

        if (options.validURL(baseurl)) {
            options.debugLog(baseurl, autoConnect);

            // Retire the previous request before showing the new busy screen.
            if (pendingRequest) {
                abort();
            }

            connectGeneration++;
            options.displayConnecting();
            options.hideError();
            getServerInfo(baseurl, autoConnect);
        } else {
            options.debugLog(baseurl);
            options.displayError("Please enter a valid URL, it needs a scheme (http:// or https://), a hostname or IP (ex. jellyfin.local or 192.168.0.2) and a port (ex. :8096 or :8920).");
        }
    }

    function forCurrentConnection(callback) {
        var generation = connectGeneration;
        return function (value) {
            if (generation === connectGeneration) {
                callback(value);
            }
        };
    }

    function requestConnectionStep(url, success) {
        pendingRequest = ajax.request(options.normalizeUrl(url), {
            method: "GET",
            success: forCurrentConnection(success),
            error: forCurrentConnection(handleFailure),
            abort: forCurrentConnection(handleAbort),
            timeout: 5000
        });
    }

    function getServerInfo(baseurl, autoConnect) {
        requestConnectionStep(baseurl + "/System/Info/Public", function (data) {
            pendingRequest = false;
            // Even the ID-change warning replaces a saved entry.
            pickerNeedsRefresh = true;
            if (!options.servers.rememberServer(data, baseurl, autoConnect)) {
                restorePicker();
                options.displayError("The server ID has changed since the last connection, please check if you are reaching your own server. To connect anyway, click connect again.");
                return;
            }
            getManifest(baseurl);
        });
    }

    function getManifest(baseurl) {
        requestConnectionStep(baseurl + "/web/manifest.json", function (data) {
            handleSuccessManifest(data, baseurl);
        });
    }

    function handleSuccessManifest(data, baseurl) {
        var startUrl = (data && typeof data.start_url === 'string' && data.start_url.length > 0) ? data.start_url : 'index.html';
        // Treat start_url strictly as a server-relative path. Reject absolute URLs,
        // protocol-relative URLs and parent-directory traversal so a manifest cannot
        // redirect the webview off the chosen server.
        if (/^[a-z][a-z0-9+.-]*:/i.test(startUrl) || startUrl.indexOf('//') === 0 || startUrl.indexOf('..') !== -1) {
            startUrl = 'index.html';
        }
        var path = startUrl.indexOf('/web') !== -1 ? '/' : '/web/';
        var hosturl = options.normalizeUrl(baseurl + path + startUrl);

        pendingRequest = false;
        var expectedServerId = options.servers.rememberManifest(data, baseurl, hosturl);
        options.frame.loadBundle(forCurrentConnection(function (bundle) {
            options.frame.start(hosturl, bundle, expectedServerId);
            // The frame now owns refreshing the picker when it returns.
            pickerNeedsRefresh = false;
        }), forCurrentConnection(function (error) {
            console.error(error);
            options.displayError(error);
            restorePicker();
        }));
    }

    function restorePicker() {
        pendingRequest = false;
        if (pickerNeedsRefresh) {
            pickerNeedsRefresh = false;
            options.servers.refresh();
        }
        options.hideConnecting();
    }

    function handleAbort() {
        options.debugLog("Aborted.");
        restorePicker();
    }

    function handleFailure(data) {
        options.debugLog("Failure:", data);
        options.debugLog("Could not connect to server...");
        if (data.error == 'timeout') {
            options.displayError("The request timed out.");
        } else if (data.error == 'abort') {
            options.displayError("The request was aborted.");
        } else if (typeof data.error === 'string') {
            options.displayError(data.error);
        } else if (typeof data.error === 'number' && data.error > 0) {
            options.displayError("Got HTTP error " + data.error.toString() + " from server, are you connecting to a Jellyfin Server?");
        } else {
            options.displayError("Unknown error occured, are you connecting to a Jellyfin Server?");
        }

        restorePicker();
    }

    function abort() {
        // Clean up synchronously. An XHR that failed during setup may never
        // dispatch abort, and callbacks from this generation are now ignored.
        var pending = pendingRequest;
        connectGeneration++;
        handleAbort();
        if (pending) {
            pending.abort();
        }
    }

    return { start: start, abort: abort };
};
