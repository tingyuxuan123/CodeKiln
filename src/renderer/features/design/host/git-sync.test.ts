import type { DesignGitSyncFileChange, DesignGitSyncStatus } from '@shared/types/design';
import { act, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type GitSyncView, startDesignGitSync, useDesignGitSync } from './git-sync';
import { designPaths } from './paths';

const notify = vi.hoisted(() => vi.fn());
vi.mock('../vetta/src/plugin-context', () => ({ notify, getPluginCtx: () => ({}) }));

const root = { kind: 'session', sessionId: 'a' } as const;
const target = { root, designRel: 'designs/demo.vetd' };
const frame: DesignGitSyncFileChange = {
  rel: 'frames/home.tsx',
  label: '首页',
  kind: 'frame',
  status: 'modified',
};
const behind: DesignGitSyncStatus = {
  state: 'behind',
  checkedAt: 0,
  aheadCount: 0,
  behindCount: 1,
  localChanges: [],
};
const preview = { mode: 'fast_forward', previewId: 'v1', incoming: [frame], conflicts: [] };
const gitSync = vi.fn();
const resolveRoot = vi.fn();
const script = vi.fn();
const events: string[] = [];
const reloadAll = () => events.push('paint');
let view: GitSyncView;
let sync: ReturnType<typeof startDesignGitSync>;
function start() {
  sync = startDesignGitSync(
    {
      vetdPath: '/demo/designs/demo.vetd',
      dirPath: '/demo/designs/demo.vetd',
      pauseReconcile: () => {
        events.push('pause');
        return () => {
          events.push('resume');
        };
      },
      waitForEdits: async () => {
        events.push('saved');
      },
      reload: async () => {
        events.push('reload');
      },
    },
    (next) => {
      view = next;
    }
  );
}
beforeEach(() => {
  vi.useFakeTimers();
  designPaths.remember({ ref: root, path: '/demo' });
  vi.stubGlobal('electronAPI', { design: { gitSync, script, resolveRoot } });
  resolveRoot.mockResolvedValue({ ok: true, root: { ref: root, path: '/demo' } });
  script.mockImplementation(async ({ payload }) => {
    events.push(payload.title);
    return { ok: true, result: { committed: true, commit: { title: payload.title } } };
  });
  gitSync.mockImplementation(async ({ op }) => {
    if (op === 'status') return { ok: true, status: behind };
    events.push(op);
    if (op === 'previewPull') return { ok: true, preview };
    return { ok: true, updated: [frame] };
  });
});
afterEach(() => {
  sync?.dispose();
  events.length = 0;
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('无冲突一键同步等待编辑落盘，原会话的同步后历史与位图重载都完成后解锁', async () => {
  start();
  await vi.advanceTimersByTimeAsync(0);
  expect(view.status?.state).toBe('behind');
  designPaths.remember({ ref: { kind: 'project', projectId: 'other' }, path: '/demo' });
  const applying = sync.open(reloadAll);
  expect(view.busy).toBe(true);
  await sync.open(reloadAll);
  await applying;
  expect(events).toEqual([
    'saved',
    'previewPull',
    'pause',
    'saved',
    '同步前备份',
    'applyPull',
    'reload',
    'paint',
    '已同步远端更新',
    'resume',
  ]);
  expect(gitSync).toHaveBeenCalledWith({ ...target, op: 'applyPull', previewId: 'v1' });
  for (const [request] of script.mock.calls) {
    expect(request).toMatchObject({
      ...target,
      script: 'history',
      payload: { cmd: 'commit', allowEmpty: true },
    });
  }
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('首页') })
  );
  expect(view.busy).toBe(false);
  expect(view.dialog).toBeNull();
});

