import { useTranslation } from "@vetta-org/plugin-sdk";
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Italic, Link2, Scan, Strikethrough, Underline, Unlink2 } from "lucide-react";
import { useState } from "react";
import type { EditableLayer, LayerStyle } from "../vetd/layer-source";
import { formatShadows, parseShadows, parseStroke, validStyle } from "../vetd/layer-style";
import type { LayerAlignment } from "./layer-align";
import { LayerAlignmentTools } from "./LayerAlignmentTools";
import { ImageFields, LayerEffects, LayerOrientation, type LayerBatchActions } from "./LayerEffects";
import { ColorField, control, Field, fieldBase, type LayerActions, LayerText, NumberField, ToolButton } from "./LayerFields";
import { FillFields, ShadowFields } from "./LayerPaintFields";
import { cornerRadii, fieldNumber } from "./layer-values";

type Props = { layer: EditableLayer; actions: LayerActions };
type SelectionProps = { layers: readonly EditableLayer[]; actions: LayerActions };

/** null is a display-only mixed value, distinct from an empty string or a CSS default. */
function common<T>(layers: readonly EditableLayer[], read: (layer: EditableLayer) => T): T | null {
	const value = read(layers[0]);
	return layers.every((item, index) => !index || read(item) === value) ? value : null;
}

function sharedStyle(layers: readonly EditableLayer[], name: string, fallback: string | number = "") {
	return common(layers, ({ style }) => style[name] ?? fallback);
}

function Corners({ layers, actions }: SelectionProps) {
	const radius = sharedStyle(layers, "borderRadius", 0);
	const edge = common(layers, ({ style }) => Math.min(Number(style.width), Number(style.height)));
	const corners = radius === null || (radius === "50%" && edge === null) ? null : cornerRadii(radius, Number(edge), Number(edge));
	const individual = typeof radius === "string" && radius !== "50%" && !!corners;
	const [split, setSplit] = useState(individual);
	const base = corners?.[0] ?? NaN;
	return (
		<>
			<div className="flex items-center gap-1">
				<Field name="borderRadius" value={individual ? null : radius} actions={actions} step={1} stepBase={base} patch={(raw) => ({ style: {
					borderRadius: raw.trim() === "50%" || raw.includes("px ") ? raw.trim() : fieldNumber(raw, base),
				} })} />
				<ToolButton name="splitCorners" active={split && !!corners} disabled={!corners} onClick={() => setSplit(!split)}><Scan size={15} /></ToolButton>
			</div>
			{split && corners && (
				<div className="col-span-2 grid grid-cols-2 gap-1.5">
					{(["topLeft", "topRight", "bottomLeft", "bottomRight"] as const).map((name, i) => {
						const index = [0, 1, 3, 2][i];
						return <NumberField key={name} name={name} value={corners[index]} actions={actions}
							patch={(next) => ({ style: { borderRadius: corners.map((v, j) => `${index === j ? next : v}px`).join(" ") } })} />;
					})}
				</div>
			)}
		</>
	);
}

function Geometry({ layers, actions, allowCorners, batch }: SelectionProps & { allowCorners: boolean; batch?: LayerBatchActions }) {
	const { t } = useTranslation();
	const size = { width: sharedStyle(layers, "width"), height: sharedStyle(layers, "height") };
	const opacity = sharedStyle(layers, "opacity", 1);
	const canLink = size.width !== null && size.height !== null;
	const [linkSize, setLinked] = useState(false);
	const linked = canLink && linkSize;
	const dimension = (axis: "width" | "height", short: string) => {
		const other = axis === "width" ? "height" : "width";
		return <NumberField name={axis} short={short} value={size[axis]} actions={actions} patch={(next) => ({ style: {
			[axis]: next,
			...(linked ? { [other]: Number((Number(size[other]) * next / Number(size[axis])).toFixed(6)) } : {}),
		} })} />;
	};
	return (
		<section className="grid grid-cols-2 gap-2">
			<h4 className="col-span-2 flex items-center justify-between font-medium">
				{t("layer.geometry")}
				<span className="flex items-center gap-2 text-[11px] font-normal text-muted-foreground">px
					<ToolButton name="linkSize" active={linked} disabled={!canLink} onClick={() => setLinked(!linked)}>
						{linked ? <Link2 size={15} /> : <Unlink2 size={15} />}
					</ToolButton>
				</span>
			</h4>
			<NumberField name="left" short="X" value={sharedStyle(layers, "left")} actions={actions} patch={(left) => ({ style: { left } })} />
			<NumberField name="top" short="Y" value={sharedStyle(layers, "top")} actions={actions} patch={(top) => ({ style: { top } })} />
			{dimension("width", "W")}{dimension("height", "H")}
			<LayerOrientation layers={layers} actions={actions} batch={batch} />
			<NumberField name="opacity" value={opacity === null ? null : Number((Number(opacity) * 100).toFixed(2))} unit="%" actions={actions}
				patch={(percent) => ({ style: { opacity: percent / 100 } })} />
			{allowCorners && <Corners layers={layers} actions={actions} />}
		</section>
	);
}

