import type { EditableLayer, LayerStyle } from "../vetd/layer-source";
import { parseTransform, validStyle } from "../vetd/layer-style";

export type LayerBox = { left: number; top: number; width: number; height: number };
export const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
export type LayerEdge = (typeof handles)[number] | "move";
export type LayerKeys = Partial<Pick<MouseEvent, "shiftKey" | "altKey" | "ctrlKey" | "metaKey">>;

export function layerBox(style: LayerStyle): LayerBox {
	return { left: Number(style.left), top: Number(style.top), width: Number(style.width), height: Number(style.height) };
}

export function layerVisible(style: LayerStyle): boolean {
	return style.visibility !== "hidden" && style.visibility !== "collapse" && style.display !== "none" && Number(style.opacity) !== 0;
}

/** Flips leave the centered rectangle unchanged. Only use angles from the shared CSS whitelist. */
export function layerAngle(style: LayerStyle): number {
	return typeof style.transform === "string" ? (parseTransform(style.transform)?.angle ?? 0) % 360 : 0;
}

export function rotateVector(x: number, y: number, angle: number) {
	const radians = angle * Math.PI / 180;
	const sin = Math.sin(radians), cos = Math.cos(radians);
	return { x: x * cos - y * sin, y: x * sin + y * cos };
}

export function rotatedBounds(box: LayerBox, angle: number): LayerBox {
	if (angle % 180 === 0) return box;
	const radians = angle * Math.PI / 180;
	const sin = Math.abs(Math.sin(radians)), cos = angle % 90 === 0 ? 0 : Math.abs(Math.cos(radians));
	const width = box.width * cos + box.height * sin;
	const height = box.height * cos + box.width * sin;
	return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height };
}

export function rotatedHandle(edge: (typeof handles)[number], angle: number) {
	return handles[(handles.indexOf(edge) + Math.round(angle / 45) % 8 + 8) % 8];
}

/** Only Ctrl/Cmd clicks need the full stack. Keep ordinary hover linear and allocation-free. */
export function hitLayer(layers: readonly EditableLayer[], x: number, y: number, locked: ReadonlySet<number>, after?: number): number | null {
	const stack: { index: number; order: number }[] | undefined = after === undefined ? undefined : [];
	let best: number | null = null;
	let highest = -Infinity;
	for (let i = layers.length - 1; i >= 0; i--) {
		const { index, style, clip } = layers[i];
		if (!layerVisible(style) || locked.has(index)) continue;
		if (clip && (x < clip.left || x >= clip.left + clip.width || y < clip.top || y >= clip.top + clip.height)) continue;
		const box = layerBox(style);
		const angle = layerAngle(style);
		if (angle) {
			const local = rotateVector(x - box.left - box.width / 2, y - box.top - box.height / 2, -angle);
			if (Math.abs(local.x) > box.width / 2 || Math.abs(local.y) > box.height / 2) continue;
		} else if (x < box.left || x >= box.left + box.width || y < box.top || y >= box.top + box.height) continue;
		const order = !style.zIndex || style.zIndex === "auto" ? 0 : Number(style.zIndex);
		if (!Number.isInteger(order)) return null;
		stack?.push({ index, order });
		if (order <= highest) continue;
		highest = order;
		best = index;
	}
	if (!stack) return best;
	// Stable sort preserves reverse source order for equal z-indices. Wrap back to the front.
	stack.sort((a, b) => b.order - a.order);
	return stack[stack.findIndex(({ index }) => index === after) + 1]?.index ?? best;
}

