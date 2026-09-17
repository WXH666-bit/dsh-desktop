'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-connection-test-'));
const env = { ...process.env, DSH_TEST_USER_DATA: temporary };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(require('electron'), [path.join(__dirname, 'connection-electron.cjs')], {
  env, stdio: 'inherit', windowsHide: true
});
let spawnError = false;
child.on('error', (error) => { spawnError = true; console.error(error.message); });
child.on('close', (code) => {
  // Only remove the unique directory this runner created, after Electron exits.
  if (path.dirname(temporary) !== path.resolve(os.tmpdir())) throw new Error('Unexpected temporary path');
  fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  process.exitCode = spawnError ? 1 : code ?? 1;
});
