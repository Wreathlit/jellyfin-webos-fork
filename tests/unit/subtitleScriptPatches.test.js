const assert = require('assert');
const vm = require('vm');
const { loadInjectedModules } = require('../helpers/injectedRuntime');


// Loaded through the real injection manifest, so a module that gains a
// dependency cannot silently degrade inside its own test.
function loadScriptPatches() {
    return loadInjectedModules('scriptPatches.js').get('subtitles.scriptPatches');
}

const patches = loadScriptPatches();
assert(patches, 'subtitles.scriptPatches should register');

{
    assert.strictEqual(patches.hasUsableFetchedScriptContent(200, ''), true);
    assert.strictEqual(patches.hasUsableFetchedScriptContent(0, 'renderer code'), true);
    assert.strictEqual(
        patches.hasUsableFetchedScriptContent(0, ''),
        false,
        'status 0 with no readable body may be a CORS failure'
    );
    assert.strictEqual(patches.hasUsableFetchedScriptContent(404, 'error page'), false);

    assert.strictEqual(patches.shouldRetirePgsRendererUrlHint(true), true);
    assert.strictEqual(
        patches.shouldRetirePgsRendererUrlHint(false),
        false,
        'a failed XHR cannot disprove a URL hint because the original script may still execute'
    );
    assert.strictEqual(patches.shouldRetirePgsRendererUrlHint(), false);
}

{
    assert.strictEqual(
        patches.detectPgsRendererBackend('', '/web/libbitsub.abc123.js'),
        patches.PGS_BACKEND_LIBBITSUB
    );
    assert.strictEqual(
        patches.detectPgsRendererBackend('console.debug("[libbitsub] pgs", event);', '/web/htmlVideoPlayer.js'),
        patches.PGS_BACKEND_LIBBITSUB
    );
    assert.strictEqual(
        patches.detectPgsRendererBackend('WORKER_FALLBACK;emitEvent({type:"worker-state"});', '/web/chunk.js'),
        patches.PGS_BACKEND_LIBBITSUB
    );
    assert.strictEqual(
        patches.detectPgsRendererBackend('beginPgs();appendPgs();finishPgs();', '/web/chunk.js'),
        patches.PGS_BACKEND_LIBBITSUB
    );
    assert.strictEqual(patches.shouldShowLegacyPgsFeatures(patches.PGS_BACKEND_LIBBITSUB), false);
}

{
    assert.strictEqual(
        patches.detectPgsRendererBackend('createPgsRenderer();getRendererModeByPlatform();', '/web/chunk.js'),
        patches.PGS_BACKEND_LIBPGS
    );
    assert.strictEqual(
        patches.detectPgsRendererBackend('getPixelDataFromComposition();isFirstInSequence;', '/web/chunk.js'),
        patches.PGS_BACKEND_LIBPGS
    );
    assert.strictEqual(patches.shouldShowLegacyPgsFeatures(patches.PGS_BACKEND_LIBPGS), true);
    assert.strictEqual(patches.shouldShowLegacyPgsFeatures(patches.PGS_BACKEND_UNKNOWN), true);
}

{
    assert.strictEqual(
        patches.detectPgsRendererBackend('var renderer = new PgsRenderer(options);', '/web/chunk.js'),
        patches.PGS_BACKEND_UNKNOWN
    );
    // Content markers beat URL hints: a libpgs bundle served from a
    // 'libbitsub'-named URL must classify as libpgs.
    assert.strictEqual(
        patches.detectPgsRendererBackend('createPgsRenderer();getRendererModeByPlatform();', '/web/libbitsub.abc123.js'),
        patches.PGS_BACKEND_LIBPGS
    );
    // A real libbitsub bundle keeps winning even when compat shims carry
    // incidental libpgs-shaped strings.
    assert.strictEqual(
        patches.detectPgsRendererBackend('WORKER_FALLBACK;emitEvent({type:"worker-state"});createPgsRenderer();getRendererModeByPlatform();', '/web/libbitsub.abc123.js'),
        patches.PGS_BACKEND_LIBBITSUB
    );
    assert.strictEqual(
        patches.detectPgsRendererBackend('replace libpgs with libbitsub', '/web/migration.js'),
        patches.PGS_BACKEND_UNKNOWN
    );
    assert.strictEqual(
        patches.detectPgsRendererBackend('replace libpgs with libbitsub;createPgsRenderer();getRendererModeByPlatform();', '/web/migration.js'),
        patches.PGS_BACKEND_LIBPGS
    );
}

