import { costOf, type PricingTable, resolvePricing } from './pricing';
import type {
  UsageCalendarDay,
  UsageDailyPoint,
  UsageDistributionItem,
  UsageFilters,
  UsageHourlyPoint,
  UsageLogFilter,
  UsageLogItem,
  UsageModelRow,
  UsageProjectRow,
  UsageRange,
  UsageRangeDays,
  UsageRecord,
  UsageSummary,
  UsageTotals,
} from './types';

export interface AggregateOptions {
  days?: UsageRangeDays;
  range?: UsageRange;
  /** ms */
  now: number;
  filters?: UsageFilters;
  selectedDay?: string;
  logFilter?: UsageLogFilter;
  logSearch?: string;
  logSessionId?: string;
  logPage?: number;
  logPageSize?: number;
}

/** 一轮的活跃区间 [start, end]，由 parser 算好并截断；聚合时按周期裁剪 */
export interface ActivitySpan {
  start: number;
  end: number;
}

export interface SessionActivity {
  sessionId: string;
  spans: ActivitySpan[];
}

const CALENDAR_DAYS = 182;
const SLOW_REQ_MS = 15_000;
const MAX_PLAUSIBLE_TPS = 2000;

function emptyTotals(): UsageTotals {
  return {
    cost: null,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    tokens: 0,
    sessions: 0,
    messages: 0,
    activeMs: 0,
  };
}

function tokensOf(r: UsageRecord): number {
  return r.input + r.output + r.cacheRead + r.cacheWrite;
}

function addCost(current: number | null, cost: number | null): number | null {
  if (cost === null) return current;
  return (current ?? 0) + cost;
}

function percent(part: number, whole: number): number {
  return whole > 0 ? (part / whole) * 100 : 0;
}

function normalizeEffort(raw?: string): string {
  const value = String(raw || '')
    .trim()
    .toLowerCase();
  if (!value) return 'standard';
  if (value === 'extra high') return 'xhigh';
  return value;
}

/** 本地日历零点再偏移 N 天：跨 DST 也落在真正的 00:00，不用 ms×86400000 硬算 */
export function startOfLocalDay(ts: number, offsetDays = 0): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  return d.getTime();
}

