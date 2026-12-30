import { afterEach, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { moonvyFrame } from "@shared/design/moonvyLayers";
import { LayerEditor, type LayerEditorProps } from "../src/canvas/LayerEditor";
import { LayerLocks } from "../src/canvas/layer-locks";
import { parseLayers } from "../src/vetd/layer-source";
import { elementRules, type ElementLayer } from "@design-engine/src/element-styles";
import { createLayerPreview } from "@design-engine/src/layer-preview";
import type { LayerRemap, LayerTransition } from "../src/vetd/layer-remap";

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

async function mount(initial = source, slowSave?: Promise<boolean>, unmeasured: boolean | "hidden" = false, importImage?: LayerEditorProps["importImage"], elements: ElementLayer[] = []) {
	let file = initial;
	const host = document.createElement("div");
	const world = document.createElement("div");
	document.body.append(host, world);
	const root = createRoot(host);
	cleanups.push(() => { act(() => root.unmount()); host.remove(); world.remove(); });
	const saveLayerEdit = vi.fn(async (_: string, before: string, after: string, _options?: { transition?: LayerTransition; nudge?: readonly number[] }) => {
		if (slowSave) return slowSave;
		if (before !== file) return false;
		file = after;
		return true;
	});
	const previewLayer = vi.fn();
	let onReplay: ((id: string, before: string, after: string, remap?: LayerRemap) => void) | undefined;
	const replay = (next: string, before = file, remap?: LayerRemap) => act(() => {
		file = next;
		onReplay?.("home", before, next, remap);
	});
	const props: LayerEditorProps = {
		frame: { id: "home", file: "frames/home.tsx", title: "找车", x: 0, y: 0, width: 750, height: 1547, meta: { title: "找车", width: 750, height: 1547 } },
		session: { readFrameSource: async () => file, saveLayerEdit, onLayerReplay: (listener) => {
			onReplay = listener;
			return { dispose: () => { onReplay = undefined; } };
		} },
		bridge: { previewLayer, readElementLayers: vi.fn(async () => elements), previewElementStyle: vi.fn() },
		view: { worldRef: { current: world }, containerRef: { current: host }, viewportRef: { current: { x: 0, y: 0, zoom: 0.5 } }, sizeRef: { current: { width: 1280, height: 900 } }, commitViewport: vi.fn(), zoomBy: vi.fn() },
		panActive: false, handActive: false, onHandChange: vi.fn(), onEditStart: vi.fn(), revision: 0, onClose: vi.fn(), onReferences: vi.fn(), dock: host, importImage, fitRef: { current: null }, locks: new LayerLocks(),
	};
	if (unmeasured) {
		props.view.sizeRef.current = { width: 0, height: 0 };
		if (unmeasured !== "hidden") Object.defineProperties(host, { clientWidth: { value: 1200 }, clientHeight: { value: 900 } });
	}
	function Harness({ id, revision }: { id: string; revision: number }) {
		const [hand, setHand] = useState(false);
		return <LayerEditor key={id} {...props} frame={{ ...props.frame, id }} revision={revision}
			handActive={hand} onHandChange={setHand} panActive={hand || props.panActive} />;
	}
	const render = (revision: number, id = "home") => act(async () => { root.render(<Harness id={id} revision={revision} />); });
	await render(0);
	const row = (index: number) => host.querySelector<HTMLButtonElement>(`[data-layer-row="${index}"]`)!;
	return { host, world, props, row, saveLayerEdit, previewLayer, view: props.view, fit: () => props.fitRef?.current?.(), read: () => file, replay, external: (value: string) => { file = value; }, render, close: () => act(() => root.render(null)) };
}

it("fits a background canvas before its first ResizeObserver notification", async () => {
	const { view } = await mount(source, undefined, true);
	expect(view.commitViewport).toHaveBeenCalledWith(expect.objectContaining({ zoom: 732 / 1547, y: 80 }));
});

it("fits once at the first usable compact size and never resets a manual pan/zoom until requested", async () => {
	const observers = new Set<ResizeObserverCallback>();
	vi.stubGlobal("ResizeObserver", class {
		constructor(private callback: ResizeObserverCallback) {}
		observe() { observers.add(this.callback); }
		disconnect() { observers.delete(this.callback); }
	});
	try {
		const { host, view, fit } = await mount(source, undefined, "hidden");
		const resize = (width: number) => act(() => {
			view.sizeRef.current = { width, height: 900 };
			for (const callback of [...observers]) callback([{ contentRect: new DOMRect(0, 0, width, 900) } as ResizeObserverEntry], {} as ResizeObserver);
		});
		expect(view.commitViewport).not.toHaveBeenCalled();
		resize(720);
		const commit = vi.mocked(view.commitViewport);
		expect(commit).toHaveBeenCalledOnce();
		const initial = commit.mock.calls[0][0];
		expect(initial.x + 375 * initial.zoom).toBeCloseTo((216 + 720 - 12) / 2);
		view.viewportRef.current = { zoom: 2.5, x: 432, y: -183 };
		await pressButton(host, "properties");
		resize(1280);
		await pressButton(host, "collapse");
		resize(1100);
		expect(commit).toHaveBeenCalledOnce();
		fit();
		expect(commit).toHaveBeenCalledTimes(2);
		const reset = commit.mock.calls[1][0];
		expect(reset.x + 375 * reset.zoom).toBeCloseTo((12 + 1100 - 288) / 2);
	} finally {
		vi.unstubAllGlobals();
	}
});

function contextMenu(el: HTMLElement, x = 155, y = 215) {
	act(() => { el.dispatchEvent(new MouseEvent("contextmenu", { clientX: x, clientY: y, button: 2, bubbles: true, cancelable: true })); });
	return (name: string) => document.querySelector<HTMLButtonElement>(`[role="menuitem"][aria-label="layer.${name}"]`)!;
}

it("shares the full canvas/list context menu, retains the group and moves all its members in one edit", async () => {
	const { host, world, row, read, saveLayerEdit } = await mount();
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	act(() => row(0).click());
	const item = contextMenu(surface);
	expect(row(1).getAttribute("aria-pressed")).toBe("true");
	expect(row(0).getAttribute("aria-pressed")).toBe("false");
	for (const name of ["copy", "paste", "duplicate", "copyStyle", "pasteStyle", "front", "raise", "lower", "back", "hide", "lock", "rename", "delete"]) expect(item(name), name).not.toBeNull();
	expect(item("paste").disabled).toBe(true);
	act(() => item("copy").click());
	contextMenu(row(0));
	await act(async () => item("paste").click());
	expect(parseLayers(read())[2].style.left).toBe(316);
	act(() => row(0).click());
	act(() => { row(1).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); });
	contextMenu(surface, 125, 215);
	expect(item("rename").disabled).toBe(true);
	await act(async () => item("front").click());
	expect(parseLayers(read()).map((l) => l.style.left)).toEqual([316, 210, 300]);
	expect(saveLayerEdit).toHaveBeenCalledTimes(2);
	expect(saveLayerEdit.mock.lastCall?.[3]?.transition?.forward.select).toEqual([1, 2]);
	contextMenu(row(1));
	await act(async () => item("duplicate").click());
	expect(parseLayers(read()).map((l) => l.style.left)).toEqual([316, 210, 300, 210, 300]);
	expect(host.querySelectorAll('[data-layer-row][aria-pressed="true"]')).toHaveLength(2);
	contextMenu(surface, 125, 215);
	await act(async () => item("delete").click());
	expect(parseLayers(read())).toHaveLength(3);
});

