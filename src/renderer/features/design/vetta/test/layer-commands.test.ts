import { expect, it } from "vitest";
import { commandForKey, dropTarget, drawBox, reorderIndices, styleForPaste } from "../src/canvas/layer-commands";

it("interprets shortcuts only when modifiers match, including macOS option characters", () => {
	const key = (key: string, init: KeyboardEventInit = {}) => commandForKey(new KeyboardEvent("keydown", { key, ...init }));
	expect(key("r")).toBe("rect");
	expect(key("R", { metaKey: true })).toBeNull();
	expect(key("D", { ctrlKey: true })).toBe("duplicate");
	expect(key("]")).toBe("raise");
	expect(key("[", { metaKey: true })).toBe("back");
	expect(key("L", { shiftKey: true, metaKey: true })).toBe("lock");
	expect(key("Backspace", { isComposing: true })).toBeNull();
	expect(key("v", { ctrlKey: true })).toBe("paste");
	expect(key("v")).toBe("select");
	expect(key("h")).toBe("hand");
	expect(key("h", { metaKey: true })).toBeNull();
	expect(key("h", { isComposing: true })).toBeNull();
	expect(key("ç", { metaKey: true, altKey: true, code: "KeyC" })).toBe("copyStyle");
	expect(key("v", { ctrlKey: true, altKey: true })).toBe("pasteStyle");
	expect(key("v", { altKey: true })).toBeNull();
});

it("limits selection and viewport keys to platform modifiers and leaves composition alone", () => {
	for (const [key, command] of [["a", "selectAll"], ["0", "actual"], ["1", "fitFrame"], ["2", "fitSelection"], ["=", "zoomIn"], ["+", "zoomIn"], ["-", "zoomOut"]]) {
		for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
			expect(commandForKey(new KeyboardEvent("keydown", { key, ...mod }))).toBe(command);
			expect(commandForKey(new KeyboardEvent("keydown", { key, ...mod, altKey: true }))).toBeNull();
			expect(commandForKey(new KeyboardEvent("keydown", { key, ...mod, isComposing: true }))).toBeNull();
		}
		expect(commandForKey(new KeyboardEvent("keydown", { key }))).toBeNull();
	}
	expect(commandForKey(new KeyboardEvent("keydown", { key: "+", shiftKey: true, metaKey: true }))).toBe("zoomIn");
	expect(commandForKey(new KeyboardEvent("keydown", { key: "A", shiftKey: true, metaKey: true }))).toBeNull();
});

it("copies only approved appearance fields applicable to the destination, not layout, visibility or source expressions", () => {
	const source = { position: "absolute", left: 9, width: 20, visibility: "hidden", opacity: 0.8, fontSize: 16, color: "#000", background: "#fff", borderRadius: 3,
		filter: "url(bad)", transform: "rotate(30deg)", objectFit: "cover", transformOrigin: "left", zIndex: 8, border: "2px solid #aaa" };
	expect(styleForPaste(source, "shape")).toEqual({ opacity: 0.8, background: "#fff", borderRadius: 3, border: "2px solid #aaa", outline: "none" });
	expect(styleForPaste(source, "text")).toMatchObject({ fontSize: 16, color: "#000" });
	expect(styleForPaste(source, "image")).not.toHaveProperty("background");
	expect(styleForPaste(source, "group")).toEqual({ opacity: 0.8 });
});

it("maps a reversed list insertion before or after a row, retaining original DOM identities", () => {
	const order = [1, 3, 0, 2];
	expect(dropTarget(order, 1, 0, true)).toBe(0);
	expect(dropTarget(order, 1, 0, false)).toBe(3);
	expect(dropTarget(order, 2, 0, true)).toBe(2);
	expect(dropTarget(order, 2, 0, false)).toBe(0);
	expect(reorderIndices(order, 1, 0)).toEqual([3, 0, 1, 2]);
	expect(reorderIndices(order, 2, 3)).toEqual([1, 2, 3, 0]);
	expect(order).toEqual([1, 3, 0, 2]);
});

it("normalizes reverse drawings, clicks and one-pixel lines in frame coordinates", () => {
	expect(drawBox("rect", 95, 100, 10, 25)).toEqual({ left: 10, top: 25, width: 85, height: 75 });
	expect(drawBox("ellipse", 10, 20, 10, 20)).toMatchObject({ left: 10, top: 20, width: 100, height: 100 });
	expect(drawBox("line", 7, 8, 75, 9)).toMatchObject({ width: 68, height: 1 });
	expect(drawBox("line", 7, 8, 5, 100)).toMatchObject({ width: 1, height: 92 });
});
