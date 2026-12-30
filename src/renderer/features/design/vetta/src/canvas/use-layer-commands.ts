import { useTranslation } from "@vetta-org/plugin-sdk";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { notify } from "../plugin-context";
import { deleteLayers, duplicateLayers, insertLayer, pasteLayers, reorderLayer, reorderLayers, replaceLayerImage, type EditableLayer, type IndexedPatch, type LayerStyle } from "../vetd/layer-source";
import { layerTransition, type LayerTransition } from "../vetd/layer-remap";
import type { LayerEditorProps } from "./LayerEditor";
import { commandForKey, nudgeLayers, reorderIndices, styleForPaste, type DrawTool, type LayerCommand, type LayerDockTool, type LayerTool, type LayerZoom } from "./layer-commands";
import { layerVisible, type LayerBox } from "./layer-gestures";

// No raw JSX on the system clipboard, and no asset references across documents.
const clipboard = new WeakMap<LayerEditorProps["session"], { source: string; indices: readonly number[] }>();
const styles = new WeakMap<LayerEditorProps["session"], LayerStyle>();

interface Commands {
	props: LayerEditorProps;
	source: string | null;
	layers: readonly EditableLayer[];
	ordered: readonly EditableLayer[];
	structural: boolean;
	selectedIndices: readonly number[];
	locked: ReadonlySet<number>;
	setLocked(next: ReadonlySet<number>): void;
	clearDraft(): void;
	replace(after: string | null, transition?: LayerTransition): void;
	commitMany(patches: readonly IndexedPatch[], kind?: "nudge"): void;
	pickMany(indices: readonly number[]): void;
	zoom(command: LayerZoom): void;
	onElementKey?(event: KeyboardEvent): boolean;
}

