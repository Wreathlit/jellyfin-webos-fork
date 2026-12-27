const assert = require('assert');
const {
    loadShell, createContentDocument, extractBridgeToken, sendShellMessage, connectTo
} = require('../helpers/shellRuntime');

function assertCanStillCancel(shell, pending) {
    const document = shell.context.document;
    assert.notStrictEqual(document.querySelector('#busy').style.display, 'none', 'the new connection must stay busy');
    assert.strictEqual(document.querySelector('#error').style.display, 'none', 'a cancelled attempt must not show an error');
    shell.context.abort();
    assert.ok(pending.aborted, 'Abort must reach the new connection');
    assert.strictEqual(document.querySelector('#busy').style.display, 'none', 'Abort must restore the picker');
}

// Exercise the HTML callbacks through a complete connection and return.
{
    const shell = loadShell();
    const { document } = shell.context;
    shell.seedStorage('connected_servers', {
        first: { baseurl: 'https://first.example', auto_connect: false },
        second: { baseurl: 'https://second.example' },
        third: { baseurl: 'https://third.example' },
        last: { baseurl: 'https://last.example' }
    });
    shell.context.Init();
    assert.strictEqual(shell.storageReads('connected_servers'), 1);
    assert.ok(shell.getServerCard('server_last'));
    shell.context.handleCheckbox(document.querySelector('#auto_connect'), { keyCode: 13 });
    connectTo(shell, 'https://new.example');
    shell.ajaxRequests[0].settings.success({ Id: 'new', ServerName: 'New' });
    shell.ajaxRequests[1].settings.success({ start_url: 'https://elsewhere.example/web/' });
    const saved = shell.readStorage('connected_servers');
    assert.deepStrictEqual(Object.keys(saved), ['new', 'first', 'second', 'third']);
    assert.strictEqual(saved.new.auto_connect, true);
    assert.strictEqual(saved.new.hosturl, 'https://new.example/web/index.html');

    for (const asset of shell.xhrRequests) {
        asset.status = 200;
        asset.responseText = '';
        asset.onload();
    }
    assert.ok(shell.subscriptions[0].cancelled);
    shell.getDeviceInfoCallback()({});
    assert.strictEqual(shell.contentFrame.src, saved.new.hosturl);
    assert.strictEqual(shell.storageReads('connected_servers'), 3, 'successful navigation defers refreshing the hidden picker');
    const page = createContentDocument(saved.new.hosturl);
    shell.setContentDocument(page);
    shell.contentFrame.dispatchTestEvent('load');
    const token = extractBridgeToken(page);
    sendShellMessage(shell, 'https://new.example', token, 'WebOS.featureOverrides', {
        preferHdrHlsEnabled: 1, unknownKey: true
    });
    assert.deepStrictEqual(shell.readStorage('feature_overrides'), { preferHdrHlsEnabled: true });
    sendShellMessage(shell, 'https://new.example', token, 'selectServer');
    assert.strictEqual(shell.contentFrame.src, '');
    assert.strictEqual(shell.subscriptions.length, 2, 'returning to the picker must restart discovery');
    assert.strictEqual(shell.getServerCard('server_last'), null);
    assert.ok(shell.getServerCard('server_new'));
    assert.strictEqual(document.querySelector('#busy').style.display, 'none');
}

{
    const shell = loadShell();
    shell.getDeviceInfoCallback()({});
    const list = shell.context.serverList;
    shell.seedStorage('connected_servers', {
        previous: { baseurl: 'https://previous.example', id: 'previous' }
    });
    list.refresh();
    shell.seedStorage('connected_servers', {
        current: { baseurl: 'https://target.example', id: 'server-id' }
    });
    shell.context.frameHandoff.start('https://target.example/web/', {}, 'server-id');
    shell.setContentDocument(createContentDocument('https://redirect.example/web/'));
    shell.contentFrame.dispatchTestEvent('load');
    const validation = shell.xhrRequests[0];
    shell.timers.find(timer => timer.delay === 45000).callback();
    assert.ok(validation.aborted, 'the injection timeout must release redirect validation');
    assert.strictEqual(shell.contentFrame.src, '');
    assert.strictEqual(shell.subscriptions.length, 2);
    assert.ok(shell.getServerCard('server_current'), 'on timeout, the picker must show the newly saved server');
    assert.strictEqual(shell.getServerCard('server_previous'), null, 'evicted cards must disappear after a timeout');
    assert.match(shell.context.document.querySelector('#error').textContent, /Failed to load Jellyfin Web/);
}

