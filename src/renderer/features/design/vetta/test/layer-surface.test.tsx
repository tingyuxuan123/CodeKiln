import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioLayerHost } from "../src/canvas/LayerEditor";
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

function studioSurface(options: { empty?: boolean; backdrop?: EditableLayer["style"]; geometric?: boolean; rejectColor?: boolean; snap?: boolean } = {}) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	cleanup = () => { act(() => root.unmount()); host.remove(); };
	const card = { left: 20, top: 25, width: 120, height: 100 };
	const items: EditableLayer[] = options.empty ? [] : [
		{ index: 0, line: 1, kind: "group", style: { left: 1, top: 1, width: 398, height: 298, background: "#fff" } },
		{ index: 1, line: 2, kind: "group", style: options.backdrop ?? { ...card } },
		{ index: 2, line: 3, kind: "group", style: { ...card, background: "#44aaff" } },
		{ index: 3, line: 4, kind: "text", text: "Card", style: box },
		{ index: 4, line: 5, kind: "text", text: "文字", style: { ...box, left: 180 } },
	];
	const tree = [[], [0], [0, 1], [0, 1, 2], [0]].map((path, i) => ({ key: String(i), branch: i < 3, simple: !options.backdrop && i === 1, path }));
	const hitStack = vi.fn(async (x: number) => x < 20 || x > 220 ? (options.backdrop ? [1, 0] : [0]) : x < 140 ? [3, 2, 1, 0] : [4, 0]);
	const commit = vi.fn(), commitMany = vi.fn(), close = vi.fn(), preview = vi.fn();
	const locked = new Set<number>();
	const studio: StudioLayerHost = { left: null, right: null, onSelection: vi.fn(), onAsk: vi.fn(), snap: options.snap ?? false };
	function Harness({ pan }: { pan: boolean }) {
		const [indices, select] = useState<readonly number[]>([]);
		const selected = items.find(({ index }) => index === indices.at(-1));
		return <LayerSurface frame={frame} studio={studio} layers={items} tree={tree} locked={locked} selected={selected} selectedIndices={indices}
			panActive={pan} getZoom={() => 0.5} draft={null} hitStack={options.geometric ? undefined : hitStack} moveOnly resizeFlow
			pickMany={select} commitMany={commitMany} pick={(index) => select(index === null ? [] : [index])} onClose={close}
			actions={{ preview, accepts: (patch) => !options.rejectColor || !patch.style?.color, commit: (patch) => commit(selected?.index, patch) }} />;
	}
	const render = (pan = false) => act(() => root.render(<Harness pan={pan} />));
	render();
	const surface = host.querySelector<HTMLElement>("[data-layer-surface]")!;
	surface.setPointerCapture = vi.fn();
	const pointer = (type: string, x: number, y = 50, keys: PointerEventInit = {}) => {
		surface.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: x / 2, clientY: y / 2, ...keys }));
	};
	const click = (x: number, keys: PointerEventInit = {}) => act(async () => {
		pointer("pointerdown", x, 50, keys);
		pointer("pointerup", x, 50, keys);
	});
	const key = (key: string, metaKey = false) => act(async () => {
		surface.dispatchEvent(new KeyboardEvent(key === "Meta" && !metaKey ? "keyup" : "keydown", { bubbles: true, key, metaKey }));
	});
	const selection = () => surface.querySelector<HTMLElement>("[data-layer-selection]")?.dataset.layerSelection;
	const hover = () => surface.querySelector<HTMLElement>("[data-layer-hover]")?.dataset.layerHover;
	return { studio, card, surface, pointer, click, key, render, selection, hover, commit, commitMany, close, hitStack, preview };
}

