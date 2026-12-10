import { useEffect, useRef, useState } from "react";

interface FrameClock {
	request(callback: () => void): number;
	cancel(id: number): void;
}

/** Immediate leading sample, then at most one trailing calculation per animation frame. */
export function coalesceFrameInput<T>(apply: (input: T) => void, clock: FrameClock) {
	let scheduled: number | null = null;
	let latest: { input: T } | null = null;
	const flush = (): void => {
		if (scheduled !== null) clock.cancel(scheduled);
		scheduled = null;
		const next = latest;
		latest = null;
		if (next) apply(next.input);
	};
	return {
		push(input: T) {
			if (scheduled !== null) { latest = { input }; return; }
			apply(input);
			scheduled = clock.request(() => { scheduled = null; flush(); });
		},
		flush,
		cancel() { latest = null; flush(); },
	};
}

export function useFrameInput<T>(apply: (input: T) => void) {
	const current = useRef(apply);
	current.current = apply;
	const [queue] = useState(() => coalesceFrameInput<T>((input) => current.current(input), {
		request: (callback) => window.requestAnimationFrame(callback),
		cancel: (id) => window.cancelAnimationFrame(id),
	}));
	useEffect(() => queue.cancel, [queue]);
	return queue;
}
