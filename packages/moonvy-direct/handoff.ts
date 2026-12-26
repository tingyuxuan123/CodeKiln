import { strToU8, zipSync } from 'fflate';

type Paint = {
  type: string;
  visible?: boolean;
  opacity?: number;
  color?: { r: number; g: number; b: number; alpha?: number };
  gradient?: { type: string; angle: number; stops: { position: number; color: Paint['color'] }[] };
};
type Layer = {
  name?: string;
  type?: string;
  rect?: { x: number; y: number; w: number; h: number };
  blend?: { visible?: boolean; opacity?: number };
  slices?: { base?: { id: string } };
  children?: Layer[];
  textbox?: {
    text: string;
    align?: string;
    segments?: {
      fontSize?: number;
      fontWeight?: number;
      fontName?: { family: string };
      lineHeight?: { unit: string; value: number };
      letterSpacing?: { unit: string; value: number };
      fills?: Paint[];
    }[];
  };
  fills?: Paint[];
  strokes?: { w: number; fills?: Paint[] }[];
  borderRadius?: number | number[];
  effects?: (Paint & {
    offsetX: number;
    offsetY: number;
    blur: number;
    spread: number;
    inset?: boolean;
  })[];
};
export type Board = {
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  genome: {
    pages: (Layer & { snapshot?: string; isFrame?: boolean })[];
    images: Record<string, { data: Uint8Array | ArrayBuffer }>;
  };
};

