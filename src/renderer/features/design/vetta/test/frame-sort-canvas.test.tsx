import type { PluginContext } from "@vetta-org/plugin-sdk";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { translate } from "../../host/translation";
import { StudioContext } from "../../studio/StudioShell";
import { initialWidths } from "../../studio/layout";
import { inferGrid } from "../src/canvas/arrange";
import { BridgeHub } from "../src/canvas/bridge-client";
import { DesignCanvas, type FrameCapture } from "../src/canvas/DesignCanvas";
import * as delivery from "../src/canvas/delivery-capture";
import type { CanvasController } from "../src/canvas/design-runtime";
import * as raster from "../src/canvas/frame-raster";
import * as offscreen from "../src/canvas/offscreen-raster";
import { NotesStore } from "../src/notes/notes-store";
import { DesignSession } from "../src/vetd/design-session";
import { blankFrameSource } from "../src/vetd/scaffold";

const subscribe = () => ({ dispose() {} });
const ctx = {
	fs: {
		watchDirectory: subscribe, listFilesRecursive: async () => [], writeFile: vi.fn(),
		readDir: async () => [..."abcde"].map((id) => ({ name: `${id}.tsx`, path: id, isDirectory: false })),
		readFile: async (id: string) => ({ content: `export const frame = {width:390,height:844,title:"Page ${id}"};` }),
	},
	ui: { registerShortcutScope: subscribe }, conversation: { on: subscribe },
} as unknown as PluginContext;
vi.mock("../src/plugin-context", () => ({ getPluginCtx: () => ctx, notify: vi.fn() }));
vi.mock("../src/history/history-client", async (load) => ({
	...await load<typeof import("../src/history/history-client")>(),
	commitHistory: vi.fn(async () => null),
}));
vi.mock("../src/canvas/live-frame", () => ({ liveFrameIdOf: () => null, pressHoldOrphaned: () => false }));

let cleanup: () => Promise<void>;
afterEach(async () => {
	await cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

async function setup(studio = false, withTrailing = false, viewport?: DesignSession["viewport"]) {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const top = document.createElement('div');
	const trailing = withTrailing ? document.createElement('div') : undefined;
	const selection=vi.fn();
	const previewChange=vi.fn();
	const shell = studio ? { top, trailing, left: 260, right: 260, widths: initialWidths, resize: vi.fn(), onSelectionChange:selection, onPreviewChange:previewChange } : null;
	cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
	const session = new DesignSession(ctx, "/w/demo.vetd");
	if (viewport) session.viewport = viewport;
	const bridge = new BridgeHub();
	const captureRef = { current: null as FrameCapture | null };
	const resolveNoteElementsRef = { current: null as CanvasController["resolveNoteElements"] | null };
	const notes = new NotesStore(ctx.fs, session.dirPath);
	for (const id of "edcba") {
		const i = "abcde".indexOf(id);
		const meta = { title: `Page ${id}`, width: 390, height: 844 };
		session.manifest.frames.push({ id, file: `frames/${id}.tsx`, x: (i % 3) * 470, y: i < 3 ? 0 : 1000, ...meta, meta });
	}
	const render = (suspended: boolean) => act(async () => root.render(
		<StudioContext.Provider value={shell}>
		<DesignCanvas session={session} bridge={bridge} port={5173} cwd="/w" notes={notes} notesVisible suspended={suspended}
			captureRef={captureRef} resolveNoteElementsRef={resolveNoteElementsRef} titleSlot={<span data-test-title="">Demo</span>}
			modeToggle={<button type="button" data-test-preview="">Preview</button>}
			onEngineUnavailable={vi.fn()} onPreviewViewport={vi.fn()} showNotes={vi.fn()} onToggleNotes={vi.fn()} />
		</StudioContext.Provider>,
	));
	await render(false);
	const canvas = host.querySelector<HTMLElement>('[role="application"]')!;
	canvas.setPointerCapture = vi.fn();
	const button = (key: string) => [...canvas.querySelectorAll("button")].find((b) =>
		b.getAttribute("aria-label") === translate(key) || b.textContent === translate(key));
	const sortFrame = (id: string, side = "pick") => canvas.querySelector<HTMLElement>(`[data-sort-frame="${id}"][data-sort-side="${side}"]`);
	const click = (target: HTMLElement | undefined | null, shiftKey = false) => act(async () => {
		expect(target).toBeTruthy();
		target!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, shiftKey }));
		target!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey }));
	});
	const menu = (id: string) => act(async () => {
		canvas.querySelector(`[data-vetd-frame="${id}"]`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
	});
	const escape = () => act(async () => { canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
	return { host, top, trailing, previewChange, session, bridge, captureRef, resolveNoteElementsRef, canvas, menu, button, render, sortFrame, click, escape,selection, order: () => inferGrid(session.manifest.frames).order.join("") };
}

const cardSource = 'export default () => <div style={{position:"relative"}}><div data-layer-name="Card" style={{position:"absolute",left:40,top:32,width:120,height:70}} /></div>';

async function frameGestures(studio = true, source = Promise.resolve(cardSource)) {
	const ui = await setup(studio, false, { x: 34, y: 18, zoom: 0.5 });
	vi.spyOn(ui.session, "readFrameSource").mockReturnValue(source);
	await act(async () => { await import("../src/canvas/LayerEditor"); });
	// Observe the handoff without replacing the actual editor, surface or selection logic.
	const surface = vi.spyOn(await import("../src/canvas/LayerSurface"), "LayerSurface");
	const picks = () => [...new Set(surface.mock.calls.flatMap(([{ studio }]) => studio?.pick ? [studio.pick] : []))];
	const frame = ui.canvas.querySelector<HTMLElement>('[data-vetd-frame="b"]')!;
	const body = frame.querySelector<HTMLElement>("[data-frame-hit]")!;
	const title = frame.querySelector("button")!;
	const board = () => ui.session.manifest.frames.find(({ id }) => id === "b")!;
	// (296,50) = viewport origin + (frame origin + (54,64)) * 0.5. Each event
	// gets its own React commit: pointer capture must outlive the editor mounting.
	const send = (target: HTMLElement, type: string, init: PointerEventInit = {}) => act(async () => {
		if (type === "pointerdown") target.setPointerCapture = vi.fn();
		const EventType = type === "click" || type === "dblclick" ? MouseEvent : PointerEvent;
		const options: PointerEventInit = { bubbles: true, cancelable: true, button: 0, pointerId: 7,
			buttons: type === "pointerdown" || type === "pointermove" ? 1 : 0, clientX: 296, clientY: 50, ...init };
		target.dispatchEvent(new EventType(type, options));
	});
	const release = async (target: HTMLElement, init: PointerEventInit = {}) => {
		await send(target, "pointerup", init);
		await send(target, "lostpointercapture", init);
		await send(target, "click", init);
	};
	return { ...ui, frame, body, board, title, send, release, picks };
}

it("Studio 未激活主体按下先选板，松手才按起点选层；屏幕抖动不写历史", async () => {
	const { canvas, body, frame, send, release, picks, session, selection } = await frameGestures();
	await send(body, "pointerdown");
	expect(body.setPointerCapture).toHaveBeenCalledWith(7);
	expect(frame.querySelector("[data-frame-hit]")).toBe(body);
	expect(canvas.querySelector("[data-layer-surface]")).toBeTruthy();
	expect(picks()).toEqual([]);
	await send(body, "pointermove", { clientX: 298, clientY: 52 });
	expect(frame.style.transform).toBe("");
	await release(body, { clientX: 298, clientY: 52 });
	expect(picks()).toEqual([{ x: 54, y: 64, deep: false, nonce: expect.any(Number) }]);
	expect(picks()[0]).not.toHaveProperty("enter");
	expect(selection).toHaveBeenLastCalledWith(expect.objectContaining({ frameId: "b", layerName: "Card" }));
	expect(frame.querySelector("[data-frame-handle],[data-vetd-radius-handle]")).toBeNull();
	expect(session.undoHistory.canUndo).toBe(false);
});

it("Studio 空选时图层面接管左键，但右键仍由画板菜单处理", async () => {
	const { host, canvas, click } = await frameGestures();
	await click(host.querySelector('[data-studio-frame="b"]'));
	const surface = canvas.querySelector<HTMLElement>("[data-layer-surface]")!;
	const rightClick = () => act(async () => {
		surface.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 25, clientY: 20 }));
	});
	await rightClick();
	expect(canvas.querySelector("[data-frame-context-menu]")).toBeTruthy();
	expect(canvas.querySelector("[data-layer-selection]")).toBeNull();
	await click(host.querySelector('[data-layer-row="0"]'));
	await rightClick();
	expect(canvas.querySelector("[data-frame-context-menu]")).toBeNull();
	expect(document.querySelector("[data-layer-menu]")).toBeTruthy();
});

