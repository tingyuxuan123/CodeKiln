import { readFileSync } from 'node:fs';
import type { ThemeDefinition } from '@shared/theme/types';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import {
  AURORA_FROST_DARK_PREVIEW,
  AURORA_FROST_LIGHT_PREVIEW,
  BUILTIN_DARK_PREVIEW,
  BUILTIN_LIGHT_PREVIEW,
  buildThemeEntries,
} from './appearanceThemes';

function pluginTheme(id: string, name: string, pluginName = 'Demo plugin'): ThemeDefinition {
  return {
    id: id as ThemeDefinition['id'],
    name,
    source: { kind: 'plugin', pluginId: id.split('/')[0], pluginName },
    light: {
      canvas: '#faf9f9',
      surface: '#ffffff',
      sunken: '#f1f0f0',
      border: '#e4e4e4',
      borderStrong: '#d4d4d4',
      text: '#000000',
      textMuted: '#525252',
      textSubtle: '#737373',
      accent: '#7c4ed6',
    },
    dark: {
      canvas: '#111113',
      surface: '#1a1a1d',
      sunken: '#232326',
      border: '#2c2c30',
      borderStrong: '#3a3a40',
      text: '#f5f5f5',
      textMuted: '#a1a1aa',
      textSubtle: '#71717a',
      accent: '#a78bfa',
    },
  };
}

describe('buildThemeEntries', () => {
  it('offers Kiln default and Aurora Frost built-in entries in both light and dark modes', () => {
    expect(buildThemeEntries({ pluginThemes: [], pluginTheme: '', mode: 'light' })).toEqual([
      {
        kind: 'builtin',
        id: 'builtin:kiln',
        preset: 'kiln',
        labelKey: 'Default',
        preview: BUILTIN_LIGHT_PREVIEW,
      },
      {
        kind: 'builtin',
        id: 'builtin:aurora-frost',
        preset: 'aurora-frost',
        labelKey: 'Aurora Frost',
        preview: AURORA_FROST_LIGHT_PREVIEW,
      },
    ]);
  });

  it('appends plugin themes after the built-ins with the preview of the current mode', () => {
    const theme = pluginTheme('local.demo/mint', 'Demo Mint');
    const light = buildThemeEntries({ pluginThemes: [theme], pluginTheme: '', mode: 'light' });
    const dark = buildThemeEntries({ pluginThemes: [theme], pluginTheme: '', mode: 'dark' });

    expect(light).toHaveLength(3);
    expect(light.at(-1)).toEqual({
      kind: 'plugin',
      id: 'local.demo/mint',
      name: 'Demo Mint',
      pluginName: 'Demo plugin',
      preview: {
        canvas: '#faf9f9',
        surface: '#ffffff',
        sunken: '#f1f0f0',
        border: '#e4e4e4',
        accent: '#7c4ed6',
      },
    });
    expect(dark.at(-1)?.preview).toMatchObject({ canvas: '#111113', accent: '#a78bfa' });
  });

  it('深色外观预览 Kiln Dark 与极光磨砂', () => {
    const entries = buildThemeEntries({ pluginThemes: [], pluginTheme: '', mode: 'dark' });
    expect(entries).toHaveLength(2);
    expect(entries[0].preview).toEqual(BUILTIN_DARK_PREVIEW);
    expect(entries[1].preview).toEqual(AURORA_FROST_DARK_PREVIEW);
    expect(BUILTIN_DARK_PREVIEW).toMatchObject({
      canvas: '#121214',
      surface: '#1b1b1d',
      sunken: '#2a2a2d',
      border: 'rgb(255 255 255 / 12%)',
    });
  });

  it('keeps a placeholder for a selected plugin theme that is no longer installed', () => {
    const entries = buildThemeEntries({
      pluginThemes: [pluginTheme('local.demo/mint', 'Demo Mint')],
      pluginTheme: 'local.gone/x',
      mode: 'light',
    });
    expect(entries.at(-1)).toEqual({
      kind: 'plugin-unavailable',
      id: 'local.gone/x',
      preview: null,
    });
  });

  it('does not invent a placeholder while plugin themes are still loading', () => {
    const entries = buildThemeEntries({
      pluginThemes: null,
      pluginTheme: 'local.gone/x',
      mode: 'light',
    });
    expect(entries.every((entry) => entry.kind === 'builtin')).toBe(true);
  });
});

describe('built-in preview palettes', () => {
  /** 预览槽位 → 浅色方案里的 CSS 变量 */
  const TOKENS = {
    canvas: '--shell',
    surface: '--background',
    sunken: '--muted',
    border: '--border',
    accent: '--primary',
  } as const;

  function declarations(file: string, selector: string): Record<string, string> {
    const result: Record<string, string> = {};
    postcss
      .parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
      .walkRules(selector, (rule) => {
        rule.walkDecls((declaration) => {
          result[declaration.prop] = declaration.value;
        });
      });
    return result;
  }

  function normalize(value: string): string {
    return value.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  it('keeps the dark Aurora Frost thumbnail in sync with the workspace and composer', () => {
    const vars = declarations(
      './../../styles/auroraFrost.css',
      "html[data-builtin-theme='aurora-frost-dark']:not([data-plugin-theme-active='true'])"
    );
    expect(AURORA_FROST_DARK_PREVIEW).toMatchObject({
      canvas: vars['--shell'],
      surface: vars['--background'],
      sunken: vars['--aurora-composer-base'],
      border: vars['--aurora-composer-border'],
      accent: vars['--aurora-highlight'],
    });
    expect(AURORA_FROST_DARK_PREVIEW.glow).toContain(vars['--aurora-glow-left']);
    expect(AURORA_FROST_DARK_PREVIEW.glow).toContain(vars['--aurora-glow-mid']);
    expect(AURORA_FROST_DARK_PREVIEW.glow).toContain(vars['--aurora-glow-right']);
  });

  it.each([
    [':root', BUILTIN_LIGHT_PREVIEW],
    ['.dark', BUILTIN_DARK_PREVIEW],
  ] as const)('%s matches the CSS palette', (selector, preview) => {
    const vars = declarations('./../../styles/globals.css', selector);
    const resolve = (value: string): string =>
      value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
        const token = vars[name];
        if (!token) throw new Error(`${selector}: missing ${name}`);
        return resolve(token);
      });
    for (const [slot, token] of Object.entries(TOKENS)) {
      expect(normalize(preview[slot as keyof typeof TOKENS]), slot).toBe(
        normalize(resolve(vars[token]))
      );
    }
  });
});
