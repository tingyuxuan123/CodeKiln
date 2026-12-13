import { formatCost, formatShare, formatTokens } from '@shared/usage/format';
import type { UsageDailyPoint, UsageHourlyPoint } from '@shared/usage/types';
import { TrendingUp } from 'lucide-react';
import * as React from 'react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';

type Metric = 'tokens' | 'cost' | 'calls' | 'hit' | 'tps';
type SeriesId = 'output' | 'input' | 'cache';

const W = 480;
const H = 152;
const PAD_TOP = 10;
const PAD_BOTTOM = 2;
const MIN_SEG_PX = 2;

function dayLabel(day: string): string {
  const [, m, d] = day.split('-');
  return `${Number(m)}/${Number(d)}`;
}

export const TOKEN_SERIES: Array<{ id: SeriesId; color: string; swatch: string }> = [
  { id: 'cache', color: 'var(--usage-bar-cache)', swatch: 'bg-[var(--usage-bar-cache)]' },
  { id: 'input', color: 'var(--usage-bar-in)', swatch: 'bg-[var(--usage-bar-in)]' },
  { id: 'output', color: 'var(--usage-bar-out)', swatch: 'bg-[var(--usage-bar-out)]' },
];

export const SERIES_SWATCH: Record<SeriesId, string> = {
  output: 'bg-[var(--usage-bar-out)]',
  input: 'bg-[var(--usage-bar-in)]',
  cache: 'bg-[var(--usage-bar-cache)]',
};

function niceCeiling(rawMax: number, isInt = false): number {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return 3;
  const targetStep = rawMax / 2;
  const scale = 10 ** Math.floor(Math.log10(targetStep));
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]
    .map((n) => n * scale)
    .find((n) => n >= targetStep && (!isInt || Number.isInteger(n)));
  return 2 * (step ?? Math.ceil(targetStep));
}

interface TrendSlot {
  key: string;
  day: string;
  label: string;
  input: number;
  output: number;
  cache: number;
  cost: number | null;
  calls: number;
  hit: number;
  tps: number;
}

