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
    window.URL = class extends URL {
        static createObjectURL(blob) { blobs.set('blob:local', blob); return 'blob:local'; }
        static revokeObjectURL(url) { blobs.delete(url); }
    };
    window.Blob = Blob;
    window.AbortController = AbortController;
    const requests = [];
    window.fetch = (url, opts) => {
        requests.push([url, opts]);
        return respond ? respond(url, opts) : Promise.resolve(js(broken));
    };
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
        const { worker, blobs, events, requests, flushPromises } = setup();
        worker.postMessage(init, []);
        await flushPromises();
        assert.equal(worker.posted.length, 1);
        const [sent] = worker.posted;
        assert.equal(sent.glueUrl, 'blob:local', 'a broken module cannot be imported by the standalone worker');
        assert.equal(sent.wasmUrl, init.wasmUrl);
        assert.equal(sent._id, init._id);
        assert.equal(await blobs.get(sent.glueUrl).text(), bindings);
        assert.equal(requests.length, 1);
        assert.equal(requests[0][0], init.glueUrl);
        assert.equal(requests[0][1].redirect, 'error');
        events.dispatchEvent(new MessageEvent('message', { data: { _id: 1 } }));
        assert.equal(blobs.size, 1);
        events.dispatchEvent(new MessageEvent('message', { data: { type: 'initComplete', _id: 7 } }));
        assert.equal(blobs.size, 0, 'release the temporary module once it has been imported');
        const chunk = { type: 'appendPgs', data: new ArrayBuffer(4), sessionId: 'second' };
        worker.postMessage(chunk, [chunk.data]);
        assert.equal(worker.posted[1], chunk);
    }
    {
        const { worker, requests } = setup();
        const others = [
            { ...init, glueUrl: 'https://cdn.example/libbitsub.aabbccdd.js' },
            { ...init, wasmUrl: 'https://cdn.example/libbitsub_bg.aabbccdd.wasm' },
            { ...init, glueUrl: base + 'other.js' },
            { ...init, type: 'other' }
        ];
        for (const message of others) worker.postMessage(message);
        assert.deepEqual(worker.posted, others);
        assert.equal(requests.length, 0);
    }
    for (const respond of [
        async () => js(bindings),
        async () => js('import"core-js/modules/es.symbol.js";export default 1;'),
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
