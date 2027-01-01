import { useTranslation } from "@vetta-org/plugin-sdk";
import { StudioColorRow, StudioNumberPill, studioPill, StudioSelect, type StudioSelectProps } from "../../../studio/controls";
import { useIsStudio } from "../../../studio/ThemeTokensContext";
import { anchoredTextRect, buildInlineTextStyle, resolveTextBoxMode, textCommitPatch } from "../../../studio/inline-text";
import type { TextDraftIntent } from "../../../studio/useStudioCreation";
import { useStudioStrings } from "../../../studio/useStudioStrings";
import { themeReference } from "@design-engine/src/layer-style";
import { Contrast } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { isValidLayerPatch, type EditableLayer, type LayerPatch } from "../vetd/layer-source";
import { validStyle } from "../vetd/layer-style";
import { layerColor } from "./layer-colors";
import { pickerColor, type LayerBox } from "./layer-gestures";
import { fieldNumber, withAlpha } from "./layer-values";
import { LayerColorSwatch, useThemeInk, type PaintModeControl } from "./LayerColorSwatch";
import { useLayerScrub } from "./use-layer-scrub";

export { LayerPaletteProvider } from "./LayerColorSwatch";

export interface LayerActions {
	accepts?(patch: LayerPatch): boolean;
	preview(patch: LayerPatch | null): void;
	commit(patch: LayerPatch): void;
}

// A mixed selection has no common starting point for relative arithmetic or arrow keys.
export function fieldBase(value: string | number | null) {
	return value === null ? NaN : Number(value) || 0;
}

type DraftEnd = "Enter" | "Escape" | "blur";

/** Only complete, valid values cross the preview bridge. Escape cancels even when it causes a blur. */
function useDraft(value: string | null, patch: (raw: string) => LayerPatch, actions: LayerActions, {
	onFinish, step, stepBase,
}: { onFinish?(reason: DraftEnd): void; step?: number; stepBase?: number }) {
	const [draft, setDraft] = useState<string | null>(null);
	const settled = useRef(false);
	const shown = draft ?? value ?? "";
	const accepts = actions.accepts ?? isValidLayerPatch;
	const invalid = draft !== null && !accepts(patch(shown));
	const preview = (next: string) => {
		settled.current = false;
		setDraft(next);
		const proposed = patch(next);
		actions.preview(accepts(proposed) ? proposed : null);
	};
	const finish = (reason: DraftEnd) => {
		if (settled.current) return;
		settled.current = true;
		if (reason !== "Escape" && !invalid && draft !== null && draft !== value) actions.commit(patch(draft));
		else actions.preview(null);
		setDraft(null);
		onFinish?.(reason);
	};
	return {
		value: shown,
		"aria-invalid": invalid,
		onFocus: () => { settled.current = false; },
		onChange(event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) {
			preview(event.currentTarget.value);
		},
		onKeyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
			if (event.nativeEvent.isComposing || event.keyCode === 229) return;
			if (step && !event.ctrlKey && !event.metaKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
				event.preventDefault();
				const base = stepBase ?? fieldBase(value);
				const current = fieldNumber(shown, base);
				if (!Number.isFinite(current) && !Number.isFinite(base)) return;
				const delta = step * (event.shiftKey ? 10 : event.altKey ? 0.1 : 1) * (event.key === "ArrowUp" ? 1 : -1);
				const next = String(Number(((Number.isFinite(current) ? current : base) + delta).toFixed(6)));
				if (accepts(patch(next))) preview(next);
				return;
			}
			if (event.key !== "Escape" && (event.key !== "Enter" || event.shiftKey)) return;
			event.preventDefault();
			finish(event.key);
			event.currentTarget.blur();
		},
		onBlur: () => finish("blur"),
	};
}

export const control = "flex h-8 min-w-0 items-center gap-1.5 rounded-md border border-transparent bg-muted/65 px-2 focus-within:border-[var(--vetd-selected)] has-[input[aria-invalid=true]]:border-destructive";
const inputClass = "h-full min-w-0 flex-1 select-text bg-transparent text-xs text-foreground tabular-nums outline-none aria-invalid:text-destructive";

