import { useTranslation } from "@vetta-org/plugin-sdk";
import { Pipette } from "lucide-react";
import { themeReference } from "@design-engine/src/layer-style";
import { StudioSegmented } from "../../../studio/controls";
import { useThemeTokens } from "../../../studio/ThemeTokensContext";
import { useStudioStrings } from "../../../studio/useStudioStrings";
import { createContext, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { hexToHsv, hsvToHex, type Hsv } from "../mockup/color";
import { PluginPortal } from "../plugin-portal";
import { type EditableLayer, isValidLayerPatch, type LayerPatch } from "../vetd/layer-source";
import { framePalette, layerColor } from "./layer-colors";
import { withAlpha } from "./layer-values";
import type { LayerActions } from "./LayerFields";

const FrameLayers = createContext<readonly EditableLayer[]>([]);
const settleEvent = "vetd:layer-picker-settle";

/** The hit test settles the draft synchronously, before React unmounts it on selection change.
 * Fast Refresh can leave the surface and the mounted picker using different module instances. */
export function settleLayerPicker(apply: boolean) {
	document.dispatchEvent(new CustomEvent(settleEvent, { detail: apply }));
}

export function LayerPaletteProvider({ layers, children }: { layers: readonly EditableLayer[]; children: ReactNode }) {
	return <FrameLayers.Provider value={layers}>{children}</FrameLayers.Provider>;
}

export type PaintModeControl = {
	value: "solid" | "linear" | "radial";
	onChange(kind: "solid" | "linear" | "radial"): void;
};

type Props = { value: string | null; label: string; actions: LayerActions; patch(css: string): LayerPatch; studio?: boolean; disabled?: boolean; allowVariables?: boolean; paintMode?: PaintModeControl };
type Dropper = new () => { open(options: { signal: AbortSignal }): Promise<{ sRGBHex: string }> };

const clamp = (n: number) => Math.max(0, Math.min(1, n));
const checker = { backgroundImage: "conic-gradient(var(--border) 25%, transparent 0 50%, var(--border) 0 75%, transparent 0)", backgroundSize: "8px 8px" };
const rail = "h-3 w-full cursor-pointer appearance-none rounded-full outline-offset-4 focus-visible:outline-[var(--vetd-selected)] [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white [&::-webkit-slider-thumb]:shadow-md";

function Shade({ hsv, set }: { hsv: Hsv; set(next: Hsv): void }) {
	const { t } = useTranslation();
	const pointer = useRef<number | null>(null);
	const update = (e: React.PointerEvent<HTMLDivElement>) => {
		const { left, top, width, height } = e.currentTarget.getBoundingClientRect();
		if (width && height) set({ ...hsv, s: clamp((e.clientX - left) / width), v: 1 - clamp((e.clientY - top) / height) });
	};
	return <div role="slider" tabIndex={0} aria-label={t("layer.picker.shade")} aria-valuenow={Math.round(hsv.s * 100)}
		aria-valuetext={`S ${Math.round(hsv.s * 100)}%, B ${Math.round(hsv.v * 100)}%`}
		className="relative h-32 shrink-0 cursor-crosshair touch-none overflow-hidden rounded-md border border-border focus-visible:outline-[var(--vetd-selected)]"
		style={{ backgroundColor: hsvToHex({ h: hsv.h, s: 1, v: 1 }), backgroundImage: "linear-gradient(to top, #000, transparent),linear-gradient(to right, #fff, transparent)" }}
		onPointerDown={(e) => {
			if (e.button !== 0 || pointer.current !== null) return;
			pointer.current = e.pointerId;
			e.currentTarget.setPointerCapture?.(e.pointerId);
			update(e);
		}}
		onPointerMove={(e) => { if (pointer.current === e.pointerId) update(e); }}
		onPointerUp={() => { pointer.current = null; }} onPointerCancel={() => { pointer.current = null; }} onLostPointerCapture={() => { pointer.current = null; }}
		onKeyDown={(e) => {
			const x = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
			const y = Number(e.key === "ArrowUp") - Number(e.key === "ArrowDown");
			if (!x && !y) return;
			e.preventDefault();
			const step = e.shiftKey ? 0.1 : 0.01;
			set({ ...hsv, s: clamp(hsv.s + x * step), v: clamp(hsv.v + y * step) });
		}}>
		<span className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md ring-1 ring-black/40"
			style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }} />
	</div>;
}

