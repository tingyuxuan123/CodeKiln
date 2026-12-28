import { useTranslation } from "@vetta-org/plugin-sdk";
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Italic, Link2, Scan, Strikethrough, Underline, Unlink2 } from "lucide-react";
import { useState } from "react";
import type { EditableLayer } from "../vetd/layer-source";
import { ColorField, control, Field, type LayerActions, LayerText, NumberField, ToolButton } from "./LayerFields";
import { FillFields, ShadowFields } from "./LayerPaintFields";
import { cornerRadii, fieldNumber } from "./layer-values";

type Props = { layer: EditableLayer; actions: LayerActions };

function Corners({ layer: { style }, actions }: Props) {
	const radius = style.borderRadius ?? 0;
	const corners = cornerRadii(radius, Number(style.width), Number(style.height));
	const mixed = typeof radius === "string" && radius !== "50%" && !!corners;
	const [split, setSplit] = useState(mixed);
	return (
		<>
			<div className="flex items-center gap-1">
				<Field name="borderRadius" value={mixed ? "" : radius} actions={actions} step={1} stepBase={corners?.[0]} patch={(raw) => ({ style: {
					borderRadius: raw.trim() === "50%" || raw.includes("px ") ? raw.trim() : fieldNumber(raw, corners?.[0]),
				} })} />
				<ToolButton name="splitCorners" active={split} disabled={!corners} onClick={() => setSplit(!split)}><Scan size={15} /></ToolButton>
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

function Geometry({ layer, actions }: Props) {
	const { t } = useTranslation();
	const { style } = layer;
	const [linked, setLinked] = useState(false);
	const dimension = (axis: "width" | "height", short: string) => {
		const other = axis === "width" ? "height" : "width";
		return <NumberField name={axis} short={short} value={style[axis]} actions={actions} patch={(next) => ({ style: {
			[axis]: next,
			...(linked ? { [other]: Number((Number(style[other]) * next / Number(style[axis])).toFixed(6)) } : {}),
		} })} />;
	};
	return (
		<section className="grid grid-cols-2 gap-2">
			<h4 className="col-span-2 flex items-center justify-between font-medium">
				{t("layer.geometry")}
				<span className="flex items-center gap-2 text-[11px] font-normal text-muted-foreground">px
					<ToolButton name="linkSize" active={linked} onClick={() => setLinked(!linked)}>
						{linked ? <Link2 size={15} /> : <Unlink2 size={15} />}
					</ToolButton>
				</span>
			</h4>
			<NumberField name="left" short="X" value={style.left} actions={actions} patch={(left) => ({ style: { left } })} />
			<NumberField name="top" short="Y" value={style.top} actions={actions} patch={(top) => ({ style: { top } })} />
			{dimension("width", "W")}{dimension("height", "H")}
			<NumberField name="opacity" value={Number((Number(style.opacity ?? 1) * 100).toFixed(2))} unit="%" actions={actions}
				patch={(percent) => ({ style: { opacity: percent / 100 } })} />
			{layer.kind !== "group" && <Corners layer={layer} actions={actions} />}
		</section>
	);
}

const alignments = [
	["left", "alignLeft", AlignLeft], ["center", "alignCenter", AlignCenter],
	["right", "alignRight", AlignRight], ["justify", "alignJustify", AlignJustify],
] as const;

function Typography({ layer: { text, style }, actions }: Props) {
	const { t } = useTranslation();
	const line = style.lineHeight;
	// React numbers are multipliers, not pixel values. Show their effective size in the px field
	// without ever rewriting the unitless CSS merely because the user selected a layer.
	const linePx = typeof line === "number" ? Number((line * Number(style.fontSize ?? 16)).toFixed(4))
		: typeof line === "string" && line.endsWith("px") ? line.slice(0, -2) : line ?? "";
	return (
		<section className="flex flex-col gap-2">
			<h4 className="font-medium">{t("layer.text")}</h4>
			<LayerText value={text ?? ""} actions={actions} />
			<Field name="fontFamily" value={style.fontFamily ?? ""} actions={actions} patch={(raw) => ({ style: { fontFamily: raw.trim() } })} />
			<div className="grid grid-cols-2 gap-2">
				<NumberField name="fontSize" value={style.fontSize ?? ""} actions={actions} patch={(fontSize) => ({ style: { fontSize } })} />
				<NumberField name="fontWeight" value={style.fontWeight ?? 400} step={100} actions={actions} patch={(fontWeight) => ({ style: { fontWeight } })} />
				<Field name="lineHeight" value={linePx} step={1} unit="px" actions={actions} patch={(raw) => ({ style: {
					lineHeight: raw.trim() === "normal" ? "normal" : `${fieldNumber(raw.trim().replace(/px$/, ""), Number(linePx) || 0)}px`,
				} })} />
				<NumberField name="letterSpacing" value={style.letterSpacing ?? 0} step={0.1} actions={actions} unit="px" patch={(letterSpacing) => ({ style: { letterSpacing } })} />
			</div>
			<div className="flex items-center justify-between gap-1">
				{alignments.map(([align, name, Icon]) => (
					<ToolButton key={name} name={name} active={(style.textAlign ?? "left") === align}
						onClick={() => actions.commit({ style: { textAlign: align } })}><Icon size={15} /></ToolButton>
				))}
				<span className="h-4 w-px bg-border" />
				<ToolButton name="italic" active={style.fontStyle === "italic"} onClick={() => actions.commit({ style: { fontStyle: style.fontStyle === "italic" ? "normal" : "italic" } })}><Italic size={14} /></ToolButton>
				{([["underline", "underline", Underline], ["line-through", "strike", Strikethrough]] as const).map(([value, name, Icon]) => (
					<ToolButton key={value} name={name} active={style.textDecoration === value} onClick={() => actions.commit({ style: { textDecoration: style.textDecoration === value ? "none" : value } })}><Icon size={14} /></ToolButton>
				))}
			</div>
			<select className={`${control} w-full text-xs`} aria-label={t("layer.textCase")} value={style.textTransform ?? "none"}
				onChange={(event) => actions.commit({ style: { textTransform: event.currentTarget.value } })}>
				{["none", "uppercase", "lowercase", "capitalize"].map((mode) => <option key={mode} value={mode}>{t(`layer.case.${mode}`)}</option>)}
			</select>
			<ColorField name="color" value={String(style.color ?? "")} actions={actions} patch={(color) => ({ style: { color } })} />
		</section>
	);
}

function StrokeFields({ layer, actions }: Props) {
	const { t } = useTranslation();
	const property = layer.style.outline && layer.style.outline !== "none" ? "outline" : "border";
	const stroke = /^([\d.]+)px\s+(solid|dashed|dotted)\s+(.+)$/.exec(String(layer.style[property]));
	const width = Number(stroke?.[1] ?? 0);
	const kind = stroke?.[2] ?? "solid";
	const color = stroke?.[3] ?? "#000000";
	const line = (w: number, k: string, c: string, target: "border" | "outline" = property) => {
		const other = target === "border" ? "outline" : "border";
		const clearOther = target !== property || (layer.style[other] && layer.style[other] !== "none");
		// normalizeLayerPatch supplies border-box for both the preview and the saved border.
		return { style: { [target]: w === 0 ? "none" : `${w}px ${k} ${c}`, ...(clearOther ? { [other]: "none" } : {}) } };
	};
	return (
		<section className="grid grid-cols-2 gap-2">
			<h4 className="self-center font-medium">{t("layer.stroke")}</h4>
			<select className={`${control} text-xs`} aria-label={t("layer.strokePosition")} value={property === "border" ? "inside" : "outside"}
				onChange={(e) => actions.commit(line(width || 1, kind, color, e.currentTarget.value === "inside" ? "border" : "outline"))}>
				<option value="inside">{t("layer.strokeInside")}</option>
				<option value="outside">{t("layer.strokeOutside")}</option>
			</select>
			<NumberField name="strokeWidth" value={width} actions={actions} patch={(next) => line(next, kind, color)} unit="px" />
			<select className={`${control} text-xs`} aria-label={t("layer.strokeStyle")} value={kind}
				onChange={(e) => actions.commit(line(width || 1, e.currentTarget.value, color))}>
				{["solid", "dashed", "dotted"].map((value) => <option key={value} value={value}>{t(`layer.${value}`)}</option>)}
			</select>
			<div className="col-span-2"><ColorField name="strokeColor" value={color} actions={actions} patch={(next) => line(width || 1, kind, next)} /></div>
		</section>
	);
}

export function LayerProperties({ layer, actions }: Props) {
	const { t } = useTranslation();
	const { kind, style } = layer;
	return (
		<div className="flex flex-col gap-4 p-3">
			<Geometry layer={layer} actions={actions} />
			{layer.text !== undefined && <Typography layer={layer} actions={actions} />}
			{(kind === "shape" || kind === "text") && <FillFields css={String(style.background ?? "none")} actions={actions} />}
			{kind !== "group" && <StrokeFields layer={layer} actions={actions} />}
			{kind !== "group" && <ShadowFields css={String(style.boxShadow ?? "none")} actions={actions} />}
			{(kind === "group" || kind === "image") && <p className="text-xs leading-relaxed text-muted-foreground">{t(`layer.${kind}Hint`)}</p>}
		</div>
	);
}
