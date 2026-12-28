import { MOONVY_CONVERTER_VERSION } from '@shared/design/moonvyLayers';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MoonvyImportDialog } from './MoonvyImportDialog';

const save = vi.hoisted(() =>
  vi.fn(async () => ({ cwd: '/demo', vetdPath: '/demo/designs/demo.vetd' }))
);
const readUpdateContext = vi.hoisted(() => vi.fn());
const updateDesign = vi.hoisted(() =>
  vi.fn<
    () => Promise<{
      updatedCount: number;
      addedCount: number;
      assetCount: number;
      updatedFrameIds: string[];
      addedFrameIds: string[];
      removedCount?: number;
      layoutSynced?: boolean;
    }>
  >(async () => ({
    updatedCount: 1,
    addedCount: 1,
    assetCount: 1,
    updatedFrameIds: ['board-02'],
    addedFrameIds: ['board-04'],
  }))
);
vi.mock('../host/moonvy-import', () => ({
  saveMoonvyDesign: save,
  readMoonvyUpdateContext: readUpdateContext,
  updateMoonvyDesign: updateDesign,
}));
vi.mock('../vetta/src/plugin-context', () => ({ notify: vi.fn() }));
const url =
  'https://moonvy.com/project/11111111-aaaa-bbbb-cccc-012345678901/22222222-aaaa-bbbb-cccc-012345678901';
const boards = ['A', 'B'].map((id) => ({
  id,
  title: `Page ${id}`,
  width: 750,
  height: 1547,
  x: 0,
  y: 0,
}));
const request = vi.fn();
const onCreated = vi.fn();
const host = document.createElement('div');
let root: Root;
const submit = async () =>
  act(async () =>
    document
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  );
const input = async (value: string) =>
  act(async () => {
    const field = document.querySelector('input[type=url]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', { design: { moonvy: request } });
  request.mockResolvedValue({ ok: true, name: 'Demo', boards });
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(<MoonvyImportDialog onClose={vi.fn()} onCreated={onCreated} />)
  );
  await input(url);
  await submit();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('先扫描，不落盘；选择一张后只转换所选 ID，完成后打开新稿', async () => {
  expect(request).toHaveBeenCalledWith({ op: 'scan', url });
  expect(save).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Page A');
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[aria-label="Page B"]')?.click()
  );
  request.mockResolvedValue({
    ok: true,
    name: 'Demo',
    frames: [{ ...boards[1], textCount: 2, layerCount: 2, sliceCount: 0 }],
    assets: [],
  });
  await submit();
  expect(request).toHaveBeenLastCalledWith({ op: 'convert', url, ids: ['B'] });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'Demo' }), url);
  expect(onCreated).toHaveBeenCalledWith({ cwd: '/demo', vetdPath: '/demo/designs/demo.vetd' });
});

it.each([
  ['FAILED', '导入失败'],
  ['TIMEOUT', '超时'],
  ['PERMISSION_DENIED', '权限'],
  ['NOT_FOUND', '重新读取'],
])('已经读取目录，全选转换失败 %s 应说明原因，保留选择且不暴露内部错误', async (code, reason) => {
  const select = [...document.querySelectorAll('button')].find((b) => b.textContent === '全选');
  await act(async () => select?.click());
  request.mockResolvedValue({ ok: false, code, error: 'https://fs.moonvy.com/private.json' });
  await submit();
  expect(request).toHaveBeenLastCalledWith({ op: 'convert', url, ids: ['A', 'B'] });
  const alert = document.querySelector('[role=alert]')?.textContent;
  expect(alert).toContain(reason);
  expect(alert).not.toContain('请先在内置浏览器登录');
  expect(alert).not.toContain('private.json');
  expect(document.querySelectorAll('input:checked')).toHaveLength(2);
  expect(save).not.toHaveBeenCalled();
});

it('下载失败通过已选 ID 定位画板，不透出内部下载地址', async () => {
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[aria-label="Page B"]')?.click()
  );
  request.mockResolvedValue({
    ok: false,
    code: 'FAILED',
    boardId: 'B',
    error: 'https://fs.moonvy.com/private.json',
  });
  await submit();
  const alert = document.querySelector('[role=alert]')?.textContent;
  expect(alert).toContain('Page B');
  expect(alert).toContain('下载失败');
  expect(alert).not.toContain('private.json');
});

it('切换链接后移除旧目录；迟到的结果不能写入或抢走导航', async () => {
  await input(`${url}/`);
  expect(document.body.textContent).not.toContain('Page A');
  await submit();
  expect(request).toHaveBeenLastCalledWith({ op: 'scan', url: `${url}/` });
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[aria-label="Page A"]')?.click()
  );
  const pending = Promise.withResolvers<unknown>();
  request.mockReturnValueOnce(pending.promise);
  await submit();
  expect(request).toHaveBeenLastCalledWith({ op: 'convert', url: `${url}/`, ids: ['A'] });
  await act(async () => root.unmount());
  root = createRoot(host);
  expect(request).toHaveBeenLastCalledWith({ op: 'cancel' });
  await act(async () => {
    pending.resolve({ ok: true, name: 'Demo', frames: [], assets: [] });
  });
  expect(save).not.toHaveBeenCalled();
  expect(onCreated).not.toHaveBeenCalled();
});

