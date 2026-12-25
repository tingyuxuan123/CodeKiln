import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { downloadMoonvyBoards, moonvyPageScript, readMoonvyProject } from './moonvy';

const project = '01234567-89ab-cdef-abcd-012345678901';
const folder = 'aaaaaaaa-bbbb-cccc-dddd-123456789abc';
const id = '11111111-2222-3333-4444-012345678901';
const url = `https://moonvy.com/project/${project}/${folder}`;
const image = 'https://fs.moonvy.com/original.png';
const genome = 'https://fs.moonvy.com/design.json';
const slice = 'https://fs.moonvy.com/icon.png';
const board = { id, title: 'Demo', width: 750, height: 1547, x: -25, y: 500, image, genome };
const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
const signal = new AbortController().signal;

it('全选 39 张时月维原图遇到 525、切图遇到 503，只重试失败项，不丢画板、切图或重复计数', async () => {
  const items = Array.from({ length: 39 }, (_, i) => ({
    ...board,
    id: String(i),
    image: `https://fs.moonvy.com/board${i}.png`,
  }));
  const calls = new Map<string, number>();
  const local = await downloadMoonvyBoards(items, signal, async (src) => {
    const n = (calls.get(src) ?? 0) + 1;
    calls.set(src, n);
    if (src === genome)
      return Response.json({
        pages: [{ slices: { base: { id: 'a' } } }],
        images: { a: { url: slice } },
      });
    if (src === items[9].image && n <= 2)
      return new Response('temporarily unavailable', { status: 525 });
    if (src === slice && n === 1) return new Response(null, { status: 503 });
    return new Response(png);
  });
  expect(local.boards.map((b) => b.id)).toEqual(items.map((b) => b.id));
  expect(local.assets).toHaveLength(40);
  expect(local.boards.every((b) => b.slices.get('a') === local.assets[39].name)).toBe(true);
  expect(calls.get(items[9].image)).toBe(3);
  expect(calls.get(slice)).toBe(2);
  expect(calls.get(genome)).toBe(1);
  expect([...calls.values()].reduce((a, b) => a + b)).toBe(44);
});

it('标注已收到响应头但读流断开时重新请求完整内容，取消则不再重试', async () => {
  let n = 0;
  const local = await downloadMoonvyBoards([board], signal, async (src) => {
    if (src === image) return new Response(png);
    if (++n === 1)
      return new Response(
        new ReadableStream({
          start(c) {
            c.error(new TypeError('terminated'));
          },
        })
      );
    return Response.json({ pages: [{ isFrame: true }] });
  });
  expect(local.boards[0].genome).toEqual({ pages: [{ isFrame: true }] });
  expect(n).toBe(2);
  const controller = new AbortController();
  const fetcher = vi.fn(async () => {
    controller.abort();
    return new Response(null, { status: 525 });
  });
  await expect(downloadMoonvyBoards([board], controller.signal, fetcher)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(fetcher).toHaveBeenCalledOnce();
});

it('重试耗尽时指出失败的画板，不把网关错误页当原图', async () => {
  const fetcher = vi.fn(async () => new Response(null, { status: 525 }));
  await expect(
    downloadMoonvyBoards([{ ...board, genome: null }], signal, fetcher)
  ).rejects.toMatchObject({ code: 'FAILED', boardId: id });
  expect(fetcher.mock.calls.length).toBeGreaterThan(1);
  expect(fetcher.mock.calls.length).toBeLessThanOrEqual(4);
});

it('某张原图拒绝访问时，中止并发请求且不再调度其余画板', async () => {
  const items = Array.from({ length: 20 }, (_, i) => ({
    ...board,
    genome: null,
    image: `https://fs.moonvy.com/b${i}.png`,
  }));
  const pending: AbortSignal[] = [];
  const fetcher = vi.fn(async (src: string, init: RequestInit) => {
    if (src === items[0].image) return new Response(null, { status: 403 });
    const current = init.signal!;
    pending.push(current);
    return new Promise<Response>((_, reject) =>
      current.addEventListener('abort', () => reject(current.reason), { once: true })
    );
  });
  await expect(downloadMoonvyBoards(items, signal, fetcher)).rejects.toMatchObject({
    code: 'PERMISSION_DENIED',
  });
  expect(pending.length).toBeGreaterThan(0);
  expect(pending.every((s) => s.aborted)).toBe(true);
  expect(fetcher.mock.calls.length).toBeLessThanOrEqual(6);
});

it('批量下载有界并发，保留顺序；标注连接临时失败一次不降级成整图', async () => {
  let active = 0;
  let peak = 0;
  let attempts = 0;
  const items = Array.from({ length: 10 }, (_, i) => ({
    ...board,
    id: String(i),
    image: `https://fs.moonvy.com/board${i}.png`,
  }));
  const result = await downloadMoonvyBoards(items, signal, async (src) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    active--;
    if (src !== genome) return new Response(png);
    if (++attempts === 1) throw new TypeError('fetch failed');
    return Response.json({ pages: [{ isFrame: true }] });
  });
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(6);
  expect(result.boards.map((b) => b.id)).toEqual(items.map((b) => b.id));
  expect(result.boards.every((b) => b.genome)).toBe(true);
  expect(attempts).toBe(2);
});

