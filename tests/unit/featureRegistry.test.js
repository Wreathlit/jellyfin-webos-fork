const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { extractArray } = require('../../tools/extract-array');

const root = path.resolve(__dirname, '..', '..');
const runtimePath = path.join(root, 'frontend', 'js', 'injected', 'core', 'runtime.js');
const featuresPath = path.join(root, 'frontend', 'js', 'injected', 'core', 'features.js');
const indexPath = path.join(root, 'frontend', 'js', 'index.js');

function loadFeatureRegistry() {
    const window = {};
    const context = {
        window: window
    };

    vm.runInNewContext(fs.readFileSync(runtimePath, 'utf8'), context, {
        filename: runtimePath
    });
    vm.runInNewContext(fs.readFileSync(featuresPath, 'utf8'), context, {
        filename: featuresPath
    });
    vm.runInNewContext(fs.readFileSync(featuresPath, 'utf8'), context, {
        filename: featuresPath + '#repeat'
    });

    const runtime = window.__JellyfinWebOSPatchRuntime;
    assert.strictEqual(runtime.moduleOrder.filter((name) => name === 'core.features').length, 1, 'runtime should de-duplicate module order');
    return runtime.get('core.features');
}

function extractAllowedFeatureOverrides() {
    // Through the shared reader, which drops commented-out entries. The copy
    // this replaces stripped no comments at all, so commenting a key out of
    // the whitelist during debugging still satisfied the assertion below
    // while the shell silently stopped broadcasting that override.
    return extractArray(fs.readFileSync(indexPath, 'utf8'), 'allowed').sort();
}

const registry = loadFeatureRegistry();
assert(registry, 'feature registry should register core.features');

const expectedDefinitions = {
    preferHdrHlsEnabled: {
        storageKey: 'webos_prefer_hdr_hls',
        defaultValue: true,
        group: 'hdr'
    },
    playbackDiagnosticsEnabled: {
        storageKey: 'webos_playback_diagnostics_overlay',
        defaultValue: false,
        group: 'diagnostics'
    },
    disableAssRenderAhead: {
        storageKey: 'webos_disable_ass_render_ahead',
        defaultValue: true,
        group: 'ass'
    },
    assTimeSyncFixEnabled: {
        storageKey: 'webos_ass_time_sync_fix',
        defaultValue: true,
        group: 'ass'
    },
    pgsForceMainThread: {
        storageKey: 'webos_pgs_force_main_thread',
        defaultValue: true,
        group: 'pgs'
    },
    pgsPatchObjectReuse: {
        storageKey: 'webos_pgs_patch_object_reuse',
        defaultValue: true,
        group: 'pgs'
    },
    lpcmAudioCopyEnabled: {
        storageKey: 'webos_lpcm_audio_copy',
        defaultValue: false,
        group: 'audio'
    }
};

const expectedNumberDefinitions = {
    hdrUiDimBrightness: {
        storageKey: 'webos_hdr_ui_dim_brightness',
        defaultValue: 0.3,
        minValue: 0.05,
        maxValue: 1,
        group: 'hdr'
    },
    hdrSubtitleOpacity: {
        storageKey: 'webos_hdr_subtitle_opacity',
        defaultValue: 0.62,
        minValue: 0.25,
        maxValue: 1,
        group: 'hdr'
    }
};

const definitions = registry.getBooleanDefinitions();
const keys = JSON.parse(JSON.stringify(definitions.map((definition) => definition.key).sort()));
assert.deepStrictEqual(keys, extractAllowedFeatureOverrides(), 'feature registry and host whitelist should match');
assert.deepStrictEqual(keys, Object.keys(expectedDefinitions).sort(), 'feature registry should contain the expected feature set');

for (let i = 0; i < definitions.length; i++) {
    const definition = definitions[i];
    const expectedDefinition = expectedDefinitions[definition.key];
    assert(definition.key, 'feature key is required');
    assert(definition.storageKey, definition.key + ' storageKey is required');
    assert.strictEqual(typeof definition.defaultValue, 'boolean', definition.key + ' defaultValue should be boolean');
    assert(definition.title, definition.key + ' title is required');
    assert(definition.description, definition.key + ' description is required');
    assert.deepStrictEqual({
        storageKey: definition.storageKey,
        defaultValue: definition.defaultValue,
        group: definition.group
    }, expectedDefinition, definition.key + ' definition should keep its public contract');
}

const numberDefinitions = registry.getNumberDefinitions();
const numberKeys = JSON.parse(JSON.stringify(numberDefinitions.map((definition) => definition.key).sort()));
assert.deepStrictEqual(numberKeys, Object.keys(expectedNumberDefinitions).sort(), 'feature registry should contain expected numeric settings');

