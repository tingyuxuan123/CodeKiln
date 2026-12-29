// Adapted from Open-Vetta (Apache-2.0): SwarmHiveView.tsx
import type { SwarmPostSnapshot, SwarmViewSnapshot, SwarmWorkerSnapshot } from '@shared/swarm';
import {
  type CSSProperties,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import {
  CELL_GAP,
  calloutCurve,
  type HexCoord,
  hexAdjacent,
  hexCenter,
  hexPath,
  hiveCell,
  hiveRingOf,
  type Point,
} from './hiveGeometry';
import { PixelBee } from './PixelBee';
import { type BeeState, SWARM_COORDINATOR_COLOR, swarmWorkerColor } from './pixelBeeData';
import { SwarmWorkerModel } from './SwarmWorkerModel';
import {
  coordinatorBeeState,
  describeVisibleState,
  formatSwarmCost,
  workerBeeState,
} from './swarmHelpers';
import './swarm.css';

const R = 40;
const CELL_W = R * Math.sqrt(3);
const CELL_H = 2 * R;
const PITCH = R * CELL_GAP;
const CELL_R = PITCH - 1.9;
const CORNER = 6;
const CELL_SHAPE = hexPath(0, 0, CELL_R, CORNER);
const CELL_OUTLINE = hexPath(0, 0, CELL_R - 1, CORNER);
const CELL_BEVEL = hexPath(0, 0, CELL_R - 3, CORNER - 1);
const SELECTED_OUTLINE = hexPath(0, 0, CELL_R + 3.5, CORNER + 1);
const CALLOUT_OUTLINE = hexPath(0, 0, CELL_R + 2.5, CORNER + 1);
const MARGIN = 24;
const BUBBLE_GAP = 20;
const BUBBLE_SPACE = 48; // 最大界面字号下的一行气泡，含顶部留白。
const SWARM_BUBBLE_MS = 6_000;
const BUBBLE_FADE_MS = 300;
const DEFAULT_SIZE = { width: 400, height: 420 } as const;

type CellBorder = 'solid-own' | 'dashed-own' | 'solid-danger' | 'dashed-muted' | 'none';

function hiveCellBorder(state: BeeState): CellBorder {
  switch (state) {
    case 'working':
      return 'solid-own';
    case 'waiting':
      return 'dashed-own';
    case 'blocked':
      return 'solid-danger';
    case 'queued':
      return 'dashed-muted';
    default:
      return 'none';
  }
}

function borderStroke(
  border: CellBorder,
  color: string
): { stroke: string; strokeWidth: number; dash?: string } | null {
  switch (border) {
    case 'solid-own':
      return { stroke: color, strokeWidth: 2 };
    case 'dashed-own':
      return { stroke: color, strokeWidth: 1.6, dash: '4 4' };
    case 'solid-danger':
      return { stroke: 'var(--destructive)', strokeWidth: 2 };
    case 'dashed-muted':
      return { stroke: 'var(--muted-foreground)', strokeWidth: 1.4, dash: '3 4' };
    case 'none':
      return null;
  }
}

interface HiveMember {
  readonly id: string;
  readonly coord: HexCoord;
  readonly color: string;
  readonly state: BeeState;
  readonly worker: SwarmWorkerSnapshot | null;
}

function useElementSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState<{ width: number; height: number }>(DEFAULT_SIZE);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setSize({ width, height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

interface Bubble {
  readonly seq: number;
  readonly from: string;
  readonly text: string;
  readonly question: boolean;
  readonly leaving: boolean;
}

function useLatestBubble(posts: readonly SwarmPostSnapshot[]): Bubble | null {
  let latest: Extract<SwarmPostSnapshot, { kind: 'message' }> | undefined;
  for (let i = posts.length - 1; i >= 0; i -= 1) {
    const p = posts[i]!;
    if (p.kind === 'message' && p.text.trim()) {
      latest = p;
      break;
    }
  }
  const seq = latest?.seq ?? null;
  const from = latest?.from ?? '';
  const firstLine = latest?.text.split('\n').find((line) => line.trim().length > 0) ?? '';
  const question = latest?.intent === 'question';
  const seenSeq = useRef<number | null>(seq);
  const [bubble, setBubble] = useState<Bubble | null>(null);

  useEffect(() => {
    if (seq === null || seq === seenSeq.current) return;
    seenSeq.current = seq;
    setBubble({ seq, from, text: firstLine, question, leaving: false });
    const fade = window.setTimeout(
      () => setBubble((cur) => (cur?.seq === seq ? { ...cur, leaving: true } : cur)),
      SWARM_BUBBLE_MS
    );
    const remove = window.setTimeout(
      () => setBubble((cur) => (cur?.seq === seq ? null : cur)),
      SWARM_BUBBLE_MS + BUBBLE_FADE_MS
    );
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(remove);
    };
  }, [seq, from, firstLine, question]);

  return bubble;
}

export interface SwarmHiveViewProps {
  readonly view: SwarmViewSnapshot;
  readonly posts: readonly SwarmPostSnapshot[];
  readonly selectedId: string | null;
  readonly onSelectMember: (id: string) => void;
  readonly onOpenMember: (id: string) => void;
  readonly className?: string;
}

export function SwarmHiveView({
  view,
  posts,
  selectedId,
  onSelectMember,
  onOpenMember,
  className,
}: SwarmHiveViewProps) {
  const { t } = useI18n();
  const paneRef = useRef<HTMLDivElement>(null);
  const clipPrefix = useId();
  const size = useElementSize(paneRef);
  const bubble = useLatestBubble(posts);
  const paused = view.paused;
  const ended = view.ended;

  const members = useMemo<HiveMember[]>(() => {
    const list: HiveMember[] = [
      {
        id: 'coordinator',
        coord: { q: 0, r: 0 },
        color: SWARM_COORDINATOR_COLOR,
        state: coordinatorBeeState(view),
        worker: null,
      },
    ];
    for (const w of view.workers) {
      if (w.retired && !ended) continue;
      list.push({
        id: w.name,
        coord: hiveCell(w.hiveSlot),
        color: swarmWorkerColor(w.colorIndex),
        state: workerBeeState(w, paused),
        worker: w,
      });
    }
    return list;
  }, [view, paused, ended]);

  const byId = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const lastSlot = view.workers.reduce((max, w) => Math.max(max, w.hiveSlot), -1);
  const rings = Math.max(2, lastSlot < 0 ? 0 : hiveRingOf(lastSlot));
  const needW = (2 * rings + 1) * CELL_W * 1.08 + 2 * MARGIN;
  const needH = (rings * 3 + 2) * R * 1.08 + 2 * MARGIN;
  // 按实际最上排给消息留白。空间紧张时先把蜂巢向下移，不随消息出现或消失跳动。
  const topExtent = R - Math.min(...members.map(({ coord }) => hexCenter(coord, R).y));
  const headroom = Math.min(BUBBLE_SPACE + BUBBLE_GAP, size.height / 2);
  const scale = Math.min(
    1,
    size.width / needW,
    size.height / needH,
    (size.height - headroom) / (topExtent + needH / 2)
  );
  const width = size.width / scale;
  const height = size.height / scale;
  const center: Point = { x: width / 2, y: Math.max(height / 2, headroom / scale + topExtent) };
  const at = (coord: HexCoord): Point => {
    const offset = hexCenter(coord, R);
    return { x: center.x + offset.x, y: center.y + offset.y };
  };

  const ringFor = new Map<string, string>();
  for (const callout of view.callouts) {
    const from = byId.get(callout.from);
    if (callout.intent === 'question' && from && byId.has(callout.to)) {
      ringFor.set(callout.to, from.color);
    }
  }
  const links = paused
    ? []
    : view.callouts.flatMap((callout) => {
        const from = byId.get(callout.from);
        const to = byId.get(callout.to);
        if (!from || !to || hexAdjacent(from.coord, to.coord) || from.id === to.id) return [];
        return [
          {
            key: `${callout.from}>${callout.to}`,
            a: at(from.coord),
            b: at(to.coord),
            color: from.color,
            inform: callout.intent === 'inform',
          },
        ];
      });

  const selected = selectedId ? byId.get(selectedId) : undefined;
  const bubbleMember = bubble && !paused ? byId.get(bubble.from) : undefined;
  const selectedStatus = selected?.worker ? describeVisibleState(selected.worker.state) : null;

  return (
    <div className={cn('swarm-surface flex min-h-0 flex-1 flex-col', className)}>
      <div ref={paneRef} className="relative @container min-h-0 flex-1 overflow-hidden">
        <div
          className="absolute top-0 left-0 origin-top-left"
          style={{ width, height, transform: scale < 1 ? `scale(${scale})` : undefined }}
        >
          <HiveComb id={`${clipPrefix}-comb`} width={width} height={height} center={center} />
          {members.map((item) => {
            const p = at(item.coord);
            const isCoordinator = item.worker === null;
            const name = isCoordinator ? t('Coordinator') : item.worker.name;
            const todo = item.worker?.todo;
            const progress = todo && todo.total > 0 ? Math.min(1, todo.done / todo.total) : 0;
            const fill = 2 * CELL_R * progress;
            const stroke = borderStroke(
              hiveCellBorder(isCoordinator ? 'idle' : item.state),
              item.color
            );
            const ring = ringFor.get(item.id);
            const isSelected = item.id === selectedId;
            const clipId = `${clipPrefix}-${item.id}`;
            return (
              <button
                key={item.id}
                type="button"
                data-member={item.id}
                aria-pressed={isSelected}
                aria-label={`${isCoordinator ? t('Coordinator') : `@${name}`} (${item.state})`}
                onClick={() => (isSelected ? onOpenMember(item.id) : onSelectMember(item.id))}
                className="swarm-hive-cell absolute flex flex-col items-center justify-center gap-px outline-none focus-visible:[&>svg:first-child]:opacity-80"
                style={{ left: p.x - CELL_W / 2, top: p.y - R, width: CELL_W, height: CELL_H }}
              >
                <svg
                  aria-hidden
                  className="pointer-events-none absolute -inset-1.5 overflow-visible"
                  viewBox={`${-CELL_W / 2 - 6} ${-R - 6} ${CELL_W + 12} ${CELL_H + 12}`}
                >
                  <defs>
                    <clipPath id={clipId}>
                      <path d={CELL_SHAPE} />
                    </clipPath>
                    <linearGradient id={`${clipId}-honey`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0" stopColor={item.color} stopOpacity={0.32} />
                      <stop offset="1" stopColor={item.color} stopOpacity={0.14} />
                    </linearGradient>
                  </defs>
                  <path d={CELL_SHAPE} fill="var(--swarm-comb-occupied)" />
                  <path
                    d={CELL_BEVEL}
                    fill="none"
                    stroke="var(--swarm-comb-bevel)"
                    strokeWidth={1}
                  />
                  {fill > 0 && (
                    <g data-honey={progress} clipPath={`url(#${clipId})`}>
                      <rect
                        x={-PITCH}
                        y={CELL_R - fill}
                        width={2 * PITCH}
                        height={fill}
                        fill={`url(#${clipId}-honey)`}
                      />
                      <line
                        x1={-PITCH}
                        x2={PITCH}
                        y1={CELL_R - fill + 0.5}
                        y2={CELL_R - fill + 0.5}
                        stroke={item.color}
                        strokeOpacity={0.55}
                      />
                    </g>
                  )}
                  {isCoordinator && (
                    <path
                      d={CELL_OUTLINE}
                      fill="none"
                      stroke={SWARM_COORDINATOR_COLOR}
                      strokeOpacity={0.65}
                      strokeWidth={1.6}
                    />
                  )}
                  {stroke && (
                    <path
                      d={CELL_OUTLINE}
                      fill="none"
                      stroke={stroke.stroke}
                      strokeWidth={stroke.strokeWidth}
                      strokeDasharray={stroke.dash}
                    />
                  )}
                  {isSelected && (
                    <path
                      d={SELECTED_OUTLINE}
                      fill="none"
                      stroke="var(--foreground)"
                      strokeWidth={1.4}
                      strokeOpacity={0.75}
                    />
                  )}
                </svg>
                {ring && (
                  <svg
                    aria-hidden
                    className={cn(
                      'pointer-events-none absolute -inset-1.5 overflow-visible',
                      !paused && 'swarm-hive-callout-ring--live'
                    )}
                    viewBox={`${-CELL_W / 2 - 6} ${-R - 6} ${CELL_W + 12} ${CELL_H + 12}`}
                  >
                    <path d={CALLOUT_OUTLINE} fill="none" stroke={ring} strokeWidth={2.5} />
                  </svg>
                )}
                <PixelBee
                  kind={isCoordinator ? 'queen' : 'worker'}
                  color={item.color}
                  state={item.state}
                  size={isCoordinator ? 36 : 32}
                  className="-mt-0.5"
                />
                <span className="relative max-w-[62px] truncate font-mono font-medium text-[11px] text-foreground">
                  {name}
                </span>
              </button>
            );
          })}

          {links.length > 0 && (
            <svg
              aria-hidden
              className="pointer-events-none absolute inset-0"
              width={width}
              height={height}
            >
              {links.map((link) => (
                <path
                  key={link.key}
                  d={calloutCurve(link.a, link.b).path}
                  fill="none"
                  stroke={link.color}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeOpacity={0.75}
                  strokeDasharray={link.inform ? '3 5' : undefined}
                />
              ))}
            </svg>
          )}
          {links.map((link) => {
            const length = Math.hypot(link.b.x - link.a.x, link.b.y - link.a.y);
            const angle = Math.atan2(link.b.y - link.a.y, link.b.x - link.a.x);
            return (
              <div
                key={link.key}
                aria-hidden
                className="pointer-events-none absolute top-0 left-0"
                style={{
                  transform: `translate(${link.a.x}px, ${link.a.y}px) rotate(${angle}rad)`,
                }}
              >
                <div
                  className="swarm-hive-link-dot -mt-[3.5px] -ml-[3.5px] size-[7px] rounded-full"
                  style={
                    {
                      background: link.color,
                      '--swarm-link-length': `${length}px`,
                    } as CSSProperties
                  }
                />
              </div>
            );
          })}
        </div>

        {bubble && bubbleMember && (
          <div
            key={bubble.seq}
            role="status"
            data-leaving={bubble.leaving ? '' : undefined}
            className={cn(
              'swarm-hive-bubble pointer-events-none absolute left-1/2 z-10 flex w-max max-w-[min(26rem,100%-1.5rem)] items-center gap-1.5 rounded-full border border-border bg-popover px-2.5 py-1 text-[calc(12rem/14)] text-popover-foreground shadow-md',
              bubble.question && 'font-semibold'
            )}
            style={{ top: (center.y - topExtent) * scale - BUBBLE_GAP }}
          >
            <i
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ background: bubbleMember.color }}
            />
            <span className="max-w-[min(11rem,40cqw)] shrink-0 truncate font-mono font-semibold">
              {bubbleMember.worker ? `@${bubbleMember.id}` : t('Coordinator')}:
            </span>
            <span className="min-w-0 truncate">{bubble.text}</span>
          </div>
        )}
      </div>

      {/* Bottom detail strip for selected cell */}
      <div className="flex min-h-14 shrink-0 items-center gap-3 border-t border-border/60 px-4 py-2.5">
        {selected ? (
          selected.worker ? (
            <>
              <PixelBee kind="worker" color={selected.color} state={selected.state} size={34} />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                  <span className="truncate font-mono font-semibold text-[13px] text-foreground">
                    @{selected.worker.name}
                  </span>
                  <span className="truncate rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                    {selected.worker.agentType ?? selected.worker.kind}
                  </span>
                  <SwarmWorkerModel worker={selected.worker} />
                  {selected.worker.unlandedFiles > 0 && (
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                      {selected.worker.unlandedFiles} {t('unlanded')}
                    </span>
                  )}
                </div>
                <div className="truncate text-[12px] text-muted-foreground">
                  {selectedStatus?.detail
                    ? `${t(selectedStatus.label)} · ${selectedStatus.detail}`
                    : t(selectedStatus?.label ?? 'standby')}
                  {selected.worker.todo
                    ? ` · ${selected.worker.todo.done}/${selected.worker.todo.total}`
                    : ''}
                  {formatSwarmCost(selected.worker.costUsd)
                    ? ` · ${formatSwarmCost(selected.worker.costUsd)}`
                    : ''}
                </div>
              </div>
              {selected.worker.childConversationId && (
                <button
                  type="button"
                  onClick={() => onOpenMember(selected.id)}
                  className="shrink-0 rounded-md border border-border bg-secondary px-2.5 py-1 text-[12px] text-secondary-foreground hover:bg-secondary/80"
                >
                  {t('Open session')}
                </button>
              )}
            </>
          ) : (
            <>
              <PixelBee kind="queen" color={selected.color} state={selected.state} size={34} />
              <div className="min-w-0 flex-1">
                <div className="font-mono font-semibold text-[13px] text-foreground">
                  {t('Coordinator')}
                </div>
                <div className="truncate text-[12px] text-muted-foreground">
                  {!view.ended ? t('Read-only while workers are active') : t('Ready')}
                </div>
              </div>
            </>
          )
        ) : (
          <div className="text-[12px] text-muted-foreground">
            {t('Click a bee to inspect; click again to open its session.')}
          </div>
        )}
      </div>
    </div>
  );
}

function HiveComb({
  id,
  width,
  height,
  center,
}: {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly center: Point;
}) {
  const tileW = Math.sqrt(3) * PITCH;
  const tileH = 3 * PITCH;
  const centres: readonly Point[] = [
    { x: 0, y: 0 },
    { x: tileW, y: 0 },
    { x: tileW / 2, y: tileH / 2 },
    { x: 0, y: tileH },
    { x: tileW, y: tileH },
  ];
  return (
    <svg
      aria-hidden
      data-hive-comb
      className="swarm-hive-comb absolute inset-0"
      width={width}
      height={height}
    >
      <defs>
        <pattern
          id={`${id}-tile`}
          patternUnits="userSpaceOnUse"
          x={center.x}
          y={center.y}
          width={tileW}
          height={tileH}
        >
          <rect width={tileW} height={tileH} fill="var(--swarm-comb-wall)" />
          {centres.map((point) => (
            <path
              key={`${point.x},${point.y}`}
              d={hexPath(point.x, point.y, CELL_R, CORNER)}
              fill="var(--swarm-comb-cell)"
            />
          ))}
        </pattern>
        <radialGradient id={`${id}-glow`}>
          <stop
            offset="0"
            stopColor={SWARM_COORDINATOR_COLOR}
            style={{ stopOpacity: 'var(--swarm-comb-glow)' }}
          />
          <stop offset="1" stopColor={SWARM_COORDINATOR_COLOR} stopOpacity={0} />
        </radialGradient>
      </defs>
      <rect width={width} height={height} fill={`url(#${id}-tile)`} />
      <circle cx={center.x} cy={center.y} r={PITCH * 2.8} fill={`url(#${id}-glow)`} />
    </svg>
  );
}