it('对比更新模式自动扫描已保存链接，只默认勾选新增与更新，不覆盖本地已改并调用就地更新', async () => {
  await act(async () => root.unmount());
  root = createRoot(host);
  request.mockReset();

  const b1 = '11111111-1111-4111-8111-111111111111';
  const b2 = '22222222-2222-4222-8222-222222222222';
  const b3 = '33333333-3333-4333-8333-333333333333';
  const b4 = '44444444-4444-4444-8444-444444444444';
  const bRemoved = '55555555-5555-4555-8555-555555555555';
  const mkFrame = (id: string, title: string) => ({
    id,
    file: `frames/${id}.tsx`,
    x: 0,
    y: 0,
    width: 750,
    height: 1547,
    title,
    meta: { title, width: 750, height: 1547, radius: 0 },
    radius: 0,
  });
  readUpdateContext.mockResolvedValue({
    vetdPath: '/demo/designs/demo.vetd',
    manifest: {
      version: 1,
      type: 'vetta-design',
      canvas: { x: 0, y: 0, zoom: 1 },
      frames: [
        mkFrame('board-01', '无变化页'),
        mkFrame('board-02', '远端更新页'),
        mkFrame('board-03', '本地改过页'),
        mkFrame('board-05', '月维已删页'),
      ],
    },
    localSourceHashes: new Map([
      ['board-01', 'h1'],
      ['board-02', 'h2'],
      ['board-03', 'h3-local-edit'],
      ['board-05', 'h5'],
    ]),
    sync: {
      version: 1,
      url,
      folderName: 'Demo',
      converterVersion: MOONVY_CONVERTER_VERSION,
      syncedAt: 1000,
      boards: {
        [b1]: {
          frameId: 'board-01',
          file: 'frames/board-01.tsx',
          title: '无变化页',
          width: 750,
          height: 1547,
          fingerprint: 'fp1',
          sourceHash: 'h1',
        },
        [b2]: {
          frameId: 'board-02',
          file: 'frames/board-02.tsx',
          title: '远端更新页',
          width: 750,
          height: 1547,
          fingerprint: 'fp2-old',
          sourceHash: 'h2',
        },
        [b3]: {
          frameId: 'board-03',
          file: 'frames/board-03.tsx',
          title: '本地改过页',
          width: 750,
          height: 1547,
          fingerprint: 'fp3-old',
          sourceHash: 'h3',
        },
        [bRemoved]: {
          frameId: 'board-05',
          file: 'frames/board-05.tsx',
          title: '月维已删页',
          width: 750,
          height: 1547,
          fingerprint: 'fp5',
          sourceHash: 'h5',
        },
      },
    },
  });
  const remoteBoards = [
    { id: b1, title: '无变化页', width: 750, height: 1547, x: 0, y: 0, fingerprint: 'fp1' },
    { id: b2, title: '远端更新页', width: 750, height: 1547, x: 830, y: 0, fingerprint: 'fp2-new' },
    {
      id: b3,
      title: '本地改过页',
      width: 750,
      height: 1547,
      x: 1660,
      y: 0,
      fingerprint: 'fp3-new',
    },
    { id: b4, title: '新增页', width: 750, height: 1547, x: 2490, y: 0, fingerprint: 'fp4' },
  ];
  request.mockResolvedValueOnce({ ok: true, name: 'Demo', boards: remoteBoards });
  const onUpdated = vi.fn();

  await act(async () =>
    root.render(
      <MoonvyImportDialog
        updateTarget={{ cwd: '/demo', vetdPath: '/demo/designs/demo.vetd', name: 'Demo' }}
        onClose={vi.fn()}
        onUpdated={onUpdated}
      />
    )
  );

  expect(request).toHaveBeenCalledWith({ op: 'scan', url });
  expect(document.body.textContent).toContain('有更新');
  expect(document.body.textContent).toContain('本地已改');
  expect(document.body.textContent).toContain('新增');
  expect(document.body.textContent).toContain('已移除 1 张画板');
  const checkedLabels = [
    ...document.querySelectorAll<HTMLInputElement>('input[data-board-id]:checked'),
  ].map((el) => el.getAttribute('aria-label'));
  expect(checkedLabels).toEqual(['远端更新页', '新增页']);

  request.mockResolvedValueOnce({
    ok: true,
    name: 'Demo',
    frames: [
      { ...remoteBoards[1], source: 'u', textCount: 1, sliceCount: 0, layerCount: 1 },
      { ...remoteBoards[3], source: 'n', textCount: 1, sliceCount: 0, layerCount: 1 },
    ],
    assets: [],
  });
  await submit();
  expect(request).toHaveBeenLastCalledWith({ op: 'convert', url, ids: [b2, b4] });
  expect(updateDesign).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  expect(onUpdated).toHaveBeenCalledWith(
    expect.objectContaining({ updatedCount: 1, addedCount: 1 })
  );
});

