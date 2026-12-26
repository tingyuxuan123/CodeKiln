import { sniffImageMime } from '../imageSniff';
import { assertDesignArchivePath, decodeDesignArchive } from './archive';

export const PS_HANDOFF_EXTENSION = 'psvet';
export const PS_HANDOFF_FORMAT = 'codekiln-ps-handoff';
export const PS_HANDOFF_MAX_BYTES = 96 * 1024 * 1024;
export const PS_HANDOFF_MAX_UNCOMPRESSED_BYTES = 160 * 1024 * 1024;
export const PS_HANDOFF_MAX_FILE_BYTES = 16 * 1024 * 1024;
export const PS_HANDOFF_MAX_ENTRIES = 2000;
export const PS_HANDOFF_MAX_BOARDS = 50;
export const PS_HANDOFF_RESOURCE_DIR = 'design-resources/ps-handoff';
const MAX_ASSETS = 1500;
const MAX_NODES_PER_KIND = 1000;

export type PsDesignScale = 1 | 2 | 3;

export interface PsColorToken {
  hex: string;
  count: number;
}

export interface PsHandoffTokens {
  colors: PsColorToken[];
  fontSizes: number[];
  radii: number[];
  fonts: string[];
}

export interface PsBoardSummary {
  id: string;
  title: string;
  width: number;
  height: number;
  x: number;
  y: number;
  preview: string;
  spec: string;
  textCount: number;
  boxCount: number;
  assetCount: number;
}

export interface PsAssetMeta {
  id: string;
  path: string;
  width: number;
  height: number;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  sha256?: string;
}

export interface PsTextNode {
  id: string;
  name: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: number;
  color?: string;
  align?: 'left' | 'center' | 'right' | 'justify';
  lineHeight?: number;
  letterSpacing?: number;
  opacity?: number;
}

export interface PsBoxNode {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fill?: string;
  gradient?: string;
  border?: string;
  radii?: [number, number, number, number];
  shadow?: string;
  opacity?: number;
}

export interface PsAssetPlacement {
  id: string;
  name: string;
  assetId: string;
  path: string;
  x: number;
  y: number;
  w: number;
  h: number;
  opacity?: number;
  kind?: 'icon' | 'illustration' | 'photo' | 'decoration';
}

export interface PsBoardSpec {
  id: string;
  title: string;
  width: number;
  height: number;
  texts: PsTextNode[];
  boxes: PsBoxNode[];
  assets: PsAssetPlacement[];
}

export interface PsHandoffManifest {
  name: string;
  exportedAt: string;
  scale: PsDesignScale;
  source: {
    app: 'photoshop';
    version?: string;
    pluginVersion?: string;
  };
  tokens: PsHandoffTokens;
  boards: PsBoardSummary[];
  assets: Map<string, PsAssetMeta>;
}

export interface ParsedPsHandoff extends Omit<PsHandoffManifest, 'assets'> {
  specs: Map<string, PsBoardSpec>;
  previews: Map<string, Uint8Array>;
  previewMimes: Map<string, 'image/png' | 'image/jpeg' | 'image/webp'>;
  assets: Map<string, { meta: PsAssetMeta; bytes: Uint8Array }>;
}

type Raw = Record<string, unknown>;

function fail(reason: string): never {
  throw new Error(`Invalid PS handoff archive: ${reason}`);
}

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const finite = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1_000_000;

const positiveInt = (v: unknown, max = 16384): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= max;

const cleanLabel = (value: unknown, fallback = 'Untitled', max = 120): string => {
  if (typeof value !== 'string') return fallback;
  const cleaned = value
    .replace(/[\0\r\n]+/g, ' ')
    .trim()
    .slice(0, max);
  return cleaned || fallback;
};