for (const end of ['manifest error', 'manifest abort', 'asset error', 'asset abort']) {
    const shell = loadShell();
    shell.seedStorage('connected_servers', Object.fromEntries(['a', 'b', 'c', 'd'].map(id =>
        [id, { baseurl: 'https://' + id + '.example', id }])));
    shell.context.Init();
    connectTo(shell, 'https://new.example');
    shell.ajaxRequests[0].settings.success({ Id: 'new', ServerName: 'New' });
    if (end.startsWith('asset')) shell.ajaxRequests[1].settings.success({});
    if (end.endsWith('abort')) shell.context.abort();
    else if (end === 'manifest error') shell.ajaxRequests[1].settings.error({ error: 'timeout' });
    else shell.xhrRequests[0].onerror();

    assert.strictEqual(shell.context.document.querySelector('#busy').style.display, 'none', end);
    assert.strictEqual(shell.getServerCard('server_d'), null, 'discard the evicted server on ' + end);
    assert.strictEqual(shell.getServerCard('server_new').querySelector('button').value, 'https://new.example', end);
}

// Local asset requests can complete after the user cancels and connects elsewhere.
for (const result of ['error', 'success']) {
    const shell = loadShell();
    shell.getDeviceInfoCallback()({});
    connectTo(shell, 'https://first.example');
    shell.ajaxRequests[0].settings.success({ Id: 'first' });
    shell.ajaxRequests[1].settings.success({ start_url: 'index.html' });
    const assets = shell.xhrRequests.slice();
    assert.ok(assets.length > 0);
    shell.context.abort();
    connectTo(shell, 'https://second.example');
    const pending = shell.ajaxRequests.at(-1);

    if (result === 'error') {
        assets[0].onerror();
    } else {
        for (const asset of assets) {
            asset.status = 200;
            asset.responseText = '/* loaded */';
            asset.onload();
        }
    }
    assert.strictEqual(shell.contentFrame.src, '', 'the cancelled server must not open');
    assertCanStillCancel(shell, pending);
}

for (const event of ['public info', 'manifest', 'abort']) {
    const shell = loadShell();
    connectTo(shell, 'https://first.example');
    if (event === 'manifest') {
        shell.ajaxRequests[0].settings.success({ Id: 'first' });
    }
    const previous = shell.ajaxRequests.at(-1);
    connectTo(shell, 'https://second.example');
    const pending = shell.ajaxRequests.at(-1);
    if (event === 'abort') {
        previous.settings.abort();
    } else {
        previous.settings.success(event === 'manifest' ? { start_url: 'index.html' } : { Id: 'first' });
    }
    assert.strictEqual(shell.ajaxRequests.at(-1), pending, 'a stale response must not start another manifest request');
    assert.strictEqual(shell.xhrRequests.length, 0, 'a stale response must not load the injection bundle');
    assertCanStillCancel(shell, pending);
}

// An XHR whose open() threw has no onabort handler. Its deferred failure
// must still reach the picker unless another attempt has superseded it.
for (const retry of [false, true]) {
    const shell = loadShell({ realAjax: true });
    const xhr = shell.context.XMLHttpRequest.prototype;
    const open = xhr.open;
    xhr.open = function () { throw new Error('open failed'); };
    connectTo(shell, 'https://first.example');
    xhr.open = open;
    if (retry) connectTo(shell, 'https://second.example');
    for (const timer of shell.timers) {
        if (timer.delay === 0 && !shell.clearedTimers.includes(timer)) timer.callback();
    }
    if (retry) {
        assertCanStillCancel(shell, shell.xhrRequests.at(-1));
    } else {
        assert.notStrictEqual(shell.context.document.querySelector('#error').style.display, 'none');
        assert.strictEqual(shell.context.document.querySelector('#busy').style.display, 'none');
    }
}

