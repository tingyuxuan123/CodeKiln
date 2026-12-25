type Raw = Record<string, unknown>;
type Style = Record<string, number | string>;
type Rect = { x: number; y: number; w: number; h: number };
type Layer = { node: Raw; rect: Rect; opacity: number; file?: string; text?: string };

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

function color(value: unknown, alpha: number): string | undefined {
  const { r, g, b, alpha: percent } = record(value);
  if (!numeric(r) || !numeric(g) || !numeric(b)) return;
  const rgb = [r, g, b].map((n) => Math.round(Math.max(0, Math.min(n, 255))));
  const a = alpha * opacity(num(percent, 100) / 100);
  return a === 1 ? `rgb(${rgb.join(',')})` : `rgba(${rgb.join(',')},${a})`;
}

function paint(value: unknown, gradients = false): string | undefined {
  for (const fill of parts(value)) {
    const alpha = opacity(fill.opacity);
    if (fill.type === 'color') {
      const css = color(fill.color, alpha);
      if (css) return css;
    }
    const gradient = record(fill.gradient);
    if (!gradients || fill.type !== 'gradient' || gradient.type !== 'linear') continue;
    const stops: string[] = [];
    for (const stop of parts(gradient.stops, 32)) {
      const css = color(stop.color, alpha);
      if (css && numeric(stop.position)) stops.push(`${css} ${opacity(stop.position) * 100}%`);
    }
    if (stops.length >= 2)
      return `linear-gradient(${90 - num(gradient.angle)}deg,${stops.join(',')})`;
  }
}

// PSD 标注有填色但不一定有路径。只用通用图形名判断轮廓，不把名称写入源码。
const VECTOR_NAME =
  /(?:^|[\s_-])(?:icon|glyph|path|vector|ellipse|oval|circle|polygon|triangle|图标|路径|矢量|椭圆|圆形|多边形|三角形)(?:$|[\s\d_-])/i;

function shape(node: Raw): Style | undefined {
  if (node._psKind === 'smartObject') return;
  if (
    (node._psKind === 'solidColor' || node._psKind === 'gradientFill') &&
    typeof node.name === 'string' &&
    VECTOR_NAME.test(node.name.slice(0, 256))
  )
    return;
  const style: Style = {};
  const fill = paint(node.fills, true);
  if (fill) style.background = fill;
  for (const stroke of parts(node.strokes)) {
    const ink = paint(stroke.fills);
    if (!ink || num(stroke.w) <= 0) continue;
    const line = `${num(stroke.w)}px solid ${ink}`;
    if (stroke.align === 'outside') style.outline = line;
    else {
      style.border = line;
      style.boxSizing = 'border-box';
    }
    break;
  }
  if (!fill && !style.border && !style.outline) return;
  if (num(node.borderRadius) > 0) style.borderRadius = num(node.borderRadius);
  const shadows: string[] = [];
  for (const effect of parts(node.effects)) {
    const ink = color(effect.color, opacity(effect.opacity));
    if (effect.type !== 'shadow' || !ink) continue;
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
  if (typeof family === 'string' && /^[\p{L}\p{N} _-]{1,100}$/u.test(family))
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
  return style;
}

function textLayer(box: Raw, text: string, style: Style): string {
  const { align } = box;
  if (align === 'left' || align === 'center' || align === 'right' || align === 'justify')
    style.textAlign = align;
  style.whiteSpace = box.autoResizeBox === 'all' ? 'pre' : 'pre-wrap';
  if (box.autoResizeBox === 'all' && !text.includes('\n')) style.lineHeight = `${style.height}px`;
  const segments = parts(box.segments, 64);
  if (segments.length <= 1) {
    return `<div style={${json({ ...style, ...fontStyle(segments[0] ?? box) })}}>{${json(text)}}</div>`;
  }
  let cursor = 0;
  let content = '';
  for (const segment of segments) {
    const start = Math.max(cursor, Math.trunc(num(segment.start)));
    const end = Math.min(text.length, Math.trunc(num(segment.end)));
    if (end <= start) continue;
    if (cursor < start) content += `{${json(text.slice(cursor, start))}}`;
    content += `<span style={${json(fontStyle(segment))}}>{${json(text.slice(start, end))}}</span>`;
    cursor = end;
  }
  if (cursor < text.length) content += `{${json(text.slice(cursor))}}`;
  return `<div style={${json(style)}}>${content}</div>`;
}

function covers(a: Rect, b: Rect): boolean {
  return a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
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

  // 子层 rect 已经在画板坐标系内，只继承可见性和透明度，不累加父坐标。
  function visit(nodes: unknown, depth: number, parentOpacity: number) {
    if (depth > MAX_DEPTH) return;
    for (const item of list(nodes)) {
      if (--remaining < 0) return;
      if (!isRecord(item)) continue;
      const blend = record(item.blend);
      const alpha = parentOpacity * opacity(blend.opacity ?? item.opacity);
      if (!alpha || blend.visible === false || item.visible === false) continue;
      const rect = rectangle(item.rect);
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
        // 在同一次限额遍历中判定文字可用性；只有没产生文字的子树才折叠为切图。
        const textStart = textRects.length;
        visit(item.children, depth + 1, alpha);
        if (file && textRects.length === textStart) {
          layers.length = childStart;
          layer.file = file;
        }
        continue;
      }
      visit(item.children, depth + 1, alpha);
    }
  }
  const pages = list(record(input.genome).pages);
  visit(record(pages[0]).isFrame === true ? [pages[0]] : pages, 0, 1);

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

  for (const { node, rect, opacity, file, text } of layers) {
    const { x, y, w, h } = rect;
    const style: Style = { position: 'absolute', left: x, top: y, width: w, height: h };
    if (opacity < 1) style.opacity = opacity;
    if (text) {
      if (!append(textLayer(record(node.textbox), text, style))) break;
      textCount++;
    } else if (file) {
      if (!append(image(file, style), file)) break;
      sliceCount++;
    } else {
      const box = shape(node);
      if (box) {
        if (!append(`<div style={${json({ ...style, ...box })}} />`)) break;
      } else {
        // 原图已经合成过文字和透明度。只裁剪叶节点，避免铺整页或让文字背后留下重影。
        if (
          !original ||
          list(node.children).length ||
          node.type === 'group' ||
          covers(rect, canvas) ||
          textRects.some((t) => overlaps(rect, t))
        )
          continue;
        const crop = image(original, { position: 'absolute', left: -x, top: -y, width, height });
        delete style.opacity;
        style.overflow = 'hidden';
        if (!append(`<div style={${json(style)}}>${crop}</div>`, original)) break;
      }
    }
    layerCount++;
  }
  if (!layerCount && original) append(image(original, { width, height }), original);
  return { source: meta + imports + open + body + close, textCount, sliceCount, layerCount };
}
