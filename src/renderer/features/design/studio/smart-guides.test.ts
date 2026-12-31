import { describe, expect, it } from 'vitest';
import { solveLayerDrag } from '../vetta/src/canvas/layer-snapping';
import type { EditableLayer } from '../vetta/src/vetd/layer-source';
import { studioLayerTargets } from './selection-controller';
import { distanceLabels, solveStudioMove } from './smart-guides';

const rect = (x: number, y: number, width = 56, height = 56) => ({ x, y, width, height });
const origin = rect(40, 60);
const right = rect(181, 160, 128);
const above = rect(0, 0, 80, 24);

describe('Studio 拖动参考线', () => {
  it('数字按设计像素显示，短缝与交叉处标注避让，放大后字高不变', () => {
    const gaps = [
      { axis: 'x', from: 1, to: 5, at: 20 },
      { axis: 'x', from: 9, to: 13, at: 20 },
      { axis: 'y', from: 29, to: 29.25, at: 1 },
    ] as const;
    for (const scale of [2, 1, 0.25]) {
      const labels = distanceLabels(gaps, scale);
      expect(labels.map((l) => l.text)).toEqual(['4', '4', '0.25']);
      for (const [i, a] of labels.entries()) {
        for (const b of labels.slice(i + 1)) {
          expect(
            Math.abs(a.x - b.x) >= ((a.width + b.width) / 2) * scale ||
              Math.abs(a.y - b.y) >= 18 * scale
          ).toBe(true);
        }
      }
    }
  });

  it('一次对齐同时画出上、中、下三条线，标出所有实际边界，两个方向各量一次', () => {
    const { dx, dy, snap } = solveStudioMove(origin, 42, 98, [above, right, right], 4);
    expect([dx, dy]).toEqual([40, 100]);
    expect(snap?.guides).toContainEqual({
      axis: 'x',
      position: 80,
      from: 0,
      to: 216,
      marks: [0, 24, 160, 216],
    });
    const horizontal = snap!.guides.filter((g) => g.axis === 'y');
    expect(horizontal.map((g) => g.position).sort((a, b) => a - b)).toEqual([160, 188, 216]);
    for (const g of horizontal) expect(g.marks).toEqual([80, 136, 181, 309]);
    expect(snap!.gaps).toHaveLength(2);
    expect(snap!.gaps).toContainEqual({ axis: 'x', from: 136, to: 181, at: 188 });
    expect(snap!.gaps).toContainEqual({
      axis: 'y',
      from: 24,
      to: 160,
      at: 108,
      ext: { x1: 80, y1: 24, x2: 108, y2: 24 },
    });
  });

  it('400% 下长尺寸在可见线段内标完整距离，靠右边改放左侧，完全离屏不画标签', () => {
    const labels = distanceLabels(
      [
        { axis: 'x', at: 210, from: 40, to: 146 },
        { axis: 'y', at: 285, from: 242, to: 380 },
        { axis: 'x', at: 375, from: 160, to: 210 },
        { axis: 'y', at: 140, from: 40, to: 72 },
      ],
      0.25,
      rect(97, 89, 190, 198)
    );
    expect(labels.map((g) => g.text)).toEqual(['106', '138']);
    expect(labels[0].x).toBe(121.5);
    expect(labels[1].y).toBe(264.5);
    expect(labels[1].x + labels[1].width / 8).toBeLessThan(287);
  });

  it('未命中也实时量最近同排/列的正间距；不为测距改变自由移动的取整', () => {
    const targets = [rect(302, 91, 56, 68), rect(227.5, 98), rect(182, 206), rect(109, 312)];
    const { dx, dy, snap } = solveStudioMove(origin, 46.4, 54.7, targets, 4);
    expect([dx, dy]).toEqual([46, 55]);
    expect(snap?.guides).toEqual([]);
    expect(snap?.gaps).toEqual([
      { axis: 'x', from: 142, to: 227.5, at: 134.5 },
      { axis: 'y', from: 171, to: 312, at: 125.5 },
    ]);
  });

  it('没有邻居就量最近内边距，贴边不报零或改量对边；不受远处斜向物体影响', () => {
    const bounds = { ...rect(0, 0, 400, 300), boundary: true };
    const result = solveStudioMove(origin, -39, 151, [bounds, rect(280, 70)], 4);
    expect(result.snap?.gaps).toEqual([{ axis: 'y', at: 28, from: 267, to: 300 }]);
    expect(result.snap?.guides.map((g) => g.position)).toEqual([0]);
    expect(solveStudioMove(origin, -39, 151, [], 4).snap).toBeNull();
  });

  it('贴住左侧对象时仍显示右侧 45px，不用零间距覆盖有效标注', () => {
    const { snap } = solveStudioMove(rect(0, 0), 81, 2, [rect(24, 0), rect(181, 0)], 4);
    expect(snap?.guides.some((g) => g.axis === 'x' && g.position === 80)).toBe(true);
    expect(snap?.gaps).toEqual([{ axis: 'x', at: 28, from: 136, to: 181 }]);
  });

  it('200% 下大画板的虚线只投影到邻近边，太远的斜向物体不参与测距', () => {
    const moving = rect(0, 0, 600, 600);
    const measure = (y: number) =>
      solveStudioMove(moving, 0, 0, [rect(645, y, 300, 400)], 4, { scale: 0.5 }).snap;
    const gap = measure(600)?.gaps.find((g) => g.axis === 'x');
    expect(gap).toMatchObject({ from: 600, to: 645, ext: { x1: 645, y1: 600, x2: 645 } });
    expect(gap!.at).toBeGreaterThanOrEqual(584);
    expect(gap!.at).toBeLessThan(600);
    expect(gap!.ext?.y2).toBe(gap!.at);
    expect(measure(635)?.gaps ?? []).toEqual([]);
  });

  it('更近的等距吸附可以胜过对齐；平局优先真实边线，落定后不留下错误的等距线', () => {
    const row = [rect(0, 0, 40), rect(140, 0, 60)];
    const moving = rect(0, 0, 40);
    const { dx, snap } = solveStudioMove(moving, 71, 2, [...row, rect(74, 180)], 4);
    expect(dx).toBe(70);
    expect(snap?.gaps.filter((g) => g.axis === 'x').map((g) => [g.from, g.to])).toEqual([
      [40, 70],
      [110, 140],
    ]);
    expect(snap?.guides.some((g) => g.axis === 'x')).toBe(false);
    const tie = solveStudioMove(moving, 72, 2, [...row, rect(74, 180)], 4);
    expect(tie.dx).toBe(74);
    expect(tie.snap?.gaps.filter((g) => g.axis === 'x')).toHaveLength(1);
  });

  it('缩放容差按屏幕像素、Shift 只动一轴、Cmd 不显示标注，Dock 保留原有反馈', () => {
    const box = { left: 40, top: 60, width: 56, height: 56 };
    const drag = (x: number, keys = {}, studio = true) =>
      solveLayerDrag(box, 'move', x, 199, 2, keys, [above, right], 0, studio);
    expect(drag(84).box.left).toBe(80);
    expect(drag(85).box.left).toBe(83);
    expect(drag(84, { shiftKey: true }).box).toEqual({ ...box, top: 160 });
    expect(drag(84, { metaKey: true })).toEqual({
      box: { ...box, left: 82, top: 160 },
      snap: null,
    });
    expect(drag(84, {}, false).snap?.guides).toHaveLength(2);
    expect(drag(84).snap?.guides).toHaveLength(4);
  });

  it('实测层只吸附同级可见内容、容器和画板；剔除组内后代、壳、隐藏和完全出界的对象', () => {
    const layer = (index: number, left: number, style = {}): EditableLayer => ({
      index,
      kind: 'shape',
      line: index,
      style: { left, top: 14, width: 28, height: 28, ...style },
    });
    const items = [
      layer(0, 0),
      layer(1, 12, { width: 310, height: 170 }),
      layer(2, 22),
      layer(3, 25),
      layer(4, 70),
      layer(5, 110),
      layer(6, 128, { opacity: 0 }),
      layer(7, 184),
      layer(8, 215),
      layer(9, 520),
      layer(10, 271),
    ];
    items[10].clip = { left: 275, top: 14, width: 24, height: 13 };
    const tree = [
      [],
      [0],
      [0, 1],
      [0, 1, 2],
      [0, 1],
      [0, 1, 4],
      [0, 1],
      [0, 1, 6],
      [0],
      [0, 1],
      [0, 1],
    ].map((path, i) => ({ key: String(i), branch: true, path, simple: i === 4 }));
    const targets = studioLayerTargets(items, [items[2]], { width: 400, height: 300 }, tree, 0);
    expect(targets).toEqual([
      { ...rect(0, 0, 400, 300), boundary: true },
      { ...rect(12, 14, 310, 170), boundary: true },
      rect(110, 14, 28, 28),
      rect(275, 14, 24, 13),
    ]);
    expect(
      studioLayerTargets(items, [items[2], items[5]], { width: 400, height: 300 }, tree, 0)
    ).not.toContainEqual(rect(110, 14, 28, 28));
  });
});
