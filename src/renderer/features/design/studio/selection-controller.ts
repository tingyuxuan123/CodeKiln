import type { ElementLayer } from '@design-engine/src/element-styles';
import type { ElementTree } from '../vetta/src/canvas/LayerList';
import { selectionBounds } from '../vetta/src/canvas/layer-align';
import {
  layerAngle,
  layerBox,
  layerVisible,
  rotatedBounds,
} from '../vetta/src/canvas/layer-gestures';
import { colorAlpha } from '../vetta/src/canvas/layer-values';
import type { NoteAnchor } from '../vetta/src/notes/types';
import type { EditableLayer } from '../vetta/src/vetd/layer-source';
import { layerTree } from '../vetta/src/vetd/layer-structure';
import { parseStroke } from '../vetta/src/vetd/layer-style';
import type { StudioTarget } from './smart-guides';

function address(frameId: string, layer: EditableLayer) {
  return `frames/${frameId}.tsx:${layer.line}:${layer.column ?? 0}`;
}

/** External edits invalidate DOM keys and source offsets. Only reselect an explicit,
 * unique name in the same static slot; never carry over a draft or a lock. */
export function refreshNamedLayer(
  before: ReturnType<typeof layerTree>,
  path: string | undefined,
  frameId: string,
  file: string
) {
  // The iframe may omit an off-screen or unpainted root. Its AST must still be
  // wholly static; only the selected node needs a matching live measurement.
  if (!before || path === undefined || !before.nodes.has('')) return;
  const original = before.target(path);
  if (!original?.name?.trim() || original.name.length > 128) return;
  const unique = (tree: NonNullable<typeof before>) =>
    Array.from(tree.nodes.values()).filter((node) => node.name === original.name).length === 1;
  if (!unique(before)) return;
  const after = layerTree(file, frameId);
  const next = after?.target(path);
  if (
    !after?.target('') ||
    !next ||
    next.name !== original.name ||
    next.tag !== original.tag ||
    !unique(after)
  )
    return;
  return { source: after.location(next), tag: next.tag };
}

export function restoreLayers(
  frameId: string,
  layers: readonly EditableLayer[],
  targets: readonly string[],
  measured?: readonly ElementLayer[]
) {
  const index = new Map<string, number>();
  for (const layer of layers) {
    const item = measured?.[layer.index];
    if (!item) index.set(address(frameId, layer), layer.index);
    else {
      index.set(item.key, layer.index);
      if (item.instances === 1 && item.source) index.set(item.source, layer.index);
    }
  }
  return [...new Set(targets.flatMap((target) => index.get(target) ?? []))];
}

/** Frame pixels, never viewport coordinates. The last layer is the primary AI target. */
export function layerSelection(
  frameId: string,
  layers: readonly EditableLayer[],
  measured?: readonly ElementLayer[]
) {
  const layer = layers.at(-1);
  if (!layer) return null;
  const item = measured?.[layer.index];
  const single = layers.length === 1;
  const bounds = selectionBounds(layers);
  const {
    left: x,
    top: y,
    width,
    height,
  } = single ? (layer.clip ?? rotatedBounds(bounds, layerAngle(layer.style))) : bounds;
  const path = item ? item.key.split(':')[0].split('.') : ['1', String(layer.index + 1)];
  const anchor: NoteAnchor = {
    kind: 'element',
    frameId,
    fx: x + width / 2,
    fy: y + height / 2,
    element: {
      domPath: `#root${path.map((n) => ` > :nth-child(${n})`).join('')}`,
      tag: item?.tag ?? layer.tag ?? 'div',
      // A designer-defined layer name is not its DOM text. Shape and image
      // anchors are checked against their tag and exact source address instead.
      text: item?.placeholder ? '' : (layer.text ?? ''),
      classes: '',
      source: item ? (item.source ?? null) : address(frameId, layer),
    },
  };
  const targets = layers.map((entry) => measured?.[entry.index]?.key ?? address(frameId, entry));
  return { anchor, box: { x, y, width, height }, targets };
}

/** A normal press stays at the current depth. A double press opens one more level. */
export function drillLayer(hit: number, path: readonly number[], current?: number, enter = true) {
  if (current === hit || !path.length) return hit;
  const level = current === undefined ? -1 : path.indexOf(current);
  if (level !== -1) return path[level + Number(enter)] ?? hit;
  return path[0];
}

type FrameSize = { width: number; height: number };

function coversFrame(layer: EditableLayer, frame: FrameSize) {
  const box = layerBox(layer.style);
  return (
    box.left <= 1 && box.top <= 1 && box.width >= frame.width - 2 && box.height >= frame.height - 2
  );
}

