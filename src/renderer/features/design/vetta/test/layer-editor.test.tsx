import { afterEach, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { moonvyFrame } from "@shared/design/moonvyLayers";
import { LayerEditor, type LayerEditorProps } from "../src/canvas/LayerEditor";
import { StudioLayerTreeProvider } from "../../studio/StudioLayerTreeProvider";
import { LayerLocks } from "../src/canvas/layer-locks";
import { parseLayers } from "../src/vetd/layer-source";
import { layerTree } from "../src/vetd/layer-structure";
import { elementRules, updateElementRule, type ElementLayer } from "@design-engine/src/element-styles";
import { elementRevision, verificationHash } from "@design-engine/src/source-revision";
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

async function mount(initial = source, slowSave?: Promise<boolean>, unmeasured: boolean | "hidden" = false, importImage?: LayerEditorProps["importImage"], elements: ElementLayer[] = [], studio?: LayerEditorProps["studio"]) {
	let file = initial;
	const host = document.createElement("div");
	const world = document.createElement("div");
	(studio?.left?.parentElement ?? document.body).append(host, world);
	const root = createRoot(host);
	cleanups.push(() => { act(() => root.unmount()); host.remove(); world.remove(); });
	const saveLayerEdit = vi.fn(async (_: string, before: string, after: string, options?: { transition?: LayerTransition; nudge?: readonly number[]; verify?: () => Promise<boolean> }) => {
		if (options?.verify && !(await options.verify())) return false;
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
		studio,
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
		const editor = <LayerEditor key={id} {...props} frame={{ ...props.frame, id }} revision={revision}
			handActive={hand} onHandChange={setHand} panActive={hand || props.panActive} />;
		return studio ? <StudioLayerTreeProvider>{editor}</StudioLayerTreeProvider> : editor;
	}
	const render = (revision: number, id = "home") => act(async () => { root.render(<Harness id={id} revision={revision} />); });
	await render(0);
	const row = (index: number) => host.querySelector<HTMLButtonElement>(`[data-layer-row="${index}"]`)!;
	return { host, world, props, row, saveLayerEdit, previewLayer, view: props.view, fit: () => props.fitRef?.current?.(), read: () => file, replay, external: (value: string) => { file = value; }, render, close: () => act(() => root.render(null)) };
}

function studioHost() {
	const [left, right] = Array.from({ length: 2 }, () => document.createElement("div"));
	const body = document.createElement("div");
	body.dataset.studioBody = "";
	body.append(left, right);
	document.body.append(body);
	cleanups.push(() => body.remove());
	return { left, right, onSelection: vi.fn(), onAsk: vi.fn(), onBusyChange: vi.fn(), onCommandDone: vi.fn() };
}

it("Studio keeps the active layer surface interactive, consumes local picks once and retires the inspector on Escape", async () => {
	const studio = studioHost();
	const { view, props, host, world, render } = await mount(source, undefined, false, undefined, [], studio);
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	expect(view.commitViewport).not.toHaveBeenCalled();
	expect(host.querySelector("[data-layer-panel]")).toBeNull();
	expect(studio.left.querySelectorAll("[data-layer-row]")).toHaveLength(2);
	expect(host.querySelector('[data-layer-tool]')).toBeNull();
	expect(studio.right.childElementCount).toBe(0);
	expect(surface.style.pointerEvents).toBe("auto");
	props.studio!.pick = { x: 302, y: 423, deep: true, nonce: 1, hover: true };
	await render(0);
	expect(surface.querySelector('[data-layer-hover="1"]')).toBeTruthy();
	expect(studio.right.childElementCount).toBe(0);
	props.studio!.pick = { x: 302, y: 423, deep: false, nonce: 2 };
	await render(0);
	expect(surface.querySelector("textarea")).toBeNull();
	const textBox = surface.querySelector<HTMLElement>('[data-layer-selection="1"]')!;
	expect(textBox.querySelector('[data-layer-size]')?.textContent).toBe('150 × 30');
	expect(textBox.querySelectorAll('.vetd-studio-handle')).toHaveLength(4);
	expect(textBox.querySelector('.vetd-text-guide')).toBeNull();
	expect(studio.onSelection).toHaveBeenLastCalledWith({ fileVersion: verificationHash(source), targets: [expect.stringContaining("frames/home.tsx:")], box: { x: 300, y: 420, width: 150, height: 30 }, anchor: expect.objectContaining({ kind: "element", frameId: "home", element: expect.objectContaining({ text: "立即查询", source: expect.stringContaining("frames/home.tsx:") }) }) });
	expect(surface.style.pointerEvents).toBe("auto");
	expect(studio.right.childElementCount).toBe(1);
	act(() => { surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
	await render(0);
	expect(studio.onSelection).toHaveBeenLastCalledWith(null);
	expect(surface.style.pointerEvents).toBe("auto");
	expect(studio.right.childElementCount).toBe(0);
	props.studio!.pick = { x: 302, y: 423, deep: false, nonce: 3, enter: true };
	await render(0);
	expect(surface.querySelector("textarea")?.value).toBe("立即查询");
});

const studioKey = (el: HTMLElement, key: string, extra: KeyboardEventInit = {}) => act(async () => {
	el.dispatchEvent(new KeyboardEvent("keydown", { key, ...extra, bubbles: true, cancelable: true }));
});

const hugFrame = 'export default () => <main style={{position:"relative"}}><div style={{position:"absolute",left:20,top:30,width:"fit-content",height:"auto"}}>Hello</div><div style={{position:"absolute",left:120,top:30,width:80,height:30}}>World</div></main>';
function hugItems(file: string): ElementLayer[] {
	const tree = layerTree(file, "home")!;
	return tree.nodes.get("")!.children.map((path, i) => {
		const node = tree.nodes.get(path)!;
		const text = file.slice(node.start, node.end).includes("Hello") ? "Hello" : "World";
		return { tag: node.tag, instances: 1, key: `1.${i + 1}:abc12345`, kind: "text", name: text, text,
			source: tree.location(node), revision: elementRevision(file), translate: "none",
			style: { left: node.style.left, top: node.style.top, width: 80, height: 30 } };
	});
}

it("Studio retains free-draw controls, natural text and local positions after inserting Hug text", async () => {
	const studio = studioHost();
	const items = hugItems(hugFrame);
	items[0].style.background = "rgba(0, 0, 0, 0)";
	const { world, read, props, render } = await mount(hugFrame, undefined, false, undefined, items, studio);
	const row = () => studio.left.querySelector<HTMLButtonElement>('[data-layer-row="0"]')!;
	act(() => row().click());
	expect(world.querySelectorAll('[data-layer-rotate]')).toHaveLength(4);
	expect(studio.right.querySelector('[aria-label="layer.rotation"]')).toBeTruthy();
	expect(studio.right.querySelector('[aria-label="layer.removeFill"]')).toBeNull();
	await pressButton(studio.right, "flipX");
	expect(elementRules(read())).toEqual([]);
	expect(layerTree(read(), "home")?.nodes.get("0")?.style).toMatchObject({ transform: "scaleX(-1)", width: "fit-content", height: "auto" });
	vi.mocked(props.bridge.readElementLayers).mockResolvedValue(hugItems(read()));
	await render(1);
	await studioKey(row(), "ArrowRight");
	expect(layerTree(read(), "home")?.nodes.get("0")?.style).toMatchObject({ left: 21, top: 30, width: "fit-content", height: "auto" });
	expect(read()).not.toContain("translate");
});

it("Studio presents a unique local section as editable and prefers measured semantic names over visible text for shared rows", async () => {
	const studio = studioHost();
	const file = 'function Banner(){return <section><div>标题</div><div>说明</div></section>} export default () => <main><Banner/><Shared/></main>';
	const items: ElementLayer[] = ["标题", "说明", "按钮"].map((text, i) => ({
		tag: "div", key: `1.${i + 1}:abc12345`, kind: "text", name: i === 2 ? "共享按钮" : text, text, instances: i === 2 ? 2 : 1,
		source: i === 2 ? "components/Shared.tsx:2:2" : `frames/home.tsx:1:${file.indexOf(`<div>${text}`)}`,
		revision: elementRevision(file), translate: "none", style: { left: 10, top: i * 30, width: 120, height: 20 },
	}));
	const { props, render, read } = await mount(file, undefined, false, undefined, items, studio);
	props.onEditShared = vi.fn();
	await render(0);
	const row = (i: number) => studio.left.querySelector<HTMLButtonElement>(`[data-layer-row="${i}"]`)!;
	expect(row(2).textContent).toContain("共享按钮");
	act(() => row(0).click());
	expect(studio.right.querySelector('[aria-label="layer.editShared"]')).toBeNull();
	await pressButton(studio.right, "later");
	expect(read()).toBe(file.replace("<div>标题</div><div>说明</div>", "<div>说明</div><div>标题</div>"));
});

it("Studio keeps the inspector and batch selection on unrelated rows when a saved override exists", async () => {
	const studio = studioHost();
	const file = 'export default () => <main><span>保留</span><div data-layer-name="导航" style={{width:20}}/><div style={{width:30}}/></main>';
	const rows = (code: string) => ["<span", "<div data", "<div style"].map((token, i): ElementLayer => ({
		tag: i ? "div" : "span", key: `1.${i + 1}:abc12345`, kind: i ? "shape" : "text", name: i ? "" : "保留", instances: 1,
		source: `frames/home.tsx:1:${code.indexOf(token)}`, revision: elementRevision(code), translate: "none",
		style: { left: 10, top: i * 30, width: i === 1 ? 20 : 30, height: 20 },
	}));
	const initial = updateElementRule(file, rows(file)[0].key, { opacity: 0.7 })!;
	const { read, props, render } = await mount(initial, undefined, false, undefined, rows(initial), studio);
	const row = (i: number) => studio.left.querySelector<HTMLButtonElement>(`[data-layer-row="${i}"]`)!;
	act(() => row(1).click());
	expect(row(1).textContent).toContain("导航");
	expect(studio.right.querySelector('[aria-label="layer.later"]')).toBeTruthy();
	act(() => { row(2).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); });
	await enterField(fieldOf(studio.right, "width"), "32");
	expect(read().match(/width:32/g)).toHaveLength(2);
	expect(elementRules(read())).toEqual(elementRules(initial));
	vi.mocked(props.bridge.readElementLayers).mockResolvedValue(rows(read()));
	await render(1);
	expect(studio.left.querySelectorAll('[data-layer-row][aria-pressed="true"]')).toHaveLength(2);
	act(() => row(1).click());
	await pressButton(studio.right, "later");
	expect(read().indexOf("<div style")).toBeLessThan(read().indexOf("<div data"));
	expect(elementRules(read())).toEqual(elementRules(initial));
});

it("Studio rendered copy and paste selects the clones after HMR, repeats with offsets and supports in-place duplicate", async () => {
	const studio = studioHost();
	const { read, saveLayerEdit, render, props, host } = await mount(hugFrame, undefined, false, undefined, hugItems(hugFrame), studio);
	const row = (i: number) => studio.left.querySelector<HTMLButtonElement>(`[data-layer-row="${i}"]`)!;
	act(() => row(0).click());
	act(() => { row(1).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); });
	await studioKey(host, "c", { metaKey: true });
	expect(saveLayerEdit).not.toHaveBeenCalled();
	act(() => { row(0).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
	for (const name of ["copy", "paste", "duplicate", "raise", "lower", "front", "back"]) {
		expect(document.querySelector<HTMLButtonElement>(`[data-layer-menu] [aria-label="layer.${name}"]`)?.disabled, name).toBe(false);
	}
	await studioKey(document.querySelector("[data-layer-menu]")!, "Escape");
	for (const [step, key, x] of [[1, "v", 36], [2, "v", 52], [3, "d", 52]] as const) {
		await studioKey(host, key, { metaKey: true });
		expect(saveLayerEdit).toHaveBeenCalledTimes(step);
		expect(layerTree(read(), "home")!.nodes.get(String(step * 2))?.style.left).toBe(x);
		vi.mocked(props.bridge.readElementLayers).mockResolvedValue(hugItems(read()));
		await render(step);
		expect(row(step * 2).getAttribute("aria-pressed")).toBe("true");
		expect(row(step * 2 + 1).getAttribute("aria-pressed")).toBe("true");
	}
});

it.each([["[", 1, false], ["]", 0, false], ["[", 1, true], ["]", 0, true]] as const)("Studio rendered %s from row %i (modifier %s) moves a verified sibling", async (key, i, metaKey) => {
	const studio = studioHost();
	const { read, saveLayerEdit } = await mount(hugFrame, undefined, false, undefined, hugItems(hugFrame), studio);
	const row = studio.left.querySelector<HTMLButtonElement>(`[data-layer-row="${i}"]`)!;
	act(() => row.click());
	await studioKey(row, key, { metaKey });
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(read().indexOf("World")).toBeLessThan(read().indexOf("Hello"));
});

it("Studio rendered Alt drag copies at zoom-adjusted offset rather than moving the original", async () => {
	const studio = { ...studioHost(), snap: false };
	const { read, world, saveLayerEdit } = await mount(hugFrame, undefined, false, undefined, hugItems(hugFrame), studio);
	act(() => studio.left.querySelector<HTMLButtonElement>('[data-layer-row="0"]')!.click());
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	for (const [type, clientX] of [["pointerdown", 28], ["pointerup", 48]] as const) await act(async () => {
		surface.dispatchEvent(new PointerEvent(type, { pointerId: 3, clientX, clientY: 21, bubbles: true, altKey: true }));
	});
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	const ast = layerTree(read(), "home")!;
	expect(ast.nodes.get("0")?.style).toMatchObject({ left: 20, top: 30 });
	expect(ast.nodes.get("2")?.style).toMatchObject({ left: 60, top: 30 });
});

it("Studio hides the measured artboard wrapper and skips it on Escape from a layer row", async () => {
	const studio = studioHost();
	const file = 'export default () => <main className="flex"><div><section><span>Hello</span></section></div></main>';
	const items: ElementLayer[] = ["main", "div", "section", "span"].map((tag, i) => ({
		tag, key: `1.${i + 1}:abcd1234`, parentKey: i ? `1.${i}:abcd1234` : null, kind: i === 3 ? "text" : "group", name: tag, simple: i === 1,
		style: i ? { left: 20, top: 25, width: 160, height: 64 } : { left: 0, top: 0, width: 750, height: 1547 },
	}));
	const { props, render, world } = await mount(file, undefined, false, undefined, items, studio);
	props.bridge = { ...props.bridge, hitElementLayers: async (_, x) => x < 180 ? items.map((item) => item.key).reverse() : [items[0].key] };
	const row = (i: number) => studio.left.querySelector<HTMLButtonElement>(`[data-layer-row="${i}"]`);
	props.studio!.pick = { x: 30, y: 40, deep: false, nonce: 1 };
	await render(0);
	expect(row(0)).toBeNull();
	expect(row(1)).toBeNull();
	expect(row(2)?.getAttribute("aria-pressed")).toBe("true");
	expect(row(2)?.parentElement?.style.paddingLeft).toBe("14px");
	await studioKey(row(2)!, "Escape");
	expect(studio.onSelection).toHaveBeenLastCalledWith(null);
	props.studio!.pick = { x: 30, y: 40, deep: true, nonce: 2 };
	await render(0);
	expect(row(3)?.getAttribute("aria-pressed")).toBe("true");
	props.studio!.pick = { x: 300, y: 40, deep: false, nonce: 3 };
	await render(0);
	expect(world.querySelector("[data-layer-selection]")).toBeNull();
});

it("Studio 不把点击空画板的落点重放到后来添加的图层上", async () => {
	const studio = { ...studioHost(), pick: { x: 302, y: 423, deep: false, nonce: 1 } };
	const blank = 'export default () => <div style={{position:"relative",width:"100%",height:"100%"}}></div>';
	const { external, render, world } = await mount(blank, undefined, false, undefined, [], studio);
	expect(world.querySelector<HTMLElement>("[data-layer-surface]")?.style.pointerEvents).toBe("none");
	external(source);
	await render(1);
	expect(studio.left.querySelectorAll("[data-layer-row]")).toHaveLength(2);
	expect(world.querySelector("[data-layer-selection]")).toBeNull();
});

it.each(["g", "A"])("runs %s from a portal layer row as a single structural edit", async (key) => {
	const studio = studioHost();
	const { read, saveLayerEdit } = await mount(source, undefined, false, undefined, [], studio);
	const rows = studio.left.querySelectorAll<HTMLButtonElement>("[data-layer-row]");
	act(() => rows[0].click());
	act(() => { rows[1].dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })); });
	await studioKey(rows[1], key, key === "g" ? { metaKey: true } : { shiftKey: true });
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(read()).toContain(key === "g" ? 'data-layer-name="编组"' : 'data-layer-name="自动布局"');
});

it("accepts a single top-bar drawing in a measured container; Escape steps up the tree, not the frame", async () => {
	const studio = studioHost();
	const file = 'export default () => <main className="flex"><section><span>Hello</span></section></main>';
	const items: ElementLayer[] = ["main", "section", "span"].map((tag, i) => ({
		tag, instances: 1, key: `1.${i + 1}:abcd1234`, parentKey: i ? `1.${i}:abcd1234` : null, kind: i === 2 ? "text" : "group", name: tag,
		source: `frames/home.tsx:1:${file.indexOf("<" + tag)}`, revision: elementRevision(file),
		style: { left: i * 8, top: i * 8, width: 160, height: 64 },
	}));
	const { props, read, render } = await mount(file, undefined, false, undefined, items, studio);
	props.bridge = { ...props.bridge, hitElementLayers: async () => [items[2].key, items[1].key, items[0].key] };
	props.studio!.pick = { x: 20, y: 25, deep: false, nonce: 1 };
	await render(0);
	const row = (i: number) => studio.left.querySelector<HTMLButtonElement>(`[data-layer-row="${i}"]`)!;
	expect(row(0).getAttribute("aria-pressed")).toBe("true");
	props.studio!.pick = { x: 20, y: 25, deep: true, nonce: 2 };
	await render(0);
	expect(row(2).getAttribute("aria-pressed")).toBe("true");
	const count = studio.onSelection.mock.calls.length;
	await render(1);
	expect(studio.onSelection).toHaveBeenCalledTimes(count);
	await studioKey(row(2), "Escape");
	expect(row(1).getAttribute("aria-pressed")).toBe("true");
	await studioKey(row(1), "Escape");
	expect(row(0).getAttribute("aria-pressed")).toBe("true");
	act(() => row(1).click());
	props.studio!.command={frameId:'home',type:'draw',tool:'rect',box:{left:15,top:15,width:120,height:80}};
	await render(1);
	await render(1);
	expect(studio.onCommandDone).toHaveBeenCalledOnce();
	expect(read()).toMatch(/<span>Hello<\/span><div style=\{\{"width":120,"height":80,"background":"#d9d9d9"\}\} \/><\/section>/);
});

it.each([true, false])("restores exact search targets once, only when ready and without stealing focus (rendered: %s)", async (rendered) => {
	const studio = studioHost();
	const file = 'export default () => <main><span>One</span><span>Two</span></main>';
	const items: ElementLayer[] = ["One", "Two"].map((text, i) => ({
		tag: "span", instances: 1, key: `1.${i + 1}:abcd1234`, kind: "text", name: text, text,
		source: `frames/home.tsx:1:${file.indexOf("<span>" + text)}`, revision: elementRevision(file),
		style: { left: i * 80, top: 0, width: 80, height: 64 },
	}));
	const input = document.createElement("input");
	studio.left.parentElement!.append(input);
	input.focus();
	const targets = rendered ? [items[0].source!, items[1].key] : parseLayers(source).map((layer) => `frames/home.tsx:${layer.line}:${layer.column}`);
	const { render } = await mount(rendered ? file : source, undefined, false, undefined, items, { ...studio, restore: { nonce: 1, targets } });
	expect(document.activeElement).toBe(input);
	expect(studio.onSelection.mock.lastCall?.[0]?.targets).toEqual(rendered ? items.map((item) => item.key) : targets);
	act(() => studio.left.querySelector<HTMLButtonElement>("[data-layer-row]")!.click());
	await render(1);
	expect(studio.onSelection.mock.lastCall?.[0]?.targets).toHaveLength(1);
});

it.each([false, true])("Ctrl-click targets the frontmost layer; popup keys do not delete the selection (rendered: %s)", async (rendered) => {
	const studio = studioHost();
	const file = 'export default () => <main><span>One</span><span>Two</span></main>';
	const items: ElementLayer[] = ["One", "Two"].map((text, i) => ({
		tag: "span", instances: 1, key: `1.${i + 1}:abcd1234`, kind: "text", name: text, text,
		source: `frames/home.tsx:1:${file.indexOf("<span>" + text)}`, revision: elementRevision(file),
		style: { left: 300, top: 420, width: 150, height: 30 },
	}));
	const { read, saveLayerEdit, world, props, render } = await mount(rendered ? file : source, undefined, false, undefined, items, studio);
	props.bridge = { ...props.bridge, hitElementLayers: async () => [items[1].key, items[0].key] };
	await render(1);
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	act(() => studio.left.querySelector<HTMLButtonElement>('[data-layer-row="1"]')!.click());
	for (const type of ["pointerdown", "pointerup"]) await act(async () => {
		surface.dispatchEvent(new PointerEvent(type, { clientX: 156, clientY: 215, bubbles: true, pointerId: 3, ctrlKey: true }));
	});
	expect(studio.onSelection.mock.lastCall?.[0].anchor.element.text).toBe(rendered ? "Two" : "立即查询");
	const popup = document.createElement("div");
	popup.setAttribute("role", "dialog");
	const button = document.createElement("button");
	popup.append(button);
	studio.right.append(popup);
	await studioKey(button, "Delete");
	await studioKey(button, "r");
	expect(studio.onCommandDone).not.toHaveBeenCalled();
	expect(saveLayerEdit).not.toHaveBeenCalled();
	popup.remove();
	await studioKey(surface, "Delete");
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(read()).not.toContain(rendered ? "Two" : "立即查询");
	expect(elementRules(read())).toEqual([]);
});

it.each(["before", "inside", "after", "delete"])("executes measured tree %s against known JSX slots in one save", async (where) => {
	const studio = studioHost();
	const file = 'export default () => <main><section><span>One</span></section><aside /></main>';
	const items: ElementLayer[] = ["main", "section", "span", "aside"].map((tag, i) => ({
		tag, instances: 1, key: `1.${i + 1}:abcd1234`, parentKey: i === 0 ? null : i === 2 ? "1.2:abcd1234" : "1.1:abcd1234", kind: "group", name: tag,
		source: `frames/home.tsx:1:${file.indexOf("<" + tag)}`, revision: elementRevision(file), style: { left: 20 * i, top: 20, width: 160, height: 64 },
	}));
	const { read, saveLayerEdit } = await mount(file, undefined, false, undefined, items, studio);
	const row = (i: number) => studio.left.querySelector<HTMLButtonElement>(`[data-layer-row="${i}"]`)!;
	if (where === "delete") {
		act(() => row(2).click());
		act(() => { row(3).dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })); });
		await studioKey(row(3), "Delete");
		expect(read()).toContain("<main><section></section></main>");
	} else {
		const dataTransfer = new DataTransfer();
		row(3).parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 120, 40);
		const fire = (index: number, type: string) => act(async () => {
			const event = new MouseEvent(type, { clientY: where === "before" ? 9 : where === "after" ? 30 : 10, bubbles: true, cancelable: true });
			Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
			row(index).dispatchEvent(event);
		});
		await fire(2, "dragstart");
		await fire(3, "dragover");
		expect(studio.left.querySelector("[data-insertion]")?.getAttribute("data-insertion")).toBe(where);
		await fire(3, "drop");
		expect(read()).toContain(where === "inside" ? "<aside ><span>One</span></aside>" : where === "after" ? "<aside /><span>One</span>" : "<span>One</span><aside />");
	}
	expect(saveLayerEdit).toHaveBeenCalledOnce();
});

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