it("opens on locked hits for unlock, supports rename even with a collapsed list and drops stale menus", async () => {
	const { host, world, row, read, external, render, saveLayerEdit } = await mount();
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	const item = contextMenu(row(1));
	act(() => item("lock").click());
	contextMenu(surface);
	expect(item("delete")?.disabled).toBe(true);
	act(() => item("unlock").click());
	await pressButton(host, "collapse");
	contextMenu(surface);
	act(() => item("rename").click());
	await enterField(fieldOf(document.body, "rename"), "新名字");
	expect(parseLayers(read())[1].name).toBe("新名字");
	contextMenu(surface);
	await command(item("copy"), "Escape");
	expect(item("delete")).toBeNull();
	contextMenu(surface);
	external(source);
	await render(1);
	expect(item("delete")).toBeNull();
	expect(saveLayerEdit).toHaveBeenCalledOnce();
});

it.each([[20, 20, 1], [155, 215, 0]])("settles a color on a blank press, not a change of layer (%i,%i)", async (clientX, clientY, saves) => {
	const { host, world, row, read, saveLayerEdit } = await mount();
	act(() => row(0).click());
	await pressButton(host, "pickColor");
	type(fieldOf(document.body, "picker.hue"), "120");
	expect(read()).toBe(source);
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	for (const event of ["pointerdown", "pointerup"]) await act(async () => {
		surface.dispatchEvent(new PointerEvent(event, { clientX, clientY, button: 0, pointerId: 7, bubbles: true }));
	});
	expect(saveLayerEdit).toHaveBeenCalledTimes(saves);
	expect(document.querySelector("[role=dialog][data-layer-menu]")).toBeNull();
	expect(row(1).getAttribute("aria-pressed")).toBe(saves ? "false" : "true");
	if (saves) expect(parseLayers(read())[0].style.background).not.toBe("rgb(0,123,255)");
	else expect(read()).toBe(source);
});

it.each(["right-click", "outside-marquee", "outside-click"])("settles picker after determining the actual canvas action: %s", async (mode) => {
	const { host, world, row, saveLayerEdit } = await mount();
	act(() => row(0).click());
	await pressButton(host, "pickColor");
	type(fieldOf(document.body, "picker.hue"), "120");
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	host.dataset.layerBackdrop = "";
	host.setPointerCapture = vi.fn();
	const point = (el: HTMLElement, type: string, clientX: number, clientY: number, button = 0) => act(async () => {
		el.dispatchEvent(new PointerEvent(type, { clientX, clientY, button, pointerId: 8, bubbles: true, cancelable: true }));
	});
	if (mode === "right-click") {
		await point(surface, "pointerdown", 155, 215, 2);
		contextMenu(surface);
		expect(row(1).getAttribute("aria-pressed")).toBe("true");
	} else {
		await point(host, "pointerdown", -10, -10);
		if (mode === "outside-click") await point(host, "pointerup", -10, -10);
		else {
			await point(host, "pointerup", 250, 230);
			expect(row(1).getAttribute("aria-pressed")).toBe("true");
		}
	}
	expect(saveLayerEdit).toHaveBeenCalledTimes(mode === "outside-click" ? 1 : 0);
	expect(document.querySelector("[role=dialog][data-layer-menu]")).toBeNull();
});

function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
	act(() => {
		const proto = input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
		Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

async function command(el: HTMLElement, key: string, init: KeyboardEventInit = {}) {
	await act(async () => { el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })); });
}

it("selects only visible unlocked layers and leaves text input alone", async () => {
	const extra = ["opacity:0", "visibility:'hidden'", "display:'none'", "opacity:0.4", "opacity:1"].map((v) =>
		`<div style={{position:'absolute',left:10,top:20,width:30,height:40,${v}}} />`).join("\n");
	const end = source.lastIndexOf("</div>");
	const frame = `${source.slice(0, end)}${extra}\n${source.slice(end)}`;
	expect(parseLayers(frame)).toHaveLength(7);
	const { host, row, saveLayerEdit } = await mount(frame);
	act(() => row(1).click());
	await command(host, "l", { ctrlKey: true, shiftKey: true });
	const selected = () => Array.from(host.querySelectorAll<HTMLElement>('[data-layer-row][aria-pressed="true"]'), (el) => el.dataset.layerRow);
	await command(fieldOf(host, "search"), "a", { metaKey: true });
	expect(selected()).toEqual(["1"]);
	await command(host, "a", { metaKey: true });
	expect(selected()).toEqual(["6", "5", "0"]);
	expect(saveLayerEdit).not.toHaveBeenCalled();
});

