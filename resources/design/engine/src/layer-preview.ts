import { validStyle } from "./layer-style";

/** Only the parent may request a transient draft. Nothing here can author an edit or send one back. */
const pixels = new Set(["left", "top", "width", "height", "borderRadius", "fontSize", "letterSpacing"]);

export interface LayerPreview {
	index: number;
	line: number;
	style?: Record<string, string | number>;
	text?: string;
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
			if (!(node instanceof HTMLElement) || targets.has(node) || node.dataset.vetdSource !== `frames/${id}.tsx:${draft.line}`) return;
			if (draft.text !== undefined && (typeof draft.text !== "string" || node.childElementCount)) return;
			if (draft.style && Object.entries(draft.style).some(([key, value]) => !validStyle(key, value))) return;
			targets.set(node, draft);
		}
		for (const [node, draft] of targets) restore.push(applyPreview(node, draft));
	};
}

function applyPreview(node: HTMLElement, draft: LayerPreview) {
	const previousStyle = node.getAttribute("style");
	const previousText = draft.text === undefined ? null : node.textContent;
	if (draft.text !== undefined) node.textContent = draft.text;
	for (const [name, value] of Object.entries(draft.style ?? {})) {
		const css = typeof value === "number" && pixels.has(name) ? `${value}px` : String(value);
		Object.assign(node.style, { [name]: css });
	}
	const appliedStyle = node.getAttribute("style");
	return () => {
		if (!node.isConnected) return;
		if (node.getAttribute("style") === appliedStyle) {
			if (previousStyle === null) node.removeAttribute("style");
			else node.setAttribute("style", previousStyle);
		}
		if (draft.text !== undefined && !node.childElementCount && node.textContent === draft.text) node.textContent = previousText;
	};
}
