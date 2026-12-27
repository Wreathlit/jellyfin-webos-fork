/* global window, document, localStorage */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime = window.__JellyfinWebOSPatchRuntime || {};
    var parsePositiveInteger = Runtime.parsePositiveInteger;
    var createManagedObserver = Runtime.createManagedObserver;
    var hasClassInAncestry = Runtime.hasClassInAncestry;

    var QUALITY_MENU_EXTRA_BITRATES = [120000000, 100000000, 95000000, 80000000];
    var QUALITY_MENU_LEGACY_CAP_BITRATE = 60000000;

    var qualityMenuPatchTimer = null;
    var onQualitySelectedCallback = null;
    var debugLogCallback = null;

    function logDebug() {
        if (debugLogCallback) {
            debugLogCallback.apply(null, arguments);
        }
    }

    function getHighestKnownBitrateOption() {
        var maxBitrate = QUALITY_MENU_LEGACY_CAP_BITRATE;
        for (var i = 0; i < QUALITY_MENU_EXTRA_BITRATES.length; i++) {
            var candidate = parsePositiveInteger(QUALITY_MENU_EXTRA_BITRATES[i]);
            if (candidate > maxBitrate) {
                maxBitrate = candidate;
            }
        }
        return maxBitrate;
    }

    function formatMbpsLabel(bitrate) {
        var mbps = (bitrate / 1000000);
        if (mbps % 1 === 0) {
            return mbps.toString() + ' Mbps';
        }
        return mbps.toFixed(1) + ' Mbps';
    }

    function getNativeVideoQualitySelects() {
        var result = [];
        var seen = [];
        var nodes = document.querySelectorAll('.selectVideoInNetworkQuality,.selectVideoInternetQuality');

        for (var i = 0; i < nodes.length; i++) {
            var node = nodes[i];
            var select = node && node.tagName && node.tagName.toLowerCase() === 'select'
                ? node
                : node && node.querySelector ? node.querySelector('select') : null;
            if (!select || seen.indexOf(select) !== -1) {
                continue;
            }
            seen.push(select);
            result.push(select);
        }

        return result;
    }

    function getStoredNativeVideoQualityValue(select) {
        if (!select || !window.localStorage) {
            return null;
        }

        var network;
        if (hasClassInAncestry(select, 'selectVideoInNetworkQuality')) {
            network = 'true';
        } else if (hasClassInAncestry(select, 'selectVideoInternetQuality')) {
            network = 'false';
        } else {
            return null;
        }

        try {
            // Bandwidth detection can leave a numeric bitrate behind in Auto.
            // Older settings pages may only have a saved numeric value.
            var auto = localStorage.getItem('enableautobitratebitrate-Video-' + network);
            if (auto === 'true' || (auto !== 'false' && select.value === '' && select.selectedIndex !== -1)) {
                return null;
            }
            var value = localStorage.getItem('maxbitrate-Video-' + network);
            return parsePositiveInteger(value) > 0 ? value : null;
        } catch (error) {
            return null;
        }
    }

    function addNativeBitrateSelectOption(select, bitrate) {
        if (!select || !bitrate) {
            return false;
        }

        var value = bitrate.toString();
        for (var i = 0; i < select.options.length; i++) {
            if (select.options[i].value === value) {
                return false;
            }
        }

        var option = document.createElement('option');
        option.value = value;
        option.textContent = formatMbpsLabel(bitrate);
        option.setAttribute('data-webos-added', 'true');

        var insertBefore = null;
        for (var j = 0; j < select.options.length; j++) {
            var optionBitrate = parsePositiveInteger(select.options[j].value);
            if (optionBitrate > 0 && optionBitrate < bitrate) {
                insertBefore = select.options[j];
                break;
            }
        }

        select.insertBefore(option, insertBefore);
        return true;
    }

    function selectHasOptionValue(select, value) {
        if (!select || value === null || value === undefined) {
            return false;
        }

        var normalizedValue = value.toString();
        for (var i = 0; i < select.options.length; i++) {
            if (select.options[i].value === normalizedValue) {
                return true;
            }
        }

        return false;
    }

    function patchNativeSelects() {
        var selects = getNativeVideoQualitySelects();
        var changed = false;

        for (var i = 0; i < selects.length; i++) {
            var select = selects[i];
            // A native rebuild can drop the saved option (selectedIndex -1).
            // A selected Auto option also has value '', but is a valid edit.
            var restore = select.getAttribute('data-webos-quality-patched') !== 'true'
                || select.selectedIndex === -1;
            var storedValue = restore ? getStoredNativeVideoQualityValue(select) : null;

            for (var j = 0; j < QUALITY_MENU_EXTRA_BITRATES.length; j++) {
                if (addNativeBitrateSelectOption(select, QUALITY_MENU_EXTRA_BITRATES[j])) {
                    changed = true;
                }
            }

            if (storedValue && selectHasOptionValue(select, storedValue)) {
                select.value = storedValue;
            }
            select.setAttribute('data-webos-quality-patched', 'true');
        }

        return changed;
    }

    function createBitrateOptionButton(templateButton, bitrate) {
        var button = templateButton.cloneNode(true);
        button.removeAttribute('id');
        button.removeAttribute('aria-checked');
        button.removeAttribute('aria-selected');
        button.setAttribute('data-id', bitrate.toString());
        button.setAttribute('data-value', bitrate.toString());
        button.setAttribute('data-webos-added', 'true');
        if (button.classList) {
            button.classList.remove('selected');
            button.classList.remove('listItem-button-selected');
            button.classList.remove('actionSheetMenuItem-selected');
        }

        var textElem = button.querySelector('.actionSheetItemText');
        if (!textElem) {
            textElem = button.querySelector('[class*="ItemText"]') || button.querySelector('[class*="itemText"]');
        }
        if (textElem) {
            textElem.textContent = formatMbpsLabel(bitrate);
        } else {
            button.textContent = formatMbpsLabel(bitrate);
        }

        var asideElem = button.querySelector('.actionSheetItemAsideText');
        if (asideElem) {
            asideElem.textContent = '';
        }

        var iconElem = button.querySelector('.actionsheetMenuItemIcon');
        if (iconElem) {
            iconElem.style.visibility = 'hidden';
            iconElem.classList.remove('check');
        }

        return button;
    }

    function closestActionSheet(node) {
        while (node && node.nodeType === 1) {
            if (node.classList && node.classList.contains('actionSheet')) {
                return node;
            }
            node = node.parentNode;
        }
        return null;
    }

    function getActionSheetMenuItems(dialog) {
        var scroller = dialog.querySelector('.actionSheetScroller');
        if (!scroller) {
            return [];
        }

        return scroller.querySelectorAll('.actionSheetMenuItem');
    }

    function getBitrateFromText(text) {
        var match = /(\d+(?:\.\d+)?)\s*(m(?:bps|bit\/s|b\/s)|k(?:bps|bit\/s|b\/s))/i.exec(text);
        if (!match) {
            return 0;
        }

        var value = parseFloat(match[1]);
        if (isNaN(value) || value <= 0) {
            return 0;
        }

        return match[2].charAt(0).toLowerCase() === 'm' ? Math.round(value * 1000000) : Math.round(value * 1000);
    }

    function getMenuItemVisibleText(item) {
        return [
            item.textContent || '',
            item.getAttribute('aria-label') || '',
            item.getAttribute('title') || ''
        ].join(' ');
    }

    function getMenuItemBitrate(item) {
        var textBitrate = getBitrateFromText(getMenuItemVisibleText(item));
        if (textBitrate > 0) {
            return textBitrate;
        }

        if (item.getAttribute('data-webos-added') !== 'true') {
            return 0;
        }

        var candidates = [
            item.getAttribute('data-id'),
            item.getAttribute('data-value'),
            item.getAttribute('value')
        ];

        for (var i = 0; i < candidates.length; i++) {
            var bitrate = parsePositiveInteger(candidates[i]);
            if (bitrate > 0) {
                return bitrate;
            }
        }

        return 0;
    }

    // Recognising a quality menu and deciding whether it is worth padding with
    // extra options are two different questions. Jellyfin Web derives the menu
    // from the source resolution, so a 720p source tops out well below the
    // legacy 60 Mbps cap: such a menu is still a quality menu whose selection
    // must be honored, it just has nothing to extend.
    function getBitrateActionSheetInfo(menuItems) {
        var bitrateItemCount = 0;
        var hasHighBitrateCap = false;
        var hasBitrateText = false;

        for (var i = 0; i < menuItems.length; i++) {
            var bitrate = getMenuItemBitrate(menuItems[i]);
            if (bitrate <= 0) {
                continue;
            }

            bitrateItemCount++;
            if (bitrate >= QUALITY_MENU_LEGACY_CAP_BITRATE) {
                hasHighBitrateCap = true;
            }

            if (getBitrateFromText(getMenuItemVisibleText(menuItems[i])) > 0) {
                hasBitrateText = true;
            }
        }

        return {
            isBitrateSheet: bitrateItemCount >= 2 && hasBitrateText,
            hasHighBitrateCap: hasHighBitrateCap
        };
    }

    function findBitrateInsertBefore(parent, bitrate) {
        if (!parent) {
            return null;
        }

        for (var i = 0; i < parent.children.length; i++) {
            var child = parent.children[i];
            if (!child.classList || !child.classList.contains('actionSheetMenuItem')) {
                continue;
            }

            var childBitrate = getMenuItemBitrate(child);
            if (childBitrate > 0 && childBitrate < bitrate) {
                return child;
            }
        }

        return null;
    }

    function patchQualityActionSheet(dialog) {
        if (!dialog) {
            return false;
        }
        if (dialog.getAttribute('data-webos-bitrate-patched') === 'true') {
            return false;
        }

        var menuItems = getActionSheetMenuItems(dialog);
        if (!menuItems || !menuItems.length) {
            return false;
        }

        var sheetInfo = getBitrateActionSheetInfo(menuItems);
        if (!sheetInfo.isBitrateSheet) {
            return false;
        }

        // Hook the click on every quality menu, including ones with nothing to
        // extend. markQualitySelected is the only thing that ends the
        // playback-start bitrate force, so gating this on hasHighBitrateCap
        // meant an in-player downgrade on a 720p-or-lower source was silently
        // re-raised for the rest of the force window — exactly the buffering
        // case the user was trying to fix.
        if (dialog.getAttribute('data-webos-quality-click-hooked') !== 'true') {
            dialog.addEventListener('click', function (event) {
                var item = event && event.target ? event.target : null;
                while (item && item !== dialog
                    && (!item.classList || !item.classList.contains('actionSheetMenuItem'))) {
                    item = item.parentNode;
                }
                var selectedItem = item && item !== dialog ? item : null;
                if (selectedItem && onQualitySelectedCallback) {
                    onQualitySelectedCallback(getMenuItemBitrate(selectedItem), 'action-sheet');
                }
            }, true);
            dialog.setAttribute('data-webos-quality-click-hooked', 'true');
        }

        // Only menus that show the legacy 60 Mbps ceiling get the extra
        // options; padding a 720p menu with 120 Mbps entries would be nonsense.
        // Left unmarked so a menu still being populated is reclassified on the
        // next mutation.
        if (!sheetInfo.hasHighBitrateCap) {
            return false;
        }

        var bitrateIds = {};
        var templateButton = null;
        var listParent = null;

        for (var i = 0; i < menuItems.length; i++) {
            var item = menuItems[i];
            var bitrate = getMenuItemBitrate(item);
            if (bitrate > 0) {
                bitrateIds[bitrate] = true;
                if (!templateButton) {
                    templateButton = item;
                    listParent = item.parentNode;
                }
            }
        }

        if (!templateButton || !listParent) {
            return false;
        }

        var added = 0;

        for (var j = 0; j < QUALITY_MENU_EXTRA_BITRATES.length; j++) {
            var extraBitrate = QUALITY_MENU_EXTRA_BITRATES[j];
            if (bitrateIds[extraBitrate]) {
                continue;
            }

            var extraButton = createBitrateOptionButton(templateButton, extraBitrate);
            listParent.insertBefore(extraButton, findBitrateInsertBefore(listParent, extraBitrate));
            bitrateIds[extraBitrate] = true;
            added++;
        }

        dialog.setAttribute('data-webos-bitrate-patched', 'true');

        if (added > 0) {
            logDebug('Added extra bitrate options for local network playback:', added);
            return true;
        }

        return false;
    }

    function patchExistingQualityActionSheets() {
        var existingDialogs = document.querySelectorAll('.actionSheet');
        for (var i = 0; i < existingDialogs.length; i++) {
            patchQualityActionSheet(existingDialogs[i]);
        }
    }

    function scheduleQualityActionSheetPatch(delay) {
        if (qualityMenuPatchTimer) {
            return;
        }

        qualityMenuPatchTimer = setTimeout(function () {
            qualityMenuPatchTimer = null;
            patchExistingQualityActionSheets();
        }, typeof delay === 'number' ? delay : 0);
    }

    var qualityMenuObserver = createManagedObserver({
        handler: function (mutations) {
            for (var i = 0; i < mutations.length; i++) {
                var mutation = mutations[i];
                if (!mutation.addedNodes || !mutation.addedNodes.length) {
                    continue;
                }

                for (var j = 0; j < mutation.addedNodes.length; j++) {
                    var node = mutation.addedNodes[j];
                    if (!node || node.nodeType !== 1) {
                        continue;
                    }

                    var dialog = closestActionSheet(node);
                    if (dialog) {
                        patchQualityActionSheet(dialog);
                        scheduleQualityActionSheetPatch(80);
                    }

                    if (node.querySelectorAll) {
                        var dialogs = node.querySelectorAll('.actionSheet');
                        for (var k = 0; k < dialogs.length; k++) {
                            patchQualityActionSheet(dialogs[k]);
                        }
                        if (dialogs.length) {
                            scheduleQualityActionSheetPatch(80);
                        }
                    }
                }
            }
        },
        onEnabled: function () {
            patchExistingQualityActionSheets();
        },
        onDisabled: function () {
            if (qualityMenuPatchTimer) {
                clearTimeout(qualityMenuPatchTimer);
                qualityMenuPatchTimer = null;
            }
        }
    });

    function init(options) {
        if (options && typeof options.onQualitySelected === 'function') {
            onQualitySelectedCallback = options.onQualitySelected;
        }
        if (options && typeof options.debugLog === 'function') {
            debugLogCallback = options.debugLog;
        }
    }

    function setObserverEnabled(enabled) {
        qualityMenuObserver.setEnabled(enabled);
    }

    Runtime.define('ui.qualityMenu', {
        init: init,
        setObserverEnabled: setObserverEnabled,
        patchNativeSelects: patchNativeSelects,
        getHighestKnownBitrateOption: getHighestKnownBitrateOption
    });
})(window);