it('冲突预览无写入，明确选择后才应用本次预览', async () => {
  start();
  await vi.advanceTimersByTimeAsync(0);
  gitSync.mockResolvedValueOnce({
    ok: true,
    preview: { ...preview, mode: 'conflict', conflicts: [frame] },
  });
  await sync.open(reloadAll);
  expect(view.dialog?.kind).toBe('pull');
  expect(script).not.toHaveBeenCalled();
  expect(gitSync.mock.calls.map(([request]) => request.op)).not.toContain('applyPull');
  const resolutions = { [frame.rel]: 'local' } as const;
  await sync.apply(resolutions, reloadAll);
  expect(gitSync).toHaveBeenCalledWith({
    ...target,
    op: 'applyPull',
    previewId: 'v1',
    resolutions,
  });
  expect(view.dialog).toBeNull();
});

it('只确认才能发布当前画布，空备注由主进程生成', async () => {
  gitSync.mockResolvedValue({
    ok: true,
    status: { ...behind, state: 'ahead', localChanges: [frame] },
  });
  start();
  await vi.advanceTimersByTimeAsync(0);
  await sync.open(reloadAll);
  expect(view.dialog).toMatchObject({ kind: 'publish', changes: [frame] });
  expect(gitSync.mock.calls.map(([request]) => request.op)).not.toContain('publish');
  await sync.publish('  ');
  expect(gitSync).toHaveBeenCalledWith({ op: 'publish', ...target });
});

it('首次检查和窗口聚焦查询远端，30 秒内聚焦去重，本地改动仅查本地', async () => {
  start();
  await vi.advanceTimersByTimeAsync(0);
  window.dispatchEvent(new Event('focus'));
  sync.filesChanged();
  sync.filesChanged();
  await vi.advanceTimersByTimeAsync(29_999);
  expect(gitSync.mock.calls.map(([request]) => request.fetch)).toEqual([true, false]);
  await vi.advanceTimersByTimeAsync(1);
  window.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(0);
  expect(gitSync.mock.calls.map(([request]) => request.fetch)).toEqual([true, false, true]);
});

it('切换设计后迟到的状态回包和备份结束回调不能污染新设计或继续拉取', async () => {
  const slow = Promise.withResolvers<unknown>();
  gitSync.mockReturnValueOnce(slow.promise);
  start();
  await vi.advanceTimersByTimeAsync(0);
  sync.dispose();
  start();
  await vi.advanceTimersByTimeAsync(0);
  slow.resolve({ ok: true, status: { ...behind, state: 'ahead' } });
  await vi.advanceTimersByTimeAsync(0);
  expect(view.status?.state).toBe('behind');
  const saving = Promise.withResolvers<unknown>();
  script.mockReturnValueOnce(saving.promise);
  const action = sync.open(reloadAll);
  await vi.advanceTimersByTimeAsync(0);
  expect(script).toHaveBeenCalledTimes(1);
  sync.dispose();
  saving.resolve({ ok: true, result: { committed: true, commit: {} } });
  await action;
  expect(events).not.toContain('applyPull');
});

it('备份失败、工作目录变更时不执行同步，不显示内部错误', async () => {
  start();
  await vi.advanceTimersByTimeAsync(0);
  script.mockResolvedValueOnce({ ok: false, error: 'private' });
  await sync.open(reloadAll);
  expect(events).not.toContain('applyPull');
  expect(notify.mock.calls[0][0].message).not.toContain('private');
  expect(events.at(-1)).toBe('resume');
  resolveRoot.mockResolvedValue({ ok: true, root: { ref: root, path: '/other' } });
  await sync.open(reloadAll);
  expect(script).toHaveBeenCalledTimes(1);
  expect(events).not.toContain('applyPull');
});

it('同步已完成但第二个历史点记录失败，依然重载并明确提示', async () => {
  start();
  await vi.advanceTimersByTimeAsync(0);
  script
    .mockResolvedValueOnce({ ok: true, result: { committed: true, commit: {} } })
    .mockResolvedValueOnce({ ok: false, error: 'private' });
  await sync.open(reloadAll);
  expect(events.slice(-4)).toEqual(['applyPull', 'reload', 'paint', 'resume']);
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ variant: 'warning' }));
});

