/**
 * 工作项自动重试预算（Adapted from Open-Vetta Swarm, Apache-2.0）。
 */

export interface RetryBudget {
  readonly maxAutomaticRetries: number;
  readonly automaticRetries: number;
}

export const DEFAULT_AUTOMATIC_RETRIES = 2;
export const MAX_AUTOMATIC_RETRIES_LIMIT = 10;

export type RetryTrigger = 'automatic' | 'user' | 'external-change';

export type RetryClaim =
  | { readonly kind: 'stale' }
  | { readonly kind: 'exhausted' }
  | { readonly kind: 'claimed'; readonly budget: RetryBudget | undefined };

export function isRetryLimit(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_AUTOMATIC_RETRIES_LIMIT
  );
}

export function isRetryBudget(value: unknown): value is RetryBudget {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    isRetryLimit(record.maxAutomaticRetries) &&
    typeof record.automaticRetries === 'number' &&
    Number.isSafeInteger(record.automaticRetries) &&
    record.automaticRetries >= 0
  );
}

export function retryBudget(budget: RetryBudget | undefined): RetryBudget {
  return budget ?? { maxAutomaticRetries: DEFAULT_AUTOMATIC_RETRIES, automaticRetries: 0 };
}

export function canRetryAutomatically(budget: RetryBudget | undefined): boolean {
  const current = retryBudget(budget);
  return current.automaticRetries < current.maxAutomaticRetries;
}

export function automaticRetryDelay(retries: number, providerDelay?: number): number {
  return providerDelay === undefined
    ? Math.min(1_000 * 2 ** retries, 30_000)
    : Math.max(0, Math.min(providerDelay, 60_000));
}

export function claimRetry(
  work: { readonly revision: number; readonly budget: RetryBudget | undefined },
  expectedRevision: number,
  trigger: RetryTrigger | undefined
): RetryClaim {
  if (work.revision !== expectedRevision) return { kind: 'stale' };
  if (trigger === undefined) return { kind: 'claimed', budget: work.budget };
  if (trigger === 'automatic' && !canRetryAutomatically(work.budget)) {
    return { kind: 'exhausted' };
  }
  const current = retryBudget(work.budget);
  return {
    kind: 'claimed',
    budget: {
      ...current,
      automaticRetries: trigger === 'automatic' ? current.automaticRetries + 1 : 0,
    },
  };
}
