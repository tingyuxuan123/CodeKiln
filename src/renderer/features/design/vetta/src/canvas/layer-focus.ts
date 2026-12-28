import { useLayoutEffect, useRef } from "react";
import { fitViewport, MAX_ZOOM, type Viewport, type ViewportController, type ViewportFrameBounds } from "./use-viewport";

export const compactLayout = (width: number) => width < 860;

export function fitLayerViewport(frame: ViewportFrameBounds, size: { width: number; height: number }, left: boolean, right: boolean) {
	const x = left ? (compactLayout(size.width) ? 216 : 232) : 12;
	const y = 80;
	const bounds = { width: size.width - x - (right ? 288 : 12), height: size.height - y - 88 };
	const fit = fitViewport(frame, bounds, 0, MAX_ZOOM);
	return fit && { ...fit, x: fit.x + x, y: fit.y + y };
}

// Owned by the canvas, not the frame-keyed editor. The child fits in a passive effect,
// after this snapshot; switching frames or a delayed HMR echo must not overwrite it.
export function useLayerFocus(path: string, focused: boolean, { viewportRef, commitViewport }: Pick<ViewportController, "viewportRef" | "commitViewport">) {
	const saved = useRef<{ path: string; viewport: Viewport } | null>(null);
	useLayoutEffect(() => {
		if (saved.current?.path !== path) saved.current = null;
		if (focused) saved.current ??= { path, viewport: { ...viewportRef.current } };
		else if (saved.current) {
			const { viewport } = saved.current;
			saved.current = null;
			commitViewport(viewport);
		}
	}, [path, focused, viewportRef, commitViewport]);
}
