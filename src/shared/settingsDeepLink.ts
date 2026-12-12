import { parsePluginInstallUrl } from './extensionPlugins/installUrl';
export const SETTINGS_CATEGORIES = [
  'general',
  'chat',
  'shortcuts',
  'appearance',
  'providers',
  'images',
  'computer',
  'skills',
  'plugins',
  'mcp',
  'instructions',
  'agents',
  'tools',
  'phone',
  'ssh',
  'usage',
  'resources',
] as const;

export type SettingsCategory = (typeof SETTINGS_CATEGORIES)[number];

export interface SettingsDeepLink {
  category: SettingsCategory;
  rowId: string;
  pluginInstallUrl?: string;
  pluginId?: string;
}

const CATEGORY_SET = new Set<string>(SETTINGS_CATEGORIES);

export function parseSettingsDeepLink(raw: unknown): SettingsDeepLink | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const category = (raw as { category?: unknown }).category;
  const rowId = (raw as { rowId?: unknown }).rowId;
  if (typeof category !== 'string' || !CATEGORY_SET.has(category)) return null;
  if (typeof rowId !== 'string' || !rowId) return null;
  const record = raw as Record<string, unknown>;
  const extras: Pick<SettingsDeepLink, 'pluginId' | 'pluginInstallUrl'> = {};
  if (record.pluginInstallUrl !== undefined) {
    if (
      category !== 'plugins' ||
      rowId !== 'plugins.enso' ||
      typeof record.pluginInstallUrl !== 'string' ||
      record.pluginInstallUrl.length > 2048
    )
      return null;
    const parsed = parsePluginInstallUrl(record.pluginInstallUrl);
    if (!parsed.ok) return null;
    extras.pluginInstallUrl = parsed.url.href;
  }
  if (record.pluginId !== undefined) {
    if (
      category !== 'plugins' ||
      typeof record.pluginId !== 'string' ||
      record.pluginId.length > 40 ||
      !/^[a-z][a-z0-9]*(\.[a-z0-9]+)+$/.test(record.pluginId)
    )
      return null;
    extras.pluginId = record.pluginId;
  }
  return { category: category as SettingsCategory, rowId, ...extras };
}

/**
 * 已迁到主窗口「扩展」页的分类。设置窗口不再承载它们的页面：
 * 深链一律改投扩展页，设置内搜索命中也在扩展页打开。
 */
export const EXTENSIONS_OWNED_CATEGORIES = ['skills', 'mcp', 'plugins'] as const;

export type ExtensionsOwnedCategory = (typeof EXTENSIONS_OWNED_CATEGORIES)[number];

export function isExtensionsCategory(category: string): category is ExtensionsOwnedCategory {
  return (EXTENSIONS_OWNED_CATEGORIES as readonly string[]).includes(category);
}

/** 扩展页的类型筛选值；非扩展分类返回 null。 */
export type ExtensionKindFilter = 'skill' | 'mcp' | 'plugin';

export function extensionKindForCategory(category: string): ExtensionKindFilter | null {
  if (category === 'skills') return 'skill';
  if (category === 'mcp') return 'mcp';
  if (category === 'plugins') return 'plugin';
  return null;
}

/**
 * 旧设置深链的 rowId（`skills.<id>` / `mcp.<id>` / `plugins.<id>`）→ 扩展页条目 id。
 * 分类根条目（`skills.root`）和原生插件安装条目（`plugins.enso`）没有对应条目，返回 null。
 */
export function extensionEntryIdForRow(category: string, rowId: string): string | null {
  const prefix = `${category}.`;
  if (!rowId.startsWith(prefix)) return null;
  const rest = rowId.slice(prefix.length);
  if (!rest || rest === 'root' || rest === 'enso') return null;
  return rest;
}
