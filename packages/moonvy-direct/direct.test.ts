import { parsePsHandoffArchive } from '@shared/design/psHandoff';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as handoff from './handoff';
import * as transport from './transport';

const png = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  )
);
const rect = { x: 24, y: 60, w: 48, h: 48 };
type FixtureLayer = handoff.Board['genome']['pages'][number] & {
  id?: number;
  slices?: { noSize?: boolean; max?: { id: string } };
  children?: FixtureLayer[];
};
const board = (children: FixtureLayer[]) => ({
  title: '找车',
  width: 750,
  height: 1547,
  x: 850,
  y: 0,
  genome: {
    pages: [{ isFrame: true, snapshot: 'full', snapshotPreview: 'tiny', children }],
    images: { full: { data: png }, icon: { data: png.buffer }, tiny: { data: new Uint8Array(2) } },
    meta: { filePath: '/private/source.psd' },
  },
});
const make = (children: FixtureLayer[]) =>
  handoff.createHandoff({ name: '测试', scale: 2, boards: [board(children)] });
const slice = {
  id: 1,
  rect,
  name: '头像',
  slices: { base: { id: 'icon' }, max: { id: 'larger' } },
};

describe('Moonvy Genome → CodeKiln', () => {
  it('使用整板快照、原版切图与画板局部坐标，不按名称或图形重新切图', () => {
    const { bytes, sliceCount } = make([
      { ...slice, slices: { ...slice.slices, noSize: false } },
      { name: 'icon_extra', rect },
      { blend: { visible: false }, children: [slice] },
      { blend: { opacity: 0.5 }, children: [{ ...slice, id: 2, rect: { ...rect, y: 140 } }] },
    ]);
    const parsed = parsePsHandoffArchive(bytes);
    expect(sliceCount).toBe(2);
    expect(parsed.previews.get('board-01')).toEqual(png);
    expect(parsed.boards[0]).toMatchObject({ x: 850, width: 750, assetCount: 2 });
    expect(parsed.specs.get('board-01')?.assets).toMatchObject([
      { name: '头像', ...rect },
      { name: '头像', x: 24, y: 140, opacity: 0.5 },
    ]);
    expect(parsed.assets.size).toBe(1);
    expect(Buffer.from(bytes).includes('/private/source.psd')).toBe(false);
  });

  it('保留文字、字号、颜色、容器圆角，文本框不重复累加父坐标', () => {
    const fills = [{ type: 'color', color: { r: 32, g: 48, b: 128, alpha: 100 } }];
    const { bytes } = make([
      {
        rect,
        fills,
        borderRadius: 8,
        children: [
          {
            name: '标题',
            type: 'text',
            rect,
            textbox: {
              text: '找车',
              align: 'center',
              segments: [
                {
                  fontSize: 30,
                  fontName: { family: '宋体' },
                  fontWeight: 600,
                  fills,
                  lineHeight: { unit: 'px', value: 36 },
                },
              ],
            },
          },
        ],
      },
    ]);
    const spec = parsePsHandoffArchive(bytes).specs.get('board-01');
    expect(spec?.texts).toMatchObject([
      {
        text: '找车',
        color: '#203080',
        fontSize: 30,
        fontWeight: 600,
        fontFamily: '宋体',
        align: 'center',
        lineHeight: 36,
        ...rect,
      },
    ]);
    expect(spec?.boxes).toMatchObject([{ fill: '#203080', radii: [8, 8, 8, 8] }]);
  });

  it('缺失标记图、无效边界、损坏图片或超出接收端规格时拒绝整批交付', () => {
    expect(() => make([{ ...slice, slices: { base: { id: 'missing' } } }])).toThrow(/头像/);
    expect(() => make([{ ...slice, rect: { ...rect, w: 0 } }])).toThrow(/头像/);
    expect(() => make([{ ...slice, slices: { base: { id: 'tiny' } } }])).toThrow(/头像/);
    expect(() => make(Array(1001).fill(slice))).toThrow(/1000/);
  });
});

describe('CodeKiln 直传', () => {
  afterEach(() => vi.unstubAllGlobals());
  const token = 'ck-123456abcdef';
  it('只接受复制的本机/私网连接串，拒绝重定向和伪造接收端', async () => {
    const fetcher = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetcher);
    for (const host of [
      'moonvy.com',
      '8.8.8.8',
      '127.0.0.1@other',
      '010.0.0.1',
      '192.168.1.999',
      '192.168.1.2:42/path',
    ]) {
      await expect(transport.sendHandoff(`http://${host}:3300#${token}`, png)).rejects.toThrow();
    }
    expect(fetcher).not.toHaveBeenCalled();
    await expect(transport.sendHandoff(`http://192.168.1.8:3000#${token}`, png)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      'http://192.168.1.8:3000/health',
      expect.objectContaining({ redirect: 'error' })
    );
    expect(JSON.stringify(fetcher.mock.calls)).not.toContain(token);
  });
});
