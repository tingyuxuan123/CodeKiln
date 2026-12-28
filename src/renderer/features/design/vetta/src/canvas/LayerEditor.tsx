import { useTranslation } from "@vetta-org/plugin-sdk";
import { ChevronDown, Eye, EyeOff, Frame, Group, Image, Layers, Lock, LockOpen, PanelLeft, PanelRight, Square, Type, X, PanelsTopLeft } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { notify } from "../plugin-context";
import type { DesignSession } from "../vetd/design-session";
import { isValidLayerPatch, normalizeLayerPatch, parseLayers, patchLayer, type EditableLayer, type LayerPatch } from "../vetd/layer-source";
import type { VetdFrameEntry } from "../vetd/manifest-types";
import type { BridgeHub } from "./bridge-client";
import { LayerProperties } from "./LayerProperties";
import type { LayerActions } from "./LayerFields";
import { LayerSurface } from "./LayerSurface";
import { layerBox } from "./layer-gestures";
import { useWidthLevel } from "./responsive";
import { compactLayout, fitLayerViewport } from "./layer-focus";
import type { ViewportController } from "./use-viewport";

type EditorView = Pick<ViewportController, "worldRef" | "containerRef" | "viewportRef" | "sizeRef" | "commitViewport">;
export interface LayerEditorProps {
	frame: VetdFrameEntry;
	frames?: readonly VetdFrameEntry[];
	onFrame?(id: string): void;
	references?: boolean;
	onReferences?(visible: boolean): void;
	clearSelection?: number;
	session: Pick<DesignSession, "readFrameSource" | "saveLayerEdit" | "onLayerReplay">;
	bridge: Pick<BridgeHub, "previewLayer">;
	view: EditorView;
	panActive: boolean;
	revision: number;
	onClose(): void;
}

const icons = { text: Type, shape: Square, group: Group, image: Image };
const button = "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-[var(--vetd-selected)]";
const surface = "absolute z-40 overflow-hidden rounded-xl border border-border/80 bg-popover text-xs text-foreground shadow-md";

