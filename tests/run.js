const fs = require('fs');
const path = require('path');

const unitDir = path.join(__dirname, 'unit');
const tests = fs.readdirSync(unitDir)
    .filter((name) => /\.test\.js$/.test(name))
    .sort();
const configuredTimeout = Number(process.env.WEBOS_TEST_SUITE_TIMEOUT_MS);
const suiteTimeoutMs = Number.isInteger(configuredTimeout) && configuredTimeout > 0 && configuredTimeout <= 0x7fffffff
    ? configuredTimeout : 30000;

// A rejected promise that nobody awaits used to leave the run reporting
// success. Fail loudly instead.
process.on('unhandledRejection', (error) => {
    console.error('Unhandled rejection in unit tests:');
    console.error(error);
    process.exit(1);
});

async function run() {
    for (const name of tests) {
        let timer;
        try {
            const exported = require(path.join(unitDir, name));
            const result = typeof exported === 'function' ? exported() : exported;
            if (!result || typeof result.then !== 'function') continue;

            // Leave this timer referenced. A pending Promise on its own lets
            // Node exit with status 0 before the suite has finished.
            timer = setTimeout(() => {
                console.error(`Unit test ${name} timed out after ${suiteTimeoutMs} ms`);
                process.exit(1);
            }, suiteTimeoutMs);
            await result;
        } catch (error) {
            throw new Error(`Unit test failed in ${name}`, { cause: error });
        } finally {
            clearTimeout(timer);
        }
    }

    console.log('Unit tests passed.');
}

run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