it.each([false, true])("Studio 冷挂载连点只在收到原生双击时编辑文本：%s", async (double) => {
	const delayed = Promise.withResolvers<string>();
	const { body, canvas, send, release, picks, session } = await frameGestures(true, delayed.promise);
	for (const detail of [1, 2]) {
		await send(body, "pointerdown");
		await release(body, { detail });
	}
	if (double) await send(body, "dblclick", { detail: 2 });
	await act(async () => delayed.resolve('export default () => <div style={{position:"relative"}}><div style={{position:"absolute",left:40,top:32,width:120,height:70}}>文字</div></div>'));
	expect(picks()).toHaveLength(1);
	expect(picks()[0]).toMatchObject({ x: 54, y: 64, deep: false });
	if (double) expect(picks()[0]).toHaveProperty("enter", true);
	else expect(picks()[0]).not.toHaveProperty("enter");
	expect(!!canvas.querySelector("[data-layer-selection]")).toBe(!double);
	expect(!!canvas.querySelector("[data-selection-ask]")).toBe(!double);
	expect(canvas.querySelector<HTMLTextAreaElement>("[data-layer-surface] textarea")?.value).toBe(double ? "文字" : undefined);
	expect(session.undoHistory.canUndo).toBe(false);
});

it.each(["drag", "pointercancel"])("Studio 冷挂载期间第二下改为 %s 不重放首击或误触双击", async (kind) => {
	const delayed = Promise.withResolvers<string>();
	const { body, send, release, picks } = await frameGestures(true, delayed.promise);
	await send(body, "pointerdown");
	await release(body);
	await send(body, "pointerdown");
	if (kind === "drag") await send(body, "pointermove", { clientX: 306 });
	else await send(body, "pointercancel");
	await act(async () => delayed.resolve(cardSource));
	await release(body);
	await send(body, "dblclick", { detail: 2 });
	expect(picks()).toEqual([]);
});

