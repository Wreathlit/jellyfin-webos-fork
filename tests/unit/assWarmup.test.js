const assert = require('node:assert/strict');
const { loadInjectedRuntime } = require('../helpers/injectedRuntime');

// The real worker returns script order, which need not be timestamp order.
function cluster(start) {
    return Array.from({ length: 12 }, (_, i) => ({
        Start: start + (11 - i) * 20, Duration: 1000, Style: i % 2
    }));
}

function player(overrides) {
    const runtime = loadInjectedRuntime();
    const worker = new runtime.window.Worker('subtitles-octopus-worker.js');
    const listeners = new Set();
    worker.addEventListener = (type, listener, capture) => {
        if (type === 'message' && capture) listeners.add(listener);
    };
    worker.removeEventListener = (type, listener, capture) => {
        if (type === 'message' && capture) listeners.delete(listener);
    };
    function reply(data) {
        let hidden = false;
        for (const fn of listeners) fn({ data, stopImmediatePropagation() { hidden = true; } });
        return hidden;
    }
    worker.postMessage({
        target: 'worker-init', renderMode: 'wasm-blend', renderOnDemand: false, preMain: true,
        currentScript: 'https://server.example/web/libraries/subtitles-octopus-worker.js',
        fonts: ['https://server.example/FallbackFont/Fonts/Example.woff2?version=2'],
        ...overrides
    });
    reply({ target: 'ready' });
    function video(currentTime, extra) {
        runtime.clock.tick(200);
        worker.postMessage({ target: 'video', currentTime, ...extra });
    }
    function track(events) { reply({ target: 'get-events', events }); }
    function shots() { return worker.posted.filter(msg => msg.target === 'oneshot-render'); }
    return { worker, reply, video, track, shots };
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
    const { worker } = player(options);
    assert.equal(worker.posted.length, 1, 'other modes and fonts must keep their original protocol');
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
