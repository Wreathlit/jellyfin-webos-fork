const assert = require('node:assert/strict');
const { loadInjectedRuntime } = require('../helpers/injectedRuntime');

const runtime = loadInjectedRuntime();
const { window, document, clock, state, createElement } = runtime;
const settings = window.__JellyfinWebOSPatchRuntime.get('ui.settingsInjection');
const quality = window.__JellyfinWebOSPatchRuntime.get('ui.qualityMenu');
let patches = 0;
settings.init({
    patchNativeVideoQualitySelects() {
        patches++;
        quality.patchNativeSelects();
    }
});

const page = createElement('div');
const anchor = createElement('div', { className: 'checkboxContainer fldEnableDts' });
const wrapper = createElement('div', { className: 'selectContainer selectVideoInternetQuality' });
page.appendChild(anchor);
page.appendChild(createElement('div', { className: 'checkboxContainer' }));
page.appendChild(wrapper);
document.body.appendChild(page);

const before = new Set(state.observers.filter(observer => !observer.disconnected));
window.location.hash = '#/mypreferencesplayback';
window.dispatchEvent({ type: 'hashchange' });
clock.tick(1000);
const observers = state.observers.filter(observer => !before.has(observer) && !observer.disconnected);
assert.strictEqual(observers.length, 1, 'the settings route enables its child list observer');
const root = page.querySelector('.webos-settings-section-root');
assert.ok(root);

function change(target, addedNodes = [], removedNodes = []) {
    return { type: 'childList', target, addedNodes, removedNodes };
}

function deliver(...records) {
    observers[0].trigger(records);
    clock.tick(251);
}

patches = 0;
let queries = 0;
const querySelector = document.querySelector;
document.querySelector = function (selector) {
    queries++;
    return querySelector.call(this, selector);
};
for (let i = 0; i < 10; i++) {
    const toast = createElement('div');
    document.body.appendChild(toast);
    deliver(change(document.body, [toast]));
}
document.querySelector = querySelector;
assert.deepStrictEqual({ patches, queries }, { patches: 0, queries: 0 },
    'unrelated body changes must leave the mounted settings alone');

deliver(change(page, [root]), change(root, [root.firstChild]));
assert.strictEqual(patches, 0, 'mounting our own section must not trigger another pass');

// The server can populate a quality wrapper in stages. Its select and
// options need no special CSS classes of their own.
const select = createElement('select');
wrapper.appendChild(select);
deliver(change(root, [root.firstChild]), change(wrapper, [select]));
assert.ok(select.options.some(option => option.value === '120000000'), 'late select receives extra bitrates');
assert.strictEqual(patches, 1, 'mixed batches containing a native update are handled once');
const injected = select.options.slice();
deliver(change(select, injected));
assert.strictEqual(patches, 1, 'added webOS options must not trigger a feedback loop');
for (const option of injected) select.removeChild(option);
const native = createElement('option');
native.value = '60000000';
select.appendChild(native);
deliver(change(select, [native], injected));
assert.ok(select.options.some(option => option.value === '120000000'), 'a rebuild restores dropped options');
assert.strictEqual(patches, 2);

const nativeSection = createElement('section');
page.appendChild(nativeSection);
deliver(change(page, [nativeSection]));
assert.strictEqual(root.nextSibling, null, 'late native sections go before the webOS controls');
const afterMove = patches;
deliver(change(page, [], [root]), change(page, [root]));
assert.strictEqual(patches, afterMove, 'moving the section must not start a second refresh');

// A filename hint can hide the legacy PGS group long before the script
// download completes. Only a successful inspection can undo that hint.
for (const body of ['var noop=1;', 'createPgsRenderer();getRendererModeByPlatform();', null]) {
    const script = createElement('script');
    script.src = 'https://server.example/web/libbitsub.' + state.xhrRequests.length + '.chunk.js';
    document.head.appendChild(script);
    clock.tick(1000);
    assert.strictEqual(root.querySelector('.webos-settings-group-pgs'), null);
    state.xhrRequests.at(-1).respond(body ? 200 : 500, body || '');
    clock.tick(300);
    assert.strictEqual(!!root.querySelector('.webos-settings-group-pgs'), !!body,
        'a late inspection must reconcile controls with the detected backend');
}

page.removeChild(root);
deliver(change(page, [], [root]));
assert.ok(page.querySelector('.webos-settings-section-root'), 'a removed settings section is remounted');
const group = createElement('div');
group.appendChild(page);
deliver(change(document.body, [], [page]));
assert.strictEqual(document.querySelector('.webos-settings-section-root'), null);
document.body.appendChild(group);
deliver(change(document.body, [group]));
assert.ok(page.querySelector('.webos-settings-section-root'), 'nested anchors are found in a replacement view');
page.classList.add('hide');
const visible = createElement('div');
const inner = createElement('div');
inner.appendChild(createElement('div', { className: 'checkboxContainer fldEnableDts' }));
visible.appendChild(inner);
document.body.appendChild(visible);
deliver(change(document.body, [visible]));
const section = inner.querySelector('.webos-settings-section-root');
assert.ok(section, 'an older hidden page must not capture the controls');
assert.strictEqual(page.querySelector('.webos-settings-section-root'), null);
const laterFields = createElement('div');
laterFields.appendChild(createElement('div', { className: 'inputContainer' }));
laterFields.appendChild(createElement('div', { className: 'selectContainer' }));
visible.appendChild(laterFields);
deliver(change(visible, [laterFields]));
assert.strictEqual(section.parentNode, visible, 'only native controls count when choosing the completed form');
assert.strictEqual(section.nextSibling, null);
visible.classList.add('hide');
window.location.hash = '#/home';
window.dispatchEvent({ type: 'hashchange' });
clock.tick(1000);
assert.ok(observers[0].disconnected, 'a cached hidden view releases its observer');
