// @vitest-environment happy-dom
import { ACCENT_COLORS } from '@shared/accentColor';
import { parseHTML } from 'linkedom';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  workspaceLayout: 'classic',
  theme: 'light',
  builtinTheme: 'kiln',
  accentColor: 'ocean',
  pluginTheme: '',
  setBuiltinTheme: vi.fn(),
  terminalTheme: 'Dracula',
  uiFontSize: 14,
  setUiFontSize: vi.fn(),
  terminalFontSize: 14,
  terminalFontFamily: 'monospace',
  terminalFontWeight: 'normal',
  terminalFontWeightBold: '500',
  favoriteTerminalThemes: [],
  setAccentColor: vi.fn(),
  backgroundImageEnabled: false,
}));
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('@/stores/settings', () => ({
  ACCENT_COLORS,
  useSettingsStore: (select?: (s: typeof state) => unknown) => (select ? select(state) : state),
}));
vi.mock('@/stores/pluginThemes', () => ({ usePluginThemesStore: () => [] }));
vi.mock('./ChatTypographySettings', () => ({ ChatTypographySettings: () => null }));

import { AppearanceSettings } from './AppearanceSettings';

describe('Kiln appearance settings', () => {
  it.each(['classic', 'panes'])(
    'previews only the active %s layout alongside its controls',
    (layout) => {
      state.workspaceLayout = layout;
      const doc = parseHTML(renderToStaticMarkup(createElement(AppearanceSettings))).document;
      const previews = doc.querySelectorAll('[data-slot="workspace-preview"]');
      expect(previews).toHaveLength(1);
      expect(previews[0].getAttribute('data-layout')).toBe(layout);
      expect(previews[0].querySelector('[data-preview-rail]') !== null).toBe(layout === 'classic');
      expect(
        doc.querySelector('[data-settings-row="appearance.workspaceLayout"] [aria-pressed="true"]')
          ?.textContent
      ).toBe(layout === 'classic' ? 'Classic layout' : 'Split layout');
    }
  );
  it.each(['light', 'dark', 'system'])(
    'shows only three modes, selects %s and keeps accents enabled',
    (mode) => {
      state.theme = mode;
      const doc = parseHTML(renderToStaticMarkup(createElement(AppearanceSettings))).document;
      const modes = [
        ...doc.querySelectorAll('[role="group"][aria-label="Appearance mode"] button'),
      ];
      expect(modes.map((button) => button.textContent)).toEqual(['Light', 'Dark', 'Follow system']);
      expect(modes.map((button) => button.getAttribute('aria-pressed'))).toEqual(
        ['light', 'dark', 'system'].map((value) => String(value === mode))
      );
      const cards = [...doc.querySelectorAll('[data-theme-card]')];
      expect(cards.map((card) => card.getAttribute('data-theme-id'))).toEqual([
        'builtin:kiln',
        'builtin:aurora-frost',
      ]);
      expect(cards.map((card) => card.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
      for (const label of [
        'Fox',
        'Ocean',
        'Indigo',
        'Violet',
        'Rose',
        'Teal',
        'Amber',
        'Graphite',
      ]) {
        expect(
          doc.querySelector(`button[aria-label="${label}"]`)?.hasAttribute('disabled'),
          label
        ).toBe(false);
      }
    }
  );
});
