/* global window */
(function (window) {
    var Runtime = window.__JellyfinWebOSPatchRuntime = window.__JellyfinWebOSPatchRuntime || {};

    Runtime.modules = Runtime.modules || {};
    Runtime.moduleOrder = Runtime.moduleOrder || [];
    Runtime.owner = 'jellyfin-webos-fork';

    Runtime.define = function (name, module) {
        if (!name) {
            return module;
        }

        if (!Object.prototype.hasOwnProperty.call(Runtime.modules, name)) {
            Runtime.moduleOrder.push(name);
        }
        Runtime.modules[name] = module || {};
        return Runtime.modules[name];
    };

    Runtime.get = function (name) {
        return Runtime.modules[name] || null;
    };

    Runtime.parsePositiveInteger = function (value) {
        var parsed = parseInt(value, 10);
        if (isNaN(parsed) || parsed <= 0) {
            return 0;
        }
        return parsed;
    };

    Runtime.toArray = function (value) {
        return Object.prototype.toString.call(value) === '[object Array]' ? value : [];
    };

    Runtime.isNodeConnected = function (node) {
        if (!node) {
            return false;
        }

        if (typeof node.isConnected === 'boolean') {
            return node.isConnected;
        }

        var doc = window.document;
        var root = doc && (doc.documentElement || doc.body);
        return !!(root && root.contains && root.contains(node));
    };

    Runtime.elementMatchesSelector = function (element, selector) {
        if (!element || element.nodeType !== 1) {
            return false;
        }

        var matches = element.matches || element.webkitMatchesSelector || element.msMatchesSelector;
        return !!(matches && matches.call(element, selector));
    };

    Runtime.hasClassInAncestry = function (element, className) {
        var current = element;
        while (current && current.nodeType === 1) {
            if (current.classList && current.classList.contains(className)) {
                return true;
            }
            current = current.parentNode;
        }
        return false;
    };

    Runtime.createManagedObserver = function (config) {
        var observer = null;
        var active = false;

        function ensureCreated() {
            if (observer) return true;
            if (!window.MutationObserver) return false;
            if (!config.handler) return false;
            observer = new window.MutationObserver(config.handler);
            return !!observer;
        }

        function getTargets() {
            var result = config.getTargets ? config.getTargets() : null;
            if (!result) {
                var doc = window.document;
                var body = doc && (doc.body || doc.documentElement);
                if (body) return [{ target: body, config: { childList: true, subtree: true } }];
                return [];
            }
            return Array.isArray(result) ? result : [result];
        }

        return {
            setEnabled: function (enabled) {
                if (!window.MutationObserver) return;
                if (!enabled) {
                    if (observer && active) { observer.disconnect(); active = false; }
                    if (config.onDisabled) config.onDisabled();
                    return;
                }
                if (!observer && !ensureCreated()) return;
                if (config.alwaysReconnect || !active) {
                    if (active) { observer.disconnect(); active = false; }
                    var targets = getTargets();
                    for (var i = 0; i < targets.length; i++) {
                        if (targets[i] && targets[i].target) {
                            observer.observe(targets[i].target, targets[i].config);
                        }
                    }
                    active = targets.length > 0;
                }
                if (config.onEnabled) config.onEnabled();
            }
        };
    };

    Runtime.version = '1';
})(window);
