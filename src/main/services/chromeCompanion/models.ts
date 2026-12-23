import {
  type CompanionModelOption,
  type CompanionModelRef,
  isNonEmptyString,
  isRecord,
} from '@shared/chromeCompanion/protocol';
import {
  directorySectionForAccount,
  type ModelDirectorySnapshot,
  materializeOAuthModels,
} from '@shared/modelDirectory';
import type { ModelEntry } from '@shared/types/llm';
import { parseVirtualModels, VIRTUAL_PROVIDER_ID } from '@shared/virtualModels';

function parseDefaultModel(raw: unknown): CompanionModelRef | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.providerId !== 'string' || !raw.providerId.trim()) return undefined;
  if (typeof raw.modelId !== 'string' || !raw.modelId.trim()) return undefined;
  return { providerId: raw.providerId, modelId: raw.modelId };
}

/**
 * 从 settings 抽取给 Chrome 伴生扩展展示的脱敏模型清单。
 * 绝不返回 apiKey / baseUrl / OAuth 凭证；仅暴露已通过可用性检查的展示元信息。
 */
export function collectCompanionModels(
  settingsState: Record<string, unknown> | undefined,
  directorySnapshot: ModelDirectorySnapshot,
  isUsable: (providerId: string, modelId: string) => boolean
): { defaultModel?: CompanionModelRef; models: CompanionModelOption[] } {
  const models: CompanionModelOption[] = [];

  for (const vm of parseVirtualModels(settingsState?.virtualModels)) {
    if (!vm.enabled) continue;
    if (!isUsable(VIRTUAL_PROVIDER_ID, vm.id)) continue;
    models.push({
      providerId: VIRTUAL_PROVIDER_ID,
      providerName: 'Virtual',
      modelId: vm.id,
      modelName: vm.name || vm.id,
      virtual: true,
    });
  }

  for (const provider of Array.isArray(settingsState?.providers) ? settingsState.providers : []) {
    if (!isRecord(provider) || !isNonEmptyString(provider.id, 256) || provider.enabled === false)
      continue;
    const providerName = isNonEmptyString(provider.name, 256) ? provider.name : provider.id;
    const directory =
      typeof provider.oauthAccountKey === 'string'
        ? directorySectionForAccount(directorySnapshot, provider.oauthAccountKey)
        : undefined;
    const entries: ModelEntry[] = [];
    for (const model of Array.isArray(provider.models) ? provider.models : []) {
      if (isRecord(model) && isNonEmptyString(model.id, 256))
        entries.push({
          id: model.id,
          label: isNonEmptyString(model.label, 256) ? model.label : undefined,
          enabled: model.enabled !== false,
        });
    }
    for (const model of materializeOAuthModels(directory?.models, entries)) {
      if (model.enabled === false || !isNonEmptyString(model.id, 256)) continue;
      if (!isUsable(provider.id, model.id)) continue;
      models.push({
        providerId: provider.id,
        providerName,
        modelId: model.id,
        modelName: isNonEmptyString(model.label, 256) ? model.label : model.id,
      });
    }
  }

  const preferred = parseDefaultModel(settingsState?.defaultModel);
  const defaultModel =
    preferred &&
    models.some((m) => m.providerId === preferred.providerId && m.modelId === preferred.modelId)
      ? preferred
      : models[0]
        ? { providerId: models[0].providerId, modelId: models[0].modelId }
        : undefined;

  return { ...(defaultModel ? { defaultModel } : {}), models };
}
