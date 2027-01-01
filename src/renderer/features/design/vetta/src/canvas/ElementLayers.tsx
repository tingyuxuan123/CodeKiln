import { useTranslation } from "@vetta-org/plugin-sdk";
import { ArrowDown, ArrowUp, MoveHorizontal, MoveVertical, Trash2 } from "lucide-react";
import { AutoLayoutSection, SizeModes } from "../../../studio/AutoLayoutSection";
import { elementRules, updateElementRule, updateElementRules, validElementRule, type ElementLayer, type ElementRule } from "@design-engine/src/element-styles";
import { elementRevision } from "@design-engine/src/source-revision";
import { notify } from "../plugin-context";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { isDrawnLayer, jsxElementCapabilities, patchJsxElement } from "../vetd/jsx-element-patch";
import { validStyle } from "../vetd/layer-style";
import { layerTree } from "../vetd/layer-structure";
import type { EditableLayer, IndexedPatch, LayerPatch } from "../vetd/layer-source";
import type { LayerEditorProps } from "./LayerEditor";
import { ColorField, type LayerActions, NumberField, ToolButton } from "./LayerFields";
import { StrokeFields, Typography } from "./LayerProperties";
import { FillFields, ShadowFields } from "./LayerPaintFields";
import { ImageFields, LayerEffects, type LayerBatchActions } from "./LayerEffects";
import { nudgeLayers } from "./layer-commands";
import { layerVisible } from "./layer-gestures";
import type { ElementTree } from "./LayerList";
import { colorAlpha } from "./layer-values";
import { NoteComposer } from "./NoteSurface";

type Structure = "earlier" | "later" | "delete";
type Capabilities = ReturnType<typeof jsxElementCapabilities>;
type DirectEdit = { before: string; after: string; rule: ElementRule };
type Slot = { source: string; tag: string };
const pathOf = (key: string) => key.split(":")[0];

// Instance keys include ancestor classes and, for containers such as sections and
// list rows, their complete original text. Never orphan another override just to
// clean up a Tailwind class or a literal. This also protects currently clipped rows.
function protectsOverride(rules: readonly ElementRule[], target: ElementLayer, text: boolean) {
	const path = pathOf(target.key);
	return rules.some(({ key }) => {
		const saved = pathOf(key);
		return saved === path || saved.startsWith(path + ".") || (text && path.split(".")[0] === saved.split(".")[0]);
	});
}

// Class and text edits change historical content keys. Rebind only the exact single
// source slot at the same DOM path, never just an array index in a repeated list.
function nextKey(items: ElementLayer[] | null, previous?: ElementLayer): string | null {
	if (!previous || !items) return null;
	if (items.some(({ key }) => key === previous.key)) return previous.key;
	if (!previous.source || previous.instances !== 1) return null;
	return items.find((it) => it.instances === 1 && it.tag === previous.tag && it.source === previous.source && pathOf(it.key) === pathOf(previous.key))?.key ?? null;
}

