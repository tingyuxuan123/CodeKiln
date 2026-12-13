import { type ModelStrength, normalizeStrengths } from '@shared/collaboration';
import {
  type ModelCredentialContext,
  type ModelUsability,
  modelUsability,
} from '@shared/defaultModel';
import { isClassifierOnlyProvider } from '@shared/providerCatalog';
import type {
  ModelProvider,
  ModelReasoningOverride,
  ModelThinkingLevelOverride,
  SubagentModelEntry,
} from '@shared/types';
import type { SubagentModelOption } from '@shared/types/agent';
import {
  hasProviderCredentials,
  MODEL_REASONING_OVERRIDES,
  MODEL_THINKING_LEVEL_OVERRIDES,
} from '@shared/types/llm';

export interface SubagentModelRef {
  /** 给 LLM 看的唯一键：同模型多预设加档位，显示名冲突时追加 `#n`。 */
  name: string;
  providerId: string;
  modelId: string;
  /** 用户写的选型依据(空串不透传) */
  description?: string;
  strengths?: ModelStrength[];
  /** 条目级推理覆盖(缺省 = 跟随父会话;非法值不透传) */
  reasoning?: ModelReasoningOverride;
  thinkingLevel?: ModelThinkingLevelOverride;
}

export type SubagentModelPreset = SubagentModelRef & { presetId: string };

export type SubagentModelUnavailableReason = Exclude<
  ModelUsability,
  'usable' | 'missing-selection' | 'oauth-credentials-unloaded'
>;

export type SubagentModelEntryStatus =
  | { kind: 'active'; ref: SubagentModelRef; missingGuidance: boolean }
  | { kind: 'disabled' }
  | { kind: 'duplicate'; duplicateOfEntryId: string }
  | { kind: 'unavailable'; reason: SubagentModelUnavailableReason };

export interface SubagentModelsInspection {
  refs: SubagentModelRef[];
  byEntryId: Record<string, SubagentModelEntryStatus>;
  summary: {
    total: number;
    active: number;
    distinctModels: number;
    disabled: number;
    duplicate: number;
    unavailable: number;
    missingGuidance: number;
  };
}

function staticUnavailableReason(
  entry: SubagentModelEntry,
  provider: ModelProvider
): SubagentModelUnavailableReason | undefined {
  if (provider.enabled === false) return 'provider-disabled';
  if (isClassifierOnlyProvider(provider)) return 'classifier-only';
  if (!Array.isArray(provider.models)) return 'model-missing';
  if (typeof entry.modelId !== 'string') return 'model-missing';
  const model = provider.models.find((candidate) => candidate?.id === entry.modelId);
  if (!model) return 'model-missing';
  if (model.enabled === false) return 'model-disabled';
  if (!hasProviderCredentials(provider)) return 'api-key-missing';
}

// 该标签同时用作预设身份和可读后缀。关闭时保留记忆的深度，但不参与去重。
function effectivePreset(reasoning?: ModelReasoningOverride, level?: ModelThinkingLevelOverride) {
  if (reasoning === 'off') return 'off';
  if (reasoning === 'on') return level ?? 'on';
  return level ? `follow-${level}` : 'follow';
}

