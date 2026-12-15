/* global window */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime;
    var workers = new WeakMap();
    var latest = null;
    var PREVIEW = 'webos-ass-preview';
    var RESTORE = 'webos-ass-restore';
    // Opening two styles backed by a large WOFF2 took ~1.8 s on the G6.
    // Leave at least twice that much real time before the next subtitle.
    var MIN_LEAD_SECONDS = 4;
    var MAX_LEAD_SECONDS = 15;
    var SAMPLE_OFFSET_MS = 250;
    var MIN_OVERLAP = 8;

    // Octopus registers its listener before worker-init. Some engines
    // dispatch at-target listeners in registration order even for capture.
    function canInterceptReplies() {
        try {
            var target = new window.EventTarget();
            var delivered = false;
            var captured = false;
            target.addEventListener('message', function () { delivered = true; });
            target.addEventListener('message', function (event) {
                captured = true;
                event.stopImmediatePropagation();
            }, true);
            target.dispatchEvent(new window.Event('message'));
            return captured && !delivered;
        } catch (error) {
            return false;
        }
    }

    function supports(init) {
        return init.renderMode === 'wasm-blend' && init.renderOnDemand === false
            && init.preMain === true && !init.dropAllAnimations
            && /(^|\/)subtitles-octopus-worker\.js([?#]|$)/i.test(init.currentScript)
            && Array.isArray(init.fonts) && init.fonts.some(function (font) {
                return typeof font === 'string' && /\.woff2$/i.test(font.split(/[?#]/)[0]);
            });
    }

    // Only keep the timing of gaps that lead directly into a dense effect.
    // ASS events arrive in script order and may overlap or nest.
    function findWindows(events) {
        if (!Array.isArray(events) || events.length < MIN_OVERLAP) return [];
        var windows = [];
        var timeline = [];
        for (var i = 0; i < events.length; i++) {
            var event = events[i];
            if (!event || !Number.isFinite(event.Start) || !Number.isFinite(event.Duration)) return [];
            if (event.Duration > 0) timeline.push({ start: event.Start, end: event.Start + event.Duration });
        }
        timeline.sort(function (a, b) { return a.start - b.start; });
        var lastEnd = 0;
        for (var j = 0; j < timeline.length; j++) {
            var start = timeline[j].start;
            if (start - lastEnd >= MIN_LEAD_SECONDS * 1000) {
                var sample = start + SAMPLE_OFFSET_MS;
                var count = 0;
                for (var k = j; k < timeline.length && timeline[k].start <= sample; k++) {
                    if (timeline[k].end > sample) count++;
                }
                if (count >= MIN_OVERLAP) {
                    windows.push({ after: lastEnd / 1000, start: start / 1000, sample: sample / 1000 });
                }
            }
            lastEnd = Math.max(lastEnd, timeline[j].end);
        }
        return windows;
    }

    function detach(worker) {
        var state = workers.get(worker);
        if (!state) return;
        worker.removeEventListener('message', state.receive, true);
        workers.delete(worker);
        if (latest === state.stats) latest = null;
    }

    // A track change leaves the worker's message queue intact. Stop
    // scheduling immediately, but consume replies already owed to us.
    function retire(worker) {
        var state = workers.get(worker);
        if (!state) return;
        state.retired = true;
        state.windows = [];
        if (latest === state.stats) latest = null;
        if (!state.pending) detach(worker);
    }

    function attach(worker, post) {
        var state = {
            windows: [], previous: null, paused: false, rate: 1,
            pending: 0, retired: false, stats: { status: 'init' }
        };
        latest = state.stats;
        state.receive = function (event) {
            var data = event.data;
            if (!data) return;
            if (data.target === 'ready' && state.stats.status === 'init') {
                state.stats.status = 'scan';
                state.pending++;
                post.call(worker, { target: 'get-events' });
            } else if (data.target === 'get-events' && state.stats.status === 'scan') {
                // Octopus answers in request order without request IDs.
                event.stopImmediatePropagation();
                state.pending--;
                if (!state.retired) state.windows = findWindows(data.events);
                state.stats.status = state.windows.length ? 'armed' : 'skip';
            } else if (state.pending && data.target === 'canvas' && data.op === 'oneshot-result'
                && (data.iteration === PREVIEW || data.iteration === RESTORE)) {
                // Capture only our two private replies before the player can
                // display them or add them to its render-ahead cache.
                event.stopImmediatePropagation();
                state.pending--;
                if (data.iteration === PREVIEW) {
                    state.stats.status = Number.isFinite(data.spentTime) ? Math.round(data.spentTime) + 'ms' : 'done';
                }
            }
            if (state.retired && !state.pending) detach(worker);
        };
        workers.set(worker, state);
        worker.addEventListener('message', state.receive, true);
    }

    function observe(worker, message, post) {
        if (!message) return;
        if (message.target === 'worker-init') {
            retire(worker);
            if (!workers.has(worker) && supports(message) && canInterceptReplies()) attach(worker, post);
            return;
        }
        var state = workers.get(worker);
        if (!state || state.retired) return;
        // A player request queued before ready owns the first scan reply.
        if (message.target === 'destroy' || message.target === 'free-track'
            || message.target === 'set-track' || message.target === 'set-track-by-url'
            || (message.target === 'get-events' && state.stats.status === 'init')) {
            retire(worker);
            return;
        }
        if (message.target !== 'video') return;
        if (typeof message.isPaused === 'boolean') state.paused = message.isPaused;
        if (Number.isFinite(message.rate) && message.rate > 0) state.rate = message.rate;
        if (!state.windows.length) return;
        var now = message.currentTime;
        var previous = state.previous;
        var video = Runtime.findActiveVideo();
        if (state.paused || !Number.isFinite(now) || (video && (video.seeking || video.paused || video.ended))) {
            state.previous = null;
            return;
        }
        state.previous = now;
        // A track can be selected after the last ratechange notification.
        var rate = video && Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : state.rate;
        if (previous === null || now <= previous || now - previous > 0.75 * rate) return;

        for (var i = 0; i < state.windows.length; i++) {
            var gap = state.windows[i];
            var lead = (gap.start - now) / rate;
            if (lead > MAX_LEAD_SECONDS) break;
            if (previous <= gap.after || lead < MIN_LEAD_SECONDS) continue;
            state.windows.splice(i, 1);
            state.stats.status = 'busy';
            state.pending += 2;
            // Warm the actual fonts in this renderer. Queue a blank render
            // immediately afterwards to restore libass change detection.
            // Neither request advances the worker's video clock.
            post.call(worker, { target: 'oneshot-render', renderNow: true, lastRendered: gap.sample, iteration: PREVIEW });
            post.call(worker, { target: 'oneshot-render', renderNow: true, lastRendered: now, iteration: RESTORE });
            break;
        }
    }

    Runtime.define('subtitles.assWarmup', {
        observe: observe,
        detach: detach,
        status: function () { return latest ? latest.status : '-'; }
    });
})(window);
