import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { LayerSurface } from "../src/canvas/LayerSurface";
import { hitLayer, marqueeLayers } from "../src/canvas/layer-gestures";
import type { EditableLayer, LayerPatch, LayerStyle } from "../src/vetd/layer-source";

vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const frame = { id: "a", file: "frames/a.tsx", title: "A", x: 240, y: 60, width: 400, height: 300, meta: { title: "A", width: 400, height: 300 } };
const box = { left: 40, top: 60, width: 120, height: 40 }; // center = (100, 80)
const rotated = "rotate(90deg) scaleX(-1)";
const locked = new Set<number>();
let cleanup: (() => void) | undefined;
afterEach(() => { cleanup?.(); cleanup = undefined; });

function mount(style: LayerStyle = {}, kind: EditableLayer["kind"] = "shape") {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	cleanup = () => { act(() => root.unmount()); host.remove(); };
	const preview = vi.fn<(patch: LayerPatch | null) => void>(), commit = vi.fn(), duplicate = vi.fn();
	const layers: EditableLayer[] = [{ index: 0, line: 1, kind, style: { ...box, ...style } }];
	function Harness({ active }: { active: boolean }) {
		const [draft, setDraft] = useState<LayerPatch | null>(null);
		return <LayerSurface frame={frame} layers={layers} selected={active ? layers[0] : undefined} locked={locked}
			draft={draft} actions={{ preview(patch) { setDraft(patch); preview(patch); }, commit }} pick={vi.fn()}
			panActive={false} getZoom={() => 0.5} onDuplicate={duplicate} onClose={vi.fn()} />;
	}
	const render = (active: boolean) => act(() => root.render(<Harness active={active} />));
	render(true);
	const surface = host.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	surface.getBoundingClientRect = () => new DOMRect(80, 20, 200, 150);
	const get = (selector: string) => surface.querySelector<HTMLElement>(selector);
	const pointer = (type: string, x: number, y: number, keys: PointerEventInit = {}, selector?: string) => {
		const target = selector ? get(selector) : surface;
		expect(target, selector).not.toBeNull();
		act(() => { target!.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: 80 + x / 2, clientY: 20 + y / 2, ...keys })); });
	};
	return { preview, commit, duplicate, pointer, surface, get, render };
}

it("旋转长方形按真实范围命中和框选，斜角空白不会误选", () => {
	const layers: EditableLayer[] = [{ index: 2, line: 1, kind: "shape", style: { ...box, transform: rotated } }];
	expect(hitLayer(layers, 100, 30, locked)).toBe(2);
	expect(hitLayer(layers, 50, 80, locked)).toBeNull();
	expect(marqueeLayers(layers, { left: 96, top: 20, width: 10, height: 16 }, frame, locked)).toEqual(layers);
	layers[0].style.transform = "rotate(45deg)";
	expect(marqueeLayers(layers, { left: 44, top: 110, width: 10, height: 16 }, frame, locked)).toEqual([]);
});

it("四角在选框外转动，绕屏幕中的实际中心计算增量，Shift 取 15° 且保留翻转", () => {
	const { pointer, surface, get, preview, commit } = mount({ transform: rotated });
	expect(surface.querySelectorAll("[data-layer-rotate]")).toHaveLength(4);
	expect(get("[data-layer-selection]")?.style.transform).toBe("rotate(90deg)");
	expect(get('[data-layer-handle="e"]')?.style.cursor).toBe("s-resize");
	pointer("pointerdown", 100, 20, {}, '[data-layer-rotate="ne"]');
	pointer("pointermove", 132, 30, { shiftKey: true });
	const patch = { style: { transform: "rotate(120deg) scaleX(-1)" } };
	expect(preview).toHaveBeenLastCalledWith(patch);
	expect(get("[data-layer-selection]")?.style.transform).toBe("rotate(120deg)");
	pointer("pointerup", 132, 30, { shiftKey: true });
	expect(commit).toHaveBeenCalledExactlyOnceWith(patch);
});

it("移动按旋转后外接框吸附，改尺寸时沿局部轴拖动并固定对边", () => {
	const { pointer, preview, commit, get } = mount({ transform: rotated });
	pointer("pointerdown", 100, 30);
	pointer("pointermove", 22, 30);
	expect(preview).toHaveBeenLastCalledWith({ style: { ...box, left: -40 } });
	expect(get("[data-layer-snap]")?.dataset.layerSnap).toBe("x");
	pointer("pointercancel", 22, 30);
	pointer("pointerdown", 100, 140, {}, '[data-layer-handle="e"]');
	pointer("pointerup", 100, 160);
	expect(commit).toHaveBeenCalledExactlyOnceWith({ style: { left: 30, top: 70, width: 140, height: 40 } });
});

