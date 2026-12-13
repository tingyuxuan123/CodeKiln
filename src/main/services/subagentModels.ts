import { type ModelStrength, normalizeStrengths } from '@shared/collaboration';
import { isClassifierOnlyProvider } from '@shared/providerCatalog';
import type {
  ModelProvider,
  ModelReasoningOverride,
  ModelThinkingLevelOverride,
  SubagentModelEntry,
} from '@shared/types';
import {
  hasProviderCredentials,
  MODEL_REASONING_OVERRIDES,
  MODEL_THINKING_LEVEL_OVERRIDES,
} from '@shared/types';

export interface SubagentModelRef {
  /** 给 LLM 看的唯一键：`{provider.name}/{modelId}`,冲突时追加 `#n` */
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

/**
 * 把设置页「允许子代理指定模型」列表解析成命名引用。
 * 过滤规则:条目需 `enabled !== false`;provider 需存在、启用且有凭证(API key 或订阅账号);
 * 模型行需存在且 `enabled !== false`;同一 provider+model 的重复条目去重。
 * 凭证解析仍走 resolveModelSelection,这里只做纯过滤与命名,便于单测。
 */
export function pickSubagentModelRefs(
  entries: readonly SubagentModelEntry[],
  providers: readonly ModelProvider[]
): SubagentModelRef[] {
  const refs: SubagentModelRef[] = [];
  const named = new Map<string, number>();
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry.providerId !== 'string' || typeof entry.modelId !== 'string') {
      continue;
    }
    if (entry.enabled === false) continue;
    const key = `${entry.providerId}\u0000${entry.modelId}`;
    if (seen.has(key)) continue;
    const provider = providers.find((candidate) => candidate.id === entry.providerId);
    if (!provider || provider.enabled === false || !hasProviderCredentials(provider)) continue;
    if (isClassifierOnlyProvider(provider)) continue;
    if (!Array.isArray(provider.models)) continue;
    const model = provider.models.find((candidate) => candidate?.id === entry.modelId);
    if (!model || model.enabled === false) continue;
    seen.add(key);
    const base = `${provider.name}/${model.id}`;
    const count = (named.get(base) ?? 0) + 1;
    named.set(base, count);
    const description = typeof entry.description === 'string' ? entry.description.trim() : '';
    const strengths = normalizeStrengths(entry.strengths);
    const reasoning = MODEL_REASONING_OVERRIDES.includes(entry.reasoning as ModelReasoningOverride)
      ? entry.reasoning
      : undefined;
    const thinkingLevel = MODEL_THINKING_LEVEL_OVERRIDES.includes(
      entry.thinkingLevel as ModelThinkingLevelOverride
    )
      ? entry.thinkingLevel
      : undefined;
    refs.push({
      name: count === 1 ? base : `${base}#${count}`,
      providerId: provider.id,
      modelId: model.id,
      ...(description ? { description } : {}),
      ...(strengths.length ? { strengths } : {}),
      ...(reasoning ? { reasoning } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
    });
  }
  return refs;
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