it("pastes at successive 16px offsets and resets on copy or a different frame", async () => {
	const { host, row, read, render, external, saveLayerEdit } = await mount();
	act(() => row(1).click());
	const mod = { metaKey: true };
	await command(host, "c", mod);
	for (const n of [1, 2, 3]) {
		await command(host, "v", mod);
		const added = parseLayers(read()).at(-1)!;
		expect(added.style).toMatchObject({ left: 300 + n * 16, top: 420 + n * 16 });
		expect(added.text).toBe("立即查询");
	}
	expect(saveLayerEdit).toHaveBeenCalledTimes(3);
	external(source);
	await render(1, "routes");
	await command(host, "v", mod);
	expect(parseLayers(read()).at(-1)?.style).toMatchObject({ left: 316, top: 436 });
	act(() => row(0).click());
	await command(host, "c", mod);
	await command(host, "v", mod);
	expect(parseLayers(read()).at(-1)?.style).toMatchObject({ left: 226, top: 417 });
});

it("centers actual, frame and selection zoom inside panels, and keeps references accessible", async () => {
	const { host, row, props, view, render, saveLayerEdit } = await mount();
	props.frame.x = 800; props.frame.y = -170;
	await render(1);
	const commit = vi.mocked(view.commitViewport);
	commit.mockClear();
	const mod = { ctrlKey: true };
	await command(host, "2", mod);
	await command(fieldOf(host, "search"), "0", mod);
	expect(commit).not.toHaveBeenCalled();
	await command(host, "0", mod);
	expect(commit.mock.lastCall?.[0]).toEqual({ zoom: 1, x: 612 - 800 - 375, y: 446 + 170 - 1547 / 2 });
	await command(host, "1", mod);
	expect(commit.mock.lastCall?.[0].zoom).toBeCloseTo(732 / 1547);
	act(() => row(1).click());
	await command(host, "2", mod);
	expect(commit.mock.lastCall?.[0]).toEqual({ zoom: 4, x: 612 - 4 * (800 + 375), y: 446 - 4 * (-170 + 435) });
	await command(host, "=", mod);
	await command(host, "-", mod);
	expect(vi.mocked(view.zoomBy).mock.calls).toEqual([[1], [-1]]);
	await pressButton(host, "collapse");
	await pressButton(host, "references");
	expect(props.onReferences).toHaveBeenCalledWith(true);
	expect(saveLayerEdit).not.toHaveBeenCalled();
});

it("retains locks by frame, following local edits but dropping external edits even while away", async () => {
	const { host, row, render, external, read, props } = await mount();
	const locked = () => !!row(0).parentElement?.querySelector('[aria-label="layer.unlock"]');
	act(() => row(0).click());
	await command(host, "l", { ctrlKey: true, shiftKey: true });
	act(() => row(1).click());
	await command(row(1), "ArrowLeft");
	const edited = read();
	await render(1, "other");
	expect(locked()).toBe(false);
	await render(2);
	expect(locked()).toBe(true);
	await render(3, "other");
	external(edited.replace("立即查询", "外部更新"));
	await render(4);
	expect(locked()).toBe(false);
	external(edited);
	await render(5);
	expect(locked()).toBe(false);
	act(() => row(0).click());
	await command(host, "l", { ctrlKey: true, shiftKey: true });
	props.locks = new LayerLocks();
	await render(6, "other"); await render(7);
	expect(locked()).toBe(false);
});

it("rechecks disk after the newly mounted iframe paints, even when its HMR event was missed", async () => {
	const { props, host, row, external, render, saveLayerEdit } = await mount();
	const locked = () => !!row(0).parentElement?.querySelector('[aria-label="layer.unlock"]');
	act(() => row(0).click());
	await command(host, "l", { ctrlKey: true, shiftKey: true });
	props.paintTick = 1;
	await render(0);
	expect(locked()).toBe(true);
	expect(row(0).getAttribute("aria-pressed")).toBe("true");
	external(source.replace("立即查询", "首帧期间改稿"));
	props.paintTick = 2;
	await render(0);
	expect(row(1).textContent).toContain("首帧期间改稿");
	expect(locked()).toBe(false);
	expect(row(0).getAttribute("aria-pressed")).toBe("false");
	expect(saveLayerEdit).not.toHaveBeenCalled();
});

it.each([false, true])("starts typing in a new text layer and never reopens it on replay (drag=%s)", async (drag) => {
	const empty = `export default () => <div style={{position:'relative'}}></div>`;
	const { host, world, row, read, saveLayerEdit, replay, previewLayer } = await mount(empty);
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	const point = (type: string, x: number, y: number) => act(async () => {
		surface.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 5, bubbles: true }));
	});
	await command(host, "t");
	await point("pointerdown", 41, 53);
	await point("pointerup", drag ? 260 : 41, drag ? 124 : 53);
	const created = read();
	const input = surface.querySelector("textarea")!;
	expect(input).not.toBeNull();
	expect(document.activeElement).toBe(input);
	expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
	expect(row(0).getAttribute("aria-pressed")).toBe("true");
	act(() => {
		Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "新文案");
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	expect(previewLayer).toHaveBeenLastCalledWith("home", expect.objectContaining({ text: "新文案", index: 0 }));
	expect(read()).toBe(created);
	await command(input, "Enter");
	expect(parseLayers(read())[0].text).toBe("新文案");
	expect(document.activeElement).toBe(surface);
	const mapping = saveLayerEdit.mock.calls[0][3]!.transition!;
	replay(created); replay(empty, created, mapping.backward); replay(created, empty, mapping.forward);
	expect(surface.querySelector("textarea")).toBeNull();
	expect(saveLayerEdit).toHaveBeenCalledTimes(2);
});

it("keeps mixed stacks intact unless an explicit validated replacement is submitted", async () => {
	const stacked = source.replace("rgb(0,123,255)", "linear-gradient(90deg,#111,#333)")
		.replace('"borderRadius":34', '"borderRadius":34,"boxShadow":"0 1px 2px #111","outline":"2px dashed #111"');
	const { host, row, read, saveLayerEdit } = await mount(stacked);
	act(() => row(0).click());
	act(() => { row(1).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); });
	expect(fieldOf(host, "fill").placeholder).toBe("layer.mixed");
	await enterField(fieldOf(host, "fill"), "url(x)");
	expect(read()).toBe(stacked);
	await enterField(fieldOf(host, "fill"), "#ffeecc");
	await enterField(fieldOf(host, "shadow"), "0 0 4px #fff");
	await enterField(fieldOf(host, "stroke"), "2px solid #000");
	for (const item of parseLayers(read())) {
		expect(item.style).toMatchObject({ background: "#ffeecc", boxShadow: "0 0 4px #fff", outline: "none", border: "2px solid #000", boxSizing: "border-box" });
	}
	expect(saveLayerEdit).toHaveBeenCalledTimes(3);
});