{
    // The classification must report where the evidence came from: content
    // markers count as 'text', a URL fall-through stays 'url' so the shell can
    // keep a URL-hint-only latch correctable instead of hardening it.
    const fromContent = patches.classifyPgsRendererBackend('createPgsRenderer();getRendererModeByPlatform();', '/web/chunk.js');
    assert.strictEqual(fromContent.backend, patches.PGS_BACKEND_LIBPGS);
    assert.strictEqual(fromContent.source, 'text');

    const fromUrl = patches.classifyPgsRendererBackend('', '/web/libbitsub.abc123.js');
    assert.strictEqual(fromUrl.backend, patches.PGS_BACKEND_LIBBITSUB);
    assert.strictEqual(fromUrl.source, 'url');

    const fromLibpgsUrl = patches.classifyPgsRendererBackend('', '/web/libpgs.js');
    assert.strictEqual(fromLibpgsUrl.backend, patches.PGS_BACKEND_LIBPGS);
    assert.strictEqual(fromLibpgsUrl.source, 'url');

    const fromNothing = patches.classifyPgsRendererBackend('', '/web/chunk.js');
    assert.strictEqual(fromNothing.backend, patches.PGS_BACKEND_UNKNOWN);
    assert.strictEqual(fromNothing.source, '');

    // A URL-only classification must flow through patchSubtitleRendererScriptText
    // with its true source so the shell never mistakes it for content proof.
    assert.strictEqual(
        patches.patchSubtitleRendererScriptText('var x = 1;', { url: '/web/libbitsub.abc123.js' }).pgsBackendSource,
        'url'
    );
    assert.strictEqual(
        patches.patchSubtitleRendererScriptText('WORKER_FALLBACK;emitEvent({type:"worker-state"});', { url: '/web/chunk.js' }).pgsBackendSource,
        'text'
    );
}

{
    const prefix = 'function renderPgs(){console.debug("[libbitsub] pgs");return new lib.PgsRenderer';
    const changed = prefix + '({video:video})}';
    const unknown = patches.patchSubtitleRendererScriptText(changed);
    assert.strictEqual(unknown.text, changed, 'keep unknown constructor signatures unchanged');
    assert.strictEqual(unknown.pgs.progressivePlayer, false);
    assert.ok(unknown.pgs.missing.includes('libbitsub PgsRenderer constructor'));
    assert.strictEqual(unknown.pgs.matchReport.kind, 'player');
    assert.strictEqual(unknown.pgs.matchReport.matched, false);
    assert.deepStrictEqual({ ...unknown.pgs.matchReport.counts }, { pgsConstructor: 0 });
    assert.deepStrictEqual({ ...unknown.pgs.matchReport.expected }, { pgsConstructor: 1 });
    const duplicate = prefix + '(options)};function extra(){return new lib.PgsRenderer(other)}';
    const ambiguous = patches.patchSubtitleRendererScriptText(duplicate);
    assert.strictEqual(ambiguous.text, duplicate);
    assert.strictEqual(ambiguous.pgs.matchReport.counts.pgsConstructor, 2);
    assert.strictEqual(ambiguous.pgs.matchReport.matched, false);
    assert.strictEqual(ambiguous.pgs.progressivePlayer, false);
    assert.ok(ambiguous.pgs.missing.length);
    const supported = patches.patchSubtitleRendererScriptText(prefix + '(options)}');
    assert.strictEqual(supported.pgs.patched, true);
    assert.strictEqual(supported.pgs.matchReport.matched, true);
    assert.strictEqual(supported.pgs.matchReport.counts.pgsConstructor, 1);
    assert.strictEqual(supported.pgs.missing.length, 0);
    const repeated = patches.patchSubtitleRendererScriptText(supported.text);
    assert.strictEqual(repeated.text, supported.text);
    assert.strictEqual(repeated.pgs.missing.length, 0, 'skip already patched players without a warning');
    assert.strictEqual(repeated.pgs.matchReport, undefined);
}