export function useLayerCommands({ props, source, layers, ordered, structural, selectedIndices, locked, setLocked, clearDraft, replace, commitMany, pickMany, zoom, onElementKey }: Commands) {
	const { t } = useTranslation();
	const { frame, session, view: { containerRef }, panActive, handActive, onHandChange, importImage } = props;
	const [tool, setTool] = useState<LayerTool>("select");
	const image = useRef<string | null>(null);
	// Frame-local; replacing the clipboard or departing from the last pasted source resets it.
	const lastPaste = useRef<{ after: string; distance: number } | null>(null);
	const request = useRef(0);
	useLayoutEffect(() => {
		setTool("select");
		return () => { request.current++; };
	}, [source, session, frame.id]);
	useLayoutEffect(() => () => { request.current++; }, [selectedIndices, locked]);
	const changeOrder = (next: string | null, order: readonly (number | null)[], select: readonly number[]) => {
		if (structural) replace(next, layerTransition(order, layers.length, selectedIndices, select));
	};
	const append = (next: string | null, count = 1) => {
		const added = Array.from({ length: count }, (_, i) => i + layers.length);
		changeOrder(next, [...layers.map((layer) => layer.index), ...added.map(() => null)], added);
	};
	const reorder = (from: number, to: number) => {
		if (!source || !structural || locked.has(from) || from === to) return;
		const order = reorderIndices(ordered.map((item) => item.index), from, to);
		changeOrder(reorderLayer(source, from, to), order, [order.indexOf(from)]);
	};
	const execute = (command: LayerCommand, indices: readonly number[], offset?: { x: number; y: number }) => {
		if (!source) return;
		const index = indices.at(-1);
		if (command === "paste") {
			const data = clipboard.get(session);
			if (data && structural) {
				const distance = (lastPaste.current?.after === source ? lastPaste.current.distance : 0) + 16;
				const next = pasteLayers(source, data.source, data.indices, { x: distance, y: distance });
				if (next) lastPaste.current = { after: next, distance };
				append(next, data.indices.length);
			}
			return;
		}
		if (index === undefined) return;
		if (command === "lock") {
			clearDraft();
			const next = new Set(locked);
			const unlock = indices.some((i) => locked.has(i));
			for (const i of indices) if (unlock) next.delete(i); else next.add(i);
			setLocked(next);
			return;
		}
		if (indices.some((i) => locked.has(i))) return;
		const layer = ordered.find((item) => item.index === index);
		if (!layer) return;
		if (command === "copyStyle") {
			styles.set(session, styleForPaste(layer.style, layer.kind));
			return;
		}
		if (command === "pasteStyle") {
			const style = styles.get(session);
			if (!style) return;
			const targets = new Set(indices);
			commitMany(layers.filter((item) => targets.has(item.index)).map((item) => ({
				index: item.index, patch: { style: styleForPaste(style, item.kind) },
			})));
			return;
		}
		if (command === "visibility") {
			const visibility = layer.style.visibility === "hidden" ? "visible" : "hidden";
			commitMany(indices.map((index) => ({ index, patch: { style: { visibility } } })));
			return;
		}
		if (!structural) return;
		switch (command) {
			case "copy":
				clipboard.set(session, { source, indices });
				lastPaste.current = null;
				break;
			case "duplicate": append(duplicateLayers(source, indices, offset ?? { x: 0, y: 0 }), indices.length); break;
			case "delete": changeOrder(deleteLayers(source, indices), layers.map((item) => item.index).filter((i) => !indices.includes(i)), []); break;
			default: {
				const moved = reorderLayers(source, indices, command);
				if (!moved || moved.source === source) return;
				const slots = new Map(moved.order.map((old, i) => [old, i]));
				changeOrder(moved.source, moved.order, indices.map((i) => slots.get(i)!));
			}
		}
	};
	const choose = (next: LayerDockTool) => {
		request.current++;
		onHandChange(next === "hand");
		setTool(next === "hand" ? "select" : next);
		if (next !== "select" && next !== "hand") pickMany([]);
	};
	const shortcut = useEffectEvent((event: KeyboardEvent) => {
		if ((panActive && !handActive) || !(event.target instanceof HTMLElement) || event.target.closest("input,textarea,select,[contenteditable=true],[data-layer-menu]")) return;
		if (!handActive && !event.defaultPrevented && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey && onElementKey?.(event)) {
			event.preventDefault(); event.stopPropagation(); return;
		}
		if (!handActive && tool === "select" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && !event.defaultPrevented &&
			event.key.startsWith("Arrow") && event.target.closest("[data-layer-row]")) {
			const selected = new Set(selectedIndices);
			const targets = layers.filter(({ index, style }) => selected.has(index) && !locked.has(index) && layerVisible(style));
			if (targets.length && targets.length === selected.size) {
				event.preventDefault(); event.stopPropagation();
				commitMany(nudgeLayers(targets, event.key, event.shiftKey), "nudge");
			}
			return;
		}
		if (event.key === "Escape" && (handActive || tool !== "select")) { event.preventDefault(); event.stopPropagation(); choose("select"); return; }
		const command = commandForKey(event);
		if (!command) return;
		event.preventDefault(); event.stopPropagation();
		if (event.repeat && !["raise", "lower", "zoomIn", "zoomOut"].includes(command)) return;
		switch (command) {
			case "selectAll":
				choose("select");
				pickMany(ordered.filter(({ index, style }) => !locked.has(index) && layerVisible(style)).map(({ index }) => index));
				break;
			case "actual": case "fitFrame": case "fitSelection": case "zoomIn": case "zoomOut":
				zoom(command);
				break;
			case "hand": case "select": choose(command); break;
			case "rect": case "line": case "text": case "ellipse": case "image":
				if (structural) choose(command);
				break;
			default: if (!handActive) execute(command, selectedIndices);
		}
	});
	useEffect(() => {
		const container = containerRef.current;
		container?.addEventListener("keydown", shortcut, true);
		return () => container?.removeEventListener("keydown", shortcut, true);
	}, [containerRef]);
	const loadImage = async (file: File, replaceIndex?: number) => {
		if (!importImage || !source || !structural) return;
		if (replaceIndex !== undefined && (locked.has(replaceIndex) || selectedIndices.length !== 1 || selectedIndices[0] !== replaceIndex || layers[replaceIndex]?.kind !== "image")) return;
		const token = ++request.current;
		const valid = () => request.current === token;
		try {
			const path = await importImage(frame.id, file, valid);
			if (!valid()) return;
			if (!path) throw new Error("No active design");
			if (replaceIndex !== undefined) {
				replace(replaceLayerImage(source, replaceIndex, path));
				return;
			}
			image.current = path;
			choose("image");
		} catch (error) {
			if (valid()) notify({ message: t("canvas.assets.uploadFailed"), error });
		}
	};
	const draw = (kind: DrawTool, box: LayerBox) => {
		const extra = kind === "image" ? { asset: image.current ?? "" } : kind === "text" ? { text: t("layer.text") } : {};
		const next = source && insertLayer(source, { kind, ...box, ...extra });
		if (source) append(next);
		choose("select");
		if (next && kind === "text") return layers.length;
	};
	return { tool, choose, draw, loadImage, execute, reorder, canPaste: clipboard.has(session), canPasteStyle: styles.has(session) };
}
