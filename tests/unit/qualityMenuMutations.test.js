const assert = require('node:assert/strict');
const { loadInjectedRuntime } = require('../helpers/injectedRuntime');

function setup() {
    const runtime = loadInjectedRuntime();
    const menu = runtime.window.__JellyfinWebOSPatchRuntime.get('ui.qualityMenu');
    const picks = [];
    menu.init({ onQualitySelected: (value, source) => picks.push([value, source]) });
    const before = runtime.state.observers.length;
    menu.setObserverEnabled(true);
    const observer = runtime.state.observers[before];
    assert.ok(observer && !observer.disconnected);
    return { ...runtime, picks, menu, observer };
}

function countQueries(node, selector) {
    const original = node.querySelectorAll;
    let count = 0;
    node.querySelectorAll = function (query) {
        if (query === selector) count++;
        return original.call(this, query);
    };
    return () => count;
}

function added(node) {
    return { type: 'childList', target: node.parentNode, addedNodes: [node], removedNodes: [] };
}

function sheet(env, parent, labels) {
    const dialog = env.createElement('div', { className: 'actionSheet' });
    const scroller = env.createElement('div', { className: 'actionSheetScroller' });
    dialog.appendChild(scroller);
    parent.appendChild(dialog);
    const scans = countQueries(scroller, '.actionSheetMenuItem');
    function add(label) {
        const item = env.createElement('button', { className: 'actionSheetMenuItem' });
        const text = env.createElement('span', { className: 'actionSheetItemText', text: label });
        item.appendChild(text);
        scroller.appendChild(item);
        return text;
    }
    return { dialog, scroller, add, scans, texts: labels.map(add) };
}

{
    const env = setup();
    const section = env.document.body.appendChild(env.createElement('section'));
    const first = sheet(env, section, ['Auto', '3 Mbps', '2 Mbps', '1 Mbps']);
    const second = sheet(env, section, ['Auto', '800 Kbps', '500 Kbps']);
    const leaves = [...first.texts, ...second.texts];
    const searches = leaves.map(node => countQueries(node, '.actionSheet'));

    // Both sheets are visible through the parent insertion. Each label also
    // generated a separate record before the observer ran.
    env.observer.trigger([added(section), ...leaves.map(added)]);
    assert.deepEqual([first.scans(), second.scans()], [1, 1], 'scan each menu once in a delivery');
    assert.equal(searches.reduce((sum, count) => sum + count(), 0), 0, 'skip descendant searches on leaves');
    env.clock.tick(80);
    assert.deepEqual([first.scans(), second.scans()], [2, 2], 'keep one delayed recheck');
    assert.equal(first.scroller.children.length, 4);
    assert.equal(second.scroller.children.length, 3);

    // The first scan cannot permanently classify an unfinished menu.
    const cap = first.add('60 Mbps');
    env.observer.trigger([added(cap.parentNode), added(cap)]);
    assert.equal(first.scans(), 3);
    assert.equal(first.scroller.children.length, 9);
    first.texts[0].click();
    second.texts[2].click();
    assert.deepEqual(env.picks, [[0, 'action-sheet'], [500000, 'action-sheet']]);
}

{
    const env = setup();
    const menu = sheet(env, env.document.body, ['Auto', '20 Mbps', '']);
    env.observer.trigger([added(menu.dialog)]);
    // A late label can become readable without another element insertion.
    menu.texts[2].textContent = '60 Mbps';
    env.clock.tick(79);
    assert.equal(menu.scroller.children.length, 3);
    env.clock.tick(1);
    assert.equal(menu.scroller.children.length, 7);
}

{
    const env = setup();
    const low = sheet(env, env.document.body, ['Auto', '2 Mbps', '1 Mbps']);
    env.observer.trigger([added(low.dialog)]);
    env.menu.setObserverEnabled(false);
    env.clock.tick(100);
    assert.equal(low.scans(), 1, 'leaving playback cancels the pending recheck');

    const high = sheet(env, env.document.body, ['Auto', '100 Mbps', '60 Mbps', '20 Mbps']);
    let reads = 0;
    for (const item of high.scroller.children) {
        const { get } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(item), 'textContent');
        Object.defineProperty(item, 'textContent', { get() { reads++; return get.call(this); } });
    }
    env.menu.setObserverEnabled(true);
    assert.equal(reads, 4, 'reuse original labels for classification, deduplication and insertion order');
    assert.deepEqual(high.scroller.children.map(button => button.textContent),
        ['Auto', '120 Mbps', '100 Mbps', '95 Mbps', '80 Mbps', '60 Mbps', '20 Mbps']);

    const clones = high.scroller.children.filter(button => button.getAttribute('data-webos-added') === 'true');
    const searches = clones.map(node => countQueries(node, '.actionSheet'));
    const rechecks = countQueries(env.document, '.actionSheet');
    env.observer.trigger(clones.map(added));
    env.clock.tick(100);
    assert.equal(searches.reduce((sum, count) => sum + count(), 0), 0, 'skip our own inserted options');
    assert.equal(rechecks(), 0, 'our own insertions must not schedule a document scan');
    clones[0].firstChild.click();
    low.texts[1].click();
    assert.deepEqual(env.picks, [[120000000, 'action-sheet'], [2000000, 'action-sheet']],
        'reopening a cached dialog must not duplicate its click handler');
}

{
    const env = setup();
    const menu = sheet(env, env.document.body, ['Auto', '60 Mbps', '20 Mbps']);
    env.observer.trigger([added(menu.dialog)]);
    function replaceRows(labels) {
        const removedNodes = menu.scroller.children.slice();
        for (const row of removedNodes) menu.scroller.removeChild(row);
        const addedNodes = labels.map(label => menu.add(label).parentNode);
        env.observer.trigger([{ type: 'childList', target: menu.scroller, removedNodes, addedNodes }]);
        env.clock.tick(80);
    }
    replaceRows(['English', 'Chinese', 'Off']);
    menu.scroller.firstChild.click();
    assert.deepEqual(env.picks, [], 'a repurposed sheet must not report track clicks as quality changes');
    replaceRows(['Auto', '60 Mbps', '20 Mbps']);
    assert.deepEqual(menu.scroller.children.map(row => row.textContent),
        ['Auto', '120 Mbps', '100 Mbps', '95 Mbps', '80 Mbps', '60 Mbps', '20 Mbps']);
    menu.scroller.children[1].click();
    assert.deepEqual(env.picks, [[120000000, 'action-sheet']], 'handle one selection after rebuilding the menu');
}
