import { expect, it, vi } from "vitest";
import { consumeOffscreenMark } from "@design-engine/src/offscreen-mark";

it("only a marked preview disables live routing, without leaking the marker into page URLs", () => {
	const replaceState = vi.fn();
	const page = {
		location: { href: "http://127.0.0.1:5173/home?vetd-offscreen=1&theme=dark#intro" },
		history: { state: { key: "live" }, replaceState },
		name: "",
	};
	expect(consumeOffscreenMark(page)).toBe(true);
	expect(replaceState).toHaveBeenCalledWith(page.history.state, "", "/home?theme=dark#intro");
	page.location.href = "http://127.0.0.1:5173/home?theme=dark#intro";
	expect(consumeOffscreenMark(page)).toBe(true);
	expect(consumeOffscreenMark({ ...page, name: "" })).toBe(false);
});