{
    const shell = loadShell();
    let resolvedInfo = null;

    shell.context.waitForDeviceInfo(function (info) {
        resolvedInfo = info;
    });

    assert.strictEqual(resolvedInfo, null, 'device info wait should remain pending before callback or timeout');
    assert.strictEqual(shell.timers.length, 1, 'device info should have a fallback timer');
    assert.strictEqual(shell.timers[0].delay, 5000);

    shell.timers[0].callback();
    assert(resolvedInfo && typeof resolvedInfo === 'object', 'timeout should release waiters with conservative capabilities');
    assert.strictEqual(Object.keys(resolvedInfo).length, 0);

    shell.getDeviceInfoCallback()({ hdr10: true });
    shell.context.waitForDeviceInfo(function (info) {
        resolvedInfo = info;
    });
    assert.strictEqual(resolvedInfo.hdr10, true, 'a late real callback should be retained for future handoffs');
}

{
    const shell = loadShell();
    const fallbackTimer = shell.timers[0];
    let resolvedInfo = null;

    shell.getDeviceInfoCallback()({ hdr10: true });
    shell.context.waitForDeviceInfo(function (info) {
        resolvedInfo = info;
    });

    assert.strictEqual(resolvedInfo.hdr10, true, 'the real device callback should resolve pending waits');
    assert(shell.clearedTimers.indexOf(fallbackTimer) !== -1, 'the real callback should clear the fallback timer');
}

{
    // The 5s fallback injects an empty DeviceInfo. A real answer arriving after
    // that must reach the already-running frame, otherwise the whole session
    // reports no HDR10/Dolby Vision/Atmos support.
    const shell = loadShell();
    const trustedUrl = 'https://trusted.example/web/index.html';

    shell.getDeviceInfoCallback()({});
    shell.context.frameHandoff.start(trustedUrl, { js: '', css: '' }, 'server-id');

    const contentDocument = createContentDocument(trustedUrl);
    shell.setContentDocument(contentDocument);
    shell.contentFrame.dispatchTestEvent('load');

    const prefix = 'window.DeviceInfo = ';
    const injectedBefore = contentDocument.injectedScripts.filter(function (script) {
        return script.indexOf(prefix) === 0;
    });
    assert.strictEqual(injectedBefore.length, 1, 'the handoff injects DeviceInfo once');
    assert.deepStrictEqual(JSON.parse(injectedBefore[0].slice(prefix.length, -1)), {});

    shell.getDeviceInfoCallback()({ hdr10: true, dolbyVision: true });

    const injectedAfter = contentDocument.injectedScripts.filter(function (script) {
        return script.indexOf(prefix) === 0;
    });
    assert.strictEqual(injectedAfter.length, 2, 'a late device callback should re-inject DeviceInfo');
    assert.deepStrictEqual(
        JSON.parse(injectedAfter[1].slice(prefix.length, -1)),
        { hdr10: true, dolbyVision: true },
        'the re-injected value should carry the real capabilities'
    );
}

{
    const shell = loadShell();

    shell.context.frameHandoff.start('https://trusted.example/web/index.html', { js: '', css: '' }, 'server-id');

    assert(!shell.timers.some(function (timer) {
        return timer.delay === 45000;
    }), 'the injection timeout must not consume its budget while device info is pending');
    assert.strictEqual(shell.contentFrame.src, '', 'navigation should still wait for device info');

    shell.getDeviceInfoCallback()({ hdr10: true });

    assert(shell.timers.some(function (timer) {
        return timer.delay === 45000;
    }), 'the total handoff timeout should be armed from navigation start, not handoff entry');
    assert.strictEqual(shell.contentFrame.src, 'https://trusted.example/web/index.html');
}