it("Studio 流式图层拖动实时吸附同级；移动测距、临时旁路、取消与松手写回共用最终几何", async () => {
	const { surface, pointer, key, preview, commit, card } = studioSurface({ snap: true });
	const guides = () => surface.querySelector<HTMLElement>("[data-studio-guides]");
	await act(async () => pointer("pointerdown", 40));
	await act(async () => pointer("pointermove", 44));
	expect(guides()).toBeNull();
	await act(async () => { await new Promise<void>((done) => window.requestAnimationFrame(() => done())); });
	await act(async () => pointer("pointermove", 52, 62));
	const snapped = { style: { ...card, left: 32, top: 40 } };
	expect(preview).toHaveBeenLastCalledWith(snapped);
	expect(guides()?.querySelector('[data-studio-distance="x"]')?.textContent).toBe("28");
	expect(guides()?.querySelector('[data-studio-line="y"]')).toBeTruthy();
	expect(guides()?.querySelector('[data-studio-marks]')).toBeTruthy();
	expect(guides()?.getAttribute('aria-hidden')).toBe('true');
	expect(surface.querySelector('[data-layer-size]')).toBeNull();
	await key("Meta", true);
	expect(guides()).toBeNull();
	expect(preview).toHaveBeenLastCalledWith({ style: { ...card, left: 32, top: 37 } });
	await key("Meta");
	expect(guides()).toBeTruthy();
	await act(async () => pointer("pointercancel", 52, 62));
	expect(guides()).toBeNull();
	expect(commit).not.toHaveBeenCalled();
	await act(async () => pointer("pointerdown", 40));
	await act(async () => pointer("pointerup", 52, 62));
	expect(commit).toHaveBeenCalledExactlyOnceWith(2, snapped);
	expect(guides()).toBeNull();
	expect(surface.querySelector('[data-layer-size]')).toBeTruthy();
});

it("Studio 非空画板即使没有选层也接管指针，悬停预告点选层，原地按下和松开 Cmd 切换穿透", async () => {
	const { surface, pointer, key, hover, render } = studioSurface();
	expect(surface.style.pointerEvents).toBe("auto");
	await act(async () => pointer("pointermove", 40));
	expect(hover()).toBe("2");
	await key("Meta", true);
	expect(hover()).toBe("3");
	await key("Meta");
	expect(hover()).toBe("2");
	await act(async () => pointer("pointermove", 300));
	expect(hover()).toBeUndefined();
	render(true);
	expect(surface.style.pointerEvents).toBe("none");
});

it("Studio 零图层的空画板将主体拖动交还画板", () => {
	expect(studioSurface({ empty: true }).surface.style.pointerEvents).toBe("none");
});

it.each([true, false])("Studio 全幅透明无描边容器不挡子层或框选（几何回退 %s）", async (geometric) => {
	const backdrop = { left: 0, top: 0, width: 400, height: 300, background: "rgba(0, 0, 0, 0)", border: "0px solid #000" };
	const { pointer, selection, hover, click, key, commit } = studioSurface({ backdrop, geometric });
	await act(async () => pointer("pointermove", 40));
	expect(hover()).toBe("2");
	await click(40);
	expect(selection()).toBe("2");
	await key("Escape");
	expect(selection()).toBeUndefined();
	await click(300);
	expect(selection()).toBeUndefined();
	await act(async () => pointer("pointerdown", 300, 200));
	await act(async () => pointer("pointerup", 10, 10));
	expect(selection()).toBe("2 4");
	expect(commit).not.toHaveBeenCalled();
});

it.each([["background", "#fff"], ["borderLeft", "1px solid #333"]])("Studio 保留有视觉特征的非根全幅容器 %s", async (key, value) => {
	const { pointer, selection, commit } = studioSurface({ backdrop: { left: 0, top: 0, width: 400, height: 300, [key]: value } });
	await act(async () => pointer("pointerdown", 300));
	await act(async () => pointer("pointerup", 310));
	expect(selection()).toBe("1");
	expect(commit).toHaveBeenCalledOnce();
});

it("Studio 首次按住卡片直接移动它，即使松手早于命中回包；死区按屏幕 3px 计算", async () => {
	const { card, pointer, selection, commit } = studioSurface();
	await act(async () => {
		pointer("pointerdown", 40);
		pointer("pointermove", 60, 65);
		pointer("pointerup", 80, 80);
	});
	expect(selection()).toBe("2");
	expect(commit).toHaveBeenCalledExactlyOnceWith(2, { style: { ...card, left: 60, top: 55 } });
	for (const dx of [4, 6]) {
		await act(async () => pointer("pointerdown", 190));
		await act(async () => pointer("pointerup", 190 + dx));
		expect(commit).toHaveBeenCalledTimes(dx === 4 ? 1 : 2);
	}
	expect(commit).toHaveBeenLastCalledWith(4, { style: { ...box, left: 186 } });
});

