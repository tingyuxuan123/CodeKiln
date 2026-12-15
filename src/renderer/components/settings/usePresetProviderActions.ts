import { mergeFetchedModels } from '@shared/modelEntry';
import type { PresetProviderDefinition } from '@shared/presetProviders';
import type { FetchedModel, ListModelsResult, ModelProvider } from '@shared/types';
import * as React from 'react';
import { addToast } from '@/components/ui/toast';
import { useI18n } from '@/i18n';
import { useSettingsStore } from '@/stores/settings';

/** 落盘时的条目 id。用固定值而不是随机 UUID：同一预设在本机只应有一条。 */
export const presetEntryId = (preset: PresetProviderDefinition) => `preset-${preset.id}`;

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

/**
 * 请求用的密钥。**不能**把已落盘条目里的 `apiKey` 原样传回 IPC：
 * 那通常是 Main 侧的 `enso-secret:` 引用，而 `settingsSecrets` 的绑定 scope 是
 * `[api, baseUrl]`——一旦地址变了（改端口）引用就失效，IPC 只会回 `Invalid config`。
 * 预设的密钥本来就是固定值，直接用内置的即可。
 */
export function presetApiKey(preset: PresetProviderDefinition, provider?: ModelProvider): string {
  const stored = provider?.apiKey;
  // 未启用（或用户手填过）时沿用条目自己的值；只有确实保存成引用才回落到内置密钥
  return stored && !stored.startsWith('enso-secret:') ? stored : preset.defaultApiKey;
}

/**
 * 预设服务商动作（启用 / 单条刷新 / 改端口）。
 * 启用逻辑留在未配置预设发现区，刷新与改端口随已配置条目归入「已配置提供商」。
 */
export function usePresetProviderActions() {
  const { t } = useI18n();
  const addProviders = useSettingsStore((state) => state.addProviders);
  const updateProvider = useSettingsStore((state) => state.updateProvider);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [errors, setErrors] = React.useState<Record<string, string>>({});

  const setError = React.useCallback((id: string, message: string | null) => {
    setErrors((current) => {
      if (message === null) {
        if (!(id in current)) return current;
        const next = { ...current };
        delete next[id];
        return next;
      }
      return { ...current, [id]: message };
    });
  }, []);

  /**
   * 拉一次模型。`ok` 与「有模型」必须同时成立才算成功：200 但空清单等于拿不到可用模型，
   * 落盘只会留下一个空壳。
   */
  const fetchModels = React.useCallback(
    async (
      preset: PresetProviderDefinition,
      baseUrl: string,
      apiKey: string,
      api: ModelProvider['api']
    ): Promise<{ ok: true; models: FetchedModel[] } | { ok: false }> => {
      let result: ListModelsResult;
      try {
        result = await window.electronAPI.providers.listModels({ api, apiKey, baseUrl });
      } catch (error) {
        setError(preset.id, t('Could not reach the local service. Start it, then try again.'));
        console.error('[preset-providers] 拉取模型异常：', error);
        return { ok: false };
      }
      if (!result.ok || result.models.length === 0) {
        // 地址/密钥类失败统一按「服务没起来」提示：本机代理类服务只有这一种现实原因，
        // 原文进控制台供排查，不把 HTTP 细节甩给用户。
        setError(preset.id, t('Could not reach the local service. Start it, then try again.'));
        if (!result.ok) console.error('[preset-providers] 拉取模型失败：', result.error);
        return { ok: false };
      }
      setError(preset.id, null);
      return { ok: true, models: result.models };
    },
    [setError, t]
  );

  /** 启用：拉通才落盘。已存在同端点同 key 的手动条目时复用它，不新增第二条。 */
  const enable = React.useCallback(
    async (preset: PresetProviderDefinition) => {
      if (busyId) return;
      setBusyId(preset.id);
      try {
        const fetched = await fetchModels(preset, preset.baseUrl, preset.defaultApiKey, preset.api);
        if (!fetched.ok) return;

        // 去重：vendorOf 会把带 catalogId 的条目分到 magpie 桶，而手动加的 127.0.0.1 条目
        // 落在 local 桶，`applyIncomingProviders` 不会合并——不先查一次就会并存两条同端点条目。
        const existing = useSettingsStore.getState().providers.find(
          (provider) =>
            normalizeBaseUrl(provider.baseUrl) === normalizeBaseUrl(preset.baseUrl) &&
            // 手动加的条目存明文，已落盘的预设条目存引用；两者都算「同一个端点」
            presetApiKey(preset, provider) === preset.defaultApiKey
        );
        if (existing) {
          updateProvider(existing.id, {
            catalogId: preset.id,
            enabled: true,
            models: mergeFetchedModels(existing.models, fetched.models),
          });
          return;
        }

        addProviders([
          {
            id: presetEntryId(preset),
            name: preset.name,
            api: preset.api,
            apiKey: preset.defaultApiKey,
            baseUrl: preset.baseUrl,
            enabled: true,
            catalogId: preset.id,
            models: mergeFetchedModels([], fetched.models),
          },
        ]);
      } finally {
        setBusyId(null);
      }
    },
    [addProviders, busyId, fetchModels, updateProvider]
  );

  /** 手动刷新：唯一与上游对齐的入口。上游缺席的模型会被丢弃。 */
  const refresh = React.useCallback(
    async (preset: PresetProviderDefinition, provider: ModelProvider) => {
      if (busyId) return;
      setBusyId(preset.id);
      try {
        const fetched = await fetchModels(
          preset,
          provider.baseUrl,
          presetApiKey(preset, provider),
          provider.api
        );
        if (!fetched.ok) return;
        updateProvider(provider.id, {
          models: mergeFetchedModels(provider.models, fetched.models),
        });
      } finally {
        setBusyId(null);
      }
    },
    [busyId, fetchModels, updateProvider]
  );

  /** 改端口：先用新地址拉通再落盘，拉不通就保留原地址。 */
  const changePort = React.useCallback(
    async (
      preset: PresetProviderDefinition,
      provider: ModelProvider,
      nextBaseUrl: string
    ): Promise<boolean> => {
      if (busyId) return false;
      setBusyId(preset.id);
      try {
        const fetched = await fetchModels(
          preset,
          nextBaseUrl,
          presetApiKey(preset, provider),
          provider.api
        );
        if (!fetched.ok) {
          addToast({
            type: 'error',
            title: t('Could not reach the local service. Start it, then try again.'),
          });
          return false;
        }
        updateProvider(provider.id, {
          baseUrl: nextBaseUrl,
          // 必须连 apiKey 一起写回明文：Main 的 settingsSecrets 用 `[api, baseUrl]` 当绑定 scope，
          // 只改地址会让旧的 `enso-secret:` 引用找不到归属而判定 stale，整次写入被拒
          // （现象是端口弹窗显示成功、磁盘上仍是旧地址）。预设密钥是固定值，写明文即正确。
          apiKey: preset.defaultApiKey,
          models: mergeFetchedModels(provider.models, fetched.models),
        });
        return true;
      } finally {
        setBusyId(null);
      }
    },
    [busyId, fetchModels, t, updateProvider]
  );

  return { busyId, errors, enable, refresh, changePort };
}
