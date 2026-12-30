import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { LayerSurface } from "../src/canvas/LayerSurface";
import type { EditableLayer } from "../src/vetd/layer-source";

vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const frame = { id: "a", title: "A", file: "frames/a.tsx", x: 500, y: -100, width: 400, height: 300, meta: { title: "A", width: 400, height: 300 } };
const box = { left: 30, top: 40, width: 120, height: 40 };
const layers: EditableLayer[] = [
	{ index: 0, line: 1, kind: "group", style: { left: 0, top: 0, width: 300, height: 200 } },
	{ index: 1, line: 1, kind: "text", text: "提交", style: { ...box, fontFamily: "Inter", fontSize: 18, fontWeight: 600, textAlign: "center", lineHeight: "24px", fontStyle: "italic", letterSpacing: 1, textDecoration: "underline", color: "#abcdef", background: "#123456" } },
	{ index: 2, line: 1, kind: "shape", style: box },
	{ index: 3, line: 1, kind: "shape", style: { ...box, visibility: "hidden" } },
	{ index: 4, line: 1, kind: "shape", style: box },
];
const locked = new Set([4]);
const parentOf = (index: number) => index > 0 ? index - 1 : null;
const deferred = () => Promise.withResolvers<number[] | null>();
type HitStack = (x: number, y: number) => Promise<number[] | null>;

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

function mount(initial: number | null, hitStack?: HitStack, items = layers) {
	const host = document.createElement("div");
	document.body.append(host);
	host.setPointerCapture = vi.fn();
	const containerRef = { current: host };
	const root = createRoot(host);
	const unmount = () => { act(() => root.unmount()); host.remove(); cleanup = undefined; };
	cleanup = unmount;
	const preview = vi.fn(), commit = vi.fn(), picked = vi.fn(), close = vi.fn();
	function Harness({ id, source }: { id: string; source: EditableLayer[] }) {
		const [index, select] = useState(initial);
		return <LayerSurface frame={{ ...frame, id }} containerRef={containerRef} layers={source} locked={locked} selected={source.find((item) => item.index === index)}
			panActive={false} getZoom={() => 0.5} draft={null} hitStack={hitStack} parentOf={parentOf} moveOnly={!!hitStack}
			pick={(next) => { picked(next); select(next); }} onClose={close}
			actions={{ preview: (patch) => preview(index, patch), commit: (patch) => commit(index, patch) }} />;
	}
	const render = (id = "a", source = items) => act(() => root.render(<Harness id={id} source={source} />));
	render();
	const surface = host.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	surface.getBoundingClientRect = () => new DOMRect(100, 80, 200, 150);
	const pointer = (type: string, x = 50, keys: PointerEventInit = {}) => act(() => {
		surface.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, clientX: 100 + x / 2, clientY: 110, ...keys }));
	});
	const click = (keys: PointerEventInit = {}, detail = 1) => {
		pointer("pointerdown", 50, keys);
		pointer("pointerup", 50, keys);
		pointer("lostpointercapture");
		pointer("click", 50, { ...keys, detail });
	};
	const key = (key: string) => act(() => { surface.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key })); });
	const selection = () => surface.querySelector<HTMLElement>("[data-layer-selection]")?.dataset.layerSelection;
	const editor = () => surface.querySelector("textarea");
	const hover = () => surface.querySelector<HTMLElement>("[data-layer-hover]")?.dataset.layerHover;
	return { surface, render, unmount, pointer, click, key, selection, editor, hover, preview, commit, picked, close };
}

it("动态命中按画框局部坐标请求，快速点击和 Cmd/Ctrl 穿透只跟随有效视觉栈，空栈不倒扫矩形", async () => {
	const stack = vi.fn<HitStack>().mockResolvedValue([99, 3, 4, 1, 2, 0]);
	const { click, selection } = mount(null, stack);
	for (const [keys, next] of [[{}, "1"], [{ ctrlKey: true }, "2"], [{ metaKey: true }, "0"], [{ metaKey: true }, "1"]] as const) {
		await act(async () => { click(keys); });
		expect(selection()).toBe(next);
	}
	expect(stack).toHaveBeenCalledWith(50, 60);
	stack.mockResolvedValueOnce(null);
	await act(async () => { click(); });
	expect(selection()).toBe("1");
	stack.mockResolvedValueOnce([]);
	await act(async () => { click(); });
	expect(selection()).toBeUndefined();
});

it.each([true, false])("异步选中新层后，拖拽预览与松手只作用在新层上（先松手 %s）", async (early) => {
	const hit = deferred();
	const { pointer, selection, preview, commit, surface } = mount(0, () => hit.promise);
	pointer("pointerdown");
	expect(surface.setPointerCapture).toHaveBeenCalledWith(1);
	pointer("pointermove", 70);
	if (early) {
		pointer("pointerup", 80);
		pointer("lostpointercapture");
	}
	expect(commit).not.toHaveBeenCalled();
	await act(async () => hit.resolve([1, 0]));
	expect(selection()).toBe("1");
	if (!early) {
		expect(preview).toHaveBeenLastCalledWith(1, { style: { ...box, left: 50 } });
		pointer("pointerup", 80);
	}
	expect(commit).toHaveBeenCalledExactlyOnceWith(1, { style: { ...box, left: 60 } });
});