const tightText = `export default () => <div style={{position:"relative"}}>
	<div style={{position:"absolute",left:120,top:80,width:62,height:29,fontSize:28,lineHeight:"29px",whiteSpace:"pre",textAlign:"center",color:"#123456"}}>重置</div>
</div>`;

async function editTightText() {
	const studio = studioHost();
	const ui = await mount(tightText, undefined, false, undefined, [], studio);
	const surface = ui.world.querySelector<HTMLElement>("[data-layer-surface]")!;
	await act(async () => { surface.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 70, clientY: 45 })); });
	const input = surface.querySelector("textarea")!;
	return { ...ui, surface, studio, input, editor: input.closest<HTMLElement>("[data-inline-text-frame]") };
}

it("Studio 内联文字遮住底图字色而不遮背景，按未缩放宽度对称增长，IME 和 Shift+Enter 不误提交", async () => {
	const { studio, editor, input, surface, previewLayer, saveLayerEdit, read, replay } = await editTightText();
	expect(document.activeElement).toBe(input);
	expect(input.getAttribute("rows")).toBe("1");
	expect(input.getAttribute("wrap")).toBe("off");
	expect(input.style).toMatchObject({ overflow: "hidden", backgroundColor: "transparent", caretColor: "#123456", fontSize: "28px" });
	expect(editor!.style.boxShadow).toContain("calc(1px * var(--vetd-lscale, 1))");
	expect(editor!.style).toMatchObject({ left: "120px", width: "62px", height: "29px" });
	expect(studio.onBusyChange).toHaveBeenLastCalledWith(true);
	expect(surface.querySelector("[data-layer-handle],.vetd-text-guide,[data-layer-size]")).toBeNull();
	expect(studio.right.querySelector("textarea")?.getAttribute("rows")).toBe("2");
	expect(previewLayer).toHaveBeenLastCalledWith("home", expect.objectContaining({ index: 0, style: { color: "transparent" } }));
	const mirror = editor!.querySelector<HTMLElement>('[aria-hidden="true"]')!;
	Object.defineProperties(mirror, {
		offsetWidth: { get: () => input.value.includes("re") ? 135 : 114 },
		offsetHeight: { get: () => input.value.includes("\n") ? 58 : 29 },
	});
	act(() => { input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
	type(input, "43 rerere");
	act(() => { input.dispatchEvent(new CompositionEvent("compositionupdate", { data: "rerere", bubbles: true })); });
	expect(editor!.style.width).toBe("137px");
	await command(input, "Enter", { isComposing: true });
	await command(input, "Enter", { keyCode: 229 });
	expect(document.activeElement).toBe(input);
	act(() => { input.dispatchEvent(new CompositionEvent("compositionend", { data: "热热热", bubbles: true })); });
	type(input, "43 热热热");
	expect(editor!.style).toMatchObject({ width: "116px", left: "93px" });
	await command(input, "Enter", { shiftKey: true });
	expect(saveLayerEdit).not.toHaveBeenCalled();
	expect(input.isConnected).toBe(true);
	type(input, "43 热热热\n");
	expect(editor!.style.height).toBe("58px");
	expect(mirror.textContent).toBe("43 热热热\n\u200b");
	type(input, "43 热热热");
	expect(previewLayer).toHaveBeenLastCalledWith("home", expect.objectContaining({ text: "43 热热热", style: { color: "transparent" } }));
	expect(read()).toBe(tightText);
	await command(input, "Enter", { metaKey: true });
	expect(document.activeElement).toBe(surface);
	expect(studio.onBusyChange).toHaveBeenLastCalledWith(false);
	expect(surface.querySelector("[data-inline-text-frame]")).toBeNull();
	expect(surface.querySelector("[data-layer-handle=ne]")).toBeTruthy();
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(parseLayers(read())[0]).toMatchObject({ text: "43 热热热", style: { left: 93, width: 116, color: "#123456" } });
	expect(read()).not.toContain("transparent");
	expect(previewLayer.mock.calls.at(-1)?.[1]?.style?.color).not.toBe("transparent");
	replay(tightText);
	expect(read()).toBe(tightText);
	expect(surface.querySelector("textarea")).toBeNull();
});

it.each(["Escape", "unmount", "switch", "blur"])("Studio 编辑退出（%s）清除遮色，失焦只提交一次", async (reason) => {
	const { input, previewLayer, read, saveLayerEdit, close, render, surface } = await editTightText();
	type(input, "确定");
	expect(previewLayer).toHaveBeenLastCalledWith("home", expect.objectContaining({ style: { color: "transparent" } }));
	if (reason === "Escape") await command(input, reason);
	if (reason === "unmount") close();
	if (reason === "switch") await render(0, "next");
	if (reason === "blur") await act(async () => input.blur());
	expect(saveLayerEdit).toHaveBeenCalledTimes(reason === "blur" ? 1 : 0);
	if (reason === "blur") expect(parseLayers(read())[0].text).toBe("确定");
	else {
		expect(read()).toBe(tightText);
		expect(previewLayer).toHaveBeenCalledWith("home", null);
	}
	expect(input.isConnected).toBe(false);
	expect(previewLayer.mock.calls.filter(([id]) => id === "home").at(-1)?.[1]?.style?.color).not.toBe("transparent");
	if (reason === "Escape") expect(document.activeElement).toBe(surface);
});

it.each([false, true])("Studio 同版 HMR 恢复当前内联遮色和草稿但不重置焦点，退出后迟到的重绘不重放（流式 %s）", async (flow) => {
	const file = flow ? dynamic : tightText;
	const items = flow ? [{ ...elements[0], text: "重置" }] : [];
	const studio = { ...studioHost(), pick: { x: flow ? 310 : 134, y: flow ? 425 : 91, deep: false, enter: true, nonce: 1 } };
	const { render, props, world, saveLayerEdit, read } = await mount(file, undefined, false, undefined, items, studio);
	const preview = vi.mocked(flow ? props.bridge.previewElementStyle : props.bridge.previewLayer);
	const input = world.querySelector("textarea")!;
	preview.mockClear();
	props.paintTick = 1;
	await render(0);
	expect(preview).toHaveBeenLastCalledWith("home", expect.objectContaining({ style: { color: "transparent" } }));
	type(input, "未提交");
	input.setSelectionRange(1, 2);
	preview.mockClear();
	await render(1);
	expect(preview).toHaveBeenLastCalledWith("home", expect.objectContaining({ text: "未提交", style: { color: "transparent" } }));
	expect(world.querySelector("textarea")).toBe(input);
	expect(document.activeElement).toBe(input);
	expect([input.selectionStart, input.selectionEnd]).toEqual([1, 2]);
	const paint = Promise.withResolvers<string>();
	props.session.readFrameSource = () => paint.promise;
	await render(2);
	await command(input, "Escape");
	preview.mockClear();
	await act(async () => { paint.resolve(file); });
	expect(preview).not.toHaveBeenCalled();
	expect(saveLayerEdit).not.toHaveBeenCalled();
	expect(read()).toBe(file);
});

it("Studio 描边和内距计入单行文字的原子扩宽，不挤掉末字", async () => {
	const file = tightText.replace('whiteSpace:"pre"', 'border:"4px solid #111",boxSizing:"border-box",paddingLeft:3,overflow:"hidden"');
	const { world, saveLayerEdit, read } = await mount(file, undefined, false, undefined, [], studioHost());
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	await act(async () => { surface.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 70, clientY: 45 })); });
	const frame = surface.querySelector<HTMLElement>("[data-inline-text-frame]")!;
	const mirror = frame.querySelector<HTMLElement>('[aria-hidden="true"]')!;
	Object.defineProperty(mirror, "offsetWidth", { value: 112 });
	const input = frame.querySelector("textarea")!;
	type(input, "重置筛选");
	expect(frame.style.width).toBe("125px");
	await command(input, "Enter");
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(parseLayers(read())[0]).toMatchObject({ text: "重置筛选", style: { left: 88.5, width: 125, color: "#123456" } });
});

