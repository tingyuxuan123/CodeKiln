import { describe, expect, it } from 'vitest';
import { defaultDarkTheme, defaultLightTheme } from './ghosttyTheme';
import { matchTerminalBackground, resolveInteractiveTerminalAppearance } from './terminalSurface';

describe('matchTerminalBackground', () => {
  it('同一档明暗时用应用面板色,消掉终端主题底色的色差', () => {
    // Adwaita Dark #1d1d20 配应用深色面板 #1a1c24
    expect(matchTerminalBackground('#1d1d20', 'rgb(26 28 36)')).toBe('rgb(26 28 36)');
    expect(matchTerminalBackground('#ffffff', '#f7f7f8')).toBe('#f7f7f8');
  });

  it('明暗相反时保留终端配色底色,避免掉对比度', () => {
    expect(matchTerminalBackground('#1d1d20', '#ffffff')).toBe('#1d1d20');
    expect(matchTerminalBackground('#ffffff', 'rgb(26 28 36)')).toBe('#ffffff');
  });

  it('缺省或无法解析的面板色一律保留终端底色', () => {
    expect(matchTerminalBackground('#1d1d20', undefined)).toBe('#1d1d20');
    expect(matchTerminalBackground('#1d1d20', '')).toBe('#1d1d20');
    expect(matchTerminalBackground('#1d1d20', 'var(--panel)')).toBe('#1d1d20');
  });
});

describe('resolveInteractiveTerminalAppearance', () => {
  it.each([
    [defaultDarkTheme, 'rgb(245 248 250)', 'rgb(27 38 50)'],
    [defaultLightTheme, '#141416', '#e6e6e7'],
  ])(
    'uses the application surface and text even when the preset has opposite brightness',
    (preset, background, foreground) => {
      const appearance = resolveInteractiveTerminalAppearance(preset, { background, foreground });
      expect(appearance.theme).toMatchObject({
        background,
        foreground,
        cursor: foreground,
        cursorAccent: background,
        selectionForeground: foreground,
        red: preset.red,
        brightWhite: preset.brightWhite,
      });
      expect(appearance.theme.selectionBackground).not.toBe(preset.selectionBackground);
      expect(appearance.minimumContrastRatio).toBe(4.5);
    }
  );

  it('preserves the whole preset when the application is following its terminal colors', () => {
    const { background, foreground } = defaultDarkTheme;
    expect(
      resolveInteractiveTerminalAppearance(defaultDarkTheme, { background, foreground }, true)
    ).toEqual({ theme: defaultDarkTheme, minimumContrastRatio: 1 });
  });

  it('follows the visible plugin palette if it overrides the synced application colors', () => {
    const background = 'oklch(0.97 0.01 185)';
    const foreground = '#123535';
    const appearance = resolveInteractiveTerminalAppearance(
      defaultDarkTheme,
      { background, foreground },
      true
    );
    expect(appearance.theme).toMatchObject({ background, foreground, cursor: foreground });
  });

  it('falls back to the entire preset if the application does not provide a color pair', () => {
    expect(
      resolveInteractiveTerminalAppearance(defaultDarkTheme, { background: '#ffffff' })
    ).toEqual({ theme: defaultDarkTheme, minimumContrastRatio: 1 });
  });
});
