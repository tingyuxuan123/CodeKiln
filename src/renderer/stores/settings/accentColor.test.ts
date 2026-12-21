import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as SettingsModule from './index';
import { mergeSettingsState } from './migrate';

const rootClasses = new Set<string>();
const documentElement = {
  lang: 'en',
  dataset: {} as Record<string, string>,
  classList: {
    toggle: vi.fn((name: string, force?: boolean) => {
      const enabled = force ?? !rootClasses.has(name);
      if (enabled) rootClasses.add(name);
      else rootClasses.delete(name);
      return enabled;
    }),
    contains: (name: string) => rootClasses.has(name),
  },
  style: { setProperty: vi.fn(), removeProperty: vi.fn() },
};
let systemDark = false;
const mediaChange = vi.fn();
const settingsRead = vi.fn<() => Promise<Record<string, unknown> | null>>(async () => null);

vi.stubGlobal('navigator', { language: 'en-US' });
vi.stubGlobal('document', { documentElement });
vi.stubGlobal('window', {
  matchMedia: () => ({ matches: systemDark, addEventListener: mediaChange }),
  electronAPI: {
    settings: {
      read: settingsRead,
      writeKey: vi.fn(async () => true),
      onChanged: vi.fn(),
    },
    sourceAuthority: {
      read: vi.fn(async () => ({ projects: [], conversations: [] })),
      onChanged: vi.fn(() => vi.fn()),
    },
    instructions: { delete: vi.fn(async () => ({ ok: true })) },
  },
});

let settings: typeof SettingsModule;

beforeAll(async () => {
  settings = await import('./index');
});

describe('Kiln desktop appearance', () => {
  it('defaults to Kiln Light and follows the OS only in system mode', () => {
    const store = settings.useSettingsStore.getState();
    const notify = mediaChange.mock.calls.find(([event]) => event === 'change')?.[1];
    expect(store.theme).toBe('light');
    expect(documentElement.dataset.builtinTheme).toBe('kiln-light');
    systemDark = true;
    notify();
    expect(documentElement.dataset.builtinTheme).toBe('kiln-light');
    store.setTheme('system');
    expect(documentElement.dataset.builtinTheme).toBe('kiln-dark');
    expect(rootClasses.has('dark')).toBe(true);
    systemDark = false;
    notify();
    expect(documentElement.dataset.builtinTheme).toBe('kiln-light');
    expect(rootClasses.has('dark')).toBe(false);
    store.setTheme('dark');
    store.setTerminalTheme('GitHub Light Default');
    expect(documentElement.dataset.builtinTheme).toBe('kiln-dark');
    expect(rootClasses.has('dark')).toBe(true);
    store.setBuiltinTheme('aurora-frost');
    expect(documentElement.dataset.builtinTheme).toBe('aurora-frost-dark');
    store.setTheme('light');
    expect(documentElement.dataset.builtinTheme).toBe('aurora-frost-light');
    store.setBuiltinTheme('kiln');
    expect(documentElement.dataset.builtinTheme).toBe('kiln-light');
  });

  it.each(['kettu-light', 'mint-light', 'cloud-light', 'ocean'])(
    'retires %s on hydration',
    async (lightPalette) => {
      const store = settings.useSettingsStore;
      settingsRead.mockResolvedValueOnce({
        'enso-settings': { version: 24, state: { theme: 'light', lightPalette } },
      });
      await store.persist.rehydrate();
      expect(store.getState()).not.toHaveProperty('lightPalette');
      expect(documentElement.dataset.builtinTheme).toBe('kiln-light');
    }
  );
});

describe('accent color setting', () => {
  it('缺省狐狸橙，切换时写入 html[data-accent]', () => {
    expect(settings.useSettingsStore.getState().accentColor).toBe('fox');
    settings.useSettingsStore.getState().setAccentColor('teal');
    expect(settings.useSettingsStore.getState().accentColor).toBe('teal');
    expect(documentElement.dataset.accent).toBe('teal');
    settings.useSettingsStore.getState().setAccentColor('violet');
    expect(documentElement.dataset.accent).toBe('violet');
  });

  it('持久化里的非法强调色合并时落回默认值', () => {
    const current = { editMode: 'apply_patch' as const, accentColor: 'violet' as const };
    expect(mergeSettingsState({ accentColor: 'neon' }, current).accentColor).toBe('fox');
    expect(mergeSettingsState({ accentColor: 'amber' }, current).accentColor).toBe('amber');
    expect(mergeSettingsState({}, current).accentColor).toBe('violet');
  });
});
