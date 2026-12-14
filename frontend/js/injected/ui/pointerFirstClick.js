/* global window, document */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime = window.__JellyfinWebOSPatchRuntime || {};
    var isNodeConnected = Runtime.isNodeConnected;
    var elementMatchesSelector = Runtime.elementMatchesSelector;

    var FOCUS_RESTORE_DELAYS = [0, 40, 120];
    var SUPPRESS_NATIVE_CLICK_MS = 700;
    var MAX_MOVE_PX = 14;
    var LONG_PRESS_CANCEL_MS = 2500;
    var FOCUS_TARGET_SELECTOR = [
        'a[href]',
        'button',
        'input:not([type="hidden"])',
        'select',
        'textarea',
        '[role="button"]',
        '[role="link"]',
        '[role="menuitem"]',
        '[role="option"]',
        '[data-action]',
        '[tabindex]:not([tabindex="-1"])',
        '.card',
        '.cardBox',
        '.listItem',
        '.itemAction',
        '.emby-button'
    ].join(',');

    var initialized = false;
    var shouldIgnoreTarget = null;
    var suppressTarget = null;
    var suppressUntil = 0;
    var lastDirectTarget = null;
    var lastDirectTs = 0;
    var pending = null;
    var suppressX = null;
    var suppressY = null;

    function getViewportWidth() {
        return window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || (document.body && document.body.clientWidth) || 0;
    }

    function getViewportHeight() {
        return window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || (document.body && document.body.clientHeight) || 0;
    }

    function isEditableElement(element) {
        var current = element && element.nodeType === 1 ? element : element && element.parentNode;
        while (current && current.nodeType === 1) {
            var tagName = current.tagName ? current.tagName.toLowerCase() : '';
            var role = current.getAttribute ? (current.getAttribute('role') || '').toLowerCase() : '';
            var type = current.getAttribute ? (current.getAttribute('type') || '').toLowerCase() : '';

            if (tagName === 'textarea' || current.isContentEditable) {
                return true;
            }

            if (tagName === 'input' && type !== 'button' && type !== 'submit' && type !== 'reset' && type !== 'checkbox' && type !== 'radio') {
                return true;
            }

            if (role === 'textbox' || role === 'spinbutton' || role === 'slider') {
                return true;
            }

            current = current.parentNode;
        }

        return false;
    }

    function isVisible(element) {
        if (!element || !element.getBoundingClientRect || !element.getClientRects || !element.getClientRects().length) {
            return false;
        }

        var rect = element.getBoundingClientRect();
        return rect.right > 0
            && rect.bottom > 0
            && rect.left < getViewportWidth()
            && rect.top < getViewportHeight();
    }

    function closestTarget(node) {
        var current = node && node.nodeType === 1 ? node : node && node.parentNode;
        while (current && current.nodeType === 1 && current !== document.body && current !== document.documentElement) {
            if (elementMatchesSelector(current, FOCUS_TARGET_SELECTOR)) {
                return current;
            }
            current = current.parentNode;
        }

        return null;
    }

    function isDisabled(element) {
        if (!element) {
            return true;
        }

        if (element.disabled) {
            return true;
        }

        if (element.getAttribute && element.getAttribute('aria-disabled') === 'true') {
            return true;
        }

        return !!(element.classList && (element.classList.contains('disabled') || element.classList.contains('is-disabled')));
    }

    function canDirectlyActivate(element) {
        if (!element || !element.click || isDisabled(element) || isEditableElement(element)) {
            return false;
        }

        var tagName = element.tagName ? element.tagName.toLowerCase() : '';
        var role = element.getAttribute ? (element.getAttribute('role') || '').toLowerCase() : '';

        return tagName === 'a'
            || tagName === 'button'
            || tagName === 'input'
            || role === 'button'
            || role === 'link'
            || role === 'menuitem'
            || role === 'option'
            || !!(element.getAttribute && element.getAttribute('data-action'))
            || !!(element.classList && (
                element.classList.contains('card')
                || element.classList.contains('cardBox')
                || element.classList.contains('listItem')
                || element.classList.contains('itemAction')
                || element.classList.contains('emby-button')
            ));
    }

    function collectScrollState(element) {
        var states = [];
        var seen = [];

        function addNode(node) {
            if (!node || seen.indexOf(node) !== -1) {
                return;
            }
            seen.push(node);
            states.push({
                node: node,
                left: node.scrollLeft || 0,
                top: node.scrollTop || 0
            });
        }

        addNode(document.scrollingElement || document.documentElement || document.body);

        var current = element && element.parentNode;
        while (current && current.nodeType === 1) {
            if (current.scrollHeight > current.clientHeight || current.scrollWidth > current.clientWidth) {
                addNode(current);
            }
            current = current.parentNode;
        }

        return states;
    }

    function restoreScrollState(states) {
        if (!states) {
            return;
        }

        for (var i = 0; i < states.length; i++) {
            if (!states[i].node) {
                continue;
            }
            states[i].node.scrollLeft = states[i].left;
            states[i].node.scrollTop = states[i].top;
        }
    }

    function scheduleScrollRestore(target, states) {
        for (var i = 0; i < FOCUS_RESTORE_DELAYS.length; i++) {
            setTimeout(function () {
                if (isNodeConnected(target)) {
                    restoreScrollState(states);
                }
            }, FOCUS_RESTORE_DELAYS[i]);
        }
    }

    function focusTargetWithoutScroll(target) {
        if (!target || !target.focus) {
            return;
        }

        var states = collectScrollState(target);
        try {
            target.focus({ preventScroll: true });
        } catch (error) {
            try {
                target.focus();
            } catch (focusError) {
                return;
            }
        }

        restoreScrollState(states);
        scheduleScrollRestore(target, states);
    }

    function getEventPoint(event) {
        return {
            x: event && typeof event.clientX === 'number' ? event.clientX : null,
            y: event && typeof event.clientY === 'number' ? event.clientY : null
        };
    }

    function hasMovedTooFar(currentPending, event) {
        if (!currentPending || !event || typeof event.clientX !== 'number' || typeof event.clientY !== 'number'
            || typeof currentPending.x !== 'number' || typeof currentPending.y !== 'number') {
            return false;
        }

        var dx = event.clientX - currentPending.x;
        var dy = event.clientY - currentPending.y;
        return ((dx * dx) + (dy * dy)) > (MAX_MOVE_PX * MAX_MOVE_PX);
    }

    function suppressNativeClick(target, event) {
        var point = getEventPoint(event);
        suppressTarget = target;
        suppressUntil = Date.now() + SUPPRESS_NATIVE_CLICK_MS;
        suppressX = point.x;
        suppressY = point.y;
    }

    function isDuplicateDirectActivation(target) {
        return lastDirectTarget === target && (Date.now() - lastDirectTs) < 350;
    }

    function markDirectActivation(target) {
        lastDirectTarget = target;
        lastDirectTs = Date.now();
    }

    function stopOriginalEvent(event) {
        if (event.preventDefault) {
            event.preventDefault();
        }
        if (event.stopImmediatePropagation) {
            event.stopImmediatePropagation();
        } else if (event.stopPropagation) {
            event.stopPropagation();
        }
    }

    function isSuppressedNativeClick(event) {
        if (!suppressTarget || Date.now() > suppressUntil) {
            return false;
        }

        var target = closestTarget(event.target);
        var targetMatches = target === suppressTarget
            || (suppressTarget.contains && suppressTarget.contains(event.target));
        if (targetMatches) {
            return true;
        }

        if (typeof suppressX === 'number'
            && typeof suppressY === 'number'
            && typeof event.clientX === 'number'
            && typeof event.clientY === 'number') {
            var dx = event.clientX - suppressX;
            var dy = event.clientY - suppressY;
            return ((dx * dx) + (dy * dy)) <= (MAX_MOVE_PX * MAX_MOVE_PX);
        }

        return false;
    }

    function clearSuppression() {
        suppressTarget = null;
        suppressUntil = 0;
        suppressX = null;
        suppressY = null;
    }

    function directlyActivateTarget(target, event, scrollStates) {
        if (isDuplicateDirectActivation(target)) {
            stopOriginalEvent(event);
            return;
        }

        var states = scrollStates || collectScrollState(target);
        markDirectActivation(target);
        stopOriginalEvent(event);
        restoreScrollState(states);
        target.click();
        suppressNativeClick(target, event);
        restoreScrollState(states);
        scheduleScrollRestore(target, states);
    }

    function clearPending() {
        pending = null;
    }

    function isPendingLongPress() {
        return !!(pending
            && pending.startedAt
            && (Date.now() - pending.startedAt) > LONG_PRESS_CANCEL_MS);
    }

    function eventMatchesPending(event) {
        if (!pending || !event) {
            return false;
        }

        if (isPendingLongPress()) {
            return false;
        }

        if (pending.eventType === 'pointer'
            && typeof event.pointerId !== 'undefined'
            && event.pointerId !== pending.pointerId) {
            return false;
        }

        return !hasMovedTooFar(pending, event);
    }

    function isModifiedEvent(event) {
        return !!(event && (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey));
    }

    function shouldHandleEvent(event) {
        if (!event || event.defaultPrevented) {
            return false;
        }

        if (isModifiedEvent(event)) {
            return false;
        }

        if (event.type === 'mousedown' && typeof event.button === 'number' && event.button !== 0) {
            return false;
        }

        if (event.type === 'pointerdown') {
            if (event.isPrimary === false) {
                return false;
            }
            if (typeof event.button === 'number' && event.button !== 0) {
                return false;
            }
            if (event.pointerType && event.pointerType !== 'mouse' && event.pointerType !== 'pen') {
                return false;
            }
        }

        if (shouldIgnoreTarget && shouldIgnoreTarget(event.target)) {
            return false;
        }

        return true;
    }

    function shouldSuppressCompatMouseDown(event) {
        return !!(event
            && event.type === 'mousedown'
            && pending
            && pending.eventType === 'pointer');
    }

    function handleDown(event) {
        if (shouldSuppressCompatMouseDown(event)) {
            stopOriginalEvent(event);
            return;
        }

        if (!shouldHandleEvent(event)) {
            return;
        }

        var target = closestTarget(event.target);
        if (!target || !isVisible(target) || isDisabled(target)) {
            return;
        }

        if (!canDirectlyActivate(target)) {
            focusTargetWithoutScroll(target);
            return;
        }

        var point = getEventPoint(event);
        pending = {
            target: target,
            x: point.x,
            y: point.y,
            pointerId: typeof event.pointerId !== 'undefined' ? event.pointerId : null,
            eventType: event.type === 'pointerdown' ? 'pointer' : 'mouse',
            startedAt: Date.now(),
            scrollStates: collectScrollState(target)
        };
        stopOriginalEvent(event);
    }

    function handleUp(event) {
        if (!eventMatchesPending(event)) {
            if (pending && isPendingLongPress()) {
                suppressNativeClick(pending.target, event);
                stopOriginalEvent(event);
            }
            clearPending();
            return;
        }

        var activePending = pending;
        clearPending();
        if (!activePending.target || !isNodeConnected(activePending.target) || isDisabled(activePending.target)) {
            return;
        }

        directlyActivateTarget(activePending.target, event, activePending.scrollStates);
    }

    function handleCancel() {
        clearPending();
    }

    function handleNativeClick(event) {
        if (!suppressTarget || Date.now() > suppressUntil) {
            clearSuppression();
            return;
        }

        if (isSuppressedNativeClick(event)) {
            stopOriginalEvent(event);
            clearSuppression();
        }
    }

    function init(options) {
        if (options && typeof options.shouldIgnoreTarget === 'function') {
            shouldIgnoreTarget = options.shouldIgnoreTarget;
        }
        if (initialized) {
            return;
        }
        initialized = true;

        window.addEventListener('pointerdown', handleDown, true);
        window.addEventListener('pointerup', handleUp, true);
        window.addEventListener('pointercancel', handleCancel, true);
        window.addEventListener('mousedown', handleDown, true);
        window.addEventListener('mouseup', handleUp, true);
        window.addEventListener('click', handleNativeClick, true);
    }

    Runtime.define('ui.pointerFirstClick', {
        init: init,
        isEditableElement: isEditableElement
    });
})(window);
