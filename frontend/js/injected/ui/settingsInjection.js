/* global window, document */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime = window.__JellyfinWebOSPatchRuntime || {};
    var createManagedObserver = Runtime.createManagedObserver;
    var elementMatchesSelector = Runtime.elementMatchesSelector;
    var hasClassInAncestry = Runtime.hasClassInAncestry;

    // A route change can precede the settings DOM being rendered; re-evaluate
    // once after this delay so the observer is not gated off a stale snapshot.
    var SETTINGS_INJECTION_ROUTE_RECHECK_MS = 750;
    var SETTINGS_INJECTION_RETRY_DELAY = 250;
    var SETTINGS_INJECTION_MAX_RETRIES = 20;
    var SETTINGS_INJECTION_MUTATION_DELAY = 200;

    var PLAYBACK_SETTINGS_ANCHOR_SELECTORS = [
        '.fldEnableDts',
        '.chkEnableDts',
        '.fldEnableTrueHd',
        '.chkEnableTrueHd',
        '#selectPreferredTranscodeVideoCodec',
        '#selectAllowedAudioChannels',
        '.selectVideoInNetworkQuality',
        '.selectVideoInternetQuality'
    ];
    var PLAYBACK_SETTINGS_ANCHOR_SELECTOR = PLAYBACK_SETTINGS_ANCHOR_SELECTORS.join(',');

    var initialized = false;
    var observerRecheckTimer = null;
    var ensureTimer = null;
    var ensureScheduled = false;
    var ensureAttemptsLeft = 0;
    var ensureLastRunTs = 0;
    var deps = {
        forEachBooleanFeature: function () {},
        applyBooleanFeature: function () {},
        shouldShowLegacyPgsFeatures: function () { return true; },
        patchNativeVideoQualitySelects: function () {},
        hdrSliders: []
    };

    function createCheckboxControlContainer(checkboxClassName, title, description) {
        var container = document.createElement('div');
        container.className = 'checkboxContainer checkboxContainer-withDescription webos-settings-control';
        container.innerHTML = '<label>' +
            '<input type="checkbox" is="emby-checkbox" class="' + checkboxClassName + '" />' +
            '<span>' + title + '</span>' +
            '</label>' +
            '<div class="fieldDescription checkboxFieldDescription">' + description + '</div>';
        return container;
    }

    function createHdrSliderControlContainer(sliderSpec) {
        var container = document.createElement('div');
        container.className = 'checkboxContainer checkboxContainer-withDescription ' + sliderSpec.controlClass;
        container.innerHTML = '<label class="webos-hdr-ui-dim-header">' +
            '<span>' + sliderSpec.definition.title + '</span>' +
            '<span class="' + sliderSpec.valueClass + '"></span>' +
            '</label>' +
            '<div class="webos-hdr-ui-dim-slider-wrap">' +
            '<input type="range" class="' + sliderSpec.sliderClass + '" min="' + sliderSpec.minPercent.toString() + '" max="' + sliderSpec.maxPercent.toString() + '" step="1" />' +
            '</div>' +
            '<div class="fieldDescription checkboxFieldDescription">' +
            sliderSpec.definition.description +
            '</div>';
        return container;
    }

    function findParentByClass(element, className) {
        var current = element;
        while (current) {
            if (current.classList && current.classList.contains(className)) {
                return current;
            }
            current = current.parentNode;
        }
        return null;
    }

    function getControlContainerBySelector(selector) {
        var element = document.querySelector(selector);
        if (!element) {
            return null;
        }
        return findParentByClass(element, 'checkboxContainer');
    }

    function getNearestControlContainer(element) {
        if (!element) {
            return null;
        }

        return findParentByClass(element, 'checkboxContainer')
            || findParentByClass(element, 'selectContainer')
            || element;
    }

    function getPlaybackSettingsAnchor() {
        for (var i = 0; i < PLAYBACK_SETTINGS_ANCHOR_SELECTORS.length; i++) {
            var anchor = getNearestControlContainer(document.querySelector(PLAYBACK_SETTINGS_ANCHOR_SELECTORS[i]));
            if (anchor) {
                return anchor;
            }
        }
        return null;
    }

    function isValidPlaybackSettingsRoot(candidate, selector) {
        if (!candidate || candidate === document.body || !candidate.querySelector) {
            return false;
        }

        return !!(candidate.querySelector(selector)
            && candidate.querySelectorAll('.checkboxContainer,.selectContainer,.inputContainer').length >= 3);
    }

    function getPlaybackSettingsRoot(settingsAnchor) {
        var anchorContainer = getNearestControlContainer(settingsAnchor);
        var selector = PLAYBACK_SETTINGS_ANCHOR_SELECTOR;
        var current = anchorContainer ? anchorContainer.parentNode : settingsAnchor && settingsAnchor.parentNode;
        var fallbackRoot = null;
        while (current && current !== document.body) {
            if (current.querySelector && current.querySelector(selector)) {
                if (!fallbackRoot) {
                    fallbackRoot = current;
                }
                if (isValidPlaybackSettingsRoot(current, selector)) {
                    return current;
                }
            }
            current = current.parentNode;
        }

        return fallbackRoot;
    }

    function createSettingsRoot() {
        var root = document.createElement('div');
        root.className = 'webos-settings-section-root';
        return root;
    }

    function ensureSettingsRootHeading(root) {
        var heading = root.querySelector('.webos-settings-main-title');
        if (!heading) {
            heading = document.createElement('h2');
            heading.className = 'webos-settings-main-title';
            heading.textContent = 'webOS playback fixes';
        }
        if (root.firstChild !== heading) {
            root.insertBefore(heading, root.firstChild);
        }
    }

    function removeSettingsRoot() {
        var root = document.querySelector('.webos-settings-section-root');
        if (root && root.parentNode) {
            root.parentNode.removeChild(root);
        }
    }

    function ensureSettingsRoot(settingsAnchor) {
        var playbackSettingsRoot = getPlaybackSettingsRoot(settingsAnchor);
        if (!playbackSettingsRoot) {
            removeSettingsRoot();
            return null;
        }

        var root = document.querySelector('.webos-settings-section-root') || createSettingsRoot();
        if (root.parentNode !== playbackSettingsRoot || root.nextSibling) {
            playbackSettingsRoot.appendChild(root);
        }
        ensureSettingsRootHeading(root);
        return root;
    }

    function ensureSettingsGroup(root, groupClassName, title) {
        var group = root.querySelector('.' + groupClassName);
        if (!group) {
            group = document.createElement('div');
            group.className = 'webos-settings-group ' + groupClassName;
            var heading = document.createElement('h3');
            heading.className = 'webos-settings-group-title';
            heading.textContent = title;
            group.appendChild(heading);
        }
        if (group.parentNode !== root) {
            root.appendChild(group);
        }
        return group;
    }

    function removeLegacyPgsGroup() {
        var group = document.querySelector('.webos-settings-group-pgs');
        if (group && group.parentNode) {
            group.parentNode.removeChild(group);
        }
    }

    function appendControlToGroup(group, control) {
        if (group && control && control.parentNode !== group) {
            group.appendChild(control);
        }
    }

    function updateHdrSliderDisplay(container, sliderSpec) {
        if (!container) {
            return;
        }

        var slider = container.querySelector('.' + sliderSpec.sliderClass);
        var valueLabel = container.querySelector('.' + sliderSpec.valueClass);

        if (slider) {
            slider.value = sliderSpec.getPercent().toString();
        }
        if (valueLabel) {
            valueLabel.textContent = sliderSpec.getDisplayText();
        }
    }

    function initializeHdrSlider(container, sliderSpec) {
        if (!container) {
            return;
        }

        var slider = container.querySelector('.' + sliderSpec.sliderClass);
        if (!slider) {
            return;
        }

        if (slider.getAttribute('data-webos-init') !== 'true') {
            slider.addEventListener('input', function () {
                sliderSpec.setValue(slider.value, false);
                sliderSpec.scheduleSave();
                updateHdrSliderDisplay(container, sliderSpec);
            });
            slider.addEventListener('change', function () {
                sliderSpec.setValue(slider.value, true);
                updateHdrSliderDisplay(container, sliderSpec);
            });
            slider.addEventListener('blur', function () {
                sliderSpec.flushSave();
            });
            slider.addEventListener('pointerup', function () {
                sliderSpec.flushSave();
            });
            slider.addEventListener('keyup', function () {
                sliderSpec.flushSave();
            });
            slider.setAttribute('data-webos-init', 'true');
        }

        updateHdrSliderDisplay(container, sliderSpec);
    }

    function ensureControls() {
        deps.patchNativeVideoQualitySelects();

        var settingsAnchor = getPlaybackSettingsAnchor();
        if (!settingsAnchor) {
            removeSettingsRoot();
            return false;
        }

        var settingsRoot = ensureSettingsRoot(settingsAnchor);
        if (!settingsRoot) {
            return false;
        }

        var hdrGroup = ensureSettingsGroup(settingsRoot, 'webos-settings-group-hdr', 'webOS HDR UI');
        var showLegacyPgsFeatures = deps.shouldShowLegacyPgsFeatures();
        if (!showLegacyPgsFeatures) {
            removeLegacyPgsGroup();
        }
        var checkboxGroups = {
            audio: ensureSettingsGroup(settingsRoot, 'webos-settings-group-audio', 'webOS audio'),
            ass: ensureSettingsGroup(settingsRoot, 'webos-settings-group-ass', 'webOS ASS subtitles'),
            pgs: showLegacyPgsFeatures
                ? ensureSettingsGroup(settingsRoot, 'webos-settings-group-pgs', 'webOS PGS subtitles')
                : null,
            diagnostics: ensureSettingsGroup(settingsRoot, 'webos-settings-group-diagnostics', 'webOS diagnostics')
        };

        for (var s = 0; s < deps.hdrSliders.length; s++) {
            var sliderSpec = deps.hdrSliders[s];
            var sliderContainer = getControlContainerBySelector('.' + sliderSpec.sliderClass);
            if (!sliderContainer) {
                sliderContainer = createHdrSliderControlContainer(sliderSpec);
            }
            appendControlToGroup(hdrGroup, sliderContainer);
            initializeHdrSlider(sliderContainer, sliderSpec);
        }

        // Both control creation and event wiring walk core.features via
        // BOOLEAN_FEATURE_ACCESSORS so adding a boolean feature in one place
        // automatically renders, persists, and broadcasts it.
        deps.forEachBooleanFeature(function (definition, accessor) {
            var group = checkboxGroups[definition.group];
            if (!group || !accessor.checkboxClass) {
                return;
            }

            var selector = '.' + accessor.checkboxClass;
            var container = getControlContainerBySelector(selector);
            if (!container) {
                container = createCheckboxControlContainer(
                    accessor.checkboxClass,
                    definition.title,
                    definition.description
                );
            }
            appendControlToGroup(group, container);

            var checkbox = container.querySelector ? container.querySelector(selector) : document.querySelector(selector);
            if (!checkbox) {
                return;
            }

            checkbox.checked = !!accessor.get();
            if (checkbox.getAttribute('data-webos-init') === 'true') {
                return;
            }

            checkbox.addEventListener('change', function () {
                deps.applyBooleanFeature(accessor, checkbox.checked, 'settings-page');
            });
            checkbox.setAttribute('data-webos-init', 'true');
        });

        return true;
    }

    function clearScheduledEnsure() {
        if (ensureTimer) {
            clearTimeout(ensureTimer);
            ensureTimer = null;
        }
        ensureScheduled = false;
        ensureAttemptsLeft = 0;
    }

    function runScheduledEnsure() {
        ensureTimer = null;
        ensureScheduled = false;
        ensureLastRunTs = Date.now();
        var hasPlaybackSettingsAnchor = ensureControls();

        // Readiness comes from the same table: a control the registry knows
        // about but the retry loop does not would make runScheduledEnsure
        // retry its full budget on every visit to the settings page.
        var legacyPgsVisible = deps.shouldShowLegacyPgsFeatures();
        var checkboxesReady = true;
        deps.forEachBooleanFeature(function (definition, accessor) {
            if (!accessor.checkboxClass) {
                return;
            }
            if (!legacyPgsVisible && definition.group === 'pgs') {
                return;
            }
            if (!document.querySelector('.' + accessor.checkboxClass)) {
                checkboxesReady = false;
            }
        });

        var slidersReady = true;
        for (var i = 0; i < deps.hdrSliders.length; i++) {
            if (!document.querySelector('.' + deps.hdrSliders[i].sliderClass)) {
                slidersReady = false;
                break;
            }
        }

        if (checkboxesReady && slidersReady) {
            ensureAttemptsLeft = 0;
            return;
        }

        if (hasPlaybackSettingsAnchor && ensureAttemptsLeft > 0) {
            ensureAttemptsLeft--;
            scheduleEnsureControls(false, SETTINGS_INJECTION_RETRY_DELAY);
        }
    }

    function scheduleEnsureControls(resetAttempts, delay) {
        if (resetAttempts) {
            ensureAttemptsLeft = SETTINGS_INJECTION_MAX_RETRIES;
        }

        if (ensureScheduled) {
            return;
        }

        var requestedDelay = typeof delay === 'number' ? delay : SETTINGS_INJECTION_MUTATION_DELAY;
        if (!resetAttempts && requestedDelay < SETTINGS_INJECTION_MUTATION_DELAY) {
            requestedDelay = SETTINGS_INJECTION_MUTATION_DELAY;
        }
        var elapsedSinceLastRun = Date.now() - ensureLastRunTs;
        if (!resetAttempts && elapsedSinceLastRun >= 0 && elapsedSinceLastRun < SETTINGS_INJECTION_MUTATION_DELAY) {
            requestedDelay = Math.max(requestedDelay, SETTINGS_INJECTION_MUTATION_DELAY - elapsedSinceLastRun);
        }

        ensureScheduled = true;
        ensureTimer = setTimeout(runScheduledEnsure, requestedDelay);
    }

    function isLikelyPlaybackSettingsRoute() {
        var locationText = '';
        if (window.location) {
            locationText = [
                window.location.hash || '',
                window.location.pathname || '',
                window.location.search || ''
            ].join(' ').toLowerCase();
        }
        return locationText.indexOf('settings') !== -1 || locationText.indexOf('playback') !== -1;
    }

    function hasPlaybackSettingsDom() {
        // Jellyfin Web caches views rather than unmounting them -- viewManager
        // adds a 'hide' class to the one being left -- so a settings page
        // visited once kept this true, and the body-wide injection observer
        // enabled, for every page visited afterwards. Only a visible anchor
        // counts.
        var anchor = getPlaybackSettingsAnchor();
        return !!anchor && !hasClassInAncestry(anchor, 'hide');
    }

    function isPlaybackSettingsMutationNode(node) {
        if (!node || node.nodeType !== 1) {
            return false;
        }

        if (elementMatchesSelector(node, PLAYBACK_SETTINGS_ANCHOR_SELECTOR)) {
            return true;
        }

        return !!(node.querySelector && node.querySelector(PLAYBACK_SETTINGS_ANCHOR_SELECTOR));
    }

    function mutationListHasPlaybackSettingsNode(mutations) {
        if (!mutations) {
            return false;
        }

        for (var i = 0; i < mutations.length; i++) {
            var addedNodes = mutations[i].addedNodes;
            for (var j = 0; j < addedNodes.length; j++) {
                if (isPlaybackSettingsMutationNode(addedNodes[j])) {
                    return true;
                }
            }
        }

        return false;
    }

    function isSettingsRootNode(node) {
        return !!(node
            && node.nodeType === 1
            && node.classList
            && node.classList.contains('webos-settings-section-root'));
    }

    function nodeContainsSettingsRoot(node) {
        return !!(node
            && node.nodeType === 1
            && node.querySelector
            && node.querySelector('.webos-settings-section-root'));
    }

    function mutationListTouchesSettingsRoot(mutations) {
        if (!mutations) {
            return false;
        }

        for (var i = 0; i < mutations.length; i++) {
            var mutation = mutations[i];
            if (isSettingsRootNode(mutation.target) || nodeContainsSettingsRoot(mutation.target)) {
                return true;
            }
            for (var j = 0; j < mutation.addedNodes.length; j++) {
                if (isSettingsRootNode(mutation.addedNodes[j]) || nodeContainsSettingsRoot(mutation.addedNodes[j])) {
                    return true;
                }
            }
            for (var k = 0; k < mutation.removedNodes.length; k++) {
                if (isSettingsRootNode(mutation.removedNodes[k]) || nodeContainsSettingsRoot(mutation.removedNodes[k])) {
                    return true;
                }
            }
        }

        return false;
    }

    function isInsideSettingsRoot(node) {
        var current = node && node.nodeType === 1 ? node : node && node.parentNode;
        while (current) {
            if (current.classList && current.classList.contains('webos-settings-section-root')) {
                return true;
            }
            current = current.parentNode;
        }
        return false;
    }

    function mutationListOnlyTouchesSettingsRoot(mutations) {
        if (!mutations || !mutations.length) {
            return false;
        }

        for (var i = 0; i < mutations.length; i++) {
            var mutation = mutations[i];
            if (!isInsideSettingsRoot(mutation.target)) {
                return false;
            }
            // mutation.target is already guaranteed inside the settings root by the check
            // above; an in-root element with a parent only ever gains/loses in-root nodes.
            if (mutation.target && mutation.target.nodeType === 1
                && mutation.target.parentNode) {
                continue;
            }
            for (var j = 0; j < mutation.addedNodes.length; j++) {
                if (!isInsideSettingsRoot(mutation.addedNodes[j])) {
                    return false;
                }
            }
            for (var k = 0; k < mutation.removedNodes.length; k++) {
                if (!isInsideSettingsRoot(mutation.removedNodes[k])) {
                    return false;
                }
            }
        }

        return true;
    }

    function shouldScheduleFromMutations(mutations) {
        if (mutationListOnlyTouchesSettingsRoot(mutations)) {
            return false;
        }

        if (mutationListHasPlaybackSettingsNode(mutations) || mutationListTouchesSettingsRoot(mutations)) {
            return true;
        }

        return false;
    }

    var settingsInjectionObserver = createManagedObserver({
        handler: function (mutations) {
            if (shouldScheduleFromMutations(mutations)) {
                scheduleEnsureControls(false);
            }
        },
        onEnabled: function () {
            scheduleEnsureControls(true);
        },
        onDisabled: function () {
            clearScheduledEnsure();
        }
    });

    // Gate the body-wide childList+subtree observer on the settings route so
    // browsing the library does not pay selector matching on every DOM mutation.
    function refreshObserverState() {
        settingsInjectionObserver.setEnabled(isLikelyPlaybackSettingsRoute() || hasPlaybackSettingsDom());
    }

    // A route change can land before jellyfin-web has rendered the settings DOM,
    // and with the observer off nothing else would notice it appear. Re-check
    // once shortly after navigating so the injection is not missed.
    function scheduleObserverRecheck() {
        refreshObserverState();
        if (observerRecheckTimer) {
            clearTimeout(observerRecheckTimer);
        }
        observerRecheckTimer = setTimeout(function () {
            observerRecheckTimer = null;
            refreshObserverState();
        }, SETTINGS_INJECTION_ROUTE_RECHECK_MS);
    }

    function init(options) {
        if (options) {
            deps = {
                forEachBooleanFeature: options.forEachBooleanFeature || deps.forEachBooleanFeature,
                applyBooleanFeature: options.applyBooleanFeature || deps.applyBooleanFeature,
                shouldShowLegacyPgsFeatures: options.shouldShowLegacyPgsFeatures || deps.shouldShowLegacyPgsFeatures,
                patchNativeVideoQualitySelects: options.patchNativeVideoQualitySelects || deps.patchNativeVideoQualitySelects,
                hdrSliders: options.hdrSliders || deps.hdrSliders
            };
        }
        if (initialized || !window.MutationObserver) {
            return;
        }
        initialized = true;

        window.addEventListener('hashchange', function () {
            scheduleObserverRecheck();
        });
        window.addEventListener('popstate', function () {
            scheduleObserverRecheck();
        });
        if (window.history) {
            ['pushState', 'replaceState'].forEach(function (methodName) {
                var originalMethod = window.history[methodName];
                if (!originalMethod || originalMethod.__webOsSettingsRouteHooked) {
                    return;
                }

                window.history[methodName] = function () {
                    var result = originalMethod.apply(this, arguments);
                    setTimeout(scheduleObserverRecheck, 0);
                    return result;
                };
                window.history[methodName].__webOsSettingsRouteHooked = true;
            });
        }

        scheduleObserverRecheck();
    }

    Runtime.define('ui.settingsInjection', {
        init: init,
        isInsideSettingsRoot: isInsideSettingsRoot,
        removeLegacyPgsGroup: removeLegacyPgsGroup,
        scheduleEnsureControls: scheduleEnsureControls
    });
})(window);
