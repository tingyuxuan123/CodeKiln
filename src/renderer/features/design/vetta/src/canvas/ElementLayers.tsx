import { useTranslation } from "@vetta-org/plugin-sdk";
import { elementRules, updateElementRule, validElementRule, type ElementLayer, type ElementStyle } from "@design-engine/src/element-styles";
import { useEffect, useMemo, useState } from "react";
import type { EditableLayer, LayerPatch } from "../vetd/layer-source";
import type { LayerEditorProps } from "./LayerEditor";
import { ColorField, type LayerActions, NumberField } from "./LayerFields";
import { colorAlpha } from "./layer-values";

/** Measurements are read-only. Only a host gesture can produce a patch, always against the current frame file. */
export function useElementLayers(props: LayerEditorProps, source: string | null, replace: (after: string | null) => void) {
	const { frame: { id }, bridge, revision, paintTick } = props;
	const [measured, setMeasured] = useState<ElementLayer[] | null>();
	const [key, setKey] = useState<string | null>(null);
	const [draft, setDraft] = useState<LayerPatch | null>(null);
	const rules = useMemo(() => source === null ? null : elementRules(source), [source]);
	const enabled = rules !== null;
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
		let stale = false;
		const receive = (items: ElementLayer[] | null) => {
			if (stale) return;
			setMeasured(items);
			setKey((old) => items?.some((layer) => layer.key === old) ? old : null);
		};
		void bridge.readElementLayers(id).then(receive, () => receive(null));
		return () => { stale = true; };
	}, [id, bridge, enabled, revision, paintTick]);
	useEffect(() => {
		if (enabled) return () => bridge.previewElementStyle?.(id, null);
	}, [bridge, id, enabled]);
	const layers = useMemo(() => {
		if (!measured || !rules) return [];
		const edits = new Map(rules.map((rule) => [rule.key, rule.style]));
		return measured.map((item, index): EditableLayer => {
			const style = edits.get(item.key);
			return { index, line: 0, kind: item.kind, name: item.name, style: {
				...item.style, ...style,
				left: Number(item.style.left) + Number(style?.left ?? 0),
				top: Number(item.style.top) + Number(style?.top ?? 0),
			} };
		});
	}, [measured, rules]);
	const index = measured?.findIndex((item) => item.key === key) ?? -1;
	const selected = layers[index];
	const item = measured?.[index];
	const saved = rules?.find((rule) => rule.key === key)?.style;
	function pick(next: number | null) {
		setDraft(null);
		bridge.previewElementStyle(id, null);
		setKey(next === null ? null : measured?.[next]?.key ?? null);
	}
	// The surface works in frame pixels. A flex/grid item must keep its natural layout slot.
	function offsets(patch: LayerPatch): ElementStyle | null {
		if (!item || !patch.style || patch.text !== undefined) return null;
		const { width, height, ...style } = patch.style;
		for (const axis of ["left", "top"]) {
			if (style[axis] === undefined) continue;
			style[axis] = Number((Number(style[axis]) - Number(item.style[axis])).toFixed(2));
		}
		return validElementRule({ key, style }) ? style : null;
	}
	const actions: LayerActions = {
		preview(patch) {
			const style = patch && offsets(patch);
			setDraft(style ? patch : null);
			bridge.previewElementStyle(id, key && style ? { key, style: { ...saved, ...style } } : null);
		},
		commit(patch) {
			const style = offsets(patch);
			setDraft(null);
			if (!source || !key || !style) return bridge.previewElementStyle(id, null);
			const after = updateElementRule(source, key, style);
			bridge.previewElementStyle(id, after && after !== source ? { key, style: { ...saved, ...style } } : null);
			replace(after);
		},
	};
	function reset() {
		if (!source || !key) return;
		actions.preview(null);
		replace(updateElementRule(source, key, null));
	}
	return {
		layers, selected, pick, actions, draft, reset: saved ? reset : undefined,
		loading: enabled && measured === undefined, failed: enabled && measured === null,
	};
}

export function ElementProperties({ layer, actions, reset }: { layer: EditableLayer; actions: LayerActions; reset?: () => void }) {
	const { t } = useTranslation();
	const { style } = layer;
	const background = String(style.background ?? "");
	return <div className="flex flex-col gap-3 p-3">
		<div className="flex items-center gap-2">
			<strong className="min-w-0 flex-1 truncate" title={layer.name}>{layer.name || t(`layer.${layer.kind}`)}</strong>
			<button type="button" disabled={!reset} aria-label={t("layer.resetElement")} className="shrink-0 rounded px-1.5 py-1 text-muted-foreground enabled:hover:bg-accent disabled:opacity-40" onClick={reset}>{t("layer.resetElement")}</button>
		</div>
		<div className="grid grid-cols-2 gap-2">
			<NumberField name="left" short="X" value={style.left} actions={actions} patch={(left) => ({ style: { left } })} />
			<NumberField name="top" short="Y" value={style.top} actions={actions} patch={(top) => ({ style: { top } })} />
			<NumberField name="opacity" value={Number((Number(style.opacity ?? 1) * 100).toFixed(2))} unit="%" actions={actions} patch={(value) => ({ style: { opacity: value / 100 } })} />
			<NumberField name="borderRadius" value={style.borderRadius ?? 0} actions={actions} patch={(borderRadius) => ({ style: { borderRadius } })} />
		</div>
		{layer.kind !== "image" && <section className="flex flex-col gap-2">
			<h4 className="font-medium">{t("layer.color")}</h4>
			<ColorField name="color" value={String(style.color ?? "#000000")} actions={actions} patch={(color) => ({ style: { color } })} />
			<div className="grid grid-cols-2 gap-2">
				<NumberField name="fontSize" value={style.fontSize ?? 16} actions={actions} patch={(fontSize) => ({ style: { fontSize } })} />
				<NumberField name="fontWeight" value={style.fontWeight ?? 400} step={100} actions={actions} patch={(fontWeight) => ({ style: { fontWeight } })} />
				<NumberField name="letterSpacing" value={style.letterSpacing ?? 0} step={0.1} actions={actions} patch={(letterSpacing) => ({ style: { letterSpacing } })} />
			</div>
		</section>}
		<section className="flex flex-col gap-2">
			<h4 className="font-medium">{t("layer.background")}</h4>
			<ColorField name="background" value={colorAlpha(background) ? background : ""} actions={actions} patch={(background) => ({ style: { background } })} />
		</section>
		<p className="leading-relaxed text-muted-foreground">{t("layer.elementScope")}</p>
	</div>;
}
