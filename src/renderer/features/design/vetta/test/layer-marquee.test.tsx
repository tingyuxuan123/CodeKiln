import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { LayerSurface } from "../src/canvas/LayerSurface";
import type { EditableLayer, LayerPatch } from "../src/vetd/layer-source";

vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const frame = { id: "a", title: "A", file: "frames/a.tsx", x: 500, y: -100, width: 400, height: 300, meta: { title: "A", width: 400, height: 300 } };
const layers: EditableLayer[] = [
	{ index: 0, line: 1, kind: "shape", style: { left: 20, top: 20, width: 40, height: 20 } },
	{ index: 2, line: 2, kind: "shape", style: { left: 80, top: 40, width: 40, height: 40 } },
	{ index: 3, line: 3, kind: "shape", style: { left: 40, top: 40, width: 30, height: 30, visibility: "hidden" } },
	{ index: 4, line: 4, kind: "shape", style: { left: 40, top: 40, width: 30, height: 30, opacity: 0 } },
	{ index: 6, line: 5, kind: "shape", style: { left: 40, top: 40, width: 30, height: 30 } },
	{ index: 7, line: 6, kind: "shape", style: { left: 210, top: 165, width: 40, height: 40 } },
];
const locked = new Set([6]);
let cleanup: () => void;
afterEach(() => cleanup());

function mount(initial: number[] = [0], source = layers) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	cleanup = () => { act(() => root.unmount()); host.remove(); };
	const preview = vi.fn(), commit = vi.fn(), duplicate = vi.fn();
	const single = { preview: vi.fn(), commit: vi.fn() };
	function Harness({ layers, pan }: { layers: EditableLayer[]; pan: boolean }) {
		const containerRef = useRef<HTMLDivElement>(null);
		const [indices, select] = useState<readonly number[]>(initial);
		const [drafts, setDrafts] = useState<ReadonlyMap<number, LayerPatch>>(new Map());
		return <div ref={containerRef} data-canvas="" data-picked={indices.join(",")}>
			<div data-world="">
				<div data-vetd-frame="a" />
				<LayerSurface frame={frame} layers={layers} locked={locked} panActive={pan} getZoom={() => 0.5} containerRef={containerRef}
					selected={layers.find((layer) => layer.index === indices.at(-1))} selectedIndices={indices} draft={null} drafts={drafts}
					pick={(i) => select(i === null ? [] : [i])} pickMany={select} actions={single} onClose={vi.fn()}
					previewMany={(patches) => { preview(patches); setDrafts(new Map(patches?.map(({ index, patch }) => [index, patch]))); }}
					commitMany={commit} onDuplicate={(delta) => duplicate(indices, delta)} />
			</div>
			<aside data-layer-panel=""><button type="button" /></aside><div role="toolbar"><span /></div>
		</div>;
	}
	const render = (layers = source, pan = false) => act(() => root.render(<Harness layers={layers} pan={pan} />));
	render();
	const get = (selector: string) => host.querySelector<HTMLElement>(selector)!;
	const surface = get("[data-layer-surface]");
	surface.setPointerCapture = vi.fn();
	get("[data-canvas]").setPointerCapture = vi.fn();
	surface.getBoundingClientRect = () => new DOMRect(100, 80, 200, 150);
	const pointer = (type: string, x: number, y: number, keys: PointerEventInit = {}, target = surface) => act(() => {
		target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: 100 + x / 2, clientY: 80 + y / 2, ...keys }));
	});
	const click = (x: number, y: number, keys: PointerEventInit = {}, target = surface) => {
		pointer("pointerdown", x, y, keys, target);
		pointer("pointerup", x, y, keys, target);
	};
	const key = (key: string, shiftKey = false) => act(() => { surface.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key, shiftKey })); });
	const picked = () => get("[data-canvas]").dataset.picked;
	return { render, get, pointer, click, key, picked, preview, commit, duplicate, single };
}

it("Shift 点击增减图层，Ctrl/Cmd 在重叠的可编辑层间按绘制顺序循环", () => {
	const overlay: EditableLayer = { ...layers[0], index: 10, style: { ...layers[0].style, zIndex: 3 } };
	const { click, picked } = mount([0], [...layers, overlay, { ...overlay, index: 11, style: { ...overlay.style, zIndex: 1 } }]);
	click(90, 50, { shiftKey: true });
	expect(picked()).toBe("0,2");
	click(90, 50, { shiftKey: true });
	expect(picked()).toBe("0");
	click(30, 30);
	expect(picked()).toBe("10");
	for (const [modifier, expected] of [[{ ctrlKey: true }, "11"], [{ metaKey: true }, "0"], [{ ctrlKey: true }, "10"]] as const) {
		click(30, 30, modifier);
		expect(picked()).toBe(expected);
	}
});