it("Studio 的 39px 行高在 29px 居中框中保持原字形位置，后续行只向下延展", async () => {
	const file = tightText.replace('lineHeight:"29px"', 'lineHeight:"39px",display:"flex",alignItems:"center"');
	const { world } = await mount(file, undefined, false, undefined, [], studioHost());
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
		return this.closest("[data-inline-text-frame]") && this.textContent?.includes("\n") ? 78 : 39;
	});
	try {
		await act(async () => { surface.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 70, clientY: 45 })); });
		const frame = surface.querySelector<HTMLElement>("[data-inline-text-frame]")!;
		expect(frame.style).toMatchObject({ top: "75px", height: "39px" });
		type(frame.querySelector("textarea")!, "重置\n筛选");
		expect(frame.style).toMatchObject({ top: "75px", height: "78px" });
	} finally { height.mockRestore(); }
});

it.each(["100%", "fit-content"])("Studio 流式 %s 文字保留布局，固定宽纵向增长，提交仅修改内容", async (widthMode) => {
	const layer = { ...elements[0], widthMode, heightMode: "auto", text: "重置", style: {
		...elements[0].style, display: "flex", alignItems: "center", justifyContent: "center", paddingLeft: 8, paddingRight: 8, height: 44,
	} };
	const studio = studioHost();
	const { props, world, read, saveLayerEdit, render } = await mount(dynamic, undefined, false, undefined, [layer], studio);
	props.studio!.pick = { x: 310, y: 425, deep: false, nonce: 1, enter: true };
	await render(0);
	const editor = world.querySelector<HTMLElement>("[data-inline-text-frame]")!;
	expect(editor?.style).toMatchObject({ paddingLeft: "8px", justifyContent: "center", boxSizing: "border-box" });
	const input = editor.querySelector("textarea")!;
	expect(input.style.textAlign).toBe("center");
	const mirror = editor.querySelector<HTMLElement>('[aria-hidden="true"]')!;
	Object.defineProperties(mirror, { offsetWidth: { value: 180 }, offsetHeight: { value: 64 } });
	type(input, "这是更长的按钮文案");
	expect(editor.style.width).toBe(widthMode === "100%" ? "150px" : "198px");
	expect(editor.style.height).toBe("64px");
	expect(input.getAttribute("wrap")).toBe(widthMode === "100%" ? "soft" : "off");
	expect(props.bridge.previewElementStyle).toHaveBeenLastCalledWith("home", { key: layer.key, style: { color: "transparent" }, text: input.value });
	await command(input, "Enter");
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(elementRules(read())).toEqual([{ key: layer.key, style: {}, text: "这是更长的按钮文案" }]);
});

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

