import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, type RefObject } from "react";
import { fitViewport, MAX_ZOOM, type Viewport, type ViewportController, type ViewportFrameBounds } from "./use-viewport";

export const compactLayout = (width: number) => width < 860;
type FocusView = Pick<ViewportController, "containerRef" | "sizeRef" | "commitViewport">;
export type LayerPanels = { left: boolean; right: boolean; compactTab: "layers" | "properties" | null };

export function visiblePanels(width: number, { left, right, compactTab }: LayerPanels) {
	return compactLayout(width) ? { left: compactTab === "layers", right: compactTab === "properties" } : { left, right };
}

export function fitLayerViewport(frame: ViewportFrameBounds, size: { width: number; height: number }, left: boolean, right: boolean, actual = false) {
	const x = left ? (compactLayout(size.width) ? 216 : 232) : 12;
	const y = 80;
	const bounds = { width: size.width - x - (right ? 288 : 12), height: size.height - y - 88 };
	if (actual && bounds.width > 0 && bounds.height > 0) return {
		x: x + (bounds.width - frame.width) / 2 - frame.x,
		y: y + (bounds.height - frame.height) / 2 - frame.y, zoom: 1,
	};
	const fit = fitViewport(frame, bounds, 0, MAX_ZOOM);
	return fit && { ...fit, x: fit.x + x, y: fit.y + y };
}

// useWidthLevel's compact state can lag the first measurement by one render. Resolve panels
// from that very measurement; once it succeeds, only an explicit action may fit again.
export function useLayerFit(
	{ id, x, y, width, height }: ViewportFrameBounds & { id: string },
	{ containerRef, sizeRef, commitViewport }: FocusView,
	{ left, right, compactTab }: LayerPanels,
	fitRef?: RefObject<(() => void) | null>,
	enabled = true,
) {
	const fitted = useRef<string | null>(null);
	const fit = useCallback((target?: ViewportFrameBounds, actual = false) => {
		const el = containerRef.current;
		const size = el?.clientWidth && el.clientHeight ? { width: el.clientWidth, height: el.clientHeight } : sizeRef.current;
		const panels = visiblePanels(size.width, { left, right, compactTab });
		const next = fitLayerViewport(target ?? { x, y, width, height }, size, panels.left, panels.right, actual);
		if (!next) return false;
		fitted.current = id;
		commitViewport(next);
		return true;
	}, [containerRef, sizeRef, commitViewport, id, x, y, width, height, left, right, compactTab]);
	useImperativeHandle(fitRef, () => () => fit(), [fit]);
	useEffect(() => {
		if (!enabled || fitted.current === id || fit() || !containerRef.current || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => {
			if (fitted.current === id || fit()) observer.disconnect();
		});
		observer.observe(containerRef.current);
		return () => observer.disconnect();
	}, [id, fit, containerRef, enabled]);
	return fit;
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