it("悬停按最新命中栈高亮，移出后过期回包不能恢复高亮", async () => {
	const pending = deferred();
	const { pointer, hover } = mount(null, vi.fn<HitStack>().mockResolvedValueOnce([1]).mockReturnValueOnce(pending.promise));
	await act(async () => { pointer("pointermove"); });
	expect(hover()).toBe("1");
	await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
	pointer("pointermove", 75);
	pointer("pointerout", 150, { relatedTarget: document.body });
	await act(async () => pending.resolve([2]));
	expect(hover()).toBeUndefined();
});

it("连续点击只消费最新一笔，不让旧命中覆盖新选区", async () => {
	const old = deferred(), current = deferred();
	const { click, picked } = mount(null, vi.fn<HitStack>().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise));
	click();
	click();
	await act(async () => current.resolve([1]));
	await act(async () => old.resolve([2]));
	expect(picked).toHaveBeenCalledExactlyOnceWith(1);
});

it("快速松手后又点到画框外，不能被前一个命中重新选中", async () => {
	const pending = deferred();
	const { click, surface, picked } = mount(null, () => pending.promise);
	click();
	act(() => {
		for (const type of ["pointerdown", "pointerup"]) surface.parentElement!.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true }));
	});
	await act(async () => pending.resolve([1]));
	expect(picked).toHaveBeenCalledExactlyOnceWith(null);
});

it.each(["Esc", "换框", "换源", "卸载", "失焦", "取消指针"])("等待命中时%s，旧回包不能切选或写入", async (reason) => {
	const pending = deferred();
	const { pointer, picked, commit, render, key, unmount } = mount(0, () => pending.promise);
	pointer("pointerdown");
	pointer("pointermove", 90);
	if (reason === "Esc") key("Escape");
	if (reason === "换框") render("b");
	if (reason === "换源") render("a", [...layers]);
	if (reason === "卸载") unmount();
	if (reason === "失焦") act(() => { window.dispatchEvent(new Event("blur")); });
	if (reason === "取消指针") pointer("pointercancel");
	await act(async () => pending.resolve([1]));
	expect(picked).not.toHaveBeenCalled();
	expect(commit).not.toHaveBeenCalled();
});

it("Esc 从图标到按钮再到顶层容器，随后清选，再退出", () => {
	const { key, selection, close } = mount(2, async () => [2, 1, 0]);
	for (const expected of ["1", "0", undefined]) {
		key("Escape");
		expect(selection()).toBe(expected);
		expect(close).not.toHaveBeenCalled();
	}
	key("Escape");
	expect(close).toHaveBeenCalledOnce();
});

it.each([false, true])("已选文字被覆盖，真实双击仍编辑原选择并沿用排版（动态 %s）", async (dynamic) => {
	const { click, pointer, editor, selection } = mount(1, dynamic ? async () => [2, 0] : undefined);
	await act(async () => { click(); });
	expect(selection()).toBe("2");
	await act(async () => { click({}, 2); pointer("dblclick"); });
	const field = editor();
	expect(field?.value).toBe("提交");
	expect(field?.style).toMatchObject({ fontFamily: "Inter", fontSize: "18px", fontWeight: "600", textAlign: "center", lineHeight: "24px", fontStyle: "italic", letterSpacing: "1px", textDecoration: "underline" });
	expect(field?.style.color).toBe("#abcdef");
	expect(field?.style.backgroundColor).toBe("#123456");
});

it("裁切区域外的双击不能误编已选文字", async () => {
	const stack = vi.fn<HitStack>().mockResolvedValueOnce([2, 0]);
	const clipped = layers.map((item) => item.index === 1 ? { ...item, clip: { ...box, left: 70, width: 50 } } : item);
	const { pointer, editor } = mount(1, stack, clipped);
	await act(async () => { pointer("dblclick"); });
	expect(editor()).toBeNull();
});

it("图标上双击可以沿栈进入按钮文字，换画框时不消费旧回包", async () => {
	const pending = deferred();
	const stack = vi.fn<HitStack>().mockReturnValueOnce(pending.promise).mockResolvedValueOnce([2, 1, 0]);
	const { pointer, render, picked, editor } = mount(2, stack);
	pointer("dblclick");
	render("b");
	await act(async () => pending.resolve([2, 1]));
	expect(picked).not.toHaveBeenCalled();
	await act(async () => { pointer("dblclick", 85); });
	expect(editor()?.value).toBe("提交");
});

it("内联文字拒绝将未通过样式白名单的字体和颜色带到宿主", () => {
	const invalid = { color: "var(--bad)", fontFamily: "var(--font)", background: "url(https://example.org)", textAlign: "inherit", fontWeight: "bolder" };
	const { key, editor } = mount(1, undefined, layers.map((layer) => ({ ...layer, style: { ...layer.style, ...invalid } })));
	key("Enter");
	const style = editor()!.style;
	expect(style.color).toBe("");
	expect(style.background).toBe("");
	expect(style.fontFamily).not.toContain("var(");
	expect(style.fontWeight).toBe("");
	expect(style.textAlign).toBe("");
});
