import type { DefaultModelRef } from '@shared/defaultModel';
import { isSameModelRef } from '@shared/modelFavorites';
import { type SessionModelReasoning, THINKING_LEVELS } from '@shared/types/agent';

export const DEFAULT_DREAM_REASONING: SessionModelReasoning = {
  reasoningEnabled: false,
  thinkingLevel: 'medium',
};

/** Only explicit user choices belong here. A capability clamp is session state, not a preference. */
export type ModelReasoningPreference = DefaultModelRef & Partial<SessionModelReasoning>;

export function modelReasoningPreference(
  preferences: readonly ModelReasoningPreference[],
  ref: DefaultModelRef
): ModelReasoningPreference | undefined {
  return preferences.find((entry) => isSameModelRef(entry, ref));
}

export function normalizeModelReasoningPreferences(value: unknown): ModelReasoningPreference[] {
  if (!Array.isArray(value)) return [];
  const preferences = new Map<string, ModelReasoningPreference>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const { providerId, modelId, reasoningEnabled, thinkingLevel } = item as Record<
      string,
      unknown
    >;
    if (typeof providerId !== 'string' || !providerId || typeof modelId !== 'string' || !modelId)
      continue;
    const enabled = typeof reasoningEnabled === 'boolean' ? reasoningEnabled : undefined;
    const level = THINKING_LEVELS.find((candidate) => candidate === thinkingLevel);
    if (enabled === undefined && level === undefined) continue;
    preferences.set(JSON.stringify([providerId, modelId]), {
      providerId,
      modelId,
      ...(enabled === undefined ? {} : { reasoningEnabled: enabled }),
      ...(level === undefined ? {} : { thinkingLevel: level }),
    });
  }
  return [...preferences.values()];
}
