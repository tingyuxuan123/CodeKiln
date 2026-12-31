import { describe, expect, it } from 'vitest';
import { equalSpacing } from './equal-spacing';

const box = (x: number, y = 0, width = 10, height = 10) => ({ x, y, width, height });

describe('equalSpacing', () => {
  it('centers uneven widths on the common row and respects a fractional threshold', () => {
    const targets = [box(12, 4), box(-22, -2, 12)];
    const moving = box(-3.25, 1, 8);
    expect(equalSpacing(moving, targets, 'x', 0.25)).toEqual({
      offset: 0.25,
      gaps: [
        { axis: 'x', at: 6, from: -10, to: -3 },
        { axis: 'x', at: 6, from: 5, to: 12 },
      ],
    });
    expect(equalSpacing(moving, targets, 'x', 1e-6)).toBeNull();
    expect(equalSpacing(box(-3, 1, 8), targets, 'x', 0)?.offset).toBe(0);
  });

  it('continues the adjacent gap above or below a column', () => {
    const targets = [box(2, 20, 10, 15), box(0, 0)];
    expect(equalSpacing(box(4, 44), targets, 'y', 1)).toEqual({
      offset: 1,
      gaps: [
        { axis: 'y', at: 7, from: 10, to: 20 },
        { axis: 'y', at: 7, from: 35, to: 45 },
      ],
    });
    expect(equalSpacing(box(4, -17, 10, 8), targets, 'y', 1)).toEqual({
      offset: -1,
      gaps: [
        { axis: 'y', at: 7, from: -10, to: 0 },
        { axis: 'y', at: 7, from: 10, to: 20 },
      ],
    });
  });

  it('prefers smaller motion, then centering regardless of target order', () => {
    const targets = [box(0), box(20), box(62)];
    expect(equalSpacing(box(40), targets, 'x', 3)?.offset).toBe(0);
    targets[0] = box(1);
    for (const order of [targets, [...targets].reverse()]) {
      expect(equalSpacing(box(40), order, 'x', 3)?.offset).toBe(1);
    }
  });

  it('requires a shared row, ignoring other rows and enclosing artboards', () => {
    expect(equalSpacing(box(20), [box(0, -5), box(40, 5)], 'x', 2)).toBeNull();
    expect(equalSpacing(box(40), [box(0, -5), box(20, 5)], 'x', 2)).toBeNull();
    const targets = [box(0), box(40), box(12, 10), box(-50, -50, 200, 200)];
    expect(equalSpacing(box(20), targets, 'x', 0)?.offset).toBe(0);
  });

  it('does not bridge intervening objects, overlaps or zero gaps', () => {
    expect(equalSpacing(box(20), [box(0), box(40), box(12, 0, 4)], 'x', 1)).toBeNull();
    expect(equalSpacing(box(40), [box(0), box(20), box(14)], 'x', 1)).toBeNull();
    expect(equalSpacing(box(10), [box(0), box(20)], 'x', 2)).toBeNull();
    expect(equalSpacing(box(18), [box(0), box(8)], 'x', 3)).toBeNull();
    expect(equalSpacing(box(40), [box(0), box(20), box(35)], 'x', 1)).toBeNull();
    expect(equalSpacing(box(38), [box(0), box(20), box(49)], 'x', 2)).toBeNull();
  });
});