const blocks: ElementLayer[] = [20, 80, 210].map((left, i) => ({
	key: `1.${i + 1}:ab123456`, name: `标题 ${i}`, kind: "text", text: `标题 ${i}`,
	style: { left, top: 40 + i * 10, width: 40 + i * 10, height: 20 },
}));

function clickRow(button: HTMLButtonElement, init: MouseEventInit = {}) {
	act(() => { button.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init })); });
}

it("渲染态列表可增减不连续图层，区间选择后仅移动中间项，保留实例覆盖并整批撤销", async () => {
	const before = updateElementRule(dynamic, blocks[1].key, { left: 2, opacity: 0.5 }, "保留文案")!;
	const { host, row, world, props, read, saveLayerEdit, replay } = await mount(before, undefined, false, undefined, blocks);
	const picked = () => world.querySelector<HTMLElement>("[data-layer-selection]")?.dataset.layerSelection;
	clickRow(row(0));
	clickRow(row(2), { metaKey: true });
	expect(picked()).toBe("0 2");
	expect(host.querySelector<HTMLButtonElement>('[aria-label="layer.align.distributeX"]')?.disabled).toBe(true);
	clickRow(row(2), { ctrlKey: true });
	expect(picked()).toBe("0");
	clickRow(row(2), { shiftKey: true });
	expect(picked()).toBe("0 1 2");
	expect(host.querySelectorAll('[data-layer-row][aria-pressed="true"]')).toHaveLength(3);
	expect(host.querySelectorAll('button[aria-label^="layer.align."]')).toHaveLength(9);
	expect(host.querySelector("textarea")).toBeNull();
	await command(row(2), "Delete");
	expect(saveLayerEdit).not.toHaveBeenCalled();
	await pressButton(host, "align.distributeX");
	expect(elementRules(read())).toEqual([{ key: blocks[1].key, style: { left: 30, opacity: 0.5 }, text: "保留文案" }]);
	expect(saveLayerEdit).toHaveBeenCalledTimes(1);
	await pressButton(host, "align.top");
	expect(elementRules(read())).toEqual([
		{ key: blocks[1].key, style: { left: 30, top: -10, opacity: 0.5 }, text: "保留文案" },
		{ key: blocks[2].key, style: { top: -20 } },
	]);
	expect(saveLayerEdit).toHaveBeenCalledTimes(2);
	await pressButton(host, "align.top");
	expect(saveLayerEdit).toHaveBeenCalledTimes(2);
	replay(before);
	expect(props.bridge.previewElementStyle).toHaveBeenLastCalledWith("home", null);
	expect(picked()).toBe("0 1 2");
	expect(world.querySelector<HTMLElement>('[data-layer-member="1"]')?.style.left).toBe("82px");
});

