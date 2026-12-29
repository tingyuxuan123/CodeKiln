// Adapted from Open-Vetta (Apache-2.0): SwarmTaskCell.tsx
import type { SwarmTaskStatus } from '@shared/swarm';
import { cn } from '@/lib/utils';
import { hexPath } from './hiveGeometry';
import { SWARM_INK } from './pixelBeeData';

const CELL = hexPath(10, 10, 8.75, 1.5);

export function SwarmTaskCell({
  status,
  color,
  tick = SWARM_INK,
  label,
  className,
}: {
  readonly status: SwarmTaskStatus;
  readonly color: string;
  readonly tick?: string;
  readonly label?: string;
  readonly className?: string;
}) {
  const live = status === 'in_progress' || status === 'done';
  return (
    <svg
      viewBox="0 0 20 20"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('shrink-0', className)}
    >
      {label ? <title>{label}</title> : null}
      <path
        d={CELL}
        fill={status === 'done' ? color : 'none'}
        stroke={live ? color : 'currentColor'}
        strokeWidth={1.5}
        strokeDasharray={status === 'cancelled' ? '2 2' : undefined}
      />
      {status === 'in_progress' ? (
        <path d="M4.4 9.6h11.2v3.5L10 16.4 4.4 13.1z" fill={color} />
      ) : null}
      {status === 'done' ? (
        <path
          d="M6.6 10.3l2.3 2.3 4.5-4.8"
          fill="none"
          stroke={tick}
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
    </svg>
  );
}
