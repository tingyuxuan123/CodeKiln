import { useTranslation } from "@vetta-org/plugin-sdk";
import { ArrowDown, ArrowUp, MoveHorizontal, MoveVertical, Scan, Trash2 } from "lucide-react";
import { elementRules, updateElementRule, validElementRule, type ElementLayer, type ElementRule } from "@design-engine/src/element-styles";
import { elementRevision } from "@design-engine/src/source-revision";
import { notify } from "../plugin-context";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { jsxElementCapabilities, patchJsxElement } from "../vetd/jsx-element-patch";
import type { EditableLayer, IndexedPatch, LayerPatch } from "../vetd/layer-source";
import type { LayerEditorProps } from "./LayerEditor";
import { ColorField, type LayerActions, NumberField, ToolButton } from "./LayerFields";
import { StrokeFields, Typography } from "./LayerProperties";
import { ShadowFields } from "./LayerPaintFields";
import { nudgeLayers } from "./layer-commands";
import { layerVisible } from "./layer-gestures";
import type { ElementTree } from "./LayerList";
import { colorAlpha } from "./layer-values";
import { NoteComposer } from "./NoteSurface";

type Structure = "earlier" | "later" | "delete";
type Capabilities = ReturnType<typeof jsxElementCapabilities>;
type DirectEdit = { before: string; after: string; rule: ElementRule };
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
export function useElementLayers(props: LayerEditorProps, source: string | null, replace: (after: string | null, nudge?: IndexedPatch) => void, replayVersion: number, externalVersion: number) {
	const { frame: { id, width, height }, bridge, revision, paintTick } = props;
	const { t } = useTranslation();
	const [measured, setMeasured] = useState<ElementLayer[] | null>();
	const [key, setKey] = useState<string | null>(null);
	const [draft, setDraft] = useState<LayerPatch | null>(null);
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
		// vite:afterUpdate can precede React's debounced commit. Do not acknowledge a
		// direct edit or destroy its optimistic preview from the old DOM.
		if (items && local && items.some((it) => fromFrame(it) && it.revision && it.revision !== version)) return;
		const previous = measured?.find((it) => it.key === key);
		// Computed styles include the live preview. Keep its original field values for
		// Enter, Escape and relative edits, but let unrelated responsive geometry update.
		if (items && previous && hasDraft.current && draft?.style) {
			const fields = Object.keys(draft.style);
			items = items.map((it) => {
				if (it.key !== previous.key || it.revision !== previous.revision) return it;
				const style = { ...it.style };
				for (const field of fields) {
					if (previous.style[field] === undefined) delete style[field];
					else style[field] = previous.style[field];
				}
				return { ...it, style };
			});
		}
		setKey(nextKey(items, previous));
		setMeasured(items);
		setPending(undefined);
	});
	useEffect(() => {
		if (!enabled) {
			setMeasured(undefined);
			setKey(null);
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
	useEffect(() => { setKey(null); }, [externalVersion]);
	useEffect(() => {
		hasDraft.current = false;
		setDraft(null);
		setPending(undefined);
	}, [replayVersion, enabled, externalVersion]);
	useEffect(() => {
		if (enabled) return () => bridge.previewElementStyle?.(id, null);
	}, [bridge, id, enabled]);
	const layers = useMemo(() => {
		if (!measured || !rules) return [];
		return measured.map((item, index): EditableLayer => {
			const edit = local?.rule.key === item.key ? local.rule : overrides.get(item.key);
			const style = edit?.style;
			// The list name is abbreviated. Only a complete, plain text label is editable.
			const text = item.text === undefined ? undefined : edit?.text ?? item.text;
			return { index, line: 0, kind: item.kind, clip: item.clip, text, name: text?.trim().slice(0, 120) || item.name || item.tag, style: {
				...item.style, ...style,
				width: typeof style?.width === "number" ? style.width : item.style.width,
				height: typeof style?.height === "number" ? style.height : item.style.height,
				left: Number(item.style.left) + Number(style?.left ?? 0),
				top: Number(item.style.top) + Number(style?.top ?? 0),
			} };
		});
	}, [measured, rules, local, overrides]);
	const indices = useMemo(() => new Map(measured?.map((item, i) => [item.key, i])), [measured]);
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
	const index = indices.get(key ?? "") ?? -1;
	const selected = layers[index];
	const item = measured?.[index];
	const saved = key ? overrides.get(key) : undefined;
	const waiting = !!item && outdated(item);
	const base = local?.rule.key === key ? local.before : source;
	const caps = useMemo(() => {
		if (!base || !item?.revision || !rules || waiting || props.frame.file !== `frames/${id}.tsx`) return;
		const caps = jsxElementCapabilities(base, id, item);
		if (!caps.direct) return caps;
		if (protectsOverride(rules, item, false)) return;
		return { ...caps, text: caps.text && !protectsOverride(rules, item, true) };
	}, [id, base, item, rules, waiting, props.frame.file]);
	function cancel() {
		if (!hasDraft.current) return;
		hasDraft.current = false;
		setDraft(null);
		bridge.previewElementStyle(id, null);
		// A reply already in transit may still contain the cancelled preview. Supersede
		// it after the clear message, without losing the viewport change that caused it.
		remeasureInFlight.current?.();
	}
	function pick(next: number | null) {
		cancel();
		setKey(next === null ? null : measured?.[next]?.key ?? null);
	}
	// The surface works in frame pixels. A flex/grid item must keep its natural layout slot.
	function proposed(patch: LayerPatch, target = item): ElementRule | null {
		if (!target || outdated(target) || (patch.text !== undefined && target.text === undefined)) return null;
		const previous = local?.rule.key === target.key ? local.rule : overrides.get(target.key);
		const style = { ...patch.style };
		// 拖动求解器返回完整矩形。只有单独编辑宽高才可以固定流式尺寸。
		if (style.left !== undefined || style.top !== undefined) {
			delete style.width;
			delete style.height;
		}
		for (const axis of ["left", "top"]) {
			if (style[axis] === undefined) continue;
			style[axis] = Number((Number(style[axis]) - Number(target.style[axis])).toFixed(2));
		}
		const text = patch.text ?? previous?.text;
		const rule = { key: target.key, style: { ...previous?.style, ...style }, ...(text === undefined ? {} : { text }) };
		return validElementRule(rule) ? rule : null;
	}
	function commit(patch: LayerPatch, nudge?: IndexedPatch, target = item) {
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
		const migrated = previous && previous.key !== rule.key ? updateElementRule(source, previous.key, null) : source;
		const after = direct ?? (migrated && updateElementRule(migrated, rule.key, rule.style, rule.text));
		if (!after || after === source) cancel();
		else {
			hasDraft.current = false;
			setDraft(null);
			if (direct) setPending({ before, after, rule });
			bridge.previewElementStyle(id, rule);
		}
		replace(after, nudge);
	}
	function commitMany(patches: IndexedPatch[], kind?: "nudge") {
		if (patches.length !== 1 || patches[0].index !== index) return;
		commit(patches[0].patch, kind ? patches[0] : undefined);
	}
	function toggleVisibility(i: number) {
		const visible = layers[i].style.visibility === "hidden";
		commit({ style: { visibility: visible ? "visible" : "hidden" } }, undefined, measured?.[i]);
	}
	function structure(action: Structure) {
		if (!item || !source || !caps?.[action] || rules?.length) return;
		const after = patchJsxElement(source, id, item, action);
		if (!after) return;
		pick(null);
		setPending(undefined);
		bridge.previewElementStyle(id, null);
		replace(after);
	}
	function handleKey(event: KeyboardEvent) {
		if (!selected || !(event.target instanceof HTMLElement)) return false;
		if ((event.key === "Delete" || event.key === "Backspace") && !event.repeat && caps?.delete && !rules?.length) {
			structure("delete"); return true;
		}
		if (!event.target.closest("[data-layer-row]")) return false;
		if (event.key === "Escape") { pick(parentOf(index)); return true; }
		if (!layerVisible(selected.style)) return false;
		const patches = nudgeLayers([selected], event.key, event.shiftKey);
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
		item, caps, waiting, structure: rules?.length ? undefined : structure, editShared: props.onEditShared && editShared,
		layers, selected, pick, actions, draft, parentOf, hitStack, commitMany, tree, handleKey, toggleVisibility, reset: saved ? reset : undefined,
		loading: enabled && measured === undefined, failed: enabled && measured === null,
	};
}

const sides = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] as const;

function PaddingFields({ layer: { style }, actions }: { layer: EditableLayer; actions: LayerActions }) {
	const { t } = useTranslation();
	const value = style.paddingTop ?? 0;
	const mixed = sides.some((side) => (style[side] ?? 0) !== value);
	const [split, setSplit] = useState(mixed);
	return <section className="grid grid-cols-2 gap-2">
		<div className="col-span-2 flex items-center gap-2">
			<NumberField name="padding" value={mixed ? null : value} actions={actions} patch={(size) => ({ style: Object.fromEntries(sides.map((side) => [side, size])) })} />
			<ToolButton name="splitPadding" active={split} onClick={() => setSplit(!split)}><Scan size={15} /></ToolButton>
		</div>
		{split && sides.map((side) => <NumberField key={side} name={side} short={t(`layer.${side}`)} value={style[side] ?? 0} actions={actions} patch={(size) => ({ style: { [side]: size } })} />)}
	</section>;
}

export function ElementProperties({ layer, actions, reset, item, caps, waiting, structure, editShared }: {
	layer: EditableLayer; actions: LayerActions; reset?: () => void; item: ElementLayer; caps?: Capabilities; waiting: boolean;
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
			<NumberField name="opacity" value={Number((Number(style.opacity ?? 1) * 100).toFixed(2))} unit="%" actions={actions} patch={(value) => ({ style: { opacity: value / 100 } })} />
			<NumberField name="borderRadius" value={style.borderRadius ?? 0} actions={actions} patch={(borderRadius) => ({ style: { borderRadius } })} />
		</div>
		<PaddingFields layer={layer} actions={actions} />
		{layer.kind !== "image" && <Typography layers={[layer]} actions={actions} flow />}
		{item.tag === "svg" && <ColorField name="color" value={String(style.color ?? "")} actions={actions} patch={(color) => ({ style: { color } })} />}
		<section className="flex flex-col gap-2">
			<h4 className="font-medium">{t("layer.background")}</h4>
			<ColorField name="background" value={colorAlpha(background) ? background : ""} actions={actions} patch={(background) => ({ style: { background } })} />
		</section>
		<StrokeFields layer={layer} actions={actions} flow />
		<ShadowFields css={String(style.boxShadow ?? "none")} actions={actions} />
		{!caps?.direct && <p className="leading-relaxed text-muted-foreground">{t("layer.elementScope")}</p>}
		</>}
	</div>;
}
