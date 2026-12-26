import type { DesignPsIncomingEvent, PsHandoffPackageSummary } from '@shared/types/design';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CommittedPsHandoff } from '../host/ps-import';
import { PsImportDialog } from './PsImportDialog';

const commitPsHandoff = vi.hoisted(() =>
  vi.fn<() => Promise<CommittedPsHandoff>>(async () => ({
    projectId: 'proj-1',
    cwd: '/Designs/易化宝',
    resourcesDir: 'design-resources/ps-handoff',
    draft: '@skill:vetta-ui-design 请重构',
    boardCount: 1,
    assetCount: 2,
  }))
);
const listPsTargetProjects = vi.hoisted(() =>
  vi.fn(async () => [] as Array<{ projectId: string; name: string; path: string }>)
);
vi.mock('../host/ps-import', () => ({
  commitPsHandoff,
  listPsTargetProjects,
  formatPsConnectionString: (url: string, token: string) => `${url}#${token}`,
  sanitizePsProjectName: (raw: string) => raw.trim() || 'Photoshop Design',
}));
vi.mock('../vetta/src/plugin-context', () => ({ notify: vi.fn() }));

const psApi = vi.fn();
let incomingListener: ((event: DesignPsIncomingEvent) => void) | null = null;
const onPsIncoming = vi.fn((cb: (event: DesignPsIncomingEvent) => void) => {
  incomingListener = cb;
  return () => {
    if (incomingListener === cb) incomingListener = null;
  };
});

const pkg: PsHandoffPackageSummary = {
  packageId: 'pkg-1',
  name: '香仓-易化宝-小程序',
  exportedAt: '2026-12-25T12:00:00.000Z',
  scale: 2,
  source: 'push',
  assetCount: 4,
  boards: [
    {
      id: 'board-01',
      title: '货源大厅',
      width: 750,
      height: 1547,
      x: 0,
      y: 0,
      textCount: 12,
      boxCount: 5,
      assetCount: 2,
    },
    {
      id: 'board-02',
      title: '法人信息1',
      width: 750,
      height: 1547,
      x: 800,
      y: 0,
      textCount: 8,
      boxCount: 4,
      assetCount: 2,
    },
  ],
};

