const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const os = require('node:os');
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
// The staged helpers are CommonJS even though CodeKiln's own root is type: module.
assert.equal(require(path.join(root, 'package.json')).type, 'commonjs');
// Main drives the desktop through createDesktop/createPicture instead of running model scripts.
assert.equal(typeof require(path.join(root, 'lib', 'script-desktop.js')).createDesktop, 'function');
assert.equal(typeof require(path.join(root, 'lib', 'script-picture.js')).createPicture, 'function');
// finalWord must work from the pinned word list alone: no read of the user's global state folder.
const words = JSON.parse(readFileSync(path.join(root, 'lib', 'final-words.json'), 'utf8')).words;
assert.ok(Array.isArray(words) && words.length > 0, 'Pinned final words must not be empty');
const stateHome = path.join(os.tmpdir(), `slipwing-smoke-home-${process.pid}`);
mkdirSync(stateHome, { recursive: true });
writeFileSync(path.join(stateHome, 'final-words.json'), JSON.stringify({ words: ['ZZZ'] }));
const previousHome = process.env.AGENT_DESKTOP_HOME;
process.env.AGENT_DESKTOP_HOME = stateHome;
try {
  const { finalWord } = require(path.join(root, 'lib', 'script-final.js'));
  // A user word file exists here; the explicitly passed pinned words still decide.
  assert.equal(finalWord('发送消息', words), '发送');
  assert.equal(finalWord('Delete account', words), 'Delete');
  assert.equal(finalWord('Cancel', words), undefined);
  assert.equal(finalWord('发送', []), undefined);
} finally {
  if (previousHome === undefined) delete process.env.AGENT_DESKTOP_HOME;
  else process.env.AGENT_DESKTOP_HOME = previousHome;
  rmSync(stateHome, { recursive: true, force: true });
}
for (const file of ['LICENSE', 'NOTICE', 'lib/window-behind.ps1', 'scripts/initialize-state.ps1']) {
  assert.ok(existsSync(path.join(root, file)), `Bundled Slipwing is missing ${file}`);
}
for (const file of [
  'lib/window-move.js',
  'lib/window-behind.js',
  'lib/watch-helper.ps1',
  'lib/script-desktop.js',
  'lib/script-match.js',
  'lib/script-picture.js',
  'lib/script-input.js',
  'lib/final-picture.js',
  'lib/png-mark.js',
  'lib/control-changes.js',
  'lib/text-match.js',
  'lib/script-wait.js',
  'lib/script-final.js',
  'lib/final-words.json',
  'lib/routine-store.js',
]) {
  assert.ok(existsSync(path.join(root, file)), `Bundled Slipwing is missing ${file}`);
}
// Physical-input guard: the pinned helper reads the shared marker and emits only a foreign kind.
const watchHelper = readFileSync(path.join(root, 'lib', 'watch-helper.ps1'), 'utf8');
assert.match(watchHelper, /0x41444B54/u, 'watch-helper.ps1 must carry the AGENT_INPUT_MARK guard');
assert.match(watchHelper, /"e":"foreign"/u, 'watch-helper.ps1 must emit foreign input events');
for (const file of [
  'lib/script-run.js',
  'lib/script-web.js',
  'lib/mcp-server.js',
  'bin/workflow.js',
]) {
  assert.ok(!existsSync(path.join(root, file)), `Bundled Slipwing must not ship ${file}`);
}
assert.ok(!existsSync(path.join(root, 'browser')), 'Slipwing browser must not be packaged');
console.log(`Bundled Slipwing desktop ${version} OK (startup only; no interactive desktop test)`);
