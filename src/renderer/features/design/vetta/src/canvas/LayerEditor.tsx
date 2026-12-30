import { useTranslation } from "@vetta-org/plugin-sdk";
import { ChevronDown, FoldVertical, Frame, Layers, PanelLeft, PanelRight, UnfoldVertical, X, PanelsTopLeft } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { notify } from "../plugin-context";
import type { DesignSession } from "../vetd/design-session";
import type { NoteAnchor } from "../notes/types";
import { acceptsPatch, layerOrder, normalizeLayerPatch, inspectLayerSource, patchLayers, renameLayer, type EditableLayer, type IndexedPatch, type LayerPatch } from "../vetd/layer-source";
import { remapLocks, type LayerRemap, type LayerTransition } from "../vetd/layer-remap";
import { LayerList, LayerPath } from "./LayerList";
import { ElementProperties, useElementLayers } from "./ElementLayers";
import { LayerContextMenu, type LayerMenuAnchor, type OpenLayerMenu } from "./LayerContextMenu";
import { useLayerCommands } from "./use-layer-commands";
import { LayerTools } from "./LayerTools";
import type { VetdFrameEntry } from "../vetd/manifest-types";
import type { BridgeHub } from "./bridge-client";
import { LayerProperties } from "./LayerProperties";
import { type LayerActions, LayerPaletteProvider } from "./LayerFields";
import { LayerSurface } from "./LayerSurface";
import { layerAngle, layerBox, rotatedBounds } from "./layer-gestures";
import { alignLayers, selectionBounds, type LayerAlignment } from "./layer-align";
import { LayerAlignmentTools } from "./LayerAlignmentTools";
import type { LayerLocks } from "./layer-locks";
import type { LayerZoom } from "./layer-commands";
import { useWidthLevel } from "./responsive";
import { compactLayout, useLayerFit } from "./layer-focus";
import type { ViewportController } from "./use-viewport";

type EditorView = Pick<ViewportController, "worldRef" | "containerRef" | "viewportRef" | "sizeRef" | "commitViewport" | "zoomBy">;
export interface LayerEditorProps {
	frame: VetdFrameEntry;
	frames?: readonly VetdFrameEntry[];
	onFrame?(id: string): void;
	expandAction?: "expand" | "collapse" | null;
	onToggleExpanded?(id: string): void;
	onEditShared?(anchor: NoteAnchor, instruction: string): void;
	references?: boolean;
	onReferences?(visible: boolean): void;
	dock?: HTMLDivElement | null;
	fitRef?: RefObject<(() => void) | null>;
	locks: LayerLocks;
	importImage?(id: string, file: File, valid: () => boolean): Promise<string | null>;
	session: Pick<DesignSession, "readFrameSource" | "saveLayerEdit" | "onLayerReplay">;
	bridge: Pick<BridgeHub, "previewLayer" | "readElementLayers" | "previewElementStyle"> & Partial<Pick<BridgeHub, "hitElementLayers" | "setLayerEditActive" | "onLayerResize">>;
	view: EditorView;
	panActive: boolean;
	handActive: boolean;
	onHandChange(active: boolean): void;
	onEditStart(frameId: string): void;
	revision: number;
	paintTick?: number;
	onClose(): void;
}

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