export function useThemeInk(value: string | null) {
	const { colors } = useThemeTokens();
	const ref = themeReference(value ?? "");
	const resolved = ref ? colors.find(token => token.name === ref.name)?.value ?? ref.fallback ?? null : value;
	return { colors, ref, resolved };
}

function Picker({ value, label, actions, patch, anchor, close, allowVariables = true, studio: isStudio, paintMode }: Props & { anchor: HTMLButtonElement; close(): void }) {
	const { t } = useTranslation();
	const { t: studio } = useStudioStrings();
	const { colors, ref, resolved } = useThemeInk(value);
	const layers = useContext(FrameLayers);
	const palette = useMemo(() => framePalette(layers), [layers]);
	const panel = useRef<HTMLDivElement>(null);
	const initial = useRef(value);
	const settled = useRef(false);
	const proposed = useRef<LayerPatch | null>(null);
	const sample = useRef<AbortController | null>(null);
	const EyeDropper = (window as Window & { EyeDropper?: Dropper }).EyeDropper;
	const original = layerColor(resolved);
	const [{ css, hsv }, setDraft] = useState(() => ({ css: original.rgb ? resolved : null, hsv: hexToHsv(original.rgb ?? "#000000") }));
	const rgb = hsvToHex(hsv);
	const { alpha, replace } = layerColor(css);
	const finish = (apply: boolean, focus = true) => {
		if (settled.current) return;
		settled.current = true;
		if (apply && proposed.current && anchor.isConnected && initial.current === value) actions.commit(proposed.current);
		else actions.preview(null);
		close();
		if (focus) anchor.focus({ preventScroll: true });
	};
	const bind = (next: string) => {
		const draft = patch(next);
		proposed.current = (actions.accepts ?? isValidLayerPatch)(draft) ? draft : null;
		finish(true);
	};
	const update = (next: string, coordinates?: Hsv) => {
		const color = layerColor(next);
		if (settled.current) return;
		if (!color.rgb) return finish(false, false);
		const changed = original.rgb !== color.rgb || original.alpha !== color.alpha;
		const draft = changed ? patch(next) : null;
		if (draft && !isValidLayerPatch(draft)) return finish(false, false);
		proposed.current = draft;
		setDraft({ css: next, hsv: coordinates ?? hexToHsv(color.rgb) });
		actions.preview(draft);
	};
	const shade = (next: Hsv) => update(replace(hsvToHex(next)), next);
	const dismiss = useEffectEvent((apply: boolean, focus = false) => finish(apply, focus));
	useLayoutEffect(() => {
		if (initial.current !== value) dismiss(false);
	}, [value]);
	const cleanup = useEffectEvent(() => {
		sample.current?.abort();
		if (!settled.current && proposed.current) actions.preview(null);
	});
	useLayoutEffect(() => {
		const el = panel.current!;
		const owner = anchor.ownerDocument;
		const settle = (event: Event) => {
			if (event.target === owner && event instanceof CustomEvent && typeof event.detail === "boolean") dismiss(event.detail);
		};
		owner.addEventListener(settleEvent, settle);
		const position = () => {
			const bounds = anchor.getBoundingClientRect();
			const side = anchor.closest("[data-layer-panel]")?.getBoundingClientRect() ?? bounds;
			const left = side.left >= el.offsetWidth + 16 ? side.left - el.offsetWidth - 8 : side.right + 8;
			el.style.left = `${Math.max(8, Math.min(left, innerWidth - el.offsetWidth - 8))}px`;
			el.style.top = `${Math.max(8, Math.min(bounds.top - 12, innerHeight - el.offsetHeight - 8))}px`;
		};
		position();
		el.focus({ preventScroll: true });
		const outside = (e: PointerEvent) => {
			const target = e.target;
			if (!(target instanceof Element) || el.contains(target) || anchor.contains(target)) return;
			// The list changes selection on click (the frame switcher on change), after this capture.
			if (target.closest("[data-layer-row],[data-layer-frame]")) return dismiss(false);
			// LayerSurface resolves right-click hits and distinguishes a blank click from a marquee.
			if ((e.button === 0 || e.button === 2) && target.closest("[data-layer-surface]") && !target.closest("input,textarea,select,[contenteditable=true]")) return;
			if (e.button === 0 && (target.matches("[data-layer-backdrop]") || target.closest("[data-vetd-frame]")) &&
				!target.closest("button,input,textarea,select,a,[contenteditable=true],[role=toolbar],[data-layer-panel],[data-layer-menu]")) return;
			dismiss(true);
		};
		const escape = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			dismiss(false, true);
		};
		window.addEventListener("keydown", escape, true);
		window.addEventListener("pointerdown", outside, true);
		window.addEventListener("resize", position);
		window.addEventListener("scroll", position, true);
		return () => {
			owner.removeEventListener(settleEvent, settle);
			window.removeEventListener("keydown", escape, true);
			window.removeEventListener("pointerdown", outside, true);
			window.removeEventListener("resize", position);
			window.removeEventListener("scroll", position, true);
			cleanup();
		};
	}, [anchor]);
	const eyedrop = async () => {
		if (!EyeDropper || sample.current) return;
		const controller = new AbortController();
		sample.current = controller;
		try {
			const { sRGBHex } = await new EyeDropper().open({ signal: controller.signal });
			if (!controller.signal.aborted && /^#[\da-f]{6}$/i.test(sRGBHex)) update(replace(sRGBHex));
		} catch { /* Canceled or unavailable: keep the manual picker and its current draft. */ }
		finally { sample.current = null; }
	};
	return <PluginPortal>
		<div ref={panel} data-layer-menu="" role="dialog" tabIndex={-1} aria-label={label}
			className="fixed z-[1010] flex max-h-[calc(100vh-16px)] w-[248px] max-w-[calc(100vw-16px)] flex-col gap-3 overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-3 text-xs text-popover-foreground shadow-xl outline-none"
			onPointerDown={(e) => e.stopPropagation()} onPointerMove={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}
			onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
			{isStudio && paintMode && (
				<StudioSegmented
					label={t("layer.fillType")}
					value={paintMode.value}
					options={(["solid", "linear", "radial"] as const).map((kind) => ({
						value: kind,
						label: t(`layer.fill.${kind}`),
					}))}
					onChange={(next) => {
						if (next === paintMode.value) return;
						settled.current = true;
						actions.preview(null);
						close();
						paintMode.onChange(next);
					}}
				/>
			)}
			<Shade hsv={hsv} set={shade} />
			<input type="range" className={`${rail} shrink-0`} min={0} max={360} step={1} value={hsv.h} aria-label={t("layer.picker.hue")}
				style={{ backgroundImage: "linear-gradient(to right,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)" }} onChange={(e) => {
					const next = { ...hsv, h: Number(e.currentTarget.value) };
					if (css === null) setDraft({ css, hsv: next });
					else shade(next);
				}} />
			<div className="flex shrink-0 rounded-full" style={checker}>
				<input type="range" className={`${rail} bg-transparent disabled:opacity-40`} disabled={css === null} min={0} max={100} step={0.01} value={alpha * 100} aria-label={t("layer.picker.alpha")}
					style={{ backgroundImage: `linear-gradient(to right,transparent,${rgb})` }} onChange={(e) => update(withAlpha(rgb, Number(e.currentTarget.value) / 100), hsv)} />
			</div>
			<div className="flex items-center gap-2 tabular-nums">
				<span className="size-6 overflow-hidden rounded-md border border-border" style={checker}><span className="block size-full" style={{ backgroundColor: css ?? "transparent" }} /></span>
				<span className="font-medium">{css ? rgb.toUpperCase() : t("layer.mixed")}</span><span className="mr-auto text-muted-foreground">{css && `${Number((alpha * 100).toFixed(2))}%`}</span>
				{typeof EyeDropper === "function" && <button type="button" className="inline-flex size-6 items-center justify-center rounded-md hover:bg-accent" aria-label={t("layer.picker.eyedropper")} title={t("layer.picker.eyedropper")} onClick={eyedrop}><Pipette size={15} /></button>}
			</div>
			{allowVariables && (colors.length > 0 || (ref && resolved)) && <div role="group" aria-label={studio("Document colors")}>
				<div className="mb-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
					{studio("Document colors")}
					{ref && resolved && <button type="button" className="hover:text-foreground" aria-label={studio("Unlink theme color")} onClick={() => bind(resolved)}>{studio("Unlink theme color")}</button>}
				</div>
				<div className="grid max-h-28 grid-cols-8 gap-1.5 overflow-y-auto p-0.5">
					{colors.map(({ name, value }) => <button type="button" key={name} title={`${name} · ${value}`} aria-label={name} aria-pressed={ref?.name === name} style={{ backgroundColor: value }} onClick={() => bind(`var(${name})`)}
						className="aspect-square rounded-md border border-border hover:ring-1 hover:ring-[var(--vetd-selected)] aria-pressed:ring-2 aria-pressed:ring-[var(--vetd-selected)]" />)}
				</div>
			</div>}
			{palette.length > 0 && <div role="group" aria-label={t("layer.picker.palette")}>
				<p className="mb-1.5 text-[11px] text-muted-foreground">{t("layer.picker.palette")}</p>
				<div className="grid grid-cols-8 gap-1.5">
					{palette.map((swatch) => <button type="button" key={swatch} title={swatch} aria-label={swatch} style={checker} onClick={() => update(swatch)}
						className="aspect-square overflow-hidden rounded-md border border-border hover:ring-1 hover:ring-[var(--vetd-selected)]">
						<span className="block size-full" style={{ backgroundColor: swatch }} />
					</button>)}
				</div>
			</div>}
			<div className="flex justify-end gap-2">
				<button type="button" className="h-7 rounded-md px-3 hover:bg-accent" aria-label={t("layer.picker.cancel")} onClick={() => finish(false)}>{t("layer.picker.cancel")}</button>
				<button type="button" className="h-7 rounded-md bg-primary px-3 font-medium text-primary-foreground" aria-label={t("layer.picker.apply")} onClick={() => finish(true)}>{t("layer.picker.apply")}</button>
			</div>
		</div>
	</PluginPortal>;
}

