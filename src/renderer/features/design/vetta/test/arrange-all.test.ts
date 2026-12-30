import { expect, it } from "vitest";
import { arrangeAllFrames, OVERVIEW_PADDING } from "../src/canvas/arrange";
import { fitViewport } from "../src/canvas/use-viewport";

// 实际长横排的可见区内只有前两个画框，后面的画框远在屏外。
const boards = Array.from({ length: 136 }, (_, i) => ({
	id: String(i),
	x: [0, 3320, 15770, 24070][i] ?? 73870 + (i - 4) * 830,
	y: 0,
	width: i === 25 ? 1050 : 750,
	height: i % 11 === 1 ? 5208 : 1547,
}));

it.each([{ width: 1057, height: 865 }, { width: 390, height: 700 }])("整理长横排，按视口换行并完整显示所有画框 $width", (size) => {
	const result = arrangeAllFrames([...boards].reverse(), size);
	expect(result).toBeTruthy();
	const { placements, bounds } = result!;
	expect(placements.size).toBe(boards.length);
	const viewport = fitViewport(bounds, size, OVERVIEW_PADDING)!;
	const frames = boards.map((board) => ({ ...board, ...placements.get(board.id)! }));
	expect(frames[0]).toMatchObject({ x: 0, y: 0 });
	expect(new Set(frames.map((f) => f.y)).size).toBeGreaterThan(1);
	for (const [i, frame] of frames.entries()) {
		const before = frames[i - 1];
		if (before) expect(frame.y > before.y || (frame.y === before.y && frame.x > before.x)).toBe(true);
		expect(viewport.x + frame.x * viewport.zoom).toBeGreaterThanOrEqual(0);
		expect(viewport.y + frame.y * viewport.zoom).toBeGreaterThanOrEqual(0);
		expect(viewport.x + (frame.x + frame.width) * viewport.zoom).toBeLessThanOrEqual(size.width);
		expect(viewport.y + (frame.y + frame.height) * viewport.zoom).toBeLessThanOrEqual(size.height);
		expect(frames.slice(0, i).some((other) => other.x < frame.x + frame.width && frame.x < other.x + other.width &&
			other.y < frame.y + frame.height && frame.y < other.y + other.height)).toBe(false);
	}
	expect(arrangeAllFrames(frames, size)?.placements).toEqual(placements);
});