const alignments = [
	["left", "alignLeft", AlignLeft], ["center", "alignCenter", AlignCenter],
	["right", "alignRight", AlignRight], ["justify", "alignJustify", AlignJustify],
] as const;

function lineHeightPx({ style }: EditableLayer) {
	const line = style.lineHeight;
	// React numbers are multipliers, not pixel values. Show their effective size in the px field
	// without ever rewriting the unitless CSS merely because the user selected a layer.
	return typeof line === "number" ? String(Number((line * Number(style.fontSize ?? 16)).toFixed(4)))
		: typeof line === "string" && line.endsWith("px") ? line.slice(0, -2) : line ?? "";
}

export function Typography({ layers, actions, flow }: SelectionProps & { flow?: boolean }) {
	const { t } = useTranslation();
	const linePx = common(layers, lineHeightPx);
	const textCase = sharedStyle(layers, "textTransform", "none");
	const pressed = (key: string, value: string, fallback = ""): boolean | "mixed" =>
		common(layers, ({ style }) => (style[key] ?? fallback) === value) ?? "mixed";
	const italic = pressed("fontStyle", "italic");
	return (
		<section className="flex flex-col gap-2">
			<h4 className="font-medium">{t("layer.text")}</h4>
			{(!flow || layers[0].text !== undefined) && <LayerText value={common(layers, ({ text }) => text ?? "")} actions={actions} />}
			{!flow && <Field name="fontFamily" value={sharedStyle(layers, "fontFamily")} actions={actions} patch={(raw) => ({ style: { fontFamily: raw.trim() } })} />}
			<div className="grid grid-cols-2 gap-2">
				<NumberField name="fontSize" value={sharedStyle(layers, "fontSize")} actions={actions} patch={(fontSize) => ({ style: { fontSize } })} />
				<NumberField name="fontWeight" value={sharedStyle(layers, "fontWeight", 400)} step={100} actions={actions} patch={(fontWeight) => ({ style: { fontWeight } })} />
				<Field name="lineHeight" value={linePx} step={1} unit="px" actions={actions} patch={(raw) => ({ style: {
					lineHeight: raw.trim() === "normal" ? "normal" : `${fieldNumber(raw.trim().replace(/px$/, ""), fieldBase(linePx))}px`,
				} })} />
				<NumberField name="letterSpacing" value={sharedStyle(layers, "letterSpacing", 0)} step={0.1} actions={actions} unit="px" patch={(letterSpacing) => ({ style: { letterSpacing } })} />
			</div>
			<div className="flex items-center justify-between gap-1">
				{alignments.map(([align, name, Icon]) => (
					<ToolButton key={name} name={name} active={pressed("textAlign", align, "left")}
						onClick={() => actions.commit({ style: { textAlign: align } })}><Icon size={15} /></ToolButton>
				))}
				<span className="h-4 w-px bg-border" />
				<ToolButton name="italic" active={italic} onClick={() => actions.commit({ style: { fontStyle: italic === true ? "normal" : "italic" } })}><Italic size={14} /></ToolButton>
				{([["underline", "underline", Underline], ["line-through", "strike", Strikethrough]] as const).map(([value, name, Icon]) => {
					const active = pressed("textDecoration", value);
					return <ToolButton key={value} name={name} active={active} onClick={() => actions.commit({ style: { textDecoration: active === true ? "none" : value } })}><Icon size={14} /></ToolButton>;
				})}
			</div>
			{!flow && <select className={`${control} w-full text-xs`} aria-label={t("layer.textCase")} value={textCase ?? ""}
				onChange={(event) => actions.commit({ style: { textTransform: event.currentTarget.value } })}>
				{textCase === null && <option value="" disabled>{t("layer.mixed")}</option>}
				{["none", "uppercase", "lowercase", "capitalize"].map((mode) => <option key={mode} value={mode}>{t(`layer.case.${mode}`)}</option>)}
			</select>}
			<ColorField name="color" value={common(layers, ({ style }) => String(style.color ?? ""))} actions={actions} patch={(color) => ({ style: { color } })} />
		</section>
	);
}

