import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import afterPack from './after-pack.mjs';
import {
  archiveDesignModules,
  prepareDesignEngine,
  stripForeignDesignPackages,
} from './prepare-design-engine.mjs';

const distributionFiles = [
  'LICENSE',
  'NOTICE',
  'UPSTREAM.md',
  'engine/package.json',
  'engine/vite.config.mjs',
  'engine/src/main.tsx',
  'engine/node_modules/vite/bin/vite.js',
  'skills/vetta-ui-design/SKILL.md',
  'agents/designer.md',
  'history-runner/runner.mjs',
  'history-runner/source/runner-entry.ts',
  'history-runner/source/archive.ts',
  'history-runner/source/isomorphic-git-join.js',
  'history-runner/source/build-tools.package.json',
  'history-runner/source/build-tools.package-lock.json',
  'history-runner/source/vite.runner.config.ts',
  'history-runner/LICENSES/fflate-MIT.txt',
  'history-runner/LICENSES/isomorphic-git-MIT.txt',
  'history-runner/LICENSES/LGPL-3.0.txt',
  'history-runner/LICENSES/GPL-3.0.txt',
];

async function distributionFixture(t) {
  const root = await fixture(t);
  for (const file of distributionFiles) {
    const target = path.join(root, 'design', file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, 'shipped source/license fixture');
  }
  return root;
}

async function packagedFixture(t, platform = 'win32') {
  const appOutDir = await fixture(t);
  const resources =
    platform === 'darwin'
      ? path.join(appOutDir, 'CodeKiln.app/Contents/Resources')
      : path.join(appOutDir, 'resources');
  const engine = path.join(resources, 'design/engine');
  const modules = path.join(engine, 'node_modules');
  const files = [
    'vite/bin/vite.js',
    'vite/bin/vite.js.map',
    'vite/types/hmr.d.ts',
    'example/index.d.mts',
    'example/index.d.cts',
    'example/README.md',
    'example/CHANGELOG.md',
    'example/LICENSE',
    'example/NOTICE',
    'example/runtime.ts',
    'example/data.json',
    '@scope/pkg/图标.mjs',
    `@scope/pkg/${'z'.repeat(105)}.js`,
  ];
  for (const file of files) {
    await mkdir(path.dirname(path.join(modules, file)), { recursive: true });
    await writeFile(path.join(modules, file), `contents of ${file}`);
  }
  await mkdir(path.join(modules, 'foreign'));
  await writeFile(path.join(modules, 'foreign/package.json'), '{"os":["linux"]}');
  await writeFile(path.join(engine, 'package-lock.json'), '{}');
  // The independent x64 Slipwing preparation would otherwise require a network download.
  const pack = () =>
    afterPack({
      appOutDir,
      electronPlatformName: platform,
      arch: 'arm64',
      packager: { appInfo: { productFilename: 'CodeKiln' } },
    });
  return { engine, modules, pack };
}

test('Windows afterPack replaces only the pruned engine dependencies with a reproducible tar', async (t) => {
  const a = await packagedFixture(t);
  const b = await packagedFixture(t);
  await utimes(path.join(a.modules, 'vite/bin/vite.js'), 12, 34);
  await a.pack();
  await b.pack();
  await assert.rejects(readFile(path.join(a.modules, 'vite/bin/vite.js')), { code: 'ENOENT' });
  const tar = await readFile(`${a.modules}.tar`);
  assert.deepEqual(tar, await readFile(`${b.modules}.tar`));
  assert.equal(
    await readFile(`${a.modules}.tar.sha256`, 'utf8'),
    `${createHash('sha256').update(tar).digest('hex')}\n`
  );
  const entries = [];
  const { list } = await import('tar');
  await list({
    file: `${a.modules}.tar`,
    strict: true,
    onReadEntry: (entry) => entries.push(entry.path),
  });
  assert.deepEqual(
    entries,
    [
      'vite/bin/vite.js',
      'example/LICENSE',
      'example/NOTICE',
      'example/runtime.ts',
      'example/data.json',
      '@scope/pkg/图标.mjs',
      `@scope/pkg/${'z'.repeat(105)}.js`,
    ]
      .map((name) => `node_modules/${name}`)
      .sort()
  );
  assert.equal(await readFile(path.join(a.engine, 'package-lock.json'), 'utf8'), '{}');
});

test('Windows afterPack refuses incomplete or linked payloads without dropping the loose tree', async (t) => {
  const { modules, pack } = await packagedFixture(t);
  const vite = path.join(modules, 'vite/bin/vite.js');
  await rm(vite);
  await assert.rejects(pack());
  await writeFile(vite, 'vite');
  await symlink(path.join(modules, 'example'), path.join(modules, 'alias'), 'junction');
  await assert.rejects(pack());
  assert.equal(await readFile(vite, 'utf8'), 'vite');
  await assert.rejects(readFile(`${modules}.tar`), { code: 'ENOENT' });
});