it('工作台流式单层拖角只改动实际调整的轴，拖动位置不会固定布局尺寸',async()=>{
	const studio={...studioHost(),snap:false};
	const {world,read,saveLayerEdit}=await mount(dynamic,undefined,false,undefined,blocks,studio);
	clickRow(studio.left.querySelector<HTMLButtonElement>('[data-layer-row="0"]')!);
	const surface=world.querySelector<HTMLElement>('[data-layer-surface]')!;
	surface.setPointerCapture=vi.fn();
	const drag=async(selector:string,x:number,y:number)=>{
		const target=surface.querySelector<HTMLElement>(selector)!;
		expect(target).toBeTruthy();
		for(const [type,el,clientX,clientY] of [['pointerdown',target,10,20],['pointerup',surface,x,y]] as const)await act(async()=>{
			el.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,pointerId:3,clientX,clientY}));
		});
	};
	expect(surface.querySelectorAll('.vetd-studio-handle')).toHaveLength(4);
	await drag('[data-layer-handle=nw]',7,20);
	expect(elementRules(read())?.[0].style).toMatchObject({width:46,left:-6});
	expect(elementRules(read())?.[0].style).not.toHaveProperty('height');
	expect(saveLayerEdit).toHaveBeenCalledOnce();
});

it("渲染态异步命中支持 Shift 点选、整体拖动预览取消和方向键，不把流式尺寸写死", async () => {
	const { props, world, row, render, read, saveLayerEdit } = await mount(dynamic, undefined, false, undefined, blocks);
	props.bridge.hitElementLayers = vi.fn(async (_, x) => [blocks[x < 80 ? 0 : 1].key]);
	await render(1);
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	const point = (type: string, x: number, shiftKey = false) => act(async () => {
		surface.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x / 2, clientY: 25, shiftKey }));
	});
	for (const x of [30, 90]) for (const type of ["pointerdown", "pointerup"]) await point(type, x, x === 90);
	expect(surface.querySelectorAll("[data-layer-member]")).toHaveLength(2);
	expect(surface.querySelector("[data-layer-handle]")).toBeNull();
	await point("pointerdown", 30);
	await point("pointermove", 50);
	expect(props.bridge.previewElementStyle).toHaveBeenLastCalledWith("home", blocks.slice(0, 2).map(({ key }) => ({ key, style: { left: 20 } })));
	expect(surface.querySelector<HTMLElement>('[data-layer-member="1"]')?.style.left).toBe("100px");
	await command(surface, "Escape");
	expect(props.bridge.previewElementStyle).toHaveBeenLastCalledWith("home", null);
	expect(saveLayerEdit).not.toHaveBeenCalled();
	await point("pointerdown", 30);
	await point("pointerup", 60);
	expect(elementRules(read())).toEqual(blocks.slice(0, 2).map(({ key }) => ({ key, style: { left: 30 } })));
	await command(row(1), "ArrowDown", { shiftKey: true });
	expect(elementRules(read())).toEqual(blocks.slice(0, 2).map(({ key }) => ({ key, style: { left: 30, top: 10 } })));
	expect(saveLayerEdit.mock.lastCall?.[3]?.nudge).toEqual([0, 1]);
	expect(saveLayerEdit).toHaveBeenCalledTimes(2);
	await command(row(1), "Escape");
	expect(surface.querySelector("[data-layer-selection]")).toBeNull();
});

it("渲染态框选只取可见内容层，不带上整页容器、裁切区外或隐藏图层", async () => {
	const page = { ...blocks[0], kind: "group" as const, key: "1:abcdef10", style: { left: 0, top: 0, width: 750, height: 1547 } };
	const items = [page, ...blocks.map((item) => ({ ...item, parentKey: page.key })),
		{ ...blocks[0], key: "1.4:ab123456", parentKey: page.key, style: { ...blocks[0].style, visibility: "hidden" } },
		{ ...blocks[0], key: "1.5:ab123456", parentKey: page.key, clip: { left: 20, top: 40, width: 5, height: 5 } }];
	const { host, world, row, read, saveLayerEdit } = await mount(dynamic, undefined, false, undefined, items);
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	for (const [type, x, y] of [["pointerdown", 14, 10], ["pointerup", 90, 54]] as const) await act(async () => {
		surface.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, clientX: x, clientY: y }));
	});
	expect(surface.querySelector<HTMLElement>("[data-layer-selection]")?.dataset.layerSelection).toBe("1 2");
	clickRow(row(0), { metaKey: true });
	expect(surface.querySelector<HTMLElement>("[data-layer-selection]")?.dataset.layerSelection).toBe("0");
	clickRow(row(1), { metaKey: true });
	clickRow(row(2), { metaKey: true });
	await pressButton(host, "align.bottom");
	expect(elementRules(read())).toEqual([{ key: blocks[0].key, style: { top: 10 } }]);
	expect(saveLayerEdit).toHaveBeenCalledOnce();
});

it("渲染态重测按实例键重绑整组选区，外部修改清掉多选，过期节点不参与写入", async () => {
	const { host, row, world, props, external, render, saveLayerEdit } = await mount(dynamic, undefined, false, undefined, blocks);
	clickRow(row(0));
	clickRow(row(2), { metaKey: true });
	vi.mocked(props.bridge.readElementLayers).mockResolvedValue([blocks[1], blocks[0], { ...blocks[2], source: "frames/home.tsx:1:42", revision: "12345678" }]);
	await render(1);
	expect(world.querySelector<HTMLElement>("[data-layer-selection]")?.dataset.layerSelection).toBe("1 2");
	expect(host.textContent).toContain("layer.waitRefresh");
	await command(row(1), "ArrowRight");
	expect(saveLayerEdit).not.toHaveBeenCalled();
	external(dynamic + "\n");
	await render(2);
	expect(world.querySelector("[data-layer-selection]")).toBeNull();
});

it("批量分布前复核整个选区：即使只换掉不移动的端点也不能留下部分覆盖", async () => {
	const { host, row, read, props } = await mount(dynamic, undefined, false, undefined, blocks);
	clickRow(row(0));
	clickRow(row(2), { shiftKey: true });
	vi.mocked(props.bridge.readElementLayers).mockResolvedValue([{ ...blocks[0], key: "1.1:76543210" }, ...blocks.slice(1)]);
	await pressButton(host, "align.distributeX");
	expect(read()).toBe(dynamic);
	expect(props.bridge.previewElementStyle).toHaveBeenLastCalledWith("home", null);
	expect(host.querySelectorAll('[data-layer-row][aria-pressed="true"]')).toHaveLength(0);
});

it("带缩放父级的图层不按错误坐标系移动整组", async () => {
	const { host, row, props, saveLayerEdit } = await mount(dynamic, undefined, false, undefined, [{ ...blocks[0], transformedParent: true }, blocks[1]]);
	clickRow(row(0));
	clickRow(row(1), { shiftKey: true });
	expect(host.querySelector<HTMLButtonElement>('[aria-label="layer.align.left"]')?.disabled).toBe(true);
	await command(row(0), "ArrowRight");
	expect(saveLayerEdit).not.toHaveBeenCalled();
	expect(props.bridge.previewElementStyle).not.toHaveBeenCalledWith("home", expect.any(Array));
});