/** Both modes share values and command handlers. Keep the legacy native control only in Code Dock. */
export function LayerChoice(props: StudioSelectProps) {
	const studio = useIsStudio();
	if (studio) return <StudioSelect {...props} />;
	return <select aria-label={props.label} title={props.label} className={`${control} text-xs ${props.className ?? ""}`} value={props.value} disabled={props.disabled}
		onChange={(event) => props.onChange(event.currentTarget.value)}>
		{props.placeholder && <option value="" disabled>{props.placeholder}</option>}
		{props.options.map(option => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
	</select>;
}

export function ToolButton({ name, active, onClick, children, disabled }: {
	name: string; active?: boolean | "mixed"; onClick(): void; children: ReactNode; disabled?: boolean;
}) {
	const { t } = useTranslation();
	const label = t(`layer.${name}`);
	return (
		<button type="button" title={active === "mixed" ? `${label} · ${t("layer.mixed")}` : label} aria-label={label} aria-pressed={active} onClick={onClick} disabled={disabled}
			className={`inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] focus-visible:outline-[var(--vetd-selected)] disabled:opacity-40 aria-[pressed=mixed]:border aria-[pressed=mixed]:border-dashed aria-[pressed=mixed]:border-border ${active === true ? "bg-selection text-selection-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground"}`}>
			{children}
		</button>
	);
}

interface StudioTextProps {
	layer: EditableLayer;
	box: LayerBox;
	transform?: string;
	flow: boolean;
	widthMode?: string;
	heightMode?: string;
	refreshInline?: RefObject<(() => void) | null>;
	actions: LayerActions;
	onFinish(reason: DraftEnd): void;
}

const hideInk: LayerPatch = { style: { color: "transparent" } };

/** Only the canvas uses this mirror. The inspector and Code Dock retain their native fields. */
export function StudioInlineText({ layer, box, transform, flow, widthMode, heightMode, refreshInline, actions, onFinish }: StudioTextProps) {
	const { t } = useTranslation();
	const input = useRef<HTMLTextAreaElement>(null);
	const mirror = useRef<HTMLSpanElement>(null);
	const [composition, setComposition] = useState<string | null>(null);
	const [measurement, setMeasurement] = useState<{ width: number; height: number; originalWidth?: number; originalHeight?: number }>({ width: 0, height: 0 });
	const { editorStyle, wrapperStyle } = buildInlineTextStyle(layer.style, true);
	const { resolved: ink } = useThemeInk(editorStyle.color ?? null);
	const horizontal = wrapperStyle.paddingLeft + wrapperStyle.paddingRight;
	const vertical = wrapperStyle.paddingTop + wrapperStyle.paddingBottom;
	// A measured drawing can expose detail handles without making Hug dimensions authored pixels.
	const measured = flow || !!layer.handDrawn;
	const mode = resolveTextBoxMode(layer.style, widthMode, heightMode, layer.text, measured, measurement.originalWidth);
	const auto = mode === "auto-width";
	const rect = anchoredTextRect(box, measurement.width + horizontal, measurement.height + vertical, mode, editorStyle.textAlign);
	// Some imported labels have a line taller than their box (e.g. 39px in 29px).
	// Preserve the original flex overflow offset, not the height of subsequent lines.
	const overflow = Math.max(0, Math.min(measurement.originalHeight ?? 0, rect.height) - box.height);
	if (wrapperStyle.justifyContent === "center") rect.top -= overflow / 2;
	if (wrapperStyle.justifyContent === "flex-end") rect.top -= overflow;
	const mask = actions.accepts?.(hideInk) ?? true;
	const field = useDraft(layer.text ?? "", (text) => ({ text }), {
		accepts: actions.accepts,
		preview(patch) {
			// Invalid drafts can still be displayed in the editor without revealing the original glyphs.
			actions.preview(mask ? { ...patch, ...hideInk } : patch);
		},
		commit({ text }) {
			if (text === undefined) return;
			// Clear the temporary paint before the editor installs its committed preview for HMR.
			actions.preview(null);
			const patch = textCommitPatch(text, box, measurement.width + horizontal, mode, layer, measured);
			actions.commit(actions.accepts && !actions.accepts(patch) ? { text } : patch);
		},
	}, { onFinish });
	const shown = composition ?? field.value;
	// A flow measurement can change as the iframe lays out the preview. Keep the
	// original single-line test stable while editing, even as the draft grows.
	useLayoutEffect(() => {
		const node = mirror.current;
		if (!node) return;
		const width = node.offsetWidth;
		const height = node.offsetHeight;
		if (measurement.originalWidth === undefined || measurement.width !== width || measurement.height !== height) {
			setMeasurement({ width, height, originalWidth: measurement.originalWidth ?? width + horizontal,
				originalHeight: measurement.originalHeight ?? height + vertical });
		}
		if (input.current) {
			input.current.scrollLeft = 0;
			input.current.scrollTop = 0;
		}
	});
	useLayoutEffect(() => {
		if (!refreshInline || !mask) return;
		refreshInline.current = () => {
			const patch = field["aria-invalid"] || field.value === layer.text ? hideInk : { ...hideInk, text: field.value };
			if (!actions.accepts || actions.accepts(patch)) actions.preview(patch);
		};
		return () => { refreshInline.current = null; };
	}, [refreshInline, mask, actions, field.value, field["aria-invalid"], layer.text]);
	useLayoutEffect(() => {
		if (mask) actions.preview(hideInk);
		input.current?.focus({ preventScroll: true });
		input.current?.select();
		// The surface recreates its action closures on every preview. This lifetime
		// is the keyed editor's, not an individual render's.
		return () => actions.preview(null);
	}, []);
	const typography: CSSProperties = {
		...editorStyle, color: ink ?? undefined, caretColor: ink ?? "var(--vetd-selected)",
		whiteSpace: auto ? "pre" : "pre-wrap", overflowWrap: auto ? "normal" : "anywhere",
	};
	// Chromium rounds outline widths to device pixels *before* the world transform.
	// A zero-blur spread preserves the fractional layout pixel at 300–400% zoom.
	return <div data-inline-text-frame="" className="absolute z-20 flex overflow-visible"
		style={{ ...rect, ...wrapperStyle, transform, boxShadow: "0 0 0 calc(1px * var(--vetd-lscale, 1)) var(--vetd-selected)" }}
		onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
		<span ref={mirror} aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0"
			style={{ ...typography, width: auto ? "max-content" : Math.max(1, box.width - horizontal) }}>
			{(shown || " ") + (shown.endsWith("\n") ? "\u200b" : "")}
		</span>
		<textarea {...field} ref={input} aria-label={t("layer.text")} maxLength={8192} rows={1} wrap={auto ? "off" : "soft"}
			className="m-0 block w-full min-w-0 shrink-0 resize-none border-0 p-0 outline-none select-text"
			style={{ ...typography, backgroundColor: mask ? "transparent" : "var(--popover)", overflow: "hidden", height: measurement.height || undefined }}
			onCompositionUpdate={(e) => setComposition(e.currentTarget.value)} onCompositionEnd={() => setComposition(null)}
			onChange={(e) => { if (composition !== null) setComposition(e.currentTarget.value); field.onChange(e); }}
			onKeyDown={(e) => { if (composition === null) field.onKeyDown(e); }} />
	</div>;
}

const DRAFT_FONT_SIZE = 16;
const DRAFT_LINE_HEIGHT = 22;
const DRAFT_COLOR = "#111827";

interface StudioDraftTextProps {
	draft: TextDraftIntent;
	onCommit(text: string, size: { width: number; height: number }, reason: DraftEnd): void;
	onCancel(reason: DraftEnd): void;
}

/** Newly clicked/dragged Studio text starts pre-selected with default copy and hugs text width; accidental blur commits instead of discarding. */
export function StudioDraftText({ draft, onCommit, onCancel }: StudioDraftTextProps) {
	const { t } = useTranslation();
	const { t: st } = useStudioStrings();
	const input = useRef<HTMLTextAreaElement>(null);
	const mirror = useRef<HTMLSpanElement>(null);
	const settled = useRef(false);
	const composing = useRef(false);
	const [value, setValue] = useState(() => st("Enter text"));
	const [composition, setComposition] = useState<string | null>(null);
	const [measurement, setMeasurement] = useState({ width: 0, height: DRAFT_LINE_HEIGHT });
	const auto = draft.sizing === "hug";
	const shown = composition ?? value;
	const width = auto
		? shown === "" ? 4 : Math.max(2, Math.ceil(measurement.width) + 2)
		: Math.max(16, draft.width ?? 16);
	const minHeight = auto ? DRAFT_LINE_HEIGHT : Math.max(DRAFT_LINE_HEIGHT, draft.height ?? DRAFT_LINE_HEIGHT);
	const height = Math.max(minHeight, Math.ceil(measurement.height));
	useLayoutEffect(() => {
		const node = mirror.current;
		if (!node) return;
		const nextWidth = node.offsetWidth;
		const nextHeight = node.offsetHeight;
		if (measurement.width !== nextWidth || measurement.height !== nextHeight) {
			setMeasurement({ width: nextWidth, height: nextHeight });
		}
		if (input.current) {
			input.current.scrollLeft = 0;
			input.current.scrollTop = 0;
		}
	});
	useLayoutEffect(() => {
		input.current?.focus({ preventScroll: true });
		input.current?.select();
	}, []);
	const finish = (reason: DraftEnd) => {
		if (settled.current) return;
		settled.current = true;
		const finalText = input.current?.value ?? value;
		if (finalText.trim() !== "") {
			onCommit(finalText, { width, height }, reason);
		} else {
			onCancel(reason);
		}
	};
	const typography: CSSProperties = {
		fontSize: DRAFT_FONT_SIZE,
		lineHeight: `${DRAFT_LINE_HEIGHT}px`,
		color: DRAFT_COLOR,
		caretColor: shown === "" ? "var(--vetd-selected)" : DRAFT_COLOR,
		whiteSpace: auto ? "pre" : "pre-wrap",
		overflowWrap: auto ? "normal" : "anywhere",
	};
	return (
		<div
			data-inline-text-frame="draft"
			data-text-sizing={draft.sizing}
			className="absolute z-20 flex overflow-visible"
			style={{
				left: draft.left,
				top: draft.top,
				width,
				height,
				boxSizing: "border-box",
				display: "flex",
				flexDirection: "column",
				justifyContent: "flex-start",
				boxShadow: "0 0 0 calc(1px * var(--vetd-lscale, 1)) var(--vetd-selected)",
			}}
			onPointerDown={(e) => e.stopPropagation()}
			onDoubleClick={(e) => e.stopPropagation()}
		>
			<span
				ref={mirror}
				aria-hidden="true"
				className="pointer-events-none invisible absolute top-0 left-0"
				style={{ ...typography, width: auto ? "max-content" : width }}
			>
				{shown === "" ? "\u200b" : shown + (shown.endsWith("\n") ? "\u200b" : "")}
			</span>
			<textarea
				ref={input}
				aria-label={t("layer.text")}
				maxLength={8192}
				rows={1}
				wrap={auto ? "off" : "soft"}
				value={value}
				className="m-0 block w-full min-w-0 shrink-0 resize-none border-0 bg-transparent p-0 outline-none select-text"
				style={{ ...typography, backgroundColor: "transparent", overflow: "hidden", height }}
				onCompositionStart={(e) => {
					composing.current = true;
					setComposition(e.currentTarget.value);
				}}
				onCompositionUpdate={(e) => {
					composing.current = true;
					setComposition(e.currentTarget.value);
				}}
				onCompositionEnd={(e) => {
					composing.current = false;
					setComposition(null);
					setValue(e.currentTarget.value);
				}}
				onChange={(e) => {
					if (composing.current) setComposition(e.currentTarget.value);
					setValue(e.currentTarget.value);
				}}
				onKeyDown={(e) => {
					if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
					if (e.key !== "Escape" && (e.key !== "Enter" || e.shiftKey)) return;
					e.preventDefault();
					e.stopPropagation();
					finish(e.key);
					e.currentTarget.blur();
				}}
				onBlur={() => finish("blur")}
			/>
		</div>
	);
}

export function LayerText({ value, actions, inline, onFinish }: {
	value: string | null; actions: LayerActions; inline?: React.CSSProperties; onFinish?(reason: DraftEnd): void;
}) {
	const { t } = useTranslation();
	const ref = useRef<HTMLTextAreaElement>(null);
	const field = useDraft(value, (text) => ({ text }), actions, { onFinish });
	const isInline = Boolean(inline);
	useEffect(() => {
		if (!isInline) return;
		ref.current?.focus({ preventScroll: true });
		ref.current?.select();
	}, [isInline]);
	return (
		<textarea
			{...field} ref={ref} aria-label={t("layer.text")} maxLength={8192} rows={2} placeholder={value === null ? t("layer.mixed") : undefined}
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
	label?: string;
	value: string | number | null;
	actions: LayerActions;
	patch(value: string): LayerPatch;
	short?: ReactNode;
	unit?: string;
	step?: number;
	stepBase?: number;
	color?: { value: string | null; patch(css: string): LayerPatch };
}

export function Field({ name, value, actions, patch, short, unit, step, stepBase, color, label: explicitLabel }: FieldProps) {
	const { t } = useTranslation();
	const studio = useIsStudio();
	const field = useDraft(value === null ? null : String(value), patch, actions, { step, stepBase });
	const base = value === null || field.value === "" || field.value !== String(value) ? NaN : stepBase ?? Number(value);
	const scrub = useLayerScrub(name, base, step, patch, actions);
	const label = explicitLabel ?? t(`layer.${name}`);
	const errorId = useId();
	const invalid = field["aria-invalid"];
	const hint = name === "opacity" || name === "alpha" ? "invalidOpacity" : color ? "invalidColor" :
		name === "fontWeight" ? "invalidWeight" : name === "borderRadius" ? "invalidRadius" :
		name === "left" || name === "top" ? "invalidPosition" :
		["width", "height", "fontSize", "lineHeight"].includes(name) ? "invalidSize" : name.startsWith("padding") ? "invalidPadding" : "invalid";
	return (
		<div className={`${studio ? studioPill : control} relative ${invalid ? "mb-6" : ""}`} title={label}>
			{short !== "" && <span {...scrub.bind} className="shrink-0 select-none text-[11px] text-muted-foreground">{short ?? label}</span>}
			{color && <LayerColorSwatch {...color} studio={studio} label={label} actions={actions} displayed={field.value} />}
			<input {...field} value={scrub.value ?? field.value} aria-label={label} aria-describedby={invalid ? errorId : undefined} className={inputClass} inputMode={step ? "decimal" : "text"} placeholder={value === null ? t("layer.mixed") : "—"} />
			{unit ? <span {...(short === "" ? scrub.bind : undefined)} className="select-none text-[10px] text-muted-foreground">{unit}</span> : null}
			{invalid && <p id={errorId} role="alert" className="absolute top-full inset-x-0 mt-1 text-[11px] leading-tight text-destructive">{t(`layer.${hint}`)}</p>}
		</div>
	);
}

export function NumberField({ value, patch, step = 1, ...props }: Omit<FieldProps, "patch" | "color"> & { patch(next: number): LayerPatch }) {
	const { t } = useTranslation();
	const studio = useIsStudio();
	if (studio && (value === null || value === "" || Number.isFinite(Number(value)))) {
		const { actions, name, short, label, unit } = props;
		return <StudioNumberPill value={value === null || value === "" ? null : Number(value)} step={step} label={label ?? t(`layer.${name}`)} prefix={short}
			unit={unit} placeholder={value === null ? t("layer.mixed") : undefined}
			accepts={next => (actions.accepts ?? isValidLayerPatch)(patch(next))}
			onPreview={next => actions.preview(next === null ? null : patch(next))} onChange={next => actions.commit(patch(next))} />;
	}
	return <Field {...props} value={value} step={step} patch={(raw) => patch(fieldNumber(raw, fieldBase(value)))} />;
}

export function ColorField({ name, value, actions, patch, children, ...paint }: Pick<FieldProps, "name" | "actions" | "patch"> & { value: string | null; children?: ReactNode; hidden?: boolean; paintMode?: PaintModeControl; onToggle?():void; onRemove?():void; removeLabel?:string; toggleLabel?:string }) {
	const { t } = useTranslation();
	const studio = useIsStudio();
	if (studio) return <>
		<StudioColorRow value={value} label={t(`layer.${name}`)} allowVariables {...paint}
			onChange={css => { const next = patch(css); if ((actions.accepts ?? isValidLayerPatch)(next)) actions.commit(next); }}
			onPreview={css => { const next = css === null ? null : patch(css); actions.preview(next && (actions.accepts ?? isValidLayerPatch)(next) ? next : null); }} />
		{children && <div className="flex items-center gap-1.5 [&>div]:flex-1">{children}</div>}
	</>;
	// A shared alpha-only edit would also replace every layer's RGB with the primary's.
	if (value === null) return <Field name={name} short="" color={{ value, patch }} value={null} actions={actions} patch={(raw) => patch(raw.trim())} />;
	if (themeReference(value)) return <div className="grid min-w-0 gap-1">
		<Field name={name} short="" color={{ value, patch }} value={value} actions={actions} patch={raw => patch(raw.trim())} />
		{children && <div className="flex items-center gap-1">{children}</div>}
	</div>;
	const { rgb, alpha: opacity, replace } = layerColor(value);
	const alpha = <NumberField name="alpha" short={children ? <Contrast size={13} /> : ""} value={Number((opacity * 100).toFixed(2))}
		actions={actions} unit="%" patch={(n) => patch(withAlpha(rgb ?? "#000000", n / 100))} />;
	return (
		<div className={children ? "grid min-w-0 grid-cols-1 gap-1" : "grid min-w-0 grid-cols-[minmax(0,1fr)_58px] gap-1"}>
			<Field name={name} short="" color={{ value, patch }} value={rgb ?? value} actions={actions} patch={(raw) => {
				const next = raw.trim();
				// Only an explicit alpha (#rgba, #rrggbbaa, rgba) replaces the separate percent field.
				const plain = /^(?:#(?:[\da-f]{3}|[\da-f]{6})$|rgb\()/i.test(next) && !next.includes("/") && validStyle("color", next);
				const replacement = plain ? pickerColor(next) : null;
				return patch(replacement ? replace(replacement) : next);
			}} />
			{children ? (
				<div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-1">
					{alpha}{children}
				</div>
			) : alpha}
		</div>
	);
}
