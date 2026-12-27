const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { extractArray, visitNodes } = require('./extract-array');

const root = path.resolve(__dirname, '..');
const frontend = path.join(root, 'frontend');

function readManifest() {
    const source = fs.readFileSync(path.join(frontend, 'js/index.js'), 'utf8');
    return {
        scripts: extractArray(source, 'injectedScriptUrls'),
        styles: extractArray(source, 'injectedStyleUrls')
    };
}

// Verify actual module dependencies, including lazy reads: the test harness
// can stop at any module and should still be able to exercise its API.
function checkManifest({ scripts, styles }, modules, readScript) {
    const errors = [];
    const seen = new Set();
    const providers = new Map();
    for (const url of [...scripts, ...styles]) {
        if (seen.has(url)) errors.push('Duplicate asset: ' + url);
        seen.add(url);
    }
    if (scripts[0] !== 'js/injected/core/runtime.js') errors.push('core/runtime.js must load first');
    if (scripts.at(-1) !== 'js/webOS.js') errors.push('webOS.js must load last');
    if (!styles.includes('css/webOS.css')) errors.push('Missing stylesheet css/webOS.css');
    for (const file of modules) {
        if (!scripts.includes(file)) errors.push('Unregistered module: ' + file);
    }
    for (const url of scripts) {
        const source = readScript(url);
        if (source == null) {
            errors.push('Missing script: ' + url);
            continue;
        }
        visitNodes(source, 'CallExpression', ({ callee, arguments: args }) => {
            if (callee.type !== 'MemberExpression' || !['Runtime', 'webOSPatchRuntime'].includes(callee.object.name)) return;
            const method = callee.property.name;
            if (method !== 'define' && method !== 'get') return;
            const name = args[0]?.value;
            if (typeof name !== 'string') {
                errors.push(url + ' needs a literal module name for ' + method);
            } else if (method === 'define') {
                if (providers.has(name)) errors.push('Duplicate module: ' + name);
                providers.set(name, url);
            } else if (!providers.has(name)) {
                errors.push(url + ' requires ' + name + ' to load first');
            }
        });
    }
    return errors;
}

function main() {
    const manifest = readManifest();
    const modules = fs.readdirSync(path.join(frontend, 'js/injected'), { recursive: true })
        .filter(file => file.endsWith('.js'))
        .map(file => 'js/injected/' + file.replace(/\\/g, '/'));
    const errors = checkManifest(manifest, modules, url => {
        const file = path.join(frontend, url);
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    });
    const tracked = new Set(childProcess.execFileSync('git', ['ls-files', '-z', '--', 'frontend'],
        { cwd: root, encoding: 'utf8' }).split('\0'));
    for (const url of manifest.styles) {
        if (!fs.existsSync(path.join(frontend, url))) errors.push('Missing stylesheet: ' + url);
    }
    for (const url of [...manifest.scripts, ...manifest.styles]) {
        if (!tracked.has('frontend/' + url)) errors.push('Untracked asset: ' + url);
    }
    if (errors.length) {
        console.error(errors.join('\n'));
        process.exitCode = 1;
    } else {
        console.log('Injected assets are complete, tracked and in dependency order.');
    }
}

if (require.main === module) main();
module.exports = { readManifest, checkManifest };