it("edits effects, preserves per-layer flips when assigning an angle and tags only arrow nudges", async () => {
	const { host, world, row, read, saveLayerEdit, previewLayer } = await mount();
	act(() => row(0).click());
	await pressButton(host, "flipX");
	expect(parseLayers(read())[0].style.transform).toBe("scaleX(-1)");
	act(() => { row(1).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); });
	await enterField(fieldOf(host, "rotation"), "30");
	expect(parseLayers(read()).map(({ style }) => style.transform)).toEqual(["rotate(30deg) scaleX(-1)", "rotate(30deg)"]);
	expect(saveLayerEdit).toHaveBeenCalledTimes(2);
	const blur = fieldOf(host, "layerBlur");
	type(blur, "4.5");
	expect(previewLayer.mock.lastCall?.[1]).toMatchObject([{ style: { filter: "blur(4.5px)" } }, { style: { filter: "blur(4.5px)" } }]);
	await command(blur, "Enter");
	await enterField(fieldOf(host, "backgroundBlur"), "3");
	selectValue(host, "mixBlendMode", "multiply");
	selectValue(host, "overflow", "hidden");
	for (const { style } of parseLayers(read())) expect(style).toMatchObject({ filter: "blur(4.5px)", backdropFilter: "blur(3px)", mixBlendMode: "multiply", overflow: "hidden" });
	expect(saveLayerEdit.mock.lastCall?.[3]?.nudge).toBeUndefined();
	await command(world.querySelector<HTMLElement>("[data-layer-surface]")!, "ArrowRight");
	expect(saveLayerEdit.mock.lastCall?.[3]?.nudge).toEqual([0, 1]);
});

function selectValue(host: HTMLElement, name: string, value: string) {
	const el = host.querySelector<HTMLSelectElement>(`select[aria-label="layer.${name}"]`)!;
	act(() => { el.value = value; el.dispatchEvent(new Event("change", { bubbles: true })); });
}

it("copies appearance without moving a text layer, changing its content or using the layer clipboard", async () => {
	const { host, row, read, saveLayerEdit } = await mount();
	act(() => row(0).click());
	await command(host, "ç", { code: "KeyC", altKey: true, metaKey: true });
	act(() => row(1).click());
	await command(host, "v", { altKey: true, metaKey: true });
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(parseLayers(read())[1]).toMatchObject({ text: "立即查询", style: { left: 300, top: 420, width: 150, height: 30, borderRadius: 34, background: "rgb(0,123,255)" } });
	await command(host, "v", { metaKey: true });
	expect(parseLayers(read())).toHaveLength(2);
});

it("fits and replaces only a selected local image and drops late import results after switching selection", async () => {
	const frame = `import image0 from '../assets/moonvy-1.png';\nexport default () => <div style={{position:'relative'}}>${[0, 20].map((left) => `<img src={image0} style={{position:'absolute',left:${left},top:0,width:40,height:20}} />`).join("")}</div>`;
	const next = `assets/image-${"a".repeat(64)}.png`;
	const delayed = Promise.withResolvers<string>();
	const upload = vi.fn().mockResolvedValueOnce(next).mockReturnValueOnce(delayed.promise);
	const { host, row, read, saveLayerEdit } = await mount(frame, undefined, false, upload);
	act(() => row(0).click());
	selectValue(host, "objectFit", "contain");
	expect(parseLayers(read())[0].style.objectFit).toBe("contain");
	const choose = () => {
		const input = host.querySelector<HTMLInputElement>('input[aria-label="layer.replaceImage"]')!;
		Object.defineProperty(input, "files", { configurable: true, value: [new File(["data"], "other.png")] });
		input.dispatchEvent(new Event("change", { bubbles: true }));
	};
	await act(async () => choose());
	expect(read()).toContain(next);
	expect(read().match(/src=\{image0\}/g)).toHaveLength(1);
	expect(parseLayers(read())[0].style).toMatchObject({ objectFit: "contain", width: 40, height: 20 });
	act(choose);
	act(() => row(1).click());
	await act(async () => delayed.resolve(`assets/image-${"c".repeat(64)}.png`));
	expect(upload.mock.calls[1][2]()).toBe(false);
	expect(saveLayerEdit).toHaveBeenCalledTimes(2);
});

it("Shift selects a layer range, previews mixed values together and saves a single atomic edit", async () => {
	const { host, row, read, saveLayerEdit, previewLayer, replay } = await mount();
	act(() => row(0).click());
	act(() => { row(1).dispatchEvent(new MouseEvent("click", { shiftKey: true, bubbles: true })); });
	expect(host.querySelectorAll('[data-layer-row][aria-pressed="true"]')).toHaveLength(2);
	const input = fieldOf(host, "width");
	expect(input.value).toBe("");
	expect(input.placeholder).toBe("layer.mixed");
	type(input, "200");
	expect(previewLayer).toHaveBeenLastCalledWith("home", [
		expect.objectContaining({ index: 0, style: { width: 200 } }), expect.objectContaining({ index: 1, style: { width: 200 } }),
	]);
	expect(saveLayerEdit).not.toHaveBeenCalled();
	await command(input, "Enter");
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(parseLayers(read()).map(({ style }) => style.width)).toEqual([200, 200]);
	replay(source);
	expect(fieldOf(host, "width").placeholder).toBe("layer.mixed");
	await command(host, "d", { ctrlKey: true });
	expect(parseLayers(read())).toHaveLength(4);
	expect(host.querySelectorAll('[data-layer-row][aria-pressed="true"]')).toHaveLength(2);
	expect(saveLayerEdit).toHaveBeenCalledTimes(2);
});