/** The marquee may start outside the frame. Only the visible portion of a layer can intersect it. */
export function marqueeLayers(layers: readonly EditableLayer[], box: LayerBox, frame: { width: number; height: number }, locked: ReadonlySet<number>,
	tree?: readonly { branch: boolean; path: readonly number[]; simple?: boolean }[], rootIndex?: number | null) {
	const left = Math.max(box.left, 0), right = Math.min(box.left + box.width, frame.width);
	const top = Math.max(box.top, 0), bottom = Math.min(box.top + box.height, frame.height);
	if (right <= left || bottom <= top) return [];
	const groups = new Set<number>();
	return layers.filter(({ index, style, clip }) => {
		if (rootIndex !== undefined && (index === rootIndex || tree?.[index]?.simple)) return false;
		if (locked.has(index) || !layerVisible(style)) return false;
		const b = layerBox(style);
		const angle = layerAngle(style);
		const bounds = clip ?? rotatedBounds(b, angle);
		if (bounds.left >= right || bounds.left + bounds.width <= left || bounds.top >= bottom || bounds.top + bounds.height <= top) return false;
		// DOM order visits parents first. Sweep across a layout container to select
		// its contents; enclose a whole card to move the card rather than each child.
		const row = tree?.[index];
		if (row?.path.some((i) => groups.has(i))) return false;
		if (row?.branch) {
			if (b.left < left || b.top < top || b.left + b.width > right || b.top + b.height > bottom ||
				(b.width >= frame.width && b.height >= frame.height)) return false;
			groups.add(index);
		}
		if (angle % 90 === 0) return true;
		// The other two separating axes are the layer's own edges, not its empty AABB corners.
		const local = rotateVector((left + right - b.width) / 2 - b.left, (top + bottom - b.height) / 2 - b.top, -angle);
		const reach = rotatedBounds({ left, top, width: right - left, height: bottom - top }, -angle);
		return Math.abs(local.x) * 2 < b.width + reach.width && Math.abs(local.y) * 2 < b.height + reach.height;
	});
}

/** 0 excludes an axis from both pointer deltas and snapping. Negative means the start edge. */
export function layerAxes(edge: LayerEdge, dx: number, dy: number, keys: LayerKeys) {
	if (edge !== "move") return {
		x: edge.includes("w") ? -1 : edge.includes("e") ? 1 : 0,
		y: edge.includes("n") ? -1 : edge.includes("s") ? 1 : 0,
	};
	if (!keys.shiftKey) return { x: 1, y: 1 };
	return Math.abs(dx) >= Math.abs(dy) ? { x: 1, y: 0 } : { x: 0, y: 1 };
}

/** Keep the opposite corner / side midpoint fixed, or the center for Option-resize. */
export function anchoredResize(start: LayerBox, axes: { x: number; y: number }, width: number, height: number, centered = false): LayerBox {
	return {
		left: start.left + (start.width - width) * (centered ? 0.5 : (1 - axes.x) / 2),
		top: start.top + (start.height - height) * (centered ? 0.5 : (1 - axes.y) / 2),
		width, height,
	};
}

export function dragLayer(start: LayerBox, edge: LayerEdge, dx: number, dy: number, zoom: number, keys: LayerKeys = {}, precise = false): LayerBox {
	const axes = layerAxes(edge, dx, dy, keys);
	const x = axes.x * (precise ? dx / zoom : Math.round(dx / zoom));
	const y = axes.y * (precise ? dy / zoom : Math.round(dy / zoom));
	if (edge === "move") return { ...start, left: start.left + x, top: start.top + y };
	const factor = keys.altKey ? 2 : 1;
	let width = start.width + x * factor;
	let height = start.height + y * factor;
	if (keys.shiftKey) {
		// Project onto the original diagonal; don't alternate between drivers near a corner.
		const w = axes.x ? start.width : 0;
		const h = axes.y ? start.height : 0;
		const scale = Math.max(1 / start.width, 1 / start.height, (width * w + height * h) / (w * w + h * h));
		width = start.width * scale;
		height = start.height * scale;
	}
	return anchoredResize(start, axes, Math.max(1, width), Math.max(1, height), keys.altKey);
}

/** A picker is RGB only. Never replace the actual CSS value just by opening it. */
export function pickerColor(value: string): string | null {
	if (/^#[\da-f]{3,4}$/i.test(value)) return `#${[...value.slice(1, 4)].map((c) => c + c).join("")}`.toLowerCase();
	if (/^#[\da-f]{6}([\da-f]{2})?$/i.test(value)) return value.slice(0, 7).toLowerCase();
	if (!/^rgba?\(/i.test(value) || !validStyle("color", value)) return null;
	const rgb = value.slice(value.indexOf("(") + 1, -1).trim().split(/[,\s/]+/, 3);
	return `#${rgb.map((n) => Math.round(n.endsWith("%") ? Number.parseFloat(n) * 255 / 100 : Number(n)).toString(16).padStart(2, "0")).join("")}`;
}
