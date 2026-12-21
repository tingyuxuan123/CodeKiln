import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { BUDGET_METHOD, type BudgetReport } from './budgetCalibration';

export const PARTITIONS = [
  'policy',
  'tools',
  'memory',
  'history',
  'conversation',
  'results',
  'runtime',
] as const;
export type PartitionName = (typeof PARTITIONS)[number];

/** Only measured aggregates may cross the journal/renderer boundary. */
export interface RequestManifest {
  revision: string;
  budget: BudgetReport;
  restricted: boolean;
  partitions: Array<{ name: PartitionName; tokens: number }>;
  largest: Array<{ ref: string; tokens: number }>;
  actualInput?: number;
  cachedRead?: number;
  cacheWrite?: number;
}

export interface RequestRecord {
  version: 1;
  lastSent: RequestManifest;
  nextPreview?: RequestManifest;
}

const closed = { additionalProperties: false };
const count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const manifest = Type.Object(
  {
    revision: Type.String({ pattern: '^[A-Za-z0-9_-]{1,128}$' }),
    restricted: Type.Boolean(),
    partitions: Type.Array(
      Type.Object({ name: Type.String({ enum: [...PARTITIONS] }), tokens: count }, closed),
      { maxItems: PARTITIONS.length }
    ),
    largest: Type.Array(
      Type.Object({ ref: Type.String({ pattern: '^[mb][0-9]{5,16}$' }), tokens: count }, closed),
      { maxItems: 5 }
    ),
    budget: Type.Object(
      {
        method: Type.Literal(BUDGET_METHOD),
        localEstimate: count,
        calibrated: Type.Boolean(),
        calibrationStatus: Type.String({ enum: ['pending', 'fixed', 'disabled', 'calibrated'] }),
        calibrationNote: Type.String({
          maxLength: 128,
          pattern:
            '^(previous actual/local ratio|protocol default estimate at [0-9.]+% of local; (no valid usage sample yet|usage calibration disabled)|no valid paired usage sample; local estimate only|usage calibration disabled; local estimate only)$',
        }),
        estimate: count,
        capacity: Type.Integer({ minimum: 1 }),
        safetyMargin: count,
        toolReserve: count,
        occupancy: Type.Number({ minimum: 0 }),
        zone: Type.String({ enum: ['normal', 'warning', 'high'] }),
        remaining: Type.Integer(),
        allowed: Type.Boolean(),
      },
      closed
    ),
    actualInput: Type.Optional(count),
    cachedRead: Type.Optional(count),
    cacheWrite: Type.Optional(count),
  },
  closed
);

const schema = Type.Object(
  { version: Type.Literal(1), lastSent: manifest, nextPreview: Type.Optional(manifest) },
  closed
);

export function isRequestRecord(value: unknown): value is RequestRecord {
  if (!Value.Check(schema, value)) return false;
  const next = value.nextPreview;
  if (
    next &&
    (next.actualInput !== undefined ||
      next.cachedRead !== undefined ||
      next.cacheWrite !== undefined)
  )
    return false;
  return [value.lastSent, next].every(
    (item) =>
      !item ||
      ((item.actualInput !== undefined ||
        (item.cachedRead === undefined && item.cacheWrite === undefined)) &&
        (item.cachedRead ?? 0) + (item.cacheWrite ?? 0) <= (item.actualInput ?? 0) &&
        item.partitions.reduce((sum, p) => sum + p.tokens, 0) === item.budget.localEstimate &&
        new Set(item.partitions.map((p) => p.name)).size === item.partitions.length &&
        item.budget.remaining ===
          item.budget.capacity -
            item.budget.estimate -
            item.budget.safetyMargin -
            item.budget.toolReserve &&
        item.budget.occupancy ===
          (item.budget.estimate + item.budget.safetyMargin) / item.budget.capacity &&
        item.budget.allowed === item.budget.remaining >= 0)
  );
}
