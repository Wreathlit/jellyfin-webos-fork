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

function propertyName(member) {
    return member.computed ? member.property.value : member.property.name;
}

function isRuntime(node, aliases) {
    if (!node) return false;
    if (node.type === 'Identifier') return aliases.has(node.name);
    if (node.type === 'MemberExpression') {
        return node.object.name === 'window' && propertyName(node) === '__JellyfinWebOSPatchRuntime';
    }
    // The older modules initialize the registry with a chained assignment.
    if (node.type === 'AssignmentExpression' && node.operator === '=') return isRuntime(node.right, aliases);
    return node.type === 'LogicalExpression' && node.operator === '||' && isRuntime(node.left, aliases);
}

// Follow local registry names without treating an unrelated map.get() in
// another function as an injected dependency.
function visitRuntimeCalls(source, visit) {
    visitNodes(source, (node, aliases) => {
        if (node.type === 'FunctionExpression' || node.type === 'FunctionDeclaration' || node.type === 'ArrowFunctionExpression') {
            const local = new Set(aliases);
            for (const param of node.params) local.delete(param.name);
            return local;
        }
        const declaration = node.type === 'VariableDeclarator';
        if (declaration || (node.type === 'AssignmentExpression' && node.operator === '=')) {
            const target = declaration ? node.id : node.left;
            if (target.type !== 'Identifier') return;
            if (isRuntime(declaration ? node.init : node.right, aliases)) aliases.add(target.name);
            else aliases.delete(target.name);
            return;
        }
        if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return;
        const method = propertyName(node.callee);
        if ((method === 'define' || method === 'get') && isRuntime(node.callee.object, aliases)) {
            visit(method, node.arguments[0]?.value);
        }
    }, new Set(['Runtime', 'webOSPatchRuntime']));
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
        visitRuntimeCalls(source, (method, name) => {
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

function injectedModulePaths(files) {
    return files.filter(file => path.extname(file).toLowerCase() === '.js')
        .map(file => 'js/injected/' + file.replace(/\\/g, '/'));
}

function main() {
    const manifest = readManifest();
    const modules = injectedModulePaths(fs.readdirSync(path.join(frontend, 'js/injected'), { recursive: true }));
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
module.exports = { readManifest, checkManifest, injectedModulePaths };
