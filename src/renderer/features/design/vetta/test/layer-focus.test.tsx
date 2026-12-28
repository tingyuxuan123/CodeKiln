import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { fitLayerViewport, useLayerFocus } from "../src/canvas/layer-focus";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("centers a translated frame between the open panels and clears the top and bottom tools", () => {
	const frame = { x: -240, y: 200, width: 1000, height: 400 };
	for (const [width, left, right, start, end] of [
		[1200, true, true, 232, 912], [720, true, false, 216, 708], [720, false, true, 12, 432], [720, false, false, 12, 708],
	] as const) {
		const { zoom, x, y } = fitLayerViewport(frame, { width, height: 700 }, left, right)!;
		expect(x + frame.x * zoom).toBeCloseTo(start);
		expect(x + (frame.x + frame.width) * zoom).toBeCloseTo(end);
		expect(y + (frame.y + frame.height / 2) * zoom).toBeCloseTo((80 + 700 - 88) / 2);
	}
	expect(fitLayerViewport(frame, { width: 0, height: 700 }, true, true)).toBeNull();
});

it("restores only the original document viewport after multiple focused frames", () => {
	const root = createRoot(document.createElement("div"));
	const initial = { x: 77, y: -120, zoom: 1.4 };
	const viewportRef = { current: initial };
	const commitViewport = vi.fn();
	function Harness({ path, id }: { path: string; id?: string }) {
		useLayerFocus(path, !!id, { viewportRef, commitViewport });
		return null;
	}
	const render = (path: string, id?: string) => act(() => root.render(<Harness path={path} id={id} />));
	render("a", "frame-1");
	viewportRef.current = { x: 90, y: 40, zoom: 0.3 };
	render("a", "frame-2");
	expect(commitViewport).not.toHaveBeenCalled();
	render("a");
	expect(commitViewport).toHaveBeenCalledExactlyOnceWith(initial);
	render("a", "frame-2");
	render("b");
	expect(commitViewport).toHaveBeenCalledOnce();
	act(() => root.unmount());
});
