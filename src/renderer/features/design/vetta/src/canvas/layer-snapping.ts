import type { EditableLayer } from "../vetd/layer-source";
import { anchoredResize, dragLayer, layerAngle, layerAxes, layerBox, layerVisible, rotatedBounds, rotatedHandle, rotateVector, type LayerBox, type LayerEdge, type LayerKeys } from "./layer-gestures";
import { describeSnap, solveSnap, type SnapDecoration, type SnapEdge, type SnapRect } from "./snap";

const SNAP_PX = 4;

function rect({ left, top, width, height }: LayerBox): SnapRect {
	return { x: left, y: top, width, height };
}

/** Snapshot once on pointer-down. Locked layers are still visible alignment references. */
export function layerTargets(layers: readonly EditableLayer[], excluded: ReadonlySet<number>, frame: { width: number; height: number }): SnapRect[] {
	return [
		{ x: 0, y: 0, width: frame.width, height: frame.height },
		...layers.filter((layer) => !excluded.has(layer.index) && layerVisible(layer.style))
			.map(({ style }) => rect(rotatedBounds(layerBox(style), layerAngle(style)))),
	];
}

/** Always solve from the pointer-down geometry, never from the snapped preview. */
export function solveLayerDrag(
	start: LayerBox, edge: LayerEdge, dx: number, dy: number, zoom: number, keys: LayerKeys, targets: readonly SnapRect[], angle = 0,
): { box: LayerBox; snap: SnapDecoration | null } {
	if (angle && edge !== "move") {
		if (angle % 90 === 0) {
			// Quarter-turns still have axis-aligned edges. Solve in world coordinates, then swap back.
			const result = solveLayerDrag(rotatedBounds(start, angle), rotatedHandle(edge, angle), dx, dy, zoom, keys, targets);
			return { box: rotatedBounds(result.box, -angle), snap: result.snap };
		}
		// Oblique edges cannot align to an axis guide. Resize locally and rotate the center's
		// displacement back to world space, keeping the opposite anchor fixed through the drag.
		const local = rotateVector(dx, dy, -angle);
		const next = dragLayer(start, edge, local.x, local.y, zoom, keys);
		const dw = (next.width - start.width) / 2, dh = (next.height - start.height) / 2;
		const shift = rotateVector(next.left - start.left + dw, next.top - start.top + dh, angle);
		return { box: { ...next, left: start.left - dw + shift.x, top: start.top - dh + shift.y }, snap: null };
	}
	const free = dragLayer(start, edge, dx, dy, zoom, keys);
	if (keys.ctrlKey || keys.metaKey) return { box: free, snap: null };
	// Test the actual pointer location, not its rounded world pixel (especially at high zoom).
	const raw = dragLayer(start, edge, dx, dy, zoom, keys, true);
	const axes = layerAxes(edge, dx, dy, keys);
	const edges = (sign: number): SnapEdge[] | undefined => !sign ? [] : edge === "move" ? undefined : [sign < 0 ? "start" : "end"];
	const threshold = SNAP_PX / zoom;
	let { x, y } = solveSnap({ moving: rect(rotatedBounds(raw, angle)), targets, threshold, edges: { x: edges(axes.x), y: edges(axes.y) } });
	if (!x && !y) return { box: free, snap: null };
	let box: LayerBox;
	if (edge === "move") {
		box = { ...free, left: x ? raw.left + x.offset : free.left, top: y ? raw.top + y.offset : free.top };
	} else {
		const factor = keys.altKey ? 2 : 1;
		const width = raw.width + (x?.offset ?? 0) * axes.x * factor;
		const height = raw.height + (y?.offset ?? 0) * axes.y * factor;
		if (width < 1) x = null;
		if (height < 1) y = null;
		if (keys.shiftKey) {
			// There is only one degree of freedom. Pick the smaller change of scale, rejecting
			// any snap that would move the other dragged edge outside the screen tolerance.
			const byX = width * start.height / start.width;
			const byY = height * start.width / start.height;
			if (byX < 1 || (axes.y && Math.abs(byX - raw.height) > threshold * factor)) x = null;
			if (byY < 1 || (axes.x && Math.abs(byY - raw.width) > threshold * factor)) y = null;
			if (x && y && Math.abs(byX - height) > 1e-6) {
				if (Math.abs(x.offset) / start.width <= Math.abs(y.offset) / start.height) y = null;
				else x = null;
			}
			if (!x && !y) return { box: free, snap: null };
			box = anchoredResize(start, axes, x ? width : byY, x ? byX : height, keys.altKey);
		} else {
			box = anchoredResize(start, axes, x ? width : free.width, y ? height : free.height, keys.altKey);
		}
	}
	return { box, snap: x || y ? describeSnap(rect(rotatedBounds(box, angle)), targets, { x, y }) : null };
}