{
    const shell = loadShell();
    const trustedUrl = 'https://trusted.example/web/index.html';
    const trustedOrigin = 'https://trusted.example';

    shell.getDeviceInfoCallback()({ hdr10: true });
    const staleCleanup = shell.context.frameHandoff.start(trustedUrl, { js: '', css: '' }, 'server-id');

    // The listener initially belongs to about:blank. Its unload must not grant
    // or retain bridge access for the document that is about to load.
    shell.contentWindow.dispatchTestEvent('unload');
    const firstDocument = createContentDocument(trustedUrl);
    shell.setContentDocument(firstDocument);
    shell.contentFrame.dispatchTestEvent('load');
    const firstToken = extractBridgeToken(firstDocument);

    sendShellMessage(shell, 'https://redirect.example', firstToken, 'AppHost.exit');
    sendShellMessage(shell, trustedOrigin, 'wrong-token', 'AppHost.exit');
    assert.strictEqual(shell.getPlatformBackCalls(), 0, 'origin and token must both match the active document');

    sendShellMessage(shell, trustedOrigin, firstToken, 'AppHost.exit');
    assert.strictEqual(shell.getPlatformBackCalls(), 1, 'the active document token should authorize shell messages');

    shell.contentWindow.dispatchTestEvent('unload');
    sendShellMessage(shell, trustedOrigin, firstToken, 'AppHost.exit');
    assert.strictEqual(shell.getPlatformBackCalls(), 1, 'unload must revoke the document token immediately');

    const secondDocument = createContentDocument(trustedUrl);
    shell.setContentDocument(secondDocument);
    shell.contentFrame.dispatchTestEvent('load');
    const secondToken = extractBridgeToken(secondDocument);

    assert.notStrictEqual(secondToken, firstToken, 'a same-origin document reload must rotate the bridge token');
    sendShellMessage(shell, trustedOrigin, firstToken, 'AppHost.exit');
    assert.strictEqual(shell.getPlatformBackCalls(), 1, 'queued messages from the old same-origin document must be rejected');
    sendShellMessage(shell, trustedOrigin, secondToken, 'AppHost.exit');
    assert.strictEqual(shell.getPlatformBackCalls(), 2, 'the reloaded document should use its new token');

    const cleanup = shell.context.frameHandoff.start(trustedUrl, { js: '', css: '' }, 'server-id');
    shell.contentWindow.dispatchTestEvent('unload');
    const thirdDocument = createContentDocument(trustedUrl);
    shell.setContentDocument(thirdDocument);
    shell.contentFrame.dispatchTestEvent('load');
    const thirdToken = extractBridgeToken(thirdDocument);

    sendShellMessage(shell, trustedOrigin, secondToken, 'AppHost.exit');
    assert.strictEqual(shell.getPlatformBackCalls(), 2, 'a new handoff must reject the previous handoff token');
    staleCleanup();
    sendShellMessage(shell, trustedOrigin, thirdToken, 'AppHost.exit');
    assert.strictEqual(shell.getPlatformBackCalls(), 3, 'stale cleanup must not revoke a newer handoff');

    cleanup();
    sendShellMessage(shell, trustedOrigin, thirdToken, 'WebOS.featureOverrides', {
        assTimeSyncFixEnabled: false
    });
    assert.strictEqual(shell.storedValues.length, 0, 'current cleanup must revoke feature-override access');
}

{
    const shell = loadShell();
    const targetUrl = 'https://target.example/web/index.html';
    const targetOrigin = 'https://target.example';
    const redirectUrl = 'https://redirect.example/web/index.html';
    const redirectOrigin = 'https://redirect.example';

    shell.getDeviceInfoCallback()({});
    shell.context.frameHandoff.start(targetUrl, { js: '', css: '' }, 'server-id');
    shell.contentWindow.dispatchTestEvent('unload');

    const redirectDocument = createContentDocument(redirectUrl);
    shell.setContentDocument(redirectDocument);
    shell.contentFrame.dispatchTestEvent('load');
    assert.strictEqual(shell.xhrRequests.length, 1, 'a cross-origin redirect must be validated before injection');

    const validationRequest = shell.xhrRequests[0];
    validationRequest.readyState = 4;
    validationRequest.status = 200;
    validationRequest.responseURL = redirectOrigin + '/System/Info/Public';
    validationRequest.responseText = JSON.stringify({
        ProductName: 'Jellyfin Server',
        Id: 'server-id'
    });
    validationRequest.onreadystatechange();

    const redirectToken = extractBridgeToken(redirectDocument);
    sendShellMessage(shell, redirectOrigin, redirectToken, 'AppHost.exit');
    assert.strictEqual(shell.getPlatformBackCalls(), 1, 'the validated redirect document should own its bridge token');

    shell.contentWindow.dispatchTestEvent('unload');
    const returnedTargetDocument = createContentDocument(targetUrl);
    shell.setContentDocument(returnedTargetDocument);
    shell.contentFrame.dispatchTestEvent('load');
    const returnedTargetToken = extractBridgeToken(returnedTargetDocument);

    assert.notStrictEqual(returnedTargetToken, redirectToken);
    sendShellMessage(shell, redirectOrigin, redirectToken, 'AppHost.exit');
    sendShellMessage(shell, targetOrigin, redirectToken, 'AppHost.exit');
    sendShellMessage(shell, redirectOrigin, returnedTargetToken, 'AppHost.exit');
    assert.strictEqual(shell.getPlatformBackCalls(), 1, 'old tokens and origin/token mismatches must fail after returning to the target origin');

    sendShellMessage(shell, targetOrigin, returnedTargetToken, 'AppHost.exit');
    assert.strictEqual(shell.getPlatformBackCalls(), 2, 'the returned target document should be authorized with its own origin');
}