function layerStroke(layer: EditableLayer) {
	const property = layer.style.outline && layer.style.outline !== "none" ? "outline" : "border";
	const stroke = parseStroke(layer.style[property]);
	const { width, kind, color } = stroke ?? { width: 0, kind: "solid", color: "#000000" };
	const line = (w: number, k: string, c: string, target: "border" | "outline" = property) => {
		const other = target === "border" ? "outline" : "border";
		const clearOther = target !== property || (layer.style[other] && layer.style[other] !== "none");
		// normalizeLayerPatch supplies border-box for both the preview and the saved border.
		return { style: { [target]: w === 0 ? "none" : `${w}px ${k} ${c}`, ...(clearOther ? { [other]: "none" } : {}) } };
	};
	return { property, width, kind, color, line };
}

export function StrokeFields({ layer, actions, flow }: Props & { flow?: boolean }) {
	const { t } = useTranslation();
	const { property, width, kind, color, line } = layerStroke(layer);
	return (
		<section className="grid grid-cols-2 gap-2">
			<h4 className={`self-center font-medium ${flow ? "col-span-2" : ""}`}>{t("layer.stroke")}</h4>
			{!flow && <select className={`${control} text-xs`} aria-label={t("layer.strokePosition")} value={property === "border" ? "inside" : "outside"}
				onChange={(e) => actions.commit(line(width || 1, kind, color, e.currentTarget.value === "inside" ? "border" : "outline"))}>
				<option value="inside">{t("layer.strokeInside")}</option>
				<option value="outside">{t("layer.strokeOutside")}</option>
			</select>}
			<NumberField name="strokeWidth" value={width} actions={actions} patch={(next) => line(next, kind, color)} unit="px" />
			<select className={`${control} text-xs`} aria-label={t("layer.strokeStyle")} value={kind}
				onChange={(e) => actions.commit(line(width || 1, e.currentTarget.value, color))}>
				{["solid", "dashed", "dotted"].map((value) => <option key={value} value={value}>{t(`layer.${value}`)}</option>)}
			</select>
			<div className="col-span-2"><ColorField name="strokeColor" value={color} actions={actions} patch={(next) => line(width || 1, kind, next)} /></div>
		</section>
	);
}

function strokeParts({ style }: EditableLayer) {
	const parts = (["border", "outline"] as const).flatMap((key) => {
		const stroke = parseStroke(style[key]);
		return stroke ? [{ key, ...stroke }] : [];
	});
	return parts.length ? parts : [{ key: "border", width: 0, kind: "solid", color: "#000000" }];
}

function MixedComponents({ name, layers, batch }: { name: "stroke" | "shadow"; layers: readonly EditableLayer[]; batch: LayerBatchActions }) {
	// A partial override keeps every member's own position, dash pattern and shadow geometry.
	// Field drafts are validated as usual; only the expanded per-layer patches reach the bridge.
	const patches = (change: LayerStyle) => layers.map((layer) => {
		if (name === "stroke") {
			const style: LayerStyle = {};
			const override = parseStroke(change.border);
			for (const stroke of strokeParts(layer)) {
				const width = override?.width ?? (stroke.width || 1);
				style[stroke.key] = width === 0 ? "none" : `${width}px ${stroke.kind} ${change.color ?? stroke.color}`;
			}
			return { index: layer.index, patch: { style } };
		}
		const stack = parseShadows(String(layer.style.boxShadow ?? "none"));
		const shadows = stack?.length ? stack : [{ inset: false, x: 0, y: 4, blur: 12, spread: 0 }];
		const boxShadow = formatShadows(shadows.map((item) => ({ ...item, color: String(change.color) })));
		return { index: layer.index, patch: { style: { boxShadow } } };
	});
	const actions: LayerActions = {
		preview: (patch) => batch.preview(patch?.style ? patches(patch.style) : null),
		commit: (patch) => { if (patch.style) batch.commit(patches(patch.style)); },
	};
	const keys = name === "shadow" ? ["boxShadow"] : ["border", "outline"];
	if (layers.some(({ style }) => keys.some((key) => !validStyle(key, style[key] ?? "none")))) return null;
	const color = common(layers, (layer) => {
		if (name === "stroke") {
			const strokes = strokeParts(layer);
			return strokes.every((s) => s.width && s.color === strokes[0].color) ? strokes[0].color : null;
		}
		const stack = parseShadows(String(layer.style.boxShadow ?? "none"));
		return stack?.length && stack.every((item) => item.color === stack[0].color) ? stack[0].color : null;
	});
	return <>
		<ColorField name={name === "stroke" ? "strokeColor" : "shadowColor"} actions={actions} value={color} patch={(color) => ({ style: { color } })} />
		{name === "stroke" && <NumberField name="strokeWidth" value={common(layers, (layer) => {
			const strokes = strokeParts(layer);
			return strokes.every((s) => s.width === strokes[0].width) ? strokes[0].width : null;
		})} actions={actions} unit="px"
			patch={(width) => ({ style: { border: `${width}px solid #000000` } })} />}
	</>;
}

