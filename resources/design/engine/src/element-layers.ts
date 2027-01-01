import {
	ELEMENT_LIMIT, type ElementLayer, type ElementRule, type ElementStyle, composeTranslate, parseElementDrafts, validElementRevision,
	validElementRule, validElementSource, validElementTag, validElementText, validElementValue,
} from "./element-styles";
import { formatShadows, parseShadows, parseStroke, pixelFields, validStyle } from "./layer-style";

type LabelNode = Text | HTMLInputElement | HTMLTextAreaElement;
type TextEdits = Map<LabelNode, { original: string; shown: string }>;
type Offset = { left: number; top: number; translate: string };
const labelTags = "a,button,label,span,div,p,b,strong,em,i,u,small,s,li,td,th,dt,dd,h1,h2,h3,h4,h5,h6,code,pre,time,figcaption,summary";

function hasPlaceholder(node: Element): node is HTMLInputElement | HTMLTextAreaElement {
	return (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) && node.hasAttribute("placeholder");
}

// Keep a separate slot on each side of <br>. An icon or an independent close button
// may accompany one label, but never concatenate text across arbitrary inline markup.
function labelNodes(node: Element): LabelNode[][] {
	if (!(node instanceof HTMLElement)) return [];
	if (hasPlaceholder(node)) return [[node]];
	if (node.isContentEditable || !node.matches(labelTags)) return [];
	const lines: Text[][] = [[]];
	for (const child of node.childNodes) {
		if (child instanceof Text) {
			if (!node.childElementCount || originalValue(child).trim()) lines.at(-1)!.push(child);
		} else if (child instanceof Element) {
			if (child.matches("br")) lines.push([]);
			else if (child.matches("svg") && !child.querySelector("text,foreignObject")) continue;
			else if (!child.matches("button,[role=button]") && identityText(child).trim()) return [];
		}
	}
	return lines.every((line) => line.length && (!node.childElementCount || line.length === 1)) ? lines : [];
}

function valueOf(node: LabelNode) {
	return node instanceof Text ? node.data : node.placeholder;
}

function setLabel(node: LabelNode, value: string) {
	if (node instanceof Text) node.data = value;
	else node.placeholder = value;
}

function originalValue(node: LabelNode) {
	const edit = active?.text.get(node);
	return edit && valueOf(node) === edit.shown ? edit.original : valueOf(node);
}

// Identify both the label and its ancestors using React's original content. A preview
// must not invalidate its own key, a sibling's saved style, or another edit in this row.
function identityText(node: Element) {
	if (!active?.text.size) return (node.textContent ?? "").slice(0, 2048);
	const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
	let text = "";
	for (let child = walker.nextNode(); child && text.length < 2048; child = walker.nextNode()) {
		if (child instanceof Text) text += originalValue(child);
	}
	return text.slice(0, 2048);
}

// Keep React's nodes and handlers intact. Never restore over a newer conditional label.
function syncText(edits: TextEdits, next: Map<LabelNode, string>) {
	for (const [node, edit] of edits) {
		if (next.has(node)) continue;
		if (valueOf(node) === edit.shown && (node instanceof Text || node.hasAttribute("placeholder"))) setLabel(node, edit.original);
		edits.delete(node);
	}
	for (const [node, shown] of next) {
		const original = originalValue(node);
		if (valueOf(node) !== shown) setLabel(node, shown);
		edits.set(node, { original, shown });
	}
}