test('macOS and Linux keep loose dependencies and their original contents', async (t) => {
  for (const platform of ['darwin', 'linux']) {
    const { modules, pack } = await packagedFixture(t, platform);
    await pack();
    assert.equal(
      await readFile(path.join(modules, 'vite/types/hmr.d.ts'), 'utf8'),
      'contents of vite/types/hmr.d.ts'
    );
    await assert.rejects(readFile(`${modules}.tar`), { code: 'ENOENT' });
  }
});

test('packaged design distribution requires preferred source, rebuild inputs and full licenses', async (t) => {
  const { assertDesignDistribution } = createRequire(import.meta.url)(
    './smoke-packaged-design.cjs'
  );
  const root = await distributionFixture(t);
  assert.doesNotThrow(() => assertDesignDistribution(root));
  for (const file of distributionFiles) {
    const target = path.join(root, 'design', file);
    await rm(target);
    assert.throws(() => assertDesignDistribution(root), { code: 'ENOENT' }, file);
    await writeFile(target, '');
    assert.throws(() => assertDesignDistribution(root), /Empty distribution file/, file);
    await writeFile(target, 'restored fixture');
  }
});

for (const archived of [false, true]) {
  test(`packaged design smoke: canonical temp paths and ${archived ? 'archived' : 'loose'} dependencies`, async (t) => {
    const root = await distributionFixture(t);
    const realTemp = path.join(root, 'long-temp-directory');
    const alias = path.join(root, 'temp-alias');
    await mkdir(realTemp);
    await symlink(realTemp, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await writeFile(path.join(root, 'design/engine/package.json'), '{}');
    await writeFile(path.join(root, 'design/engine/index.html'), '<div id="root"></div>');
    for (const file of ['vite/dist/node/cli.js', 'esbuild/lib/main.js']) {
      const target = path.join(root, 'design/engine/node_modules', file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, 'fixture');
    }
    await writeFile(
      path.join(root, 'design/engine/node_modules/vite/bin/vite.js'),
      `const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = fs.realpathSync.native(process.cwd());
const output = process.argv[process.argv.indexOf('--outDir') + 1];
assert.equal(process.env.VETD_SRC, path.join(path.dirname(engine), 'example.vetd'));
assert.equal(output, path.join(path.dirname(engine), 'output'));
assert.match(fs.readFileSync(path.join(process.env.VETD_SRC, 'frames/index.tsx'), 'utf8'), /lucide-react/);
assert.ok(!fs.existsSync(path.join(engine, 'node_modules.tar')));
fs.mkdirSync(path.join(output, 'assets'), { recursive: true });
fs.writeFileSync(path.join(output, 'assets/smoke.js'), 'EnsoPackagedDesignSmoke');`
    );
    await writeFile(
      path.join(root, 'design/history-runner/runner.mjs'),
      `console.log(JSON.stringify({ ok: true, committed: true }));`
    );
    if (archived) await archiveDesignModules(path.join(root, 'design/engine'));
    const output = execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./smoke-packaged-design.cjs', import.meta.url)), root],
      {
        env: { ...process.env, TMPDIR: alias, TMP: alias, TEMP: alias },
        encoding: 'utf8',
      }
    );
    assert.match(output, /Vite compiled the fixture/);
    assert.match(output, /history commit/);
    if (archived) assert.match(output, /cold .*ms, warm .*ms/);
    if (archived) {
      const dist = path.join(root, 'app.asar/out/main');
      await mkdir(dist, { recursive: true });
      await writeFile(path.join(root, 'app.asar/package.json'), '{"type":"module"}');
      await mkdir(path.join(root, 'app.asar/node_modules/tar'), { recursive: true });
      await writeFile(path.join(root, 'app.asar/node_modules/tar/package.json'), '{}');
      const run = () =>
        execFileSync(
          process.execPath,
          [fileURLToPath(new URL('./smoke-packaged-design.cjs', import.meta.url)), root],
          { stdio: 'pipe' }
        );
      await writeFile(
        path.join(dist, 'engineArchive-abc123.js'),
        'throw Error("loaded production materializer")'
      );
      assert.throws(run, /loaded production materializer/);
    }
  });
}