function Panel({ children, position }: { children: ReactNode; position: string }) {
	return (
		<aside data-layer-panel="" className={`${surface} ${position} flex max-w-[calc(100%-24px)] flex-col`}
			onPointerDown={(e) => e.stopPropagation()} onPointerMove={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
			{children}
		</aside>
	);
}

function nameOf(layer: EditableLayer, t: ReturnType<typeof useTranslation>["t"]) {
	return layer.text?.trim() || `${t(`layer.${layer.kind}`)} ${layer.index + 1}`;
}

function LayerList({ layers, selected, locked, onPick, onLock, onVisibility }: {
	layers: readonly EditableLayer[]; selected?: number; locked: ReadonlySet<number>;
	onPick(layer: EditableLayer): void;
	onLock(index: number): void;
	onVisibility(layer: EditableLayer): void;
}) {
	const { t } = useTranslation();
	const list = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (selected !== undefined) list.current?.querySelector(`[data-layer-row="${selected}"]`)?.scrollIntoView({ block: "nearest" });
	}, [selected]);
	return (
		<div className="min-h-0 overflow-y-auto overscroll-contain p-1.5" ref={list}>
			{[...layers].reverse().map((layer) => {
				const { index, kind, style } = layer;
				const hidden = style.visibility === "hidden";
				const frozen = locked.has(index);
				const Icon = icons[kind];
				const name = nameOf(layer, t);
				return (
					<div key={index} className={`group flex h-8 items-center rounded-md pl-5 pr-1 ${selected === index ? "bg-[var(--selection)]" : "hover:bg-accent"}`}>
						<button type="button" title={name} aria-pressed={selected === index} data-layer-row={index}
							className={`flex h-full min-w-0 flex-1 items-center gap-2 text-left ${hidden ? "opacity-45" : ""}`}
							onClick={() => onPick(layer)}>
							<Icon className="size-3.5 shrink-0 text-muted-foreground" />
							<span className="min-w-0 truncate">{name}</span>
						</button>
						<button type="button" className={`${button} ${frozen ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
							title={t(frozen ? "layer.unlock" : "layer.lock")} aria-label={t(frozen ? "layer.unlock" : "layer.lock")} onClick={() => onLock(index)}>
							{frozen ? <Lock size={13} /> : <LockOpen size={13} />}
						</button>
						<button type="button" className={button} disabled={frozen}
							title={t(hidden ? "layer.show" : "layer.hide")} aria-label={t(hidden ? "layer.show" : "layer.hide")} onClick={() => onVisibility(layer)}>
							{hidden ? <EyeOff size={14} /> : <Eye size={14} />}
						</button>
					</div>
				);
			})}
		</div>
	);
}

export function LayerEditor({ frame, frames = [frame], onFrame, references = false, onReferences, clearSelection, session, bridge, view, panActive, revision, onClose }: LayerEditorProps) {
	const { t } = useTranslation();
	const [source, setSource] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);
	const [reload, setReload] = useState(0);
	const [active, setActive] = useState<number | null>(null);
	const [locked, setLocked] = useState<ReadonlySet<number>>(() => new Set());
	const [draft, setDraft] = useState<LayerPatch | null>(null);
	const [pending, setPending] = useState(0);
	const [replayVersion, setReplayVersion] = useState(0);
	const [left, setLeft] = useState(true);
	const [right, setRight] = useState(true);
	const [compactTab, setCompactTab] = useState<"layers" | "properties" | null>("layers");
	const compact = useWidthLevel(view.containerRef, compactLayout, false);
	const layers = useMemo(() => source === null ? [] : parseLayers(source), [source]);
	const selected = layers.find(({ index }) => index === active);
	const latest = useRef<string | null>(null);
	const mounted = useRef(false);
	const latestRead = useRef(0);
	const { id } = frame;
	useEffect(() => {
		mounted.current = true;
		return () => { mounted.current = false; bridge.previewLayer(id, null); };
	}, [bridge, id]);
	useEffect(() => {
		const handle = session.onLayerReplay((frameId, before, after) => {
			if (frameId !== id || latest.current !== before) return;
			// A successful local property edit cannot reorder children. Adopt both sides of the
			// verified transition before the watcher re-reads the file, keeping selection and locks.
			latestRead.current++;
			latest.current = after;
			setSource(after);
			setDraft(null);
			setReplayVersion((value) => value + 1);
			bridge.previewLayer(id, null);
		});
		return () => handle.dispose();
	}, [session, id, bridge]);

	// Serialize reads with session writes. A delayed HMR echo of our own edit must not tear down
	// the next input or change the active layer. An unrelated replacement invalidates every index.
	useEffect(() => {
		const token = ++latestRead.current;
		void session.readFrameSource(id).then((file) => {
			if (!mounted.current || token !== latestRead.current || file === latest.current) return;
			latest.current = file;
			setFailed(false);
			setSource(file);
			setLocked(new Set());
			setActive(null);
			setDraft(null);
			bridge.previewLayer(id, null);
		}).catch(() => {
			if (!mounted.current || token !== latestRead.current) return;
			latest.current = null;
			setSource(null);
			setFailed(true);
		});
	}, [session, id, bridge, revision, reload]);

	const clearDraft = () => { bridge.previewLayer(id, null); setDraft(null); };
	const pick = (index: number | null) => {
		if (active !== index) clearDraft();
		setActive(index);
		if (index !== null && compact && compactTab === "layers") setCompactTab("properties");
	};
	const save = (layer: EditableLayer, patch: LayerPatch) => {
		clearDraft();
		const before = latest.current;
		if (before === null || locked.has(layer.index)) return;
		const after = patchLayer(before, layer.index, patch);
		if (after === null) { notify({ variant: "warning", message: t("layer.invalid") }); return; }
		if (after === before) return;
		// Build consecutive edits on the same optimistic source; each write still compares the whole
		// previous file in the session queue. No iframe event or path can trigger this operation.
		latestRead.current++;
		latest.current = after;
		setSource(after);
		setPending((count) => count + 1);
		void session.saveLayerEdit(id, before, after).then((ok) => {
			if (!ok) recover("layer.conflict");
		}).catch(() => recover("layer.failed")).finally(() => {
			if (mounted.current) setPending((count) => count - 1);
		});
		function recover(message: string) {
			if (latest.current === null) return;
			notify({ variant: "warning", message: t(message) });
			latest.current = null;
			if (!mounted.current) return;
			setSource(null);
			setReload((n) => n + 1);
		}
	};
	const actions: LayerActions = {
		preview(patch) {
			if (!patch || !selected || locked.has(selected.index) || !isValidLayerPatch(patch)) { clearDraft(); return; }
			const proposed = normalizeLayerPatch(selected, patch);
			setDraft(proposed);
			bridge.previewLayer(id, { ...proposed, index: selected.index, line: selected.line });
		},
		commit(patch) { if (selected) save(selected, patch); },
	};

	const showLeft = compact ? compactTab === "layers" : left;
	const showRight = compact ? compactTab === "properties" : right;
	const { containerRef, sizeRef, commitViewport } = view;
	const { x, y, width, height } = frame;
	useEffect(() => {
		let previous = "";
		const fit = () => {
			// A background Electron window can have layout before the observer's first callback.
			const element = containerRef.current;
			const size = element?.clientWidth && element.clientHeight ? { width: element.clientWidth, height: element.clientHeight } : sizeRef.current;
			const key = `${size.width}:${size.height}`;
			if (key === previous) return;
			previous = key;
			const next = fitLayerViewport({ x, y, width, height }, size, showLeft, showRight);
			if (next) commitViewport(next);
		};
		fit();
		if (!containerRef.current || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(fit);
		observer.observe(containerRef.current);
		return () => observer.disconnect();
	}, [containerRef, sizeRef, commitViewport, x, y, width, height, showLeft, showRight]);
	useEffect(() => {
		setActive(null);
		setDraft(null);
		bridge.previewLayer(id, null);
	}, [clearSelection, bridge, id]);
	const locate = (layer: EditableLayer) => {
		pick(layer.index);
		const { zoom, x, y } = view.viewportRef.current;
		const { width, height } = view.sizeRef.current;
		const box = layerBox(layer.style);
		const centerX = (frame.x + box.left + box.width / 2) * zoom;
		const centerY = (frame.y + box.top + box.height / 2) * zoom;
		const start = showLeft && !compact ? 232 : 12;
		const end = width - (showRight || compact ? 288 : 12);
		if (centerX + x < start || centerX + x > end || centerY + y < 64 || centerY + y > height - 80) {
			view.commitViewport({ zoom, x: (start + Math.max(start, end)) / 2 - centerX, y: height / 2 - centerY });
		}
	};
	const close = <button type="button" className={button} title={t("layer.close")} aria-label={t("layer.close")} onClick={onClose}><X size={15} /></button>;
	return (
		<>
			{layers.length > 0 && view.worldRef.current && createPortal(
				<LayerSurface frame={frame} layers={layers} panActive={panActive} locked={locked} selected={selected}
					getZoom={() => view.viewportRef.current.zoom} draft={draft} actions={actions} pick={pick} onClose={onClose} />,
				view.worldRef.current,
			)}
			{showLeft ? (
				<Panel position={`left-3 top-14 max-h-[calc(100%-136px)] ${compact ? "w-[192px]" : "w-[208px]"}`}>
					<header className="flex h-10 shrink-0 items-center gap-2 border-b border-border/60 px-3 font-medium">
						<Layers size={15} />{t("layer.layers")}<span className="mr-auto tabular-nums text-muted-foreground">{layers.length}</span>
						<button type="button" className={`${button} aria-pressed:bg-accent aria-pressed:text-foreground`} aria-pressed={references} aria-label={t("layer.references")} title={t("layer.references")} onClick={() => onReferences?.(!references)}><PanelsTopLeft size={15} /></button>
						<button type="button" className={button} aria-label={t("layer.collapse")} onClick={() => compact ? setCompactTab(null) : setLeft(false)}><PanelLeft size={15} /></button>
					</header>
					<label className="relative mx-2 mt-1 flex h-8 shrink-0 items-center rounded-md px-1.5 font-medium hover:bg-accent">
						<Frame size={14} className="shrink-0" />
						<select aria-label={t("layer.switchFrame")} value={frame.id} onChange={(e) => onFrame?.(e.target.value)} className="h-full min-w-0 flex-1 cursor-pointer appearance-none truncate bg-transparent pl-2 pr-5">
							{frames.map((item) => <option key={item.id} value={item.id}>{item.title || item.id}</option>)}
						</select>
						<ChevronDown size={13} className="pointer-events-none absolute right-1.5" />
					</label>
					{!layers.length && <p className="px-3 pb-3 pt-1 leading-relaxed text-muted-foreground">{t(failed ? "layer.readFailed" : source === null ? "layer.loading" : "layer.unsupported")}</p>}
					<LayerList layers={layers} selected={selected?.index} locked={locked} onPick={locate}
						onLock={(index) => {
							const next = new Set(locked);
							if (next.has(index)) next.delete(index); else next.add(index);
							setLocked(next);
						}}
						onVisibility={(layer) => save(layer, { style: { visibility: layer.style.visibility === "hidden" ? "visible" : "hidden" } })} />
				</Panel>
			) : (
				<Panel position="left-3 top-14"><button type="button" className="flex h-8 items-center gap-2 px-2 hover:bg-accent" aria-label={t("layer.layers")}
					onClick={() => compact ? setCompactTab("layers") : setLeft(true)}><Layers size={15} />{!compact && t("layer.layers")}</button></Panel>
			)}
			{showRight ? (
				<Panel position="right-3 top-14 max-h-[calc(100%-136px)] w-[268px]">
					<header className="flex h-10 shrink-0 items-center gap-1 border-b border-border/60 px-2 font-medium">
						<button type="button" className={button} aria-label={t("layer.collapse")} onClick={() => compact ? setCompactTab(null) : setRight(false)}><PanelRight size={15} /></button>
						{t("layer.properties")}
						<span className="ml-auto text-[11px] font-normal text-muted-foreground" role="status">{t(pending ? "layer.saving" : "layer.autosave")}</span>{close}
					</header>
					<div className="min-h-0 overflow-y-auto overscroll-contain" key={active}>
						{selected && !locked.has(selected.index) ? (
							<LayerProperties key={replayVersion} layer={selected} actions={actions} />
						) : <div className="space-y-2 p-3 leading-relaxed text-muted-foreground">
							<p>{t(selected ? "layer.locked" : "layer.pick")}</p>
							{!selected && <p>{t("layer.gestures")}</p>}
						</div>}
					</div>
				</Panel>
			) : (
				<Panel position="right-3 top-14"><button type="button" className="flex h-8 items-center gap-2 px-2 hover:bg-accent" aria-label={t("layer.properties")}
					onClick={() => compact ? setCompactTab("properties") : setRight(true)}><PanelRight size={15} />{t("layer.properties")}</button></Panel>
			)}
		</>
	);
}