it("keeps a locked layer attached to its content when reordering, undoing and deleting", async () => {
	const { host, row, read, saveLayerEdit, replay } = await mount();
	act(() => row(0).click());
	await command(host, "l", { metaKey: true, shiftKey: true });
	await command(host, "Delete");
	expect(saveLayerEdit).not.toHaveBeenCalled();
	act(() => row(1).click());
	await command(host, "[");
	expect(parseLayers(read())[0].text).toBe("立即查询");
	const moved = read();
	const mapping = saveLayerEdit.mock.calls[0][3]!.transition!;
	const locked = (i: number) => !!row(i).parentElement!.querySelector('[aria-label="layer.unlock"]');
	expect(locked(1)).toBe(true);
	expect(row(0).getAttribute("aria-pressed")).toBe("true");
	replay(source, moved, mapping.backward);
	expect(locked(0)).toBe(true);
	expect(row(1).getAttribute("aria-pressed")).toBe("true");
	replay(moved, source, mapping.forward);
	await command(host, "Backspace");
	expect(parseLayers(read())).toHaveLength(1);
	expect(locked(0)).toBe(true);
});

it("searches and renames without handling control keys typed in inputs, pastes a copy snapshot", async () => {
	const { host, row, read, saveLayerEdit } = await mount();
	act(() => row(1).click());
	await command(host, "c", { ctrlKey: true });
	act(() => { row(1).dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
	const rename = fieldOf(host, "rename");
	type(rename, "主标题");
	await command(rename, "Delete");
	expect(saveLayerEdit).not.toHaveBeenCalled();
	await command(rename, "Enter");
	expect(row(1).textContent).toContain("主标题");
	const search = fieldOf(host, "search");
	type(search, "查");
	expect(row(0)).toBeNull();
	expect(row(1).textContent).toContain("主标题");
	type(search, "");
	await command(host, "v", { ctrlKey: true });
	expect(row(2).textContent).toContain("立即查询");
	await command(host, "d", { metaKey: true });
	expect(parseLayers(read())).toHaveLength(4);
	expect(parseLayers(read())[3].style).toEqual(parseLayers(read())[2].style);
	expect(row(3).getAttribute("aria-pressed")).toBe("true");
	act(() => { row(3).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
	const remove = document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="layer.delete"]');
	expect(remove).not.toBeNull();
	await act(async () => remove!.click());
	expect(parseLayers(read())).toHaveLength(3);
});

it("nudges from the focused list row and does not hijack arrows on form controls", async () => {
	const { host, row, read, saveLayerEdit } = await mount();
	act(() => { row(0).focus(); row(0).click(); });
	await command(row(0), "ArrowLeft", { shiftKey: true });
	expect(parseLayers(read())[0].style.left).toBe(200);
	expect(saveLayerEdit.mock.lastCall?.[3]?.nudge).toEqual([0]);
	await command(fieldOf(host, "search"), "ArrowLeft");
	expect(saveLayerEdit).toHaveBeenCalledOnce();
});

it("uses the validated image only in the design revision from which it was picked", async () => {
	const delayed = Promise.withResolvers<string>();
	let valid: (() => boolean) | undefined;
	const { host, external, render, saveLayerEdit } = await mount(source, undefined, false, async (_, __, current) => {
		valid = current;
		return delayed.promise;
	});
	const input = host.querySelector<HTMLInputElement>('input[aria-label="layer.importImage"]')!;
	Object.defineProperty(input, "files", { value: [new File(["data"], "test.png")] });
	act(() => { input.dispatchEvent(new Event("change", { bubbles: true })); });
	expect(valid?.()).toBe(true);
	external(source.replace("立即查询", "外部内容"));
	await render(1);
	await act(async () => delayed.resolve(`assets/image-${"1".repeat(64)}.png`));
	expect(valid?.()).toBe(false);
	expect(saveLayerEdit).not.toHaveBeenCalled();
	expect(host.querySelector('[data-layer-tool="image"]')?.getAttribute("aria-pressed")).toBe("false");
});

it("drops a layer above another with a visible insertion mark, ignoring external drops", async () => {
	const { host, row, read, saveLayerEdit } = await mount();
	const dataTransfer = new DataTransfer();
	const drag = (i: number, type: string) => act(async () => {
		// happy-dom's DragEvent drops both MouseEvent coordinates and dataTransfer.
		const event = new MouseEvent(type, { clientY: -1, bubbles: true, cancelable: true });
		Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
		row(i).dispatchEvent(event);
	});
	await drag(1, "drop");
	expect(saveLayerEdit).not.toHaveBeenCalled();
	await drag(0, "dragstart");
	await drag(1, "dragover");
	expect(host.querySelector("[data-insertion]")).not.toBeNull();
	await drag(1, "drop");
	expect(parseLayers(read())[0].text).toBe("立即查询");
	expect(host.querySelector("[data-insertion]")).toBeNull();
	expect(saveLayerEdit).toHaveBeenCalledOnce();
});

it("draws once on release, Alt-drags a copy and can start over from an empty static root", async () => {
	const { host, world, read, saveLayerEdit } = await mount(`export default () => <div style={{position:'relative'}}></div>`);
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	expect(surface).not.toBeNull();
	surface.setPointerCapture = vi.fn();
	const point = (type: string, x: number, y: number, altKey = false) => act(async () => {
		surface.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, altKey, button: 0, pointerId: 7, bubbles: true }));
	});
	await command(host, "o");
	await point("pointerdown", 35, 60);
	await point("pointermove", 5, 10);
	expect(saveLayerEdit).not.toHaveBeenCalled();
	await point("pointerup", 5, 10);
	expect(parseLayers(read())[0].style).toMatchObject({ left: 10, top: 20, width: 60, height: 100, borderRadius: "50%" });
	await point("pointerdown", 15, 30, true);
	await point("pointerup", 65, 60, true);
	expect(parseLayers(read()).map(({ style }) => style.left)).toEqual([10, 110]);
	expect(saveLayerEdit).toHaveBeenCalledTimes(2);
});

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