for (const source of [
    'var unrelated = true;',
    'console.debug("[libbitsub] pgs", event);',
    'function renderPgs(event){console.debug("[libbitsub] pgs", event)}',
    'beginPgs();appendPgs();finishPgs();',
    'WORKER_FALLBACK;emitEvent({type:"worker-state"});'
]) {
    const result = patches.patchSubtitleRendererScriptText(source, { url: '/web/libbitsub.abc123.js' });
    assert.strictEqual(result.pgs.matchReport, undefined, 'a backend hint alone is not a loader or player');
    assert.strictEqual(result.pgs.missing.length, 0);
}

{
    const source = 'var opts={renderAhead:90.0};var opts2={renderAhead:90};';
    const result = patches.patchAssRendererScriptText(source);

    assert.strictEqual(result.patched, true);
    assert(result.text.indexOf('window.WebOSAssRendererOptions') !== -1);
    assert(result.text.indexOf('limitRenderAhead') !== -1);
    assert(result.text.indexOf('renderAhead:(window.WebOSAssRendererOptions&&window.WebOSAssRendererOptions.limitRenderAhead?window.WebOSAssRendererOptions.renderAheadMiB:90.0)') !== -1);
    assert(result.text.indexOf('renderAhead:(window.WebOSAssRendererOptions&&window.WebOSAssRendererOptions.limitRenderAhead?window.WebOSAssRendererOptions.renderAheadMiB:90)') !== -1);
}

{
    const source = 'var opts={renderAhead:30};';
    const result = patches.patchAssRendererScriptText(source);

    assert.strictEqual(result.text, source);
    assert.strictEqual(result.patched, false);
}

{
    const source = 'a.prototype.renderAtVideoTimestamp=function(){this.video&&this.renderAtTimestamp(this.video.currentTime+this.$timeOffset)}';
    const result = patches.patchPgsRendererScriptText(source, {});

    assert.strictEqual(result.time, true);
    assert(result.text.indexOf('window.WebOSMonotonicMediaTime') !== -1);
}

{
    const source = 'e.prototype.render=function(t){this.worker.postMessage({op:"requestSubtitleData",index:t})},e.prototype.onWorkerMessage=function(e){if("subtitleData"===e.data.op){var r=e.data.subtitleData;this.renderer&&this.renderer.draw(r)}else t.prototype.onWorkerMessage.call(this,e)}';
    const result = patches.patchPgsRendererScriptText(source, {});

    assert.strictEqual(result.async, true);
    assert(result.text.indexOf('window.WebOSPgsRenderGuard') !== -1);
    assert(result.text.indexOf('window.WebOSPgsAsyncStats') !== -1);
}

{
    const source = 'transferControlToOffscreen;e.prototype.render=function(t){this.worker.postMessage({op:"render",index:t})}';
    const result = patches.patchPgsRendererScriptText(source, {});

    assert.strictEqual(result.render, true);
    assert(result.text.indexOf('window.WebOSPgsRenderGuard') !== -1);
}

{
    const source = 'a.prototype.render=function(b){var c=this,d=this.pgs.getSubtitleAtIndex(b);requestAnimationFrame((function(){c.renderer.draw(d)})),this.pgs.cacheSubtitleAtIndex(b+1)}';
    const result = patches.patchPgsRendererScriptText(source, {});

    assert.strictEqual(result.mainThread, true);
    assert(result.text.indexOf('window.WebOSPgsMainThreadStats') !== -1);
    assert(result.text.indexOf('setTimeout') !== -1);
}

{
    const source = 'getPixelDataFromComposition=function(a,b,c){for(var d=0,e=0,f=[],g=0,h=c;g<h.length;g++){var i=h[g];i.id==a.id&&(i.isFirstInSequence&&(d=i.width,e=i.height),i.data&&f.push(i.data))}if(0!=f.length){return f}}';
    const result = patches.patchPgsRendererScriptText(source, {
        patchObjectReuse: true
    });

    assert.strictEqual(result.objectData, true);
    assert.strictEqual(result.criticalMissing, false);
    assert(result.text.indexOf('window.WebOSPgsRendererOptions') !== -1);
    assert(result.text.indexOf('patchObjectReuse') !== -1);
}

