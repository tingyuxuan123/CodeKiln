import { useEffect, useMemo, useRef, useState } from 'react';
import { formatTokenCount } from '@/components/chat/contextProjectionLayout';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { type ContextMapClass, type ContextMapKind, tilesOf } from './contextMapTreemap';

const DEFAULT_W = 355;
const MAP_H = 180;
const VISIBLE_ROWS = 8;

export interface ContextMapViewProps {
  estimate: number;
  capacity: number;
  estimatedWindow?: boolean;
  lastActualInput?: number;
  cacheHitPercent?: number | null;
  lastCachedRead?: number;
  lastCacheWrite?: number;
  classes: ContextMapClass[];
  series?: number[];
  reconstructed?: boolean;
  warningPercent?: number;
  compressionPercent?: number;
}

function isReported(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function sharePct(part: number, whole: number): string {
  if (whole <= 0) return '0.0%';
  return `${((part / whole) * 100).toFixed(1)}%`;
}

function Dot({ kind }: { kind: ContextMapKind }) {
  return (
    <i
      aria-hidden
      className="inline-block size-2 shrink-0 rounded-full"
      style={{ background: `var(--cp-map-${kind})` }}
    />
  );
}

function PredictionTrend({
  series,
  width,
  reconstructed,
}: {
  series: number[];
  width: number;
  reconstructed?: boolean;
}) {
  const { t } = useI18n();
  const samples = series.filter((n) => Number.isFinite(n) && n >= 0);
  if (samples.length < 2) return null;
  const label = reconstructed
    ? t('Reconstructed input estimates for {{count}} requests', { count: samples.length })
    : t('Input predictions for the last {{count}} requests', { count: samples.length });
  const height = 36;
  const pad = 5;
  const last = samples.length - 1;
  const peak = samples.reduce((max, n) => Math.max(max, n), 1);
  const points = samples.map((value, index) => ({
    value,
    x: pad + (index / last) * (width - 2 * pad),
    y: height - pad - (value / peak) * (height - 2 * pad),
  }));
  const line = points.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return (
    <div className="space-y-1 text-muted-foreground">
      <div>{label}</div>
      <svg role="img" aria-label={label} className="w-full" viewBox={`0 0 ${width} ${height}`}>
        <path
          d={`M${line} L${width - pad},${height} ${pad},${height} Z`}
          fill="var(--usage-accent-soft)"
        />
        <polyline
          points={line}
          fill="none"
          stroke="var(--usage-accent)"
          strokeWidth={1.5}
          strokeLinejoin="round"
        />
        {points.map(({ value, x, y }, index) => (
          <circle
            key={x}
            cx={x}
            cy={y}
            r={index === last ? 3 : 2}
            fill={index === last ? 'var(--background)' : 'var(--usage-accent)'}
            stroke="var(--usage-accent)"
            strokeWidth={index === last ? 1.5 : 0}
          >
            <title>
              {t('Request {{index}}: {{tokens}} predicted input tokens', {
                index: index + 1,
                tokens: formatTokenCount(value),
              })}
            </title>
          </circle>
        ))}
      </svg>
    </div>
  );
}

/**
 * Squarified treemap context composition card modeled directly on ruagent's `ContextMap.tsx`.
 */
export function ContextMapView({
  estimate,
  capacity,
  estimatedWindow = false,
  lastActualInput,
  cacheHitPercent,
  lastCachedRead,
  lastCacheWrite,
  classes,
  series,
  reconstructed,
  warningPercent = 70,
  compressionPercent = 90,
}: ContextMapViewProps) {
  const { t, locale } = useI18n();
  const compact = useMemo(
    () =>
      new Intl.NumberFormat(locale === 'zh' ? 'zh-Hans' : 'en-US', {
        notation: 'compact',
        maximumFractionDigits: 1,
      }),
    [locale]
  );
  const mapRef = useRef<HTMLDivElement>(null);
  const [mapWidth, setMapWidth] = useState(DEFAULT_W);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [pinnedKind, setPinnedKind] = useState<ContextMapKind | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const node = mapRef.current;
    if (!node) return;
    const measure = () => {
      if (node.clientWidth > 0) setMapWidth(node.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const positiveClasses = useMemo(() => classes.filter((c) => c.tokens > 0), [classes]);
  const totalUsed = Math.max(
    estimate,
    positiveClasses.reduce((s, c) => s + c.tokens, 0)
  );
  const hasCapacity = Number.isFinite(capacity) && capacity > 0;
  const effectiveCapacity = hasCapacity ? capacity : totalUsed;
  const tiles = useMemo(
    () => tilesOf(positiveClasses, totalUsed, effectiveCapacity, mapWidth, MAP_H),
    [positiveClasses, totalUsed, effectiveCapacity, mapWidth]
  );

  const selected = positiveClasses.find((entry) => entry.key === pinnedKind);
  const rows = useMemo(
    () =>
      tiles
        .filter((tile) => !selected || tile.kind === selected.key)
        .flatMap((tile) => tile.items.map((item) => ({ item, tile })))
        .sort((a, b) => b.item.tokens - a.item.tokens),
    [tiles, selected]
  );
  const most = rows[0]?.item.tokens ?? 1;
  const toggleKind = (kind: ContextMapKind) => {
    setPinnedKind((prev) => (prev === kind ? null : kind));
    setExpanded(false);
  };
  const highlightEvents = (target: string) => ({
    onPointerEnter: () => setHighlight(target),
    onPointerLeave: () => setHighlight(null),
    onFocus: () => setHighlight(target),
    onBlur: () => setHighlight(null),
  });
  // Resolve row membership against the current layout: resizing can split an aggregate.
  const highlightedTile = highlight
    ? tiles.find(
        (tile) => tile.key === highlight || tile.items.some((item) => item.key === highlight)
      )
    : undefined;
  const highlightedKind =
    highlightedTile?.kind ?? positiveClasses.find((entry) => entry.key === highlight)?.key;
  const activeKind = highlightedKind ?? selected?.key;
  const hasCachePercent = isReported(cacheHitPercent);
  const cacheDetails = [
    isReported(lastCachedRead) &&
      t('Cache read: {{tokens}}', { tokens: formatTokenCount(lastCachedRead) }),
    isReported(lastCacheWrite) &&
      t('Cache created: {{tokens}}', { tokens: formatTokenCount(lastCacheWrite) }),
  ]
    .filter(Boolean)
    .join(' · ');
  const usedPct = hasCapacity ? (totalUsed / capacity) * 100 : 0;
  const zoneClass =
    hasCapacity && usedPct >= compressionPercent
      ? 'text-destructive'
      : hasCapacity && usedPct >= warningPercent
        ? 'text-warning'
        : 'text-foreground';

  return (
    <div
      className="flex min-w-0 flex-col gap-3 text-[calc(12rem/14)] text-foreground/85 tabular-nums"
      data-slot="context-map"
    >
      <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
        <div className="min-w-0 flex-[1_1_7rem]">
          <div className="text-[calc(11.5rem/14)] text-muted-foreground">
            {t('Input prediction')}
          </div>
          <div className="flex flex-wrap items-baseline gap-x-1 whitespace-nowrap">
            <b
              className={cn(
                'font-semibold text-[calc(22rem/14)] leading-tight tracking-tight',
                zoneClass
              )}
            >
              {formatTokenCount(totalUsed)}
            </b>
            {hasCapacity && (
              <span className="text-muted-foreground tabular-nums">
                / {estimatedWindow ? '~' : ''}
                {formatTokenCount(capacity)}
              </span>
            )}
          </div>
          {lastActualInput !== undefined && lastActualInput > 0 && (
            <div className="mt-0.5 text-[calc(11rem/14)] text-muted-foreground tabular-nums">
              {t('Last actual input')} {formatTokenCount(lastActualInput)}
            </div>
          )}
        </div>

        <div className="w-[clamp(7.5rem,36%,128px)] max-w-full shrink-0">
          <div className="text-[calc(11.5rem/14)] text-muted-foreground">
            {t('Last cache read')}
          </div>
          <b className="font-semibold text-[calc(22rem/14)] leading-tight text-foreground">
            {hasCachePercent ? `${cacheHitPercent}%` : t('Unknown')}
          </b>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
            {hasCachePercent && (
              <i
                className="block h-full bg-muted-foreground/70"
                style={{ width: `${Math.min(100, cacheHitPercent)}%` }}
              />
            )}
          </div>
          {cacheDetails && (
            <div className="mt-0.5 wrap-anywhere text-balance text-[calc(11rem/14)] text-muted-foreground">
              {cacheDetails}
            </div>
          )}
        </div>
      </div>

      {hasCapacity && (
        <div className="relative flex h-2 overflow-hidden rounded-full bg-muted">
          <i
            className="h-full transition-[width]"
            style={{ width: `${Math.min(100, usedPct)}%`, background: 'var(--muted-foreground)' }}
          />
          <i
            aria-hidden
            className="absolute top-0 h-full w-[2px]"
            style={{ insetInlineStart: `${warningPercent}%`, background: 'var(--warning)' }}
          />
          <i
            aria-hidden
            className="absolute top-0 h-full w-[2px]"
            style={{ insetInlineStart: `${compressionPercent}%`, background: 'var(--destructive)' }}
          />
        </div>
      )}

      {/* Squarified Treemap */}
      <div
        ref={mapRef}
        className="relative w-full"
        style={{ height: tiles.length ? MAP_H : 0 }}
        data-slot="context-map-treemap"
      >
        {tiles.map((tile) => {
          const bare = tile.w < 46 || tile.h < 28;
          const narrow = tile.w < 96;
          const low = !bare && tile.h < 46;
          const tokenColor = tile.free ? 'var(--foreground)' : `var(--cp-map-${tile.kind})`;
          const dimmed = highlightedTile
            ? tile !== highlightedTile
            : activeKind !== undefined && tile.kind !== activeKind;
          const pc = (a: number, b: number) => +((a / b) * 100).toFixed(3);
          const item = tile.items.length === 1 ? tile.items[0] : undefined;
          const detail =
            tile.key === tile.kind || tile.free
              ? null
              : item
                ? `${item.label}${item.count > 1 ? ` ×${item.count}` : ''}`
                : t('Other items ({{count}})', { count: tile.items.length });
          const share = sharePct(tile.tokens, tile.free ? effectiveCapacity : totalUsed);
          const titleText = tile.free
            ? `${t('Unused')} ${formatTokenCount(tile.tokens)} · ${share}`
            : [
                tile.label,
                detail,
                t('{{count}} tokens', { count: formatTokenCount(tile.tokens) }),
                share,
              ]
                .filter(Boolean)
                .join(' · ');
          const count = compact.format(tile.tokens);
          const name = tile.free ? `${t('Unused')} ${count} · ${share}` : (detail ?? tile.label);
          const subText = narrow ? count : `${count} · ${detail ? tile.label : share}`;

          return (
            <button
              key={tile.key}
              type="button"
              disabled={tile.free}
              title={titleText}
              aria-label={titleText}
              aria-pressed={tile.free ? undefined : selected?.key === tile.kind}
              {...(tile.kind && highlightEvents(tile.key))}
              onClick={() => tile.kind && toggleKind(tile.kind)}
              className="absolute box-border flex flex-col gap-px overflow-hidden rounded-[8px] text-left transition-opacity focus-visible:outline-2 focus-visible:outline-ring"
              style={{
                left: `calc(${pc(tile.x, mapWidth)}% + 1.5px)`,
                top: `calc(${pc(tile.y, MAP_H)}% + 1.5px)`,
                width: `max(0px, calc(${pc(tile.w, mapWidth)}% - 3px))`,
                height: `max(0px, calc(${pc(tile.h, MAP_H)}% - 3px))`,
                padding: bare ? 0 : narrow || low ? '5px 6px' : '7px 9px',
                opacity: dimmed ? 0.38 : 1,
                background: tile.free
                  ? 'repeating-linear-gradient(-45deg, color-mix(in srgb, var(--foreground) 6%, transparent) 0 1px, transparent 1px 6px)'
                  : `color-mix(in srgb, ${tokenColor} ${bare ? 30 : 12}%, var(--panel))`,
                boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${tokenColor} ${tile.free ? 9 : 26}%, transparent)`,
              }}
            >
              {!bare && (
                <b
                  className="max-w-full truncate font-medium text-[calc(11.5rem/14)] leading-tight"
                  style={{
                    color: tile.free
                      ? 'var(--muted-foreground)'
                      : `color-mix(in srgb, ${tokenColor} 45%, var(--foreground))`,
                  }}
                >
                  {name}
                </b>
              )}
              {!bare && !low && !tile.free && (
                <span
                  className="max-w-full truncate text-[calc(11rem/14)] leading-tight"
                  style={{
                    color: `color-mix(in srgb, ${tokenColor} 40%, var(--muted-foreground))`,
                  }}
                >
                  {subText}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Interactive class breakdown list */}
      <div className="flex flex-col gap-0.5">
        {positiveClasses.map((entry) => {
          const active = pinnedKind === entry.key;
          return (
            <button
              key={entry.key}
              type="button"
              aria-pressed={active}
              title={
                active ? t('Clear filters') : t('Show only {{category}}', { category: entry.label })
              }
              {...highlightEvents(entry.key)}
              onClick={() => toggleKind(entry.key)}
              className={cn(
                'flex h-6 items-center gap-2 rounded-[6px] px-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                active
                  ? 'bg-selection text-selection-foreground'
                  : highlightedKind === entry.key && 'bg-accent'
              )}
            >
              <Dot kind={entry.key} />
              <span className="min-w-0 flex-1 truncate text-foreground/85">{entry.label}</span>
              <span className="text-muted-foreground tabular-nums">
                {formatTokenCount(entry.tokens)}
              </span>
              <span className="w-14 shrink-0 text-right text-muted-foreground/80 tabular-nums">
                {sharePct(entry.tokens, Math.max(totalUsed, 1))}
              </span>
            </button>
          );
        })}
      </div>

      {tiles.some((tile) => tile.items.length > 0) && (
        <div className="flex flex-col gap-0.5" data-slot="context-map-items">
          <div className="flex items-center gap-2 text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">
              {selected ? t('Items · {{category}}', { category: selected.label }) : t('Items')}
            </span>
            <span className="shrink-0">{t('Item count: {{count}}', { count: rows.length })}</span>
          </div>
          <ul className="flex flex-col gap-0.5">
            {(expanded ? rows : rows.slice(0, VISIBLE_ROWS)).map(({ item, tile }) => (
              <li
                key={item.key}
                // biome-ignore lint/a11y/noNoninteractiveTabindex: 键盘聚焦与悬停一样定位图块，条目本身不执行筛选。
                tabIndex={0}
                {...highlightEvents(item.key)}
                className={cn(
                  'flex h-6 items-center gap-2 rounded-[6px] px-1.5 focus-visible:outline-2 focus-visible:outline-ring',
                  (highlight === item.kind || highlight === tile.key || highlight === item.key) &&
                    'bg-accent'
                )}
              >
                <Dot kind={item.kind} />
                <span className="min-w-0 flex-1 truncate" title={item.label}>
                  {item.label}
                </span>
                {item.count > 1 && (
                  <span className="shrink-0 text-muted-foreground">×{item.count}</span>
                )}
                <span
                  role="meter"
                  aria-label={`${tile.label} · ${item.label}`}
                  aria-valuemin={0}
                  aria-valuemax={most}
                  aria-valuenow={item.tokens}
                  className="h-1 w-[16%] max-w-14 shrink-0 overflow-hidden rounded-full bg-muted"
                >
                  <i
                    className="block h-full rounded-full"
                    style={{
                      width: `${Math.max(2, (item.tokens / most) * 100)}%`,
                      background: `var(--cp-map-${item.kind})`,
                    }}
                  />
                </span>
                <span className="min-w-14 shrink-0 text-right text-muted-foreground">
                  {formatTokenCount(item.tokens)}
                </span>
              </li>
            ))}
          </ul>
          {rows.length > VISIBLE_ROWS && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((prev) => !prev)}
              className="h-6 self-start rounded-[6px] px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              {expanded ? t('Collapse') : t('Show all items ({{count}})', { count: rows.length })}
            </button>
          )}
        </div>
      )}
      {series && <PredictionTrend series={series} width={mapWidth} reconstructed={reconstructed} />}
    </div>
  );
}
