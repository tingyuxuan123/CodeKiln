import { unzipSync } from 'fflate';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useDesignLocale } from '../host/locale';
import { PsOriginalView } from './PsOriginalView';

const mock = vi.hoisted(() => ({
  open: vi.fn(),
  save: vi.fn(),
  data: vi.fn(),
  page: vi.fn(),
  asset: vi.fn(),
  notify: vi.fn(),
  commitPs: vi.fn(),
}));
vi.mock('../host/ps-original', () => ({
  readPsOriginal: mock.data,
  readPsBoard: mock.page,
  readPsAsset: mock.asset,
}));
vi.mock('../host/ps-import', () => ({
  commitPsHandoff: mock.commitPs,
  listPsTargetProjects: vi.fn(async () => []),
  formatPsConnectionString: (url: string, token: string) => `${url}#${token}`,
  sanitizePsProjectName: (raw: string) => raw.trim() || 'Photoshop Design',
}));
vi.mock('../vetta/src/plugin-context', () => ({
  getPluginCtx: () => ({
    fs: { saveAs: mock.save },
    official: { navigation: { open: mock.open } },
  }),
  notify: mock.notify,
}));
const board = {
  id: 'p1',
  title: '第一页',
  width: 750,
  height: 1547,
  preview: 'boards/p1/preview.png',
  spec: 'boards/p1/spec.json',
};
const board2 = {
  ...board,
  id: 'p2',
  title: '第二页',
  preview: 'boards/p2/preview.png',
  spec: 'boards/p2/spec.json',
};
const rect = { id: '1', name: '标题', x: 40, y: 50, w: 120, h: 30 };
const slice = { ...rect, name: '头像', assetId: 'a', path: 'assets/a.png' };
const dataUrl = 'data:image/png;base64,aGk=';
const page = {
  dataUrl,
  spec: {
    ...board,
    texts: [{ ...rect, text: '运力查询', fontSize: 32, color: '#333333' }],
    boxes: [{ ...rect, fill: '#007bff', radii: [24, 24, 24, 24] }],
    assets: [
      slice,
      { ...slice, y: 150 },
      { ...slice, name: '箭头', assetId: 'b', path: 'assets/b.png' },
    ],
  },
};
let host: HTMLDivElement;
let root: Root;
const back = vi.fn();
const render = () =>
  act(async () => root.render(<PsOriginalView projectId="p" cwd="/original" onBack={back} />));
const click = async (text: string) => {
  const btn = [...host.querySelectorAll('button')].find(
    (n) => n.textContent?.trim() === text || n.getAttribute('aria-label') === text
  );
  expect(btn, `${text} not found: ${host.textContent}`).toBeTruthy();
  await act(async () => btn?.click());
};
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mock.data.mockResolvedValue({
    projectId: 'p',
    name: '货主',
    scale: 2,
    boards: [board, board2],
    assets: ['a', 'b'].map((id) => ({
      id,
      mimeType: 'image/png',
      width: 48,
      height: 48,
      path: `assets/${id}.png`,
    })),
  });
  mock.page.mockImplementation(async (_, id: string) =>
    id === board2.id ? { dataUrl, spec: { ...board2, texts: [], boxes: [], assets: [] } } : page
  );
  mock.asset.mockResolvedValue(dataUrl);
  mock.save.mockResolvedValue(null);
});
afterEach(async () => {
  await act(async () => root.unmount());
  useDesignLocale.setState({ locale: 'zh' });
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('本地化标注、切图及操作，不改动 PS 文字内容', async () => {
  mock.page.mockResolvedValueOnce({
    ...page,
    spec: { ...page.spec, texts: [{ ...page.spec.texts[0], align: 'center' }] },
  });
  await render();
  await click('运力查询');
  expect(host.querySelector('aside')?.textContent).toContain('居中');
  await act(async () => {
    useDesignLocale.setState({ locale: 'en' });
  });
  expect(host.querySelector('aside')?.textContent).toContain('Center');
  expect(host.querySelector('aside')?.textContent).toContain('运力查询');
  expect(host.textContent).toContain('Code this page');
  await click('Slices');
  expect(host.textContent).toContain('2 assets');
  expect(host.textContent).not.toContain('gallery.ps.');
});

it('原稿无需会话即可查看，重复点选按优先级切换并显示逻辑像素和原始像素', async () => {
  await render();
  expect(mock.open).not.toHaveBeenCalled();
  expect(mock.asset).not.toHaveBeenCalled();
  const img = host.querySelector<HTMLImageElement>('img[alt="第一页"]')!;
  expect(img.src).toBe(dataUrl);
  const stage = img.closest('button')!;
  vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 40, 375, 773.5));
  const pick = () =>
    act(async () => {
      stage.dispatchEvent(
        new MouseEvent('click', { bubbles: true, clientX: 55, clientY: 70, detail: 1 })
      );
    });
  await pick();
  expect(host.querySelector('aside')?.textContent).toContain('16 px');
  await click('PS 像素');
  expect(host.querySelector('aside')?.textContent).toContain('32 px');
  await pick();
  expect(mock.asset).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p' }), 'a');
  await click('保存切图');
  expect(mock.save).toHaveBeenCalledWith('头像-a.png', 'aGk=', 'base64', expect.anything());
  expect(mock.notify).not.toHaveBeenCalled();
  await click('返回画廊');
  expect(back).toHaveBeenCalledOnce();
});

