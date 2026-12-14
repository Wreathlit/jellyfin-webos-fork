const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { BUNDLE_FILES, loadInjectedRuntime } = require('../helpers/injectedRuntime');
const { extractArray } = require('../../tools/extract-array');

const root = path.resolve(__dirname, '..', '..');

// The harness is only worth trusting to the extent it resembles the TV. These
// assertions guard the places where a drift would not fail anything -- it would
// just quietly make every other test exercise a different runtime.

// BUNDLE_FILES is a hand-copy of the injection manifest in frontend/js/index.js.
// If a module is added there and not here, the harness loads an incomplete
// bundle; webOS.js degrades gracefully when a module is missing, so nothing
// warns and every "end-to-end" test silently covers the wrong thing.
{
    const indexSource = fs.readFileSync(path.join(root, 'frontend', 'js', 'index.js'), 'utf8');
    const manifest = extractArray(indexSource, 'injectedScriptUrls')
        .map((url) => 'frontend/' + url);

    assert.deepStrictEqual(
        BUNDLE_FILES,
        manifest,
        'the harness bundle list must match injectedScriptUrls exactly, in order'
    );
}

// webOS.js skips the whole ASS interception when window.Worker is absent, and
// the harness used to have no Worker at all -- so that path never ran.
{
    const runtime = loadInjectedRuntime();
    assert.strictEqual(
        typeof runtime.window.Worker,
        'function',
        'the harness must provide a Worker so the ASS interception installs'
    );

    const worker = new runtime.window.Worker('https://server.example/libass.js');
    assert.strictEqual(
        runtime.state.workers.length,
        1,
        'constructed workers must be observable from tests'
    );

    // Messages must reach the real worker, patched or not: an interception that
    // swallowed them would break subtitles rather than fix their timing.
    worker.postMessage({ target: 'worker-init', renderMode: 'wasm-blend', targetFps: 24 });
    assert.strictEqual(worker.posted.length, 1, 'the interception must forward messages through');
    assert.strictEqual(worker.posted[0].target, 'worker-init');
}

// The fetch stub used to resolve 200 + JSON unconditionally, which made every
// error path in the runtime unreachable from a test.
{
    const runtime = loadInjectedRuntime();

    runtime.respondToFetch(() => ({ status: 503, body: { error: 'down' } }));
    const failing = runtime.window.fetch('https://server.example/System/Info/Public');

    runtime.respondToFetch(() => ({ reject: 'Failed to fetch' }));
    const rejecting = runtime.window.fetch('https://server.example/System/Info/Public');

    module.exports = (async function () {
        const response = await failing;
        assert.strictEqual(response.status, 503, 'the stub must be able to report a non-2xx status');
        assert.strictEqual(response.ok, false);

        let rejected = null;
        try {
            await rejecting;
        } catch (error) {
            rejected = error;
        }
        assert.ok(rejected, 'the stub must be able to reject like a network failure');

        const runtime2 = loadInjectedRuntime();
        runtime2.respondToFetch(() => ({ bodyText: 'not json at all', contentType: 'text/html' }));
        const html = await runtime2.window.fetch('https://server.example/System/Info/Public');
        let parseError = null;
        try {
            await html.json();
        } catch (error) {
            parseError = error;
        }
        assert.ok(parseError, 'json() must reject on a body that is not JSON, as the browser does');
    })();
}

// Feature handling is registry-driven now: load, save and the override
// broadcast all walk core.features rather than repeating the list. The one
// remaining hand-written piece is the accessor table in webOS.js that maps a
// key to the variable holding it, so assert every registered boolean has one --
// a definition without an accessor would persist nowhere and broadcast as
// undefined.
{
    const runtime = loadInjectedRuntime();
    const registry = runtime.window.__JellyfinWebOSPatchRuntime.get('core.features');
    assert.ok(registry, 'core.features must register');

    const definitions = registry.getBooleanDefinitions();
    assert.ok(definitions.length > 0, 'there must be boolean features to check');

    // The accessor table is internal, so observe it through the broadcast the
    // bundle emits at load. This used to clear state.messages first and then
    // call AppHost.init(), which posts only 'AppHost.init' -- so `overrides` was
    // always empty and the whole loop below never ran.
    const overrides = runtime.state.messages.filter(function (message) {
        return message && message.type === 'WebOS.featureOverrides';
    });
    assert.strictEqual(
        overrides.length,
        1,
        'the bundle must broadcast the feature overrides exactly once at load'
    );

    const payload = overrides[0].data;
    for (const definition of definitions) {
        assert.strictEqual(
            typeof payload[definition.key],
            'boolean',
            definition.key + ' must reach the override payload as a boolean'
        );
    }

    assert.deepStrictEqual(
        runtime.state.warnings.filter(function (warning) {
            return String(warning).indexOf('no webOS.js accessor') !== -1;
        }),
        [],
        'every registered feature must have an accessor in webOS.js'
    );
}

