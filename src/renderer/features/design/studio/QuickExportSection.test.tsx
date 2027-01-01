import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui/toast';
import { createDesignContext } from '../host/context';
import { setPluginCtx } from '../vetta/src/plugin-context';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import { QuickExportSection } from './QuickExportSection';
import { layerSelection } from './selection-controller';

vi.mock('@/stores/settings', () => ({ useSettingsStore: { getState: () => ({}) } }));
vi.mock('../vetta/src/mockup/load-image', () => ({
  loadImage: async () => ({ naturalWidth: 960, naturalHeight: 1500 }),
}));

const meta = { title: '主页', width: 320, height: 500 };
const frame = { ...meta, id: 'home', file: 'frames/home.tsx', x: 900, y: 600, meta };
const title = {
  kind: 'text' as const,
  style: { left: 12, top: 20.5, width: 160, height: 24 },
  name: '标题',
  key: '1.2.1:abcd1234',
  tag: 'h2',
  source: 'frames/home.tsx:3:8',
  instances: 1,
};
const selection = layerSelection(frame.id, [{ ...title, index: 0, line: 0 }], [title])!;
const messages = () =>
  Array.from(document.querySelectorAll('[data-slot="toast-description"]'), (el) => el.textContent);
let dispose: () => void;
afterEach(() => {
  dispose?.();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(box = selection.box) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await navigator.clipboard.writeText('original');
  // Unlike Chromium, happy-dom writes even a pending/rejected ClipboardItem directly.
  const store = navigator.clipboard.write.bind(navigator.clipboard);
  const write = vi.spyOn(navigator.clipboard, 'write').mockImplementation(async ([item]) => {
    const png = await item.getType('image/png');
    await store([new ClipboardItem({ 'image/png': png })]);
  });
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (
    this: HTMLCanvasElement,
    mime
  ) {
    return `data:${mime};base64,${btoa(`${this.width}x${this.height}`)}`;
  });
  setPluginCtx(createDesignContext());
  const session = { waitForEdits: async () => {} } as DesignSession;
  const capture = vi.fn(async () => 'data:image/png;base64,AA==');
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  dispose = () => {
    act(() => root.unmount());
    host.remove();
  };
  const render = (area = box) =>
    act(async () =>
      root.render(
        <StrictMode>
          <QuickExportSection session={session} frame={frame} box={area} capture={capture} />
          <ToastProvider />
        </StrictMode>
      )
    );
  await render();
  const button = host.querySelector<HTMLButtonElement>('[title="复制图片"]')!;
  const copy = () => act(async () => button.click());
  return { copy, button, drawImage, capture, write, render };
}

it('复制同文件组件里的标题，按实测三倍图取样，只写入所选区域的二倍 PNG', async () => {
  const { copy, drawImage } = await mount();
  const fetch = vi.fn().mockRejectedValue(new TypeError('CSP'));
  vi.stubGlobal('fetch', fetch);
  await copy();
  expect(drawImage.mock.calls.map((args) => args.slice(1))).toEqual([
    [36, 61, 480, 73, 0, 0, 320, 48],
  ]);
  const [item] = await navigator.clipboard.read();
  expect(await (await item.getType('image/png')).text()).toBe('320x48');
  expect(fetch).not.toHaveBeenCalled();
  expect(messages()).toEqual(['已复制到剪贴板']);
});

it('剪贴板拒绝写入后重试只留一条失败提示，成功后不残留旧错误', async () => {
  const { copy, write, capture } = await mount();
  const denied = new DOMException('Document is not focused.', 'NotAllowedError');
  write.mockRejectedValueOnce(denied).mockRejectedValueOnce(denied);
  // A denied write need not consume its item's promise, even if capture also fails.
  capture.mockRejectedValueOnce(new Error('Capture failed'));
  await copy();
  expect(messages()).toEqual(['复制图片失败']);
  await copy();
  expect(await navigator.clipboard.readText()).toBe('original');
  expect(messages()).toEqual(['复制图片失败']);
  await copy();
  expect(messages()).toEqual(['已复制到剪贴板']);
});

it('画板外的选区不截图、不以整板回退、不覆盖剪贴板', async () => {
  const { copy, capture, write } = await mount({ ...selection.box, x: frame.width });
  await copy();
  expect(capture).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(await navigator.clipboard.readText()).toBe('original');
  expect(messages()).toEqual(['导出失败，请检查选区后重试。']);
});

it('同步用点击授权请求写入，失焦后才完成的截图仍能交付', async () => {
  const { button, capture, write } = await mount();
  const pending = Promise.withResolvers<string>();
  capture.mockReturnValueOnce(pending.promise);
  const accept = write.getMockImplementation()!;
  let focused = true;
  write.mockImplementation((items) =>
    focused ? accept(items) : Promise.reject(new DOMException('Not focused', 'NotAllowedError'))
  );
  await act(async () => {
    button.click();
    focused = false;
  });
  expect(await navigator.clipboard.readText()).toBe('original');
  expect(messages()).toEqual([]);
  await act(async () => pending.resolve('data:image/png;base64,AA=='));
  expect((await navigator.clipboard.read())[0].types).toEqual(['image/png']);
  expect(write).toHaveBeenCalledOnce();
  expect(messages()).toEqual(['已复制到剪贴板']);
});

it('等待截图时换选区则取消，不写入空数据或发过期提示', async () => {
  const { copy, capture, render } = await mount();
  const pending = Promise.withResolvers<string>();
  capture.mockReturnValueOnce(pending.promise);
  await copy();
  await render({ ...selection.box, x: 100 });
  await act(async () => pending.resolve('data:image/png;base64,AA=='));
  expect(await navigator.clipboard.readText()).toBe('original');
  expect(messages()).toEqual([]);
});

it('裁图编码返回空数据时保留剪贴板，只报告一次失败', async () => {
  const { copy } = await mount();
  vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockReturnValueOnce('data:image/png;base64,');
  await copy();
  expect(await navigator.clipboard.readText()).toBe('original');
  expect(messages()).toEqual(['复制图片失败']);
});