it("Studio 冷挂载同板先点 A 再点 B，编辑器就绪时只选择最后的 B", async () => {
	const delayed = Promise.withResolvers<string>();
	const { body, send, release, picks, selection } = await frameGestures(true, delayed.promise);
	for (const clientX of [296, 386]) {
		await send(body, "pointerdown", { clientX });
		await release(body, { clientX });
	}
	await act(async () => delayed.resolve(`export default () => <div style={{position:"relative"}}>
		<div data-layer-name="A" style={{position:"absolute",left:40,top:32,width:120,height:70}} />
		<div data-layer-name="B" style={{position:"absolute",left:220,top:32,width:120,height:70}} />
	</div>`));
	expect(picks()).toEqual([{ x: 234, y: 64, deep: false, nonce: expect.any(Number) }]);
	expect(selection).toHaveBeenLastCalledWith(expect.objectContaining({ frameId: "b", layerName: "B" }));
});

it.each(["move", "up", "return"])("Studio 主体到达 3 屏幕像素后只拖画板，回到原位也不是点击：%s", async (path) => {
	const { body, send, release, picks, board, session } = await frameGestures();
	await send(body, "pointerdown");
	if (path !== "up") await send(body, "pointermove", { clientX: 299 });
	if (path === "return") await send(body, "pointermove");
	await release(body, { clientX: path === "return" ? 296 : 299 });
	await send(body, "dblclick", { detail: 2 });
	expect(board().x).toBe(path === "return" ? 470 : 476);
	expect(session.undoHistory.canUndo).toBe(path !== "return");
	expect(picks()).toEqual([]);
});

it("Studio 移动画板时显示多条对齐线与成对间距，临时旁路再恢复，松手清理且不写无效历史", async () => {
	// Exercise the real viewport and drag pipeline, not Electron's offscreen raster scheduler.
	const useRasters = raster.useFrameRasters;
	const setViewport = vi.fn();
	vi.spyOn(raster, "useFrameRasters").mockImplementation((opts) => ({ ...useRasters(opts), setViewport }));
	vi.stubGlobal("ResizeObserver", class {
		constructor(private readonly update: (entries: ResizeObserverEntry[]) => void) {}
		observe(target: HTMLElement) {
			if (!target.hasAttribute("data-studio-surface")) return;
			Object.defineProperties(target, { clientWidth: { value: 820 }, clientHeight: { value: 475 } });
			this.update([]);
		}
		disconnect() {}
	});
	const { body, frame, canvas, send, release, session } = await frameGestures();
	const labels = () => Array.from(canvas.querySelectorAll('[data-studio-distance="x"]'), (n) => n.textContent);
	await send(body, "pointerdown");
	await send(body, "pointermove", { clientX: 300, clientY: 52 });
	expect(labels()).toEqual(["80", "80"]);
	expect(canvas.querySelectorAll('[data-studio-line="y"]')).toHaveLength(3);
	expect(frame.querySelector('[data-frame-size]')).toBeNull();
	for (const down of [true, false]) {
		await act(async () => {
			window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { key: 'Meta', metaKey: down }));
			await new Promise<void>((done) => window.requestAnimationFrame(() => done()));
		});
		expect(labels()).toEqual(down ? [] : ["80", "80"]);
	}
	await release(body, { clientX: 300, clientY: 52 });
	expect(canvas.querySelector('[data-studio-guides]')).toBeNull();
	expect(session.undoHistory.canUndo).toBe(false);
	await send(body, "pointerdown");
	await send(body, "pointermove", { clientX: 326, clientY: 50 });
	expect(labels()).toEqual(["20"]);
	await act(async () => { canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
	expect(canvas.querySelector('[data-studio-guides]')).toBeNull();
	await release(body, { clientX: 326, clientY: 50 });
	expect(session.undoHistory.canUndo).toBe(false);
});

it.each(["pointercancel", "lostpointercapture", "switch"])("Studio 取消或切走再切回后松手不重放主体落点：%s", async (reason) => {
	const { body, host, click, send, release, picks, session } = await frameGestures();
	await send(body, "pointerdown");
	if (reason === "switch") {
		for (const id of ["a", "b"]) await click(host.querySelector(`[data-studio-frame="${id}"]`));
	} else await send(body, reason);
	await release(body);
	expect(picks()).toEqual([]);
	expect(session.undoHistory.canUndo).toBe(false);
});

it.each(["ctrlKey", "metaKey"])("Studio %s 按下即穿透且不重复派发，Shift 多选不选层", async (modifier) => {
	const { host, body, send, release, picks } = await frameGestures();
	const keys = { [modifier]: true };
	await send(body, "pointerdown", keys);
	expect(picks()).toEqual([expect.objectContaining({ x: 54, y: 64, deep: true })]);
	expect(body.setPointerCapture).not.toHaveBeenCalled();
	await release(body, keys);
	await send(body, "dblclick", keys);
	const other = host.querySelector<HTMLElement>('[data-vetd-frame="a"] [data-frame-hit]')!;
	await send(other, "pointerdown", { shiftKey: true });
	await release(other, { shiftKey: true });
	expect(host.querySelectorAll('[data-studio-frame][aria-pressed="true"]')).toHaveLength(2);
	expect(picks()).toHaveLength(1);
});