function countDeviceInfoInjections(contentDocument) {
    const prefix = 'window.DeviceInfo = ';
    return contentDocument.injectedScripts.filter(function (script) {
        return script.indexOf(prefix) === 0;
    }).length;
}

{
    // A late deviceInfo answer carries the TV's capability fingerprint (model,
    // firmware, panel size, HDR/DV/Atmos support). It must only reach a document
    // the handoff origin gate accepted — never one parked on a refused origin
    // while its /System/Info/Public validation is still outstanding.
    const shell = loadShell();

    shell.getDeviceInfoCallback()({});
    shell.context.frameHandoff.start('https://target.example/web/index.html', { js: '', css: '' }, 'server-id');
    shell.contentWindow.dispatchTestEvent('unload');

    const foreignDocument = createContentDocument('https://redirect.example/web/index.html');
    shell.setContentDocument(foreignDocument);
    shell.contentFrame.dispatchTestEvent('load');

    assert.strictEqual(countDeviceInfoInjections(foreignDocument), 0, 'an unvalidated origin must not be injected');
    assert.strictEqual(shell.xhrRequests.length, 1, 'the refused origin should still be under validation');

    shell.getDeviceInfoCallback()({ hdr10: true, modelName: 'OLED65' });

    assert.strictEqual(
        countDeviceInfoInjections(foreignDocument),
        0,
        'a late device callback must not leak capabilities into an unaccepted document'
    );
}

{
    // Once the frame navigates away from the accepted document, the stale
    // document must not be written to either.
    const shell = loadShell();
    const trustedUrl = 'https://trusted.example/web/index.html';

    shell.getDeviceInfoCallback()({});
    shell.context.frameHandoff.start(trustedUrl, { js: '', css: '' }, 'server-id');

    const acceptedDocument = createContentDocument(trustedUrl);
    shell.setContentDocument(acceptedDocument);
    shell.contentFrame.dispatchTestEvent('load');
    assert.strictEqual(countDeviceInfoInjections(acceptedDocument), 1, 'the handoff injects DeviceInfo once');

    shell.contentWindow.dispatchTestEvent('unload');
    const foreignDocument = createContentDocument('https://redirect.example/web/index.html');
    shell.setContentDocument(foreignDocument);

    shell.getDeviceInfoCallback()({ hdr10: true });

    assert.strictEqual(countDeviceInfoInjections(acceptedDocument), 1, 'a document the frame already left must not be re-injected');
    assert.strictEqual(countDeviceInfoInjections(foreignDocument), 0, 'the document that replaced it was never accepted');
}

{
    // Cleanup revokes late injection along with the bridge token.
    const shell = loadShell();
    const trustedUrl = 'https://trusted.example/web/index.html';

    shell.getDeviceInfoCallback()({});
    const cleanup = shell.context.frameHandoff.start(trustedUrl, { js: '', css: '' }, 'server-id');

    const acceptedDocument = createContentDocument(trustedUrl);
    shell.setContentDocument(acceptedDocument);
    shell.contentFrame.dispatchTestEvent('load');

    cleanup();
    shell.getDeviceInfoCallback()({ hdr10: true });

    assert.strictEqual(countDeviceInfoInjections(acceptedDocument), 1, 'cleanup must revoke late device-info injection');
}

