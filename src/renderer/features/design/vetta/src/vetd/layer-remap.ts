/** order[目标下标] 是来源下标；新增、复制或撤销删除恢复的节点没有来源。 */
export type LayerRemap = { order: readonly (number | null)[]; select: readonly number[] };
export type LayerTransition = { forward: LayerRemap; backward: LayerRemap };

function selection(indices: readonly number[], count: number): number[] {
	return [...new Set(indices.filter((i) => Number.isInteger(i) && i >= 0 && i < count))];
}

export function layerTransition(
	order: readonly (number | null)[],
	beforeCount: number,
	beforeSelection: readonly number[],
	afterSelection: readonly number[],
): LayerTransition {
	// 防止错误的节点计数触发巨量分配。实际导入的图层数量远低于这个上限。
	if (!Number.isInteger(beforeCount) || beforeCount < 0 || Math.max(beforeCount, order.length) > 1_000_000) {
		throw new RangeError("Invalid layer count");
	}
	const inverse = Array<number | null>(beforeCount).fill(null);
	for (const [target, source] of order.entries()) {
		if (source === null) continue;
		if (!Number.isInteger(source) || source < 0 || source >= beforeCount || inverse[source] !== null) {
			throw new RangeError("Invalid or duplicate layer index");
		}
		inverse[source] = target;
	}
	return {
		forward: { order: [...order], select: selection(afterSelection, order.length) },
		backward: { order: inverse, select: selection(beforeSelection, beforeCount) },
	};
}

/** 锁是临时状态，不入历史。只跟随本次回放仍有唯一对应关系的图层。 */
export function remapLocks(locked: ReadonlySet<number>, mapping: LayerRemap): Set<number> {
	const targets = new Map<number, number | null>();
	for (const [target, source] of mapping.order.entries()) {
		if (source === null || !Number.isSafeInteger(source) || source < 0 || !locked.has(source)) continue;
		targets.set(source, targets.has(source) ? null : target);
	}
	const next = new Set<number>();
	for (const target of targets.values()) if (target !== null) next.add(target);
	return next;
}
