import { formatCost, formatShare, formatTokens } from '@shared/usage/format';
import type { UsageDistributionItem } from '@shared/usage/types';
import { Cpu, Folder, Layers, SlidersHorizontal } from 'lucide-react';
import * as React from 'react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { formatEffortLabel } from './UsageFilterBar';

type DonutMode = 'tokens' | 'calls' | 'cost' | 'source';

const SERIES_COLORS = [
  'var(--usage-series-1)',
  'var(--usage-series-2)',
  'var(--usage-series-3)',
  'var(--usage-series-4)',
  'var(--usage-series-5)',
  'var(--usage-series-6)',
] as const;

const TOKEN_TYPE_COLORS: Record<string, string> = {
  cacheRead: 'var(--usage-series-1)',
  cacheWrite: 'var(--usage-series-3)',
  input: 'var(--usage-series-6)',
  response: 'var(--usage-series-2)',
  reasoning: 'var(--usage-series-4)',
};

const CARD_ICONS = {
  model: Cpu,
  project: Folder,
  effort: SlidersHorizontal,
  tokenType: Layers,
} as const;

export interface DistributionDonutCardProps {
  groupKey: 'model' | 'project' | 'effort' | 'tokenType';
  title: string;
  items: UsageDistributionItem[];
  sourceItems?: UsageDistributionItem[];
  activeFilter?: string;
  onToggleFilter?: (key: string) => void;
  onToggleSourceFilter?: (key: 'main' | 'subagent') => void;
  activeSource?: string;
}

