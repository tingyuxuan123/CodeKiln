import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesignProjectsService } from '../../src/main/services/design/projects';
import { DesignPsReceiverService } from '../../src/main/services/design/psReceiver';
import { DesignStorage } from '../../src/main/services/design/storage';
import { type Board, createHandoff } from './handoff';
import { sendHandoff } from './transport';

const PNG = {
  p1: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  p2: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgOMHwHwADXAHInah2ygAAAABJRU5ErkJggg==',
  icon1:
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/5ncLrgAAAABJRU5ErkJggg==',
  icon2:
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4f4fhPwAHlALbY53LjQAAAABJRU5ErkJggg==',
  shared:
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGO4w3DnPwAGLAK4YkMv4gAAAABJRU5ErkJggg==',
  hidden:
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNguHPnPwAFUAK4naKEbgAAAABJRU5ErkJggg==',
  unused:
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOoqKj4DwAFPAJoU4/pGgAAAABJRU5ErkJggg==',
} as const;
const png = (key: keyof typeof PNG) => new Uint8Array(Buffer.from(PNG[key], 'base64'));
const FIXTURE_NAME = '月维还原';
const rect = ([x, y, w, h]: number[]) => ({ x, y, w, h });
const node = <T extends object>(id: number, name: string, r: number[], extra: T) => ({
  id,
  name,
  rect: rect(r),
  ...extra,
});
const slice = (id: number, name: string, r: number[], image: string, hidden = false) =>
  node(id, name, r, {
    slices: { base: { id: image } },
    ...(hidden ? { blend: { visible: false } } : {}),
  });
const text = (
  id: number,
  name: string,
  value: string,
  r: number[],
  fontSize: number,
  hidden = false
) =>
  node(id, name, r, {
    type: 'text' as const,
    textbox: { text: value, segments: [{ fontSize }] },
    ...(hidden ? { blend: { visible: false } } : {}),
  });
