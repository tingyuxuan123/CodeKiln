import type { ThemeDefinition, ThemeMode } from '@shared/theme/types';

/**
 * 主题预览卡片只画侧栏 / 内容 / 输入框三层，所以只取调色板里的五个槽位；
 * 插件主题直接复用 `ThemePalette`，内置浅色方案用下面的固定值。
 */
export interface ThemePreviewPalette {
  canvas: string;
  surface: string;
  sunken: string;
  border: string;
  accent: string;
}

export const BUILTIN_THEME_ID = 'builtin:kiln';

export const BUILTIN_LIGHT_PREVIEW: ThemePreviewPalette = {
  canvas: '#f4f4f4',
  surface: '#ffffff',
  sunken: '#f4f4f5',
  border: 'rgb(0 0 0 / 10%)',
  accent: '#1f1f1f',
};

export const BUILTIN_DARK_PREVIEW: ThemePreviewPalette = {
  canvas: '#121214',
  surface: '#1b1b1d',
  sunken: '#2a2a2d',
  border: 'rgb(255 255 255 / 12%)',
  accent: '#e6e6e7',
};

export interface BuiltinThemeEntry {
  kind: 'builtin';
  id: string;
  preview: ThemePreviewPalette;
}

export interface PluginThemeEntry {
  kind: 'plugin';
  id: string;
  name: string;
  pluginName: string;
  preview: ThemePreviewPalette;
}

/** 已选插件主题被停用 / 卸载时的占位卡，避免选中项凭空消失。 */
export interface UnavailablePluginThemeEntry {
  kind: 'plugin-unavailable';
  id: string;
  preview: null;
}

export type ThemeEntry = BuiltinThemeEntry | PluginThemeEntry | UnavailablePluginThemeEntry;

export function buildThemeEntries(input: {
  /** null 表示插件主题还在加载，此时不能把已选 id 当成失效 */
  pluginThemes: readonly ThemeDefinition[] | null;
  pluginTheme: string;
  mode: ThemeMode;
}): ThemeEntry[] {
  const builtin: BuiltinThemeEntry = {
    kind: 'builtin',
    id: BUILTIN_THEME_ID,
    preview: input.mode === 'dark' ? BUILTIN_DARK_PREVIEW : BUILTIN_LIGHT_PREVIEW,
  };
  const plugins: PluginThemeEntry[] = (input.pluginThemes ?? []).map((theme) => {
    const palette = input.mode === 'dark' ? theme.dark : theme.light;
    return {
      kind: 'plugin',
      id: theme.id,
      name: theme.name,
      pluginName: theme.source.pluginName,
      preview: {
        canvas: palette.canvas,
        surface: palette.surface,
        sunken: palette.sunken,
        border: palette.border,
        accent: palette.accent,
      },
    };
  });
  const missing =
    input.pluginThemes !== null &&
    input.pluginTheme !== '' &&
    !plugins.some((entry) => entry.id === input.pluginTheme)
      ? [
          {
            kind: 'plugin-unavailable' as const,
            id: input.pluginTheme,
            preview: null,
          },
        ]
      : [];
  return [builtin, ...plugins, ...missing];
}
