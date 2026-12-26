import { buildPsvetPackage, classifyArtboard } from '../core/classifier';
import type {
  PsGradientFill,
  PsLayerKind,
  PsRect,
  PsRgbColor,
  PsShadowSpec,
  PsStrokeSpec,
  PsTextStyleInfo,
  RawPsLayerNode,
} from '../core/types';
import { extractBatchPlayError, safeCloseWithoutSaving } from '../core/uxpHelpers';

// Photoshop & UXP built-in host modules (resolved by Photoshop UXP runtime)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const photoshop = require('photoshop') as {
  app: {
    activeDocument: PsDocument | null;
    version?: string;
  };
  action: {
    batchPlay(
      descriptors: Record<string, unknown>[],
      options?: Record<string, unknown>
    ): Promise<Record<string, unknown>[]>;
  };
  core: {
    executeAsModal<T>(
      fn: (ctx: { hostControl?: unknown }) => Promise<T>,
      options: { commandName: string }
    ): Promise<T>;
  };
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const uxp = require('uxp') as {
  storage: {
    localFileSystem: {
      getTemporaryFolder(): Promise<UxpFolder>;
      getFileForSaving(
        suggestedName: string,
        options?: { types?: string[] }
      ): Promise<UxpFile | null>;
      createSessionToken(entry: UxpFile): string | Promise<string>;
    };
    formats: { binary: unknown };
  };
};

interface UxpFile {
  read(options?: { format?: unknown }): Promise<ArrayBuffer>;
  write(data: ArrayBuffer | Uint8Array, options?: { format?: unknown }): Promise<void>;
  delete(): void | Promise<void>;
}

interface UxpFolder {
  createFile(name: string, options?: { overwrite?: boolean }): Promise<UxpFile>;
}

interface PsLayer {
  id: number;
  name: string;
  kind?: string;
  visible: boolean;
  opacity?: number;
  layers?: PsLayer[];
}

interface PsDocument {
  id: number;
  name: string;
  width: number;
  height: number;
  resolution: number;
  layers: PsLayer[];
  saveAs?: {
    png?: (entry: UxpFile, options?: { compression?: number }, asCopy?: boolean) => Promise<void>;
  };
  crop?: (bounds: { left: number; top: number; right: number; bottom: number }) => Promise<void>;
  closeWithoutSaving(): void | Promise<void>;
}

export interface ScannedArtboard {
  id: number; // -1 means entire document (no artboards)
  layerIndex: number; // -1 means entire document
  slug: string;
  title: string;
  width: number;
  height: number;
  x: number;
  y: number;
}

export interface ScanResult {
  documentName: string;
  psVersion: string;
  artboards: ScannedArtboard[];
}

type Desc = Record<string, unknown>;

const asRecord = (v: unknown): Desc | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Desc) : null;

function unitValue(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const r = asRecord(v);
  if (r && typeof r._value === 'number' && Number.isFinite(r._value)) return r._value;
  return fallback;
}

function parseBounds(raw: unknown): PsRect {
  const r = asRecord(raw);
  if (!r) return { left: 0, top: 0, right: 0, bottom: 0 };
  return {
    left: unitValue(r.left, 0),
    top: unitValue(r.top, 0),
    right: unitValue(r.right, 0),
    bottom: unitValue(r.bottom, 0),
  };
}

function parseRgb(raw: unknown): PsRgbColor | undefined {
  const r = asRecord(raw);
  if (!r) return undefined;
  const red = unitValue(r.red ?? r.r, Number.NaN);
  const green = unitValue(r.grain ?? r.green ?? r.g, Number.NaN);
  const blue = unitValue(r.blue ?? r.b, Number.NaN);
  if (Number.isNaN(red) || Number.isNaN(green) || Number.isNaN(blue)) return undefined;
  return { r: red, g: green, b: blue };
}

function enumValue(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  const r = asRecord(raw);
  return typeof r?._value === 'string' ? r._value : '';
}

