const assert = require('node:assert/strict');
const { loadInjectedRuntime } = require('../helpers/injectedRuntime');

const base = 'https://server.example/web/';
const init = {
    type: 'init', _id: 7,
    glueUrl: base + 'libbitsub.8a7aa499b53de92841a9.js',
    wasmUrl: base + 'libbitsub_bg.0aa4c8bdbfd1715b204a.wasm'
};
// Jellyfin 12.4 serves the WASM bindings as ESM with bare side-effect
// imports, even though the worker runs outside webpack's module resolver.
const bindings = 'export var PgsParser=function(){};export var VobSubParser=function(){};'
    + 'function __wbg_init(){}export{__wbg_init as default};';
const broken = 'import"core-js/modules/es.symbol.js";import \'core-js/modules/es.typed-array.map.js\';' + bindings;

function setup(respond) {
    const runtime = loadInjectedRuntime();
    const { window } = runtime;
    const script = runtime.createElement('script');
    script.src = base + 'htmlVideoPlayer-plugin.123.chunk.js';
    runtime.document.head.appendChild(script);
    runtime.state.xhrRequests[0].respond(200, 'console.debug("[libbitsub] pgs", event);');
    const blobs = new Map();
    let nextId = 0;
    window.URL = class extends URL {
        static createObjectURL(blob) {
            const url = 'blob:local-' + ++nextId;
            blobs.set(url, blob);
            return url;
        }
        static revokeObjectURL(url) { blobs.delete(url); }
    };
    window.Blob = Blob;
    window.AbortController = AbortController;
    const requests = [];
    if (respond) {
        window.fetch = (url, opts) => {
            requests.push([url, opts]);
            return respond(url, opts);
        };
    } else {
        // Exercise the complete webOS.js fetch wrapper on the real success path.
        runtime.respondToFetch(({ url, init }) => {
            requests.push([url, init]);
            return { bodyText: broken, contentType: 'application/javascript' };
        });
    }
    const worker = new window.Worker('blob:vendor');
    const events = new EventTarget();
    worker.addEventListener = events.addEventListener.bind(events);
    worker.removeEventListener = events.removeEventListener.bind(events);
    return { worker, blobs, events, requests, ...runtime };
}

function js(source) {
    return new Response(source, { headers: { 'Content-Type': 'application/javascript; charset=utf-8' } });
}

