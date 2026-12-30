import { validStyle } from "./layer-style";

/** Frame-local styles and plain text only. Never accept code, file paths or CSS selectors. */
export type ElementStyle = Record<string, string | number>;
export type ElementRule = { key: string; style: ElementStyle; text?: string };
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

export function validElementText(value: unknown): value is string {
	return typeof value === "string" && value.length <= 8192;
}

export function validElementRule(value: unknown): value is ElementRule {
	return record(value) && validKey(value.key) && validValues(value.style) &&
		Object.keys(value).every((key) => key === "key" || key === "style" || (key === "text" && validElementText(value.text)));
}

function unique(items: ElementRule[]) {
	return new Set(items.map(({ key }) => key)).size === items.length;
}

export function parseElementLayers(value: unknown): ElementLayer[] | null {
	if (!Array.isArray(value) || value.length > ELEMENT_LIMIT) return null;
	const layers: ElementLayer[] = [];
	for (const item of value) {
		if (!record(item)) return null;
		const { key, style, name, kind, text } = item;
		if (!validKey(key) || !validValues(style, true) || typeof name !== "string" || name.length > 120 ||
			(kind !== "text" && kind !== "image" && kind !== "shape" && kind !== "group") ||
			![style.left, style.top, style.width, style.height].every(Number.isFinite)) return null;
		if (text !== undefined && (kind !== "text" || !validElementText(text))) return null;
		layers.push({ key, style, name, kind, ...(text === undefined ? {} : { text }) });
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

/** The JSON occupies a single TSX line comment and is also embedded in the export module. */
export function stringifyElementRules(rules: ElementRule[]): string {
	return JSON.stringify(rules).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

export function updateElementRule(source: string, key: string, patch: ElementStyle | null, text?: string): string | null {
	const rules = elementRules(source);
	if (!rules || !validKey(key) || (patch !== null && !validValues(patch))) return null;
	if (text !== undefined && (!validElementText(text) || patch === null)) return null;
	const index = rules.findIndex((rule) => rule.key === key);
	if (patch === null) {
		if (index < 0) return source;
		rules.splice(index, 1);
	} else if (index < 0) {
		if (rules.length >= ELEMENT_LIMIT) return null;
		rules.push({ key, style: patch, ...(text === undefined ? {} : { text }) });
	} else {
		rules[index].style = { ...rules[index].style, ...patch };
		if (text !== undefined) rules[index].text = text;
	}
	const at = source.indexOf(marker);
	const eol = source.includes("\r\n") ? "\r\n" : "\n";
	const base = at < 0 ? source : source.slice(0, at - (source[at - 2] === "\r" ? 2 : 1));
	if (!rules.length) return base;
	const data = marker + stringifyElementRules(rules) + eol;
	return data.length <= maxData ? base + eol + data : null;
}
