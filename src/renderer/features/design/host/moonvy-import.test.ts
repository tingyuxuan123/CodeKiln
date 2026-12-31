import { diffMoonvyBoards, MOONVY_SYNC_FILE, sha256Hex } from '@shared/design/moonvySync';
import type { DesignFsRequest, MoonvyConversion } from '@shared/types/design';
import { afterEach, expect, it, vi } from 'vitest';
import {
  isMoonvyDesignBundle,
  readMoonvyUpdateContext,
  saveMoonvyDesign,
  updateMoonvyDesign,
} from './moonvy-import';
import { designPaths } from './paths';

const create = vi.hoisted(() =>
  vi.fn(async () => ({ path: '/workspace', ref: { kind: 'project', projectId: 'new' } }))
);
const pruneRasters = vi.hoisted(() => vi.fn(async () => {}));
const deleteCover = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('./projects', () => ({ createGalleryRoot: create }));
vi.mock('../vetta/src/canvas/raster-cache', () => ({ pruneRasters, deleteCover }));
const projectId = '5d251e89-7114-430b-a72e-f6be216e4a0a';
const folderId = '32240f5d-4720-4f28-bf30-0ab515e0e487';
const moonvyUrl = `https://moonvy.com/project/${projectId}/${folderId}`;
const boardA = '11111111-1111-4111-8111-111111111111';
const boardB = '22222222-2222-4222-8222-222222222222';
const boardC = '33333333-3333-4333-8333-333333333333';
const first = {
  id: 'a',
  title: '相同',
  width: 750,
  height: 1547,
  x: -50,
  y: 480,
  source: 'first',
  textCount: 1,
  sliceCount: 0,
  layerCount: 1,
};
const conversion: MoonvyConversion = {
  name: 'Demo',
  frames: [first, { ...first, id: 'b', source: 'second', x: 930, y: 540 }],
  assets: [{ name: 'moonvy-1.png', data: 'AQID' }],
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('新项目使用绑定的项目 ID 独占建包，最后写清单；重名标题对应独立画框，保留相对坐标', async () => {
  const writes: Extract<DesignFsRequest, { op: 'writeFile' }>[] = [];
  vi.stubGlobal('electronAPI', {
    design: {
      fs: async (req: DesignFsRequest) => {
        if (req.op === 'writeFile') writes.push(req);
        return { ok: true };
      },
    },
  });
  const result = await saveMoonvyDesign(conversion);
  expect(result).toEqual({ cwd: '/workspace', vetdPath: '/workspace/designs/Demo.vetd' });
  expect(
    writes.every((w) => w.createOnly && w.root.kind === 'project' && w.root.projectId === 'new')
  ).toBe(true);
  expect(writes.find((w) => w.rel.endsWith('assets/moonvy-1.png'))).toMatchObject({
    content: 'AQID',
    encoding: 'base64',
  });
  const last = writes.at(-1);
  expect(last?.rel).toBe('designs/Demo.vetd/design.json');
  const manifest = JSON.parse(last?.content ?? '');
  expect(manifest.frames).toHaveLength(2);
  expect(manifest.frames[1].x - manifest.frames[0].x).toBe(980);
  expect(manifest.frames[1].y - manifest.frames[0].y).toBe(60);
  const { canvas } = manifest;
  expect(canvas.zoom).toBeLessThan(1);
  expect(canvas.y).toBeGreaterThanOrEqual(70);
  expect(canvas.y + canvas.zoom * first.height).toBeLessThanOrEqual(720);
  expect(manifest.frames[0].width).toBe(first.width);
  expect(
    manifest.frames.map(
      (f: { file: string }) => writes.find((w) => w.rel.endsWith(f.file))?.content
    )
  ).toEqual(['first', 'second']);
  expect(manifest.statusBar).toBe('none');
});

it('失败时不发布清单，且不会在旧项目内重试或删除内容', async () => {
  const fs = vi.fn(async (req: DesignFsRequest) => ({ ok: false, error: `blocked: ${req.op}` }));
  vi.stubGlobal('electronAPI', { design: { fs } });
  await expect(saveMoonvyDesign(conversion)).rejects.toThrow();
  expect(fs).toHaveBeenCalledOnce();
  expect(fs.mock.calls[0][0]).toMatchObject({ op: 'writeFile', createOnly: true });
});

it('带月维链接导入时在发布 design.json 前独占写入 .moonvy.json 记录来源与画板映射', async () => {
  const writes: Extract<DesignFsRequest, { op: 'writeFile' }>[] = [];
  vi.stubGlobal('electronAPI', {
    design: {
      fs: async (req: DesignFsRequest) => {
        if (req.op === 'writeFile') writes.push(req);
        return { ok: true };
      },
    },
  });
  const tracked: MoonvyConversion = {
    name: 'Demo',
    frames: [
      { ...first, id: boardA, title: '首页', fingerprint: 'abcdef0123456789' },
      { ...first, id: boardB, title: '详情', source: 'second', x: 930, y: 540 },
    ],
    assets: [{ name: 'moonvy-1.png', data: 'AQID' }],
  };
  await saveMoonvyDesign(tracked, `${moonvyUrl}/?tab=1`);
  const syncIndex = writes.findIndex((w) => w.rel === `designs/Demo.vetd/${MOONVY_SYNC_FILE}`);
  const manifestIndex = writes.findIndex((w) => w.rel === 'designs/Demo.vetd/design.json');
  expect(syncIndex).toBeGreaterThan(-1);
  expect(syncIndex).toBeLessThan(manifestIndex);
  const sync = JSON.parse(writes[syncIndex].content);
  expect(sync).toMatchObject({
    version: 1,
    url: moonvyUrl,
    folderName: 'Demo',
    boards: {
      [boardA]: {
        frameId: 'board-01',
        file: 'frames/board-01.tsx',
        title: '首页',
        width: 750,
        height: 1547,
        fingerprint: 'abcdef0123456789',
        sourceHash: await sha256Hex('first'),
      },
      [boardB]: {
        frameId: 'board-02',
        file: 'frames/board-02.tsx',
        title: '详情',
        width: 750,
        height: 1547,
        sourceHash: await sha256Hex('second'),
      },
    },
  });
  expect(sync.converterVersion).toBeGreaterThanOrEqual(2);
});

it('识别新旧月维设计包，非月维包返回 false', async () => {
  designPaths.remember({ path: '/ws-detect', ref: { kind: 'project', projectId: 'p-detect' } });
  const files = new Map<string, string>([
    ['designs/synced.vetd/.moonvy.json', '{}'],
    ['designs/legacy.vetd/package.json', JSON.stringify({ name: 'moonvy-design' })],
    ['designs/normal.vetd/package.json', JSON.stringify({ name: 'vetta-design' })],
  ]);
  vi.stubGlobal('electronAPI', {
    design: {
      fs: async (req: DesignFsRequest) => {
        if (req.op === 'stat') {
          return {
            ok: true,
            stat: files.has(req.rel) ? { size: 10, modifiedAt: 1, createdAt: 1 } : null,
          };
        }
        if (req.op === 'readFile') {
          const content = files.get(req.rel);
          return content !== undefined
            ? { ok: true, content, encoding: 'utf8' }
            : { ok: false, code: 'NOT_FOUND', error: 'missing' };
        }
        return { ok: false, code: 'FAILED', error: 'unexpected' };
      },
    },
  });
  expect(await isMoonvyDesignBundle('/ws-detect/designs/synced.vetd')).toBe(true);
  expect(await isMoonvyDesignBundle('/ws-detect/designs/legacy.vetd')).toBe(true);
  expect(await isMoonvyDesignBundle('/ws-detect/designs/normal.vetd')).toBe(false);
  expect(await isMoonvyDesignBundle('/ws-detect/designs/legacy.vetd', true)).toBe(false);
  expect(await isMoonvyDesignBundle('/ws-detect/designs/synced.vetd', true)).toBe(false);
  const id = '12345678-0123-4567-abcd-012345678901';
  files.set(
    'designs/synced.vetd/.moonvy.json',
    JSON.stringify({ version: 1, url: `https://moonvy.com/project/${id}/${id}` })
  );
  expect(await isMoonvyDesignBundle('/ws-detect/designs/synced.vetd', true)).toBe(true);
});

it('对比更新就地保留画框坐标与未选画板、追加新画板、内容寻址去重素材并失效旧缓存', async () => {
  designPaths.remember({ path: '/ws-upd', ref: { kind: 'project', projectId: 'p-upd' } });
  const vetdPath = '/ws-upd/designs/App.vetd';
  const manifest = {
    version: 1,
    type: 'vetta-design',
    canvas: { x: 120, y: 80, zoom: 0.6 },
    statusBar: 'none',
    frames: [
      {
        id: 'board-01',
        file: 'frames/board-01.tsx',
        x: 50,
        y: 60,
        width: 750,
        height: 1547,
        title: '首页',
        radius: 24,
        meta: { title: '首页', width: 750, height: 1547, radius: 24 },
      },
      {
        id: 'board-02',
        file: 'frames/board-02.tsx',
        x: 900,
        y: 60,
        width: 750,
        height: 1547,
        title: '未选页',
        radius: 0,
        meta: { title: '未选页', width: 750, height: 1547, radius: 0 },
      },
    ],
  };
  const files = new Map<string, string>([
    ['designs/App.vetd/design.json', JSON.stringify(manifest)],
    ['designs/App.vetd/frames/board-01.tsx', 'old-home-source'],
    ['designs/App.vetd/frames/board-02.tsx', 'untouched-source'],
    ['designs/App.vetd/assets/moonvy-1.png', 'LEGACY_ASSET_DO_NOT_OVERWRITE'],
    [
      `designs/App.vetd/${MOONVY_SYNC_FILE}`,
      JSON.stringify({
        version: 1,
        url: moonvyUrl,
        folderName: 'App',
        converterVersion: 1,
        syncedAt: 1000,
        boards: {
          [boardA]: {
            frameId: 'board-01',
            file: 'frames/board-01.tsx',
            title: '首页',
            width: 750,
            height: 1547,
            fingerprint: 'fp-a-old',
            sourceHash: await sha256Hex('old-home-source'),
          },
          [boardB]: {
            frameId: 'board-02',
            file: 'frames/board-02.tsx',
            title: '未选页',
            width: 750,
            height: 1547,
            fingerprint: 'fp-b',
            sourceHash: await sha256Hex('untouched-source'),
          },
        },
      }),
    ],
  ]);
  const writtenRels: string[] = [];
  vi.stubGlobal('electronAPI', {
    design: {
      fs: async (req: DesignFsRequest) => {
        if (req.op === 'readFile') {
          const content = files.get(req.rel);
          return content !== undefined
            ? { ok: true, content, encoding: 'utf8' }
            : { ok: false, code: 'NOT_FOUND', error: 'missing' };
        }
        if (req.op === 'stat') {
          const content = files.get(req.rel);
          return {
            ok: true,
            stat:
              content !== undefined ? { size: content.length, modifiedAt: 1, createdAt: 1 } : null,
          };
        }
        if (req.op === 'writeFile') {
          writtenRels.push(req.rel);
          files.set(req.rel, req.content);
          return { ok: true };
        }
        return { ok: false, code: 'FAILED', error: 'unexpected' };
      },
    },
  });

  const ctx = await readMoonvyUpdateContext(vetdPath);
  expect(ctx.sync?.url).toBe(moonvyUrl);
  expect(ctx.localSourceHashes.get('board-01')).toBe(await sha256Hex('old-home-source'));

  const remoteBoards = [
    {
      id: boardA,
      title: '首页新版',
      width: 750,
      height: 1624,
      x: 0,
      y: 0,
      fingerprint: 'fp-a-new',
    },
    { id: boardB, title: '未选页', width: 750, height: 1547, x: 830, y: 0, fingerprint: 'fp-b' },
    { id: boardC, title: '新增页', width: 750, height: 1547, x: 1660, y: 0, fingerprint: 'fp-c' },
  ];
  const diff = diffMoonvyBoards({
    remoteBoards,
    localFrames: ctx.manifest.frames,
    localSourceHashes: ctx.localSourceHashes,
    sync: ctx.sync,
    converterVersion: 2,
  });
  const assetBytes = btoa('fresh-png-bytes');
  const assetHash = (
    await sha256Hex(Uint8Array.from(atob(assetBytes), (c) => c.charCodeAt(0)))
  ).slice(0, 16);
  const incoming: MoonvyConversion = {
    name: 'App',
    frames: [
      {
        id: boardA,
        title: '首页新版',
        width: 750,
        height: 1624,
        x: 0,
        y: 0,
        fingerprint: 'fp-a-new',
        source: 'import img from "../assets/moonvy-1.png";\nexport default () => img;',
        textCount: 1,
        sliceCount: 1,
        layerCount: 2,
      },
      {
        id: boardC,
        title: '新增页',
        width: 750,
        height: 1547,
        x: 1660,
        y: 0,
        fingerprint: 'fp-c',
        source: 'export default () => "new";',
        textCount: 1,
        sliceCount: 0,
        layerCount: 1,
      },
    ],
    assets: [{ name: 'moonvy-1.png', data: assetBytes }],
  };

  const summary = await updateMoonvyDesign(ctx, moonvyUrl, incoming, diff);
  expect(summary).toEqual({
    updatedCount: 1,
    addedCount: 1,
    assetCount: 1,
    updatedFrameIds: ['board-01'],
    addedFrameIds: ['board-03'],
  });
  // 旧画板引用的 moonvy-1.png 绝不被覆盖，新素材按内容哈希命名
  expect(files.get('designs/App.vetd/assets/moonvy-1.png')).toBe('LEGACY_ASSET_DO_NOT_OVERWRITE');
  expect(files.get(`designs/App.vetd/assets/moonvy-${assetHash}.png`)).toBe(assetBytes);
  expect(files.get('designs/App.vetd/frames/board-01.tsx')).toContain(
    `from "../assets/moonvy-${assetHash}.png"`
  );
  // 未选中的 board-02 原封不动
  expect(files.get('designs/App.vetd/frames/board-02.tsx')).toBe('untouched-source');
  expect(files.get('designs/App.vetd/frames/board-03.tsx')).toBe('export default () => "new";');

  const nextManifest = JSON.parse(files.get('designs/App.vetd/design.json') ?? '');
  expect(nextManifest.canvas).toEqual({ x: 120, y: 80, zoom: 0.6 });
  expect(nextManifest.frames).toHaveLength(3);
  // board-01 保留用户原有坐标和圆角，只更新标题和尺寸
  expect(nextManifest.frames[0]).toMatchObject({
    id: 'board-01',
    file: 'frames/board-01.tsx',
    x: 50,
    y: 60,
    radius: 24,
    title: '首页新版',
    width: 750,
    height: 1624,
  });
  expect(nextManifest.frames[2]).toMatchObject({
    id: 'board-03',
    file: 'frames/board-03.tsx',
    x: 900 + 750 + 80,
    y: 60,
    title: '新增页',
  });

  // 未选中的 v1 画板保留 converterVersion: 1，下次仍提示可优化重转
  const nextSync = JSON.parse(files.get(`designs/App.vetd/${MOONVY_SYNC_FILE}`) ?? '');
  expect(nextSync.boards[boardA].fingerprint).toBe('fp-a-new');
  expect(nextSync.boards[boardB].converterVersion).toBe(1);
  expect(nextSync.boards[boardC].frameId).toBe('board-03');
  expect(writtenRels.at(-1)).toBe(`designs/App.vetd/${MOONVY_SYNC_FILE}`);

  // 清理已变更画框缓存与封面，保留未选画框缓存
  expect(pruneRasters).toHaveBeenCalledWith(vetdPath, ['board-02']);
  expect(deleteCover).toHaveBeenCalledWith(vetdPath);
});

it('支持同步月维画板坐标并按勾选清理已移除旧画板（含仅同步布局/清理不重下）', async () => {
  designPaths.remember({ path: '/ws-sync-pos', ref: { kind: 'project', projectId: 'p-pos' } });
  const vetdPath = '/ws-sync-pos/designs/App.vetd';
  const manifest = {
    version: 1,
    type: 'vetta-design',
    canvas: { x: 0, y: 0, zoom: 1 },
    statusBar: 'none',
    frames: [
      {
        id: 'board-01',
        file: 'frames/board-01.tsx',
        x: 0,
        y: 0,
        width: 750,
        height: 1547,
        title: '首页',
        radius: 0,
        meta: { title: '首页', width: 750, height: 1547, radius: 0 },
      },
      {
        id: 'board-13',
        file: 'frames/board-13.tsx',
        x: 900,
        y: 0,
        width: 750,
        height: 1547,
        title: '旧2-2-5选择客户',
        radius: 0,
        meta: { title: '旧2-2-5选择客户', width: 750, height: 1547, radius: 0 },
      },
      {
        id: 'board-44',
        file: 'frames/board-44.tsx',
        x: 19644,
        y: 0,
        width: 750,
        height: 1547,
        title: '2-2-6选择客户',
        radius: 0,
        meta: { title: '2-2-6选择客户', width: 750, height: 1547, radius: 0 },
      },
    ],
  };
  const hash1 = await sha256Hex('home');
  const hash44 = await sha256Hex('customer');
  const files = new Map<string, string>([
    ['designs/App.vetd/design.json', JSON.stringify(manifest)],
    ['designs/App.vetd/frames/board-01.tsx', 'home'],
    ['designs/App.vetd/frames/board-13.tsx', 'stale'],
    ['designs/App.vetd/frames/board-44.tsx', 'customer'],
    [
      `designs/App.vetd/${MOONVY_SYNC_FILE}`,
      JSON.stringify({
        version: 1,
        url: moonvyUrl,
        folderName: 'App',
        converterVersion: 2,
        syncedAt: 1000,
        boards: {
          [boardA]: {
            frameId: 'board-01',
            file: 'frames/board-01.tsx',
            title: '首页',
            width: 750,
            height: 1547,
            fingerprint: 'fp-a',
            sourceHash: hash1,
          },
          [boardB]: {
            frameId: 'board-44',
            file: 'frames/board-44.tsx',
            title: '2-2-6选择客户',
            width: 750,
            height: 1547,
            fingerprint: 'fp-b',
            sourceHash: hash44,
          },
        },
      }),
    ],
  ]);
  const deletedRels: string[] = [];
  vi.stubGlobal('electronAPI', {
    design: {
      fs: async (req: DesignFsRequest) => {
        if (req.op === 'readFile') {
          const content = files.get(req.rel);
          return content !== undefined
            ? { ok: true, content, encoding: 'utf8' }
            : { ok: false, code: 'NOT_FOUND', error: 'missing' };
        }
        if (req.op === 'stat') {
          const content = files.get(req.rel);
          return {
            ok: true,
            stat:
              content !== undefined ? { size: content.length, modifiedAt: 1, createdAt: 1 } : null,
          };
        }
        if (req.op === 'writeFile') {
          files.set(req.rel, req.content);
          return { ok: true };
        }
        if (req.op === 'delete') {
          deletedRels.push(req.rel);
          files.delete(req.rel);
          return { ok: true };
        }
        return { ok: false, code: 'FAILED', error: 'unexpected' };
      },
    },
  });

  const ctx = await readMoonvyUpdateContext(vetdPath);
  const remoteBoards = [
    { id: boardA, title: '首页', width: 750, height: 1547, x: 100, y: 50, fingerprint: 'fp-a' },
    {
      id: boardB,
      title: '2-2-6选择客户',
      width: 750,
      height: 1547,
      x: 980,
      y: 50,
      fingerprint: 'fp-b',
    },
  ];
  const diff = diffMoonvyBoards({
    remoteBoards,
    localFrames: ctx.manifest.frames,
    localSourceHashes: ctx.localSourceHashes,
    sync: ctx.sync,
    converterVersion: 2,
  });
  expect(diff.removed).toEqual([{ boardId: null, frameId: 'board-13', title: '旧2-2-5选择客户' }]);

  const summary = await updateMoonvyDesign(
    ctx,
    moonvyUrl,
    { name: 'App', frames: [], assets: [] },
    diff,
    { syncLayout: true, remoteBoards, removeFrameIds: ['board-13'] }
  );
  expect(summary).toMatchObject({
    updatedCount: 0,
    addedCount: 0,
    removedCount: 1,
    layoutSynced: true,
  });
  expect(deletedRels).toEqual(['designs/App.vetd/frames/board-13.tsx']);
  const nextManifest = JSON.parse(files.get('designs/App.vetd/design.json') ?? '');
  expect(
    nextManifest.frames.map((f: { id: string; x: number; y: number }) => [f.id, f.x, f.y])
  ).toEqual([
    ['board-01', 0, 0],
    ['board-44', 880, 0],
  ]);
});