// A sibling index alone can target another order after filtering. Include the rendered
// content of repeated containers, without saving any customer text in the frame source.
function elementKey(element: Element, root: HTMLElement, legacy = false) {
	const path: number[] = [];
	let hash = 2166136261;
	const add = (token: string) => {
		for (let i = 0; i < token.length; i++) hash = Math.imul(hash ^ token.charCodeAt(i), 16777619);
		hash = Math.imul(hash ^ 255, 16777619);
	};
	let node: Element | null = element;
	while (node && node !== root) {
		const parent: Element | null = node.parentElement;
		if (!parent || path.length >= 48) return null;
		const siblings = Array.from(parent.children);
		const index = siblings.indexOf(node) + 1;
		if (!index || index > 99999) return null;
		path.unshift(index);
		add(node.tagName);
		add(node.id);
		add(node.getAttribute("class") ?? "");
		add(node.getAttribute("aria-label") ?? "");
		add(node.getAttribute("href") ?? "");
		const tag = node.tagName;
		if (node === element || node === element.parentElement || node.matches("section,article,li,tr") ||
			siblings.some((item) => item !== node && item.tagName === tag)) {
			add(identityText(node));
		}
		node = parent;
	}
	// Input placeholders are not textContent. Fingerprint only their original label,
	// never the user's value or the preview that the current rule just applied.
	if (!legacy && hasPlaceholder(element)) add(originalValue(element));
	return path.join(".") + ":" + (hash >>> 0).toString(16).padStart(8, "0");
}

const round = (n: number) => Number(n.toFixed(2));

let editing = false;
let screenshots = 0;
let editSheet: HTMLStyleElement | undefined;

function syncEditSheet() {
	if (!editing || screenshots) {
		editSheet?.remove();
		editSheet = undefined;
	} else if (!editSheet) {
		editSheet = document.createElement("style");
		editSheet.textContent = "#root,#root *,#root *::before,#root *::after{transition:none!important;animation:none!important}";
		document.head.append(editSheet);
	}
}

export function setLayerEditActive(active: boolean): void {
	editing = active;
	syncEditSheet();
}

export function suspendLayerEdit(): () => void {
	screenshots++;
	syncEditSheet();
	let released = false;
	return () => {
		if (released) return;
		released = true;
		screenshots--;
		syncEditSheet();
	};
}

// Hover is high frequency. Resolve only nodes on the browser's paint stack, against
// the current measured set. Weak keys leave no markers or listeners on the artwork.
let measuredKeys = new WeakMap<Element, string>();

