import { useTranslation } from "@vetta-org/plugin-sdk";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { isValidLayerPatch, type EditableLayer, type LayerPatch } from "../vetd/layer-source";
import { pickerColor } from "./layer-gestures";

export interface LayerActions {
	preview(patch: LayerPatch | null): void;
	commit(patch: LayerPatch): void;
}

/** Only complete, valid values cross the preview bridge. Escape cancels even when it causes a blur. */
function useDraft(value: string, patch: (raw: string) => LayerPatch, actions: LayerActions, onFinish?: () => void) {
	const [draft, setDraft] = useState<string | null>(null);
	const settled = useRef(false);
	const shown = draft ?? value;
	const invalid = draft !== null && !isValidLayerPatch(patch(shown));
	const finish = (commit: boolean) => {
		if (settled.current) return;
		settled.current = true;
		if (commit && !invalid && draft !== null && draft !== value) actions.commit(patch(draft));
		else actions.preview(null);
		setDraft(null);
		onFinish?.();
	};
	return {
		value: shown,
		"aria-invalid": invalid,
		onFocus: () => { settled.current = false; },
		onChange(event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) {
			settled.current = false;
			const next = event.currentTarget.value;
			setDraft(next);
			const proposed = patch(next);
			actions.preview(isValidLayerPatch(proposed) ? proposed : null);
		},
		onKeyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
			if (event.nativeEvent.isComposing || event.keyCode === 229) return;
			if (event.key !== "Escape" && (event.key !== "Enter" || event.shiftKey)) return;
			event.preventDefault();
			finish(event.key === "Enter");
			event.currentTarget.blur();
		},
		onBlur: () => finish(true),
	};
}

const control = "flex h-8 min-w-0 items-center gap-2 rounded-md border border-transparent bg-muted/65 px-2 focus-within:border-[var(--vetd-selected)] has-[input[aria-invalid=true]]:border-destructive";
const inputClass = "h-full min-w-0 flex-1 select-text bg-transparent text-xs text-foreground tabular-nums outline-none aria-invalid:text-destructive";

export function LayerText({ value, actions, inline, onFinish }: {
	value: string; actions: LayerActions; inline?: React.CSSProperties; onFinish?(): void;
}) {
	const { t } = useTranslation();
	const ref = useRef<HTMLTextAreaElement>(null);
	const field = useDraft(value, (text) => ({ text }), actions, onFinish);
	const isInline = Boolean(inline);
	useEffect(() => {
		if (!isInline) return;
		ref.current?.focus({ preventScroll: true });
		ref.current?.select();
	}, [isInline]);
	return (
		<textarea
			{...field} ref={ref} aria-label={t("layer.text")} maxLength={8192} rows={2}
			className={inline
				? "absolute z-10 select-text resize-none bg-popover text-foreground outline-2 outline-[var(--vetd-selected)]"
				: "w-full select-text resize-y rounded-md border border-transparent bg-muted/65 px-2 py-1.5 text-xs outline-none focus:border-[var(--vetd-selected)]"}
			style={inline}
			onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
		/>
	);
}

interface FieldProps {
	name: string;
	value: string | number;
	actions: LayerActions;
	patch(value: string): LayerPatch;
	short?: string;
	unit?: string;
	numeric?: boolean;
	color?: boolean;
}

function Field({ name, value, actions, patch, short, unit, numeric, color }: FieldProps) {
	const { t } = useTranslation();
	const field = useDraft(String(value), patch, actions);
	const picker = useRef<HTMLInputElement>(null);
	const [picked, setPicked] = useState<string | null>(null);
	const rgb = pickerColor(field.value);
	// React's color onChange also fires for each continuous input. Commit only on native change.
	useEffect(() => {
		const el = picker.current;
		if (!el) return;
		const onChange = () => {
			setPicked(null);
			if (el.value === rgb) actions.preview(null);
			else actions.commit(patch(el.value));
		};
		el.addEventListener("change", onChange);
		return () => el.removeEventListener("change", onChange);
	}, [patch, actions, rgb]);
	const label = t(`layer.${name}`);
	return (
		<div className={control} title={label}>
			<span className="shrink-0 text-[11px] text-muted-foreground">{short ?? label}</span>
			{color ? (
				<span className="relative size-4 shrink-0 overflow-hidden rounded-full border border-border" style={{ background: picked ?? rgb ?? "transparent" }}>
					<input ref={picker} type="color" aria-label={t("layer.pickColor", { name: label })} value={picked ?? rgb ?? "#000000"}
						onInput={(event) => {
							const next = event.currentTarget.value;
							setPicked(next === rgb ? null : next);
							actions.preview(next === rgb ? null : patch(next));
						}}
						className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
				</span>
			) : null}
			<input {...field} aria-label={label} className={inputClass} inputMode={numeric ? "decimal" : "text"} placeholder="—" />
			{unit ? <span className="text-[10px] text-muted-foreground">{unit}</span> : null}
		</div>
	);
}