it("Studio 点击同板标题清除 B 的选区，保留渲染树中 A 的锁定状态", async () => {
	const file = 'export default () => <main className="flex"><span>A</span><span>B</span></main>';
	const { bridge, host, canvas, title, send, release, click } = await frameGestures(true, Promise.resolve(file));
	vi.spyOn(bridge, "readElementLayers").mockResolvedValue(["A", "B"].map((name, index) => ({
		key: `1.${index + 1}:abcd1234`, parentKey: null, kind: "text", tag: "span", name, text: name,
		style: { left: index * 150, top: 10, width: 100, height: 40 },
	})));
	await click(host.querySelector('[data-studio-frame="b"]'));
	const lock = (action: "lock" | "unlock") => host.querySelector<HTMLElement>('[data-layer-row="0"]')?.parentElement
		?.querySelector<HTMLButtonElement>(`[aria-label="${translate(`layer.${action}`)}"]`);
	await click(lock("lock"));
	await click(host.querySelector('[data-layer-row="1"]'));
	expect(lock("unlock")).toBeTruthy();
	expect(canvas.querySelector('[data-layer-selection="1"]')).toBeTruthy();
	const surface = canvas.querySelector("[data-layer-surface]");
	await send(title, "pointerdown");
	await release(title);
	expect(canvas.querySelector("[data-layer-selection]")).toBeNull();
	expect(host.querySelector('[data-layer-row][aria-pressed="true"]')).toBeNull();
	expect(lock("unlock")).toBeTruthy();
	expect(canvas.querySelector("[data-layer-surface]") === surface).toBe(true);
});

it("Studio 标题从已选层切回画板，轻点、双击重命名和拖动都不选层", async () => {
	const { host, frame, board, title, send, release, picks, session, click } = await frameGestures();
	await click(host.querySelector('[data-studio-frame="b"]'));
	await click(host.querySelector('[data-layer-row="0"]'));
	expect(host.querySelector("[data-layer-selection]")).toBeTruthy();
	await send(title, "pointerdown");
	expect(host.querySelector("[data-layer-selection]")).toBeNull();
	for (const selector of ["[data-frame-handle]", "[data-vetd-radius-handle]"]) {
		expect(frame.querySelectorAll(`${selector}.z-30`)).toHaveLength(4);
	}
	await send(title, "pointermove", { clientX: 298 });
	await release(title, { clientX: 298 });
	await send(title, "pointerdown");
	await release(title);
	await send(title, "dblclick", { detail: 2 });
	const input = frame.querySelector("input")!;
	expect(input.value).toBe("Page b");
	expect(session.undoHistory.canUndo).toBe(false);
	await act(async () => { input.focus(); input.blur(); });
	const renamed = frame.querySelector("button")!;
	await send(renamed, "pointerdown");
	await send(renamed, "pointermove", { clientX: 320 });
	await release(renamed, { clientX: 320 });
	expect(board().x).toBe(518);
	expect(picks()).toEqual([]);
});

