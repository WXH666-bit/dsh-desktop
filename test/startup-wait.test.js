'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Exercise the actual main-process wait loop without importing Electron or
// starting a user's DSH. Its process/probe/clock dependencies are controlled.
const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
const start = main.indexOf('async function waitForServerReady(');
const end = main.indexOf('\nlet runtimeChoiceWaiter', start);
assert.ok(start >= 0 && end > start);
const source = `${main.slice(start, end)}\nwaitForServerReady`;

function harness(responses, exited = false) {
  let now = 0;
  let calls = 0;
  let cleaned = false;
  const exit = exited ? Promise.resolve({ code: 1 }) : new Promise(() => {});
  exit.cleanup = () => { cleaned = true; };
  const wait = vm.runInNewContext(source, {
    app: { isQuitting: false },
    Date: { now: () => now },
    checkServer: async () => responses[Math.min(calls++, responses.length - 1)],
    observeChildExit: () => exit,
    makeChildExitError: () => new Error('child exited'),
    isChildProcessRunning: () => !exited,
    setImmediate,
    sleep: async (ms) => { now += ms; }
  });
  return { wait, calls: () => calls, cleaned: () => cleaned };
}

test('owned DSH may return startup 404/503 before its authentication route is registered', async () => {
  const h = harness([
    { state: 'unexpected', status: 404 },
    { state: 'unexpected', status: 503 },
    { state: 'auth-required', status: 401 }
  ]);
  const result = await h.wait('http://127.0.0.1:3080', { __dshAuthUrl: 'captured' }, 5000);
  assert.equal(result.state, 'auth-required');
  assert.equal(h.calls(), 3);
  assert.equal(h.cleaned(), true);
});

test('legacy DSH may return startup 404 before serving the page', async () => {
  const h = harness([{ state: 'unexpected', status: 404 }, { state: 'ready', status: 200 }]);
  assert.equal((await h.wait('http://127.0.0.1:3080', {}, 5000)).state, 'ready');
  assert.equal(h.calls(), 2);
});

test('persistent startup 404 reaches the deadline and preserves the last HTTP status', async () => {
  const h = harness([{ state: 'unexpected', status: 404 }]);
  await assert.rejects(h.wait('http://127.0.0.1:3080', {}, 1000), (error) => error.timeout && /HTTP 404/.test(error.message));
  assert.ok(h.calls() > 1);
  assert.equal(h.cleaned(), true);
});

test('child exit still interrupts readiness polling', async () => {
  const h = harness([{ state: 'unexpected', status: 404 }], true);
  await assert.rejects(h.wait('http://127.0.0.1:3080', {}, 5000), /child exited/);
  assert.equal(h.cleaned(), true);
});
