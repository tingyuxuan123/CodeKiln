import { useTranslation } from "@vetta-org/plugin-sdk";
import { ChevronDown, FoldVertical, Frame, Layers, PanelLeft, PanelRight, UnfoldVertical, X, PanelsTopLeft } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { layerSelection, refreshNamedLayer, restoreLayers, studioParentOf, studioSelectionTree } from "../../../studio/selection-controller";
import { useStudioStrings } from "../../../studio/useStudioStrings";
import { StudioElementProperties } from "../../../studio/StudioElementProperties";
import type { StudioCapabilities } from "../../../studio/StudioTopBar";
import type { StudioCommand, TextDraftIntent } from "../../../studio/useStudioCreation";
import { createPortal } from "react-dom";
import { notify } from "../plugin-context";
import type { DesignSession } from "../vetd/design-session";
import type { NoteAnchor } from "../notes/types";
import { acceptsPatch, layerOrder, normalizeLayerPatch, inspectLayerSource, patchLayers, renameLayer, type EditableLayer, type IndexedPatch, type LayerPatch } from "../vetd/layer-source";
import { remapLocks, type LayerRemap, type LayerTransition } from "../vetd/layer-remap";
import { LayerList, LayerPath } from "./LayerList";
import { ElementProperties, useElementLayers } from "./ElementLayers";
import { LayerContextMenu, type LayerMenuAnchor, type OpenLayerMenu } from "./LayerContextMenu";
import { useLayerCommands, type TreeCommand } from "./use-layer-commands";
import { layerSlot, layerTree, type DropPosition } from "../vetd/layer-structure";
import { elementRevision, verificationHash } from "@design-engine/src/source-revision";
import { layerTransition } from "../vetd/layer-remap";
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
export interface StudioLayerHost {
	quickExport?: ReactNode;
	left: HTMLElement | null;
	right: HTMLElement | null;
	command?: StudioCommand;
	onCommandDone?(command: StudioCommand): void;
	onCapabilities?(state: StudioCapabilities): void;
	layers?: RefObject<readonly EditableLayer[]>;
	onFit?(box: {x:number;y:number;width:number;height:number}): void;
	pick?: { x: number; y: number; deep: boolean; nonce: number; hover?: boolean; enter?: boolean };
	restore?: { nonce: number; targets: string[]; fit?: boolean; fileVersion?: string };
	onRestoreDone?(nonce: number): void;
	onSelection(selection: { anchor: NoteAnchor; box: { x: number; y: number; width: number; height: number }; targets?: string[]; fileVersion?: string } | null): void;
	onAsk(): void;
	onBusyChange?(busy: boolean): void;
	snap?: boolean;
}
export interface LayerEditorProps {
	studio?: StudioLayerHost;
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
	const { studio } = props;
	const { t: st } = useStudioStrings();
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
	const { layers, structural, rendered } = useMemo(() => inspectLayerSource(source, !!studio), [source, !!studio]);
	const ordered = useMemo(() => layerOrder(layers), [layers]);
	const byIndex = useMemo(() => new Map(layers.map((layer) => [layer.index, layer])), [layers]);
	const selection = useMemo(() => selectedIndices.flatMap((index) => byIndex.get(index) ?? []), [selectedIndices, byIndex]);
	const selected = selection.at(-1);
	const latest = useRef<string | null>(null);
	const mounted = useRef(false);
	const latestRead = useRef(0);
	const refreshInline = useRef<(() => void) | null>(null);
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
			if (!mounted.current || token !== latestRead.current) return;
			// Fast Refresh clears both iframe previews, including a newer text draft.
			// Only a matching source may reapply the currently mounted editor's mask.
			if (file === latest.current) return refreshInline.current?.();
			const next = latest.current !== null ? externalSelection(file) : [];
			if (latest.current !== null) setExternalVersion((n) => n + 1);
			latest.current = file;
			setFailed(false);
			setSource(file);
			setLocked(locks.read(id, file));
			setSelectedIndices(next);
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
	const fit = useLayerFit(frame, view, { left, right, compactTab }, studio ? undefined : props.fitRef, !studio);
	const elements = useElementLayers(props, rendered ? source : null, (after, nudge, verify) => replace(after, undefined,
		{ patches: nudge ?? [], kind: nudge ? "nudge" : undefined, rendered: true, verify }), replayVersion, externalVersion);
	const current = rendered ? elements.selected : selected;
	const activeSelection = rendered ? elements.selection : selection;
	// Unlike the DOM revision, the preview boundary also covers data-only style edits.
	const fileVersion = useMemo(() => studio && source !== null ? verificationHash(source) : undefined, [!!studio, source]);
	const lastSelection = useRef<string>("null");
	const report = useEffectEvent(() => {
		if (!studio) return;
		const target = layerSelection(id, activeSelection, rendered ? elements.measured ?? undefined : undefined);
		const next = target && { ...target, fileVersion };
		const identity = JSON.stringify(next);
		if (lastSelection.current === identity) return;
		lastSelection.current = identity;
		studio.onSelection(next);
	});
	useLayoutEffect(() => { report(); }, [id, selection, elements.layers, elements.selectedIndices, rendered, !!studio, fileVersion]);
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
	const activeIndices = rendered ? elements.selectedIndices : selectedIndices;
	const consumedPick = useRef<number | undefined>(undefined);
	const activeLocks = rendered ? elements.locked : locked;
	const activeLayers = rendered ? elements.layers : layers;
	// A confirmed empty frame has no hit to deliver. Never apply this click to a
	// later insertion or HMR, but wait for the initial source and DOM measurement.
	useLayoutEffect(() => {
		if (studio?.pick && source !== null && !activeLayers.length && (!rendered || elements.measured)) consumedPick.current = studio.pick.nonce;
	}, [studio?.pick, source, activeLayers, rendered, elements.measured]);
	const studioTree = useMemo(() => studio && rendered ? studioSelectionTree(elements.layers, elements.tree, frame) : undefined,
		[!!studio, rendered, elements.layers, elements.tree, frame.width, frame.height]);
	const layerRef = studio?.layers;
	useLayoutEffect(() => {
		if (!layerRef) return;
		layerRef.current = activeLayers;
		return () => { layerRef.current = []; };
	}, [layerRef, activeLayers]);
	const restored = useRef<number | undefined>(undefined);
	const restore = useEffectEvent(() => {
		const request = studio?.restore;
		if (!request || request.nonce === restored.current || source === null) return;
		if (request.fileVersion !== undefined && request.fileVersion !== fileVersion) {
			restored.current = request.nonce;
			studio?.onRestoreDone?.(request.nonce);
			return;
		}
		if (rendered && !elements.measured) return;
		const version = rendered ? elementRevision(source) : null;
		if (rendered && elements.measured?.some((item) => item.source?.startsWith(`frames/${id}.tsx:`) && item.revision && item.revision !== version)) return;
		const indices = restoreLayers(id, activeLayers, request.targets, rendered ? elements.measured ?? undefined : undefined);
		restored.current = request.nonce;
		studio?.onRestoreDone?.(request.nonce);
		(rendered ? elements.pickMany : pickMany)(indices);
		if (request.fit && indices.length === 1) {
			const layer = activeLayers.find(entry => entry.index === indices[0]);
			if (layer) {
				const box = rotatedBounds(layerBox(layer.style),layerAngle(layer.style));
				studio?.onFit?.({x: frame.x+box.left, y: frame.y+box.top, width: box.width, height: box.height});
			}
		}
	});
	useEffect(() => { restore(); }, [studio?.restore?.nonce, activeLayers, source, rendered]);
	const flat = useMemo(() => studio && structural && source ? layerTree(source, id) : null, [!!studio, structural, source, id]);
	const ast = rendered ? elements.ast : flat;
	const pathOf = (i: number) => rendered ? ast?.paths?.[i] : String(i);
	// Use the selection at read completion, not the one that initiated a slow disk read.
	const externalSelection = useEffectEvent((file: string): number[] => {
		if (!studio) return [];
		const focus = document.activeElement;
		if (hasDraft.current || elements.draft || elements.drafts || renaming !== null || textDraft !== null ||
			(studio.right?.contains(focus) && focus?.matches("input,textarea,[contenteditable=true]")) ||
			(view.worldRef.current?.contains(focus) && focus?.matches("[data-layer-surface] textarea"))) {
			notify({ variant: "warning", message: t("layer.conflict") });
			return [];
		}
		if (activeIndices.length !== 1 || activeLocks.has(activeIndices[0]) || pending || latest.current !== source) return [];
		const match = refreshNamedLayer(ast, pathOf(activeIndices[0]), id, file);
		if (!match) return [];
		const next = inspectLayerSource(file, true);
		if (next.rendered) {
			elements.nextTarget.current = { ...match, revision: elementRevision(file), external: true };
			return [];
		}
		return restoreLayers(id, next.layers, [match.source]);
	});
	const selectedPath = activeIndices.length === 1 && !activeLocks.has(activeIndices[0]) ? pathOf(activeIndices[0]) : undefined;
	const insertPath = rendered && selectedPath !== undefined && ast?.canInsert(selectedPath) ? selectedPath : "";
	const canInsert = insertPath !== undefined && !!ast?.canInsert(insertPath);
	const unavailable = () => notify({ variant: "warning", message: st("Select a unique static container. Repeated instances, dynamic children and instance overrides cannot be restructured.") });
	const changeTree = (after?: string | null, selectPath?: string | string[]) => {
		if (!after) { unavailable(); return; }
		if (after === source) return;
		const next = inspectLayerSource(after, true);
		elements.pick(null);
		const paths = Array.isArray(selectPath) ? selectPath : selectPath === undefined ? [] : [selectPath];
		if (next.rendered) elements.restoreTargets(after, paths);
		// No DOM slot survives an arbitrary tree edit by index alone. Retain the previous
		// flat selection for Undo, but never transfer its locks to newly occupied slots.
		const indices = paths.filter((path) => /^\d+$/.test(path)).map(Number);
		replace(after, layerTransition(next.layers.map(() => null), layers.length, selectedIndices, indices));
	};
	const treeCommand = (action: TreeCommand) => {
		const paths = activeIndices.map(pathOf).filter((p): p is string => p !== undefined);
		if (!ast || paths.length !== activeIndices.length || !paths.length || paths.some((path) => !ast.target(path)) || activeIndices.some((i) => activeLocks.has(i))) return unavailable();
		const first = paths.slice().sort((a, b) => layerSlot(ast.nodes.get(a)!).start - layerSlot(ast.nodes.get(b)!).start)[0];
		changeTree(action === "group" ? ast.groupLayers(paths) : action === "autoLayout" ? ast.wrapWithAutoLayout(paths)
			: paths.length === 1 ? ast.ungroupLayer(first) : null, first);
	};
	const drop = (from: number, to: number, where: DropPosition) => {
		const a = pathOf(from), b = pathOf(to);
		if (a === undefined || b === undefined || activeLocks.has(from) || activeLocks.has(to)) return unavailable();
		changeTree(ast?.reparentLayer(a, b, where));
	};
	const appendPath = insertPath !== undefined && ast ? `${insertPath ? insertPath + "." : ""}${ast.nodes.get(insertPath)?.children.length ?? 0}` : undefined;
	const imagePath = rendered && selectedPath !== undefined && ast?.target(selectedPath)?.image ? selectedPath : undefined;
	const deletePaths = rendered && ast ? activeIndices.flatMap((i) => pathOf(i) ?? []) : [];
	const remove = ast && deletePaths.length && deletePaths.length === activeIndices.length && !activeIndices.some((i) => activeLocks.has(i)) && deletePaths.every(ast.canDelete)
		? () => changeTree(ast.deleteLayers(deletePaths)) : undefined;
	const commands = useLayerCommands({ props, source, layers: activeLayers, ordered: rendered ? elements.layers : ordered, structural, selectedIndices: activeIndices,
		locked: activeLocks, setLocked: rendered ? elements.setLocked : setLocked, clearDraft: rendered ? elements.cancel : clearDraft, replace,
		commitMany: rendered ? (patches, kind) => elements.commitMany([...patches], kind, !kind && !!studio) : commitMany,
		studioActions: studio ? {
			tree: ast, pathOf, apply: (edit) => changeTree(edit?.source, edit?.paths),
			insert: rendered && canInsert ? (spec) => changeTree(ast?.insertLayer(insertPath!, spec), appendPath) : undefined,
			replaceImage: imagePath === undefined ? undefined : (asset) => changeTree(ast?.replaceImage(imagePath, asset), imagePath),
			command: treeCommand,
			escape: () => studioTree ? elements.pick(activeIndices.length === 1 ? studioParentOf(activeIndices[0], studioTree.rows, studioTree.rootIndex) : null) : pick(null),
		} : undefined,
		pickMany: rendered ? elements.pickMany : pickMany, zoom,
		onElementKey: rendered ? (event) => {
			if (remove && !event.repeat && (event.key === "Delete" || event.key === "Backspace")) { remove(); return true; }
			return elements.handleKey(event);
		} : undefined });
	const selectionPaths = activeIndices.map(pathOf);
	const container = selectedPath !== undefined ? ast?.target(selectedPath) : undefined;
	const groupable = !!ast && selectionPaths.length > 0 && selectionPaths.every((path, index) =>
		!!path && !!ast.target(path) && !activeLocks.has(activeIndices[index]) && ast.target(path)?.parent === ast.target(selectionPaths[0]!)?.parent);
	const canGroup = groupable && activeIndices.length > 1;
	const canUngroup = !!container?.plain && !container.call && container.tag === 'div' && !!container.children.length && !!selectedPath;
	const canCrop = current?.kind === 'image' && activeIndices.length === 1 && !activeLocks.has(current.index);
	const reportCapabilities = useEffectEvent(() => studio?.onCapabilities?.({group: canGroup, ungroup: canUngroup, autoLayout: groupable, crop: canCrop, name: current?.name}));
	useLayoutEffect(() => { reportCapabilities(); }, [canGroup,canUngroup,groupable,canCrop,current?.name]);
	const consumedCommand = useRef<StudioCommand | undefined>(undefined);
	const [textRequest, setTextRequest] = useState<{ index: number }>();
	const [textDraft, setTextDraft] = useState<(TextDraftIntent & { key: number }) | null>(null);
	const draftNonce = useRef(0);
	const cancelTextDraft = useCallback(() => setTextDraft(null), []);
	const commitTextDraft = (text: string, size: { width: number; height: number }) => {
		const draft = textDraft;
		setTextDraft(null);
		if (!draft || !text.trim() || !source || source !== latest.current) return;
		const spec = {
			kind: "text" as const,
			left: Math.round(draft.left),
			top: Math.round(draft.top),
			width: Math.max(1, Math.round(draft.sizing === "wrap" && draft.width !== undefined ? draft.width : size.width)),
			height: Math.max(1, Math.round(size.height)),
			text,
			textSizing: draft.sizing,
		};
		let targetPath: string | undefined;
		if (rendered && selectedPath !== undefined && ast?.canInsert(selectedPath)) {
			const node = ast.target(selectedPath);
			const area = node && ast.box(node);
			if (area && draft.left >= area.left && draft.top >= area.top &&
				draft.left <= area.left + area.width && draft.top <= area.top + area.height) {
				targetPath = selectedPath;
			}
		}
		if (targetPath === undefined) {
			if (ast?.canInsert("")) targetPath = "";
			else if (canInsert) targetPath = insertPath;
		}
		if (ast && targetPath !== undefined && ast.canInsert(targetPath)) {
			const nextPath = `${targetPath ? `${targetPath}.` : ""}${ast.nodes.get(targetPath)?.children.length ?? 0}`;
			changeTree(ast.insertLayer(targetPath, spec), nextPath);
			return;
		}
		commands.draw("text", { left: spec.left, top: spec.top, width: spec.width, height: spec.height }, { text, textSizing: draft.sizing });
	};
	const perform = useEffectEvent(() => {
		const request = studio?.command;
		if (!request || request.frameId !== id || request === consumedCommand.current) return;
		if (!failed && (source === null || (rendered && elements.loading))) return;
		consumedCommand.current = request;
		studio?.onCommandDone?.(request);
		if (!source || source !== latest.current || failed || elements.failed) return unavailable();
		switch (request.type) {
			case 'draw': {
				if (!commands.drawable) return unavailable();
				const index = commands.draw(request.tool, request.box);
				if (request.tool === 'text' && typeof index === 'number') setTextRequest({ index });
				break;
			}
			case 'draftText': {
				if (!commands.drawable) return unavailable();
				setTextDraft({ ...request.draft, key: ++draftNonce.current });
				break;
			}
			case 'icon': {
				if (!canInsert || !ast) return unavailable();
				const area = insertPath && current ? layerBox(current.style) : { left: 0, top: 0, width: frame.width, height: frame.height };
				changeTree(ast.insertIcon(insertPath, request.data, Math.round(area.left + area.width / 2 - 12), Math.round(area.top + area.height / 2 - 12)), appendPath);
				break;
			}
			case 'image': {
				if (!commands.drawable || !props.importImage) return unavailable();
				const area = insertPath && current ? layerBox(current.style) : { left: 0, top: 0, width: frame.width, height: frame.height };
				const width = Math.min(180,area.width), height = Math.min(120,area.height);
				void commands.loadImage(request.file,undefined,{ left:Math.round(area.left+(area.width-width)/2), top:Math.round(area.top+(area.height-height)/2), width,height });
				break;
			}
			default: treeCommand(request.type);
		}
	});
	useEffect(() => { perform(); }, [studio?.command,source,failed,rendered,elements.measured,elements.loading]);
	const closeMenu = useCallback(() => setMenu(null), []);
	useEffect(() => { setMenu(null); setRenaming(null); }, [layers, panActive]);
	useEffect(() => { if (panActive) setTextDraft(null); }, [panActive]);
	const openMenu: OpenLayerMenu = (index, event) => {
		event.preventDefault(); event.stopPropagation();
		if (panActive || !activeLayers.some((layer) => layer.index === index)) return;
		commands.choose("select");
		const indices = activeIndices.includes(index) ? activeIndices : [index];
		if (!activeIndices.includes(index)) (rendered ? elements.pick : pick)(index);
		const trigger = event.currentTarget.querySelector<HTMLElement>("[data-layer-row]") ?? event.currentTarget;
		setMenu({ x: event.clientX, y: event.clientY, trigger, layers: activeLayers, indices });
	};
	const all = (patch: LayerPatch) => selectedIndices.map((index) => ({ index, patch }));
	const actions: LayerActions = {
		preview: (patch) => previewMany(patch && all(patch)),
		commit: (patch) => commitMany(all(patch)),
	};