it("keeps selection and locks through local undo/redo and HMR, but distrusts stale replay after external edits", async () => {
	const { host, row, read, replay, render } = await mount();
	act(() => row(1).click());
	act(() => row(0).parentElement!.querySelector<HTMLButtonElement>('[aria-label="layer.lock"]')!.click());
	const field = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="layer.text"]');
	type(field()!, "查找车辆");
	await act(async () => { field()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
	const changed = read();
	expect(changed).not.toBe(source);
	replay(source);
	await render(1);
	expect(field()?.value).toBe("立即查询");
	expect(row(1).getAttribute("aria-pressed")).toBe("true");
	expect(row(0).parentElement!.querySelector('[aria-label="layer.unlock"]')).not.toBeNull();
	replay(changed);
	await render(2);
	expect(field()?.value).toBe("查找车辆");
	replay(source.replace("立即查询", "外部改稿"), "not our baseline");
	await render(3);
	expect(field()).toBeNull();
	expect(row(1).textContent).toContain("外部改稿");
	expect(row(0).parentElement!.querySelector('[aria-label="layer.unlock"]')).toBeNull();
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

const dynamic = 'export default function Screen() { return <Orders id="closed" />; }';
const elements: ElementLayer[] = [0, 1].map((i) => ({
	key: `1.${i + 1}.2:12345678`, kind: "text", name: "保证金", style: { left: 300, top: 420 + i * 80, width: 150, height: 30, fontSize: 24, color: "#123456" },
}));

it.each(["static", "rendered"])("allows hand panning and switching back without losing the %s layer selection", async (mode) => {
	const { world, host, row, props, saveLayerEdit } = await mount(mode === "static" ? source : dynamic, undefined, false, undefined, elements);
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	const tool = (kind: string) => host.querySelector<HTMLButtonElement>(`[data-layer-tool="${kind}"]`)!;
	act(() => row(0).click());
	expect(tool("hand")?.disabled).toBe(false);
	expect(tool("select").nextElementSibling).toBe(tool("hand"));
	act(() => tool("hand").click());
	expect(tool("hand").getAttribute("aria-pressed")).toBe("true");
	expect(surface.style.pointerEvents).toBe("none");
	expect(row(0).getAttribute("aria-pressed")).toBe("true");
	await command(host, "v");
	expect(surface.style.pointerEvents).toBe("auto");
	expect(world.querySelector("[data-layer-selection]")).not.toBeNull();
	await command(fieldOf(host, "search"), "h");
	expect(surface.style.pointerEvents).toBe("auto");
	await command(host, "h");
	expect(surface.style.pointerEvents).toBe("none");
	await command(host, "Escape");
	expect(tool("select").getAttribute("aria-pressed")).toBe("true");
	expect(props.onClose).not.toHaveBeenCalled();
	expect(saveLayerEdit).not.toHaveBeenCalled();
});

it("拖动松手后保存期间保留最终位置，写入冲突时撤回预览", async () => {
	const save = Promise.withResolvers<boolean>();
	const { props, world, previewLayer, saveLayerEdit } = await mount(source, save.promise);
	const root = document.createElement("div");
	root.id = "root";
	root.innerHTML = `<div><div data-vetd-source="frames/home.tsx:${parseLayers(source)[0].line}" style="position:absolute;left:210px;top:401px"></div></div>`;
	document.body.append(root);
	cleanups.push(() => root.remove());
	const layer = root.querySelector<HTMLElement>("[data-vetd-source]")!;
	const show = createLayerPreview(() => "home");
	previewLayer.mockImplementation((_, draft) => show(draft));
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	const point = (type: string, x: number, y: number) => act(async () => {
		surface.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y, ctrlKey: true }));
	});
	await point("pointerdown", 120, 215);
	await point("pointermove", 125, 220);
	expect(props.onEditStart).not.toHaveBeenCalled();
	await point("pointerup", 130, 230);
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(layer.style).toMatchObject({ left: "230px", top: "431px" });
	expect(props.onEditStart).toHaveBeenCalledWith("home");
	await act(async () => save.resolve(false));
	expect(layer.style).toMatchObject({ left: "210px", top: "401px" });
});

it("lets middle-button drags reach the canvas without selecting the layer under the pointer", async () => {
	const { world, row, saveLayerEdit } = await mount();
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	const pan = vi.fn();
	document.body.addEventListener("pointerdown", pan);
	cleanups.push(() => document.body.removeEventListener("pointerdown", pan));
	act(() => row(0).click());
	act(() => { surface.dispatchEvent(new PointerEvent("pointerdown", { button: 1, bubbles: true, clientX: 156, clientY: 215 })); });
	expect(pan).toHaveBeenCalledOnce();
	expect(row(0).getAttribute("aria-pressed")).toBe("true");
	expect(saveLayerEdit).not.toHaveBeenCalled();
});

it("allows dragging a repeated component child and editing its color without rewriting the component", async () => {
	const { world, host, props, row, read, saveLayerEdit, replay } = await mount(dynamic, undefined, false, undefined, elements);
	expect(row(0)?.textContent).toContain("保证金");
	expect(row(1)?.textContent).toContain("保证金");
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	const point = (type: string, x: number, y: number) => act(async () => {
		surface.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x, clientY: y, button: 0, buttons: 1, ctrlKey: true }));
	});
	await point("pointerdown", 156, 215);
	await point("pointermove", 166, 220);
	const rule = { key: elements[0].key, style: { left: 20, top: 10 } };
	expect(props.bridge.previewElementStyle).toHaveBeenCalledWith("home", rule);
	expect(saveLayerEdit).not.toHaveBeenCalled();
	await point("pointerup", 166, 220);
	const moved = read();
	expect(moved.startsWith(dynamic)).toBe(true);
	expect(elementRules(moved)).toEqual([rule]);
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(host.querySelector('textarea[aria-label="layer.text"]')).toBeNull();
	expect(world.querySelector("[data-layer-handle]")).toBeNull();
	await enterField(fieldOf(host, "color"), "#0088ff");
	expect(elementRules(read())).toEqual([{ key: rule.key, style: { ...rule.style, color: "#0088ff" } }]);
	act(() => row(1).click());
	await enterField(fieldOf(host, "fontSize"), "32");
	expect(elementRules(read())?.[1]).toEqual({ key: elements[1].key, style: { fontSize: 32 } });
	await pressButton(host, "resetElement");
	expect(elementRules(read())).toHaveLength(1);
	replay(dynamic);
	expect(read()).toBe(dynamic);
	expect(props.bridge.previewLayer).not.toHaveBeenCalledWith("home", expect.objectContaining({ index: 0 }));
});