/** Measurements are read-only. Only a host gesture can produce a patch, always against the current frame file. */
export function useElementLayers(props: LayerEditorProps, source: string | null, replace: (after: string | null, nudge?: readonly IndexedPatch[], verify?: () => Promise<boolean>) => void, replayVersion: number, externalVersion: number) {
	const { frame: { id, width, height }, bridge, revision, paintTick } = props;
	const { t } = useTranslation();
	const [measured, setMeasured] = useState<ElementLayer[] | null>();
	const [keys, setKeys] = useState<readonly string[]>([]);
	const nextTarget = useRef<(Slot & { revision: string; others?: Slot[]; external?: boolean }) | null>(null);
	const [lockedKeys, setLockedKeys] = useState<ReadonlySet<string>>(() => new Set());
	const key = keys.at(-1) ?? null;
	const [draft, setDraft] = useState<LayerPatch | null>(null);
	const [drafts, setDrafts] = useState<ReadonlyMap<number, LayerPatch>>();
	const [pending, setPending] = useState<DirectEdit>();
	const hasDraft = useRef(false);
	const remeasureInFlight = useRef<(() => void) | null>(null);
	const rules = useMemo(() => source === null ? null : elementRules(source), [source]);
	const overrides = useMemo(() => {
		const saved = new Map(rules?.map((rule) => [rule.key, rule]));
		for (const item of measured ?? []) {
			if (!item.legacyKey || saved.has(item.key)) continue;
			const old = saved.get(item.legacyKey);
			if (old && old.text === undefined) saved.set(item.key, old);
		}
		return saved;
	}, [measured, rules]);
	const version = useMemo(() => source === null ? null : elementRevision(source), [source]);
	const local = pending?.after === source ? pending : undefined;
	const enabled = rules !== null;
	const fromFrame = (target: ElementLayer) => target.source?.startsWith(`frames/${id}.tsx:`) === true;
	const outdated = (target: ElementLayer) => fromFrame(target) && !!target.revision && target.revision !== version && target.key !== local?.rule.key;
	const receive = useEffectEvent((items: ElementLayer[] | null) => {
		// A resize can still read an old DOM after HMR acknowledged a new selection.
		// Check every Studio measurement, not only pending writes or the first rebind.
		if (items && (local || props.studio) && items.some((it) => fromFrame(it) && it.revision && it.revision !== version)) return;
		// Computed styles include the live preview. Keep its original field values for
		// Enter, Escape and relative edits, but let unrelated responsive geometry update.
		if (items && measured && hasDraft.current && (draft?.style || drafts)) {
			const before = new Map(measured.map((it, i) => [it.key, { it, style: drafts?.get(i)?.style ?? (it.key === key ? draft?.style : undefined) }]));
			items = items.map((it) => {
				const previous = before.get(it.key);
				if (!previous?.style || it.revision !== previous.it.revision) return it;
				const style = { ...it.style };
				for (const field of Object.keys(previous.style)) {
					if (previous.it.style[field] === undefined) delete style[field];
					else style[field] = previous.it.style[field];
				}
				return { ...it, style };
			});
		}
		const expected = nextTarget.current;
		if (expected && expected.revision === version) {
			if (items?.some((it) => fromFrame(it) && it.revision !== version)) return;
			const slots = [expected, ...expected.others ?? []];
			const bySource = new Map<string, ElementLayer | null>();
			for (const it of items ?? []) {
				if (!it.source || it.instances !== 1 || it.revision !== version || it.transformedParent) continue;
				bySource.set(it.source, bySource.has(it.source) ? null : it);
			}
			const matches = slots.flatMap((slot) => {
				const it = bySource.get(slot.source);
				return it?.tag === slot.tag ? [it.key] : [];
			});
			const found = matches.length === slots.length;
			if (found || (expected.external && items?.some(fromFrame))) nextTarget.current = null;
			setKeys(found ? matches : []);
		} else {
			// A second measurement can be batched with a pick, preview restore or Escape.
			// Reconcile the queued selection, not the keys from the last React commit.
			setKeys(current => {
				if (!current.length) return current;
				if (current.length > 1) {
					const live = new Set(items?.filter((it) => layerVisible(it.style)).map((it) => it.key));
					return current.filter((k) => live.has(k));
				}
				const next = nextKey(items, measured?.find((it) => it.key === current[0]));
				return next ? [next] : [];
			});
		}
		setMeasured(items);
		setPending(undefined);
	});
	useEffect(() => {
		if (!enabled) {
			setMeasured(undefined);
			setKeys([]);
			return;
		}
		// An already-open canvas can retain its pre-update BridgeHub across a renderer refresh.
		if (typeof bridge.readElementLayers !== "function") {
			setMeasured(null);
			return;
		}
		// A resize from the actual child viewport can arrive after the first host-side
		// measurement. Only its newest request may replace the visible set and selection.
		let generation = 0;
		const measure = () => {
			const token = ++generation;
			remeasureInFlight.current = measure;
			const finish = (items: ElementLayer[] | null) => {
				if (token !== generation) return;
				remeasureInFlight.current = null;
				receive(items);
			};
			void bridge.readElementLayers(id).then(finish, () => finish(null));
		};
		const stop = bridge.onLayerResize?.(id, measure);
		measure();
		return () => {
			generation++;
			remeasureInFlight.current = null;
			stop?.();
		};
	}, [id, bridge, enabled, revision, paintTick, width, height, externalVersion]);
	useEffect(() => {
		setKeys([]);
		setLockedKeys(new Set());
		if (!nextTarget.current?.external || nextTarget.current.revision !== version) nextTarget.current = null;
	}, [externalVersion]);
	useEffect(() => {
		hasDraft.current = false;
		setDraft(null);
		setDrafts(undefined);
		setPending(undefined);
	}, [replayVersion, enabled, externalVersion]);
	useEffect(() => {
		if (enabled) return () => bridge.previewElementStyle?.(id, null);
	}, [bridge, id, enabled]);
	const ast = useMemo(() => props.studio && source && measured && props.frame.file === `frames/${id}.tsx` ? layerTree(source, id, measured) : null,
		[!!props.studio, props.frame.file, source, measured, id]);
	const layers = useMemo(() => {
		if (!measured || !rules) return [];
		return measured.map((item, index): EditableLayer => {
			const edit = local?.rule.key === item.key ? local.rule : overrides.get(item.key);
			const style = edit?.style;
			// The list name is abbreviated. Only a complete, plain text label is editable.
			const text = item.text === undefined ? undefined : edit?.text ?? item.text;
			const path = ast?.paths?.[index];
			const node = path === undefined ? undefined : ast?.target(path);
			const handDrawn = !!node && isDrawnLayer(node);
			const label = item.name && item.name !== item.text?.trim().slice(0, 120) ? item.name : undefined;
			const name = node?.name?.trim() || label || text?.trim().slice(0, 120) || (handDrawn ? undefined : item.tag);
			const display: EditableLayer["style"] = {
				...item.style, ...style,
				width: typeof style?.width === "number" ? style.width : item.style.width,
				height: typeof style?.height === "number" ? style.height : item.style.height,
				left: Number(item.style.left) + Number(style?.left ?? 0),
				top: Number(item.style.top) + Number(style?.top ?? 0),
			};
			if (handDrawn) {
				const authored = node.style;
				if (authored.zIndex !== undefined) display.zIndex = authored.zIndex;
				if (style?.borderRadius === undefined && authored.borderRadius === "50%") display.borderRadius = "50%";
				if (style?.background === undefined) {
					const paint = authored.background ?? authored.backgroundColor;
					if (validStyle("background", paint)) display.background = paint;
					else if (paint === undefined && !colorAlpha(String(display.background))) delete display.background;
				}
			}
			return { index, line: 0, kind: item.kind, clip: item.clip, text, name, handDrawn, style: display };
		});
	}, [measured, rules, local, overrides, ast]);
	const indices = useMemo(() => new Map(measured?.map((item, i) => [item.key, i])), [measured]);
	const locked = useMemo(() => new Set(Array.from(lockedKeys).flatMap((k) => indices.get(k) ?? [])), [indices, lockedKeys]);
	const setLocked = (next: ReadonlySet<number>) => setLockedKeys(new Set(Array.from(next).flatMap((i) => measured?.[i]?.key ?? [])));
	const tree = useMemo(() => {
		const rows: ElementTree = [];
		for (const item of measured ?? []) {
			const parent = indices.get(item.parentKey ?? "");
			const ancestor = parent === undefined ? undefined : rows[parent];
			if (ancestor) ancestor.branch = true;
			rows.push({ key: item.key, simple: item.simple, branch: false, path: ancestor ? [...ancestor.path, parent!] : [] });
		}
		return rows;
	}, [indices, measured]);
	const parentOf = (i: number) => tree[i]?.path.at(-1) ?? null;
	const hitStack = useMemo(() => !bridge.hitElementLayers ? undefined : async (x: number, y: number) => {
		const hits = await bridge.hitElementLayers?.(id, x, y);
		return hits?.flatMap((k) => indices.get(k) ?? []) ?? null;
	}, [bridge, id, indices]);
	const selectedIndices = useMemo(() => keys.flatMap((k) => indices.get(k) ?? []), [keys, indices]);
	const selection = selectedIndices.map((i) => layers[i]).filter(Boolean);
	const multiple = selection.length > 1;
	const index = selectedIndices.at(-1) ?? -1;
	const selected = layers[index];
	const item = measured?.[index];
	const saved = key ? overrides.get(key) : undefined;
	const waiting = (multiple && !!local) || selectedIndices.some((i) => outdated(measured![i]));
	const unsupported = (target: ElementLayer) => target.transformedParent || (target.inline === false && !target.translate);
	const cannotArrange = multiple && selectedIndices.some((i) => unsupported(measured![i]));
	const base = local?.rule.key === key ? local.before : source;
	// Old instance rules require the same source-slot checks for inspector arrows,
	// keyboard Delete and the tree menu. A drawing also uses top-first paint order.
	const guarded = useMemo(() => {
		const path = ast?.paths?.[index];
		if (!ast || !path || multiple || waiting) return;
		const group = ast.siblings([path]);
		if (!group) return;
		const stacked = group.dom.every(isDrawnLayer);
		if (!rules?.length && !stacked) return;
		const position = group.visual.indexOf(group.members[0]);
		const up = position < group.visual.length - 1, down = position > 0;
		return { path, stacked, earlier: stacked ? up : down, later: stacked ? down : up };
	}, [ast, index, multiple, waiting, rules]);
	const caps = useMemo(() => {
		if (multiple || !base || !item?.revision || !rules || waiting || props.frame.file !== `frames/${id}.tsx`) return;
		const caps = jsxElementCapabilities(base, id, item);
		if (!caps.direct) return caps;
		if (protectsOverride(rules, item, false)) return;
		return { ...caps, text: caps.text && !protectsOverride(rules, item, true),
			...(guarded && { earlier: guarded.earlier, later: guarded.later, delete: true }) };
	}, [id, base, item, rules, multiple, waiting, props.frame.file, guarded]);
	function cancel() {
		if (!hasDraft.current) return;
		hasDraft.current = false;
		setDraft(null);
		setDrafts(undefined);
		bridge.previewElementStyle(id, null);
		// A reply already in transit may still contain the cancelled preview. Supersede
		// it after the clear message, without losing the viewport change that caused it.
		remeasureInFlight.current?.();
	}
	function pick(next: number | null) {
		nextTarget.current = null;
		cancel();
		const target = next === null ? undefined : measured?.[next];
		setKeys(target ? [target.key] : []);
	}
	function pickMany(next: readonly number[]) {
		nextTarget.current = null;
		cancel();
		// The most recently picked layer wins over its ancestors and descendants.
		// Otherwise a child would receive its parent's translation a second time.
		const chosen = new Set<number>(), ancestors = new Set<number>();
		for (let i = next.length - 1; i >= 0; i--) {
			const n = next[i], row = tree[n];
			if (!row || !layers[n] || !layerVisible(layers[n].style) || ancestors.has(n) || row.path.some((p) => chosen.has(p))) continue;
			chosen.add(n);
			for (const parent of row.path) ancestors.add(parent);
		}
		setKeys([...chosen].reverse().map((n) => tree[n].key));
	}
	// The surface works in frame pixels. A flex/grid item must keep its natural layout slot.
	function proposed(patch: LayerPatch, target = item): ElementRule | null {
		if (!target || lockedKeys.has(target.key) || outdated(target) || (patch.text !== undefined && target.text === undefined)) return null;
		if (patch.style?.transform !== undefined && !layers[indices.get(target.key) ?? -1]?.handDrawn) return null;
		const previous = local?.rule.key === target.key ? local.rule : overrides.get(target.key);
		const style = { ...patch.style };
		// The gesture solver returns the whole box, including the axes a move did not edit.
		// Studio handles may explicitly resize one axis. Preserve the other axis's Auto/Fill.
		if (style.left !== undefined || style.top !== undefined) {
			const rendered = props.studio && target === item && !multiple ? selected?.style : undefined;
			for (const axis of ['width','height'] as const) {
				if (!rendered || style[axis] === rendered[axis]) delete style[axis];
			}
			if (style.width !== undefined || style.height !== undefined) {
				if (style.left === rendered?.left) delete style.left;
				if (style.top === rendered?.top) delete style.top;
			}
		}
		for (const axis of ["left", "top"]) {
			if (style[axis] === undefined) continue;
			style[axis] = Number((Number(style[axis]) - Number(target.style[axis])).toFixed(2));
		}
		const text = patch.text ?? previous?.text;
		const rule = { key: target.key, style: { ...previous?.style, ...style }, ...(text === undefined ? {} : { text }) };
		return validElementRule(rule) ? rule : null;
	}
	function commit(patch: LayerPatch, nudge?: readonly IndexedPatch[], target = item) {
		const rule = proposed(patch, target);
		if (!source || !target || !rule) return cancel();
		// Until a matching measurement arrives, compose successive changes on the same
		// measured JSX, not on its already translated replacement. The disk comparison
		// still uses the latest optimistic source for each operation in the queue.
		const before = local?.rule.key === target.key ? local.before : source;
		const direct = target.revision && props.frame.file === `frames/${id}.tsx` && rules && !protectsOverride(rules, target, rule.text !== undefined)
			? patchJsxElement(before, id, target, { style: rule.style, ...(rule.text === undefined ? {} : { text: rule.text }) }) : null;
		if (direct === null && local) { cancel(); return replace(null); }
		const previous = overrides.get(target.key);
		const after = direct ?? updateElementRules(source, [rule], previous && previous.key !== rule.key ? [previous.key] : []);
		if (!after || after === source) cancel();
		else {
			hasDraft.current = false;
			setDraft(null);
			if (direct) setPending({ before, after, rule });
			bridge.previewElementStyle(id, rule);
		}
		replace(after, nudge);
	}
	// A distribution can move just one item, even if that item is not the primary
	// selection. Keep all changes in a single frame-local transaction, never rewrite
	// a shared JSX template or try to locate a second tag in already modified JSX.
	function batchChanges(patches: readonly IndexedPatch[], properties: boolean) {
		if (!multiple || waiting || !measured || selection.some((layer) => locked.has(layer.index) || !layerVisible(layer.style))) return null;
		const moving = !properties || patches.some(({ patch: { style } }) => style?.left !== undefined || style?.top !== undefined);
		if (moving && cannotArrange) return null;
		const remaining = new Set(selectedIndices);
		const changes: ElementRule[] = [], aliases: string[] = [];
		for (const { index: i, patch } of patches) {
			if (!remaining.delete(i) || !patch.style || patch.text !== undefined) return null;
			const target = measured[i];
			const style: NonNullable<LayerPatch["style"]> = properties ? { ...patch.style } : {};
			if (!properties) for (const axis of ["left", "top"] as const) {
				const next = patch.style[axis];
				if (next !== undefined && Math.abs(Number(next) - Number(layers[i].style[axis])) >= 0.005) style[axis] = next;
			}
			if (!Object.keys(style).length) continue;
			const rule = proposed({ style }, target);
			if (!rule) return null;
			const previous = overrides.get(target.key);
			if (previous && previous.key !== rule.key) aliases.push(previous.key);
			changes.push(rule);
		}
		return properties && remaining.size ? null : { changes, aliases, moving };
	}
	function previewMany(patches: IndexedPatch[] | null, properties = false) {
		const batch = patches && batchChanges(patches, properties);
		if (!patches || !batch?.changes.length) return cancel();
		hasDraft.current = true;
		setDrafts(new Map(patches.map(({ index, patch }) => [index, patch])));
		bridge.previewElementStyle(id, batch.changes);
	}
	function commitMany(patches: IndexedPatch[], kind?: "nudge", properties = false) {
		const nudge = kind ? patches : undefined;
		if (!multiple) {
			if (patches.length === 1 && patches[0].index === index) commit(patches[0].patch, nudge);
			return;
		}
		const batch = batchChanges(patches, properties);
		if (!source || waiting || !measured || (!properties && cannotArrange)) return cancel();
		if (!batch) { cancel(); return replace(null); }
		if (!batch.changes.length) return cancel();
		const paths = selectedIndices.flatMap((i) => ast?.paths?.[i] ?? []);
		const direct = paths.length === selectedIndices.length ? ast?.patchStyles(batch.changes) : null;
		const after = direct ?? updateElementRules(source, batch.changes, batch.aliases);
		if (!after || after === source) { cancel(); return replace(after); }
		if (direct) restoreTargets(after, paths);
		hasDraft.current = false;
		setDrafts(undefined);
		bridge.previewElementStyle(id, batch.changes);
		// Repeated content can change without a frame-source change. Check the entire
		// selection (even a distribution's stationary endpoints), not just changed rows.
		const verify = async () => {
			const items = await bridge.readElementLayers(id).catch(() => null);
			const live = new Map(items?.map((target) => [target.key, target]));
			return selectedIndices.every((i) => {
				const prior = measured[i], target = live.get(prior.key);
				return !!target && target.source === prior.source && target.tag === prior.tag && target.instances === prior.instances &&
					target.revision === prior.revision && !outdated(target) && (!batch.moving || !unsupported(target)) &&
					(layerVisible(target.style) || batch.changes.some((rule) => rule.key === prior.key && !layerVisible(rule.style)));
			});
		};
		replace(after, nudge, verify);
	}
	const propertyBatch: LayerBatchActions | undefined = multiple ? {
		preview: (patches) => previewMany(patches, true), commit: (patches) => commitMany(patches, undefined, true),
	} : undefined;
	function restoreTargets(after: string, paths: readonly string[]) {
		// Only read locations here. No element becomes writable until remeasurement.
		const tree = layerTree(after, id, []);
		if (!tree || !paths.length) return;
		const slots = paths.flatMap((path) => {
			const node = tree.nodes.get(path);
			return node ? [{ source: tree.location(node), tag: node.tag }] : [];
		});
		if (slots.length === paths.length) nextTarget.current = { ...slots[0], revision: elementRevision(after), others: slots.slice(1) };
	}
	function toggleVisibility(i: number) {
		const visible = layers[i].style.visibility === "hidden";
		if (multiple && !visible && selectedIndices.includes(i)) pickMany(selectedIndices.filter((index) => index !== i));
		commit({ style: { visibility: visible ? "visible" : "hidden" } }, undefined, measured?.[i]);
	}
	function structure(action: Structure) {
		if (!item || !source || !caps?.[action] || item.revision !== version || lockedKeys.has(item.key)) return;
		if (rules?.length && !guarded) return;
		const after = guarded && ast ? (action === "delete" ? ast.deleteLayers([guarded.path]) :
			ast.reorderLayers([guarded.path], (action === "earlier") === guarded.stacked ? "raise" : "lower")?.source)
			: patchJsxElement(source, id, item, action);
		if (!after) return replace(null);
		pick(null);
		setPending(undefined);
		bridge.previewElementStyle(id, null);
		replace(after);
	}
	function handleKey(event: KeyboardEvent) {
		if (!selected || selectedIndices.some((i) => locked.has(i)) || !(event.target instanceof HTMLElement)) return false;
		if ((event.key === "Delete" || event.key === "Backspace") && !event.repeat && caps?.delete && (!rules?.length || guarded)) {
			structure("delete"); return true;
		}
		if (!event.target.closest("[data-layer-row]")) return false;
		if (event.key === "Escape") { pick(multiple ? null : parentOf(index)); return true; }
		if (!layerVisible(selected.style)) return false;
		const patches = nudgeLayers(selection, event.key, event.shiftKey);
		if (!patches.length) return false;
		commitMany(patches, "nudge");
		return true;
	}
	const actions: LayerActions = {
		accepts: (patch) => proposed(patch) !== null,
		preview(patch) {
			const rule = patch && proposed(patch);
			if (!rule) return cancel();
			hasDraft.current = true;
			setDraft(patch);
			bridge.previewElementStyle(id, rule);
		},
		commit,
	};
	function reset() {
		if (!source || !saved) return;
		cancel();
		bridge.previewElementStyle(id, null);
		replace(updateElementRule(source, saved.key, null));
	}
	function editShared(instruction: string) {
		if (!props.onEditShared || !item?.source || !item.tag || !selected || waiting) return;
		const bounds = item.clip ?? selected.style;
		props.onEditShared({ kind: "element", frameId: id, fx: Number(bounds.left) + Number(bounds.width), fy: Number(bounds.top),
			element: { domPath: "#root" + pathOf(item.key).split(".").map((n) => ` > :nth-child(${n})`).join(""),
				tag: item.tag, text: selected.name ?? "", classes: "", source: item.source } }, instruction);
		notify({ variant: "success", message: t("layer.sharedNoteAdded"), durationMs: 4000 });
	}
	return {
		ast, measured, locked, setLocked, nextTarget, restoreTargets, propertyBatch, cancel,
		item, caps, waiting, cannotArrange, structure: rules?.length && !guarded ? undefined : structure, editShared: props.onEditShared && editShared,
		layers, selected, selectedIndices, selection, pick, pickMany, actions, draft, drafts, parentOf, hitStack, previewMany, commitMany, tree, handleKey, toggleVisibility, reset: saved ? reset : undefined,
		loading: enabled && measured === undefined, failed: enabled && measured === null,
	};
}

