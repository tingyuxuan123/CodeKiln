import type {
  ClassifiedBoard,
  PlannedAssetExport,
  PsGradientFill,
  PsRect,
  PsRgbColor,
  PsShadowSpec,
  RawPsArtboard,
  RawPsLayerNode,
} from './types';
import { crc32, createZip, encodeUtf8, type ZipEntry } from './zip';

const EXPLICIT_ASSET_NAME =
  /(?:^|[\s_-])(?:-e-|slice|export|asset|icon|ic|img|image|pic|avatar|logo|banner|badge|illustration|插画|图标|切图|头像|徽章)(?:$|[\s\d_-])/i;

const clampByte = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

export function rgbToHex(color: PsRgbColor): string {
  const hex = (n: number) => clampByte(n).toString(16).padStart(2, '0');
  return `#${hex(color.r)}${hex(color.g)}${hex(color.b)}`;
}

export function rgbToCss(color: PsRgbColor, extraAlpha = 1): string {
  const a = clamp01((color.a ?? 1) * extraAlpha);
  if (a >= 0.999) return rgbToHex(color);
  return `rgba(${clampByte(color.r)},${clampByte(color.g)},${clampByte(color.b)},${Math.round(a * 1000) / 1000})`;
}

/**
 * Photoshop linear gradient angle: 0° = left→right, 90° = bottom→top, -90° = top→bottom.
 * CSS linear-gradient angle: 0deg = bottom→top, 90deg = left→right, 180deg = top→bottom.
 */
export function psGradientToCss(gradient: PsGradientFill): string | undefined {
  if ((gradient.type !== 'linear' && gradient.type !== 'radial') || gradient.stops.length < 2) {
    return undefined;
  }
  const alpha = clamp01(gradient.opacity ?? 1);
  if (gradient.type === 'radial') {
    const ordered = gradient.reverse
      ? [...gradient.stops]
          .reverse()
          .map((s) => ({ color: s.color, position: 1 - clamp01(s.position) }))
      : gradient.stops;
    const stops = ordered.map(
      (s) => `${rgbToCss(s.color, alpha)} ${Math.round(clamp01(s.position) * 1000) / 10}%`
    );
    return `radial-gradient(circle, ${stops.join(', ')})`;
  }
  const rawAngle = gradient.reverse ? gradient.angle + 180 : gradient.angle;
  const cssDeg = Math.round((((90 - rawAngle) % 360) + 360) % 360);
  const stops = gradient.stops.map(
    (s) => `${rgbToCss(s.color, alpha)} ${Math.round(clamp01(s.position) * 1000) / 10}%`
  );
  return `linear-gradient(${cssDeg}deg, ${stops.join(', ')})`;
}

/**
 * Photoshop drop/inner shadow: light shines FROM `angle` (90° = top → shadow falls downward).
 * Filters disabled effects and non-normal inner shadows that often leak as dark artifacts.
 */
export function psShadowToCss(shadows: readonly PsShadowSpec[] | undefined): string | undefined {
  if (!shadows?.length) return undefined;
  const parts: string[] = [];
  for (const s of shadows) {
    if (!s.enabled || s.opacity <= 0) continue;
    const mode = (s.blendMode ?? 'normal').toLowerCase();
    if (s.inset && mode !== 'normal') continue;
    const rad = (s.angle * Math.PI) / 180;
    const offsetX = Math.round(-Math.cos(rad) * s.distance);
    const offsetY = Math.round(Math.sin(rad) * s.distance);
    const blur = Math.max(0, Math.round(s.blur));
    const spread = Math.round(s.spread ?? 0);
    const color = rgbToCss(s.color, s.opacity);
    parts.push(
      `${s.inset ? 'inset ' : ''}${offsetX}px ${offsetY}px ${blur}px ${spread}px ${color}`
    );
  }
  return parts.length ? parts.join(', ') : undefined;
}

function rectWidth(r: PsRect): number {
  return Math.max(0, Math.round(r.right - r.left));
}

