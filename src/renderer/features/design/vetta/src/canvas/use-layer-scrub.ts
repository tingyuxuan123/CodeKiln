import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { isValidLayerPatch, type LayerPatch } from "../vetd/layer-source";
import type { LayerActions } from "./LayerFields";

/** Apply speed changes to the next delta, never retroactively to the entire drag. */
export function useLayerScrub(name: string, base: number, step: number | undefined, patch: (raw: string) => LayerPatch, actions: LayerActions) {
	const [value, setValue] = useState<number | null>(null);
	const cancel = useRef<(() => void) | null>(null);
	useLayoutEffect(() => () => cancel.current?.(), []);
	if (!step || !Number.isFinite(base)) return { value, bind: undefined };
	const onPointerDown = (event: ReactPointerEvent<HTMLSpanElement>) => {
		if (event.button !== 0 || cancel.current) return;
		event.preventDefault();
		event.stopPropagation();
		const { currentTarget: label, pointerId } = event;
		if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
		label.setPointerCapture?.(pointerId);
		const controller = new AbortController();
		const options = { capture: true, signal: controller.signal };
		let x = event.clientX;
		let current = base;
		let last: LayerPatch | null = null;
		const finish = (commit: boolean) => {
			if (controller.signal.aborted) return;
			controller.abort();
			cancel.current = null;
			if (label.hasPointerCapture?.(pointerId)) label.releasePointerCapture(pointerId);
			setValue(null);
			if (last && commit) actions.commit(last);
			else if (last) actions.preview(null);
		};
		cancel.current = () => finish(false);
		const end = (e: PointerEvent) => {
			if (e.pointerId !== pointerId) return;
			e.stopPropagation();
			finish(e.type === "pointerup");
		};
		window.addEventListener("pointermove", (e) => {
			if (e.pointerId !== pointerId) return;
			e.stopPropagation();
			const delta = (e.clientX - x) * step * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
			x = e.clientX;
			if (!delta) return;
			const next = Number((current + delta).toFixed(6));
			const proposed = patch(String(next));
			if (!(actions.accepts ?? isValidLayerPatch)(proposed)) return;
			current = next;
			last = next === base ? null : proposed;
			setValue(last ? next : null);
			actions.preview(last);
		}, options);
		window.addEventListener("pointerup", end, options);
		window.addEventListener("pointercancel", end, options);
		label.addEventListener("lostpointercapture", end, options);
		window.addEventListener("blur", cancel.current, { signal: controller.signal });
		window.addEventListener("keydown", (e) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			finish(false);
		}, options);
	};
	return { value, bind: { "data-layer-scrub": name, onPointerDown, style: { cursor: "ew-resize", touchAction: "none" } } };
}
