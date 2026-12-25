import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformWithEsbuild } from 'vite';
import { describe, expect, it } from 'vitest';
import { moonvyFrame } from './moonvyLayers';

const frame = {
  title: '大厅',
  width: 750,
  height: 1547,
  original: 'original-1.png',
  slices: new Map([['hash', 'slice-1.png']]),
};
const rect = { x: 306, y: 103, w: 139, h: 35 };
const page = { type: 'group', isFrame: true, rect: { x: 0, y: 0, w: 750, h: 1547 } };
const fill = { type: 'color', color: { r: 51, g: 51, b: 51 }, opacity: 1, visible: true };
const text = { type: 'text', rect, textbox: { text: '货源大厅' } };
const slice = { type: 'group', rect, slices: { base: { id: 'hash' }, max: { id: 'other' } } };

function convert(...children: unknown[]) {
  return moonvyFrame({ ...frame, genome: { pages: [{ ...page, children }] } });
}

// 用设计引擎同款编译器和 React 检查实际 DOM；本地图片模块只返回其路径，不读磁盘。
async function render(source: string) {
  const { code } = await transformWithEsbuild(source, 'frame.tsx', {
    loader: 'tsx',
    jsx: 'automatic',
    format: 'cjs',
    sourcemap: false,
  });
  const element = runInNewContext(`${code}\nmodule.exports.default()`, {
    module: {},
    require: (id: string) => (id === 'react/jsx-runtime' ? jsx : id),
  });
  const html = renderToStaticMarkup(element);
  return parseHTML(`<main>${html}</main>`).document.querySelector<HTMLElement>('main > div')!;
}