export function ElementProperties({ layer, actions, reset, item, caps, waiting, structure, editShared, onReplace }: {
	layer: EditableLayer; actions: LayerActions; reset?: () => void; item: ElementLayer; caps?: Capabilities; waiting: boolean;
	onReplace?(file: File): void;
	structure?(action: Structure): void; editShared?(instruction: string): void;
}) {
	const { t } = useTranslation();
	const [asking, setAsking] = useState(false);
	const repeated = (item.instances ?? 0) > 1;
	const component = !!item.source && /^(?:components\/|frames\/_layout\.tsx:)/.test(item.source);
	// A filtered map may render just one item. An AST-inaccessible template is still
	// eligible for a shared instruction, never for a host-side component rewrite.
	const template = !component && !repeated && caps?.direct === false;
	const shared = component || repeated || template;
	const { style } = layer;
	const background = String(style.background ?? "");
	if (waiting) return <p role="status" className="px-3 py-2 text-muted-foreground">{t("layer.waitRefresh")}</p>;
	return <div className="flex flex-col gap-3 p-3">
		<div className="flex items-center gap-2">
			<strong className="min-w-0 flex-1 truncate" title={layer.name}>{layer.name || t(`layer.${layer.kind}`)}</strong>
			{reset && <button type="button" aria-label={t("layer.resetElement")} className="shrink-0 rounded px-1.5 py-1 text-muted-foreground hover:bg-accent" onClick={reset}>{t("layer.resetElement")}</button>}
			{structure && caps?.delete && <div className="flex items-center gap-0.5">
				<ToolButton name="earlier" disabled={!caps.earlier} onClick={() => structure("earlier")}><ArrowUp size={14} /></ToolButton>
				<ToolButton name="later" disabled={!caps.later} onClick={() => structure("later")}><ArrowDown size={14} /></ToolButton>
				<ToolButton name="delete" onClick={() => structure("delete")}><Trash2 size={14} /></ToolButton>
			</div>}
		</div>
		{item.source && <section className="-mt-1 flex flex-col gap-1.5 text-[11px] text-muted-foreground">
			<span className="flex flex-wrap gap-x-1.5">
				{component && t("layer.sharedComponent")}
				{template && t("layer.template")}
				{repeated ? t("layer.repeated", { count: item.instances ?? 1 }) : !shared && t(!caps?.direct ? "layer.localOverride" : item.text !== undefined && !caps.text ? "layer.localText" : "layer.directSource")}
			</span>
			<code title={item.source} className="select-text truncate">{item.source}</code>
			{shared && item.tag && editShared && <>
				<div className="flex items-center gap-1 rounded-md bg-muted/60 p-0.5">
					{(["onlyHere", "editShared"] as const).map((name) => <button type="button" key={name} aria-label={t(`layer.${name}`)} aria-pressed={asking === (name === "editShared")}
						className="flex-1 rounded px-1 py-1 hover:text-foreground aria-pressed:bg-popover aria-pressed:text-foreground aria-pressed:shadow-sm"
						onClick={() => setAsking(name === "editShared")}>{t(`layer.${name}`)}</button>)}
				</div>
				{asking && <NoteComposer placeholder={t("layer.sharedPlaceholder")} submitLabel={t("layer.addSharedNote")} onCancel={() => setAsking(false)}
					onSubmit={(text) => { editShared(text); setAsking(false); }} />}
			</>}
		</section>}
		{!asking && <>
		<div className="grid grid-cols-2 gap-2">
			<NumberField name="left" short="X" value={style.left} actions={actions} patch={(left) => ({ style: { left } })} />
			<NumberField name="top" short="Y" value={style.top} actions={actions} patch={(top) => ({ style: { top } })} />
			{(["width", "height"] as const).map((axis) => <div key={axis} className="flex min-w-0 items-center gap-1">
				<NumberField name={axis} short={axis === "width" ? "W" : "H"} value={style[axis]} actions={actions} patch={(n) => ({ style: { [axis]: n } })} />
				<ToolButton name={axis === "width" ? "autoWidth" : "autoHeight"} onClick={() => actions.commit({ style: { [axis]: "auto" } })}>
					{axis === "width" ? <MoveHorizontal size={14} /> : <MoveVertical size={14} />}
				</ToolButton>
			</div>)}
			<SizeModes layer={layer} actions={actions} widthMode={item.widthMode} heightMode={item.heightMode} />
			<NumberField name="opacity" value={Number((Number(style.opacity ?? 1) * 100).toFixed(2))} unit="%" actions={actions} patch={(value) => ({ style: { opacity: value / 100 } })} />
			<NumberField name="borderRadius" value={style.borderRadius ?? 0} actions={actions} patch={(borderRadius) => ({ style: { borderRadius } })} />
		</div>
		{layer.kind !== "image" && <AutoLayoutSection layer={layer} actions={actions} flow />}
		{item.tag === "img" && <ImageFields layers={[layer]} actions={actions} onReplace={onReplace} />}
		{layer.kind !== "image" && <Typography layers={[layer]} actions={actions} flow />}
		{item.tag === "svg" && <ColorField name="color" value={String(style.color ?? "")} actions={actions} patch={(color) => ({ style: { color } })} />}
		{background && (colorAlpha(background) || background.includes("gradient(") || background.includes("var(") || background.includes("/*vetd-hidden:")) ? <FillFields css={background} actions={actions} /> : <section className="flex flex-col gap-2">
			<h4 className="font-medium">{t("layer.background")}</h4>
			<ColorField name="background" value="" actions={actions} patch={(background) => ({ style: { background } })} />
		</section>}
		<StrokeFields layer={layer} actions={actions} />
		<ShadowFields css={String(style.boxShadow ?? "none")} actions={actions} />
		<LayerEffects layers={[layer]} actions={actions} />
		{!caps?.direct && <p className="leading-relaxed text-muted-foreground">{t("layer.elementScope")}</p>}
		</>}
	</div>;
}