/** 与 Main 一样基于静态配置命名，动态凭证只影响生效状态，不重排同名服务序号。 */
export function inspectSubagentModels(
  entries: readonly SubagentModelEntry[],
  providers: readonly ModelProvider[],
  credentials?: ModelCredentialContext
): SubagentModelsInspection {
  const byEntryId: SubagentModelsInspection['byEntryId'] = Object.create(null);
  const summary = {
    total: entries.length,
    active: 0,
    distinctModels: 0,
    disabled: 0,
    duplicate: 0,
    unavailable: 0,
    missingGuidance: 0,
  };
  const presets = new Map<string, Map<string, string>>();
  const baseNames = new Set<string>();
  const candidates: { id: string; ref: SubagentModelRef; preset: string; modelKey: string }[] = [];
  for (const entry of entries) {
    if (!entry) continue;
    if (entry.enabled === false) {
      byEntryId[entry.id] = { kind: 'disabled' };
      summary.disabled++;
      continue;
    }
    const provider = providers.find((candidate) => candidate.id === entry.providerId);
    const reason = provider && staticUnavailableReason(entry, provider);
    if (!provider || reason) {
      byEntryId[entry.id] = { kind: 'unavailable', reason: reason ?? 'provider-missing' };
      summary.unavailable++;
      continue;
    }
    if (credentials) {
      const result = modelUsability(entry, providers, credentials);
      if (result !== 'usable') {
        byEntryId[entry.id] = {
          kind: 'unavailable',
          reason:
            result === 'oauth-credentials-unloaded'
              ? 'oauth-credentials-loading'
              : result === 'missing-selection'
                ? 'model-missing'
                : result,
        };
        summary.unavailable++;
      }
    }
    const reasoning = MODEL_REASONING_OVERRIDES.find((value) => value === entry.reasoning);
    const thinkingLevel = MODEL_THINKING_LEVEL_OVERRIDES.find(
      (value) => value === entry.thinkingLevel
    );
    const preset = effectivePreset(reasoning, thinkingLevel);
    const modelKey = JSON.stringify([provider.id, entry.modelId]);
    const owners = presets.get(modelKey) ?? new Map<string, string>();
    const owner = owners.get(preset);
    if (owners.has(preset)) {
      if (byEntryId[entry.id]?.kind !== 'unavailable' && owner !== undefined) {
        byEntryId[entry.id] = { kind: 'duplicate', duplicateOfEntryId: owner };
        summary.duplicate++;
      }
      continue;
    }
    owners.set(preset, entry.id);
    presets.set(modelKey, owners);
    const description = typeof entry.description === 'string' ? entry.description.trim() : '';
    const strengths = normalizeStrengths(entry.strengths);
    const ref = {
      name: `${provider.name}/${entry.modelId}`,
      providerId: provider.id,
      modelId: entry.modelId,
      ...(description ? { description } : {}),
      ...(strengths.length ? { strengths } : {}),
      ...(reasoning ? { reasoning } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
    };
    baseNames.add(ref.name);
    candidates.push({ id: entry.id, ref, preset, modelKey });
  }
  const used = new Set<string>();
  const refs: SubagentModelRef[] = [];
  const activeModels = new Set<string>();
  for (const { id, ref, preset, modelKey } of candidates) {
    const multi = (presets.get(modelKey)?.size ?? 0) > 1;
    const base = ref.name;
    const preferred =
      multi && (preset !== 'follow' || used.has(base)) ? `${base} (${preset})` : base;
    let name = preferred;
    let number = 1;
    while (used.has(name) || (name !== base && baseNames.has(name)))
      name = `${preferred}#${++number}`;
    used.add(name);
    if (byEntryId[id]?.kind === 'unavailable') continue;
    ref.name = name;
    const missingGuidance = !ref.description && !ref.strengths?.length;
    if (missingGuidance) summary.missingGuidance++;
    byEntryId[id] = { kind: 'active', ref, missingGuidance };
    refs.push(ref);
    activeModels.add(modelKey);
  }
  summary.active = refs.length;
  summary.distinctModels = activeModels.size;
  return { refs, byEntryId, summary };
}

export function pickSubagentModelRefs(
  entries: readonly SubagentModelEntry[],
  providers: readonly ModelProvider[]
): SubagentModelRef[] {
  return inspectSubagentModels(entries, providers).refs;
}

/** 外部派发按设置行选预设，不能用 provider+model 合并用途或思考档不同的行。 */
export function pickSubagentModelPresets(
  entries: readonly SubagentModelEntry[],
  providers: readonly ModelProvider[]
): SubagentModelPreset[] {
  const presets: SubagentModelPreset[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const presetId = entry?.id;
    if (
      typeof presetId !== 'string' ||
      !presetId ||
      presetId.length > 200 ||
      /[\s\p{Cc}]/u.test(presetId) ||
      seen.has(presetId)
    )
      continue;
    const [ref] = pickSubagentModelRefs([entry], providers);
    if (ref) {
      seen.add(presetId);
      presets.push({ presetId, ...ref });
    }
  }
  return presets;
}

/** 设置预览与工具的 model 参数说明共用，未填选型依据的条目仅出现在枚举中。 */
export function formatSubagentModelGuide(
  models: readonly Pick<SubagentModelOption, 'name' | 'description' | 'strengths'>[]
): string {
  return models
    .map((model) => ({
      name: model.name,
      description: [
        model.strengths?.length ? `[${model.strengths.join(', ')}]` : '',
        model.description?.trim(),
      ]
        .filter(Boolean)
        .join(' '),
    }))
    .filter((model) => model.description)
    .map((model) => `${model.name}: ${model.description}`)
    .join('; ');
}
