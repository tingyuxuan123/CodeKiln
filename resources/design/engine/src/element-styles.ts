import { validStyle } from "./layer-style";

/** Only frame-local offsets and paint. Never accept JS, paths, selectors or text replacements. */
export type ElementStyle = Record<string, string | number>;
export type ElementRule = { key: string; style: ElementStyle };
export type ElementLayer = ElementRule & { kind: "text" | "shape" | "image" | "group"; name: string };
export const ELEMENT_LIMIT = 1500;
const marker = "// @vetd-element-styles ";
const maxData = 256 * 1024;
const fields = new Set(["left", "top", "color", "background", "opacity", "borderRadius", "fontWeight", "fontSize", "letterSpacing"]);

function validKey(key: unknown): key is string {
	return typeof key === "string" && /^[1-9]\d{0,4}(?:\.[1-9]\d{0,4}){0,47}:[a-f0-9]{8}$/.test(key);
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function validValues(style: unknown, measured = false): style is ElementStyle {
	if (!record(style)) return false;
	return Object.entries(style).every(([field, value]) =>
		(fields.has(field) || (measured && (field === "width" || field === "height"))) &&
		validStyle(field === "background" ? "color" : field, value));
}

export function validElementRule(value: unknown): value is ElementRule {
	return record(value) && Object.keys(value).length === 2 && validKey(value.key) && validValues(value.style);
}

function unique(items: ElementRule[]) {
	return new Set(items.map(({ key }) => key)).size === items.length;
}

export function parseElementLayers(value: unknown): ElementLayer[] | null {
	if (!Array.isArray(value) || value.length > ELEMENT_LIMIT) return null;
	const layers: ElementLayer[] = [];
	for (const item of value) {
		if (!record(item)) return null;
		const { key, style, name, kind } = item;
		if (!validKey(key) || !validValues(style, true) || typeof name !== "string" || name.length > 120 ||
			(kind !== "text" && kind !== "image" && kind !== "shape" && kind !== "group") ||
			![style.left, style.top, style.width, style.height].every(Number.isFinite)) return null;
		layers.push({ key, style, name, kind });
	}
	return unique(layers) ? layers : null;
}

// A data-only footer leaves the original React tree and its source locations untouched.
// Vite and the editor read the same format. Never repair a malformed or duplicated footer by overwriting it.
export function elementRules(source: string): ElementRule[] | null {
	const at = source.indexOf(marker);
	if (at < 0) return [];
	if (at === 0 || source[at - 1] !== "\n" || source.length - at > maxData) return null;
	try {
		const line = source.slice(at + marker.length).trimEnd();
		if (/[\r\n\u2028\u2029]/.test(line)) return null;
		const data: unknown = JSON.parse(line);
		if (!Array.isArray(data) || data.length > ELEMENT_LIMIT || !data.every(validElementRule) || !unique(data)) return null;
		return data;
	} catch {
		return null;
	}
}

export function updateElementRule(source: string, key: string, patch: ElementStyle | null): string | null {
	const rules = elementRules(source);
	if (!rules || !validKey(key) || (patch !== null && !validValues(patch))) return null;
	const index = rules.findIndex((rule) => rule.key === key);
	if (patch === null) {
		if (index < 0) return source;
		rules.splice(index, 1);
	} else if (index < 0) {
		if (rules.length >= ELEMENT_LIMIT) return null;
		rules.push({ key, style: patch });
	} else {
		rules[index].style = { ...rules[index].style, ...patch };
	}
	const at = source.indexOf(marker);
	const eol = source.includes("\r\n") ? "\r\n" : "\n";
	const base = at < 0 ? source : source.slice(0, at - (source[at - 2] === "\r" ? 2 : 1));
	if (!rules.length) return base;
	const data = marker + JSON.stringify(rules) + eol;
	return data.length <= maxData ? base + eol + data : null;
}
