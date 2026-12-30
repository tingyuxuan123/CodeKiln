import { RotateCw } from "lucide-react";
import type { EditableLayer, LayerPatch } from "../vetd/layer-source";
import { formatTransform, parseTransform, type LayerTransform } from "../vetd/layer-style";
import { radiusFromDrag, type RadiusCorner } from "./FrameRadiusHandles";
import { layerBox, rotateVector, type LayerKeys } from "./layer-gestures";
import { cornerRadii } from "./layer-values";

const corners: RadiusCorner[] = ["nw", "ne", "se", "sw"];
const scale = "var(--vetd-lscale, 1)";
type Input = { clientX: number; clientY: number } & LayerKeys;
export type DetailDrag = (point: Input) => LayerPatch | null;

// The selection rotates but is not mirrored. Map the visible handle back to CSS corner order.
function cssIndex(corner: RadiusCorner, transform: LayerTransform) {
	const top = corner.includes("n") !== transform.flipY;
	const left = corner.includes("w") !== transform.flipX;
	return top ? (left ? 0 : 1) : (left ? 3 : 2);
}

function radii(layer: EditableLayer) {
	if (layer.kind === "group") return null;
	const { width, height } = layerBox(layer.style);
	if (width < 48 || height < 48) return null;
	const raw = layer.style.borderRadius ?? 0;
	const values = cornerRadii(raw, width, height);
	if (!values || values.some((value) => !Number.isFinite(value) || value < 0)) return null;
	const [nw, ne, se, sw] = values;
	// CSS scales all corners by the same factor when neighboring radii overlap.
	const ratio = Math.min(1, width / (nw + ne), width / (sw + se), height / (nw + sw), height / (ne + se));
	const max = Math.min(width, height) / 2;
	const effective = values.map((value) => Math.min(max, value * ratio));
	return { effective, max, split: typeof raw === "string" && raw !== "50%" ? values : null };
}

/** Snapshot the original controls. Repeated previews never become the next gesture's origin. */
export function beginDetail(layer: EditableLayer, start: Input & { target: EventTarget | null }, root: HTMLElement, zoom: number): DetailDrag | null {
	if (!(start.target instanceof HTMLElement)) return null;
	const { layerRotate, layerRadius } = start.target.dataset;
	const corner = corners.find((c) => c === (layerRotate ?? layerRadius));
	if (!corner) return null;
	const transform = parseTransform(String(layer.style.transform ?? "none"));
	if (!transform) return null;
	if (layerRotate) {
		const rect = root.getBoundingClientRect();
		const box = layerBox(layer.style);
		const cx = rect.left + (box.left + box.width / 2) * zoom, cy = rect.top + (box.top + box.height / 2) * zoom;
		const x0 = start.clientX - cx, y0 = start.clientY - cy;
		return ({ clientX, clientY, shiftKey }) => {
			const x = clientX - cx, y = clientY - cy;
			if (Math.hypot(x, y) < 1 || Math.hypot(x - x0, y - y0) < 2) return null;
			const delta = Math.atan2(x0 * y - y0 * x, x0 * x + y0 * y) * 180 / Math.PI;
			const angle = transform.angle + delta;
			const next = (shiftKey ? Math.round(angle / 15) * 15 : Math.round(angle * 10) / 10) % 360;
			return { style: { transform: formatTransform({ ...transform, angle: next }) } };
		};
	}
	const radius = radii(layer);
	if (!radius) return null;
	const index = cssIndex(corner, transform);
	const { clientX: x0, clientY: y0 } = start;
	return ({ clientX, clientY, altKey }) => {
		const local = rotateVector(clientX - x0, clientY - y0, -transform.angle);
		if (Math.hypot(local.x, local.y) < 2) return null;
		const value = radiusFromDrag(radius.effective[index], corner, local.x, local.y, zoom, radius.max);
		if (value === radius.effective[index]) return null;
		const split = radius.split ?? (altKey ? radius.effective : null);
		const borderRadius = split ? split.map((r, i) => `${i === index ? value : r}px`).join(" ") : value;
		return { style: { borderRadius } };
	};
}

export function LayerDetailHandles({ layer }: { layer: EditableLayer }) {
	const transform = parseTransform(String(layer.style.transform ?? "none"));
	if (!transform) return null;
	const radius = radii(layer);
	return corners.map((corner) => {
		const left = corner.includes("w"), top = corner.includes("n");
		const value = radius?.effective[cssIndex(corner, transform)];
		const inset = `min(33%, max(${value ?? 0}px, calc(12px * ${scale})))`;
		return (
			<div key={corner} className="contents">
				<div data-layer-rotate={corner} className="pointer-events-auto absolute grid size-4 cursor-grab place-items-center rounded-full bg-popover text-[var(--vetd-selected)] opacity-0 shadow-sm hover:opacity-100"
					style={{ left: left ? 0 : "100%", top: top ? 0 : "100%", transform: `translate(-50%, -50%) scale(${scale}) translate(${left ? -13 : 13}px, ${top ? -13 : 13}px)` }}>
					<RotateCw className="pointer-events-none" size={12} />
				</div>
				{radius && <div data-layer-radius={corner} data-layer-radius-value={value}
					className="pointer-events-auto absolute size-2 cursor-pointer rounded-full border border-[var(--vetd-selected)] bg-popover shadow-sm hover:ring-2 hover:ring-[var(--vetd-selected)]"
					style={{ left: left ? inset : `calc(100% - ${inset})`, top: top ? inset : `calc(100% - ${inset})`,
						transform: `translate(-50%, -50%) scale(min(${scale}, ${radius.max / 20}))` }} />}
			</div>
		);
	});
}
