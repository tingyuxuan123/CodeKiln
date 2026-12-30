/**
 * 视口数学（编辑态画布与只读预览画布共用，见 src/canvas/use-viewport.ts）。
 * 这里测的是两处都依赖的不变量：绕定点缩放时锚点不动、fit 后内容完整可见且居中。
 */
import { expect, it } from "vitest";
import {
	clampZoom,
	fitViewport,
	MAX_ZOOM,
	MIN_ZOOM,
	recoverViewportForFrames,
	resetZoomViewport,
	viewportShowsAnyFrame,
	zoomAround,
} from "../src/canvas/use-viewport";

/** 容器内坐标 → 世界坐标（与 useViewport.toWorld 同一条换算）。 */
function toWorld(viewport: { x: number; y: number; zoom: number }, localX: number, localY: number) {
	return { x: (localX - viewport.x) / viewport.zoom, y: (localY - viewport.y) / viewport.zoom };
}

it("keeps the anchor point fixed while zooming", () => {
	const current = { x: -120, y: 40, zoom: 0.75 };
	const before = toWorld(current, 300, 200);
	const after = toWorld(zoomAround(current, 1.8, 300, 200), 300, 200);
	expect(after.x).toBeCloseTo(before.x, 6);
	expect(after.y).toBeCloseTo(before.y, 6);
});

it("clamps zoom at both ends, anchor still fixed", () => {
	const current = { x: 0, y: 0, zoom: 1 };
	expect(zoomAround(current, 1000, 50, 50).zoom).toBe(MAX_ZOOM);
	expect(zoomAround(current, 0.000001, 50, 50).zoom).toBe(MIN_ZOOM);
	expect(clampZoom(2)).toBe(2);
	const clamped = zoomAround(current, 1000, 50, 50);
	expect(toWorld(clamped, 50, 50)).toEqual(toWorld(current, 50, 50));
});

it("fits content inside the container with padding, centred", () => {
	const content = { x: 100, y: 100, width: 800, height: 400 };
	const size = { width: 500, height: 500 };
	const viewport = fitViewport(content, size, 20);
	if (!viewport) throw new Error("expected a viewport");
	// 460 可用宽度 / 800 内容宽度：宽度是短边，所以由它定缩放。
	expect(viewport.zoom).toBeCloseTo(460 / 800, 6);
	const topLeft = toWorld(viewport, 0, 0);
	const bottomRight = toWorld(viewport, size.width, size.height);
	expect(topLeft.x).toBeLessThanOrEqual(content.x);
	expect(topLeft.y).toBeLessThanOrEqual(content.y);
	expect(bottomRight.x).toBeGreaterThanOrEqual(content.x + content.width);
	expect(bottomRight.y).toBeGreaterThanOrEqual(content.y + content.height);
	// 居中：两侧留白相等。
	expect(content.x - topLeft.x).toBeCloseTo(bottomRight.x - (content.x + content.width), 6);
});

it("大稿件网格可以缩到 5% 以下，放大时不会跳回旧下限", () => {
	const content = { x: 0, y: 0, width: 21000, height: 23000 };
	const viewport = fitViewport(content, { width: 1057, height: 865 }, 72)!;
	expect(viewport.zoom * content.height).toBeLessThanOrEqual(865 - 144);
	expect(zoomAround(viewport, viewport.zoom * 1.2, 500, 400).zoom).toBeCloseTo(viewport.zoom * 1.2);
});

it("never enlarges past 1:1 by default", () => {
	const viewport = fitViewport({ x: 0, y: 0, width: 100, height: 100 }, { width: 1000, height: 1000 }, 20);
	expect(viewport?.zoom).toBe(1);
});

it("returns null when there is nothing to fit or the container is unmeasured", () => {
	expect(fitViewport(null, { width: 100, height: 100 }, 20)).toBeNull();
	expect(fitViewport({ x: 0, y: 0, width: 0, height: 0 }, { width: 100, height: 100 }, 20)).toBeNull();
	expect(fitViewport({ x: 0, y: 0, width: 10, height: 10 }, { width: 0, height: 0 }, 20)).toBeNull();
});