it.each(["点击", "框选"])("Shift %s增选只保留从列表选中的可见未锁层", (mode) => {
	const { pointer, click, picked, commit, key } = mount([0, 3, 4, 6]);
	if (mode === "点击") click(90, 50, { shiftKey: true });
	else {
		pointer("pointerdown", 130, 90, { shiftKey: true });
		pointer("pointerup", 90, 50, { shiftKey: true });
	}
	expect(picked()).toBe("0,2");
	key("ArrowRight");
	expect(commit.mock.lastCall?.[0]).toMatchObject([{ index: 0 }, { index: 2 }]);
});

it("从图层间空白逆向框选相交层，排除隐藏和锁定层；Shift 框选追加，空白点击清空", () => {
	const { get, pointer, picked, click } = mount([7]);
	pointer("pointerdown", 130, 90);
	pointer("pointermove", 50, 30);
	expect(get("[data-layer-marquee]")?.style.left).toBe("50px");
	pointer("pointerup", 50, 30);
	expect(picked()).toBe("0,2");
	pointer("pointerdown", 200, 160, { shiftKey: true });
	pointer("pointerup", 220, 180, { shiftKey: true });
	expect(picked()).toBe("0,2,7");
	click(300, 240);
	expect(picked()).toBe("");
});

it("画框外起手也按画板局部坐标框选，点击世界层和画框清空，不能穿透侧栏、工具栏或抢占平移", () => {
	const { get, pointer, picked, click, render } = mount([7]);
	const canvas = get("[data-canvas]");
	for (const selector of ["[data-layer-panel] button", "[role=toolbar] span"]) {
		pointer("pointerdown", -20, -10, {}, get(selector));
		pointer("pointerup", 130, 90, {}, canvas);
		expect(picked()).toBe("7");
	}
	render(layers, true);
	click(-20, -10, {}, canvas);
	expect(picked()).toBe("7");
	render();
	for (const selector of ["[data-world]", "[data-vetd-frame]"]) {
		pointer("pointerdown", -20, -10, {}, canvas);
		pointer("pointermove", 130, 90, {}, canvas);
		expect(get("[data-layer-marquee]")?.style.top).toBe("-10px");
		pointer("pointerup", 130, 90, {}, canvas);
		expect(picked()).toBe("0,2");
		click(-20, 0, {}, get(selector));
		expect(picked()).toBe("");
	}
});

it("锁定图层不可框选，但其可见右边 x=70 可以吸附选区中心", () => {
	const { get, pointer, preview } = mount([0, 2]);
	pointer("pointerdown", 30, 30);
	pointer("pointermove", 36, 30);
	expect(get("[data-layer-snap]")?.dataset.layerSnap).toContain("x");
	expect(preview.mock.lastCall?.[0]).toMatchObject([{ index: 0, patch: { style: { left: 20 } } }, { index: 2, patch: { style: { left: 80 } } }]);
});

it("拖动成员按选区整体吸附，不吸回自己；预览与松手均为同一批坐标", () => {
	// Layer 6's visible right edge would legitimately align with the group's center at x=70.
	const { get, pointer, preview, commit, single } = mount([0, 2], layers.filter((layer) => layer.index !== 6));
	pointer("pointerdown", 30, 30);
	pointer("pointermove", 36, 30);
	expect(preview.mock.lastCall?.[0]?.map((item: { patch: LayerPatch }) => item.patch.style?.left)).toEqual([26, 86]);
	expect(get("[data-layer-selection]").style.left).toBe("26px");
	pointer("pointerup", 36, 30);
	expect(commit).toHaveBeenCalledExactlyOnceWith(preview.mock.lastCall![0]);
	pointer("pointerdown", 30, 30);
	pointer("pointermove", 118, 112);
	expect(get("[data-layer-snap]")?.dataset.layerSnap).toBe("x y");
	expect(get("[data-layer-selection]").style.left).toBe("110px");
	expect(get("[data-layer-selection]").style.top).toBe("105px");
	pointer("pointerup", 118, 112);
	expect(commit).toHaveBeenLastCalledWith(preview.mock.lastCall![0]);
	expect(single.commit).not.toHaveBeenCalled();
});