export function LayerColorSwatch({ displayed, ...props }: Props & { displayed: string }) {
	const { t } = useTranslation();
	const { label, value, patch, actions } = props;
	const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
	const native = useRef<HTMLInputElement>(null);
	const [picked, setPicked] = useState<string | null>(null);
	const { resolved, ref } = useThemeInk(displayed);
	const { rgb } = layerColor(resolved);
	const source = ref ? resolved : value;
	// The optional system picker emits many inputs, followed by one native change.
	useEffect(() => {
		const el = native.current;
		if (!el) return;
		const change = () => {
			setPicked(null);
			if (el.value === rgb) actions.preview(null);
			else actions.commit(patch(layerColor(source).replace(el.value)));
		};
		el.addEventListener("change", change);
		return () => el.removeEventListener("change", change);
	}, [actions, patch, rgb, source]);
	const title = t("layer.pickColor", { name: label });
	return <>
		<button type="button" disabled={props.disabled} aria-label={title} title={props.studio ? title : `${title} · ${t("layer.picker.system")}`} aria-haspopup="dialog" aria-expanded={!!anchor}
			className={`size-4 shrink-0 cursor-pointer ${props.studio ? "rounded-[4px]" : "rounded-full"} border border-border hover:ring-1 hover:ring-[var(--vetd-selected)]`} style={{ backgroundColor: picked ?? (props.studio || ref ? resolved : rgb) ?? "transparent" }}
			onClick={(e) => {
				settleLayerPicker(true);
				if (!anchor) setAnchor(e.currentTarget);
			}} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setAnchor(null); native.current?.click(); }} />
		{!props.studio && <input ref={native} type="color" hidden aria-label={t("layer.picker.system")} value={picked ?? rgb ?? "#000000"}
			onInput={(e) => {
				const next = e.currentTarget.value;
				setPicked(next === rgb ? null : next);
				actions.preview(next === rgb ? null : patch(layerColor(source).replace(next)));
			}} />}
		{anchor && !props.disabled && <Picker {...props} anchor={anchor} close={() => setAnchor(null)} />}
	</>;
}