export function localDayKey(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dayKeysBetween(startMs: number, endMs: number): string[] {
  const keys: string[] = [];
  let cursor = startOfLocalDay(startMs, 0);
  const limit = 400;
  while (cursor < endMs && keys.length < limit) {
    keys.push(localDayKey(cursor));
    cursor = startOfLocalDay(cursor, 1);
  }
  return keys.length > 0 ? keys : [localDayKey(startMs)];
}

function rangeDaysFallback(range: UsageRange): UsageRangeDays {
  switch (range) {
    case 'today':
    case '24h':
      return 1;
    case 'week':
    case '7d':
      return 7;
    case 'month':
    case '30d':
      return 30;
    case '90d':
      return 90;
  }
}

interface ResolvedWindow {
  days: UsageRangeDays;
  range: UsageRange;
  isHourly: boolean;
  rangeStart: number;
  rangeEnd: number;
  prevStart: number;
  prevEnd: number;
  dayKeys: string[];
}

function resolveRangeWindow(opts: AggregateOptions): ResolvedWindow {
  const now = opts.now;
  if (!opts.range) {
    const days: UsageRangeDays = opts.days ?? 7;
    const range: UsageRange = days === 1 ? 'today' : (`${days}d` as UsageRange);
    const rangeEnd = startOfLocalDay(now, 1);
    const rangeStart = startOfLocalDay(now, 1 - days);
    const prevStart = startOfLocalDay(now, 1 - 2 * days);
    return {
      days,
      range,
      isHourly: false,
      rangeStart,
      rangeEnd,
      prevStart,
      prevEnd: rangeStart,
      dayKeys: dayKeysBetween(rangeStart, rangeEnd),
    };
  }

  const range = opts.range;
  const days = opts.days ?? rangeDaysFallback(range);
  const d = new Date(now);
  if (range === 'today') {
    const rangeStart = startOfLocalDay(now, 0);
    const rangeEnd = startOfLocalDay(now, 1);
    const prevStart = startOfLocalDay(now, -1);
    return {
      days: 1,
      range,
      isHourly: true,
      rangeStart,
      rangeEnd,
      prevStart,
      prevEnd: rangeStart,
      dayKeys: [localDayKey(rangeStart)],
    };
  }
  if (range === '24h') {
    const rangeEnd = now + 1;
    const rangeStart = now - 24 * 3_600_000;
    const prevStart = rangeStart - 24 * 3_600_000;
    return {
      days: 1,
      range,
      isHourly: true,
      rangeStart,
      rangeEnd,
      prevStart,
      prevEnd: rangeStart,
      dayKeys: dayKeysBetween(rangeStart, rangeEnd),
    };
  }
  if (range === 'week') {
    const dow = (d.getDay() + 6) % 7; // Mon = 0
    const rangeStart = startOfLocalDay(now, -dow);
    const rangeEnd = startOfLocalDay(now, 1);
    const prevStart = startOfLocalDay(rangeStart, -7);
    return {
      days: 7,
      range,
      isHourly: false,
      rangeStart,
      rangeEnd,
      prevStart,
      prevEnd: rangeStart,
      dayKeys: dayKeysBetween(rangeStart, rangeEnd),
    };
  }
  if (range === 'month') {
    const rangeStart = new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0).getTime();
    const rangeEnd = startOfLocalDay(now, 1);
    const prevStart = new Date(d.getFullYear(), d.getMonth() - 1, 1, 0, 0, 0, 0).getTime();
    return {
      days: 30,
      range,
      isHourly: false,
      rangeStart,
      rangeEnd,
      prevStart,
      prevEnd: rangeStart,
      dayKeys: dayKeysBetween(rangeStart, rangeEnd),
    };
  }

  const spanDays = range === '90d' ? 90 : range === '30d' ? 30 : 7;
  const rangeEnd = startOfLocalDay(now, 1);
  const rangeStart = startOfLocalDay(now, 1 - spanDays);
  const prevStart = startOfLocalDay(now, 1 - 2 * spanDays);
  return {
    days,
    range,
    isHourly: false,
    rangeStart,
    rangeEnd,
    prevStart,
    prevEnd: rangeStart,
    dayKeys: dayKeysBetween(rangeStart, rangeEnd),
  };
}

/** Σ span 与 [start, end) 的重叠；同 sessionId 只取首个条目 */
function activeMsWithin(activity: SessionActivity[], start: number, end: number): number {
  const seen = new Set<string>();
  let total = 0;
  for (const a of activity) {
    if (seen.has(a.sessionId)) continue;
    seen.add(a.sessionId);
    for (const span of a.spans) {
      const overlap = Math.min(span.end, end) - Math.max(span.start, start);
      if (overlap > 0) total += overlap;
    }
  }
  return total;
}

interface DerivedStats {
  reasoning: number;
  cacheHitRate: number;
  avgTps: number;
  avgDurationSec: number;
  errorCount: number;
  slowCount: number;
}