const host = document.createElement('div');
let root: Root;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', { design: { ps: psApi, onPsIncoming } });
  psApi.mockImplementation(async (req: { op: string; allowLan?: boolean }) => {
    if (req.op === 'start') {
      return {
        ok: true,
        status: {
          running: true,
          port: 49200,
          token: 'ck-aabbcc',
          allowLan: Boolean(req.allowLan),
          urls: req.allowLan
            ? ['http://127.0.0.1:49200', 'http://192.168.1.8:49200']
            : ['http://127.0.0.1:49200'],
        },
      };
    }
    return { ok: true };
  });
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.localStorage.removeItem('enso:design:ps-allow-lan');
  listPsTargetProjects.mockResolvedValue([]);
  incomingListener = null;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('打开弹窗后自动开启本机接收，收到 PS 插件推送后仅在明确确认时提交选中画板', async () => {
  const onCommitted = vi.fn(async () => {});
  await act(async () => {
    root.render(<PsImportDialog onClose={vi.fn()} onCommitted={onCommitted} />);
  });

  expect(psApi).toHaveBeenCalledWith({ op: 'start', allowLan: false });
  expect(document.body.textContent).toContain('http://127.0.0.1:49200#ck-aabbcc');

  await act(async () => {
    incomingListener?.({ package: pkg });
  });

  expect(document.body.textContent).toContain('货源大厅');
  expect(document.body.textContent).toContain('375×774');
  expect(commitPsHandoff).not.toHaveBeenCalled();

  // Uncheck board-02 so only board-01 is committed
  await act(async () => {
    document.querySelector<HTMLInputElement>('input[aria-label="法人信息1"]')?.click();
  });

  await act(async () => {
    document
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

  expect(commitPsHandoff).toHaveBeenCalledWith(
    expect.objectContaining({
      packageId: 'pkg-1',
      projectName: '香仓-易化宝-小程序',
      boardIds: ['board-01'],
      scale: 2,
    })
  );
  expect(onCommitted).toHaveBeenCalledWith(
    expect.objectContaining({
      cwd: '/Designs/易化宝',
      projectId: 'proj-1',
    })
  );
});

it('本地 .psvet 在 StrictMode 重挂时仍保留暂存，真正退出才丢弃', async () => {
  await act(async () => {
    root.render(
      <StrictMode>
        <PsImportDialog
          initialPackage={{ ...pkg, source: 'file' }}
          onClose={vi.fn()}
          onCommitted={vi.fn()}
        />
      </StrictMode>
    );
  });
  const discard = { op: 'discard', packageId: 'pkg-1' };
  expect(psApi).not.toHaveBeenCalledWith(discard);
  expect(commitPsHandoff).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  expect(psApi).toHaveBeenCalledWith(discard);
});

it('超过六张画板时默认全选，确认前不导入，卸载后提交完成也不接管页面', async () => {
  const boards = Array.from({ length: 8 }, (_, index) => ({
    ...pkg.boards[0],
    id: `board-${index}`,
    title: `画板 ${index}`,
  }));
  const onCommitted = vi.fn();
  await act(async () => {
    root.render(<PsImportDialog onClose={vi.fn()} onCommitted={onCommitted} />);
  });
  await act(async () => incomingListener?.({ package: { ...pkg, boards } }));
  expect(document.querySelectorAll('input[type="checkbox"]:checked')).toHaveLength(8);
  expect(commitPsHandoff).not.toHaveBeenCalled();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof commitPsHandoff>>>();
  commitPsHandoff.mockImplementationOnce(() => pending.promise);
  await act(async () => {
    document
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(commitPsHandoff).toHaveBeenCalledWith(
    expect.objectContaining({ boardIds: boards.map((b) => b.id) })
  );
  await act(async () => root.render(null));
  await act(async () =>
    pending.resolve({
      projectId: 'proj-1',
      cwd: '/Designs/易化宝',
      resourcesDir: 'design-resources/ps-handoff',
      draft: '',
      boardCount: 8,
      assetCount: 2,
    })
  );
  expect(onCommitted).not.toHaveBeenCalled();
});

it('勾选允许局域网设备推送后会重启监听并展示局域网地址；关闭弹窗自动停止监听', async () => {
  await act(async () => {
    root.render(<PsImportDialog onClose={vi.fn()} onCommitted={vi.fn(async () => {})} />);
  });

  const lanToggle = document.querySelector<HTMLInputElement>('input[type="checkbox"]');
  await act(async () => {
    lanToggle?.click();
  });

  expect(psApi).toHaveBeenCalledWith({ op: 'start', allowLan: true });
  expect(document.body.textContent).toContain('http://192.168.1.8:49200#ck-aabbcc');

  await act(async () => root.unmount());
  root = createRoot(host);
  expect(psApi).toHaveBeenCalledWith({ op: 'stop' });
});

it('StrictMode 下旧 start 晚于新 start 返回时，仍显示最新有效端口而非已关闭的旧端口', async () => {
  let startCount = 0;
  let resolveFirst!: (value: unknown) => void;
  let resolveSecond!: (value: unknown) => void;
  psApi.mockImplementation((req: { op: string }) => {
    if (req.op === 'start') {
      startCount += 1;
      if (startCount === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return new Promise((resolve) => {
        resolveSecond = resolve;
      });
    }
    return Promise.resolve({ ok: true });
  });

  await act(async () => {
    root.render(
      <StrictMode>
        <PsImportDialog onClose={vi.fn()} onCommitted={vi.fn(async () => {})} />
      </StrictMode>
    );
  });

  expect(startCount).toBe(2);

  // Second (live) start resolves first with port 50002
  await act(async () => {
    resolveSecond({
      ok: true,
      status: {
        running: true,
        port: 50002,
        token: 'ck-live',
        allowLan: false,
        urls: ['http://127.0.0.1:50002'],
      },
    });
  });

  // Stale first start resolves later with dead port 50001 — must be ignored!
  await act(async () => {
    resolveFirst({
      ok: true,
      status: {
        running: true,
        port: 50001,
        token: 'ck-live',
        allowLan: false,
        urls: ['http://127.0.0.1:50001'],
      },
    });
  });

  expect(document.body.textContent).toContain('http://127.0.0.1:50002#ck-live');
  expect(document.body.textContent).not.toContain('50001');
});

it('支持切换导入/更新到已有项目、锁定目标项目更新模式，并记住局域网推送偏好', async () => {
  listPsTargetProjects.mockResolvedValue([
    { projectId: 'repo-1', name: 'my-miniapp', path: '/workspace/my-miniapp' },
    { projectId: 'repo-2', name: 'admin-web', path: '/workspace/admin-web' },
  ]);
  commitPsHandoff.mockResolvedValueOnce({
    projectId: 'repo-2',
    cwd: '/workspace/admin-web',
    resourcesDir: 'design-resources/ps-handoff',
    draft: '',
    boardCount: 3,
    assetCount: 2,
    updated: true,
    replacedBoardCount: 1,
    addedBoardCount: 1,
  });

  const onCommitted = vi.fn();
  await act(async () => {
    root.render(<PsImportDialog onClose={vi.fn()} onCommitted={onCommitted} />);
  });

  // Enable LAN push and verify preference persists when remounting
  const lanToggle = document.querySelector<HTMLInputElement>('input[type="checkbox"]');
  await act(async () => {
    lanToggle?.click();
  });
  expect(window.localStorage.getItem('enso:design:ps-allow-lan')).toBe('true');

  await act(async () => {
    incomingListener?.({ package: pkg });
  });

  const existingBtn = [...document.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('已有项目')
  );
  expect(existingBtn).toBeTruthy();
  await act(async () => {
    existingBtn?.click();
  });

  const select = document.querySelector<HTMLSelectElement>('select[aria-label="目标项目"]');
  expect(select).toBeTruthy();
  await act(async () => {
    if (select) {
      select.value = 'repo-2';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });

  await act(async () => {
    document
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

  expect(commitPsHandoff).toHaveBeenCalledWith(
    expect.objectContaining({
      packageId: 'pkg-1',
      projectName: 'admin-web',
      targetProjectId: 'repo-2',
      boardIds: ['board-01', 'board-02'],
    })
  );

  // Remount in locked targetProject mode: should honor saved allowLan=true and skip project name input
  psApi.mockClear();
  await act(async () => {
    root.render(
      <PsImportDialog
        initialPackage={{ ...pkg, source: 'file' }}
        targetProject={{ projectId: 'repo-1', name: 'my-miniapp', cwd: '/workspace/my-miniapp' }}
        onClose={vi.fn()}
        onCommitted={onCommitted}
      />
    );
  });
  expect(psApi).toHaveBeenCalledWith({ op: 'start', allowLan: true });
  expect(document.body.textContent).toContain('更新 PS 原稿');
  expect(document.body.textContent).toContain('my-miniapp');
  expect(document.querySelector('input[aria-label="项目名称"]')).toBeNull();
});
