import type { ModelPricing, PricingTable } from './pricing';

/** 用量统计跨进程传输类型。数据源为本应用的 pi session jsonl，费用为 Main 侧按 catalog 估算。 */

export const USAGE_RANGE_DAYS = [1, 7, 30, 90] as const;
export type UsageRangeDays = (typeof USAGE_RANGE_DAYS)[number];

export const USAGE_RANGES = ['today', 'week', 'month', '24h', '7d', '30d', '90d'] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];

export function isUsageRangeDays(value: unknown): value is UsageRangeDays {
  return (USAGE_RANGE_DAYS as readonly number[]).includes(value as number);
}

export function isUsageRange(value: unknown): value is UsageRange {
  return typeof value === 'string' && (USAGE_RANGES as readonly string[]).includes(value);
}

export interface UsageFilters {
  model?: string;
  project?: string;
  effort?: string;
  source?: 'main' | 'subagent' | '';
}

export type UsageLogFilter = 'all' | 'error' | 'slow';

export interface UsageQuery {
  days?: UsageRangeDays;
  range?: UsageRange;
  filters?: UsageFilters;
  selectedDay?: string;
  logFilter?: UsageLogFilter;
  logSearch?: string;
  logSessionId?: string;
  logPage?: number;
  logPageSize?: number;
}

export interface UsageRecord {
  /** jsonl 行 id；fork 复制同一行时全局只计一次 */
  id: string;
  /** assistant 消息时间戳（ms） */
  ts: number;
  model: string;
  provider: string;
  /** cwd basename；缺失为 '' */
  project: string;
  sessionId: string;
  /** 未命中输入 */
  input: number;
  /** 含 reasoning */
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  /** 推理强度（thinkingLevel） */
  thinkingLevel?: string;
  /** 请求耗时（ms） */
  durationMs?: number;
  /** 首 token 延迟（ms） */
  ttftMs?: number;
  /** stopReason（stop / toolUse / error / length / aborted） */
  stopReason?: string;
  /** 脱敏后的错误摘要 */
  errorMessage?: string;
  /** 是否来源于 coworker / 子智能体会话 */
  isSubagent?: boolean;
  /** 会话标题（用户侧或首条有效消息） */
  sessionTitle?: string;
}

export interface UsageTotals {
  /** 有定价模型的费用之和；一条也定价不到时为 null */
  cost: number | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** input + output + cacheRead + cacheWrite */
  tokens: number;
  sessions: number;
  /** assistant 消息数 */
  messages: number;
  activeMs: number;
}

export interface UsageKpis {
  reasoning: number;
  cacheHitRate: number;
  avgTps: number;
  avgDurationSec: number;
  errorCount: number;
  slowCount: number;
  prevReasoning: number;
  prevCacheHitRate: number;
  prevAvgTps: number;
}

export interface UsageDailyPoint {
  /** YYYY-MM-DD，本地时区 */
  day: string;
  input: number;
  output: number;
  /** cacheRead + cacheWrite */
  cache: number;
  cost: number | null;
  calls?: number;
  cacheHitRate?: number;
  avgTps?: number;
}

export interface UsageHourlyPoint {
  /** YYYY-MM-DDTHH */
  key: string;
  /** HH:00 */
  label: string;
  input: number;
  output: number;
  cache: number;
  tokens: number;
  cost: number | null;
  calls: number;
  cacheHitRate: number;
  avgTps: number;
}

export interface UsageCalendarDay {
  date: string;
  tokens: number;
  calls: number;
}

export interface UsageCalendar {
  days: UsageCalendarDay[];
  activeDays: number;
  currentStreak: number;
}

export interface UsageDistributionItem {
  key: string;
  label: string;
  tokens: number;
  calls: number;
  cost: number | null;
  shareTokens: number;
  shareCalls: number;
}

export interface UsageDistributions {
  model: UsageDistributionItem[];
  project: UsageDistributionItem[];
  effort: UsageDistributionItem[];
  tokenType: UsageDistributionItem[];
  source: UsageDistributionItem[];
}

export interface UsageFilterOptions {
  models: string[];
  projects: string[];
  efforts: string[];
  hasSubagent: boolean;
}

export interface UsageLogItem {
  id: string;
  ts: number;
  day: string;
  model: string;
  provider: string;
  project: string;
  sessionId: string;
  sessionTitle: string;
  effort: string;
  isSubagent: boolean;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  cacheHitRate: number;
  cost: number | null;
  durationSec: number;
  tps: number;
  stopReason?: string;
  errorMessage?: string;
}

export interface UsageLogsResult {
  items: UsageLogItem[];
  totalMatched: number;
  totalAll: number;
  errorCount: number;
  slowCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface UsageModelRow {
  model: string;
  cost: number | null;
  tokens: number;
  messages: number;
  /** tokens 占比 0..1 */
  share: number;
  /** 有效单价 $/M；无价为 null */
  pricing: ModelPricing | null;
}

export interface UsageProjectRow {
  project: string;
  cost: number | null;
  tokens: number;
  sessions: number;
}

export interface UsageSummary {
  days: UsageRangeDays;
  range: UsageRange;
  isHourly: boolean;
  generatedAtMs: number;
  /** [rangeStart, rangeEnd)，ms */
  rangeStart: number;
  rangeEnd: number;
  totals: UsageTotals;
  /** 紧邻的上一个等长周期 */
  previous: UsageTotals;
  kpis: UsageKpis;
  /** 恰好 days 个点，升序，无数据日补零 */
  daily: UsageDailyPoint[];
  /** 小时级趋势（today / 24h 时有 24 个桶） */
  hourly: UsageHourlyPoint[];
  /** 7×24，[weekday(0=周日)][hour]，值为 tokens */
  heatmap: number[][];
  /** 7×24，[weekday(0=周日)][hour]，值为 calls */
  heatmapCalls: number[][];
  calendar: UsageCalendar;
  filterOptions: UsageFilterOptions;
  distributions: UsageDistributions;
  logs: UsageLogsResult;
  byModel: UsageModelRow[];
  byProject: UsageProjectRow[];
  /** 周期内有 token 消耗但无定价的模型 id */
  unpricedModels: string[];
  /** 本次估算用的有效单价表（catalog + 覆盖） */
  pricing: PricingTable;
}

export type UsageSummaryResult = { ok: true; summary: UsageSummary } | { ok: false; error: string };
