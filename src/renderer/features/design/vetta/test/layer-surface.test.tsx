import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { LayerSurface } from "../src/canvas/LayerSurface";
import type { EditableLayer, LayerPatch } from "../src/vetd/layer-source";

vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const frame = { id: "a", title: "A", file: "frames/a.tsx", x: 500, y: -100, width: 400, height: 300, meta: { title: "A", width: 400, height: 300 } };
const box = { left: 30, top: 40, width: 40, height: 20 };
const layers: EditableLayer[] = [
	{ index: 0, line: 1, kind: "text", text: "A", style: box },
	{ index: 2, line: 2, kind: "shape", style: { left: 120, top: 87, width: 60, height: 30 } },
	{ index: 4, line: 3, kind: "shape", style: { ...box, left: 118, top: 85, visibility: "hidden" } },
];

let cleanup: () => void;
afterEach(() => cleanup());

function mount(zoom = 1) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	cleanup = () => { act(() => root.unmount()); host.remove(); };
	const preview = vi.fn();
	const commit = vi.fn();
	function Harness({ pan, index }: { pan: boolean; index?: number }) {
		const [selected, pick] = useState<number | null>(0);
		const [draft, setDraft] = useState<LayerPatch | null>(null);
		return <LayerSurface frame={frame} layers={layers} locked={new Set()} panActive={pan} getZoom={() => zoom}
			selected={layers.find((item) => item.index === (index ?? selected))} draft={draft} pick={pick} onClose={vi.fn()}
			actions={{ preview(patch) { setDraft(patch); preview(patch); }, commit }} />;
	}
	const render = (pan = false, index?: number) => act(() => root.render(<Harness pan={pan} index={index} />));
	render();
	const surface = host.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	const pointer = (type: string, x: number, y: number, keys: PointerEventInit = {}, edge?: string) => act(() => {
		const target = edge ? surface.querySelector(`[data-layer-handle="${edge}"]`)! : surface;
		target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x * zoom, clientY: y * zoom, ...keys }));
	});
	const key = (type: string, key: string, keys: KeyboardEventInit = {}) => act(() => {
		surface.dispatchEvent(new KeyboardEvent(type, { bubbles: true, key, ...keys }));
	});
	const guides = () => surface.querySelector("[data-layer-snap]")?.getAttribute("data-layer-snap");
	const measure = () => surface.querySelector("[data-layer-measure]");
	return { surface, preview, commit, render, pointer, key, guides, measure };
}

it("拖动对齐可见图层而非隐藏图层，预览与松手写入相同，按 Ctrl/Cmd 可原地解除吸附", () => {
	const { pointer, key, preview, commit, guides } = mount();
	pointer("pointerdown", 40, 50);
	pointer("pointermove", 88, 75);
	const snapped = { style: { ...box, left: 80, top: 67 } };
	expect(preview).toHaveBeenLastCalledWith(snapped);
	expect(guides()).toBe("x y");
	for (const modifier of ["Control", "Meta"]) {
		key("keydown", modifier, modifier === "Control" ? { ctrlKey: true } : { metaKey: true });
		expect(guides()).toBeUndefined();
		expect(preview).toHaveBeenLastCalledWith({ style: { ...box, left: 78, top: 65 } });
		key("keyup", modifier);
		expect(preview).toHaveBeenLastCalledWith(snapped);
	}
	pointer("pointerup", 88, 75);
	expect(commit).toHaveBeenCalledExactlyOnceWith(snapped);
	expect(guides()).toBeUndefined();
});

it("按屏幕像素吸附画板中心和边缘，6px 的移动不被拉回，自身不参与吸附", () => {
	const { pointer, commit } = mount(0.5);
	pointer("pointerdown", 40, 50);
	pointer("pointerup", 184, 16);
	expect(commit).toHaveBeenLastCalledWith({ style: { ...box, left: 180, top: 0 } });
	pointer("pointerdown", 40, 50);
	pointer("pointerup", 46, 22);
	expect(commit).toHaveBeenLastCalledWith({ style: { ...box, left: 36, top: 12 } });
});

it("Shift 锁轴后不会因吸附改变锁定坐标，首次切选另一层后可直接拖动", () => {
	const { pointer, preview, commit, guides } = mount();
	pointer("pointerdown", 130, 90);
	pointer("pointermove", 83, 80, { shiftKey: true });
	expect(guides()).toBe("x");
	const patch = { style: { ...layers[1].style, left: 70 } };
	expect(preview).toHaveBeenLastCalledWith(patch);
	pointer("pointerup", 83, 80, { shiftKey: true });
	expect(commit).toHaveBeenLastCalledWith(patch);
});

