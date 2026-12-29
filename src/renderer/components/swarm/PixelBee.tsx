// Adapted from Open-Vetta (Apache-2.0): PixelBee.tsx
import type { CSSProperties } from 'react';
import {
  BEE_GEOMETRY,
  type BeeGlyph,
  type BeeKind,
  type BeePaintGroup,
  type BeeState,
  glyphSpans,
  type PixelSpan,
  SWARM_RETIRED_COLOR,
} from './pixelBeeData';
import './pixel-bee.css';

function renderRects(spans: readonly PixelSpan[], prefix: string) {
  return spans.map(([x, y, width, height]) => (
    <rect
      key={`${prefix}-${x}-${y}-${width}-${height}`}
      x={x}
      y={y}
      width={width}
      height={height}
    />
  ));
}

function renderGroups(groups: readonly BeePaintGroup[], prefix: string) {
  return groups.map((group) => (
    <g
      key={`${prefix}-${group.layer}`}
      fill={group.fill ?? 'var(--bee-color, currentColor)'}
      fillOpacity={group.opacity}
    >
      {renderRects(group.spans, `${prefix}-${group.layer}`)}
    </g>
  ));
}

function renderGlyph(glyph: BeeGlyph, prefix: string) {
  return <g key={prefix}>{renderRects(glyphSpans(glyph), prefix)}</g>;
}

function BeeBadge({ state }: { readonly state: BeeState }) {
  if (state === 'waiting') {
    return (
      <svg
        className="pixel-bee__badge pixel-bee__badge--waiting"
        viewBox="-1 -1 7 7"
        shapeRendering="crispEdges"
        aria-hidden
      >
        <rect className="pixel-bee__badge-bg" x={-1} y={-1} width={7} height={7} />
        <g className="pixel-bee__frame-a">{renderGlyph('waitA', 'a')}</g>
        <g className="pixel-bee__frame-b">{renderGlyph('waitB', 'b')}</g>
      </svg>
    );
  }
  if (state === 'blocked' || state === 'idle' || state === 'paused') {
    return (
      <svg
        className={`pixel-bee__badge pixel-bee__badge--${state}`}
        viewBox="-1 -1 7 7"
        shapeRendering="crispEdges"
        aria-hidden
      >
        {state !== 'idle' && (
          <rect className="pixel-bee__badge-bg" x={-1} y={-1} width={7} height={7} />
        )}
        {renderGlyph(state, state)}
      </svg>
    );
  }
  return null;
}

export interface PixelBeeProps {
  readonly kind: BeeKind;
  readonly color: string;
  readonly state?: BeeState;
  readonly size?: number;
  readonly label?: string;
  readonly staticIcon?: boolean;
  readonly className?: string;
  readonly style?: CSSProperties;
}

export function PixelBee({
  kind,
  color,
  state = 'idle',
  size = 28,
  label,
  staticIcon = false,
  className,
  style,
}: PixelBeeProps) {
  const geometry = BEE_GEOMETRY[kind];
  const effectiveState: BeeState = staticIcon ? 'idle' : state;
  const beeColor = effectiveState === 'retired' ? SWARM_RETIRED_COLOR : color;
  const wrapperClass = [
    'pixel-bee',
    `pixel-bee--${kind}`,
    `pixel-bee--${effectiveState}`,
    className,
  ]
    .filter(Boolean)
    .join(' ');
  const wrapperStyle = {
    '--bee-color': beeColor,
    '--bee-unit': `${size / 20}px`,
    width: size,
    height: size,
    ...style,
  } as CSSProperties;
  const spriteSvg = (
    <>
      <svg
        className="pixel-bee__sprite"
        viewBox="-1 -1 20 20"
        shapeRendering="crispEdges"
        aria-hidden="true"
      >
        <g className="pixel-bee__wing-up">
          <g className="pixel-bee__rim">{renderRects(geometry.rimUp, 'ru')}</g>
          {renderGroups(geometry.wingUp, 'wu')}
        </g>
        <g className="pixel-bee__wing-down">
          <g className="pixel-bee__rim">{renderRects(geometry.rimDown, 'rd')}</g>
          {renderGroups(geometry.wingDown, 'wd')}
        </g>
        {renderGroups(geometry.body, 'body')}
      </svg>
      {!staticIcon && <BeeBadge state={effectiveState} />}
    </>
  );
  if (label) {
    return (
      <span className={wrapperClass} style={wrapperStyle} role="img" aria-label={label}>
        {spriteSvg}
      </span>
    );
  }
  return (
    <span className={wrapperClass} style={wrapperStyle} aria-hidden="true">
      {spriteSvg}
    </span>
  );
}