it('读取已授权目录：去重、保留设计尺寸和画板坐标，只为勾选项请求详情', async () => {
  const data = {
    id,
    projectId: project,
    parentId: folder,
    name: 'Demo',
    type: 'design',
    meta: { designInfo: { w: 750, h: 1547, ratio: 2 } },
    preview: { large: image },
    x: -25,
    y: 500,
  };
  const ins = {
    data,
    fetchFull: vi.fn(async () => Object.assign(data, { files: { genome: { url: genome } } })),
  };
  const other = { data: { ...data, parentId: project, id: folder }, fetchFull: vi.fn() };
  const layers = [{ ins }, { ins }, { ins: other }];
  const document = {
    title: 'Demo - Project | Moonvy',
    querySelector: () => ({
      __vue__: { $props: { loveStage: { loaded: true, allLayers: { layers } } } },
    }),
  };
  const run = (ids: string[]) =>
    runInNewContext(moonvyPageScript(url, ids), { document, location: new URL(url), URL });
  const scan = readMoonvyProject(await run([]), []);
  expect(scan.boards).toHaveLength(1);
  expect(ins.fetchFull).not.toHaveBeenCalled();
  expect(readMoonvyProject(await run([id]), [id]).boards).toEqual([board]);
  expect(other.fetchFull).not.toHaveBeenCalled();
  expect(ins.fetchFull).toHaveBeenCalledOnce();
  expect(() => readMoonvyProject(scan, [project])).toThrow();
  Reflect.deleteProperty(data, 'files');
  ins.fetchFull.mockRejectedValueOnce(new Error('Permission denied'));
  await expect(run([id])).rejects.toThrow();
});

it('画布只挂载可见缩略图时，离屏画板也在扫描结果内；加载中不返回半份清单', async () => {
  const make = (id: string) => ({
    ins: {
      data: {
        id,
        name: 'Demo',
        type: 'design',
        projectId: project,
        parentId: folder,
        preview: { w: 750, h: 1547, large: image },
      },
    },
  });
  const layers = [make(id), make(project)];
  const stage = { loaded: false, allLayers: { layers } };
  let mounted = false;
  const document = {
    title: 'Project',
    querySelector: () => (mounted ? { __vue__: { $props: { loveStage: stage } } } : null),
    querySelectorAll: () => [{ __vue__: { $props: { data: layers[0] } } }],
  };
  const run = () =>
    runInNewContext(moonvyPageScript(url, []), { document, location: new URL(url), URL });
  expect(await run()).toBeNull();
  mounted = true;
  expect(await run()).toBeNull();
  stage.loaded = true;
  expect(readMoonvyProject(await run(), []).boards.map((b) => b.id)).toEqual([id, project]);
});

it.each([401, 403])('标注返回 %s 不使用预览图继续导入', async (status) => {
  const fetcher = vi.fn(async (src: string) =>
    src === genome ? new Response(null, { status }) : new Response(png)
  );
  await expect(downloadMoonvyBoards([board], signal, fetcher)).rejects.toMatchObject({
    code: 'PERMISSION_DENIED',
  });
  expect(fetcher).toHaveBeenCalledOnce();
});

it('不接收超过画布导入面积的画板', () => {
  expect(() =>
    readMoonvyProject({ boards: [{ ...board, width: 16384, height: 16384 }] }, [id])
  ).toThrow();
});

it('仅下载原图与使用的基础倍率切图；跨画板复用，忽略任意外部 URL', async () => {
  const data = {
    pages: [
      {
        children: [
          { slices: { base: { id: 'a' } } },
          { slices: { base: { id: 'a' } } },
          { slices: { base: { id: 'b' } } },
        ],
      },
    ],
    images: {
      a: { url: slice },
      b: { url: 'https://fs.moonvy.com.evil.test/b.png' },
      c: { url: 'https://fs.moonvy.com/unused.png' },
    },
  };
  const fetcher = vi.fn(async (src: string) =>
    src === genome ? Response.json(data) : new Response(png)
  );
  const result = await downloadMoonvyBoards([board, { ...board, id: project }], signal, fetcher);
  expect(result.assets).toHaveLength(2);
  expect(result.boards[0].slices.get('a')).toBe(result.boards[1].slices.get('a'));
  expect(result.boards[0].slices.has('b')).toBe(false);
  expect(fetcher.mock.calls.map(([src]) => src).sort()).toEqual([genome, image, slice].sort());
});

it('缺失标注仍保留本地原图；非位图、超限数据、重定向不得作为原图', async () => {
  const fallback = await downloadMoonvyBoards(
    [{ ...board, genome: null }],
    signal,
    async () => new Response(png)
  );
  await expect(
    downloadMoonvyBoards([board], signal, async (src) =>
      src === genome ? new Response('bad') : new Response(png)
    )
  ).rejects.toThrow();
  expect(fallback.boards[0].genome).toBeNull();
  expect(fallback.assets[0].data).toBe(Buffer.from(png).toString('base64'));
  for (const response of [
    new Response('<svg/>'),
    new Response(png, { headers: { 'content-length': '999999999' } }),
    Response.redirect('https://example.com'),
  ]) {
    await expect(
      downloadMoonvyBoards([{ ...board, genome: null }], signal, async () => response)
    ).rejects.toThrow();
  }
  const fetcher = vi.fn(async () => new Response(png));
  for (const image of [
    'file:///etc/hosts',
    'https://fs.moonvy.com@other.test/a.png',
    'https://fs.moonvy.com/path/a.png',
    'https://127.0.0.1/a.png',
  ]) {
    await expect(
      downloadMoonvyBoards([{ ...board, image, genome: null }], signal, fetcher)
    ).rejects.toThrow();
  }
  expect(fetcher).not.toHaveBeenCalled();
});