it("Shift 连续按住时对角线附近的小抖动不会让预览和松手跳到另一轴", () => {
	const { pointer, preview, commit } = mount();
	pointer("pointerdown", 40, 50);
	pointer("pointermove", 78, 87, { shiftKey: true });
	const patch = { style: { ...box, left: 68 } };
	expect(preview).toHaveBeenLastCalledWith(patch);
	pointer("pointerup", 78, 89, { shiftKey: true });
	expect(commit).toHaveBeenLastCalledWith(patch);
});

it("Shift 拖角只显示最终对齐的线，Alt+Shift 拖边吸附时保留中心与比例", () => {
	const { pointer, preview, commit, guides } = mount();
	pointer("pointerdown", 70, 60, {}, "se");
	pointer("pointermove", 118, 84, { shiftKey: true });
	expect(preview).toHaveBeenLastCalledWith({ style: { ...box, width: 90, height: 45 } });
	expect(guides()).toBe("x");
	pointer("pointercancel", 118, 84);
	expect(preview).toHaveBeenLastCalledWith(null);
	expect(guides()).toBeUndefined();
	pointer("pointerdown", 70, 50, {}, "e");
	pointer("pointerup", 118, 50, { shiftKey: true, altKey: true });
	expect(commit).toHaveBeenCalledExactlyOnceWith({ style: { left: -20, top: 15, width: 140, height: 70 } });
});

it("selects on a click and measures all four frame insets on Alt without any pointer movement", () => {
	const { pointer, key, measure } = mount();
	pointer("pointerdown", 40, 50);
	pointer("pointerup", 40, 50);
	key("keydown", "Alt", { altKey: true });
	expect(measure()?.getAttribute("data-layer-measure")).toBe("frame");
	expect(Array.from(measure()!.querySelectorAll("[data-layer-distance]"), (node) => node.textContent)).toEqual(["30", "330", "40", "240"]);
});

it("Alt 悬停图层量间隙、空白量画板内距，抬键、失焦、拖动和切工具都清除", async () => {
	const { pointer, key, measure, render } = mount(0.5);
	pointer("pointermove", 130, 90);
	key("keydown", "Alt", { altKey: true });
	expect(measure()?.getAttribute("data-layer-measure")).toBe("2");
	expect(measure()?.querySelector('[data-layer-distance="x"]')?.textContent).toBe("50");
	expect(measure()?.querySelector('[data-layer-distance="y"]')?.textContent).toBe("27");
	key("keyup", "Alt");
	expect(measure()).toBeNull();
	pointer("pointermove", 250, 250, { altKey: true });
	expect(measure()?.getAttribute("data-layer-measure")).toBe("frame");
	expect(Array.from(measure()!.querySelectorAll("[data-layer-distance]"), (node) => node.textContent)).toEqual(["30", "330", "40", "240"]);
	// A second sample is already queued; blur must prevent it from restoring the overlay.
	pointer("pointermove", 130, 90, { altKey: true });
	act(() => { window.dispatchEvent(new Event("blur")); });
	expect(measure()).toBeNull();
	await act(async () => { await new Promise<void>((done) => window.requestAnimationFrame(() => done())); });
	expect(measure()).toBeNull();
	pointer("pointermove", 130, 90, { altKey: true });
	expect(measure()).not.toBeNull();
	pointer("pointerdown", 40, 50, { altKey: true });
	expect(measure()).toBeNull();
	pointer("pointerup", 40, 50, { altKey: true });
	pointer("pointermove", 250, 250, { altKey: true });
	expect(measure()).not.toBeNull();
	render(true);
	render(false);
	expect(measure()).toBeNull();
});

it("取消或切选清除吸附，不把旧预览写到新选中项", () => {
	const { pointer, key, render, guides, commit, preview } = mount();
	for (const cancel of [() => key("keydown", "Escape"), () => render(false, 2)]) {
		pointer("pointerdown", 40, 50);
		pointer("pointermove", 88, 75);
		expect(guides()).toBe("x y");
		cancel();
		expect(guides()).toBeUndefined();
		pointer("pointerup", 88, 75);
		expect(preview).toHaveBeenLastCalledWith(null);
		expect(commit).not.toHaveBeenCalled();
	}
});