export function DistributionDonutCard({
  groupKey,
  title,
  items,
  sourceItems,
  activeFilter,
  onToggleFilter,
  onToggleSourceFilter,
  activeSource,
}: DistributionDonutCardProps) {
  const { t } = useI18n();
  const [mode, setMode] = React.useState<DonutMode>('tokens');
  const [hoveredKey, setHoveredKey] = React.useState<string | null>(null);

  const isSourceView = groupKey === 'tokenType' && mode === 'source';
  const activeItems = isSourceView ? (sourceItems ?? []) : items;
  const Icon = CARD_ICONS[groupKey];

  const hasCost =
    (groupKey === 'model' || groupKey === 'project') &&
    activeItems.some((item) => item.cost !== null);

  const labelFor = (item: UsageDistributionItem): string => {
    if (item.key === 'Other') return t('Other');
    if (isSourceView) {
      return item.key === 'subagent' ? t('Subagent') : t('Main chat');
    }
    if (groupKey === 'project') return item.key || t('(no project)');
    if (groupKey === 'effort') return formatEffortLabel(item.key, t);
    if (groupKey === 'tokenType') {
      const map: Record<string, string> = {
        cacheRead: t('Cache read'),
        cacheWrite: t('Cache write'),
        input: t('Uncached input'),
        response: t('Response output'),
        reasoning: t('Thinking output'),
      };
      return map[item.key] ?? item.label;
    }
    return item.label || item.key;
  };

  const colorFor = (key: string, idx: number): string => {
    if (!isSourceView && groupKey === 'tokenType' && TOKEN_TYPE_COLORS[key]) {
      return TOKEN_TYPE_COLORS[key];
    }
    if (key === 'Other') return 'var(--usage-series-6)';
    return SERIES_COLORS[idx % SERIES_COLORS.length];
  };

  const totalMetric = activeItems.reduce((sum, item) => {
    if (mode === 'calls') return sum + item.calls;
    if (mode === 'cost') return sum + (item.cost ?? 0);
    return sum + item.tokens;
  }, 0);

  const totalCostNullable =
    mode === 'cost'
      ? activeItems.reduce<number | null>(
          (sum, item) => (item.cost === null ? sum : (sum ?? 0) + item.cost),
          null
        )
      : null;

  const pctFor = (item: UsageDistributionItem): number => {
    if (mode === 'calls') return item.shareCalls;
    if (mode === 'cost') {
      return totalMetric > 0 && item.cost !== null ? (item.cost / totalMetric) * 100 : 0;
    }
    return item.shareTokens;
  };

  const valueTextFor = (item: UsageDistributionItem): string => {
    if (mode === 'calls') return item.calls.toLocaleString();
    if (mode === 'cost') return formatCost(item.cost);
    return formatTokens(item.tokens);
  };

  const centerSub =
    mode === 'source'
      ? t('Calls')
      : mode === 'calls'
        ? t('Calls')
        : mode === 'cost'
          ? t('Cost')
          : t('Token');

  const centerValue =
    mode === 'calls'
      ? totalMetric.toLocaleString()
      : mode === 'cost'
        ? formatCost(totalCostNullable)
        : formatTokens(totalMetric);

  const modes: Array<{ id: DonutMode; label: string }> =
    groupKey === 'tokenType'
      ? [
          { id: 'tokens', label: t('Breakdown') },
          { id: 'source', label: t('Source') },
        ]
      : [
          { id: 'tokens', label: t('Token') },
          { id: 'calls', label: t('Calls') },
          ...(hasCost ? [{ id: 'cost' as const, label: t('Cost') }] : []),
        ];

  let accOffset = 0;
  const segments = activeItems
    .map((item, idx) => {
      const pct = pctFor(item);
      if (pct <= 0) return null;
      const dash = Math.max(0.6, pct - 0.8);
      const offset = -accOffset;
      accOffset += pct;
      return {
        key: item.key,
        color: colorFor(item.key, idx),
        dash,
        offset,
        label: labelFor(item),
        valueText: valueTextFor(item),
        pct,
      };
    })
    .filter((seg): seg is NonNullable<typeof seg> => seg !== null);

  const hoveredSeg = hoveredKey ? segments.find((s) => s.key === hoveredKey) : null;

  return (
    <section
      className="flex min-w-0 flex-col rounded-[12px] border border-border/80 bg-card p-[14px]"
      data-slot={`usage-donut-${groupKey}`}
    >
      <div className="mb-[12px] flex flex-wrap items-center justify-between gap-[6px]">
        <div className="flex min-w-0 items-center gap-[6px]">
          <Icon aria-hidden className="size-[14px] shrink-0 text-muted-foreground" />
          <h4 className="truncate text-[calc(13rem/14)] font-semibold text-foreground">{title}</h4>
        </div>
        <div className="inline-flex items-center gap-[2px] rounded-full bg-muted p-[2px]">
          {modes.map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={mode === m.id}
              onClick={() => setMode(m.id)}
              className={cn(
                'rounded-full px-[7px] py-[2px] text-[calc(10.5rem/14)] font-medium transition-colors',
                mode === m.id
                  ? 'bg-[var(--usage-accent-soft)] font-semibold text-[var(--usage-accent-fg)]'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {activeItems.length === 0 ? (
        <div className="flex flex-1 items-center justify-center py-[24px] text-[calc(12.5rem/14)] text-muted-foreground">
          {t('No usage in this period')}
        </div>
      ) : (
        <div className="grid flex-1 grid-cols-1 items-center gap-[16px] tabular-nums @min-[20rem]/usage:grid-cols-[92px_minmax(0,1fr)]">
          <div className="relative mx-auto size-[92px]">
            <svg
              width="92"
              height="92"
              viewBox="0 0 92 92"
              role="img"
              aria-label={title}
              className="block"
            >
              <circle cx="46" cy="46" r="35" fill="none" stroke="var(--muted)" strokeWidth="10" />
              {segments.map((seg) => (
                <circle
                  key={seg.key}
                  cx="46"
                  cy="46"
                  r="35"
                  fill="none"
                  stroke={seg.color}
                  strokeWidth={hoveredKey === seg.key ? 11.5 : 10}
                  pathLength={100}
                  strokeDasharray={`${seg.dash.toFixed(2)} 100`}
                  strokeDashoffset={seg.offset.toFixed(2)}
                  transform="rotate(-90 46 46)"
                  className="transition-[stroke-width,opacity]"
                  style={{ opacity: hoveredKey && hoveredKey !== seg.key ? 0.45 : 1 }}
                  onMouseEnter={() => setHoveredKey(seg.key)}
                  onMouseLeave={() => setHoveredKey(null)}
                >
                  <title>{`${seg.label} · ${seg.valueText} (${formatShare(seg.pct)})`}</title>
                </circle>
              ))}
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="max-w-[54px] truncate text-[calc(10rem/14)] leading-tight text-muted-foreground">
                {hoveredSeg ? hoveredSeg.label : centerSub}
              </span>
              <strong className="mt-[1px] text-[calc(12rem/14)] font-semibold tracking-[-0.02em] text-foreground">
                {hoveredSeg ? formatShare(hoveredSeg.pct) : centerValue}
              </strong>
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-[3px]">
            {activeItems.map((item, idx) => {
              const label = labelFor(item);
              const pct = pctFor(item);
              const valText = valueTextFor(item);
              const color = colorFor(item.key, idx);
              const canFilterSource =
                isSourceView &&
                onToggleSourceFilter &&
                (item.key === 'main' || item.key === 'subagent');
              const canFilterAttr =
                !isSourceView &&
                groupKey !== 'tokenType' &&
                item.key !== 'Other' &&
                Boolean(onToggleFilter);
              const isSelected = canFilterSource
                ? activeSource === item.key
                : canFilterAttr && activeFilter === item.key;

              const content = (
                <>
                  <span className="inline-flex min-w-0 items-center gap-[6px] text-foreground/85">
                    <span
                      aria-hidden
                      className="size-[6.5px] shrink-0 rounded-full"
                      style={{ backgroundColor: color }}
                    />
                    <span className="truncate" title={label}>
                      {label}
                    </span>
                  </span>
                  <span className="inline-flex shrink-0 items-baseline gap-[6px] text-[calc(11.5rem/14)] text-muted-foreground">
                    <span>{valText}</span>
                    <b className="min-w-[36px] text-right font-medium text-foreground">
                      {formatShare(pct)}
                    </b>
                  </span>
                </>
              );

              if (canFilterSource) {
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-pressed={isSelected}
                    onMouseEnter={() => setHoveredKey(item.key)}
                    onMouseLeave={() => setHoveredKey(null)}
                    onClick={() => onToggleSourceFilter(item.key as 'main' | 'subagent')}
                    className={cn(
                      'flex w-full min-w-0 items-center justify-between gap-[6px] rounded-[6px] px-[5px] py-[2.5px] text-left text-[calc(12rem/14)] transition-colors',
                      isSelected ? 'bg-[var(--usage-accent-soft)]' : 'hover:bg-accent'
                    )}
                  >
                    {content}
                  </button>
                );
              }

              if (canFilterAttr) {
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-pressed={isSelected}
                    onMouseEnter={() => setHoveredKey(item.key)}
                    onMouseLeave={() => setHoveredKey(null)}
                    onClick={() => onToggleFilter?.(item.key)}
                    className={cn(
                      'flex w-full min-w-0 items-center justify-between gap-[6px] rounded-[6px] px-[5px] py-[2.5px] text-left text-[calc(12rem/14)] transition-colors',
                      isSelected ? 'bg-[var(--usage-accent-soft)]' : 'hover:bg-accent'
                    )}
                  >
                    {content}
                  </button>
                );
              }

              return (
                <div
                  key={item.key}
                  onMouseEnter={() => setHoveredKey(item.key)}
                  onMouseLeave={() => setHoveredKey(null)}
                  className="flex w-full min-w-0 items-center justify-between gap-[6px] rounded-[6px] px-[5px] py-[2.5px] text-[calc(12rem/14)]"
                >
                  {content}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
