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
import * as offscreen from "../src/canvas/offscreen-raster";
import { NotesStore } from "../src/notes/notes-store";
import { DesignSession } from "../src/vetd/design-session";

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
	vi.unstubAllGlobals();
});

async function setup(studio = false) {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const top = document.createElement('div');
	const shell = studio ? { top, left: 240, right: 280, widths: initialWidths, resize: vi.fn() } : null;
	cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
	const session = new DesignSession(ctx, "/w/demo.vetd");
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
			captureRef={captureRef} resolveNoteElementsRef={resolveNoteElementsRef} titleSlot={null}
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
	return { host, top, session, bridge, captureRef, resolveNoteElementsRef, canvas, menu, button, render, sortFrame, click, escape, order: () => inferGrid(session.manifest.frames).order.join("") };
}

it.each([true, false])("代码实现和响应式检查只保留在 Code 画布，不影响排序、历史和导出（独立窗口：%s）", async (studio) => {
	const supported = vi.spyOn(offscreen, "offscreenRasterSupported").mockReturnValue(true);
	try {
		const { top, canvas } = await setup(studio);
		const labels = [...(studio ? top : canvas).querySelectorAll("button")].map((item) => item.getAttribute("aria-label") ?? item.title);
		for (const key of ["canvas.implement.label", "responsiveCheck.title"]) {
			expect(labels.includes(translate(key)), key).toBe(!studio);
		}
		for (const key of ["canvas.sort.mode", "canvas.arrange.all", "controlbar.history", "canvas.export.label"]) {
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
	expect(host.querySelector('[data-studio-tools]')).toBeTruthy();
	expect(canvas.querySelector('[data-studio-zoom]')).toBeTruthy();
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
