import { useEffect, useMemo, useRef, useState } from 'react';
import { formatTokenCount } from '@/components/chat/contextProjectionLayout';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { type ContextMapClass, type ContextMapKind, tilesOf } from './contextMapTreemap';

const DEFAULT_W = 355;
const MAP_H = 180;

export interface ContextMapViewProps {
  estimate: number;
  capacity: number;
  estimatedWindow?: boolean;
  lastActualInput?: number;
  cacheHitPercent?: number | null;
  classes: ContextMapClass[];
}

function compactNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(n));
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

/**
 * Squarified treemap context composition card modeled directly on ruagent's `ContextMap.tsx`.
 */
export function ContextMapView({
  estimate,
  capacity,
  estimatedWindow = false,
  lastActualInput,
  cacheHitPercent,
  classes,
}: ContextMapViewProps) {
  const { t } = useI18n();
  const mapRef = useRef<HTMLDivElement>(null);
  const [mapWidth, setMapWidth] = useState(DEFAULT_W);
  const [hoverKind, setHoverKind] = useState<ContextMapKind | null>(null);
  const [pinnedKind, setPinnedKind] = useState<ContextMapKind | null>(null);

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

  const positiveClasses = useMemo(
    () => classes.filter((c) => c.tokens > 0).sort((a, b) => b.tokens - a.tokens),
    [classes]
  );
  const totalUsed = Math.max(
    estimate,
    positiveClasses.reduce((s, c) => s + c.tokens, 0)
  );
  const effectiveCapacity = capacity > 0 ? capacity : Math.max(totalUsed, 1);
  const tiles = useMemo(
    () => tilesOf(positiveClasses, totalUsed, effectiveCapacity, mapWidth, MAP_H),
    [positiveClasses, totalUsed, effectiveCapacity, mapWidth]
  );

  const activeKind = hoverKind ?? pinnedKind;
  const usedRatio = effectiveCapacity > 0 ? totalUsed / effectiveCapacity : 0;
  const usedPct = Math.min(100, Math.max(0, usedRatio * 100));
  const zoneClass =
    usedRatio >= 0.9 ? 'text-destructive' : usedRatio >= 0.7 ? 'text-warning' : 'text-foreground';

  return (
    <div
      className="flex flex-col gap-3 text-[calc(12rem/14)] text-foreground/85"
      data-slot="context-map"
    >
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-[calc(11.5rem/14)] text-muted-foreground">
            {t('Input prediction')}
          </div>
          <div className="flex items-baseline gap-1 whitespace-nowrap">
            <b
              className={cn(
                'font-semibold text-[22px] leading-tight tracking-tight tabular-nums',
                zoneClass
              )}
            >
              {formatTokenCount(totalUsed)}
            </b>
            {capacity > 0 && (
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

        <div className="w-[128px] shrink-0">
          <div className="text-[calc(11.5rem/14)] text-muted-foreground">{t('Cache hit')}</div>
          <b className="font-semibold text-[22px] leading-tight text-foreground tabular-nums">
            {cacheHitPercent === null || cacheHitPercent === undefined
              ? t('Unknown')
              : `${cacheHitPercent}%`}
          </b>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
            <i
              className="block h-full bg-muted-foreground/70"
              style={{
                width: `${Math.min(100, Math.max(0, cacheHitPercent ?? 0))}%`,
              }}
            />
          </div>
        </div>
      </div>

      {/* Occupancy bar with 70% warning and 90% compression ticks */}
      {capacity > 0 && (
        <div className="relative flex h-2 overflow-hidden rounded-full bg-muted">
          <i
            className="h-full transition-[width]"
            style={{ width: `${usedPct}%`, background: 'var(--muted-foreground)' }}
          />
          <i
            aria-hidden
            className="absolute top-0 h-full w-[2px]"
            style={{ left: '70%', background: 'var(--warning)' }}
          />
          <i
            aria-hidden
            className="absolute top-0 h-full w-[2px]"
            style={{ left: '90%', background: 'var(--destructive)' }}
          />
        </div>
      )}

      {/* Squarified Treemap */}
      <div
        ref={mapRef}
        className="relative w-full"
        style={{ height: MAP_H }}
        data-slot="context-map-treemap"
      >
        {tiles.map((tile) => {
          const bare = tile.w < 46 || tile.h < 28;
          const narrow = tile.w < 96;
          const low = !bare && tile.h < 46;
          const tokenColor = tile.free ? 'var(--foreground)' : `var(--cp-map-${tile.kind})`;
          const dimmed = activeKind !== null && (tile.free || tile.kind !== activeKind);
          const pc = (a: number, b: number) => +((a / b) * 100).toFixed(3);
          const freeRoom = Math.max(0, capacity - totalUsed);
          const titleText = tile.free
            ? `${t('Unused')} ${formatTokenCount(freeRoom)} · ${sharePct(freeRoom, effectiveCapacity)}`
            : `${tile.label} · ${formatTokenCount(tile.tokens)} tokens · ${sharePct(tile.tokens, Math.max(totalUsed, 1))}`;
          const subText = tile.free
            ? `${t('Unused')} ${compactNum(freeRoom)} · ${sharePct(freeRoom, effectiveCapacity)}`
            : narrow
              ? compactNum(tile.tokens)
              : `${compactNum(tile.tokens)} · ${sharePct(tile.tokens, Math.max(totalUsed, 1))}`;

          return (
            <button
              key={tile.key}
              type="button"
              title={titleText}
              onPointerEnter={() => setHoverKind(tile.kind ? tile.kind : null)}
              onPointerLeave={() => setHoverKind(null)}
              onClick={() => {
                if (!tile.kind) return;
                setPinnedKind((prev) => (prev === tile.kind ? null : tile.kind || null));
              }}
              className="absolute box-border flex flex-col gap-px overflow-hidden rounded-[7px] text-left transition-opacity"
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
                  className="overflow-hidden text-ellipsis whitespace-nowrap font-medium text-[11.5px] leading-tight"
                  style={{
                    color: tile.free
                      ? 'var(--muted-foreground)'
                      : `color-mix(in srgb, ${tokenColor} 45%, var(--foreground))`,
                  }}
                >
                  {tile.free ? subText : tile.label}
                </b>
              )}
              {!bare && !low && !tile.free && (
                <span
                  className="overflow-hidden text-ellipsis whitespace-nowrap text-[10.5px] leading-tight"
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
      <div className="flex flex-col gap-0.5" onPointerLeave={() => setHoverKind(null)}>
        {positiveClasses.map((entry) => {
          const active = pinnedKind === entry.key;
          return (
            <button
              key={entry.key}
              type="button"
              aria-pressed={active}
              onPointerEnter={() => setHoverKind(entry.key)}
              onClick={() => setPinnedKind((prev) => (prev === entry.key ? null : entry.key))}
              className={cn(
                'flex h-6 items-center gap-2 rounded-[4px] px-1.5 text-left transition-colors hover:bg-muted/70',
                active && 'bg-selection'
              )}
            >
              <Dot kind={entry.key} />
              <span className="min-w-0 flex-1 truncate text-foreground/85">{entry.label}</span>
              <span className="text-muted-foreground tabular-nums">
                {formatTokenCount(entry.tokens)}
              </span>
              <span className="w-12 text-right text-muted-foreground/80 tabular-nums">
                {sharePct(entry.tokens, Math.max(totalUsed, 1))}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
