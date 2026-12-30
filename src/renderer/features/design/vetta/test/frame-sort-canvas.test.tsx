import type { PluginContext } from "@vetta-org/plugin-sdk";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { translate } from "../../host/translation";
import { inferGrid } from "../src/canvas/arrange";
import { BridgeHub } from "../src/canvas/bridge-client";
import { DesignCanvas } from "../src/canvas/DesignCanvas";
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
vi.mock("../src/canvas/live-frame", () => ({ liveFrameIdOf: () => null, pressHoldOrphaned: () => false }));

let cleanup: () => Promise<void>;
afterEach(async () => {
	await cleanup();
	vi.unstubAllGlobals();
});

async function setup() {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
	const session = new DesignSession(ctx, "/w/demo.vetd");
	const bridge = new BridgeHub();
	const notes = new NotesStore(ctx.fs, session.dirPath);
	for (const id of "edcba") {
		const i = "abcde".indexOf(id);
		const meta = { title: `Page ${id}`, width: 390, height: 844 };
		session.manifest.frames.push({ id, file: `frames/${id}.tsx`, x: (i % 3) * 470, y: i < 3 ? 0 : 1000, ...meta, meta });
	}
	const render = (suspended: boolean) => act(async () => root.render(
		<DesignCanvas session={session} bridge={bridge} port={5173} cwd="/w" notes={notes} notesVisible suspended={suspended}
			captureRef={{ current: null }} resolveNoteElementsRef={{ current: null }} titleSlot={null}
			onEngineUnavailable={vi.fn()} showNotes={vi.fn()} onToggleNotes={vi.fn()} />,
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
	return { session, canvas, menu, button, render, sortFrame, click, escape, order: () => inferGrid(session.manifest.frames).order.join("") };
}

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