async function getLayerDescriptor(layerId: number, docId?: number): Promise<Desc> {
  const ref: Desc[] = [{ _ref: 'layer', _id: layerId }];
  if (docId !== undefined) ref.push({ _ref: 'document', _id: docId });
  const [result] = await photoshop.action.batchPlay([{ _obj: 'get', _target: ref }], {
    synchronousExecution: false,
  });
  return result ?? {};
}

function extractGradient(desc: Desc): PsGradientFill | undefined {
  const typeVal = enumValue(desc.type).toLowerCase();
  const type: PsGradientFill['type'] =
    typeVal === 'linear' ? 'linear' : typeVal === 'radial' ? 'radial' : 'other';
  const angle = unitValue(desc.angle, 90);
  const reverse = desc.reverse === true;
  const grad = asRecord(desc.gradient);
  const rawColors = Array.isArray(grad?.colors) ? grad.colors : [];
  const rawTrans = Array.isArray(grad?.transparency) ? grad.transparency : [];

  const alphaAt = (pos: number): number => {
    if (!rawTrans.length) return 1;
    let closest = 1;
    let bestDist = Infinity;
    for (const item of rawTrans) {
      const rec = asRecord(item);
      if (!rec) continue;
      const loc = unitValue(rec.location, 0) / 4096;
      const d = Math.abs(loc - pos);
      if (d < bestDist) {
        bestDist = d;
        closest = unitValue(rec.opacity, 100) / 100;
      }
    }
    return closest;
  };

  const stops = [];
  for (const item of rawColors) {
    const rec = asRecord(item);
    if (!rec) continue;
    const color = parseRgb(rec.color);
    if (!color) continue;
    const pos = Math.max(0, Math.min(1, unitValue(rec.location, 0) / 4096));
    stops.push({ color: { ...color, a: alphaAt(pos) }, position: pos });
  }
  stops.sort((a, b) => a.position - b.position);
  if (stops.length < 2) return undefined;
  return { type, angle, reverse, stops };
}

function extractText(desc: Desc, resolution: number): PsTextStyleInfo | undefined {
  const tk = asRecord(desc.textKey);
  if (!tk || typeof tk.textKey !== 'string') return undefined;
  const transform = asRecord(tk.transform);
  const scaleY =
    transform && typeof transform.yy === 'number' && transform.yy > 0 ? transform.yy : 1;

  const ranges = Array.isArray(tk.textStyleRange) ? tk.textStyleRange : [];
  const firstStyle = asRecord(asRecord(ranges[0])?.textStyle);
  const paraRanges = Array.isArray(tk.paragraphStyleRange) ? tk.paragraphStyleRange : [];
  const firstPara = asRecord(asRecord(paraRanges[0])?.paragraphStyle);

  const rawSize = firstStyle ? asRecord(firstStyle.size) : null;
  let fontSize: number | undefined;
  if (rawSize && typeof rawSize._value === 'number') {
    const isPoints = rawSize._unit === 'pointsUnit';
    fontSize = Math.round(rawSize._value * (isPoints ? resolution / 72 : 1) * scaleY * 10) / 10;
  }

  let lineHeight: number | undefined;
  const rawLeading = firstStyle ? asRecord(firstStyle.leading) : null;
  if (rawLeading && typeof rawLeading._value === 'number' && firstStyle?.autoLeading !== true) {
    const isPoints = rawLeading._unit === 'pointsUnit';
    lineHeight =
      Math.round(rawLeading._value * (isPoints ? resolution / 72 : 1) * scaleY * 10) / 10;
  }

  let letterSpacing: number | undefined;
  const rawTracking = firstStyle?.tracking;
  if (
    typeof rawTracking === 'number' &&
    Number.isFinite(rawTracking) &&
    rawTracking !== 0 &&
    fontSize
  ) {
    const pxTracking = Math.round((rawTracking / 1000) * fontSize * 10) / 10;
    if (pxTracking !== 0) letterSpacing = pxTracking;
  }

  const styleName = String(firstStyle?.fontStyleName ?? '').toLowerCase();
  const fontWeight =
    styleName.includes('heavy') || styleName.includes('black')
      ? 800
      : styleName.includes('bold')
        ? 700
        : styleName.includes('semibold') || styleName.includes('demi')
          ? 600
          : styleName.includes('medium')
            ? 500
            : styleName.includes('light')
              ? 300
              : 400;

  const alignRaw = enumValue(firstPara?.align).toLowerCase();
  const align: PsTextStyleInfo['align'] =
    alignRaw === 'center'
      ? 'center'
      : alignRaw === 'right'
        ? 'right'
        : alignRaw.startsWith('justify')
          ? 'justify'
          : 'left';

  const color = firstStyle ? parseRgb(firstStyle.color) : undefined;
  const fontFamily =
    typeof firstStyle?.fontName === 'string' && firstStyle.fontName
      ? firstStyle.fontName
      : typeof firstStyle?.fontPostScriptName === 'string'
        ? firstStyle.fontPostScriptName
        : undefined;

  return {
    text: tk.textKey,
    ...(fontSize ? { fontSize } : {}),
    ...(fontFamily ? { fontFamily } : {}),
    fontWeight,
    ...(color ? { color } : {}),
    align,
    ...(lineHeight ? { lineHeight } : {}),
    ...(letterSpacing !== undefined ? { letterSpacing } : {}),
  };
}

