import { useTranslation } from "@vetta-org/plugin-sdk";
import { ChevronRight, Circle, Eye, EyeOff, Group, Image, ListFilter, Lock, LockOpen, Minus, Search, Shapes, Square, Type } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { drawingName, measuredDrawingRows, shapeType } from "../../../studio/hand-drawn-layers";
import { useLeftRailStrings } from "../../../studio/left-rail-strings";
import { useStudioLayerTree } from "../../../studio/StudioLayerTreeProvider";
import type { OpenLayerMenu } from "./LayerContextMenu";
import type { EditableLayer } from "../vetd/layer-source";
import type { DropPosition } from "../vetd/layer-structure";
import { selectRange } from "./layer-align";
import { dropTarget, type LayerCommand } from "./layer-commands";
import { layerVisible } from "./layer-gestures";

export type ElementTree = { key: string; path: number[]; simple?: boolean; branch: boolean }[];

interface Props {
	sourceVersion?: string;
	sourceOf?(index: number): string | undefined;
	tagOf?(index: number): string | undefined;
	layers: readonly EditableLayer[];
	selectedIndices: readonly number[];
	locked: ReadonlySet<number>;
	structural: boolean;
	onPick(layer: EditableLayer, selection?: readonly number[]): void;
	onMenu?: OpenLayerMenu;
	renaming: number | null;
	setRenaming(index: number | null): void;
	onRename?(index: number, name: string): void;
	onReorder?(from: number, to: number): void;
	onMove?(from: number, to: number, where: DropPosition): void;
	canMove?(index: number): boolean;
	canContain?(index: number): boolean;
	onCommand?(index: number, action: LayerCommand): void;
	tree?: ElementTree;
	artboardRoot?: number | null;
	onVisibility?(index: number): void;
}

const icons = { text: Type, shape: Square, group: Group, image: Image, ellipse: Circle, line: Minus };
const button = "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground";

function Rename({ initial, commit }: { initial: string; commit(name?: string): void }) {
	const { t } = useTranslation();
	const settled = useRef(false);
	const input = useRef<HTMLInputElement>(null);
	useEffect(() => { input.current?.focus({ preventScroll: true }); input.current?.select(); }, []);
	const end = (value?: string) => {
		if (settled.current) return;
		settled.current = true;
		commit(value?.trim() || undefined);
	};
	return <input ref={input} aria-label={t("layer.rename")} defaultValue={initial.slice(0, 128)} maxLength={128}
		className="h-6 min-w-0 flex-1 select-text rounded bg-background px-1 outline-1 outline-[var(--vetd-selected)]"
		onBlur={(event) => end(event.currentTarget.value)} onKeyDown={(event) => {
			if (event.nativeEvent.isComposing || event.keyCode === 229) return;
			if (event.key === "Escape" || event.key === "Enter") {
				event.preventDefault();
				end(event.key === "Enter" ? event.currentTarget.value : undefined);
			}
		}} />;
}

export function LayerPath({ layers, tree, index, onPick }: Pick<Props, "layers" | "onPick"> & { tree: ElementTree; index: number }) {
	const { t } = useTranslation();
	const path = tree[index]?.path;
	if (!path?.length) return null;
	return <nav aria-label={t("layer.path")} className="flex flex-wrap items-center gap-x-0.5 gap-y-1 px-2 pt-2 text-[11px] text-muted-foreground">
		{[...path, index].map((i, step) => {
			const layer = layers[i];
			const label = layer.name || layer.text || t(`layer.${layer.kind}`);
			return <span key={i} className="inline-flex min-w-0 items-center">
				{step > 0 && <ChevronRight size={11} className="shrink-0" />}
				<button type="button" title={label} aria-current={i === index ? "location" : undefined} className="max-w-28 truncate rounded px-1 py-0.5 hover:bg-accent hover:text-foreground aria-current:text-foreground"
					onClick={() => onPick(layer)}>{label}</button>
			</span>;
		})}
	</nav>;
}

