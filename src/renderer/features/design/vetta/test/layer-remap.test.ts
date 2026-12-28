import { expect, it } from "vitest";
import { layerTransition, remapLocks } from "../src/vetd/layer-remap";

it("同层数重排也按身份移动锁，撤销和重做使用回放时的锁", () => {
	const { forward, backward } = layerTransition([2, 0, 1], 3, [0, 2], [1, 0]);
	expect(forward).toEqual({ order: [2, 0, 1], select: [1, 0] });
	expect(backward).toEqual({ order: [1, 2, 0], select: [0, 2] });
	const locks = remapLocks(new Set([1]), forward);
	expect(locks).toEqual(new Set([2]));
	locks.clear();
	locks.add(0);
	expect(remapLocks(locks, backward)).toEqual(new Set([2]));
	expect(locks).toEqual(new Set([0]));
});

it("新增和副本不继承锁，删除后再撤销只恢复选区，不恢复已不存在的锁", () => {
	const { forward, backward } = layerTransition([null, 3, 1, null], 4, [2, 0], [0, 3]);
	expect(backward).toEqual({ order: [null, 2, null, 1], select: [2, 0] });
	const next = remapLocks(new Set([0, 1, 3]), forward);
	expect(next).toEqual(new Set([1, 2]));
	next.add(3);
	expect(remapLocks(next, backward)).toEqual(new Set([1, 3]));
	expect(layerTransition([], 2, [0, 1], []).backward.order).toEqual([null, null]);
	expect(layerTransition([null], 0, [], [0]).backward.order).toEqual([]);
});

it("保存独立数组，过滤越界、非整数及重复选区，保留有效顺序", () => {
	const order = [1, 0, null];
	const selection = [2, -1, 0, 0, 1.5, Number.NaN, 1];
	const transition = layerTransition(order, 2, selection, selection);
	order.reverse();
	selection.length = 0;
	expect(transition.forward).toEqual({ order: [1, 0, null], select: [2, 0, 1] });
	expect(transition.backward.select).toEqual([0, 1]);
});

it("不接受越界和重复身份；外部构造的脏映射不能把锁分给多个目标", () => {
	for (const order of [[0, 0], [-1], [1.5], [Number.NaN], [3]]) {
		expect(() => layerTransition(order, 3, [], [])).toThrow(RangeError);
	}
	for (const count of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER]) {
		expect(() => layerTransition([], count, [], [])).toThrow(RangeError);
	}
	const dirty = { order: [1, 1, -1, 0.5, null, 2], select: [] };
	expect(remapLocks(new Set([1, 2, -1, 0.5]), dirty)).toEqual(new Set([5]));
});
