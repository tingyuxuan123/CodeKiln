import type { Theme } from '@/stores/settings/types';

export type ColorScheme = 'dark' | 'light';

export function resolveColorScheme(theme: Theme, prefersDark: boolean): ColorScheme {
  return theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme;
}