it("Studio 已激活空板可拖主体，缩放和圆角只改各自属性，平移时让位", async () => {
	const { body, frame, board, title, canvas, send, release, picks } = await frameGestures(true, Promise.resolve(blankFrameSource("Blank", 390, 844)));
	await send(title, "pointerdown");
	await release(title);
	await send(body, "pointerdown");
	await release(body);
	for (const target of [body, frame.querySelector<HTMLElement>('[data-frame-handle="se"]')!, frame.querySelector<HTMLElement>('[data-vetd-radius-handle="nw"]')!]) {
		await send(target, "pointerdown");
		await send(target, "pointermove", { clientX: 300, clientY: 54 });
		await release(target, { clientX: 300, clientY: 54 });
	}
	expect(board()).toMatchObject({ x: 478, y: 8, width: 398, height: 852, radius: 20 });
	expect(picks()).toEqual([]);
	await act(async () => { canvas.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", bubbles: true })); });
	expect(frame.querySelector("[data-frame-handle],[data-vetd-radius-handle]")).toBeNull();
});

it("Code Dock 仍按原有微小位移拖动画板，手柄保持原层级", async () => {
	const { body, frame, board, send, release } = await frameGestures(false);
	await send(body, "pointerdown");
	await send(body, "pointermove", { clientX: 298 });
	await release(body, { clientX: 298 });
	expect(board().x).toBe(474);
	expect(frame.querySelectorAll("[data-vetd-radius-handle].z-10")).toHaveLength(4);
});

it('顶栏 I 未预选时定位画板，中文检索插入内联 SVG，不引入外部包',async()=>{
	const {canvas,session}=await setup(true);
	vi.spyOn(session,'readFrameSource').mockResolvedValue(blankFrameSource('白板',390,844));
	const save=vi.spyOn(session,'saveLayerEdit').mockResolvedValue(true);
	await act(async()=>{await Promise.all([import('../../studio/IconPickerPopover'),import('../src/canvas/LayerEditor')]);});
	await act(async()=>{canvas.dispatchEvent(new KeyboardEvent('keydown',{key:'i',bubbles:true,cancelable:true}));});
	const input = document.querySelector<HTMLInputElement>('[data-studio-icons] input')!;
	expect(input).toBeTruthy();
	act(() => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "首页");
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	const home = document.querySelector<HTMLButtonElement>('[data-studio-icons] button[aria-label="House"]')!;
	expect(home).toBeTruthy();
	await act(async () => home.click());
	expect(save).toHaveBeenCalledOnce();
	const [id,,after]=save.mock.calls[0];
	expect(id).toBe(session.manifest.frames[0].id);
	expect(after).toContain('<svg viewBox="0 0 24 24"');
	expect(after).toContain('<path d=');
	expect(after).not.toContain("import");
	expect(document.querySelector("[data-studio-icons]")).toBeNull();
});

it('选中画板与图层仅上报包名和相对地址，切画板或预览不保留旧上下文',async()=>{
	const {canvas,host,session,selection,click,render}=await setup(true);
	vi.spyOn(session,'readFrameSource').mockResolvedValue('export default () => <div style={{position:"relative"}}><div data-layer-name="Card" style={{position:"absolute",left:40,top:32,width:120,height:70}} /></div>');
	await act(async()=>{await import('../src/canvas/LayerEditor');});
	await click(host.querySelector('[data-studio-frame="b"]'));
	expect(selection).toHaveBeenLastCalledWith({document:'demo.vetd',frameId:'b',frameTitle:'Page b'});
	expect(canvas.querySelector('[data-frame-size]')?.textContent).toContain('390 × 844');
	expect(canvas.querySelectorAll('[data-frame-handle]')).toHaveLength(4);
	await click(host.querySelector('[data-layer-row="0"]'));
	expect(selection).toHaveBeenLastCalledWith(expect.objectContaining({frameId:'b',layerName:'Card',source:expect.stringMatching(/^frames\/b\.tsx:/),rect:{x:40,y:32,width:120,height:70}}));
	expect(canvas.querySelector('[data-layer-size]')?.textContent).toContain('120 × 70');
	expect(canvas.querySelector('[data-frame-size]')).toBeNull();
	await click(host.querySelector('[data-studio-frame="a"]'));
	expect(selection).toHaveBeenLastCalledWith({document:'demo.vetd',frameId:'a',frameTitle:'Page a'});
	await render(true);
	expect(selection).toHaveBeenLastCalledWith(null);
});

it.each([false,true])('预览期间不附带隐藏选区，仅在同一版源码恢复原图层（有外部改稿：%s）',async changed=>{
	const {host,canvas,click,session,selection,render}=await setup(true);
	let file='export default () => <div style={{position:"relative"}}><div data-layer-name="Card" style={{position:"absolute",left:40,top:32,width:120,height:70}} /></div>';
	vi.spyOn(session,'readFrameSource').mockImplementation(async()=>file);
	await act(async()=>{await import('../src/canvas/LayerEditor');});
	await click(host.querySelector('[data-studio-frame="b"]'));
	await click(host.querySelector('[data-layer-row="0"]'));
	expect(canvas.querySelector('[data-layer-size]')).toBeTruthy();
	await render(true);
	expect(selection).toHaveBeenLastCalledWith(null);
	if(changed)file=file.replace('Card','Logo');
	await render(false);
	expect(host.querySelector('[data-layer-row="0"]')?.getAttribute('aria-pressed')).toBe(String(!changed));
	if(changed)expect(selection).toHaveBeenLastCalledWith({document:'demo.vetd', frameId:'b',frameTitle:'Page b'});
	else expect(selection).toHaveBeenLastCalledWith(expect.objectContaining({frameId:'b',layerName:'Card'}));
	if (!changed) {
		await click(host.querySelector('[data-studio-frame="b"]'));
		await render(true);
		await render(false);
		expect(host.querySelector('[data-layer-row][aria-pressed=true]')).toBeNull();
	}
	expect(session.undoHistory.canUndo).toBe(false);
});

it('再次按形状快捷键后点同一活体画板的另一处，不能将新图形错误插进选中叶子',async()=>{
	const {host,canvas,click,session}=await setup(true);
	const source='export default function Frame(){return <div style={{position:"relative"}}><div data-layer-name="Card" style={{position:"absolute",left:40,top:32,width:120,height:70}} /></div>}';
	vi.spyOn(session,'readFrameSource').mockResolvedValue(source);
	const save=vi.spyOn(session,'saveLayerEdit').mockResolvedValue(true);
	await act(async()=>{await import('../src/canvas/LayerEditor');});
	await click(host.querySelector('[data-studio-frame="a"]'));
	await click(host.querySelector('[data-layer-row="0"]'));
	await act(async()=>{canvas.dispatchEvent(new KeyboardEvent('keydown',{key:'o',bubbles:true,cancelable:true}));});
	const viewport=session.viewport??{x:0,y:0,zoom:1};
	for (const type of ['pointerdown','pointerup']) await act(async()=>{
		canvas.dispatchEvent(new PointerEvent(type,{pointerId:4,button:0,bubbles:true,cancelable:true,clientX:viewport.x+220*viewport.zoom,clientY:viewport.y+440*viewport.zoom}));
	});
	expect(save).toHaveBeenCalledOnce();
	expect(host.querySelectorAll('[data-layer-row]')).toHaveLength(2);
	expect(host.querySelector('[data-layer-row="1"]')?.getAttribute('aria-pressed')).toBe('true');
});

it.each([true, false])("代码实现和响应式检查只保留在 Code 画布，不影响排序、历史和导出（独立窗口：%s）", async (studio) => {
	const supported = vi.spyOn(offscreen, "offscreenRasterSupported").mockReturnValue(true);
	try {
		const { top, canvas } = await setup(studio);
		if (studio) {
			await act(async () => top.querySelector<HTMLButtonElement>('[data-studio-menu]')!.click());
		}
		const labels = [...(studio ? document : canvas).querySelectorAll<HTMLElement>('button,[role=menuitem]')].map((item) => item.getAttribute('aria-label') || item.title || item.textContent);
		for (const key of ["canvas.implement.label", "responsiveCheck.title"]) {
			expect(labels.includes(translate(key)), key).toBe(!studio);
		}
		for (const key of ["canvas.sort.mode", "canvas.arrange.all", "controlbar.history", studio ? "canvas.export.mockup" : "canvas.export.label"]) {
			expect(labels).toContain(translate(key));
		}
	} finally {
		supported.mockRestore();
	}
});

async function frameInspector() {
	const { host, canvas, session, click, render } = await setup(true);
	const select = (id: string) => click(host.querySelector(`[data-studio-frame="${id}"]`));
	await select("a");
	const frame = () => canvas.querySelector<HTMLElement>('[data-vetd-frame="a"]')!;
	const fields = () => host.querySelectorAll<HTMLInputElement>('[data-studio-inspector] input[type="number"]');
	const type = (input: HTMLInputElement, value: string) => act(() => {
		input.focus();
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	const key = (input: HTMLInputElement, key: string) => act(() => {
		input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
	});
	return { frame, fields, session, type, key, select, render };
}

it('独立窗口关闭前提交当前输入、等待磁盘写入完成，再关闭一次', async () => {
	const {fields, type, session}=await frameInspector();
	const close = vi.spyOn(window,'close').mockImplementation(()=>{});
	const saved = Promise.withResolvers<void>();
	const flush = vi.spyOn(session,'waitForEdits').mockImplementation(()=>saved.promise);
	try {
		type(fields()[2], '462');
		const event = new Event('beforeunload',{cancelable:true});
		await act(async()=>{window.dispatchEvent(event);});
		expect(event.defaultPrevented).toBe(true);
		expect(session.manifest.frames.find(f=>f.id==='a')!.width).toBe(462);
		expect(flush).toHaveBeenCalled();
		expect(close).not.toHaveBeenCalled();
		await act(async()=>{window.dispatchEvent(new Event('beforeunload',{cancelable:true}));saved.resolve();});
		expect(close).toHaveBeenCalledOnce();
		const allowed = new Event('beforeunload',{cancelable:true});
		window.dispatchEvent(allowed);
		expect(allowed.defaultPrevented).toBe(false);
	} finally { close.mockRestore();flush.mockRestore(); }
});

it.each([
	[0, "left", "-25.5", "-25.5px"], [1, "top", "42", "42px"],
	[2, "width", "415.6", "416px"], [3, "height", "790", "790px"],
	[4, "borderRadius", "62", "62px"],
] as const)("画板输入 %s / %s 未失焦就预览，Esc 恢复原值且不写撤销栈", async (index, property, value, expected) => {
	const { frame, fields, session, type, key } = await frameInspector();
	const input = fields()[index];
	const initial = input.value;
	const display = () => property === "borderRadius"
		? frame().querySelector<HTMLElement>('[style*="border-radius"]')!.style.borderRadius : frame().style[property];
	const before = display();
	const original = JSON.stringify(session.manifest.frames);
	type(input, value);
	expect(display()).toBe(expected);
	expect(document.activeElement).toBe(input);
	expect(input.value).toBe(value);
	expect(JSON.stringify(session.manifest.frames)).toBe(original);
	key(input, "Escape");
	expect(display()).toBe(before);
	expect(fields()[index].value).toBe(initial);
	expect(session.undoHistory.canUndo).toBe(false);
});

it.each(["Enter", "blur"])("画板宽度连续输入到 %s 才提交，一次撤销还原", async (end) => {
	const { frame, fields, session, type, key } = await frameInspector();
	const input = fields()[2];
	for (const value of ["4", "42", "420"]) {
		type(input, value);
		expect(frame().style.width).toBe(`${value}px`);
		expect(document.activeElement).toBe(input);
		expect(session.undoHistory.canUndo).toBe(false);
	}
	if (end === "blur") act(() => input.blur());
	else key(input, end);
	expect(session.manifest.frames.find((f) => f.id === "a")?.width).toBe(420);
	expect(frame().style.width).toBe("420px");
	await act(async () => { await session.undo(); });
	expect(frame().style.width).toBe("390px");
	expect(fields()[2].value).toBe("390");
	expect(session.undoHistory.canUndo).toBe(false);
});

it("清空或越界时撤销上一个有效预览，失焦还原原值", async () => {
	const { fields, type, frame, session } = await frameInspector();
	const input = fields()[2];
	for (const invalid of ["", "0", "-1", "16385"]) {
		type(input, "520");
		expect(frame().style.width).toBe("520px");
		type(input, invalid);
		expect(frame().style.width).toBe("390px");
	}
	act(() => input.blur());
	expect(input.value).toBe("390");
	expect(session.undoHistory.canUndo).toBe(false);
});

it("切换选区时即使没有 blur 也不残留草稿", async () => {
	const { fields, type, frame, select } = await frameInspector();
	const input = fields()[2];
	type(input, "520");
	expect(frame().style.width).toBe("520px");
	// An inspector can be removed via a programmatic selection without a native focus transfer.
	input.addEventListener("focusout", (event) => event.stopPropagation(), { once: true });
	await select("b");
	expect(fields()[2].value).toBe("390");
	await select("a");
	expect(frame().style.width).toBe("390px");
	expect(fields()[2].value).toBe("390");
});

it("工作台核对离屏批注时临时拉活透明帧，不改变用户视口、图层归属或其他可见帧", async () => {
	const { host, canvas, session, bridge, click, resolveNoteElementsRef } = await setup(true);
	Object.defineProperties(canvas, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
	const selected = host.querySelector<HTMLElement>('[data-studio-frame="a"]')!;
	await click(selected);
	// A detached React root keeps the frame node and its geometry without requesting an engine page.
	host.remove();
	const origin = session.viewport;
	const before = JSON.stringify(session.manifest.frames);
	const resolve = vi.spyOn(bridge, 'resolveElement').mockResolvedValue(null);
	const frame = (id: string) => canvas.querySelector<HTMLElement>(`[data-vetd-frame="${id}"]`)!;
	let query!: Promise<unknown>;
	try {
		await act(async () => { query = resolveNoteElementsRef.current!('d', [{domPath:'main h1'}]); });
		expect(frame('d').querySelector('iframe')).toBeTruthy();
		expect(frame('d').style.opacity).toBe('0');
		expect(frame('d').style.pointerEvents).toBe('none');
		expect(frame('d').style.top).not.toBe('1000px');
		expect(frame('a').style.opacity).not.toBe('0');
	} finally { await act(async () => { await query; }); }
	expect(resolve).toHaveBeenCalledWith('d', {domPath:'main h1'});
	expect(frame('d')?.querySelector('iframe')).toBeFalsy();
	expect(selected.getAttribute('aria-pressed')).toBe('true');
	expect(session.viewport).toEqual(origin);
	expect(JSON.stringify(session.manifest.frames)).toEqual(before);
});

it("工作台批注截图复用交付截图，不依赖画布里不可见的子帧 rAF", async () => {
	const { captureRef, bridge } = await setup(true);
	const capture = vi.spyOn(delivery, 'captureDeliveryShot').mockResolvedValue('offscreen');
	vi.spyOn(bridge, 'capture').mockResolvedValue('onscreen');
	try {
		await act(async () => { expect(await captureRef.current!('d')).toBe('offscreen'); });
		expect(capture.mock.calls[0][0]).toMatchObject({ port: 5173, pixelRatio: 2, frame: { id: 'd', width:390, height:844 } });
	} finally { capture.mockRestore(); }
});

it("工作台常驻画板、属性和工具栏，不叠加 Code Dock，Cmd+K 与 Esc 不清空下一层", async () => {
	const {host, top, canvas, click, escape, session} = await setup(true);
	expect(host.querySelectorAll('[data-studio-frame]')).toHaveLength(5);
	expect(host.querySelector('[data-studio-inspector]')).toBeTruthy();
	expect(host.querySelector('[data-studio-tools]')).toBeNull();
	expect(canvas.querySelector('[data-studio-zoom]')).toBeNull();
	expect(top.querySelector('[data-studio-zoom]')).toBeTruthy();
	for (const name of ['select','frame','rect','text','hand','note']) expect(top.querySelector(`[data-layer-tool="${name}"]`)).toBeTruthy();
	expect(canvas.querySelector(':scope > .bottom-3.left-1\\/2')).toBeNull();
	expect(top.textContent || top.querySelector('button')).toBeTruthy();
	const first = host.querySelector<HTMLElement>('[data-studio-frame="a"]')!;
	await click(first);
	expect(first.getAttribute('aria-pressed')).toBe('true');
	expect(host.querySelector('[data-studio-artboard-actions]')).toBeTruthy();
	expect(host.querySelector('[data-quick-export]')).toBeTruthy();
	await act(async () => { canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey:true, bubbles:true,cancelable:true })); });
	expect(canvas.querySelector('.vetd-note-surface textarea')).toBeTruthy();
	await escape();
	expect(canvas.querySelector('.vetd-note-surface')).toBeNull();
	expect(first.getAttribute('aria-pressed')).toBe('true');
	await escape();
	expect(first.getAttribute('aria-pressed')).toBe('false');
	expect(session.undoHistory.canUndo).toBe(false);
});

it.each(['commit','cancel','switch'])('未选画板时按 R，跨过编辑器异步加载把第一笔只交给落笔画板：%s', async mode => {
	const { host, canvas, top, session, click } = await setup(true);
	const source = blankFrameSource('Blank',390,844);
	const delayed = Promise.withResolvers<string>();
	vi.spyOn(session,'readFrameSource').mockImplementation(async id => id==='b' ? delayed.promise : source);
	const save = vi.spyOn(session,'saveLayerEdit').mockResolvedValue(true);
	await act(async () => { await import('../src/canvas/LayerEditor'); });
	const key = (key: string) => act(async () => { canvas.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles:true, cancelable:true })); });
	await key('r');
	expect(top.querySelector('[data-layer-tool=rect]')?.getAttribute('aria-pressed')).toBe('true');
	const viewport = session.viewport ?? { x:0, y:0, zoom:1 };
	const pointer = (type: string, x: number, y: number) => act(async () => {
		canvas.dispatchEvent(new PointerEvent(type, {pointerId:3, button:0, bubbles:true, cancelable:true,
			clientX:viewport.x + (470+x)*viewport.zoom, clientY:viewport.y+y*viewport.zoom }));
	});
	await pointer('pointerdown',22,32);
	await pointer('pointermove',100,120);
	expect(canvas.querySelector('[data-layer-creation]')).toBeTruthy();
	await pointer('pointerup',122,132);
	if (mode==='cancel') await key('Escape');
	if (mode==='switch') await click(host.querySelector('[data-studio-frame="a"]'));
	await act(async () => { delayed.resolve(source); });
	if (mode!=='commit') { expect(save).not.toHaveBeenCalled(); return; }
	expect(save).toHaveBeenCalledOnce();
	const [id,before,after] = save.mock.calls[0];
	expect([id,before]).toEqual(['b',source]);
	expect(after).toMatch(/left["']?\s*:\s*22/);
	expect(after).toMatch(/width["']?\s*:\s*100/);
	expect(top.querySelector('[data-layer-tool=select]')?.getAttribute('aria-pressed')).toBe('true');
});

it("排序按行编号：Shift 选多张，点右侧插入，再点左侧连续移动；取消不写入", async () => {
	const { session, canvas, click, button, sortFrame, order, escape } = await setup();
	expect(button("canvas.sort.mode")).toBeDefined();
	await click(button("canvas.sort.mode"));
	expect(sortFrame("d")?.textContent).toContain("4");
	await click(sortFrame("c"));
	await click(sortFrame("a", "before"), true);
	expect(order()).toBe("abcde");
	expect(session.undoHistory.canUndo).toBe(false);
	await click(sortFrame("e", "after"));
	expect(order()).toBe("bdeac");
	expect(canvas.setPointerCapture).not.toHaveBeenCalled();
	// 本地保存引发无变化的目录扫描，manifest 的数组会换引用、按文件名重排，但不会发 frames。
	await act(async () => { await session.reconcile(); });
	await click(sortFrame("a"));
	await click(sortFrame("b", "before"));
	expect(order()).toBe("abdec");
	await click(sortFrame("b"));
	await escape();
	expect(sortFrame("b")).not.toBeNull();
	await escape();
	expect(sortFrame("b")).toBeNull();
	expect(order()).toBe("abdec");
});

it("排序时关闭右键菜单不把同一次点击传给插入点，也不会开始框选", async () => {
	const { canvas, click, button, sortFrame, order } = await setup();
	await click(button("canvas.sort.mode"));
	await act(async () => { sortFrame("a")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })); });
	expect(button("canvas.sort.last")).toBeDefined();
	await click(canvas.querySelector("[data-sort-menu-shield]"));
	expect(button("canvas.sort.last")).toBeUndefined();
	expect(order()).toBe("abcde");
	expect(canvas.setPointerCapture).not.toHaveBeenCalled();
	expect(sortFrame("a")?.getAttribute("aria-pressed")).toBe("true");
});

