import { afterEach, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { moonvyFrame } from "@shared/design/moonvyLayers";
import { LayerEditor, type LayerEditorProps } from "../src/canvas/LayerEditor";

vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const { notify } = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../src/plugin-context", () => ({ notify }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const source = moonvyFrame({
	title: "找车", width: 750, height: 1547, original: "original.png", slices: new Map(),
	genome: { pages: [{ isFrame: true, children: [
		{ type: "layer", rect: { x: 210, y: 401, w: 330, h: 68 }, borderRadius: 34, fills: [{ type: "color", color: { r: 0, g: 123, b: 255 } }] },
		{ type: "text", rect: { x: 300, y: 420, w: 150, h: 30 }, textbox: { text: "立即查询", fontSize: 25 } },
	] }] },
}).source;

const cleanups: Array<() => void> = [];
afterEach(() => {
	for (const dispose of cleanups.splice(0)) dispose();
	notify.mockClear();
});

async function mount(initial = source, slowSave?: Promise<boolean>) {
	let file = initial;
	const host = document.createElement("div");
	const world = document.createElement("div");
	document.body.append(host, world);
	const root = createRoot(host);
	cleanups.push(() => { act(() => root.unmount()); host.remove(); world.remove(); });
	const saveLayerEdit = vi.fn(async (_: string, before: string, after: string) => {
		if (slowSave) return slowSave;
		if (before !== file) return false;
		file = after;
		return true;
	});
	const previewLayer = vi.fn();
	const props: LayerEditorProps = {
		frame: { id: "home", file: "frames/home.tsx", title: "找车", x: 0, y: 0, width: 750, height: 1547, meta: { title: "找车", width: 750, height: 1547 } },
		session: { readFrameSource: async () => file, saveLayerEdit },
		bridge: { previewLayer },
		view: { worldRef: { current: world }, containerRef: { current: host }, viewportRef: { current: { x: 0, y: 0, zoom: 0.5 } }, sizeRef: { current: { width: 1280, height: 900 } }, commitViewport: vi.fn() },
		panActive: false, revision: 0, onClose: vi.fn(),
	};
	const render = (revision: number) => act(async () => { root.render(<LayerEditor {...props} revision={revision} />); });
	await render(0);
	const row = (index: number) => host.querySelector<HTMLButtonElement>(`[data-layer-row="${index}"]`)!;
	return { host, world, row, saveLayerEdit, previewLayer, read: () => file, external: (value: string) => { file = value; }, render, close: () => act(() => root.render(null)) };
}

function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
	act(() => {
		const proto = input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
		Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

it("previews, cancels and commits a selected text field, then follows undo or an external revision", async () => {
	const { host, row, previewLayer, saveLayerEdit, read, external, render } = await mount();
	expect(row(1).textContent).toContain("立即查询");
	act(() => row(1).click());
	const field = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="layer.text"]')!;
	act(() => field.focus());
	type(field, "取消");
	expect(previewLayer).toHaveBeenCalledWith("home", expect.objectContaining({ index: 1, text: "取消" }));
	act(() => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
	expect(saveLayerEdit).not.toHaveBeenCalled();
	act(() => field.focus());
	type(field, "找车 <A>");
	await act(async () => field.blur());
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(read()).toContain("找车 ");
	expect(read()).not.toContain("立即查询");
	expect(row(1).textContent).toContain("找车 <A>");
	external(source);
	await render(1);
	expect(row(1).textContent).toContain("立即查询");
});

it("drags at the current zoom, saves once on release, and double-clicks to edit text on the canvas", async () => {
	const { world, read, saveLayerEdit } = await mount();
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	function pointer(type: string, clientX: number) {
		const event = new PointerEvent(type, { bubbles: true, pointerId: 1, clientX, clientY: 215, button: 0, buttons: 1 });
		surface.dispatchEvent(event);
	}
	act(() => pointer("pointerdown", 156));
	act(() => pointer("pointermove", 162));
	expect(saveLayerEdit).not.toHaveBeenCalled();
	await act(async () => pointer("pointerup", 162));
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(read()).toMatch(/"left"\s*:\s*312/);
	act(() => { surface.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 163, clientY: 215 })); });
	const field = world.querySelector<HTMLTextAreaElement>("textarea")!;
	type(field, "重新找车");
	await act(async () => field.blur());
	expect(read()).toContain("重新找车");
});