function rectHeight(r: PsRect): number {
  return Math.max(0, Math.round(r.bottom - r.top));
}

function overlapsBoard(r: PsRect, board: PsRect): boolean {
  return (
    r.left < board.right && board.left < r.right && r.top < board.bottom && board.top < r.bottom
  );
}

function hasVisibleText(node: RawPsLayerNode): boolean {
  if (!node.visible || node.opacity <= 0) return false;
  if (node.kind === 'text') return Boolean(node.text?.text.trim());
  return Boolean(node.children?.some(hasVisibleText));
}

function hasComplexVisualContent(node: RawPsLayerNode): boolean {
  if (!node.visible || node.opacity <= 0) return false;
  if (
    node.kind === 'pixel' ||
    node.kind === 'smartObject' ||
    node.kind === 'adjustment' ||
    node.hasUserMask ||
    node.hasUnsupportedEffects ||
    node.clipping
  ) {
    return true;
  }
  if (
    node.blendMode &&
    node.blendMode.toLowerCase() !== 'normal' &&
    node.blendMode.toLowerCase() !== 'passthrough'
  ) {
    return true;
  }
  if (node.kind === 'shape' && node.shapeType !== 'rect' && node.shapeType !== 'roundedRect') {
    return true;
  }
  return Boolean(node.children?.some(hasComplexVisualContent));
}

function isPureCssBox(node: RawPsLayerNode): boolean {
  if (node.kind !== 'shape') return false;
  if (node.shapeType !== 'rect' && node.shapeType !== 'roundedRect') return false;
  if (node.hasUserMask || node.hasUnsupportedEffects || node.clipping) return false;
  if (node.blendMode && node.blendMode.toLowerCase() !== 'normal') return false;
  if (EXPLICIT_ASSET_NAME.test(node.name)) return false;
  const supportedGradient = Boolean(
    node.gradientFill &&
      (node.gradientFill.type === 'linear' || node.gradientFill.type === 'radial')
  );
  const hasFill = Boolean(node.fillColor || supportedGradient);
  const hasStroke = Boolean(node.stroke && node.stroke.width > 0);
  if (!hasFill && !hasStroke) return false;
  if (node.gradientFill && !supportedGradient) return false;
  return true;
}

function inferAssetKind(node: RawPsLayerNode, w: number, h: number): PlannedAssetExport['kind'] {
  if (node.kind === 'pixel' && Math.max(w, h) >= 160) return 'photo';
  if (Math.max(w, h) <= 72) return 'icon';
  if (node.kind === 'group' || node.kind === 'shape') return 'illustration';
  return 'decoration';
}

function shouldFoldGroupAsAsset(node: RawPsLayerNode, boardBounds: PsRect): boolean {
  if (node.kind !== 'group' || !node.children?.length) return false;
  if (hasVisibleText(node)) return false;
  const w = rectWidth(node.bounds);
  const h = rectHeight(node.bounds);
  if (w <= 0 || h <= 0) return false;
  const bw = rectWidth(boardBounds);
  const bh = rectHeight(boardBounds);
  if (EXPLICIT_ASSET_NAME.test(node.name)) return true;
  // Compact non-text illustration / icon / logo groups (e.g. ID card person avatar)
  if (w <= 360 && h <= 360 && hasComplexVisualContent(node)) return true;
  // Masked or special-blend-mode decorative groups that don't span the whole page with text
  if (
    (node.hasUserMask ||
      node.hasVectorMask ||
      node.hasUnsupportedEffects ||
      (node.blendMode.toLowerCase() !== 'normal' &&
        node.blendMode.toLowerCase() !== 'passthrough')) &&
    w <= bw &&
    h <= bh
  ) {
    return true;
  }
  return false;
}