function extractEffects(desc: Desc): { shadows: PsShadowSpec[]; hasUnsupported: boolean } {
  const fx = asRecord(desc.layerEffects);
  if (!fx || fx.masterFXSwitch === false) return { shadows: [], hasUnsupported: false };
  const shadows: PsShadowSpec[] = [];
  let hasUnsupported = false;

  const isEnabled = (entry: Desc | null): entry is Desc =>
    Boolean(entry && entry.enabled !== false && entry.present !== false);

  for (const key of [
    'solidFill',
    'gradientFill',
    'patternFill',
    'outerGlow',
    'innerGlow',
    'bevelEmboss',
    'frameFX',
  ]) {
    if (isEnabled(asRecord(fx[key]))) hasUnsupported = true;
  }

  const pushShadow = (entry: Desc | null, inset: boolean) => {
    if (!isEnabled(entry)) return;
    const color = parseRgb(entry.color);
    if (!color) return;
    shadows.push({
      inset,
      enabled: true,
      angle: unitValue(entry.localLightingAngle, 120),
      distance: unitValue(entry.distance, 0),
      blur: unitValue(entry.blur, 0),
      spread: unitValue(entry.chokeMatte, 0),
      color,
      opacity: unitValue(entry.opacity, 100) / 100,
      blendMode: enumValue(entry.mode) || 'normal',
    });
  };

  pushShadow(asRecord(fx.dropShadow), false);
  pushShadow(asRecord(fx.innerShadow), true);
  if (Array.isArray(fx.dropShadowMulti)) {
    for (const item of fx.dropShadowMulti) pushShadow(asRecord(item), false);
  }

  return { shadows, hasUnsupported };
}

