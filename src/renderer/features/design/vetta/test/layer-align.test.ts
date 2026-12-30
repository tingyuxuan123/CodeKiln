import { expect, it } from "vitest";
import { alignLayers, selectionBounds, transformSelection, selectRange } from "../src/canvas/layer-align";
import type { EditableLayer } from "../src/vetd/layer-source";

const layers: EditableLayer[] = [
	{ index: 1, kind: "shape", line: 1, style: { left: 20, top: 10, width: 40, height: 10 } },
	{ index: 4, kind: "text", line: 2, style: { left: 150, top: 100, width: 30, height: 20 } },
	{ index: 7, kind: "image", line: 3, style: { left: 80, top: 33, width: 10, height: 35 } },
];
const frame = { width: 500, height: 300 };

it("scales each child around a moving origin using independent x and y factors", () => {
	expect(selectionBounds(layers)).toEqual({ left: 20, top: 10, width: 160, height: 110 });
	const scaled = transformSelection(layers, { left: -10, top: 20, width: 320, height: 55 });
	expect(scaled.map(({ patch }) => patch.style)).toEqual([
		{ left: -10, top: 20, width: 80, height: 5 }, { left: 250, top: 65, width: 60, height: 10 },
		{ left: 110, top: 31.5, width: 20, height: 17.5 },
	]);
});

it("uses the visual edges of rotated layers while keeping a single layer's local box", () => {
	const rotated = { ...layers[0], style: { ...layers[0].style, transform: "rotate(90deg) scaleX(-1)" } };
	expect(selectionBounds([rotated])).toEqual({ left: 20, top: 10, width: 40, height: 10 });
	expect(selectionBounds([rotated, layers[1]])).toEqual({ left: 35, top: -5, width: 145, height: 125 });
	expect(alignLayers([rotated], frame, "left")[0].patch.style).toEqual({ left: -15 });
	expect(alignLayers([rotated, layers[1]], frame, "top").map(({ patch }) => patch.style?.top)).toEqual([10, -5]);
	expect(transformSelection([rotated, layers[1]], { left: 40, top: 15, width: 145, height: 125 })[0].patch.style)
		.toEqual({ left: 25, top: 30, width: 40, height: 10 });
	expect(transformSelection([rotated, layers[1]], { left: 35, top: -5, width: 290, height: 125 })[0].patch.style)
		.toEqual({ left: 25, top: 5, width: 40, height: 20 });
});

it("aligns one layer within its frame or several within the selection, preserving size", () => {
	expect(alignLayers([layers[0]], frame, "centerX")[0].patch.style).toEqual({ left: 230 });
	expect(alignLayers([layers[0]], frame, "bottom")[0].patch.style).toEqual({ top: 290 });
	expect(alignLayers(layers, frame, "right").map(({ patch }) => patch.style?.left)).toEqual([140, 150, 170]);
	expect(alignLayers(layers, frame, "centerY").map(({ patch }) => patch.style?.top)).toEqual([60, 55, 47.5]);
});

it("distributes gaps rather than centers; endpoints remain fixed for different-sized layers", () => {
	expect(alignLayers(layers, frame, "distributeX")).toEqual([{ index: 7, patch: { style: { left: 100 } } }]);
	expect(alignLayers(layers, frame, "distributeY")).toEqual([{ index: 7, patch: { style: { top: 42.5 } } }]);
	expect(alignLayers(layers.slice(0, 2), frame, "distributeX")).toEqual([]);
	expect(alignLayers([], frame, "left")).toEqual([]);
});

it("一键整理按视觉顺序规整行列，保留旋转后的外缘、尺寸和原始图层顺序", () => {
	const items: EditableLayer[] = [
		{ ...layers[0], style: { left: 72, top: 62, width: 30, height: 20 } },
		{ ...layers[1], style: { left: 10, top: 10, width: 30, height: 20 } },
		{ ...layers[2], style: { left: 60, top: 12, width: 30, height: 20 } },
		{ ...layers[0], index: 8, style: { left: 18, top: 55, width: 20, height: 30, transform: "rotate(90deg)" } },
	];
	// 视觉行间距 60 - 32 = 28；两行的水平间距分别为 20、29。
	expect(alignLayers(items, frame, "tidy")).toEqual([
		{ index: 1, patch: { style: { left: 65, top: 58 } } },
		{ index: 4, patch: { style: { left: 10, top: 10 } } },
		{ index: 7, patch: { style: { left: 65, top: 10 } } },
		{ index: 8, patch: { style: { left: 15, top: 53 } } },
	]);
	expect(alignLayers([items[0]], frame, "tidy")).toEqual([]);
});

it("extends a visual range from its anchor, excluding locked and hidden rows", () => {
	expect(selectRange(layers, 7, 1, new Set())).toEqual([7, 4, 1]);
	expect(selectRange(layers, 1, 7, new Set([4]))).toEqual([1, 7]);
	expect(selectRange(layers, undefined, 4, new Set())).toEqual([4]);
	expect(selectRange([{ ...layers[0], style: { ...layers[0].style, visibility: "hidden" } }, ...layers.slice(1)], 7, 1, new Set())).toEqual([7, 4]);
});
