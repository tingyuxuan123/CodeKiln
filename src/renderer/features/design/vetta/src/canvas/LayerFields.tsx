import { useTranslation } from "@vetta-org/plugin-sdk";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { isValidLayerPatch, type LayerPatch } from "../vetd/layer-source";
import { validStyle } from "../vetd/layer-style";
import { pickerColor } from "./layer-gestures";
import { colorAlpha, fieldNumber, withAlpha, withPickerColor } from "./layer-values";

export interface LayerActions {
	preview(patch: LayerPatch | null): void;
	commit(patch: LayerPatch): void;
}

/** Only complete, valid values cross the preview bridge. Escape cancels even when it causes a blur. */
function useDraft(value: string, patch: (raw: string) => LayerPatch, actions: LayerActions, onFinish?: () => void, step?: number) {
	const [draft, setDraft] = useState<string | null>(null);
	const settled = useRef(false);
	const shown = draft ?? value;
	const invalid = draft !== null && !isValidLayerPatch(patch(shown));
	const preview = (next: string) => {
		settled.current = false;
		setDraft(next);
		const proposed = patch(next);
		actions.preview(isValidLayerPatch(proposed) ? proposed : null);
	};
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
			preview(event.currentTarget.value);
		},
		onKeyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
			if (event.nativeEvent.isComposing || event.keyCode === 229) return;
			if (step && !event.ctrlKey && !event.metaKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
				event.preventDefault();
				const base = Number(value) || 0;
				const current = fieldNumber(shown, base);
				const delta = step * (event.shiftKey ? 10 : event.altKey ? 0.1 : 1) * (event.key === "ArrowUp" ? 1 : -1);
				const next = String(Number(((Number.isFinite(current) ? current : base) + delta).toFixed(6)));
				if (isValidLayerPatch(patch(next))) preview(next);
				return;
			}
			if (event.key !== "Escape" && (event.key !== "Enter" || event.shiftKey)) return;
			event.preventDefault();
			finish(event.key === "Enter");
			event.currentTarget.blur();
		},
		onBlur: () => finish(true),
	};
}

export const control = "flex h-8 min-w-0 items-center gap-1.5 rounded-md border border-transparent bg-muted/65 px-2 focus-within:border-[var(--vetd-selected)] has-[input[aria-invalid=true]]:border-destructive";
const inputClass = "h-full min-w-0 flex-1 select-text bg-transparent text-xs text-foreground tabular-nums outline-none aria-invalid:text-destructive";

export function ToolButton({ name, active, onClick, children, disabled }: {
	name: string; active?: boolean; onClick(): void; children: ReactNode; disabled?: boolean;
}) {
	const { t } = useTranslation();
	const label = t(`layer.${name}`);
	return (
		<button type="button" title={label} aria-label={label} aria-pressed={active} onClick={onClick} disabled={disabled}
			className={`inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] focus-visible:outline-[var(--vetd-selected)] disabled:opacity-40 ${active ? "bg-selection text-selection-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground"}`}>
			{children}
		</button>
	);
}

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
	step?: number;
	color?: boolean;
}

export function Field({ name, value, actions, patch, short, unit, step, color }: FieldProps) {
	const { t } = useTranslation();
	const field = useDraft(String(value), patch, actions, undefined, step);
	const picker = useRef<HTMLInputElement>(null);
	const [picked, setPicked] = useState<string | null>(null);
	const rgb = color ? pickerColor(field.value) : null;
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
			{short !== "" && <span className="shrink-0 text-[11px] text-muted-foreground">{short ?? label}</span>}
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
			<input {...field} aria-label={label} className={inputClass} inputMode={step ? "decimal" : "text"} placeholder="—" />
			{unit ? <span className="text-[10px] text-muted-foreground">{unit}</span> : null}
		</div>
	);
}

export function NumberField({ value, patch, step = 1, ...props }: Omit<FieldProps, "patch" | "color"> & { patch(next: number): LayerPatch }) {
	return <Field {...props} value={value} step={step} patch={(raw) => patch(fieldNumber(raw, Number(value) || 0))} />;
}

export function ColorField({ name, value, actions, patch }: Pick<FieldProps, "name" | "actions" | "patch"> & { value: string }) {
	const rgb = pickerColor(value);
	return (
		<div className="grid min-w-0 grid-cols-[minmax(0,1fr)_58px] gap-1">
			<Field name={name} short="" color value={rgb ?? value} actions={actions} patch={(raw) => {
				const next = raw.trim();
				// Only an explicit alpha (#rgba, #rrggbbaa, rgba) replaces the separate percent field.
				const plain = /^(?:#(?:[\da-f]{3}|[\da-f]{6})$|rgb\()/i.test(next) && validStyle("color", next);
				const replacement = plain ? pickerColor(next) : null;
				return patch(replacement ? withPickerColor(value, replacement) : next);
			}} />
			<NumberField name="alpha" short="" value={Number((colorAlpha(value) * 100).toFixed(2))} actions={actions} unit="%"
				patch={(n) => patch(withAlpha(rgb ?? "#000000", n / 100))} />
		</div>
	);
}
