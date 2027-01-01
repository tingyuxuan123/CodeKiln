import { validStyle } from "./layer-style";

/** Frame-local styles and plain text only. Never accept code, file paths or CSS selectors. */
export type ElementStyle = Record<string, string | number>;
export type ElementRule = { key: string; style: ElementStyle; text?: string };
export type ElementLayer = ElementRule & {
	kind: "text" | "shape" | "image" | "group";
	name: string;
	parentKey?: string | null;
	simple?: boolean;
	source?: string;
	revision?: string;
	instances?: number;
	tag?: string;
	placeholder?: boolean;
	/** Authored sizing mode, separate from numeric hit-test geometry. */
	widthMode?: string;
	heightMode?: string;
	/** Read-only compatibility alias for a matched, pre-placeholder style. */
	legacyKey?: string;
	translate?: string;
	inline?: boolean;
	/** A frame-pixel delta would not be a one-to-one translation in this containing block. */
	transformedParent?: boolean;
	/** Border-box to padding-box offset for absolutely positioned children, not editable CSS. */
	borderInset?: { left: number; top: number };
	/** Visible frame-local box, including any active offset. Omitted when the whole box is visible. */
	clip?: { left: number; top: number; width: number; height: number };
};
export const ELEMENT_LIMIT = 1500;
const marker = "// @vetd-element-styles ";
const maxData = 256 * 1024;
const fields = new Set(["left", "top", "width", "height", "color", "background", "opacity", "borderRadius", "fontWeight", "fontSize", "letterSpacing",
	"border", "outline", "borderTop", "borderRight", "borderBottom", "borderLeft", "boxSizing", "boxShadow", "visibility",
	"textAlign", "lineHeight", "fontStyle", "textDecoration", "textTransform", "fontFamily", "whiteSpace", "overflowWrap",
	"display", "flexDirection", "flexWrap", "justifyContent", "alignItems", "alignSelf", "gap", "rowGap", "columnGap", "flexGrow", "flexShrink",
	"padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "minWidth", "minHeight", "maxWidth", "maxHeight",
	"filter", "backdropFilter", "objectFit", "objectPosition", "mixBlendMode", "overflow", "transform"]);