function extractShapeProps(desc: Desc): {
  shapeType?: RawPsLayerNode['shapeType'];
  radii?: [number, number, number, number];
  fillColor?: PsRgbColor;
  gradientFill?: PsGradientFill;
  stroke?: PsStrokeSpec;
} {
  let shapeType: RawPsLayerNode['shapeType'];
  let radii: [number, number, number, number] | undefined;

  const vo = asRecord(desc.vectorOrigination);
  const keyList = Array.isArray(vo?.keyDescriptorList) ? vo.keyDescriptorList : [];
  if (keyList.length === 1) {
    const first = asRecord(keyList[0]);
    const originType = typeof first?.keyOriginType === 'number' ? first.keyOriginType : 0;
    if (originType === 1 || originType === 2) {
      const rObj = asRecord(first?.keyOriginRRectRadii);
      if (rObj) {
        radii = [
          unitValue(rObj.topLeft, 0),
          unitValue(rObj.topRight, 0),
          unitValue(rObj.bottomRight, 0),
          unitValue(rObj.bottomLeft, 0),
        ];
        shapeType = radii.some((r) => r > 0) ? 'roundedRect' : 'rect';
      } else {
        shapeType = 'rect';
      }
    } else if (originType === 5) {
      shapeType = 'ellipse';
    } else {
      shapeType = 'path';
    }
  } else if (keyList.length > 1) {
    shapeType = 'path';
  }

  let fillColor: PsRgbColor | undefined;
  let gradientFill: PsGradientFill | undefined;
  const adjustments = Array.isArray(desc.adjustment) ? desc.adjustment : [];
  const adj0 = asRecord(adjustments[0]);
  if (adj0) {
    const obj = String(adj0._obj ?? '');
    if (obj === 'solidColorLayer') fillColor = parseRgb(adj0.color);
    else if (obj === 'gradientLayer') gradientFill = extractGradient(adj0);
  }

  let stroke: PsStrokeSpec | undefined;
  const strokeInfo = asRecord(desc.AGMStrokeStyleInfo);
  if (strokeInfo) {
    if (strokeInfo.fillEnabled === false) {
      fillColor = undefined;
      gradientFill = undefined;
    }
    if (strokeInfo.strokeEnabled === true) {
      const content = asRecord(strokeInfo.strokeStyleContent);
      const strokeColor = parseRgb(content?.color);
      const width = unitValue(strokeInfo.strokeStyleLineWidth, 0);
      if (strokeColor && width > 0) {
        const dashSet = Array.isArray(strokeInfo.strokeStyleLineDashSet)
          ? strokeInfo.strokeStyleLineDashSet
          : [];
        stroke = {
          width,
          color: strokeColor,
          dashed: dashSet.length > 0,
          opacity: unitValue(strokeInfo.strokeStyleOpacity, 100) / 100,
        };
      }
    }
  }

  return { shapeType, radii, fillColor, gradientFill, stroke };
}

function mapLayerKind(desc: Desc, domLayer: PsLayer): PsLayerKind {
  const kindNum = typeof desc.layerKind === 'number' ? desc.layerKind : 0;
  // Photoshop layerKind enum: 1=pixel, 2=adjustment, 3=text, 4=vector/shape, 5=smartObject, 7=group
  if (kindNum === 3 || domLayer.kind === 'text') return 'text';
  if (kindNum === 4) return 'shape';
  if (kindNum === 5 || domLayer.kind === 'smartObject') return 'smartObject';
  if (kindNum === 7 || Array.isArray(domLayer.layers)) return 'group';
  if (kindNum === 2) return 'adjustment';
  return 'pixel';
}

async function readLayerTreeBottomUp(
  domLayers: readonly PsLayer[],
  docId: number,
  resolution: number
): Promise<RawPsLayerNode[]> {
  // Photoshop DOM lists layers top-to-bottom. Reversing yields bottom-to-top paint order
  // so clipping layers naturally follow their base layer.
  const ordered = [...domLayers].reverse();
  const result: RawPsLayerNode[] = [];

  for (const layer of ordered) {
    if (!layer.visible) continue;
    const desc = await getLayerDescriptor(layer.id, docId);
    if (desc.visible === false) continue;

    const kind = mapLayerKind(desc, layer);
    const bounds = parseBounds(desc.boundsNoEffects ?? desc.bounds);
    const opacity = unitValue(desc.opacity, 255) / 255;
    const fillOpacity = unitValue(desc.fillOpacity, 255) / 255;
    const blendMode = enumValue(desc.mode) || 'normal';
    const clipping = desc.group === true;
    const hasUserMask = desc.hasUserMask === true;
    const hasVectorMask = desc.hasVectorMask === true;
    const { shadows, hasUnsupported } = extractEffects(desc);

    const node: RawPsLayerNode = {
      id: layer.id,
      name: typeof desc.name === 'string' ? desc.name : layer.name,
      kind,
      visible: true,
      opacity,
      fillOpacity,
      blendMode,
      bounds,
      clipping,
      hasUserMask,
      hasVectorMask,
      ...(shadows.length ? { shadows } : {}),
      ...(hasUnsupported ? { hasUnsupportedEffects: true } : {}),
    };

    if (kind === 'text') {
      node.text = extractText(desc, resolution);
    } else if (kind === 'shape') {
      Object.assign(node, extractShapeProps(desc));
    } else if (kind === 'group' && layer.layers?.length) {
      node.children = await readLayerTreeBottomUp(layer.layers, docId, resolution);
    }

    result.push(node);
  }
  return result;
}

