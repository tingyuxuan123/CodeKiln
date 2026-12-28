import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { LayerPaletteProvider } from "../src/canvas/LayerFields";
import { LayerProperties } from "../src/canvas/LayerProperties";
import type { EditableLayer, LayerStyle } from "../src/vetd/layer-source";
import { parseFills, parseShadows } from "../src/vetd/layer-style";

vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function shape(index: number, style: LayerStyle = {}): EditableLayer {
	return { index, line: index + 1, kind: "shape", style: { left: 20, top: 15, width: 120, height: 60, ...style } };
}

let dispose: () => void;
afterEach(() => { dispose(); vi.unstubAllGlobals(); });

function inspect(style: LayerStyle, frame?: EditableLayer[]) {
	const rootNode = document.createElement("div");
	document.body.append(rootNode);
	const root = createRoot(rootNode);
	dispose = () => { act(() => root.unmount()); rootNode.remove(); };
	const commit = vi.fn(), preview = vi.fn(), canvasPointer = vi.fn();
	const layer = shape(0, style);
	const select = (...layers: EditableLayer[]) => act(() => {
		const inspector = <LayerProperties layer={layers[0]} layers={layers} actions={{ commit, preview }} />;
		root.render(<div onPointerDown={canvasPointer}>{frame
			? <LayerPaletteProvider layers={frame}>{inspector}</LayerPaletteProvider>
			: inspector}</div>);
	});
	if (frame) expect(LayerPaletteProvider).toBeDefined();
	select(layer);
	const open = () => {
		const swatch = rootNode.querySelector<HTMLButtonElement>('button[aria-label="layer.pickColor"]');
		expect(swatch).not.toBeNull();
		act(() => swatch!.click());
		const dialog = document.querySelector<HTMLElement>('[role="dialog"][data-layer-menu]')!;
		expect(dialog).not.toBeNull();
		expect(rootNode.contains(dialog)).toBe(false);
		return dialog;
	};
	const label = (name: string) => rootNode.querySelector<HTMLElement>(`[data-layer-scrub="${name}"]`)!;
	const input = (name: string) => rootNode.querySelector<HTMLInputElement>(`input[aria-label="layer.${name}"]`)!;
	return { rootNode, select, layer, commit, preview, canvasPointer, open, input, label };
}

function pointer(target: EventTarget, type: string, clientX: number, init: PointerEventInit = {}) {
	act(() => { target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 5, clientX, ...init })); });
}

