import { measureGuides } from '../mounts/ps-inspect';
import {
  ALL_EDGES,
  type Axis,
  lineOf,
  type SnapDecoration,
  type SnapGap,
  type SnapGuide,
  type SnapRect,
  solveSnap,
} from '../vetta/src/canvas/snap';
import { equalSpacing } from './equal-spacing';

export type StudioTarget = SnapRect & { boundary?: boolean };
const axes = ['x', 'y'] as const;
const epsilon = 1e-6;
const end = (r: SnapRect, axis: Axis) => lineOf(r, axis, 'end');

type Label = { axis: Axis; text: string; x: number; y: number; width: number };

/** Positions are in design pixels, label dimensions in screen pixels. At most two gaps per axis. */
export function distanceLabels(gaps: readonly SnapGap[], scale: number, visible?: SnapRect) {
  const labels: Label[] = [];
  for (const { axis, from, to, at } of gaps) {
    const length = Math.round((to - from) * 100) / 100;
    if (length <= 0) continue;
    const text = String(length);
    const width = 12 + 7.5 * text.length;
    const horizontal = axis === 'x';
    const cross = horizontal ? 'y' : 'x';
    let mid = (from + to) / 2;
    if (visible) {
      const start = Math.max(from, visible[axis]);
      const stop = Math.min(to, end(visible, axis));
      if (start >= stop || at < visible[cross] || at > end(visible, cross)) continue;
      // Only clip the label anchor, not the value or the actual guide endpoints.
      const inset = (horizontal ? width / 2 + 2 : 11) * scale;
      mid = Math.max(
        visible[axis] + inset,
        Math.min(end(visible, axis) - inset, (start + stop) / 2)
      );
    }
    const step = (horizontal ? 20 : width + 2) * scale;
    const pad = (horizontal ? 13 : width / 2 + 4) * scale;
    for (const offset of [pad, -pad, pad + step, -pad - step, pad + 2 * step]) {
      if (
        visible &&
        (at + offset - pad < visible[cross] || at + offset + pad > end(visible, cross))
      )
        continue;
      const x = horizontal ? mid : at + offset;
      const y = horizontal ? at + offset : mid;
      if (
        labels.some(
          (l) =>
            Math.abs(l.x - x) < ((width + l.width) / 2 + 2) * scale &&
            Math.abs(l.y - y) < 20 * scale
        )
      )
        continue;
      labels.push({ axis, text, x, y, width });
      break;
    }
  }
  return labels;
}

/** A single correction may align all three edges. Collect distinct participants only after landing. */
function alignments(moving: SnapRect, targets: readonly StudioTarget[]) {
  const guides: SnapGuide[] = [];
  for (const axis of axes) {
    const cross = axis === 'x' ? 'y' : 'x';
    for (const edge of ALL_EDGES) {
      const position = lineOf(moving, axis, edge);
      const points = new Set<number>();
      for (const target of targets) {
        if (!ALL_EDGES.some((e) => Math.abs(lineOf(target, axis, e) - position) < epsilon))
          continue;
        points.add(target[cross]);
        points.add(end(target, cross));
      }
      if (!points.size) continue;
      points.add(moving[cross]);
      points.add(end(moving, cross));
      const marks = [...points].sort((a, b) => a - b);
      guides.push({ axis, position, from: marks[0], to: marks[marks.length - 1], marks });
    }
  }
  return guides;
}

const measureBox = ({ x, y, width: w, height: h }: SnapRect) => ({ x, y, w, h });

