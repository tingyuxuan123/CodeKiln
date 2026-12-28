import type { EditableLayer } from "../vetd/layer-source";
import { parseFills, parseShadows, validStyle } from "../vetd/layer-style";
import { pickerColor } from "./layer-gestures";
import { colorAlpha, withPickerColor } from "./layer-values";

/** A missing or mixed source color has no RGB to preview or alpha to inherit. */
export function layerColor(value: string | null) {
	const css = value ?? "";
	return { rgb: pickerColor(css), alpha: colorAlpha(css), replace: (hex: string) => withPickerColor(css, hex) };
}

/** Count equivalent colors together, but keep the full alpha of the first swatch. */
export function framePalette(layers: readonly EditableLayer[]): string[] {
	const entries = new Map<string, { css: string; count: number }>();
	const add = (css: unknown) => {
		if (typeof css !== "string") return;
		const { rgb, alpha, replace } = layerColor(css);
		if (!rgb) return;
		const key = `${rgb}:${alpha}`;
		const entry = entries.get(key);
		if (entry) entry.count++;
		else entries.set(key, { css: replace(rgb), count: 1 });
	};
	for (const { style } of layers) {
		add(style.color);
		for (const key of ["border", "outline"]) {
			const stroke = style[key];
			if (typeof stroke === "string" && validStyle(key, stroke)) add(stroke.split(/ +(?:solid|dashed|dotted) +/)[1]);
		}
		if (typeof style.background === "string") {
			for (const fill of parseFills(style.background) ?? []) {
				if (fill.kind === "solid") add(fill.color);
				else for (const stop of fill.stops) add(stop.color);
			}
		}
		if (typeof style.boxShadow === "string") {
			for (const shadow of parseShadows(style.boxShadow) ?? []) add(shadow.color);
		}
	}
	return [...entries.values()].sort((a, b) => b.count - a.count).slice(0, 16).map(({ css }) => css);
}
