import type { SnapDecoration, SnapRect } from '../vetta/src/canvas/snap';
import { distanceLabels } from './smart-guides';

/** In the transformed world, outside the iframe. Keep paths in world units, chrome in screen px. */
export function StudioGuides({
  guides,
  gaps,
  moving,
  scale,
  visible,
}: SnapDecoration & { scale: number; visible?: SnapRect }) {
  const marks = new Set<string>();
  const radius = 2 * scale;
  const mark = (x: number, y: number) => {
    marks.add(
      `M${x - radius},${y - radius}l${2 * radius},${2 * radius}m0,${-2 * radius}l${-2 * radius},${2 * radius}`
    );
  };
  const lines = guides.map(({ axis, position, from, to, marks }) => {
    const vertical = axis === 'x';
    for (const at of marks ?? [from, to]) {
      if (vertical) mark(position, at);
      else mark(at, position);
    }
    const d = vertical ? `M${position},${from}V${to}` : `M${from},${position}H${to}`;
    return <path key={`${axis}-${position}`} data-studio-line={axis} d={d} />;
  });
  const distances = gaps.map(({ axis, at, from, to, ext }) => {
    const horizontal = axis === 'x';
    for (const edge of [from, to]) {
      if (horizontal) mark(edge, at);
      else mark(at, edge);
    }
    const d = horizontal ? `M${from},${at}H${to}` : `M${at},${from}V${to}`;
    return (
      <g key={`${axis}-${from}-${at}`}>
        {ext && <line {...ext} strokeDasharray={`${3 * scale} ${3 * scale}`} />}
        <path d={d} />
      </g>
    );
  });
  return (
    <div
      data-studio-guides=""
      aria-hidden="true"
      className="pointer-events-none absolute left-0 top-0 z-30 text-[var(--vetd-guide)]"
    >
      <svg
        aria-hidden="true"
        width="1"
        height="1"
        className="absolute left-0 top-0 overflow-visible"
        stroke="currentColor"
        fill="none"
        strokeWidth={scale}
      >
        {moving && !lines.length && (
          <rect {...moving} stroke="var(--vetd-selected)" strokeOpacity={0.6} />
        )}
        {lines}
        {distances}
        <path data-studio-marks="" d={[...marks].join('')} />
      </svg>
      {distanceLabels(gaps, scale, visible).map(({ axis, text, x, y, width }) => (
        <span
          key={`${axis}-${x}-${y}`}
          data-studio-distance={axis}
          className="absolute whitespace-nowrap rounded-[4px] bg-[var(--vetd-guide)] text-center text-[12px] leading-[18px] text-white tabular-nums"
          style={{ left: x, top: y, width, transform: `translate(-50%, -50%) scale(${scale})` }}
        >
          {text}
        </span>
      ))}
    </div>
  );
}
