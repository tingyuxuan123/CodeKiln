/** User-declared routing preferences, not model benchmarks or tool permissions. */
export const MODEL_STRENGTHS = [
  'research',
  'long-context',
  'reasoning',
  'implementation',
  'design',
  'testing',
  'review',
  'fast',
  'economy',
] as const;
export type ModelStrength = (typeof MODEL_STRENGTHS)[number];

export const strengthLabels: Record<ModelStrength, string> = {
  research: 'Research',
  'long-context': 'Long context',
  reasoning: 'Reasoning',
  implementation: 'Implementation',
  design: 'Design',
  testing: 'Test design',
  review: 'Review',
  fast: 'Fast',
  economy: 'Low cost',
};

export function isModelStrength(value: unknown): value is ModelStrength {
  return MODEL_STRENGTHS.some((key) => key === value);
}

export function normalizeStrengths(value: unknown): ModelStrength[] {
  return Array.isArray(value) ? [...new Set(value.filter(isModelStrength))] : [];
}

export function validStrengths(value: unknown): value is ModelStrength[] {
  return (
    Array.isArray(value) &&
    value.length <= MODEL_STRENGTHS.length &&
    normalizeStrengths(value).length === value.length
  );
}

export const COLLABORATION_MODES = ['off', 'smart', 'deep'] as const;
export interface CollaborationPolicy {
  mode: (typeof COLLABORATION_MODES)[number];
  preferDifferent: boolean;
  review: boolean;
  reuse: boolean;
  peerMessages: boolean;
  maxParallel: number;
  maxRevisions: number;
  /** 0 means no per-delivery Run limit. This is not a monetary estimate. */
  maxRuns: number;
}

export const DEFAULT_COLLABORATION: CollaborationPolicy = {
  mode: 'smart',
  preferDifferent: true,
  review: true,
  reuse: true,
  peerMessages: true,
  maxParallel: 4,
  maxRevisions: 2,
  maxRuns: 0,
};

export const COLLABORATION_LIMITS = {
  maxParallel: [1, 20],
  maxRevisions: [0, 5],
  maxRuns: [0, 50],
} as const;

export function normalizeCollaboration(input: unknown): CollaborationPolicy {
  const policy = { ...DEFAULT_COLLABORATION };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return policy;
  for (const [key, value] of Object.entries(input)) {
    if (key === 'mode' && (value === 'off' || value === 'smart' || value === 'deep'))
      policy.mode = value;
    if (
      (key === 'preferDifferent' ||
        key === 'review' ||
        key === 'reuse' ||
        key === 'peerMessages') &&
      typeof value === 'boolean'
    )
      policy[key] = value;
    if (
      (key === 'maxParallel' || key === 'maxRevisions' || key === 'maxRuns') &&
      typeof value === 'number' &&
      Number.isInteger(value)
    ) {
      const [min, max] = COLLABORATION_LIMITS[key];
      if (min <= value && value <= max) policy[key] = value;
    }
  }
  return policy;
}

/** Worker accepts only complete normalized snapshots; old parents can omit this field. */
export function validCollaboration(input: unknown): input is CollaborationPolicy {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const normalized = normalizeCollaboration(input);
  return (
    Object.keys(input).length === Object.keys(normalized).length &&
    Object.entries(normalized).every(
      ([key, value]) => Object.hasOwn(input, key) && Reflect.get(input, key) === value
    )
  );
}
