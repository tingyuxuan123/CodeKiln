import type { ElementLayer } from '@design-engine/src/element-styles';
import { selectionBounds } from '../vetta/src/canvas/layer-align';
import { layerAngle, rotatedBounds } from '../vetta/src/canvas/layer-gestures';
import type { NoteAnchor } from '../vetta/src/notes/types';
import type { EditableLayer } from '../vetta/src/vetd/layer-source';
import { layerTree } from '../vetta/src/vetd/layer-structure';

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