it('旧稿无 .moonvy.json 时允许粘贴链接一次并按唯一标题关联更新', async () => {
  await act(async () => root.unmount());
  root = createRoot(host);
  request.mockReset();

  const b1 = '11111111-1111-4111-8111-111111111111';
  readUpdateContext.mockResolvedValue({
    vetdPath: '/demo/designs/legacy.vetd',
    manifest: {
      version: 1,
      type: 'vetta-design',
      canvas: { x: 0, y: 0, zoom: 1 },
      frames: [
        {
          id: 'board-01',
          file: 'frames/board-01.tsx',
          x: 0,
          y: 0,
          width: 750,
          height: 1547,
          title: '首页',
          meta: { title: '首页', width: 750, height: 1547, radius: 0 },
          radius: 0,
        },
      ],
    },
    localSourceHashes: new Map([['board-01', 'legacy-hash']]),
    sync: null,
  });

  await act(async () =>
    root.render(
      <MoonvyImportDialog
        updateTarget={{ cwd: '/demo', vetdPath: '/demo/designs/legacy.vetd', name: 'Legacy' }}
        onClose={vi.fn()}
        onUpdated={vi.fn()}
      />
    )
  );
  // 旧稿没有链接时不自动扫描
  expect(request).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('首次对比更新');

  request.mockResolvedValueOnce({
    ok: true,
    name: 'Legacy',
    boards: [{ id: b1, title: '首页', width: 750, height: 1547, x: 0, y: 0, fingerprint: 'fp1' }],
  });
  await input(url);
  await submit();
  expect(request).toHaveBeenCalledWith({ op: 'scan', url });
  expect(document.body.textContent).toContain('待关联更新');
  expect(document.querySelectorAll('input[data-board-id]:checked')).toHaveLength(1);
});

it('全部画板已是最新但布局偏离或存在旧画板时，可不重下直接同步位置并清理', async () => {
  await act(async () => root.unmount());
  root = createRoot(host);
  request.mockReset();

  const b1 = '11111111-1111-4111-8111-111111111111';
  readUpdateContext.mockResolvedValue({
    vetdPath: '/demo/designs/demo.vetd',
    manifest: {
      version: 1,
      type: 'vetta-design',
      canvas: { x: 0, y: 0, zoom: 1 },
      frames: [
        {
          id: 'board-13',
          file: 'frames/board-13.tsx',
          x: 3637,
          y: 19,
          width: 750,
          height: 1547,
          title: '旧选择客户',
          meta: { title: '旧选择客户', width: 750, height: 1547, radius: 0 },
          radius: 0,
        },
        {
          id: 'board-44',
          file: 'frames/board-44.tsx',
          x: 19644,
          y: 0,
          width: 750,
          height: 1547,
          title: '2-2-6选择客户',
          meta: { title: '2-2-6选择客户', width: 750, height: 1547, radius: 0 },
          radius: 0,
        },
      ],
    },
    localSourceHashes: new Map([['board-44', 'h44']]),
    sync: {
      version: 1,
      url,
      folderName: 'Demo',
      converterVersion: MOONVY_CONVERTER_VERSION,
      syncedAt: 1000,
      boards: {
        [b1]: {
          frameId: 'board-44',
          file: 'frames/board-44.tsx',
          title: '2-2-6选择客户',
          width: 750,
          height: 1547,
          fingerprint: 'fp1',
          sourceHash: 'h44',
        },
      },
    },
  });
  const remoteBoards = [
    { id: b1, title: '2-2-6选择客户', width: 750, height: 1547, x: 3599, y: 0, fingerprint: 'fp1' },
  ];
  request.mockResolvedValueOnce({ ok: true, name: 'Demo', boards: remoteBoards });
  updateDesign.mockResolvedValueOnce({
    updatedCount: 0,
    addedCount: 0,
    assetCount: 0,
    updatedFrameIds: [],
    addedFrameIds: [],
    removedCount: 1,
    layoutSynced: true,
  });
  const onUpdated = vi.fn();

  await act(async () =>
    root.render(
      <MoonvyImportDialog
        updateTarget={{ cwd: '/demo', vetdPath: '/demo/designs/demo.vetd', name: 'Demo' }}
        onClose={vi.fn()}
        onUpdated={onUpdated}
      />
    )
  );

  expect(document.querySelectorAll('input[data-board-id]:checked')).toHaveLength(0);
  expect(document.body.textContent).toContain('旧选择客户');
  const removeBox = document.querySelector<HTMLInputElement>(
    'input[aria-label*="同时清理月维中已不存在的 1 张旧画板"]'
  );
  await act(async () => removeBox?.click());
  await submit();

  // 没有重新调用 convert，直接完成布局同步与清理
  expect(request).toHaveBeenCalledTimes(1);
  expect(updateDesign).toHaveBeenCalledWith(
    expect.anything(),
    url,
    { name: 'Demo', frames: [], assets: [] },
    expect.anything(),
    { syncLayout: true, remoteBoards, removeFrameIds: ['board-13'] }
  );
  expect(onUpdated).toHaveBeenCalledOnce();
});
