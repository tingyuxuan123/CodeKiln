import { beforeEach, expect, it, vi } from 'vitest';

const guest = vi.hoisted(() => ({ fetch: vi.fn(), resolveHost: vi.fn() }));
const page = vi.hoisted(() => ({ getURL: vi.fn(), executeJavaScript: vi.fn() }));
vi.mock('../browserHost', () => ({ browserHost: { getSession: () => guest } }));
vi.mock('../extensionPlugins/download', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../extensionPlugins/download')>()),
  safePluginFetch: async () => {
    throw Error('unexpected network path');
  },
}));
vi.mock('electron', () => ({
  WebContentsView: class {
    setBounds() {}
    webContents = {
      ...page,
      setWindowOpenHandler() {},
      on() {},
      close() {},
      isDestroyed: () => false,
      loadURL: async () => {},
    };
  },
}));

import { requestMoonvy } from './moonvyReader';

const id = '11111111-2222-3333-4444-012345678901';
const url = `https://moonvy.com/project/${id}/${id}`;
const image = 'https://fs.moonvy.com/board.png';
const convert = () =>
  requestMoonvy({ op: 'convert', ids: [id], url }, new AbortController().signal);
beforeEach(() => {
  vi.resetAllMocks();
  page.getURL.mockReturnValue(url);
  page.executeJavaScript.mockResolvedValue({
    name: 'Demo',
    boards: [{ id, image, width: 750, height: 1547, title: 'Page One' }],
  });
  guest.resolveHost.mockResolvedValue({ endpoints: [{ address: '8.8.8.8' }] });
  guest.fetch.mockResolvedValue(new Response(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])));
});
it('用已配置的 Chromium 网络读取月维固定文件域，不发凭据、不跟随重定向', async () => {
  expect(await convert()).toMatchObject({
    ok: true,
    frames: [{ id }],
    assets: [{ name: 'moonvy-1.png' }],
  });
  expect(guest.resolveHost).toHaveBeenCalledWith('fs.moonvy.com');
  expect(guest.fetch).toHaveBeenCalledWith(
    image,
    expect.objectContaining({
      credentials: 'omit',
      redirect: 'manual',
      bypassCustomProtocolHandlers: true,
    })
  );
});
it('月维文件域混入非公网地址则不发请求', async () => {
  guest.resolveHost.mockResolvedValue({
    endpoints: [{ address: '8.8.8.8' }, { address: '127.0.0.1' }],
  });
  expect(await convert()).toMatchObject({ ok: false, code: 'HOST_NOT_ALLOWED' });
  expect(guest.fetch).not.toHaveBeenCalled();
});
it('失败只回传选中画板的 ID 供定位，不返回素材地址', async () => {
  guest.fetch.mockResolvedValue(new Response(null, { status: 404 }));
  const result = await convert();
  expect(result).toMatchObject({ ok: false, code: 'FAILED', boardId: id });
  expect(JSON.stringify(result)).not.toContain('moonvy.com');
  expect(guest.fetch).toHaveBeenCalledOnce();
});

it('扫描和转换返回不透出素材地址的画板指纹，原图或上传时间变化时指纹随之变化', async () => {
  const scan = () => requestMoonvy({ op: 'scan', url }, new AbortController().signal);
  page.executeJavaScript.mockResolvedValueOnce({
    name: 'Demo',
    boards: [
      { id, image, width: 750, height: 1547, title: 'Page One', updatedAt: '2026-12-22T08:00:00Z' },
    ],
  });
  const first = await scan();
  expect(first).toMatchObject({ ok: true });
  expect(JSON.stringify(first)).not.toContain('fs.moonvy.com');
  const fp1 = first.ok && 'boards' in first ? first.boards[0].fingerprint : undefined;
  expect(fp1).toMatch(/^[a-f0-9]{16}$/);

  page.executeJavaScript.mockResolvedValueOnce({
    name: 'Demo',
    boards: [
      {
        id,
        image: 'https://fs.moonvy.com/board-v2.png',
        width: 750,
        height: 1547,
        title: 'Page One',
        updatedAt: '2026-12-26T09:00:00Z',
      },
    ],
  });
  const second = await scan();
  const fp2 = second.ok && 'boards' in second ? second.boards[0].fingerprint : undefined;
  expect(fp2).toMatch(/^[a-f0-9]{16}$/);
  expect(fp2).not.toBe(fp1);
});