test('packaged smoke rejects mixed layouts, missing digest and corrupt contents', async (t) => {
  const { assertDesignDistribution } = createRequire(import.meta.url)(
    './smoke-packaged-design.cjs'
  );
  const root = await distributionFixture(t);
  const engine = path.join(root, 'design/engine');
  const modules = path.join(engine, 'node_modules');
  await archiveDesignModules(engine);
  assert.doesNotThrow(() => assertDesignDistribution(root));
  await mkdir(modules);
  assert.throws(() => assertDesignDistribution(root));
  await rm(modules, { recursive: true });
  await writeFile(`${modules}.tar.sha256`, `${'0'.repeat(64)}\n`);
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [fileURLToPath(new URL('./smoke-packaged-design.cjs', import.meta.url)), root],
        { stdio: 'pipe' }
      ),
    /checksum/
  );
  await rm(`${modules}.tar.sha256`);
  assert.throws(() => assertDesignDistribution(root));
});

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'enso-design-engine-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3}');
  return dir;
}

test('installs once; missing modules, changed lock or target invalidate the stamp', async (t) => {
  const engineDir = await fixture(t);
  let calls = 0;
  const options = {
    engineDir,
    platform: process.platform,
    arch: process.arch,
    runNpm: async (args, cwd) => {
      calls++;
      assert.equal(cwd, engineDir);
      assert.deepEqual(args.slice(0, 4), ['ci', '--no-audit', '--no-fund', '--include=dev']);
      await mkdir(path.join(engineDir, 'node_modules'), { recursive: true });
    },
  };
  assert.equal(await prepareDesignEngine(options), true);
  assert.equal(await prepareDesignEngine(options), false);
  assert.equal(calls, 1);
  await rm(path.join(engineDir, 'node_modules'), { recursive: true });
  assert.equal(await prepareDesignEngine(options), true);
  await writeFile(
    path.join(engineDir, 'package-lock.json'),
    '{"lockfileVersion":3,"changed":true}'
  );
  assert.equal(await prepareDesignEngine(options), true);
  assert.equal(await prepareDesignEngine({ ...options, arch: 'different-arch' }), true);
  assert.equal(calls, 4);
});

test('a failed install removes the old stamp and is retried, never marked prepared', async (t) => {
  const engineDir = await fixture(t);
  const stamp = path.join(engineDir, '.enso-design-engine-stamp.json');
  await writeFile(stamp, 'old stamp');
  const options = {
    engineDir,
    runNpm: async () => {
      throw new Error('npm failed');
    },
  };
  await assert.rejects(prepareDesignEngine(options), /npm failed/);
  await assert.rejects(readFile(stamp), { code: 'ENOENT' });
  await assert.rejects(prepareDesignEngine(options), /npm failed/);
});

test('cross-architecture install selects target optionals without running host postinstalls', async (t) => {
  const engineDir = await fixture(t);
  await prepareDesignEngine({
    engineDir,
    arch: process.arch === 'arm64' ? 'x64' : 'arm64',
    runNpm: async (args) => {
      assert.ok(args.includes('--ignore-scripts'));
      assert.ok(args.includes(`--cpu=${process.arch === 'arm64' ? 'x64' : 'arm64'}`));
      await mkdir(path.join(engineDir, 'node_modules'));
    },
  });
});

test('afterPack prunes only foreign platform packages, including nested optional packages', async (t) => {
  const modules = path.join(await fixture(t), 'node_modules');
  const packages = [
    ['@esbuild/darwin-arm64', { os: ['darwin'], cpu: ['arm64'] }],
    ['@esbuild/darwin-x64', { os: ['darwin'], cpu: ['x64'] }],
    ['@rollup/rollup-linux-arm64-gnu', { os: ['linux'], cpu: ['arm64'] }],
    ['lightningcss', {}],
    ['vite/node_modules/fsevents', { os: ['darwin'] }],
    ['vite/node_modules/win32-only', { os: ['win32'] }],
    ['@tailwindcss/oxide-darwin-arm64', { os: ['darwin'], cpu: ['arm64'] }],
  ];
  for (const [name, metadata] of packages) {
    const dir = path.join(modules, name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'package.json'), JSON.stringify(metadata));
  }
  assert.equal((await stripForeignDesignPackages(modules, 'darwin', 'arm64')).length, 3);
  await readFile(path.join(modules, '@esbuild/darwin-arm64/package.json'));
  await readFile(path.join(modules, 'lightningcss/package.json'));
  await readFile(path.join(modules, 'vite/node_modules/fsevents/package.json'));
  await readFile(path.join(modules, '@tailwindcss/oxide-darwin-arm64/package.json'));
  await assert.rejects(readFile(path.join(modules, '@esbuild/darwin-x64/package.json')), {
    code: 'ENOENT',
  });
});