function validKey(key: unknown): key is string {
	return typeof key === "string" && /^[1-9]\d{0,4}(?:\.[1-9]\d{0,4}){0,47}:[a-f0-9]{8}$/.test(key);
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

export function validElementValue(field: string, value: unknown, measured = false): boolean {
	if (measured && (field === "width" || field === "height") && typeof value !== "number") return false;
	if (field === "lineHeight" && typeof value !== "string") return false;
	return fields.has(field) && validStyle(field, value);
}

function validValues(style: unknown, measured = false): style is ElementStyle {
	return record(style) && Object.entries(style).every(([field, value]) => validElementValue(field, value, measured));
}

export function validElementSource(source: unknown): source is string {
	return typeof source === "string" && source.length <= 256 && !source.includes("..") &&
		/^(?:frames|components(?:\/[\p{L}\p{N}_-][\p{L}\p{N}_.-]*)*)\/[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.tsx:[1-9]\d{0,7}:(?:0|[1-9]\d{0,7})$/u.test(source);
}

export function validElementRevision(revision: unknown): revision is string {
	return typeof revision === "string" && /^[a-f0-9]{8}$/.test(revision);
}

export function validElementTag(tag: unknown): tag is string {
	return typeof tag === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(tag);
}

// Accept a single px/% value per axis or our own canonical percentage + pixel sum.
// Folding previous sums prevents nested calc() after successive source edits.
function translateAxis(token: string, delta: number): string | null {
	const sum = /^calc\((-?(?:\d+|\d*\.\d+))% ([+-]) (\d+|\d*\.\d+)px\)$/.exec(token);
	const literal = /^(-?(?:\d+|\d*\.\d+))(px|%)$/.exec(token);
	if (!sum && !literal && token !== "0") return null;
	const percent = sum ? Number(sum[1]) : literal?.[2] === "%" ? Number(literal[1]) : 0;
	const px = sum ? Number(sum[3]) * (sum[2] === "-" ? -1 : 1) : literal?.[2] === "px" ? Number(literal[1]) : 0;
	const total = Number((px + delta).toFixed(6));
	if (![percent, px, total].every((n) => validStyle("left", n))) return null;
	if (!percent) return `${total}px`;
	return total ? `calc(${percent}% ${total < 0 ? "-" : "+"} ${Math.abs(total)}px)` : `${percent}%`;
}

export function composeTranslate(base: string, dx: number, dy: number): string | null {
	if (typeof base !== "string" || base.length > 128 || !validStyle("left", dx) || !validStyle("top", dy)) return null;
	const axes = base === "none" ? ["0"] : base.split(/ +(?![^()]*\))/);
	// Tailwind can emit an explicit zero Z. Only that identity transform is safe to drop.
	if (axes.length === 3 && (axes[2] === "0" || axes[2] === "0px")) axes.pop();
	if (axes.length > 2) return null;
	const x = translateAxis(axes[0], dx), y = translateAxis(axes[1] ?? "0", dy);
	return x && y ? `${x} ${y}` : null;
}

export function validElementText(value: unknown): value is string {
	return typeof value === "string" && value.length <= 8192;
}

export function validElementRule(value: unknown): value is ElementRule {
	return record(value) && validKey(value.key) && validValues(value.style) &&
		Object.keys(value).every((key) => key === "key" || key === "style" || (key === "text" && validElementText(value.text)));
}

function validRules(value: unknown): value is ElementRule[] {
	if (!Array.isArray(value) || value.length > ELEMENT_LIMIT) return false;
	const keys = new Set<string>();
	let textLength = 0;
	for (const rule of value) {
		if (!validElementRule(rule) || keys.has(rule.key)) return false;
		keys.add(rule.key);
		// Reject oversized plain text before allocating its escaped representation.
		textLength += rule.text?.length ?? 0;
		if (textLength > maxData) return false;
	}
	return true;
}

export function parseElementHits(value: unknown): string[] | null {
	if (!Array.isArray(value) || value.length > ELEMENT_LIMIT) return null;
	const hits = new Set<string>();
	for (const key of value) {
		if (!validKey(key) || hits.has(key)) return null;
		hits.add(key);
	}
	return [...hits];
}

function validClip(value: unknown): value is NonNullable<ElementLayer["clip"]> {
	return record(value) && Object.keys(value).length === 4 && ["left", "top", "width", "height"].every((field) =>
		typeof value[field] === "number" && value[field] >= 0 && validStyle(field, value[field]));
}

export function parseElementLayers(value: unknown): ElementLayer[] | null {
	if (!Array.isArray(value) || value.length > ELEMENT_LIMIT) return null;
	const layers: ElementLayer[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		if (!record(item)) return null;
		const { key, style, name, kind, text, parentKey, tag, clip, translate, source, instances, revision } = item;
		if (!validKey(key) || seen.has(key) || !validValues(style, true) || typeof name !== "string" || name.length > 120 ||
			(kind !== "text" && kind !== "image" && kind !== "shape" && kind !== "group") ||
			![style.left, style.top, style.width, style.height].every(Number.isFinite)) return null;
		if (text !== undefined && (kind !== "text" || !validElementText(text))) return null;
		const layer: ElementLayer = { key, style, name, kind, ...(text === undefined ? {} : { text }) };
		for (const field of ["widthMode", "heightMode"] as const) {
			const mode = item[field];
			if (mode !== undefined) {
				if (typeof mode !== "string" || !validStyle("width", mode)) return null;
				layer[field] = mode;
			}
		}
		// DOM order means an ancestor must already have been measured. Never forward cycles.
		if (parentKey !== undefined) {
			if (parentKey !== null && (!validKey(parentKey) || !seen.has(parentKey))) return null;
			layer.parentKey = parentKey;
		}
		for (const field of ["simple", "inline", "placeholder", "transformedParent"] as const) {
			if (item[field] === undefined) continue;
			if (typeof item[field] !== "boolean") return null;
			layer[field] = item[field];
		}
		if (tag !== undefined) {
			if (!validElementTag(tag)) return null;
			layer.tag = tag;
		}
		if (item.legacyKey !== undefined) {
			if (!layer.placeholder || (tag !== "input" && tag !== "textarea") || !validKey(item.legacyKey) ||
				item.legacyKey === key || item.legacyKey.split(":")[0] !== key.split(":")[0]) return null;
			layer.legacyKey = item.legacyKey;
		}
		if (item.borderInset !== undefined) {
			const inset = item.borderInset;
			if (!record(inset) || Object.keys(inset).length !== 2 || typeof inset.left !== "number" || typeof inset.top !== "number" ||
				inset.left < 0 || inset.top < 0 || !validStyle("left", inset.left) || !validStyle("top", inset.top)) return null;
			layer.borderInset = { left: inset.left, top: inset.top };
		}
		if (clip !== undefined) {
			if (!validClip(clip)) return null;
			layer.clip = clip;
		}
		if (translate !== undefined) {
			if (typeof translate !== "string" || composeTranslate(translate, 0, 0) === null) return null;
			layer.translate = translate;
		}
		// Old line-only markers and invalid instrumentation downgrade just this row to local edits.
		if (validElementSource(source)) {
			layer.source = source;
			if (validElementRevision(revision)) layer.revision = revision;
			if (typeof instances === "number" && Number.isSafeInteger(instances) && instances > 0) layer.instances = instances;
		}
		seen.add(key);
		layers.push(layer);
	}
	return layers;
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
		return validRules(data) ? data : null;
	} catch {
		return null;
	}
}

