import type { EditableLayer, IndexedPatch } from "../vetd/layer-source";
import { inferGrid, layoutGrid } from "./arrange";
import { layerAngle, layerBox, layerVisible, rotatedBounds, type LayerBox } from "./layer-gestures";

export type LayerAlignment = "left" | "centerX" | "right" | "top" | "centerY" | "bottom" | "distributeX" | "distributeY" | "tidy";

export function selectionBounds(layers: readonly EditableLayer[]): LayerBox {
	if (!layers.length) return { left: 0, top: 0, width: 0, height: 0 };
	// A single selection is drawn in local axes and rotated by the surface. A group is axis-aligned.
	if (layers.length === 1) return layerBox(layers[0].style);
	let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
	for (const layer of layers) {
		const box = rotatedBounds(layerBox(layer.style), layerAngle(layer.style));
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
		const angle = layerAngle(style);
		// Scale the two local axes around the mapped center. Non-uniform scaling must not
		// introduce a skew/matrix, neither of which belongs to the static format.
		if (angle && sx !== sy && layers.length > 1) {
			const radians = angle * Math.PI / 180;
			const sin = angle % 180 === 0 ? 0 : Math.sin(radians);
			const cos = Math.abs(angle % 180) === 90 ? 0 : Math.cos(radians);
			const width = child.width * Math.hypot(sx * cos, sy * sin);
			const height = child.height * Math.hypot(sx * sin, sy * cos);
			return { index, patch: { style: {
				left: box.left + (child.left + child.width / 2 - start.left) * sx - width / 2,
				top: box.top + (child.top + child.height / 2 - start.top) * sy - height / 2, width, height,
			} } };
		}
		return { index, patch: { style: {
			left: box.left + (child.left - start.left) * sx, top: box.top + (child.top - start.top) * sy,
			width: child.width * sx, height: child.height * sy,
		} } };
	});
}

export function alignLayers(layers: readonly EditableLayer[], frame: { width: number; height: number }, mode: LayerAlignment): IndexedPatch[] {
	if (layers.length === 0) return [];
	if (mode === "tidy") {
		if (layers.length < 2) return [];
		const items = layers.map(({ index, style }) => {
			const { left, top, width, height } = rotatedBounds(layerBox(style), layerAngle(style));
			return { id: String(index), x: left, y: top, width, height };
		});
		// Reuse the canvas grid, but keep the selection's subpixel origin and local rotation axes.
		const origin = selectionBounds(layers);
		const grid = layoutGrid(items, inferGrid(items), { x: 0, y: 0 });
		return layers.map(({ index, style }, i) => {
			const item = items[i], position = grid.get(item.id)!;
			return { index, patch: { style: {
				left: origin.left + position.x + (Number(style.left) - item.x),
				top: origin.top + position.y + (Number(style.top) - item.y),
			} } };
		});
	}
	const horizontal = mode === "left" || mode === "right" || mode === "centerX" || mode === "distributeX";
	const pos = horizontal ? "left" : "top";
	const size = horizontal ? "width" : "height";
	const items = layers.map(({ index, style }) => {
		const visual = rotatedBounds(layerBox(style), layerAngle(style));
		return { index, start: visual[pos], length: visual[size], offset: Number(style[pos]) - visual[pos] };
	});
	const move = (item: (typeof items)[number], value: number) => ({ index: item.index, patch: { style: { [pos]: value + item.offset } } });
	if (mode === "distributeX" || mode === "distributeY") {
		if (items.length < 3) return [];
		items.sort((a, b) => a.start - b.start || a.index - b.index);
		const first = items[0], last = items[items.length - 1];
		const gap = (last.start + last.length - first.start - items.reduce((sum, item) => sum + item.length, 0)) / (items.length - 1);
		let cursor = first.start + first.length;
		return items.slice(1, -1).map((item) => {
			const next = cursor + gap;
			cursor = next + item.length;
			return move(item, next);
		});
	}
	const bounds = layers.length === 1 ? { left: 0, top: 0, width: frame.width, height: frame.height } : selectionBounds(layers);
	const ratio = mode === "left" || mode === "top" ? 0 : mode === "right" || mode === "bottom" ? 1 : 0.5;
	return items.map((item) => move(item, bounds[pos] + (bounds[size] - item.length) * ratio));
}

export function selectRange(ordered: readonly EditableLayer[], anchor: number | undefined, target: number, locked: ReadonlySet<number>) {
	const start = ordered.findIndex((layer) => layer.index === anchor);
	const end = ordered.findIndex((layer) => layer.index === target);
	if (end === -1) return [];
	const range = start === -1 ? [ordered[end]] : ordered.slice(Math.min(start, end), Math.max(start, end) + 1);
	if (start > end) range.reverse();
	return range.filter((layer) => !locked.has(layer.index) && layerVisible(layer.style)).map((layer) => layer.index);
}