function number(raw: string): number {
	return /^-?(?:\d+\.?\d*|\.\d+)$/.test(raw.trim()) ? Number(raw) : Number.NaN;
}

function StrokeFields({ layer, actions }: { layer: EditableLayer; actions: LayerActions }) {
	const { t } = useTranslation();
	const property = layer.style.outline ? "outline" : "border";
	const stroke = /^([\d.]+)px\s+(solid|dashed|dotted)\s+(.+)$/.exec(String(layer.style[property]));
	const width = stroke?.[1] ?? "0";
	const kind = stroke?.[2] ?? "solid";
	const color = stroke?.[3] ?? "#000000";
	const line = (w: number, k: string, c: string) => ({ style: { [property]: w === 0 ? "none" : `${w}px ${k} ${c}` } });
	return (
		<section className="grid grid-cols-2 gap-2">
			<h4 className="col-span-2 font-medium">{t("layer.stroke")}</h4>
			<Field name="strokeWidth" value={width} actions={actions} patch={(raw) => line(number(raw), kind, color)} unit="px" numeric />
			<select className={`${control} text-xs`} aria-label={t("layer.strokeStyle")} value={kind}
				onChange={(e) => actions.commit(line(Number(width) || 1, e.currentTarget.value, color))}>
				{["solid", "dashed", "dotted"].map((value) => <option key={value} value={value}>{t(`layer.${value}`)}</option>)}
			</select>
			<div className="col-span-2"><Field name="strokeColor" value={color} actions={actions} color
				patch={(raw) => line(Number(width) || 1, kind, raw.trim())} /></div>
		</section>
	);
}

export function LayerProperties({ layer, actions }: { layer: EditableLayer; actions: LayerActions }) {
	const { t } = useTranslation();
	const { style, kind, text } = layer;
	const numeric = (name: string, short?: string, fallback: string | number = "") => (
		<Field name={name} value={style[name] ?? fallback} numeric actions={actions} short={short}
			patch={(raw) => ({ style: { [name]: number(raw) } })} />
	);
	const string = (name: string, color = false) => (
		<Field name={name} value={style[name] ?? ""} actions={actions} color={color}
			patch={(raw) => ({ style: { [name]: raw.trim() } })} />
	);
	return (
		<div className="flex flex-col gap-5 p-3">
			<section className="grid grid-cols-2 gap-2">
				<h4 className="col-span-2 flex items-center justify-between font-medium">{t("layer.geometry")}<span className="text-[11px] font-normal text-muted-foreground">px</span></h4>
				{numeric("left", "X")}{numeric("top", "Y")}
				{numeric("width", "W")}{numeric("height", "H")}
				{kind !== "group" && numeric("borderRadius", undefined, 0)}
				<Field name="opacity" numeric value={Math.round(Number(style.opacity ?? 1) * 10000) / 100} actions={actions} unit="%"
					patch={(raw) => ({ style: { opacity: number(raw) / 100 } })} />
			</section>
			{typeof text === "string" ? (
				<section className="flex flex-col gap-2">
					<h4 className="font-medium">{t("layer.text")}</h4>
					<LayerText value={text} actions={actions} />
					{string("fontFamily")}
					<div className="grid grid-cols-2 gap-2">{numeric("fontSize")}{numeric("fontWeight", undefined, 400)}</div>
					{string("color", true)}
				</section>
			) : null}
			{kind === "shape" || kind === "text" ? (
				<section className="flex flex-col gap-2">
					<h4 className="font-medium">{t("layer.fill")}</h4>
					{string("background", true)}
				</section>
			) : null}
			{kind !== "group" ? <StrokeFields layer={layer} actions={actions} /> : null}
			{kind === "group" || kind === "image" ? <p className="text-xs leading-relaxed text-muted-foreground">{t(`layer.${kind}Hint`)}</p> : null}
		</div>
	);
}
