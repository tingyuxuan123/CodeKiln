import { useTranslation } from "@vetta-org/plugin-sdk";
import { Circle, Eye, EyeOff, Group, Image, Lock, LockOpen, Minus, Search, Square, Type } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import type { OpenLayerMenu } from "./LayerContextMenu";
import type { EditableLayer } from "../vetd/layer-source";
import { dropTarget, type LayerCommand } from "./layer-commands";

interface Props {
	layers: readonly EditableLayer[];
	selectedIndices: readonly number[];
	locked: ReadonlySet<number>;
	structural: boolean;
	onPick(layer: EditableLayer, shift: boolean): void;
	onMenu?: OpenLayerMenu;
	renaming: number | null;
	setRenaming(index: number | null): void;
	onRename?(index: number, name: string): void;
	onReorder?(from: number, to: number): void;
	onCommand?(index: number, action: LayerCommand): void;
}

const icons = { text: Type, shape: Square, group: Group, image: Image, ellipse: Circle, line: Minus };
const button = "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground";

function layerType({ kind, style }: EditableLayer): keyof typeof icons {
	if (kind !== "shape") return kind;
	return style.borderRadius === "50%" ? "ellipse" : style.height === 1 || style.width === 1 ? "line" : "shape";
}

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

export function LayerList({ layers, selectedIndices, locked, structural, onPick, onMenu, renaming, setRenaming, onRename, onReorder, onCommand }: Props) {
	const { t } = useTranslation();
	const [query, setQuery] = useState("");
	const [drop, setDrop] = useState<{ index: number; above: boolean } | null>(null);
	const drag = useRef<number | null>(null);
	const list = useRef<HTMLDivElement>(null);
	const selected = selectedIndices.at(-1);
	const needle = query.trim().toLowerCase();
	const entries = [...layers].reverse().map((layer) => {
		const type = layerType(layer);
		const name = layer.name || layer.text?.trim() || `${t(`layer.${type}`)} ${layer.index + 1}`;
		return { layer, type, name };
	}).filter(({ name, layer, type }) => !needle || layer.index === renaming || [name, layer.text, type, t(`layer.${type}`), layer.kind, t(`layer.${layer.kind}`),
		type === "shape" ? t("layer.rect") : ""].join(" ").toLowerCase().includes(needle));
	useEffect(() => {
		if (selected !== undefined) list.current?.querySelector(`[data-layer-row="${selected}"]`)?.scrollIntoView({ block: "nearest" });
	}, [selected]);
	const endDrag = () => { drag.current = null; setDrop(null); };
	useEffect(() => { endDrag(); }, [layers]);
	useEffect(() => {
		if (renaming !== null) list.current?.querySelector("input")?.scrollIntoView({ block: "nearest" });
	}, [renaming]);
	const insertion = (event: DragEvent, index: number) => {
		if (drag.current === null || needle) return null;
		event.preventDefault();
		const rect = event.currentTarget.getBoundingClientRect();
		const above = event.clientY < rect.top + rect.height / 2;
		return { index, above };
	};
	return <>
		<label className="mx-2 mt-1 flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-muted/60 px-2 text-muted-foreground focus-within:ring-1 focus-within:ring-[var(--vetd-selected)]">
			<Search size={13} /><input type="search" aria-label={t("layer.search")} placeholder={t("layer.search")} value={query}
				onChange={(e) => setQuery(e.target.value)} className="min-w-0 flex-1 select-text bg-transparent text-foreground outline-none" />
		</label>
		<div className="min-h-0 overflow-y-auto overscroll-contain p-1.5" ref={list}>
			{!entries.length && needle && <p className="p-2 text-muted-foreground">{t("layer.noMatches")}</p>}
			{entries.map(({ layer, name, type }) => {
				const { index, style } = layer;
				const hidden = style.visibility === "hidden";
				const frozen = locked.has(index);
				const Icon = icons[type];
				const active = selectedIndices.includes(index);
				return <div key={index} className={`group relative flex h-8 items-center rounded-md pl-2 pr-1 ${active ? "bg-[var(--selection)]" : "hover:bg-accent"}`}
					draggable={structural && !needle && !frozen && renaming === null}
					onDragStart={(event) => {
						if (frozen || !structural || needle) return;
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
						const to = dropTarget(layers.map((item) => item.index), from, index, boundary.above);
						if (from !== to) onReorder?.(from, to);
					}}
					onContextMenu={(event) => { if (renaming !== index) onMenu?.(index, event); }}>
					{drop?.index === index && <div data-insertion="" className={`pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-[var(--vetd-selected)] ${drop.above ? "top-0" : "bottom-0"}`} />}
					{renaming === index ? <Rename initial={name} commit={(next) => { setRenaming(null); if (next && next !== name) onRename?.(index, next); }} /> :
						<button type="button" title={name} aria-pressed={active} data-layer-row={index}
							className={`flex h-full min-w-0 flex-1 items-center gap-2 text-left ${hidden ? "opacity-45" : ""}`}
							onClick={(e) => onPick(layer, e.shiftKey)} onDoubleClick={() => { if (!frozen && structural) setRenaming(index); }}>
							<Icon className="size-3.5 shrink-0 text-muted-foreground" /><span className="min-w-0 truncate">{name}</span>
						</button>}
					{onCommand && <><button type="button" className={`${button} ${frozen ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
						title={t(frozen ? "layer.unlock" : "layer.lock")} aria-label={t(frozen ? "layer.unlock" : "layer.lock")} onClick={() => onCommand(index, "lock")}>
						{frozen ? <Lock size={13} /> : <LockOpen size={13} />}
					</button>
					<button type="button" className={button} disabled={frozen} title={t(hidden ? "layer.show" : "layer.hide")} aria-label={t(hidden ? "layer.show" : "layer.hide")} onClick={() => onCommand(index, "visibility")}>
						{hidden ? <EyeOff size={14} /> : <Eye size={14} />}
					</button></>}
				</div>;
			})}
		</div>
	</>;
}
