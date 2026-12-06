#!/usr/bin/env node
// Opt-in Android *JVM* ↔ isolated real Electron Main/worker verification.
// First launch a disposable fake-provider profile with electron-vite dev.
// Usage: node scripts/remote-host-android-interop.mjs /tmp/profile CDP_PORT DIRECT_PORT FAKE_PORT [--headless]
// Never launches an emulator, spends model tokens, or approves agent tools.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const [profile, cdpArg, directArg, fakeArg, mode] = process.argv.slice(2);
assert(mode === undefined || mode === '--headless');
const headless = mode === '--headless';
assert(profile?.startsWith('/tmp/'), 'Only disposable /tmp profiles are allowed');
const ports = [cdpArg, directArg, fakeArg].map(Number);
assert(ports.every((p) => Number.isInteger(p) && p > 1024 && p < 65536 && p !== 9222));
assert.equal(new Set(ports).size, 3);
const [cdpPort, directPort, fakePort] = ports;
const root = path.resolve(import.meta.dirname, '..');
const cdpScript = path.join(root, '.agents/skills/enso-cdp/scripts/cdp.mjs');
const env = { ...process.env, ENSO_CDP_PORT: String(cdpPort) };
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function evaluate(expression) {
  const { stdout } = await exec(process.execPath, [cdpScript, 'eval', expression], {
    env,
    timeout: 20_000,
  });
  return JSON.parse(stdout);
}
const { stdout: listener } = await exec('lsof', ['-nP', `-iTCP:${cdpPort}`, '-sTCP:LISTEN', '-t']);
const pids = [...new Set(listener.trim().split(/\s+/))];
assert.equal(pids.length, 1, 'CDP must have one listener');
const { stdout: processInfo } = await exec('ps', ['-E', '-p', pids[0]]);
assert(
  processInfo.includes(`ENSO_USER_DATA_DIR=${profile} `),
  'CDP PID is not this isolated profile'
);
assert(processInfo.includes('Electron'), 'CDP listener must be Electron');
console.log(`ISOLATED_CDP_PID=${pids[0]} PROFILE=${profile}`);
const settings = JSON.parse(await readFile(path.join(profile, 'settings.json'), 'utf8'));
const providers = settings['enso-settings'].state.providers;
assert.equal(providers.length, 1);
assert.equal(providers[0].baseUrl, `http://127.0.0.1:${fakePort}`);
assert(providers[0].apiKey.startsWith('sk-fake-'), 'Only fake credentials are allowed');
assert.equal(providers[0].models[0].id, 'fake-model-1');
const requestsBefore = await (await fetch(`http://127.0.0.1:${fakePort}/__requests`)).json();
const projectDir = `${profile}-proj`;
await mkdir(projectDir, { recursive: true });
const setup = await evaluate(`(async()=>{
 const s=window.__stores.settings.getState();
 if(!s.projects.some(p=>p.path===${JSON.stringify(await realpath(projectDir))})) await s.addProject(${JSON.stringify(projectDir)});
 const project=window.__stores.settings.getState().projects.find(p=>p.path===${JSON.stringify(await realpath(projectDir))});
 const direct=await window.electronAPI.remote.setDirect(true,${directPort});
 if(!direct.ok)throw Error(direct.error);
 const start=await window.electronAPI.remote.start();if(!start.ok)throw Error(start.error);
 return {project,status:await window.electronAPI.remote.status()};
})()`);
assert(setup.project?.id);
assert(setup.status.secureStorage && setup.status.pairing?.inviteUri);
const resultPath = path.join(profile, `jvm-result-${Date.now()}.json`);
const fixturePath = path.join(profile, 'jvm-fixture.json');
const fixture = {
  mode: 'electron-create-prompt',
  inviteUri: setup.status.pairing.inviteUri,
  address: `127.0.0.1:${directPort}`,
  name: 'Isolated JVM Interop',
  projectId: setup.project.id,
  providerId: providers[0].id,
  modelId: 'fake-model-1',
  fileText: 'Android JVM real Main attachment proof\n',
  pngBase64:
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==',
  prompt: `JVM real Main create prompt proof ${Date.now()}`,
  resultPath,
  operateReadyPath: `${resultPath}.operate-ready`,
};
await writeFile(fixturePath, JSON.stringify(fixture), { mode: 0o600 });
const gradle = spawn(
  './gradlew',
  [':kit:interopTest', `-Dcodekiln.interop.fixture=${fixturePath}`, '--console=plain'],
  {
    cwd: path.join(root, 'android'),
    env: {
      ...process.env,
      JAVA_HOME: '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
      ANDROID_HOME: path.join(process.env.HOME, 'Library/Android/sdk'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }
);
let output = '';
for (const stream of [gradle.stdout, gradle.stderr])
  stream.on('data', (chunk) => {
    output += chunk;
    process.stdout.write(chunk);
  });
let finished = false;
const exit = new Promise((resolve, reject) => {
  gradle.on('error', reject);
  gradle.on('exit', (code) => {
    finished = true;
    resolve(code);
  });
});
const deadline = Date.now() + 150_000;
let confirmed = false;
let scopeGranted = false;
let headlessEntered = false;
try {
  while (!finished && Date.now() < deadline) {
    if (headlessEntered) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      continue;
    }
    const status = await evaluate('window.electronAPI.remote.status()');
    if (status.pending) {
      assert.equal(status.pending.name, fixture.name);
      assert.equal(status.pending.model, 'JVM');
      // Bind the only auto-confirmation to this JVM's printed SAS and isolated invitation.
      if (output.includes(`CODEKILN_INTEROP_VERIFICATION=${status.pending.code}`)) {
        const result = await evaluate(
          `window.electronAPI.remote.confirm(${JSON.stringify(status.pending.id)},true)`
        );
        assert(result.ok);
        confirmed = true;
      }
    }
    const newDevices = status.devices.filter(
      (device) => !setup.status.devices.some((old) => old.id === device.id)
    );
    if (confirmed && !scopeGranted && newDevices.length) {
      assert.equal(newDevices.length, 1);
      assert.equal(newDevices[0].name, fixture.name);
      const scope = await evaluate(
        `window.electronAPI.remote.setScope(${JSON.stringify(newDevices[0].id)},"operate")`
      );
      assert(scope.ok);
      if (headless) {
        // Typed close response selects tray/server mode, not quit or capability approval.
        await evaluate(`(()=>{
          window.electronAPI.app.onCloseRequest(id=>window.electronAPI.app.respondCloseRequest(id,{action:'tray'}));
          setTimeout(()=>window.electronAPI.window.close(),100);return true;
        })()`);
        const closeDeadline = Date.now() + 15_000;
        while (Date.now() < closeDeadline) {
          const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
          if (!pages.some((page) => page.type === 'page' && /\/index\.html/.test(page.url))) {
            headlessEntered = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        assert(headlessEntered, 'Main renderer must actually leave before JVM creation');
        console.log('CODEKILN_INTEROP_HEADLESS=main-renderer-destroyed');
      }
      await writeFile(fixture.operateReadyPath, 'ready', { mode: 0o600 });
      scopeGranted = true;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!finished) throw Error('JVM verification deadline exceeded');
  assert.equal(await exit, 0, 'JVM interop failed');
  assert(confirmed, 'Expected isolated SAS confirmation');
} finally {
  if (!finished) gradle.kill('SIGTERM');
}
const result = JSON.parse(await readFile(resultPath, 'utf8'));
const foreground = headless
  ? null
  : await evaluate(
      `(()=>{const c=window.__stores.sessions.getState().conversations[${JSON.stringify(result.sessionId)}];return {conversation:c,sidebar:!!c&&!!document.querySelector('[data-slot="project-sidebar"]')?.innerText.includes(c.title)}})()`
    );
let sessionFile;
if (headless) {
  const directory = path.join(profile, 'agent/sessions');
  const matches = [];
  for (const name of await readdir(directory)) {
    if (
      name.endsWith('.jsonl') &&
      (await readFile(path.join(directory, name), 'utf8')).includes(fixture.prompt)
    )
      matches.push(path.join(directory, name));
  }
  assert.equal(matches.length, 1, 'Headless prompt must identify one authoritative session');
  [sessionFile] = matches;
} else {
  assert(foreground.conversation, 'Created session missing from foreground store');
  assert(foreground.sidebar, 'Created session missing from sidebar DOM');
  sessionFile = foreground.conversation.sessionFile;
}
assert.equal(typeof sessionFile, 'string');
assert(
  (await realpath(sessionFile)).startsWith(`${await realpath(profile)}/`),
  'JSONL must be isolated'
);
const lines = (await readFile(sessionFile, 'utf8')).trim().split('\n').map(JSON.parse);
const users = lines.filter((line) => line.type === 'message' && line.message?.role === 'user');
assert.equal(users.length, 1, 'Exactly one authoritative user turn');
assert(JSON.stringify(users[0]).includes(fixture.prompt));
const persistedImages = users[0].message.content.filter((part) => part.type === 'image');
assert.equal(persistedImages.length, 1, 'Exactly one persisted PNG');
assert.equal(
  digest(Buffer.from(persistedImages[0].data, 'base64')),
  result.imageSha256,
  'JSONL PNG hash mismatch'
);
const requestLog = await (await fetch(`http://127.0.0.1:${fakePort}/__requests`)).json();
assert(requestLog.count > requestsBefore.count, 'Real worker must contact fake provider');
assert(
  requestLog.requests.some((request) =>
    request.lastUserImages?.some((image) => image.sha256 === result.imageSha256)
  ),
  'Worker PNG hash mismatch'
);
const uploadedFile = path.resolve(projectDir, result.fileRel);
assert(uploadedFile.startsWith(`${path.resolve(projectDir)}/`));
assert.equal(
  digest(await readFile(uploadedFile)),
  result.fileSha256,
  'Uploaded file hash mismatch'
);
console.log(
  JSON.stringify(
    {
      ok: true,
      platform: 'Android kit on JVM (not physical Android)',
      sessionId: result.sessionId,
      authoritativeJsonl: sessionFile,
      authoritativeUserTurns: users.length,
      sidebar: foreground?.sidebar ?? null,
      headless: headlessEntered,
      fileSha256: result.fileSha256,
      imageSha256: result.imageSha256,
      fakeProviderRequests: requestLog.count - requestsBefore.count,
    },
    null,
    2
  )
);