/** Only the measured tree includes the artboard wrapper. Index 0 is a real layer in flat files. */
export function findArtboardRoot(
  layers: readonly EditableLayer[],
  tree: ElementTree | undefined,
  frame: FrameSize
) {
  if (!tree) return null;
  const index = tree.findIndex((row) => !row.path.length);
  if (!tree[index]?.branch || tree.some((row, i) => i !== index && !row.path.length)) return null;
  const root = layers.find((layer) => layer.index === index);
  return root && coversFrame(root, frame) ? index : null;
}

const strokes = ['border', 'borderTop', 'borderRight', 'borderBottom', 'borderLeft', 'outline'];

function isBackdrop(layer: EditableLayer, frame: FrameSize) {
  if (layer.kind !== 'group' || !coversFrame(layer, frame)) return false;
  const { style } = layer;
  if (style.background && colorAlpha(String(style.background)) !== 0) return false;
  if (style.boxShadow && style.boxShadow !== 'none') return false;
  return !strokes.some((key) => {
    const stroke = parseStroke(style[key]);
    return stroke && stroke.width > 0 && colorAlpha(stroke.color) > 0;
  });
}

/** A transparent full-size layout group can have many children, unlike an engine `simple`
 * wrapper. Keep the measured indices/paths intact for locks, source edits and multi-select. */
export function studioSelectionTree(
  layers: readonly EditableLayer[],
  tree: ElementTree,
  frame: FrameSize
) {
  const rootIndex = findArtboardRoot(layers, tree, frame);
  const rows = tree.map((row, i) =>
    i !== rootIndex && row.branch && !row.simple && layers[i] && isBackdrop(layers[i], frame)
      ? { ...row, simple: true }
      : row
  );
  return { rows, rootIndex };
}

export function meaningfulAncestors(
  index: number,
  tree: ElementTree | undefined,
  rootIndex: number | null
) {
  return tree?.[index]?.path.filter((i) => i !== rootIndex && !tree[i]?.simple) ?? [];
}

export function studioParentOf(
  index: number,
  tree: ElementTree | undefined,
  rootIndex: number | null
) {
  return meaningfulAncestors(index, tree, rootIndex).at(-1) ?? null;
}

/** Freeze the layout scope before previewing a move. Locked peers are still alignment references. */
export function studioLayerTargets(
  layers: readonly EditableLayer[],
  moving: readonly EditableLayer[],
  frame: FrameSize,
  tree?: ElementTree,
  root: number | null = null,
  visible?: StudioTarget
): StudioTarget[] {
  const ids = new Set(moving.map((layer) => layer.index));
  const parents = new Set(moving.map(({ index }) => studioParentOf(index, tree, root)));
  const hidden = new Set(layers.filter((l) => !layerVisible(l.style)).map((l) => l.index));
  const targets: StudioTarget[] = [
    { x: 0, y: 0, width: frame.width, height: frame.height, boundary: true },
  ];
  for (const { index, style, clip } of layers) {
    const row = tree?.[index];
    if (index === root || row?.simple || ids.has(index) || hidden.has(index)) continue;
    if (row?.path.some((i) => ids.has(i) || hidden.has(i))) continue;
    const boundary = parents.has(index);
    if (!boundary && !parents.has(studioParentOf(index, tree, root))) continue;
    const {
      left: x,
      top: y,
      width,
      height,
    } = clip ?? rotatedBounds(layerBox(style), layerAngle(style));
    if (!(width > 0 && height > 0) || !Number.isFinite(x + y + width + height)) continue;
    if (x >= frame.width || y >= frame.height || x + width <= 0 || y + height <= 0) continue;
    if (
      visible &&
      (x >= visible.x + visible.width ||
        x + width <= visible.x ||
        y >= visible.y + visible.height ||
        y + height <= visible.y)
    )
      continue;
    targets.push({ x, y, width, height, ...(boundary && { boundary }) });
  }
  return targets;
}

interface StudioHitOptions {
  current?: number;
  selected?: ReadonlySet<number>;
  enter: boolean;
  deep: boolean;
}

/** Hover and press resolve the same paint stack. Only an explicit double-click descends. */
export function resolveStudioHit(
  stack: readonly number[],
  tree: ElementTree | undefined,
  rootIndex: number | null,
  { current, selected, enter, deep }: StudioHitOptions
) {
  const hit = stack.find((i) => i !== rootIndex && !tree?.[i]?.simple);
  if (hit === undefined) return null;
  if (deep || !tree || current === hit) return hit;
  const path = meaningfulAncestors(hit, tree, rootIndex);
  // A member in another paint branch may be underneath the pointer, but only the
  // front hit or one of its own ancestors can own this drag.
  if (selected && selected.size > 1) {
    if (selected.has(hit)) return hit;
    const member = path.findLast((i) => selected.has(i));
    if (member !== undefined) return drillLayer(hit, path, member, enter);
  }
  if (current !== undefined && !path.includes(current)) {
    const parent = studioParentOf(current, tree, rootIndex);
    if (parent !== null && path.includes(parent)) return drillLayer(hit, path, parent);
  }
  return drillLayer(hit, path, current, enter);
}