const BOARD_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const ASSET_ID_RE = /^[a-z0-9][a-z0-9_-]{0,95}$/i;
const ASSET_PATH_RE = /^assets\/[a-z0-9][a-z0-9_.-]{0,127}\.(?:png|jpe?g|webp)$/i;
const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const CSS_COLOR_RE = /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\([^()<>]{1,64}\))$/i;
const SAFE_GRADIENT_RE = /^(?:linear|radial)-gradient\([^<>;"'`]{4,240}\)$/i;
const SAFE_BORDER_RE =
  /^\d+(?:\.\d+)?px (?:solid|dashed) (?:#[0-9a-f]{3,8}|rgba?\([^()<>]{1,64}\))$/i;
const SAFE_SHADOW_RE = /^[0-9a-zA-Z.,() #%+-]{4,240}$/;

function isBitmapMime(mime: unknown): mime is PsAssetMeta['mimeType'] {
  return mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp';
}

export function assertPsBitmap(bytes: Uint8Array, label: string): PsAssetMeta['mimeType'] {
  const mime = sniffImageMime(bytes);
  if (!isBitmapMime(mime)) {
    fail(`${label} must be a PNG, JPEG, or WebP bitmap`);
  }
  return mime;
}

function normalizeScale(
  value: unknown,
  boards: Array<{ width: number; height: number }>
): PsDesignScale {
  if (value === 1 || value === 2 || value === 3) return value;
  return inferPsDesignScale(boards);
}

export function inferPsDesignScale(
  boards: ReadonlyArray<{ width: number; height: number }>
): PsDesignScale {
  if (!boards.length) return 1;
  const widths = boards.map((b) => b.width).sort((a, b) => a - b);
  const medianW = widths[Math.floor(widths.length / 2)];
  const portrait = boards.filter((b) => b.height >= b.width).length >= boards.length / 2;
  if (portrait && medianW >= 640 && medianW <= 860) return 2;
  if (portrait && medianW >= 1080 && medianW <= 1290) return 3;
  return 1;
}

export function isPsHandoffFileName(fileName: string): boolean {
  return fileName.toLowerCase().endsWith(`.${PS_HANDOFF_EXTENSION}`);
}

export function assertPsHandoffPath(path: string): void {
  assertDesignArchivePath(path);
  if (path === 'manifest.json' || ASSET_PATH_RE.test(path)) return;
  if (/^boards\/[a-z0-9][a-z0-9_-]{0,63}\/preview\.(?:png|jpe?g|webp)$/i.test(path)) return;
  if (/^boards\/[a-z0-9][a-z0-9_-]{0,63}\/spec\.json$/i.test(path)) return;
  fail(`unsupported file "${path}"`);
}

function decodeJson(bytes: Uint8Array, label: string): unknown {
  if (bytes.byteLength > PS_HANDOFF_MAX_FILE_BYTES) fail(`${label} exceeds size limit`);
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return JSON.parse(text);
  } catch {
    fail(`invalid JSON in ${label}`);
  }
}

function parseTokens(raw: unknown): PsHandoffTokens {
  if (!isRecord(raw)) return { colors: [], fontSizes: [], radii: [], fonts: [] };
  const colors: PsColorToken[] = [];
  if (Array.isArray(raw.colors)) {
    for (const item of raw.colors.slice(0, 64)) {
      if (!isRecord(item) || typeof item.hex !== 'string' || !HEX_COLOR_RE.test(item.hex)) continue;
      const count = finite(item.count) && item.count > 0 ? Math.round(item.count) : 1;
      colors.push({ hex: item.hex.toLowerCase(), count });
    }
  }
  const nums = (list: unknown, max: number) =>
    Array.isArray(list)
      ? [
          ...new Set(
            list
              .filter((v): v is number => finite(v) && v > 0 && v <= max)
              .map((v) => Math.round(v * 10) / 10)
          ),
        ]
          .sort((a, b) => a - b)
          .slice(0, 32)
      : [];
  const fonts = Array.isArray(raw.fonts)
    ? [
        ...new Set(
          raw.fonts
            .filter((v): v is string => typeof v === 'string')
            .map((v) =>
              v
                .replace(/[\0\r\n"'<>]+/g, '')
                .trim()
                .slice(0, 80)
            )
            .filter(Boolean)
        ),
      ].slice(0, 24)
    : [];
  return {
    colors,
    fontSizes: nums(raw.fontSizes, 400),
    radii: nums(raw.radii, 500),
    fonts,
  };
}

function normalizeNewlines(value: string): string {
  return value.replace(/\r\n?/g, '\n');
}

function parseRadii(raw: unknown): [number, number, number, number] | undefined {
  if (finite(raw) && raw > 0) {
    const r = Math.min(500, Math.round(raw * 10) / 10);
    return [r, r, r, r];
  }
  if (!Array.isArray(raw) || raw.length !== 4) return undefined;
  const nums = raw.map((n) => (finite(n) && n >= 0 ? Math.min(500, Math.round(n * 10) / 10) : -1));
  if (nums.some((n) => n < 0) || nums.every((n) => n === 0)) return undefined;
  return [nums[0], nums[1], nums[2], nums[3]];
}

export function parsePsBoardSpec(
  bytes: Uint8Array,
  board: PsBoardSummary,
  assetById: ReadonlyMap<string, PsAssetMeta>
): PsBoardSpec {
  const raw = decodeJson(bytes, board.spec);
  if (!isRecord(raw)) fail(`spec for ${board.id} must be an object`);
  const texts: PsTextNode[] = [];
  if (Array.isArray(raw.texts)) {
    for (const [idx, item] of raw.texts.slice(0, MAX_NODES_PER_KIND).entries()) {
      if (!isRecord(item) || typeof item.text !== 'string') continue;
      const text = normalizeNewlines(item.text).slice(0, 8192);
      if (!text.trim()) continue;
      if (!finite(item.x) || !finite(item.y) || !finite(item.w) || !finite(item.h)) continue;
      const node: PsTextNode = {
        id: cleanLabel(item.id, `t-${idx + 1}`, 64),
        name: cleanLabel(item.name, `Text ${idx + 1}`, 120),
        text,
        x: Math.round(item.x),
        y: Math.round(item.y),
        w: Math.max(1, Math.round(item.w)),
        h: Math.max(1, Math.round(item.h)),
      };
      if (finite(item.fontSize) && item.fontSize > 0 && item.fontSize <= 500)
        node.fontSize = Math.round(item.fontSize * 10) / 10;
      if (typeof item.fontFamily === 'string') {
        const family = item.fontFamily
          .replace(/[\0\r\n"'<>]+/g, '')
          .trim()
          .slice(0, 80);
        if (family) node.fontFamily = family;
      }
      if (finite(item.fontWeight) && item.fontWeight >= 100 && item.fontWeight <= 1000)
        node.fontWeight = Math.round(item.fontWeight);
      if (typeof item.color === 'string' && CSS_COLOR_RE.test(item.color.trim()))
        node.color = item.color.trim();
      if (
        item.align === 'left' ||
        item.align === 'center' ||
        item.align === 'right' ||
        item.align === 'justify'
      )
        node.align = item.align;
      if (finite(item.lineHeight) && item.lineHeight > 0 && item.lineHeight <= 1000)
        node.lineHeight = Math.round(item.lineHeight * 10) / 10;
      if (finite(item.letterSpacing) && Math.abs(item.letterSpacing) <= 200)
        node.letterSpacing = Math.round(item.letterSpacing * 10) / 10;
      if (finite(item.opacity) && item.opacity >= 0 && item.opacity < 1)
        node.opacity = Math.round(item.opacity * 1000) / 1000;
      texts.push(node);
    }
  }

  const boxes: PsBoxNode[] = [];
  if (Array.isArray(raw.boxes)) {
    for (const [idx, item] of raw.boxes.slice(0, MAX_NODES_PER_KIND).entries()) {
      if (!isRecord(item)) continue;
      if (!finite(item.x) || !finite(item.y) || !finite(item.w) || !finite(item.h)) continue;
      if (item.w <= 0 || item.h <= 0) continue;
      const node: PsBoxNode = {
        id: cleanLabel(item.id, `b-${idx + 1}`, 64),
        name: cleanLabel(item.name, `Box ${idx + 1}`, 120),
        x: Math.round(item.x),
        y: Math.round(item.y),
        w: Math.max(1, Math.round(item.w)),
        h: Math.max(1, Math.round(item.h)),
      };
      if (typeof item.fill === 'string' && CSS_COLOR_RE.test(item.fill.trim()))
        node.fill = item.fill.trim();
      if (typeof item.gradient === 'string' && SAFE_GRADIENT_RE.test(item.gradient.trim()))
        node.gradient = item.gradient.trim();
      if (typeof item.border === 'string' && SAFE_BORDER_RE.test(item.border.trim()))
        node.border = item.border.trim();
      const radii = parseRadii(item.radii ?? item.borderRadius);
      if (radii) node.radii = radii;
      if (typeof item.shadow === 'string' && SAFE_SHADOW_RE.test(item.shadow.trim()))
        node.shadow = item.shadow.trim();
      if (finite(item.opacity) && item.opacity >= 0 && item.opacity < 1)
        node.opacity = Math.round(item.opacity * 1000) / 1000;
      if (node.fill || node.gradient || node.border || node.shadow) boxes.push(node);
    }
  }

  const assets: PsAssetPlacement[] = [];
  if (Array.isArray(raw.assets)) {
    for (const [idx, item] of raw.assets.slice(0, MAX_NODES_PER_KIND).entries()) {
      if (!isRecord(item) || typeof item.assetId !== 'string') continue;
      const meta = assetById.get(item.assetId);
      if (!meta) fail(`spec for ${board.id} references unknown asset ${item.assetId}`);
      if (!finite(item.x) || !finite(item.y) || !finite(item.w) || !finite(item.h)) continue;
      if (item.w <= 0 || item.h <= 0) continue;
      const node: PsAssetPlacement = {
        id: cleanLabel(item.id, `a-${idx + 1}`, 64),
        name: cleanLabel(item.name, meta.id, 120),
        assetId: meta.id,
        path: meta.path,
        x: Math.round(item.x),
        y: Math.round(item.y),
        w: Math.max(1, Math.round(item.w)),
        h: Math.max(1, Math.round(item.h)),
      };
      if (finite(item.opacity) && item.opacity >= 0 && item.opacity < 1)
        node.opacity = Math.round(item.opacity * 1000) / 1000;
      if (
        item.kind === 'icon' ||
        item.kind === 'illustration' ||
        item.kind === 'photo' ||
        item.kind === 'decoration'
      )
        node.kind = item.kind;
      assets.push(node);
    }
  }

  return {
    id: board.id,
    title: board.title,
    width: board.width,
    height: board.height,
    texts,
    boxes,
    assets,
  };
}

/** Metadata only. Counts and MIME are hints until the corresponding spec/bitmap is read. */
export function parsePsHandoffManifest(manifestBytes: Uint8Array): PsHandoffManifest {
  const rawManifest = decodeJson(manifestBytes, 'manifest.json');
  if (!isRecord(rawManifest)) fail('manifest.json must be an object');
  if (rawManifest.format !== PS_HANDOFF_FORMAT) fail('unsupported manifest format');
  if (rawManifest.schemaVersion !== 1) fail('unsupported manifest schemaVersion');
  if (!Array.isArray(rawManifest.boards) || rawManifest.boards.length === 0)
    fail('manifest must include at least one board');
  if (rawManifest.boards.length > PS_HANDOFF_MAX_BOARDS)
    fail(`too many boards (max ${PS_HANDOFF_MAX_BOARDS})`);

  const assetById = new Map<string, PsAssetMeta>();
  if (rawManifest.assets !== undefined && !Array.isArray(rawManifest.assets))
    fail('invalid manifest assets');
  if (Array.isArray(rawManifest.assets)) {
    if (rawManifest.assets.length > MAX_ASSETS) fail(`too many assets (max ${MAX_ASSETS})`);
    for (const rawAsset of rawManifest.assets) {
      if (!isRecord(rawAsset)) fail('invalid asset entry');
      if (typeof rawAsset.id !== 'string' || !ASSET_ID_RE.test(rawAsset.id))
        fail('invalid asset id');
      if (typeof rawAsset.path !== 'string' || !ASSET_PATH_RE.test(rawAsset.path))
        fail(`invalid asset path for ${rawAsset.id}`);
      const mimeType = isBitmapMime(rawAsset.mimeType)
        ? rawAsset.mimeType
        : /\.webp$/i.test(rawAsset.path)
          ? 'image/webp'
          : /\.jpe?g$/i.test(rawAsset.path)
            ? 'image/jpeg'
            : 'image/png';
      const width = positiveInt(rawAsset.width) ? rawAsset.width : 1;
      const height = positiveInt(rawAsset.height) ? rawAsset.height : 1;
      const meta: PsAssetMeta = {
        id: rawAsset.id,
        path: rawAsset.path,
        width,
        height,
        mimeType,
        ...(typeof rawAsset.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(rawAsset.sha256)
          ? { sha256: rawAsset.sha256.toLowerCase() }
          : {}),
      };
      if (assetById.has(meta.id)) fail(`duplicate asset id ${meta.id}`);
      assetById.set(meta.id, meta);
    }
  }

  const boards: PsBoardSummary[] = [];
  const boardIds = new Set<string>();
  const count = (value: unknown) => (positiveInt(value, MAX_NODES_PER_KIND) ? value : 0);

  for (const rawBoard of rawManifest.boards) {
    if (!isRecord(rawBoard)) fail('invalid board entry');
    if (typeof rawBoard.id !== 'string' || !BOARD_ID_RE.test(rawBoard.id)) fail('invalid board id');
    if (boardIds.has(rawBoard.id.toLowerCase())) fail(`duplicate board id ${rawBoard.id}`);
    boardIds.add(rawBoard.id.toLowerCase());

    if (!positiveInt(rawBoard.width) || !positiveInt(rawBoard.height))
      fail(`invalid board dimensions for ${rawBoard.id}`);
    if (rawBoard.width * rawBoard.height > 64 * 1024 * 1024)
      fail(`board ${rawBoard.id} exceeds pixel limit`);

    const previewPath =
      typeof rawBoard.preview === 'string' ? rawBoard.preview : `boards/${rawBoard.id}/preview.png`;
    if (!new RegExp(`^boards/${rawBoard.id}/preview\\.(?:png|jpe?g|webp)$`, 'i').test(previewPath))
      fail(`invalid preview path for ${rawBoard.id}`);
    const specPath =
      typeof rawBoard.spec === 'string' ? rawBoard.spec : `boards/${rawBoard.id}/spec.json`;
    if (specPath !== `boards/${rawBoard.id}/spec.json`)
      fail(`invalid spec path for ${rawBoard.id}`);

    boards.push({
      id: rawBoard.id,
      title: cleanLabel(rawBoard.title, rawBoard.id, 120),
      width: rawBoard.width,
      height: rawBoard.height,
      x: finite(rawBoard.x) ? Math.round(rawBoard.x) : 0,
      y: finite(rawBoard.y) ? Math.round(rawBoard.y) : 0,
      preview: previewPath,
      spec: specPath,
      textCount: count(rawBoard.textCount),
      boxCount: count(rawBoard.boxCount),
      assetCount: count(rawBoard.assetCount),
    });
  }

  const rawSource = isRecord(rawManifest.source) ? rawManifest.source : {};
  const scale = normalizeScale(rawSource.scale, boards);

  return {
    name: cleanLabel(rawManifest.name, 'Photoshop Design', 120),
    exportedAt:
      typeof rawManifest.exportedAt === 'string'
        ? rawManifest.exportedAt.slice(0, 64)
        : new Date().toISOString(),
    scale,
    source: {
      app: 'photoshop',
      ...(typeof rawSource.version === 'string'
        ? { version: cleanLabel(rawSource.version, '', 40) || undefined }
        : {}),
      ...(typeof rawSource.pluginVersion === 'string'
        ? { pluginVersion: cleanLabel(rawSource.pluginVersion, '', 40) || undefined }
        : {}),
    },
    tokens: parseTokens(rawManifest.tokens),
    boards: boards.sort((a, b) => a.y - b.y || a.x - b.x),
    assets: assetById,
  };
}

export function parsePsHandoffArchive(bytes: Uint8Array): ParsedPsHandoff {
  const entries = decodeDesignArchive(bytes, {
    maxCompressedBytes: PS_HANDOFF_MAX_BYTES,
    maxUncompressedBytes: PS_HANDOFF_MAX_UNCOMPRESSED_BYTES,
    maxFileBytes: PS_HANDOFF_MAX_FILE_BYTES,
    maxEntries: PS_HANDOFF_MAX_ENTRIES,
  });
  for (const path of entries.keys()) assertPsHandoffPath(path);
  const manifestBytes = entries.get('manifest.json');
  if (!manifestBytes) fail('missing manifest.json');
  const manifest = parsePsHandoffManifest(manifestBytes);

  const assets: ParsedPsHandoff['assets'] = new Map();
  for (const meta of manifest.assets.values()) {
    const assetBytes = entries.get(meta.path);
    if (!assetBytes) fail(`missing asset file ${meta.path}`);
    meta.mimeType = assertPsBitmap(assetBytes, meta.path);
    assets.set(meta.id, { meta, bytes: assetBytes });
  }

  const previews: ParsedPsHandoff['previews'] = new Map();
  const previewMimes: ParsedPsHandoff['previewMimes'] = new Map();
  const specs: ParsedPsHandoff['specs'] = new Map();
  for (const board of manifest.boards) {
    const previewBytes = entries.get(board.preview);
    if (!previewBytes) fail(`missing preview for ${board.id}`);
    previewMimes.set(board.id, assertPsBitmap(previewBytes, board.preview));
    previews.set(board.id, previewBytes);
    const specBytes = entries.get(board.spec);
    if (!specBytes) fail(`missing spec for ${board.id}`);
    const spec = parsePsBoardSpec(specBytes, board, manifest.assets);
    board.textCount = spec.texts.length;
    board.boxCount = spec.boxes.length;
    board.assetCount = spec.assets.length;
    specs.set(board.id, spec);
  }
  return { ...manifest, specs, previews, previewMimes, assets };
}

function roundLogical(value: number, scale: PsDesignScale): number {
  const scaled = value / scale;
  return Math.round(scaled * 10) / 10;
}

function hexLuminance(hex: string): number {
  let clean = hex.slice(1);
  if (clean.length === 3) clean = clean.replace(/(.)/g, '$1$1');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function hexSaturation(hex: string): number {
  let clean = hex.slice(1);
  if (clean.length === 3) clean = clean.replace(/(.)/g, '$1$1');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}

function buildThemeCss(tokens: PsHandoffTokens): string {
  const colors = [...tokens.colors].sort((a, b) => b.count - a.count);
  const accent =
    colors.find(
      (c) =>
        hexSaturation(c.hex) >= 0.35 && hexLuminance(c.hex) > 0.08 && hexLuminance(c.hex) < 0.85
    )?.hex ?? '#007bff';
  const surface = colors.find((c) => hexLuminance(c.hex) >= 0.9)?.hex ?? '#f5f7fa';
  const card = colors.find((c) => hexLuminance(c.hex) >= 0.97)?.hex ?? '#ffffff';
  const ink = colors.find((c) => hexLuminance(c.hex) <= 0.25)?.hex ?? '#1f2329';
  const muted =
    colors.find(
      (c) => hexSaturation(c.hex) < 0.2 && hexLuminance(c.hex) > 0.25 && hexLuminance(c.hex) < 0.65
    )?.hex ?? '#666666';
  const border =
    colors.find(
      (c) => hexSaturation(c.hex) < 0.2 && hexLuminance(c.hex) >= 0.78 && hexLuminance(c.hex) < 0.94
    )?.hex ?? '#e8ebf4';

  const paletteVars = colors
    .slice(0, 12)
    .map((c, i) => `  --color-ps-${i + 1}: ${c.hex}; /* used ${c.count}x */`)
    .join('\n');

  return [
    '/* Auto-extracted from Photoshop UXP handoff. Refine tokens as needed in your .vetd theme.css. */',
    '@theme {',
    `  --color-primary: ${accent};`,
    '  --color-primary-foreground: #ffffff;',
    `  --color-surface: ${surface};`,
    `  --color-surface-foreground: ${ink};`,
    `  --color-card: ${card};`,
    `  --color-muted: ${muted};`,
    `  --color-border: ${border};`,
    ...(paletteVars ? ['', paletteVars] : []),
    '}',
    '',
  ].join('\n');
}

function buildDesignMd(
  parsed: ParsedPsHandoff,
  selected: PsBoardSummary[],
  scale: PsDesignScale
): string {
  const boardLines = selected
    .map(
      (b) =>
        `- **${b.title}** (\`${b.id}\`): PS ${b.width}×${b.height} → Vetta 逻辑尺寸 **${Math.round(b.width / scale)}×${Math.round(b.height / scale)}** | 参考图 \`${b.preview}\` | 标注 \`${b.spec}\`（${b.textCount} 段文字，${b.boxCount} 个容器，${b.assetCount} 个透明切图）`
    )
    .join('\n');

  const colorLines = parsed.tokens.colors
    .slice(0, 10)
    .map((c) => `\`${c.hex}\` (${c.count}次)`)
    .join('、');

  const fontSizes = parsed.tokens.fontSizes
    .map((s) => `${roundLogical(s, scale)}px (PS ${s})`)
    .join(', ');

  return [
    `# ${parsed.name} — Photoshop 设计还原与重构规范`,
    '',
    '## 1. 交付目标（重要）',
    '',
    '- 这份参考包来自 Photoshop UXP 插件导出，包含 **100% PS 原生渲染的画板原图**、**隐藏文字后导出的干净透明切图素材** 和 **结构化文本/容器标注**。',
    '- **目标不是生成 `position: absolute` 像素堆叠稿**，而是在 `.vetd` 中产出**可继续改版、可点击跳转交互、后续可直接落到微信小程序代码的语义化 React + Tailwind v4 画布**。',
    '',
    '## 2. 尺寸与小程序倍率规则',
    '',
    `- 原始 PS 倍率：**@${scale}x**。`,
    scale === 2
      ? '- Vetta 画框统一使用 **1x 逻辑像素**（PS 像素 ÷ 2，例如 `750×1547` → `375×774`，PS `28px` 字号 → `14px`）。后续落地微信小程序代码时，`1px = 2rpx` 直接一一对应。'
      : `- Vetta 画框统一使用 **1x 逻辑像素**（PS 像素 ÷ ${scale}）。`,
    '- 每个 `spec.json` 都同时附带了 `logicalWidth` / `logicalHeight` / `logicalFontSize` / `logicalRadii` 等已换算字段，直接照用即可。',
    '',
    '## 3. 本批画板清单',
    '',
    boardLines,
    '',
    '## 4. 提取的视觉令牌',
    '',
    `- 高频色板：${colorLines || '见各画板 spec.json'}`,
    `- 常用字号：${fontSizes || '见各画板 spec.json'}`,
    `- 字体参考：${parsed.tokens.fonts.join('、') || '系统无衬线字体（PingFang SC / Microsoft YaHei）'}`,
    '',
    '## 5. 重构执行规范（必守）',
    '',
    '1. **先读原图与标注**：写每个画框前，先用图片读取工具查看对应 `boards/<id>/preview.png`，再读 `boards/<id>/spec.json` 核对精确文案、颜色、字号、圆角和切图路径。',
    '2. **禁止全屏绝对定位**：用 Flex / Grid + Tailwind v4 构建清晰布局层次；仅在角标、浮标、背景装饰等确实需要叠层的局部使用 `relative`/`absolute`。',
    '3. **抽离共享结构并打通交互**：多页共享的顶部导航、底部 TabBar、业务卡片抽到 `components/` 或 `frames/_layout.tsx`；按页面关系用 `react-router` 的 `<Link>` / `useNavigate` 连成可点击原型。',
    '4. **直接复用干净透明切图**：把需要用到的 `assets/*.png` 拷入 `.vetd/assets/` 并通过相对 `import` 引入；不要试图用 CSS `<div>` 拼插画、复杂图标或带蒙版的装饰图。',
    '5. **强制视觉自检闭环**：每完成一批画框后，调用 `vetd_screenshot` 截图，并与对应 `boards/<id>/preview.png` 逐项比对（配色、渐变方向、圆角、阴影、文案、对齐、图标比例），有明显差异立刻用最小编辑修正。',
    '',
  ].join('\n');
}

function buildIndexMd(parsed: ParsedPsHandoff, paths: string[]): string {
  const hints: Record<string, string> = {
    'DESIGN.md': 'Photoshop handoff contract & logical-px / mini-program rules — read this first',
    'theme.css':
      'extracted Tailwind v4 @theme tokens — copy into the design theme.css after vetd_create',
    'manifest.json': 'selected artboards and deduplicated asset inventory',
  };
  const lines = paths.map((p) => {
    const hint =
      hints[p] ??
      (p.endsWith('/preview.png') || p.endsWith('/preview.jpg') || p.endsWith('/preview.webp')
        ? 'full Photoshop native render — visual ground truth for vetd_screenshot comparison'
        : p.endsWith('/spec.json')
          ? 'structured text, container box, and transparent asset placement spec (with logical px)'
          : p.startsWith('assets/')
            ? 'clean transparent PNG asset exported from Photoshop (copy into .vetd/assets/ when used)'
            : undefined);
    return hint ? `- ${p} — ${hint}` : `- ${p}`;
  });

  return [
    `# ${parsed.name} — Photoshop handoff pack`,
    '',
    'Exported from Photoshop UXP plugin into CodeKiln.',
    'Files in this pack:',
    '',
    ...lines,
    '',
  ].join('\n');
}

function enrichBoardSpec(spec: PsBoardSpec, scale: PsDesignScale) {
  return {
    ...spec,
    scale,
    logicalWidth: Math.round(spec.width / scale),
    logicalHeight: Math.round(spec.height / scale),
    texts: spec.texts.map((t) => ({
      ...t,
      logicalX: roundLogical(t.x, scale),
      logicalY: roundLogical(t.y, scale),
      logicalW: roundLogical(t.w, scale),
      logicalH: roundLogical(t.h, scale),
      ...(t.fontSize !== undefined ? { logicalFontSize: roundLogical(t.fontSize, scale) } : {}),
      ...(t.lineHeight !== undefined
        ? { logicalLineHeight: roundLogical(t.lineHeight, scale) }
        : {}),
    })),
    boxes: spec.boxes.map((b) => ({
      ...b,
      logicalX: roundLogical(b.x, scale),
      logicalY: roundLogical(b.y, scale),
      logicalW: roundLogical(b.w, scale),
      logicalH: roundLogical(b.h, scale),
      ...(b.radii
        ? {
            logicalRadii: b.radii.map((r) => roundLogical(r, scale)) as [
              number,
              number,
              number,
              number,
            ],
          }
        : {}),
    })),
    assets: spec.assets.map((a) => ({
      ...a,
      logicalX: roundLogical(a.x, scale),
      logicalY: roundLogical(a.y, scale),
      logicalW: roundLogical(a.w, scale),
      logicalH: roundLogical(a.h, scale),
    })),
  };
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256HexSync(data: Uint8Array): string {
  const len = data.byteLength;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('');
}

function extFromBitmapMime(mime: PsAssetMeta['mimeType']): 'png' | 'jpg' | 'webp' {
  return mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
}

function mergeTokens(existing: PsHandoffTokens, incoming: PsHandoffTokens): PsHandoffTokens {
  const colorCounts = new Map<string, number>();
  for (const c of [...existing.colors, ...incoming.colors]) {
    colorCounts.set(c.hex, Math.max(colorCounts.get(c.hex) ?? 0, c.count));
  }
  return {
    colors: [...colorCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 64)
      .map(([hex, count]) => ({ hex, count })),
    fontSizes: [...new Set([...existing.fontSizes, ...incoming.fontSizes])]
      .sort((a, b) => a - b)
      .slice(0, 32),
    radii: [...new Set([...existing.radii, ...incoming.radii])].sort((a, b) => a - b).slice(0, 32),
    fonts: [...new Set([...incoming.fonts, ...existing.fonts])].slice(0, 24),
  };
}

export interface ExistingPsHandoff {
  manifest: PsHandoffManifest;
  specs: ReadonlyMap<string, PsBoardSpec>;
}

/**
 * Merge newly pushed/imported PS boards into an existing project's `ps-handoff` bundle.
 * Preserves untouched boards & their legacy asset filenames, and writes incoming assets
 * under content-addressed `assets/asset-<sha256-16>.<ext>` paths so nothing is clobbered.
 */
export function mergePsHandoffFiles(
  existing: ExistingPsHandoff,
  incoming: ParsedPsHandoff,
  selectedBoardIds: readonly string[],
  options: { scale?: PsDesignScale } = {}
): {
  files: Map<string, Uint8Array>;
  boards: PsBoardSummary[];
  scale: PsDesignScale;
  replacedBoardCount: number;
  addedBoardCount: number;
} {
  const scale = options.scale ?? incoming.scale;
  const selectedSet = new Set(selectedBoardIds);
  const selected = incoming.boards.filter((b) => selectedSet.has(b.id));
  if (!selected.length) fail('at least one board must be selected');

  const encoder = new TextEncoder();
  const files = new Map<string, Uint8Array>();
  const boards: PsBoardSummary[] = existing.manifest.boards.map((b) => ({ ...b }));
  const indexById = new Map(boards.map((b, index) => [b.id.toLowerCase(), index]));

  // Build unique-title fallback map for boards whose PS ID changed across exports.
  const existingTitleCounts = new Map<string, number>();
  const existingIndexByUniqueTitle = new Map<string, number>();
  for (let i = 0; i < boards.length; i++) {
    const title = boards[i].title;
    const count = (existingTitleCounts.get(title) ?? 0) + 1;
    existingTitleCounts.set(title, count);
    if (count === 1) existingIndexByUniqueTitle.set(title, i);
    else existingIndexByUniqueTitle.delete(title);
  }
  const incomingUnmatchedTitleCounts = new Map<string, number>();
  for (const board of selected) {
    if (indexById.has(board.id.toLowerCase())) continue;
    incomingUnmatchedTitleCounts.set(
      board.title,
      (incomingUnmatchedTitleCounts.get(board.title) ?? 0) + 1
    );
  }

  const usedBoardIds = new Set(boards.map((b) => b.id.toLowerCase()));
  const nextBoardId = (preferred: string): string => {
    if (!usedBoardIds.has(preferred.toLowerCase())) {
      usedBoardIds.add(preferred.toLowerCase());
      return preferred;
    }
    for (let seq = 1; ; seq++) {
      const candidate = `board-${String(seq).padStart(2, '0')}`;
      if (!usedBoardIds.has(candidate)) {
        usedBoardIds.add(candidate);
        return candidate;
      }
    }
  };

  const mergedAssets = new Map<string, PsAssetMeta>(existing.manifest.assets);
  const assetBySha = new Map<string, PsAssetMeta>();
  for (const meta of mergedAssets.values()) {
    if (meta.sha256) assetBySha.set(meta.sha256, meta);
  }

  const registerIncomingAsset = (incomingAssetId: string): PsAssetMeta => {
    const entry = incoming.assets.get(incomingAssetId);
    if (!entry) fail(`missing incoming asset ${incomingAssetId}`);
    const sha256 = sha256HexSync(entry.bytes);
    const existingSame = assetBySha.get(sha256);
    if (existingSame) return existingSame;
    const ext = extFromBitmapMime(entry.meta.mimeType);
    let id = `asset-${sha256.slice(0, 16)}`;
    for (let suffix = 2; mergedAssets.has(id); suffix++) {
      id = `asset-${sha256.slice(0, 16)}-${suffix}`;
    }
    const meta: PsAssetMeta = {
      id,
      path: `assets/${id}.${ext}`,
      width: entry.meta.width,
      height: entry.meta.height,
      mimeType: entry.meta.mimeType,
      sha256,
    };
    mergedAssets.set(id, meta);
    assetBySha.set(sha256, meta);
    files.set(meta.path, entry.bytes);
    return meta;
  };

  let replacedBoardCount = 0;
  let addedBoardCount = 0;
  const updatedBoardIds = new Set<string>();
  const referencedAssetIds = new Set<string>();

  for (const incomingBoard of selected) {
    const preview = incoming.previews.get(incomingBoard.id);
    const previewMime = incoming.previewMimes.get(incomingBoard.id);
    const spec = incoming.specs.get(incomingBoard.id);
    if (!preview || !previewMime || !spec) fail(`incomplete board ${incomingBoard.id}`);

    let matchIndex = indexById.get(incomingBoard.id.toLowerCase());
    if (matchIndex === undefined && incomingUnmatchedTitleCounts.get(incomingBoard.title) === 1) {
      matchIndex = existingIndexByUniqueTitle.get(incomingBoard.title);
    }

    const targetId =
      matchIndex !== undefined ? boards[matchIndex].id : nextBoardId(incomingBoard.id);
    const previewPath = `boards/${targetId}/preview.${extFromBitmapMime(previewMime)}`;
    const specPath = `boards/${targetId}/spec.json`;
    files.set(previewPath, preview);

    const remappedSpec: PsBoardSpec = {
      ...spec,
      id: targetId,
      assets: spec.assets.map((placement) => {
        const meta = registerIncomingAsset(placement.assetId);
        referencedAssetIds.add(meta.id);
        return { ...placement, assetId: meta.id, path: meta.path };
      }),
    };
    files.set(
      specPath,
      encoder.encode(`${JSON.stringify(enrichBoardSpec(remappedSpec, scale), null, 2)}\n`)
    );

    const summary: PsBoardSummary = {
      id: targetId,
      title: incomingBoard.title,
      width: incomingBoard.width,
      height: incomingBoard.height,
      x: incomingBoard.x,
      y: incomingBoard.y,
      preview: previewPath,
      spec: specPath,
      textCount: remappedSpec.texts.length,
      boxCount: remappedSpec.boxes.length,
      assetCount: remappedSpec.assets.length,
    };

    if (matchIndex !== undefined) {
      boards[matchIndex] = summary;
      replacedBoardCount++;
    } else {
      boards.push(summary);
      indexById.set(targetId.toLowerCase(), boards.length - 1);
      addedBoardCount++;
    }
    updatedBoardIds.add(targetId);
  }

  if (boards.length > PS_HANDOFF_MAX_BOARDS) {
    fail(`too many boards after merge (max ${PS_HANDOFF_MAX_BOARDS})`);
  }

  // Keep assets referenced by untouched boards as well.
  for (const board of boards) {
    if (updatedBoardIds.has(board.id)) continue;
    const oldSpec = existing.specs.get(board.id);
    if (!oldSpec) {
      for (const id of existing.manifest.assets.keys()) referencedAssetIds.add(id);
      break;
    }
    for (const placement of oldSpec.assets) referencedAssetIds.add(placement.assetId);
  }

  const manifestAssets = [...referencedAssetIds]
    .map((id) => mergedAssets.get(id))
    .filter((meta): meta is PsAssetMeta => meta !== undefined);
  if (manifestAssets.length > MAX_ASSETS) {
    fail(`too many assets after merge (max ${MAX_ASSETS})`);
  }

  const tokens = mergeTokens(existing.manifest.tokens, incoming.tokens);
  const mergedForDocs: ParsedPsHandoff = {
    ...incoming,
    name: existing.manifest.name || incoming.name,
    scale,
    tokens,
    boards,
  };
  const manifestOut = {
    schemaVersion: 1,
    format: PS_HANDOFF_FORMAT,
    name: mergedForDocs.name,
    exportedAt: incoming.exportedAt,
    source: { ...incoming.source, scale },
    tokens,
    boards: boards.map((b) => ({
      ...b,
      logicalWidth: Math.round(b.width / scale),
      logicalHeight: Math.round(b.height / scale),
    })),
    assets: manifestAssets,
  };

  files.set('manifest.json', encoder.encode(`${JSON.stringify(manifestOut, null, 2)}\n`));
  files.set('theme.css', encoder.encode(buildThemeCss(tokens)));
  files.set('DESIGN.md', encoder.encode(buildDesignMd(mergedForDocs, boards, scale)));

  const allPaths = [
    'DESIGN.md',
    'theme.css',
    'manifest.json',
    ...boards.flatMap((b) => [b.preview, b.spec]),
    ...manifestAssets.map((a) => a.path),
  ].filter((p, i, arr) => arr.indexOf(p) === i);
  files.set('INDEX.md', encoder.encode(buildIndexMd(mergedForDocs, allPaths)));

  return { files, boards, scale, replacedBoardCount, addedBoardCount };
}

export function buildPsHandoffFiles(
  parsed: ParsedPsHandoff,
  selectedBoardIds: readonly string[],
  options: { scale?: PsDesignScale } = {}
): {
  files: Map<string, Uint8Array>;
  boards: PsBoardSummary[];
  scale: PsDesignScale;
} {
  const scale = options.scale ?? parsed.scale;
  const selectedSet = new Set(selectedBoardIds);
  const selected = parsed.boards.filter((b) => selectedSet.has(b.id));
  if (!selected.length) fail('at least one board must be selected');

  const encoder = new TextEncoder();
  const files = new Map<string, Uint8Array>();
  const usedAssetIds = new Set<string>();

  for (const board of selected) {
    const preview = parsed.previews.get(board.id);
    const spec = parsed.specs.get(board.id);
    if (!preview || !spec) fail(`incomplete board ${board.id}`);
    files.set(board.preview, preview);

    for (const placement of spec.assets) usedAssetIds.add(placement.assetId);
    files.set(
      board.spec,
      encoder.encode(`${JSON.stringify(enrichBoardSpec(spec, scale), null, 2)}\n`)
    );
  }

  const manifestAssets: PsAssetMeta[] = [];
  for (const assetId of usedAssetIds) {
    const asset = parsed.assets.get(assetId);
    if (!asset) continue;
    files.set(asset.meta.path, asset.bytes);
    manifestAssets.push(asset.meta);
  }

  const manifestOut = {
    schemaVersion: 1,
    format: PS_HANDOFF_FORMAT,
    name: parsed.name,
    exportedAt: parsed.exportedAt,
    source: { ...parsed.source, scale },
    tokens: parsed.tokens,
    boards: selected.map((b) => ({
      ...b,
      logicalWidth: Math.round(b.width / scale),
      logicalHeight: Math.round(b.height / scale),
    })),
    assets: manifestAssets,
  };

  files.set('manifest.json', encoder.encode(`${JSON.stringify(manifestOut, null, 2)}\n`));
  files.set('theme.css', encoder.encode(buildThemeCss(parsed.tokens)));
  files.set('DESIGN.md', encoder.encode(buildDesignMd(parsed, selected, scale)));

  const listedPaths = ['DESIGN.md', 'theme.css', 'manifest.json', ...files.keys()].filter(
    (p, i, arr) => arr.indexOf(p) === i
  );
  files.set('INDEX.md', encoder.encode(buildIndexMd(parsed, listedPaths)));

  return { files, boards: selected, scale };
}

export function buildPsHandoffDraft(
  projectName: string,
  boards: ReadonlyArray<Pick<PsBoardSummary, 'id' | 'title' | 'width' | 'height'>>,
  scale: PsDesignScale,
  locale: string
): string {
  const list = boards
    .map((b) => `「${b.title}」(${Math.round(b.width / scale)}×${Math.round(b.height / scale)})`)
    .join('、');
  if (locale.toLowerCase().startsWith('zh')) {
    return `@skill:vetta-ui-design 请根据 ${PS_HANDOFF_RESOURCE_DIR}/INDEX.md 中的 Photoshop 导出参考图、透明切图素材和标注（设计稿倍率 @${scale}x），为「${projectName}」创建一份可改版、可点击交互、后续便于落到小程序代码的 Vetta 设计稿。本批先重构以下 ${boards.length} 个页面：${list}。请先读取 DESIGN.md、各页 preview.png 和 spec.json，复用公共导航/组件与透明切图素材，不要使用整页绝对定位，完成后调用 vetd_screenshot 对照原图核对视觉一致性。`;
  }
  const enList = boards
    .map((b) => `"${b.title}" (${Math.round(b.width / scale)}x${Math.round(b.height / scale)})`)
    .join(', ');
  return `@skill:vetta-ui-design Using the Photoshop handoff pack in ${PS_HANDOFF_RESOURCE_DIR}/INDEX.md (@${scale}x source), build an editable, clickable Vetta design for "${projectName}" ready for iteration and code implementation. Reconstruct these ${boards.length} artboard(s) first: ${enList}. Read DESIGN.md, each preview.png, and spec.json, reuse shared chrome/components and exported transparent assets with semantic Flex/Tailwind layout (no full-page absolute positioning), and visually verify against preview.png with vetd_screenshot.`;
}