module.exports = async () => {
    {
        const { worker, blobs, events, requests, flushPromises, window } = setup();
        worker.postMessage(init, []);
        await flushPromises();
        const diagnostics = window.__JellyfinWebOSPatchRuntime.get('subtitles.runtime').getDiagnostics();
        assert.equal(diagnostics.libbitsubPatches.glue, 'ok');
        assert.equal(worker.posted.length, 1);
        const [sent] = worker.posted;
        assert.equal(sent.glueUrl, 'blob:local-1', 'a broken module cannot be imported by the standalone worker');
        assert.equal(sent.wasmUrl, init.wasmUrl);
        assert.equal(sent._id, init._id);
        assert.equal(await blobs.get(sent.glueUrl).text(), bindings);
        assert.equal(requests.length, 1);
        assert.equal(requests[0][0], init.glueUrl);
        assert.equal(requests[0][1].redirect, 'error');
        assert.equal(requests[0][1].mode, 'same-origin');
        assert.equal(requests[0][1].signal.aborted, false);
        events.dispatchEvent(new MessageEvent('message', { data: { _id: 1 } }));
        assert.equal(blobs.size, 1);
        events.dispatchEvent(new MessageEvent('message', { data: { type: 'initComplete', _id: 7 } }));
        assert.equal(blobs.size, 0, 'release the temporary module once it has been imported');
        const chunk = { type: 'appendPgs', data: new ArrayBuffer(4), sessionId: 'second' };
        worker.postMessage(chunk, [chunk.data]);
        assert.equal(worker.posted[1], chunk);
    }
    {
        const { worker, blobs, requests, events, flushPromises, clock, window, nativeShell } = setup();
        const subtitles = window.__JellyfinWebOSPatchRuntime.get('subtitles.runtime');
        nativeShell.updateMediaSession({ itemId: 'first' });
        subtitles.initWorkerInterception(); // A second init must not wrap the worker again.
        worker.postMessage(init);
        await flushPromises();
        const ass = new window.Worker('subtitles-octopus-worker.js');
        ass.postMessage({ target: 'worker-init', renderMode: 'wasm-blend' });
        const sample = { target: 'video', currentTime: 10, isPaused: false };
        ass.postMessage(sample);
        clock.tick(100);
        ass.postMessage(sample);
        assert.equal(ass.posted.at(-1).currentTime, 10.1);
        assert.equal(sample.currentTime, 10, 'hold the original clock for warmup');
        nativeShell.updateMediaSession({ itemId: 'next' });
        ass.postMessage(sample);
        assert.equal(ass.posted.at(-1), sample, 'a title switch clears the previous clock anchor');
        ass.terminate();
        assert.equal(requests.length, 1);
        assert.equal(blobs.size, 1, 'ASS cleanup must leave the pending libbitsub import alone');
        events.dispatchEvent(new MessageEvent('message', { data: { _id: init._id } }));
        assert.equal(blobs.size, 0);
        assert.equal(worker.posted.length, 1);
        assert.equal(subtitles.getDiagnostics().pgsRendererBackend, 'libbitsub');
    }
    {
        const { worker, requests } = setup();
        const others = [
            { ...init, glueUrl: 'https://cdn.example/libbitsub.aabbccdd.js' },
            { ...init, glueUrl: '//cdn.example/libbitsub.aabbccdd.js' },
            { ...init, wasmUrl: '//cdn.example/libbitsub_bg.aabbccdd.wasm' },
            { ...init, wasmUrl: 'https://cdn.example/libbitsub_bg.aabbccdd.wasm' },
            { ...init, glueUrl: base + 'other.js' },
            { ...init, type: 'other' }
        ];
        for (const message of others) worker.postMessage(message);
        assert.deepEqual(worker.posted, others);
        assert.equal(requests.length, 0);
    }
    {
        const { worker, blobs, flushPromises, requests, document } = setup();
        document.baseURI = 'https://server.example/proxy/web/';
        worker.postMessage({ ...init, glueUrl: './libbitsub.aabb.js', wasmUrl: '/proxy/web/libbitsub_bg.bbcc.wasm' });
        await flushPromises();
        assert.equal(requests[0]?.[0], 'https://server.example/proxy/web/libbitsub.aabb.js');
        assert.ok(blobs.has(worker.posted[0].glueUrl));
        assert.equal(worker.posted[0].wasmUrl, 'https://server.example/proxy/web/libbitsub_bg.bbcc.wasm',
            'the blob worker needs an absolute WASM URL');
    }
    {
        const { worker, blobs, flushPromises, events } = setup();
        worker.postMessage(init);
        await flushPromises();
        worker.postMessage({ ...init, _id: 8 });
        await flushPromises();
        assert.deepEqual([...blobs.keys()], [worker.posted[1].glueUrl], 'a retry must release the old URL');
        events.dispatchEvent(new MessageEvent('message', { data: { type: 'initComplete', _id: 7 } }));
        worker.terminate();
        assert.equal(blobs.size, 0, 'a stale reply cannot disconnect cleanup of the retry');
    }
    {
        let finish;
        let count = 0;
        const { worker, requests, flushPromises } = setup(() => ++count === 1
            ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(js(broken)));
        worker.postMessage(init);
        await flushPromises();
        worker.postMessage({ ...init, _id: 8 });
        await flushPromises();
        assert.ok(requests[0][1].signal.aborted, 'cancel a download superseded on the same worker');
        finish(js(broken));
        await flushPromises();
        assert.deepEqual(worker.posted.map(msg => msg._id), [8]);
    }
    {
        const { worker, blobs, flushPromises, clock } = setup();
        worker.postMessage(init);
        await flushPromises();
        clock.tick(31000);
        assert.equal(blobs.size, 0, 'revoke the URL even if a posted init never replies');
        assert.equal(worker.posted.length, 1, 'do not send a second init on import timeout');
    }
    for (const respond of [
        async () => js(bindings),
        async () => js('import"core-js/modules/es.symbol.js";export default 1;'),
        async () => js('import helper from "core-js/modules/unknown.js";' + broken),
        async () => new Response(broken, { headers: { 'Content-Type': 'text/plain' } }),
        async () => { throw new Error('offline'); }
    ]) {
        const { worker, blobs, flushPromises } = setup(respond);
        worker.postMessage(init);
        await flushPromises();
        assert.deepEqual(worker.posted, [init], 'pass through to the vendor on failure or unknown glue');
        assert.equal(blobs.size, 0);
    }
    {
        let finish;
        const { worker, blobs, flushPromises } = setup(() => new Promise(resolve => { finish = resolve; }));
        worker.postMessage(init);
        await flushPromises();
        worker.terminate();
        finish(js(broken));
        await flushPromises();
        assert.equal(worker.terminated, true);
        assert.equal(worker.posted.length, 0, 'a late download must not send init to a terminated worker');
        assert.equal(blobs.size, 0);
    }
    {
        let finish;
        const { worker, blobs, clock, flushPromises } = setup(() => new Promise(resolve => { finish = resolve; }));
        worker.postMessage(init);
        await flushPromises();
        clock.tick(29000); // before libbitsub expires the outstanding request at 30 s
        assert.deepEqual(worker.posted, [init], 'a stalled fetch must return control to the original loader');
        finish(js(broken));
        await flushPromises();
        assert.equal(worker.posted.length, 1);
        assert.equal(blobs.size, 0);
    }
    {
        const { worker, blobs, flushPromises } = setup();
        worker.postMessage(init);
        await flushPromises();
        assert.equal(blobs.size, 1);
        worker.terminate();
        assert.equal(blobs.size, 0, 'termination during module import must revoke its URL even without a reply');
    }
};