it('从容器空白处移到文字时优先选中文字，不轮换到外层背景', async () => {
  mock.page.mockResolvedValueOnce({
    ...page,
    spec: {
      ...page.spec,
      boxes: [
        { ...rect, name: '卡片', w: 250, h: 140 },
        { ...rect, name: '背景', w: 600, h: 1000 },
      ],
    },
  });
  await render();
  const stage = host.querySelector('img')!.closest('button')!;
  vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 750, 1547));
  const at = async (x: number) =>
    act(async () => {
      stage.dispatchEvent(
        new MouseEvent('click', { bubbles: true, clientX: x, clientY: 60, detail: 1 })
      );
    });
  await at(200);
  expect(host.querySelector('aside h3')?.textContent).toBe('卡片');
  await at(70);
  expect(host.querySelector('aside h3')?.textContent).toBe('标题');
});

it('切图标题和 ID 拼接同名时，ZIP 不丢失文件', async () => {
  mock.page.mockResolvedValueOnce({
    ...page,
    spec: {
      ...page.spec,
      assets: [
        { ...slice, name: 'a-b', assetId: 'c' },
        { ...slice, name: 'a', assetId: 'b-c' },
      ],
    },
  });
  await render();
  await click('切图');
  await click('下载全部');
  const files = unzipSync(new Uint8Array(Buffer.from(mock.save.mock.calls[0][1], 'base64')));
  expect(Object.keys(files)).toHaveLength(2);
});

it('切图页只包含当前画板的独立素材，原始字节打包，取消不报成功', async () => {
  await render();
  await click('切图');
  await click('下载全部');
  expect(mock.save).toHaveBeenCalledOnce();
  const [name, bytes] = mock.save.mock.calls[0];
  expect(name).toMatch(/\.zip$/);
  const files = unzipSync(new Uint8Array(Buffer.from(bytes, 'base64')));
  expect(Object.keys(files)).toEqual(['01-头像-a.png', '02-箭头-b.png']);
  expect([...files['01-头像-a.png']]).toEqual([104, 105]);
  expect(mock.notify).not.toHaveBeenCalled();
});

it('换页后迟到的响应不抢焦点，开发与转稿各自只预填当前画板', async () => {
  const old = Promise.withResolvers<typeof page>();
  mock.page.mockReturnValueOnce(old.promise);
  await render();
  await click('第二页');
  await act(async () => old.resolve(page));
  expect(host.querySelector('img')?.alt).toBe('第二页');
  await click('根据原稿开发');
  await click('转为可编辑稿');
  expect(mock.open).toHaveBeenCalledTimes(2);
  for (const [input] of mock.open.mock.calls) {
    expect(input).toMatchObject({ target: 'new-session', psProjectId: 'p', cwd: '/original' });
    expect(input.draft).toContain('boards/p2/spec.json');
    expect(input.draft).not.toContain('boards/p1');
  }
  expect(mock.open.mock.calls[0][0].draft).not.toContain('@skill:');
  expect(mock.open.mock.calls[1][0].draft).toContain('@skill:vetta-ui-design');
});