/** The JSON occupies a single TSX line comment and is also embedded in the export module. */
export function stringifyElementRules(rules: ElementRule[]): string {
	return JSON.stringify(rules).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

function footer(rules: ElementRule[], eol: string): string | null {
	const data = marker + stringifyElementRules(rules) + eol;
	return data.length <= maxData ? data : null;
}

export function parseElementDrafts(value: unknown): readonly ElementRule[] {
	if (!Array.isArray(value)) return validElementRule(value) ? [value] : [];
	return validRules(value) && footer(value, "\n") ? value : [];
}

function writeRules(source: string, rules: ElementRule[]): string | null {
	const at = source.indexOf(marker);
	const eol = source.includes("\r\n") ? "\r\n" : "\n";
	const base = at < 0 ? source : source.slice(0, at - (source[at - 2] === "\r" ? 2 : 1));
	if (!rules.length) return base;
	const data = footer(rules, eol);
	return data && base + eol + data;
}

/** Changes are complete proposed rules, not patches. Only retire a matched style-only alias at the same DOM path. */
export function updateElementRules(source: string, changes: readonly ElementRule[], removeKeys: readonly string[] = []): string | null {
	const rules = elementRules(source);
	if (!rules || !validRules(changes) || !Array.isArray(removeKeys) || removeKeys.length > changes.length) return null;
	if (!changes.length) return source;
	const next = new Map(rules.map((rule) => [rule.key, rule]));
	if (removeKeys.length) {
		const paths = new Set(changes.map(({ key }) => key.split(":")[0]));
		for (const key of removeKeys) {
			const old = next.get(key);
			if (!old || old.text !== undefined || !paths.delete(key.split(":")[0])) return null;
			next.delete(key);
		}
	}
	for (const rule of changes) next.set(rule.key, rule);
	if (next.size > ELEMENT_LIMIT || removeKeys.some((key) => next.has(key))) return null;
	return writeRules(source, [...next.values()]);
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
	return writeRules(source, rules);
}
