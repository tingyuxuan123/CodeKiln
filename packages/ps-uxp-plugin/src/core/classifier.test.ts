import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parsePsHandoffArchive } from '@shared/design/psHandoff';
import { describe, expect, it } from 'vitest';
import {
  buildPsvetPackage,
  classifyArtboard,
  parseConnectionString,
  psGradientToCss,
  psShadowToCss,
  summarizeBoardTokens,
} from './classifier';
import type { RawPsArtboard } from './types';
import { extractBatchPlayError, formatErrorMessage, safeCloseWithoutSaving } from './uxpHelpers';
import { createZip, encodeUtf8 } from './zip';

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

describe('PS UXP core classifier & zip packer', () => {
  it('正确转换 Photoshop 渐变角度（含 reverse）与投影方向并过滤禁用内阴影', () => {
    const stops = [
      { color: { r: 254, g: 157, b: 1 }, position: 0 },
      { color: { r: 255, g: 87, b: 51 }, position: 1 },
    ];
    expect(psGradientToCss({ type: 'linear', angle: 0, stops })).toBe(
      'linear-gradient(90deg, #fe9d01 0%, #ff5733 100%)'
    );
    expect(psGradientToCss({ type: 'linear', angle: -90, stops })).toBe(
      'linear-gradient(180deg, #fe9d01 0%, #ff5733 100%)'
    );
    expect(psGradientToCss({ type: 'linear', angle: 90, reverse: true, stops })).toBe(
      'linear-gradient(180deg, #fe9d01 0%, #ff5733 100%)'
    );
    expect(psGradientToCss({ type: 'radial', angle: 90, stops })).toBe(
      'radial-gradient(circle, #fe9d01 0%, #ff5733 100%)'
    );
    expect(psGradientToCss({ type: 'radial', angle: 90, reverse: true, stops })).toBe(
      'radial-gradient(circle, #ff5733 0%, #fe9d01 100%)'
    );

    expect(
      psShadowToCss([
        {
          inset: false,
          enabled: true,
          angle: 90,
          distance: 4,
          blur: 8,
          color: { r: 0, g: 0, b: 0 },
          opacity: 0.12,
          blendMode: 'normal',
        },
        {
          inset: true,
          enabled: false,
          angle: 90,
          distance: 4,
          blur: 8,
          color: { r: 0, g: 0, b: 0 },
          opacity: 0.35,
        },
        {
          inset: true,
          enabled: true,
          angle: 90,
          distance: 4,
          blur: 8,
          color: { r: 0, g: 0, b: 0 },
          opacity: 0.35,
          blendMode: 'multiply',
        },
      ])
    ).toBe('0px 4px 8px 0px rgba(0,0,0,0.12)');
  });

  it('将文字、纯圆角卡片与复杂插画组/椭圆徽章精准分流：不拆碎插画、不把椭圆变方块、压字圆底照常导出', () => {
    const board: RawPsArtboard = {
      id: 100,
      slug: 'board-01',
      title: '法人信息1',
      bounds: { left: 100, top: 200, right: 850, bottom: 1747 },
      layers: [
        // 1. 纯圆角矩形卡片（带四角圆角）→ boxes
        {
          id: 1,
          name: '卡片底',
          kind: 'shape',
          visible: true,
          opacity: 1,
          blendMode: 'normal',
          bounds: { left: 124, top: 491, right: 826, bottom: 860 },
          shapeType: 'roundedRect',
          radii: [24, 24, 0, 0],
          fillColor: { r: 251, g: 252, b: 254 },
          stroke: { width: 1, color: { r: 232, g: 235, b: 244 } },
        },
        // 2. 椭圆步骤圆底（被文字 "2" 覆盖）→ plannedAssets（导出前文字会被隐藏，绝不丢底圆）
        {
          id: 2,
          name: '椭圆 2',
          kind: 'shape',
          visible: true,
          opacity: 1,
          blendMode: 'normal',
          bounds: { left: 373, top: 385, right: 405, bottom: 417 },
          shapeType: 'ellipse',
          fillColor: { r: 0, g: 123, b: 255 },
        },
        // 3. 文字 "2"（含 \r 换行测试）→ texts + hiddenTextLayerIds
        {
          id: 3,
          name: '步骤数字',
          kind: 'text',
          visible: true,
          opacity: 1,
          blendMode: 'normal',
          bounds: { left: 383, top: 392, right: 395, bottom: 410 },
          text: {
            text: '2',
            fontSize: 24,
            fontFamily: 'Alibaba PuHuiTi',
            fontWeight: 500,
            color: { r: 255, g: 255, b: 255 },
            align: 'center',
          },
        },
        // 4. 身份证人像插画组（含多个矢量部件、无文字）→ 折叠为单个 illustration 透明 PNG 资产
        {
          id: 4,
          name: '人像插画',
          kind: 'group',
          visible: true,
          opacity: 1,
          blendMode: 'normal',
          bounds: { left: 316, top: 643, right: 394, bottom: 716 },
          children: [
            {
              id: 41,
              name: '头发',
              kind: 'shape',
              visible: true,
              opacity: 1,
              blendMode: 'normal',
              bounds: { left: 335, top: 643, right: 376, bottom: 670 },
              shapeType: 'path',
              fillColor: { r: 25, g: 35, b: 61 },
            },
            {
              id: 42,
              name: '脸部',
              kind: 'shape',
              visible: true,
              opacity: 1,
              blendMode: 'normal',
              bounds: { left: 334, top: 649, right: 375, bottom: 685 },
              shapeType: 'path',
              fillColor: { r: 254, g: 217, b: 207 },
            },
          ],
        },
        // 5. 含文字的按钮组 → 拆开保留文字和背景，不把文字烤进图片
        {
          id: 5,
          name: '底部按钮组',
          kind: 'group',
          visible: true,
          opacity: 1,
          blendMode: 'normal',
          bounds: { left: 124, top: 1599, right: 826, bottom: 1691 },
          children: [
            {
              id: 51,
              name: '按钮底',
              kind: 'shape',
              visible: true,
              opacity: 1,
              blendMode: 'normal',
              bounds: { left: 124, top: 1599, right: 826, bottom: 1691 },
              shapeType: 'roundedRect',
              radii: [46, 46, 46, 46],
              fillColor: { r: 0, g: 123, b: 255 },
            },
            {
              id: 52,
              name: '按钮文字',
              kind: 'text',
              visible: true,
              opacity: 1,
              blendMode: 'normal',
              bounds: { left: 430, top: 1631, right: 522, bottom: 1662 },
              text: { text: '下一步\r确认', fontSize: 32, color: { r: 255, g: 255, b: 255 } },
            },
          ],
        },
        // 6. 隐藏图层 → 彻底忽略
        {
          id: 6,
          name: '隐藏参考线',
          kind: 'shape',
          visible: false,
          opacity: 1,
          blendMode: 'normal',
          bounds: { left: 100, top: 200, right: 850, bottom: 250 },
          shapeType: 'rect',
          fillColor: { r: 255, g: 0, b: 0 },
        },
      ],
    };

    const result = classifyArtboard(board);
    expect(result.width).toBe(750);
    expect(result.height).toBe(1547);
    expect(result.hiddenTextLayerIds).toEqual([3, 52]);
    expect(result.texts).toHaveLength(2);
    expect(result.texts[0]).toMatchObject({ text: '2', x: 283, y: 192 });
    expect(result.texts[1]).toMatchObject({ text: '下一步\n确认' });
    expect(result.boxes).toHaveLength(2);
    expect(result.boxes[0]).toMatchObject({
      x: 24,
      y: 291,
      radii: [24, 24, 0, 0],
    });
    expect(result.plannedAssets).toHaveLength(2);
    expect(result.plannedAssets[0]).toMatchObject({
      layerIds: [2],
      x: 273,
      y: 185,
      w: 32,
      h: 32,
    });
    expect(result.plannedAssets[1]).toMatchObject({
      layerIds: [4],
      name: '人像插画',
      kind: 'illustration',
    });

    const tokens = summarizeBoardTokens([result]);
    expect(tokens.colors.map((c) => c.hex)).toContain('#007bff');
    expect(tokens.fontSizes).toEqual([24, 32]);
    expect(tokens.radii).toEqual([24, 46]);
  });

  it('打包生成的 .psvet 可直接通过 CodeKiln parsePsHandoffArchive 校验并自动去重相同素材字节', () => {
    const board: RawPsArtboard = {
      id: 1,
      slug: 'board-01',
      title: '货源大厅',
      bounds: { left: 0, top: 0, right: 750, bottom: 1547 },
      layers: [
        {
          id: 10,
          name: 'icon_wechat_1',
          kind: 'smartObject',
          visible: true,
          opacity: 1,
          blendMode: 'normal',
          bounds: { left: 648, top: 456, right: 702, bottom: 510 },
        },
        {
          id: 11,
          name: 'icon_wechat_2',
          kind: 'smartObject',
          visible: true,
          opacity: 1,
          blendMode: 'normal',
          bounds: { left: 648, top: 800, right: 702, bottom: 854 },
        },
      ],
    };
    const classified = classifyArtboard(board);
    expect(classified.plannedAssets).toHaveLength(2);

    const exportedAssets = new Map<string, Uint8Array>();
    for (const plan of classified.plannedAssets) {
      exportedAssets.set(plan.exportId, PNG);
    }

    const zipBytes = buildPsvetPackage({
      name: '香仓-易化宝-小程序',
      psVersion: '25.0.0',
      pluginVersion: '0.1.0',
      scale: 2,
      boards: [{ board: classified, previewPng: PNG, exportedAssets }],
    });

    const parsed = parsePsHandoffArchive(zipBytes);
    expect(parsed.name).toBe('香仓-易化宝-小程序');
    expect(parsed.scale).toBe(2);
    expect(parsed.boards).toHaveLength(1);
    expect(parsed.assets.size).toBe(1); // Two identical PNGs deduplicated into 1 asset!
    expect(parsed.specs.get('board-01')?.assets).toHaveLength(2);
  });

  it('解析 CodeKiln 一键复制的连接串并验证 ZIP 空目录/UTF-8 文件名', () => {
    expect(parseConnectionString('http://192.168.1.8:49200#ck-1234abcd')).toEqual({
      url: 'http://192.168.1.8:49200',
      token: 'ck-1234abcd',
    });
    expect(parseConnectionString('http://127.0.0.1:49200/')).toEqual({
      url: 'http://127.0.0.1:49200',
      token: '',
    });
    const zip = createZip([{ name: 'manifest.json', data: encodeUtf8('{}') }]);
    expect(zip.byteLength).toBeGreaterThan(22);

    // Verify pure-JS UTF-8 fallback produces identical bytes to TextEncoder (including Chinese & emoji)
    const saved = globalThis.TextEncoder;
    const sample = '香仓-易化宝-小程序 🚀';
    const expected = new saved().encode(sample);
    try {
      (globalThis as { TextEncoder?: unknown }).TextEncoder = undefined;
      expect(encodeUtf8(sample)).toEqual(expected);
    } finally {
      (globalThis as { TextEncoder?: unknown }).TextEncoder = saved;
    }
  });

  it('UXP manifestVersion 5 严格满足 3P host 对象格式、minVersion >= 23.3.0 且与 package.json 版本一致', () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      version: string;
    };
    const manifest = JSON.parse(readFileSync(path.join(root, 'public/manifest.json'), 'utf8')) as {
      manifestVersion: number;
      version: string;
      host: { app: string; minVersion: string; data?: { apiVersion?: number } };
    };
    expect(manifest.manifestVersion).toBe(5);
    expect(manifest.version).toBe(pkg.version);
    expect(Array.isArray(manifest.host)).toBe(false);
    expect(manifest.host.app).toBe('PS');
    expect(manifest.host.data?.apiVersion).toBe(2);
    const [major, minor] = (manifest.host.minVersion ?? '0.0.0').split('.').map(Number);
    expect(major > 23 || (major === 23 && minor >= 3)).toBe(true);
  });

  it('safeCloseWithoutSaving 兼容 PS UXP API v2 同步返回 void 与异步 Promise 拒绝，formatErrorMessage 能提取跨 realm 错误与字符串', async () => {
    let syncClosed = false;
    await expect(
      safeCloseWithoutSaving({
        closeWithoutSaving() {
          syncClosed = true;
          return undefined;
        },
      })
    ).resolves.toBeUndefined();
    expect(syncClosed).toBe(true);

    await expect(
      safeCloseWithoutSaving({
        closeWithoutSaving() {
          return Promise.reject(new Error('already closed'));
        },
      })
    ).resolves.toBeUndefined();

    await expect(
      safeCloseWithoutSaving({
        closeWithoutSaving() {
          throw new Error('sync close error');
        },
      })
    ).resolves.toBeUndefined();

    await expect(safeCloseWithoutSaving(null)).resolves.toBeUndefined();

    expect(formatErrorMessage(new Error('boom'), 'fallback')).toBe('boom');
    expect(formatErrorMessage({ message: 'cross-realm UXP error' }, 'fallback')).toBe(
      'cross-realm UXP error'
    );
    expect(formatErrorMessage('plain string rejection', 'fallback')).toBe('plain string rejection');
    expect(formatErrorMessage({}, 'fallback')).toBe('fallback');
    expect(formatErrorMessage(null, 'fallback')).toBe('fallback');

    expect(extractBatchPlayError([{ _obj: 'error', message: 'Cannot save PNG' }])).toBe(
      'Cannot save PNG'
    );
    expect(extractBatchPlayError([{ _obj: 'save' }])).toBeNull();
  });
});