function MixedPaint({ name, actions, layers, batch }: SelectionProps & { name: "fill" | "stroke" | "shadow"; batch?: LayerBatchActions }) {
	const { t } = useTranslation();
	const clear = name === "stroke" ? "layer.clearStroke" : "layer.clearShadow";
	return (
		<section className="flex flex-col gap-2">
			<h4 className="flex items-center gap-2 font-medium">{t(`layer.${name}`)}
				<span className="mr-auto font-normal text-muted-foreground">{t("layer.mixed")}</span>
				{name !== "fill" && <button type="button" aria-label={t(clear)} className="rounded px-1.5 py-1 text-muted-foreground hover:bg-accent hover:text-foreground"
					onClick={() => actions.commit(name === "stroke" ? { style: { border: "none", outline: "none" } } : { style: { boxShadow: "none" } })}>{t("layer.clear")}</button>}
			</h4>
			{name !== "fill" && batch && <MixedComponents name={name} layers={layers} batch={batch} />}
			<Field name={name} value={null} short="CSS" actions={actions} patch={(raw) => {
				const value = raw.trim();
				if (name === "stroke") return { style: { border: value, outline: "none" } };
				return { style: { [name === "fill" ? "background" : "boxShadow"]: value } };
			}} />
		</section>
	);
}

function SelectionFill({ layers, actions }: SelectionProps) {
	const { t } = useTranslation();
	const css = common(layers, ({ style }) => String(style.background ?? "none"));
	if (css !== null) return <FillFields css={css} actions={actions} />;
	// Rebuilding a stack from any one layer would silently replace the other layers' stops.
	if (!layers.every(({ style }) => style.background == null || style.background === "none" || validStyle("color", style.background))) {
		return <MixedPaint name="fill" layers={layers} actions={actions} />;
	}
	return (
		<section className="flex flex-col gap-2">
			<h4 className="font-medium">{t("layer.fill")}</h4>
			<ColorField name="background" value={null} actions={actions} patch={(background) => ({ style: { background } })} />
		</section>
	);
}

export function LayerProperties({ layer, layers: selection, actions, onAlign, onReplace, batch }: Props & {
	layers?: readonly EditableLayer[]; onAlign?(mode: LayerAlignment): void;
	batch?: LayerBatchActions; onReplace?(file: File): void;
}) {
	const { t } = useTranslation();
	const layers = selection?.length ? selection : [layer];
	const canPaint = layers.every(({ kind }) => kind !== "group");
	const canFill = layers.every(({ kind }) => kind === "shape" || kind === "text");
	const canEditText = layers.every(({ kind, text }) => kind === "text" && text !== undefined);
	const stroke = sharedStyle(layers, "border", "none") !== null && sharedStyle(layers, "outline", "none") !== null;
	const shadow = common(layers, ({ style }) => String(style.boxShadow ?? "none"));
	const kind = common(layers, (item) => item.kind);
	return (
		<div key={layers.map((item) => item.index).join(",")} className="flex flex-col gap-4 px-3 pb-3">
			<LayerAlignmentTools count={layers.length} onAlign={onAlign} />
			<Geometry layers={layers} actions={actions} allowCorners={canPaint} batch={batch} />
			{kind === "image" && <ImageFields layers={layers} actions={actions} onReplace={onReplace} />}
			{canEditText && <Typography layers={layers} actions={actions} />}
			{canFill && <SelectionFill layers={layers} actions={actions} />}
			{canPaint && (stroke ? <StrokeFields layer={layer} actions={actions} /> : <MixedPaint name="stroke" layers={layers} actions={actions} batch={batch} />)}
			{canPaint && (shadow === null ? <MixedPaint name="shadow" layers={layers} actions={actions} batch={batch} /> : <ShadowFields css={shadow} actions={actions} />)}
			{canPaint && <LayerEffects layers={layers} actions={actions} />}
			{kind === "group" && <p className="text-xs leading-relaxed text-muted-foreground">{t("layer.groupHint")}</p>}
		</div>
	);
}