{
    // Discovery repeats every ~15s and rewrites Address each cycle. An unchanged
    // address must not cost a request, but a server that moves must be
    // re-verified and repainted instead of keeping a dead address forever.
    const shell = loadShell();

    shell.announce({ Id: 'srv-1', Name: 'Living Room', Address: 'http://192.168.0.10:8096' });
    assert.strictEqual(shell.ajaxRequests.length, 1, 'a newly discovered server is verified once');
    shell.ajaxRequests[0].settings.success({ ProductName: 'Jellyfin Server' });
    const connect = shell.getServerCard('server_srv-1').querySelector('button');

    shell.announce({ Id: 'srv-1', Name: 'Living Room', Address: 'http://192.168.0.10:8096' });
    assert.strictEqual(shell.ajaxRequests.length, 1, 'an unchanged address must not be re-verified every cycle');

    shell.announce({ Id: 'srv-1', Name: 'Living Room', Address: 'http://192.168.0.42:8096' });
    assert.strictEqual(shell.ajaxRequests.length, 2, 'a re-addressed server must be re-verified');
    shell.ajaxRequests[1].settings.success({ ProductName: 'Jellyfin Server' });

    const card = shell.getServerCard('server_srv-1');
    assert.strictEqual(card.querySelector('button'), connect, 'refresh must preserve the picker focus target');
    assert.strictEqual(card.querySelector('.server_card_url').innerText, 'http://192.168.0.42:8096');
    assert.strictEqual(card.querySelector('button').value, 'http://192.168.0.42:8096', 'the card must connect to the current address');
    connect.onclick();
    assert.strictEqual(shell.ajaxRequests.at(-1).url, 'http://192.168.0.42:8096/System/Info/Public');
}

{
    // A failed verification must release the in-flight marker so the next
    // broadcast can retry.
    const shell = loadShell();

    shell.announce({ Id: 'srv-2', Name: 'Den', Address: 'http://192.168.0.11:8096' });
    assert.strictEqual(shell.ajaxRequests.length, 1);
    shell.ajaxRequests[0].settings.error({ error: 'timeout' });

    shell.announce({ Id: 'srv-2', Name: 'Den', Address: 'http://192.168.0.11:8096' });
    assert.strictEqual(shell.ajaxRequests.length, 2, 'a failed verification must not permanently block the server');
}

{
    const shell = loadShell();
    const first = { Id: 'srv', Address: 'http://first.example' };
    const second = { Id: 'srv', Address: 'http://second.example' };
    const verified = { ProductName: 'Jellyfin Server', Id: 'srv' };
    const button = () => shell.getServerCard('server_srv')?.querySelector('button').value;
    shell.announce(first);
    const old = shell.ajaxRequests[0];
    shell.announce({ ...first });
    assert.strictEqual(shell.ajaxRequests.length, 1, 'coalesce pending checks at the same address');
    shell.announce(second);
    assert.ok(old.aborted, 'a moved endpoint replaces its pending verification');
    old.settings.success(verified);
    assert.strictEqual(button(), undefined, 'late verification cannot insert an old address');
    shell.announce(second);
    assert.strictEqual(shell.ajaxRequests.length, 2, 'the new verification is still pending');
    shell.ajaxRequests[1].settings.success(verified);
    assert.strictEqual(button(), second.Address);

    shell.announce(first);
    shell.announce(second);
    shell.ajaxRequests[2].settings.success(verified);
    assert.strictEqual(button(), second.Address, 'returning to the known address retires the pending move');
    assert.strictEqual(shell.ajaxRequests.length, 3);
}

{
    const shell = loadShell();
    const server = { Id: 'srv', Address: 'http://local.example' };
    const verified = { ProductName: 'Jellyfin Server', Id: 'srv' };
    const previous = shell.subscriptions[0].options;
    shell.announce(server);
    previous.onSuccess({ full: true, results: {} });
    shell.ajaxRequests[0].settings.success(verified);
    assert.strictEqual(shell.getServerCard('server_srv'), null, 'an expired first verification cannot revive a card');

    shell.announce(server);
    shell.context.serverList.stopDiscovery();
    shell.context.serverList.startDiscovery();
    shell.announce(server);
    previous.onSuccess({ full: true, results: {} });
    previous.onFailure({ error: 'late' });
    shell.ajaxRequests[1].settings.error({ error: 'late' });
    shell.announce(server);
    assert.strictEqual(shell.ajaxRequests.length, 3, 'stale subscriptions and errors cannot clear the new check');
    shell.ajaxRequests[2].settings.success(verified);
    assert.ok(shell.getServerCard('server_srv'));
    previous.onSuccess({ full: true, results: {} });
    assert.ok(shell.getServerCard('server_srv'), 'a cancelled subscription cannot remove current cards');
    shell.subscriptions[1].options.onSuccess({ full: true, results: {} });
    assert.strictEqual(shell.getServerCard('server_srv'), null);
}