export function classifyArtboard(board: RawPsArtboard): ClassifiedBoard {
  const bx = Math.round(board.bounds.left);
  const by = Math.round(board.bounds.top);
  const bw = Math.max(1, rectWidth(board.bounds));
  const bh = Math.max(1, rectHeight(board.bounds));

  const hiddenTextLayerIds: number[] = [];
  const texts: ClassifiedBoard['texts'] = [];
  const boxes: ClassifiedBoard['boxes'] = [];
  const plannedAssets: PlannedAssetExport[] = [];
  let assetSeq = 0;

  // Photoshop layer arrays can be bottom-to-top or top-to-bottom; we preserve caller order
  // and detect sibling clipping chains (base layer followed by clipping=true siblings).
  function walk(nodes: readonly RawPsLayerNode[], parentOpacity: number) {
    let i = 0;
    while (i < nodes.length) {
      const node = nodes[i];
      if (!node.visible || node.opacity <= 0) {
        i++;
        continue;
      }
      const alpha = clamp01(parentOpacity * node.opacity);
      if (alpha <= 0) {
        i++;
        continue;
      }

      // Collect any immediately following layers clipped to this base layer.
      const clippedChain: RawPsLayerNode[] = [];
      let j = i + 1;
      while (j < nodes.length && nodes[j].clipping) {
        if (nodes[j].visible && nodes[j].opacity > 0) clippedChain.push(nodes[j]);
        j++;
      }

      if (clippedChain.length > 0 && !hasVisibleText(node) && !clippedChain.some(hasVisibleText)) {
        const w = rectWidth(node.bounds);
        const h = rectHeight(node.bounds);
        if (w > 0 && h > 0 && overlapsBoard(node.bounds, board.bounds)) {
          plannedAssets.push({
            exportId: `${board.slug}-exp-${++assetSeq}`,
            layerIds: [node.id, ...clippedChain.map((c) => c.id)],
            name: node.name,
            x: Math.round(node.bounds.left) - bx,
            y: Math.round(node.bounds.top) - by,
            w,
            h,
            opacity: alpha,
            kind: inferAssetKind(node, w, h),
          });
        }
        i = j;
        continue;
      }

      if (node.kind === 'text') {
        const rawText = node.text?.text ?? '';
        const text = rawText.replace(/\r\n?/g, '\n');
        const w = rectWidth(node.bounds);
        const h = rectHeight(node.bounds);
        if (text.trim() && w > 0 && h > 0 && overlapsBoard(node.bounds, board.bounds)) {
          hiddenTextLayerIds.push(node.id);
          texts.push({
            id: `t-${node.id}`,
            name: node.name,
            text,
            x: Math.round(node.bounds.left) - bx,
            y: Math.round(node.bounds.top) - by,
            w,
            h,
            ...(node.text?.fontSize ? { fontSize: node.text.fontSize } : {}),
            ...(node.text?.fontFamily ? { fontFamily: node.text.fontFamily } : {}),
            ...(node.text?.fontWeight ? { fontWeight: node.text.fontWeight } : {}),
            ...(node.text?.color ? { color: rgbToCss(node.text.color) } : {}),
            ...(node.text?.align ? { align: node.text.align } : {}),
            ...(node.text?.lineHeight ? { lineHeight: node.text.lineHeight } : {}),
            ...(node.text?.letterSpacing !== undefined
              ? { letterSpacing: node.text.letterSpacing }
              : {}),
            ...(alpha < 1 ? { opacity: Math.round(alpha * 1000) / 1000 } : {}),
          });
        }
        i++;
        continue;
      }

      if (node.kind === 'group') {
        if (shouldFoldGroupAsAsset(node, board.bounds)) {
          const w = rectWidth(node.bounds);
          const h = rectHeight(node.bounds);
          if (w > 0 && h > 0 && overlapsBoard(node.bounds, board.bounds)) {
            plannedAssets.push({
              exportId: `${board.slug}-exp-${++assetSeq}`,
              layerIds: [node.id],
              name: node.name,
              x: Math.round(node.bounds.left) - bx,
              y: Math.round(node.bounds.top) - by,
              w,
              h,
              opacity: alpha,
              kind: inferAssetKind(node, w, h),
            });
          }
        } else if (node.children?.length) {
          walk(node.children, alpha);
        }
        i++;
        continue;
      }

      const w = rectWidth(node.bounds);
      const h = rectHeight(node.bounds);
      if (w <= 0 || h <= 0 || !overlapsBoard(node.bounds, board.bounds)) {
        i++;
        continue;
      }

      if (isPureCssBox(node)) {
        const fillAlpha = clamp01(node.fillOpacity ?? 1);
        const fill =
          node.fillColor && fillAlpha > 0 ? rgbToCss(node.fillColor, fillAlpha) : undefined;
        const gradient = node.gradientFill ? psGradientToCss(node.gradientFill) : undefined;
        const border =
          node.stroke && node.stroke.width > 0
            ? `${Math.round(node.stroke.width * 10) / 10}px ${node.stroke.dashed ? 'dashed' : 'solid'} ${rgbToCss(node.stroke.color, node.stroke.opacity ?? 1)}`
            : undefined;
        const shadow = psShadowToCss(node.shadows);
        const radii = node.radii?.some((r) => r > 0) ? node.radii : undefined;

        boxes.push({
          id: `b-${node.id}`,
          name: node.name,
          x: Math.round(node.bounds.left) - bx,
          y: Math.round(node.bounds.top) - by,
          w,
          h,
          ...(fill ? { fill } : {}),
          ...(gradient ? { gradient } : {}),
          ...(border ? { border } : {}),
          ...(radii ? { radii } : {}),
          ...(shadow ? { shadow } : {}),
          ...(alpha < 1 ? { opacity: Math.round(alpha * 1000) / 1000 } : {}),
        });
        i++;
        continue;
      }

      if (node.kind !== 'adjustment') {
        plannedAssets.push({
          exportId: `${board.slug}-exp-${++assetSeq}`,
          layerIds: [node.id],
          name: node.name,
          x: Math.round(node.bounds.left) - bx,
          y: Math.round(node.bounds.top) - by,
          w,
          h,
          opacity: alpha,
          kind: inferAssetKind(node, w, h),
        });
      }
      i++;
    }
  }

  walk(board.layers, 1);

  return {
    slug: board.slug,
    title: board.title,
    width: bw,
    height: bh,
    x: bx,
    y: by,
    hiddenTextLayerIds,
    texts,
    boxes,
    plannedAssets,
  };
}