// Every registered boolean feature must render a checkbox in its settings group
// with its registry title/description, and toggling it must persist to
// localStorage and broadcast WebOS.featureOverrides. Also verify legacy PGS
// settings hide once libbitsub is detected from a script bundle.
{
    const runtime = loadInjectedRuntime();
    const registry = runtime.window.__JellyfinWebOSPatchRuntime.get('core.features');
    const definitions = registry.getBooleanDefinitions();
    const doc = runtime.window.document;

    const settingsPage = doc.createElement('div');
    const anchor1 = doc.createElement('div');
    anchor1.className = 'checkboxContainer fldEnableDts';
    const anchor2 = doc.createElement('div');
    anchor2.className = 'checkboxContainer';
    const anchor3 = doc.createElement('div');
    anchor3.className = 'selectContainer';
    settingsPage.appendChild(anchor1);
    settingsPage.appendChild(anchor2);
    settingsPage.appendChild(anchor3);
    doc.body.appendChild(settingsPage);

    runtime.window.location.hash = '#/mypreferencesplayback';
    runtime.window.dispatchEvent({ type: 'hashchange' });
    runtime.clock.tick(500);

    const rootSection = doc.querySelector('.webos-settings-section-root');
    assert.ok(rootSection, 'playback settings injection must mount .webos-settings-section-root');

    for (const definition of definitions) {
        const groupEl = rootSection.querySelector('.webos-settings-group-' + definition.group);
        assert.ok(groupEl, 'settings group must exist for ' + definition.key + ' (' + definition.group + ')');

        const controlContainers = groupEl.querySelectorAll('.webos-settings-control');
        const matched = controlContainers.find(function (container) {
            const labelSpan = container.querySelector('span');
            return labelSpan && labelSpan.textContent === definition.title;
        });
        assert.ok(matched, definition.key + ' must render a checkbox container using its registry title');

        const descriptionEl = matched.querySelector('.checkboxFieldDescription');
        assert.strictEqual(
            descriptionEl && descriptionEl.textContent,
            definition.description,
            definition.key + ' description must come from core.features'
        );

        const checkbox = matched.querySelector('input');
        assert.ok(checkbox, definition.key + ' must render an input checkbox');
        assert.strictEqual(
            checkbox.checked,
            definition.defaultValue,
            definition.key + ' initial checkbox state must match defaultValue'
        );
        assert.strictEqual(
            checkbox.getAttribute('data-webos-init'),
            'true',
            definition.key + ' checkbox must be wired on injection'
        );

        const toggledValue = !definition.defaultValue;
        runtime.state.messages.length = 0;
        checkbox.checked = toggledValue;
        checkbox.dispatchEvent({ type: 'change' });

        assert.strictEqual(
            runtime.window.localStorage.getItem(definition.storageKey),
            toggledValue ? 'true' : 'false',
            definition.key + ' toggle must persist to its registered storageKey'
        );

        const broadcasts = runtime.state.messages.filter(function (message) {
            return message && message.type === 'WebOS.featureOverrides';
        });
        assert.strictEqual(
            broadcasts.length,
            1,
            definition.key + ' toggle must broadcast WebOS.featureOverrides'
        );
        assert.strictEqual(
            broadcasts[0].data[definition.key],
            toggledValue,
            definition.key + ' broadcast payload must reflect the toggled value'
        );
    }

    // Confirming libbitsub from a fetched script bundle must hide the legacy
    // PGS settings group.
    const script = doc.createElement('script');
    script.src = 'https://server.example/web/htmlVideoPlayer.chunk.js';
    doc.head.appendChild(script);
    const xhr = runtime.state.xhrRequests.find(function (req) {
        return String(req.url).indexOf('htmlVideoPlayer') !== -1;
    });
    assert.ok(xhr, 'htmlVideoPlayer script must be fetched for inspection');
    xhr.respond(200, 'console.debug("[libbitsub] pgs", e);');
    runtime.clock.tick(500);

    assert.strictEqual(
        rootSection.querySelector('.webos-settings-group-pgs'),
        null,
        'legacy PGS settings group must be removed once libbitsub is detected'
    );

    // One loop creates and wires all registered boolean checkboxes.
    const source = fs.readFileSync(path.join(root, 'frontend', 'js', 'injected', 'ui', 'settingsInjection.js'), 'utf8');
    assert.strictEqual(
        source.split('checkbox.getAttribute(\'data-webos-init').length - 1,
        1,
        'checkbox wiring must happen in exactly one place (the sliders keep their own)'
    );
}
