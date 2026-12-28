import { expect, it } from "vitest";
import { ignoredFrameExports } from "@design-engine/src/routes";

it("keeps the Fast Refresh boundary for frame-only edits without ignoring component exports", () => {
	for (const id of ["/case/a.vetd/frames/home.tsx", "C:\\work\\项目.vetd\\frames\\列表.tsx"]) {
		expect(ignoredFrameExports({ id })).toEqual(["frame"]);
	}
	for (const id of ["/case/a.vetd/components/card.tsx", "/case/a.vetd/frames/_layout.tsx", "/case/a.vetd/frames/home.tsx?raw",
		"/case/a.vetd/frames/nested/a.tsx", "/engine/src/main.tsx", "/x/node_modules/demo.vetd/frames/a.tsx", "/other/frames/a.tsx"]) {
		expect(ignoredFrameExports({ id }), id).toEqual([]);
	}
});
