import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as SettingsModule from './index';
import { mergeSettingsState } from './migrate';

vi.stubGlobal('navigator', { language: 'en-US' });
vi.stubGlobal('document', {
  documentElement: {
    dataset: {},
    lang: 'en',
    classList: { toggle: vi.fn() },
    style: { setProperty: vi.fn(), removeProperty: vi.fn() },
  },
});
vi.stubGlobal('window', {
  matchMedia: () => ({ matches: false, addEventListener: vi.fn() }),
  electronAPI: {
    settings: {
      read: vi.fn(async () => null),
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

describe('session preferences', () => {
  beforeAll(async () => {
    settings = await import('./index');
  });

  it('旧配置不会将已移除的上下文开关合并回设置', () => {
    const state = mergeSettingsState(
      { exploreFoldEnabled: true, rtkEnabled: true, microcompactEnabled: false },
      settings.useSettingsStore.getState()
    );
    expect(state.microcompactEnabled).toBe(false);
    expect(state).not.toHaveProperty('exploreFoldEnabled');
    expect(state).not.toHaveProperty('rtkEnabled');
  });
  it('design defaults on and bad persisted values normalize to default', () => {
    const state = settings.useSettingsStore.getState();
    expect(state.designEnabled).toBe(true);
    state.setDesignEnabled(false);
    expect(settings.useSettingsStore.getState().designEnabled).toBe(false);
    for (const value of [true, false, null, undefined, 'false', 0, {}]) {
      expect(
        mergeSettingsState({ designEnabled: value }, { ...state, designEnabled: false })
          .designEnabled
      ).toBe(value !== false);
    }
  });
});