it("相邻画框的左右热区覆盖整条间隙，不侵入画框，宽度不齐时仍在实际缝隙中点相遇", async () => {
	const { session, click, button, sortFrame } = await setup();
	await act(async () => { session.updateFramePlacement("b", { width: 290 }); });
	await click(button("canvas.sort.mode"));
	await click(sortFrame("d"));
	expect(sortFrame("a", "after")?.style.right).toBe("-40px");
	expect(sortFrame("b", "before")?.style.left).toBe("-40px");
	expect(sortFrame("b", "after")?.style.right).toBe("-90px");
	expect(sortFrame("c", "before")?.style.left).toBe("-90px");
});

it("非连续多选时让中间未选画框完整接管两条插入缝", async () => {
	const { click, button, sortFrame, order } = await setup();
	await click(button("canvas.sort.mode"));
	await click(sortFrame("a"));
	await click(sortFrame("c", "before"), true);
	expect(sortFrame("b", "before")?.style.left).toBe("-80px");
	expect(sortFrame("b", "after")?.style.right).toBe("-80px");
	await click(sortFrame("b", "after"));
	expect(order()).toBe("bacde");
});

it("右键首尾操作各一步，撤销和重做覆盖跨行移动的所有画框", async () => {
	const { session, click, menu, button, order } = await setup();
	const before = session.manifest.frames;
	await menu("a");
	expect(button("canvas.sort.first")?.disabled).toBe(true);
	await click(button("canvas.sort.last"));
	expect(order()).toBe("bcdea");
	await act(async () => { await session.undo(); });
	expect(session.manifest.frames).toEqual(before);
	expect(session.undoHistory.canUndo).toBe(false);
	await act(async () => { await session.redo(); });
	expect(order()).toBe("bcdea");
	await menu("a");
	await click(button("canvas.sort.first"));
	expect(session.manifest.frames).toEqual(before);
});

