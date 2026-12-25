import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MoonvyImportDialog } from './MoonvyImportDialog';

const save = vi.hoisted(() =>
  vi.fn(async () => ({ cwd: '/demo', vetdPath: '/demo/designs/demo.vetd' }))
);
vi.mock('../host/moonvy-import', () => ({ saveMoonvyDesign: save }));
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
  expect(save).toHaveBeenCalledOnce();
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
