import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { prepareSlipwing } from './prepare-slipwing.mjs';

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