export async function scanActiveDocument(): Promise<ScanResult> {
  const doc = photoshop.app.activeDocument;
  if (!doc) {
    throw new Error('请先在 Photoshop 中打开一个 PSD 设计稿');
  }

  const artboards: ScannedArtboard[] = [];
  let seq = 0;

  for (let layerIndex = 0; layerIndex < doc.layers.length; layerIndex++) {
    const layer = doc.layers[layerIndex];
    if (!layer.visible) continue;
    const desc = await getLayerDescriptor(layer.id, doc.id);
    if (desc.artboardEnabled === true) {
      const ab = asRecord(desc.artboard);
      const rect = parseBounds(ab?.artboardRect ?? desc.bounds);
      const width = Math.max(1, Math.round(rect.right - rect.left));
      const height = Math.max(1, Math.round(rect.bottom - rect.top));
      artboards.push({
        id: layer.id,
        layerIndex,
        slug: `board-${String(++seq).padStart(2, '0')}`,
        title: layer.name || `画板 ${seq}`,
        width,
        height,
        x: Math.round(rect.left),
        y: Math.round(rect.top),
      });
    }
  }

  if (!artboards.length) {
    artboards.push({
      id: -1,
      layerIndex: -1,
      slug: 'board-01',
      title: doc.name.replace(/\.[^.]+$/, '') || '画板 01',
      width: Math.max(1, Math.round(doc.width)),
      height: Math.max(1, Math.round(doc.height)),
      x: 0,
      y: 0,
    });
  }

  const sorted = artboards.sort((a, b) => a.y - b.y || a.x - b.x);
  return {
    documentName: doc.name.replace(/\.[^.]+$/, '') || 'Photoshop Design',
    psVersion: photoshop.app.version ?? '',
    artboards: sorted.map((b, i) => ({
      ...b,
      slug: `board-${String(i + 1).padStart(2, '0')}`,
    })),
  };
}

function isPngBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

async function batchPlayChecked(descriptors: Record<string, unknown>[]): Promise<Desc[]> {
  const results = await photoshop.action.batchPlay(descriptors, { synchronousExecution: false });
  const err = extractBatchPlayError(results);
  if (err) throw new Error(err);
  return results;
}

