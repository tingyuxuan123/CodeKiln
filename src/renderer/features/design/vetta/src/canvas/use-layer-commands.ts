import { useTranslation } from "@vetta-org/plugin-sdk";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { notify } from "../plugin-context";
import { deleteLayers, duplicateLayers, insertLayer, pasteLayers, reorderLayer, type EditableLayer, type IndexedPatch } from "../vetd/layer-source";
import { layerTransition, type LayerTransition } from "../vetd/layer-remap";
import type { LayerEditorProps } from "./LayerEditor";
import { commandForKey, reorderIndices, type DrawTool, type LayerCommand, type LayerTool } from "./layer-commands";
import type { LayerBox } from "./layer-gestures";

// No raw JSX on the system clipboard, and no asset references across documents.
const clipboard = new WeakMap<LayerEditorProps["session"], { source: string; indices: readonly number[] }>();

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
	commitMany(patches: readonly IndexedPatch[]): void;
	pick(index: number | null): void;
}

export function useLayerCommands({ props, source, layers, ordered, structural, selectedIndices, locked, setLocked, clearDraft, replace, commitMany, pick }: Commands) {
	const { t } = useTranslation();
	const { frame, session, view: { containerRef }, panActive, importImage } = props;
	const [tool, setTool] = useState<LayerTool>("select");
	const image = useRef<string | null>(null);
	const request = useRef(0);
	useLayoutEffect(() => {
		setTool("select");
		return () => { request.current++; };
	}, [source, session, frame.id]);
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
			if (data && structural) append(pasteLayers(source, data.source, data.indices), data.indices.length);
			return;
		}
		if (index === undefined) return;
		if (command === "lock") {
			clearDraft();
			const next = new Set(locked);
			for (const i of indices) if (locked.has(index)) next.delete(i); else next.add(i);
			setLocked(next);
			return;
		}
		if (indices.some((i) => locked.has(i))) return;
		const slot = ordered.findIndex((item) => item.index === index);
		const layer = ordered[slot];
		if (!layer) return;
		if (command === "visibility") {
			const visibility = layer.style.visibility === "hidden" ? "visible" : "hidden";
			commitMany(indices.map((index) => ({ index, patch: { style: { visibility } } })));
			return;
		}
		if (!structural) return;
		switch (command) {
			case "copy": clipboard.set(session, { source, indices }); break;
			case "duplicate": append(duplicateLayers(source, indices, offset), indices.length); break;
			case "delete": changeOrder(deleteLayers(source, indices), layers.map((item) => item.index).filter((i) => !indices.includes(i)), []); break;
			default: {
				const to = command === "back" ? 0 : command === "front" ? ordered.length - 1 : slot + (command === "raise" ? 1 : -1);
				if (ordered[to]) reorder(index, ordered[to].index);
			}
		}
	};
	const choose = (next: LayerTool) => {
		request.current++;
		setTool(next);
		if (next !== "select") pick(null);
	};
	const shortcut = useEffectEvent((event: KeyboardEvent) => {
		if (panActive || !(event.target instanceof HTMLElement) || event.target.closest("input,textarea,select,[contenteditable=true],[data-layer-menu]")) return;
		if (event.key === "Escape" && tool !== "select") { event.preventDefault(); event.stopPropagation(); choose("select"); return; }
		const command = commandForKey(event);
		if (!command) return;
		event.preventDefault(); event.stopPropagation();
		if (event.repeat && !["raise", "lower"].includes(command)) return;
		switch (command) {
			case "select": case "rect": case "line": case "text": case "ellipse": case "image":
				if (structural) choose(command);
				break;
			default: execute(command, selectedIndices);
		}
	});
	useEffect(() => {
		const container = containerRef.current;
		container?.addEventListener("keydown", shortcut, true);
		return () => container?.removeEventListener("keydown", shortcut, true);
	}, [containerRef]);
	const loadImage = async (file: File) => {
		if (!importImage || !source) return;
		const token = ++request.current;
		const valid = () => request.current === token;
		try {
			const path = await importImage(frame.id, file, valid);
			if (!valid()) return;
			if (!path) throw new Error("No active design");
			image.current = path;
			choose("image");
		} catch (error) {
			if (valid()) notify({ message: t("canvas.assets.uploadFailed"), error });
		}
	};
	const draw = (kind: DrawTool, box: LayerBox) => {
		if (source) append(insertLayer(source, { kind, ...box, ...(kind === "image" ? { asset: image.current ?? "" } : kind === "text" ? { text: t("layer.text") } : {}) }));
		choose("select");
	};
	return { tool, choose, draw, loadImage, execute, reorder };
}
