import { expect, it } from "vitest";
import { commandForKey, dropTarget, drawBox, reorderIndices } from "../src/canvas/layer-commands";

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
