import type { LayerSpec } from "../vetd/layer-source";
import type { LayerBox } from "./layer-gestures";

export type DrawTool = LayerSpec["kind"];
export type LayerTool = "select" | DrawTool;
export type LayerCommand = "delete" | "duplicate" | "copy" | "paste" | "raise" | "lower" | "front" | "back" | "visibility" | "lock";
export type LayerShortcut = LayerTool | LayerCommand;

export function commandForKey(event: KeyboardEvent): LayerShortcut | null {
	if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || event.altKey) return null;
	const key = event.key.toLowerCase();
	const mod = event.metaKey || event.ctrlKey;
	if (event.shiftKey) return mod && key === "h" ? "visibility" : mod && key === "l" ? "lock" : null;
	if (key === "[") return mod ? "back" : "lower";
	if (key === "]") return mod ? "front" : "raise";
	if (mod) return key === "d" ? "duplicate" : key === "c" ? "copy" : key === "v" ? "paste" : null;
	switch (key) {
		case "backspace": case "delete": return "delete";
		case "v": return "select";
		case "r": return "rect";
		case "o": return "ellipse";
		case "t": return "text";
		case "l": return "line";
		default: return null;
	}
}

/** The panel is top-first. The mutation target is the old occupant of the final paint slot. */
export function dropTarget(order: readonly number[], from: number, target: number, above: boolean): number {
	const start = order.indexOf(from);
	const boundary = order.indexOf(target) + (above ? 1 : 0);
	return order[boundary - (start < boundary ? 1 : 0)] ?? from;
}

export function reorderIndices(order: readonly number[], from: number, to: number) {
	const result = [...order];
	result.splice(order.indexOf(from), 1);
	result.splice(order.indexOf(to), 0, from);
	return result;
}

const defaults = { rect: [120, 80], ellipse: [100, 100], text: [160, 32], image: [180, 120], line: [120, 1] };
export function drawBox(tool: DrawTool, x: number, y: number, endX: number, endY: number): LayerBox {
	const dx = Math.round(endX - x);
	const dy = Math.round(endY - y);
	const click = !dx && !dy;
	const [w, h] = defaults[tool];
	const vertical = tool === "line" && Math.abs(dy) > Math.abs(dx);
	const horizontal = tool === "line" && !vertical;
	return {
		left: Math.round(x) + (vertical ? 0 : Math.min(dx, 0)),
		top: Math.round(y) + (horizontal ? 0 : Math.min(dy, 0)),
		width: click ? w : vertical ? 1 : Math.max(1, Math.abs(dx)),
		height: click ? h : horizontal ? 1 : Math.max(1, Math.abs(dy)),
	};
}
