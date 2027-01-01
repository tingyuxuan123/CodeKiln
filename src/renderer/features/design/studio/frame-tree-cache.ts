import { elementRevision } from '@design-engine/src/source-revision';
import { isDrawnLayer } from '../vetta/src/vetd/jsx-element-patch';
import { layerTree } from '../vetta/src/vetd/layer-structure';
import { frameLabels, matchingLabel } from './document-tools';
import { drawingOrder, shapeType } from './hand-drawn-layers';

type Reader = { readFrameSource(id: string): Promise<string> };
type Label = ReturnType<typeof frameLabels>[number];
export type FrameTreeRow = Label & {
  parents: string[];
  simple: boolean;
  hidden: boolean;
  movable?: boolean;
  container?: boolean;
  drawing?: { ordinal: number; shape: ReturnType<typeof shapeType> };
};
export type FrameTree = { rows: FrameTreeRow[]; labels: Label[]; version: string };
export type FrameTreeCache = { revision: number; read(id: string): Promise<FrameTree | null> };
const bySession = new WeakMap<Reader, FrameTreeCache>();

// Cache the projection, never the AST, source or any mutation callbacks. Selection is handed
// to the live editor by source position; only it can revalidate instance identity and write.
function projectFrame(source: string, id: string): FrameTree {
  const labels = frameLabels(source, id);
  const tree = layerTree(source, id);
  const index = new Map(labels.map((label) => [label.target, label]));
  const rows: FrameTreeRow[] = [];
  const visited = new Set<string>();
  function visit(path: string, parents: string[]) {
    const node = tree?.nodes.get(path);
    if (!tree || !node) return;
    visited.add(node.path);
    const target = tree.location(node);
    const label = index.get(target);
    index.delete(target);
    const name = node.name ?? label?.name ?? '';
    const text = label?.text ?? '';
    if (
      node.parent === null &&
      node.plain &&
      !node.children.length &&
      !name &&
      node.style.position === 'relative' &&
      !/flex|grid/.test(String(node.style.display))
    )
      return;
    const simple =
      node.tag !== 'svg' &&
      !name &&
      !text &&
      node.children.length > 0 &&
      (node.parent === null || (!node.className && !Object.keys(node.style).length));
    rows.push({
      target,
      parents,
      name,
      aliases: label?.aliases ?? [],
      text,
      tag: node.tag,
      simple,
      hidden: node.style.visibility === 'hidden',
      movable: node.parent !== null && tree.nodes.has(node.parent),
      container: node.plain && tree.canInsert(path),
      drawing: isDrawnLayer(node)
        ? { ordinal: Number(path.split('.').at(-1)) + 1, shape: shapeType(node.style) }
        : undefined,
    });
    if (node.tag === 'svg') return;
    const children = node.children.flatMap((key) => tree.nodes.get(key) ?? []);
    const { rows: ordered } = drawingOrder(children, isDrawnLayer);
    for (const child of ordered) visit(child.path, [...parents, target]);
  }
  // The structural editor intentionally omits dynamic parents. Keep any independently safe
  // siblings, plus read-only literal hits for the same search behavior as Cmd+F.
  if (tree)
    for (const [path, node] of tree.nodes) {
      if (!visited.has(path) && (node.parent === null || !tree.nodes.has(node.parent)))
        visit(path, []);
    }
  for (const label of index.values())
    rows.push({ ...label, parents: [], simple: false, hidden: false });
  return { rows, labels, version: elementRevision(source) };
}

export function filterFrameTree(
  rows: readonly FrameTreeRow[],
  query: string,
  simple: boolean,
  folded: ReadonlySet<string> = new Set()
) {
  const needle = query.trim().toLowerCase();
  const kept = new Set<string>();
  if (needle)
    for (const row of rows)
      if (matchingLabel(needle, row.name, row.text, ...row.aliases)) {
        kept.add(row.target);
        for (const id of row.parents) kept.add(id);
      }
  const skip = new Set(
    rows.filter((row) => simple && row.simple && !row.hidden).map((row) => row.target)
  );
  return rows.flatMap((row) => {
    if (skip.has(row.target) || (needle && !kept.has(row.target))) return [];
    const parents = row.parents.filter((id) => !skip.has(id));
    if (!needle && parents.some((id) => folded.has(id))) return [];
    return [{ ...row, depth: parents.length }];
  });
}

export function frameTreeCache(owner: Reader, revision: number): FrameTreeCache {
  const current = bySession.get(owner);
  if (current?.revision === revision) return current;
  const entries = new Map<string, Promise<FrameTree | null>>();
  const cache: FrameTreeCache = {
    revision,
    read(id) {
      if (bySession.get(owner) !== cache) return Promise.resolve(null);
      const existing = entries.get(id);
      if (existing) return existing;
      const pending = owner
        .readFrameSource(id)
        .then((text) => (bySession.get(owner) === cache ? projectFrame(text, id) : null))
        .catch(() => {
          entries.delete(id);
          return null;
        });
      entries.set(id, pending);
      return pending;
    },
  };
  bySession.set(owner, cache);
  return cache;
}
