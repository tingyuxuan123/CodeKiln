// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';

it('只保存关闭的来源标识，重载时过滤脏数据，重新开启不影响同名的另一份', async () => {
  let saved: unknown;
  Object.assign(window, {
    electronAPI: {
      settings: {
        read: async () => (saved ? { 'enso-settings': saved } : {}),
        writeKey: async (_: string, value: unknown) => {
          saved = value;
          return true;
        },
        onChanged: vi.fn(),
      },
      sourceAuthority: {
        read: async () => ({ projects: [], conversations: [] }),
        onChanged: vi.fn(),
      },
    },
  });
  const { useSettingsStore: store } = await import('./index');
  await store.persist.rehydrate();
  const global = `global:${'a'.repeat(64)}`;
  const local = `project:project-a:${'b'.repeat(64)}`;
  expect(store.getState().disabledSkillKeys).toEqual([]);
  const toggle = store.getState().setDiscoveredSkillEnabled;
  toggle(global, false);
  toggle(local, false);
  toggle(local, false);
  expect(saved).toMatchObject({ state: { disabledSkillKeys: [global, local] } });
  saved = { state: { disabledSkillKeys: [null, '/evil', global, local, local] } };
  await store.persist.rehydrate();
  expect(store.getState().disabledSkillKeys).toEqual([global, local]);
  toggle(local, true);
  expect(store.getState().disabledSkillKeys).toEqual([global]);
  expect(store.getState().skills).toEqual([]);
});
