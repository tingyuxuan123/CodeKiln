import { describe, expect, it } from "vitest";
import { layerOrder, parseLayers, reorderLayers } from "../src/vetd/layer-source";

const node = (index: number, extra = "") =>
	`<div style={{position:'absolute',left:0,top:0,width:80,height:24${extra}}}>{"${index}"}</div>`;
const frame = (nodes: string[]) =>
	`export const frame = { width: 80, height: 24 };\r\nexport default () => <div style={{position:'relative'}}>${nodes.join("{/* keep */}\r\n\t")}</div>`;
const mixed = frame([node(0, ",zIndex:10"), node(1, ",zIndex:-2"), node(2, ",zIndex:'auto'"),
	node(3, ",zIndex:'10'"), node(4, ",zIndex:1"), node(5)]);

describe("多选层序", () => {
	const source = frame(Array.from({ length: 8 }, (_, i) => node(i)));
	const selection = Object.freeze([7, 1, 4, 2, 5]);

	it.each([
		["raise", [0, 3, 1, 2, 6, 4, 5, 7]],
		["lower", [1, 2, 0, 4, 5, 3, 7, 6]],
		["front", [0, 3, 6, 1, 2, 4, 5, 7]],
		["back", [1, 2, 4, 5, 7, 0, 3, 6]],
	] as const)("%s 保持选内和选外顺序，连续块移动时只跨一个邻层", (mode, order) => {
		expect(reorderLayers(source, selection, mode)).toEqual({ source: frame(order.map((i) => node(i))), order });
	});

	it.each([
		["raise", [1, 4, 2, 5, 3, 0]],
		["lower", [2, 5, 1, 0, 4, 3]],
		["front", [1, 4, 3, 2, 5, 0]],
		["back", [2, 5, 0, 1, 4, 3]],
	] as const)("%s 按视觉次序而非 DOM 分块，返回新槽位到旧 DOM 的映射", (mode, expected) => {
		// 原视觉次序为 1、2、5、4、0、3；2 和 5 在 DOM 不相邻。
		const { source, order } = reorderLayers(mixed, [0, 5, 2], mode)!;
		expect(order).toEqual(expected);
		const layers = parseLayers(source);
		expect(layers.map((layer) => Number(layer.text))).toEqual(expected);
		expect(layerOrder(layers)).toEqual(layers);
		expect(layers.map((layer) => layer.style.zIndex)).toEqual([0, 1, 2, 3, 4, 5]);
	});

	it("视觉上已到边界或全选时不改原文，尤其不能把原视觉顺序当成 DOM 映射", () => {
		const same = { source: mixed, order: [0, 1, 2, 3, 4, 5] };
		for (const mode of ["front", "raise", "back", "lower"] as const) {
			const edge = mode === "front" || mode === "raise" ? [3, 0] : [2, 1];
			expect(reorderLayers(mixed, edge, mode)).toEqual(same);
			expect(reorderLayers(mixed, same.order, mode)).toEqual(same);
		}
	});

	it("一端已到边界仍移动其余块；单选也能通过同一接口移动", () => {
		expect(reorderLayers(source, [0, 1, 4], "lower")?.order).toEqual([0, 1, 2, 4, 3, 5, 6, 7]);
		expect(reorderLayers(source, [3], "raise")?.order).toEqual([0, 1, 2, 4, 3, 5, 6, 7]);
	});

	it("拒绝空、重复、稀疏、越界、模式错误或不完整的静态根", () => {
		for (const indices of [[], [1, 1], [0, -1], [0, 8], [0.5], [NaN], new Array<number>(1)]) {
			expect(reorderLayers(source, indices, "raise")).toBeNull();
		}
		// @ts-expect-error 运行时也不能把未知模式当作下移。
		expect(reorderLayers(source, [0, 2], "up")).toBeNull();
		for (const invalid of ["broken", frame([node(0), "<header />"]), frame([node(0), "{items}"])]) {
			expect(reorderLayers(invalid, [0], "front")).toBeNull();
		}
	});
});
