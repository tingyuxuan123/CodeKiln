import type { Axis, SnapGap, SnapRect } from '../vetta/src/canvas/snap';

type Spacing = { offset: number; gaps: SnapGap[] };

/** 沿一个轴只考察三个相邻组合：居中、向后延续、向前延续。 */
export function equalSpacing(
  moving: SnapRect,
  targets: readonly SnapRect[],
  axis: Axis,
  threshold: number
): Spacing | null {
  const cross = axis === 'x' ? 'y' : 'x';
  const size = axis === 'x' ? 'width' : 'height';
  const breadth = axis === 'x' ? 'height' : 'width';
  const end = (r: SnapRect) => r[axis] + r[size];
  const far = (r: SnapRect) => r[cross] + r[breadth];

  // 第二个邻居也必须与前两个矩形共用一段正交投影。
  function neighbor(base: SnapRect, before: boolean) {
    const low = Math.max(moving[cross], base[cross]);
    const high = Math.min(far(moving), far(base));
    let nearest: SnapRect | undefined;
    for (const r of targets) {
      if (r[cross] >= high || far(r) <= low || r[size] <= 0 || r[breadth] <= 0) continue;
      if (before) {
        if (end(r) <= base[axis] && (!nearest || end(r) > end(nearest))) nearest = r;
      } else if (r[axis] >= end(base) && (!nearest || r[axis] < nearest[axis])) {
        nearest = r;
      }
    }
    return nearest;
  }

  let best: Spacing | null = null;
  function consider(a: SnapRect, b: SnapRect, c: SnapRect, offset: number) {
    if (Math.abs(offset) > threshold || (best && Math.abs(offset) >= Math.abs(best.offset))) return;
    const low = Math.max(a[cross], b[cross], c[cross]);
    const high = Math.min(far(a), far(b), far(c));
    if (low >= high) return;
    const at = (low + high) / 2;
    const start = (r: SnapRect) => r[axis] + (r === moving ? offset : 0);
    const first = { axis, at, from: start(a) + a[size], to: start(b) };
    const second = { axis, at, from: start(b) + b[size], to: start(c) };
    if (first.from >= first.to || second.from >= second.to) return;

    // 排除伸进间隙或挡住移动路径的对象，但包围整个组合的画板不是障碍物。
    const from = Math.min(first.from, moving[axis], start(moving));
    const to = Math.max(second.to, end(moving), start(moving) + moving[size]);
    for (const r of targets) {
      if (r === a || r === b || r === c || r[cross] >= high || far(r) <= low) continue;
      if (r[axis] <= start(a) && end(r) >= start(c) + c[size] && r[cross] <= low && far(r) >= high)
        continue;
      if (r[axis] < to && end(r) > from) return;
    }
    best = { offset, gaps: [first, second] };
  }

  const prev = neighbor(moving, true);
  const next = neighbor(moving, false);
  if (prev && next)
    consider(prev, moving, next, (next[axis] - end(moving) - (moving[axis] - end(prev))) / 2);
  if (prev) {
    const outer = neighbor(prev, true);
    if (outer) consider(outer, prev, moving, prev[axis] - end(outer) - (moving[axis] - end(prev)));
  }
  if (next) {
    const outer = neighbor(next, false);
    if (outer) consider(moving, next, outer, next[axis] - end(moving) - (outer[axis] - end(next)));
  }
  return best;
}
