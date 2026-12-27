const assert = require('node:assert/strict');
const { checkManifest } = require('../../tools/check-injected-assets');
const { extractArray } = require('../../tools/extract-array');

const runtime = 'js/injected/core/runtime.js';
const main = 'js/webOS.js';
const provider = 'js/injected/a.js';
const consumer = 'js/injected/b.js';
const other = 'js/injected/c.js';
const sources = {
    [runtime]: '',
    [provider]: "Runtime.define('a', {}); Runtime.define('alias', {});",
    [consumer]: "Runtime.define('b', { read() { return Runtime.get('alias'); } });",
    [other]: "// Runtime.get('absent')\nRuntime.define('c', {});",
    [main]: "webOSPatchRuntime.get('b');"
};
const scripts = [runtime, provider, consumer, other, main];
const css = 'css/webOS.css';
function check(order, styles = [css]) {
    return checkManifest({ scripts: order, styles }, [runtime, provider, consumer, other], url => sources[url]);
}

assert.deepEqual(check(scripts), []);
assert.deepEqual(check([runtime, other, provider, consumer, main]), [], 'unrelated modules can move');
assert.match(check([runtime, consumer, provider, other, main]).join(), /requires alias/);
assert.match(check(scripts.filter(url => url !== other)).join(), /Unregistered module/);
assert.match(check([provider, runtime, consumer, other, main]).join(), /runtime.js must load first/);
assert.match(check([runtime, provider, consumer, main, other]).join(), /webOS.js must load last/);
assert.match(check([runtime, provider, provider, consumer, other, main]).join(), /Duplicate asset/);
assert.match(check(scripts, [css, css]).join(), /Duplicate asset/);
assert.match(check(scripts, []).join(), /Missing stylesheet/);
assert.match(check([...scripts, 'missing.js']).join(), /Missing script/);
sources[other] = "Runtime.define('a', {});";
assert.match(check(scripts).join(), /Duplicate module/);

assert.deepEqual(extractArray("// var list = ['old'];\nvar list = ['a', /*'b'*/ 'c'];", 'list'), ['a', 'c']);
assert.throws(() => extractArray("var list = ['a' + suffix];", 'list'), /string literals/);