it('严格模式打开仅查一次远端，检查期间和弹窗禁用图层编辑与撤销，取消后恢复', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const session = {
    dirPath: '/demo/designs/demo.vetd',
    vetdPath: '/demo/designs/demo.vetd',
    waitForEdits: async () => {},
    pauseReconcile: () => () => {},
    reload: async () => {},
  };
  let canvas!: ReturnType<typeof useDesignGitSync>;
  function Probe() {
    canvas = useDesignGitSync(session);
    return createElement('button', { type: 'button', disabled: canvas.blockEdits }, '编辑图层');
  }
  const host = document.createElement('div');
  const renderer = createRoot(host);
  const enabled = () => !host.querySelector('button')?.disabled;
  gitSync.mockResolvedValue({
    ok: true,
    status: { ...behind, state: 'ahead', localChanges: [frame] },
  });
  try {
    await act(async () => renderer.render(createElement(StrictMode, {}, createElement(Probe))));
    expect(gitSync).toHaveBeenCalledTimes(1);
    expect(enabled()).toBe(true);
    const slow = Promise.withResolvers<unknown>();
    gitSync.mockReturnValueOnce(slow.promise);
    await act(async () => canvas.open(reloadAll));
    expect(enabled()).toBe(false);
    await act(async () =>
      slow.resolve({ ok: true, status: { ...behind, state: 'ahead', localChanges: [frame] } })
    );
    expect(canvas.dialog?.kind).toBe('publish');
    expect(enabled()).toBe(false);
    await act(async () => canvas.close());
    expect(enabled()).toBe(true);
  } finally {
    await act(async () => renderer.unmount());
  }
});

it('首次远端检查期间的本地变动不覆盖离线提示', async () => {
  const offline = Promise.withResolvers<unknown>();
  gitSync.mockReturnValueOnce(offline.promise);
  start();
  await vi.advanceTimersByTimeAsync(0);
  sync.filesChanged();
  await vi.advanceTimersByTimeAsync(600);
  offline.resolve({ ok: true, status: { ...behind, state: 'offline', reason: 'auth_failed' } });
  await vi.advanceTimersByTimeAsync(0);
  expect(view.status).toMatchObject({ state: 'offline', reason: 'auth_failed' });
  expect(gitSync.mock.calls.map(([request]) => request.fetch)).toEqual([true, false]);
});

it('同步落盘后立即重绘，不等历史进程退出，等待期间继续锁住编辑', async () => {
  start();
  await vi.advanceTimersByTimeAsync(0);
  const pending = Promise.withResolvers<unknown>();
  script
    .mockResolvedValueOnce({ ok: true, result: { committed: true, commit: {} } })
    .mockReturnValueOnce(pending.promise);
  const applying = sync.open(reloadAll);
  await vi.advanceTimersByTimeAsync(0);
  expect(events).toContain('paint');
  expect(view.busy).toBe(true);
  expect(events).not.toContain('resume');
  pending.resolve({ ok: true, result: { committed: true, commit: {} } });
  await applying;
  expect(view.busy).toBe(false);
});

it('项目根本身就是画布时，校验同一个规范根后仍可发布', async () => {
  designPaths.remember({ ref: root, path: '/demo/designs/demo.vetd' });
  resolveRoot.mockResolvedValue({ ok: true, root: { ref: root, path: '/demo/designs/demo.vetd' } });
  gitSync.mockResolvedValue({
    ok: true,
    status: { ...behind, state: 'ahead', localChanges: [frame] },
  });
  start();
  await vi.advanceTimersByTimeAsync(0);
  await sync.open(reloadAll);
  await sync.publish('');
  expect(gitSync).toHaveBeenCalledWith({ op: 'publish', root, designRel: '' });
});
