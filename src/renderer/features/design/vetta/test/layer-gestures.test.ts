import { describe, expect, it } from "vitest";
import * as gestures from "../src/canvas/layer-gestures";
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

	it("converts Moonvy colors for a native picker without treating gradients as a flat fill", () => {
		expect(gestures.pickerColor("rgba(0, 123, 255, 0.5)")).toBe("#007bff");
		expect(gestures.pickerColor("#AbC")).toBe("#aabbcc");
		expect(gestures.pickerColor("linear-gradient(45deg, rgb(12,23,34), #fff)")).toBeNull();
		expect(gestures.pickerColor("rgb(256, 0, 0)")).toBeNull();
	});
});
