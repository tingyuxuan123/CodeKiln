import {
  formatCost,
  formatDelta as formatDeltaRaw,
  formatDurationMs,
  formatShare,
  formatTokens,
} from '@shared/usage/format';
import type {
  UsageFilters,
  UsageLogFilter,
  UsageQuery,
  UsageRange,
  UsageSummary,
} from '@shared/usage/types';
import * as React from 'react';
import { useI18n } from '@/i18n';
import { SettingsPageHeader } from './SettingsLayout';
import { DailyTrendChart, SERIES_SWATCH } from './usage/DailyTrendChart';
import { DistributionDonutCard } from './usage/DistributionDonutCard';
import { HourlyHeatmap } from './usage/HourlyHeatmap';
import { QuotaStrip } from './usage/QuotaStrip';
import { RequestLogsTable } from './usage/RequestLogsTable';
import { StatCard } from './usage/StatCard';
import { UsageFilterBar } from './usage/UsageFilterBar';
import { UsagePricingEditor } from './usage/UsagePricingEditor';

/** 用量与分析：本机 pi 会话的 token 统计、多维分布、逐次请求明细与按 catalog 估算的费用。 */
export function UsageSettings() {
  const { t } = useI18n();
  const [range, setRange] = React.useState<UsageRange>('7d');
  const [filters, setFilters] = React.useState<UsageFilters>({});
  const [selectedDay, setSelectedDay] = React.useState('');
  const [logFilter, setLogFilter] = React.useState<UsageLogFilter>('all');
  const [logSearch, setLogSearch] = React.useState('');
  const [logSessionId, setLogSessionId] = React.useState('');
  const [logPage, setLogPage] = React.useState(1);
  const [logPageSize, setLogPageSize] = React.useState(20);
  const [quotaRefreshTick, setQuotaRefreshTick] = React.useState(0);

  const [summary, setSummary] = React.useState<UsageSummary | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  // latest-wins：快速切换周期/筛选时，慢响应不得覆盖新条件的结果
  const requestId = React.useRef(0);

  const query: UsageQuery = React.useMemo(
    () => ({
      range,
      filters,
      selectedDay: selectedDay || undefined,
      logFilter,
      logSearch: logSearch || undefined,
      logSessionId: logSessionId || undefined,
      logPage,
      logPageSize,
    }),
    [range, filters, selectedDay, logFilter, logSearch, logSessionId, logPage, logPageSize]
  );

  const load = React.useCallback(async (q: UsageQuery) => {
    const id = ++requestId.current;
    setLoading(true);
    const result = await window.electronAPI.usage.summary(q);
    if (id !== requestId.current) return;
    setLoading(false);
    if (result.ok) {
      setSummary(result.summary);
      setError(null);
    } else {
      setSummary(null);
      setError(result.error);
    }
  }, []);

  React.useEffect(() => {
    void load(query);
  }, [query, load]);

  const handleRangeChange = (next: UsageRange) => {
    setRange(next);
    setSelectedDay('');
    setLogPage(1);
  };

  const handleFilterChange = (patch: Partial<UsageFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
    setLogPage(1);
  };

  const handleResetFilters = () => {
    setFilters({});
    setSelectedDay('');
    setLogSessionId('');
    setLogPage(1);
  };

  const toggleDay = (day: string) => {
    setSelectedDay((prev) => (prev === day ? '' : day));
    setLogPage(1);
  };

  const toggleFilterValue = (key: keyof UsageFilters, val: string) => {
    setFilters((prev) => ({ ...prev, [key]: prev[key] === val ? '' : val }));
    setLogPage(1);
  };

  return (
    <div className="@container/usage min-w-0 space-y-[14px]" data-slot="settings-page">
      <SettingsPageHeader
        title={t('Usage')}
        description={t(
          'Token usage across all local sessions; cost is estimated from catalog prices.'
        )}
      />

      <UsageFilterBar
        range={range}
        filters={filters}
        filterOptions={summary?.filterOptions}
        hasExtraFilter={Boolean(selectedDay || logSessionId)}
        generatedAtMs={summary?.generatedAtMs}
        loading={loading}
        onRangeChange={handleRangeChange}
        onFilterChange={handleFilterChange}
        onResetFilters={handleResetFilters}
        onRefresh={() => {
          setQuotaRefreshTick((n) => n + 1);
          void load(query);
        }}
      />

      {error && <p className="text-[calc(13rem/14)] text-destructive">{error}</p>}

      {summary && (
        <>
          <KpiRow summary={summary} />
          <QuotaStrip refreshTick={quotaRefreshTick} />
          <div className="grid min-w-0 grid-cols-1 gap-[11px] @min-[44rem]/usage:grid-cols-2">
            <DailyTrendChart
              daily={summary.daily}
              hourly={summary.hourly}
              isHourly={summary.isHourly}
              selectedDay={selectedDay}
              onSelectDay={toggleDay}
            />
            <HourlyHeatmap
              heatmap={summary.heatmap}
              heatmapCalls={summary.heatmapCalls}
              calendar={summary.calendar}
              selectedDay={selectedDay}
              onSelectDay={toggleDay}
            />
          </div>

          <div
            className="grid min-w-0 grid-cols-1 gap-[11px] @min-[44rem]/usage:grid-cols-2"
            data-slot="usage-distributions"
          >
            <DistributionDonutCard
              groupKey="model"
              title={t('Models')}
              items={summary.distributions.model}
              activeFilter={filters.model}
              onToggleFilter={(k) => toggleFilterValue('model', k)}
            />
            <DistributionDonutCard
              groupKey="project"
              title={t('Projects')}
              items={summary.distributions.project}
              activeFilter={filters.project}
              onToggleFilter={(k) => toggleFilterValue('project', k)}
            />
            <DistributionDonutCard
              groupKey="effort"
              title={t('Reasoning effort')}
              items={summary.distributions.effort}
              activeFilter={filters.effort}
              onToggleFilter={(k) => toggleFilterValue('effort', k)}
            />
            <DistributionDonutCard
              groupKey="tokenType"
              title={t('Token breakdown')}
              items={summary.distributions.tokenType}
              sourceItems={summary.distributions.source}
              activeSource={filters.source}
              onToggleSourceFilter={(src) => toggleFilterValue('source', src)}
            />
          </div>

          <RequestLogsTable
            logs={summary.logs}
            logFilter={logFilter}
            logSearch={logSearch}
            selectedDay={selectedDay}
            logSessionId={logSessionId}
            onLogFilterChange={(next) => {
              setLogFilter(next);
              setLogPage(1);
            }}
            onLogSearchChange={(next) => {
              setLogSearch(next);
              setLogPage(1);
            }}
            onClearDay={() => {
              setSelectedDay('');
              setLogPage(1);
            }}
            onToggleSession={(sid) => {
              setLogSessionId((cur) => (cur === sid ? '' : sid));
              setLogPage(1);
            }}
            onPageChange={setLogPage}
            onPageSizeChange={(sz) => {
              setLogPageSize(sz);
              setLogPage(1);
            }}
          />

          {summary.unpricedModels.length > 0 && (
            <p className="break-words rounded-[8px] border border-warning/30 bg-warning/5 px-[12px] py-[8px] text-[calc(12rem/14)] text-foreground [overflow-wrap:anywhere]">
              {t('No catalog price for: {{models}}. Their cost is not included.', {
                models: summary.unpricedModels.join(', '),
              })}
            </p>
          )}
        </>
      )}

      <UsagePricingEditor
        models={summary?.byModel ?? []}
        catalog={summary?.pricing ?? {}}
        onChanged={() => void load(query)}
      />
    </div>
  );
}