async function saveActiveDocAsPng(tempFolder: UxpFolder, fileName: string): Promise<Uint8Array> {
  const file = await tempFolder.createFile(fileName, { overwrite: true });
  try {
    const activeDoc = photoshop.app.activeDocument;
    if (activeDoc?.saveAs?.png) {
      try {
        await activeDoc.saveAs.png(file, { compression: 6 }, true);
        const buf = new Uint8Array(await file.read({ format: uxp.storage.formats.binary }));
        if (isPngBytes(buf)) return buf;
      } catch {
        // Fall back to batchPlay save below
      }
    }

    const token = await Promise.resolve(uxp.storage.localFileSystem.createSessionToken(file));
    await batchPlayChecked([
      {
        _obj: 'save',
        as: {
          _obj: 'PNGFormat',
          method: { _enum: 'PNGMethod', _value: 'quick' },
          PNGInterlaceType: { _enum: 'PNGInterlaceType', _value: 'PNGInterlaceNone' },
          PNGFilter: { _enum: 'PNGFilter', _value: 'PNGFilterAdaptive' },
          compression: 6,
        },
        in: { _path: token, _kind: 'local' },
        copy: true,
        lowerCase: true,
        _options: { dialogOptions: 'dontDisplay' },
      },
    ]);
    const buf = new Uint8Array(await file.read({ format: uxp.storage.formats.binary }));
    if (!isPngBytes(buf)) {
      throw new Error(`导出 PNG 失败（${fileName} 内容为空或格式无效）`);
    }
    return buf;
  } finally {
    try {
      await Promise.resolve(file.delete());
    } catch {
      // Ignore temp file cleanup errors
    }
  }
}

async function selectDocumentById(docId: number): Promise<void> {
  await batchPlayChecked([{ _obj: 'select', _target: [{ _ref: 'document', _id: docId }] }]);
}

async function duplicateDocumentById(docId: number, name: string): Promise<PsDocument> {
  await selectDocumentById(docId);
  await batchPlayChecked([
    {
      _obj: 'duplicate',
      _target: [{ _ref: 'document', _enum: 'ordinal', _value: 'targetEnum' }],
      name,
    },
  ]);
  const duplicated = photoshop.app.activeDocument;
  if (!duplicated) throw new Error('无法复制临时导出文档');
  return duplicated;
}

async function cropActiveDoc(bounds: PsRect): Promise<void> {
  const active = photoshop.app.activeDocument;
  if (
    active &&
    Math.round(bounds.left) === 0 &&
    Math.round(bounds.top) === 0 &&
    Math.round(bounds.right) === Math.round(active.width) &&
    Math.round(bounds.bottom) === Math.round(active.height)
  ) {
    return;
  }
  const rect = {
    _obj: 'rectangle',
    top: { _unit: 'pixelsUnit', _value: bounds.top },
    left: { _unit: 'pixelsUnit', _value: bounds.left },
    bottom: { _unit: 'pixelsUnit', _value: bounds.bottom },
    right: { _unit: 'pixelsUnit', _value: bounds.right },
  };
  try {
    await batchPlayChecked([
      {
        _obj: 'crop',
        to: rect,
        angle: { _unit: 'angleUnit', _value: 0 },
        delete: true,
      },
    ]);
  } catch {
    if (active?.crop) {
      await active.crop({
        left: bounds.left,
        top: bounds.top,
        right: bounds.right,
        bottom: bounds.bottom,
      });
    } else {
      await batchPlayChecked([
        {
          _obj: 'crop',
          to: rect,
          angle: { _unit: 'angleUnit', _value: 0 },
          delete: false,
        },
      ]);
    }
  }
}

async function hideLayersById(layerIds: readonly number[]): Promise<void> {
  if (!layerIds.length) return;
  await batchPlayChecked(
    layerIds.map((id) => ({
      _obj: 'hide',
      null: [{ _ref: 'layer', _id: id }],
    }))
  );
}

async function selectLayersById(layerIds: readonly number[]): Promise<void> {
  if (!layerIds.length) return;
  await batchPlayChecked([
    {
      _obj: 'select',
      _target: [{ _ref: 'layer', _id: layerIds[0] }],
      makeVisible: false,
    },
    ...layerIds.slice(1).map((id) => ({
      _obj: 'select',
      _target: [{ _ref: 'layer', _id: id }],
      selectionModifier: { _enum: 'selectionModifierType', _value: 'addToSelection' },
      makeVisible: false,
    })),
  ]);
}