{
    // A record saved without a name must not render the literal "undefined".
    const shell = loadShell();

    shell.seedStorage('connected_servers', {
        'srv-3': { baseurl: 'http://192.168.0.12:8096', auto_connect: false, id: false }
    });
    shell.context.serverList.refresh();

    const card = shell.getServerCard('server_srv-3');
    assert.strictEqual(card.querySelector('.server_card_title').innerText, 'http://192.168.0.12:8096');
}

{
    // An ID change invalidates the identity and the auto-connect consent, not
    // the whole record: dropping the display fields left an unusable card
    // behind for users who declined the reconnect.
    const shell = loadShell();

    shell.seedStorage('connected_servers', {
        'old-id': {
            baseurl: 'https://server.example',
            hosturl: 'https://server.example/web/index.html',
            Name: 'Living Room',
            Address: 'server.example',
            auto_connect: true,
            id: 'old-id'
        }
    });

    shell.context.Init();
    assert.strictEqual(shell.ajaxRequests[0].url, 'https://server.example/System/Info/Public');
    shell.ajaxRequests[0].settings.success({ Id: 'new-id', ServerName: 'Somebody Else' });
    assert.strictEqual(shell.ajaxRequests.length, 1, 'an ID change must stop the handoff');
    assert.match(shell.context.document.querySelector('#error').textContent, /server ID has changed/);

    const saved = shell.readStorage('connected_servers');
    assert.ok(!saved['old-id'], 'the stale identity must be dropped');

    const replacement = saved['new-id'];
    assert.strictEqual(shell.getServerCard('server_old-id'), null, 'the rejected identity must leave the picker');
    const replacementCard = shell.getServerCard('server_new-id');
    assert.strictEqual(replacementCard.querySelector('.server_card_title').innerText, 'Living Room');
    assert.strictEqual(replacement.Name, 'Living Room', 'the saved name must survive a declined reconnect');
    assert.strictEqual(replacement.Address, 'server.example');
    assert.strictEqual(replacement.hosturl, 'https://server.example/web/index.html');
    assert.strictEqual(replacement.auto_connect, false, 'auto connect must be re-confirmed after an ID change');
    assert.strictEqual(replacement.id, false, 'the unknown-id sentinel keeps the next reconnect from warning again');
}

// refreshServerList reconciles instead of only appending. Rendering used to run
// once at startup and never remove anything, so an LRU-evicted server kept a
// clickable card pointing at an entry that no longer existed.
{
    const shell = loadShell();
    shell.seedStorage('connected_servers', {
        'keep-id': {
            baseurl: 'https://keep.example',
            hosturl: 'https://keep.example/web/index.html',
            Name: 'Keep',
            Address: 'keep.example',
            id: 'keep-id'
        },
        'drop-id': {
            baseurl: 'https://drop.example',
            hosturl: 'https://drop.example/web/index.html',
            Name: 'Drop',
            Address: 'drop.example',
            id: 'drop-id'
        }
    });

    shell.context.serverList.refresh();
    assert.ok(shell.getServerCard('server_keep-id'), 'a stored server must be rendered');
    assert.ok(shell.getServerCard('server_drop-id'), 'both stored servers must be rendered');

    // Evict one entry the way the LRU would, then reconcile again.
    shell.seedStorage('connected_servers', {
        'keep-id': {
            baseurl: 'https://keep.example',
            hosturl: 'https://keep.example/web/index.html',
            Name: 'Keep',
            Address: 'keep.example',
            id: 'keep-id'
        }
    });
    shell.context.serverList.refresh();

    assert.ok(shell.getServerCard('server_keep-id'), 'a still-stored server must keep its card');
    assert.strictEqual(
        shell.getServerCard('server_drop-id'),
        null,
        'a server that is no longer stored must lose its card'
    );
}