{
    const source = 'createPgsRenderer=function(a){var b;switch(null!==(b=a.mode)&&void 0!==b?b:c.getRendererModeByPlatform()){case"mainThread":return 1}}';
    const result = patches.patchPgsRendererScriptText(source, {
        forceMainThread: true
    });

    assert.strictEqual(result.mode, true);
    assert.strictEqual(result.criticalMissing, false);
    assert(result.text.indexOf('forceMainThread') !== -1);
}

{
    const source = 'createPgsRenderer=function(a){switch(a.mode||b.getRendererModeByPlatform()){case"mainThread":return 1}}';
    const result = patches.patchPgsRendererScriptText(source, {
        forceMainThread: true
    });

    assert.strictEqual(result.mayPatchMode, true);
    assert.strictEqual(result.mode, false);
    assert.strictEqual(result.criticalMissing, true);
}

{
    const source = 'renderAhead:90;e.prototype.render=function(t){this.worker.postMessage({op:"requestSubtitleData",index:t})},e.prototype.onWorkerMessage=function(e){if("subtitleData"===e.data.op){var r=e.data.subtitleData;this.renderer&&this.renderer.draw(r)}else t.prototype.onWorkerMessage.call(this,e)}';
    const result = patches.patchSubtitleRendererScriptText(source, {
        url: '/web/libpgs.js'
    });

    assert.strictEqual(result.patched, true);
    assert.strictEqual(result.ass.patched, true);
    assert.strictEqual(result.pgs.async, true);
    assert.strictEqual(result.pgsBackend, patches.PGS_BACKEND_LIBPGS);
}

{
    const legacyPgsNeedle = 'e.prototype.render=function(t){this.worker.postMessage({op:"requestSubtitleData",index:t})},e.prototype.onWorkerMessage=function(e){if("subtitleData"===e.data.op){var r=e.data.subtitleData;this.renderer&&this.renderer.draw(r)}else t.prototype.onWorkerMessage.call(this,e)}';
    const source = 'console.warn("[libbitsub] worker prewarm failed");renderAhead:90;' + legacyPgsNeedle;
    const result = patches.patchSubtitleRendererScriptText(source, {
        url: '/web/htmlVideoPlayer.js'
    });

    assert.strictEqual(result.ass.patched, true);
    assert.strictEqual(result.pgs.patched, false);
    assert.strictEqual(result.pgs.async, false, 'legacy libpgs hooks must be skipped for libbitsub');
    assert.strictEqual(result.text.indexOf('window.WebOSPgsRenderGuard'), -1);
    assert(result.text.indexOf(legacyPgsNeedle) !== -1, 'the libpgs-shaped text must remain untouched');
    assert.strictEqual(result.pgsBackend, patches.PGS_BACKEND_LIBBITSUB);
}

{
    const source = 'e.prototype.render=function(t){this.worker.postMessage({op:"requestSubtitleData",index:t})},e.prototype.onWorkerMessage=function(e){if("subtitleData"===e.data.op){var r=e.data.subtitleData;this.renderer&&this.renderer.draw(r)}else t.prototype.onWorkerMessage.call(this,e)}';
    const result = patches.patchSubtitleRendererScriptText(source, {
        url: '/web/libbitsub.abc123.js'
    });

    assert.strictEqual(result.pgsBackend, patches.PGS_BACKEND_LIBBITSUB);
    assert.strictEqual(result.pgs.patched, false, 'a libbitsub URL should gate legacy PGS patching before source inspection');
    assert.strictEqual(result.text, source);
}