async function exportIsolatedLayersPng(
  sourceDocId: number,
  layerIds: readonly number[],
  cropRect: PsRect,
  tempFolder: UxpFolder,
  fileName: string
): Promise<Uint8Array | null> {
  await selectDocumentById(sourceDocId);
  await selectLayersById(layerIds);

  // Duplicate selected layer(s) into a brand new transparent document preserving all PS effects & masks.
  await batchPlayChecked([
    {
      _obj: 'make',
      _target: [{ _ref: 'document' }],
      using: { _ref: 'layer', _enum: 'ordinal', _value: 'targetEnum' },
    },
  ]);
  const isolatedDoc = photoshop.app.activeDocument;
  if (!isolatedDoc || isolatedDoc.id === sourceDocId) return null;

  try {
    const left = Math.max(0, Math.floor(cropRect.left));
    const top = Math.max(0, Math.floor(cropRect.top));
    const right = Math.min(isolatedDoc.width, Math.ceil(cropRect.right));
    const bottom = Math.min(isolatedDoc.height, Math.ceil(cropRect.bottom));
    if (right <= left || bottom <= top) return null;

    await cropActiveDoc({ left, top, right, bottom });
    return await saveActiveDocAsPng(tempFolder, fileName);
  } finally {
    await safeCloseWithoutSaving(isolatedDoc);
    try {
      await selectDocumentById(sourceDocId);
    } catch {
      // Ignore if parent document already closed
    }
  }
}

