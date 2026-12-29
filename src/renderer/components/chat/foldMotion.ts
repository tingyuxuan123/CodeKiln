import type { TimelineItem } from '@/stores/sessions/timeline';

export interface FoldMotionState {
  rows: ReadonlySet<string>;
  expanded: ReadonlySet<string>;
}

export const EMPTY_FOLD_MOTION: FoldMotionState = { rows: new Set(), expanded: new Set() };

/** Cap collapse travel so very long worklogs fold briskly without sluggish dragging. */
export const MAX_FOLD_COLLAPSE_PX = 360;

/**
 * 对比上一帧折叠行，找出工作日志和工具组的动效时机：
 * - 从平铺行合并成组或收起过程 → 从折前跨度平滑缩回（封顶 360px）；
 * - 刚展开过程 → 子行按序错峰揭示。
 * measure(from, to) 返回上一帧两行之间的像素跨度，量不到返回 0。
 */
export function diffFoldMotion(
  prev: FoldMotionState,
  folded: TimelineItem[],
  measure: (from: string, to: string, key: string) => number
) {
  const collapses: Array<{ key: string; height: number }> = [];
  const expands: string[] = [];
  const children = new Map<string, { group: string; index: number }>();
  const expanded = new Set<string>();
  for (const item of folded) {
    if (item.kind !== 'tool-group') continue;
    const shown = prev.rows.has(item.key);

    if (item.expanded) {
      expanded.add(item.key);
      if (shown && !prev.expanded.has(item.key)) expands.push(item.key);
      item.children.forEach((child, index) => {
        children.set(child.key, { group: item.key, index });
      });
      continue;
    }

    const last = item.children.at(-1)?.key ?? '';
    const wasExpanded = prev.expanded.has(item.key);
    const prevChildren = item.children.filter((child) => prev.rows.has(child.key));
    const newlyGrouped = !shown && prevChildren.length >= (item.worklog ? 1 : 2);
    if (!wasExpanded && !newlyGrouped) continue;

    const fromKey = newlyGrouped ? prevChildren[0].key : item.key;
    const toKey = prevChildren.at(-1)?.key ?? last;
    if (!fromKey || !toKey) continue;
    const rawHeight = measure(fromKey, toKey, item.key);
    const height = Math.min(rawHeight, MAX_FOLD_COLLAPSE_PX);
    if (height > 0) collapses.push({ key: item.key, height });
  }
  return {
    collapses,
    expands,
    children,
    next: { rows: new Set(folded.map((item) => item.key)), expanded } as FoldMotionState,
  };
}
