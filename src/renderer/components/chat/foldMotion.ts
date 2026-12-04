import type { TimelineItem } from '@/stores/sessions/timeline';

export interface FoldMotionState {
  rows: ReadonlySet<string>;
  expanded: ReadonlySet<string>;
}

export const EMPTY_FOLD_MOTION: FoldMotionState = { rows: new Set(), expanded: new Set() };

/** Cap collapse travel so very long worklogs fold briskly without sluggish dragging. */
export const MAX_FOLD_COLLAPSE_PX = 360;

/**
 * 对比上一帧折叠行，找出折叠组（探索组、回合工作日志、连续工具组）的动效时机：
 * - 刚配对（上一帧子行平铺）或收起过程 → 从折前跨度平滑缩回（worklog / 普通组封顶 360px）；
 * - 刚展开过程 → 子行按序错峰揭示。
 * measure(from, to) 返回上一帧两行之间的像素跨度，量不到返回 0。
 */
export function diffFoldMotion(
  prev: FoldMotionState,
  folded: TimelineItem[],
  measure: (from: string, to: string) => number
) {
  const collapses: Array<{ key: string; height: number; pair: boolean }> = [];
  const expands: string[] = [];
  const children = new Map<string, { group: string; index: number }>();
  const expanded = new Set<string>();
  for (const item of folded) {
    if (item.kind !== 'tool-group') continue;
    const shown = prev.rows.has(item.key);

    if (item.explore) {
      if (item.explore.steps) {
        expanded.add(item.key);
        if (shown && !prev.expanded.has(item.key)) expands.push(item.key);
        item.children.forEach((child, index) => {
          children.set(child.key, { group: item.key, index });
        });
        continue;
      }
      const first = item.children[0]?.key ?? '';
      const last = item.children.at(-1)?.key ?? '';
      const pair = !shown && prev.rows.has(first) && prev.rows.has(last);
      if (!pair && !prev.expanded.has(item.key)) continue;
      const height = measure(pair ? first : item.key, last);
      if (height > 0) collapses.push({ key: item.key, height, pair });
      continue;
    }

    if (item.expanded) {
      expanded.add(item.key);
      if (shown && !prev.expanded.has(item.key)) expands.push(item.key);
      item.children.forEach((child, index) => {
        children.set(child.key, { group: item.key, index });
      });
      continue;
    }

    const first = item.children[0]?.key ?? '';
    const last = item.children.at(-1)?.key ?? '';
    const wasExpanded = prev.expanded.has(item.key);
    const prevChildren = item.children.filter((child) => prev.rows.has(child.key));
    const pair = !shown && (item.worklog ? prevChildren.length >= 1 : prevChildren.length >= 2);
    if (!wasExpanded && !pair) continue;

    const fromKey = pair ? (prevChildren[0]?.key ?? first) : item.key;
    const toKey = prevChildren.at(-1)?.key ?? last;
    if (!fromKey || !toKey) continue;
    const rawHeight = measure(fromKey, toKey);
    const height = Math.min(rawHeight, MAX_FOLD_COLLAPSE_PX);
    if (height > 0) collapses.push({ key: item.key, height, pair: false });
  }
  return {
    collapses,
    expands,
    children,
    next: { rows: new Set(folded.map((item) => item.key)), expanded } as FoldMotionState,
  };
}