function slide(dialog: HTMLElement, key: string, number: number) {
	const input = dialog.querySelector<HTMLInputElement>(`input[type="range"][aria-label="layer.picker.${key}"]`)!;
	act(() => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(number));
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

function click(dialog: HTMLElement, key: string) {
	act(() => dialog.querySelector<HTMLButtonElement>(`button[aria-label="layer.picker.${key}"]`)!.click());
}

function escape() {
	act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
}

it("previews HSB and alpha without rounding imported alpha, then confirms once outside the clipped sidebar", () => {
	const { open, commit, preview, canvasPointer } = inspect({ background: "#ff000080" });
	const dialog = open();
	expect(dialog.querySelector('[aria-label="layer.picker.eyedropper"]')).toBeNull();
	expect(preview).not.toHaveBeenCalled();
	slide(dialog, "hue", 120);
	expect(preview).toHaveBeenLastCalledWith({ style: { background: "#00ff0080" } });
	const area = dialog.querySelector<HTMLElement>('[aria-label="layer.picker.shade"]')!;
	area.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
	pointer(area, "pointerdown", 0, { clientY: 0 });
	pointer(area, "pointermove", 100, { clientY: 50 });
	pointer(area, "pointerup", 100, { clientY: 50 });
	expect(canvasPointer).not.toHaveBeenCalled();
	expect(preview).toHaveBeenLastCalledWith({ style: { background: "#00800080" } });
	slide(dialog, "alpha", 0);
	expect(preview).toHaveBeenLastCalledWith({ style: { background: "rgba(0,128,0,0)" } });
	slide(dialog, "alpha", 100);
	expect(commit).not.toHaveBeenCalled();
	click(dialog, "apply");
	expect(commit.mock.calls).toEqual([[{ style: { background: "#008000" } }]]);
	expect(dialog.isConnected).toBe(false);
});

it("drops the preview on Escape, outside press, cancel or selection change without saving", () => {
	const { open, layer, commit, preview, select } = inspect({ background: "rgba(255,0,0,0.00390625)" });
	for (const dismiss of [escape, () => pointer(document.body, "pointerdown", 0), (dialog: HTMLElement) => click(dialog, "cancel"), () => select(shape(1))]) {
		const dialog = open();
		slide(dialog, "hue", 240);
		select(layer);
		expect(preview).toHaveBeenLastCalledWith({ style: { background: "rgba(0,0,255,0.00390625)" } });
		dismiss(dialog);
		expect(dialog.isConnected).toBe(false);
		expect(preview).toHaveBeenLastCalledWith(null);
	}
	expect(commit).not.toHaveBeenCalled();
});

it("does not invent a black base for alpha-only adjustments on mixed colors", () => {
	const { open, select, layer, commit } = inspect({ background: "#abc" });
	select(layer, shape(1, { background: "#def" }));
	const dialog = open();
	expect(dialog.querySelector<HTMLInputElement>('[aria-label="layer.picker.alpha"]')?.disabled).toBe(true);
	slide(dialog, "hue", 205);
	click(dialog, "apply");
	expect(commit).not.toHaveBeenCalled();
});

it("discards invalid typed and mixed shade drafts when the selection changes", () => {
	const { open, select, layer, commit, preview, input } = inspect({ background: "#abc" });
	const field = input("background");
	act(() => {
		field.focus();
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "rgba(1,2,3,1e2)");
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
	expect(field.getAttribute("aria-invalid")).toBe("true");
	expect(preview).toHaveBeenLastCalledWith(null);
	select(layer, shape(1, { background: "#def" }));
	const area = open().querySelector<HTMLElement>('[aria-label="layer.picker.shade"]')!;
	area.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
	pointer(area, "pointerdown", 100, { clientY: 0 });
	expect(preview).toHaveBeenLastCalledWith({ style: { background: "#ff0000" } });
	select(layer);
	expect(preview).toHaveBeenLastCalledWith(null);
	expect(commit).not.toHaveBeenCalled();
});

it("preserves tiny CSS alpha values even when written in exponential notation", () => {
	const { open, commit } = inspect({ background: "rgba(255,0,0,1e-7)" });
	const dialog = open();
	slide(dialog, "hue", 120);
	click(dialog, "apply");
	expect(commit).toHaveBeenCalledWith({ style: { background: "rgba(0,255,0,1e-7)" } });
});

it("ranks and deduplicates whole-frame swatches across fills, stops, text, outlines and shadows, preserving alpha", () => {
	const { open, preview, commit } = inspect({ background: "#333" }, [
		shape(0, { background: "#333" }), shape(1, { color: "#ABC", border: "1px solid #666", outline: "2px dashed #11223380" }),
		shape(2, { background: "linear-gradient(45deg,rgb(170,187,204) 0%,#000 100%)", boxShadow: "0 1px 2px rgba(1,2,3,0.12)" }),
		shape(3, { background: "url(example)", color: "red" }),
	]);
	const dialog = open();
	const swatches = [...dialog.querySelectorAll<HTMLButtonElement>('[aria-label="layer.picker.palette"] button')];
	expect(swatches.map((button) => button.title)).toEqual(["#aabbcc", "#333333", "#666666", "#11223380", "#000000", "rgba(1,2,3,0.12)"]);
	act(() => swatches[3].click());
	expect(preview).toHaveBeenLastCalledWith({ style: { background: "#11223380" } });
	expect(commit).not.toHaveBeenCalled();
	click(dialog, "apply");
	expect(commit).toHaveBeenCalledWith({ style: { background: "#11223380" } });
});

it("keeps eyedropper sampling in the draft and ignores a late result after switching layers", async () => {
	const pending = Promise.withResolvers<{ sRGBHex: string }>();
	const sample = vi.fn().mockResolvedValueOnce({ sRGBHex: "#00ff00" }).mockReturnValueOnce(pending.promise);
	vi.stubGlobal("EyeDropper", class { open = sample; });
	const { open, preview, commit, select } = inspect({ background: "#f008" });
	const dialog = open();
	await act(async () => click(dialog, "eyedropper"));
	expect(preview).toHaveBeenLastCalledWith({ style: { background: "#00ff0088" } });
	click(dialog, "eyedropper");
	select(shape(2));
	await act(async () => pending.resolve({ sRGBHex: "#ff8800" }));
	expect(preview).toHaveBeenLastCalledWith(null);
	expect(commit).not.toHaveBeenCalled();
});

it("scrubs incrementally through modifier changes, previews the current number and commits only on release", () => {
	const { label, input, preview, commit, layer, select } = inspect({ borderRadius: "50%" });
	const width = label("width");
	expect(width).not.toBeNull();
	pointer(width, "pointerdown", 30);
	pointer(width, "pointermove", 38);
	select(layer);
	expect(input("width").value).toBe("128");
	pointer(width, "pointermove", 39, { shiftKey: true });
	pointer(width, "pointermove", 36, { altKey: true });
	expect(preview).toHaveBeenLastCalledWith({ style: { width: 137.7 } });
	expect(commit).not.toHaveBeenCalled();
	pointer(width, "pointerup", 36);
	pointer(width, "lostpointercapture", 36);
	expect(commit.mock.calls).toEqual([[{ style: { width: 137.7 } }]]);
	pointer(label("borderRadius"), "pointerdown", 10);
	pointer(label("borderRadius"), "pointermove", 5);
	expect(preview).toHaveBeenLastCalledWith({ style: { borderRadius: 25 } });
	pointer(label("borderRadius"), "pointercancel", 5);
	expect(input("borderRadius").value).toBe("50%");
});

it("never commits canceled or mixed-value scrubs and ignores pointers from another drag", () => {
	const { label, input, layer, preview, commit, select } = inspect({});
	const x = label("left");
	expect(x).not.toBeNull();
	for (const cancel of ["pointercancel", "lostpointercapture", "Escape", "blur"]) {
		pointer(x, "pointerdown", 20);
		pointer(x, "pointermove", 25);
		pointer(x, "pointerup", 25, { pointerId: 4 });
		expect(preview).toHaveBeenLastCalledWith({ style: { left: 25 } });
		if (cancel === "Escape") escape();
		else if (cancel === "blur") act(() => { window.dispatchEvent(new Event("blur")); });
		else pointer(x, cancel, 25);
		pointer(x, "pointerup", 25);
		expect(preview).toHaveBeenLastCalledWith(null);
		expect(input("left").value).toBe("20");
	}
	select(layer, shape(1, { left: 90 }));
	expect(label("left")).toBeNull();
	expect(commit).not.toHaveBeenCalled();
});

it("reorders paints at the indicated insertion edge, ignoring external, cross-stack and no-op drops", () => {
	const { rootNode, commit } = inspect({ background: "linear-gradient(90deg,#123,#456),#abc", boxShadow: "0 1px 3px #111,0 2px 6px #222" });
	const transfer = new DataTransfer();
	const handles = (kind: string) => rootNode.querySelectorAll<HTMLButtonElement>(`button[aria-label="layer.reorder${kind}"]`);
	const drag = (target: HTMLElement, type: string, clientY: number) => act(() => {
		const event = new MouseEvent(type, { bubbles: true, clientY, cancelable: true });
		Object.defineProperty(event, "dataTransfer", { value: transfer });
		target.dispatchEvent(event);
	});
	const fills = handles("Fill"), shadows = handles("Shadow");
	expect(fills).toHaveLength(2);
	expect(shadows).toHaveLength(2);
	drag(fills[0], "drop", -1);
	drag(fills[0], "dragstart", 1);
	drag(shadows[1], "drop", 1);
	drag(fills[1], "drop", -1);
	expect(commit).not.toHaveBeenCalled();
	drag(fills[0], "dragstart", 1);
	drag(fills[1], "dragover", 1);
	expect(rootNode.querySelector("[data-insertion]")).not.toBeNull();
	drag(fills[1], "drop", 1);
	expect(rootNode.querySelector("[data-insertion]")).toBeNull();
	expect(parseFills(commit.mock.calls[0][0].style.background)).toMatchObject([{ color: "#abc" }, { kind: "linear", angle: 90 }]);
	drag(shadows[1], "dragstart", 1);
	drag(shadows[0], "drop", -1);
	expect(parseShadows(commit.mock.calls[1][0].style.boxShadow)?.map((shadow) => shadow.blur)).toEqual([6, 3]);
	expect(commit).toHaveBeenCalledTimes(2);
});
