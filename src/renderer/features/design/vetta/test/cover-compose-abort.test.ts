// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { composeCover, planCover } from "../src/canvas/cover-compose";

afterEach(() => vi.unstubAllGlobals());

describe("gallery cover cancellation", () => {
	it("sends only tile keys and coordinates to the worker; abort cancels the job", async () => {
		const postMessage = vi.fn();
		vi.stubGlobal("OffscreenCanvas", class {});
		vi.stubGlobal("Worker", class {
			postMessage = postMessage;
		});
		const createElement = vi.spyOn(document, "createElement");
		const controller = new AbortController();
		const pending = composeCover(
			"/work/design.vetd",
			[{
				id: "frame", file: "frames/frame.tsx", title: "Frame",
				x: 0, y: 0, width: 100, height: 100,
				meta: { width: 100, height: 100, title: "Frame" },
			}],
			controller.signal,
		);
		expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "compose", frames: [
			{ key: "/work/design.vetd::frame", x: 0, y: 0, width: 100, height: 100 },
		] }));
		controller.abort();
		expect(await pending).toBeNull();
		expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: "cancel" }));
		expect(createElement).not.toHaveBeenCalledWith("canvas");
		createElement.mockRestore();
	});

	it("serialises planCover without free module-scope references", () => {
		const serialised = new Function(`return (${planCover.toString()})`)() as typeof planCover;
		expect(serialised([{ x: 0, y: 0, width: 100, height: 100 }])).toMatchObject({ width: 100, height: 100 });
	});
});
