import type { EditableLayer, IndexedPatch, LayerSpec, LayerStyle } from "../vetd/layer-source";
import { validStyle } from "../vetd/layer-style";
import type { LayerBox } from "./layer-gestures";

export type DrawTool = LayerSpec["kind"];
export type LayerTool = "select" | DrawTool;
export type LayerDockTool = LayerTool | "hand";
export type LayerCommand = "delete" | "duplicate" | "copy" | "paste" | "copyStyle" | "pasteStyle" | "raise" | "lower" | "front" | "back" | "visibility" | "lock";
export type LayerZoom = "actual" | "fitFrame" | "fitSelection" | "zoomIn" | "zoomOut";
export type LayerShortcut = LayerDockTool | LayerCommand | LayerZoom | "selectAll";

export function nudgeLayers(layers: readonly EditableLayer[], key: string, shift: boolean): IndexedPatch[] {
	const step = shift ? 10 : 1;
	const dx = key === "ArrowLeft" ? -step : key === "ArrowRight" ? step : 0;
	const dy = key === "ArrowUp" ? -step : key === "ArrowDown" ? step : 0;
	if (!dx && !dy) return [];
	return layers.map(({ index, style }) => ({ index, patch: { style: { left: Number(style.left) + dx, top: Number(style.top) + dy } } }));
}

export function commandForKey(event: KeyboardEvent): LayerShortcut | null {
	if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return null;
	const key = event.key.toLowerCase();
	const mod = event.metaKey || event.ctrlKey;
	if (event.altKey) {
		if (!mod || event.shiftKey) return null;
		// macOS Option changes the emitted character (e.g. C → ç), not the physical key.
		if (key === "c" || event.code === "KeyC") return "copyStyle";
		if (key === "v" || event.code === "KeyV") return "pasteStyle";
		return null;
	}
	if (mod && (key === "+" || key === "=")) return "zoomIn";
	if (event.shiftKey) return mod && key === "h" ? "visibility" : mod && key === "l" ? "lock" : null;
	if (key === "[") return mod ? "back" : "lower";
	if (key === "]") return mod ? "front" : "raise";
	if (mod) {
		switch (key) {
			case "a": return "selectAll";
			case "d": return "duplicate";
			case "c": return "copy";
			case "v": return "paste";
			case "0": return "actual";
			case "1": return "fitFrame";
			case "2": return "fitSelection";
			case "-": return "zoomOut";
			default: return null;
		}
	}
	switch (key) {
		case "backspace": case "delete": return "delete";
		case "v": return "select";
		case "h": return "hand";
		case "r": return "rect";
		case "o": return "ellipse";
		case "t": return "text";
		case "l": return "line";
		default: return null;
	}
}

const appearance = ["borderRadius", "boxShadow", "border", "outline", "filter", "backdropFilter", "mixBlendMode"];
const typeStyle = ["fontSize", "fontFamily", "fontWeight", "fontStyle", "color", "textTransform", "textDecoration", "textAlign", "lineHeight", "letterSpacing"];

/** Copy paint, not geometry, crop mode, layer name, text, visibility or arbitrary source CSS. */
export function styleForPaste(source: LayerStyle, kind: EditableLayer["kind"]): LayerStyle {
	const keys = ["opacity"];
	if (kind !== "group") keys.push(...appearance);
	if (kind === "shape" || kind === "text") keys.push("background");
	if (kind === "text") keys.push(...typeStyle);
	const style: LayerStyle = {};
	for (const key of keys) if (validStyle(key, source[key])) style[key] = source[key];
	if (style.border && !style.outline) style.outline = "none";
	if (style.outline && !style.border) style.border = "none";
	return style;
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
