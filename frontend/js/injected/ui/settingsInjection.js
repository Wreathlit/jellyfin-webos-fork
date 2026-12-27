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
    var SETTINGS_CHANGE_SELECTOR = PLAYBACK_SETTINGS_ANCHOR_SELECTOR + ',.webos-settings-section-root';
    var NATIVE_CONTROLS = '.checkboxContainer,.selectContainer,.inputContainer';
    // Remember the placement without retaining a discarded page. A late
    // sibling affects ordering, while a late field can complete an outer form.
    var settingsParents = new WeakMap();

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

    var CHECKBOX_GROUP_SPECS = [
        { key: 'hdr', className: 'webos-settings-group-hdr', title: 'webOS HDR' },
        { key: 'audio', className: 'webos-settings-group-audio', title: 'webOS audio' },
        { key: 'ass', className: 'webos-settings-group-ass', title: 'webOS ASS subtitles' },
        { key: 'pgs', className: 'webos-settings-group-pgs', title: 'webOS PGS subtitles', legacyPgsOnly: true },
        { key: 'diagnostics', className: 'webos-settings-group-diagnostics', title: 'webOS diagnostics' }
    ];

    function getCheckboxGroupSpec(groupKey) {
        for (var i = 0; i < CHECKBOX_GROUP_SPECS.length; i++) {
            if (CHECKBOX_GROUP_SPECS[i].key === groupKey) {
                return CHECKBOX_GROUP_SPECS[i];
            }
        }
        return null;
    }

    function isCheckboxGroupActive(groupKey, legacyPgsVisible) {
        var spec = getCheckboxGroupSpec(groupKey);
        if (!spec) {
            return false;
        }
        return !spec.legacyPgsOnly || !!legacyPgsVisible;
    }

    function createCheckboxControlContainer(checkboxClassName, title, description) {
        var container = document.createElement('div');
        container.className = 'checkboxContainer checkboxContainer-withDescription webos-settings-control';
        // Keep the static <input is="emby-checkbox"> shell parsed via innerHTML
        // so customized built-in element upgrade works across Chromium 68+/webOS,
        // then assign className and registry text via DOM APIs while detached.
        container.innerHTML = '<label>' +
            '<input type="checkbox" is="emby-checkbox" />' +
            '<span class="webos-settings-control-title"></span>' +
            '</label>' +
            '<div class="fieldDescription checkboxFieldDescription"></div>';
        var inputEl = container.querySelector('input');
        if (inputEl) {
            inputEl.className = checkboxClassName;
        }
        var titleEl = container.querySelector('.webos-settings-control-title');
        if (titleEl) {
            titleEl.textContent = title;
        }
        var descEl = container.querySelector('.checkboxFieldDescription');
        if (descEl) {
            descEl.textContent = description;
        }
        return container;
    }

    function createHdrSliderControlContainer(sliderSpec) {
        var container = document.createElement('div');
        container.className = 'checkboxContainer checkboxContainer-withDescription ' + sliderSpec.controlClass;

        var label = document.createElement('label');
        label.className = 'webos-hdr-ui-dim-header';
        var titleSpan = document.createElement('span');
        titleSpan.textContent = sliderSpec.definition.title;
        var valueSpan = document.createElement('span');
        valueSpan.className = sliderSpec.valueClass;
        label.appendChild(titleSpan);
        label.appendChild(valueSpan);

        var sliderWrap = document.createElement('div');
        sliderWrap.className = 'webos-hdr-ui-dim-slider-wrap';
        var slider = document.createElement('input');
        slider.setAttribute('type', 'range');
        slider.type = 'range';
        slider.className = sliderSpec.sliderClass;
        slider.setAttribute('min', sliderSpec.minPercent.toString());
        slider.setAttribute('max', sliderSpec.maxPercent.toString());
        slider.setAttribute('step', '1');
        sliderWrap.appendChild(slider);

        var description = document.createElement('div');
        description.className = 'fieldDescription checkboxFieldDescription';
        description.textContent = sliderSpec.definition.description;

        container.appendChild(label);
        container.appendChild(sliderWrap);
        container.appendChild(description);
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
        // Cached pages can precede the active view, including a second
        // instance of the same selector. Prefer a visible control, keeping
        // the fallback for pages built before they become visible.
        var hidden = null;
        for (var i = 0; i < PLAYBACK_SETTINGS_ANCHOR_SELECTORS.length; i++) {
            var matches = document.querySelectorAll(PLAYBACK_SETTINGS_ANCHOR_SELECTORS[i]);
            for (var j = 0; j < matches.length; j++) {
                var anchor = getNearestControlContainer(matches[j]);
                if (!hasClassInAncestry(anchor, 'hide')) return anchor;
                if (!hidden) hidden = anchor;
            }
        }
        return hidden;
    }

    function hasEnoughNativeControls(candidate) {
        var controls = candidate.querySelectorAll(NATIVE_CONTROLS);
        var count = 0;
        for (var i = 0; i < controls.length; i++) {
            if (!isInsideSettingsRoot(controls[i]) && ++count >= 3) return true;
        }
        return false;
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
                if (hasEnoughNativeControls(current)) {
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
        settingsParents = new WeakMap();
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
        settingsParents = new WeakMap();
        for (var node = playbackSettingsRoot; node && node !== document.body; node = node.parentNode) {
            settingsParents.set(node, node === playbackSettingsRoot ? 'host' : 'ancestor');
        }
        ensureSettingsRootHeading(root);
        return root;
    }

    function ensureSettingsGroup(root, groupClassName, title, insertBeforeNode) {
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
            if (insertBeforeNode && insertBeforeNode.parentNode === root) {
                root.insertBefore(group, insertBeforeNode);
            } else {
                root.appendChild(group);
            }
        }
        return group;
    }

    function removeLegacyPgsGroup() {
        for (var i = 0; i < CHECKBOX_GROUP_SPECS.length; i++) {
            if (!CHECKBOX_GROUP_SPECS[i].legacyPgsOnly) {
                continue;
            }
            var group = document.querySelector('.' + CHECKBOX_GROUP_SPECS[i].className);
            if (group && group.parentNode) {
                group.parentNode.removeChild(group);
            }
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

        var showLegacyPgsFeatures = deps.shouldShowLegacyPgsFeatures();
        if (!showLegacyPgsFeatures) {
            removeLegacyPgsGroup();
        }
        var checkboxGroups = {};
        for (var g = 0; g < CHECKBOX_GROUP_SPECS.length; g++) {
            var groupSpec = CHECKBOX_GROUP_SPECS[g];
            if (!isCheckboxGroupActive(groupSpec.key, showLegacyPgsFeatures)) {
                continue;
            }
            var insertBeforeGroup = null;
            for (var nextIdx = g + 1; nextIdx < CHECKBOX_GROUP_SPECS.length; nextIdx++) {
                var nextExisting = settingsRoot.querySelector('.' + CHECKBOX_GROUP_SPECS[nextIdx].className);
                if (nextExisting && nextExisting.parentNode === settingsRoot) {
                    insertBeforeGroup = nextExisting;
                    break;
                }
            }
            checkboxGroups[groupSpec.key] = ensureSettingsGroup(
                settingsRoot,
                groupSpec.className,
                groupSpec.title,
                insertBeforeGroup
            );
        }

        for (var s = 0; s < deps.hdrSliders.length; s++) {
            var sliderSpec = deps.hdrSliders[s];
            var sliderContainer = getControlContainerBySelector('.' + sliderSpec.sliderClass);
            if (!sliderContainer) {
                sliderContainer = createHdrSliderControlContainer(sliderSpec);
            }
            appendControlToGroup(checkboxGroups.hdr, sliderContainer);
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
            if (!accessor.checkboxClass || !isCheckboxGroupActive(definition.group, legacyPgsVisible)) {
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

    function isInsideSettingsRoot(node) {
        return hasClassInAncestry(node && node.nodeType === 1 ? node : node && node.parentNode,
            'webos-settings-section-root');
    }

    function changesSettings(nodes, inQualityControl, added, parentRole) {
        var selector = parentRole ? SETTINGS_CHANGE_SELECTOR + ',' + NATIVE_CONTROLS : SETTINGS_CHANGE_SELECTOR;
        for (var i = 0; nodes && i < nodes.length; i++) {
            var node = nodes[i];
            if (node.nodeType !== 1) continue;
            // Ignore additions made by ensureControls itself. Removals still
            // matter when the native page replaces a select or the section.
            if (node.classList.contains('webos-settings-section-root')) {
                if (added || settingsParents.get(node.parentNode) === 'host') continue;
                return true;
            }
            if (inQualityControl) {
                if (added && node.getAttribute('data-webos-added') === 'true') continue;
                return true;
            }
            if (added && parentRole === 'host') return true;
            if (elementMatchesSelector(node, selector)) return true;
            if (node.children.length && node.querySelector(selector)) return true;
        }
        return false;
    }

    function shouldScheduleFromMutations(mutations) {
        // Searching mutation.target would rescan the whole page on a body
        // update and rediscover the same mounted settings every time.
        for (var i = 0; mutations && i < mutations.length; i++) {
            var mutation = mutations[i];
            var target = mutation.target;
            if (isInsideSettingsRoot(target)) continue;
            var inQualityControl = hasClassInAncestry(target, 'selectVideoInNetworkQuality')
                || hasClassInAncestry(target, 'selectVideoInternetQuality');
            var parentRole = settingsParents.get(target);
            if (changesSettings(mutation.addedNodes, inQualityControl, true, parentRole)
                || changesSettings(mutation.removedNodes, inQualityControl, false, parentRole)) return true;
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
