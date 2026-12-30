import { useTranslation } from "@vetta-org/plugin-sdk";
import { useEffect, useEffectEvent, useRef, useState, type CSSProperties, type RefObject } from "react";
import { measureGuides } from "../../../mounts/ps-inspect";
import type { EditableLayer, IndexedPatch, LayerPatch } from "../vetd/layer-source";
import type { VetdFrameEntry } from "../vetd/manifest-types";
import { selectionBounds, transformSelection } from "./layer-align";
import { handles, hitLayer, layerAngle, layerAxes, layerBox, layerVisible, marqueeLayers, rotatedBounds, rotatedHandle, type LayerBox, type LayerEdge, type LayerKeys } from "./layer-gestures";
import { layerTargets, solveLayerDrag, solveLayerDraw } from "./layer-snapping";
import { beginDetail, LayerDetailHandles, type DetailDrag } from "./LayerDetailHandles";
import { LayerText, type LayerActions } from "./LayerFields";
import type { OpenLayerMenu } from "./LayerContextMenu";
import { settleLayerPicker } from "./LayerColorSwatch";
import { useFrameInput } from "./frame-input";
import { nudgeLayers, type DrawTool, type LayerTool } from "./layer-commands";
import type { SnapDecoration, SnapRect } from "./snap";
import { SnapGuides } from "./SnapGuides";

interface LayerSurfaceProps {
	frame: VetdFrameEntry;
	layers: readonly EditableLayer[];
	locked: ReadonlySet<number>;
	selected: EditableLayer | undefined;
	draft: LayerPatch | null;
	selectedIndices?: readonly number[];
	drafts?: ReadonlyMap<number, LayerPatch>;
	containerRef?: RefObject<HTMLDivElement | null>;
	pickMany?(indices: readonly number[]): void;
	previewMany?(patches: IndexedPatch[] | null): void;
	commitMany?(patches: IndexedPatch[], kind?: "nudge"): void;
	panActive: boolean;
	getZoom(): number;
	pick(index: number | null): void;
	actions: LayerActions;
	onClose(): void;
	tool?: LayerTool;
	/** Flow-layout elements keep their natural size and hierarchy. */
	moveOnly?: boolean;
	onDraw?(kind: DrawTool, box: LayerBox): number | void;
	onDuplicate?(offset: { x: number; y: number }): void;
	onMenu?: OpenLayerMenu;
}

type Point = { clientX: number; clientY: number };
type Input = Point & LayerKeys & { pointerId: number };
type Start = Point & { id: number; zoom: number; source: readonly EditableLayer[]; capture: HTMLDivElement };
type Drag = Start & {
	kind: "drag"; edge: LayerEdge; members: EditableLayer[]; box: LayerBox; targets: SnapRect[];
	duplicate: boolean; click?: number[];
	axisLock?: ReturnType<typeof layerAxes>;
};
type Area = Start & { kind: "area"; tool: LayerTool; x: number; y: number; keep: readonly number[]; targets: SnapRect[] };
type Gesture = Drag | Area | (Start & { kind: "detail"; members: EditableLayer[]; patch: DetailDrag });

function areaBox(start: Area, point: Point & LayerKeys) {
	const dx = point.clientX - start.clientX;
	const dy = point.clientY - start.clientY;
	if (start.tool !== "select") return solveLayerDraw(start.tool, start.x, start.y, dx, dy, start.zoom, point, start.targets);
	const x = start.x + dx / start.zoom, y = start.y + dy / start.zoom;
	const box = Math.hypot(dx, dy) < 3 ? null : { left: Math.min(start.x, x), top: Math.min(start.y, y), width: Math.abs(dx / start.zoom), height: Math.abs(dy / start.zoom) };
	return { box, snap: null };
}

const scale = "var(--vetd-lscale, 1)";
const outline = `calc(1.5px * ${scale}) solid var(--vetd-selected)`;
const unlocked = new Set<number>();
const rotation = (angle: number) => angle ? `rotate(${angle}deg)` : undefined;