describe('Moonvy 标注转画框', () => {
  it('分组内的文字仍是画板绝对坐标，隐藏组和整页像素层不重复绘制文字', async () => {
    const segment = {
      start: 0,
      end: 4,
      fills: [fill],
      fontName: { family: 'Alibaba PuHuiTi', style: 'Medium' },
      fontSize: 36,
      fontWeight: 500,
      lineHeight: { unit: 'px', value: 37 },
      letterSpacing: { unit: 'px', value: 1 },
    };
    const textbox = { ...text.textbox, align: 'center', autoResizeBox: 'all', segments: [segment] };
    const result = convert(
      { type: 'layer', _psKind: 'pixel', rect: page.rect },
      { type: 'group', rect, children: [{ ...text, textbox }] },
      { type: 'group', blend: { visible: false }, children: [text] }
    );
    expect(result).toMatchObject({ textCount: 1, layerCount: 1, sliceCount: 0 });
    expect(result.source).toContain(
      'export const frame = { width: 750, height: 1547, title: "大厅", radius: 0 }'
    );
    expect(result.source).not.toContain(frame.original);
    const root = await render(result.source);
    expect(root.textContent).toBe('货源大厅');
    const css = root.firstElementChild!.getAttribute('style')!;
    for (const style of [
      'left:306px',
      'top:103px',
      'text-align:center',
      'font-size:36px',
      'Alibaba PuHuiTi',
      'font-weight:500',
      'line-height:37px',
      'letter-spacing:1px',
      '51,51,51',
    ]) {
      expect(css.replaceAll(', ', ',')).toContain(style);
    }
  });

  it('多段样式保留原文和空隙，不重复输出相交区间', async () => {
    const segments = [
      { start: 0, end: 2, fontSize: 20 },
      { start: 1, end: 3, fontSize: 16 },
    ];
    const root = await render(convert({ ...text, textbox: { ...text.textbox, segments } }).source);
    expect(root.textContent).toBe('货源大厅');
    expect(root.innerHTML).toContain('font-size:20px');
    expect(root.innerHTML).toContain('font-size:16px');
  });

  it('切图组内有可见文字时保留文字和独立图标，不叠加含字切图或原图', async () => {
    const panel = { ...slice, rect: page.rect, slices: { base: { id: 'panel' } } };
    const icon = { ...slice, rect: { x: 10, y: 10, w: 40, h: 40 } };
    const children = [icon, { ...panel, type: 'component', children: [text] }];
    const result = moonvyFrame({
      ...frame,
      slices: new Map([...frame.slices, ['panel', 'panel.png']]),
      genome: { pages: [{ ...page, children: [{ ...panel, children }] }] },
    });
    expect(result).toMatchObject({ textCount: 1, sliceCount: 1, layerCount: 2 });
    expect(result.source).not.toContain('panel.png');
    expect(result.source).not.toContain(frame.original);
    const root = await render(result.source);
    expect(root.firstElementChild?.getAttribute('src')).toBe('../assets/slice-1.png');
    expect(root.lastElementChild?.textContent).toBe('货源大厅');
  });

  it('隐藏或不可用文字不阻止整组切图，图标分组复用切图，缺失时保留子层', async () => {
    const hidden = [
      { ...text, blend: { visible: false } },
      { type: 'group', blend: { opacity: 0 }, children: [text] },
      { ...text, rect: { ...rect, x: -500 } },
      { ...text, rect: { ...rect, w: 0 } },
      { ...text, textbox: { text: '   ' } },
    ];
    const result = convert(
      { ...slice, children: hidden },
      { ...slice, type: 'component', children: [{ type: 'layer', rect, fills: [fill] }] },
      { ...slice, slices: { max: { id: 'hash' } }, children: [text] }
    );
    expect(result).toMatchObject({ textCount: 1, sliceCount: 2, layerCount: 3 });
    expect(result.source.match(/from ['"]\.\.\/assets\/slice-1\.png['"]/g)).toHaveLength(1);
    const root = await render(result.source);
    expect(root.querySelectorAll('img[src="../assets/slice-1.png"]')).toHaveLength(2);
    expect(root.lastElementChild?.textContent).toBe('货源大厅');
  });

  it('保留画板底色以及可编辑的渐变、圆角、内描边和阴影', async () => {
    const stops = [
      { color: fill.color, position: 0.69 },
      { color: { r: 210, g: 231, b: 255 }, position: 1 },
    ];
    const layer = {
      type: 'layer',
      rect,
      borderRadius: 32,
      fills: [{ type: 'gradient', gradient: { type: 'linear', angle: 0, stops } }],
      strokes: [{ fills: [fill], w: 2, align: 'inside' }],
      effects: [
        {
          type: 'shadow',
          offsetX: 0,
          offsetY: 3,
          blur: 7,
          spread: 0,
          inset: true,
          color: { ...fill.color, alpha: 35 },
        },
      ],
    };
    const { source } = moonvyFrame({
      ...frame,
      genome: { pages: [{ ...page, fills: [fill], children: [layer] }] },
    });
    const root = await render(source);
    expect(root.getAttribute('style')).toContain('background');
    const css = root.firstElementChild!.getAttribute('style');
    for (const part of [
      'linear-gradient(',
      '69%',
      'border-radius:32px',
      '2px solid',
      'inset 0px 3px 7px 0px',
      '0.35',
    ]) {
      expect(css).toContain(part);
    }
  });

  it('无法还原的像素层只露出原图对应区域，不能受图片 max-width 限制缩小', async () => {
    const { source, layerCount } = convert(
      { type: 'layer', _psKind: 'pixel', rect: { x: 16, y: 23, w: 90, h: 30 } },
      text
    );
    expect(layerCount).toBe(2);
    const root = await render(source);
    const image = root.querySelector('img')!;
    expect(image.getAttribute('src')).toBe('../assets/original-1.png');
    const bounds = (s: CSSStyleDeclaration) => [s.left, s.top, s.width, s.height];
    const clip = image.parentElement!.style;
    expect(clip.overflow).toBe('hidden');
    expect(bounds(clip)).toEqual(['16px', '23px', '90px', '30px']);
    expect(image.style.maxWidth).toBe('none');
    expect(bounds(image.style)).toEqual(['-16px', '-23px', '750px', '1547px']);
  });

  // 真实 PSD：fills 记录了图标颜色，却没有描述其轮廓。直接填色会把整条状态栏涂黑。
  it('无切图的智能对象、图标和椭圆只裁剪原图，不额外填充外接矩形', async () => {
    const solid = { type: 'layer', _psKind: 'solidColor', fills: [fill] };
    const status = { x: 11, y: 8, w: 727, h: 20 };
    const icons = ['icon_home_selected 853', 'icon_more 1', 'icon_fn', '椭圆 1', '椭圆 2'];
    const result = convert(
      { ...solid, _psKind: 'smartObject', name: 'Path', rect: status },
      ...icons.map((name, i) => ({ ...solid, name, rect: { x: i * 50, y: 50, w: 40, h: 40 } }))
    );
    const root = await render(result.source);
    const images = root.querySelectorAll('img[src="../assets/original-1.png"]');
    expect(images).toHaveLength(6);
    expect(images[0].parentElement!.style.width).toBe('727px');
    expect(images[0].parentElement!.style.height).toBe('20px');
    expect(root.children).toHaveLength(6);
    expect(root.innerHTML).not.toContain('background');
    expect(result).toMatchObject({ layerCount: 6, sliceCount: 0 });
  });

  it('与文字局部相交或完全覆盖的裁剪均跳过，贴边不相交的图标仍可见', async () => {
    const icon = { type: 'layer', _psKind: 'solidColor', name: 'Icon-42', fills: [fill] };
    const edge = { x: rect.x - 20, y: rect.y, w: 20, h: 20 };
    const result = convert(
      { ...icon, rect: edge },
      { ...icon, rect: { ...edge, w: 21 } },
      text,
      { ...icon, rect },
      { type: 'layer', _psKind: 'pixel', rect: { ...edge, w: 26 } }
    );
    const root = await render(result.source);
    expect(result).toMatchObject({ textCount: 1, layerCount: 2 });
    expect(root.textContent).toBe('货源大厅');
    expect(root.querySelectorAll('img')).toHaveLength(1);
    expect(root.querySelector('img')!.parentElement!.style.width).toBe('20px');
  });

  it('有切图的智能对象优先用切图，普通小矩形与描边仍是独立样式', async () => {
    const solid = { type: 'layer', rect: { x: 0, y: 0, w: 16, h: 16 }, _psKind: 'solidColor' };
    const result = convert(
      { ...solid, _psKind: 'smartObject', fills: [fill], slices: slice.slices },
      { ...solid, name: '矩形 2', fills: [fill] },
      { ...solid, name: 'Rectangle 1', strokes: [{ w: 1, fills: [fill] }] }
    );
    const root = await render(result.source);
    expect(result.source).not.toContain(frame.original);
    expect(root.querySelector('img')?.getAttribute('src')).toBe('../assets/slice-1.png');
    expect(root.children[1].getAttribute('style')).toContain('background:rgb');
    expect(root.children[2].getAttribute('style')).toContain('border:1px solid');
  });

  it('空标注、坏几何、不可见或只有画板底色时只显示原图，不算还原图层', async () => {
    const children = [
      null,
      1,
      { ...text, rect: { ...rect, h: NaN } },
      { ...text, blend: { opacity: 0 } },
    ];
    for (const genome of [null, { pages: [{ ...page, fills: [fill], children }] }]) {
      const result = moonvyFrame({ ...frame, genome });
      expect(result).toMatchObject({ textCount: 0, sliceCount: 0, layerCount: 0 });
      const root = await render(result.source);
      expect(root.querySelector('img')?.getAttribute('src')).toBe('../assets/original-1.png');
      expect(root.textContent).toBe('');
    }
  });

  it('一个画框只还原与切图相同的首个画板，不把其他页叠在上面', () => {
    const pages = [
      { ...page, children: [text] },
      { ...page, children: [slice] },
    ];
    const result = moonvyFrame({ ...frame, genome: { pages } });
    expect(result).toMatchObject({ textCount: 1, layerCount: 1, sliceCount: 0 });
    expect(result.source).not.toContain('slice-1.png');
  });

  it('文字只作为字符串呈现；不信任名称、样式、图片路径或扩展名', async () => {
    const value = `"}</div></script><img src={oops}/>\n\${1 + 2}`;
    const evil = 'url(https://evil.invalid)';
    const textbox = {
      text: value,
      align: evil,
      segments: [{ fontName: { family: evil }, fontSize: evil, textDecoration: evil }],
    };
    const genome = { pages: [slice, { ...text, name: evil, textbox }] };
    for (const file of [
      '../evil.png',
      'a\\evil.png',
      `evil'.png`,
      'evil.tsx',
      'https://evil.invalid/a.png',
    ]) {
      const { source } = moonvyFrame({
        ...frame,
        title: value,
        original: file,
        slices: new Map([['hash', file]]),
        genome,
      });
      expect(source).not.toMatch(/evil|<\/script>/);
      const root = await render(source);
      expect(root.textContent).toBe(value);
      expect(root.querySelector('img')).toBeNull();
    }
  });

  it('递归和超量输入有上限，截断后仍是完整 TSX', async () => {
    const cycle = { ...slice, children: [] as unknown[] };
    cycle.children.push(cycle);
    const large = { ...text, textbox: { text: '汉'.repeat(100_000) } };
    const result = convert(cycle, text, ...Array(5000).fill(large));
    expect(result.textCount).toBeGreaterThan(0);
    expect(Buffer.byteLength(result.source)).toBeLessThanOrEqual(1024 * 1024);
    expect((await render(result.source)).textContent).toContain('货源大厅');
    expect(convert(...Array(10_000).fill(text)).textCount).toBeLessThan(10_000);
  });
});