export function LayerList({ layers, selectedIndices, locked, structural, onPick, onMenu, renaming, setRenaming, onRename, onReorder, onCommand, tree, artboardRoot, onVisibility, onMove, canMove, canContain, sourceOf, tagOf, sourceVersion }: Props) {
	const { t } = useTranslation();
	const studio = useStudioLayerTree();
	const { t: rail } = useLeftRailStrings();
	const drawing = useMemo(() => studio && tree && layers.some((layer) => layer.handDrawn)
		? measuredDrawingRows(layers, tree) : undefined, [!!studio, layers, tree]);
	const [query, setQuery] = useState("");
	const [simple, setSimple] = useState(true);
	const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
	const [drop, setDrop] = useState<{ index: number; where: DropPosition } | null>(null);
	const drag = useRef<number | null>(null);
	const list = useRef<HTMLDivElement>(null);
	const selected = selectedIndices.at(-1);
	const activeIndices = new Set(selectedIndices);
	const needle = (studio?.query ?? query).trim().toLowerCase();
	const ancestors = new Set(studio ? selectedIndices.flatMap((i) => tree?.[i]?.path ?? []) : []);
	const simplified = studio?.simple ?? simple;
	const hiddenRoot = simplified ? artboardRoot : null;
	const simplify = (i: number) => i === hiddenRoot || (simplified && !needle && !activeIndices.has(i) && tree?.[i].simple && layers[i].style.visibility !== "hidden");
	const visible = (drawing?.ordered ?? (tree ? layers : [...layers].reverse())).filter(({ index }) => {
		if (index === hiddenRoot) return false;
		if (!tree || needle) return true;
		return !simplify(index) && !tree[index].path.some((i) => !simplify(i) && collapsed.has(tree[i].key));
	}).map((layer) => {
		const type: keyof typeof icons = layer.kind === "shape" ? shapeType(layer.style) : layer.kind;
		const name = layer.name || layer.text?.trim() || (studio && tree && layer.handDrawn
			? drawingName(layer, tree[layer.index].key, tagOf?.(layer.index) ?? layer.tag, t, rail("Icon"))
			: `${t(`layer.${type}`)} ${layer.index + 1}`);
		return { layer, type, name };
	});
	const matches = new Set<number>();
	if (needle) for (const { name, layer, type } of visible) {
		if (layer.index !== renaming && ![name, layer.text, type, t(`layer.${type}`), layer.kind, t(`layer.${layer.kind}`),
			type === "shape" ? t("layer.rect") : ""].join(" ").toLowerCase().includes(needle)) continue;
		matches.add(layer.index);
		if (studio) for (const parent of tree?.[layer.index].path ?? []) matches.add(parent);
	}
	const entries = needle ? visible.filter(({layer}) => matches.has(layer.index)) : visible;
	const reportMatch = studio?.setLiveMatch;
	useLayoutEffect(() => {
		if (!reportMatch || !needle || !entries.length) return;
		reportMatch(needle);
		return () => reportMatch(null);
	}, [reportMatch, needle, entries.length]);
	const lastCollapse = useRef(studio?.collapse);
	useLayoutEffect(() => {
		if (lastCollapse.current === studio?.collapse) return;
		lastCollapse.current = studio?.collapse;
		setCollapsed(new Set(tree?.filter((node) => node.branch).map((node) => node.key)));
	}, [studio?.collapse, tree]);
	// The insertion marker uses screen order; source edits use DOM order. Resolve both
	// live and restored drops against the destination's sibling set, never the dragged row.
	const move = (from: number, to: number, where: DropPosition) => onMove?.(from, to,
		drawing?.reversed.has(to) && where !== "inside" ? (where === "before" ? "after" : "before") : where);
	// A static row can only request an action. Resolve its source against the current live
	// selection after restoration. Never toggle or rename by a stale DOM/list index.
	useEffect(() => {
		const task = studio?.request.current;
		const slot = list.current?.closest<HTMLElement>("[data-studio-layer-tree]");
		if (!studio || !task || !slot || slot.dataset.studioLayerTree !== task.frameId || selected === undefined || selectedIndices.length !== 1) return;
		studio.request.current = null;
		if (slot.dataset.revision !== String(task.revision) || sourceVersion !== task.sourceVersion) return;
		const unique = (target: string) => {
			const found = layers.filter((layer) => target === (sourceOf?.(layer.index) ?? `frames/${task.frameId}.tsx:${layer.line}:${layer.column ?? 0}`));
			return found.length === 1 ? found[0].index : undefined;
		};
		if (unique(task.target) !== selected) return;
		const action = task.action;
		if (typeof action === "object" && "moveTo" in action) {
			const destination = unique(action.moveTo);
			if (destination === undefined || destination === selected || locked.has(selected) || locked.has(destination) || needle || (!structural && !canMove?.(selected)) || tree?.[destination]?.path.includes(selected)) return;
			if (action.where === "inside" && !canContain?.(destination)) return;
			if (tree || action.where === "inside") move(selected, destination, action.where);
			else {
				const to = dropTarget(layers.map((item) => item.index), selected, destination, action.where === "before");
				if (selected !== to) onReorder?.(selected, to);
			}
		} else if (typeof action === "object") {
			list.current?.querySelector(`[data-layer-row="${selected}"]`)?.dispatchEvent(new MouseEvent("contextmenu", {clientX: action.x, clientY: action.y, bubbles: true, cancelable: true}));
		} else if (action === "lock") onCommand?.(selected, "lock");
		else if (!locked.has(selected)) {
			if (action === "rename") {
				if (structural || canMove?.(selected)) setRenaming(selected);
			} else if (onVisibility) onVisibility(selected);
			else onCommand?.(selected, "visibility");
		}
	});
	useLayoutEffect(() => {
		if (!tree || selected === undefined) return;
		setCollapsed((old) => {
			const keys = tree[selected]?.path.map((i) => tree[i].key) ?? [];
			if (!keys.some((key) => old.has(key))) return old;
			const next = new Set(old);
			for (const key of keys) next.delete(key);
			return next;
		});
	}, [tree, selected]);
	useEffect(() => {
		if (selected !== undefined) list.current?.querySelector(`[data-layer-row="${selected}"]`)?.scrollIntoView({ block: "nearest" });
	}, [selected, collapsed, simple, needle]);
	const endDrag = () => { drag.current = null; setDrop(null); };
	useEffect(() => { endDrag(); }, [layers]);
	useEffect(() => {
		if (renaming !== null) list.current?.querySelector("input")?.scrollIntoView({ block: "nearest" });
	}, [renaming]);
	const insertion = (event: DragEvent, index: number) => {
		if (drag.current === null || drag.current === index || needle || tree?.[index]?.path.includes(drag.current)) return null;
		event.preventDefault();
		const rect = event.currentTarget.getBoundingClientRect();
		const ratio = (event.clientY - rect.top) / Math.max(rect.height, 1);
		const inside = !!onMove && ratio >= 0.25 && ratio < 0.75 && canContain?.(index) && !locked.has(index);
		const where: DropPosition = inside ? "inside" : ratio < 0.5 ? "before" : "after";
		return { index, where };
	};
	return <>
		{!studio && <div className="mx-2 mt-1 flex shrink-0 items-center gap-1">
		<label className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-muted/60 px-2 text-muted-foreground focus-within:ring-1 focus-within:ring-[var(--vetd-selected)]">
			<Search size={13} /><input type="search" aria-label={t("layer.search")} placeholder={t("layer.search")} value={query}
				onChange={(e) => setQuery(e.target.value)} className="min-w-0 flex-1 select-text bg-transparent text-foreground outline-none" />
		</label>
		{tree && <button type="button" aria-pressed={simple} title={t("layer.simplify")} aria-label={t("layer.simplify")}
			className={simple ? "inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-selection text-selection-foreground" : button} onClick={() => setSimple(!simple)}><ListFilter size={14} /></button>}
		</div>}
		<div className={studio ? "min-w-0" : "min-h-0 overflow-y-auto overscroll-contain p-1.5"} ref={list}>
			{!studio && !entries.length && needle && <p className="p-2 text-muted-foreground">{t("layer.noMatches")}</p>}
			{entries.map(({ layer, name, type }) => {
				const { index, style } = layer;
				const hidden = style.visibility === "hidden";
				const frozen = locked.has(index);
				const mutable = !frozen && (structural || (!!onMove && !!canMove?.(index)));
				const Icon = studio && (tagOf?.(index) ?? layer.tag) === "svg" ? Shapes : icons[type];
				const active = activeIndices.has(index);
				const node = tree?.[index];
				const depth = node && (!needle || studio) ? node.path.filter((i) => !simplify(i)).length : 0;
				const expanded = !node || !collapsed.has(node.key);
				const toggle = expanded ? "layer.collapseBranch" : "layer.expandBranch";
				return <div key={node?.key ?? index} style={node || studio ? { paddingLeft: (studio ? 14 : 2) + Math.min(7, depth) * (studio ? 12 : 10) } : undefined}
					className={`group relative flex ${studio ? "h-[28px]" : "h-8"} items-center rounded-md pl-2 pr-1 ${active ? "bg-selection text-selection-foreground" : studio && ancestors.has(index) ? "bg-selection/30 hover:bg-accent" : "hover:bg-accent"}`}
					draggable={mutable && !needle && renaming === null}
					onDragStart={(event) => {
						if (!mutable || needle) return;
						drag.current = index;
						event.dataTransfer.effectAllowed = "move";
						event.dataTransfer.setData("application/x-vetd-layer", String(index));
					}}
					onDragOver={(e) => setDrop(insertion(e, index))} onDragEnd={endDrag}
					onDrop={(event) => {
						const boundary = insertion(event, index);
						const from = drag.current;
						endDrag();
						if (!boundary || from === null) return;
						if (onMove && (tree || boundary.where === "inside")) { move(from, index, boundary.where); return; }
						const to = dropTarget(layers.map((item) => item.index), from, index, boundary.where === "before");
						if (from !== to) onReorder?.(from, to);
					}}
					onContextMenu={(event) => { if (renaming !== index) onMenu?.(index, event); }}>
					{drop?.index === index && <div data-insertion={drop.where} className={`pointer-events-none absolute inset-x-0 z-10 ${drop.where === "inside" ? "inset-y-0 rounded-md ring-1 ring-inset ring-[var(--vetd-selected)] bg-selection/40" : `h-0.5 bg-[var(--vetd-selected)] ${drop.where === "before" ? "top-0" : "bottom-0"}`}`} />}
					{node && !needle && (node.branch ? <button type="button" aria-expanded={expanded} aria-label={t(toggle)} title={t(toggle)} className={`${button} w-4`}
						onClick={() => {
							const next = new Set(collapsed);
							if (expanded) next.add(node.key); else next.delete(node.key);
							setCollapsed(next);
						}}><ChevronRight size={13} className={`motion-safe:transition-transform motion-safe:duration-150 ${expanded ? "rotate-90" : ""}`} /></button> : <span className="w-4 shrink-0" />)}
					{studio && (!node || needle) && <span className="w-4 shrink-0"/>}
					{renaming === index ? <Rename initial={name} commit={(next) => { setRenaming(null); if (next && next !== name) onRename?.(index, next); }} /> :
						<button type="button" title={name} aria-pressed={active} data-layer-row={index}
							className={`flex h-full min-w-0 flex-1 items-center gap-2 text-left ${hidden ? "opacity-45" : ""}`}
							onClick={(e) => {
								if (e.shiftKey) {
									// Only extend through rows the user can see, including in a filtered tree.
									onPick(layer, selectRange(entries.map((entry) => entry.layer), selectedIndices[0], index, locked));
								} else if (e.ctrlKey || e.metaKey) {
									if (frozen || !layerVisible(style)) return;
									const available = new Set(layers.filter((entry) => !locked.has(entry.index) && layerVisible(entry.style)).map((entry) => entry.index));
									const next = selectedIndices.filter((i) => available.has(i) && i !== index);
									onPick(layer, active ? next : [...next, index]);
								} else onPick(layer);
							}} onDoubleClick={(e) => { if (!e.ctrlKey && !e.metaKey && !e.shiftKey && mutable) setRenaming(index); }}>
							<Icon className={`size-3.5 shrink-0 ${studio && active ? "text-selection-foreground" : "text-muted-foreground"}`}
								onDoubleClick={studio ? (event) => { event.stopPropagation(); if (!event.shiftKey && !event.metaKey && !event.ctrlKey) studio.fit.current?.(); } : undefined}/><span className="min-w-0 truncate">{name}</span>
						</button>}
					{onCommand && <><button type="button" className={`${button} ${frozen ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
						title={t(frozen ? "layer.unlock" : "layer.lock")} aria-label={t(frozen ? "layer.unlock" : "layer.lock")} onClick={() => onCommand(index, "lock")}>
						{frozen ? <Lock size={13} /> : <LockOpen size={13} />}
					</button></>}
					{(onVisibility || onCommand) && <button type="button" className={`${button} ${studio && !hidden ? "opacity-0 group-hover:opacity-100 focus-visible:opacity-100" : ""}`} disabled={frozen} title={t(hidden ? "layer.show" : "layer.hide")} aria-label={t(hidden ? "layer.show" : "layer.hide")} onClick={() => onVisibility ? onVisibility(index) : onCommand?.(index, "visibility")}>
						{hidden ? <EyeOff size={14} /> : <Eye size={14} />}
					</button>}
				</div>;
			})}
		</div>
	</>;
}
