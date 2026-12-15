const assert = require('node:assert/strict');
const { loadInjectedRuntime } = require('../helpers/injectedRuntime');

// The real worker returns script order, which need not be timestamp order.
function cluster(start) {
    return Array.from({ length: 12 }, (_, i) => ({
        Start: start + (11 - i) * 20, Duration: 1000, Style: i % 2
    }));
}

function player(overrides, registrationOrder = true, beforeReady, script = 'subtitles-octopus-worker.js') {
    const runtime = loadInjectedRuntime();
    runtime.window.Event = class {
        constructor(type) { this.type = type; }
        stopImmediatePropagation() { this.stopped = true; }
    };
    runtime.window.EventTarget = class {
        listeners = [];
        addEventListener(type, fn, capture) {
            const entry = { type, fn };
            if (!registrationOrder && capture) this.listeners.unshift(entry);
            else this.listeners.push(entry);
        }
        removeEventListener(type, fn) {
            this.listeners = this.listeners.filter(item => item.type !== type || item.fn !== fn);
        }
        dispatchEvent(event) {
            for (const { type, fn } of this.listeners.slice()) {
                if (type === event.type) fn(event);
                if (event.stopped) break;
            }
        }
    };
    const events = new runtime.window.EventTarget();
    const Worker = runtime.window.Worker;
    Worker.prototype.addEventListener = events.addEventListener.bind(events);
    Worker.prototype.removeEventListener = events.removeEventListener.bind(events);
    const worker = new Worker(script);
    // Octopus subscribes before posting worker-init.
    const seen = [];
    worker.addEventListener('message', event => seen.push(event.data));
    function reply(data) {
        const event = new runtime.window.Event('message');
        event.data = data;
        events.dispatchEvent(event);
        return !seen.includes(data);
    }
    worker.postMessage({
        target: 'worker-init', renderMode: 'wasm-blend', renderOnDemand: false, preMain: true,
        currentScript: 'https://server.example/web/libraries/subtitles-octopus-worker.js',
        fonts: ['https://server.example/FallbackFont/Fonts/Example.woff2?version=2'],
        ...overrides
    });
    if (beforeReady) beforeReady(worker);
    reply({ target: 'ready' });
    function video(currentTime, extra) {
        runtime.clock.tick(200);
        worker.postMessage({ target: 'video', currentTime, ...extra });
    }
    function track(events) { reply({ target: 'get-events', events }); }
    function shots() { return worker.posted.filter(msg => msg.target === 'oneshot-render'); }
    return { runtime, worker, reply, video, track, shots, events };
}

for (const registrationOrder of [true, false]) {
    const { worker, reply, video, shots } = player({}, registrationOrder, null,
        'https://server.example/web/subtitles-octopus-worker.js?v=4.2');
    assert.equal(worker.posted.length, 2, 'warmup also runs on G6 with registration-order dispatch');
    assert.ok(reply({ target: 'get-events', events: cluster(20000) }));
    video(11);
    video(11.2);
    assert.equal(shots().length, 2);
    for (const msg of shots()) {
        assert.ok(reply({ target: 'canvas', op: 'oneshot-result', iteration: msg.iteration }));
    }
    assert.equal(reply({ target: 'canvas', op: 'oneshot-result', iteration: 7 }), false);
}

{
    const { worker, events, runtime } = player({}, false, null, 'unrelated.js');
    assert.equal(worker.posted.length, 1, 'an init payload alone cannot authorize an unrelated worker');
    assert.equal(events.listeners.length, 1);
    class Child extends runtime.window.Worker {}
    const child = new Child('blob:vendor');
    assert.ok(child instanceof Child && child instanceof runtime.window.Worker);
    assert.equal(child.scriptUrl, 'blob:vendor');
    assert.equal(events.listeners.length, 1, 'do not install ASS listeners on other workers');
}

{
    const { worker, reply } = player();
    worker.postMessage({ target: 'get-events' });
    assert.ok(reply({ target: 'get-events', events: cluster(20000) }), 'consume the private scan response');
    assert.equal(reply({ target: 'get-events', events: [] }), false, 'deliver the later player request');
    const early = player({}, false, w => w.postMessage({ target: 'get-events' }));
    assert.equal(early.worker.posted.length, 2, 'avoid competing with an earlier player request');
    assert.equal(early.reply({ target: 'get-events', events: [] }), false);
}

for (const target of ['free-track', 'set-track', 'set-track-by-url', 'destroy', 'worker-init']) {
    const { worker, events, reply, track, video, shots } = player();
    track(cluster(20000));
    video(11);
    video(11.2);
    assert.equal(shots().length, 2);
    worker.postMessage({ target });
    for (const msg of shots()) {
        assert.ok(reply({ target: 'canvas', op: 'oneshot-result', iteration: msg.iteration }),
            'still suppress private frames after ' + target);
    }
    assert.equal(events.listeners.length, 1, 'only the player listener remains after both replies');
}

{
    const { worker, events, reply } = player();
    worker.postMessage({ target: 'free-track' });
    assert.ok(reply({ target: 'get-events', events: cluster(20000) }), 'drain a scan after closing a track');
    assert.equal(events.listeners.length, 1);
}