function KpiRow({ summary }: { summary: UsageSummary }) {
  const { t } = useI18n();
  const { totals, previous, kpis } = summary;
  const cache = totals.cacheRead + totals.cacheWrite;
  const prevCache = previous.cacheRead + previous.cacheWrite;
  const hasPrevious = previous.tokens > 0 || previous.sessions > 0 || previous.messages > 0;
  const formatDelta = (prev: number | null, cur: number | null) =>
    hasPrevious ? formatDeltaRaw(prev, cur) : null;

  const inShare = totals.tokens > 0 ? formatShare((totals.input / totals.tokens) * 100) : '0%';
  const thinkPct = totals.output > 0 ? Math.round((kpis.reasoning / totals.output) * 100) : 0;
  const outSub =
    kpis.reasoning > 0
      ? t('Think {{count}} ({{pct}}%)', { count: formatTokens(kpis.reasoning), pct: thinkPct })
      : totals.output > 0
        ? t('Reply output only')
        : t('No output yet');
  const cacheSub =
    totals.cacheWrite > 0
      ? `${t('Write')} ${formatTokens(totals.cacheWrite)} · ${t('Read')} ${formatTokens(totals.cacheRead)}`
      : `${t('Cache hit rate')} ${formatShare(kpis.cacheHitRate)}`;
  const hitSub =
    kpis.avgTps > 0
      ? `${Math.round(kpis.avgTps)} tok/s · ${t('Avg')} ${kpis.avgDurationSec.toFixed(1)}s`
      : kpis.avgDurationSec > 0
        ? `${t('Avg')} ${kpis.avgDurationSec.toFixed(1)}s`
        : t('Based on local records, not subscription limits');
  const hitDiff = kpis.cacheHitRate - kpis.prevCacheHitRate;
  const hitDelta =
    hasPrevious && (kpis.cacheHitRate > 0 || kpis.prevCacheHitRate > 0)
      ? `${hitDiff > 0 ? '+' : hitDiff < 0 ? '-' : ''}${Math.abs(hitDiff).toFixed(1)}%`
      : null;

  return (
    <div
      className="grid grid-cols-2 gap-[8px] @min-[36rem]/usage:grid-cols-3 @min-[54rem]/usage:grid-cols-6"
      data-slot="usage-kpi-row"
    >
      <StatCard
        label={t('Total tokens')}
        value={formatTokens(totals.tokens)}
        delta={formatDelta(previous.tokens, totals.tokens)}
        sub={`${totals.messages.toLocaleString()} ${t('calls')} · ${totals.sessions} ${t('Sessions')}`}
      />
      <StatCard
        label={t('Input tokens')}
        swatch={SERIES_SWATCH.input}
        value={formatTokens(totals.input)}
        delta={formatDelta(previous.input, totals.input)}
        sub={`${t('Share of total')} ${inShare}`}
      />
      <StatCard
        label={t('Output tokens')}
        swatch={SERIES_SWATCH.output}
        value={formatTokens(totals.output)}
        delta={formatDelta(previous.output, totals.output)}
        sub={outSub}
      />
      <StatCard
        label={t('Cache tokens')}
        swatch={SERIES_SWATCH.cache}
        value={formatTokens(cache)}
        delta={formatDelta(prevCache, cache)}
        sub={cacheSub}
      />
      <StatCard
        label={t('Cache hit rate')}
        value={formatShare(kpis.cacheHitRate)}
        delta={hitDelta}
        sub={hitSub}
      />
      <StatCard
        label={t('Estimated cost')}
        value={formatCost(totals.cost)}
        delta={formatDelta(previous.cost, totals.cost)}
        sub={`${t('Active time')} ${formatDurationMs(totals.activeMs)}`}
      />
    </div>
  );
}