for (let i = 0; i < numberDefinitions.length; i++) {
    const definition = numberDefinitions[i];
    const expectedDefinition = expectedNumberDefinitions[definition.key];
    assert(definition.key, 'numeric setting key is required');
    assert(definition.storageKey, definition.key + ' storageKey is required');
    assert.strictEqual(typeof definition.defaultValue, 'number', definition.key + ' defaultValue should be numeric');
    assert.strictEqual(typeof definition.minValue, 'number', definition.key + ' minValue should be numeric');
    assert.strictEqual(typeof definition.maxValue, 'number', definition.key + ' maxValue should be numeric');
    assert(definition.title, definition.key + ' title is required');
    assert(definition.description, definition.key + ' description is required');
    assert.deepStrictEqual({
        storageKey: definition.storageKey,
        defaultValue: definition.defaultValue,
        minValue: definition.minValue,
        maxValue: definition.maxValue,
        group: definition.group
    }, expectedDefinition, definition.key + ' definition should keep its public numeric contract');
}

assert.strictEqual(registry.getDefaultValue('playbackDiagnosticsEnabled', true), false);
assert.strictEqual(registry.getInitialBooleanValue('preferHdrHlsEnabled', {}), true);
assert.strictEqual(registry.getInitialBooleanValue('preferHdrHlsEnabled', { preferHdrHlsEnabled: false }), false);
assert.strictEqual(registry.getDefaultValue('disableAssRenderAhead', false), true);
assert.strictEqual(registry.getInitialBooleanValue('lpcmAudioCopyEnabled', {
    lpcmAudioCopyEnabled: true
}, false), true);

const storage = {
    values: {
        webos_disable_ass_render_ahead: '0',
        webos_ass_time_sync_fix: '1',
        webos_hdr_ui_dim_brightness: '1.5',
        webos_hdr_subtitle_opacity: '0.123'
    },
    getItem: function (key) {
        return Object.prototype.hasOwnProperty.call(this.values, key) ? this.values[key] : null;
    },
    setItem: function (key, value) {
        this.values[key] = value;
    }
};

assert.strictEqual(registry.loadBooleanValue('disableAssRenderAhead', storage, true), false);
assert.strictEqual(registry.loadBooleanValue('assTimeSyncFixEnabled', storage, false), true);
registry.saveBooleanValue('lpcmAudioCopyEnabled', storage, true);
assert.strictEqual(storage.values.webos_lpcm_audio_copy, 'true');
assert.strictEqual(registry.loadNumberValue('hdrUiDimBrightness', storage, 0.3), 1, 'brightness should clamp to max');
assert.strictEqual(registry.loadNumberValue('hdrSubtitleOpacity', storage, 0.62), 0.25, 'subtitle opacity should clamp to min');
assert.strictEqual(registry.loadNumberValue('hdrUiDimBrightness', {
    getItem: function () {
        return 'bad';
    }
}, 0.44), 0.44, 'invalid numeric settings should use fallback');
registry.saveNumberValue('hdrUiDimBrightness', storage, 0.333);
registry.saveNumberValue('hdrSubtitleOpacity', storage, 0.987);
assert.strictEqual(storage.values.webos_hdr_ui_dim_brightness, '0.33');
assert.strictEqual(storage.values.webos_hdr_subtitle_opacity, '0.99');

const payload = registry.createOverridePayload({
    preferHdrHlsEnabled: false,
    playbackDiagnosticsEnabled: true,
    disableAssRenderAhead: false,
    assTimeSyncFixEnabled: true,
    pgsForceMainThread: false,
    pgsPatchObjectReuse: true,
    lpcmAudioCopyEnabled: true,
    unrelated: true
});
assert.deepStrictEqual(Object.keys(payload).sort(), keys);
assert.strictEqual(payload.preferHdrHlsEnabled, false);
assert.strictEqual(payload.unrelated, undefined);

assert.strictEqual(registry.parseStoredBoolean('1', false), true);
assert.strictEqual(registry.parseStoredBoolean('false', true), false);
assert.strictEqual(registry.parseStoredBoolean('invalid', true), true);
assert.strictEqual(registry.parseStoredNumber('0.5', 0.3, 0.05, 1), 0.5);
assert.strictEqual(registry.parseStoredNumber('2', 0.3, 0.05, 1), 1);
assert.strictEqual(registry.parseStoredNumber('bad', 0.3, 0.05, 1), 0.3);