it("按住选中容器内的文字拖动时移动整组，单击仍可切换到文字层", async () => {
	const group = { ...blocks[0], kind: "group" as const, text: undefined };
	const label = { ...blocks[0], key: "1.1.1:abcdef01", parentKey: group.key };
	const { props, world, row, read, render } = await mount(dynamic, undefined, false, undefined, [group, label, blocks[1]]);
	props.bridge.hitElementLayers = vi.fn(async () => [label.key, group.key]);
	await render(1);
	clickRow(row(0));
	clickRow(row(2), { metaKey: true });
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	const point = (type: string, x: number) => act(async () => {
		surface.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x / 2, clientY: 25 }));
	});
	await point("pointerdown", 30);
	await point("pointerup", 40);
	expect(elementRules(read())).toEqual([group, blocks[1]].map(({ key }) => ({ key, style: { left: 10 } })));
	for (const type of ["pointerdown", "pointerup"]) await point(type, 40);
	expect(surface.querySelector<HTMLElement>("[data-layer-selection]")?.dataset.layerSelection).toBe("1");
});

it("静态图层与渲染态共用不连续多选和收起属性后的快捷排版入口", async () => {
	const { host, row, read, saveLayerEdit } = await mount();
	clickRow(row(0));
	clickRow(row(1), { metaKey: true });
	expect(host.querySelectorAll('[data-layer-row][aria-pressed="true"]')).toHaveLength(2);
	await pressButton(host, "collapse", 1);
	expect(host.querySelector('[aria-label="layer.align.tidy"]')).toBeTruthy();
	await pressButton(host, "align.left");
	expect(parseLayers(read()).map(({ style }) => style.left)).toEqual([210, 210]);
	expect(saveLayerEdit).toHaveBeenCalledOnce();
});

it.each([true, false])("切换选区不撤回已提交文字，未提交草稿仍可撤回（静态 %s）", async (fixed) => {
	const { props, host, row, read } = await mount(fixed ? source : dynamic, undefined, false, undefined, elements.map((e) => ({ ...e, text: e.name })));
	const preview = fixed ? props.bridge.previewLayer : props.bridge.previewElementStyle;
	act(() => row(1).click());
	const input = host.querySelector("textarea")!;
	type(input, "已提交");
	await command(input, "Enter");
	expect(read()).toContain("已提交");
	act(() => row(0).click());
	expect(preview).toHaveBeenLastCalledWith("home", expect.objectContaining({ text: "已提交" }));
	const field = fieldOf(host, "left");
	type(field, "373");
	act(() => row(1).click());
	expect(preview).toHaveBeenLastCalledWith("home", null);
});

it("动态方向键传入连续微调标识，撤销同时清理 iframe 和未完成的属性输入", async () => {
	const { props, world, host, row, saveLayerEdit, read, replay } = await mount(dynamic, undefined, false, undefined, elements);
	act(() => row(1).click());
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	await command(surface, "ArrowRight");
	await command(surface, "ArrowRight");
	expect(elementRules(read())?.[0].style.left).toBe(2);
	expect(saveLayerEdit.mock.lastCall?.[3]?.nudge).toEqual([1]);
	type(fieldOf(host, "fontSize"), "36");
	replay(dynamic);
	expect(props.bridge.previewElementStyle).toHaveBeenLastCalledWith("home", null);
	expect(fieldOf(host, "fontSize").value).toBe("24");
});

it("渲染树按 DOM 顺序精简、可展开完整路径，选中后能沿面包屑回到祖先", async () => {
	const items = [
		{ ...elements[0], name: "Page", key: "1:11111111", parentKey: null },
		{ ...elements[0], name: "Wrapper", key: "1.1:22222222", parentKey: "1:11111111", simple: true },
		{ ...elements[0], name: "Submit", key: "1.1.1:33333333", parentKey: "1.1:22222222" },
		{ ...elements[1], name: "Footer", key: "1.2:44444444", parentKey: "1:11111111" },
	];
	const { host, row, world } = await mount(dynamic, undefined, false, undefined, items);
	const names = () => [...host.querySelectorAll("[data-layer-row]")].map((el) => el.textContent);
	expect(names()).toEqual(["Page", "Submit", "Footer"]);
	await pressButton(host, "simplify");
	expect(names()).toEqual(["Page", "Wrapper", "Submit", "Footer"]);
	await pressButton(host, "collapseBranch");
	expect(names()).toEqual(["Page"]);
	const surface = world.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	for (const type of ["pointerdown", "pointerup"]) await act(async () => {
		surface.dispatchEvent(new PointerEvent(type, { clientX: 156, clientY: 215, bubbles: true, pointerId: 8 }));
	});
	expect(row(2)?.getAttribute("aria-pressed")).toBe("true");
	const path = host.querySelector('nav[aria-label="layer.path"]')!;
	expect([...path.querySelectorAll("button")].map((e) => e.textContent)).toEqual(["Page", "Wrapper", "Submit"]);
	act(() => path.querySelector("button")!.click());
	expect(row(0).getAttribute("aria-pressed")).toBe("true");
	await pressButton(host, "collapseBranch");
	type(fieldOf(host, "search"), "Submit");
	expect(names()).toEqual(["Submit"]);
});

it("完整高度切换沿用画布动作，尺寸变化后重测底部元素", async () => {
	const { props, host, row, render, world } = await mount(dynamic, undefined, false, undefined, elements);
	props.expandAction = "expand";
	props.onToggleExpanded = vi.fn();
	await render(0);
	await pressButton(host, "expandHeight");
	expect(props.onToggleExpanded).toHaveBeenCalledWith("home");
	props.expandAction = "collapse";
	props.frame = { ...props.frame, height: 3220, expanded: true };
	vi.mocked(props.bridge.readElementLayers).mockResolvedValueOnce([...elements, { ...elements[0], key: "3:abcdef01", name: "底部按钮", style: { ...elements[0].style, top: 3000 } }]);
	await render(0);
	expect(row(2)?.textContent).toBe("底部按钮");
	act(() => row(2).click());
	expect(world.querySelector<HTMLElement>("[data-layer-selection]")?.style.top).toBe("3000px");
	await pressButton(host, "collapseHeight");
	expect(props.onToggleExpanded).toHaveBeenCalledTimes(2);
});

it("展开后即使首次测量仍是旧高度，iframe resize 也会重新测量，旧回包不能覆盖底部图层", async () => {
	const { props, render, row, world, close, saveLayerEdit } = await mount(dynamic, undefined, false, undefined, elements);
	const resized = new Set<() => void>();
	props.bridge.onLayerResize = (frameId, handler) => {
		expect(frameId).toBe("home");
		resized.add(handler);
		return () => { resized.delete(handler); };
	};
	const reads = vi.spyOn(props.session, "readFrameSource");
	props.frame = { ...props.frame, height: 3200, expanded: true };
	await render(0);
	expect(row(2)).toBeNull();
	const early = Promise.withResolvers<ElementLayer[]>();
	vi.mocked(props.bridge.readElementLayers).mockReturnValueOnce(early.promise).mockResolvedValueOnce([
		...elements, { ...elements[0], key: "3:abcd1234", name: "长页底部", style: { ...elements[0].style, top: 3100 } },
	]);
	const resize = () => act(async () => { for (const fn of resized) fn(); });
	await resize();
	await resize();
	expect(row(2)?.textContent).toBe("长页底部");
	act(() => row(2).click());
	await act(async () => early.resolve(elements));
	expect(world.querySelector<HTMLElement>("[data-layer-selection]")?.style.top).toBe("3100px");
	expect(reads).not.toHaveBeenCalled();
	expect(saveLayerEdit).not.toHaveBeenCalled();
	expect(resized.size).toBe(1);
	close();
	expect(resized.size).toBe(0);
});

it.each([false, true])("同一批次的跨进程重测不能覆盖刚选中或刚清空的图层（清空：%s）", async clear => {
	const studio = studioHost();
	const { props, render, world, saveLayerEdit } = await mount(dynamic, undefined, false, undefined, blocks, studio);
	const row = () => studio.left.querySelector<HTMLButtonElement>('[data-layer-row="0"]')!;
	if (clear) act(() => row().click());
	const response = Promise.withResolvers<ElementLayer[]>();
	vi.mocked(props.bridge.readElementLayers).mockReturnValueOnce(response.promise);
	await render(1);
	await act(async () => {
		if (clear) row().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		else row().click();
		response.resolve([blocks[1], blocks[0], blocks[2]]);
		await response.promise;
	});
	expect(world.querySelector<HTMLElement>('[data-layer-selection]')?.dataset.layerSelection).toBe(clear ? undefined : '1');
	expect(saveLayerEdit).not.toHaveBeenCalled();
});

it("重测时只移动下标不丢选中项的输入草稿和面板状态；切换元素才重置", async () => {
	const target = { ...elements[0], text: "保存" };
	const { props, host, row, render, saveLayerEdit } = await mount(dynamic, undefined, false, undefined, [target]);
	act(() => row(0).click());
	await pressButton(host, "splitPadding");
	const input = host.querySelector("textarea")!;
	type(input, "未完成草稿");
	vi.mocked(props.bridge.readElementLayers).mockResolvedValue([{ ...elements[1], text: "上方元素" }, target]);
	props.frame = { ...props.frame, height: 3200, expanded: true };
	await render(0);
	expect(row(1).getAttribute("aria-pressed")).toBe("true");
	expect(host.querySelector("textarea")?.value).toBe("未完成草稿");
	expect(host.querySelector("textarea")).toBe(input);
	expect(fieldOf(host, "paddingLeft")).toBeTruthy();
	act(() => row(0).click());
	expect(host.querySelector("textarea")?.value).toBe("上方元素");
	expect(saveLayerEdit).not.toHaveBeenCalled();
});