export function hitElementLayers(x: number, y: number): string[] {
	const root = document.getElementById("root");
	if (!root || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return [];
	const inert = [document.documentElement, root].filter((node) => node.inert).map((node) => [node, node.getAttribute("inert") ?? ""] as const);
	try {
		for (const [node] of inert) node.inert = false;
		const keys = new Set<string>();
		// Unlike visibility, opacity:0 still participates in browser hit testing. A
		// preview can change it between measurements. Check only live hit ancestors.
		const visible = new Map<Element, boolean>();
		function painted(node: Element): boolean {
			const known = visible.get(node);
			if (known !== undefined) return known;
			const result = getComputedStyle(node).opacity !== "0" && (node === root || !!node.parentElement && painted(node.parentElement));
			visible.set(node, result);
			return result;
		}
		for (let node of document.elementsFromPoint(x, y)) {
			if (!root.contains(node) || node === root) continue;
			// A path/group may be the only hit; climb to its measured outer SVG.
			while (node instanceof SVGElement && !measuredKeys.has(node) && node.parentElement instanceof SVGElement) node = node.parentElement;
			const key = measuredKeys.get(node);
			if (key && painted(node)) keys.add(key);
		}
		return [...keys];
	} catch {
		return [];
	} finally {
		for (const [node, value] of inert) node.setAttribute("inert", value);
	}
}

type Bounds = { left: number; top: number; right: number; bottom: number };

function intersect(a: Bounds, b: Bounds, x = true, y = true): Bounds {
	return {
		left: x ? Math.max(a.left, b.left) : a.left, right: x ? Math.min(a.right, b.right) : a.right,
		top: y ? Math.max(a.top, b.top) : a.top, bottom: y ? Math.min(a.bottom, b.bottom) : a.bottom,
	};
}

const clips = new Set(["hidden", "clip", "scroll", "auto"]);

function childBounds(outer: Bounds, node: Element, rect: DOMRect, css: CSSStyleDeclaration): Bounds {
	const x = clips.has(css.overflowX || css.overflow), y = clips.has(css.overflowY || css.overflow);
	if (!x && !y) return outer;
	// Use the scrollport (padding box), not the outer border or the scrolled contents.
	const left = rect.left + node.clientLeft, top = rect.top + node.clientTop;
	return intersect(outer, { left, top, right: left + (node.clientWidth || rect.width), bottom: top + (node.clientHeight || rect.height) }, x, y);
}

function inlineOffset(node: Element, css: CSSStyleDeclaration) {
	return css.display === "inline" && !node.matches("img,svg,input,textarea,select,button,video,audio,canvas,iframe,object,embed");
}

// An ancestor's translation doesn't change deltas. Other transforms, including
// independent CSS scale/rotate, would move different members by different amounts.
function changesAxes(css: CSSStyleDeclaration) {
	const nonDefault = (v: string, identity: string) => !!v && v !== "none" && v !== identity;
	return nonDefault(css.scale, "1") || nonDefault(css.rotate, "0deg") || nonDefault(css.zoom, "1") ||
		!!(css.transform && css.transform !== "none" && !/^matrix\(1,\s*0,\s*0,\s*1,/.test(css.transform));
}

function simpleWrapper(node: Element, css: CSSStyleDeclaration, text: string | undefined) {
	if (!node.matches("div:not([role],[aria-label],[tabindex])") || node.childElementCount !== 1 || text ||
		Array.from(node.childNodes).some((child) => child instanceof Text && originalValue(child).trim())) return false;
	return (!css.backgroundColor || /^(?:transparent|rgba\(0, 0, 0, 0\)|#0000)$/.test(css.backgroundColor)) &&
		(!css.opacity || css.opacity === "1") && css.visibility !== "hidden" &&
		[css.backgroundImage, css.boxShadow, css.outlineStyle, css.filter].every((value) => !value || value === "none") &&
		[css.borderTopWidth, css.borderBottomWidth, css.borderLeftWidth, css.borderRightWidth].every((value) => !Number.parseFloat(value));
}

// Canvas resolves Chromium's computed oklch/lab/color(...) in sRGB. Read each distinct
// colour only once per measurement, without inserting probes into the React subtree.
function colorReader() {
	const cache = new Map<string, string>();
	let ctx: CanvasRenderingContext2D | null | undefined;
	return (color: string): string => {
		if (color === "transparent") return "rgba(0, 0, 0, 0)";
		if (!color || color.startsWith("#") || /^rgba?\([^)]*,/.test(color)) return color;
		const known = cache.get(color);
		if (known) return known;
		if (!validStyle("color", color)) return "";
		try {
			if (ctx === undefined) {
				const canvas = document.createElement("canvas");
				canvas.width = canvas.height = 1;
				ctx = canvas.getContext("2d", { willReadFrequently: true });
			}
			if (!ctx) return color;
			// Convert straight RGB without premultiplied-alpha rounding, even for alpha 0.
			const alpha = /\s*\/\s*([\d.]+(?:e[+-]?\d+)?)(%?)\s*\)$/i.exec(color);
			const ink = alpha ? color.slice(0, alpha.index) + ")" : color;
			// Canvas silently ignores unsupported colours, retaining its previous fill.
			// Retry against a different baseline to distinguish that from the same RGB.
			const previous = ctx.fillStyle;
			ctx.fillStyle = ink;
			if (ctx.fillStyle === previous) {
				ctx.fillStyle = previous === "#000000" ? "#ffffff" : "#000000";
				const baseline = ctx.fillStyle;
				ctx.fillStyle = ink;
				if (ctx.fillStyle === baseline) return color;
			}
			ctx.clearRect(0, 0, 1, 1);
			ctx.fillRect(0, 0, 1, 1);
			const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
			const opacity = alpha ? Number(alpha[1]) / (alpha[2] ? 100 : 1) : Number((a / 255).toFixed(3));
			const normalized = opacity === 1 ? "#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("") :
				`rgba(${r}, ${g}, ${b}, ${opacity})`;
			cache.set(color, normalized);
			return normalized;
		} catch {
			// Restricted canvases still get the ordinary style allowlist, not a failed frame.
			ctx = null;
			return color;
		}
	};
}

function measuredStyle(style: ElementStyle, css: CSSStyleDeclaration, color: (value: string) => string, authored: CSSStyleDeclaration) {
	const align = css.textAlign;
	const textAlign = align === "start" || align === "end" ? ((align === "start") === (css.direction !== "rtl") ? "left" : "right") : align;
	// Parse the whole paint before touching a colour. The shared parser understands
	// Chromium's colour-first shadows, nested commas and Tailwind's transparent slots.
	const stroke = parseStroke(css.border);
	const border = stroke ? css.border.replace(stroke.color, color(stroke.color)) : css.border;
	const shadows = parseShadows(css.boxShadow);
	if (shadows) for (const shadow of shadows) shadow.color = color(shadow.color);
	for (const [name, value] of Object.entries({
		color: color(css.color), background: color(css.backgroundColor), opacity: Number.parseFloat(css.opacity),
		fontSize: Number.parseFloat(css.fontSize), fontWeight: Number.parseFloat(css.fontWeight), fontFamily: css.fontFamily,
		letterSpacing: Number.parseFloat(css.letterSpacing), borderRadius: Number.parseFloat(css.borderTopLeftRadius),
		fontStyle: css.fontStyle, textAlign, textDecoration: css.textDecorationLine, lineHeight: css.lineHeight,
		paddingTop: Number.parseFloat(css.paddingTop), paddingBottom: Number.parseFloat(css.paddingBottom),
		paddingLeft: Number.parseFloat(css.paddingLeft), paddingRight: Number.parseFloat(css.paddingRight),
		display: css.display, flexDirection: css.flexDirection, flexWrap: css.flexWrap, justifyContent: css.justifyContent,
		alignItems: css.alignItems, alignSelf: css.alignSelf, flexGrow: Number.parseFloat(css.flexGrow), flexShrink: Number.parseFloat(css.flexShrink),
		gap: Number.parseFloat(css.gap), rowGap: Number.parseFloat(css.rowGap), columnGap: Number.parseFloat(css.columnGap),
		minWidth: Number.parseFloat(css.minWidth), minHeight: Number.parseFloat(css.minHeight), maxWidth: Number.parseFloat(css.maxWidth), maxHeight: Number.parseFloat(css.maxHeight),
		whiteSpace: css.whiteSpace, overflowWrap: css.overflowWrap, textTransform: css.textTransform, outline: css.outline,
		objectFit: css.objectFit, objectPosition: css.objectPosition, filter: css.filter, backdropFilter: css.backdropFilter,
		mixBlendMode: css.mixBlendMode, overflow: css.overflow,
		visibility: css.visibility, border, boxShadow: shadows?.length ? formatShadows(shadows) : css.boxShadow,
	})) if (validElementValue(name, value, true)) style[name] = value;
	if (!border) for (const side of ["borderTop", "borderRight", "borderBottom", "borderLeft"] as const) {
		const stroke = parseStroke(css[side]);
		if (stroke) style[side] = css[side].replace(stroke.color, color(stroke.color));
	}
	// Computed CSS loses variable names and expands shorthand colors; keep only validated authored values.
	for (const name of ["color", "borderRadius", "background", "border", "outline", "borderTop", "borderBottom", "borderLeft", "borderRight", "boxShadow"] as const) {
		const value = name === "background" ? authored.background || authored.backgroundColor : authored[name];
		if ((value?.includes("var(") || value?.includes("gradient(")) && validElementValue(name, value, true)) style[name] = value;
	}
}

// The surface rotates its own selection outline. Recover the centered border box
// rather than rotating the browser's already transformed bounding rectangle twice.
function measureOrientation(node: HTMLElement | SVGSVGElement, css: CSSStyleDeclaration, style: ElementStyle) {
	const { transform, transformOrigin } = node.style;
	if (!transform || transform === "none" || !validStyle("transform", transform) || node.style.position !== "absolute" ||
		node.getAttribute("class") || (transformOrigin && !/^(?:center|50%)(?: (?:center|50%))?$/.test(transformOrigin)) ||
		[css.rotate, css.scale].some((v) => v && v !== "none")) return;
	const px = (v: string) => Number.parseFloat(v) || 0;
	const contentBox = css.boxSizing !== "border-box";
	const width = round(px(css.width) + (contentBox ? px(css.paddingLeft) + px(css.paddingRight) + px(css.borderLeftWidth) + px(css.borderRightWidth) : 0));
	const height = round(px(css.height) + (contentBox ? px(css.paddingTop) + px(css.paddingBottom) + px(css.borderTopWidth) + px(css.borderBottomWidth) : 0));
	if (!validStyle("width", width) || !validStyle("height", height)) return;
	const left = round(Number(style.left) + (Number(style.width) - width) / 2);
	const top = round(Number(style.top) + (Number(style.height) - height) / 2);
	if (validStyle("left", left) && validStyle("top", top)) Object.assign(style, { left, top, width, height, transform });
}

export function measureElementLayers(): ElementLayer[] {
	const root = document.getElementById("root");
	measuredKeys = new WeakMap();
	if (!root) return [];
	// Count before clipping or limiting rows: a hidden, repeated or portalled component
	// still prevents treating its source as a single writable JSX instance.
	const counts = new Map<string, number>();
	for (const node of document.querySelectorAll("[data-vetd-source]")) {
		const source = node.getAttribute("data-vetd-source");
		if (validElementSource(source)) counts.set(source, (counts.get(source) ?? 0) + 1);
	}
	const color = colorReader();
	const layers: ElementLayer[] = [];
	const viewport = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
	const contexts = new Map<Element, { key: string | null; bounds: Bounds; transformed: boolean }>();
	const rootStyle = getComputedStyle(root);
	contexts.set(root, { key: null, bounds: childBounds(viewport, root, root.getBoundingClientRect(), rootStyle),
		transformed: [document.documentElement, document.body].some((el) => changesAxes(getComputedStyle(el))) || changesAxes(rootStyle) });
	for (const node of root.querySelectorAll("*")) {
		if (layers.length >= ELEMENT_LIMIT) break;
		const parent = node.parentElement && contexts.get(node.parentElement);
		if (!parent || !(node instanceof HTMLElement || node instanceof SVGSVGElement)) continue;
		const computed = getComputedStyle(node);
		if (computed.display === "none") continue;
		const rect = node.getBoundingClientRect();
		// An unmeasurable wrapper can have visible descendants. Propagate the nearest
		// emitted parent and clipping bounds even when the wrapper itself is skipped.
		const context = { key: parent.key, bounds: childBounds(parent.bounds, node, rect, computed), transformed: parent.transformed || changesAxes(computed) };
		if (node instanceof HTMLElement && computed.opacity !== "0") contexts.set(node, context);
		const visible = intersect(parent.bounds, rect);
		const width = round(visible.right - visible.left), height = round(visible.bottom - visible.top);
		if (!(width > 0 && height > 0)) continue;
		const key = elementKey(node, root);
		if (!key) continue;
		const offset = active?.offsets.get(key);
		const source = node.getAttribute("data-vetd-source");
		// Direct JSX edits have no persisted rule once HMR clears the preview. Keep
		// their row recoverable, without re-enabling traversal into an invisible tree.
		if (computed.opacity === "0" && !active?.styled.has(key) && counts.get(source ?? "") !== 1) continue;
		const style: ElementStyle = {
			left: round(rect.left - (offset?.left ?? 0)), top: round(rect.top - (offset?.top ?? 0)),
			width: round(rect.width), height: round(rect.height),
		};
		if (!Object.entries(style).every(([field, value]) => validStyle(field, value))) continue;
		measuredStyle(style, computed, color, node.style);
		const lines = labelNodes(node);
		const placeholder = lines[0]?.[0] === node;
		const content = lines.map((line) => line.map(originalValue).join("")).join("\n");
		const text = (placeholder || content.trim()) && validElementText(content) ? content : undefined;
		const label = node.getAttribute("aria-label") || node.getAttribute("alt") || node.getAttribute("placeholder");
		const kind = node instanceof HTMLImageElement || node instanceof SVGSVGElement ? "image" : text !== undefined ? "text" : node.childElementCount ? "group" : "shape";
		const container = kind === "group" && (node.childElementCount > 1 || node.matches("main,section,article,header,aside,footer,nav,form,ul,ol"));
		const named = node.getAttribute("data-layer-name")?.trim();
		const name = named || text?.trim() || label || (container ? node.id || node.localName : (node.textContent ?? "").trim().replace(/\s+/g, " "));
		const layer: ElementLayer = { key, kind, name: name.slice(0, 120), style, parentKey: parent.key };
		const left = Number.parseFloat(computed.borderLeftWidth) || 0, top = Number.parseFloat(computed.borderTopWidth) || 0;
		if (left || top || node.style.border || node.style.borderWidth) layer.borderInset = { left, top };
		for (const axis of ["width", "height"] as const) {
			const prefix = axis[0];
			const mode = node.style[axis] || (node.classList.contains(`${prefix}-full`) ? "100%" : node.classList.contains(`${prefix}-fit`) ? "fit-content" : "");
			if (validStyle(axis, mode)) layer[axis === "width" ? "widthMode" : "heightMode"] = mode;
		}
		if (parent.transformed) layer.transformedParent = true;
		if (text !== undefined) layer.text = text;
		if (placeholder && text !== undefined) {
			layer.placeholder = true;
			const legacy = active?.legacyKeys.get(key);
			if (legacy) layer.legacyKey = legacy;
		}
		if (!named && simpleWrapper(node, computed, text)) layer.simple = true;
		layer.inline = inlineOffset(node, computed);
		const translate = offset?.translate ?? (computed.translate || "none");
		if (composeTranslate(translate, 0, 0) !== null) layer.translate = translate;
		if (validElementTag(node.localName)) layer.tag = node.localName;
		if (width !== style.width || height !== style.height) layer.clip = { left: round(visible.left), top: round(visible.top), width, height };
		if (!parent.transformed) measureOrientation(node, computed, style);
		if (validElementSource(source)) {
			layer.source = source;
			layer.instances = counts.get(source);
			const revision = node.getAttribute("data-vetd-revision");
			if (validElementRevision(revision)) layer.revision = revision;
		}
		layers.push(layer);
		context.key = key;
		measuredKeys.set(node, key);
	}
	return layers;
}

type RuleTarget = { node: Element; path: number[]; current: string; rule: ElementRule };

function ruleTarget(root: HTMLElement, rule: ElementRule, preview: boolean): RuleTarget | null {
	const { key, text } = rule;
	const path = key.split(":")[0].split(".").map(Number);
	let node: Element = root;
	for (const n of path) {
		const child = node.children.item(n - 1);
		if (!child) return null;
		node = child;
	}
	if (!(node instanceof HTMLElement || node instanceof SVGSVGElement)) return null;
	const current = elementKey(node, root);
	if (!current) return null;
	// Before placeholders were editable these controls only had style rules. Their
	// old hash is read-only: never accept text, a preview or a different DOM path.
	if (current !== key && (preview || text !== undefined || !hasPlaceholder(node) ||
		!validElementRule(rule) || elementKey(node, root, true) !== key)) return null;
	return { node, path, current, rule };
}

function ruleCss({ node, path, current, rule }: RuleTarget, labels: Map<LabelNode, string>, state: MountedStyles) {
	const { style, text } = rule;
	state.styled.add(current);
	if (text !== undefined) {
		const lines = labelNodes(node);
		const parts = lines.length === 1 ? [text] : text.split(/\r\n?|\n/);
		for (const [index, line] of lines.entries()) {
			const shown = index === lines.length - 1 ? parts.slice(index).join("\n") : parts[index] ?? "";
			for (const [i, child] of line.entries()) labels.set(child, i ? "" : shown);
		}
	}
	const css = document.createElement("div").style;
	const set = (name: string, value: string) => css.setProperty(name, value, "important");
	// Relative to the live layout, not a frozen left/top. Inline text boxes do not support translate.
	if (style.left || style.top) {
		const left = Number(style.left ?? 0), top = Number(style.top ?? 0);
		const computed = getComputedStyle(node);
		const translate = computed.translate || "none";
		if (inlineOffset(node, computed)) {
			set("position", "relative");
			set("left", left + "px");
			set("top", top + "px");
			state.offsets.set(current, { left, top, translate });
		} else {
			const next = composeTranslate(translate, left, top);
			if (next) {
				set("translate", next);
				state.offsets.set(current, { left, top, translate });
			}
		}
	}
	const solid = style.background !== undefined && validStyle("color", style.background);
	if (solid) set("background-image", "none");
	for (const [name, value] of Object.entries(style)) {
		if (name === "left" || name === "top") continue;
		const prop = name === "background" && solid ? "background-color" : name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
		const px = typeof value === "number" && pixelFields.has(name);
		set(prop, String(value) + (px ? "px" : ""));
	}
	return "#root" + path.map((n) => " > :nth-child(" + n + ")").join("") + "{" + css.cssText + "}";
}

const saved = new Map<string, ElementRule[]>();
type MountedStyles = {
	id: string; refresh(): void; drafts: readonly ElementRule[]; text: TextEdits;
	offsets: Map<string, Offset>; styled: Set<string>; legacyKeys: Map<string, string>;
};
let active: MountedStyles | undefined;

export function registerElementStyles(id: string, rules: ElementRule[]) {
	saved.set(id, rules);
	if (active?.id === id) active.refresh();
	return () => {
		if (saved.get(id) !== rules) return;
		saved.delete(id);
		if (active?.id === id) active.refresh();
	};
}

export function previewElementStyle(draft: unknown) {
	if (!active) return;
	active.drafts = parseElementDrafts(draft);
	active.refresh();
}

/** React owns each inline style. A separate, frame-scoped sheet makes cancel, HMR and route changes reversible. */
export function mountElementStyles(id: string | null) {
	const root = document.getElementById("root");
	if (!id || !root) return () => {};
	const sheet = document.createElement("style");
	const state: MountedStyles = { id, drafts: [], refresh, text: new Map(), offsets: new Map(), styled: new Set(), legacyKeys: new Map() };
	const observer = new MutationObserver(refresh);
	function refresh() {
		const rules = saved.get(state.id) ?? [];
		// Resolve the whole selection before hiding any saved rule. React may have
		// replaced a row since the last measurement, including during a drag.
		const drafts = new Map<string, RuleTarget>();
		for (const rule of state.drafts) {
			const target = ruleTarget(root!, rule, true);
			if (!target) {
				state.drafts = [];
				drafts.clear();
				break;
			}
			drafts.set(rule.key, target);
		}
		const labels = new Map<LabelNode, string>();
		// Read native translate without this frame's previous offset. Detach only the
		// owned sheet and reapply synchronously, never touch React's inline styles.
		if (state.offsets.size) sheet.remove();
		state.offsets.clear();
		state.styled.clear();
		state.legacyKeys.clear();
		if (!rules.length && !drafts.size) {
			observer.disconnect();
			syncText(state.text, labels);
			sheet.remove();
			return;
		}
		const parts: string[] = [];
		for (const rule of rules) {
			if (drafts.has(rule.key)) continue;
			const target = ruleTarget(root!, rule, false);
			if (!target) continue;
			if (target.current !== rule.key) {
				state.legacyKeys.set(target.current, rule.key);
				const draft = drafts.get(target.current);
				if (draft) {
					// Paint the alias only once, so an explicit zero can reset its offset.
					draft.rule = { ...draft.rule, style: { ...rule.style, ...draft.rule.style } };
					continue;
				}
			}
			parts.push(ruleCss(target, labels, state));
		}
		for (const target of drafts.values()) parts.push(ruleCss(target, labels, state));
		const css = parts.join("\n");
		syncText(state.text, labels);
		observer.takeRecords();
		if (sheet.textContent !== css) sheet.textContent = css;
		if (!sheet.isConnected) {
			document.head.append(sheet);
			observer.observe(root!, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "id", "href", "aria-label", "placeholder", "style"] });
		}
	}
	active = state;
	refresh();
	return () => {
		if (active === state) active = undefined;
		observer.disconnect();
		syncText(state.text, new Map());
		sheet.remove();
	};
}
