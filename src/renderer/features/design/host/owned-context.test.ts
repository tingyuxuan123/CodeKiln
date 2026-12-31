import type { PluginContext } from '@vetta-org/plugin-sdk';
import { beforeEach, expect, it, vi } from 'vitest';
import { runHistoryCommand } from '../vetta/src/history/runner-host';
import { bindDesignContextOwner, writeOwnedDesignAsset } from './owned-context';

const fallback = vi.hoisted(() =>
  vi.fn(() => ({ root: { kind: 'project', projectId: 'wrong' }, rel: 'wrong.vetd' }))
);
vi.mock('./engine', () => ({ designEnginePath: fallback }));
const script = vi.fn();
const resolveRoot = vi.fn();
const fs = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  script.mockResolvedValue({ ok: true, result: { ok: true, files: 1 } });
  fs.mockImplementation(async ({ op }) =>
    op === 'stat' ? { ok: true, stat: null } : { ok: true }
  );
  resolveRoot.mockImplementation(async (ref) => ({ ok: true, root: { ref, path: '/canonical' } }));
  vi.stubGlobal('window', { electronAPI: { design: { script, fs, resolveRoot } } });
});

it('同一规范cwd的不同会话历史仍使用精确owner引用，不走最长路径匹配', async () => {
  for (const sessionId of ['a', 'b']) {
    const ctx = {} as PluginContext;
    bindDesignContextOwner(ctx, {
      root: { ref: { kind: 'session', sessionId }, path: '/canonical' },
      validate: async () => {},
    });
    await runHistoryCommand(ctx, { cmd: 'unpack', dir: '/canonical/app.vetd', from: '/untrusted' });
    expect(script).toHaveBeenLastCalledWith({
      script: 'history',
      root: { kind: 'session', sessionId },
      designRel: 'app.vetd',
      payload: { cmd: 'unpack' },
    });
  }
  expect(fallback).not.toHaveBeenCalled();
});

it('画框上传固定原会话标识与包内相对路径', async () => {
  const target = { sessionId: 'owner', cwd: '/canonical', designDir: 'designs/coffee.vetd' };
  const root = { kind: 'session', sessionId: 'owner' };
  await expect(writeOwnedDesignAsset(target, 'assets/hero.png', 'UE5H', () => true)).resolves.toBe(
    true
  );
  expect(resolveRoot).toHaveBeenLastCalledWith(root);
  expect(fs.mock.calls.map(([request]) => request.root)).toEqual([root, root]);
  expect(fs).toHaveBeenLastCalledWith({
    op: 'writeFile',
    root,
    rel: 'designs/coffee.vetd/assets/hero.png',
    content: 'UE5H',
    encoding: 'base64',
    createOnly: true,
  });
});

it('无会话画布按项目授权写图，不允许同目录的其他项目替换 owner', async () => {
  const target = { projectId: 'p', cwd: '/canonical', designDir: 'designs/app.vetd' };
  const upload = () => writeOwnedDesignAsset(target, 'assets/a.png', 'UE5H', () => true);
  await expect(upload()).resolves.toBe(true);
  expect(fs).toHaveBeenLastCalledWith(
    expect.objectContaining({ root: { kind: 'project', projectId: 'p' } })
  );
  fs.mockClear();
  resolveRoot.mockResolvedValueOnce({
    ok: true,
    root: { ref: { kind: 'project', projectId: 'other' }, path: '/canonical' },
  });
  await expect(upload()).resolves.toBe(false);
  expect(fs).not.toHaveBeenCalled();
});

it('Main 解析期间切换画布或 worktree 后不写图', async () => {
  const target = { sessionId: 'owner', cwd: '/canonical', designDir: 'designs/coffee.vetd' };
  let current = true;
  resolveRoot.mockImplementationOnce(async (ref) => {
    current = false;
    return { ok: true, root: { ref, path: target.cwd } };
  });
  await expect(
    writeOwnedDesignAsset(target, 'assets/hero.png', 'UE5H', () => current)
  ).resolves.toBe(false);
  resolveRoot.mockImplementationOnce(async (ref) => ({
    ok: true,
    root: { ref, path: '/different-worktree' },
  }));
  await expect(writeOwnedDesignAsset(target, 'assets/hero.png', 'UE5H', () => true)).resolves.toBe(
    false
  );
  expect(resolveRoot).toHaveBeenCalledTimes(2);
  expect(fs).not.toHaveBeenCalled();
});

