import type { SourceAuthorityProjection } from '@shared/types';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as SettingsModule from './index';
import { SETTINGS_VERSION } from './migrate';

const writeKey = vi.fn(async () => undefined);
let resolveRead: (value: Record<string, unknown> | null) => void = () => {};
const readSettings = vi.fn(
  () =>
    new Promise<Record<string, unknown> | null>((resolve) => {
      resolveRead = resolve;
    })
);
const sourceAuthorityRead = vi.fn(async () => ({ projects: [], conversations: [] }));
let projectionListener: ((projection: SourceAuthorityProjection) => void) | null = null;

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
    settings: { read: readSettings, writeKey, onChanged: vi.fn() },
    sourceAuthority: {
      read: sourceAuthorityRead,
      onChanged: vi.fn((listener: (projection: SourceAuthorityProjection) => void) => {
        projectionListener = listener;
        return vi.fn();
      }),
    },
    instructions: { delete: vi.fn(async () => ({ ok: true })) },
  },
});

let settingsModule: typeof SettingsModule;

const projection = (paths: string[]) =>
  ({
    projects: paths.map((path, i) => ({
      projectId: `p${i}`,
      canonicalPath: path,
      state: 'active',
      version: 1,
    })),
    conversations: [],
  }) as unknown as SourceAuthorityProjection;

const providers = [{ id: 'prov', name: 'P', baseUrl: 'https://x', apiKey: 'k' }];
const persisted = { 'enso-settings': { version: SETTINGS_VERSION, state: { providers } } };

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const writtenProviders = () =>
  writeKey.mock.calls.map(
    (call) =>
      (call as unknown as [string, { state: SettingsModule.SettingsState }])[1].state.providers
  );

describe('settings persist hydration guard', () => {
  beforeAll(async () => {
    settingsModule = await import('./index');
  });

  it('drops every write that lands before persist has merged the first read', async () => {
    // 设置窗刚起：settings.read 还没回，Main 的 source-authority 广播先到
    projectionListener?.(projection(['/tmp/alpha']));
    await flush();
    expect(settingsModule.useSettingsStore.getState().projects).toHaveLength(1);
    expect(writeKey).not.toHaveBeenCalled();

    // 回包已到但 getItem 还没结算、persist 还没 merge：同一 tick 内再来一条广播
    resolveRead(persisted);
    projectionListener?.(projection(['/tmp/alpha', '/tmp/beta']));
    // adapter 的 await read() 已结算、persist 的 parse → merge 还在后面几个 microtask：
    // 这段时间内存仍是 initialState，setState 一样不得落盘
    await Promise.resolve();
    await Promise.resolve();
    projectionListener?.(projection(['/tmp/alpha', '/tmp/beta', '/tmp/gamma']));
    await flush();
    expect(settingsModule.useSettingsStore.getState().providers).toEqual(providers);
    // version 与当前一致，无 migrate 回写；水合后 onRehydrateStorage 的补写（老用户标 onboarded、
    // 重投影）允许发生，但每一次落盘都必须带着磁盘上的真实 providers —— 空默认值一次都不能出现
    expect(writeKey).toHaveBeenCalled();
    expect(writtenProviders().every((p) => p.length === 1)).toBe(true);

    const before = writeKey.mock.calls.length;
    settingsModule.useSettingsStore.getState().setTheme('dark');
    await flush();
    expect(writeKey).toHaveBeenCalledTimes(before + 1);
    expect(writtenProviders().at(-1)).toEqual(providers);
  });
});

describe('settings sync from another window', () => {
  it('re-reads when a local write raced the in-flight rehydrate, so the local change survives', async () => {
    const store = settingsModule.useSettingsStore;
    const onChanged = (
      window as unknown as { electronAPI: { settings: { onChanged: ReturnType<typeof vi.fn> } } }
    ).electronAPI.settings.onChanged;
    const listener = onChanged.mock.calls[0]?.[0] as (() => void) | undefined;
    expect(listener).toBeTypeOf('function');

    const onDisk = (theme: string) => ({
      'enso-settings': { version: SETTINGS_VERSION, state: { ...store.getState(), theme } },
    });
    // 另一窗口写入 → 本窗口开始重读；回包在途时用户本地改了主题
    readSettings.mockClear();
    listener?.();
    expect(readSettings).toHaveBeenCalledTimes(1);
    store.getState().setTheme('dark');
    await Promise.resolve();
    // 主进程按 IPC 顺序先答复重读（旧快照 system），再处理我们的 writeKey
    resolveRead(onDisk('system'));
    await flush();

    // 必须再读一次拿到含本地写入的最新缓存，而不是停在旧快照上
    expect(readSettings).toHaveBeenCalledTimes(2);
    resolveRead(onDisk('dark'));
    await flush();
    expect(store.getState().theme).toBe('dark');
  });
});

