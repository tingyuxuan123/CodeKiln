import { useTranslation } from "@vetta-org/plugin-sdk";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { measureGuides } from "../../../mounts/ps-inspect";
import { resolveStudioHit, studioLayerTargets, studioParentOf, studioSelectionTree } from "../../../studio/selection-controller";
import type { StudioLayerHost } from "./LayerEditor";
import type { EditableLayer, IndexedPatch, LayerPatch } from "../vetd/layer-source";
import { buildInlineTextStyle } from "../../../studio/inline-text";
import type { TextDraftIntent } from "../../../studio/useStudioCreation";
import type { VetdFrameEntry } from "../vetd/manifest-types";
import { selectionBounds, transformSelection } from "./layer-align";
import { handles, hitLayer, layerAngle, layerAxes, layerBox, layerVisible, marqueeLayers, rotatedBounds, rotatedHandle, type LayerBox, type LayerEdge, type LayerKeys } from "./layer-gestures";
import { layerTargets, solveLayerDrag, solveLayerDraw } from "./layer-snapping";
import { beginDetail, LayerDetailHandles, type DetailDrag } from "./LayerDetailHandles";
import { LayerText, StudioDraftText, StudioInlineText, type LayerActions } from "./LayerFields";
import type { OpenLayerMenu } from "./LayerContextMenu";
import type { ElementTree } from "./LayerList";
import { settleLayerPicker } from "./LayerColorSwatch";
import { useFrameInput } from "./frame-input";
import { nudgeLayers, type DrawTool, type LayerTool } from "./layer-commands";
import type { SnapDecoration, SnapRect } from "./snap";
import { SnapGuides } from "./SnapGuides";

interface LayerSurfaceProps {
	studio?: StudioLayerHost;
	textRequest?: {index:number};
	textDraft?: (TextDraftIntent & { key: number }) | null;
	onCommitTextDraft?(text: string, size: { width: number; height: number }): void;
	onCancelTextDraft?(): void;
	refreshInline?: RefObject<(() => void) | null>;
	consumedPick?: RefObject<number | undefined>;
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
	widthMode?: string;
	heightMode?: string;
	/** A measured Studio node allows explicit single-selection resizing, not group transforms. */
	resizeFlow?: boolean;
	tree?: ElementTree;
	studioTree?: ReturnType<typeof studioSelectionTree>;
	hitStack?(x: number, y: number): Promise<number[] | null>;
	parentOf?(index: number): number | null;
	onDraw?(kind: DrawTool, box: LayerBox): number | void;
	onDuplicate?(offset: { x: number; y: number }): void;
	onMenu?: OpenLayerMenu;
}

type Point = { clientX: number; clientY: number };
type Input = Point & LayerKeys & { pointerId: number };
type BufferedInput = { move?: Point & LayerKeys; up?: Input };
type Start = Point & { id: number; zoom: number; frameId: string; source: readonly EditableLayer[]; capture: HTMLDivElement; buffer?: BufferedInput };
type Drag = Start & {
	kind: "drag"; edge: LayerEdge; members: EditableLayer[]; box: LayerBox; targets: SnapRect[];
	visible?: SnapRect;
	duplicate: boolean; click?: number[];
	axisLock?: ReturnType<typeof layerAxes>;
};
type Area = Start & { kind: "area"; tool: LayerTool; x: number; y: number; keep: readonly number[]; click?: number[]; targets: SnapRect[] };
type Gesture = Drag | Area | (Start & { kind: "detail"; members: EditableLayer[]; patch: DetailDrag })
	| (Start & { kind: "hit"; selection: string; buffer: BufferedInput });

function areaBox(start: Area, point: Point & LayerKeys) {
	const dx = point.clientX - start.clientX;
	const dy = point.clientY - start.clientY;
	if (start.tool !== "select") return solveLayerDraw(start.tool, start.x, start.y, dx, dy, start.zoom, point, start.targets);
	const x = start.x + dx / start.zoom, y = start.y + dy / start.zoom;
	const box = Math.hypot(dx, dy) < 3 ? null : { left: Math.min(start.x, x), top: Math.min(start.y, y), width: Math.abs(dx / start.zoom), height: Math.abs(dy / start.zoom) };
	return { box, snap: null };
}

