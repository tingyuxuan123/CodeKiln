import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { LayerSurface } from "../src/canvas/LayerSurface";
import { commandForKey, type DrawTool, type LayerTool } from "../src/canvas/layer-commands";
import type { LayerBox } from "../src/canvas/layer-gestures";
import type { EditableLayer } from "../src/vetd/layer-source";

vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const frame = { id: "a", title: "A", file: "frames/a.tsx", x: 600, y: -50, width: 400, height: 300, meta: { title: "A", width: 400, height: 300 } };
const layers: EditableLayer[] = [
	{ index: 0, line: 1, kind: "shape", style: { left: 120, top: 80, width: 60, height: 30 } },
	{ index: 1, line: 2, kind: "shape", style: { left: 114, top: 84, width: 40, height: 20, visibility: "hidden" } },
];
let cleanup: () => void;
afterEach(() => cleanup());

function mount(tool: DrawTool, zoom = 0.5, initial = layers) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	cleanup = () => { act(() => root.unmount()); host.remove(); };
	const draw = vi.fn<(kind: DrawTool, box: LayerBox) => number | void>();
	const actions = { preview: vi.fn(), commit: vi.fn() };
	const render = (tool: LayerTool, items: EditableLayer[], index?: number) => act(() => {
		root.render(<LayerSurface frame={frame} layers={items} locked={new Set()} panActive={false} getZoom={() => zoom}
			selected={items.find((item) => item.index === index)} tool={tool} onDraw={draw} actions={actions} draft={null} pick={vi.fn()} onClose={vi.fn()} />);
	});
	render(tool, initial);
	const surface = host.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	surface.getBoundingClientRect = () => new DOMRect(90, 55, frame.width * zoom, frame.height * zoom);
	const pointer = (type: string, x: number, y: number, keys: PointerEventInit = {}) => act(() => {
		surface.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: 90 + x * zoom, clientY: 55 + y * zoom, ...keys }));
	});
	const key = (type: string, key: string, keys: KeyboardEventInit = {}) => act(() => {
		(document.activeElement ?? surface).dispatchEvent(new KeyboardEvent(type, { bubbles: true, key, ...keys }));
	});
	const area = () => {
		const style = surface.querySelector<HTMLElement>("[data-layer-creation]")?.style;
		return style && { left: parseFloat(style.left), top: parseFloat(style.top), width: parseFloat(style.width), height: parseFloat(style.height) };
	};
	const guides = () => surface.querySelector<HTMLElement>("[data-layer-snap]")?.dataset.layerSnap;
	const text = () => surface.querySelector("textarea");
	return { draw, actions, key, pointer, render, area, guides, text, surface };
}

it.each(["rect", "ellipse", "text"] as const)("%s 逆向拖绘可原地组合 Shift/Alt，松手只写入一次预览框", (tool) => {
	const { pointer, area, key, draw } = mount(tool);
	pointer("pointerdown", 320, 240);
	pointer("pointermove", 270, 220);
	expect(area()).toEqual({ left: 270, top: 220, width: 50, height: 20 });
	key("keydown", "Shift", { shiftKey: true });
	expect(area()).toEqual({ left: 270, top: 190, width: 50, height: 50 });
	key("keydown", "Alt", { shiftKey: true, altKey: true });
	expect(area()).toEqual({ left: 270, top: 190, width: 100, height: 100 });
	key("keyup", "Shift", { altKey: true });
	const final = { left: 270, top: 220, width: 100, height: 40 };
	expect(area()).toEqual(final);
	expect(draw).not.toHaveBeenCalled();
	pointer("pointerup", 270, 220, { altKey: true });
	expect(draw).toHaveBeenCalledExactlyOnceWith(tool, final);
	expect(area()).toBeUndefined();
});

it("以屏幕阈值吸附可见层或画板，Ctrl/Cmd 原地暂停，取消和松手清除线", () => {
	const { pointer, guides, area, key, draw } = mount("rect");
	pointer("pointerdown", 40, 30);
	pointer("pointermove", 114, 84);
	expect(guides()).toBe("x y");
	expect(area()).toEqual({ left: 40, top: 30, width: 80, height: 50 });
	for (const modifier of ["Control", "Meta"]) {
		key("keydown", modifier, modifier === "Meta" ? { metaKey: true } : { ctrlKey: true });
		expect(guides()).toBeUndefined();
		expect(area()).toEqual({ left: 40, top: 30, width: 74, height: 54 });
		key("keyup", modifier);
		expect(guides()).toBe("x y");
	}
	pointer("pointercancel", 114, 84);
	expect(guides()).toBeUndefined();
	expect(area()).toBeUndefined();
	expect(draw).not.toHaveBeenCalled();
	pointer("pointerdown", 40, 30);
	pointer("pointermove", 206, 290);
	expect(guides()).toBe("x");
	const result = area();
	expect(result).toEqual({ left: 40, top: 30, width: 160, height: 260 });
	pointer("pointerup", 206, 290);
	expect(draw).toHaveBeenCalledExactlyOnceWith("rect", result);
	expect(guides()).toBeUndefined();
});

it("高倍率下从非整数坐标起笔，以实际指针而非取整后的起点判断屏幕阈值", () => {
	const { pointer, guides, area, draw } = mount("rect", 10);
	pointer("pointerdown", 40.4, 24);
	pointer("pointermove", 119.8, 63);
	expect(guides()).toBe("x");
	expect(area()).toEqual({ left: 40, top: 24, width: 80, height: 39 });
	pointer("pointerup", 119.8, 63);
	pointer("pointerdown", 40.4, 24);
	pointer("pointermove", 120.6, 63);
	expect(guides()).toBeUndefined();
	pointer("pointerup", 120.6, 63);
	expect(draw).toHaveBeenLastCalledWith("rect", { left: 40, top: 24, width: 81, height: 39 });
});

