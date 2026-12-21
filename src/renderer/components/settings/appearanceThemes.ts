import type { ThemeDefinition, ThemeMode } from '@shared/theme/types';
import type { BuiltinTheme } from '@/stores/settings';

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
  glow?: string;
}

export const BUILTIN_THEME_ID = 'builtin:kiln';
export const BUILTIN_AURORA_THEME_ID = 'builtin:aurora-frost';

export function builtinThemeId(preset: BuiltinTheme): string {
  return preset === 'aurora-frost' ? BUILTIN_AURORA_THEME_ID : BUILTIN_THEME_ID;
}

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

export const AURORA_FROST_LIGHT_PREVIEW: ThemePreviewPalette = {
  canvas: '#eef1f8',
  surface: '#f8f9fd',
  sunken: '#ffffff',
  border: 'rgb(74 88 140 / 14%)',
  accent: '#7c6af6',
  glow: 'radial-gradient(circle at 22% 90%, rgb(124 106 246 / 22%), transparent 60%), radial-gradient(circle at 86% 92%, rgb(244 162 97 / 20%), transparent 56%)',
};

export const AURORA_FROST_DARK_PREVIEW: ThemePreviewPalette = {
  canvas: '#1a1b21',
  surface: '#22232a',
  sunken: '#32333d',
  border: 'rgb(245 245 255 / 14%)',
  accent: '#c7bdff',
  glow: [
    'radial-gradient(ellipse 62% 98% at 12% 98%, rgb(150 137 255 / 32%), transparent 80%)',
    'radial-gradient(ellipse 45% 95% at 78% 108%, rgb(238 131 173 / 19%), transparent 76%)',
    'radial-gradient(ellipse 48% 80% at 100% 96%, rgb(255 178 123 / 26%), transparent 72%)',
  ].join(', '),
};

export interface BuiltinThemeEntry {
  kind: 'builtin';
  id: string;
  preset?: BuiltinTheme;
  labelKey?: string;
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
    preset: 'kiln',
    labelKey: 'Default',
    preview: input.mode === 'dark' ? BUILTIN_DARK_PREVIEW : BUILTIN_LIGHT_PREVIEW,
  };
  const aurora: BuiltinThemeEntry = {
    kind: 'builtin',
    id: BUILTIN_AURORA_THEME_ID,
    preset: 'aurora-frost',
    labelKey: 'Aurora Frost',
    preview: input.mode === 'dark' ? AURORA_FROST_DARK_PREVIEW : AURORA_FROST_LIGHT_PREVIEW,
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
  return [builtin, aurora, ...plugins, ...missing];
}
