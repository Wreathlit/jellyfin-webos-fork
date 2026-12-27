const acorn = require('acorn');

// Read the shell and injected sources without executing them. Acorn is also
// used by check-baseline. Comments and strings containing code are inert.
function visitNodes(source, type, visit) {
    function walk(node) {
        if (!node || !node.type) return;
        if (node.type === type) visit(node);
        for (const value of Object.values(node)) {
            if (Array.isArray(value)) value.forEach(walk);
            else if (value?.type) walk(value);
        }
    }
    walk(acorn.parse(source, { ecmaVersion: 2018 }));
}

function extractArray(source, name) {
    let entries;
    visitNodes(source, 'VariableDeclarator', ({ id, init }) => {
        if (id.name !== name) return;
        if (entries || init?.type !== 'ArrayExpression') {
            throw new Error('Expected one array declaration for ' + name);
        }
        entries = init.elements.map(item => {
            if (item?.type !== 'Literal' || typeof item.value !== 'string') {
                throw new Error(name + ' requires string literals');
            }
            return item.value;
        });
    });
    if (!entries) throw new Error('Cannot find ' + name + ' in the given source');
    return entries;
}

module.exports = { extractArray, visitNodes };