describe('Swarm role model hydration', () => {
  async function hydrate(swarm: unknown) {
    const store = settingsModule.useSettingsStore;
    const hydration = store.persist.rehydrate();
    resolveRead({
      'enso-settings': { version: SETTINGS_VERSION, state: { ...store.getState(), swarm } },
    });
    await hydration;
    return store.getState().swarm;
  }

  it('旧模型只迁移一次，连续局部修改角色与数量不覆盖其他角色，跟随可落盘再恢复', async () => {
    const store = settingsModule.useSettingsStore;
    const old = {
      enabled: true,
      maxActiveWorkers: 3,
      maxWorkersPerSwarm: 6,
      workerDefaultModel: 'old/model',
    };
    const migrated = await hydrate(old);
    expect(migrated.roleDefaultModels).toEqual({
      general: 'old/model',
      readonly: 'old/model',
      verifier: 'old/model',
    });
    const update = store.getState().updateSwarmSettings;
    update({ roleDefaultModels: { readonly: null } });
    update({ roleDefaultModels: { verifier: ' alt/verify ' } });
    update({ maxActiveWorkers: 2 });
    await flush();
    const saved = {
      ...old,
      maxActiveWorkers: 2,
      workerDefaultModel: null,
      roleDefaultModels: { general: 'old/model', readonly: null, verifier: 'alt/verify' },
      roleDefaultThinking: { general: null, readonly: null, verifier: null },
    };
    expect(store.getState().swarm).toEqual(saved);
    expect(writeKey).toHaveBeenLastCalledWith(
      'enso-settings',
      expect.objectContaining({ state: expect.objectContaining({ swarm: saved }) })
    );
    expect(await hydrate({ ...saved, workerDefaultModel: 'stale/model' })).toEqual(saved);
  });

  it('逐角色保存档位、还原跟随，切换模型和重读不串槽', async () => {
    const store = settingsModule.useSettingsStore;
    await hydrate({ roleDefaultThinking: { general: 'low', readonly: 'bogus', verifier: 'max' } });
    expect(store.getState().swarm.roleDefaultThinking).toEqual({
      general: 'low',
      readonly: null,
      verifier: 'max',
    });
    const update = store.getState().updateSwarmSettings;
    update({ roleDefaultThinking: { readonly: 'off' } });
    update({ roleDefaultModels: { general: 'p/org/model' } });
    update({ roleDefaultThinking: { verifier: null } });
    await flush();
    const saved = store.getState().swarm;
    expect(saved.roleDefaultModels.general).toBe('p/org/model');
    expect(saved.roleDefaultThinking).toEqual({ general: 'low', readonly: 'off', verifier: null });
    expect(writeKey).toHaveBeenLastCalledWith(
      'enso-settings',
      expect.objectContaining({
        state: expect.objectContaining({ swarm: saved }),
      })
    );
    expect(await hydrate(saved)).toEqual(saved);
  });

  it.each(['general', 'readonly', 'verifier'] as const)(
    '即使只有 %s 需要规范化，重新水合也会修正',
    async (role) => {
      const roles = { general: 'p/g', readonly: 'p/r', verifier: 'p/v' };
      const current = {
        enabled: true,
        maxActiveWorkers: 3,
        maxWorkersPerSwarm: 5,
        workerDefaultModel: null,
      };
      const hydrated = await hydrate({ ...current, roleDefaultModels: { ...roles, [role]: '  ' } });
      expect(hydrated.roleDefaultModels).toEqual({ ...roles, [role]: null });
    }
  );

  it('水合中其他设置先触发补写时，不能把旧模型或未修正的槽位写回磁盘', async () => {
    const store = settingsModule.useSettingsStore;
    const hydration = store.persist.rehydrate();
    const before = writeKey.mock.calls.length;
    resolveRead({
      'enso-settings': {
        version: SETTINGS_VERSION,
        state: {
          ...store.getState(),
          terminalShell: 'invalid-shell',
          swarm: {
            workerDefaultModel: 'stale/model',
            roleDefaultModels: { general: null, verifier: ' p/v ' },
          },
        },
      },
    });
    await hydration;
    await flush();
    const writes = writeKey.mock.calls.slice(before);
    expect(writes.length).toBeGreaterThan(0);
    for (const write of writes) {
      expect(write).toMatchObject([
        'enso-settings',
        {
          state: {
            swarm: {
              workerDefaultModel: null,
              roleDefaultModels: { general: null, readonly: null, verifier: 'p/v' },
            },
          },
        },
      ]);
    }
  });
});

