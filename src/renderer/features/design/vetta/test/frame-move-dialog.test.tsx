import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { FrameMoveDialog } from "../src/canvas/FrameMoveDialog";

vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const frames = ["Home", "Selected B", "2 Billing", "Selected D", "2", "2026"].map((title, index) => {
	const id = "abcdef"[index];
	const meta = { title, width: 390, height: 844 };
	return { id, file: `frames/${id}.tsx`, x: index * 440, y: 0, ...meta, meta };
});

let unmount: () => Promise<void>;
afterEach(async () => {
	await unmount();
	vi.unstubAllGlobals();
});

async function mount() {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const onMove = vi.fn();
	const onClose = vi.fn();
	unmount = async () => {
		await act(async () => root.unmount());
		host.remove();
	};
	await act(async () => root.render(
		<FrameMoveDialog frames={frames} selectedIds={["d", "b"]} onMove={onMove} onClose={onClose} />,
	));
	const popup = document.querySelector<HTMLElement>('[data-slot="dialog-popup"]')!;
	const input = popup.querySelector("input")!;
	const type = (value: string) => act(() => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	const key = (key: string, options?: KeyboardEventInit) => act(() => {
		input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
	});
	const options = () => [...popup.querySelectorAll<HTMLElement>('[role="option"]')];
	const button = (action: string) => [...popup.querySelectorAll("button")].find(
		(node) => node.textContent === `canvas.moveDialog.${action}`,
	)!;
	return { popup, input, type, key, options, button, onMove, onClose };
}

it.each([["1", 0], [" 2 ", 1], ["5", 4]])("输入 %s 回车，提交整组首张的最终索引 %i，由父层关窗", async (value, index) => {
	const { input, type, key, onMove, onClose } = await mount();
	expect(document.activeElement).toBe(input);
	type(value);
	key("Enter");
	expect(onMove.mock.calls).toEqual([[index]]);
	expect(onClose).not.toHaveBeenCalled();
});

it("空输入、非法序号和无结果都不能误交；改成有效序号后可点移动", async () => {
	const { popup, type, key, button, onMove } = await mount();
	for (const value of ["", "0", "6", "-1", "1.5", "1e2", "Selected"]) {
		type(value);
		key("Enter");
		expect(button("move").disabled).toBe(true);
		if (value && value !== "Selected") expect(popup.querySelector('[role="alert"]')).not.toBeNull();
	}
	expect(popup.textContent).toContain("canvas.moveDialog.empty");
	expect(onMove).not.toHaveBeenCalled();
	type("3");
	act(() => button("move").click());
	expect(onMove.mock.calls).toEqual([[2]]);
});

it.each([["before", 1], ["after", 2]] as const)("列表保留视觉序号；搜含数字标题并明确选择 %s，不按筛选结果下标移动", async (side, index) => {
	const { type, options, button, onMove } = await mount();
	expect(options().map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([
		["1", "Home"], ["3", "2 Billing"], ["5", "2"], ["6", "2026"],
	]);
	type(" 2 BILL ");
	expect(options()).toHaveLength(1);
	act(() => options()[0].click());
	expect(onMove).not.toHaveBeenCalled();
	act(() => button(side).click());
	expect(onMove.mock.calls).toEqual([[index]]);
});

it.each([["2", 3], ["2026", 4]] as const)("纯数字标题 %s 即便与序号冲突或超界，也能显式选作参照", async (value, index) => {
	const { type, options, button, onMove } = await mount();
	type(value);
	act(() => options().find((row) => row.querySelector(`[title="${value}"]`))!.click());
	act(() => button("after").click());
	expect(onMove.mock.calls).toEqual([[index]]);
});

it("方向键仅定位参照画框，回车聚焦前后选择；重新输入不沿用旧目标", async () => {
	const { type, key, button, onMove } = await mount();
	key("ArrowDown");
	key("ArrowDown");
	key("Enter");
	expect(document.activeElement).toBe(button("before"));
	expect(onMove).not.toHaveBeenCalled();
	type("5");
	key("Enter");
	expect(onMove.mock.calls).toEqual([[4]]);
});

it("中文输入法选字的回车不提交", async () => {
	const { input, type, key, onMove } = await mount();
	type("3");
	act(() => { input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
	key("Enter");
	act(() => { input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })); });
	key("Enter", { isComposing: true });
	expect(onMove).not.toHaveBeenCalled();
});

it.each(["cancel", "Escape"])("输入有效序号后 %s 只取消", async (action) => {
	const { type, key, button, onMove, onClose } = await mount();
	type("1");
	if (action === "Escape") key(action);
	else act(() => button(action).click());
	expect(onClose).toHaveBeenCalledOnce();
	expect(onMove).not.toHaveBeenCalled();
});
