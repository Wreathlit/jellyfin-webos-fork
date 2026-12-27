/* global window, document, XMLHttpRequest, Event */
(function (window) {
    'use strict';

    var Runtime = window.__JellyfinWebOSPatchRuntime;
    var scriptPatches = Runtime.get('subtitles.scriptPatches');

    var SCRIPT_PATCH_FETCH_TIMEOUT_MS = 8000;
    var SCRIPT_PATCH_SPECULATIVE_FETCH_TIMEOUT_MS = 750;
    var SCRIPT_PATCH_EARLY_INSPECT_WINDOW_MS = 30000;
    var SCRIPT_PATCH_EARLY_INSPECT_LIMIT = 4;
    // How many inspection fetches may be in flight at once. It used to be one,
    // which put every lazily loaded chunk behind the previous one's full
    // download: at playback start Jellyfin Web imports several chunks (the
    // player plugin, the OSD view, the renderer chunks), and one slow chunk
    // delayed all of them by up to its whole timeout -- 8s during playback --
    // before the OSD or the first frame could appear. Ordering was never a
    // reason to serialise: dynamically inserted scripts are async, so the
    // un-intercepted path gives no order guarantee either. Bounded rather than
    // unbounded so a TV is not asked to hold a dozen bundle downloads open.
    var SCRIPT_PATCH_MAX_CONCURRENT_INSPECTIONS = 3;

    var deps;
    var hooks;
    var scriptInterceptionInitialized = false;
    var externalScriptPatchQueue = [];
    var externalScriptPatchActiveCount = 0;
    var externalScriptPatchStartTs = Date.now();
    var externalScriptPatchEarlyInspectCount = 0;
    // URLs fetched and inspected once with no patch applied. Re-intercepting
    // them would only pay the download twice for a known no-op.
    var externalScriptPatchNoOpUrls = {};

    function dispatchScriptLoadEvent(script, type) {
        var dispatched = false;
        try {
            var event;
            if (typeof Event === 'function') {
                event = new Event(type);
            } else {
                event = document.createEvent('Event');
                event.initEvent(type, false, false);
            }
            script.dispatchEvent(event);
            dispatched = true;
        } catch (error) {
            // Ignore synthetic event failures on older WebViews.
        }

        var handler = type === 'load' ? script.onload : script.onerror;
        if (!dispatched && typeof handler === 'function') {
            try {
                handler.call(script);
            } catch (handlerError) {
                setTimeout(function () {
                    throw handlerError;
                }, 0);
            }
        }
    }

    function copyScriptAttributes(source, target) {
        if (!source || !target || !source.attributes) {
            return;
        }

        for (var i = 0; i < source.attributes.length; i++) {
            var attribute = source.attributes[i];
            if (!attribute || !attribute.name || attribute.name.toLowerCase() === 'src') {
                continue;
            }
            if (attribute.name.toLowerCase() === 'integrity') {
                continue;
            }
            // webpack 5 locates an already-pending chunk script by this
            // attribute. The inline replacement stays in the document for good,
            // so copying it made a retry after a failed chunk install adopt the
            // spent copy and wait for a load event that can never fire again.
            if (attribute.name.toLowerCase() === 'data-webpack') {
                continue;
            }
            try {
                target.setAttribute(attribute.name, attribute.value);
            } catch (error) {
                // Ignore attributes unsupported by the current WebView.
            }
        }
    }

    function isLikelySubtitleRendererScriptUrl(src) {
        if (!src || typeof src !== 'string') {
            return false;
        }

        var normalizedSrc = src.toLowerCase();
        return normalizedSrc.indexOf('libass') !== -1
            || normalizedSrc.indexOf('jassub') !== -1
            || normalizedSrc.indexOf('libbitsub') !== -1
            || /(^|[\/._-])ass([\/._-]|$)/.test(normalizedSrc)
            || normalizedSrc.indexOf('htmlvideoplayer') !== -1
            || normalizedSrc.indexOf('html-video-player') !== -1
            || normalizedSrc.indexOf('pgs') !== -1
            || normalizedSrc.indexOf('subtitle') !== -1
            || normalizedSrc.indexOf('octopus') !== -1
            || normalizedSrc.indexOf('subtitles') !== -1;
    }

    function isSameOriginOrRelativeScriptUrl(src) {
        if (!src || typeof src !== 'string') {
            return false;
        }

        if (/^(?:blob|data|javascript):/i.test(src)) {
            return false;
        }

        var anchor = document.createElement('a');
        anchor.href = src;
        if (!anchor.hostname) {
            return true;
        }

        return anchor.protocol === window.location.protocol
            && anchor.hostname === window.location.hostname
            && (anchor.port || '') === (window.location.port || '');
    }

    function shouldSpeculativelyInspectEarlyScript(src) {
        if ((Date.now() - externalScriptPatchStartTs) > SCRIPT_PATCH_EARLY_INSPECT_WINDOW_MS) {
            return false;
        }

        if (externalScriptPatchEarlyInspectCount >= SCRIPT_PATCH_EARLY_INSPECT_LIMIT) {
            return false;
        }

        if (!isSameOriginOrRelativeScriptUrl(src)) {
            return false;
        }

        externalScriptPatchEarlyInspectCount++;
        return true;
    }

    function shouldInspectExternalScriptForSubtitlePatches(src) {
        if (externalScriptPatchNoOpUrls[src]) {
            // Already fetched and inspected this exact URL in this session and
            // no patch applied. Re-inspecting only costs a second download.
            return false;
        }

        var standalone = hooks.inspectStandalone(src);
        if (standalone !== null) {
            return standalone && isSameOriginOrRelativeScriptUrl(src);
        }

        if (isLikelySubtitleRendererScriptUrl(src)) {
            return true;
        }

        // The playback-window net exists because a renderer chunk may ship
        // under a hashed name the URL heuristic cannot recognise. Those chunks
        // come from the Jellyfin server, so restrict the net to same-origin
        // scripts: it keeps the safety net while sparing third-party scripts a
        // serialized re-download during playback.
        if (deps.isDuringPlaybackScriptWindow()) {
            return isSameOriginOrRelativeScriptUrl(src);
        }

        return shouldSpeculativelyInspectEarlyScript(src);
    }

    function canPatchExternalScript(script) {
        if (!script || !script.tagName || script.tagName.toLowerCase() !== 'script') {
            return false;
        }
        if (script.__webOsAssScriptIntercepted) {
            return false;
        }

        // Rewriting a subresource-integrity script as an inline one silently
        // drops the hash check (integrity is ignored on inline scripts), so
        // leave any script that carries one untouched.
        if (script.getAttribute && script.getAttribute('integrity')) {
            return false;
        }

        var src = script.src || script.getAttribute('src');
        if (!src || !/\.js(?:[?#]|$)/i.test(src)) {
            return false;
        }

        return src.indexOf('blob:') !== 0
            && src.indexOf('data:') !== 0
            && shouldInspectExternalScriptForSubtitlePatches(src);
    }

    // Exactly one release per slot taken. This used to be a boolean, where a
    // second "release" was idempotent; with a counter it would hand out a slot
    // that is still in use, so every caller has to know whether the task it
    // holds has already been released.
    function releaseExternalScriptPatchSlot() {
        if (externalScriptPatchActiveCount > 0) {
            externalScriptPatchActiveCount--;
        }
    }

    function finishExternalScriptPatchTask(task) {
        if (!task || task.finished) {
            return;
        }

        task.finished = true;
        releaseExternalScriptPatchSlot();
        processExternalScriptPatchQueue();
    }

    function insertScriptNode(task, node) {
        if (!task || !node) {
            return false;
        }

        try {
            task.originalInsert.call(task.parent, node, task.refNode || null);
            task.inserted = true;
            return true;
        } catch (error) {
            if (!task.refNode) {
                deps.debugLog('Failed to insert intercepted script:', error);
                return false;
            }

            try {
                task.originalInsert.call(task.parent, node, null);
                task.inserted = true;
                return true;
            } catch (fallbackError) {
                deps.debugLog('Failed to append intercepted script:', fallbackError);
                return false;
            }
        }
    }

    function insertOriginalScriptTask(task) {
        // Release the queue as soon as the node is in the DOM instead of
        // waiting for the script to finish loading. Dynamically inserted
        // scripts are async, so waiting never bought an execution-order
        // guarantee the un-intercepted path had -- it only serialized every
        // lazy-loaded chunk behind the previous one's full download (and made a
        // detached parent cost a silent 8s stall).
        insertScriptNode(task, task.script);
        finishExternalScriptPatchTask(task);
    }

    // Last-resort recovery for the patch pipeline. Everything between clearing
    // the fetch timeout and finishing the task runs unguarded patch code
    // (multiple full-bundle regex passes plus a large string concat), and an
    // exception there used to strand the in-flight count above zero,
    // which silently blocks every dynamically inserted script from that point
    // on until the app is restarted. Recover by inserting the untouched script
    // when nothing made it into the DOM yet, and always release the queue.
    function recoverExternalScriptPatchTask(task, error) {
        deps.warnLog('Recovering from intercepted script patch failure:', error);

        if (!task) {
            // No task to finish, but the slot this call occupies was taken
            // before the failure, so give it back.
            releaseExternalScriptPatchSlot();
            processExternalScriptPatchQueue();
            return;
        }

        if (task.finished) {
            // finishExternalScriptPatchTask already released this task's slot.
            // Releasing again would let a fourth inspection start while three
            // are still running, and enough of them would strand the counter at
            // zero with work still in flight.
            processExternalScriptPatchQueue();
            return;
        }

        if (task.inserted) {
            finishExternalScriptPatchTask(task);
            return;
        }

        try {
            insertOriginalScriptTask(task);
        } catch (fallbackError) {
            deps.debugLog('Failed to insert original script during recovery:', fallbackError);
            finishExternalScriptPatchTask(task);
        }
    }

    function insertPatchedScriptTask(task, patchedText) {
        var inlineScript = document.createElement('script');
        copyScriptAttributes(task.script, inlineScript);
        inlineScript.text = patchedText + '\n//# sourceURL=' + task.src;
        inlineScript.__webOsAssScriptIntercepted = true;

        if (!insertScriptNode(task, inlineScript)) {
            insertOriginalScriptTask(task);
            return;
        }

        setTimeout(function () {
            dispatchScriptLoadEvent(task.script, 'load');
            finishExternalScriptPatchTask(task);
        }, 0);
    }

    function processExternalScriptPatchQueue() {
        if (externalScriptPatchActiveCount >= SCRIPT_PATCH_MAX_CONCURRENT_INSPECTIONS
            || !externalScriptPatchQueue.length) {
            return;
        }

        externalScriptPatchActiveCount++;
        var task = externalScriptPatchQueue.shift();
        var xhr = new XMLHttpRequest();
        var fetchCompleted = false;

        function finishFetchWithOriginal() {
            if (fetchCompleted) {
                return;
            }
            fetchCompleted = true;
            // The original script node is about to be inserted, which downloads
            // the same URL again. Drop the inspection request so a slow bundle
            // that outran the (750ms speculative / 8s playback) timeout is not
            // pulled twice in parallel. The fetchCompleted guard already
            // neutralizes the callbacks abort() triggers.
            try {
                xhr.abort();
            } catch (error) {
                deps.debugLog('Failed to abort intercepted script fetch:', error);
            }
            try {
                hooks.onInspected(task.src, false);
                insertOriginalScriptTask(task);
            } catch (error) {
                recoverExternalScriptPatchTask(task, error);
            }
        }

        var timeoutId = setTimeout(function () {
            deps.debugLog('Timed out fetching intercepted script:', task.src);
            finishFetchWithOriginal();
        }, task.fetchTimeout || SCRIPT_PATCH_FETCH_TIMEOUT_MS);

        // A malformed src makes open() throw synchronously; without this the
        // queue would stall until the fetch timeout instead of failing over.
        try {
            xhr.open('GET', task.src, true);
        } catch (error) {
            clearTimeout(timeoutId);
            fetchCompleted = true;
            recoverExternalScriptPatchTask(task, error);
            return;
        }
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4 || fetchCompleted) {
                return;
            }

            clearTimeout(timeoutId);
            fetchCompleted = true;

            // The timeout fallback is gone by this point, so any exception from
            // here on would otherwise strand the queue permanently.
            try {
                // CORS failures commonly finish at readyState 4 with status 0 and
                // an empty response before firing onerror. Treat status 0 as
                // inspectable only when it actually exposed script content.
                var contentInspected = scriptPatches.hasUsableFetchedScriptContent(xhr.status, xhr.responseText);
                var patchedText = contentInspected ? hooks.transform(xhr.responseText, task.src) : null;
                hooks.onInspected(task.src, contentInspected);
                if (contentInspected && patchedText !== xhr.responseText) {
                    insertPatchedScriptTask(task, patchedText);
                    return;
                }
                if (contentInspected && task.src) {
                    // Content was read in full and nothing matched, so this URL
                    // can never need patching in this session.
                    externalScriptPatchNoOpUrls[task.src] = true;
                }
                insertOriginalScriptTask(task);
            } catch (error) {
                recoverExternalScriptPatchTask(task, error);
            }
        };
        xhr.onerror = function () {
            clearTimeout(timeoutId);
            finishFetchWithOriginal();
        };

        try {
            xhr.send();
        } catch (error) {
            clearTimeout(timeoutId);
            finishFetchWithOriginal();
        }
    }

    function fetchAndInjectPatchedScript(parent, script, refNode, originalInsert) {
        var src = script.src || script.getAttribute('src');
        hooks.onCandidate(src);
        var speculative = !isLikelySubtitleRendererScriptUrl(src)
            && !deps.isDuringPlaybackScriptWindow();
        script.__webOsAssScriptIntercepted = true;
        externalScriptPatchQueue.push({
            parent: parent,
            script: script,
            refNode: refNode || null,
            originalInsert: originalInsert,
            src: src,
            fetchTimeout: speculative ? SCRIPT_PATCH_SPECULATIVE_FETCH_TIMEOUT_MS : SCRIPT_PATCH_FETCH_TIMEOUT_MS
        });
        processExternalScriptPatchQueue();
    }

    function install(options, callbacks) {
        if (scriptInterceptionInitialized || !window.Node || !window.Node.prototype) {
            return;
        }
        scriptInterceptionInitialized = true;
        deps = options;
        hooks = callbacks;

        var originalAppendChild = window.Node.prototype.appendChild;
        var originalInsertBefore = window.Node.prototype.insertBefore;
        if (!originalAppendChild || !originalInsertBefore || originalAppendChild.__webOsAssScriptHooked) {
            return;
        }

        // Interception defers the insertion until the inspection fetch finishes,
        // so the parent has to still be part of the document by then. Appending
        // to a DocumentFragment or a detached container and attaching that right
        // away used to lose the script: it was inserted into the now-orphaned
        // parent, where an inline script never executes, while the synthetic load
        // event told the caller it had run.
        function canDeferScriptInsertion(parent) {
            return !!(parent && parent.isConnected !== false && parent.nodeType !== 11);
        }

        window.Node.prototype.appendChild = function (node) {
            if (canDeferScriptInsertion(this) && canPatchExternalScript(node)) {
                fetchAndInjectPatchedScript(this, node, null, originalInsertBefore);
                return node;
            }
            return originalAppendChild.apply(this, arguments);
        };

        window.Node.prototype.insertBefore = function (node, referenceNode) {
            if (canDeferScriptInsertion(this) && canPatchExternalScript(node)) {
                fetchAndInjectPatchedScript(this, node, referenceNode || null, originalInsertBefore);
                return node;
            }
            return originalInsertBefore.apply(this, arguments);
        };

        window.Node.prototype.appendChild.__webOsAssScriptHooked = true;
    }

    Runtime.define('subtitles.scriptLoader', { install: install });
})(window);
