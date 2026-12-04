import type { SettingsCategory } from './constants';

/**
 * 工作流分页跟随内置工具开关显隐：功能没开就不该占一个入口。
 *
 * 关掉后仍能重新打开——「内置工具」页会遍历 BUILTIN_TOOLS，开关都在那里，
 * 所以隐藏入口不会造成没法再启用的死锁。
 */

/** 依赖某个内置工具才显示的分页 */
const TOOL_GATED: Partial<Record<SettingsCategory, string>> = {
  workflows: 'workflow',
};

export function isCategoryVisible(
  category: SettingsCategory,
  disabledBuiltinTools: readonly string[]
): boolean {
  const tool = TOOL_GATED[category];
  return !tool || !disabledBuiltinTools.includes(tool);
}

export function visibleCategories<T extends { id: SettingsCategory }>(
  categories: readonly T[],
  disabledBuiltinTools: readonly string[]
): T[] {
  return categories.filter((c) => isCategoryVisible(c.id, disabledBuiltinTools));
}

export function visibleCategoryGroups<G extends { items: readonly { id: SettingsCategory }[] }>(
  groups: readonly G[],
  disabledBuiltinTools: readonly string[]
): Array<Omit<G, 'items'> & { items: G['items'][number][] }> {
  const result: Array<Omit<G, 'items'> & { items: G['items'][number][] }> = [];
  for (const group of groups) {
    const items = visibleCategories(group.items, disabledBuiltinTools);
    if (items.length > 0) {
      result.push({ ...group, items });
    }
  }
  return result;
}

const PROVIDER_ROUTING_ROWS = new Set([
  'providers.defaultModel',
  'providers.virtualModels',
  'providers.titleSummary',
  'providers.approvalReviewer',
  'providers.subagentModels',
]);

const APPEARANCE_TYPOGRAPHY_ROWS = new Set(['appearance.chatTypography', 'appearance.terminal']);

const APPEARANCE_BACKGROUND_ROWS = new Set(['appearance.background']);

/**
 * 深链 / 设置内搜索跳到带页内 Tab 的分页时，把目标 rowId 映射到对应的子 Tab。
 * 没有子 Tab 的分页返回 null。
 */
export function resolveSettingsSubTab(category: SettingsCategory, rowId: string): string | null {
  if (category === 'providers') {
    return PROVIDER_ROUTING_ROWS.has(rowId) ? 'routing' : 'providers';
  }
  if (category === 'appearance') {
    if (APPEARANCE_TYPOGRAPHY_ROWS.has(rowId)) return 'typography';
    if (APPEARANCE_BACKGROUND_ROWS.has(rowId)) return 'background';
    return 'theme';
  }
  return null;
}

/**
 * 当前分页被隐藏时该落到哪里。回到「内置工具」而不是「通用」：
 * 用户刚把它关掉（或 deeplink 指向了一个未启用的功能），
 * 落在能重新打开它的地方才合理。
 */
export function resolveActiveCategory(
  active: SettingsCategory,
  disabledBuiltinTools: readonly string[],
  known: readonly SettingsCategory[]
): SettingsCategory {
  // 已退役分页（旧进程 / 热更新送来的 stale category）不在导航集合里，回落通用页
  if (!known.includes(active)) return 'general';
  if (isCategoryVisible(active, disabledBuiltinTools)) return active;
  return 'tools';
}
