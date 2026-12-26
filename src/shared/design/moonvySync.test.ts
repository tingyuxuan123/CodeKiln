import { describe, expect, it } from 'vitest';
import {
  diffMoonvyBoards,
  hasMoonvyLayoutDrift,
  nextBoardFrameId,
  normalizeMoonvyUrl,
  parseMoonvySync,
  placeNewBoard,
  remapMoonvyAssets,
  sha256Hex,
} from './moonvySync';

const project = '5d251e89-7114-430b-a72e-f6be216e4a0a';
const folder = '32240f5d-4720-4f28-bf30-0ab515e0e487';
const url = `https://moonvy.com/project/${project}/${folder}`;
const boardA = '11111111-1111-4111-8111-111111111111';
const boardB = '22222222-2222-4222-8222-222222222222';
const boardC = '33333333-3333-4333-8333-333333333333';
const boardD = '44444444-4444-4444-8444-444444444444';
const boardE = '55555555-5555-4555-8555-555555555555';

const mkFrame = (id: string, title: string, x = 0, y = 0) => ({
  id,
  file: `frames/${id}.tsx`,
  x,
  y,
  width: 750,
  height: 1547,
  title,
  meta: { width: 750, height: 1547, title, radius: 0 },
  radius: 0,
});

describe('Moonvy 同步协议与差异对比', () => {
  it('规范化月维链接并拒绝非法域名或路径', () => {
    expect(normalizeMoonvyUrl(` ${url}/?tab=1#top `)).toBe(url);
    expect(normalizeMoonvyUrl('https://evil.test/project/a/b')).toBeNull();
    expect(normalizeMoonvyUrl(`https://moonvy.com/project/${project}/not-a-uuid`)).toBeNull();
    expect(normalizeMoonvyUrl('')).toBeNull();
  });

  it('严格解析 .moonvy.json，忽略坏条目和越界路径，损坏 JSON 返回 null', () => {
    expect(parseMoonvySync('{bad')).toBeNull();
    expect(parseMoonvySync(JSON.stringify({ version: 2, url, boards: {} }))).toBeNull();
    expect(
      parseMoonvySync(JSON.stringify({ version: 1, url: 'https://evil.test/a/b', boards: {} }))
    ).toBeNull();
    const parsed = parseMoonvySync(
      JSON.stringify({
        version: 1,
        url: `${url}/`,
        folderName: '小程序',
        converterVersion: 2,
        syncedAt: 1700000000000,
        boards: {
          [boardA]: {
            frameId: 'board-01',
            file: 'frames/board-01.tsx',
            title: '首页',
            width: 750,
            height: 1547,
            fingerprint: 'abcdef0123456789',
            sourceHash: '0'.repeat(64),
          },
          [boardB]: {
            frameId: '../escape',
            file: '../evil.tsx',
            title: '坏路径',
            width: 750,
            height: 1547,
          },
          'not-a-uuid': {
            frameId: 'board-02',
            file: 'frames/board-02.tsx',
            title: '坏 ID',
            width: 750,
            height: 1547,
          },
        },
      })
    );
    expect(parsed).toEqual({
      version: 1,
      url,
      folderName: '小程序',
      converterVersion: 2,
      syncedAt: 1700000000000,
      boards: {
        [boardA]: {
          frameId: 'board-01',
          file: 'frames/board-01.tsx',
          title: '首页',
          width: 750,
          height: 1547,
          fingerprint: 'abcdef0123456789',
          sourceHash: '0'.repeat(64),
        },
      },
    });
  });

  it('按 boardId 精确区分无变化、远端更新、转换器升级、本地已改、新增与月维已删', () => {
    const localFrames = [
      mkFrame('board-01', '无变化页', 0, 0),
      mkFrame('board-02', '远端改过', 830, 0),
      mkFrame('board-03', '本地改过', 1660, 0),
      mkFrame('board-04', '已删页', 2490, 0),
    ];
    const hashes = new Map([
      ['board-01', 'hash-1'],
      ['board-02', 'hash-2'],
      ['board-03', 'hash-3-edited-locally'],
      ['board-04', 'hash-4'],
    ]);
    const sync = {
      version: 1 as const,
      url,
      folderName: 'Demo',
      converterVersion: 2,
      syncedAt: 1000,
      boards: {
        [boardA]: {
          frameId: 'board-01',
          file: 'frames/board-01.tsx',
          title: '无变化页',
          width: 750,
          height: 1547,
          fingerprint: 'fp-a',
          sourceHash: 'hash-1',
        },
        [boardB]: {
          frameId: 'board-02',
          file: 'frames/board-02.tsx',
          title: '远端改过',
          width: 750,
          height: 1547,
          fingerprint: 'fp-b-old',
          sourceHash: 'hash-2',
        },
        [boardC]: {
          frameId: 'board-03',
          file: 'frames/board-03.tsx',
          title: '本地改过',
          width: 750,
          height: 1547,
          fingerprint: 'fp-c-old',
          sourceHash: 'hash-3',
        },
        [boardD]: {
          frameId: 'board-04',
          file: 'frames/board-04.tsx',
          title: '已删页',
          width: 750,
          height: 1547,
          fingerprint: 'fp-d',
          sourceHash: 'hash-4',
        },
      },
    };
    const remote = [
      { id: boardA, title: '无变化页', width: 750, height: 1547, x: 0, y: 0, fingerprint: 'fp-a' },
      {
        id: boardB,
        title: '远端改过',
        width: 750,
        height: 1547,
        x: 830,
        y: 0,
        fingerprint: 'fp-b-new',
      },
      {
        id: boardC,
        title: '本地改过',
        width: 750,
        height: 1547,
        x: 1660,
        y: 0,
        fingerprint: 'fp-c-new',
      },
      { id: boardE, title: '新增页', width: 750, height: 1547, x: 3320, y: 0, fingerprint: 'fp-e' },
    ];
    const diff = diffMoonvyBoards({
      remoteBoards: remote,
      localFrames,
      localSourceHashes: hashes,
      sync,
      converterVersion: 2,
    });
    expect(diff.items.map((item) => [item.board.id, item.status, item.reason])).toEqual([
      [boardA, 'unchanged', undefined],
      [boardB, 'changed', 'remote'],
      [boardC, 'conflict', 'remote'],
      [boardE, 'new', undefined],
    ]);
    // 默认勾选「新增」与「有更新」，绝不默认覆盖「本地已改」和「无变化」
    expect(diff.defaultSelectedIds).toEqual([boardB, boardE]);
    expect(diff.removed).toEqual([{ boardId: boardD, frameId: 'board-04', title: '已删页' }]);

    // 转换器升级时，未本地修改的旧画板标记为 converter 可优化重转并默认勾选
    const upgraded = diffMoonvyBoards({
      remoteBoards: [remote[0]],
      localFrames,
      localSourceHashes: hashes,
      sync: { ...sync, converterVersion: 1 },
      converterVersion: 2,
    });
    expect(upgraded.items[0]).toMatchObject({ status: 'changed', reason: 'converter' });
    expect(upgraded.defaultSelectedIds).toEqual([boardA]);
  });

  it('无 .moonvy.json 的旧稿按唯一标题关联更新，重名标题不误覆盖', () => {
    const localFrames = [
      mkFrame('board-01', '唯一页面', 0, 0),
      mkFrame('board-02', '重名页', 830, 0),
      mkFrame('board-03', '重名页', 1660, 0),
    ];
    const remote = [
      { id: boardA, title: '唯一页面', width: 750, height: 1547, x: 0, y: 0, fingerprint: 'fp-1' },
      { id: boardB, title: '重名页', width: 750, height: 1547, x: 830, y: 0, fingerprint: 'fp-2' },
    ];
    const diff = diffMoonvyBoards({
      remoteBoards: remote,
      localFrames,
      localSourceHashes: new Map(),
      sync: null,
      converterVersion: 2,
    });
    expect(diff.items[0]).toMatchObject({
      status: 'changed',
      reason: 'initial',
      matchedFrameId: 'board-01',
    });
    expect(diff.items[1]).toMatchObject({ status: 'new' });
    expect(diff.items[1].matchedFrameId).toBeUndefined();
    expect(diff.defaultSelectedIds).toEqual([boardA, boardB]);
  });

  it('内容寻址重命名素材并去重，不撞旧稿 moonvy-1.png 且精确改写静态导入', async () => {
    const bytesA = btoa('png-bytes-A');
    const bytesB = btoa('png-bytes-B');
    const remapped = await remapMoonvyAssets(
      [
        { name: 'moonvy-1.png', data: bytesA },
        { name: 'moonvy-2.png', data: bytesA },
        { name: 'moonvy-3.webp', data: bytesB },
      ],
      [
        'import image0 from "../assets/moonvy-1.png";\nimport image1 from "../assets/moonvy-2.png";\nimport image2 from "../assets/moonvy-3.webp";\nconst note = "moonvy-1.png";',
      ]
    );
    expect(remapped.assets).toHaveLength(2);
    const hashA = (await sha256Hex(Uint8Array.from(atob(bytesA), (c) => c.charCodeAt(0)))).slice(
      0,
      16
    );
    const hashB = (await sha256Hex(Uint8Array.from(atob(bytesB), (c) => c.charCodeAt(0)))).slice(
      0,
      16
    );
    expect(remapped.assets.map((a) => a.name)).toEqual([
      `moonvy-${hashA}.png`,
      `moonvy-${hashB}.webp`,
    ]);
    expect(remapped.sources[0]).toContain(`from "../assets/moonvy-${hashA}.png"`);
    expect(remapped.sources[0]).toContain(`from "../assets/moonvy-${hashB}.webp"`);
    // 只改写静态 import 路径，不乱动普通文案字符串
    expect(remapped.sources[0]).toContain('const note = "moonvy-1.png";');
  });

  it('新画板分配不冲突的 board-NN 编号并排在现有画框右侧不重叠', () => {
    const existing = [mkFrame('board-01', 'A', 0, 0), mkFrame('board-03', 'C', 830, 100)];
    const usedIds = new Set(existing.map((f) => f.id));
    const usedFiles = new Set(existing.map((f) => f.file));
    expect(nextBoardFrameId(usedIds, usedFiles)).toBe('board-02');
    const pos = placeNewBoard(existing, { width: 750, height: 1547 });
    expect(pos.x).toBe(830 + 750 + 80);
    expect(pos.y).toBe(0);
  });

  it('旧稿改了编号前缀时按去前缀唯一标题关联，已同步项目中的残留 board-NN 孤儿画板列进 removed', () => {
    // 1. 无 .moonvy.json 时：2-2-5 改名为 2-2-6，仍匹配原 board-13 不产生重复
    const legacyDiff = diffMoonvyBoards({
      remoteBoards: [
        {
          id: boardA,
          title: '2-2-6使用-云链货主-发布货源-选择客户',
          width: 750,
          height: 1547,
          x: 3599,
          y: 0,
          fingerprint: 'fp-1',
        },
      ],
      localFrames: [mkFrame('board-13', '2-2-5使用-云链货主-发布货源-选择客户', 3637, 19)],
      localSourceHashes: new Map(),
      sync: null,
      converterVersion: 2,
    });
    expect(legacyDiff.items[0]).toMatchObject({
      status: 'changed',
      reason: 'initial',
      matchedFrameId: 'board-13',
    });

    // 2. 已有 .moonvy.json 时：未绑定且不在月维中的旧 board-13 进 removed，用户手建 custom-home 不受影响
    const orphanDiff = diffMoonvyBoards({
      remoteBoards: [
        {
          id: boardA,
          title: '2-2-6使用-云链货主-发布货源-选择客户',
          width: 750,
          height: 1547,
          x: 3599,
          y: 0,
          fingerprint: 'fp-1',
        },
      ],
      localFrames: [
        mkFrame('board-13', '2-2-5使用-云链货主-发布货源-选择客户', 3637, 19),
        mkFrame('board-44', '2-2-6使用-云链货主-发布货源-选择客户', 19644, 0),
        mkFrame('custom-home', '我手写的页面', 0, 0),
      ],
      localSourceHashes: new Map([['board-44', 'h44']]),
      sync: {
        version: 1,
        url,
        folderName: 'Demo',
        converterVersion: 2,
        syncedAt: 1000,
        boards: {
          [boardA]: {
            frameId: 'board-44',
            file: 'frames/board-44.tsx',
            title: '2-2-6使用-云链货主-发布货源-选择客户',
            width: 750,
            height: 1547,
            fingerprint: 'fp-1',
            sourceHash: 'h44',
          },
        },
      },
      converterVersion: 2,
    });
    expect(orphanDiff.removed).toEqual([
      { boardId: null, frameId: 'board-13', title: '2-2-5使用-云链货主-发布货源-选择客户' },
    ]);
    expect(
      hasMoonvyLayoutDrift(
        [
          { id: boardA, title: 'A', width: 750, height: 1547, x: 100, y: 200 },
          { id: boardB, title: 'B', width: 750, height: 1547, x: 980, y: 200 },
        ],
        [mkFrame('board-44', 'A', 19644, 0)],
        {
          version: 1,
          url,
          folderName: 'Demo',
          converterVersion: 2,
          syncedAt: 1000,
          boards: {
            [boardA]: {
              frameId: 'board-44',
              file: 'frames/board-44.tsx',
              title: 'A',
              width: 750,
              height: 1547,
            },
          },
        }
      )
    ).toBe(true);
  });
});