it("detects when the viewport is stranded off-canvas with zero visible frames", () => {
	const frames = [
		{ id: "board-01", x: 14377, y: 0, width: 750, height: 1547 },
		{ id: "board-09", x: 27, y: 19, width: 750, height: 1547 },
	];
	const size = { width: 856, height: 783 };
	expect(viewportShowsAnyFrame({ zoom: 0.6266, x: 33403.75, y: 27305.13 }, size, frames)).toBe(false);
	expect(viewportShowsAnyFrame({ zoom: 0.4, x: -5532, y: 80 }, size, frames)).toBe(true);
	expect(viewportShowsAnyFrame({ zoom: 1, x: 0, y: 0 }, { width: 0, height: 0 }, frames)).toBe(false);
	expect(viewportShowsAnyFrame({ zoom: 1, x: 0, y: 0 }, size, [])).toBe(false);
});

it("recovers onto all frames when legible, or focuses a target artboard on huge multi-board layouts", () => {
	const size = { width: 856, height: 783 };
	// Small 2-frame layout: fit everything.
	const small = [
		{ id: "a", x: 0, y: 0, width: 390, height: 844 },
		{ id: "b", x: 470, y: 0, width: 390, height: 844 },
	];
	const fittedSmall = recoverViewportForFrames(small, size);
	expect(fittedSmall).not.toBeNull();
	expect(fittedSmall!.zoom).toBeGreaterThanOrEqual(0.2);
	expect(viewportShowsAnyFrame(fittedSmall!, size, small)).toBe(true);

	// Huge 45-board Moonvy layout spanning 21,224px: don't shrink to unreadable 0.05 zoom;
	// focus on the first preferred or top-left artboard at legible scale.
	const huge = [
		{ id: "board-01", x: 14377, y: 0, width: 750, height: 1547 },
		{ id: "board-09", x: 27, y: 19, width: 750, height: 1547 },
		{ id: "board-45", x: 20474, y: 0, width: 750, height: 1828 },
	];
	const recovered = recoverViewportForFrames(huge, size, ["board-45"]);
	expect(recovered).not.toBeNull();
	expect(recovered!.zoom).toBeGreaterThanOrEqual(0.3);
	expect(viewportShowsAnyFrame(recovered!, size, [huge[2]])).toBe(true);

	const fallback = recoverViewportForFrames(huge, size);
	expect(fallback).not.toBeNull();
	expect(fallback!.zoom).toBeGreaterThanOrEqual(0.3);
	expect(viewportShowsAnyFrame(fallback!, size, [huge[1]])).toBe(true);
});

it("resets zoom around the viewport center when on-canvas, and recovers to frames when stranded", () => {
	const frames = [
		{ id: "board-01", x: 14377, y: 0, width: 750, height: 1547 },
		{ id: "board-09", x: 27, y: 19, width: 750, height: 1547 },
	];
	const size = { width: 856, height: 783 };
	// On-canvas: keep the world point at container center fixed while zooming to 100%.
	const onBoard = { zoom: 0.4, x: -5532, y: 80 };
	const beforeCenter = toWorld(onBoard, size.width / 2, size.height / 2);
	const reset = resetZoomViewport(onBoard, size, frames);
	expect(reset.zoom).toBe(1);
	const afterCenter = toWorld(reset, size.width / 2, size.height / 2);
	expect(afterCenter.x).toBeCloseTo(beforeCenter.x, 5);
	expect(afterCenter.y).toBeCloseTo(beforeCenter.y, 5);
	expect(viewportShowsAnyFrame(reset, size, frames)).toBe(true);

	// Off-canvas (stranded): recover back onto frames instead of staying lost at 100%.
	const stranded = { zoom: 0.6266, x: 33403.75, y: 27305.13 };
	const recovered = resetZoomViewport(stranded, size, frames);
	expect(viewportShowsAnyFrame(recovered, size, frames)).toBe(true);
});
