import type { EditableLayer, LayerStyle } from "../vetd/layer-source";

export type LayerBox = { left: number; top: number; width: number; height: number };
export const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
export type LayerEdge = (typeof handles)[number] | "move";

export function layerBox(style: LayerStyle): LayerBox {
	return { left: Number(style.left), top: Number(style.top), width: Number(style.width), height: Number(style.height) };
}

/** Absolute siblings paint by z-index, then source order. Never change their original DOM indices. */
export function hitLayer(layers: readonly EditableLayer[], x: number, y: number, locked: ReadonlySet<number>): number | null {
	let best: number | null = null;
	let highest = -Infinity;
	for (let i = layers.length - 1; i >= 0; i--) {
		const { index, style } = layers[i];
		if (style.visibility === "hidden" || style.visibility === "collapse" || style.display === "none" || Number(style.opacity) === 0 || locked.has(index)) continue;
		const box = layerBox(style);
		if (x < box.left || x >= box.left + box.width || y < box.top || y >= box.top + box.height) continue;
		const order = !style.zIndex || style.zIndex === "auto" ? 0 : Number(style.zIndex);
		if (!Number.isInteger(order)) return null;
		if (order <= highest) continue;
		highest = order;
		best = index;
	}
	return best;
}

export function dragLayer(start: LayerBox, edge: LayerEdge, dx: number, dy: number, zoom: number): LayerBox {
	const x = Math.round(dx / zoom);
	const y = Math.round(dy / zoom);
	if (edge === "move") return { ...start, left: start.left + x, top: start.top + y };
	const width = Math.max(1, start.width + (edge.includes("w") ? -x : edge.includes("e") ? x : 0));
	const height = Math.max(1, start.height + (edge.includes("n") ? -y : edge.includes("s") ? y : 0));
	return {
		left: edge.includes("w") ? start.left + start.width - width : start.left,
		top: edge.includes("n") ? start.top + start.height - height : start.top,
		width, height,
	};
}

/** A picker is RGB only. Never replace the actual CSS value just by opening it. */
export function pickerColor(value: string): string | null {
	if (/^#[\da-f]{3,4}$/i.test(value)) return `#${[...value.slice(1, 4)].map((c) => c + c).join("")}`.toLowerCase();
	if (/^#[\da-f]{6}([\da-f]{2})?$/i.test(value)) return value.slice(0, 7).toLowerCase();
	const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[\d.]+)?\s*\)$/i.exec(value);
	if (!rgb || rgb.slice(1, 4).some((n) => Number(n) > 255)) return null;
	return `#${rgb.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`;
}