export function summarizeBoardTokens(boards: readonly ClassifiedBoard[]) {
  const colorCounts = new Map<string, number>();
  const fontSizes = new Set<number>();
  const radii = new Set<number>();
  const fonts = new Set<string>();

  const trackColor = (css: string | undefined) => {
    if (!css) return;
    const hex = /^#[0-9a-f]{6}$/i.exec(css.trim());
    if (hex) {
      const k = hex[0].toLowerCase();
      colorCounts.set(k, (colorCounts.get(k) ?? 0) + 1);
    }
  };

  for (const board of boards) {
    for (const t of board.texts) {
      trackColor(t.color);
      if (t.fontSize && t.fontSize > 0) fontSizes.add(Math.round(t.fontSize));
      if (t.fontFamily) fonts.add(t.fontFamily);
    }
    for (const b of board.boxes) {
      trackColor(b.fill);
      if (b.radii) {
        for (const r of b.radii) if (r > 0) radii.add(Math.round(r));
      }
    }
  }

  return {
    colors: [...colorCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 24)
      .map(([hex, count]) => ({ hex, count })),
    fontSizes: [...fontSizes].sort((a, b) => a - b).slice(0, 24),
    radii: [...radii].sort((a, b) => a - b).slice(0, 24),
    fonts: [...fonts].slice(0, 16),
  };
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function buildPsvetPackage(input: {
  name: string;
  psVersion?: string;
  pluginVersion: string;
  scale: 1 | 2 | 3;
  boards: Array<{
    board: ClassifiedBoard;
    previewPng: Uint8Array;
    exportedAssets: ReadonlyMap<string, Uint8Array>;
  }>;
}): Uint8Array {
  const entries: ZipEntry[] = [];

  // Deduplicate identical exported PNG buffers across all artboards
  const dedupeBuckets = new Map<
    string,
    Array<{ id: string; path: string; bytes: Uint8Array; width: number; height: number }>
  >();
  const manifestAssets: Array<{ id: string; path: string; width: number; height: number }> = [];
  let uniqueAssetSeq = 0;

  const registerAsset = (bytes: Uint8Array, width: number, height: number) => {
    const key = `${bytes.byteLength}:${crc32(bytes).toString(16)}`;
    const bucket = dedupeBuckets.get(key) ?? [];
    for (const existing of bucket) {
      if (bytesEqual(existing.bytes, bytes)) return existing;
    }
    const id = `asset-${++uniqueAssetSeq}`;
    const path = `assets/${id}.png`;
    const record = { id, path, bytes, width: Math.max(1, width), height: Math.max(1, height) };
    bucket.push(record);
    dedupeBuckets.set(key, bucket);
    manifestAssets.push({ id, path, width: record.width, height: record.height });
    entries.push({ name: path, data: bytes });
    return record;
  };

  const manifestBoards = [];
  for (const item of input.boards) {
    const { board, previewPng, exportedAssets } = item;
    const previewPath = `boards/${board.slug}/preview.png`;
    const specPath = `boards/${board.slug}/spec.json`;
    entries.push({ name: previewPath, data: previewPng });

    const specAssets = [];
    for (const plan of board.plannedAssets) {
      const png = exportedAssets.get(plan.exportId);
      if (!png || png.byteLength < 8) continue;
      const asset = registerAsset(png, plan.w, plan.h);
      specAssets.push({
        id: plan.exportId,
        name: plan.name,
        assetId: asset.id,
        path: asset.path,
        x: plan.x,
        y: plan.y,
        w: plan.w,
        h: plan.h,
        ...(plan.opacity < 1 ? { opacity: Math.round(plan.opacity * 1000) / 1000 } : {}),
        kind: plan.kind,
      });
    }

    const spec = {
      id: board.slug,
      title: board.title,
      width: board.width,
      height: board.height,
      texts: board.texts,
      boxes: board.boxes,
      assets: specAssets,
    };
    entries.push({ name: specPath, data: encodeUtf8(`${JSON.stringify(spec, null, 2)}\n`) });

    manifestBoards.push({
      id: board.slug,
      title: board.title,
      width: board.width,
      height: board.height,
      x: board.x,
      y: board.y,
      preview: previewPath,
      spec: specPath,
      textCount: board.texts.length,
      boxCount: board.boxes.length,
      assetCount: specAssets.length,
    });
  }

  const manifest = {
    schemaVersion: 1,
    format: 'codekiln-ps-handoff',
    name: input.name,
    exportedAt: new Date().toISOString(),
    source: {
      app: 'photoshop',
      ...(input.psVersion ? { version: input.psVersion } : {}),
      pluginVersion: input.pluginVersion,
      scale: input.scale,
    },
    tokens: summarizeBoardTokens(input.boards.map((b) => b.board)),
    boards: manifestBoards,
    assets: manifestAssets,
  };
  entries.unshift({
    name: 'manifest.json',
    data: encodeUtf8(`${JSON.stringify(manifest, null, 2)}\n`),
  });

  return createZip(entries);
}

export function parseConnectionString(raw: string): { url: string; token: string } {
  const trimmed = raw.trim();
  const hashIndex = trimmed.indexOf('#');
  if (hashIndex >= 0) {
    return {
      url: trimmed.slice(0, hashIndex).replace(/\/+$/, ''),
      token: trimmed.slice(hashIndex + 1).trim(),
    };
  }
  return { url: trimmed.replace(/\/+$/, ''), token: '' };
}
