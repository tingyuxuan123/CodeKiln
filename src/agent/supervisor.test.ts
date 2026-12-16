import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { ANTIGRAVITY_PROVIDER_ID } from '@shared/providers/antigravity';
import { DEVIN_PROVIDER_ID } from '@shared/providers/devin';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CURSOR_PROVIDER_ID, loadCursorProvider } from './cursor/loadProvider';
import { createSessionResourceLoader, initializeWorkerRuntime } from './supervisor';

it('真实会话加载器按项目相对文件关闭技能，保留同名全局来源，重载仍不泄漏', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'skill-loader-'));
  try {
    vi.stubEnv('HOME', path.join(tmp, 'home'));
    const cwd = path.join(tmp, 'another-worktree');
    const agentDir = path.join(tmp, 'pi-agent');
    for (const [root, desc] of [
      [path.join(cwd, '.agents'), 'local'],
      [agentDir, 'global'],
    ]) {
      const dir = path.join(root, 'skills/review');
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: review\ndescription: ${desc}\n---\n`);
    }
    expect(createSessionResourceLoader).toBeTypeOf('function');
    const loader = await createSessionResourceLoader({
      cwd,
      agentDir,
      noSkills: false,
      noExtensions: true,
      skillPaths: [],
      branchContext: { name: 'branch', factory: () => {} },
      silentTurnRecovery: { name: 'recovery', factory: () => {} },
      disabledSkillKeys: [
        `project:${createHash('sha256').update('.agents/skills/review/SKILL.md').digest('hex')}`,
      ],
    });
    await loader.reload();
    expect(loader.getSkills().skills.map((s) => s.description)).toEqual(['global']);
    await loader.reload();
    expect(loader.getSkills().skills.map((s) => s.description)).toEqual(['global']);
  } finally {
    vi.unstubAllEnvs();
    rmSync(tmp, { recursive: true, force: true });
  }
});

vi.mock('./cursor/loadProvider', () => ({
  CURSOR_PROVIDER_ID: 'cursor',
  loadCursorProvider: vi.fn().mockResolvedValue(undefined),
}));

describe('initializeWorkerRuntime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([ANTIGRAVITY_PROVIDER_ID, DEVIN_PROVIDER_ID, CURSOR_PROVIDER_ID])(
    '%s 联网刷新失败时仍刷新其余 provider 并返回 runtime',
    async (rejectedProviderId) => {
      const runtime = {
        getProvider: vi.fn(),
        registerProvider: vi.fn(),
        refresh: vi.fn(({ providers }: { providers: string[] }) =>
          providers[0] === rejectedProviderId
            ? Promise.reject(new Error('network unavailable'))
            : Promise.resolve({ aborted: false, errors: new Map() })
        ),
      } as unknown as ModelRuntime;

      await expect(initializeWorkerRuntime(runtime)).resolves.toBe(runtime);

      expect(loadCursorProvider).toHaveBeenCalledWith(runtime);
      expect(runtime.refresh).toHaveBeenCalledTimes(3);
      expect(runtime.registerProvider).toHaveBeenCalledWith(
        ANTIGRAVITY_PROVIDER_ID,
        expect.anything()
      );
      expect(runtime.registerProvider).toHaveBeenCalledWith(DEVIN_PROVIDER_ID, expect.anything());
      for (const providerId of [ANTIGRAVITY_PROVIDER_ID, DEVIN_PROVIDER_ID, CURSOR_PROVIDER_ID]) {
        expect(runtime.refresh).toHaveBeenCalledWith({
          providers: [providerId],
          allowNetwork: true,
        });
      }
    }
  );
});
