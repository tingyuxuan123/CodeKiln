import { pixelFields, validStyle } from "./layer-style";

/** Only the parent may request a transient draft. Nothing here can author an edit or send one back. */

export interface LayerPreview {
	index: number;
	line: number;
	style?: Record<string, string | number>;
	text?: string;
}

/** Chromium reports file:// in ancestorOrigins but serializes its postMessage origin as "null". */
export function layerEditorMessage(event: Pick<MessageEvent, "source" | "origin">, parent: Window, origin?: string) {
	return event.source === parent && !!origin && origin !== "null" &&
		(event.origin === origin || (origin === "file://" && event.origin === "null"));
}

/** The host can change the iframe size before Chromium applies it in the frame process. */
export function watchLayerViewport(changed: () => void) {
	let width = window.innerWidth, height = window.innerHeight;
	let queued: number | undefined;
	const resize = () => {
		if (width === window.innerWidth && height === window.innerHeight) return;
		width = window.innerWidth;
		height = window.innerHeight;
		queued ??= requestAnimationFrame(() => {
			queued = undefined;
			changed();
		});
	};
	window.addEventListener("resize", resize);
	return () => {
		window.removeEventListener("resize", resize);
		if (queued !== undefined) cancelAnimationFrame(queued);
	};
}

export function onLayerRefresh(hot: { on(event: "vite:beforeUpdate", run: () => void): void }, clear: () => void) {
	// Vite 通知时新模块尚未加载。紧贴 React 提交前撤回临时样式，避免中间画出旧坐标，
	// 也避免提交后再撤回时把与预览相同的新值当成草稿。
	const dev = window as Window & { __registerBeforePerformReactRefresh?: (run: () => void) => void };
	if (typeof dev.__registerBeforePerformReactRefresh === "function") dev.__registerBeforePerformReactRefresh(clear);
	else hot.on("vite:beforeUpdate", clear);
}

export function createLayerPreview(getFrameId: () => string | null) {
	let restore: (() => void)[] = [];
	return (input: LayerPreview | readonly LayerPreview[] | null): void => {
		for (const undo of restore) undo();
		restore = [];
		const id = getFrameId();
		if (!input || !id) return;
		const root = document.querySelector("#root > :only-child");
		const drafts: readonly LayerPreview[] = Array.isArray(input) ? input : [input];
		if (!root || drafts.length > root.childElementCount) return;
		const targets = new Map<HTMLElement, LayerPreview>();
		for (const draft of drafts) {
			if (!draft || !Number.isSafeInteger(draft.index) || draft.index < 0 || draft.index >= root.childElementCount || !Number.isSafeInteger(draft.line)) return;
			const node = root.children.item(draft.index);
			if (!(node instanceof HTMLElement) || targets.has(node)) return;
			const location = node.dataset.vetdSource;
			const line = `frames/${id}.tsx:${draft.line}`;
			if (location !== line && !(location?.startsWith(line + ":") && /^\d+$/.test(location.slice(line.length + 1)))) return;
			if (draft.text !== undefined && (typeof draft.text !== "string" || node.childElementCount)) return;
			if (draft.style && Object.entries(draft.style).some(([key, value]) => !validStyle(key, value))) return;
			if ((draft.style?.objectFit !== undefined || draft.style?.objectPosition !== undefined) && !(node instanceof HTMLImageElement) && !cropImage(node)) return;
			targets.set(node, draft);
		}
		for (const [node, draft] of targets) restore.push(applyPreview(node, draft));
	};
}

function cropImage(node: HTMLElement) {
	const child = node.firstElementChild;
	return node instanceof HTMLDivElement && node.childElementCount === 1 && child instanceof HTMLImageElement && child.style.position === "absolute" ? child : null;
}

function restoreStyle(node: HTMLElement, before: string | null, applied: string | null) {
	if (before === applied) return;
	if (node.getAttribute("style") === applied) {
		if (before === null) node.removeAttribute("style");
		else node.setAttribute("style", before);
		return;
	}
	// Only pay the CSSOM diff cost on a concurrent change. A shorthand such as background
	// may touch several longhands; keep HMR's values and priorities, not the rest of the draft.
	const original = document.createElement("div").style;
	const preview = document.createElement("div").style;
	original.cssText = before ?? "";
	preview.cssText = applied ?? "";
	const keys = new Set([...Array.from(preview), ...Array.from(original)]);
	const same = (a: CSSStyleDeclaration, b: CSSStyleDeclaration, key: string) =>
		a.getPropertyValue(key) === b.getPropertyValue(key) && a.getPropertyPriority(key) === b.getPropertyPriority(key);
	for (const key of keys) {
		if (same(original, preview, key) || !same(node.style, preview, key)) continue;
		const value = original.getPropertyValue(key);
		if (value) node.style.setProperty(key, value, original.getPropertyPriority(key));
		else node.style.removeProperty(key);
	}
}

function applyPreview(node: HTMLElement, draft: LayerPreview) {
	const previousStyle = node.getAttribute("style");
	const previousText = draft.text === undefined ? null : node.textContent;
	const inner = draft.style?.objectFit === undefined && draft.style?.objectPosition === undefined ? null : cropImage(node);
	const previousImage = inner?.getAttribute("style");
	if (draft.text !== undefined) node.textContent = draft.text;
	for (const [name, value] of Object.entries(draft.style ?? {})) {
		if (inner && name === "objectFit") {
			Object.assign(inner.style, { left: "0px", top: "0px", width: "100%", height: "100%", objectFit: value });
			continue;
		}
		if (inner && name === "objectPosition") {
			inner.style.objectPosition = String(value);
			continue;
		}
		const css = typeof value === "number" && pixelFields.has(name) ? `${value}px` : String(value);
		Object.assign(node.style, { [name]: css });
	}
	const appliedStyle = node.getAttribute("style");
	const appliedImage = inner?.getAttribute("style");
	return () => {
		if (!node.isConnected) return;
		if (inner && inner.parentElement === node) restoreStyle(inner, previousImage ?? null, appliedImage ?? null);
		restoreStyle(node, previousStyle, appliedStyle);
		if (draft.text !== undefined && !node.childElementCount && node.textContent === draft.text) node.textContent = previousText;
	};
}