// These patches are string surgery on a minified vendor bundle, and every
// assertion above only checks that a marker substring turned up. A replacement
// template with unbalanced parentheses would satisfy all of them and still make
// the whole renderer script a parse error on the TV, taking subtitles with it.
// Compile each patched result so a broken template fails here instead.
{
    function assertCompiles(text, label) {
        try {
            new vm.Script(text, { filename: label });
        } catch (error) {
            assert.fail(label + ' must stay syntactically valid after patching: ' + error.message);
        }
    }

    const assSource = 'var opts={renderAhead:90.0};var opts2={renderAhead:90};';
    assertCompiles(patches.patchAssRendererScriptText(assSource).text, 'patched ASS renderer');

    const pgsSources = {
        'PGS time patch':
            'a.prototype.renderAtVideoTimestamp=function(){this.video&&this.renderAtTimestamp(this.video.currentTime+this.$timeOffset)}',
        'PGS async patch':
            'e.prototype.render=function(t){this.worker.postMessage({op:"requestSubtitleData",index:t})},e.prototype.onWorkerMessage=function(e){if("subtitleData"===e.data.op){var r=e.data.subtitleData;this.renderer&&this.renderer.draw(r)}else t.prototype.onWorkerMessage.call(this,e)}',
        'PGS render patch':
            'transferControlToOffscreen;e.prototype.render=function(t){this.worker.postMessage({op:"render",index:t})}'
    };

    for (const label of Object.keys(pgsSources)) {
        const result = patches.patchPgsRendererScriptText(pgsSources[label], {});
        assertCompiles(result.text, label);
    }

    // The main-thread and object-reuse options take different branches, so they
    // need their own compile check rather than riding on the defaults above.
    const optioned = patches.patchPgsRendererScriptText(
        pgsSources['PGS render patch'],
        { forceMainThread: true, patchObjectReuse: true }
    );
    assertCompiles(optioned.text, 'PGS renderer with all options');
}

// --- a needle that has gone stale must say so -------------------------------
//
// Two of the PGS needles are pinned to the minifier's own identifiers, so any
// re-minification of the vendor bundle stops them matching. Only mode and
// objectData were ever reported, so the render-order guard could disappear with
// nothing but a lower count in the diagnostics overlay to show for it.
{
    // Carries the markers the may-patch tests look for, in a shape none of the
    // replacements match -- which is what a renamed identifier looks like.
    const renamed = 'x.prototype.render=function(q){var z=this,w=this.pgs.getSubtitleAtIndex(q);'
        + 'requestAnimationFrame(function(){z.renderer.draw(w)}),this.pgs.cacheSubtitleAtIndex(q+2)};'
        + 'getPixelDataFromComposition=function(a,b,c){var d=a.isFirstInSequence;};'
        + 'createPgsRenderer=function(o){o.mode;getRendererModeByPlatform()};'
        + 'y.prototype.render=function(k){this.worker.postMessage({op:"render",index:k})};'
        + 'canvas.transferControlToOffscreen();'
        + 'z.prototype.load=function(){this.worker.postMessage({op:"requestSubtitleData"});var s=e.data.subtitleData;};'
        + 'renderAtVideoTimestamp=function(){var t=this.video.currentTime;};';

    const result = patches.patchPgsRendererScriptText(renamed, {});
    assert.ok(Array.isArray(result.missing), 'the result must report what it could not match');
    for (const name of ['time', 'render', 'mainThread', 'objectData', 'mode']) {
        assert.ok(
            result.missing.indexOf(name) !== -1,
            name + ' was recognised as present and did not match, so it must be reported: '
                + JSON.stringify(result.missing)
        );
    }

    // A script with none of the markers is not a miss, it is simply not a PGS
    // renderer.
    // Length, not deepStrictEqual: the array comes from the module's vm realm,
    // so its prototype is not this realm's Array.prototype.
    assert.strictEqual(
        patches.patchPgsRendererScriptText('var unrelated = 1;', {}).missing.length,
        0,
        'a script that carries no marker must not be reported as a stale needle'
    );

    // And the ASS side reports the same way.
    assert.strictEqual(
        patches.patchAssRendererScriptText('var opts = { renderAhead: 42 };').mayPatch,
        true,
        'a script carrying the option is a candidate'
    );
    assert.strictEqual(
        patches.patchAssRendererScriptText('var opts = { renderAhead: 42 };').patched,
        false,
        'and it did not match, which is what the caller warns about'
    );
    assert.strictEqual(
        patches.patchAssRendererScriptText('var unrelated = 1;').mayPatch,
        false,
        'a script without the option is not a candidate'
    );
}
