/** Only the parent may request a transient draft. Nothing here can author an edit or send one back. */
const pixels = new Set(["left", "top", "width", "height", "borderRadius", "fontSize"]);
const labels = new Set(["fontFamily", "color", "background", "border", "outline", "visibility"]);

export interface LayerPreview {
	index: number;
	line: number;
	style?: Record<string, string | number>;
	text?: string;
}

export function createLayerPreview(getFrameId: () => string | null) {
	let restore: (() => void) | null = null;
	return (draft: LayerPreview | null): void => {
		restore?.();
		restore = null;
		const id = getFrameId();
		if (!draft || !id || !Number.isSafeInteger(draft.index) || !Number.isSafeInteger(draft.line)) return;
		const root = document.querySelector("#root > :only-child");
		const node = root?.children.item(draft.index);
		if (!(node instanceof HTMLElement) || node.dataset.vetdSource !== `frames/${id}.tsx:${draft.line}`) return;
		const previousStyle = node.getAttribute("style");
		const previousText = node.textContent;
		const editText = typeof draft.text === "string" && !node.childElementCount;
		if (editText) node.textContent = draft.text ?? "";
		for (const [name, value] of Object.entries(draft.style ?? {})) {
			if (typeof value === "number" && Number.isFinite(value)) {
				if (pixels.has(name)) Object.assign(node.style, { [name]: `${value}px` });
				if (name === "opacity" || name === "fontWeight") node.style[name] = String(value);
			} else if (typeof value === "string" && labels.has(name) && !/[\\;{}]|url\s*\(|image-set\s*\(/i.test(value)) {
				Object.assign(node.style, { [name]: value });
			}
		}
		const appliedStyle = node.getAttribute("style");
		restore = () => {
			if (!node.isConnected) return;
			if (node.getAttribute("style") === appliedStyle) {
				if (previousStyle === null) node.removeAttribute("style");
				else node.setAttribute("style", previousStyle);
			}
			if (editText && node.textContent === draft.text) node.textContent = previousText;
		};
	};
}