export async function exportSelectedArtboards(options: {
  selectedIds: readonly number[];
  scale: 1 | 2 | 3;
  pluginVersion: string;
  onProgress?: (percent: number, message: string) => void;
}): Promise<{ name: string; bytes: Uint8Array; boardCount: number }> {
  const sourceDoc = photoshop.app.activeDocument;
  if (!sourceDoc) throw new Error('请先在 Photoshop 中打开一个 PSD 设计稿');

  const docName = sourceDoc.name.replace(/\.[^.]+$/, '') || 'Photoshop Design';
  const psVersion = photoshop.app.version ?? '';
  const selectedSet = new Set(options.selectedIds);
  const tempFolder = await uxp.storage.localFileSystem.getTemporaryFolder();

  const sourceScan = await scanActiveDocument();
  const chosenMeta = sourceScan.artboards.filter((b) => selectedSet.has(b.id));
  if (!chosenMeta.length) throw new Error('请至少勾选一个画板');

  return photoshop.core.executeAsModal(
    async () => {
      options.onProgress?.(5, '正在创建安全导出副本（不修改原稿）…');
      const workDoc = await duplicateDocumentById(sourceDoc.id, '__codekiln_vetta_export__');
      try {
        const packagedBoards = [];
        for (let bIdx = 0; bIdx < chosenMeta.length; bIdx++) {
          const meta = chosenMeta[bIdx];
          const basePct = 10 + Math.round((bIdx / chosenMeta.length) * 80);
          const bounds: PsRect = {
            left: meta.x,
            top: meta.y,
            right: meta.x + meta.width,
            bottom: meta.y + meta.height,
          };
          options.onProgress?.(
            basePct,
            `[${bIdx + 1}/${chosenMeta.length}] 正在分析「${meta.title}」图层…`
          );

          // Clone workDoc for this artboard, hide sibling artboards, and crop to artboard bounds
          await selectDocumentById(workDoc.id);
          const boardDoc = await duplicateDocumentById(workDoc.id, `__codekiln_board_${bIdx}__`);
          try {
            if (meta.layerIndex >= 0) {
              const siblingIds = boardDoc.layers
                .filter((_, idx) => idx !== meta.layerIndex)
                .map((l) => l.id);
              await hideLayersById(siblingIds);
            }
            await cropActiveDoc(bounds);
            options.onProgress?.(
              basePct + 3,
              `[${bIdx + 1}/${chosenMeta.length}] 正在导出「${meta.title}」高清原图…`
            );
            const previewPng = await saveActiveDocAsPng(tempFolder, `preview-${bIdx}.png`);

            const boardLayer = meta.layerIndex >= 0 ? boardDoc.layers[meta.layerIndex] : undefined;
            const targetLayers = boardLayer ? (boardLayer.layers ?? []) : boardDoc.layers;
            let croppedBounds: PsRect = {
              left: 0,
              top: 0,
              right: boardDoc.width,
              bottom: boardDoc.height,
            };
            if (boardLayer) {
              const postCropDesc = await getLayerDescriptor(boardLayer.id, boardDoc.id).catch(
                (): Desc => ({})
              );
              const ab = asRecord(postCropDesc.artboard);
              if (ab?.artboardRect) {
                const parsed = parseBounds(ab.artboardRect);
                if (parsed.right > parsed.left && parsed.bottom > parsed.top) {
                  croppedBounds = parsed;
                }
              }
            }
            const boardLayers = await readLayerTreeBottomUp(
              targetLayers,
              boardDoc.id,
              boardDoc.resolution
            );
            const localClassified = classifyArtboard({
              id: bIdx + 1,
              slug: meta.slug,
              title: meta.title,
              bounds: croppedBounds,
              layers: boardLayers,
            });
            await hideLayersById(localClassified.hiddenTextLayerIds);

            const exportedAssets = new Map<string, Uint8Array>();
            for (let aIdx = 0; aIdx < localClassified.plannedAssets.length; aIdx++) {
              const plan = localClassified.plannedAssets[aIdx];
              options.onProgress?.(
                basePct +
                  5 +
                  Math.round(((aIdx + 1) / Math.max(1, localClassified.plannedAssets.length)) * 12),
                `[${bIdx + 1}/${chosenMeta.length}] 切图 ${aIdx + 1}/${localClassified.plannedAssets.length}：${plan.name}`
              );
              try {
                const png = await exportIsolatedLayersPng(
                  boardDoc.id,
                  plan.layerIds,
                  {
                    left: croppedBounds.left + plan.x,
                    top: croppedBounds.top + plan.y,
                    right: croppedBounds.left + plan.x + plan.w,
                    bottom: croppedBounds.top + plan.y + plan.h,
                  },
                  tempFolder,
                  `asset-${bIdx}-${aIdx}.png`
                );
                if (png && png.byteLength >= 8) {
                  exportedAssets.set(plan.exportId, png);
                }
              } catch {
                // Skip individual un-exportable layers (e.g. empty/locked vector masks) without aborting the board
                try {
                  await selectDocumentById(boardDoc.id);
                } catch {
                  // Ignore recovery errors
                }
              }
            }

            packagedBoards.push({
              board: {
                ...localClassified,
                x: meta.x,
                y: meta.y,
              },
              previewPng,
              exportedAssets,
            });
          } finally {
            await safeCloseWithoutSaving(boardDoc);
            try {
              await selectDocumentById(workDoc.id);
            } catch {
              // Ignore recovery errors
            }
          }
        }

        options.onProgress?.(95, '正在打包 .psvet 移交包…');
        const bytes = buildPsvetPackage({
          name: docName,
          psVersion,
          pluginVersion: options.pluginVersion,
          scale: options.scale,
          boards: packagedBoards,
        });
        options.onProgress?.(100, `打包完成（${packagedBoards.length} 张画板）`);
        return { name: docName, bytes, boardCount: packagedBoards.length };
      } finally {
        await safeCloseWithoutSaving(workDoc);
        try {
          await selectDocumentById(sourceDoc.id);
        } catch {
          // Ignore recovery errors
        }
      }
    },
    { commandName: '导出到 CodeKiln Vetta' }
  );
}

export async function savePsvetWithDialog(
  suggestedName: string,
  bytes: Uint8Array
): Promise<boolean> {
  const safeName = suggestedName.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'design';
  const file = await uxp.storage.localFileSystem.getFileForSaving(`${safeName}.psvet`, {
    types: ['psvet'],
  });
  if (!file) return false;
  await file.write(bytes, { format: uxp.storage.formats.binary });
  return true;
}