{
    const { worker, track, video, shots, reply } = player();
    assert.ok(worker.posted.some(m => m.target === 'get-events'), 'inspect the initialized ASS timeline');
    track([...cluster(20000), { Start: 0, Duration: 10000 }]);
    video(9.5, { isPaused: false });
    video(9.7);
    assert.equal(shots().length, 0, 'no work while a subtitle is visible');
    video(11);
    assert.equal(shots().length, 0, 'a seek alone must not start a long render');
    video(11.2);
    const [preview, restore] = shots();
    assert.equal(shots().length, 2);
    assert.ok(preview.renderNow && preview.lastRendered >= 20.22 && preview.lastRendered < 21,
        'sample inside overlapping styles, in seconds');
    assert.ok(restore.renderNow && restore.lastRendered === 11.2,
        'restore the blank interval before normal change detection resumes');
    const frame = { target: 'canvas', op: 'oneshot-result', spentTime: 900 };
    assert.equal(reply({ ...frame, iteration: 4 }), false, 'do not swallow regular prerender replies');
    assert.equal(reply({ target: 'canvas', op: 'renderCanvas' }), false);
    for (const msg of shots()) {
        assert.ok(reply({ ...frame, iteration: msg.iteration }), 'private frames must never reach the canvas');
    }
    video(11.4);
    video(10.9);
    video(11.1);
    assert.equal(shots().length, 2, 'reuse the warmed styles across seeks');
}

{
    const { worker, track, video, shots } = player();
    track(cluster(20000));
    video(11, { isPaused: false });
    video(11);
    assert.ok(worker.posted.filter(m => m.target === 'video').at(-1).currentTime > 11,
        'the time-sync fix smooths out a repeated media sample');
    assert.equal(shots().length, 0, 'a predicted clock advance must not start a preview while playback is stalled');
    video(11.4);
    assert.equal(shots().length, 2, 'the candidate remains available when the media clock advances');
}

for (const flag of ['paused', 'ended', 'seeking']) {
    const { runtime, track, video, shots } = player();
    const element = runtime.createElement('video');
    element[flag] = true;
    runtime.document.body.appendChild(element);
    track(cluster(20000));
    video(11);
    video(11.2);
    assert.equal(shots().length, 0, 'ignore video clock updates while ' + flag);
    element[flag] = false;
    video(11.4, { isPaused: false });
    assert.equal(shots().length, 0, 'wait for two playing samples after ' + flag);
    video(11.6);
    assert.equal(shots().length, 2);
}

{
    const { runtime, track, video, shots } = player();
    const element = runtime.createElement('video');
    element.playbackRate = 2;
    runtime.document.body.appendChild(element);
    track(cluster(20000));
    video(14, { isPaused: false });
    video(14.4);
    assert.equal(shots().length, 0, 'a track opened at 2x has under four real seconds before the effect');
}

{
    const { track, video, shots, reply } = player();
    track([...cluster(50000), ...cluster(20000)]);
    video(1, { isPaused: false });
    video(1.2);
    assert.equal(shots().length, 0, 'do not render a distant effect at startup');
    video(11);
    video(11.2);
    for (const msg of shots()) {
        reply({ target: 'canvas', op: 'oneshot-result', iteration: msg.iteration, spentTime: 5 });
    }
    video(40);
    video(40.2);
    assert.equal(shots().length, 4, 'warm a later group independently of an earlier one');
    assert.ok(shots()[2].lastRendered > 50);
}

for (const options of [
    { renderOnDemand: true }, { renderMode: 'lossy' }, { fonts: ['font.ttf'] },
    { currentScript: 'different-worker.js' }, { dropAllAnimations: true }
]) {
    const { worker, events } = player(options);
    assert.equal(worker.posted.length, 1, 'other modes and fonts must keep their original protocol');
    assert.equal(events.listeners.length, 1, 'remove the early listener for unsupported configurations');
}

for (const events of [
    [{ Start: 20000, Duration: 700 }],
    [...cluster(20000), { Start: 0, Duration: 19300 }],
    [...cluster(20000), { Start: 10000, Duration: 15000 }, { Start: 12000, Duration: 100 }],
    Array.from({ length: 30 }, (_, i) => ({ Start: 20000 + 10 * i, Duration: 9 }))
]) {
    const { track, video, shots } = player();
    track(events);
    video(13, { isPaused: false });
    video(13.2);
    assert.equal(shots().length, 0, 'require real overlap and an empty lead-in');
}

{
    const { track, video, shots } = player();
    track(cluster(20000));
    video(10, { isPaused: true });
    video(10.2);
    video(15, { isPaused: false, rate: 2 });
    video(15.4);
    video(19, { rate: 1 });
    video(19.2);
    assert.equal(shots().length, 0, 'skip paused playback and short real-time gaps');
}

for (const action of ['terminate', 'destroy', 'free-track', 'set-track', 'set-track-by-url']) {
    const { track, video, shots, worker } = player();
    if (action === 'terminate') worker.terminate();
    else worker.postMessage({ target: action });
    track(cluster(20000));
    video(13, { isPaused: false });
    video(13.2);
    assert.equal(shots().length, 0, 'ignore late results after ' + action);
}