const MIB = 1024 * 1024;
const json = (value: unknown) => strToU8(JSON.stringify(value));
const solid = (fills?: Paint[]) => fills?.find((f) => f.visible !== false && f.type === 'color');
function css(color?: Paint['color'], opacity = 1) {
  if (!color) return;
  const rgb = [color.r, color.g, color.b].map((n) => Math.max(0, Math.min(255, Math.round(n))));
  const alpha = (opacity * (color.alpha ?? 100)) / 100;
  return alpha < 1
    ? `rgba(${rgb.join(',')},${alpha})`
    : `#${rgb.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}
function boxStyle(node: Layer) {
  const paint = solid(node.fills);
  const gradient = node.fills?.find(
    (f) => f.visible !== false && f.gradient?.type === 'linear'
  )?.gradient;
  const stroke = node.strokes?.find((s) => s.w > 0 && solid(s.fills));
  const border = solid(stroke?.fills);
  const shadow = node.effects
    ?.filter((e) => e.type === 'shadow' && e.visible !== false && e.color)
    .map(
      (e) =>
        `${e.inset ? 'inset ' : ''}${e.offsetX}px ${e.offsetY}px ${e.blur}px ${e.spread}px ${css(e.color, e.opacity)}`
    )
    .join(', ');
  return {
    fill: css(paint?.color, paint?.opacity),
    radii: node.borderRadius,
    gradient: gradient?.stops?.length
      ? `linear-gradient(${gradient.angle}deg,${gradient.stops.map((s) => `${css(s.color)} ${100 * s.position}%`).join(',')})`
      : undefined,
    border:
      stroke && border?.color
        ? `${stroke.w}px solid ${css(border.color, border.opacity)}`
        : undefined,
    shadow: shadow || undefined,
  };
}

// Only project the static fields accepted by CodeKiln. In particular, never serialize
// Genome.meta (source path), remote URLs, or unreferenced document images.
export function createHandoff(input: { name: string; scale: number; boards: Board[] }) {
  if (!input.boards.length || input.boards.length > 50) throw new Error('请选择 1–50 张画板');
  const files: Record<string, Uint8Array> = {};
  type Asset = { id: string; path: string; width: number; height: number };
  const assets: Asset[] = [];
  const bySize = new Map<number, Asset[]>();
  let total = 0;
  let sliceCount = 0;
  function add(path: string, bytes: Uint8Array) {
    if (bytes.length > 16 * MIB) throw new Error(`单个文件超过 16 MB：${path}`);
    total += bytes.length + 76 + 2 * path.length;
    if (total + 22 > 96 * MIB) throw new Error('交付包超过 96 MB，请分批发送');
    files[path] = bytes;
  }
  const boards = input.boards.map(({ title, x, y, width, height, genome }, index) => {
    const id = `board-${String(index + 1).padStart(2, '0')}`;
    const preview = `boards/${id}/preview.png`;
    const spec = `boards/${id}/spec.json`;
    function png(key: string | undefined, label: string) {
      const data = key ? genome.images[key]?.data : undefined;
      const bytes =
        data instanceof Uint8Array ? data : data ? new Uint8Array(data) : new Uint8Array();
      if (bytes.length < 33 || ![137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n)) {
        throw new Error(`「${title}」缺少有效 PNG：${label}`);
      }
      return bytes;
    }
    const page = genome.pages[0];
    add(preview, png(page?.snapshot, '画板原图'));
    const texts: object[] = [],
      boxes: object[] = [],
      placements: object[] = [];
    let seq = 0;
    function walk(node: Layer, parentOpacity: number) {
      if (node.blend?.visible === false) return;
      const alpha = node.blend?.opacity;
      const opacity =
        parentOpacity * (typeof alpha === 'number' && Number.isFinite(alpha) ? alpha : 1);
      const name = node.name || '图层';
      const r = node.rect;
      const valid = r && [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w > 0 && r.h > 0;
      if (node.slices && !valid) throw new Error(`切图边界无效：${name}`);
      if (valid) {
        const common = { id: `layer-${++seq}`, name, ...r, opacity };
        if (node.slices) {
          // Compare encoded bytes across boards: neither names nor per-board keys are file identities.
          const key = node.slices.base?.id;
          if (!key) throw new Error(`缺少基础倍率切图：${name}`);
          const image = png(key, name);
          const bucket = bySize.get(image.length) ?? [];
          let asset = bucket.find(
            (a) => files[a.path] === image || files[a.path].every((v, i) => v === image[i])
          );
          if (!asset) {
            if (assets.length >= 1500) throw new Error('超过 1500 个素材，请分批发送');
            const assetId = `asset-${assets.length + 1}`;
            const path = `assets/${assetId}.png`;
            const dimensions = new DataView(image.buffer, image.byteOffset, image.byteLength);
            asset = {
              id: assetId,
              path,
              width: dimensions.getUint32(16),
              height: dimensions.getUint32(20),
            };
            assets.push(asset);
            bucket.push(asset);
            bySize.set(image.length, bucket);
            add(path, image);
          }
          placements.push({ ...common, assetId: asset.id, path: asset.path });
          sliceCount++;
        }
        if (node.textbox?.text?.trim()) {
          const segment = node.textbox.segments?.[0];
          const paint = solid(segment?.fills);
          texts.push({
            ...common,
            text: node.textbox.text,
            align: node.textbox.align,
            fontFamily: segment?.fontName?.family,
            fontSize: segment?.fontSize,
            fontWeight: segment?.fontWeight,
            color: css(paint?.color, paint?.opacity),
            lineHeight: segment?.lineHeight?.unit === 'px' ? segment.lineHeight.value : undefined,
            letterSpacing:
              segment?.letterSpacing?.unit === 'px' ? segment.letterSpacing.value : undefined,
          });
        } else if (!node.slices) {
          const style = boxStyle(node);
          if (style.fill || style.gradient || style.border || style.shadow)
            boxes.push({ ...common, ...style });
        }
      }
      for (const child of node.children ?? []) walk(child, opacity);
    }
    walk(page, 1);
    if (Math.max(placements.length, texts.length, boxes.length) > 1000)
      throw new Error(`「${title}」单类图层超过 1000 个`);
    add(spec, json({ id, title, width, height, texts, boxes, assets: placements }));
    return { id, title, x, y, width, height, preview, spec };
  });
  add(
    'manifest.json',
    json({
      schemaVersion: 1,
      format: 'codekiln-ps-handoff',
      name: input.name,
      exportedAt: new Date().toISOString(),
      source: { app: 'photoshop', scale: input.scale, pluginVersion: '1.2.31' },
      boards,
      assets,
    })
  );
  return { bytes: zipSync(files, { level: 0 }), sliceCount };
}
