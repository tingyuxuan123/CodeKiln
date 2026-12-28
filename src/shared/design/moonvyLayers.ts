type Raw = Record<string, unknown>;
type Style = Record<string, number | string>;
type Rect = { x: number; y: number; w: number; h: number };
type Layer = {
  node: Raw;
  rect: Rect;
  opacity: number;
  file?: string;
  text?: string;
  strokeOnly?: Style;
  cropChildren?: Layer[];
};

/** Bump whenever converter fidelity changes so synced designs offer an upgrade pass. */
export const MOONVY_CONVERTER_VERSION = 3;

const MAX_NODES = 4096;
const MAX_DEPTH = 48;
const MAX_BYTES = 1024 * 1024;

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const record = (value: unknown): Raw => (isRecord(value) ? value : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const parts = (value: unknown, limit = 8) =>
  list(value)
    .slice(0, limit)
    .filter(isRecord)
    .filter((part) => part.visible !== false && part.opacity !== 0);
const numeric = (n: unknown): n is number => typeof n === 'number' && Math.abs(n) <= 100_000;
const num = (n: unknown, fallback = 0) => (numeric(n) ? n : fallback);
const opacity = (n: unknown) => Math.max(0, Math.min(1, num(n, 1)));
const json = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');

function imageFile(name: unknown): string | undefined {
  if (typeof name === 'string' && /^[a-z0-9_-]{1,160}\.(png|jpe?g|webp|gif|avif)$/i.test(name))
    return name;
}

function rectangle(value: unknown): Rect | undefined {
  const { x, y, w, h } = record(value);
  if (numeric(x) && numeric(y) && numeric(w) && numeric(h) && w > 0 && h > 0) return { x, y, w, h };
}

function colorParts(value: unknown, alpha: number): { css: string; opaque: boolean } | undefined {
  const { r, g, b, alpha: percent } = record(value);
  if (!numeric(r) || !numeric(g) || !numeric(b)) return;
  const rgb = [r, g, b].map((n) => Math.round(Math.max(0, Math.min(n, 255))));
  const a = alpha * opacity(num(percent, 100) / 100);
  return {
    css: a === 1 ? `rgb(${rgb.join(',')})` : `rgba(${rgb.join(',')},${a})`,
    opaque: a === 1,
  };
}

function color(value: unknown, alpha: number): string | undefined {
  return colorParts(value, alpha)?.css;
}

function linearAngle(gradient: Raw): number {
  if (gradient.onlyAngle !== true) {
    const from = record(gradient.from);
    const to = record(gradient.to);
    if (numeric(from.x) && numeric(from.y) && numeric(to.x) && numeric(to.y)) {
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      if (dx !== 0 || dy !== 0)
        return Math.round(((Math.atan2(dx, -dy) * 180) / Math.PI) * 100) / 100;
    }
  }
  // 月维 genome 已在导出时按 CSS 角度规范换算，不能再次用 90 - angle 翻转。
  return num(gradient.angle);
}

function paint(value: unknown, gradients = false): string | undefined {
  const fills = parts(value);
  // 图层样式叠加（Color/Gradient Overlay）追加在 fills 尾部，按从顶到底优先取最上层。
  if (!gradients) {
    for (let i = fills.length - 1; i >= 0; i--) {
      const fill = fills[i];
      if (fill.type !== 'color') continue;
      const css = color(fill.color, opacity(fill.opacity));
      if (css) return css;
    }
    return;
  }
  const layers: { css: string; isColor: boolean }[] = [];
  for (let i = fills.length - 1; i >= 0; i--) {
    const fill = fills[i];
    const alpha = opacity(fill.opacity);
    if (fill.type === 'color') {
      const parsed = colorParts(fill.color, alpha);
      if (!parsed) continue;
      layers.push({ css: parsed.css, isColor: true });
      if (parsed.opaque) break;
      continue;
    }
    const gradient = record(fill.gradient);
    if (fill.type !== 'gradient' || (gradient.type !== 'linear' && gradient.type !== 'radial'))
      continue;
    const stops: string[] = [];
    let opaque = true;
    for (const stop of parts(gradient.stops, 32)) {
      const parsed = colorParts(stop.color, alpha);
      if (parsed && numeric(stop.position)) {
        if (!parsed.opaque) opaque = false;
        stops.push(`${parsed.css} ${opacity(stop.position) * 100}%`);
      }
    }
    if (stops.length < 2) continue;
    const css =
      gradient.type === 'radial'
        ? `radial-gradient(circle,${stops.join(',')})`
        : `linear-gradient(${linearAngle(gradient)}deg,${stops.join(',')})`;
    layers.push({ css, isColor: false });
    if (opaque) break;
  }
  if (!layers.length) return;
  if (layers.length === 1) return layers[0].css;
  return layers
    .map((layer, index) =>
      layer.isColor && index < layers.length - 1
        ? `linear-gradient(${layer.css},${layer.css})`
        : layer.css
    )
    .join(',');
}

function borderRadius(value: unknown): number | string | undefined {
  if (numeric(value) && value > 0) return value;
  if (!Array.isArray(value) || value.length !== 4) return;
  const corners = value.map((v) => (numeric(v) && v > 0 ? v : 0));
  if (!corners.some((v) => v > 0)) return;
  return corners.every((v) => v === corners[0])
    ? corners[0]
    : corners.map((v) => `${v}px`).join(' ');
}

// 月维 PS 插件对 dropShadow 检查了 enabled，但漏过滤未勾选的默认 innerShadow（纯黑 35% 透明度）。
function isLeakedPsInnerShadow(node: Raw, effect: Raw): boolean {
  if (typeof node._psKind !== 'string' || effect.inset !== true) return false;
  const c = record(effect.color);
  return (
    opacity(effect.opacity) === 1 &&
    num(c.r, -1) === 0 &&
    num(c.g, -1) === 0 &&
    num(c.b, -1) === 0 &&
    num(c.alpha, -1) === 35 &&
    num(effect.spread) === 0 &&
    Math.abs(num(effect.offsetX)) <= 5 &&
    Math.abs(num(effect.offsetY)) <= 5 &&
    num(effect.blur) >= 5 &&
    num(effect.blur) <= 10
  );
}

// PSD 标注有填色但不一定有路径。只用通用图形名判断轮廓，不把名称写入源码。
const ELLIPSE_NAME = /(?:^|[\s_-])(?:ellipse|oval|circle|椭圆|圆形)(?:$|[\s\d_-])/i;
const VECTOR_NAME =
  /(?:^|[\s_-])(?:icon|glyph|path|vector|polygon|triangle|shape|图标|路径|矢量|多边形|三角形|形状)(?:$|[\s\d_-])/i;

function isEllipseLayer(node: Raw): boolean {
  return (
    (node._psKind === 'solidColor' || node._psKind === 'gradientFill') &&
    borderRadius(node.borderRadius) === undefined &&
    typeof node.name === 'string' &&
    ELLIPSE_NAME.test(node.name.slice(0, 256))
  );
}

// 月维的 PSD 形状有时将填充透明度写进 blend.opacity，但图层描边仍然可见。
// 仅为显式可见的形状叶子恢复描边，不能顺带恢复填色、效果、切图或子树。
function transparentShapeStroke(node: Raw, blend: Raw): Style | undefined {
  if (
    blend.visible !== true ||
    blend.opacity !== 0 ||
    node.opacity === 0 ||
    node.type !== 'layer' ||
    node.isFrame === true ||
    (node._psKind !== 'solidColor' && node._psKind !== 'gradientFill') ||
    list(node.children).length ||
    !list(node.strokes).length
  )
    return;
  // 全透明的描边不能占用一个还原层，否则空画板不会回退到原图。
  const strokes = parts(node.strokes).map((stroke) => ({
    ...stroke,
    fills: parts(stroke.fills)
      .filter((fill) => num(record(fill.color).alpha, 100) > 0)
      .map((fill) => ({ ...fill, opacity: opacity(fill.opacity) * opacity(stroke.opacity) })),
  }));
  return shape({ ...node, strokes, fills: undefined, effects: undefined }, true);
}

function shape(node: Raw, allowEllipse = false): Style | undefined {
  if (node._psKind === 'smartObject' || node._psKind === 'pixel') return;
  const radius = borderRadius(node.borderRadius);
  const isShapeLayer = node._psKind === 'solidColor' || node._psKind === 'gradientFill';
  const name = typeof node.name === 'string' ? node.name.slice(0, 256) : '';
  if (isShapeLayer && radius === undefined) {
    if (!allowEllipse && ELLIPSE_NAME.test(name)) return;
    if (VECTOR_NAME.test(name)) return;
  }
  const style: Style = {};
  const fill = paint(node.fills, true);
  if (fill) style.background = fill;
  for (const stroke of parts(node.strokes)) {
    const ink = paint(stroke.fills);
    if (!ink || num(stroke.w) <= 0) continue;
    const dashed = Array.isArray(stroke.dash) && stroke.dash.some((d) => numeric(d) && d > 0);
    const line = `${num(stroke.w)}px ${dashed ? 'dashed' : 'solid'} ${ink}`;
    if (stroke.align === 'outside') style.outline = line;
    else {
      style.border = line;
      style.boxSizing = 'border-box';
    }
    break;
  }
  if (!fill && !style.border && !style.outline) return;
  if (radius !== undefined) style.borderRadius = radius;
  else if (allowEllipse && isShapeLayer && ELLIPSE_NAME.test(name)) style.borderRadius = '50%';
  const shadows: string[] = [];
  for (const effect of parts(node.effects)) {
    if (effect.type !== 'shadow' || isLeakedPsInnerShadow(node, effect)) continue;
    const ink = color(effect.color, opacity(effect.opacity));
    if (!ink) continue;
    const sizes = [
      num(effect.offsetX),
      num(effect.offsetY),
      Math.max(0, num(effect.blur)),
      num(effect.spread),
    ];
    shadows.push(`${effect.inset === true ? 'inset ' : ''}${sizes.join('px ')}px ${ink}`);
  }
  if (shadows.length) style.boxShadow = shadows.join(',');
  return style;
}

function fontStyle(segment: Raw): Style {
  const style: Style = {};
  const ink = paint(segment.fills);
  if (ink) style.color = ink;
  const { family, style: face } = record(segment.fontName);
  if (typeof family === 'string' && /^[\p{L}\p{N} ._-]{1,100}$/u.test(family))
    style.fontFamily = family;
  if (face === 'Italic') style.fontStyle = 'italic';
  if (num(segment.fontSize) > 0) style.fontSize = num(segment.fontSize);
  const weight = num(segment.fontWeight);
  if (weight >= 1 && weight <= 1000) style.fontWeight = weight;
  const line = record(segment.lineHeight);
  if (line.unit === 'px' && num(line.value) > 0) style.lineHeight = `${num(line.value)}px`;
  const spacing = record(segment.letterSpacing);
  if (spacing.unit === 'px' && numeric(spacing.value)) style.letterSpacing = spacing.value;
  const decoration = segment.textDecoration;
  if (decoration === 'underline' || decoration === 'line-through')
    style.textDecoration = decoration;
  if (segment.textCase === 'upper') style.textTransform = 'uppercase';
  return style;
}

const normalizeBreaks = (value: string) => value.replace(/\r\n?/g, '\n');

function textLayer(box: Raw, text: string, style: Style): string {
  const { align } = box;
  if (align === 'left' || align === 'center' || align === 'right' || align === 'justify')
    style.textAlign = align;
  const segments = parts(box.segments, 64);
  const primary = segments[0] ?? box;
  const primarySize = num(primary.fontSize);
  const multiline = /[\r\n]/.test(text);
  const singleLine =
    !multiline &&
    (box.autoResizeBox === 'all' || (primarySize > 0 && num(style.height) <= primarySize * 1.4));
  style.whiteSpace = singleLine || box.autoResizeBox === 'all' ? 'pre' : 'pre-wrap';
  if (singleLine) {
    // PS 文本框 rect 为字形紧贴外框；用 flex 在框内垂直居中并按对齐方向锚定，避免行高偏移和回退字体右溢。
    style.display = 'flex';
    style.alignItems = 'center';
    style.justifyContent =
      align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start';
    const h = num(style.height);
    style.lineHeight = primarySize > 0 && h < primarySize * 0.7 ? 1 : `${h}px`;
  }
  if (segments.length <= 1) {
    return `<div style={${json({ ...style, ...fontStyle(primary) })}}>{${json(normalizeBreaks(text))}}</div>`;
  }
  let cursor = 0;
  let content = '';
  for (const segment of segments) {
    const start = Math.max(cursor, Math.trunc(num(segment.start)));
    const end = Math.min(text.length, Math.trunc(num(segment.end)));
    if (end <= start) continue;
    if (cursor < start) content += `{${json(normalizeBreaks(text.slice(cursor, start)))}}`;
    content += `<span style={${json(fontStyle(segment))}}>{${json(normalizeBreaks(text.slice(start, end)))}}</span>`;
    cursor = end;
  }
  if (cursor < text.length) content += `{${json(normalizeBreaks(text.slice(cursor)))}}`;
  return `<div style={${json(style)}}>${singleLine ? `<span>${content}</span>` : content}</div>`;
}

function covers(a: Rect, b: Rect): boolean {
  return a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function isOpaqueBackground(style: Style | undefined, alpha: number): boolean {
  if (!style || alpha < 1) return false;
  return typeof style.background === 'string' && !style.background.includes('rgba(');
}

function isTranslucentScrim(style: Style | undefined, alpha: number): boolean {
  if (!style || typeof style.background !== 'string') return false;
  return alpha < 1 || style.background.includes('rgba(');
}

export function moonvyFrame(input: {
  title: string;
  width: number;
  height: number;
  genome: unknown;
  original: string;
  slices: ReadonlyMap<string, string>;
}): { source: string; textCount: number; sliceCount: number; layerCount: number } {
  const width = Math.max(1, Math.round(num(input.width)));
  const height = Math.max(1, Math.round(num(input.height)));
  const canvas = { x: 0, y: 0, w: width, h: height };
  const root: Style = { position: 'relative', width, height, overflow: 'hidden' };
  const original = imageFile(input.original);
  const layers: Layer[] = [];
  const textRects: Rect[] = [];
  let remaining = MAX_NODES;
  let sliceTotal = 0;

  // 子层 rect 已经在画板坐标系内，只继承可见性和透明度，不累加父坐标。
  function visit(nodes: unknown, depth: number, parentOpacity: number) {
    if (depth > MAX_DEPTH) return;
    for (const item of list(nodes)) {
      if (--remaining < 0) return;
      if (!isRecord(item)) continue;
      const blend = record(item.blend);
      if (blend.visible === false || item.visible === false) continue;
      const alpha = parentOpacity * opacity(blend.opacity ?? item.opacity);
      const rect = rectangle(item.rect);
      if (!alpha) {
        if (rect && overlaps(rect, canvas)) {
          const strokeOnly = transparentShapeStroke(item, blend);
          if (strokeOnly) layers.push({ node: item, rect, opacity: parentOpacity, strokeOnly });
        }
        continue;
      }
      if (depth === 0 && item.isFrame === true) {
        Object.assign(root, shape(item));
      } else if (rect && overlaps(rect, canvas)) {
        if (item.type === 'text') {
          const value = record(item.textbox).text;
          const text = typeof value === 'string' ? value.slice(0, 8192) : '';
          if (text.trim()) {
            layers.push({ node: item, rect, opacity: alpha, text });
            textRects.push(rect);
          }
          continue;
        }
        const id = record(record(item.slices).base).id;
        const file =
          typeof id === 'string' && id.length <= 256 ? imageFile(input.slices.get(id)) : undefined;
        const layer: Layer = { node: item, rect, opacity: alpha };
        const childStart = layers.push(layer);
        // 在同一次限额遍历中判定文字可用性；保留含少量图标符号或复杂示意图的显式切图。
        const textStart = textRects.length;
        const sliceStart = sliceTotal;
        visit(item.children, depth + 1, alpha);
        // 补出的轮廓不是额外的插画元素，不应让含字按钮越过整组切图的阈值。
        const descendants = layers.slice(childStart).filter((d) => !d.strokeOnly);
        const hasDescText = textRects.length > textStart;
        const hasDescSlice = sliceTotal > sliceStart;
        const compactGraphic =
          !covers(rect, canvas) && rect.w < width * 0.75 && rect.h < height * 0.5;
        let useSlice = Boolean(file && !hasDescText);
        if (file && hasDescText && !hasDescSlice && compactGraphic) {
          const textNodes = descendants.filter((d) => d.text !== undefined);
          const visualNodes = descendants.filter(
            (d) => d.text === undefined && (d.file !== undefined || d.node.type !== 'group')
          );
          const textChars = textNodes.reduce((sum, d) => sum + (d.text?.trim().length ?? 0), 0);
          const iconSlice =
            rect.w <= 96 &&
            rect.h <= 96 &&
            textChars <= 4 &&
            textNodes.every((d) => !/[\r\n]/.test(d.text ?? ''));
          const illustrationSlice = textNodes.length <= 2 && visualNodes.length >= 4;
          useSlice = iconSlice || illustrationSlice;
        }
        if (file && useSlice) {
          layers.length = childStart;
          textRects.length = textStart;
          layer.file = file;
          sliceTotal = sliceStart + 1;
        } else if (
          !file &&
          original &&
          item.type === 'group' &&
          !hasDescText &&
          !hasDescSlice &&
          compactGraphic
        ) {
          const visualLeaves = descendants.filter(
            (d) => d.cropChildren !== undefined || d.node.type !== 'group'
          );
          const hasUnrenderable = visualLeaves.some(
            (d) => d.cropChildren !== undefined || (!d.file && !shape(d.node))
          );
          if (
            hasUnrenderable &&
            ((rect.w <= 96 && rect.h <= 96 && visualLeaves.length >= 2) || visualLeaves.length >= 6)
          ) {
            layer.cropChildren = layers.splice(childStart);
          }
        }
        continue;
      }
      visit(item.children, depth + 1, alpha);
    }
  }
  const pages = list(record(input.genome).pages);
  visit(record(pages[0]).isFrame === true ? [pages[0]] : pages, 0, 1);

  // 展开无字插画组：若整组不与全画板任何文字重叠则合并为单次原图裁剪，否则退回子层绘制。
  type Resolved = {
    layer: Layer;
    box?: Style;
    cropGroup?: boolean;
  };
  const resolved: Resolved[] = [];
  function flatten(items: Layer[]) {
    for (const layer of items) {
      if (layer.cropChildren) {
        if (!textRects.some((t) => overlaps(layer.rect, t))) {
          resolved.push({ layer, cropGroup: true });
        } else {
          flatten(layer.cropChildren);
        }
        continue;
      }
      if (layer.text || layer.file) {
        resolved.push({ layer });
        continue;
      }
      const box = layer.strokeOnly ?? shape(layer.node);
      if (box) {
        resolved.push({ layer, box });
      } else if (!list(layer.node.children).length && layer.node.type !== 'group') {
        resolved.push({ layer });
      }
    }
  }
  flatten(layers);

  // 弹窗页常见结构：底层整页未切图智能对象/像素层 + 全屏半透遮罩 + 不透明前景弹窗。
  // 当所有文字都被遮罩后的不透明前景覆盖时，用原图替代底景+遮罩，避免空白灰底或二次压暗且无文字重影。
  let useModalBackdrop = false;
  if (
    original &&
    resolved.length >= 2 &&
    !resolved[0].layer.text &&
    !resolved[0].layer.file &&
    !resolved[0].box &&
    !resolved[0].cropGroup &&
    covers(resolved[0].layer.rect, canvas) &&
    !resolved[1].layer.text &&
    !resolved[1].layer.file &&
    covers(resolved[1].layer.rect, canvas) &&
    isTranslucentScrim(resolved[1].box, resolved[1].layer.opacity)
  ) {
    const opaqueCovers: Rect[] = [];
    let allTextsCovered = true;
    for (let i = 2; i < resolved.length; i++) {
      const entry = resolved[i];
      if (entry.layer.text) {
        if (!opaqueCovers.some((r) => covers(r, entry.layer.rect))) {
          allTextsCovered = false;
          break;
        }
      } else if (isOpaqueBackground(entry.box, entry.layer.opacity)) {
        opaqueCovers.push(entry.layer.rect);
      }
    }
    useModalBackdrop = allTextsCovered;
  }

  const title = json(input.title.slice(0, 256));
  const meta = `export const frame = { width: ${width}, height: ${height}, title: ${title}, radius: 0 };\n`;
  const open = `\nexport default function Frame() {\n  return (\n    <div style={${json(root)}}>\n`;
  const close = '    </div>\n  );\n}\n';
  const encoder = new TextEncoder();
  let budget = MAX_BYTES - encoder.encode(meta + open + close).length;
  const assets = new Map<string, string>();
  let imports = '';
  let body = '';
  let textCount = 0;
  let sliceCount = 0;
  let layerCount = 0;

  // 每次写入一整个 JSX 元素及其静态导入，绝不截断生成后的源码。
  function append(jsx: string, file?: string) {
    const declaration =
      file && !assets.has(file)
        ? `import image${assets.size} from ${json(`../assets/${file}`)};\n`
        : '';
    const line = `      ${jsx}\n`;
    budget -= encoder.encode(declaration + line).length;
    if (budget < 0) return false;
    if (declaration && file) assets.set(file, `image${assets.size}`);
    imports += declaration;
    body += line;
    return true;
  }

  function image(file: string, style: Style) {
    const id = assets.get(file) ?? `image${assets.size}`;
    return `<img src={${id}} alt="" style={${json({ ...style, maxWidth: 'none' })}} />`;
  }

  const startIndex = useModalBackdrop ? 2 : 0;
  if (useModalBackdrop && original) {
    if (append(image(original, { position: 'absolute', left: 0, top: 0, width, height }), original))
      layerCount++;
  }

  for (let i = startIndex; i < resolved.length; i++) {
    const { layer, box, cropGroup } = resolved[i];
    const { node, rect, opacity, file, text } = layer;
    const { x, y, w, h } = rect;
    const style: Style = { position: 'absolute', left: x, top: y, width: w, height: h };
    if (opacity < 1) style.opacity = opacity;
    if (text) {
      if (!append(textLayer(record(node.textbox), text, style))) break;
      textCount++;
    } else if (file) {
      if (!append(image(file, style), file)) break;
      sliceCount++;
    } else if (box) {
      if (!append(`<div style={${json({ ...style, ...box })}} />`)) break;
    } else if (cropGroup && original) {
      const crop = image(original, { position: 'absolute', left: -x, top: -y, width, height });
      delete style.opacity;
      style.overflow = 'hidden';
      if (!append(`<div style={${json(style)}}>${crop}</div>`, original)) break;
    } else {
      // 原图已经合成过文字和透明度。只裁剪叶节点，避免铺整页或让文字背后留下重影。
      const blockedByText = textRects.some((t) => overlaps(rect, t));
      if (blockedByText && isEllipseLayer(node)) {
        const ellipse = shape(node, true);
        if (ellipse && !append(`<div style={${json({ ...style, ...ellipse })}} />`)) break;
        if (ellipse) layerCount++;
        continue;
      }
      if (!original || covers(rect, canvas) || blockedByText) continue;
      const crop = image(original, { position: 'absolute', left: -x, top: -y, width, height });
      delete style.opacity;
      style.overflow = 'hidden';
      if (!append(`<div style={${json(style)}}>${crop}</div>`, original)) break;
    }
    layerCount++;
  }
  if (!layerCount && original) append(image(original, { width, height }), original);
  return { source: meta + imports + open + body + close, textCount, sliceCount, layerCount };
}
