'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { buildLauncherInvocation } = require('../runtime-helpers');

function runInvocation(invocation) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let error = null;
    const child = spawn(invocation.file, invocation.args, {
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout?.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
    child.once('error', (spawnError) => { error = spawnError; });
    child.once('close', (code, signal) => resolve({ code, signal, error, stdout, stderr }));
  });
}

test('Windows cmd launcher preserves spaced paths and direct executable argv', {
  skip: process.platform !== 'win32'
}, async () => {
  const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh cmd quote '));
  try {
    const launcher = path.join(tempRoot, 'fake-npx.cmd');
    await fs.promises.writeFile(launcher, [
      '@echo off',
      'echo ARG1=[%~1]',
      'echo ARG2=[%~2]',
      'exit /b 0',
      ''
    ].join('\r\n'), 'utf8');

    const scriptInvocation = buildLauncherInvocation(launcher, ['--flag', 'value with spaces'], {
      platform: process.platform,
      comSpec: process.env.ComSpec
    });
    assert.equal(scriptInvocation.windowsVerbatimArguments, true);
    assert.deepEqual(scriptInvocation.args.slice(0, 3), ['/d', '/s', '/c']);
    assert.equal(scriptInvocation.args[3], '""' + launcher + '" --flag "value with spaces""');

    const scriptResult = await runInvocation(scriptInvocation);
    assert.equal(scriptResult.error, null);
    assert.equal(scriptResult.code, 0, scriptResult.stderr);
    assert.match(scriptResult.stdout, /ARG1=\[--flag\]/);
    assert.match(scriptResult.stdout, /ARG2=\[value with spaces\]/);

    const executableInvocation = buildLauncherInvocation(process.execPath, [
      '-e',
      'process.stdout.write(JSON.stringify(process.argv.slice(1)))',
      'value with spaces'
    ], { platform: process.platform, comSpec: process.env.ComSpec });
    assert.equal(executableInvocation.windowsVerbatimArguments, false);

    const executableResult = await runInvocation(executableInvocation);
    assert.equal(executableResult.error, null);
    assert.equal(executableResult.code, 0, executableResult.stderr);
    assert.equal(executableResult.stdout, '[\"value with spaces\"]');
  } finally {
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  }
});
