/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 *
*/

window.WebOSShell = window.WebOSShell || {};
window.WebOSShell.createServerList = function (options) {
    var MAX_SAVED_SERVERS = 4;

    function getConnectedServers() {
        var stored = storage.get('connected_servers') || {};
        var saved = {};
        var ids = Object.keys(stored);
        for (var i = 0; i < ids.length; i++) {
            var server = stored[ids[i]];
            if (server && typeof server === 'object' && typeof server.baseurl === 'string') {
                saved[ids[i]] = server;
            }
        }
        if (Object.keys(saved).length !== ids.length) {
            storage.set('connected_servers', saved);
        }
        return saved;
    }

    // Keep the display fields on an ID change, but require a second connection
    // before trusting the new identity or opting back into automatic connection.
    function rememberServer(data, baseurl, autoConnect) {
        var saved = getConnectedServers();
        var ids = Object.keys(saved);
        for (var i = 0; i < ids.length; i++) {
            var server = saved[ids[i]];
            if (server.baseurl === baseurl && server.id != data.Id && server.id !== false) {
                delete saved[ids[i]];
                saved[data.Id] = {
                    baseurl: baseurl,
                    hosturl: server.hosturl,
                    Name: server.Name,
                    Address: server.Address || baseurl,
                    auto_connect: false,
                    id: false
                };
                storage.set('connected_servers', saved);
                return false;
            }
        }
        storeMostRecent(saved, {
            baseurl: baseurl,
            auto_connect: autoConnect,
            id: data.Id,
            Name: data.ServerName
        });
        return true;
    }

    function storeMostRecent(saved, server) {
        // Use the URL for an unknown ID so distinct servers cannot collide.
        var id = server.id;
        if (id === undefined || id === null || id === false || id === '') {
            id = server.baseurl;
        }

        var recent = {};
        recent[id] = server;
        delete saved[id];
        var ids = Object.keys(saved);
        for (var i = 0; i < MAX_SAVED_SERVERS - 1 && i < ids.length; i++) {
            recent[ids[i]] = saved[ids[i]];
        }
        storage.set('connected_servers', recent);
    }

    function rememberManifest(data, baseurl, hosturl) {
        // The stored list may have changed while the manifest was loading.
        var saved = getConnectedServers();
        var ids = Object.keys(saved);
        for (var i = 0; i < ids.length; i++) {
            var server = saved[ids[i]];
            if (server.baseurl === baseurl) {
                server.hosturl = hosturl;
                server.Address = server.Address || baseurl;
                storage.set('connected_servers', saved);
                return server.id || null;
            }
        }

        // Preserve the unknown-ID sentinel until the next public-info response.
        var address = baseurl.replace(/^https?:\/\//i, '').split('/')[0];
        storeMostRecent(saved, {
            baseurl: baseurl,
            hosturl: hosturl,
            Name: data && typeof data.shortname === 'string' && data.shortname ? data.shortname : address,
            Address: address,
            auto_connect: false,
            id: false
        });
        return null;
    }

    /* Server auto-discovery */

    var discovered_servers = {};

    // Compare two server addresses for "is this the same endpoint". Discovery and
    // the stored entry can spell the same server differently (trailing slash,
    // case in the host, an explicit default port), and treating those as different
    // would leave the user looking at two cards for one server.
    function isSameServerAddress(a, b) {
        if (!a || !b) {
            return false;
        }

        return normalizeServerAddressForCompare(a) === normalizeServerAddressForCompare(b);
    }

    // Strip the port when it is the scheme default, so ":80"/":443" and the bare
    // host compare equal. This used to be two anchored regexes that only matched at
    // end of string, so a server with a path kept its port:
    // 'http://nas.local/jellyfin' and 'http://nas.local:80/jellyfin' compared
    // unequal and the discovered server got a card of its own -- the duplicate card
    // this helper exists to prevent. getHandoffUrlOrigin() answers the same way for
    // the origin it compares.
    function stripDefaultPort(normalized) {
        var schemes = [['http://', ':80'], ['https://', ':443']];
        for (var i = 0; i < schemes.length; i++) {
            var scheme = schemes[i][0];
            var port = schemes[i][1];
            if (normalized.indexOf(scheme) !== 0) {
                continue;
            }

            var rest = normalized.substring(scheme.length);
            var pathIndex = rest.indexOf('/');
            var authority = pathIndex === -1 ? rest : rest.substring(0, pathIndex);
            var tail = pathIndex === -1 ? '' : rest.substring(pathIndex);
            if (authority.length > port.length
                && authority.substring(authority.length - port.length) === port) {
                authority = authority.substring(0, authority.length - port.length);
            }
            return scheme + authority + tail;
        }
        return normalized;
    }

    function normalizeServerAddressForCompare(address) {
        var normalized = options.normalizeUrl(address).toLowerCase();
        while (normalized.charAt(normalized.length - 1) === '/') {
            normalized = normalized.substring(0, normalized.length - 1);
        }
        return stripDefaultPort(normalized);
    }

    // A discovered server shares the saved server's card only when it points at the
    // same address; otherwise it gets a card of its own so it cannot overwrite one.
    function getDiscoveredServerCardKey(server, savedServers) {
        var saved = savedServers[server.Id];
        if (!saved || !saved.baseurl) {
            return server.Id;
        }

        if (isSameServerAddress(saved.baseurl, server.Address)) {
            return server.Id;
        }

        return 'discovered_' + server.Id;
    }

    // Reconcile the rendered list against the servers that currently exist, adding
    // and updating cards *and removing stale ones*. Rendering used to be add-only
    // and ran just once at startup, so an LRU-evicted server, a discovered server
    // that went offline, and a server first connected to during this session all
    // left the picker showing entries that no longer matched anything.
    function refreshServerList(savedServers) {
        var list = document.getElementById("serverlist");
        if (!list) {
            return;
        }

        var live = {};

        var saved = savedServers || getConnectedServers();
        for (var saved_id in saved) {
            var saved_server = saved[saved_id];
            if (!saved_server || typeof saved_server !== 'object') {
                continue;
            }
            live["server_" + saved_id] = true;
            renderSingleServer(list, saved_id, saved_server);
        }

        for (var discovered_id in discovered_servers) {
            var discovered_server = discovered_servers[discovered_id];
            if (!discovered_server || typeof discovered_server !== 'object') {
                continue;
            }
            var card_key = getDiscoveredServerCardKey(discovered_server, saved);
            live["server_" + card_key] = true;
            renderSingleServer(list, card_key, discovered_server);
        }

        // Walk the child list rather than querySelectorAll: the cards are this
        // list's direct children, so the sweep needs no selector-engine support.
        var children = list.children || list.childNodes;
        if (!children) {
            return;
        }
        for (var i = children.length - 1; i >= 0; i--) {
            var card = children[i];
            if (!card || !card.id || card.id.indexOf("server_") !== 0) {
                continue;
            }
            if (!live[card.id]) {
                list.removeChild(card);
            }
        }
    }

    function renderSingleServer(list, server_id, server) {
        var server_card = document.getElementById("server_" + server_id);

        if (!server_card) {
            server_card = document.createElement("li");
            server_card.id = "server_" + server_id;
            server_card.className = "server_card";

            // Server name
            var title = document.createElement("div");
            title.className = "server_card_title";
            server_card.appendChild(title);

            // Server URL
            var server_url = document.createElement("div");
            server_url.className = "server_card_url";
            server_card.appendChild(server_url);

            // Button
            var btn = document.createElement("button");
            btn.innerText = "Connect";
            btn.type = "button";
            btn.onclick = function () {
                var urlfield = document.getElementById("baseurl");
                urlfield.value = this.value;
                options.onSelect();
            };
            server_card.appendChild(btn);

            list.appendChild(server_card);
        }

        // Discovery re-renders the same servers every ~15s; update text in place
        // instead of tearing the card down and rebuilding closures each cycle.
        // Address is only populated after the manifest step; fall back to baseurl so a card
        // whose handshake never completed never renders or connects to "undefined".
        var serverAddress = server.Address || server.baseurl || '';
        server_card.querySelector(".server_card_title").innerText = server.Name || serverAddress;
        server_card.querySelector(".server_card_url").innerText = serverAddress;
        server_card.querySelector("button").value = serverAddress;
    }

    var servers_verifying = {};

    function verifyThenAdd(server) {
        if (!server || typeof server !== 'object' || typeof server.Id !== 'string' || !server.Id) {
            return;
        }
        if (typeof server.Address !== 'string' || !options.validURL(options.normalizeUrl(server.Address))) {
            options.debugLog("Ignoring discovered server with invalid address:", server.Address);
            return;
        }
        // The service re-broadcasts every ~15s and rewrites Address each time, so
        // re-verify whenever the address moved (DHCP lease change, network
        // reconfiguration, PublishedServerUrl edit). Skipping an unchanged address
        // keeps the steady-state request count at zero; the previous "verified
        // once, never again" flag left the first-seen address rendered — and
        // selected — for the lifetime of the app process.
        var knownServer = discovered_servers[server.Id];
        if (knownServer && knownServer.Address === server.Address) {
            return;
        }
        // servers_verifying is strictly an in-flight marker; every terminal handler
        // clears it so a later address change can be checked.
        if (servers_verifying[server.Id]) {
            return;
        }
        servers_verifying[server.Id] = server;

        ajax.request(options.normalizeUrl(server.Address + "/System/Info/Public"), {
            method: "GET",
            success: function (data) {
                options.debugLog("success");
                options.debugLog(server);
                options.debugLog(data);

                delete servers_verifying[server.Id];

                // TODO: Do we want to autodiscover only Jellyfin servers, or anything that responds to "who is JellyfinServer?"
                if (data.ProductName != "Jellyfin Server") {
                    return;
                }

                // Bind the announced identity to the response. A responder that
                // does not claim the Id it was broadcast under is not the server
                // the broadcast described. (An announcer that controls its own
                // /System/Info/Public can still echo any Id, so this is a
                // consistency check, not an authentication of the peer.)
                if (typeof data.Id === 'string' && data.Id && data.Id !== server.Id) {
                    options.debugLog("Ignoring discovered server whose reported Id does not match its broadcast Id:", server.Id, data.Id);
                    return;
                }

                server.system_info_public = data;
                discovered_servers[server.Id] = server;

                // Discovery rides on unauthenticated UDP, so any LAN peer can
                // announce itself under a saved server's Id. Cards are keyed by Id,
                // so rendering such an announcement normally would silently rewrite
                // a previously connected server's card -- name, URL and the Connect
                // button target alike. getDiscoveredServerCardKey gives a
                // mismatched address its own card instead: a genuine address change
                // still shows up and stays selectable, but it can no longer
                // impersonate the saved entry.
                refreshServerList();
            },
            error: function (data) {
                options.debugLog("error");
                options.debugLog(server);
                options.debugLog(data);
                delete servers_verifying[server.Id];
            },
            abort: function () {
                options.debugLog("abort");
                options.debugLog(server);
                delete servers_verifying[server.Id];
            },
            timeout: 5000
        });
    }

    var discover = null;

    function startDiscovery() {
        if (discover) {
            return;
        }
        options.debugLog("Starting server autodiscovery...");
        // No resubscribe option: the vendored webOSTV bridge does not implement one
        // (it reads service/method/parameters/subscribe and the three callbacks and
        // nothing else), so passing it only made the failure path look handled.
        // The service keys subscriptions on the uniqueToken LS2 attaches to the
        // message, not on anything sent in parameters, so that went unread too.
        var failed = false;
        var request = webOS.service.request("luna://org.jellyfin.webos.service", {
            method: "discover",
            subscribe: true,
            onSuccess: function (args) {
                options.debugJsonLog('OK:', args);

                if (args.results) {
                    // A full snapshot is authoritative about what still exists, so
                    // drop entries it omits. Partial pushes only ever add or
                    // update, which is why an offline server used to keep its card
                    // for the lifetime of the app.
                    if (args.full === true) {
                        var removedAny = false;
                        for (var known_id in discovered_servers) {
                            if (!Object.prototype.hasOwnProperty.call(args.results, known_id)) {
                                delete discovered_servers[known_id];
                                delete servers_verifying[known_id];
                                removedAny = true;
                            }
                        }
                        if (removedAny) {
                            refreshServerList();
                        }
                    }

                    for (var server_id in args.results) {
                        verifyThenAdd(args.results[server_id]);
                    }
                }
            },
            onFailure: function (args) {
                options.debugJsonLog('ERR:', args);
                // A lost subscription never comes back on its own. Leaving the
                // handle set made every later startDiscovery() return at the guard
                // above, so the picker silently stopped finding servers for the
                // rest of the app's life.
                failed = true;
                if (discover && discover === request) {
                    stopDiscovery();
                }
            }
        });

        discover = failed ? null : request;
    }

    function stopDiscovery() {
        if (discover) {
            try {
                discover.cancel();
            } catch (err) {
                console.warn(err);
            }
            discover = null;
        }
    }

    return {
        getSaved: getConnectedServers,
        rememberServer: rememberServer,
        rememberManifest: rememberManifest,
        refresh: refreshServerList,
        startDiscovery: startDiscovery,
        stopDiscovery: stopDiscovery
    };
};
