import { useTranslation } from "@vetta-org/plugin-sdk";
import { useEffect, useEffectEvent, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { measureGuides } from "../../../mounts/ps-inspect";
import type { EditableLayer, LayerPatch } from "../vetd/layer-source";
import type { VetdFrameEntry } from "../vetd/manifest-types";
import { handles, hitLayer, layerAxes, layerBox, layerVisible, type LayerBox, type LayerEdge, type LayerKeys } from "./layer-gestures";
import { layerTargets, solveLayerDrag } from "./layer-snapping";
import { LayerText, type LayerActions } from "./LayerFields";
import { useFrameInput } from "./frame-input";
import { drawBox, type DrawTool, type LayerTool } from "./layer-commands";
import type { SnapDecoration, SnapRect } from "./snap";
import { SnapGuides } from "./SnapGuides";

interface LayerSurfaceProps {
	frame: VetdFrameEntry;
	layers: readonly EditableLayer[];
	locked: ReadonlySet<number>;
	selected: EditableLayer | undefined;
	draft: LayerPatch | null;
	panActive: boolean;
	getZoom(): number;
	pick(index: number | null): void;
	actions: LayerActions;
	onClose(): void;
	tool?: LayerTool;
	onDraw?(kind: DrawTool, box: LayerBox): void;
	onDuplicate?(offset: { x: number; y: number }): void;
}

type Point = { clientX: number; clientY: number };
type Drag = Point & {
	id: number; zoom: number; edge: LayerEdge; layer: EditableLayer; targets: SnapRect[];
	duplicate?: boolean;
	axisLock?: ReturnType<typeof layerAxes>;
};

const scale = "var(--vetd-lscale, 1)";
const outline = `calc(1.5px * ${scale}) solid var(--vetd-selected)`;
const unlocked = new Set<number>();

function LayerMeasure({ box, target, frame }: { box: LayerBox; target?: EditableLayer; frame: VetdFrameEntry }) {
	const rect = ({ left, top, width, height }: LayerBox) => ({ x: left, y: top, w: width, h: height });
	const other = target ? rect(layerBox(target.style)) : { x: 0, y: 0, w: frame.width, h: frame.height };
	const guides = measureGuides(rect(box), other, 1);
	if (!guides.length) return null;
	return (
		<div data-layer-measure={target?.index ?? "frame"} aria-hidden="true" className="pointer-events-none absolute inset-0">
			<svg className="absolute inset-0 size-full overflow-visible text-[var(--destructive)]">
				{guides.map(({ axis, x1, y1, x2, y2, ext }) => (
					<g key={`${axis}-${x1}-${y1}`} stroke="currentColor">
						{ext && <line {...ext} strokeOpacity={0.55} strokeDasharray="3 3" strokeWidth={`calc(1px * ${scale})`} />}
						<line x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={`calc(1.25px * ${scale})`} />
					</g>
				))}
			</svg>
			{guides.map(({ axis, x1, y1, x2, y2, label }) => (
				<span key={`${axis}-${x1}-${y1}`} data-layer-distance={axis}
					className="absolute whitespace-nowrap rounded-sm bg-[var(--destructive)] px-1 py-px text-[10px] font-medium leading-tight text-[var(--destructive-foreground)] tabular-nums shadow-xs"
					style={{ left: (x1 + x2) / 2, top: (y1 + y2) / 2, transform: `translate(-50%, -50%) scale(${scale})` }}>{label}</span>
			))}
		</div>
	);
}

/** This surface lives in the transformed canvas world, not inside the untrusted design iframe. */
export function LayerSurface({ frame, layers, locked, selected, draft, panActive, getZoom, pick, actions, onClose, tool = "select", onDraw, onDuplicate }: LayerSurfaceProps) {
	const { t } = useTranslation();
	const drag = useRef<Drag | null>(null);
	const drawing = useRef<(Point & { id: number; tool: DrawTool; x: number; y: number; zoom: number }) | null>(null);
	const [creation, setCreation] = useState<LayerBox | null>(null);
	const creationBox = (point: Point) => {
		const start = drawing.current!;
		const dx = point.clientX - start.clientX;
		const dy = point.clientY - start.clientY;
		const click = Math.hypot(dx, dy) < 3;
		return drawBox(start.tool, start.x, start.y, start.x + (click ? 0 : dx / start.zoom), start.y + (click ? 0 : dy / start.zoom));
	};
	const pointer = useRef<Point | null>(null);
	const surface = useRef<HTMLDivElement>(null);
	const [hover, setHover] = useState<number | null>(null);
	const [measuring, setMeasuring] = useState(false);
	const [snap, setSnap] = useState<SnapDecoration | null>(null);
	const [typing, setTyping] = useState<number | null>(null);
	const hoverLayer = layers.find((layer) => layer.index === hover && layer.index !== selected?.index);
	const box = selected && layerVisible(selected.style) ? layerBox({ ...selected.style, ...draft?.style }) : null;
	const hit = (x: number, y: number, includeLocked = false) => {
		const rect = surface.current!.getBoundingClientRect();
		return hitLayer(layers, (x - rect.left) / getZoom(), (y - rect.top) / getZoom(), includeLocked ? unlocked : locked);
	};
	const resolve = (start: Drag, input: Point & LayerKeys) => {
		let dx = input.clientX - start.clientX;
		let dy = input.clientY - start.clientY;
		if (!input.shiftKey) start.axisLock = undefined;
		if (Math.hypot(dx, dy) < 2 || start.layer !== selected || locked.has(start.layer.index) || panActive) return null;
		if (start.edge === "move" && input.shiftKey) {
			// Latch until Shift is released so a diagonal wobble cannot flip the entire drag.
			start.axisLock ??= layerAxes(start.edge, dx, dy, input);
			dx *= start.axisLock.x;
			dy *= start.axisLock.y;
			if (!dx && !dy) return null;
		}
		return solveLayerDrag(layerBox(start.layer.style), start.edge, dx, dy, start.zoom, input, start.targets);
	};
	const apply = (input: Point & LayerKeys) => {
		if (drawing.current) { setCreation(creationBox(input)); return; }
		const start = drag.current;
		if (!start) {
			setHover(hit(input.clientX, input.clientY, input.altKey));
			setMeasuring(Boolean(input.altKey));
			return;
		}
		const result = resolve(start, input);
		setSnap(result?.snap ?? null);
		actions.preview(result ? { style: result.box } : null);
	};
	const sample = useFrameInput(apply);
	const clearInput = () => {
		sample.cancel();
		pointer.current = null;
		setHover(null);
		setMeasuring(false);
		setSnap(null);
	};
	const cancelDrag = () => {
		clearInput();
		if (drawing.current) {
			const { id } = drawing.current;
			drawing.current = null;
			setCreation(null);
			if (surface.current?.hasPointerCapture(id)) surface.current.releasePointerCapture(id);
		}
		const start = drag.current;
		if (!start) return;
		drag.current = null;
		if (surface.current?.hasPointerCapture(start.id)) surface.current.releasePointerCapture(start.id);
		actions.preview(null);
	};
	useEffect(() => {
		if (panActive || typing !== null || (drawing.current && drawing.current.tool !== tool) || (drag.current && (tool !== "select" || drag.current.layer !== selected || locked.has(drag.current.layer.index)))) cancelDrag();
		if (typing !== null && typing !== selected?.index) setTyping(null);
	}, [panActive, selected, locked, typing, tool]);
	// A modifier can change without any pointer movement. Drop queued samples with old flags.
	const modifier = useEffectEvent((event: KeyboardEvent) => {
		if (!pointer.current || event.repeat || panActive || typing !== null) return;
		if (!["Alt", "Control", "Meta", "Shift"].includes(event.key) || (!drag.current && event.key !== "Alt")) return;
		const { shiftKey, altKey, ctrlKey, metaKey } = event;
		sample.cancel();
		apply({ ...pointer.current, shiftKey, altKey, ctrlKey, metaKey });
	});
	const blur = useEffectEvent(cancelDrag);
	useEffect(() => {
		window.addEventListener("keydown", modifier);
		window.addEventListener("keyup", modifier);
		window.addEventListener("blur", blur);
		return () => {
			window.removeEventListener("keydown", modifier);
			window.removeEventListener("keyup", modifier);
			window.removeEventListener("blur", blur);
		};
	}, []);
	const begin = (event: PointerEvent<HTMLDivElement>) => {
		event.stopPropagation();
		if (event.button !== 0 || drawing.current || drag.current || panActive) return;
		if (tool !== "select") {
			event.currentTarget.focus({ preventScroll: true });
			clearInput();
			const rect = event.currentTarget.getBoundingClientRect();
			const { clientX, clientY, pointerId: id } = event;
			const zoom = getZoom();
			drawing.current = { id, clientX, clientY, zoom, tool, x: (clientX - rect.left) / zoom, y: (clientY - rect.top) / zoom };
			event.currentTarget.setPointerCapture(id);
			return;
		}
		const edge = handles.find((edge) => event.target instanceof HTMLElement && event.target.dataset.layerHandle === edge) ?? "move";
		const index = edge !== "move" ? selected?.index ?? null : hit(event.clientX, event.clientY);
		event.currentTarget.focus({ preventScroll: true });
		setTyping(null);
		clearInput();
		pick(index);
		const layer = layers.find((item) => item.index === index);
		if (!layer || locked.has(layer.index)) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		drag.current = { id: event.pointerId, edge, layer, clientX: event.clientX, clientY: event.clientY, zoom: getZoom(), targets: layerTargets(layers, layer.index, frame), duplicate: edge === "move" && event.altKey };
	};
	const finish = (event: PointerEvent<HTMLDivElement>) => {
		if (drawing.current?.id === event.pointerId) {
			const next = creationBox(event);
			const kind = drawing.current.tool;
			drawing.current = null;
			setCreation(null);
			clearInput();
			onDraw?.(kind, next);
			return;
		}
		const start = drag.current;
		if (start?.id !== event.pointerId) return;
		clearInput();
		pointer.current = { clientX: event.clientX, clientY: event.clientY };
		drag.current = null;
		const result = resolve(start, event);
		if (result && start.duplicate && onDuplicate) {
			const original = layerBox(start.layer.style);
			actions.preview(null);
			onDuplicate({ x: result.box.left - original.left, y: result.box.top - original.top });
		} else if (result) actions.commit({ style: result.box });
		else actions.preview(null);
	};
	return (
		<div ref={surface} data-layer-surface="" role="application" tabIndex={0} aria-label={t("layer.edit")}
			className="absolute z-20 touch-none outline-none"
			style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height, pointerEvents: panActive ? "none" : "auto", cursor: tool !== "select" ? "crosshair" : hover !== null ? "move" : "default" }}
			onPointerDown={begin}
			onPointerMove={({ clientX, clientY, pointerId, shiftKey, altKey, ctrlKey, metaKey }) => {
				if (panActive || typing !== null || (drag.current && drag.current.id !== pointerId) || (drawing.current && drawing.current.id !== pointerId)) return;
				pointer.current = { clientX, clientY };
				sample.push({ clientX, clientY, shiftKey, altKey, ctrlKey, metaKey });
			}}
			onPointerLeave={() => { if (!drag.current && !drawing.current) clearInput(); }}
			onBlur={(e) => { if (e.target === e.currentTarget) cancelDrag(); }}
			onPointerUp={finish}
			onPointerCancel={(e) => { if (!drag.current || e.pointerId === drag.current.id) cancelDrag(); }}
			onLostPointerCapture={(e) => { if (e.pointerId === drag.current?.id || e.pointerId === drawing.current?.id) cancelDrag(); }}
			onDoubleClick={(event) => {
				const index = hit(event.clientX, event.clientY);
				if (index === null || !layers.some((layer) => layer.index === index && layer.text !== undefined)) return;
				pick(index);
				setTyping(index);
			}}
			onKeyDown={(event) => {
				if (event.target !== event.currentTarget) return;
				if (event.key === "Escape") {
					if (drag.current || drawing.current) cancelDrag();
					else if (selected) pick(null);
					else onClose();
					return;
				}
				if (!selected || !box || locked.has(selected.index) || drag.current || event.ctrlKey || event.metaKey || event.altKey) return;
				if (event.key === "Enter" && selected.text !== undefined) setTyping(selected.index);
				const step = event.shiftKey ? 10 : 1;
				const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
				const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
				if (dx || dy) {
					event.preventDefault();
					actions.commit({ style: { left: box.left + dx, top: box.top + dy } });
				}
			}}
		>
			{creation && <div data-layer-creation="" className="pointer-events-none absolute bg-[var(--selection)]" style={{ ...creation, outline, borderRadius: tool === "ellipse" ? "50%" : 0 }} />}
			{tool === "select" && !panActive && hoverLayer && <div data-layer-hover={hoverLayer.index} className="pointer-events-none absolute opacity-70" style={{ ...layerBox(hoverLayer.style), outline }} />}
			{!panActive && selected && box && !locked.has(selected.index) ? (
				<div data-layer-selection={selected.index} className="pointer-events-none absolute" style={{ ...box, outline }}>
					{handles.map((edge) => (
						<div key={edge} data-layer-handle={edge} className="pointer-events-auto absolute size-2 border border-[var(--vetd-selected)] bg-popover"
							style={{
								top: edge.includes("n") ? 0 : edge.includes("s") ? "100%" : "50%",
								left: edge.includes("w") ? 0 : edge.includes("e") ? "100%" : "50%",
								transform: `translate(-50%, -50%) scale(${scale})`, cursor: `${edge}-resize`,
							}} />
					))}
					<span className="absolute left-1/2 top-full origin-top whitespace-nowrap rounded-sm bg-[var(--vetd-selected)] px-1.5 py-0.5 text-[11px] text-white tabular-nums"
						style={{ transform: `translateX(-50%) scale(${scale}) translateY(8px)` }}>
						{Math.round(box.width)} × {Math.round(box.height)}
					</span>
				</div>
			) : null}
			{!panActive && snap && <div data-layer-snap={snap.guides.map(({ axis }) => axis).join(" ")}>
				<SnapGuides {...snap} scale={1 / getZoom()} />
			</div>}
			{!panActive && measuring && box && typing === null && <LayerMeasure box={box} target={hoverLayer} frame={frame} />}
			{selected && selected.index === typing && selected.text !== undefined && box ? (
				<LayerText value={selected.text} actions={actions} onFinish={() => { setTyping(null); }}
					inline={{ ...box, minHeight: `calc(28px * ${scale})`, minWidth: `calc(68px * ${scale})`,
						fontSize: `max(${Number(selected.style.fontSize) || 16}px, calc(13px * ${scale}))`,
						fontFamily: String(selected.style.fontFamily ?? "inherit"), fontWeight: selected.style.fontWeight,
						textAlign: selected.style.textAlign as CSSProperties["textAlign"], lineHeight: 1.2 }} />
			) : null}
		</div>
	);
}