	const showLeft = !studio && (compact ? compactTab === "layers" : left);
	const showRight = !studio && (compact ? compactTab === "properties" : right);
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
			if (activeIndices.some((i) => activeLocks.has(i))) return <p className="p-3 text-muted-foreground">{t("layer.locked")}</p>;
			if (!elements.selected || !elements.item) return <p className="p-3 leading-relaxed text-muted-foreground">{t("layer.pickElement")}</p>;
			if (studio) return <LayerPaletteProvider layers={elements.layers}>
				<StudioElementProperties key={`${replayVersion}:${activeIndices.map((i) => elements.tree[i].key).join(",")}`} layer={elements.selected}
					layers={activeSelection} batch={elements.propertyBatch} onAlign={arrangeDisabled ? undefined : align}
					actions={elements.actions} reset={elements.reset} item={elements.item} caps={elements.caps} waiting={elements.waiting}
					structure={elements.structure} editShared={elements.editShared}
					onReplace={props.importImage && imagePath !== undefined ? (file) => commands.loadImage(file, elements.selected!.index) : undefined}/>
			</LayerPaletteProvider>;
			if (activeSelection.length > 1) return <div className="px-3 pb-3">
				<LayerAlignmentTools count={activeSelection.length} onAlign={arrangeDisabled ? undefined : align} />
				<p className="pt-2 leading-relaxed text-muted-foreground">{t(elements.waiting ? "layer.waitRefresh" : elements.cannotArrange ? "layer.arrangeTransform" : "layer.arrangeScope")}</p>
			</div>;
			return <LayerPaletteProvider layers={elements.layers}>
				<LayerPath tree={elements.tree} layers={elements.layers} index={elements.selected.index} onPick={locate} />
				<ElementProperties key={replayVersion} layer={elements.selected} actions={elements.actions} reset={elements.reset} item={elements.item}
					onReplace={props.importImage && imagePath !== undefined ? (file) => commands.loadImage(file, elements.selected!.index) : undefined}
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
	const sourceVersion = useMemo(()=>studio && source ? elementRevision(source):undefined,[!!studio,source]);
	const resizeFlow = !!studio && !elements.waiting && !elements.item?.transformedParent && !elements.item?.clip;
	const list = <>
		{!layerCount && (!studio || failed || elements.failed) && <p className="px-3 pb-3 pt-1 leading-relaxed text-muted-foreground">{t(emptyHint)}</p>}
		{elements.layers.length > 0 && <LayerList layers={elements.layers} selectedIndices={elements.selectedIndices} artboardRoot={studioTree?.rootIndex}
			sourceVersion={sourceVersion}
			sourceOf={(i)=>elements.measured?.[i]?.source??undefined} tagOf={(i)=>elements.measured?.[i]?.tag}
			tree={studioTree?.rows ?? elements.tree} onVisibility={elements.toggleVisibility} structural={false} locked={activeLocks} onPick={locate} renaming={renaming} setRenaming={setRenaming}
			onMenu={studio && openMenu} onCommand={studio && ((index, command) => commands.execute(command, [index]))}
			onMove={studio && drop} canMove={(i) => !!pathOf(i)} canContain={(i) => elements.layers[i]?.kind !== "text" && (ast?.canInsert(pathOf(i) ?? "-") ?? false)}
			onRename={studio && ((index, name) => { const path = pathOf(index); if (path !== undefined) changeTree(ast?.renameLayer(path, name), path); })} />}
		{layers.length > 0 && <LayerList layers={ordered} selectedIndices={selectedIndices} structural={structural} locked={locked} onPick={locate}
			sourceVersion={sourceVersion}
			onMenu={openMenu} renaming={renaming} setRenaming={setRenaming}
			onMove={studio && drop} canContain={(i) => !!ast?.canInsert(String(i)) && byIndex.get(i)?.kind === "shape"}
			onReorder={commands.reorder} onCommand={(index, command) => commands.execute(command, [index])}
			onRename={(index, name) => { if (source && !locked.has(index)) replace(renameLayer(source, index, name)); }} />}
	</>;
	const tools = <LayerTools tool={props.handActive ? "hand" : commands.tool} structural={commands.drawable} choose={commands.choose} onFile={props.importImage && commands.loadImage} />;
	return (
		<>
			{menu && menu.layers === activeLayers && menu.indices.join() === activeIndices.join() && <LayerContextMenu anchor={menu} structural={structural} locked={activeLocks}
				canCopy={commands.canCopy} canReorder={commands.canReorder}
				selection={activeSelection} canPaste={commands.canPaste} canPasteStyle={commands.canPasteStyle} onClose={closeMenu}
				quickExport={activeIndices.length===1 ? studio?.quickExport : null}
				onTreeCommand={studio && treeCommand} onAsk={studio?.onAsk} canEditTree={!!ast && activeIndices.every((i) => !!pathOf(i))}
				onDelete={remove ?? (rendered && elements.caps?.delete && elements.structure ? () => elements.structure?.("delete") : undefined)}
				onCommand={(command) => {
					if (command !== "rename") { commands.execute(command, activeIndices); return; }
					if (!current || activeSelection.length !== 1 || activeLocks.has(current.index)) return;
					if (compact) setCompactTab("layers"); else setLeft(true);
					setRenaming(current.index);
				}} />}
			{!studio && dock && createPortal(tools, dock)}
			{studio?.left && createPortal(<div data-layer-panel="" className="flex min-h-0 flex-col text-xs text-foreground">{list}</div>, studio.left)}
			{studio?.right && current && createPortal(<div data-layer-panel="" className="h-full min-h-0 overflow-y-auto overscroll-contain text-xs text-foreground" key={rendered ? "element-" + elements.item?.key : selectedIndices.join(",")}>
				{properties()}
			</div>, studio.right)}
			{(elements.layers.length > 0 || (rendered && !!textDraft)) && view.worldRef.current && createPortal(
				<LayerSurface studio={studio} textDraft={textDraft} onCommitTextDraft={commitTextDraft} onCancelTextDraft={cancelTextDraft}
					consumedPick={consumedPick} frame={frame} layers={elements.layers} panActive={panActive} locked={activeLocks} selected={elements.selected}
					onMenu={studio && openMenu} tool={studio && commands.tool} onDraw={studio && commands.draw}
					onDuplicate={studio && ((offset) => commands.execute("duplicate", activeIndices, offset))}
					tree={elements.tree} studioTree={studioTree} selectedIndices={elements.selectedIndices} pickMany={elements.pickMany} drafts={elements.drafts} previewMany={elements.previewMany}
					hitStack={elements.hitStack} parentOf={elements.parentOf} commitMany={elements.commitMany}
					containerRef={containerRef} moveOnly={!resizeFlow || activeIndices.length !== 1 || !elements.selected?.handDrawn} getZoom={() => view.viewportRef.current.zoom} draft={elements.draft}
					widthMode={elements.item?.widthMode} heightMode={elements.item?.heightMode} refreshInline={refreshInline}
					resizeFlow={resizeFlow}
					actions={elements.actions} pick={elements.pick} onClose={onClose} />,
				view.worldRef.current,
			)}
			{(layers.length > 0 || structural) && view.worldRef.current && createPortal(
				<LayerSurface studio={studio} textRequest={textRequest} textDraft={textDraft} onCommitTextDraft={commitTextDraft} onCancelTextDraft={cancelTextDraft}
					refreshInline={refreshInline} consumedPick={consumedPick} frame={frame} layers={layers} panActive={panActive} locked={locked} selected={selected} onMenu={openMenu}
					containerRef={containerRef} selectedIndices={selectedIndices} pickMany={pickMany} drafts={drafts} previewMany={previewMany} commitMany={commitMany}
					tool={commands.tool} onDraw={commands.draw} onDuplicate={(offset) => commands.execute("duplicate", selectedIndices, offset)}
					getZoom={() => view.viewportRef.current.zoom} draft={selected ? drafts.get(selected.index) ?? null : null} actions={actions} pick={pick} onClose={onClose} />,
				view.worldRef.current,
			)}
			{!studio && <>{showLeft ? (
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
					{list}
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
			</Panel>}</>}
		</>
	);
}