const scale = "var(--vetd-lscale, 1)";
const outline = `calc(var(--vetd-selection-line, 1.5px) * ${scale}) solid var(--vetd-selected)`;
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
	frame, layers, locked, selected, draft, panActive, getZoom, pick, actions, onClose, tool = "select", onDraw, onDuplicate, textRequest, textDraft, onCommitTextDraft, onCancelTextDraft, widthMode, heightMode, refreshInline,
	selectedIndices, drafts, containerRef, pickMany, previewMany, commitMany, onMenu, moveOnly = false, resizeFlow, hitStack, parentOf, tree: measuredTree, studioTree, studio, consumedPick,
}: LayerSurfaceProps) {
	const { t } = useTranslation();
	const gesture = useRef<Gesture | null>(null);
	const [area, setArea] = useState<LayerBox | null>(null);
	const [copyOrigins, setCopyOrigins] = useState<readonly EditableLayer[] | null>(null);
	const pointer = useRef<Point | null>(null);
	const surface = useRef<HTMLDivElement>(null);
	const [hover, setHover] = useState<number | null>(null);
	const [measuring, setMeasuring] = useState(false);
	const [snap, setSnap] = useState<(SnapDecoration & { visible?: SnapRect }) | null>(null);
	const [typing, setTyping] = useState<number | null>(null);
	const [dragging, setDragging] = useState(false);
	const busy = dragging || typing !== null || textDraft != null;
	const reportBusy = useEffectEvent((value: boolean) => studio?.onBusyChange?.(value));
	useLayoutEffect(() => { if (busy) { reportBusy(true); return () => reportBusy(false); } }, [busy]);
	const finishText = (reason: "Enter" | "Escape" | "blur") => {
		setTyping(null);
		if (reason !== "blur") surface.current?.focus({ preventScroll: true });
	};
	const commitDraft = (text: string, size: { width: number; height: number }, reason: "Enter" | "Escape" | "blur") => {
		onCommitTextDraft?.(text, size);
		if (reason !== "blur") surface.current?.focus({ preventScroll: true });
	};
	const cancelDraft = (reason: "Enter" | "Escape" | "blur") => {
		onCancelTextDraft?.();
		if (reason !== "blur") surface.current?.focus({ preventScroll: true });
	};
	const hoverRequest = useRef(0);
	const editRequest = useRef<Promise<number[] | null> | null>(null);
	const pressedText = useRef<EditableLayer | undefined>(undefined);
	const firstClickText = useRef<EditableLayer | undefined>(undefined);
	const pendingText = useRef<{ index: number; source: readonly EditableLayer[]; frameId: string } | null>(null);
	const indices = selectedIndices ?? (selected ? [selected.index] : []);
	const selection = indices.join(" ");
	const byIndex = useMemo(() => new Map(layers.map((layer) => [layer.index, layer])), [layers]);
	const ids = new Set(indices);
	const members = layers.filter((layer) => ids.has(layer.index) && layerVisible(layer.style));
	const editable = members.length === ids.size && members.every(({ index }) => !locked.has(index));
	const beginText = useEffectEvent(() => {
		if (textRequest && textRequest.index === selected?.index && editable && selected.text !== undefined) setTyping(selected.index);
	});
	useLayoutEffect(()=>{beginText();},[textRequest]);
	const shown = members.map((layer) => {
		const patch = drafts?.get(layer.index) ?? (selected?.index === layer.index ? draft : null);
		return patch?.style ? { ...layer, style: { ...layer.style, ...patch.style } } : layer;
	});
	const hoverLayer = hover === null || ids.has(hover) ? undefined : byIndex.get(hover);
	const projection = useMemo(() => studio && measuredTree ? studioTree ?? studioSelectionTree(layers, measuredTree, frame) : undefined,
		[!!studio, studioTree, measuredTree, layers, frame.width, frame.height]);
	const tree = projection?.rows ?? measuredTree;
	const rootIndex = projection?.rootIndex;
	const singleSelected = ids.size === 1 ? selected?.index : undefined;
	const studioHit = (hits: readonly number[], { deep = false, enter = false, fresh = false } = {}) => {
		const current = fresh ? undefined : singleSelected;
		const selected = fresh ? undefined : ids;
		const first = resolveStudioHit(hits, tree, rootIndex ?? null, { current, selected, deep, enter: false });
		if (first === null || locked.has(first)) return null;
		// Both clicks can precede the first measurement. Descend from the target
		// of a normal press rather than assuming its selection already rendered.
		const index = enter ? resolveStudioHit(hits, tree, rootIndex ?? null, { current: first, deep, enter }) : first;
		if (index === null || locked.has(index)) return null;
		const layer = byIndex.get(index);
		return layer && layerVisible(layer.style) ? index : null;
	};
	const pickStudio = (index: number | null, enter: boolean) => {
		pick(index);
		if (enter && index !== null && byIndex.get(index)?.text !== undefined &&
			(index === singleSelected || !tree?.[index]?.branch)) setTyping(index);
	};
	const ownPick = useRef<number | undefined>(undefined);
	const consumed = consumedPick ?? ownPick;
	const incoming = studio?.pick;
	const resolvePick = useEffectEvent((hits: readonly number[]) => {
		if (!incoming || consumed.current === incoming.nonce || panActive || gesture.current || typing !== null || textDraft != null) return;
		consumed.current = incoming.nonce;
		const enter = !!incoming.enter;
		const index = studioHit(hits, { deep: incoming.deep, enter, fresh: true });
		if (incoming.hover) return setHover(index);
		setHover(null);
		surface.current?.focus({ preventScroll: true });
		pickStudio(index, enter);
	});
	const visibleHits = (hits: number[], includeLocked = false) => hits.filter((index) => {
		const layer = byIndex.get(index);
		return layer && layerVisible(layer.style) && (includeLocked || !locked.has(index));
	});
	useEffect(() => {
		if (!incoming) { if (studio) setHover(null); return; }
		if (consumed.current === incoming.nonce || !layers.length || panActive) return;
		const { x, y } = incoming;
		if (!hitStack) {
			const index = hitLayer(layers, x, y, locked);
			resolvePick(index === null ? [] : [index]);
			return;
		}
		let live = true;
		void hitStack(x, y).then((hits) => {
			if (live && hits) resolvePick(visibleHits(hits));
		}, () => {});
		return () => { live = false; };
	}, [incoming?.nonce, layers, hitStack, locked, panActive]);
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
	const localPoint = (x: number, y: number) => {
		const rect = surface.current!.getBoundingClientRect();
		const zoom = getZoom();
		return { x: (x - rect.left) / zoom, y: (y - rect.top) / zoom };
	};
	const hit = (clientX: number, clientY: number, includeLocked = false, after?: number) => {
		const { x, y } = localPoint(clientX, clientY);
		return hitLayer(layers, x, y, includeLocked ? unlocked : locked, after);
	};
	const geometricHit = (input: Point & LayerKeys, enter = false, includeLocked = false) => {
		const index = hit(input.clientX, input.clientY, includeLocked);
		return studio && tree && index !== null ? studioHit([index], { deep: input.ctrlKey || input.metaKey, enter }) : index;
	};
	const hitsAt = async ({ clientX, clientY }: Point, includeLocked = false) => {
		const { x, y } = localPoint(clientX, clientY);
		const hits = await hitStack?.(x, y).catch(() => null);
		return hits ? visibleHits(hits, includeLocked) : null;
	};
	const valid = (start: Gesture) => {
		if (start.frameId !== frame.id || start.source !== layers || panActive) return false;
		if (start.kind === "area") return start.tool === tool;
		if (tool !== "select") return false;
		if (start.kind === "hit") return start.selection === selection;
		return editable && ids.size === start.members.length && start.members.every((layer) => ids.has(layer.index));
	};
	const resolve = (start: Drag, input: Point & LayerKeys) => {
		let dx = input.clientX - start.clientX;
		let dy = input.clientY - start.clientY;
		if (!input.shiftKey) start.axisLock = undefined;
		if (Math.hypot(dx, dy) < (studio ? 3 : 2)) return null;
		start.click = undefined;
		if (start.edge === "move" && input.shiftKey) {
			// Latch until Shift is released so a diagonal wobble cannot flip the entire drag.
			start.axisLock ??= layerAxes(start.edge, dx, dy, input);
			dx *= start.axisLock.x;
			dy *= start.axisLock.y;
			if (!dx && !dy) return null;
		}
		const angle = start.members.length === 1 ? layerAngle(start.members[0].style) : 0;
		return solveLayerDrag(start.box, start.edge, dx, dy, start.zoom, input, start.targets, angle, !!studio);
	};
	const preview = (start: Drag, box: LayerBox | null) => {
		if (start.members.length > 1) previewMany?.(box ? transformSelection(start.members, box) : null);
		else actions.preview(box ? { style: box } : null);
	};
	const apply = (input: Point & LayerKeys) => {
		const start = gesture.current;
		if (!start) {
			if (tool !== "select") return;
			if (hitStack) {
				const token = ++hoverRequest.current;
				void hitsAt(input, input.altKey).then((hits) => {
					if (token !== hoverRequest.current) return;
					setHover(studio && hits ? studioHit(hits, { deep: input.metaKey || input.ctrlKey }) : hits?.[0] ?? null);
				});
			} else setHover(geometricHit(input, false, input.altKey));
			setMeasuring(Boolean(input.altKey));
			return;
		}
		if (start.buffer) { start.buffer.move = input; return; }
		if (start.kind === "hit" || !valid(start)) return;
		if (start.kind === "area") {
			const result = areaBox(start, input);
			setArea(result.box);
			setSnap(result.snap);
			return;
		}
		if (start.kind === "detail") { actions.preview(start.patch(input)); return; }
		const result = resolve(start, input);
		setCopyOrigins(result && start.duplicate && onDuplicate ? start.members : null);
		setSnap(result?.snap && start.visible ? { ...result.snap, visible: start.visible } : result?.snap ?? null);
		preview(start, result?.box ?? null);
	};
	const sample = useFrameInput(apply);
	const clearInput = () => {
		sample.cancel();
		hoverRequest.current++;
		pointer.current = null;
		setHover(null);
		setMeasuring(false);
		setSnap(null);
		setArea(null);
		setCopyOrigins(null);
	};
	const cancelDrag = () => {
		setDragging(false);
		pendingText.current = null;
		editRequest.current = null;
		firstClickText.current = undefined;
		clearInput();
		const start = gesture.current;
		if (!start) return;
		gesture.current = null;
		if (start.capture.hasPointerCapture(start.id)) start.capture.releasePointerCapture(start.id);
		if (start.kind === "drag") preview(start, null);
		if (start.kind === "detail") actions.preview(null);
	};
	useLayoutEffect(() => () => {
		hoverRequest.current++;
		editRequest.current = null;
	}, [frame.id, layers, selection, tool, panActive]);
	useLayoutEffect(() => {
		if (panActive || typing !== null || textDraft != null || (gesture.current && !valid(gesture.current))) cancelDrag();
		else replayBuffered();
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
	}, [panActive, layers, selected, selectedIndices, locked, typing, textDraft, tool, frame.id]);
	// A modifier can change without any pointer movement. Drop queued samples with old flags.
	const modifier = useEffectEvent((event: KeyboardEvent) => {
		if (!pointer.current || event.repeat || panActive || typing !== null || textDraft != null) return;
		if (!["Alt", "Control", "Meta", "Shift"].includes(event.key)) return;
		if (!gesture.current && event.key !== "Alt" && !(studio && (event.key === "Control" || event.key === "Meta"))) return;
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
	const activate = (start: Start, event: LayerKeys, edge: LayerEdge, index: number | null | undefined, stack?: number[]) => {
		const { clientX, clientY, zoom } = start;
		// Even a blank press outside the surface supersedes a still-pending click.
		gesture.current = null;
		// Only Code Dock treats an unselected container as a marquee backdrop.
		const inSelection = index != null && (ids.has(index) || (ids.size > 1 && tree?.[index]?.path.some((i) => ids.has(i))));
		const backdrop = !studio && index != null && tree?.[index]?.branch && byIndex.get(index)?.kind === "group" &&
			!inSelection && !event.ctrlKey && !event.metaKey;
		if (index == null || backdrop) {
			if (moveOnly && !pickMany) { settleLayerPicker(true); pick(null); return; }
			const rect = surface.current!.getBoundingClientRect();
			const targets = studio?.snap === false || tool === "select" || tool === "image" ? [] : layerTargets(layers, unlocked, frame);
			const keep = event.shiftKey ? indices : [];
			gesture.current = { ...start, kind: "area", tool, x: (clientX - rect.left) / zoom, y: (clientY - rect.top) / zoom, keep, targets,
				click: index != null ? [...keep, index] : undefined };
			return;
		}
		let moving = members;
		let click: number[] | undefined;
		if (edge === "move") {
			// Defer click-only changes until release: Shift-drag still locks the axis, Ctrl-drag
			// still bypasses snapping, and pressing a selected member can move the whole group.
			const through = event.ctrlKey || event.metaKey;
			const after = indices.at(-1);
			const next = studio || !through || after === undefined ? index : stack
				? stack[stack.indexOf(after) + 1] ?? index : hit(clientX, clientY, false, after) ?? index;
			if (event.shiftKey && pickMany) click = ids.has(next) ? indices.filter((i) => i !== next) : [...indices, next];
			else if (through || ids.size > 1) click = [next];
			settleLayerPicker(ids.has(index) && !click);
			if (!inSelection || !editable) {
				moving = layers.filter((item) => item.index === index);
				pick(index);
			}
		}
		if (edge !== "move") settleLayerPicker(true);
		if (!moving.length || moving.some((layer) => locked.has(layer.index))) return;
		let targets: SnapRect[] = [];
		let visible: SnapRect | undefined;
		if (studio && studio.snap !== false) {
			const viewport = containerRef?.current?.getBoundingClientRect();
			const origin = surface.current!.getBoundingClientRect();
			visible = viewport?.width && viewport.height ? {
				x: (viewport.left - origin.left) / zoom, y: (viewport.top - origin.top) / zoom,
				width: viewport.width / zoom, height: viewport.height / zoom,
			} : undefined;
			targets = studioLayerTargets(layers, moving, frame, tree, rootIndex, visible);
		} else if (!studio) targets = layerTargets(moveOnly ? [] : layers, new Set(moving.map((layer) => layer.index)), frame);
		gesture.current = { ...start, kind: "drag", edge, members: moving, box: selectionBounds(moving), targets, visible, click, duplicate: edge === "move" && !!event.altKey };
	};
	const begin = (event: Input & { target: EventTarget | null }, capture: HTMLDivElement) => {
		// A local gesture supersedes a still pending pick from the previous frame press.
		if (incoming) consumed.current = incoming.nonce;
		if (studio) setDragging(true);
		const { clientX, clientY, pointerId: id, shiftKey, ctrlKey, metaKey, altKey } = event;
		const zoom = getZoom();
		const start = { clientX, clientY, id, zoom, frameId: frame.id, source: layers, capture };
		const root = surface.current!;
		root.focus({ preventScroll: true });
		pendingText.current = null;
		editRequest.current = null;
		pressedText.current = editable && ids.size === 1 && selected?.text !== undefined ? selected : undefined;
		setTyping(null);
		clearInput();
		capture.setPointerCapture(id);
		if (!moveOnly && capture === root && tool === "select" && editable && members.length === 1) {
			const patch = beginDetail(members[0], event, root, zoom);
			if (patch) {
				settleLayerPicker(true);
				gesture.current = { ...start, kind: "detail", members, patch };
				return;
			}
		}
		const edge = handles.find((edge) => event.target instanceof HTMLElement && event.target.dataset.layerHandle === edge) ?? "move";
		const picking = capture === root && tool === "select" && edge === "move";
		if (hitStack && picking) {
			// Capture before the round trip. Chromium can deliver pointerup and implicit
			// lostpointercapture before the engine even receives our hit request.
			const pending: Gesture = { ...start, kind: "hit", selection, buffer: {} };
			gesture.current = pending;
			void hitsAt(start).then((stack) => {
				if (gesture.current !== pending || surface.current !== root) return;
				if (!stack) { cancelDrag(); return; }
				const index = studio ? studioHit(stack, { deep: ctrlKey || metaKey }) : stack[0];
				activate({ ...start, buffer: pending.buffer }, { shiftKey, ctrlKey, metaKey, altKey }, edge, index, stack);
				replayBuffered();
			});
			return;
		}
		activate(start, event, edge, edge !== "move" ? indices.at(-1) : picking ? geometricHit(event) : null);
	};
	const move = ({ clientX, clientY, pointerId, shiftKey, altKey, ctrlKey, metaKey }: Input) => {
		if (panActive || typing !== null || textDraft != null || (gesture.current && gesture.current.id !== pointerId)) return;
		pointer.current = { clientX, clientY };
		if (gesture.current?.buffer) {
			gesture.current.buffer.move = { clientX, clientY, shiftKey, altKey, ctrlKey, metaKey };
			return;
		}
		sample.push({ clientX, clientY, shiftKey, altKey, ctrlKey, metaKey });
	};
	const finish = (event: Input) => {
		const start = gesture.current;
		if (start?.id !== event.pointerId) return;
		setDragging(false);
		if (start.buffer) {
			const { pointerId, clientX, clientY, shiftKey, altKey, ctrlKey, metaKey } = event;
			start.buffer.up = { pointerId, clientX, clientY, shiftKey, altKey, ctrlKey, metaKey };
			return;
		}
		if (start.kind === "hit") return;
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
				const hits = next ? marqueeLayers(layers, next, frame, locked, tree, rootIndex) : [];
				settleLayerPicker(!next && !start.click);
				select(!next && start.click ? start.click : [...start.keep, ...hits.map(({ index }) => index)]);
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
	// pick() changes which layer actions.commit targets. If it changed the selection,
	// only the next layout effect can replay a queued release against the right layer.
	function replayBuffered() {
		const start = gesture.current;
		if (!start?.buffer || start.kind === "hit" || !valid(start)) return;
		const { move, up } = start.buffer;
		start.buffer = undefined;
		if (up) finish(up);
		else if (move) apply(move);
	}
	const editAt = (point: Point) => {
		// Native dblclick follows two full pointer sequences. The first press can already
		// have switched selection to an icon or overlay above the text we started on.
		const original = firstClickText.current;
		cancelDrag();
		if (studio && !hitStack) return pickStudio(geometricHit(point, true), true);
		const { x, y } = localPoint(point.clientX, point.clientY);
		const edit = (layer: EditableLayer | undefined) => {
			if (!layer || layer.text === undefined || locked.has(layer.index) || !layerVisible(layer.style)) return;
			pick(layer.index);
			setTyping(layer.index);
		};
		if (!studio) for (const layer of [original, ids.size === 1 ? selected : undefined]) {
			if (layer?.text !== undefined && byIndex.get(layer.index) === layer && hitLayer([layer], x, y, locked) !== null) return edit(layer);
		}
		if (!hitStack) {
			const index = hitLayer(layers, x, y, locked);
			if (index !== null) edit(byIndex.get(index));
			return;
		}
		const request = hitsAt(point);
		editRequest.current = request;
		void request.then((hits) => {
			if (editRequest.current !== request) return;
			editRequest.current = null;
			if (studio && hits) return pickStudio(studioHit(hits, { enter: true }), true);
			const index = hits?.find((i) => byIndex.get(i)?.text !== undefined);
			if (index !== undefined) edit(byIndex.get(index));
		});
	};
	// The surface is a portal in the world. Only the bare canvas, world and frame backdrops
	// outside it can start a marquee; don't steal pointer capture from floating controls.
	const outside = useEffectEvent((event: PointerEvent) => {
		const container = containerRef?.current;
		const target = event.target;
		if (!container || !(target instanceof Element) || surface.current?.contains(target)) return;
		if (event.type === "pointerdown") {
			if (tool !== "select" || panActive || (gesture.current && !gesture.current.buffer?.up) || event.button !== 0) return;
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
		if (!container || studio) return;
		const events = ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture"] as const;
		for (const type of events) container.addEventListener(type, outside);
		return () => { for (const type of events) container.removeEventListener(type, outside); };
	}, [containerRef, !!studio]);
	return (
		<div ref={surface} data-layer-surface="" role="application" tabIndex={0} aria-label={t("layer.edit")}
			className="absolute z-20 touch-none outline-none"
			style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height, pointerEvents: panActive || (studio && !layers.length && !textDraft && tool === "select") ? "none" : "auto", cursor: tool !== "select" ? "crosshair" : copyOrigins ? "copy" : hover !== null ? "move" : "default" }}
			onPointerDown={(event) => {
				if (panActive || event.button === 1) return;
				event.stopPropagation();
				if (textDraft) {
					event.currentTarget.focus({ preventScroll: true });
					return;
				}
				if (gesture.current?.buffer?.up) gesture.current = null;
				if (event.button === 2 && !gesture.current) {
					const index = hitStack ? hover : hit(event.clientX, event.clientY, true);
					settleLayerPicker(index === null || ids.has(index));
				}
				if (event.button === 0 && !gesture.current) begin(event, event.currentTarget);
			}}
			onPointerMove={move}
			onContextMenu={(event) => {
				if (!onMenu || panActive || gesture.current || (event.target instanceof Element && event.target.closest("input,textarea"))) return;
				const index = hitStack ? hover : hit(event.clientX, event.clientY, true);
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
			onLostPointerCapture={(e) => { if (e.pointerId === gesture.current?.id && !gesture.current.buffer?.up) cancelDrag(); }}
			onClick={(event) => { if (event.detail === 1) firstClickText.current = pressedText.current; }}
			onDoubleClick={(event) => {
				if (event.ctrlKey || event.metaKey || event.shiftKey || panActive || tool !== "select" || textDraft) return;
				editAt(event);
			}}
			onKeyDown={(event) => {
				if (event.target !== event.currentTarget) return;
				if (event.key === "Escape") {
					if (studio && ids.size) { event.preventDefault(); event.stopPropagation(); }
					if (gesture.current || pendingText.current || editRequest.current) cancelDrag();
					else if (!ids.size) onClose();
					else {
						const parent = singleSelected === undefined ? null : studio ? studioParentOf(singleSelected, tree, rootIndex ?? null) : parentOf?.(singleSelected);
						select(parent != null && !ids.has(parent) && byIndex.has(parent) ? [parent] : []);
					}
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
			{!panActive && (marquee ? marqueeLayers(layers, marquee, frame, locked, tree, rootIndex) : shown.length > 1 ? shown : []).map((layer) => (
				<div key={layer.index} data-layer-member={layer.index} className="pointer-events-none absolute opacity-70" style={{ ...layerBox(layer.style), outline, transform: rotation(layerAngle(layer.style)) }} />
			))}
			{tool === "select" && !panActive && (!studio || (typing === null && !textDraft)) && hoverLayer && <div data-layer-hover={hoverLayer.index} className="pointer-events-none absolute opacity-70" style={{ ...layerBox(hoverLayer.style), outline, transform: rotation(layerAngle(hoverLayer.style)) }}>
				{studio && <span className="absolute bottom-full left-0 mb-1 max-w-64 origin-bottom-left truncate rounded-sm bg-[var(--vetd-selected)] px-1.5 py-0.5 text-[11px] text-[var(--brand-foreground)] tabular-nums" style={{ transform: `scale(${scale})` }}>{hoverLayer.name ?? hoverLayer.text ?? t(`layer.${hoverLayer.kind}`)} · {Math.round(+hoverLayer.style.width)} × {Math.round(+hoverLayer.style.height)}</span>}
			</div>}
			{!panActive && !marquee && !snap?.moving && editable && box && tool === "select" && (!studio || (typing === null && !textDraft)) ? (
				<div data-layer-selection={selection} data-layer-angle={angle} className="pointer-events-none absolute" style={{ ...box, outline, transform: rotation(angle) }}>
					{!moveOnly && shown.length === 1 && typing === null && <LayerDetailHandles layer={shown[0]} />}
					{(!moveOnly || (resizeFlow && shown.length===1)) && handles.map((edge) => (
						<div key={edge} data-layer-handle={edge} className={`pointer-events-auto absolute size-2 ${studio ? edge.length===2?'vetd-studio-handle':'opacity-0' : 'border border-[var(--vetd-selected)] bg-popover'}`}
							style={{
								top: edge.includes("n") ? 0 : edge.includes("s") ? "100%" : "50%",
								left: edge.includes("w") ? 0 : edge.includes("e") ? "100%" : "50%",
								transform: `translate(-50%, -50%) scale(${scale})`, cursor: `${rotatedHandle(edge, angle)}-resize`,
							}} />
					))}
					{studio ? <span data-layer-size="" className="vetd-dimension">{Math.round(box.width)} × {Math.round(box.height)}{angle ? ` · ${angle}°` : ""}</span> : <span className="absolute left-1/2 top-full origin-top whitespace-nowrap rounded-sm bg-[var(--vetd-selected)] px-1.5 py-0.5 text-[11px] text-white tabular-nums"
						style={{ transform: `translateX(-50%) scale(${scale}) translateY(8px)` }}>
						{Math.round(box.width)} × {Math.round(box.height)}{angle ? ` · ${angle}°` : ""}
					</span>}
				</div>
			) : null}
			{!panActive && snap && <div data-layer-snap={snap.guides.map(({ axis }) => axis).join(" ")}>
				<SnapGuides {...snap} studio={!!studio} scale={1 / getZoom()} />
			</div>}
			{tool === "select" && !panActive && measuring && box && typing === null && !textDraft && <LayerMeasure box={rotatedBounds(box, angle)} target={hoverLayer} frame={frame} />}
			{studio && textDraft && !panActive ? (
				<StudioDraftText key={textDraft.key} draft={textDraft} onCommit={commitDraft} onCancel={cancelDraft} />
			) : null}
			{ids.size === 1 && selected && selected.index === typing && selected.text !== undefined && box ? studio ? (
				<StudioInlineText key={tree?.[selected.index]?.key ?? selected.index} layer={selected} box={box} transform={rotation(angle)}
					flow={moveOnly} widthMode={widthMode} heightMode={heightMode} refreshInline={refreshInline} actions={actions} onFinish={finishText} />
			) : (
				<LayerText value={selected.text} actions={actions} onFinish={finishText}
					inline={{ ...box, transform: rotation(angle), minHeight: `calc(28px * ${scale})`, minWidth: `calc(68px * ${scale})`,
						...buildInlineTextStyle(selected.style, false).editorStyle }} />
			) : null}
		</div>
	);
}