it("右键点选移动是一次性的；Esc、进入预览均取消，恢复后不是排序态", async () => {
	const { menu, click, button, sortFrame, order, render, escape } = await setup();
	await menu("a");
	await click(button("canvas.sort.pick"));
	await escape();
	expect(sortFrame("b", "after")).toBeNull();
	expect(order()).toBe("abcde");
	await menu("a");
	await click(button("canvas.sort.pick"));
	await click(sortFrame("d", "after"));
	expect(order()).toBe("bcdae");
	expect(sortFrame("a")).toBeNull();
	await click(button("canvas.sort.mode"));
	await render(true);
	expect(button("canvas.sort.mode")).toBeUndefined();
	await render(false);
	expect(button("canvas.sort.mode")?.getAttribute("aria-pressed")).toBe("false");
});

it("独立窗口预览态保持预览切换按钮在右上 trailing 槽位且通知隐藏属性栏开关", async () => {
	const { top, trailing, previewChange, render } = await setup(true, true);
	expect(trailing?.querySelector("[data-test-preview]")).toBeTruthy();
	expect(top.querySelector("[data-test-preview]")).toBeNull();
	expect(previewChange).toHaveBeenLastCalledWith(false);
	await render(true);
	expect(trailing?.querySelector("[data-test-preview]")).toBeTruthy();
	expect(top.querySelector("[data-test-preview]")).toBeNull();
	expect(top.querySelector("[data-test-title]")).toBeTruthy();
	expect(previewChange).toHaveBeenLastCalledWith(true);
	await render(false);
	expect(trailing?.querySelector("[data-test-preview]")).toBeTruthy();
	expect(previewChange).toHaveBeenLastCalledWith(false);
});