it("keeps static boards on the source editor and ignores an old measurement after switching frames", async () => {
	const { props, external, render, row, host } = await mount();
	const read = vi.mocked(props.bridge.readElementLayers);
	expect(read).not.toHaveBeenCalled();
	const pending = Promise.withResolvers<ElementLayer[]>();
	read.mockReturnValueOnce(pending.promise);
	external(dynamic);
	await render(1);
	expect(read).toHaveBeenCalledWith("home");
	external(source);
	await render(2, "static");
	await act(async () => pending.resolve(elements));
	expect(row(1)?.textContent).toContain("立即查询");
	expect(host.textContent).not.toContain("保证金");
});

it("distinguishes an old or unresponsive preview from a flattened image and recovers on a fresh paint", async () => {
	const { host, row, props, external, render } = await mount();
	const read = vi.mocked(props.bridge.readElementLayers);
	external(dynamic);
	read.mockResolvedValueOnce(null);
	await render(1);
	expect(host.textContent).toContain("layer.measureFailed");
	expect(host.textContent).not.toContain("layer.unsupported");
	read.mockResolvedValueOnce(elements);
	props.paintTick = 2;
	await render(1);
	expect(host.textContent).not.toContain("layer.measureFailed");
	expect(row(0)?.textContent).toContain("保证金");
});

it("adds a visible background to transparent text and preserves partial opacity on recolor", async () => {
	const items = elements.map((item, i) => ({ ...item, style: { ...item.style, background: i ? "rgba(0,0,0,0.5)" : "rgba(0, 0, 0, 0)" } }));
	const { host, row, read } = await mount(dynamic, undefined, false, undefined, items);
	for (const index of [0, 1]) {
		act(() => row(index).click());
		await enterField(fieldOf(host, "background"), "#112233");
	}
	expect(elementRules(read())?.map((rule) => rule.style.background)).toEqual(["#112233", "rgba(17,34,51,0.5)"]);
});

it("edits a component label from properties and on double-click, retaining the instance's offsets", async () => {
	const label = { ...elements[0], name: "确认接单并冻结", text: "确认接单并冻结" };
	const { host, world, row, read, props, saveLayerEdit, replay } = await mount(dynamic, undefined, false, undefined, [label, elements[1]]);
	act(() => row(0).click());
	await enterField(fieldOf(host, "left"), "315");
	const moved = read();
	const field = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="layer.text"]')!;
	expect(field()?.value).toBe(label.text);
	type(field(), "确认接单");
	expect(props.bridge.previewElementStyle).toHaveBeenLastCalledWith("home", { key: label.key, style: { left: 15 }, text: "确认接单" });
	expect(read()).toBe(moved);
	await command(field(), "Enter");
	const changed = read();
	expect(elementRules(changed)).toEqual([{ key: label.key, style: { left: 15 }, text: "确认接单" }]);
	expect(row(0).textContent).toContain("确认接单");
	expect(row(1).textContent).toContain("保证金");
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	act(() => { surface.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 164, clientY: 215 })); });
	const inline = world.querySelector("textarea")!;
	expect(inline?.value).toBe("确认接单");
	type(inline, "草稿");
	await command(inline, "Escape");
	expect(read()).toBe(changed);
	expect(saveLayerEdit).toHaveBeenCalledTimes(2);
	replay(moved);
	expect(field().value).toBe(label.text);
	replay(changed);
	expect(field().value).toBe("确认接单");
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

function fieldOf(host: HTMLElement, name: string, index = 0) {
	const input = host.querySelectorAll<HTMLInputElement>(`input[aria-label="layer.${name}"]`)[index];
	expect(input, `editable field ${name}`).toBeDefined();
	return input;
}

async function enterField(input: HTMLInputElement, value: string) {
	act(() => input.focus());
	type(input, value);
	await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
}

async function pressButton(host: HTMLElement, name: string, index = 0) {
	const button = host.querySelectorAll<HTMLButtonElement>(`button[aria-label="layer.${name}"]`)[index];
	expect(button, `button ${name}`).toBeDefined();
	await act(async () => button.click());
}

it.each([
	["rgba(0,123,255,0.375)", "rgba(204,51,85,0.375)"],
	["#0128", "#cc335588"],
	["#00000000", "#cc335500"],
])("preserves imported alpha when a native picker replaces %s", async (oldColor, expected) => {
	const { host, read, row, previewLayer } = await mount(source.replace("rgb(0,123,255)", oldColor));
	act(() => row(0).click());
	const picker = host.querySelector<HTMLInputElement>('input[type="color"]')!;
	type(picker, "#cc3355");
	expect(previewLayer).toHaveBeenLastCalledWith("home", expect.objectContaining({ style: { background: expected } }));
	await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
	expect(parseLayers(read())[0].style.background).toBe(expected);
	await enterField(fieldOf(host, "alpha"), "25");
	expect(parseLayers(read())[0].style.background).toBe("rgba(204,51,85,0.25)");
});

it("exposes single-line flex alignment and typography, preserving explicit line heights", async () => {
	const { host, row, read, previewLayer } = await mount();
	act(() => row(1).click());
	const style = () => parseLayers(read())[1].style;
	await pressButton(host, "alignRight");
	expect(style()).toMatchObject({ textAlign: "right", justifyContent: "flex-end" });
	await enterField(fieldOf(host, "height"), "42");
	expect(previewLayer).toHaveBeenCalledWith("home", expect.objectContaining({ style: expect.objectContaining({ height: 42, lineHeight: "42px" }) }));
	expect(style()).toMatchObject({ height: 42, lineHeight: "42px" });
	await enterField(fieldOf(host, "lineHeight"), "35");
	await enterField(fieldOf(host, "height"), "48");
	await enterField(fieldOf(host, "letterSpacing"), "-0.45");
	await pressButton(host, "italic");
	await pressButton(host, "underline");
	expect(style()).toMatchObject({ fontStyle: "italic", textDecoration: "underline", lineHeight: "35px", letterSpacing: -0.45, height: 48 });
	await pressButton(host, "strike");
	expect(style().textDecoration).toBe("line-through");
});

