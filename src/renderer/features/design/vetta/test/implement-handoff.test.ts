import { describe, expect, it } from "vitest";
import { buildImplementToCodebasePrompt } from "../src/canvas/implement-handoff";

const frames = [
	{ id: "index", title: "Home", file: "frames/index.tsx" },
	{ id: "settings", title: "Settings", file: "frames/settings.tsx" },
];

describe("buildImplementToCodebasePrompt", () => {
	it("returns null when the design has no frames", () => {
		expect(
			buildImplementToCodebasePrompt({
				dirPath: "designs/app.vetd",
				frames: [],
				selectedIds: [],
				locale: "zh-CN",
			}),
		).toBeNull();
	});

	it("targets only selected frames when a selection is active (zh)", () => {
		const prompt = buildImplementToCodebasePrompt({
			dirPath: "designs/app.vetd",
			frames,
			selectedIds: ["settings"],
			locale: "zh-CN",
		});
		expect(prompt).not.toBeNull();
		expect(prompt).toContain("designs/app.vetd/theme.css");
		expect(prompt).toContain("designs/app.vetd/DESIGN.md");
		expect(prompt).toContain("designs/app.vetd/frames/settings.tsx");
		expect(prompt).not.toContain("designs/app.vetd/frames/index.tsx");
		expect(prompt).toContain("vetta-ui-craft");
		expect(prompt).toContain("export const frame");
	});

	it("falls back to all frames when nothing is selected (en)", () => {
		const prompt = buildImplementToCodebasePrompt({
			dirPath: "designs/app.vetd",
			frames,
			selectedIds: [],
			locale: "en-US",
		});
		expect(prompt).not.toBeNull();
		expect(prompt).toContain("designs/app.vetd/frames/index.tsx");
		expect(prompt).toContain("designs/app.vetd/frames/settings.tsx");
		expect(prompt).toContain("vetta-ui-craft");
		expect(prompt).toContain("export const frame");
	});
});
