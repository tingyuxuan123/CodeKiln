import type { EditableLayer, IndexedPatch } from "../vetd/layer-source";
import { layerBox, layerVisible, type LayerBox } from "./layer-gestures";

export type LayerAlignment = "left" | "centerX" | "right" | "top" | "centerY" | "bottom" | "distributeX" | "distributeY";

export function selectionBounds(layers: readonly EditableLayer[]): LayerBox {
	if (!layers.length) return { left: 0, top: 0, width: 0, height: 0 };
	let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
	for (const layer of layers) {
		const box = layerBox(layer.style);
		left = Math.min(left, box.left);
		top = Math.min(top, box.top);
		right = Math.max(right, box.left + box.width);
		bottom = Math.max(bottom, box.top + box.height);
	}
	return { left, top, width: right - left, height: bottom - top };
}

export function transformSelection(layers: readonly EditableLayer[], box: LayerBox): IndexedPatch[] {
	const start = selectionBounds(layers);
	if (!start.width || !start.height || box.width <= 0 || box.height <= 0) return [];
	const sx = box.width / start.width, sy = box.height / start.height;
	return layers.map(({ index, style }) => {
		const child = layerBox(style);
		return { index, patch: { style: {
			left: box.left + (child.left - start.left) * sx, top: box.top + (child.top - start.top) * sy,
			width: child.width * sx, height: child.height * sy,
		} } };
	});
}

export function alignLayers(layers: readonly EditableLayer[], frame: { width: number; height: number }, mode: LayerAlignment): IndexedPatch[] {
	if (layers.length === 0) return [];
	const horizontal = mode === "left" || mode === "right" || mode === "centerX" || mode === "distributeX";
	const pos = horizontal ? "left" : "top";
	const size = horizontal ? "width" : "height";
	const items = layers.map(({ index, style }) => ({ index, start: Number(style[pos]), length: Number(style[size]) }));
	const move = (index: number, value: number) => ({ index, patch: { style: { [pos]: value } } });
	if (mode === "distributeX" || mode === "distributeY") {
		if (items.length < 3) return [];
		items.sort((a, b) => a.start - b.start || a.index - b.index);
		const first = items[0], last = items[items.length - 1];
		const gap = (last.start + last.length - first.start - items.reduce((sum, item) => sum + item.length, 0)) / (items.length - 1);
		let cursor = first.start + first.length;
		return items.slice(1, -1).map(({ index, length }) => {
			const next = cursor + gap;
			cursor = next + length;
			return move(index, next);
		});
	}
	const bounds = layers.length === 1 ? { left: 0, top: 0, width: frame.width, height: frame.height } : selectionBounds(layers);
	const ratio = mode === "left" || mode === "top" ? 0 : mode === "right" || mode === "bottom" ? 1 : 0.5;
	return items.map(({ index, length }) => move(index, bounds[pos] + (bounds[size] - length) * ratio));
}

export function selectRange(ordered: readonly EditableLayer[], anchor: number | undefined, target: number, locked: ReadonlySet<number>) {
	const start = ordered.findIndex((layer) => layer.index === anchor);
	const end = ordered.findIndex((layer) => layer.index === target);
	if (end === -1) return [];
	const range = start === -1 ? [ordered[end]] : ordered.slice(Math.min(start, end), Math.max(start, end) + 1);
	if (start > end) range.reverse();
	return range.filter((layer) => !locked.has(layer.index) && layerVisible(layer.style)).map((layer) => layer.index);
}