/** Prefer a row/column neighbour over a short projection, then the nearest container inset. */
function nearestGap(
  moving: SnapRect,
  targets: readonly StudioTarget[],
  axis: Axis,
  scale: number
): SnapGap | undefined {
  const cross = axis === 'x' ? 'y' : 'x';
  const limit = Math.min((end(moving, cross) - moving[cross]) / 2, 24 * scale);
  let nearest: StudioTarget | undefined;
  let score = Infinity;
  let inset: SnapGap | undefined;
  for (const target of targets) {
    if (target.boundary) {
      if (!axes.every((a) => target[a] <= moving[a] && end(target, a) >= end(moving, a))) continue;
      const before = moving[axis] - target[axis];
      const after = end(target, axis) - end(moving, axis);
      if (inset && Math.min(before, after) >= inset.to - inset.from) continue;
      const at = lineOf(moving, cross, 'center');
      inset =
        before <= after
          ? { axis, at, from: target[axis], to: moving[axis] }
          : { axis, at, from: end(moving, axis), to: end(target, axis) };
      continue;
    }
    const distance = Math.max(target[axis] - end(moving, axis), moving[axis] - end(target, axis));
    if (distance <= epsilon) continue;
    const offset = Math.max(target[cross] - end(moving, cross), moving[cross] - end(target, cross));
    if (offset > Math.min(limit, distance)) continue;
    const rank = distance + (offset > 0 ? offset + limit : 0);
    if (rank >= score) continue;
    score = rank;
    nearest = target;
  }
  if (!nearest) return inset && inset.to - inset.from > epsilon ? inset : undefined;
  const guide = measureGuides(measureBox(moving), measureBox(nearest), 1).find(
    (g) => g.axis === axis
  );
  if (!guide) return;
  const { x1, x2, y1, y2, ext } = guide;
  const gap: SnapGap =
    axis === 'x' ? { axis, at: y1, from: x1, to: x2 } : { axis, at: x1, from: y1, to: y2 };
  if (ext) {
    // Unlike explicit Alt measurement, keep the live projection near the facing corner.
    const anchor = axis === 'x' ? ext.y1 : ext.x1;
    const reach = 32 * scale;
    gap.at = Math.max(anchor - reach, Math.min(anchor + reach, gap.at));
    gap.ext = axis === 'x' ? { ...ext, y2: gap.at } : { ...ext, x2: gap.at };
  }
  return gap;
}

/** Deltas and threshold are in design pixels. Never feed the previous preview back into the solver. */
export function solveStudioMove(
  origin: SnapRect,
  dx: number,
  dy: number,
  targets: readonly StudioTarget[],
  threshold: number,
  { active = { x: 1, y: 1 }, scale = 1 }: { active?: Record<Axis, number>; scale?: number } = {}
): { dx: number; dy: number; snap: SnapDecoration | null } {
  const raw = { ...origin, x: origin.x + dx, y: origin.y + dy };
  const hits = solveSnap({
    moving: raw,
    targets,
    threshold,
    edges: { x: active.x ? undefined : [], y: active.y ? undefined : [] },
  });
  const aligned = {
    x: hits.x ? dx + hits.x.offset : Math.round(dx),
    y: hits.y ? dy + hits.y.offset : Math.round(dy),
  };
  const peers = targets.filter((t) => !t.boundary);
  const delta = { ...aligned };
  for (const axis of axes) {
    if (!active[axis] || peers.length < 2) continue;
    const cross = axis === 'x' ? 'y' : 'x';
    const candidate = { ...raw, [cross]: origin[cross] + aligned[cross] };
    const match = equalSpacing(candidate, peers, axis, threshold);
    const hit = hits[axis];
    if (match && (!hit || Math.abs(match.offset) + epsilon < Math.abs(hit.offset))) {
      delta[axis] = (axis === 'x' ? dx : dy) + match.offset;
    }
  }
  const final = { ...origin, x: origin.x + delta.x, y: origin.y + delta.y };
  // Two independent spacing suggestions may no longer share a row/column after both offsets.
  if (delta.x !== aligned.x && delta.y !== aligned.y) {
    for (const axis of axes) {
      if (equalSpacing(final, peers, axis, epsilon)) continue;
      delta[axis] = aligned[axis];
      final[axis] = origin[axis] + aligned[axis];
      break;
    }
  }
  const guides = alignments(final, targets);
  const gaps: SnapGap[] = [];
  for (const axis of axes) {
    const pair = peers.length >= 2 && equalSpacing(final, peers, axis, epsilon);
    if (pair) gaps.push(...pair.gaps);
    else {
      const gap = nearestGap(final, targets, axis, scale);
      if (gap) gaps.push(gap);
    }
  }
  return {
    dx: delta.x,
    dy: delta.y,
    snap: guides.length || gaps.length ? { guides, gaps, moving: final } : null,
  };
}
