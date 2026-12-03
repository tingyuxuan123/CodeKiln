const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(process.argv[2], 'slipwing');
const exe = path.join(root, 'bin', 'agent-desktop-win32-x64.exe');
const version = execFileSync(exe, ['--version'], {
  encoding: 'utf8',
  windowsHide: true,
  timeout: 15_000,
}).trim();
assert.match(version, /1\.4\.0\+slipwing\.0\.3\.0\b/u);
const bundle = require(path.join(root, 'bundle.json'));
assert.equal(bundle.version, '0.5.0');
assert.equal(typeof require(path.join(root, 'lib', 'window-move.js')).storeImage, 'function');
for (const file of ['LICENSE', 'NOTICE', 'lib/window-behind.ps1', 'scripts/initialize-state.ps1']) {
  assert.ok(existsSync(path.join(root, file)), `Bundled Slipwing is missing ${file}`);
}
assert.ok(!existsSync(path.join(root, 'browser')), 'Slipwing browser must not be packaged');
console.log(`Bundled Slipwing desktop ${version} OK (startup only; no interactive desktop test)`);
