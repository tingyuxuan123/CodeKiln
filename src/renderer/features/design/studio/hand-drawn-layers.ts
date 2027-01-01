import type { ElementTree } from '../vetta/src/canvas/LayerList';
import { z } from '../vetta/src/vetd/layer-mutations';
import type { EditableLayer, LayerStyle } from '../vetta/src/vetd/layer-source';

export function shapeType(style: LayerStyle) {
  return style.borderRadius === '50%'
    ? 'ellipse'
    : style.height === 1 || style.width === 1
      ? 'line'
      : 'shape';
}

// The last nth-child component is the original one-based sibling number. Never use the
// visible row number (or the index including the artboard shell) as part of a drawing's name.
export function drawingName(
  layer: EditableLayer,
  key: string,
  tag: string | undefined,
  t: (key: string) => string,
  icon: string
) {
  if (tag === 'svg') return icon;
  const type = layer.kind === 'shape' ? shapeType(layer.style) : layer.kind;
  const ordinal = Number(key.split(':')[0].split('.').at(-1)) || layer.index + 1;
  return `${t(`layer.${type}`)} ${ordinal}`;
}

/** A mixed or flowing sibling set keeps document order, even inside a drawing. */
export function drawingOrder<T extends { style: LayerStyle }>(
  siblings: T[],
  drawn: (node: T) => boolean
) {
  const stacked = siblings.every(drawn);
  const rows = stacked ? [...siblings].sort((a, b) => z(a) - z(b)).reverse() : siblings;
  return { rows, stacked };
}

export function measuredDrawingRows(layers: readonly EditableLayer[], tree: ElementTree) {
  const children = new Map<number | undefined, EditableLayer[]>();
  for (const layer of layers) {
    const parent = tree[layer.index].path.at(-1);
    const siblings = children.get(parent);
    if (siblings) siblings.push(layer);
    else children.set(parent, [layer]);
  }
  const ordered: EditableLayer[] = [];
  const reversed = new Set<number>();
  function visit(parent?: number) {
    const siblings = children.get(parent);
    if (!siblings) return;
    const { rows, stacked } = drawingOrder(siblings, (layer) => !!layer.handDrawn);
    for (const layer of rows) {
      ordered.push(layer);
      if (stacked) reversed.add(layer.index);
      visit(layer.index);
    }
  }
  visit();
  return { ordered, reversed };
}
