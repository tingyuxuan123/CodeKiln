import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  buildPsHandoffDraft,
  buildPsHandoffFiles,
  mergePsHandoffFiles,
  PS_HANDOFF_EXTENSION,
  PS_HANDOFF_FORMAT,
  parsePsBoardSpec,
  parsePsHandoffArchive,
  parsePsHandoffManifest,
} from './psHandoff';

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const enc = (value: unknown) =>
  new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

function makeArchive(overrides: Record<string, Uint8Array | null> = {}): Uint8Array {
  const manifest = {
    schemaVersion: 1,
    format: PS_HANDOFF_FORMAT,
    name: '香仓-易化宝-小程序',
    exportedAt: '2026-12-25T12:00:00.000Z',
    source: { app: 'photoshop', version: '25.0.0', pluginVersion: '0.1.0', scale: 2 },
    tokens: {
      colors: [
        { hex: '#007bff', count: 18 },
        { hex: '#f1f5f8', count: 14 },
        { hex: '#333333', count: 40 },
      ],
      fontSizes: [24, 28, 32, 36],
      radii: [12, 24, 46],
      fonts: ['Alibaba PuHuiTi', 'DIN'],
    },
    boards: [
      {
        id: 'board-01',
        title: '货源大厅',
        width: 750,
        height: 1547,
        x: 0,
        y: 0,
        preview: 'boards/board-01/preview.png',
        spec: 'boards/board-01/spec.json',
        textCount: 2,
        boxCount: 1,
        assetCount: 1,
      },
      {
        id: 'board-02',
        title: '法人信息1',
        width: 750,
        height: 1547,
        x: 830,
        y: 0,
        preview: 'boards/board-02/preview.png',
        spec: 'boards/board-02/spec.json',
        textCount: 1,
        boxCount: 0,
        assetCount: 1,
      },
    ],
    assets: [
      { id: 'asset-1', path: 'assets/asset-1.png', width: 64, height: 64 },
      { id: 'asset-2', path: 'assets/asset-2.png', width: 96, height: 96 },
    ],
  };
  const spec1 = {
    id: 'board-01',
    title: '货源大厅',
    width: 750,
    height: 1547,
    texts: [
      {
        id: 't1',
        name: '标题',
        text: '货源大厅',
        x: 306,
        y: 103,
        w: 139,
        h: 35,
        fontSize: 36,
        fontFamily: 'Alibaba PuHuiTi',
        fontWeight: 500,
        color: '#333333',
        align: 'center',
      },
      {
        id: 't2',
        name: '说明',
        text: '第一行\r第二行',
        x: 48,
        y: 400,
        w: 400,
        h: 80,
        fontSize: 28,
        color: '#666666',
      },
    ],
    boxes: [
      {
        id: 'b1',
        name: '卡片',
        x: 24,
        y: 320,
        w: 702,
        h: 324,
        fill: '#fbfcfe',
        border: '1px solid #e8ebf4',
        radii: [24, 24, 24, 24],
      },
    ],
    assets: [
      {
        id: 'a1',
        name: 'icon_truck',
        assetId: 'asset-1',
        path: 'assets/asset-1.png',
        x: 48,
        y: 352,
        w: 64,
        h: 64,
        kind: 'icon',
      },
    ],
  };
  const spec2 = {
    id: 'board-02',
    title: '法人信息1',
    width: 750,
    height: 1547,
    texts: [
      {
        id: 't3',
        name: '标题',
        text: '法定代表人证件',
        x: 70,
        y: 324,
        w: 200,
        h: 28,
        fontSize: 28,
        color: '#333333',
      },
    ],
    boxes: [],
    assets: [
      {
        id: 'a2',
        name: '身份证人像插画',
        assetId: 'asset-2',
        path: 'assets/asset-2.png',
        x: 216,
        y: 443,
        w: 96,
        h: 96,
        kind: 'illustration',
      },
    ],
  };
  const files: Record<string, Uint8Array> = {
    'manifest.json': enc(manifest),
    'boards/board-01/preview.png': PNG,
    'boards/board-01/spec.json': enc(spec1),
    'boards/board-02/preview.png': PNG,
    'boards/board-02/spec.json': enc(spec2),
    'assets/asset-1.png': PNG,
    'assets/asset-2.png': PNG,
  };
  for (const [k, v] of Object.entries(overrides)) {
    if (v === null) delete files[k];
    else files[k] = v;
  }
  return zipSync(files, { level: 0 });
}

