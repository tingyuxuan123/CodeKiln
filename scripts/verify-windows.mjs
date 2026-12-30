import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const oldUrl =
  'https://github.com/tingyuxuan123/CodeKiln/releases/download/windows-v0.3.66/CodeKiln-Setup-0.3.66.exe';
const oldSha256 = 'ab3252d24099485543f60482a935c564fadb9242920a2777f0eaf11c38d67df3';
const absent = (file) =>
  assert(!fs.lstatSync(file, { throwIfNoEntry: false }), `Unexpected ${file}`);

function size(file) {
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && stat.size > 0, `Missing or empty file: ${file}`);
  return stat.size;
}

async function sha256(file) {
  size(file);
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function payload(root, legacy = false) {
  size(path.join(root, 'CodeKiln.exe'));
  const modules = path.join(root, 'resources/design/engine/node_modules');
  const archive = `${modules}.tar`;
  const entries = fs.readdirSync(root, { recursive: true, withFileTypes: true });
  const files = entries.filter((f) => f.isFile());
  const bytes = files.reduce((n, f) => n + fs.lstatSync(path.join(f.parentPath, f.name)).size, 0);
  const stats = `${files.length} files, ${bytes} bytes`;
  if (legacy) {
    size(path.join(modules, 'vite/package.json'));
    absent(archive);
    return { stats };
  }
  assert(files.length < 2000, `Windows file budget exceeded: ${stats}`);
  absent(modules);
  const digest = await sha256(archive);
  assert.equal(size(`${archive}.sha256`), 65);
  assert.equal(fs.readFileSync(`${archive}.sha256`, 'utf8'), `${digest}\n`);
  return { digest, stats: `${stats}, archive ${size(archive)} bytes` };
}

// electron-builder UUID.v5(com.j3n5en.codekiln). Check both keys: NSIS can launch an
// existing UninstallString even if InstallLocation is missing. Never execute registry text.
function registry() {
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    if ([Diagnostics.Process]::GetProcessesByName('CodeKiln').Count) { throw 'CodeKiln running' }
    $id = 'e24291e6-d8a0-5059-9fc2-0244530541b6'
    foreach ($base in 'HKLM:\Software', 'HKLM:\Software\WOW6432Node', 'HKCU:\Software') {
      $app = "$base\$id"
      $remove = "$base\Microsoft\Windows\CurrentVersion\Uninstall\$id"
      if ((Test-Path $app) -or (Test-Path $remove)) {
        if ($base -ne 'HKCU:\Software') { throw 'Existing machine installation' }
        @{
          location = Get-ItemPropertyValue $app InstallLocation
          version = Get-ItemPropertyValue $remove DisplayVersion
          uninstall = Get-ItemPropertyValue $remove UninstallString
        } | ConvertTo-Json -Compress
      }
    }`;
  const json = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  return json.trim() ? JSON.parse(json) : null;
}

// All process boundaries are explicit so tests never install software or touch the registry.
export async function smokeWindows({ env, setup, version, migrate, registry, run, download }) {
  assert.equal(env.GITHUB_ACTIONS, 'true');
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(env.RUNNER_OS, 'Windows');
  if (migrate) assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  for (const dir of [env.RUNNER_TEMP, env.APPDATA]) {
    assert(path.isAbsolute(dir) && path.resolve(dir) !== path.parse(dir).root);
  }
  assert.equal(registry(), null, 'Refusing to replace an existing installation');
  const data = path.join(env.APPDATA, 'enso-code');
  absent(data);
  assert.equal(await sha256(setup), env.EXPECTED_SETUP);
  assert.match(env.EXPECTED_ARCHIVE, /^[a-f0-9]{64}$/);
  const temp = fs.mkdtempSync(path.join(fs.realpathSync.native(env.RUNNER_TEMP), 'nsis-'));
  const location = path.join(temp, 'custom path');
  const uninstaller = path.join(location, 'Uninstall CodeKiln.exe');
  const initial = migrate ? path.join(temp, 'baseline.exe') : setup;
  if (migrate) {
    await download(oldUrl, initial);
    assert.equal(await sha256(initial), oldSha256, 'Incorrect 0.3.66 installer');
  }
  async function execute(file, args) {
    const start = performance.now();
    // NSIS consumes /D= and _?= to end-of-line; quote only argv[0], never the final path.
    const result = await run(file, args, {
      argv0: `"${file}"`,
      windowsVerbatimArguments: true,
      env: { ...env, TEMP: env.RUNNER_TEMP, TMP: env.RUNNER_TEMP },
      stdio: 'ignore',
      timeout: 180_000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `NSIS ${args[0]} exited ${result.status}`);
    return `${Math.round(performance.now() - start)} ms`;
  }
  async function installed(expectedVersion, legacy) {
    assert.deepEqual(registry(), {
      location,
      version: expectedVersion,
      uninstall: `"${uninstaller}" /currentuser`,
    });
    assert.equal(fs.realpathSync.native(location), location);
    size(uninstaller);
    const { digest, stats } = await payload(location, legacy);
    if (!legacy) assert.equal(digest, env.EXPECTED_ARCHIVE);
    return stats;
  }
  const summary = (line) => fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `- ${line}\n`);
  const first = migrate ? '0.3.66' : version;
  const elapsed = await execute(initial, ['/S', '/currentuser', `/D=${location}`]);
  const stats = await installed(first, migrate);
  summary(
    `${first} ${migrate ? 'loose' : 'archived'} clean install: ${elapsed}, ${stats}, installer ${size(initial)} bytes`
  );

  fs.mkdirSync(data);
  const sentinel = path.join(data, 'nsis-test');
  const token = randomUUID();
  fs.writeFileSync(sentinel, token, { flag: 'wx' });
  const marker = path.join(location, 'pre-update');
  fs.writeFileSync(marker, token, { flag: 'wx' });
  const updated = await execute(setup, ['--updated']);
  const after = await installed(version, false);
  absent(marker); // A no-op must not pass the same-version test.
  assert.equal(fs.readFileSync(sentinel, 'utf8'), token);
  const method = migrate ? 'loose → archive migration' : 'reinstall';
  const label = first === version ? `same-version ${method}` : method;
  summary(
    `${first} → ${version} ${label}: ${updated}, ${after}; custom path and user data sentinel retained`
  );

  // Copy out and use _?= as electron-builder does, so NSIS waits for removal instead of
  // spawning another process. On any failure stop; the disposable VM owns residual files.
  const remove = path.join(temp, 'remove.exe');
  fs.copyFileSync(uninstaller, remove);
  const removed = await execute(remove, ['/S', '/currentuser', `_?=${location}`]);
  assert.equal(registry(), null);
  absent(location);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), token);
  fs.unlinkSync(sentinel);
  fs.rmdirSync(data);
  fs.unlinkSync(remove);
  if (migrate) fs.unlinkSync(initial);
  fs.rmdirSync(temp);
  summary(`${version} silent uninstall: ${removed}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  const { env } = process;
  const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const setup = path.resolve(`dist/CodeKiln-Setup-${version}.exe`);
  if (mode === 'files') {
    const { digest, stats } = await payload('dist/win-unpacked');
    fs.appendFileSync(env.GITHUB_OUTPUT, `archive=${digest}\nsetup=${await sha256(setup)}\n`);
    fs.appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `- Windows ${version}: ${stats}, installer ${size(setup)} bytes\n`
    );
  } else {
    assert.equal(process.platform, 'win32');
    assert(mode === 'install' || mode === 'migrate');
    await smokeWindows({
      env,
      setup,
      version,
      migrate: mode === 'migrate',
      registry,
      run: spawnSync,
      download(url, file) {
        const args = ['-q', '-fL', '--proto', '=https', '--max-time', '300', '-o', file, url];
        execFileSync('curl.exe', args, { timeout: 310_000 });
      },
    });
  }
}
