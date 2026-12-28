import { expect, it } from "vitest";
import { LayerLocks } from "../src/canvas/layer-locks";
import { layerTransition } from "../src/vetd/layer-remap";

it("锁按会话和画框隔离，读写集合都不暴露内部状态", () => {
	const locks = new LayerLocks();
	const selected = new Set([0, 2]);
	locks.save("home", "tsx", selected);
	selected.clear();
	const restored = locks.read("home", "tsx");
	expect(restored).toEqual(new Set([0, 2]));
	if (restored instanceof Set) restored.clear();
	expect(locks.read("home", "tsx")).toEqual(new Set([0, 2]));
	expect(locks.read("other", "tsx").size).toBe(0);
	expect(new LayerLocks().read("home", "tsx").size).toBe(0);
	locks.save("home", "tsx", new Set());
	expect(locks.read("home", "tsx").size).toBe(0);
});

it.each(["read", "replay"])("%s 发现外部改写时清除该帧，换回旧源码也不复活", (action) => {
	const locks = new LayerLocks();
	locks.save("home", "original", new Set([0]));
	locks.save("other", "original", new Set([1]));
	if (action === "read") expect(locks.read("home", "original\n").size).toBe(0);
	else locks.replay("home", "original\n", "original");
	expect(locks.read("home", "original").size).toBe(0);
	expect(locks.read("other", "original")).toEqual(new Set([1]));
});

it("跨帧回放沿用当前锁：属性不改下标，结构按身份映射，已删除的锁不恢复", () => {
	const locks = new LayerLocks();
	const { forward, backward } = layerTransition([2, null, 0], 3, [], []);
	locks.save("home", "v1", new Set([1, 2]));
	locks.replay("home", "v1", "v2");
	locks.replay("home", "v2", "v3", forward);
	expect(locks.read("home", "v3")).toEqual(new Set([0]));
	locks.replay("home", "v3", "v2", backward);
	expect(locks.read("home", "v2")).toEqual(new Set([2]));
});

it("drop 只淘汰失败帧，prune 移除已删除的帧，沿用原 id 不继承锁", () => {
	const locks = new LayerLocks();
	for (const id of ["home", "failed", "removed"]) locks.save(id, "tsx", new Set([1]));
	locks.drop("failed");
	locks.prune(["home", "failed"]);
	expect(locks.read("home", "tsx")).toEqual(new Set([1]));
	expect(locks.read("failed", "tsx").size).toBe(0);
	expect(locks.read("removed", "tsx").size).toBe(0);
});