it("protects locked layers, supports visibility and refuses a stale edit without overwriting external text", async () => {
	const { host, row, saveLayerEdit, read, external } = await mount();
	act(() => row(0).click());
	const lock = row(0).parentElement!.querySelector<HTMLButtonElement>('[aria-label="layer.lock"]')!;
	act(() => lock.click());
	expect(host.querySelector('input[aria-label="layer.width"]:enabled')).toBeNull();
	act(() => lock.click());
	await act(async () => { row(0).parentElement!.querySelector<HTMLButtonElement>('[aria-label="layer.hide"]')!.click(); });
	expect(read()).toContain("hidden");
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	act(() => row(1).click());
	const field = host.querySelector<HTMLInputElement>('input[aria-label="layer.width"]')!;
	act(() => field.focus());
	type(field, "321");
	external(source.replace("立即查询", "外部更新"));
	await act(async () => field.blur());
	expect(notify).toHaveBeenCalledWith(expect.objectContaining({ message: "layer.conflict" }));
	expect(read()).toContain("外部更新");
	expect(row(1).textContent).toContain("外部更新");
});

it("does not expose editing handles for a flattened image", async () => {
	const { world, host, saveLayerEdit } = await mount(moonvyFrame({ title: "原图", width: 750, height: 1547, original: "original.png", slices: new Map(), genome: null }).source);
	expect(host.textContent).toContain("layer.unsupported");
	expect(world.querySelector("[data-layer-surface]")).toBeNull();
	expect(saveLayerEdit).not.toHaveBeenCalled();
});

it("reports failed pending writes even after leaving the layer tool", async () => {
	const { promise, reject } = Promise.withResolvers<boolean>();
	const { row, close } = await mount(source, promise);
	act(() => row(0).parentElement!.querySelector<HTMLButtonElement>('[aria-label="layer.hide"]')!.click());
	close();
	await act(async () => reject(new Error("Disk full")));
	expect(notify).toHaveBeenCalledWith(expect.objectContaining({ message: "layer.failed" }));
});

it("settles Enter once even when Chromium does not dispatch blur, never during composition", async () => {
	const { host, row, read, saveLayerEdit } = await mount();
	act(() => row(0).click());
	const field = host.querySelector<HTMLInputElement>('input[aria-label="layer.background"]')!;
	act(() => field.focus());
	field.blur = vi.fn();
	type(field, "#ee5533");
	const enter = (composing: boolean) => field.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", isComposing: composing }));
	act(() => { enter(true); });
	expect(saveLayerEdit).not.toHaveBeenCalled();
	await act(async () => { enter(false); });
	expect(read()).toContain("#ee5533");
	act(() => { field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
	expect(saveLayerEdit).toHaveBeenCalledOnce();
});

it("keeps the system color picker draft across renders and commits only its final change", async () => {
	const { host, row, read, saveLayerEdit, previewLayer } = await mount();
	act(() => row(0).click());
	const picker = host.querySelector<HTMLInputElement>('input[type="color"]')!;
	type(picker, "#abcdef");
	type(picker, "#cc3355");
	expect(picker.value).toBe("#cc3355");
	expect(previewLayer).toHaveBeenLastCalledWith("home", expect.objectContaining({ style: { background: "#cc3355" } }));
	expect(saveLayerEdit).not.toHaveBeenCalled();
	await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(read()).toContain("#cc3355");
});