it("多选八个手柄共用包围盒，缩放改变各成员间距与尺寸，Alt 量包围盒并整体拖复制", () => {
	const { get, pointer, preview, commit, duplicate } = mount([0, 2]);
	const selection = get("[data-layer-selection]");
	expect(selection.style.width).toBe("100px");
	expect(selection.querySelectorAll("[data-layer-handle]")).toHaveLength(8);
	pointer("pointermove", 220, 170, { altKey: true });
	expect(get('[data-layer-distance="x"]')?.textContent).toBe("90");
	pointer("pointerdown", 120, 80, {}, get('[data-layer-handle="se"]'));
	pointer("pointermove", 220, 140, { ctrlKey: true });
	expect(preview.mock.lastCall?.[0]).toMatchObject([
		{ index: 0, patch: { style: { left: 20, top: 20, width: 80, height: 40 } } },
		{ index: 2, patch: { style: { left: 140, top: 60, width: 80, height: 80 } } },
	]);
	pointer("pointerup", 220, 140, { ctrlKey: true });
	expect(commit).toHaveBeenCalledExactlyOnceWith(preview.mock.lastCall![0]);
	pointer("pointerdown", 30, 30, { altKey: true });
	pointer("pointerup", 50, 54, { altKey: true, metaKey: true });
	expect(duplicate).toHaveBeenCalledExactlyOnceWith([0, 2], { x: 20, y: 24 });
	expect(commit).toHaveBeenCalledOnce();
	expect(preview).toHaveBeenLastCalledWith(null);
});

it("Alt 拖复制保留所有原始位置的旋转虚线轮廓和复制光标，松手或取消清理", () => {
	const source = layers.map((layer) => layer.index === 0 ? { ...layer, style: { ...layer.style, transform: "rotate(30deg)" } } : layer);
	const { get, pointer, key, duplicate, preview } = mount([0, 2], source);
	const surface = get("[data-layer-surface]");
	const keys = { altKey: true, ctrlKey: true };
	for (const cancel of [true, false]) {
		pointer("pointerdown", 40, 30, keys);
		expect(get("[data-layer-copy-origin]")).toBeNull();
		pointer("pointermove", 88, 42, keys);
		expect(surface.style.cursor).toBe("copy");
		expect(surface.querySelectorAll("[data-layer-copy-origin]")).toHaveLength(2);
		const first = get('[data-layer-copy-origin="0"]');
		expect(first.style.left).toBe("20px");
		expect(first.style.transform).toBe("rotate(30deg)");
		expect(first.style.outlineStyle).toBe("dashed");
		expect(get('[data-layer-copy-origin="2"]').style.left).toBe("80px");
		expect(get('[data-layer-member="2"]').style.left).toBe("128px");
		if (cancel) key("Escape");
		pointer("pointerup", 88, 42, keys);
		expect(get("[data-layer-copy-origin]")).toBeNull();
		expect(surface.style.cursor).not.toBe("copy");
		expect(preview).toHaveBeenLastCalledWith(null);
	}
	expect(duplicate).toHaveBeenCalledExactlyOnceWith([0, 2], { x: 48, y: 12 });
});

it("单选和多选方向键交给 nudge 批量通道，Shift 一次移动 10px", () => {
	const { click, key, commit, single } = mount([0, 2]);
	key("ArrowLeft", true);
	expect(commit).toHaveBeenCalledWith([
		{ index: 0, patch: { style: { left: 10, top: 20 } } },
		{ index: 2, patch: { style: { left: 70, top: 40 } } },
	], "nudge");
	click(30, 30);
	key("ArrowDown");
	expect(commit).toHaveBeenLastCalledWith([{ index: 0, patch: { style: { left: 20, top: 21 } } }], "nudge");
	expect(single.commit).not.toHaveBeenCalled();
});

it("Esc 撤销框选，换源取消组拖动且不接受过期的松手事件", () => {
	const { get, pointer, key, render, picked, preview, commit } = mount([0, 2]);
	pointer("pointerdown", 150, 150);
	pointer("pointermove", 260, 250);
	key("Escape");
	pointer("pointerup", 260, 250);
	expect(get("[data-layer-marquee]")).toBeNull();
	expect(picked()).toBe("0,2");
	pointer("pointerdown", 30, 30);
	pointer("pointermove", 84, 68);
	render(layers.map((layer) => ({ ...layer })));
	pointer("pointerup", 84, 68);
	expect(preview).toHaveBeenLastCalledWith(null);
	expect(commit).not.toHaveBeenCalled();
});