it('同包重复导入复用相同字节，已被替换的素材不得覆写', async () => {
  const target = { sessionId: 'owner', cwd: '/canonical', designDir: 'coffee.vetd' };
  const asset = 'assets/image-abc.png';
  const contents = 'UE5H';
  fs.mockImplementation(async ({ op }) => {
    if (op === 'stat') return { ok: true, stat: { size: 3 } };
    if (op === 'readBinaryFile') return { ok: true, data: contents };
    return { ok: true };
  });
  await expect(writeOwnedDesignAsset(target, asset, contents, () => true)).resolves.toBe(true);
  await expect(writeOwnedDesignAsset(target, asset, 'R0lG', () => true)).resolves.toBe('conflict');
  expect(fs.mock.calls.some(([request]) => request.op === 'writeFile')).toBe(false);
});

it('查重期间项目切换，不把图片写到新 worktree', async () => {
  const target = { sessionId: 'owner', cwd: '/canonical', designDir: 'coffee.vetd' };
  fs.mockImplementation(async ({ op }) => {
    if (op === 'stat') {
      resolveRoot.mockImplementation(async (ref) => ({ ok: true, root: { ref, path: '/other' } }));
      return { ok: true, stat: null };
    }
    return { ok: true };
  });
  await expect(
    writeOwnedDesignAsset(target, 'assets/image-abc.png', 'UE5H', () => true)
  ).resolves.toBe(false);
  expect(fs.mock.calls.some(([request]) => request.op === 'writeFile')).toBe(false);
});
it.each(['C:/项目', 'C:/'])(
  'Windows owner %s keeps history relative and pinned to its session',
  async (path) => {
    const ctx = {} as PluginContext;
    const root = { kind: 'session' as const, sessionId: 'windows-owner' };
    bindDesignContextOwner(ctx, { root: { ref: root, path }, validate: async () => {} });
    await runHistoryCommand(ctx, { cmd: 'log', dir: `${path.replace(/\/$/, '')}/设计.vetd` });
    expect(script).toHaveBeenCalledWith({
      script: 'history',
      root,
      designRel: '设计.vetd',
      payload: { cmd: 'log' },
    });
    await expect(runHistoryCommand(ctx, { cmd: 'log', dir: 'D:/设计.vetd' })).rejects.toThrow();
    expect(fallback).not.toHaveBeenCalled();
  }
);
it('owner离开、worktree/symlink规范根改变后，既有context的历史操作拒绝且不回退授权', async () => {
  let canonicalRoot = '/canonical';
  const ctx = {} as PluginContext;
  bindDesignContextOwner(ctx, {
    root: { ref: { kind: 'session', sessionId: 'owner' }, path: canonicalRoot },
    validate: async () => {
      if (canonicalRoot !== '/canonical') throw new Error('workspace moved');
    },
  });
  canonicalRoot = '/new-real-worktree';
  await expect(
    runHistoryCommand(ctx, { cmd: 'unpack', dir: '/canonical/app.vetd' })
  ).rejects.toThrow();
  expect(script).not.toHaveBeenCalled();
  expect(fallback).not.toHaveBeenCalled();
});
it('普通工具context保持P2映射方式，pin不扩展根外路径权限', async () => {
  await runHistoryCommand({} as PluginContext, { cmd: 'log', dir: '/canonical/app.vetd' });
  expect(fallback).toHaveBeenCalledWith('/canonical/app.vetd');
  const ctx = {} as PluginContext;
  bindDesignContextOwner(ctx, {
    root: { ref: { kind: 'session', sessionId: 's' }, path: '/canonical' },
    validate: async () => {},
  });
  script.mockClear();
  fallback.mockClear();
  await expect(
    runHistoryCommand(ctx, { cmd: 'unpack', dir: '/canonical/../neighbor.vetd' })
  ).rejects.toThrow();
  await expect(
    runHistoryCommand(ctx, { cmd: 'unpack', dir: '/canonical-other/a.vetd' })
  ).rejects.toThrow();
  expect(script).not.toHaveBeenCalled();
  expect(fallback).not.toHaveBeenCalled();
});
