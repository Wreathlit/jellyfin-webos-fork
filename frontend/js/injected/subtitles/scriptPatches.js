/* global window */
(function (window) {
    var Runtime = window.__JellyfinWebOSPatchRuntime = window.__JellyfinWebOSPatchRuntime || {};
    var PGS_BACKEND_UNKNOWN = 'unknown';
    var PGS_BACKEND_LIBPGS = 'libpgs';
    var PGS_BACKEND_LIBBITSUB = 'libbitsub';

    function getAssPredictedTime(entry, now) {
        if (!entry || typeof entry.lastPostedCurrentTime !== 'number') {
            return null;
        }

        if (entry.lastPostedPaused) {
            return entry.lastPostedCurrentTime;
        }

        var elapsedSeconds = Math.max(0, (now - entry.lastPostedAt) / 1000);
        return entry.lastPostedCurrentTime + elapsedSeconds * entry.lastPostedRate;
    }

    function evaluateAssVideoTimeSample(entry, message, now, options) {
        entry = entry || {};
        message = message || {};
        options = options || {};

        var hasCurrentTime = typeof message.currentTime === 'number' && !isNaN(message.currentTime);
        var hasPaused = typeof message.isPaused === 'boolean';
        var hasRate = typeof message.rate === 'number' && message.rate > 0;
        var nextPaused = hasPaused ? message.isPaused : !!entry.lastPostedPaused;
        var nextRate = hasRate ? message.rate : (entry.lastPostedRate || 1);
        var nextCurrentTime = hasCurrentTime ? message.currentTime : null;
        var predictedTime = hasCurrentTime ? getAssPredictedTime(entry, now) : null;
        var isRateChange = hasRate && nextRate !== entry.lastPostedRate;
        var resetAnchor = !hasCurrentTime && (
            (hasPaused && nextPaused !== !!entry.lastPostedPaused)
            || isRateChange
        );
        var tolerance = typeof options.backwardToleranceSeconds === 'number' ? options.backwardToleranceSeconds : 0.03;
        var seekThreshold = typeof options.seekBackSeconds === 'number' ? options.seekBackSeconds : 0.75;
        var maxLead = typeof options.maxClampLeadSeconds === 'number' ? options.maxClampLeadSeconds : 0.25;
        var maxClampRun = typeof options.maxClampRunSeconds === 'number' ? options.maxClampRunSeconds : 1;
        var clampRunStartedAt = entry.clampRunStartedAt || 0;
        var clamped = false;

        // Extrapolation is valid only across consecutive playing samples. A
        // pause transition is an authoritative clock stop, not a small rollback,
        // and a sample that carries a rate change spans a non-uniform interval
        // (part old rate, part new), so its extrapolated clock is unreliable.
        if (hasCurrentTime
            && options.enabled
            && entry.lastPostedPaused === false
            && nextPaused === false
            && !isRateChange
            && typeof predictedTime === 'number'
            && nextCurrentTime + tolerance < predictedTime) {
            // The caller anchors on what we return, so an unbounded clamp is
            // self-sustaining: after a real backward seek every later sample
            // reproduces the same lead and the subtitle clock stays ahead
            // forever. Two independent bounds keep the bridge temporary.
            var backwardsBy = predictedTime - nextCurrentTime;
            // backwardsBy is in media seconds, and the extrapolation scales
            // with rate, so the same wall-clock lag looks twice as large at 2x.
            // Normalise before comparing, or the bound would tighten with speed
            // and drop the clamp that smooths ordinary reporting jitter.
            var leadSeconds = backwardsBy / (nextRate || 1);
            // Jitter is transient. If the clamp has been holding continuously
            // for longer than this, the media clock genuinely moved and the
            // anchor must resync rather than carry the lead indefinitely.
            var runStartedAt = clampRunStartedAt || now;
            var runSeconds = (now - runStartedAt) / 1000;
            if (backwardsBy < seekThreshold && leadSeconds <= maxLead && runSeconds <= maxClampRun) {
                nextCurrentTime = predictedTime;
                clamped = true;
                clampRunStartedAt = runStartedAt;
            }
        }

        if (!clamped) {
            clampRunStartedAt = 0;
        }

        return {
            hasCurrentTime: hasCurrentTime,
            currentTime: nextCurrentTime,
            isPaused: nextPaused,
            rate: nextRate,
            predictedTime: predictedTime,
            resetAnchor: resetAnchor,
            clamped: clamped,
            clampRunStartedAt: clampRunStartedAt
        };
    }

    function containsAll(text, markers) {
        for (var i = 0; i < markers.length; i++) {
            if (text.indexOf(markers[i]) === -1) {
                return false;
            }
        }
        return true;
    }

    function classifyPgsRendererBackend(text, url) {
        var source = typeof text === 'string' ? text : '';
        var normalizedUrl = typeof url === 'string' ? url.toLowerCase() : '';

        // Actual bundle content is the strongest signal; check strong
        // libbitsub signatures first. A bare library name is not enough
        // because migration notes can mention both old and new backends.
        // URL hints only fill the gap when the content has no recognizable
        // markers, and a URL-based classification stays labeled 'url' so the
        // shell keeps it correctable by the fetched content of the same
        // script — a mislabeled URL cannot lock the wrong backend in.
        if (source) {
            if (source.indexOf('[libbitsub]') !== -1
                || containsAll(source, ['WORKER_FALLBACK', 'worker-state'])
                || containsAll(source, ['beginPgs', 'appendPgs', 'finishPgs'])) {
                return { backend: PGS_BACKEND_LIBBITSUB, source: 'text' };
            }
            if (containsAll(source, ['createPgsRenderer', 'getRendererModeByPlatform'])
                || containsAll(source, ['getPixelDataFromComposition', 'isFirstInSequence'])
                || containsAll(source, ['requestSubtitleData', 'getSubtitleAtIndex'])) {
                return { backend: PGS_BACKEND_LIBPGS, source: 'text' };
            }
        }

        if (normalizedUrl.indexOf('libbitsub') !== -1) {
            return { backend: PGS_BACKEND_LIBBITSUB, source: 'url' };
        }
        if (normalizedUrl.indexOf('libpgs') !== -1) {
            return { backend: PGS_BACKEND_LIBPGS, source: 'url' };
        }

        return { backend: PGS_BACKEND_UNKNOWN, source: '' };
    }

    function detectPgsRendererBackend(text, url) {
        return classifyPgsRendererBackend(text, url).backend;
    }

    function shouldShowLegacyPgsFeatures(backend) {
        return backend !== PGS_BACKEND_LIBBITSUB;
    }

    function hasUsableFetchedScriptContent(status, responseText) {
        // status 0 is also used for CORS/network failures. It proves that the
        // content was readable only when XHR actually exposed a response body.
        return (status >= 200 && status < 300)
            || (status === 0 && typeof responseText === 'string' && responseText.length > 0);
    }

    function shouldRetirePgsRendererUrlHint(contentInspected) {
        // A failed or timed-out XHR says nothing about whether the original
        // script URL identifies the backend: a cross-origin script can execute
        // normally while an XHR for the same URL is blocked by CORS.
        return contentInspected === true;
    }

    function buildAssRenderAheadReplacement(originalValue) {
        return 'renderAhead:(window.WebOSAssRendererOptions&&window.WebOSAssRendererOptions.limitRenderAhead?window.WebOSAssRendererOptions.renderAheadMiB:' + originalValue + ')';
    }

    function buildPgsRenderAtVideoTimestampReplacement(methodPrefix) {
        return methodPrefix + '{if(this.video){var t=this.video.currentTime+this.$timeOffset;this.renderAtTimestamp(window.WebOSMonotonicMediaTime?window.WebOSMonotonicMediaTime.get(this.video,"pgs",t):t)}}';
    }

    function buildPgsAsyncSubtitleDataGuardReplacement() {
        return 'e.prototype.render=function(t){if(window.WebOSPgsRenderGuard&&!window.WebOSPgsRenderGuard.request(this,t))return;this.__webosLatestPgsIndex=t;window.WebOSPgsAsyncStats&&window.WebOSPgsAsyncStats.request(t);this.worker.postMessage({op:"requestSubtitleData",index:t})},e.prototype.onWorkerMessage=function(e){if("subtitleData"===e.data.op){if(e.data&&typeof e.data.index==="number"&&typeof this.__webosLatestPgsIndex==="number"&&e.data.index!==this.__webosLatestPgsIndex){window.WebOSPgsAsyncStats&&window.WebOSPgsAsyncStats.drop(e.data.index,this.__webosLatestPgsIndex);return}window.WebOSPgsAsyncStats&&window.WebOSPgsAsyncStats.draw(e.data&&e.data.index);var r=e.data.subtitleData;this.renderer&&this.renderer.draw(r)}else t.prototype.onWorkerMessage.call(this,e)}';
    }

    function buildPgsOffscreenRenderGuardReplacement() {
        return 'e.prototype.render=function(t){if(window.WebOSPgsRenderGuard&&!window.WebOSPgsRenderGuard.request(this,t))return;this.worker.postMessage({op:"render",index:t})}';
    }

    function buildPgsMainThreadRenderGuardReplacement(prototypeName, indexName, selfName, subtitleDataName) {
        return prototypeName + '.prototype.render=function(' + indexName + '){if(window.WebOSPgsRenderGuard&&!window.WebOSPgsRenderGuard.request(this,' + indexName + '))return;this.__webosLatestPgsIndex=' + indexName + ';window.WebOSPgsMainThreadStats&&window.WebOSPgsMainThreadStats.request(' + indexName + ');var ' + selfName + '=this,__webosRaf=window.requestAnimationFrame||function(e){return setTimeout(e,16)},__webosDefer=window.setTimeout||function(e){return __webosRaf(e)};__webosDefer((function(){if(' + selfName + '.__webosLatestPgsIndex!==' + indexName + '){window.WebOSPgsMainThreadStats&&window.WebOSPgsMainThreadStats.drop(' + indexName + ',' + selfName + '.__webosLatestPgsIndex);return}var ' + subtitleDataName + '=' + selfName + '.pgs.getSubtitleAtIndex(' + indexName + ');' + selfName + '.pgs.cacheSubtitleAtIndex(' + indexName + '+1);__webosRaf((function(){if(' + selfName + '.__webosLatestPgsIndex!==' + indexName + '){window.WebOSPgsMainThreadStats&&window.WebOSPgsMainThreadStats.drop(' + indexName + ',' + selfName + '.__webosLatestPgsIndex);return}window.WebOSPgsMainThreadStats&&window.WebOSPgsMainThreadStats.draw(' + indexName + ');' + selfName + '.renderer.draw(' + subtitleDataName + ')}))}),0)}';
    }

    function buildPgsLatestObjectDataReplacement(match, compositionName, paletteName, contextName, widthName, heightName, chunksName, indexName, arrayName, objectName) {
        return 'getPixelDataFromComposition=function(' + compositionName + ',' + paletteName + ',' + contextName + '){var ' + widthName + '=0,' + heightName + '=0,' + chunksName + '=[];if(window.WebOSPgsRendererOptions&&window.WebOSPgsRendererOptions.patchObjectReuse){for(var ' + indexName + '=' + contextName + '.length-1;' + indexName + '>=0;' + indexName + '--){var ' + objectName + '=' + contextName + '[' + indexName + '];if(' + objectName + '.id==' + compositionName + '.id){' + objectName + '.data&&' + chunksName + '.push(' + objectName + '.data);if(' + objectName + '.isFirstInSequence){' + widthName + '=' + objectName + '.width,' + heightName + '=' + objectName + '.height;break}}}' + chunksName + '.reverse()}else{for(var ' + indexName + '=0,' + arrayName + '=' + contextName + ';' + indexName + '<' + arrayName + '.length;' + indexName + '++){var ' + objectName + '=' + arrayName + '[' + indexName + '];' + objectName + '.id==' + compositionName + '.id&&(' + objectName + '.isFirstInSequence&&(' + widthName + '=' + objectName + '.width,' + heightName + '=' + objectName + '.height),' + objectName + '.data&&' + chunksName + '.push(' + objectName + '.data))}}if(0!=' + chunksName + '.length){';
    }

    function buildPgsForceMainThreadModeReplacement(match, optionsName, modeName, modeHelperName) {
        return 'createPgsRenderer=function(' + optionsName + '){var ' + modeName + ';switch(window.WebOSPgsRendererOptions&&window.WebOSPgsRendererOptions.forceMainThread?"mainThread":null!==(' + modeName + '=' + optionsName + '.mode)&&void 0!==' + modeName + '?' + modeName + ':' + modeHelperName + '.getRendererModeByPlatform()){';
    }

    function createPgsPatchResult(text) {
        return {
            text: text,
            patched: false,
            time: false,
            async: false,
            render: false,
            mainThread: false,
            objectData: false,
            mode: false,
            mayPatchTime: false,
            mayPatchAsync: false,
            mayPatchRender: false,
            mayPatchMainThread: false,
            mayPatchMode: false,
            mayPatchObjectData: false,
            missing: [],
            criticalMissing: false
        };
    }

    function patchAssRendererScriptText(text) {
        var result = {
            text: text,
            patched: false,
            mayPatch: false
        };

        if (!text || typeof text !== 'string' || text.indexOf('renderAhead') === -1) {
            return result;
        }

        // mayPatch says "this script has the option this patch exists for".
        // Deliberately still anchored on the value upstream ships, so an
        // unrelated `renderAhead` elsewhere in the bundle is not rewritten --
        // but a script that has the option and matches neither form is now
        // reported instead of silently leaving the toggle a no-op.
        result.mayPatch = true;

        var patched = text;
        patched = patched.replace(/renderAhead\s*:\s*(90\.0)\b/g, function (match, originalValue) {
            return buildAssRenderAheadReplacement(originalValue);
        });
        patched = patched.replace(/renderAhead\s*:\s*(90)(?!\.)\b/g, function (match, originalValue) {
            return buildAssRenderAheadReplacement(originalValue);
        });

        result.text = patched;
        result.patched = patched !== text;
        return result;
    }

    function patchPgsRendererScriptText(text, options) {
        var result = createPgsPatchResult(text);

        if (!text || typeof text !== 'string') {
            return result;
        }

        var mayPatchTime = text.indexOf('renderAtVideoTimestamp') !== -1 && text.indexOf('video.currentTime') !== -1;
        var mayPatchAsync = text.indexOf('requestSubtitleData') !== -1 && text.indexOf('subtitleData') !== -1;
        var mayPatchRender = text.indexOf('op:"render"') !== -1 && text.indexOf('transferControlToOffscreen') !== -1;
        var mayPatchMainThread = text.indexOf('getSubtitleAtIndex') !== -1 && text.indexOf('cacheSubtitleAtIndex') !== -1;
        var mayPatchObjectData = text.indexOf('getPixelDataFromComposition') !== -1 && text.indexOf('isFirstInSequence') !== -1;
        var mayPatchMode = text.indexOf('createPgsRenderer') !== -1 && text.indexOf('getRendererModeByPlatform') !== -1;

        result.mayPatchTime = mayPatchTime;
        result.mayPatchAsync = mayPatchAsync;
        result.mayPatchRender = mayPatchRender;
        result.mayPatchMainThread = mayPatchMainThread;
        result.mayPatchMode = mayPatchMode;
        result.mayPatchObjectData = mayPatchObjectData;

        if (!mayPatchTime && !mayPatchAsync && !mayPatchRender && !mayPatchMainThread && !mayPatchObjectData && !mayPatchMode) {
            return result;
        }

        var patched = text;
        if (mayPatchTime) {
            var beforeTimePatch = patched;
            var prototypeNeedle = 'renderAtVideoTimestamp=function(){this.video&&this.renderAtTimestamp(this.video.currentTime+this.$timeOffset)}';
            var prototypeReplacement = buildPgsRenderAtVideoTimestampReplacement('renderAtVideoTimestamp=function()');
            patched = patched.split(prototypeNeedle).join(prototypeReplacement);
            patched = patched.replace(
                /renderAtVideoTimestamp\s*=\s*function\s*\(\)\s*\{\s*this\.video\s*&&\s*this\.renderAtTimestamp\s*\(\s*this\.video\.currentTime\s*\+\s*this\.\$timeOffset\s*\)\s*\}/g,
                prototypeReplacement
            );
            patched = patched.replace(
                /renderAtVideoTimestamp\s*\(\)\s*\{\s*this\.video\s*&&\s*this\.renderAtTimestamp\s*\(\s*this\.video\.currentTime\s*\+\s*this\.\$timeOffset\s*\)\s*\}/g,
                buildPgsRenderAtVideoTimestampReplacement('renderAtVideoTimestamp()')
            );
            result.time = patched !== beforeTimePatch;
        }

        if (mayPatchObjectData) {
            var beforeObjectDataPatch = patched;
            patched = patched.replace(
                /getPixelDataFromComposition=function\((\w+),(\w+),(\w+)\)\{for\(var (\w+)=0,(\w+)=0,(\w+)=\[\],(\w+)=0,(\w+)=\3;\7<\8\.length;\7\+\+\)\{var (\w+)=\8\[\7\];\9\.id==\1\.id&&\(\9\.isFirstInSequence&&\(\4=\9\.width,\5=\9\.height\),\9\.data&&\6\.push\(\9\.data\)\)\}if\(0!=\6\.length\)\{/g,
                buildPgsLatestObjectDataReplacement
            );
            result.objectData = patched !== beforeObjectDataPatch;
        }

        if (mayPatchMainThread) {
            var beforeMainThreadPatch = patched;
            patched = patched.replace(
                /(\w+)\.prototype\.render=function\((\w+)\)\{var (\w+)=this,(\w+)=this\.pgs\.getSubtitleAtIndex\(\2\);requestAnimationFrame\(\(function\(\)\{\3\.renderer\.draw\(\4\)\}\)\),this\.pgs\.cacheSubtitleAtIndex\(\2\+1\)\}/g,
                function (match, prototypeName, indexName, selfName, subtitleDataName) {
                    return buildPgsMainThreadRenderGuardReplacement(prototypeName, indexName, selfName, subtitleDataName);
                }
            );
            result.mainThread = patched !== beforeMainThreadPatch;
        }

        if (mayPatchAsync) {
            var beforeAsyncPatch = patched;
            var asyncSubtitleDataNeedle = 'e.prototype.render=function(t){this.worker.postMessage({op:"requestSubtitleData",index:t})},e.prototype.onWorkerMessage=function(e){if("subtitleData"===e.data.op){var r=e.data.subtitleData;this.renderer&&this.renderer.draw(r)}else t.prototype.onWorkerMessage.call(this,e)}';
            patched = patched.split(asyncSubtitleDataNeedle).join(buildPgsAsyncSubtitleDataGuardReplacement());
            result.async = patched !== beforeAsyncPatch;
        }

        if (mayPatchRender) {
            var beforeRenderPatch = patched;
            var offscreenRenderNeedle = 'e.prototype.render=function(t){this.worker.postMessage({op:"render",index:t})}';
            patched = patched.split(offscreenRenderNeedle).join(buildPgsOffscreenRenderGuardReplacement());
            result.render = patched !== beforeRenderPatch;
        }

        if (mayPatchMode) {
            var beforeModePatch = patched;
            patched = patched.replace(
                /createPgsRenderer=function\((\w+)\)\{var (\w+);switch\(null!==\(\2=\1\.mode\)&&void 0!==\2\?\2:(\w+)\.getRendererModeByPlatform\(\)\)\{/g,
                buildPgsForceMainThreadModeReplacement
            );
            result.mode = patched !== beforeModePatch;
        }

        result.text = patched;
        result.patched = patched !== text;

        // A script that carries a marker but matched no replacement is a needle
        // that has gone stale -- most likely because the vendor bundle was
        // re-minified and the identifiers the async/render needles are pinned to
        // were renamed. That used to be invisible: only mode and objectData were
        // ever reported, so the render-order guard could disappear with nothing
        // but a lower count in the diagnostics overlay to show for it.
        var intended = [
            ['time', mayPatchTime, result.time],
            ['async', mayPatchAsync, result.async],
            ['render', mayPatchRender, result.render],
            ['mainThread', mayPatchMainThread, result.mainThread],
            ['objectData', mayPatchObjectData, result.objectData],
            ['mode', mayPatchMode, result.mode]
        ];
        for (var i = 0; i < intended.length; i++) {
            if (intended[i][1] && !intended[i][2]) {
                result.missing.push(intended[i][0]);
            }
        }

        result.criticalMissing = !!((options && options.forceMainThread && mayPatchMode && !result.mode)
            || (options && options.patchObjectReuse && mayPatchObjectData && !result.objectData));
        return result;
    }

    // The separately emitted wasm-bindgen module in Jellyfin Web 12.4
    // contains bare polyfill imports. A module worker has no webpack
    // resolver. Keep the server's bindings and its matching WASM binary.
    function patchLibbitsubWorkerGlue(text) {
        if (!text || !containsAll(text, ['PgsParser', 'VobSubParser', '__wbg_init', 'core-js/modules/'])) {
            return text;
        }
        var patched = text.replace(/\bimport\s*(['"])core-js\/modules\/[\w.-]+\.js\1\s*;/g, '');
        // Never send a partial rewrite with unresolved imports to a blob worker.
        return patched.indexOf('core-js/modules/') === -1 ? patched : text;
    }

    function patchLibbitsubPgsScriptText(text) {
        var result = createPgsPatchResult(text);
        result.progressivePlayer = false;
        if (!text || text.indexOf('WebOSPgsRendererOptions.enableProgressiveLoad') !== -1
            || text.indexOf('__webOsPgsSignal') !== -1) {
            return result;
        }
        var player = containsAll(text, ['[libbitsub] pgs', 'renderPgs', 'PgsRenderer']);
        var protocol = containsAll(text, ['loadPgsStreaming', 'beginPgs', 'appendPgs', 'finishPgs']);
        // A changed worker protocol must still be recognized as an incompatible
        // loader, especially if the same chunk also contains the player.
        var loader = protocol || containsAll(text, ['loadPgsBuffer', 'pgsParser', 'RANGE_FALLBACK']);
        if (!player && !loader) return result;
        if (loader && !protocol) result.missing.push('libbitsub loader protocol');

        // Jellyfin Web 12.4 ships the player and 1.11 loader separately.
        // Commit edits per chunk only when every rule made exactly the
        // expected number of changes. Count during replacement so a match
        // rejected by a callback cannot masquerade as an installed guard.
        var patched = text;
        var counts = {};
        var expected = {};
        function replace(name, required, pattern, transform) {
            expected[name] = required;
            counts[name] = 0;
            patched = patched.replace(pattern, function (match) {
                var replacement = transform.apply(null, arguments);
                if (replacement !== match) counts[name]++;
                return replacement;
            });
            if (counts[name] !== required) {
                result.missing.push(name === 'pgsConstructor' ? 'libbitsub PgsRenderer constructor'
                    : 'libbitsub ' + name + ' ' + counts[name] + '/' + required);
            }
        }

        if (player) {
            replace('pgsConstructor', 1, /\bnew\s+[\w$]+\.PgsRenderer\(\s*[\w$]+\s*\)/g, function (constructor) {
                return '(window.WebOSPgsRendererOptions&&window.WebOSPgsRendererOptions.enableProgressiveLoad'
                    + '||function(r){return r})(' + constructor + ')';
            });
        }
        if (loader) patchLibbitsubPgsDownload(text, replace);
        result.matchReport = {
            kind: loader ? 'loader' : 'player',
            matched: result.missing.length === 0,
            counts: counts,
            expected: expected
        };
        if (result.matchReport.matched) {
            result.text = patched;
            result.patched = true;
            result.progressivePlayer = player;
        }
        return result;
    }

    function patchLibbitsubPgsDownload(text, replace) {
        // 1.11 awaits the shared worker after assigning a session ID. A
        // track switch clears the ID. The main-thread fallback also yields
        // before allocating its parser. Exit via the loader's normal return
        // if disposal happened at either suspension point.
        function checkDisposed(match, context) {
            return text.indexOf('return ' + context + '.a(2)') === -1
                ? match : match + 'if(this.disposed)return ' + context + '.a(2);';
        }
        replace('workerResume', 1,
            /case \d+:(?=return this\.emitWorkerState\(!0,!1,this\.state\.sessionId\),([\w$]+)\.n=\d+,[\w$]+\(\{type:"beginPgs",sessionId:this\.state\.sessionId\}\))/g,
            checkDisposed
        );
        replace('parserResume', 2,
            /return ([\w$]+)\.n=\d+,this\.yieldToMain\(\);case \d+:(?=(?:return )?this\.pgsParser=new [\w$]+\()/g,
            checkDisposed
        );
        replace('retryResume', 1,
            /case \d+:(?=return ([\w$]+)\.p=\d+,[\w$]+=\1\.v,[^;]{0,160}this\.emitWarning\([\w$]+\("RANGE_FALLBACK","[^"]*",\{format:"pgs")/g,
            checkDisposed
        );
        // libbitsub's loader already passes options.signal to the probe,
        // stream and range requests. Scope the signal to PGS calls only.
        function addSignal(match) {
            return match + ',signal:this.__webOsPgsSignal';
        }
        replace('downloadSignal', 2,
            /preferRange:this\.rangeRequests(?=,onProgress:function\([\w$]+\)\{return [\w$]+\.emitLoadProgress\("pgs",)/g,
            addSignal
        );
        replace('retrySignal', 1,
            /"RANGE_FALLBACK","[^"]*",\{format:"pgs"[^;]{0,240}\{preferRange:this\.rangeRequests(?=\})/g,
            addSignal
        );
        // The main-thread retry schedules a second suspension *after* parser
        // allocation. Resolve its promise even when dispose() cleared the parser.
        replace('idleGuard', 1,
            /(new Promise\(\(function\(([\w$]+)\)\{)(\("undefined"!=typeof requestIdleCallback[^;]{0,300}?\(\(function\(\)\{)(?=var [\w$]+=([\w$]+)\.pgsParser\.load\()/g,
            function (match, prefix, resolve, schedule, self) {
                return prefix + 'var webOsParser=' + self + '.pgsParser;' + schedule
                    + 'if(' + self + '.disposed||!webOsParser||' + self + '.pgsParser!==webOsParser)return ' + resolve + '();';
            }
        );
        // The compiled range loader retains its last { data, ... } result
        // in the generator helper's closure. Keep the consumer's local byte
        // view intact, but remove the redundant reference from that result.
        // Match only PGS consumers (stream, full download and retry).
        function release(match, result) {
            return match + result + '.data=null,';
        }
        replace('downloadRelease', 2,
            /([\w$]+)=[\w$]+\.v,[\w$]+=\1\.data,[\w$]+=\1\.strategy,[\w$]+=\1\.rangeSupported,[\w$]+=\1\.total,(?=![\w$]+\|\|!this\.state\.sessionId|this\.emitLoadProgress\("pgs",)/g,
            release
        );
        replace('retryRelease', 1,
            /([\w$]+)=[\w$]+\.v,([\w$]+)=\1\.data,(?=[\w$]+\.n=\d+,this\.loadPgsBuffer\(\2,!1\))/g,
            release
        );
    }

    function patchSubtitleRendererScriptText(text, options) {
        var classification = classifyPgsRendererBackend(text, options && options.url);
        var pgsBackend = classification.backend;
        var ass = patchAssRendererScriptText(text, options);
        var pgs = pgsBackend === PGS_BACKEND_LIBBITSUB
            ? patchLibbitsubPgsScriptText(ass.text)
            : patchPgsRendererScriptText(ass.text, options);

        return {
            text: pgs.text,
            ass: ass,
            pgs: pgs,
            pgsBackend: pgsBackend,
            pgsBackendSource: classification.source,
            patched: pgs.text !== text
        };
    }

    Runtime.define('subtitles.assTimeSync', {
        getPredictedTime: getAssPredictedTime,
        evaluateVideoTimeSample: evaluateAssVideoTimeSample
    });

    Runtime.define('subtitles.scriptPatches', {
        PGS_BACKEND_UNKNOWN: PGS_BACKEND_UNKNOWN,
        PGS_BACKEND_LIBPGS: PGS_BACKEND_LIBPGS,
        PGS_BACKEND_LIBBITSUB: PGS_BACKEND_LIBBITSUB,
        classifyPgsRendererBackend: classifyPgsRendererBackend,
        detectPgsRendererBackend: detectPgsRendererBackend,
        shouldShowLegacyPgsFeatures: shouldShowLegacyPgsFeatures,
        hasUsableFetchedScriptContent: hasUsableFetchedScriptContent,
        shouldRetirePgsRendererUrlHint: shouldRetirePgsRendererUrlHint,
        buildAssRenderAheadReplacement: buildAssRenderAheadReplacement,
        buildPgsRenderAtVideoTimestampReplacement: buildPgsRenderAtVideoTimestampReplacement,
        buildPgsAsyncSubtitleDataGuardReplacement: buildPgsAsyncSubtitleDataGuardReplacement,
        buildPgsOffscreenRenderGuardReplacement: buildPgsOffscreenRenderGuardReplacement,
        buildPgsMainThreadRenderGuardReplacement: buildPgsMainThreadRenderGuardReplacement,
        buildPgsLatestObjectDataReplacement: buildPgsLatestObjectDataReplacement,
        buildPgsForceMainThreadModeReplacement: buildPgsForceMainThreadModeReplacement,
        patchAssRendererScriptText: patchAssRendererScriptText,
        patchPgsRendererScriptText: patchPgsRendererScriptText,
        patchLibbitsubWorkerGlue: patchLibbitsubWorkerGlue,
        patchSubtitleRendererScriptText: patchSubtitleRendererScriptText
    });
})(window);
