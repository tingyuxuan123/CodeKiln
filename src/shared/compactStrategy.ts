export const COMPACT_STRATEGIES = [
  'standard',
  'smart',
  'codex-native',
  'continuous-memory',
  'autonomous-range',
] as const;

export type CompactStrategy = (typeof COMPACT_STRATEGIES)[number];

export const DEFAULT_COMPACT_STRATEGY: CompactStrategy = 'autonomous-range';
export const AUTONOMOUS_RANGE_DEFAULT_SETTINGS_VERSION = 26;

export function migrateCompactStrategyDefault(
  state: Record<string, unknown>
): Record<string, unknown> {
  return state.compactStrategy === 'standard'
    ? { ...state, compactStrategy: DEFAULT_COMPACT_STRATEGY }
    : state;
}

export function parseCompactStrategy(value: unknown): CompactStrategy | null {
  return typeof value === 'string' && (COMPACT_STRATEGIES as readonly string[]).includes(value)
    ? (value as CompactStrategy)
    : null;
}

export function resolveCompactStrategy(value: unknown, legacySmart: unknown): CompactStrategy {
  const parsed = parseCompactStrategy(value);
  if (parsed) return parsed;
  return legacySmart === true ? 'smart' : DEFAULT_COMPACT_STRATEGY;
}