it.each(["Enter", "Escape"])("resize 读到未提交的透明度预览时，%s 仍以原稿为准", async (finish) => {
	const target = { ...elements[0], style: { ...elements[0].style, opacity: 0.8 } };
	const { props, render, row, host, saveLayerEdit, read } = await mount(dynamic, undefined, false, undefined, [target]);
	act(() => row(0).click());
	const input = fieldOf(host, "opacity");
	act(() => input.focus());
	type(input, "50");
	expect(props.bridge.previewElementStyle).toHaveBeenLastCalledWith("home", { key: target.key, style: { opacity: 0.5 } });
	vi.mocked(props.bridge.readElementLayers).mockResolvedValue([{ ...target, style: { ...target.style, opacity: 0.5, width: 210 } }]);
	props.frame = { ...props.frame, width: 950 };
	await render(0);
	expect(fieldOf(host, "opacity")).toBe(input);
	expect(input.value).toBe("50");
	expect(fieldOf(host, "width").value).toBe("210");
	await command(input, finish);
	expect(saveLayerEdit).toHaveBeenCalledTimes(finish === "Enter" ? 1 : 0);
	expect(elementRules(read())).toEqual(finish === "Enter" ? [{ key: target.key, style: { opacity: 0.5 } }] : []);
	expect(input.value).toBe(finish === "Enter" ? "50" : "80");
});

it("Esc 发生在 resize 回包前时丢弃旧预览，并以取消后的画框布局重新测量", async () => {
	const target = { ...elements[0], style: { ...elements[0].style, opacity: 0.8 } };
	const { props, render, row, host, saveLayerEdit } = await mount(dynamic, undefined, false, undefined, [target]);
	act(() => row(0).click());
	const input = fieldOf(host, "opacity");
	act(() => input.focus());
	type(input, "50");
	const old = Promise.withResolvers<ElementLayer[]>();
	vi.mocked(props.bridge.readElementLayers).mockReturnValueOnce(old.promise).mockResolvedValueOnce([
		{ ...target, style: { ...target.style, width: 215 } },
	]);
	props.frame = { ...props.frame, width: 950 };
	await render(0);
	await command(input, "Escape");
	await act(async () => old.resolve([{ ...target, style: { ...target.style, width: 160, opacity: 0.5 } }]));
	expect(input.value).toBe("80");
	expect(fieldOf(host, "width").value).toBe("215");
	expect(saveLayerEdit).not.toHaveBeenCalled();
});

it("流式盒模型只显式改尺寸，支持恢复自动、四边内距、描边、阴影和排版", async () => {
	const { host, row, read } = await mount(dynamic, undefined, false, undefined, elements);
	act(() => row(0).click());
	const style = () => elementRules(read())?.[0]?.style;
	await enterField(fieldOf(host, "width"), "220");
	expect(style()).toEqual({ width: 220 });
	await pressButton(host, "autoWidth");
	await enterField(fieldOf(host, "padding"), "12");
	await pressButton(host, "splitPadding");
	await enterField(fieldOf(host, "paddingLeft"), "16");
	await enterField(fieldOf(host, "lineHeight"), "28");
	await pressButton(host, "alignCenter");
	await pressButton(host, "italic");
	await pressButton(host, "underline");
	await enterField(fieldOf(host, "strokeWidth"), "2");
	await pressButton(host, "addShadow");
	expect(style()).toMatchObject({ width: "auto", paddingLeft: 16, paddingRight: 12, paddingTop: 12, paddingBottom: 12,
		lineHeight: "28px", textAlign: "center", fontStyle: "italic", textDecoration: "underline", border: "2px solid #000000", boxShadow: expect.stringContaining("12px") });
	expect(style()).not.toHaveProperty("height");
	await command(row(0), "ArrowLeft");
	expect(style()?.left).toBe(-1);
	expect(style()?.width).toBe("auto");
	await pressButton(host, "hide", 1);
	expect(elementRules(read())?.[1]).toEqual({ key: elements[1].key, style: { visibility: "hidden" } });
	await pressButton(host, "show");
	expect(elementRules(read())?.[1].style.visibility).toBe("visible");
});

it("无效字段给出校验提示，不能写入或保留错误预览", async () => {
	const { host, row, saveLayerEdit } = await mount(dynamic, undefined, false, undefined, elements);
	act(() => row(0).click());
	const input = fieldOf(host, "opacity");
	type(input, "200");
	expect(input.getAttribute("aria-invalid")).toBe("true");
	expect(host.querySelector('[role="alert"]')?.textContent).toBe("layer.invalidOpacity");
	await command(input, "Enter");
	expect(saveLayerEdit).not.toHaveBeenCalled();
});

const authored = 'export default function Home(){return <main><button>甲</button><button className="text-sm">提交</button></main>}';
function compiled(code: string, text: string, key = elements[0].key): ElementLayer {
	return { ...elements[0], key, tag: "button", name: text, text, translate: "none", instances: 1,
		revision: elementRevision(code), source: `frames/home.tsx:1:${code.lastIndexOf("<button")}` };
}

