import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  ensureSlipwingModuleScope,
  missingSlipwingRequires,
  prepareSlipwing,
  slipwingDistributionFiles,
} from './prepare-slipwing.mjs';

test('Windows 分发清单覆盖 createDesktop/createPicture 的精确 require 闭包', () => {
  const files = slipwingDistributionFiles();
  for (const file of [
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
    'lib/window-behind.js',
    'lib/window-behind.ps1',
    'lib/watch-helper.ps1',
    'lib/routine-store.js',
    'lib/window-move.js',
    'scripts/initialize-state.ps1',
  ]) {
    assert.ok(files.includes(file), `分发清单缺少 ${file}`);
  }
  for (const file of [
    'lib/host-server.js',
    'lib/host-command.js',
    'lib/mcp-server.js',
    'lib/script-run.js',
    'lib/script-web.js',
    'lib/browser-move.js',
    'bin/workflow.js',
    'browser/bin/agent-browser-win32-x64.exe',
  ]) {
    assert.ok(!files.includes(file), `浏览器/宿主负载不应下发：${file}`);
  }
});

test('缺失的相对 require 会被指出，node 内置模块和已满足依赖不算缺失', () => {
  const sources = {
    'lib/script-desktop.js': [
      "const { pick } = require('./script-match');",
      "const { createPicture } = require('./script-picture');",
      "const { markedPicture } = require('./final-picture.js');",
      "const fs = require('node:fs');",
    ].join('\n'),
    'lib/script-match.js': 'module.exports = {};',
    'lib/final-picture.js': 'module.exports = {};',
  };
  assert.deepEqual(missingSlipwingRequires(sources), ['lib/script-picture']);
  sources['lib/script-picture.js'] = 'module.exports = {};';
  assert.deepEqual(missingSlipwingRequires(sources), []);
  assert.deepEqual(missingSlipwingRequires({}), []);
});

test('桌面辅助模块在 ESM 宿主内仍可加载，重复准备修复缺失或错误的模块作用域', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'enso-slipwing-module-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  const desktop = path.join(root, 'out', 'slipwing');
  await mkdir(path.join(desktop, 'lib'), { recursive: true });
  const helper = path.join(desktop, 'lib', 'window-move.js');
  await writeFile(helper, 'module.exports = { storeImage: () => "desktop-frame" };');
  for (const previous of [undefined, '{"type":"module"}', '{"type":"commonjs"}']) {
    if (previous) await writeFile(path.join(desktop, 'package.json'), previous);
    await ensureSlipwingModuleScope(desktop);
    const metadata = await readFile(path.join(desktop, 'package.json'), 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return '{}';
      throw error;
    });
    assert.equal(JSON.parse(metadata).type, 'commonjs');
    assert.equal(createRequire(import.meta.url)(helper).storeImage(), 'desktop-frame');
  }
});

test('only Windows x64 requests Slipwing resources', async () => {
  for (const [platform, arch] of [
    ['darwin', 'arm64'],
    ['linux', 'x64'],
    ['win32', 'arm64'],
  ]) {
    assert.equal(
      await prepareSlipwing({
        platform,
        arch,
        fetchImpl: () => assert.fail('non-target must not download'),
      }),
      null
    );
  }
});

test('rejects an unpinned archive before extracting it or publishing a staging folder', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'enso-slipwing-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(
    prepareSlipwing({
      root,
      platform: 'win32',
      arch: 'x64',
      fetchImpl: async (url) => {
        assert.equal(url, 'https://registry.npmjs.org/slipwing/-/slipwing-0.5.0.tgz');
        return new Response('invalid archive');
      },
    }),
    /integrity/i
  );
  assert.equal(existsSync(path.join(root, 'out', 'slipwing')), false);
});