export function LayerEditor(props: LayerEditorProps) {
	const { frame, frames = [frame], onFrame, references = false, onReferences, session, bridge, view, panActive, revision, paintTick, onClose, dock, locks } = props;
	const { t } = useTranslation();
	const [source, setSource] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);
	const [reload, setReload] = useState(0);
	const [selectedIndices, setSelectedIndices] = useState<readonly number[]>([]);
	const [menu, setMenu] = useState<LayerMenuAnchor | null>(null);
	const [renaming, setRenaming] = useState<number | null>(null);
	const [locked, setLocked] = useState<ReadonlySet<number>>(() => new Set());
	const [drafts, setDrafts] = useState<ReadonlyMap<number, LayerPatch>>(() => new Map());
	const hasDraft = useRef(false);
	const [pending, setPending] = useState(0);
	const [replayVersion, setReplayVersion] = useState(0);
	const [externalVersion, setExternalVersion] = useState(0);
	const [left, setLeft] = useState(true);
	const [right, setRight] = useState(true);
	const [compactTab, setCompactTab] = useState<"layers" | "properties" | null>("layers");
	const compact = useWidthLevel(view.containerRef, compactLayout, false);
	const { layers, structural, rendered } = useMemo(() => inspectLayerSource(source), [source]);
	const ordered = useMemo(() => layerOrder(layers), [layers]);
	const byIndex = useMemo(() => new Map(layers.map((layer) => [layer.index, layer])), [layers]);
	const selection = useMemo(() => selectedIndices.flatMap((index) => byIndex.get(index) ?? []), [selectedIndices, byIndex]);
	const selected = selection.at(-1);
	const latest = useRef<string | null>(null);
	const mounted = useRef(false);
	const latestRead = useRef(0);
	const { id } = frame;
	useLayoutEffect(() => {
		if (source !== null) locks.save(id, source, locked);
	}, [id, source, locks, locked]);
	const remap = (mapping: LayerRemap) => {
		setSelectedIndices(mapping.select);
		setLocked((current) => remapLocks(current, mapping));
	};
	useEffect(() => {
		mounted.current = true;
		bridge.setLayerEditActive?.(id, true);
		return () => {
			mounted.current = false;
			bridge.previewLayer(id, null);
			bridge.setLayerEditActive?.(id, false);
		};
	}, [bridge, id]);
	useEffect(() => {
		const handle = session.onLayerReplay((frameId, before, after, mapping) => {
			if (frameId !== id || latest.current !== before) return;
			if (mapping) remap(mapping);
			latestRead.current++;
			latest.current = after;
			setSource(after);
			hasDraft.current = false;
			setDrafts(new Map());
			setReplayVersion((value) => value + 1);
			bridge.previewLayer(id, null);
			bridge.previewElementStyle?.(id, null);
		});
		return () => handle.dispose();
	}, [session, id, bridge]);

	// Serialize reads with session writes. A delayed HMR echo of our own edit must not tear down
	// the next input or change the active layer. An unrelated replacement invalidates every index.
	// A new iframe can miss an update between this first read and bridge startup. Its painted
	// signal only prompts a fresh host read; never infer identity or accept edits from the iframe.
	useEffect(() => {
		const token = ++latestRead.current;
		void session.readFrameSource(id).then((file) => {
			if (!mounted.current || token !== latestRead.current || file === latest.current) return;
			if (latest.current !== null) setExternalVersion((n) => n + 1);
			latest.current = file;
			setFailed(false);
			setSource(file);
			setLocked(locks.read(id, file));
			setSelectedIndices([]);
			hasDraft.current = false;
			setDrafts(new Map());
			bridge.previewLayer(id, null);
			bridge.previewElementStyle?.(id, null);
		}).catch(() => {
			if (!mounted.current || token !== latestRead.current) return;
			latest.current = null;
			locks.drop(id);
			setLocked(new Set());
			setSelectedIndices([]);
			setSource(null);
			setFailed(true);
		});
	}, [session, id, bridge, revision, paintTick, reload, locks]);

	const clearDraft = () => {
		if (!hasDraft.current) return;
		hasDraft.current = false;
		bridge.previewLayer(id, null);
		setDrafts(new Map());
	};
	const pickMany = (indices: readonly number[]) => {
		if (indices.length === selectedIndices.length && indices.every((index, i) => selectedIndices[i] === index)) return;
		clearDraft();
		// Swapping panels here would move the frame under the pointer on compact canvases,
		// and unmount a list row between the two clicks of a rename.
		setSelectedIndices(indices);
	};
	const pick = (index: number | null) => pickMany(index === null ? [] : [index]);
	const replace = (after: string | null, transition?: LayerTransition, edit?: { patches: readonly IndexedPatch[]; kind?: "nudge"; rendered?: boolean; verify?: () => Promise<boolean> }) => {
		const before = latest.current;
		if (before === null || before !== source || !mounted.current || after === before) return clearDraft();
		if (after === null) { notify({ variant: "warning", message: t("layer.invalid") }); return clearDraft(); }
		// 松手坐标可能与最后一次 pointermove 不同。先让旧位图失效，保留最终位置到引擎热更新。
		props.onEditStart(id);
		if (edit && !edit.rendered) previewMany(edit.patches, true);
		else clearDraft();
		const nudge = edit?.kind === "nudge" ? edit.patches.map(({ index }) => index) : undefined;
		if (transition) remap(transition.forward);
		// Build consecutive edits on the same optimistic source; each write still compares the whole
		// previous file in the session queue. No iframe event or path can trigger this operation.
		latestRead.current++;
		latest.current = after;
		setSource(after);
		setPending((count) => count + 1);
		const options = transition ? { transition } : edit?.verify ? { nudge, verify: edit.verify } : nudge ? { nudge } : undefined;
		void session.saveLayerEdit(id, before, after, options).then((ok) => {
			if (!ok) recover("layer.conflict");
		}).catch(() => recover("layer.failed")).finally(() => {
			if (mounted.current) setPending((count) => count - 1);
		});
		function recover(message: string) {
			if (latest.current === null) return;
			notify({ variant: "warning", message: t(message) });
			latest.current = null;
			locks.drop(id);
			if (!mounted.current) return;
			bridge.previewLayer(id, null);
			bridge.previewElementStyle?.(id, null);
			hasDraft.current = false;
			setDrafts(new Map());
			setSource(null);
			setReload((n) => n + 1);
		}
	};
	const commitMany = (patches: readonly IndexedPatch[], kind?: "nudge") => {
		if (!source || !patches.length || patches.some(({ index }) => locked.has(index))) { clearDraft(); return; }
		replace(patchLayers(source, patches), undefined, { patches, kind });
	};
	const previewMany = (patches: readonly IndexedPatch[] | null, committed = false) => {
		if (!patches?.length || source !== latest.current) { clearDraft(); return; }
		const next = new Map<number, LayerPatch>();
		const previews = [];
		for (const { index, patch } of patches) {
			const layer = byIndex.get(index);
			if (!layer || locked.has(index) || next.has(index) || !acceptsPatch(layer, patch)) { clearDraft(); return; }
			const normalized = normalizeLayerPatch(layer, patch);
			next.set(index, normalized);
			previews.push({ ...normalized, index, line: layer.line });
		}
		hasDraft.current = !committed;
		setDrafts(committed ? new Map() : next);
		bridge.previewLayer(id, previews.length === 1 ? previews[0] : previews);
	};
	const fit = useLayerFit(frame, view, { left, right, compactTab }, props.fitRef);
	const elements = useElementLayers(props, rendered ? source : null, (after, nudge, verify) => replace(after, undefined,
		{ patches: nudge ?? [], kind: nudge ? "nudge" : undefined, rendered: true, verify }), replayVersion, externalVersion);
	const current = rendered ? elements.selected : selected;
	const activeSelection = rendered ? elements.selection : selection;
	const arrangeDisabled = rendered ? elements.waiting || elements.cannotArrange : activeSelection.some((item) => locked.has(item.index));
	const align = (mode: LayerAlignment) => {
		const patches = alignLayers(activeSelection, frame, mode);
		if (rendered) elements.commitMany(patches);
		else commitMany(patches);
	};
	const emptyHint = failed ? "layer.readFailed" : elements.failed ? "layer.measureFailed" :
		source === null || elements.loading ? "layer.loading" : structural ? "layer.drawHint" : "layer.unsupported";
	const layerCount = layers.length + elements.layers.length;
	const zoom = (command: LayerZoom) => {
		if (command === "zoomIn" || command === "zoomOut") return view.zoomBy(command === "zoomIn" ? 1 : -1);
		if (command !== "fitSelection") { fit(undefined, command === "actual"); return; }
		if (!current) return;
		const box = activeSelection.length > 1 ? selectionBounds(activeSelection) : rotatedBounds(layerBox(current.style), layerAngle(current.style));
		fit({ x: frame.x + box.left, y: frame.y + box.top, width: box.width, height: box.height });
	};
	const commands = useLayerCommands({ props, source, layers, ordered: rendered ? elements.layers : ordered, structural, selectedIndices, locked, setLocked, clearDraft, replace, commitMany,
		pickMany: rendered ? elements.pickMany : pickMany, zoom,
		onElementKey: rendered ? elements.handleKey : undefined });
	const closeMenu = useCallback(() => setMenu(null), []);
	useEffect(() => { setMenu(null); setRenaming(null); }, [layers, panActive]);
	const openMenu: OpenLayerMenu = (index, event) => {
		event.preventDefault(); event.stopPropagation();
		if (panActive || !byIndex.has(index)) return;
		commands.choose("select");
		const indices = selectedIndices.includes(index) ? selectedIndices : [index];
		pickMany(indices);
		const trigger = event.currentTarget.querySelector<HTMLElement>("[data-layer-row]") ?? event.currentTarget;
		setMenu({ x: event.clientX, y: event.clientY, trigger, layers, indices });
	};
	const all = (patch: LayerPatch) => selectedIndices.map((index) => ({ index, patch }));
	const actions: LayerActions = {
		preview: (patch) => previewMany(patch && all(patch)),
		commit: (patch) => commitMany(all(patch)),
	};

	const showLeft = compact ? compactTab === "layers" : left;
	const showRight = compact ? compactTab === "properties" : right;
	const { containerRef, sizeRef } = view;
	const locate = (layer: EditableLayer, next?: readonly number[]) => {
		commands.choose("select");
		if (next) (rendered ? elements.pickMany : pickMany)(next);
		else if (rendered) elements.pick(layer.index);
		else pick(layer.index);
		const { zoom, x, y } = view.viewportRef.current;
		const width = containerRef.current?.clientWidth || sizeRef.current.width;
		const height = containerRef.current?.clientHeight || sizeRef.current.height;
		const box = layerBox(layer.style);
		const centerX = (frame.x + box.left + box.width / 2) * zoom;
		const centerY = (frame.y + box.top + box.height / 2) * zoom;
		const start = showLeft ? compact ? 216 : 232 : 12;
		const end = width - (showRight ? 288 : 12);
		if (centerX + x < start || centerX + x > end || centerY + y < 64 || centerY + y > height - 80) {
			view.commitViewport({ zoom, x: (start + Math.max(start, end)) / 2 - centerX, y: height / 2 - centerY });
		}
	};
	const close = <button type="button" className={button} title={t("layer.close")} aria-label={t("layer.close")} onClick={onClose}><X size={15} /></button>;
	const heightLabel = t(props.expandAction === "expand" ? "layer.expandHeight" : "layer.collapseHeight");
	const referenceToggle = <button type="button" className={`${button} aria-pressed:bg-accent aria-pressed:text-foreground`} aria-pressed={references}
		aria-label={t("layer.references")} title={t("layer.references")} onClick={() => onReferences?.(!references)}><PanelsTopLeft size={15} /></button>;
	const properties = () => {
		if (!layerCount && !structural) return <p className="p-3 leading-relaxed text-muted-foreground">{t(emptyHint)}</p>;
		if (rendered) {
			if (!elements.selected || !elements.item) return <p className="p-3 leading-relaxed text-muted-foreground">{t("layer.pickElement")}</p>;
			if (activeSelection.length > 1) return <div className="px-3 pb-3">
				<LayerAlignmentTools count={activeSelection.length} onAlign={arrangeDisabled ? undefined : align} />
				<p className="pt-2 leading-relaxed text-muted-foreground">{t(elements.waiting ? "layer.waitRefresh" : elements.cannotArrange ? "layer.arrangeTransform" : "layer.arrangeScope")}</p>
			</div>;
			return <LayerPaletteProvider layers={elements.layers}>
				<LayerPath tree={elements.tree} layers={elements.layers} index={elements.selected.index} onPick={locate} />
				<ElementProperties key={replayVersion} layer={elements.selected} actions={elements.actions} reset={elements.reset} item={elements.item}
					caps={elements.caps} waiting={elements.waiting} structure={elements.structure} editShared={elements.editShared} />
			</LayerPaletteProvider>;
		}
		if (!selected || selectedIndices.some((index) => locked.has(index))) {
			return <div className="space-y-2 p-3 leading-relaxed text-muted-foreground">
				<p>{t(selected ? "layer.locked" : "layer.pick")}</p>
				{!selected && <p>{t("layer.gestures")}</p>}
			</div>;
		}
		return <LayerPaletteProvider layers={layers}>
			<LayerProperties key={replayVersion} layer={selected} layers={selection} actions={actions}
				batch={{ preview: previewMany, commit: commitMany }}
				onReplace={structural && props.importImage && selection.length === 1 ? (file) => commands.loadImage(file, selected.index) : undefined}
				onAlign={align} />
		</LayerPaletteProvider>;
	};
	return (
		<>
			{menu && menu.layers === layers && menu.indices === selectedIndices && <LayerContextMenu anchor={menu} structural={structural} locked={locked}
				selection={selection} canPaste={commands.canPaste} canPasteStyle={commands.canPasteStyle} onClose={closeMenu}
				onCommand={(command) => {
					if (command !== "rename") { commands.execute(command, selectedIndices); return; }
					if (!selected || selection.length !== 1 || locked.has(selected.index) || !structural) return;
					if (compact) setCompactTab("layers"); else setLeft(true);
					setRenaming(selected.index);
				}} />}
			{dock && createPortal(<LayerTools tool={props.handActive ? "hand" : commands.tool} structural={structural} choose={commands.choose} onFile={props.importImage && commands.loadImage} />, dock)}
			{elements.layers.length > 0 && view.worldRef.current && createPortal(
				<LayerSurface frame={frame} layers={elements.layers} panActive={panActive} locked={locked} selected={elements.selected}
					tree={elements.tree} selectedIndices={elements.selectedIndices} pickMany={elements.pickMany} drafts={elements.drafts} previewMany={elements.previewMany}
					hitStack={elements.hitStack} parentOf={elements.parentOf} commitMany={elements.commitMany}
					containerRef={containerRef} moveOnly getZoom={() => view.viewportRef.current.zoom} draft={elements.draft}
					actions={elements.actions} pick={elements.pick} onClose={onClose} />,
				view.worldRef.current,
			)}
			{(layers.length > 0 || structural) && view.worldRef.current && createPortal(
				<LayerSurface frame={frame} layers={layers} panActive={panActive} locked={locked} selected={selected} onMenu={openMenu}
					containerRef={containerRef} selectedIndices={selectedIndices} pickMany={pickMany} drafts={drafts} previewMany={previewMany} commitMany={commitMany}
					tool={commands.tool} onDraw={commands.draw} onDuplicate={(offset) => commands.execute("duplicate", selectedIndices, offset)}
					getZoom={() => view.viewportRef.current.zoom} draft={selected ? drafts.get(selected.index) ?? null : null} actions={actions} pick={pick} onClose={onClose} />,
				view.worldRef.current,
			)}
			{showLeft ? (
				<Panel position={`left-3 top-14 max-h-[calc(100%-136px)] ${compact ? "w-[192px]" : "w-[208px]"}`}>
					<header className="flex h-10 shrink-0 items-center gap-2 border-b border-border/60 px-3 font-medium">
						<Layers size={15} />{t("layer.layers")}<span className="mr-auto tabular-nums text-muted-foreground">{elements.loading || elements.failed ? "…" : layerCount}</span>
						{referenceToggle}
						<button type="button" className={button} aria-label={t("layer.collapse")} onClick={() => compact ? setCompactTab(null) : setLeft(false)}><PanelLeft size={15} /></button>
					</header>
					<div className="mx-2 mt-1 flex shrink-0 items-center gap-1">
					<label className="relative flex h-8 min-w-0 flex-1 items-center rounded-md px-1.5 font-medium hover:bg-accent">
						<Frame size={14} className="shrink-0" />
						<select data-layer-frame="" aria-label={t("layer.switchFrame")} value={frame.id} onChange={(e) => onFrame?.(e.target.value)} className="h-full min-w-0 flex-1 cursor-pointer appearance-none truncate bg-transparent pl-2 pr-5">
							{frames.map((item) => <option key={item.id} value={item.id}>{item.title || item.id}</option>)}
						</select>
						<ChevronDown size={13} className="pointer-events-none absolute right-1.5" />
					</label>
					{props.expandAction && <button type="button" className={button} aria-label={heightLabel} title={heightLabel} onClick={() => props.onToggleExpanded?.(id)}>
						{props.expandAction === "expand" ? <UnfoldVertical size={15} /> : <FoldVertical size={15} />}
					</button>}
					</div>
					{props.expandAction === "expand" && <button type="button" className="mx-2 shrink-0 rounded-md px-1.5 py-1 text-left text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground" onClick={() => props.onToggleExpanded?.(id)}>{t("layer.belowFold")}</button>}
					{!layerCount && <p className="px-3 pb-3 pt-1 leading-relaxed text-muted-foreground">{t(emptyHint)}</p>}
					{elements.layers.length > 0 && <LayerList layers={elements.layers} selectedIndices={elements.selectedIndices}
						tree={elements.tree} onVisibility={elements.toggleVisibility} structural={false} locked={locked} onPick={locate} renaming={null} setRenaming={setRenaming} />}
					{layers.length > 0 && <LayerList layers={ordered} selectedIndices={selectedIndices} structural={structural} locked={locked} onPick={locate}
						onMenu={openMenu} renaming={renaming} setRenaming={setRenaming}
						onReorder={commands.reorder} onCommand={(index, command) => commands.execute(command, [index])}
						onRename={(index, name) => { if (source && !locked.has(index)) replace(renameLayer(source, index, name)); }} />}
				</Panel>
			) : (
				<Panel position="left-3 top-14"><div className="flex items-center gap-0.5 pr-1">
					<button type="button" className="flex h-8 items-center gap-2 px-2 hover:bg-accent" aria-label={t("layer.layers")}
						onClick={() => compact ? setCompactTab("layers") : setLeft(true)}><Layers size={15} />{!compact && t("layer.layers")}</button>
					{referenceToggle}
				</div></Panel>
			)}
			{showRight ? (
				<Panel position="right-3 top-14 max-h-[calc(100%-136px)] w-[268px]">
					<header className="flex h-10 shrink-0 items-center gap-1 border-b border-border/60 px-2 font-medium">
						<button type="button" className={button} aria-label={t("layer.collapse")} onClick={() => compact ? setCompactTab(null) : setRight(false)}><PanelRight size={15} /></button>
						{activeSelection.length > 1 ? t("layer.selectedCount", { count: activeSelection.length }) : t("layer.properties")}
						<span className="ml-auto text-[11px] font-normal text-muted-foreground" role="status">{t(pending ? "layer.saving" : "layer.autosave")}</span>{close}
					</header>
					<div className="min-h-0 overflow-y-auto overscroll-contain" key={rendered ? "element-" + elements.item?.key : selectedIndices.join(",")}>
						{properties()}
					</div>
				</Panel>
			) : (
				<Panel position="right-3 top-14"><button type="button" className="flex h-8 items-center gap-2 px-2 hover:bg-accent" aria-label={t("layer.properties")}
					onClick={() => compact ? setCompactTab("properties") : setRight(true)}><PanelRight size={15} />{t("layer.properties")}</button></Panel>
			)}
			{!showRight && activeSelection.length > 1 && <Panel position="right-3 top-24 max-h-[calc(100%-176px)]">
				<LayerAlignmentTools vertical count={activeSelection.length} onAlign={arrangeDisabled ? undefined : align} />
			</Panel>}
		</>
	);
}