describe('PS handoff (.psvet) archive protocol', () => {
  it('解析合法的 .psvet 包并保留画板坐标、倍率、去重资产与规范化换行', () => {
    expect(PS_HANDOFF_EXTENSION).toBe('psvet');
    const parsed = parsePsHandoffArchive(makeArchive());
    expect(parsed.name).toBe('香仓-易化宝-小程序');
    expect(parsed.scale).toBe(2);
    expect(parsed.boards).toHaveLength(2);
    expect(parsed.boards[0]).toMatchObject({
      id: 'board-01',
      title: '货源大厅',
      width: 750,
      height: 1547,
      textCount: 2,
      boxCount: 1,
      assetCount: 1,
    });
    expect(parsed.specs.get('board-01')?.texts[1]?.text).toBe('第一行\n第二行');
    expect(parsed.assets.size).toBe(2);
    expect(parsed.previews.get('board-01')).toEqual(PNG);
  });

  it('拒绝未知可执行文件、非位图伪造 PNG、缺失引用和非法画板 ID', () => {
    expect(() =>
      parsePsHandoffArchive(makeArchive({ 'frames/evil.tsx': enc('export default () => null') }))
    ).toThrow(/unsupported file/i);
    expect(() =>
      parsePsHandoffArchive(makeArchive({ 'assets/asset-1.png': enc('<svg><script/></svg>') }))
    ).toThrow(/bitmap/i);
    expect(() =>
      parsePsHandoffArchive(makeArchive({ 'boards/board-01/preview.png': enc('<html>bad</html>') }))
    ).toThrow(/bitmap/i);
    expect(() => parsePsHandoffArchive(makeArchive({ 'boards/board-02/spec.json': null }))).toThrow(
      /spec/i
    );
    expect(() => parsePsHandoffArchive(makeArchive({ 'assets/asset-2.png': null }))).toThrow(
      /asset/i
    );
  });

  it('按选中画板生成 design-resources 文件集：只带选中画板及其引用资产、按倍率换算逻辑尺寸', () => {
    const parsed = parsePsHandoffArchive(makeArchive());
    const output = buildPsHandoffFiles(parsed, ['board-01'], { scale: 2 });
    const paths = [...output.files.keys()].sort();
    expect(paths).toEqual([
      'DESIGN.md',
      'INDEX.md',
      'assets/asset-1.png',
      'boards/board-01/preview.png',
      'boards/board-01/spec.json',
      'manifest.json',
      'theme.css',
    ]);
    expect(paths).not.toContain('assets/asset-2.png');
    expect(paths).not.toContain('boards/board-02/preview.png');

    const indexMd = new TextDecoder().decode(output.files.get('INDEX.md'));
    expect(indexMd).toContain('DESIGN.md');
    expect(indexMd).toContain('theme.css');
    expect(indexMd).toContain('boards/board-01/preview.png');
    expect(indexMd).toContain('boards/board-01/spec.json');
    expect(indexMd).toContain('assets/asset-1.png');

    const designMd = new TextDecoder().decode(output.files.get('DESIGN.md'));
    expect(designMd).toContain('375');
    expect(designMd).toContain('774');
    expect(designMd).toContain('vetd_screenshot');
    expect(designMd).toContain('2rpx');

    const themeCss = new TextDecoder().decode(output.files.get('theme.css'));
    expect(themeCss).toContain('@theme');
    expect(themeCss).toContain('#007bff');

    const scaledSpec = JSON.parse(
      new TextDecoder().decode(output.files.get('boards/board-01/spec.json'))
    );
    expect(scaledSpec.logicalWidth).toBe(375);
    expect(scaledSpec.logicalHeight).toBe(774);
    expect(scaledSpec.texts[0].logicalFontSize).toBe(18);
    expect(scaledSpec.boxes[0].logicalRadii).toEqual([12, 12, 12, 12]);
  });

  it('生成带 @skill:vetta-ui-design 的中英文重构启动草稿', () => {
    const parsed = parsePsHandoffArchive(makeArchive());
    const zh = buildPsHandoffDraft(parsed.name, [parsed.boards[0]], 2, 'zh-CN');
    expect(zh.startsWith('@skill:vetta-ui-design ')).toBe(true);
    expect(zh).toContain('货源大厅');
    expect(zh).toContain('design-resources/ps-handoff/INDEX.md');
    expect(zh).toContain('375');

    const en = buildPsHandoffDraft(parsed.name, [parsed.boards[0]], 2, 'en-US');
    expect(en.startsWith('@skill:vetta-ui-design ')).toBe(true);
    expect(en).toContain('货源大厅');
  });

  it('落盘清单与标注可分别重读，保留选定倍率、计数和引用，不依赖压缩包', () => {
    const parsed = parsePsHandoffArchive(makeArchive());
    const { files, boards } = buildPsHandoffFiles(parsed, ['board-01'], { scale: 3 });
    const manifest = parsePsHandoffManifest(files.get('manifest.json')!);
    expect(manifest.scale).toBe(3);
    expect(manifest.boards).toEqual(boards);
    expect([...manifest.assets.values()]).toEqual([parsed.assets.get('asset-1')?.meta]);
    const board = manifest.boards[0];
    expect(parsePsBoardSpec(files.get(board.spec)!, board, manifest.assets)).toEqual(
      parsed.specs.get(board.id)
    );
  });

  it('原包不信任声明的计数、类型，落盘清单的计数也不能超出有效范围', () => {
    const board = {
      id: 'board-01',
      width: 32,
      height: 32,
      textCount: 7,
      boxCount: -1,
      assetCount: 1001,
    };
    const asset = { id: 'asset-1', path: 'assets/asset-1.png', mimeType: 'image/jpeg' };
    const manifest = enc({
      schemaVersion: 1,
      format: PS_HANDOFF_FORMAT,
      boards: [board],
      assets: [asset],
    });
    const archive = parsePsHandoffArchive(makeArchive({ 'manifest.json': manifest }));
    expect(archive.boards[0]).toMatchObject({ textCount: 2, boxCount: 1, assetCount: 1 });
    expect(archive.assets.get('asset-1')?.meta.mimeType).toBe('image/png');
    expect(parsePsHandoffManifest(manifest).boards[0]).toMatchObject({
      textCount: 7,
      boxCount: 0,
      assetCount: 0,
    });
  });

  it('拒绝超量资产声明，不能只截断前 1500 项后接受整包', () => {
    const manifest = enc({
      schemaVersion: 1,
      format: PS_HANDOFF_FORMAT,
      boards: [{ id: 'board-01', width: 32, height: 32 }],
      assets: Array.from({ length: 1501 }, (_, i) => ({
        id: `asset-${i + 1}`,
        path: 'assets/asset-1.png',
      })),
    });
    expect(() => parsePsHandoffArchive(makeArchive({ 'manifest.json': manifest }))).toThrow(
      /too many assets/i
    );
    expect(() => parsePsHandoffManifest(manifest)).toThrow(/too many assets/i);
  });

  it('允许径向渐变并支持与已有原稿合并更新：保留未选旧画板和旧切图，新切图内容寻址不覆盖', () => {
    const PNG_B = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52, 0x01, 0x02,
    ]);
    const initial = parsePsHandoffArchive(makeArchive());
    const initialBuilt = buildPsHandoffFiles(initial, ['board-01', 'board-02'], { scale: 2 });
    const existingManifest = parsePsHandoffManifest(initialBuilt.files.get('manifest.json')!);
    const existingSpecs = new Map(
      existingManifest.boards.map((b) => [
        b.id,
        parsePsBoardSpec(initialBuilt.files.get(b.spec)!, b, existingManifest.assets),
      ])
    );

    // 推送更新：board-01 改内容并换新切图 PNG_B（同文件名 asset-1.png），新增 board-03（带径向渐变），未选 board-02
    const updatedArchive = makeArchive({
      'manifest.json': enc({
        schemaVersion: 1,
        format: PS_HANDOFF_FORMAT,
        name: '香仓-易化宝-小程序',
        exportedAt: '2026-12-26T12:00:00.000Z',
        source: { app: 'photoshop', version: '25.0.0', pluginVersion: '0.1.0', scale: 2 },
        tokens: {
          colors: [{ hex: '#007bff', count: 10 }],
          fontSizes: [28],
          radii: [12],
          fonts: [],
        },
        boards: [
          {
            id: 'incoming-1',
            title: '货源大厅',
            width: 750,
            height: 1600,
            x: 0,
            y: 0,
            preview: 'boards/incoming-1/preview.png',
            spec: 'boards/incoming-1/spec.json',
          },
          {
            id: 'board-03',
            title: '个人中心',
            width: 750,
            height: 1547,
            x: 1660,
            y: 0,
            preview: 'boards/board-03/preview.png',
            spec: 'boards/board-03/spec.json',
          },
        ],
        assets: [{ id: 'asset-1', path: 'assets/asset-1.png', width: 64, height: 64 }],
      }),
      'boards/board-01/preview.png': null,
      'boards/board-01/spec.json': null,
      'boards/board-02/preview.png': null,
      'boards/board-02/spec.json': null,
      'boards/incoming-1/preview.png': PNG_B,
      'boards/incoming-1/spec.json': enc({
        id: 'incoming-1',
        title: '货源大厅',
        width: 750,
        height: 1600,
        texts: [
          {
            id: 't1',
            name: '标题',
            text: '货源大厅新版',
            x: 100,
            y: 100,
            w: 200,
            h: 36,
            fontSize: 36,
          },
        ],
        boxes: [],
        assets: [
          {
            id: 'a1',
            name: 'icon_new',
            assetId: 'asset-1',
            path: 'assets/asset-1.png',
            x: 48,
            y: 352,
            w: 64,
            h: 64,
          },
        ],
      }),
      'boards/board-03/preview.png': PNG_B,
      'boards/board-03/spec.json': enc({
        id: 'board-03',
        title: '个人中心',
        width: 750,
        height: 1547,
        texts: [],
        boxes: [
          {
            id: 'b3',
            name: '径向光晕',
            x: 0,
            y: 0,
            w: 200,
            h: 200,
            gradient: 'radial-gradient(circle, #007bff 0%, rgba(0,123,255,0) 100%)',
          },
        ],
        assets: [],
      }),
      'assets/asset-1.png': PNG_B,
      'assets/asset-2.png': null,
    });

    const incoming = parsePsHandoffArchive(updatedArchive);
    expect(incoming.specs.get('board-03')?.boxes[0]?.gradient).toBe(
      'radial-gradient(circle, #007bff 0%, rgba(0,123,255,0) 100%)'
    );

    const merged = mergePsHandoffFiles(
      { manifest: existingManifest, specs: existingSpecs },
      incoming,
      ['incoming-1', 'board-03'],
      { scale: 2 }
    );
    expect(merged.replacedBoardCount).toBe(1);
    expect(merged.addedBoardCount).toBe(1);
    expect(merged.boards.map((b) => [b.id, b.title])).toEqual([
      ['board-01', '货源大厅'],
      ['board-02', '法人信息1'],
      ['board-03', '个人中心'],
    ]);
    // 绝不覆写旧画板 board-02 仍在引用的 assets/asset-1.png 或 assets/asset-2.png
    expect(merged.files.has('assets/asset-1.png')).toBe(false);
    expect(merged.files.has('assets/asset-2.png')).toBe(false);
    const writtenAssetPaths = [...merged.files.keys()].filter((k) => k.startsWith('assets/'));
    expect(writtenAssetPaths).toHaveLength(1);
    expect(writtenAssetPaths[0]).toMatch(/^assets\/asset-[a-f0-9]{16}\.png$/);
    // 合并后的 manifest 同时保留旧画板 asset-2 与新画板内容寻址素材
    const mergedManifest = parsePsHandoffManifest(merged.files.get('manifest.json')!);
    expect(mergedManifest.boards).toHaveLength(3);
    expect(mergedManifest.assets.has('asset-2')).toBe(true);
    expect(
      parsePsBoardSpec(
        merged.files.get('boards/board-01/spec.json')!,
        mergedManifest.boards[0],
        mergedManifest.assets
      ).texts[0]?.text
    ).toBe('货源大厅新版');
  });
});
