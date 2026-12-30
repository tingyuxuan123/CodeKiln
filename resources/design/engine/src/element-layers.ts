import { ELEMENT_LIMIT, type ElementLayer, type ElementRule, type ElementStyle, validElementRule, validElementText } from "./element-styles";
import { validStyle } from "./layer-style";

type TextEdits = Map<Text, { original: string; shown: string }>;
const labelTags = "a,button,label,span,div,p,b,strong,em,i,u,small,s,li,td,th,dt,dd,h1,h2,h3,h4,h5,h6,code,pre,time,figcaption,summary";

function labelNodes(node: HTMLElement): Text[] {
	if (node.isContentEditable || !node.matches(labelTags)) return [];
	const direct = Array.from(node.childNodes).filter((child): child is Text => child instanceof Text);
	if (!node.childElementCount) return direct;
	// A header can own a single label alongside a close button or an empty icon.
	// Never join text across elements or include a child's own caption in the edit.
	const label = direct.filter((text) => originalValue(text).trim());
	if (label.length !== 1) return [];
	for (const child of node.children) {
		if (!child.matches("button,[role=button]") && identityText(child).trim()) return [];
	}
	return label;
}

function originalValue(node: Text) {
	const edit = active?.text.get(node);
	return edit && node.data === edit.shown ? edit.original : node.data;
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
function syncText(edits: TextEdits, next: Map<Text, string>) {
	for (const [node, edit] of edits) {
		if (next.has(node)) continue;
		if (node.data === edit.shown) node.data = edit.original;
		edits.delete(node);
	}
	for (const [node, shown] of next) {
		const original = originalValue(node);
		if (node.data !== shown) node.data = shown;
		edits.set(node, { original, shown });
	}
}

// A sibling index alone can target another order after filtering. Include the rendered
// content of repeated containers, without saving any customer text in the frame source.
function elementKey(element: HTMLElement, root: HTMLElement) {
	const path: number[] = [];
	let hash = 2166136261;
	const add = (token: string) => {
		for (let i = 0; i < token.length; i++) hash = Math.imul(hash ^ token.charCodeAt(i), 16777619);
		hash = Math.imul(hash ^ 255, 16777619);
	};
	let node: HTMLElement | null = element;
	while (node && node !== root) {
		const parent: HTMLElement | null = node.parentElement;
		if (!parent || path.length >= 48) return null;
		const siblings = Array.from(parent.children);
		path.unshift(siblings.indexOf(node) + 1);
		add(node.tagName);
		add(node.id);
		add(node.className);
		add(node.getAttribute("aria-label") ?? "");
		add(node.getAttribute("href") ?? "");
		const tag = node.tagName;
		if (node === element || node === element.parentElement || node.matches("section,article,li,tr") ||
			siblings.some((item) => item !== node && item.tagName === tag)) {
			add(identityText(node));
		}
		node = parent;
	}
	return path.join(".") + ":" + (hash >>> 0).toString(16).padStart(8, "0");
}

const round = (n: number) => Number(n.toFixed(2));

export function measureElementLayers(): ElementLayer[] {
	const root = document.getElementById("root");
	if (!root) return [];
	const offsets = new Map(saved.get(active?.id ?? "")?.map(({ key, style }) => [key, style]));
	if (active?.draft) offsets.set(active.draft.key, active.draft.style);
	const layers: ElementLayer[] = [];
	const hidden = new Set<Element>();
	for (const node of root.querySelectorAll("*")) {
		if (layers.length >= ELEMENT_LIMIT) break;
		if (!(node instanceof HTMLElement)) continue;
		if (node.parentElement && hidden.has(node.parentElement)) {
			hidden.add(node);
			continue;
		}
		const computed = getComputedStyle(node);
		if (computed.opacity === "0" || computed.display === "none") hidden.add(node);
		const rect = node.getBoundingClientRect();
		if (!(rect.width > 0 && rect.height > 0)) continue;
		if (computed.visibility === "hidden" || computed.display === "none") continue;
		const key = elementKey(node, root);
		if (!key) continue;
		const offset = offsets.get(key);
		if (hidden.has(node) && !offset) continue;
		const style: ElementStyle = {
			left: round(rect.x - Number(offset?.left ?? 0)), top: round(rect.y - Number(offset?.top ?? 0)),
			width: round(rect.width), height: round(rect.height),
		};
		if (!Object.entries(style).every(([field, value]) => validStyle(field, value))) continue;
		for (const [name, value] of Object.entries({
			color: computed.color, background: computed.backgroundColor, opacity: Number.parseFloat(computed.opacity),
			fontSize: Number.parseFloat(computed.fontSize), fontWeight: Number.parseFloat(computed.fontWeight),
			letterSpacing: Number.parseFloat(computed.letterSpacing), borderRadius: Number.parseFloat(computed.borderTopLeftRadius),
		})) if (validStyle(name === "background" ? "color" : name, value)) style[name] = value;
		const content = labelNodes(node).map(originalValue).join("");
		const text = content.trim() && validElementText(content) ? content : undefined;
		const label = node.getAttribute("aria-label") || node.getAttribute("alt") || node.getAttribute("placeholder");
		const kind = node instanceof HTMLImageElement ? "image" : text ? "text" : node.childElementCount ? "group" : "shape";
		const name = text?.trim() || label || (node.textContent ?? "").trim().replace(/\s+/g, " ");
		layers.push({ key, kind, name: name.slice(0, 120), style, ...(text === undefined ? {} : { text }) });
	}
	return layers;
}

function ruleCss(root: HTMLElement, { key, style, text }: ElementRule, labels: Map<Text, string>) {
	const path = key.split(":")[0].split(".").map(Number);
	let node: Element = root;
	for (const n of path) {
		const child = node.children.item(n - 1);
		if (!child) return "";
		node = child;
	}
	if (!(node instanceof HTMLElement) || elementKey(node, root) !== key) return "";
	if (text !== undefined) {
		const nodes = labelNodes(node);
		for (const [index, child] of nodes.entries()) labels.set(child, index ? "" : text);
	}
	const css = document.createElement("div").style;
	const set = (name: string, value: string) => css.setProperty(name, value, "important");
	// Relative to the live layout, not a frozen left/top. Inline text boxes do not support translate.
	if (style.left || style.top) {
		const x = (style.left ?? 0) + "px", y = (style.top ?? 0) + "px";
		if (getComputedStyle(node).display === "inline" && !(node instanceof HTMLImageElement)) {
			set("position", "relative");
			set("left", x);
			set("top", y);
		} else set("translate", x + " " + y);
	}
	for (const [name, value] of Object.entries(style)) {
		if (name === "left" || name === "top") continue;
		const prop = name === "background" ? "background-color" : name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
		const px = typeof value === "number" && name !== "opacity" && name !== "fontWeight";
		set(prop, String(value) + (px ? "px" : ""));
	}
	return "#root" + path.map((n) => " > :nth-child(" + n + ")").join("") + "{" + css.cssText + "}";
}

const saved = new Map<string, ElementRule[]>();
let active: { id: string; refresh(): void; draft: ElementRule | null; text: TextEdits } | undefined;

export function registerElementStyles(id: string, rules: ElementRule[]) {
	saved.set(id, rules);
	if (active?.id === id) active.refresh();
	return () => {
		if (saved.get(id) !== rules) return;
		saved.delete(id);
		if (active?.id === id) active.refresh();
	};
}

export function previewElementStyle(draft: ElementRule | null) {
	if (!active) return;
	active.draft = validElementRule(draft) ? draft : null;
	active.refresh();
}

/** React owns each inline style. A separate, frame-scoped sheet makes cancel, HMR and route changes reversible. */
export function mountElementStyles(id: string | null) {
	const root = document.getElementById("root");
	if (!id || !root) return () => {};
	const sheet = document.createElement("style");
	const state = { id, draft: null as ElementRule | null, refresh, text: new Map<Text, { original: string; shown: string }>() };
	const observer = new MutationObserver(refresh);
	function refresh() {
		const rules = saved.get(state.id) ?? [];
		const draft = state.draft;
		const labels = new Map<Text, string>();
		if (!rules.length && !draft) {
			observer.disconnect();
			syncText(state.text, labels);
			sheet.remove();
			return;
		}
		const css = rules.filter((rule) => rule.key !== draft?.key).map((rule) => ruleCss(root!, rule, labels)).join("\n") +
			(draft ? ruleCss(root!, draft, labels) : "");
		syncText(state.text, labels);
		observer.takeRecords();
		if (sheet.textContent !== css) sheet.textContent = css;
		if (!sheet.isConnected) {
			document.head.append(sheet);
			observer.observe(root!, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "id", "href", "aria-label"] });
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
