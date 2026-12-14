/* global window, document */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime = window.__JellyfinWebOSPatchRuntime || {};
    var createManagedObserver = Runtime.createManagedObserver;
    var isNodeConnected = Runtime.isNodeConnected;

    var HEADER_PIN_INTERVAL = 12000; // fallback heartbeat only; scroll/resize/hashchange drive normal updates
    var MIN_HEADER_HEIGHT = 72;
    var HEADER_MEASURE_INTERVAL = 1500;
    // Blink round-trips an inline transform through the CSSOM, so a value set as
    // 'translateY(0)' reads back as 'translateY(0px)'. The pin check compared
    // against the literal it had just written and so never matched: every header
    // attribute mutation looked like the pin had been undone, which reset
    // lastHeaderMeasureTs and forced a fresh offsetHeight measurement, defeating
    // HEADER_MEASURE_INTERVAL entirely. The neighbouring top/left/right checks
    // already read back the '0px' form; this one did not. Read tolerantly, since
    // a serializer that keeps the unitless form is equally valid.
    var HEADER_PINNED_TRANSFORM = 'translateY(0px)';

    var headerPinTimer = null;
    var headerPinningInitialized = false;
    var headerPinScheduled = false;
    var cachedHeaderElement = null;
    var lastHeaderMeasureTs = 0;
    var isPlayingCallback = function () { return false; };

    function getHeaderElement() {
        if (isNodeConnected(cachedHeaderElement)) {
            return cachedHeaderElement;
        }

        cachedHeaderElement = document.querySelector('.skinHeader')
            || document.querySelector('.appHeader')
            || document.querySelector('.headerTabs');
        return cachedHeaderElement;
    }

    function isHeaderPinnedTransform(value) {
        return value === HEADER_PINNED_TRANSFORM || value === 'translateY(0)';
    }

    function headerNeedsPinnedRefresh(header) {
        if (!header || !header.classList || !header.style) {
            return true;
        }

        return header.classList.contains('hide')
            || header.classList.contains('hidden')
            || header.classList.contains('skinHeader-hidden')
            || header.style.position !== 'fixed'
            || !isHeaderPinnedTransform(header.style.transform)
            || header.style.opacity === '0'
            || header.style.visibility === 'hidden';
    }

    function forceHeaderPinned() {
        if (isPlayingCallback() || !document.body) {
            return;
        }

        var header = getHeaderElement();
        if (!header) {
            cachedHeaderElement = null;
            return;
        }

        header.classList.remove('hide');
        header.classList.remove('hidden');
        header.classList.remove('skinHeader-hidden');
        if (header.style.position !== 'fixed') {
            header.style.position = 'fixed';
        }
        if (header.style.top !== '0px') {
            header.style.top = '0';
        }
        if (header.style.left !== '0px') {
            header.style.left = '0';
        }
        if (header.style.right !== '0px') {
            header.style.right = '0';
        }
        if (header.style.zIndex !== '9999') {
            header.style.zIndex = '9999';
        }
        if (!isHeaderPinnedTransform(header.style.transform)) {
            header.style.transform = HEADER_PINNED_TRANSFORM;
        }
        if (header.style.opacity !== '1') {
            header.style.opacity = '1';
        }
        if (header.style.visibility !== 'visible') {
            header.style.visibility = 'visible';
        }

        var now = Date.now();
        var currentOffset = document.documentElement.style.getPropertyValue('--webos-header-offset');
        var shouldMeasure = !currentOffset || (now - lastHeaderMeasureTs) >= HEADER_MEASURE_INTERVAL;
        var headerOffset = currentOffset;

        if (shouldMeasure) {
            var headerHeight = header.offsetHeight || MIN_HEADER_HEIGHT;
            if (headerHeight < MIN_HEADER_HEIGHT) {
                headerHeight = MIN_HEADER_HEIGHT;
            }
            headerOffset = headerHeight + 'px';
            lastHeaderMeasureTs = now;
        }

        if (!headerOffset) {
            headerOffset = MIN_HEADER_HEIGHT + 'px';
        }

        if (document.documentElement.style.getPropertyValue('--webos-header-offset') !== headerOffset) {
            document.documentElement.style.setProperty('--webos-header-offset', headerOffset);
        }
        if (document.body.style.paddingTop !== 'var(--webos-header-offset)') {
            document.body.style.paddingTop = 'var(--webos-header-offset)';
        }
    }

    function scheduleForcePinned() {
        if (headerPinScheduled) {
            return;
        }

        headerPinScheduled = true;
        var callback = function () {
            headerPinScheduled = false;
            forceHeaderPinned();
        };

        if (window.requestAnimationFrame) {
            window.requestAnimationFrame(callback);
        } else {
            setTimeout(callback, 16);
        }
    }

    function updateHeartbeat() {
        var shouldRun = !isPlayingCallback() && !!document.body;

        if (!shouldRun) {
            if (headerPinTimer) {
                clearInterval(headerPinTimer);
                headerPinTimer = null;
            }
            return;
        }

        if (!headerPinTimer) {
            headerPinTimer = setInterval(scheduleForcePinned, HEADER_PIN_INTERVAL);
        }
    }

    // alwaysReconnect: the header element is replaced as jellyfin-web navigates,
    // so every enable re-resolves the targets rather than staying bound to a
    // node that has left the document. getTargets expresses the two-tier
    // arrangement (the header plus its parent, or the body when there is no
    // header yet) that this observer used to open-code.
    var headerPinObserver = createManagedObserver({
        alwaysReconnect: true,
        getTargets: function () {
            var header = getHeaderElement();
            if (header) {
                var targets = [{
                    target: header,
                    config: { attributes: true, attributeFilter: ['class', 'style'] }
                }];
                if (header.parentNode) {
                    targets.push({ target: header.parentNode, config: { childList: true } });
                }
                return targets;
            }

            var body = document.body || document.documentElement;
            return body ? [{ target: body, config: { childList: true, subtree: true } }] : [];
        },
        handler: function (mutations) {
            var shouldRescanHeader = false;
            var shouldSchedule = false;

            for (var i = 0; i < mutations.length; i++) {
                var mutation = mutations[i];
                if (mutation.type === 'childList') {
                    shouldRescanHeader = true;
                    shouldSchedule = true;
                    break;
                }

                if (mutation.type === 'attributes') {
                    if (headerNeedsPinnedRefresh(mutation.target)) {
                        shouldSchedule = true;
                    }
                }
            }

            if (shouldRescanHeader) {
                cachedHeaderElement = null;
                headerPinObserver.setEnabled(true);
            }

            if (shouldSchedule) {
                lastHeaderMeasureTs = 0;
                scheduleForcePinned();
            }
        }
    });

    function setEnabled(enabled) {
        if (!document.body) {
            return;
        }

        var header = getHeaderElement();

        if (enabled) {
            document.body.classList.add('webos-force-header-pin');
            if (header) {
                header.classList.remove('hide');
                header.classList.remove('hidden');
                header.classList.remove('skinHeader-hidden');
            }
            scheduleForcePinned();
            updateHeartbeat();
            headerPinObserver.setEnabled(true);
            return;
        }

        document.body.classList.remove('webos-force-header-pin');
        document.body.style.paddingTop = '';
        document.documentElement.style.removeProperty('--webos-header-offset');
        updateHeartbeat();
        headerPinObserver.setEnabled(false);

        if (header) {
            header.style.position = '';
            header.style.top = '';
            header.style.left = '';
            header.style.right = '';
            header.style.zIndex = '';
            header.style.transform = '';
            header.style.opacity = '';
            header.style.visibility = '';
        }
    }

    function init(options) {
        if (options && typeof options.isPlaying === 'function') {
            isPlayingCallback = options.isPlaying;
        }
        if (headerPinningInitialized) {
            return;
        }
        headerPinningInitialized = true;

        window.addEventListener('scroll', scheduleForcePinned, true);
        window.addEventListener('resize', function () {
            lastHeaderMeasureTs = 0;
            scheduleForcePinned();
        });
        window.addEventListener('hashchange', function () {
            cachedHeaderElement = null;
            lastHeaderMeasureTs = 0;
            scheduleForcePinned();
        });
        setEnabled(true);
    }

    Runtime.define('ui.headerPin', {
        init: init,
        setEnabled: setEnabled,
        scheduleForcePinned: scheduleForcePinned
    });
})(window);
