import { expect, it } from "vitest";
import { inferGrid, prepareFrameMove } from "../src/canvas/arrange";

// Five rows of mobile screens; neither filenames nor the manifest array define their order.
const frames = Array.from({ length: 136 }, (_, i) => ({
	id: `p${i + 1}`, x: -90 + (i % 28) * 830, y: [10, 5410, 8342, 12326, 15186][Math.floor(i / 28)],
	width: 750, height: [5208, 2740, 3792, 2668, 2700][i / 28] ?? 1547,
}));

it("首张移到最后一张：跨行补位，按各行新的最高画框留白，原点和列数不变", () => {
	const move = prepareFrameMove([...frames].reverse(), ["p1"]);
	expect(move.ordered).toEqual(frames);
	const patches = move.placements(135)!;
	const next = frames.map((frame) => ({ ...frame, ...patches.get(frame.id) }));
	expect(next[1]).toMatchObject({ x: -90, y: 10 });
	expect(next[28]).toMatchObject({ x: -90 + 27 * 830, y: 10 });
	expect(next[29]).toMatchObject({ x: -90, y: 10 + 2740 + 192 });
	expect(next[0]).toMatchObject({ x: -90 + 23 * 830, height: 5208 });
	expect(inferGrid(next)).toEqual({
		order: [...frames.slice(1), frames[0]].map((frame) => frame.id), columns: 28, gapX: 80, gapY: 192,
	});
	for (const patch of patches.values()) expect(Object.keys(patch).sort()).toEqual(["x", "y"]);
});

it("不连续多选按原视觉顺序整体向前或向后插入，索引以移出选区后为准", () => {
	const small = frames.slice(0, 6);
	const move = prepareFrameMove(small, ["p5", "p2"]);
	const at = (index: number) => {
		const patches = move.placements(index)!;
		return inferGrid(small.map((frame) => ({ ...frame, ...patches.get(frame.id) }))).order;
	};
	expect(at(0)).toEqual(["p2", "p5", "p1", "p3", "p4", "p6"]);
	expect(at(2)).toEqual(["p1", "p3", "p2", "p5", "p4", "p6"]);
	expect(at(4)).toEqual(["p1", "p3", "p4", "p6", "p2", "p5"]);
	expect(move.placements(2)?.has("p6")).toBe(false);
});

it("原地插入不趁机整理自由布局；过期选区、全选、无效位置都不写入", () => {
	const uneven = frames.slice(0, 4).map((frame, i) => ({ ...frame, y: i }));
	const move = prepareFrameMove(uneven, ["p2", "p3"]);
	for (const index of [1, -1, 3, 0.1, Number.NaN]) expect(move.placements(index)).toBeNull();
	for (const ids of [[], ["p2", "missing"], uneven.map((f) => f.id)]) {
		expect(prepareFrameMove(uneven, ids).placements(0)).toBeNull();
	}
});