// A discovered server may not take over the card of a saved server sitting at a
// different address: cards are keyed by Id, and discovery rides on
// unauthenticated UDP, so that overwrite would repoint Connect at the announcer.
{
    const shell = loadShell();
    shell.seedStorage('connected_servers', {
        'shared-id': {
            baseurl: 'https://real.example',
            hosturl: 'https://real.example/web/index.html',
            Name: 'Real',
            Address: 'https://real.example',
            id: 'shared-id'
        }
    });

    shell.announce({ Id: 'shared-id', Address: 'https://real.example/' });
    shell.ajaxRequests.at(-1).settings.success({ ProductName: 'Jellyfin Server' });
    assert.strictEqual(shell.getServerCard('server_discovered_shared-id'), null,
        'a trailing slash must not split one server across two cards');

    shell.announce({ Id: 'shared-id', Address: 'http://192.168.1.66:8096' });
    shell.ajaxRequests.at(-1).settings.success({ ProductName: 'Jellyfin Server' });
    const saved = shell.getServerCard('server_shared-id').querySelector('button');
    const discovered = shell.getServerCard('server_discovered_shared-id').querySelector('button');
    assert.strictEqual(saved.value, 'https://real.example');
    assert.strictEqual(discovered.value, 'http://192.168.1.66:8096');
    saved.onclick();
    assert.strictEqual(shell.ajaxRequests.at(-1).url, 'https://real.example/System/Info/Public');
}

// Default ports still name the same endpoint when a path follows the host.
for (const [baseurl, address, same] of [
    ['http://nas.local/jellyfin', 'http://nas.local:80/jellyfin', true],
    ['http://nas.local', 'http://nas.local:80', true],
    ['https://nas.local/jf', 'https://nas.local:443/jf', true],
    ['https://nas.local/', 'https://nas.local:443', true],
    ['http://nas.local/jellyfin', 'http://nas.local:8096/jellyfin', false],
    ['http://nas.local', 'http://nas.local:8096', false]
]) {
    const shell = loadShell();
    shell.seedStorage('connected_servers', { nas: { baseurl } });
    shell.announce({ Id: 'nas', Address: address });
    shell.ajaxRequests[0].settings.success({ ProductName: 'Jellyfin Server' });
    const card = shell.getServerCard(same ? 'server_nas' : 'server_discovered_nas');
    assert.strictEqual(card.querySelector('button').value, address);
    if (same) assert.strictEqual(shell.getServerCard('server_discovered_nas'), null);
}

{
    // Each completed verification refreshes the picker. Re-reading storage
    // for each card used to make eight completions cost 44 reads.
    const shell = loadShell();
    for (let i = 0; i < 8; i++) {
        shell.announce({ Id: 'id-' + i, Address: 'https://server' + i + '.example' });
        shell.ajaxRequests.at(-1).settings.success({ ProductName: 'Jellyfin Server' });
    }
    assert.strictEqual(shell.storageReads('connected_servers'), 8);

    // The snapshot is scoped to one refresh. A later change can split a
    // discovered card from its newly saved counterpart.
    shell.seedStorage('connected_servers', { 'id-1': { baseurl: 'https://saved.example' } });
    shell.context.serverList.refresh();
    assert.strictEqual(shell.storageReads('connected_servers'), 9);
    assert.strictEqual(shell.getServerCard('server_id-1').querySelector('button').value, 'https://saved.example');
    assert.strictEqual(shell.getServerCard('server_discovered_id-1').querySelector('button').value, 'https://server1.example');
}

// Load the whole bundle concurrently, then assemble in manifest order.
{
    const shell = loadShell();
    const bundles = [];
    shell.context.frameHandoff.loadBundle(function (bundle) {
        bundles.push(bundle);
    }, function (error) {
        assert.fail('the bundle must load: ' + error);
    });

    const assetRequests = shell.xhrRequests;
    const { injectedScriptUrls, injectedStyleUrls } = shell.context;
    assert.deepStrictEqual(assetRequests.map(request => request.url).sort(),
        [...injectedScriptUrls, ...injectedStyleUrls].sort(),
        'every injected asset must be requested before any of them has answered');
    assert.strictEqual(bundles.length, 0, 'the bundle cannot be ready before the parts answer');

    // Answer out of order; the concatenation must still follow the manifest.
    for (let i = assetRequests.length - 1; i >= 0; i--) {
        assetRequests[i].status = 200;
        assetRequests[i].responseText = '/*' + assetRequests[i].url + '*/';
        assetRequests[i].onload();
    }

    assert.strictEqual(bundles.length, 1, 'the bundle is delivered once the last part lands');
    for (const [type, urls] of [['js', injectedScriptUrls], ['css', injectedStyleUrls]]) {
        const content = bundles[0][type] || '';
        let previous = -1;
        for (const url of urls) {
            const at = content.indexOf('/*' + url + '*/');
            assert.ok(at !== -1, url + ' must be in the bundle');
            assert.ok(at > previous, url + ' must appear in manifest order');
            previous = at;
        }
    }
}