it("Studio 双击下钻或编辑文字，单击、穿透和 Escape 不会误开编辑或选根壳", async () => {
	const { surface, pointer, click, key, selection, close } = studioSurface();
	await click(40);
	expect(selection()).toBe("2");
	await act(async () => pointer("dblclick", 40));
	expect(selection()).toBeUndefined();
	expect(surface.querySelector("textarea")?.value).toBe("Card");
	await act(async () => { surface.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })); });
	expect(selection()).toBe("3");
	await click(190);
	expect(selection()).toBe("4");
	expect(surface.querySelector("textarea")).toBeNull();
	await click(40, { ctrlKey: true });
	expect(selection()).toBe("3");
	expect(surface.querySelector("textarea")).toBeNull();
	await key("Escape");
	expect(selection()).toBe("2");
	await key("Escape");
	expect(selection()).toBeUndefined();
	expect(close).not.toHaveBeenCalled();
	await key("Escape");
	expect(selection()).toBeUndefined();
	expect(close).toHaveBeenCalledOnce();
});

it("Studio 空白点击回画板，框选预览和松手都排除近全幅根及 simple 壳", async () => {
	const { surface, pointer, click, selection } = studioSurface();
	await click(190);
	await click(300);
	expect(selection()).toBeUndefined();
	await act(async () => pointer("pointerdown", 0, 0));
	await act(async () => pointer("pointermove", 400, 300));
	expect(surface.querySelector("[data-layer-marquee]")).toBeTruthy();
	expect(Array.from(surface.querySelectorAll<HTMLElement>("[data-layer-member]"), (node) => node.dataset.layerMember)).toEqual(["2", "4"]);
	await act(async () => pointer("pointerup", 400, 300));
	expect(selection()).toBe("2 4");
});

it("Studio 迟到的跨画板单击不能覆盖随后完成的新点击", async () => {
	const { studio, hitStack, render, click, selection } = studioSurface();
	const delayed = Promise.withResolvers<number[]>();
	hitStack.mockReturnValueOnce(delayed.promise);
	studio.pick = { x: 40, y: 50, deep: false, nonce: 1 };
	render();
	await click(190);
	await act(async () => delayed.resolve([3, 2, 1, 0]));
	expect(selection()).toBe("4");
});

it("Studio 冷双击补足尚未解析的第一次单击，不停在卡片上", async () => {
	const { studio, render, selection, surface } = studioSurface();
	studio.pick = { x: 40, y: 50, deep: false, enter: true, nonce: 2 };
	await act(async () => { render(); });
	expect(selection()).toBeUndefined();
	expect(surface.querySelector("textarea")?.value).toBe("Card");
});

it("Studio 不能预览颜色时使用不透明底，仍然可以编辑并提交文字", async () => {
	const { pointer, surface, preview, commit, selection } = studioSurface({ rejectColor: true });
	await act(async () => pointer("dblclick", 190));
	const input = surface.querySelector("textarea")!;
	expect(input.style.backgroundColor).toBe("var(--popover)");
	act(() => {
		Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "可提交");
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	expect(preview).not.toHaveBeenCalledWith(expect.objectContaining({ style: { color: "transparent" } }));
	act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
	expect(commit).toHaveBeenCalledExactlyOnceWith(4, { text: "可提交" });
	expect(selection()).toBe("4");
});

it("Studio 深层多选后拖动其中一项，保留整个选区而非改拖父卡片", async () => {
	const { pointer, click, selection, hover, commit, commitMany } = studioSurface();
	await click(40, { metaKey: true });
	await click(190, { shiftKey: true });
	expect(selection()).toBe("3 4");
	await act(async () => pointer("pointermove", 40));
	expect(hover()).toBeUndefined();
	await act(async () => pointer("pointerdown", 40));
	await act(async () => pointer("pointerup", 60));
	expect(selection()).toBe("3 4");
	expect(commit).not.toHaveBeenCalled();
	expect(commitMany.mock.calls[0]?.[0]).toMatchObject([{ index: 3, patch: { style: { left: 50 } } }, { index: 4, patch: { style: { left: 200 } } }]);
});
