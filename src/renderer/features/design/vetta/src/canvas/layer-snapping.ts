import type { EditableLayer } from "../vetd/layer-source";
import { solveStudioMove } from "../../../studio/smart-guides";
import { drawBox, type DrawTool } from "./layer-commands";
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

/** Draw from a fixed point, snapping only the moving edges. Deltas and slop are screen pixels. */
export function solveLayerDraw(
	tool: DrawTool, x: number, y: number, dx: number, dy: number, zoom: number, keys: LayerKeys, targets: readonly SnapRect[],
): { box: LayerBox; snap: SnapDecoration | null } {
	if (Math.hypot(dx, dy) < 3) return { box: drawBox(tool, x, y, x, y), snap: null };
	if (tool === "image") return { box: drawBox(tool, x, y, x + dx / zoom, y + dy / zoom), snap: null };
	const line = tool === "line";
	const square = !line && keys.shiftKey;
	const vertical = line && Math.abs(dy) > Math.abs(dx);
	const horizontal = line && !vertical;
	const axes = { x: vertical ? 0 : dx < 0 ? -1 : 1, y: horizontal ? 0 : dy < 0 ? -1 : 1 };
	const origin = { left: Math.round(x), top: Math.round(y), width: vertical ? 1 : 0, height: horizontal ? 1 : 0 };
	// Keep the origin on the pixel grid without shifting the pointer by its rounding error.
	const distanceX = Math.abs(x + dx / zoom - origin.left);
	const distanceY = Math.abs(y + dy / zoom - origin.top);
	const side = Math.max(distanceX, distanceY);
	const factor = keys.altKey ? 2 : 1;
	const shape = (precise: boolean) => {
		const extent = (distance: number) => Math.max(1, factor * (precise ? distance : Math.round(distance)));
		return anchoredResize(origin, axes, vertical ? 1 : extent(square ? side : distanceX), horizontal ? 1 : extent(square ? side : distanceY), keys.altKey);
	};
	const free = shape(false);
	if (keys.ctrlKey || keys.metaKey) return { box: free, snap: null };
	const raw = shape(true);
	// A drawn square already encodes its 1:1 ratio. Use it as the initial resize bounds so
	// constrained snaps share the same minimum-size, axis conflict and guide rules as resizing.
	return snapBox(raw, raw, free, axes, false, zoom, { altKey: keys.altKey, shiftKey: square }, targets);
}

/** Always solve from the pointer-down geometry, never from the snapped preview. */
export function solveLayerDrag(
	start: LayerBox, edge: LayerEdge, dx: number, dy: number, zoom: number, keys: LayerKeys, targets: readonly SnapRect[], angle = 0, studio = false,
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
	const axes = layerAxes(edge, dx, dy, keys);
	if (studio && edge === "move" && targets.length) {
		const result = solveStudioMove(rect(rotatedBounds(start, angle)), axes.x * dx / zoom, axes.y * dy / zoom, targets, SNAP_PX / zoom, { active: axes, scale: 1 / zoom });
		return { box: { ...start, left: start.left + result.dx, top: start.top + result.dy }, snap: result.snap };
	}
	const raw = dragLayer(start, edge, dx, dy, zoom, keys, true);
	return snapBox(start, raw, free, axes, edge === "move", zoom, keys, targets, angle);
}

function snapBox(
	start: LayerBox, raw: LayerBox, free: LayerBox, axes: { x: number; y: number }, moving: boolean,
	zoom: number, keys: LayerKeys, targets: readonly SnapRect[], angle = 0,
): { box: LayerBox; snap: SnapDecoration | null } {
	const edges = (sign: number): SnapEdge[] | undefined => !sign ? [] : moving ? undefined : [sign < 0 ? "start" : "end"];
	const threshold = SNAP_PX / zoom;
	let { x, y } = solveSnap({ moving: rect(rotatedBounds(raw, angle)), targets, threshold, edges: { x: edges(axes.x), y: edges(axes.y) } });
	if (!x && !y) return { box: free, snap: null };
	let box: LayerBox;
	if (moving) {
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