function summarizeRecords(
  records: readonly UsageRecord[],
  activity: SessionActivity[],
  pricing: PricingTable,
  start: number,
  end: number,
  filterSessions?: Set<string>
): { totals: UsageTotals; derived: DerivedStats } {
  const totals = emptyTotals();
  const sessions = new Set<string>();
  let reasoning = 0;
  let durSumMs = 0;
  let durCount = 0;
  let streamMs = 0;
  let streamOut = 0;
  let errorCount = 0;
  let slowCount = 0;

  for (const r of records) {
    totals.input += r.input;
    totals.output += r.output;
    totals.cacheRead += r.cacheRead;
    totals.cacheWrite += r.cacheWrite;
    totals.tokens += tokensOf(r);
    totals.messages += 1;
    totals.cost = addCost(totals.cost, costOf(r, pricing));
    sessions.add(r.sessionId);

    reasoning += Math.min(r.reasoning, r.output);
    const durMs = r.durationMs ?? 0;
    if (durMs > 0) {
      durSumMs += durMs;
      durCount += 1;
      if (durMs >= SLOW_REQ_MS) slowCount += 1;
      if (r.output > 0 && r.output / (durMs / 1000) <= MAX_PLAUSIBLE_TPS) {
        streamMs += durMs;
        streamOut += r.output;
      }
    }
    if (r.stopReason === 'error' || r.errorMessage) {
      errorCount += 1;
    }
  }

  totals.sessions = sessions.size;
  const scopedActivity = filterSessions
    ? activity.filter((a) => filterSessions.has(a.sessionId))
    : activity;
  totals.activeMs = activeMsWithin(scopedActivity, start, end);

  const cacheDenom = totals.input + totals.cacheWrite + totals.cacheRead;
  return {
    totals,
    derived: {
      reasoning,
      cacheHitRate: percent(totals.cacheRead, cacheDenom),
      avgTps: streamMs > 0 ? streamOut / (streamMs / 1000) : 0,
      avgDurationSec: durCount > 0 ? durSumMs / durCount / 1000 : 0,
      errorCount,
      slowCount,
    },
  };
}

interface DistAcc {
  tokens: number;
  calls: number;
  cost: number | null;
}

function addDist(
  map: Map<string, DistAcc>,
  key: string,
  tokens: number,
  cost: number | null
): void {
  let acc = map.get(key);
  if (!acc) {
    acc = { tokens: 0, calls: 0, cost: null };
    map.set(key, acc);
  }
  acc.tokens += tokens;
  acc.calls += 1;
  acc.cost = addCost(acc.cost, cost);
}

function rankDistribution(
  map: Map<string, DistAcc>,
  totalTokens: number,
  totalCalls: number,
  maxItems = 4
): UsageDistributionItem[] {
  const entries = [...map.entries()].sort(
    (a, b) => b[1].tokens - a[1].tokens || b[1].calls - a[1].calls || a[0].localeCompare(b[0])
  );
  if (entries.length > maxItems + 1) {
    const otherIdx = entries.findIndex(([k]) => k === 'Other');
    const existingOther = otherIdx >= 0 ? entries.splice(otherIdx, 1) : [];
    const tail = entries.splice(maxItems).concat(existingOther);
    let tokens = 0;
    let calls = 0;
    let cost: number | null = null;
    for (const [, v] of tail) {
      tokens += v.tokens;
      calls += v.calls;
      cost = addCost(cost, v.cost);
    }
    entries.push(['Other', { tokens, calls, cost }]);
  }
  return entries.map(([key, v]) => ({
    key,
    label: key,
    tokens: v.tokens,
    calls: v.calls,
    cost: v.cost,
    shareTokens: percent(v.tokens, totalTokens),
    shareCalls: percent(v.calls, totalCalls),
  }));
}

function matchesFilters(r: UsageRecord, filters: UsageFilters): boolean {
  if (filters.model && r.model !== filters.model) return false;
  if (filters.project && r.project !== filters.project) return false;
  if (filters.effort && normalizeEffort(r.thinkingLevel) !== filters.effort) return false;
  if (filters.source === 'main' && r.isSubagent) return false;
  if (filters.source === 'subagent' && !r.isSubagent) return false;
  return true;
}

/**
 * 周期 = 依据 opts.range 或 opts.days 计算的本地窗口，[rangeStart, rangeEnd)。
 * previous 为紧邻其前的等长周期；filterOptions 从窗口内全量记录收集以保持可切换性。
 */
