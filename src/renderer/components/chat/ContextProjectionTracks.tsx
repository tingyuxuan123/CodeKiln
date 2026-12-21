import type { CompressionBlock } from '@shared/contextEngine';
import type {
  ContextClassBytes,
  ContextMapClassKey,
  ContextProjectionPiece,
} from '@shared/contextMemoryIpc';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import {
  formatTokenCount,
  layoutTracks,
  pieceLabel,
  rectForPiece,
  relatedPieces,
  rovingTabIndex,
  summarySplit,
} from './contextProjectionLayout';

const PAD_X = 16;
const LABEL_Y = 22;
const UPPER_Y = 34;
const TRACK_H = 44;
const SUMMARY_OUT = 4;
const WIN_H = 94;
const LOWER_Y = 198;
const LOWER_LABEL_Y = 262;
const SVG_H = 272;
const DIM = 0.28;
const BAND_TOP = 78;
const BAND_BOTTOM = 198;
const STUB_TOP = 166;
const FALLBACK_VIEWPORT = 880;

const CLASS_ORDER: ContextMapClassKey[] = [
  'memory',
  'history',
  'conversation',
  'results',
  'runtime',
];

const CLASS_LABEL: Record<ContextMapClassKey, string> = {
  memory: 'Memory',
  history: 'History & summary',
  conversation: 'Conversation',
  results: 'Tool results',
  runtime: 'Runtime & wrapper',
};

const radius = (w: number) => Math.min(7, Math.max(3, w / 4));
const fits = (text: string, w: number) => w >= 16 + 6.6 * text.length;

function dominantKey(classes: ContextClassBytes[]): ContextMapClassKey | null {
  let best: ContextMapClassKey | null = null;
  let bytes = 0;
  for (const entry of classes) {
    if (entry.bytes > bytes) {
      bytes = entry.bytes;
      best = entry.key;
    }
  }
  return best;
}

const bandPath = (tl: number, tr: number, bl: number, br: number, yT: number, yB: number) => {
  const yM = (yT + yB) / 2;
  return `M${tl},${yT} C${tl},${yM} ${bl},${yM} ${bl},${yB} L${br},${yB} C${br},${yM} ${tr},${yM} ${tr},${yT} Z`;
};

function Segments({
  x,
  y,
  w,
  h,
  classes,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  classes: ContextClassBytes[];
}) {
  const positive = classes.filter((entry) => entry.bytes > 0);
  const total = positive.reduce((sum, entry) => sum + entry.bytes, 0);
  if (total <= 0) return null;
  let offset = 0;
  return (
    <>
      {positive.map((entry, index) => {
        const width = index === positive.length - 1 ? w - offset : (entry.bytes / total) * w;
        const rect = (
          <rect
            key={entry.key}
            x={x + offset}
            y={y}
            width={Math.max(0, width)}
            height={h}
            style={{
              fill: `color-mix(in srgb, var(--cp-map-${entry.key}) var(--cp-tint), var(--panel))`,
            }}
          />
        );
        offset += width;
        return rect;
      })}
    </>
  );
}

function scrollEdges(node: HTMLDivElement): { atStart: boolean; atEnd: boolean } {
  return {
    atStart: node.scrollLeft <= 1,
    atEnd: node.scrollLeft + node.clientWidth >= node.scrollWidth - 1,
  };
}