/** 趋势图：支持每日/小时桶；Token 堆叠输出/输入/缓存（保底可见高度），支持费用、调用、命中率与速度。 */
export function DailyTrendChart({
  daily,
  hourly,
  isHourly = false,
  selectedDay = '',
  onSelectDay,
}: {
  daily: UsageDailyPoint[];
  hourly?: UsageHourlyPoint[];
  isHourly?: boolean;
  selectedDay?: string;
  onSelectDay?: (day: string) => void;
}) {
  const { t } = useI18n();
  const [metric, setMetric] = React.useState<Metric>('tokens');
  const [hover, setHover] = React.useState<number | null>(null);
  const [on, setOn] = React.useState<Record<SeriesId, boolean>>({
    output: true,
    input: true,
    cache: true,
  });

  const toggle = (id: SeriesId) => {
    setOn((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      if (!next.output && !next.input && !next.cache) return prev;
      return next;
    });
  };

  const slots: TrendSlot[] =
    isHourly && hourly && hourly.length > 0
      ? hourly.map((h) => ({
          key: h.key,
          day: '',
          label: h.label,
          input: h.input,
          output: h.output,
          cache: h.cache,
          cost: h.cost,
          calls: h.calls,
          hit: h.cacheHitRate,
          tps: h.avgTps,
        }))
      : daily.map((d) => ({
          key: d.day,
          day: d.day,
          label: dayLabel(d.day),
          input: d.input,
          output: d.output,
          cache: d.cache,
          cost: d.cost,
          calls: d.calls ?? 0,
          hit: d.cacheHitRate ?? 0,
          tps: d.avgTps ?? 0,
        }));

  const hasSpeedData = slots.some((s) => s.tps > 0);
  const hasCallsData = slots.some((s) => s.calls > 0);

  const values = slots.map((s) => {
    if (metric === 'cost') return s.cost ?? 0;
    if (metric === 'calls') return s.calls;
    if (metric === 'hit') return s.hit;
    if (metric === 'tps') return s.tps;
    return (on.output ? s.output : 0) + (on.input ? s.input : 0) + (on.cache ? s.cache : 0);
  });

  const rawMax = Math.max(0, ...values);
  const ceil =
    metric === 'hit'
      ? 100
      : metric === 'cost'
        ? rawMax > 0
          ? rawMax * 1.15
          : 1
        : niceCeiling(Math.max(rawMax, metric === 'tps' ? 10 : 2), metric === 'calls');

  const n = Math.max(1, slots.length);
  const slotW = W / n;
  const barW = Math.min(28, Math.max(3, slotW * (n <= 12 ? 0.56 : 0.72)));
  const plotH = H - PAD_TOP - PAD_BOTTOM;
  const yOf = (val: number) => PAD_TOP + plotH * (1 - Math.min(ceil, Math.max(0, val)) / ceil);
  const tickEvery = n <= 7 ? 1 : n <= 14 ? 2 : Math.ceil(n / 6);

  const formatY = (val: number): string => {
    if (val === 0) return '0';
    if (metric === 'hit') return `${Math.round(val)}%`;
    if (metric === 'tps') return `${Math.round(val)}/s`;
    if (metric === 'cost') return formatCost(val);
    if (metric === 'calls') return Math.round(val).toLocaleString();
    return formatTokens(val);
  };

  const hasData = slots.some(
    (s) => s.input > 0 || s.output > 0 || s.cache > 0 || s.calls > 0 || (s.cost ?? 0) > 0
  );
  const hovered = hover !== null ? slots[hover] : null;

  const isLine = metric === 'hit' || metric === 'tps';
  const linePts = isLine
    ? slots
        .map((s, idx) => {
          const active = metric === 'tps' ? s.tps > 0 : s.calls > 0 || s.hit > 0;
          if (!active) return null;
          return {
            idx,
            x: idx * slotW + slotW / 2,
            y: yOf(metric === 'tps' ? s.tps : s.hit),
          };
        })
        .filter((p): p is { idx: number; x: number; y: number } => p !== null)
    : [];
  const linePath =
    linePts.length > 1
      ? linePts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')
      : '';

  const metrics: Array<{ id: Metric; label: string }> = [
    { id: 'tokens', label: t('Token') },
    { id: 'cost', label: t('Cost') },
    ...(hasCallsData ? [{ id: 'calls' as const, label: t('Calls') }] : []),
    ...(hasCallsData ? [{ id: 'hit' as const, label: t('Hit %') }] : []),
    ...(hasSpeedData ? [{ id: 'tps' as const, label: t('Speed') }] : []),
  ];

  return (
    <section
      className="flex min-w-0 flex-col rounded-[12px] border border-border/80 bg-card p-[14px]"
      data-slot="usage-trend"
    >
      <div className="mb-[11px] flex flex-wrap items-center justify-between gap-[6px]">
        <div className="flex flex-wrap items-center gap-[8px]">
          <div className="flex items-center gap-[6px]">
            <TrendingUp aria-hidden className="size-[14px] shrink-0 text-muted-foreground" />
            <h4 className="text-[calc(13rem/14)] font-semibold text-foreground">
              {isHourly ? t('Hourly trend') : t('Daily trend')}
            </h4>
          </div>
          {metric === 'tokens' && (
            <div className="flex items-center gap-[6px] text-[calc(10.5rem/14)] text-muted-foreground">
              <Legend
                className={SERIES_SWATCH.output}
                label={t('Output')}
                pressed={on.output}
                onClick={() => toggle('output')}
              />
              <Legend
                className={SERIES_SWATCH.input}
                label={t('Input')}
                pressed={on.input}
                onClick={() => toggle('input')}
              />
              <Legend
                className={SERIES_SWATCH.cache}
                label={t('Cache')}
                pressed={on.cache}
                onClick={() => toggle('cache')}
              />
            </div>
          )}
        </div>
        <div className="inline-flex items-center gap-[2px] rounded-full bg-muted p-[2px]">
          {metrics.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMetric(m.id)}
              className={cn(
                'rounded-full px-[7px] py-[2px] text-[calc(10.5rem/14)] font-medium transition-colors',
                metric === m.id
                  ? 'bg-[var(--usage-accent-soft)] font-semibold text-[var(--usage-accent-fg)]'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {!hasData ? (
        <div className="flex flex-1 items-center justify-center py-[36px] text-[calc(12.5rem/14)] text-muted-foreground">
          {t('No usage in this period')}
        </div>
      ) : (
        <div className="relative flex flex-1 flex-col justify-center">
          {hovered && (
            <div className="pointer-events-none absolute right-[4px] top-0 z-10 rounded-[8px] border border-border bg-popover px-[10px] py-[6px] text-[calc(11rem/14)] tabular-nums text-popover-foreground shadow-float">
              <div className="font-medium text-foreground">
                {hovered.day || hovered.label}
                {hovered.calls > 0 && (
                  <span className="ml-1.5 font-normal text-muted-foreground">
                    · {hovered.calls.toLocaleString()} {t('calls')}
                  </span>
                )}
              </div>
              {metric === 'tokens' && (
                <div className="mt-[2px] text-muted-foreground">
                  {t('Cache')} {formatTokens(hovered.cache)} · {t('Input')}{' '}
                  {formatTokens(hovered.input)} · {t('Output')} {formatTokens(hovered.output)}
                </div>
              )}
              {metric === 'cost' && (
                <div className="mt-[2px] text-muted-foreground">{formatCost(hovered.cost)}</div>
              )}
              {metric === 'calls' && (
                <div className="mt-[2px] text-muted-foreground">
                  {hovered.calls.toLocaleString()} {t('calls')}
                </div>
              )}
              {metric === 'hit' && (
                <div className="mt-[2px] text-muted-foreground">
                  {t('Cache hit rate')} {formatShare(hovered.hit)}
                </div>
              )}
              {metric === 'tps' && (
                <div className="mt-[2px] text-muted-foreground">
                  {hovered.tps > 0
                    ? `${Math.round(hovered.tps)} tok/s · ${t('Output')} ${formatTokens(hovered.output)}`
                    : t('No speed data')}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-[42px_minmax(0,1fr)] items-stretch gap-x-[6px]">
            <div className="flex flex-col justify-between py-[4px] text-right text-[calc(10rem/14)] tabular-nums text-muted-foreground">
              <span>{formatY(ceil)}</span>
              <span>{formatY(ceil / 2)}</span>
              <span>0</span>
            </div>

            <svg
              viewBox={`0 0 ${W} ${H}`}
              className="block h-[calc(152rem/14)] w-full overflow-visible"
              preserveAspectRatio="none"
              role="img"
              aria-label={isHourly ? t('Hourly trend') : t('Daily trend')}
              onMouseLeave={() => setHover(null)}
            >
              {[0, ceil / 2, ceil].map((val) => {
                const gy = yOf(val);
                return (
                  <line
                    key={val}
                    x1={0}
                    x2={W}
                    y1={gy}
                    y2={gy}
                    stroke="var(--border)"
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}

              {isLine && linePath && (
                <>
                  <path
                    fill="var(--usage-accent)"
                    fillOpacity={0.1}
                    d={`${linePath} L${linePts[linePts.length - 1].x.toFixed(1)} ${PAD_TOP + plotH} L${linePts[0].x.toFixed(1)} ${PAD_TOP + plotH} Z`}
                  />
                  <path
                    fill="none"
                    stroke="var(--usage-accent)"
                    strokeWidth={1.8}
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                    d={linePath}
                  />
                </>
              )}

              {slots.map((s, i) => {
                const cx = i * slotW + slotW / 2;
                const x = cx - barW / 2;
                const base = PAD_TOP + plotH;
                const isSelected = Boolean(s.day && selectedDay === s.day);
                const isHovered = hover === i;
                const canClick = Boolean(s.day && onSelectDay);

                let bars: React.ReactNode = null;
                if (isLine) {
                  const active = metric === 'tps' ? s.tps > 0 : s.calls > 0 || s.hit > 0;
                  if (active) {
                    const py = yOf(metric === 'tps' ? s.tps : s.hit);
                    bars = (
                      <circle
                        cx={cx}
                        cy={py}
                        r={isHovered ? 4 : 3}
                        fill="var(--card)"
                        stroke="var(--usage-accent)"
                        strokeWidth={1.8}
                        vectorEffect="non-scaling-stroke"
                      />
                    );
                  }
                } else if (metric === 'cost' || metric === 'calls') {
                  const val = metric === 'cost' ? (s.cost ?? 0) : s.calls;
                  const bh = val > 0 ? Math.max(2, (val / ceil) * plotH) : 0;
                  if (bh > 0) {
                    bars = (
                      <rect
                        x={x}
                        y={base - bh}
                        width={barW}
                        height={bh}
                        rx={2}
                        fill="var(--usage-accent)"
                        opacity={isHovered ? 1 : 0.86}
                      />
                    );
                  }
                } else {
                  const segs = TOKEN_SERIES.filter((item) => on[item.id] && s[item.id] > 0).map(
                    (item) => ({
                      id: item.id,
                      v: s[item.id],
                      color: item.color,
                    })
                  );
                  const totalV = segs.reduce((sum, seg) => sum + seg.v, 0);
                  if (totalV > 0) {
                    const totalH = Math.min(plotH, Math.max(MIN_SEG_PX, (totalV / ceil) * plotH));
                    let heights = segs.map((seg) => Math.max(MIN_SEG_PX, (seg.v / ceil) * plotH));
                    const sumH = heights.reduce((a, b) => a + b, 0);
                    if (sumH > totalH && sumH > 0) {
                      const excess = sumH - totalH;
                      const maxIdx = heights.reduce(
                        (bi, h, idx) => (h > heights[bi] ? idx : bi),
                        0
                      );
                      if (heights[maxIdx] - excess >= 1.5) {
                        heights[maxIdx] -= excess;
                      } else {
                        heights = heights.map((h) => (h * totalH) / sumH);
                      }
                    }
                    let y = base;
                    bars = segs.map((seg, idx) => {
                      const hh = heights[idx];
                      y -= hh;
                      return (
                        <rect
                          key={seg.id}
                          x={x}
                          y={y}
                          width={barW}
                          height={Math.max(1, hh - 0.4)}
                          rx={idx === segs.length - 1 ? 1.5 : 0}
                          fill={seg.color}
                          opacity={isHovered ? 0.92 : 1}
                        />
                      );
                    });
                  }
                }

                return (
                  <g
                    key={s.key}
                    onMouseEnter={() => setHover(i)}
                    onClick={canClick ? () => onSelectDay?.(s.day) : undefined}
                    className={canClick ? 'cursor-pointer' : undefined}
                  >
                    <rect
                      x={i * slotW}
                      y={PAD_TOP}
                      width={slotW}
                      height={plotH}
                      fill={isSelected || isHovered ? 'var(--accent)' : 'transparent'}
                    />
                    {bars}
                  </g>
                );
              })}
            </svg>
          </div>

          <div className="mt-[4px] grid grid-cols-[42px_minmax(0,1fr)] gap-x-[6px]">
            <span />
            <div className="flex text-[calc(10rem/14)] tabular-nums text-muted-foreground">
              {slots.map((s, idx) => {
                const show =
                  idx === 0 ||
                  idx === slots.length - 1 ||
                  (idx % tickEvery === 0 &&
                    idx < slots.length - Math.max(1, Math.floor(tickEvery * 0.5)));
                return (
                  <span key={s.key} className="min-w-0 flex-1 truncate text-center" title={s.key}>
                    {show ? s.label : ''}
                  </span>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function Legend({
  className,
  label,
  pressed,
  onClick,
}: {
  className: string;
  label: string;
  pressed: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-[4px] rounded px-0.5 transition-opacity',
        pressed ? 'opacity-100' : 'opacity-40'
      )}
    >
      <span className={cn('inline-block size-[7px] rounded-[2px]', className)} />
      <span>{label}</span>
    </button>
  );
}

export function MetricToggle({
  value,
  onChange,
}: {
  value: 'tokens' | 'cost';
  onChange: (m: 'tokens' | 'cost') => void;
}) {
  const { t } = useI18n();
  const items: Array<{ id: 'tokens' | 'cost'; label: string }> = [
    { id: 'tokens', label: t('Token') },
    { id: 'cost', label: t('Cost') },
  ];
  return (
    <div className="flex rounded-[6px] bg-muted p-0.5">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => onChange(item.id)}
          className={cn(
            'rounded px-2 py-0.5 text-[calc(11rem/14)] transition-colors',
            value === item.id
              ? 'bg-selection text-selection-foreground'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
