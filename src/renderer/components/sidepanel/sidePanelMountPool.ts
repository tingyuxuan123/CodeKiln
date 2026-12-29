interface MountRequest {
  activeId: string | null;
  open: boolean;
  pending?: boolean;
  limit?: number;
  pinnedIds?: ReadonlySet<string>;
}

/** 从最旧排到最近使用。上限是软限制：不能靠丢弃未保存编辑来满足它。 */
export function updateSidePanelMountPool(
  ids: string[],
  { activeId, open, pending, pinnedIds, limit = 5 }: MountRequest
): string[] {
  let next = ids;
  if (activeId && (open || pending) && ids.at(-1) !== activeId) {
    next = ids.filter((id) => id !== activeId);
    next.push(activeId);
  }
  let excess = next.length - limit;
  if (excess <= 0) return next;
  const kept = next.filter((id) => {
    if (excess <= 0 || id === activeId || pinnedIds?.has(id)) return true;
    excess--;
    return false;
  });
  return kept.length === next.length ? next : kept;
}