it("中心等比绘制只显示满足约束的吸附线，反向松手保持圆心", () => {
	const { pointer, area, guides, draw } = mount("ellipse", 1);
	const keys = { altKey: true, shiftKey: true };
	pointer("pointerdown", 160, 122);
	pointer("pointermove", 121, 98, keys);
	expect(area()).toEqual({ left: 120, top: 82, width: 80, height: 80 });
	expect(guides()).toBe("x");
	pointer("pointerup", 121, 98, keys);
	expect(draw).toHaveBeenCalledExactlyOnceWith("ellipse", { left: 120, top: 82, width: 80, height: 80 });
});

it("直线即使同时按 Shift 和 Alt 也只沿主轴吸附，保留 1px 厚度", () => {
	const { pointer, area, guides, draw } = mount("line");
	const keys = { altKey: true, shiftKey: true };
	pointer("pointerdown", 70, 84);
	pointer("pointermove", 116, 80, keys);
	expect(guides()).toBe("x");
	expect(area()).toEqual({ left: 20, top: 84, width: 100, height: 1 });
	pointer("pointerup", 116, 80, keys);
	expect(draw).toHaveBeenLastCalledWith("line", { left: 20, top: 84, width: 100, height: 1 });
	pointer("pointerdown", 118, 135);
	pointer("pointermove", 120, 84, keys);
	expect(guides()).toBe("y");
	pointer("pointerup", 120, 84, keys);
	expect(draw).toHaveBeenLastCalledWith("line", { left: 118, top: 80, width: 1, height: 110 });
});

it.each([["rect", 120, 80], ["ellipse", 100, 100], ["text", 160, 32], ["line", 120, 1]] as const)("%s 单击保留默认尺寸且不触发吸附", (tool, width, height) => {
	const { pointer, draw, guides } = mount(tool);
	pointer("pointerdown", 118, 82);
	pointer("pointerup", 120, 84, { shiftKey: true, altKey: true });
	expect(draw).toHaveBeenCalledExactlyOnceWith(tool, { left: 118, top: 82, width, height });
	expect(guides()).toBeUndefined();
});

it("文本成功插入后只进入一次就地输入，包括空画板索引 0、连续创建、IME、Esc 与撤销重做", () => {
	const empty: EditableLayer[] = [];
	const { pointer, draw, text, render, key, actions } = mount("text", 1, empty);
	let source = empty;
	for (const index of [0, 1]) {
		render("text", source);
		draw.mockReturnValueOnce(index);
		pointer("pointerdown", 20, 20);
		pointer("pointerup", 20, 20);
		// The command can return before React has supplied the new selection.
		render("select", source);
		expect(text()).toBeNull();
		source = [...source, { index, line: index + 1, text: `Text ${index}`, kind: "text", style: draw.mock.lastCall![1] }];
		render("select", source, index);
		const field = text();
		expect(field).not.toBeNull();
		expect(document.activeElement).toBe(field);
		expect(field!.value.slice(field!.selectionStart, field!.selectionEnd)).toBe(`Text ${index}`);
		key("keydown", "Enter", { isComposing: true });
		expect(text()).toBe(field);
		key("keydown", "Escape");
		expect(text()).toBeNull();
		render("select", source.slice(0, -1));
		render("select", source, index);
		expect(text()).toBeNull();
	}
	expect(actions.commit).not.toHaveBeenCalled();
});

function startText() {
	const app = mount("text", 1, []);
	app.draw.mockReturnValueOnce(0);
	app.pointer("pointerdown", 20, 20);
	app.pointer("pointerup", 20, 20);
	app.render("select", [{ index: 0, line: 1, text: "Text", kind: "text", style: app.draw.mock.lastCall![1] }], 0);
	return app;
}

it.each(["Enter", "Escape"])("%s 结束就地输入后恢复画布焦点，后续 T 和 Cmd+A 立即可达", (finish) => {
	const { surface, key, text } = startText();
	const focus = vi.spyOn(surface, "focus");
	const field = text()!;
	key("keydown", "Enter", { shiftKey: true });
	key("keydown", finish, { isComposing: true });
	expect(document.activeElement).toBe(field);
	expect(focus).not.toHaveBeenCalled();
	key("keydown", finish);
	expect(text()).toBeNull();
	expect(document.activeElement === surface).toBe(true);
	expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
	const commands: unknown[] = [];
	surface.addEventListener("keydown", (event) => commands.push(commandForKey(event)));
	key("keydown", "t");
	key("keydown", "a", { metaKey: true });
	expect(commands).toEqual(["text", "selectAll"]);
});

it("鼠标转到其他控件导致就地文字失焦时不抢焦点", () => {
	const { surface, text } = startText();
	const focus = vi.spyOn(surface, "focus");
	const button = document.createElement("button");
	surface.parentElement!.append(button);
	act(() => { button.focus(); });
	expect(text()).toBeNull();
	expect(focus).not.toHaveBeenCalled();
	expect(document.activeElement).toBe(button);
});

it("插入失败不会在后续选择无关文字时夺取焦点", () => {
	const { pointer, render, text } = mount("text");
	pointer("pointerdown", 20, 20);
	pointer("pointerup", 20, 20);
	render("select", [{ index: 2, kind: "text", line: 3, text: "later", style: layers[0].style }], 2);
	expect(text()).toBeNull();
});
