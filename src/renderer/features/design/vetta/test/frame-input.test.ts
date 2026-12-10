import { expect, it, vi } from "vitest";
import { coalesceFrameInput } from "../src/canvas/frame-input";

function harness() {
	const apply = vi.fn<(input: number) => void>();
	let frame = 0;
	const scheduled = new Map<number, () => void>();
	const input = coalesceFrameInput(apply, {
		request: (callback) => { scheduled.set(++frame, callback); return frame; },
		cancel: (id) => { scheduled.delete(id); },
	});
	return { apply, input, tick: () => {
		const callbacks = [...scheduled.values()];
		scheduled.clear();
		for (const callback of callbacks) callback();
	} };
}

it("keeps the first pointer sample immediate and collapses subsequent samples to the newest", () => {
	const { input, apply, tick } = harness();
	input.push(1);
	input.push(2);
	input.push(3);
	expect(apply.mock.calls).toEqual([[1]]);
	tick();
	expect(apply.mock.calls).toEqual([[1], [3]]);
});

it("flushes the trailing coordinate before committing on pointerup, but drops it on cancel", () => {
	const { input, apply, tick } = harness();
	input.push(1);
	input.push(2);
	input.flush();
	tick();
	input.push(3);
	input.push(4);
	input.cancel();
	tick();
	expect(apply.mock.calls).toEqual([[1], [2], [3]]);
});