it('单页损坏可以切换其它画板，不提供错误页的草稿操作', async () => {
  mock.page.mockRejectedValueOnce(new Error('bad'));
  await render();
  expect(host.querySelector('[role=alert]')).toBeTruthy();
  await click('根据原稿开发');
  expect(mock.open).not.toHaveBeenCalled();
  await click('第二页');
  expect(host.querySelector('img')?.alt).toBe('第二页');
});

it('原稿和页面读取失败均可重试，失败期间不会循环读取', async () => {
  mock.data.mockResolvedValueOnce(null);
  mock.page.mockRejectedValueOnce(new Error('missing'));
  await render();
  expect(mock.data).toHaveBeenCalledOnce();
  expect(mock.page).not.toHaveBeenCalled();
  await click('重新读取');
  expect(mock.page).toHaveBeenCalledOnce();
  await click('重新读取');
  expect(host.querySelector('img')?.alt).toBe('第一页');
});

it('选中图层并悬停另一图层时在画布绘制红线间距标尺，并为 rgba 颜色展示色块', async () => {
  mock.page.mockResolvedValueOnce({
    ...page,
    spec: {
      ...page.spec,
      texts: [
        {
          ...rect,
          id: 't1',
          name: '顶部标题',
          text: '运力查询',
          x: 40,
          y: 40,
          w: 120,
          h: 30,
          color: 'rgba(51,51,51,0.8)',
        },
      ],
      boxes: [
        {
          ...rect,
          id: 'b1',
          name: '底部按钮',
          x: 40,
          y: 120,
          w: 120,
          h: 40,
          fill: 'rgba(0,123,255,0.9)',
        },
      ],
      assets: [],
    },
  });
  await render();
  await click('运力查询');
  const swatch = host.querySelector<HTMLSpanElement>('aside dd span[style]');
  expect(swatch?.style.backgroundColor).toContain('rgba(51, 51, 51, 0.8)');

  const btnRow = [...host.querySelectorAll('nav button')].find(
    (b) => b.textContent?.trim() === '底部按钮'
  );
  expect(btnRow).toBeTruthy();
  await act(async () => {
    btnRow?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  });
  const guides = host.querySelector('[data-slot="ps-guides"]');
  expect(guides).toBeTruthy();
  expect(guides?.textContent).toContain('25');
});

it('支持在 PS 原稿视图顶栏一键打开更新弹窗并在提交后原位重载当前画板', async () => {
  let incoming: ((event: { package: unknown }) => void) | null = null;
  const psApi = vi.fn(async (req: { op: string }) =>
    req.op === 'start'
      ? {
          ok: true,
          status: {
            running: true,
            port: 49333,
            token: 'ck-upd',
            allowLan: false,
            urls: ['http://127.0.0.1:49333'],
          },
        }
      : { ok: true }
  );
  vi.stubGlobal('electronAPI', {
    design: {
      ps: psApi,
      onPsIncoming: (cb: (event: { package: unknown }) => void) => {
        incoming = cb;
        return () => {
          if (incoming === cb) incoming = null;
        };
      },
    },
  });
  mock.commitPs.mockResolvedValueOnce({
    projectId: 'p',
    cwd: '/original',
    resourcesDir: 'design-resources/ps-handoff',
    draft: '',
    boardCount: 2,
    assetCount: 2,
    updated: true,
    replacedBoardCount: 1,
    addedBoardCount: 0,
  });

  await render();
  await click('第二页');
  expect(host.querySelector('img')?.alt).toBe('第二页');
  await click('更新原稿');
  expect(document.body.textContent).toContain('更新 PS 原稿');

  await act(async () => {
    incoming?.({
      package: {
        packageId: 'pkg-upd',
        name: '货主',
        exportedAt: '2026-12-26T12:00:00.000Z',
        scale: 2,
        source: 'push',
        assetCount: 1,
        boards: [
          {
            id: 'p2',
            title: '第二页',
            width: 750,
            height: 1547,
            x: 0,
            y: 0,
            textCount: 1,
            boxCount: 1,
            assetCount: 0,
          },
        ],
      },
    });
  });

  const form = document.querySelector('form');
  expect(form).toBeTruthy();
  await act(async () => {
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

  expect(mock.commitPs).toHaveBeenCalledWith(
    expect.objectContaining({
      packageId: 'pkg-upd',
      targetProjectId: 'p',
      boardIds: ['p2'],
    })
  );
  expect(mock.data).toHaveBeenCalledTimes(2);
  expect(host.querySelector('img')?.alt).toBe('第二页');
});