export function aggregateUsage(
  records: UsageRecord[],
  activity: SessionActivity[],
  pricing: PricingTable,
  opts: AggregateOptions
): UsageSummary {
  const rw = resolveRangeWindow(opts);
  const filters: UsageFilters = {
    model: opts.filters?.model?.trim() || '',
    project: opts.filters?.project?.trim() || '',
    effort: opts.filters?.effort?.trim().toLowerCase() || '',
    source: opts.filters?.source || '',
  };
  const hasFilters = Boolean(filters.model || filters.project || filters.effort || filters.source);
  const selectedDay =
    opts.selectedDay && /^\d{4}-\d{2}-\d{2}$/.test(opts.selectedDay) ? opts.selectedDay : '';

  // Collect filter options from current range before applying attribute filters
  const modelTotals = new Map<string, number>();
  const projectTotals = new Map<string, number>();
  const effortTotals = new Map<string, number>();
  let hasSubagent = false;

  const current: UsageRecord[] = [];
  const previous: UsageRecord[] = [];
  const filteredSessions = new Set<string>();

  // 26-week calendar rollup (respecting global attribute filters)
  const calStart = startOfLocalDay(opts.now, 1 - CALENDAR_DAYS);
  const calMap = new Map<string, UsageCalendarDay>();
  for (let i = 0; i < CALENDAR_DAYS; i++) {
    const day = localDayKey(startOfLocalDay(calStart, i));
    calMap.set(day, { date: day, tokens: 0, calls: 0 });
  }

  const selectedDayOutsideRecords: UsageRecord[] = [];

  for (const r of records) {
    const inCurrent = r.ts >= rw.rangeStart && r.ts < rw.rangeEnd;
    const inPrev = r.ts >= rw.prevStart && r.ts < rw.prevEnd;
    const tok = tokensOf(r);

    if (inCurrent) {
      modelTotals.set(r.model, (modelTotals.get(r.model) ?? 0) + tok);
      projectTotals.set(r.project, (projectTotals.get(r.project) ?? 0) + tok);
      const eff = normalizeEffort(r.thinkingLevel);
      effortTotals.set(eff, (effortTotals.get(eff) ?? 0) + tok);
      if (r.isSubagent) hasSubagent = true;
    }

    if (!matchesFilters(r, filters)) continue;

    const rDay = localDayKey(r.ts);
    const calCell = calMap.get(rDay);
    if (calCell) {
      calCell.tokens += tok;
      calCell.calls += 1;
    }

    if (inCurrent) {
      current.push(r);
      filteredSessions.add(r.sessionId);
    } else if (inPrev) {
      previous.push(r);
    } else if (selectedDay && rDay === selectedDay) {
      selectedDayOutsideRecords.push(r);
    }
  }

  const curStats = summarizeRecords(
    current,
    activity,
    pricing,
    rw.rangeStart,
    rw.rangeEnd,
    hasFilters ? filteredSessions : undefined
  );
  const prevStats = summarizeRecords(
    previous,
    activity,
    pricing,
    rw.prevStart,
    rw.prevEnd,
    hasFilters ? filteredSessions : undefined
  );

  // Daily series (always populated with dayKeys)
  const dailyAcc = rw.dayKeys.map((day) => ({
    day,
    input: 0,
    output: 0,
    cache: 0,
    cacheRead: 0,
    cost: null as number | null,
    calls: 0,
    streamMs: 0,
    streamOut: 0,
  }));
  const dayIndex = new Map<string, number>();
  for (let i = 0; i < dailyAcc.length; i++) dayIndex.set(dailyAcc[i].day, i);

  // Hourly series (24 slots for today / 24h)
  const hourlyAcc: Array<{
    key: string;
    label: string;
    input: number;
    output: number;
    cache: number;
    cacheRead: number;
    tokens: number;
    cost: number | null;
    calls: number;
    streamMs: number;
    streamOut: number;
  }> = [];
  const hourIndex = new Map<string, number>();
  if (rw.isHourly) {
    const base = new Date(rw.rangeStart);
    if (rw.range === '24h') {
      // align to start of hour 23h ago so 24 slots cover up to current hour
      const endHour = new Date(opts.now);
      endHour.setMinutes(0, 0, 0);
      base.setTime(endHour.getTime() - 23 * 3_600_000);
    } else {
      base.setHours(0, 0, 0, 0);
    }
    for (let i = 0; i < 24; i++) {
      const slotMs = base.getTime() + i * 3_600_000;
      const d = new Date(slotMs);
      const hh = String(d.getHours()).padStart(2, '0');
      const slotKey = `${localDayKey(slotMs)}T${hh}`;
      hourIndex.set(slotKey, i);
      hourlyAcc.push({
        key: slotKey,
        label: `${hh}:00`,
        input: 0,
        output: 0,
        cache: 0,
        cacheRead: 0,
        tokens: 0,
        cost: null,
        calls: 0,
        streamMs: 0,
        streamOut: 0,
      });
    }
  }

  const heatmap: number[][] = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const heatmapCalls: number[][] = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const byModel = new Map<string, UsageModelRow>();
  const byProject = new Map<string, UsageProjectRow & { sessionIds: Set<string> }>();
  const distModel = new Map<string, DistAcc>();
  const distProject = new Map<string, DistAcc>();
  const distEffort = new Map<string, DistAcc>();
  const distSource = new Map<string, DistAcc>();
  const unpriced = new Set<string>();

  for (const r of current) {
    const cost = costOf(r, pricing);
    const tokens = tokensOf(r);
    const rDay = localDayKey(r.ts);
    const durMs = r.durationMs ?? 0;
    const validStream = durMs > 0 && r.output > 0 && r.output / (durMs / 1000) <= MAX_PLAUSIBLE_TPS;

    const point = dailyAcc[dayIndex.get(rDay) ?? dailyAcc.length - 1];
    point.input += r.input;
    point.output += r.output;
    point.cache += r.cacheRead + r.cacheWrite;
    point.cacheRead += r.cacheRead;
    point.cost = addCost(point.cost, cost);
    point.calls += 1;
    if (validStream) {
      point.streamMs += durMs;
      point.streamOut += r.output;
    }

    const d = new Date(r.ts);
    heatmap[d.getDay()][d.getHours()] += tokens;
    heatmapCalls[d.getDay()][d.getHours()] += 1;

    if (rw.isHourly) {
      const slotKey = `${rDay}T${String(d.getHours()).padStart(2, '0')}`;
      const hIdx = hourIndex.get(slotKey);
      if (hIdx !== undefined) {
        const hb = hourlyAcc[hIdx];
        hb.input += r.input;
        hb.output += r.output;
        hb.cache += r.cacheRead + r.cacheWrite;
        hb.cacheRead += r.cacheRead;
        hb.tokens += tokens;
        hb.cost = addCost(hb.cost, cost);
        hb.calls += 1;
        if (validStream) {
          hb.streamMs += durMs;
          hb.streamOut += r.output;
        }
      }
    }

    const modelRow = byModel.get(r.model) ?? {
      model: r.model,
      cost: null,
      tokens: 0,
      messages: 0,
      share: 0,
      pricing: resolvePricing(r.model, pricing),
    };
    modelRow.tokens += tokens;
    modelRow.messages += 1;
    modelRow.cost = addCost(modelRow.cost, cost);
    byModel.set(r.model, modelRow);
    if (cost === null && tokens > 0) unpriced.add(r.model);

    const projectRow = byProject.get(r.project) ?? {
      project: r.project,
      cost: null,
      tokens: 0,
      sessions: 0,
      sessionIds: new Set<string>(),
    };
    projectRow.tokens += tokens;
    projectRow.cost = addCost(projectRow.cost, cost);
    projectRow.sessionIds.add(r.sessionId);
    byProject.set(r.project, projectRow);

    addDist(distModel, r.model, tokens, cost);
    addDist(distProject, r.project, tokens, cost);
    addDist(distEffort, normalizeEffort(r.thinkingLevel), tokens, cost);
    addDist(distSource, r.isSubagent ? 'subagent' : 'main', tokens, cost);
  }

  const daily: UsageDailyPoint[] = dailyAcc.map((p) => {
    const cacheDenom = p.input + p.cache;
    return {
      day: p.day,
      input: p.input,
      output: p.output,
      cache: p.cache,
      cost: p.cost,
      calls: p.calls,
      cacheHitRate: percent(p.cacheRead, cacheDenom),
      avgTps: p.streamMs > 0 ? p.streamOut / (p.streamMs / 1000) : 0,
    };
  });

  const hourly: UsageHourlyPoint[] = hourlyAcc.map((hb) => ({
    key: hb.key,
    label: hb.label,
    input: hb.input,
    output: hb.output,
    cache: hb.cache,
    tokens: hb.tokens,
    cost: hb.cost,
    calls: hb.calls,
    cacheHitRate: percent(hb.cacheRead, hb.input + hb.cache),
    avgTps: hb.streamMs > 0 ? hb.streamOut / (hb.streamMs / 1000) : 0,
  }));

  const modelRows = [...byModel.values()]
    .map((row) => ({
      ...row,
      share: curStats.totals.tokens > 0 ? row.tokens / curStats.totals.tokens : 0,
    }))
    .sort((a, b) => b.tokens - a.tokens);
  const projectRows = [...byProject.values()]
    .map(({ sessionIds, ...row }) => ({ ...row, sessions: sessionIds.size }))
    .sort((a, b) => b.tokens - a.tokens);

  // Calendar streak statistics
  const calDays = [...calMap.values()];
  let activeDays = 0;
  for (const day of calDays) {
    if (day.calls > 0) activeDays += 1;
  }
  let currentStreak = 0;
  for (let i = calDays.length - 1; i >= 0; i--) {
    if (calDays[i].calls > 0) currentStreak += 1;
    else if (i === calDays.length - 1) continue;
    else break;
  }

  // Distributions
  const totalTok = curStats.totals.tokens;
  const totalCalls = curStats.totals.messages;
  const thinkingTok = curStats.derived.reasoning;
  const responseTok = Math.max(0, curStats.totals.output - thinkingTok);
  const tokenBreakdownEntries: Array<[string, number]> = [
    ['cacheRead', curStats.totals.cacheRead],
    ['cacheWrite', curStats.totals.cacheWrite],
    ['input', curStats.totals.input],
    ['response', responseTok],
    ['reasoning', thinkingTok],
  ];
  const tokenPartsTotal = tokenBreakdownEntries.reduce((s, [, v]) => s + v, 0);

  const distributions = {
    model: rankDistribution(distModel, totalTok, totalCalls, 4),
    project: rankDistribution(distProject, totalTok, totalCalls, 4),
    effort: rankDistribution(distEffort, totalTok, totalCalls, 6),
    tokenType: tokenBreakdownEntries
      .filter(([, v]) => v > 0)
      .map(([key, tokens]) => ({
        key,
        label: key,
        tokens,
        calls: 0,
        cost: null,
        shareTokens: percent(tokens, tokenPartsTotal),
        shareCalls: 0,
      })),
    source: rankDistribution(distSource, totalTok, totalCalls, 2),
  };

  // Logs filtering & pagination
  const logSource = selectedDay
    ? current.concat(selectedDayOutsideRecords).filter((r) => localDayKey(r.ts) === selectedDay)
    : current;
  const logSessionId = opts.logSessionId?.trim() || '';
  const logSearch = opts.logSearch?.trim().toLowerCase() || '';
  const logFilter: UsageLogFilter =
    opts.logFilter === 'error' || opts.logFilter === 'slow' ? opts.logFilter : 'all';

  let errorCount = 0;
  let slowCount = 0;
  const matched: UsageLogItem[] = [];
  const totalAll = logSource.length;

  // Sort newest first
  const sortedLogs = [...logSource].sort((a, b) => b.ts - a.ts || a.id.localeCompare(b.id));
  for (const r of sortedLogs) {
    if (logSessionId && r.sessionId !== logSessionId) continue;
    const isErr = r.stopReason === 'error' || Boolean(r.errorMessage);
    const durMs = r.durationMs ?? 0;
    const isSlow = durMs >= SLOW_REQ_MS;
    if (logSearch) {
      const hay = [r.sessionTitle || '', r.sessionId, r.model, r.project, r.errorMessage || '']
        .join(' ')
        .toLowerCase();
      if (!hay.includes(logSearch)) continue;
    }
    if (isErr) errorCount += 1;
    if (isSlow) slowCount += 1;
    if (logFilter === 'error' && !isErr) continue;
    if (logFilter === 'slow' && !isSlow) continue;

    const tokens = tokensOf(r);
    const cacheDenom = r.input + r.cacheWrite + r.cacheRead;
    const reasoning = Math.min(r.reasoning, r.output);
    const durSec = durMs > 0 ? Math.round((durMs / 1000) * 10) / 10 : 0;
    const validStream = durMs > 0 && r.output > 0 && r.output / (durMs / 1000) <= MAX_PLAUSIBLE_TPS;
    matched.push({
      id: r.id,
      ts: r.ts,
      day: localDayKey(r.ts),
      model: r.model,
      provider: r.provider,
      project: r.project,
      sessionId: r.sessionId,
      sessionTitle: r.sessionTitle || '',
      effort: normalizeEffort(r.thinkingLevel),
      isSubagent: Boolean(r.isSubagent),
      input: r.input,
      output: r.output,
      reasoning,
      cacheRead: r.cacheRead,
      cacheWrite: r.cacheWrite,
      tokens,
      cacheHitRate: percent(r.cacheRead, cacheDenom),
      cost: costOf(r, pricing),
      durationSec: durSec,
      tps: validStream ? Math.round((r.output / (durMs / 1000)) * 10) / 10 : 0,
      ...(r.stopReason ? { stopReason: r.stopReason } : {}),
      ...(r.errorMessage ? { errorMessage: r.errorMessage } : {}),
    });
  }

  const pageSize = Math.min(100, Math.max(10, Math.floor(Number(opts.logPageSize) || 20)));
  const totalPages = Math.max(1, Math.ceil(matched.length / pageSize));
  const page = Math.min(totalPages, Math.max(1, Math.floor(Number(opts.logPage) || 1)));
  const items = matched.slice((page - 1) * pageSize, page * pageSize);

  const sortByTotal = (map: Map<string, number>) =>
    [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);

  return {
    days: rw.days,
    range: rw.range,
    isHourly: rw.isHourly,
    generatedAtMs: opts.now,
    rangeStart: rw.rangeStart,
    rangeEnd: rw.rangeEnd,
    totals: curStats.totals,
    previous: prevStats.totals,
    kpis: {
      reasoning: curStats.derived.reasoning,
      cacheHitRate: curStats.derived.cacheHitRate,
      avgTps: curStats.derived.avgTps,
      avgDurationSec: curStats.derived.avgDurationSec,
      errorCount: curStats.derived.errorCount,
      slowCount: curStats.derived.slowCount,
      prevReasoning: prevStats.derived.reasoning,
      prevCacheHitRate: prevStats.derived.cacheHitRate,
      prevAvgTps: prevStats.derived.avgTps,
    },
    daily,
    hourly,
    heatmap,
    heatmapCalls,
    calendar: {
      days: calDays,
      activeDays,
      currentStreak,
    },
    filterOptions: {
      models: sortByTotal(modelTotals),
      projects: sortByTotal(projectTotals),
      efforts: sortByTotal(effortTotals),
      hasSubagent,
    },
    distributions,
    logs: {
      items,
      totalMatched: matched.length,
      totalAll,
      errorCount,
      slowCount,
      page,
      pageSize,
      totalPages,
    },
    byModel: modelRows,
    byProject: projectRows,
    unpricedModels: [...unpriced],
    pricing,
  };
}