it("工作台只按唯一显式图层名跟随外部文案修改，绝不把草稿写入重载后的图层", async () => {
	const studio = studioHost();
	const file = source.replace(/<div (?=style=\{\{[^}]*"left":300)/, '<div data-layer-name="CTA" ');
	expect(parseLayers(file)[1].name).toBe("CTA");
	const { external, render, saveLayerEdit } = await mount(file, undefined, false, undefined, [], studio);
	const row = () => studio.left.querySelector<HTMLButtonElement>('[data-layer-row="1"]')!;
	act(() => row().click());
	const next = file.replace("立即查询", "查看车源");
	external(next);
	await render(1);
	expect(row().getAttribute("aria-pressed")).toBe("true");
	expect(studio.onSelection.mock.lastCall?.[0]?.anchor.element.text).toBe("查看车源");
	const draft = studio.right.querySelector("textarea")!;
	type(draft, "仍在编辑");
	external(file);
	await render(2);
	expect(row().getAttribute("aria-pressed")).toBe("false");
	expect(notify).toHaveBeenCalledWith(expect.objectContaining({ message: "layer.conflict" }));
	await command(draft, "Enter");
	expect(saveLayerEdit).not.toHaveBeenCalled();
	act(() => row().click());
	external(next.replace('<div style=', '<div data-layer-name="CTA" style='));
	await render(3);
	expect(row().getAttribute("aria-pressed")).toBe("false");
});

it("工作台流式选区只在唯一命名节点收到新源码对应的单实例测量后恢复", async () => {
	const studio = studioHost();
	const file = authored.replace('<button className=', '<button data-layer-name="CTA" className=');
	const { props, external, render, saveLayerEdit } = await mount(file, undefined, false, undefined, [compiled(file, "提交")], studio);
	const row = () => studio.left.querySelector<HTMLButtonElement>('[data-layer-row="0"]')!;
	act(() => row().click());
	const next = file.replace("甲", "其他操作").replace("提交", "确认");
	external(next);
	await render(1);
	expect(row().getAttribute("aria-pressed")).toBe("false");
	vi.mocked(props.bridge.readElementLayers).mockResolvedValue([compiled(next, "确认", "1.2:12345678")]);
	await render(2);
	expect(row().getAttribute("aria-pressed")).toBe("true");
	expect(studio.onSelection.mock.lastCall?.[0]?.anchor.element.text).toBe("确认");
	// A later resize can query the old DOM even after the new revision was acknowledged.
	vi.mocked(props.bridge.readElementLayers).mockResolvedValue([compiled(file, "提交", "1.2:12345678")]);
	await render(3);
	expect(studio.onSelection.mock.lastCall?.[0]?.anchor.element.text).toBe("确认");
	expect(studio.right.querySelector("textarea")?.value).toBe("确认");
	const draft = studio.right.querySelector("textarea")!;
	type(draft, "未提交草稿");
	external(file);
	vi.mocked(props.bridge.readElementLayers).mockResolvedValue([compiled(file, "提交")]);
	await render(4);
	expect(row().getAttribute("aria-pressed")).toBe("false");
	expect(notify).toHaveBeenCalledWith(expect.objectContaining({ message: "layer.conflict" }));
	await command(draft, "Enter");
	expect(saveLayerEdit).not.toHaveBeenCalled();
});

it("单实例连续改字改色与方向键直写同一 JSX，HMR 键变化后仍选中原节点", async () => {
	const item = compiled(authored, "提交");
	const { host, row, props, read, saveLayerEdit, render, replay } = await mount(authored, undefined, false, undefined, [item]);
	act(() => row(0).click());
	expect(host.textContent).toContain("layer.directSource");
	const input = host.querySelector("textarea")!;
	type(input, "确认");
	await command(input, "Enter");
	expect(read()).toBe(authored.replace("提交", '{"确认"}'));
	expect(host.querySelector("textarea")!.value).toBe("确认");
	await enterField(fieldOf(host, "fontSize"), "32");
	await command(row(0), "ArrowRight");
	await command(row(0), "ArrowRight");
	expect(read()).toMatch(/<button>甲<\/button><button[^>]+fontSize: 32/);
	expect(read()).toContain('translate: "2px 0px"');
	expect(read()).not.toContain("text-sm");
	expect(elementRules(read())).toEqual([]);
	expect(saveLayerEdit.mock.calls[0]?.slice(0, 2)).toEqual(["home", authored]);
	for (const [i, call] of saveLayerEdit.mock.calls.slice(1).entries()) expect(call[1]).toBe(saveLayerEdit.mock.calls[i][2]);
	const current = { ...compiled(read(), "确认", "1.1.2:98765432"), style: { ...item.style, fontSize: 32, left: 302 }, translate: "2px" };
	vi.mocked(props.bridge.readElementLayers).mockResolvedValue([current]);
	await render(1);
	expect(row(0).getAttribute("aria-pressed")).toBe("true");
	expect(fieldOf(host, "left").value).toBe("302");
	vi.mocked(props.bridge.readElementLayers).mockResolvedValue([item]);
	replay(authored);
	await render(2);
	expect(host.querySelector("textarea")?.value).toBe("提交");
});

it("旧版本精确坐标不能覆盖新版同位置元素，也不能退回新建旧规则", async () => {
	const { host, row, saveLayerEdit, read } = await mount(authored, undefined, false, undefined, [{ ...compiled(authored, "提交"), revision: "ffabcdef" }]);
	act(() => row(0).click());
	expect(host.textContent).toContain("layer.waitRefresh");
	await command(row(0), "Delete");
	await command(row(0), "ArrowRight");
	expect(saveLayerEdit).not.toHaveBeenCalled();
	expect(read()).toBe(authored);
});

it.each(["delete", "earlier", "hide"])("只有静态兄弟可直接调整或删除；显隐写进 JSX：%s", async (name) => {
	const { host, row, read, saveLayerEdit } = await mount(authored, undefined, false, undefined, [compiled(authored, "提交")]);
	act(() => row(0).click());
	await pressButton(host, name);
	expect(saveLayerEdit).toHaveBeenCalledOnce();
	expect(read()).toContain("<button>甲</button>");
	if (name === "delete") expect(read()).not.toContain("提交");
	if (name === "earlier") expect(read().indexOf("提交")).toBeLessThan(read().indexOf("甲"));
	if (name === "hide") expect(read()).toContain('visibility: "hidden"');
	expect(elementRules(read())).toEqual([]);
});

it.each(["frames/home.tsx:1:61", "components/OrderCard.tsx:3:4"])('共享或循环项 %s 按实例保存且可显式提交带来源的统一修改备注', async (location) => {
	const { props, host, row, read, render, saveLayerEdit } = await mount(authored, undefined, false, undefined,
		[{ ...compiled(authored, "提交"), source: location, instances: 4 }]);
	const submit = vi.fn();
	props.onEditShared = submit;
	await render(0);
	act(() => row(0).click());
	expect(host.textContent).toContain(location.split(":")[0]);
	expect(host.textContent).toContain("layer.repeated");
	await pressButton(host, "onlyHere");
	await enterField(fieldOf(host, "fontSize"), "25");
	expect(elementRules(read())).toEqual([{ key: elements[0].key, style: { fontSize: 25 } }]);
	await pressButton(host, "editShared");
	expect(submit).not.toHaveBeenCalled();
	expect(notify).not.toHaveBeenCalled();
	expect(host.querySelector('form button[type="submit"]')?.textContent).toBe("layer.addSharedNote");
	const input = host.querySelector<HTMLTextAreaElement>("form textarea")!;
	type(input, "把所有按钮改成红色");
	await command(input, "Enter");
	expect(submit).toHaveBeenCalledWith(expect.objectContaining({ kind: "element", frameId: "home", element: expect.objectContaining({ source: location, tag: "button" }) }), "把所有按钮改成红色");
	expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ variant: "success", message: "layer.sharedNoteAdded" }));
	expect(notify.mock.invocationCallOrder[0]).toBeGreaterThan(submit.mock.invocationCallOrder[0]);
	expect(saveLayerEdit).toHaveBeenCalledOnce();
});

it("已有规则先保留实例覆盖，重置按字节恢复原稿", async () => {
	const original = updateElementRule(authored, elements[0].key, { left: 6 }, "历史")!;
	const { host, row, read } = await mount(original, undefined, false, undefined, [compiled(original, "提交")]);
	act(() => row(0).click());
	expect(host.querySelector("textarea")!.value).toBe("历史");
	await enterField(fieldOf(host, "fontSize"), "28");
	expect(read().startsWith(authored)).toBe(true);
	expect(elementRules(read())?.[0]).toMatchObject({ style: { left: 6, fontSize: 28 }, text: "历史" });
	await pressButton(host, "resetElement");
	expect(read()).toBe(authored);
});

it("同一父层有实例覆盖时，改相邻文字不能让已保存的内容指纹失效", async () => {
	const original = updateElementRule(authored, "1.1.1:abcd1234", { color: "#abcdef" })!;
	const { host, row, read } = await mount(original, undefined, false, undefined, [compiled(original, "提交")]);
	act(() => row(0).click());
	const input = host.querySelector("textarea")!;
	type(input, "保存");
	await command(input, "Enter");
	expect(read().startsWith(authored)).toBe(true);
	expect(elementRules(read())).toEqual([{ key: "1.1.1:abcd1234", style: { color: "#abcdef" } }, { key: elements[0].key, style: {}, text: "保存" }]);
});

it.each([true, false])("旧 placeholder 样式可重置，首次改字才将样式与新键一并保存：%s", async (edit) => {
	const legacyKey = "1.1.2:fedc1234";
	const original = updateElementRule(dynamic, legacyKey, { left: 6, color: "#aabbcc" })!;
	const item = { ...elements[0], tag: "input", placeholder: true, legacyKey, text: "姓名" };
	const { host, row, read } = await mount(original, undefined, false, undefined, [item]);
	act(() => row(0).click());
	expect(fieldOf(host, "left").value).toBe("306");
	expect(read()).toBe(original);
	if (edit) {
		const input = host.querySelector("textarea")!;
		type(input, "发件人");
		await command(input, "Enter");
		expect(elementRules(read())).toEqual([{ key: item.key, style: { left: 6, color: "#aabbcc" }, text: "发件人" }]);
	}
	await pressButton(host, "resetElement");
	expect(read()).toBe(dynamic);
});

it("循环暂时只剩一项也可请求统一修改，不能改写模板或删除", async () => {
	const code = 'export default () => <main>{items.map(i => <button>{i.label}</button>)}</main>';
	const { host, row, props, render, read } = await mount(code, undefined, false, undefined, [compiled(code, "提交")]);
	props.onEditShared = vi.fn();
	await render(0);
	act(() => row(0).click());
	expect(host.querySelector('button[aria-label="layer.delete"]')).toBeNull();
	expect(host.textContent).toContain("layer.template");
	await enterField(fieldOf(host, "fontSize"), "21");
	expect(elementRules(read())).toEqual([{ key: elements[0].key, style: { fontSize: 21 } }]);
	await pressButton(host, "editShared");
	expect(host.querySelector("form textarea")).not.toBeNull();
	expect(read().startsWith(code)).toBe(true);
});

it("外部源码换代时同键不续接选区，未完成的草稿不能写回", async () => {
	const { host, props, row, external, render, saveLayerEdit } = await mount(authored, undefined, false, undefined, [compiled(authored, "提交")]);
	act(() => row(0).click());
	const old = host.querySelector("textarea")!;
	type(old, "未提交");
	const edited = authored.replace("提交", "外部");
	external(edited);
	vi.mocked(props.bridge.readElementLayers).mockResolvedValue([compiled(edited, "外部")]);
	await render(1);
	expect(row(0).getAttribute("aria-pressed")).toBe("false");
	expect(host.querySelector("textarea")).toBeNull();
	await command(old, "Enter");
	expect(saveLayerEdit).not.toHaveBeenCalled();
	expect(props.bridge.previewElementStyle).toHaveBeenLastCalledWith("home", null);
});

it("输入越界的圆角或字重时提示有效范围，移动不会写入无效坐标", async () => {
	const { host, row, saveLayerEdit } = await mount(dynamic, undefined, false, undefined, elements);
	act(() => row(0).click());
	for (const [name, value, hint] of [["fontWeight", "1001", "invalidWeight"], ["borderRadius", "-1", "invalidRadius"], ["left", "1000001", "invalidPosition"]]) {
		const input = fieldOf(host, name);
		type(input, value);
		expect(host.querySelector('[role="alert"]')?.textContent).toBe(`layer.${hint}`);
		await command(input, "Enter");
	}
	expect(saveLayerEdit).not.toHaveBeenCalled();
});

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