const img = (key: keyof typeof PNG) => ({ data: png(key), type: 'png' as const });
function board(
  title: string,
  x: number,
  width: number,
  height: number,
  snapshot: string,
  children: Board['genome']['pages'],
  images: Board['genome']['images'],
  extraPages: Board['genome']['pages'] = []
) {
  return {
    title,
    x,
    y: 0,
    width,
    height,
    genome: { pages: [{ isFrame: true as const, children, snapshot }, ...extraPages], images },
  };
}
function fixture() {
  const unselected = {
    isFrame: true as const,
    name: '未选画板',
    blend: { visible: false },
    snapshot: 'unused',
    children: [
      slice(201, 'unselected-icon', [10, 10, 30, 30], 'unused'),
      text(202, 'unselected-title', '未选画板', [10, 50, 120, 24], 20),
    ],
  };
  return {
    name: FIXTURE_NAME,
    scale: 2 as const,
    boards: [
      board(
        '货源大厅',
        0,
        750,
        1547,
        'p1',
        [
          slice(101, 'icon', [20, 30, 40, 40], 'icon1'),
          slice(102, 'badge', [100, 60, 64, 32], 'shared1'),
          text(103, 'title', '货源大厅', [100, 120, 200, 36], 24),
          slice(104, 'hidden-icon', [300, 300, 20, 20], 'hidden', true),
          text(105, 'hidden-title', '隐藏文字', [300, 340, 120, 24], 18, true),
        ],
        {
          p1: img('p1'),
          icon1: img('icon1'),
          shared1: img('shared'),
          hidden: img('hidden'),
          unused: img('unused'),
        },
        [unselected]
      ),
      board(
        '下单',
        800,
        750,
        1697,
        'p2',
        [
          slice(301, 'icon', [10, 20, 48, 48], 'icon2'),
          slice(302, 'badge', [200, 80, 64, 32], 'shared2'),
          text(303, 'title', '下单', [120, 140, 160, 40], 28),
        ],
        { p2: img('p2'), icon2: img('icon2'), shared2: img('shared') }
      ),
    ],
  };
}
const readJson = async (file: string) => JSON.parse(await readFile(file, 'utf8'));
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
async function setup() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'moonvy-direct-'));
  let seq = 0;
  const projects = new DesignProjectsService(
    path.join(dir, 'Designs'),
    {
      rendererProjection: () => ({ projects: [] }),
      createProject: ({ path: canonicalPath }: { path: string }) => ({
        accepted: true as const,
        value: { projectId: `proj-${++seq}`, canonicalPath },
      }),
    } as never,
    new DesignStorage(path.join(dir, 'storage'))
  );
  const send = vi.fn();
  const service = new DesignPsReceiverService(send, projects);
  cleanups.push(async () => {
    await service.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  const started = await service.request(7, { op: 'start', allowLan: false });
  if (!started.ok || !('status' in started)) throw new Error('expected status');
  const { token, urls } = started.status;
  const url = urls[0];
  return { dir, service, send, url, token: token!, connection: `${url}#${token}` };
}

describe('Moonvy direct handoff receiver', () => {
  it('错误配对码返回 401 并转换为设定错误，不暂存也不写文件', async () => {
    const { dir, url, token, send } = await setup();
    const handoff = createHandoff(fixture());
    expect(token).toMatch(/^ck-[0-9a-f]{12}$/);
    const wrong = `${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}`;
    expect(wrong).not.toBe(token);
    const res = await fetch(`${url}/api/ps-handoff`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${wrong}` },
      body: Buffer.from(handoff.bytes),
    });
    expect(res.status).toBe(401);
    await expect(sendHandoff(`${url}#${wrong}`, handoff.bytes)).rejects.toThrow(
      '配对码已失效，请重新复制连接信息'
    );
    expect(send).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
  });

  it('确认前无落盘，commit 后两画板标注、预览和切图正确', async () => {
    const { dir, service, send, connection } = await setup();
    const handoff = createHandoff(fixture());
    expect(handoff.sliceCount).toBe(4);
    const sent = await sendHandoff(connection, handoff.bytes);
    expect(sent).toMatchObject({ boardCount: 2, packageId: expect.any(String) });
    expect(send).toHaveBeenCalledTimes(1);
    const [, , event] = send.mock.calls[0];
    expect(event.package).toMatchObject({
      packageId: sent.packageId,
      name: FIXTURE_NAME,
      scale: 2,
      assetCount: 3,
    });
    expect(event.package.boards.map((b: any) => b.id)).toEqual(['board-01', 'board-02']);
    expect(await readdir(dir)).toEqual([]);
    const committed = await service.request(7, {
      op: 'commit',
      packageId: sent.packageId,
      projectName: '月维还原项目',
      boardIds: ['board-01', 'board-02'],
      scale: 2,
      locale: 'zh-CN',
    });
    expect(committed.ok).toBe(true);
    if (!committed.ok || !('cwd' in committed)) throw new Error('expected commit result');
    expect(committed).toMatchObject({ boardCount: 2, assetCount: 3 });
    const root = path.join(committed.cwd, committed.resourcesDir);
    const manifest = await readJson(path.join(root, 'manifest.json'));
    expect(manifest.name).toBe(FIXTURE_NAME);
    expect(manifest.source.scale).toBe(2);
    expect(manifest.boards.map((b: any) => [b.id, b.title, b.width, b.height, b.x, b.y])).toEqual([
      ['board-01', '货源大厅', 750, 1547, 0, 0],
      ['board-02', '下单', 750, 1697, 800, 0],
    ]);
    expect(manifest.assets).toHaveLength(3);
    const assets = new Map<string, string>();
    for (const asset of manifest.assets)
      assets.set(asset.id, (await readFile(path.join(root, asset.path))).toString('base64'));
    const values = [...assets.values()];
    expect(values).toEqual(expect.arrayContaining([PNG.icon1, PNG.icon2]));
    expect(values.filter((v) => v === PNG.shared)).toHaveLength(1);
    expect(values).not.toContain(PNG.hidden);
    expect(values).not.toContain(PNG.unused);
    const specs: Record<string, any> = {};
    for (const id of ['board-01', 'board-02']) {
      const meta = manifest.boards.find((b: any) => b.id === id);
      expect((await readFile(path.join(root, meta.preview))).toString('base64')).toBe(
        PNG[id === 'board-01' ? 'p1' : 'p2']
      );
      specs[id] = await readJson(path.join(root, meta.spec));
    }
    expect(specs['board-01'].texts).toEqual([
      expect.objectContaining({
        name: 'title',
        text: '货源大厅',
        x: 100,
        y: 120,
        w: 200,
        h: 36,
        fontSize: 24,
      }),
    ]);
    expect(specs['board-02'].texts).toEqual([
      expect.objectContaining({
        name: 'title',
        text: '下单',
        x: 120,
        y: 140,
        w: 160,
        h: 40,
        fontSize: 28,
      }),
    ]);
    const placements = (id: string) =>
      Object.fromEntries(specs[id].assets.map((a: any) => [a.name, a]));
    const p1 = placements('board-01');
    const p2 = placements('board-02');
    expect(Object.keys(p1).sort()).toEqual(['badge', 'icon']);
    expect(Object.keys(p2).sort()).toEqual(['badge', 'icon']);
    expect([p1.icon, p2.icon, p1.badge, p2.badge]).toMatchObject([
      { x: 20, y: 30, w: 40, h: 40 },
      { x: 10, y: 20, w: 48, h: 48 },
      { x: 100, y: 60, w: 64, h: 32 },
      { x: 200, y: 80, w: 64, h: 32 },
    ]);
    expect(assets.get(p1.icon.assetId)).toBe(PNG.icon1);
    expect(assets.get(p2.icon.assetId)).toBe(PNG.icon2);
    expect(assets.get(p1.badge.assetId)).toBe(PNG.shared);
    expect(p2.badge.assetId).toBe(p1.badge.assetId);
    const assetPath = (id: string) => manifest.assets.find((a: any) => a.id === id).path;
    expect(assetPath(p1.icon.assetId)).not.toBe(assetPath(p2.icon.assetId));
  });
});
