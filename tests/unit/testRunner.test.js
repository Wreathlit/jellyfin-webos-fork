const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// A pending Promise alone cannot keep Node alive. Exercise the real process
// exit with no other suites or handles that might hide this failure.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webos-test-runner-'));
try {
    const runner = path.join(dir, 'run.js');
    const unit = path.join(dir, 'unit');
    fs.copyFileSync(path.join(__dirname, '..', 'run.js'), runner);
    fs.mkdirSync(unit);

    function runFixture(source, timeoutMs = 40) {
        fs.writeFileSync(path.join(unit, 'fixture.test.js'), source);
        const child = spawnSync(process.execPath, [runner], {
            encoding: 'utf8',
            env: { ...process.env, WEBOS_TEST_SUITE_TIMEOUT_MS: String(timeoutMs) },
            timeout: 5000
        });
        if (child.error) throw child.error;
        return child;
    }

    for (const prefix of ['', '() => ']) {
        const hung = runFixture('module.exports = ' + prefix + 'new Promise(() => {});');
        assert.equal(hung.status, 1, 'a pending suite must not exit successfully');
        assert.match(hung.stderr, /fixture\.test\.js/);
        assert.match(hung.stderr, /timed out|timeout/i);
        assert.doesNotMatch(hung.stdout, /Unit tests passed/);
    }

    const rejected = runFixture('module.exports = Promise.reject("fixture failed");');
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /fixture\.test\.js/);
    assert.match(rejected.stderr, /fixture failed/);

    const unhandled = runFixture('Promise.reject(new Error("unobserved failure"));');
    assert.equal(unhandled.status, 1);
    assert.match(unhandled.stderr, /unobserved failure/);

    // A leaked timer would keep this child alive beyond the parent deadline.
    const done = runFixture('module.exports = async () => { console.log("ran fixture"); };', 30000);
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /ran fixture/);
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}
