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

  // 月维 PSD 的「新增承运商」按钮：填充透明，但轮廓仍有独立描边。
  const buttonOutline = {
    type: 'layer',
    _psKind: 'solidColor',
    name: '矩形 553',
    rect: { x: 48, y: 1412, w: 656, h: 94 },
    blend: { visible: true, opacity: 0 },
    fills: [{ ...fill, color: { r: 241, g: 245, b: 248 } }],
    borderRadius: 46,
    strokes: [{ fills: [fill], w: 1, align: 'center' }],
  };

  it('可见 PSD 形状填充为零时保留按钮描边、圆角、图标和可编辑文字，不回贴原图', async () => {
    const result = convert({
      type: 'group',
      rect: buttonOutline.rect,
      children: [
        buttonOutline,
        { type: 'text', rect: { x: 325, y: 1443, w: 156, h: 31 }, textbox: { text: '新增承运商' } },
        { ...slice, rect: { x: 269, y: 1439, w: 40, h: 40 } },
      ],
    });
    expect(result).toMatchObject({ layerCount: 3, textCount: 1, sliceCount: 1 });
    expect(result.source).not.toContain(frame.original);
    const root = await render(result.source);
    const css = root.children[0].getAttribute('style')!;
    expect(css).toContain('border:1px solid rgb(51,51,51)');
    expect(css).toContain('border-radius:46px');
    expect(css).toContain('box-sizing:border-box');
    expect(css).not.toMatch(/background|opacity/);
    expect(root.children[1].textContent).toBe('新增承运商');
    expect(root.children[2].getAttribute('src')).toBe('../assets/slice-1.png');
  });

  it('透明形状仅保留描边并继承父组透明度，不恢复填充、阴影或切图', async () => {
    const child = {
      ...buttonOutline,
      _psKind: 'gradientFill',
      effects: [{ type: 'shadow', color: fill.color, blur: 4 }],
      slices: slice.slices,
      strokes: [{ w: 2, align: 'outside', dash: [4, 4], fills: [fill] }],
    };
    const result = convert({ type: 'group', blend: { opacity: 0.6 }, children: [child] });
    const root = await render(result.source);
    const css = root.firstElementChild!.getAttribute('style')!;
    expect(css).toContain('outline:2px dashed rgb(51,51,51)');
    expect(css).toContain('opacity:0.6');
    expect(css).not.toMatch(/background|shadow/);
    expect(root.querySelector('img')).toBeNull();
  });

  it('隐藏层、透明父组、无效描边和非 PSD 形状不能因描边兜底重新出现', async () => {
    const stroke = buttonOutline.strokes[0];
    const result = convert(
      text,
      { ...buttonOutline, visible: false },
      { ...buttonOutline, blend: { visible: false, opacity: 0 } },
      { ...buttonOutline, type: 'group', children: [buttonOutline, text] },
      { ...buttonOutline, _psKind: 'pixel' },
      { ...buttonOutline, _psKind: undefined },
      { ...buttonOutline, blend: undefined, opacity: 0 },
      { ...buttonOutline, strokes: [] },
      { ...buttonOutline, strokes: [{ ...stroke, visible: false }] },
      { ...buttonOutline, strokes: [{ ...stroke, opacity: 0 }] },
      { ...buttonOutline, strokes: [{ ...stroke, w: 0 }] },
      { ...buttonOutline, strokes: [{ ...stroke, fills: [{ ...fill, visible: false }] }] }
    );
    const root = await render(result.source);
    expect(root.children).toHaveLength(1);
    expect(root.textContent).toBe('货源大厅');
    expect(result.source).not.toContain(frame.original);
  });

  it('完全透明的描边不计作还原层，也不阻止后续有效描边', async () => {
    const invisible = { w: 1, fills: [{ ...fill, color: { ...fill.color, alpha: 0 } }] };
    const empty = convert({ ...buttonOutline, strokes: [invisible] });
    expect(empty.layerCount).toBe(0);
    expect((await render(empty.source)).querySelector('img')?.getAttribute('src')).toBe(
      '../assets/original-1.png'
    );
    const result = convert({
      ...buttonOutline,
      strokes: [invisible, { w: 2, opacity: 0.5, fills: [fill] }],
    });
    expect((await render(result.source)).innerHTML).toContain(
      'border:2px solid rgba(51,51,51,0.5)'
    );
  });

  it('补出的按钮轮廓不参与插图判定，不把带文字的按钮合并为静态切图', async () => {
    const bounds = { x: 270, y: 88, w: 220, h: 64 };
    const result = convert({
      ...slice,
      rect: bounds,
      children: [
        { ...buttonOutline, rect: bounds },
        text,
        ...[276, 282, 288].map((x) => ({
          type: 'layer',
          rect: { x, y: 116, w: 4, h: 4 },
          fills: [fill],
        })),
      ],
    });
    const root = await render(result.source);
    expect(root.textContent).toBe('货源大厅');
    expect(root.querySelector('img')).toBeNull();
    expect(root.innerHTML).toContain('border-radius:46px');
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

  it('渐变直接使用月维 CSS 角度并支持径向渐变、多填充叠色、四角圆角数组与虚线描边', async () => {
    const stops = [
      { color: { r: 254, g: 157, b: 1 }, position: 0 },
      { color: { r: 255, g: 87, b: 51 }, position: 1 },
    ];
    const overlay = { type: 'color', color: { r: 0, g: 123, b: 255 }, opacity: 1, visible: true };
    const result = convert(
      {
        type: 'layer',
        rect: { x: 0, y: 0, w: 750, h: 200 },
        borderRadius: [24, 24, 0, 0],
        fills: [
          { type: 'gradient', gradient: { type: 'linear', angle: 180, onlyAngle: true, stops } },
        ],
      },
      {
        type: 'layer',
        rect: { x: 24, y: 220, w: 300, h: 60 },
        borderRadius: [16, 16, 16, 16],
        fills: [
          {
            type: 'gradient',
            gradient: {
              type: 'linear',
              angle: 0,
              onlyAngle: false,
              from: { x: 0, y: 0 },
              to: { x: 1, y: 0 },
              stops,
            },
          },
        ],
        strokes: [{ w: 2, align: 'inside', dash: [4, 4], fills: [fill] }],
      },
      {
        type: 'layer',
        rect: { x: 24, y: 300, w: 120, h: 120 },
        borderRadius: [-1, 0, 0, 0],
        fills: [{ type: 'gradient', gradient: { type: 'radial', stops } }],
      },
      {
        type: 'layer',
        rect: { x: 200, y: 300, w: 100, h: 40 },
        fills: [fill, overlay],
      }
    );
    const root = await render(result.source);
    const s0 = root.children[0].getAttribute('style')!;
    const s1 = root.children[1].getAttribute('style')!;
    const s2 = root.children[2].getAttribute('style')!;
    const s3 = root.children[3].getAttribute('style')!;
    expect(s0).toContain('linear-gradient(180deg');
    expect(s0).toContain('border-radius:24px 24px 0px 0px');
    expect(s1).toContain('linear-gradient(90deg');
    expect(s1).toContain('border-radius:16px');
    expect(s1).toContain('2px dashed');
    expect(s2).toContain('radial-gradient(');
    expect(s2).not.toContain('border-radius');
    expect(s3.replaceAll(', ', ',')).toContain('rgb(0,123,255)');
  });

  it('过滤 PS 插件泄漏的默认未启用黑色内阴影，保留真实内发光与非 PS 内阴影', async () => {
    const leaked = {
      type: 'shadow',
      inset: true,
      offsetX: 0,
      offsetY: 4,
      blur: 8,
      spread: 0,
      color: { r: 0, g: 0, b: 0, alpha: 35 },
      visible: true,
    };
    const drop = {
      type: 'shadow',
      offsetX: 0,
      offsetY: -4,
      blur: 6,
      spread: 0,
      color: { r: 229, g: 229, b: 229, alpha: 75 },
      visible: true,
    };
    const glow = {
      type: 'shadow',
      inset: true,
      offsetX: 0,
      offsetY: 0,
      blur: 20,
      spread: 0,
      color: { r: 255, g: 255, b: 255, alpha: 100 },
      visible: true,
    };
    const result = convert(
      {
        type: 'layer',
        _psKind: 'solidColor',
        rect: { x: 0, y: 1400, w: 750, h: 126 },
        fills: [fill],
        effects: [drop, leaked],
      },
      {
        type: 'layer',
        _psKind: 'solidColor',
        rect: { x: 48, y: 382, w: 290, h: 192 },
        fills: [fill],
        effects: [glow],
      },
      { type: 'layer', rect: { x: 48, y: 600, w: 200, h: 60 }, fills: [fill], effects: [leaked] }
    );
    const root = await render(result.source);
    expect(root.children[0].getAttribute('style')).toContain('0px -4px 6px 0px');
    expect(root.children[0].getAttribute('style')).not.toContain('inset');
    expect(root.children[1].getAttribute('style')).toContain('inset 0px 0px 20px 0px');
    expect(root.children[2].getAttribute('style')).toContain('inset 0px 4px 8px 0px');
  });

  it('保留含图标符号或示意图装饰字的显式切图，但普通按钮切图仍拆成可编辑文字', async () => {
    const iconSlice = {
      type: 'group',
      name: 'icon_bond',
      rect: { x: 48, y: 983, w: 40, h: 41 },
      slices: { base: { id: 'bond' } },
      children: [
        {
          type: 'layer',
          _psKind: 'solidColor',
          name: '矩形 565',
          rect: { x: 48, y: 983, w: 40, h: 41 },
          strokes: [{ w: 3, fills: [fill] }],
        },
        { type: 'text', rect: { x: 60, y: 992, w: 16, h: 22 }, textbox: { text: '￥' } },
      ],
    };
    const cardSlice = {
      type: 'group',
      name: '行驶证',
      rect: { x: 49, y: 787, w: 290, h: 192 },
      slices: { base: { id: 'license' } },
      children: [
        {
          type: 'layer',
          _psKind: 'solidColor',
          rect: { x: 49, y: 787, w: 290, h: 192 },
          fills: [fill],
        },
        {
          type: 'layer',
          _psKind: 'solidColor',
          rect: { x: 49, y: 787, w: 24, h: 24 },
          strokes: [{ w: 4, fills: [fill] }],
        },
        {
          type: 'layer',
          _psKind: 'solidColor',
          rect: { x: 315, y: 787, w: 24, h: 24 },
          strokes: [{ w: 4, fills: [fill] }],
        },
        {
          type: 'layer',
          _psKind: 'solidColor',
          rect: { x: 49, y: 955, w: 24, h: 24 },
          strokes: [{ w: 4, fills: [fill] }],
        },
        {
          type: 'text',
          rect: { x: 93, y: 835, w: 203, h: 16 },
          textbox: { text: '中华人民共和国机动车行驶证' },
        },
      ],
    };
    const buttonSlice = {
      type: 'group',
      name: '提交按钮',
      rect: { x: 24, y: 1200, w: 220, h: 64 },
      slices: { base: { id: 'btn' } },
      children: [
        {
          type: 'layer',
          _psKind: 'solidColor',
          borderRadius: 32,
          rect: { x: 24, y: 1200, w: 220, h: 64 },
          fills: [fill],
        },
        { type: 'text', rect: { x: 90, y: 1218, w: 80, h: 28 }, textbox: { text: '立即提交' } },
      ],
    };
    const result = moonvyFrame({
      ...frame,
      slices: new Map([
        ['bond', 'bond.png'],
        ['license', 'license.png'],
        ['btn', 'btn.png'],
      ]),
      genome: { pages: [{ ...page, children: [iconSlice, cardSlice, buttonSlice] }] },
    });
    expect(result).toMatchObject({ sliceCount: 2, textCount: 1 });
    expect(result.source).toContain('bond.png');
    expect(result.source).toContain('license.png');
    expect(result.source).not.toContain('btn.png');
    const root = await render(result.source);
    expect(root.textContent).toBe('立即提交');
  });

  it('叠字圆底退回圆形样式不消失，带叠色像素层与形状路径及无字插画组裁剪原图', async () => {
    const step = {
      type: 'group',
      rect: { x: 273, y: 185, w: 32, h: 32 },
      children: [
        {
          type: 'layer',
          _psKind: 'solidColor',
          name: '椭圆 3',
          rect: { x: 273, y: 185, w: 32, h: 32 },
          fills: [fill],
        },
        { type: 'text', rect: { x: 283, y: 192, w: 12, h: 18 }, textbox: { text: '2' } },
      ],
    };
    const pixelOverlay = {
      type: 'layer',
      _psKind: 'pixel',
      name: '我的',
      rect: { x: 587, y: 1441, w: 44, h: 46 },
      fills: [
        {
          type: 'gradient',
          gradient: {
            type: 'linear',
            angle: 180,
            stops: [
              { color: fill.color, position: 0 },
              { color: { r: 0, g: 0, b: 0 }, position: 1 },
            ],
          },
        },
      ],
    };
    const customShape = {
      type: 'layer',
      _psKind: 'solidColor',
      name: '形状 3',
      rect: { x: 234, y: 449, w: 41, h: 36 },
      fills: [fill],
    };
    const roundedShape = {
      type: 'layer',
      _psKind: 'solidColor',
      name: '形状 1',
      rect: { x: 320, y: 449, w: 80, h: 36 },
      borderRadius: 12,
      fills: [fill],
    };
    const idCardGroup = {
      type: 'group',
      name: '身份证1',
      rect: { x: 48, y: 382, w: 160, h: 120 },
      children: [
        {
          type: 'layer',
          _psKind: 'solidColor',
          name: '矩形 13',
          rect: { x: 48, y: 382, w: 160, h: 120 },
          fills: [fill],
        },
        {
          type: 'layer',
          _psKind: 'solidColor',
          name: '矩形 14',
          rect: { x: 48, y: 382, w: 20, h: 20 },
          strokes: [{ w: 4, fills: [fill] }],
        },
        {
          type: 'layer',
          _psKind: 'solidColor',
          name: '矩形 14 拷贝',
          rect: { x: 188, y: 382, w: 20, h: 20 },
          strokes: [{ w: 4, fills: [fill] }],
        },
        {
          type: 'layer',
          _psKind: 'solidColor',
          name: '矩形 15',
          rect: { x: 64, y: 400, w: 128, h: 84 },
          fills: [fill],
        },
        {
          type: 'layer',
          _psKind: 'solidColor',
          name: '矩形 16',
          rect: { x: 74, y: 440, w: 50, h: 8 },
          fills: [fill],
        },
        {
          type: 'layer',
          _psKind: 'solidColor',
          name: '形状 2',
          rect: { x: 140, y: 420, w: 30, h: 30 },
          fills: [fill],
        },
      ],
    };
    const badgeIconGroup = {
      type: 'group',
      name: '始发地',
      rect: { x: 48, y: 307, w: 40, h: 40 },
      children: [
        {
          type: 'layer',
          _psKind: 'solidColor',
          name: 'bg',
          rect: { x: 48, y: 307, w: 40, h: 40 },
          fills: [fill],
        },
        {
          type: 'layer',
          _psKind: 'solidColor',
          name: 'icon_send',
          rect: { x: 56, y: 317, w: 24, h: 21 },
          fills: [fill],
        },
      ],
    };
    const result = convert(
      step,
      pixelOverlay,
      customShape,
      roundedShape,
      idCardGroup,
      badgeIconGroup
    );
    const root = await render(result.source);
    // 椭圆 3 在文字 "2" 背后保留圆形底色
    expect(root.children[0].getAttribute('style')).toContain('border-radius:50%');
    expect(root.children[1].textContent).toBe('2');
    // pixel 叠色、形状 3、身份证1整组、始发地40x40图标组各裁剪 1 次原图，不画成方块
    const crops = root.querySelectorAll('img[src="../assets/original-1.png"]');
    expect(crops).toHaveLength(4);
    // 带 borderRadius 的形状仍按 CSS 圆角矩形渲染
    expect(root.children[4].getAttribute('style')).toContain('border-radius:12px');
  });

  it('弹窗页底层整页智能对象与半透遮罩合并为原图底景，不丢失背景且不二次压暗', async () => {
    const modal = convert(
      { type: 'component', _psKind: 'smartObject', name: 'bg', rect: page.rect },
      {
        type: 'layer',
        _psKind: 'solidColor',
        name: 'mask',
        rect: page.rect,
        blend: { opacity: 0.5 },
        fills: [fill],
      },
      {
        type: 'group',
        rect: { x: 24, y: 981, w: 702, h: 368 },
        children: [
          {
            type: 'layer',
            _psKind: 'solidColor',
            borderRadius: 24,
            rect: { x: 24, y: 981, w: 702, h: 368 },
            fills: [{ type: 'color', color: { r: 255, g: 255, b: 255 }, opacity: 1 }],
          },
          { type: 'text', rect: { x: 82, y: 1038, w: 125, h: 30 }, textbox: { text: '输入报价' } },
        ],
      }
    );
    const root = await render(modal.source);
    expect(root.firstElementChild?.tagName).toBe('IMG');
    expect(root.firstElementChild?.getAttribute('src')).toBe('../assets/original-1.png');
    expect(root.innerHTML).not.toContain('opacity:0.5');
    expect(root.textContent).toBe('输入报价');

    // 若文字裸露在半透遮罩上（无不透明前景遮挡），绝不铺原图避免重影
    const floating = convert(
      { type: 'component', _psKind: 'smartObject', name: 'bg', rect: page.rect },
      {
        type: 'layer',
        _psKind: 'solidColor',
        name: 'mask',
        rect: page.rect,
        blend: { opacity: 0.5 },
        fills: [fill],
      },
      { type: 'text', rect: { x: 82, y: 200, w: 125, h: 30 }, textbox: { text: '裸露文字' } }
    );
    expect(floating.source).not.toContain(frame.original);
  });

  it('文本归一化 \\r 换行、支持带点字体名、单行垂直居中且右对齐不向右溢出', async () => {
    const crText = {
      type: 'text',
      rect: { x: 55, y: 904, w: 575, h: 152 },
      textbox: {
        text: '第一行\r第二行',
        align: 'left',
        autoResizeBox: 'all',
        segments: [{ start: 0, end: 7, fontSize: 28, lineHeight: 'auto', fills: [fill] }],
      },
    };
    const dashText = {
      type: 'text',
      rect: { x: 59, y: 361, w: 35, h: 6 },
      textbox: {
        text: '--',
        align: 'left',
        autoResizeBox: 'all',
        segments: [{ start: 0, end: 2, fontSize: 46, lineHeight: 'auto', fills: [fill] }],
      },
    };
    const rightText = {
      type: 'text',
      rect: { x: 571, y: 590, w: 93, h: 22 },
      textbox: {
        text: '支付记录',
        align: 'right',
        autoResizeBox: 'all',
        segments: [
          {
            start: 0,
            end: 4,
            fontSize: 24,
            fontName: { family: 'Alibaba Health Font 2.0 CN' },
            lineHeight: { unit: 'px', value: 39 },
            fills: [fill],
          },
        ],
      },
    };
    const singleParagraph = {
      type: 'text',
      rect: { x: 302, y: 1458, w: 175, h: 23 },
      textbox: {
        text: '请填写车主报价。',
        align: 'justify',
        segments: [{ start: 0, end: 8, fontSize: 24, fills: [fill] }],
      },
    };
    const root = await render(convert(crText, dashText, rightText, singleParagraph).source);
    const sCr = root.children[0].getAttribute('style')!;
    const sDash = root.children[1].getAttribute('style')!;
    const sRight = root.children[2].getAttribute('style')!;
    const sPara = root.children[3].getAttribute('style')!;
    expect(root.children[0].textContent).toBe('第一行\n第二行');
    expect(sCr).not.toContain('line-height:152px');
    expect(sDash).toContain('display:flex');
    expect(sDash).toContain('align-items:center');
    expect(sDash).not.toContain('line-height:6px');
    expect(sRight).toContain('display:flex');
    expect(sRight).toContain('justify-content:flex-end');
    expect(sRight).toContain('Alibaba Health Font 2.0 CN');
    expect(sPara).toContain('white-space:pre');
    expect(sPara).not.toContain('white-space:pre-wrap');
  });
});