export function ContextProjectionTracks({
  pieces,
  blocks,
  selectedIndex,
  onSelectPiece,
}: {
  pieces: ContextProjectionPiece[];
  blocks: CompressionBlock[];
  selectedIndex: number;
  onSelectPiece: (pieceIndex: number) => void;
}) {
  const { t } = useI18n();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const scrollerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState(0);
  const [hovered, setHovered] = useState<number | null>(null);
  const [focusedChip, setFocusedChip] = useState<number | null>(null);
  const [roving, setRoving] = useState<number | null>(null);
  const [edges, setEdges] = useState({ atStart: true, atEnd: true });
  const modality = useRef<'keyboard' | 'pointer'>('pointer');

  useEffect(() => {
    const toKeyboard = () => {
      modality.current = 'keyboard';
    };
    const toPointer = () => {
      modality.current = 'pointer';
    };
    window.addEventListener('keydown', toKeyboard, true);
    window.addEventListener('pointerdown', toPointer, true);
    return () => {
      window.removeEventListener('keydown', toKeyboard, true);
      window.removeEventListener('pointerdown', toPointer, true);
    };
  }, []);

  useEffect(() => {
    const node = scrollerRef.current;
    if (!node) return;
    const measure = () => {
      setViewport(node.clientWidth);
      setEdges(scrollEdges(node));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const effectiveViewport = viewport > 0 ? viewport : FALLBACK_VIEWPORT;
  const layout = useMemo(
    () => layoutTracks(pieces, Math.max(120, effectiveViewport - 2 * PAD_X - 1)),
    [pieces, effectiveViewport]
  );
  const svgWidth = Math.max(effectiveViewport, Math.ceil(layout.contentWidth + 2 * PAD_X));
  const overflow = svgWidth > effectiveViewport + 1;

  useEffect(() => {
    const node = scrollerRef.current;
    if (!node) return;
    // Re-sync fade edges when content width or viewport changes.
    void svgWidth;
    void viewport;
    const next = scrollEdges(node);
    setEdges((prev) => (prev.atStart === next.atStart && prev.atEnd === next.atEnd ? prev : next));
  }, [svgWidth, viewport]);

  const blockById = useMemo(
    () => new Map<string, CompressionBlock>(blocks.map((block) => [block.id, block])),
    [blocks]
  );

  const active = hovered ?? focusedChip;
  const hot = useMemo(() => {
    if (active !== null) return relatedPieces(pieces, active);
    if (selectedIndex >= 0 && selectedIndex < pieces.length) {
      return relatedPieces(pieces, selectedIndex);
    }
    return null;
  }, [active, selectedIndex, pieces]);

  const dimmed = (index: number) => hot !== null && !hot.has(index);

  useEffect(() => {
    const node = scrollerRef.current;
    if (!node) return;
    const target = focusedChip ?? (selectedIndex >= 0 ? selectedIndex : null);
    if (target === null) return;
    const rect = rectForPiece(layout, target);
    if (!rect) return;
    const x = PAD_X + rect.x;
    const viewLeft = node.scrollLeft;
    const viewRight = viewLeft + node.clientWidth;
    if (viewRight <= viewLeft || (x >= viewLeft && x + rect.width <= viewRight)) return;
    node.scrollTo?.({ left: Math.max(0, x - 48) });
  }, [selectedIndex, focusedChip, layout]);

  const rovingIndex = rovingTabIndex(roving, Math.max(0, selectedIndex), pieces.length);
  const hasCompressed = pieces.some((piece) => piece.blockId !== null);

  const presentClasses = useMemo(() => {
    const seen = new Set<ContextMapClassKey>();
    for (const piece of pieces) {
      for (const c of piece.rawClasses) seen.add(c.key);
      for (const c of piece.projectedClasses) seen.add(c.key);
    }
    return CLASS_ORDER.filter((key) => seen.has(key));
  }, [pieces]);

  const pieceTooltip = (piece: ContextProjectionPiece) => {
    const block = piece.blockId ? blockById.get(piece.blockId) : undefined;
    const head = piece.blockId
      ? `${pieceLabel(piece, t)} ${block ? `${piece.blockId}「${block.topic}」` : piece.blockId}`
      : pieceLabel(piece, t);
    const body =
      piece.blockId || piece.rawTokens !== piece.projectedTokens
        ? `${t('Raw history')} ~${formatTokenCount(piece.rawTokens)} → ${t('Projected history')} ~${formatTokenCount(piece.projectedTokens)} tokens`
        : `~${formatTokenCount(piece.rawTokens)} tokens`;
    const lines = [head, body];
    if (piece.protectedRef)
      lines.push(`${t('Latest user message protected')} · ${piece.protectedRef}`);
    if (piece.pendingCalls) lines.push(`${t('Pending tool calls')} · ${piece.pendingCalls}`);
    return lines.join('\n');
  };

  const markers = (piece: ContextProjectionPiece, right: number, top: number, width: number) => {
    if (width < 20) return null;
    return (
      <g pointerEvents="none">
        {piece.protectedRef && (
          <circle
            data-projection-marker="protected"
            cx={right - 8}
            cy={top + 8}
            r={2.5}
            fill="var(--foreground)"
          />
        )}
        {piece.pendingCalls > 0 && (
          <circle
            data-projection-marker="pending"
            cx={right - (piece.protectedRef ? 16 : 8)}
            cy={top + 8}
            r={2.5}
            fill="none"
            stroke="var(--muted-foreground)"
            strokeWidth={1.25}
          />
        )}
      </g>
    );
  };

  const mask = overflow
    ? `linear-gradient(to right, ${edges.atStart ? 'black' : 'transparent'} 0, black 24px, black calc(100% - 24px), ${edges.atEnd ? 'black' : 'transparent'} 100%)`
    : undefined;

  const bands: Array<{ index: number; d: string; gradient: string; dimmed: boolean }> = [];
  pieces.forEach((piece, index) => {
    const upper = layout.upper.rects.find((rect) => rect.piece === index);
    const lower = layout.lower.rects.find((rect) => rect.piece === index);
    if (!lower) return;
    const lx = PAD_X + lower.x;
    const lr = lx + lower.width;
    const ux = upper ? PAD_X + upper.x : null;
    const ur = upper ? PAD_X + upper.x + upper.width : null;
    if (!piece.blockId) {
      if (ux === null || ur === null) return;
      bands.push({
        index,
        d: bandPath(ux, ur, lx, lr, BAND_TOP, BAND_BOTTOM),
        gradient: hot?.has(index) ? 'band-hot' : 'band',
        dimmed: dimmed(index),
      });
    } else if (piece.hasSummary) {
      if (ux === null || ur === null) return;
      bands.push({
        index,
        d: bandPath(ux, ur, lx, lr, BAND_TOP, BAND_BOTTOM),
        gradient: hot?.has(index) ? 'funnel-hot' : 'funnel',
        dimmed: dimmed(index),
      });
    } else if (piece.projectedTokens > 0) {
      if (ux === null || ur === null) return;
      bands.push({
        index,
        d: bandPath(ux, ur, lx, lr, BAND_TOP, BAND_BOTTOM),
        gradient: hot?.has(index) ? 'funnel-hot' : 'funnel-soft',
        dimmed: dimmed(index),
      });
    } else {
      const inset = 0.18 * lower.width;
      bands.push({
        index,
        d: bandPath(lx + inset, lr - inset, lx, lr, STUB_TOP, BAND_BOTTOM),
        gradient: 'stub',
        dimmed: dimmed(index),
      });
    }
  });

  const interaction = (index: number) => ({
    onMouseEnter: () => setHovered(index),
    onMouseLeave: () => setHovered(null),
    onClick: () => {
      setRoving(index);
      toolbarRef.current?.querySelectorAll('button')[index]?.focus({ preventScroll: true });
      onSelectPiece(index);
    },
  });

  const tintedRect = (
    key: string,
    clipId: string,
    x: number,
    y: number,
    w: number,
    h: number,
    classes: ContextClassBytes[],
    historyEdge: boolean,
    showHot: boolean
  ) => {
    const r = radius(w);
    const total = classes.reduce((sum, entry) => sum + entry.bytes, 0);
    const dom = dominantKey(classes);
    const edge = historyEdge
      ? 'color-mix(in srgb, var(--cp-map-history) 55%, transparent)'
      : dom
        ? `color-mix(in srgb, var(--cp-map-${dom}) var(--cp-edge), transparent)`
        : 'var(--border)';
    return (
      <g key={key}>
        <clipPath id={clipId}>
          <rect x={x} y={y} width={w} height={h} rx={r} />
        </clipPath>
        {total > 0 ? (
          <g clipPath={`url(#${clipId})`}>
            <Segments x={x} y={y} w={w} h={h} classes={classes} />
          </g>
        ) : (
          <rect x={x} y={y} width={w} height={h} rx={r} style={{ fill: 'var(--muted)' }} />
        )}
        <rect
          x={x + 0.5}
          y={y + 0.5}
          width={Math.max(0, w - 1)}
          height={Math.max(0, h - 1)}
          rx={Math.max(0, r - 0.5)}
          fill="none"
          style={{ stroke: total > 0 ? edge : 'var(--border)' }}
          strokeWidth={1}
        />
        {showHot && (
          <rect
            x={x + 0.5}
            y={y + 0.5}
            width={Math.max(0, w - 1)}
            height={Math.max(0, h - 1)}
            rx={Math.max(0, r - 0.5)}
            fill="none"
            style={{ stroke: 'color-mix(in srgb, var(--foreground) 40%, transparent)' }}
            strokeWidth={1}
          />
        )}
      </g>
    );
  };

  const selectionRing = (x: number, y: number, w: number, h: number) => (
    <rect
      x={x - 2.75}
      y={y - 2.75}
      width={w + 5.5}
      height={h + 5.5}
      rx={radius(w) + 2.75}
      fill="none"
      style={{ stroke: 'var(--foreground)' }}
      strokeWidth={1.5}
    />
  );

  const focusRing = (x: number, y: number, w: number, h: number) => (
    <rect
      x={x - 4.5}
      y={y - 4.5}
      width={w + 9}
      height={h + 9}
      rx={radius(w) + 4.5}
      fill="none"
      style={{ stroke: 'color-mix(in oklab, var(--ring) 55%, transparent)' }}
      strokeWidth={2}
    />
  );

  return (
    <div className="mt-5" data-slot="projection-tracks">
      <div
        ref={scrollerRef}
        role="img"
        aria-label={t('Projection canvas')}
        data-overflow={overflow ? 'true' : 'false'}
        className="overflow-x-auto overflow-y-hidden"
        style={{ maskImage: mask, WebkitMaskImage: mask }}
        onScroll={() => {
          const node = scrollerRef.current;
          if (!node) return;
          const next = scrollEdges(node);
          setEdges((prev) =>
            prev.atStart === next.atStart && prev.atEnd === next.atEnd ? prev : next
          );
        }}
      >
        <svg
          width={svgWidth}
          height={SVG_H}
          className="block"
          role="img"
          aria-label={t('Projection canvas')}
        >
          <defs>
            <linearGradient
              id={`${uid}-band`}
              gradientUnits="userSpaceOnUse"
              x1={0}
              x2={0}
              y1={BAND_TOP}
              y2={BAND_BOTTOM}
            >
              <stop
                offset={0}
                style={{ stopColor: 'var(--foreground)', stopOpacity: 'var(--cp-band-end)' }}
              />
              <stop
                offset={0.5}
                style={{ stopColor: 'var(--foreground)', stopOpacity: 'var(--cp-band-mid)' }}
              />
              <stop
                offset={1}
                style={{ stopColor: 'var(--foreground)', stopOpacity: 'var(--cp-band-end)' }}
              />
            </linearGradient>
            <linearGradient
              id={`${uid}-band-hot`}
              gradientUnits="userSpaceOnUse"
              x1={0}
              x2={0}
              y1={BAND_TOP}
              y2={BAND_BOTTOM}
            >
              <stop
                offset={0}
                style={{ stopColor: 'var(--foreground)', stopOpacity: 'var(--cp-band-hot-end)' }}
              />
              <stop
                offset={0.5}
                style={{ stopColor: 'var(--foreground)', stopOpacity: 'var(--cp-band-hot-mid)' }}
              />
              <stop
                offset={1}
                style={{ stopColor: 'var(--foreground)', stopOpacity: 'var(--cp-band-hot-end)' }}
              />
            </linearGradient>
            <linearGradient
              id={`${uid}-funnel`}
              gradientUnits="userSpaceOnUse"
              x1={0}
              x2={0}
              y1={BAND_TOP}
              y2={BAND_BOTTOM}
            >
              <stop
                offset={0}
                style={{ stopColor: 'var(--cp-map-history)', stopOpacity: 'var(--cp-funnel-top)' }}
              />
              <stop
                offset={1}
                style={{
                  stopColor: 'var(--cp-map-history)',
                  stopOpacity: 'var(--cp-funnel-bottom)',
                }}
              />
            </linearGradient>
            <linearGradient
              id={`${uid}-funnel-hot`}
              gradientUnits="userSpaceOnUse"
              x1={0}
              x2={0}
              y1={BAND_TOP}
              y2={BAND_BOTTOM}
            >
              <stop
                offset={0}
                style={{
                  stopColor: 'var(--cp-map-history)',
                  stopOpacity: 'var(--cp-funnel-hot-top)',
                }}
              />
              <stop
                offset={1}
                style={{
                  stopColor: 'var(--cp-map-history)',
                  stopOpacity: 'var(--cp-funnel-hot-bottom)',
                }}
              />
            </linearGradient>
            <linearGradient
              id={`${uid}-funnel-soft`}
              gradientUnits="userSpaceOnUse"
              x1={0}
              x2={0}
              y1={BAND_TOP}
              y2={BAND_BOTTOM}
            >
              <stop
                offset={0}
                style={{ stopColor: 'var(--cp-map-history)', stopOpacity: 'var(--cp-soft-top)' }}
              />
              <stop
                offset={1}
                style={{
                  stopColor: 'var(--cp-map-history)',
                  stopOpacity: 'var(--cp-soft-bottom)',
                }}
              />
            </linearGradient>
            <linearGradient
              id={`${uid}-stub`}
              gradientUnits="userSpaceOnUse"
              x1={0}
              x2={0}
              y1={STUB_TOP}
              y2={BAND_BOTTOM}
            >
              <stop offset={0} style={{ stopColor: 'var(--cp-map-history)', stopOpacity: 0 }} />
              <stop
                offset={1}
                style={{ stopColor: 'var(--cp-map-history)', stopOpacity: 'var(--cp-stub)' }}
              />
            </linearGradient>
          </defs>

          {/* Upper track recessed plate */}
          <rect
            x={0}
            y={0}
            width={svgWidth}
            height={WIN_H}
            rx={14}
            style={{ fill: 'var(--shell)' }}
          />
          <text
            x={PAD_X}
            y={LABEL_Y}
            fontSize={12}
            fontWeight={500}
            style={{ fill: 'var(--muted-foreground)', pointerEvents: 'none' }}
          >
            {t('Projected history')}
          </text>

          {/* Flowing Bezier ribbons */}
          {bands.map((entry) => (
            <path
              key={entry.index}
              d={entry.d}
              fill={`url(#${uid}-${entry.gradient})`}
              style={{
                opacity: entry.dimmed ? DIM : undefined,
                transition: 'opacity 120ms ease',
              }}
              {...interaction(entry.index)}
            >
              <title>{pieceTooltip(pieces[entry.index])}</title>
            </path>
          ))}

          {/* Upper track pieces */}
          {pieces.map((piece, index) => {
            const upper = layout.upper.rects.find((rect) => rect.piece === index);
            if (!upper) return null;
            const ux = PAD_X + upper.x;
            const uw = upper.width;
            const classes = piece.projectedClasses;
            const totalBytes = classes.reduce((sum, entry) => sum + entry.bytes, 0);
            const isSelected = index === selectedIndex;
            const isHot = hot?.has(index) === true;
            const label = pieceLabel(piece, t);
            const shapes = [];
            if (piece.hasSummary) {
              const historyBytes = classes
                .filter((entry) => entry.key === 'history')
                .reduce((sum, entry) => sum + entry.bytes, 0);
              const kept = classes.filter((entry) => entry.key !== 'history' && entry.bytes > 0);
              const split = summarySplit(uw, historyBytes, totalBytes);
              const summaryW = split.summaryW;
              shapes.push(
                <g key="summary">
                  <rect
                    x={ux}
                    y={UPPER_Y - SUMMARY_OUT}
                    width={summaryW}
                    height={TRACK_H + 2 * SUMMARY_OUT}
                    rx={radius(summaryW)}
                    style={{ fill: 'var(--cp-map-history)' }}
                  />
                  {isHot && (
                    <rect
                      x={ux + 0.5}
                      y={UPPER_Y - SUMMARY_OUT + 0.5}
                      width={Math.max(0, summaryW - 1)}
                      height={Math.max(0, TRACK_H + 2 * SUMMARY_OUT - 1)}
                      rx={Math.max(0, radius(summaryW) - 0.5)}
                      fill="none"
                      style={{ stroke: 'color-mix(in srgb, var(--foreground) 40%, transparent)' }}
                      strokeWidth={1}
                    />
                  )}
                  {fits(piece.blockId ?? '', summaryW) && (
                    <text
                      x={ux + 9}
                      y={60}
                      fontSize={11}
                      fontWeight={500}
                      style={{
                        fill: 'var(--background)',
                        pointerEvents: 'none',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {piece.blockId}
                    </text>
                  )}
                </g>
              );
              if (split.keptW > 0) {
                shapes.push(
                  tintedRect(
                    'kept',
                    `${uid}-u${index}k`,
                    ux + summaryW + 2,
                    UPPER_Y,
                    split.keptW,
                    TRACK_H,
                    kept,
                    true,
                    isHot
                  )
                );
              }
            } else {
              shapes.push(
                tintedRect(
                  'piece',
                  `${uid}-u${index}`,
                  ux,
                  UPPER_Y,
                  uw,
                  TRACK_H,
                  classes,
                  piece.blockId !== null,
                  isHot
                )
              );
              if (fits(label, uw)) {
                const dom = dominantKey(classes);
                shapes.push(
                  <text
                    key="label"
                    x={ux + 9}
                    y={60}
                    fontSize={11}
                    style={{
                      fill: dom
                        ? `color-mix(in srgb, var(--cp-map-${dom}) 50%, var(--foreground))`
                        : 'var(--muted-foreground)',
                      pointerEvents: 'none',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {label}
                  </text>
                );
              }
            }
            return (
              <g
                key={piece.index}
                style={{
                  opacity: dimmed(index) ? DIM : undefined,
                  transition: 'opacity 120ms ease',
                }}
                {...interaction(index)}
              >
                <title>{pieceTooltip(piece)}</title>
                {shapes}
                {markers(piece, ux + uw, UPPER_Y, uw)}
                {isSelected &&
                  (piece.hasSummary
                    ? selectionRing(ux, UPPER_Y - SUMMARY_OUT, uw, TRACK_H + 2 * SUMMARY_OUT)
                    : selectionRing(ux, UPPER_Y, uw, TRACK_H))}
                {focusedChip === index &&
                  (piece.hasSummary
                    ? focusRing(ux, UPPER_Y - SUMMARY_OUT, uw, TRACK_H + 2 * SUMMARY_OUT)
                    : focusRing(ux, UPPER_Y, uw, TRACK_H))}
              </g>
            );
          })}

          {/* Lower track pieces */}
          {pieces.map((piece, index) => {
            const lower = layout.lower.rects.find((rect) => rect.piece === index);
            if (!lower) return null;
            const lx = PAD_X + lower.x;
            const lw = lower.width;
            const compressed = piece.blockId !== null;
            const isSelected = index === selectedIndex;
            const isHot = hot?.has(index) === true;
            const label = pieceLabel(piece, t);
            return (
              <g
                key={piece.index}
                style={{
                  opacity: dimmed(index) ? DIM : undefined,
                  transition: 'opacity 120ms ease',
                }}
                {...interaction(index)}
              >
                <title>{pieceTooltip(piece)}</title>
                {compressed ? (
                  <>
                    <g style={{ opacity: 'var(--cp-collapsed)' }}>
                      {tintedRect(
                        'piece',
                        `${uid}-l${index}`,
                        lx,
                        LOWER_Y,
                        lw,
                        TRACK_H,
                        piece.rawClasses,
                        false,
                        isHot
                      )}
                    </g>
                    <rect
                      x={lx + 0.5}
                      y={LOWER_Y + 0.5}
                      width={Math.max(0, lw - 1)}
                      height={Math.max(0, TRACK_H - 1)}
                      rx={Math.max(0, radius(lw) - 0.5)}
                      fill="none"
                      style={{ stroke: 'var(--muted-foreground)' }}
                      strokeWidth={1}
                      strokeDasharray="3 3"
                    />
                    {fits(label, lw) && (
                      <text
                        x={lx + 9}
                        y={224}
                        fontSize={11}
                        style={{
                          fill: 'var(--muted-foreground)',
                          pointerEvents: 'none',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {label}
                      </text>
                    )}
                  </>
                ) : (
                  tintedRect(
                    'piece',
                    `${uid}-l${index}`,
                    lx,
                    LOWER_Y,
                    lw,
                    TRACK_H,
                    piece.rawClasses,
                    false,
                    isHot
                  )
                )}
                {markers(piece, lx + lw, LOWER_Y, lw)}
                {isSelected && selectionRing(lx, LOWER_Y, lw, TRACK_H)}
                {focusedChip === index && focusRing(lx, LOWER_Y, lw, TRACK_H)}
              </g>
            );
          })}

          <text
            x={PAD_X}
            y={LOWER_LABEL_Y}
            fontSize={12}
            fontWeight={500}
            style={{ fill: 'var(--muted-foreground)', pointerEvents: 'none' }}
          >
            {t('Raw history')}
          </text>
        </svg>
      </div>

      {/* Legend */}
      {(presentClasses.length > 0 || hasCompressed) && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[calc(11.5rem/14)] text-muted-foreground">
          {presentClasses.map((key) => (
            <span key={key} className="inline-flex items-center gap-1.5">
              <i
                className="inline-block size-2 rounded-full"
                style={{ background: `var(--cp-map-${key})` }}
              />
              {t(CLASS_LABEL[key])}
            </span>
          ))}
          {hasCompressed && (
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block h-2 w-3.5 rounded-[2px] border border-muted-foreground/70 border-dashed" />
              {t('Collapsed original')}
            </span>
          )}
          {pieces.some((piece) => piece.protectedRef) && (
            <span className="inline-flex items-center gap-1.5">
              <i className="size-1.5 rounded-full bg-foreground" />
              {t('Latest user message protected')}
            </span>
          )}
          {pieces.some((piece) => piece.pendingCalls > 0) && (
            <span className="inline-flex items-center gap-1.5">
              <i className="size-1.5 rounded-full border border-muted-foreground" />
              {t('Pending tool calls')}
            </span>
          )}
        </div>
      )}

      {/* Horizontal keyboard-navigable piece toolbar */}
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label={t('Pieces')}
        className="mt-4 flex items-center gap-1 overflow-x-auto pb-1"
      >
        <span aria-hidden className="mr-1 shrink-0 text-[calc(11.5rem/14)] text-muted-foreground">
          {t('Pieces')}
        </span>
        {pieces.map((piece, index) => {
          const isSelected = index === selectedIndex;
          const compressed = piece.blockId !== null;
          const dom = dominantKey(piece.nativeSummary ? piece.projectedClasses : piece.rawClasses);
          const dotStyle = compressed
            ? piece.projectedTokens > 0
              ? { background: 'var(--cp-map-history)' }
              : { boxShadow: 'inset 0 0 0 1.5px var(--cp-map-history)' }
            : { background: dom ? `var(--cp-map-${dom})` : 'var(--muted-foreground)' };
          return (
            <button
              key={piece.index}
              type="button"
              data-projection-piece={piece.index}
              title={pieceTooltip(piece)}
              aria-label={pieceTooltip(piece)}
              aria-pressed={isSelected}
              tabIndex={rovingIndex === index ? 0 : -1}
              className={cn(
                'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[5px] px-2 text-[calc(11.5rem/14)] tabular-nums transition-colors',
                isSelected
                  ? 'bg-selection font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              )}
              onClick={() => onSelectPiece(index)}
              onFocus={() => {
                if (modality.current === 'keyboard') setFocusedChip(index);
              }}
              onBlur={() => setFocusedChip((prev) => (prev === index ? null : prev))}
              onMouseEnter={() => setHovered(index)}
              onMouseLeave={() => setHovered(null)}
              onKeyDown={(event) => {
                let target: number | null = null;
                if (event.key === 'ArrowLeft') target = Math.max(0, index - 1);
                else if (event.key === 'ArrowRight')
                  target = Math.min(pieces.length - 1, index + 1);
                else if (event.key === 'Home') target = 0;
                else if (event.key === 'End') target = pieces.length - 1;
                if (target === null) return;
                event.preventDefault();
                setRoving(target);
                setFocusedChip(target);
                const bar = toolbarRef.current;
                const chip = bar?.querySelectorAll('button')[target];
                chip?.focus({ preventScroll: true });
                if (bar && chip) {
                  const barRect = bar.getBoundingClientRect();
                  const chipRect = chip.getBoundingClientRect();
                  if (chipRect.left < barRect.left) {
                    bar.scrollTo({ left: bar.scrollLeft - (barRect.left - chipRect.left) });
                  } else if (chipRect.right > barRect.right) {
                    bar.scrollTo({ left: bar.scrollLeft + (chipRect.right - barRect.right) });
                  }
                }
              }}
            >
              <i className="inline-block size-2 shrink-0 rounded-full" style={dotStyle} />
              {pieceLabel(piece, t)}
            </button>
          );
        })}
      </div>
    </div>
  );
}