it("retains alpha for typed short hex and RGB, but respects an explicit alpha replacement", async () => {
	const { host, row, read } = await mount(source.replace("rgb(0,123,255)", "rgba(0,123,255,0.375)"));
	act(() => row(0).click());
	const fill = () => parseLayers(read())[0].style.background;
	await enterField(fieldOf(host, "background"), "#fff");
	expect(fill()).toBe("rgba(255,255,255,0.375)");
	await enterField(fieldOf(host, "background"), "rgb(20, 30, 40)");
	expect(fill()).toBe("rgba(20,30,40,0.375)");
	await enterField(fieldOf(host, "background"), "#abcd");
	expect(fill()).toBe("#abcd");
	await enterField(fieldOf(host, "background"), "rgba(80,85,90,0)");
	expect(fill()).toBe("rgba(80,85,90,0)");
	await enterField(fieldOf(host, "background"), "rgb(500,0,0)");
	expect(fill()).toBe("rgba(80,85,90,0)");
});

it("edits a single imported corner, switches to ellipse, and adds a non-expanding stroke", async () => {
	const { host, row, read, previewLayer } = await mount(source.replace('"borderRadius":34', '"borderRadius":"8px 9px 0px 4px"'));
	act(() => row(0).click());
	const style = () => parseLayers(read())[0].style;
	await enterField(fieldOf(host, "bottomRight"), "3.5");
	expect(style().borderRadius).toBe("8px 9px 3.5px 4px");
	await enterField(fieldOf(host, "borderRadius"), "50%");
	expect(style().borderRadius).toBe("50%");
	await enterField(fieldOf(host, "strokeWidth"), "3");
	expect(previewLayer).toHaveBeenCalledWith("home", expect.objectContaining({ style: { border: "3px solid #000000", boxSizing: "border-box" } }));
	expect(style()).toMatchObject({ border: "3px solid #000000", boxSizing: "border-box", width: 330 });
});

it("steps and calculates dimensions in the draft, then applies a linked resize in a single edit", async () => {
	const { host, row, read, saveLayerEdit } = await mount();
	act(() => row(0).click());
	await pressButton(host, "linkSize");
	await enterField(fieldOf(host, "width"), "330/2");
	expect(parseLayers(read())[0].style).toMatchObject({ width: 165, height: 34 });
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	const x = fieldOf(host, "left");
	await enterField(x, "+16");
	expect(x.value).toBe("226");
	act(() => { x.focus(); x.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", shiftKey: true, bubbles: true })); });
	expect(x.value).toBe("236");
	act(() => { x.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
	expect(x.value).toBe("226");
	await enterField(fieldOf(host, "height"), "100/0");
	expect(saveLayerEdit).toHaveBeenCalledTimes(2);
});

it("edits a gradient stop and one shadow from a real Moonvy stack without flattening other paints", async () => {
	const dark = { r: 12, g: 24, b: 36 };
	const light = { r: 235, g: 242, b: 251 };
	const raw = moonvyFrame({ title: "test", width: 300, height: 200, original: "original.png", slices: new Map(), genome: { pages: [{ isFrame: true, children: [{
		type: "layer", rect: { x: 30, y: 20, w: 150, h: 80 },
		fills: [{ type: "color", color: dark }, { type: "gradient", opacity: 0.5, gradient: { type: "linear", angle: 30, stops: [{ color: dark, position: 0 }, { color: light, position: 1 }] } }],
		effects: [{ type: "shadow", offsetX: 1, offsetY: 2, blur: 3, spread: 4, color: dark }, { type: "shadow", inset: true, offsetX: 0, offsetY: 2, blur: 6, spread: 0, color: light }],
	}] }] } }).source;
	const { host, row, read, saveLayerEdit } = await mount(raw);
	act(() => row(0).click());
	const style = () => parseLayers(read())[0].style;
	await enterField(fieldOf(host, "angle"), "-45");
	await enterField(fieldOf(host, "stopPosition", 1), "85");
	expect(style().background).toMatch(/linear-gradient\(-45deg,.*rgba\(235,242,251,0.5\) 85%\),\s*rgb\(12,24,36\)/);
	await enterField(fieldOf(host, "blur", 1), "8");
	expect(style().boxShadow).toMatch(/1px 2px 3px 4px rgb\(12,24,36\),\s*inset 0px 2px 8px 0px rgb\(235,242,251\)/);
	await pressButton(host, "removeShadow", 0);
	expect(style().boxShadow).toMatch(/^inset /);
	expect(saveLayerEdit).toHaveBeenCalledTimes(4);
});

it("creates and switches gradient types, preserves stops and removes only the requested paint", async () => {
	const { host, row, read } = await mount();
	act(() => row(0).click());
	const style = () => parseLayers(read())[0].style;
	const select = async (name: string, value: string) => {
		const el = host.querySelector<HTMLSelectElement>(`select[aria-label="layer.${name}"]`);
		expect(el, name).not.toBeNull();
		await act(async () => { el!.value = value; el!.dispatchEvent(new Event("change", { bubbles: true })); });
	};
	await select("fillType", "linear");
	expect(style().background).toMatch(/^linear-gradient\(.*rgb\(0,123,255\) 0%/);
	await pressButton(host, "addStop");
	expect(style().background).toContain("50%");
	await select("fillType", "radial");
	expect(style().background).toMatch(/^radial-gradient\(circle,.*50%/);
	await pressButton(host, "removeStop", 1);
	const original = style().background;
	expect(original).not.toContain("50%");
	await pressButton(host, "addFill");
	expect(style().background).toContain(original);
	await pressButton(host, "removeFill", 0);
	expect(style().background).toBe(original);
	await pressButton(host, "addShadow");
	expect(style().boxShadow).toContain("px");
	await select("shadowType", "inset");
	expect(style().boxShadow).toMatch(/^inset /);
	await pressButton(host, "removeShadow");
	expect(style().boxShadow).toBe("none");
});