describe('Dream model reasoning', () => {
  it('默认关，跟随默认模型时独立持久化；坏配置恢复关闭', async () => {
    const store = settingsModule.useSettingsStore;
    const off = { reasoningEnabled: false, thinkingLevel: 'medium' };
    expect(store.getState().dreamReasoning).toEqual(off);
    const pref = { reasoningEnabled: true, thinkingLevel: 'xhigh' } as const;
    store.getState().setDreamModel({ providerId: 'p', modelId: 'm' });
    store.getState().setDreamReasoning(pref);
    store.getState().setDreamModel(null);
    await flush();
    expect(writeKey).toHaveBeenLastCalledWith(
      'enso-settings',
      expect.objectContaining({
        state: expect.objectContaining({ dreamModel: null, dreamReasoning: pref }),
      })
    );
    for (const dreamReasoning of [
      { ...pref, thinkingLevel: 'huge' },
      pref,
      null,
      pref,
      undefined,
    ]) {
      const hydration = store.persist.rehydrate();
      resolveRead({ 'enso-settings': { version: SETTINGS_VERSION, state: { dreamReasoning } } });
      await hydration;
      expect(store.getState().dreamReasoning).toEqual(dreamReasoning === pref ? pref : off);
    }
  });
});

describe('settings subagent model availability', () => {
  it('协作开关保留限制与用户偏好，坏配置只回退异常字段', async () => {
    const store = settingsModule.useSettingsStore;
    expect(store.getState().collaboration).toMatchObject({
      mode: 'smart',
      maxParallel: 4,
      maxRevisions: 2,
    });
    store.getState().setCollaboration({ mode: 'deep', peerMessages: false, maxRuns: 6 });
    store.getState().setCollaboration({ mode: 'off' });
    await flush();
    expect(writeKey).toHaveBeenLastCalledWith(
      'enso-settings',
      expect.objectContaining({
        state: expect.objectContaining({
          collaboration: expect.objectContaining({ mode: 'off', maxRuns: 6, peerMessages: false }),
        }),
      })
    );
    const hydration = store.persist.rehydrate();
    resolveRead({
      'enso-settings': {
        version: SETTINGS_VERSION,
        state: {
          ...store.getState(),
          collaboration: { mode: 'off', maxParallel: 200, review: false },
        },
      },
    });
    await hydration;
    expect(store.getState().collaboration).toMatchObject({
      mode: 'off',
      maxParallel: 4,
      review: false,
      maxRuns: 0,
    });
  });
  it('单条关闭落盘后可水合恢复，再开启不丢覆盖且不修改邻居', async () => {
    const store = settingsModule.useSettingsStore;
    const entry = {
      id: 'sub-model',
      providerId: 'prov',
      modelId: 'model',
      description: '保留说明',
      reasoning: 'off' as const,
      thinkingLevel: 'high' as const,
    };
    const neighbor = { ...entry, id: 'neighbor', enabled: true };
    store.setState({ subagentModels: [entry, neighbor], subagentModelsEnabled: true });
    store.getState().updateSubagentModel(entry.id, { enabled: false });
    await flush();
    const disabled = [{ ...entry, enabled: false }, neighbor];
    expect(writeKey).toHaveBeenLastCalledWith(
      'enso-settings',
      expect.objectContaining({ state: expect.objectContaining({ subagentModels: disabled }) })
    );
    const saved = JSON.parse(JSON.stringify(store.getState()));
    store.setState({ subagentModels: [] });
    const hydration = store.persist.rehydrate();
    resolveRead({ 'enso-settings': { version: SETTINGS_VERSION, state: saved } });
    await hydration;
    expect(store.getState().subagentModels).toEqual(disabled);
    store.getState().updateSubagentModel(entry.id, { enabled: true });
    expect(store.getState().subagentModels).toEqual([{ ...entry, enabled: true }, neighbor]);
    expect(store.getState().subagentModelsEnabled).toBe(true);
    expect(store.getState().providers).toEqual(providers);
  });
});
