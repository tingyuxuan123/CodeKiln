import { describe, expect, it } from "vitest";
import * as gestures from "../src/canvas/layer-gestures";
import { solveLayerDrag } from "../src/canvas/layer-snapping";
import type { EditableLayer } from "../src/vetd/layer-source";

const box = { left: 10, top: 20, width: 40, height: 60 };
const layer = (index: number, style = {}): EditableLayer => ({
	index, line: index + 1, kind: "shape", style: { ...box, ...style },
});

describe("layer gestures in frame coordinates", () => {
	it("selects the frontmost hit, passing through hidden and locally locked layers", () => {
		const layers = [layer(0), layer(3, { left: 15 }), layer(5, { visibility: "hidden" })];
		expect(gestures.hitLayer(layers, 20, 24, new Set())).toBe(3);
		expect(gestures.hitLayer(layers, 20, 24, new Set([3]))).toBe(0);
		expect(gestures.hitLayer(layers, 55, 24, new Set())).toBeNull();
		expect(gestures.hitLayer(layers, 16, 80, new Set())).toBeNull();
	});

	it("respects stacking order before source order and passes through non-rendered siblings", () => {
		const layers = [layer(0, { zIndex: 3 }), layer(1), layer(2, { zIndex: -2 }), layer(3, { display: "none" })];
		expect(gestures.hitLayer(layers, 20, 24, new Set())).toBe(0);
		expect(gestures.hitLayer(layers, 20, 24, new Set([0]))).toBe(1);
		expect(gestures.hitLayer([...layers, layer(4, { zIndex: "3" })], 20, 24, new Set())).toBe(4);
		expect(gestures.hitLayer([layer(0, { opacity: 0 }), layer(1, { visibility: "collapse" })], 20, 24, new Set())).toBeNull();
	});

	it("uses screen deltas at the gesture's zoom; clamps the moving edge, not the opposite one", () => {
		expect(gestures.dragLayer(box, "move", -12, 2, 0.5)).toEqual({ ...box, left: -14, top: 24 });
		expect(gestures.dragLayer(box, "nw", 120, 2, 2)).toEqual({ left: 49, top: 21, width: 1, height: 59 });
		expect(gestures.dragLayer(box, "s", 4, -200, 1)).toEqual({ ...box, height: 1 });
		expect(gestures.dragLayer(box, "se", 30, 18, 2)).toEqual({ ...box, width: 55, height: 69 });
		expect(gestures.dragLayer(box, "w", -30, 18, 2)).toEqual({ ...box, width: 55, left: -5 });
	});

	it("吸附允许恰好 1px 宽，拒绝将宽度压到 1px 以下的对齐线并保留锚点", () => {
		const target = (x: number) => [{ x, y: 100, width: 60, height: 40 }];
		const exact = solveLayerDrag(box, "e", -37, 0, 1, {}, target(11));
		expect(exact.box).toEqual({ ...box, width: 1 });
		expect(exact.snap?.guides).toMatchObject([{ axis: "x", position: 11 }]);
		expect(solveLayerDrag(box, "e", -45, 0, 1, {}, target(10))).toEqual({ box: { ...box, width: 1 }, snap: null });
		expect(solveLayerDrag(box, "w", 45, 0, 1, {}, target(49.5))).toEqual({ box: { ...box, left: 49, width: 1 }, snap: null });
		expect(solveLayerDrag(box, "e", -45, 0, 1, { altKey: true, shiftKey: true }, target(30.25))).toEqual({
			box: { left: 29.5, top: 49.25, width: 1, height: 1.5 }, snap: null,
		});
	});

	it("Shift 移动锁定主轴，Alt 不改变移动量", () => {
		expect(gestures.dragLayer(box, "move", 12, -5, 0.5, { shiftKey: true })).toEqual({ ...box, left: 34 });
		expect(gestures.dragLayer(box, "move", 4, -10, 2, { shiftKey: true, altKey: true })).toEqual({ ...box, top: 15 });
	});

	it("Shift 拖角固定对角，拖边固定对边中点，极小尺寸仍保持比例", () => {
		const shift = { shiftKey: true };
		expect(gestures.dragLayer(box, "nw", -20, -30, 1, shift)).toEqual({ left: -10, top: -10, width: 60, height: 90 });
		expect(gestures.dragLayer(box, "w", -20, 100, 1, shift)).toEqual({ left: -10, top: 5, width: 60, height: 90 });
		expect(gestures.dragLayer(box, "s", -10, 30, 1, shift)).toEqual({ left: 0, top: 20, width: 60, height: 90 });
		expect(gestures.dragLayer(box, "se", -200, -200, 1, shift)).toEqual({ ...box, width: 1, height: 1.5 });
	});

	it("Alt 对称缩放所有手柄，与 Shift 组合始终保持原中心及比例", () => {
		for (const edge of gestures.handles) {
			const dx = edge.includes("w") ? -10 : 10;
			const dy = edge.includes("n") ? -15 : 15;
			const resized = gestures.dragLayer(box, edge, dx, dy, 1, { altKey: true });
			expect(resized.left + resized.width / 2).toBe(30);
			expect(resized.top + resized.height / 2).toBe(50);
			expect(gestures.dragLayer(box, edge, dx, dy, 1, { altKey: true, shiftKey: true }))
				.toEqual({ left: 0, top: 5, width: 60, height: 90 });
		}
	});

	it("converts Moonvy colors for a native picker without treating gradients as a flat fill", () => {
		expect(gestures.pickerColor("rgba(0, 123, 255, 0.5)")).toBe("#007bff");
		expect(gestures.pickerColor("#AbC")).toBe("#aabbcc");
		expect(gestures.pickerColor("linear-gradient(45deg, rgb(12,23,34), #fff)")).toBeNull();
		expect(gestures.pickerColor("rgb(256, 0, 0)")).toBeNull();
	});
});