function LayerMeasure({ box, target, frame }: { box: LayerBox; target?: EditableLayer; frame: VetdFrameEntry }) {
	const rect = ({ left, top, width, height }: LayerBox) => ({ x: left, y: top, w: width, h: height });
	const other = target ? rect(rotatedBounds(layerBox(target.style), layerAngle(target.style))) : { x: 0, y: 0, w: frame.width, h: frame.height };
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
export function LayerSurface({
	frame, layers, locked, selected, draft, panActive, getZoom, pick, actions, onClose, tool = "select", onDraw, onDuplicate,
	selectedIndices, drafts, containerRef, pickMany, previewMany, commitMany, onMenu, moveOnly = false,
}: LayerSurfaceProps) {
	const { t } = useTranslation();
	const gesture = useRef<Gesture | null>(null);
	const [area, setArea] = useState<LayerBox | null>(null);
	const [copyOrigins, setCopyOrigins] = useState<readonly EditableLayer[] | null>(null);
	const pointer = useRef<Point | null>(null);
	const surface = useRef<HTMLDivElement>(null);
	const [hover, setHover] = useState<number | null>(null);
	const [measuring, setMeasuring] = useState(false);
	const [snap, setSnap] = useState<SnapDecoration | null>(null);
	const [typing, setTyping] = useState<number | null>(null);
	const pendingText = useRef<{ index: number; source: readonly EditableLayer[]; frameId: string } | null>(null);
	const indices = selectedIndices ?? (selected ? [selected.index] : []);
	const ids = new Set(indices);
	const members = layers.filter((layer) => ids.has(layer.index) && layerVisible(layer.style));
	const editable = members.length === ids.size && members.every(({ index }) => !locked.has(index));
	const shown = members.map((layer) => {
		const patch = drafts?.get(layer.index) ?? (selected?.index === layer.index ? draft : null);
		return patch?.style ? { ...layer, style: { ...layer.style, ...patch.style } } : layer;
	});
	const hoverLayer = hover === null || ids.has(hover) ? undefined : layers.find((layer) => layer.index === hover);
	const box = shown.length ? selectionBounds(shown) : null;
	const angle = shown.length === 1 ? layerAngle(shown[0].style) : 0;
	const marquee = tool === "select" ? area : null;
	const select = (next: readonly number[]) => {
		// List selections can include hidden or locked layers. Never carry them into a canvas
		// selection, including Shift additions and locks changed while a marquee was active.
		const wanted = new Set(next);
		for (const { index, style } of layers) if (locked.has(index) || !layerVisible(style)) wanted.delete(index);
		if (pickMany) pickMany([...wanted]);
		else pick([...wanted].at(-1) ?? null);
	};
	const hit = (x: number, y: number, includeLocked = false, after?: number) => {
		const rect = surface.current!.getBoundingClientRect();
		return hitLayer(layers, (x - rect.left) / getZoom(), (y - rect.top) / getZoom(), includeLocked ? unlocked : locked, after);
	};
	const valid = (start: Gesture) => start.source === layers && !panActive && (start.kind === "area"
		? start.tool === tool
		: tool === "select" && editable && ids.size === start.members.length && start.members.every((layer) => ids.has(layer.index)));
	const resolve = (start: Drag, input: Point & LayerKeys) => {
		let dx = input.clientX - start.clientX;
		let dy = input.clientY - start.clientY;
		if (!input.shiftKey) start.axisLock = undefined;
		if (Math.hypot(dx, dy) < 2) return null;
		start.click = undefined;
		if (start.edge === "move" && input.shiftKey) {
			// Latch until Shift is released so a diagonal wobble cannot flip the entire drag.
			start.axisLock ??= layerAxes(start.edge, dx, dy, input);
			dx *= start.axisLock.x;
			dy *= start.axisLock.y;
			if (!dx && !dy) return null;
		}
		const angle = start.members.length === 1 ? layerAngle(start.members[0].style) : 0;
		return solveLayerDrag(start.box, start.edge, dx, dy, start.zoom, input, start.targets, angle);
	};
	const preview = (start: Drag, box: LayerBox | null) => {
		if (start.members.length > 1) previewMany?.(box ? transformSelection(start.members, box) : null);
		else actions.preview(box ? { style: box } : null);
	};
	const apply = (input: Point & LayerKeys) => {
		const start = gesture.current;
		if (!start) {
			if (tool !== "select") return;
			setHover(hit(input.clientX, input.clientY, input.altKey));
			setMeasuring(Boolean(input.altKey));
			return;
		}
		if (!valid(start)) return;
		if (start.kind === "area") {
			const result = areaBox(start, input);
			setArea(result.box);
			setSnap(result.snap);
			return;
		}
		if (start.kind === "detail") { actions.preview(start.patch(input)); return; }
		const result = resolve(start, input);
		setCopyOrigins(result && start.duplicate && onDuplicate ? start.members : null);
		setSnap(result?.snap ?? null);
		preview(start, result?.box ?? null);
	};
	const sample = useFrameInput(apply);
	const clearInput = () => {
		sample.cancel();
		pointer.current = null;
		setHover(null);
		setMeasuring(false);
		setSnap(null);
		setArea(null);
		setCopyOrigins(null);
	};
	const cancelDrag = () => {
		pendingText.current = null;
		clearInput();
		const start = gesture.current;
		if (!start) return;
		gesture.current = null;
		if (start.capture.hasPointerCapture(start.id)) start.capture.releasePointerCapture(start.id);
		if (start.kind === "drag") preview(start, null);
		if (start.kind === "detail") actions.preview(null);
	};
	useEffect(() => {
		if (panActive || typing !== null || (gesture.current && !valid(gesture.current))) cancelDrag();
		if (typing !== null && (typing !== selected?.index || ids.size !== 1)) setTyping(null);
		// onDraw may return before the optimistic insertion and its selection reach this surface.
		// Consume the request on the first new source only; undo/redo must never reopen it.
		const pending = pendingText.current;
		if (pending && (pending.source !== layers || pending.frameId !== frame.id)) {
			pendingText.current = null;
			if (pending.frameId === frame.id && ids.size === 1 && editable && selected?.index === pending.index && selected.text !== undefined) {
				setTyping(pending.index);
			}
		}
	}, [panActive, layers, selected, selectedIndices, locked, typing, tool, frame.id]);
	// A modifier can change without any pointer movement. Drop queued samples with old flags.
	const modifier = useEffectEvent((event: KeyboardEvent) => {
		if (!pointer.current || event.repeat || panActive || typing !== null) return;
		if (!["Alt", "Control", "Meta", "Shift"].includes(event.key) || (!gesture.current && event.key !== "Alt")) return;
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
	const begin = (event: Input & { target: EventTarget | null }, capture: HTMLDivElement) => {
		const { clientX, clientY, pointerId: id } = event;
		const zoom = getZoom();
		const start = { clientX, clientY, id, zoom, source: layers, capture };
		const root = surface.current!;
		root.focus({ preventScroll: true });
		pendingText.current = null;
		setTyping(null);
		clearInput();
		if (!moveOnly && capture === root && tool === "select" && editable && members.length === 1) {
			const patch = beginDetail(members[0], event, root, zoom);
			if (patch) {
				settleLayerPicker(true);
				gesture.current = { ...start, kind: "detail", members, patch };
				capture.setPointerCapture(id);
				return;
			}
		}
		const edge = handles.find((edge) => event.target instanceof HTMLElement && event.target.dataset.layerHandle === edge) ?? "move";
		const through = event.ctrlKey || event.metaKey;
		const index = edge !== "move" ? indices.at(-1) : capture === root && tool === "select" ? hit(clientX, clientY) : null;
		if (index == null) {
			if (moveOnly) { settleLayerPicker(true); pick(null); return; }
			const rect = root.getBoundingClientRect();
			const targets = tool === "select" || tool === "image" ? [] : layerTargets(layers, unlocked, frame);
			gesture.current = { ...start, kind: "area", tool, x: (clientX - rect.left) / zoom, y: (clientY - rect.top) / zoom, keep: event.shiftKey ? indices : [], targets };
			capture.setPointerCapture(id);
			return;
		}
		let moving = members;
		let click: number[] | undefined;
		if (edge === "move") {
			// Defer click-only changes until release: Shift-drag still locks the axis, Ctrl-drag
			// still bypasses snapping, and pressing a selected member can move the whole group.
			const next = through ? hit(clientX, clientY, false, indices.at(-1)) ?? index : index;
			if (event.shiftKey && pickMany) click = ids.has(next) ? indices.filter((i) => i !== next) : [...indices, next];
			else if (through || ids.size > 1) click = [next];
			settleLayerPicker(ids.has(index) && !click);
			if (!ids.has(index) || !editable) {
				moving = layers.filter((item) => item.index === index);
				pick(index);
			}
		}
		if (edge !== "move") settleLayerPicker(true);
		if (!moving.length || moving.some((layer) => locked.has(layer.index))) return;
		const targets = layerTargets(moveOnly ? [] : layers, new Set(moving.map((layer) => layer.index)), frame);
		gesture.current = { ...start, kind: "drag", edge, members: moving, box: selectionBounds(moving), targets, click, duplicate: edge === "move" && !!event.altKey };
		capture.setPointerCapture(id);
	};
	const move = ({ clientX, clientY, pointerId, shiftKey, altKey, ctrlKey, metaKey }: Input) => {
		if (panActive || typing !== null || (gesture.current && gesture.current.id !== pointerId)) return;
		pointer.current = { clientX, clientY };
		sample.push({ clientX, clientY, shiftKey, altKey, ctrlKey, metaKey });
	};
	const finish = (event: Input) => {
		const start = gesture.current;
		if (start?.id !== event.pointerId) return;
		if (!valid(start)) { cancelDrag(); return; }
		clearInput();
		gesture.current = null;
		if (start.kind === "detail") {
			const patch = start.patch(event);
			if (patch) actions.commit(patch);
			else actions.preview(null);
			return;
		}
		if (start.kind === "area") {
			const { box: next } = areaBox(start, event);
			if (start.tool === "select") {
				const hits = next ? marqueeLayers(layers, next, frame, locked) : [];
				settleLayerPicker(!next);
				select([...start.keep, ...hits.map(({ index }) => index)]);
			} else if (next) {
				const index = onDraw?.(start.tool, next);
				if (start.tool === "text" && typeof index === "number" && Number.isInteger(index) && index >= 0) {
					pendingText.current = { index, source: start.source, frameId: frame.id };
				}
			}
			return;
		}
		pointer.current = { clientX: event.clientX, clientY: event.clientY };
		const result = resolve(start, event);
		if (!result) {
			preview(start, null);
			if (start.click) select(start.click);
		} else if (start.duplicate && onDuplicate) {
			preview(start, null);
			onDuplicate({ x: result.box.left - start.box.left, y: result.box.top - start.box.top });
		} else if (start.members.length > 1) commitMany?.(transformSelection(start.members, result.box));
		else actions.commit({ style: result.box });
	};
	// The surface is a portal in the world. Only the bare canvas, world and frame backdrops
	// outside it can start a marquee; don't steal pointer capture from floating controls.
	const outside = useEffectEvent((event: PointerEvent) => {
		const container = containerRef?.current;
		const target = event.target;
		if (!container || !(target instanceof Element) || surface.current?.contains(target)) return;
		if (event.type === "pointerdown") {
			if (tool !== "select" || panActive || gesture.current || event.button !== 0) return;
			if (target !== container && target !== surface.current?.parentElement && !target.closest("[data-vetd-frame]")) return;
			if (target.closest("button,input,textarea,select,a,[contenteditable=true],[role=toolbar],[data-layer-panel],[data-layer-menu]")) return;
			event.stopPropagation();
			event.preventDefault();
			begin(event, container);
		} else if (gesture.current?.capture === container && gesture.current.id === event.pointerId) {
			if (event.type === "pointermove") move(event);
			else if (event.type === "pointerup") finish(event);
			else cancelDrag();
		}
	});
	useEffect(() => {
		const container = containerRef?.current;
		if (!container) return;
		const events = ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture"] as const;
		for (const type of events) container.addEventListener(type, outside);
		return () => { for (const type of events) container.removeEventListener(type, outside); };
	}, [containerRef]);
	return (
		<div ref={surface} data-layer-surface="" role="application" tabIndex={0} aria-label={t("layer.edit")}
			className="absolute z-20 touch-none outline-none"
			style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height, pointerEvents: panActive ? "none" : "auto", cursor: tool !== "select" ? "crosshair" : copyOrigins ? "copy" : hover !== null ? "move" : "default" }}
			onPointerDown={(event) => {
				if (panActive || event.button === 1) return;
				event.stopPropagation();
				if (event.button === 2 && !gesture.current) {
					const index = hit(event.clientX, event.clientY, true);
					settleLayerPicker(index === null || ids.has(index));
				}
				if (event.button === 0 && !gesture.current) begin(event, event.currentTarget);
			}}
			onPointerMove={move}
			onContextMenu={(event) => {
				if (!onMenu || panActive || gesture.current || (event.target instanceof Element && event.target.closest("input,textarea"))) return;
				const index = hit(event.clientX, event.clientY, true);
				settleLayerPicker(index === null || ids.has(index));
				if (index !== null) onMenu(index, event);
			}}
			onPointerLeave={(event) => {
				if (!gesture.current) clearInput();
				else if (gesture.current.kind === "detail" && event.pointerId === gesture.current.id) cancelDrag();
			}}
			onBlur={(e) => { if (e.target === e.currentTarget) cancelDrag(); }}
			onPointerUp={finish}
			onPointerCancel={(e) => { if (!gesture.current || e.pointerId === gesture.current.id) cancelDrag(); }}
			onLostPointerCapture={(e) => { if (e.pointerId === gesture.current?.id) cancelDrag(); }}
			onDoubleClick={(event) => {
				if (event.ctrlKey || event.metaKey || event.shiftKey || panActive || tool !== "select") return;
				const index = hit(event.clientX, event.clientY);
				if (index === null || !layers.some((layer) => layer.index === index && layer.text !== undefined)) return;
				pick(index);
				setTyping(index);
			}}
			onKeyDown={(event) => {
				if (event.target !== event.currentTarget) return;
				if (event.key === "Escape") {
					if (gesture.current || pendingText.current) cancelDrag();
					else if (ids.size) select([]);
					else onClose();
					return;
				}
				if (!box || !editable || gesture.current || tool !== "select" || panActive || event.ctrlKey || event.metaKey || event.altKey) return;
				if (event.key === "Enter" && ids.size === 1 && selected?.text !== undefined) setTyping(selected.index);
				const nudges = nudgeLayers(members, event.key, event.shiftKey);
				if (nudges.length) {
					event.preventDefault();
					if (commitMany) commitMany(nudges, "nudge");
					else actions.commit(nudges.find(({ index }) => index === selected?.index)?.patch ?? nudges[0].patch);
				}
			}}
		>
			{area && tool !== "select" && <div data-layer-creation="" className="pointer-events-none absolute bg-[var(--selection)]" style={{ ...area, outline, borderRadius: tool === "ellipse" ? "50%" : 0 }} />}
			{marquee && <div data-layer-marquee="" className="pointer-events-none absolute vetd-marquee-fill" style={{ ...marquee, outline }} />}
			{copyOrigins?.map(({ index, style }) => (
				<div key={index} data-layer-copy-origin={index} aria-hidden="true" className="pointer-events-none absolute opacity-75"
					style={{ ...layerBox(style), transform: rotation(layerAngle(style)), outlineStyle: "dashed", outlineWidth: `calc(1.5px * ${scale})`, outlineColor: "var(--vetd-selected)" }} />
			))}
			{!panActive && (marquee ? marqueeLayers(layers, marquee, frame, locked) : shown.length > 1 ? shown : []).map((layer) => (
				<div key={layer.index} data-layer-member={layer.index} className="pointer-events-none absolute opacity-70" style={{ ...layerBox(layer.style), outline, transform: rotation(layerAngle(layer.style)) }} />
			))}
			{tool === "select" && !panActive && hoverLayer && <div data-layer-hover={hoverLayer.index} className="pointer-events-none absolute opacity-70" style={{ ...layerBox(hoverLayer.style), outline, transform: rotation(layerAngle(hoverLayer.style)) }} />}
			{!panActive && !marquee && editable && box && tool === "select" ? (
				<div data-layer-selection={indices.join(" ")} data-layer-angle={angle} className="pointer-events-none absolute" style={{ ...box, outline, transform: rotation(angle) }}>
					{!moveOnly && shown.length === 1 && typing === null && <LayerDetailHandles layer={shown[0]} />}
					{!moveOnly && handles.map((edge) => (
						<div key={edge} data-layer-handle={edge} className="pointer-events-auto absolute size-2 border border-[var(--vetd-selected)] bg-popover"
							style={{
								top: edge.includes("n") ? 0 : edge.includes("s") ? "100%" : "50%",
								left: edge.includes("w") ? 0 : edge.includes("e") ? "100%" : "50%",
								transform: `translate(-50%, -50%) scale(${scale})`, cursor: `${rotatedHandle(edge, angle)}-resize`,
							}} />
					))}
					<span className="absolute left-1/2 top-full origin-top whitespace-nowrap rounded-sm bg-[var(--vetd-selected)] px-1.5 py-0.5 text-[11px] text-white tabular-nums"
						style={{ transform: `translateX(-50%) scale(${scale}) translateY(8px)` }}>
						{Math.round(box.width)} × {Math.round(box.height)}{angle ? ` · ${angle}°` : ""}
					</span>
				</div>
			) : null}
			{!panActive && snap && <div data-layer-snap={snap.guides.map(({ axis }) => axis).join(" ")}>
				<SnapGuides {...snap} scale={1 / getZoom()} />
			</div>}
			{tool === "select" && !panActive && measuring && box && typing === null && <LayerMeasure box={rotatedBounds(box, angle)} target={hoverLayer} frame={frame} />}
			{ids.size === 1 && selected && selected.index === typing && selected.text !== undefined && box ? (
				<LayerText value={selected.text} actions={actions} onFinish={(reason) => {
					setTyping(null);
					if (reason !== "blur") surface.current?.focus({ preventScroll: true });
				}}
					inline={{ ...box, transform: rotation(angle), minHeight: `calc(28px * ${scale})`, minWidth: `calc(68px * ${scale})`,
						fontSize: `max(${Number(selected.style.fontSize) || 16}px, calc(13px * ${scale}))`,
						fontFamily: String(selected.style.fontFamily ?? "inherit"), fontWeight: selected.style.fontWeight,
						textAlign: selected.style.textAlign as CSSProperties["textAlign"], lineHeight: 1.2 }} />
			) : null}
		</div>
	);
}
