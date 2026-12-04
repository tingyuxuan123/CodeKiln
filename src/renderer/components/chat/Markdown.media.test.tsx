import { parseHTML } from 'linkedom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Markdown, MarkdownLinkContext } from './Markdown';

const harness = vi.hoisted(() => ({
  readImage: vi.fn(),
}));

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/sidePanelDock', () => ({
  openSidePanelFile: vi.fn(),
  openSidePanelFileCitation: vi.fn(),
  openSidePanelBrowserUrl: vi.fn(),
}));
vi.mock('@/components/ui/toast', () => ({ addToast: vi.fn() }));
vi.mock('./CodeBlock', () => ({ CodeBlock: () => null }));
vi.mock('./MermaidRenderer', () => ({ MermaidRenderer: () => null }));
vi.mock('./ZoomableImage', () => ({
  ZoomableImage: ({ src }: { src: string }) => <img src={src} data-zoomable="" alt="" />,
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      contextMenuOpen: [],
      projects: [],
      openLinksInBuiltinBrowser: false,
      disabledBuiltinTools: [],
    }),
}));
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ conversations: {} }),
}));

const context = { conversationId: 'child', projectId: 'project', cwd: '/workspace' };
let container: HTMLElement;
let root: Root;

async function render(text: string, authorized = true, streaming = false) {
  await act(async () => {
    root.render(
      <MarkdownLinkContext.Provider value={authorized ? context : null}>
        <Markdown text={text} streaming={streaming} />
      </MarkdownLinkContext.Provider>
    );
  });
  // 冲掉 readImage 的异步落定
  await act(async () => {});
}

beforeEach(() => {
  const dom = parseHTML('<html><body><div id="root"></div></body></html>');
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('navigator', { userAgent: 'test', clipboard: { writeText: vi.fn() } });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.assign(dom.window, {
    electronAPI: { env: { platform: 'darwin' }, workspaceFiles: { readImage: harness.readImage } },
  });
  container = dom.document.getElementById('root') as unknown as HTMLElement;
  root = createRoot(container);
  vi.clearAllMocks();
  harness.readImage.mockResolvedValue({ ok: true, dataUrl: 'data:image/png;base64,AAA' });
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('正文本地图片自动内联', () => {
  it('行内代码提到的工作区图片展示在块下方', async () => {
    await render('看 `assets/a.png` 这张图');
    const img = container.querySelector('img[data-zoomable]');
    expect(img?.getAttribute('src')).toBe('data:image/png;base64,AAA');
    expect(harness.readImage).toHaveBeenCalledWith({
      conversationId: 'child',
      projectId: 'project',
      rel: 'assets/a.png',
    });
  });

  it('同一路径在多个块提到时只展示一次', async () => {
    await render('看 `assets/a.png`\n\n再看 `assets/a.png`');
    expect(container.querySelectorAll('img[data-zoomable]')).toHaveLength(1);
  });

  it('Markdown 图片语法就地展示，同路径的块下挂载被压制', async () => {
    await render('![图](assets/a.png)\n\n文件在 `assets/a.png`');
    expect(container.querySelectorAll('img[data-zoomable]')).toHaveLength(1);
  });

  it('绝对、相对和 file URI 写法按同一工作区标识去重', async () => {
    await render(
      '![图](assets/a.png)\n\n文件在 `/workspace/assets/a.png`\n\n也在 `file:///workspace/assets/a.png`'
    );
    expect(container.querySelectorAll('img[data-zoomable]')).toHaveLength(1);
    expect(harness.readImage).toHaveBeenCalledTimes(1);
    expect(harness.readImage).toHaveBeenCalledWith({
      conversationId: 'child',
      projectId: 'project',
      rel: 'assets/a.png',
    });
  });

  it('同一块内规范化后相同的路径只展示一次', async () => {
    await render('看 `assets/a.png` 与 `/workspace/assets/./a.png`');
    expect(container.querySelectorAll('img[data-zoomable]')).toHaveLength(1);
    expect(harness.readImage).toHaveBeenCalledTimes(1);
  });

  it('行内 file URI 解码后按工作区相对路径读取', async () => {
    await render('看 `file:///workspace/assets/my%20shot.png`');
    expect(harness.readImage).toHaveBeenCalledWith({
      conversationId: 'child',
      projectId: 'project',
      rel: 'assets/my shot.png',
    });
  });

  it('Markdown 图片中的 URL 编码只解码一次，允许规范化路径包含空格', async () => {
    await render('![图](assets/my%20shot.png)\n\n![字面百分号](assets/a%2520b.png)');
    expect(harness.readImage.mock.calls.map(([request]) => request.rel)).toEqual([
      'assets/my shot.png',
      'assets/a%20b.png',
    ]);
    expect(container.querySelectorAll('img[data-zoomable]')).toHaveLength(2);
  });

  it('流式完成时保留图片节点，不重新读取相同图片', async () => {
    await render('看 `assets/a.png`', true, true);
    const image = container.querySelector('img[data-zoomable]');
    expect(image).not.toBeNull();
    harness.readImage.mockClear();
    await render('看 `assets/a.png`', true, false);
    expect(container.querySelector('img[data-zoomable]')).toBe(image);
    expect(harness.readImage).not.toHaveBeenCalled();
  });

  it('读取失败（越界/不存在）静默不展示', async () => {
    harness.readImage.mockResolvedValue({ ok: false, error: 'invalid-path' });
    await render('看 `../outside/a.png`');
    expect(container.querySelector('img[data-zoomable]')).toBeNull();
    expect(container.textContent).toContain('看 ');
  });

  it('无工作区授权上下文时不读取也不展示', async () => {
    await render('看 `assets/a.png`', false);
    expect(container.querySelector('img[data-zoomable]')).toBeNull();
    expect(harness.readImage).not.toHaveBeenCalled();
  });

  it('越界的 file URI 在读取前被拒绝', async () => {
    await render('看 `file:///outside/secret.png`');
    expect(harness.readImage).not.toHaveBeenCalled();
    expect(container.querySelector('img')).toBeNull();
  });

  it('远程图片渲染为链接而非 img', async () => {
    await render('![图](https://example.com/a.png)');
    expect(container.querySelector('img[data-zoomable]')).toBeNull();
    expect(container.querySelector('a[href="https://example.com/a.png"]')).not.toBeNull();
  });

  it('手机宿主继续内联显示远程 Markdown 图片，不调用桌面文件接口', async () => {
    Object.assign(window.electronAPI.env, { platform: undefined });
    await render('![远程图](https://example.com/a.png)', false);
    const image = container.querySelector('img');
    expect(image?.getAttribute('src')).toBe('https://example.com/a.png');
    expect(image?.getAttribute('alt')).toBe('远程图');
    expect(harness.readImage).not.toHaveBeenCalled();
  });
});
