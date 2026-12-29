// Adapted from Open-Vetta (Apache-2.0): hive-geometry.ts

/** Axial hex coordinates, pointy-top. Coordinator sits at (0, 0). */
export interface HexCoord {
  readonly q: number;
  readonly r: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

const RING_STEPS: readonly HexCoord[] = [
  { q: 0, r: 1 },
  { q: -1, r: 1 },
  { q: -1, r: 0 },
  { q: 0, r: -1 },
  { q: 1, r: -1 },
  { q: 1, r: 0 },
];

export function hexRing(ring: number): HexCoord[] {
  const cells: HexCoord[] = [];
  let q = ring;
  let r = -ring;
  for (const step of RING_STEPS) {
    for (let i = 0; i < ring; i += 1) {
      cells.push({ q, r });
      q += step.q;
      r += step.r;
    }
  }
  return cells;
}

export function hiveRingOf(slot: number): number {
  let ring = 1;
  let before = 0;
  while (slot >= before + 6 * ring) {
    before += 6 * ring;
    ring += 1;
  }
  return ring;
}

export function hiveCell(slot: number): HexCoord {
  const ring = hiveRingOf(slot);
  let before = 0;
  for (let k = 1; k < ring; k += 1) before += 6 * k;
  return hexRing(ring)[slot - before]!;
}

export function hexDistance(a: HexCoord, b: HexCoord): number {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

export function hexAdjacent(a: HexCoord, b: HexCoord): boolean {
  return hexDistance(a, b) === 1;
}

export const CELL_GAP = 1.08;

export function hexCenter({ q, r }: HexCoord, radius: number): Point {
  return {
    x: radius * Math.sqrt(3) * (q + r / 2) * CELL_GAP,
    y: radius * 1.5 * r * CELL_GAP,
  };
}

export function hexPath(cx: number, cy: number, radius: number, corner: number): string {
  const corners: Point[] = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    corners.push({ x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) });
  }
  const t = Math.min(0.5, corner / radius);
  const along = (from: Point, to: Point) =>
    `${(from.x + (to.x - from.x) * t).toFixed(1)},${(from.y + (to.y - from.y) * t).toFixed(1)}`;
  let d = '';
  corners.forEach((point, i) => {
    const before = corners[(i + 5) % 6]!;
    const after = corners[(i + 1) % 6]!;
    d += `${i === 0 ? 'M' : 'L'}${along(point, before)}Q${point.x.toFixed(1)},${point.y.toFixed(1)} ${along(point, after)}`;
  });
  return `${d}Z`;
}

export const CALLOUT_BOW = 0.28;

export function calloutCurve(
  a: Point,
  b: Point
): { readonly path: string; readonly control: Point } {
  const control = {
    x: (a.x + b.x) / 2 - (b.y - a.y) * CALLOUT_BOW,
    y: (a.y + b.y) / 2 + (b.x - a.x) * CALLOUT_BOW,
  };
  return { path: `M${a.x},${a.y} Q${control.x},${control.y} ${b.x},${b.y}`, control };
}