it("45° 拖边保持世界坐标中的对边中点，Alt+Shift 缩放保持中心和宽高比", () => {
	const { pointer, preview, commit } = mount({ transform: "rotate(45deg)" });
	pointer("pointerdown", 142, 122, {}, '[data-layer-handle="e"]');
	pointer("pointermove", 162, 142);
	const next = preview.mock.lastCall?.[0]?.style;
	expect(next?.width).toBe(148);
	expect(Number(next?.left) + 74 - 74 * Math.SQRT1_2).toBeCloseTo(100 - 60 * Math.SQRT1_2);
	expect(Number(next?.top) + 20 - 74 * Math.SQRT1_2).toBeCloseTo(80 - 60 * Math.SQRT1_2);
	pointer("pointerup", 162, 142, { altKey: true, shiftKey: true });
	const style = commit.mock.lastCall?.[0].style;
	expect(style.width / style.height).toBeCloseTo(3);
	expect(style.left + style.width / 2).toBeCloseTo(100);
	expect(style.top + style.height / 2).toBeCloseTo(80);
});

it.each([[47, 80], [80, 47]])("小图层 %d × %d 不露出内部圆角点，保留旋转和缩放", (width, height) => {
	const { surface } = mount({ width, height });
	expect(surface.querySelectorAll("[data-layer-radius]")).toHaveLength(0);
	expect(surface.querySelectorAll("[data-layer-rotate]")).toHaveLength(4);
	expect(surface.querySelectorAll("[data-layer-handle]")).toHaveLength(8);
});

it.each(["50%", 200])("从有效圆角 %s 向外拖动，按短边夹紧，Alt 只改一角且不复制", (borderRadius) => {
	const { pointer, commit, preview, duplicate, surface } = mount({ borderRadius, height: 48 });
	expect(surface.querySelectorAll("[data-layer-radius]")).toHaveLength(4);
	pointer("pointerdown", 50, 70, {}, '[data-layer-radius="nw"]');
	pointer("pointermove", 44, 64);
	expect(preview).toHaveBeenLastCalledWith({ style: { borderRadius: 18 } });
	pointer("pointerup", 20, 40, { altKey: true });
	expect(commit).toHaveBeenCalledExactlyOnceWith({ style: { borderRadius: "0px 24px 24px 24px" } });
	expect(duplicate).not.toHaveBeenCalled();
});

it("旋转翻转的分角半径映射回正确 CSS 角，受短边约束", () => {
	const { pointer, commit, preview } = mount({ transform: rotated, borderRadius: "2px 4px 8px 10px", height: 48 });
	pointer("pointerdown", 110, 30, {}, '[data-layer-radius="nw"]');
	pointer("pointermove", 104, 36);
	expect(preview).toHaveBeenLastCalledWith({ style: { borderRadius: "2px 10px 8px 10px" } });
	pointer("pointerup", 80, 60);
	expect(commit).toHaveBeenCalledExactlyOnceWith({ style: { borderRadius: "2px 24px 8px 10px" } });
});

it("组可旋转而无圆角，失焦或切选撤销预览并忽略旧松手", () => {
	const { pointer, commit, preview, get, render } = mount({}, "group");
	expect(get("[data-layer-radius]")).toBeNull();
	for (const cancel of [() => act(() => { window.dispatchEvent(new Event("blur")); }), () => render(false)]) {
		pointer("pointerdown", 160, 80, {}, '[data-layer-rotate="se"]');
		pointer("pointermove", 100, 140);
		expect(preview).toHaveBeenLastCalledWith({ style: { transform: "rotate(90deg)" } });
		cancel();
		pointer("pointerup", 100, 140);
		expect(preview).toHaveBeenLastCalledWith(null);
		expect(commit).not.toHaveBeenCalled();
	}
});

it("Alt 量距采用旋转后的外接框，翻转不改变间距", () => {
	const { pointer, get } = mount({ transform: rotated });
	pointer("pointermove", 310, 260, { altKey: true });
	expect(Array.from(get("[data-layer-measure]")!.querySelectorAll("[data-layer-distance]"), (node) => node.textContent))
		.toEqual(["80", "280", "20", "160"]);
});

it("圆角按下松开不改椭圆，Escape、移出、取消后不写入旧预览", () => {
	const { pointer, preview, commit, surface } = mount({ borderRadius: "50%", height: 48 });
	const control = '[data-layer-radius="nw"]';
	pointer("pointerdown", 50, 70, {}, control);
	pointer("pointerup", 50, 70);
	for (const cancel of [
		() => act(() => { surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); }),
		() => pointer("pointerout", 40, 60, { relatedTarget: document.body }),
		() => pointer("pointercancel", 40, 60),
	]) {
		pointer("pointerdown", 50, 70, {}, control);
		pointer("pointermove", 40, 60);
		expect(preview).toHaveBeenLastCalledWith({ style: { borderRadius: 14 } });
		cancel();
		pointer("pointerup", 40, 60);
		expect(preview).toHaveBeenLastCalledWith(null);
		expect(commit).not.toHaveBeenCalled();
	}
});

it("不向选框透传白名单以外的变换或暴露角控件", () => {
	const { get } = mount({ transform: "rotate(90deg) translateX(45px)" });
	expect(get("[data-layer-selection]")?.style.transform).toBe("");
	expect(get("[data-layer-rotate]")).toBeNull();
	expect(get("[data-layer-radius]")).toBeNull();
});
