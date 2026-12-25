import type { ContextUsage } from '@shared/types';
import type { ContextOccupancy, SessionUsageTotals } from '@shared/types/agent';
import type { TFunction } from '@/i18n';
import { formatTokens } from '@/stores/sessions/stats';
import { contextSegmentUsed } from './contextSegment';

/** `compact` 用于底栏，`full` 用于悬停提示。
 *  `percent`：仅 `context` 段在窗口已知时设置，驱动图形环；`critical`：该段是否需要警示色。 */
export interface SegmentValue {
  compact: string;
  full: string;
  percent?: number;
  critical?: boolean;
}

/** 状态栏对「资源即将耗尽」统一用的警戒阈值：占用/额度达到或超过此百分比即判定紧张，标红提示 */
export const CRITICAL_PERCENT = 90;

interface UsageSegmentValues {
  tokens?: { input: string; output: string; full: string };
  cache?: SegmentValue;
  context?: SegmentValue;
}

/** 会话用量和上下文占用 */
export interface SessionUsageStats extends SessionUsageTotals {
  contextUsed?: number;
  contextWindow?: number;
  contextPercent?: number;
  contextCritical?: boolean;
}

/** 渲染层上下文摘要：保留 ContextUsage 字段，并在自主引擎模式下透传预算引擎百分比与警戒态 */
export interface ContextSegmentUsage extends ContextUsage {
  percent?: number;
  critical?: boolean;
}

/** 有效上下文上限：自主引擎输入容量优先、占用总窗口其次、会话窗口兜底 */
export function effectiveContextLimit(
  occupancy?: Pick<ContextOccupancy, 'contextWindow' | 'autonomous'> | null,
  contextWindow?: number
): number {
  if (occupancy?.autonomous?.capacity && occupancy.autonomous.capacity > 0) {
    return occupancy.autonomous.capacity;
  }
  if (occupancy?.contextWindow && occupancy.contextWindow > 0) {
    return occupancy.contextWindow;
  }
  if (contextWindow && contextWindow > 0) {
    return contextWindow;
  }
  return 0;
}

/** 有效输入容量/占用窗口优先、会话窗口其次；都未知时只给已用量，不编造窗口 */
export function resolveContextUsage(
  occupancy?: Pick<ContextOccupancy, 'used' | 'contextWindow' | 'autonomous'> | null,
  contextWindow?: number
): ContextUsage | undefined {
  const used = contextSegmentUsed(occupancy);
  if (used === null) return undefined;
  const window = effectiveContextLimit(occupancy, contextWindow);
  return window > 0 ? { used, window } : { used };
}

/** 桌面底栏用：与预算引擎对齐分母、百分比（含误差余量）及受限警戒态 */
export function resolveContextSegmentUsage(
  occupancy?: Pick<ContextOccupancy, 'used' | 'contextWindow' | 'percent' | 'autonomous'> | null,
  contextWindow?: number
): ContextSegmentUsage | undefined {
  const base = resolveContextUsage(occupancy, contextWindow);
  if (!base) return undefined;
  if (!occupancy?.autonomous || !base.window || base.window <= 0) return base;
  const percent =
    typeof occupancy.percent === 'number' && Number.isFinite(occupancy.percent)
      ? Math.min(100, Math.max(0, Math.round(occupancy.percent)))
      : undefined;
  const critical =
    occupancy.autonomous.restricted || occupancy.autonomous.zone === 'high' ? true : undefined;
  return {
    ...base,
    ...(percent !== undefined ? { percent } : {}),
    ...(critical ? { critical } : {}),
  };
}

/** 用量与占用合成摘要；全空时不产值 */
export function toSessionUsageStats(
  totals: SessionUsageTotals | undefined,
  context?: ContextSegmentUsage
): SessionUsageStats | undefined {
  const out: SessionUsageStats = {
    inputTokens: 0,
    outputTokens: 0,
    ...totals,
  };
  if (context) {
    out.contextUsed = context.used;
    if (context.window !== undefined) out.contextWindow = context.window;
    if (context.percent !== undefined) out.contextPercent = context.percent;
    if (context.critical) out.contextCritical = true;
  }
  const empty =
    out.inputTokens === 0 &&
    out.outputTokens === 0 &&
    out.cacheHitPercent === undefined &&
    out.contextUsed === undefined;
  return empty ? undefined : out;
}

export function buildUsageSegmentValues(
  t: TFunction,
  usage: SessionUsageStats | undefined
): UsageSegmentValues {
  const values: UsageSegmentValues = {};
  if (!usage) return values;

  if (usage.contextUsed !== undefined) {
    const used = usage.contextUsed;
    const window = usage.contextWindow ?? 0;
    // 窗口未知时不编造百分比：显示已用 tokens，用 `?` 表示窗口未知，而不是拿一个假窗口凑百分比
    if (window > 0) {
      const percent =
        usage.contextPercent !== undefined
          ? Math.min(100, Math.max(0, Math.round(usage.contextPercent)))
          : Math.min(100, Math.round((used / window) * 100));
      values.context = {
        compact: `${percent}%`,
        full: `${formatTokens(window)} · ${percent}%`,
        percent,
        critical: Boolean(usage.contextCritical) || percent >= CRITICAL_PERCENT,
      };
    } else {
      values.context = {
        compact: `${formatTokens(used)}·?`,
        full: `${formatTokens(used)} · ?`,
      };
    }
  }

  if (usage.inputTokens > 0 || usage.outputTokens > 0) {
    const input = formatTokens(usage.inputTokens);
    const output = formatTokens(usage.outputTokens);
    values.tokens = {
      input,
      output,
      full: t('Input {{input}} tok · Output {{output}} tok', { input, output }),
    };
  }

  if (usage.cacheHitPercent !== undefined) {
    values.cache = {
      compact: `${usage.cacheHitPercent}%`,
      full: t('Cache hit {{percent}}%', { percent: usage.cacheHitPercent }),
    };
  }

  return values;
}
