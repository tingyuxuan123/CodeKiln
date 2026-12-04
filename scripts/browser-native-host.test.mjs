import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  buildBrowserNativeHost,
  copyBrowserNativeHost,
  nativeHostTarget,
} from './browser-native-host.mjs';

async function workspace(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'codekiln-native-host-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'packages', 'browser-native-host'), { recursive: true });
  return root;
}

async function fakeGo(root) {
  const script = path.join(root, 'fake-go.mjs');
  const log = path.join(root, 'fake-go-log.json');
  await writeFile(
    script,
    `import { chmodSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
writeFileSync(${JSON.stringify(log)}, JSON.stringify({
  args,
  cwd: process.cwd(),
  env: { GOOS: process.env.GOOS, GOARCH: process.env.GOARCH, CGO_ENABLED: process.env.CGO_ENABLED },
}));
if (process.env.FAKE_GO_FAIL) {
  console.error('fake go build exploded');
  process.exit(3);
}
const index = args.indexOf('-o');
if (index < 0) process.exit(4);
if (!process.env.FAKE_GO_EMPTY) {
  writeFileSync(args[index + 1], process.env.FAKE_GO_CONTENT ?? 'fake-host-binary');
  if (process.platform !== 'win32') chmodSync(args[index + 1], 0o755);
}
`
  );
  return {
    goCommand: { command: process.execPath, args: [script] },
    log,
  };
}

test('target mapping builds the exact packaged executable names', () => {
  assert.deepEqual(nativeHostTarget('darwin', 'arm64'), {
    goos: 'darwin',
    goarch: 'arm64',
    executable: 'codekiln-browser-host',
  });
  assert.deepEqual(nativeHostTarget('darwin', 'x64'), {
    goos: 'darwin',
    goarch: 'amd64',
    executable: 'codekiln-browser-host',
  });
  assert.deepEqual(nativeHostTarget('win32', 'x64'), {
    goos: 'windows',
    goarch: 'amd64',
    executable: 'codekiln-browser-host.exe',
  });
  assert.deepEqual(nativeHostTarget('linux', 'x64'), {
    goos: 'linux',
    goarch: 'amd64',
    executable: 'codekiln-browser-host',
  });
  assert.throws(() => nativeHostTarget('freebsd', 'x64'), /Unsupported browser native host target/);
  assert.throws(
    () => nativeHostTarget('darwin', 'universal'),
    /Unsupported browser native host target/
  );
});

test('builds the host for the requested target and records the Go environment', async (t) => {
  const root = await workspace(t);
  const fake = await fakeGo(root);
  const binary = await buildBrowserNativeHost({
    root,
    platform: 'darwin',
    arch: 'arm64',
    goCommand: fake.goCommand,
  });
  assert.equal(
    binary,
    path.join(root, 'out', 'browser-native-host', 'darwin-arm64', 'codekiln-browser-host')
  );
  assert.equal(await readFile(binary, 'utf8'), 'fake-host-binary');
  if (process.platform !== 'win32') {
    assert.equal((await stat(binary)).mode & 0o777, 0o755);
  }
  const recorded = JSON.parse(await readFile(fake.log, 'utf8'));
  assert.deepEqual(recorded.env, { GOOS: 'darwin', GOARCH: 'arm64', CGO_ENABLED: '0' });
  assert.deepEqual(recorded.args.slice(0, 2), ['build', '-trimpath']);
  assert.ok(recorded.args.includes('-buildvcs=false'));
  assert.ok(recorded.args.includes('-o'));
  assert.equal(recorded.args.at(-1), '.');
  assert.equal(recorded.cwd, await realpath(path.join(root, 'packages', 'browser-native-host')));
});

test('Windows staging uses a .exe and GOOS/GOARCH for amd64', async (t) => {
  const root = await workspace(t);
  const fake = await fakeGo(root);
  const binary = await buildBrowserNativeHost({
    root,
    platform: 'win32',
    arch: 'x64',
    goCommand: fake.goCommand,
  });
  assert.equal(
    binary,
    path.join(root, 'out', 'browser-native-host', 'windows-amd64', 'codekiln-browser-host.exe')
  );
  const recorded = JSON.parse(await readFile(fake.log, 'utf8'));
  assert.deepEqual(recorded.env, { GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' });
});

test('copy puts the host exactly under resources/browser-native-host', async (t) => {
  const root = await workspace(t);
  const fake = await fakeGo(root);
  const resources = path.join(root, 'packaged-resources');
  const destination = await copyBrowserNativeHost(resources, 'linux', 'x64', {
    root,
    goCommand: fake.goCommand,
  });
  assert.equal(destination, path.join(resources, 'browser-native-host', 'codekiln-browser-host'));
  assert.equal(await readFile(destination, 'utf8'), 'fake-host-binary');
  assert.deepEqual(await readdir(path.dirname(destination)), ['codekiln-browser-host']);
  if (process.platform !== 'win32') {
    assert.equal((await stat(destination)).mode & 0o777, 0o755);
  }
});

test('copy removes stale files from an earlier package layout', async (t) => {
  const root = await workspace(t);
  const fake = await fakeGo(root);
  const resources = path.join(root, 'packaged-resources');
  const staleDir = path.join(resources, 'browser-native-host');
  await mkdir(staleDir, { recursive: true });
  await writeFile(path.join(staleDir, 'old-host'), 'stale');
  await copyBrowserNativeHost(resources, 'darwin', 'x64', { root, goCommand: fake.goCommand });
  assert.deepEqual(await readdir(staleDir), ['codekiln-browser-host']);
});

test('a failed Go build fails packaging instead of silently skipping the host', async (t) => {
  const root = await workspace(t);
  const fake = await fakeGo(root);
  await assert.rejects(
    buildBrowserNativeHost({
      root,
      platform: 'darwin',
      arch: 'arm64',
      goCommand: fake.goCommand,
      env: { FAKE_GO_FAIL: '1' },
    }),
    /Go build failed for browser native host \(darwin-arm64\).*fake go build exploded/s
  );
});

test('a missing Go toolchain gives an actionable error', async (t) => {
  const root = await workspace(t);
  await assert.rejects(
    buildBrowserNativeHost({
      root,
      platform: 'darwin',
      arch: 'arm64',
      goCommand: { command: path.join(root, 'missing-go') },
    }),
    /needs Go 1\.24\+/
  );
});

test('missing Go sources fail before trying the Go command', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'codekiln-native-host-empty-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(
    buildBrowserNativeHost({
      root,
      platform: 'linux',
      arch: 'x64',
      goCommand: { command: path.join(root, 'must-not-run') },
    }),
    /Browser native host source is missing/
  );
});

test('an empty build output is rejected', async (t) => {
  const root = await workspace(t);
  const fake = await fakeGo(root);
  await assert.rejects(
    buildBrowserNativeHost({
      root,
      platform: 'linux',
      arch: 'x64',
      goCommand: fake.goCommand,
      env: { FAKE_GO_EMPTY: '1' },
    }),
    /produced no browser native host/
  );
});
