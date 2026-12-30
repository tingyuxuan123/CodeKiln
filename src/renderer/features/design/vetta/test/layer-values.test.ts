import { expect, it } from "vitest";
import * as values from "../src/canvas/layer-values";
import { pickerColor } from "../src/canvas/layer-gestures";

it("keeps modern RGB channels separate from slash opacity", () => {
	expect(values.colorAlpha("transparent")).toBe(0);
	expect(values.colorAlpha("rgb(10 32 255 / 0.5)")).toBe(0.5);
	expect(pickerColor("rgb(10 32 255 / 0.5)")).toBe("#0a20ff");
	expect(values.withPickerColor("rgb(10 32 255 / 0.5)", "#000011")).toBe("rgba(0,0,17,0.5)");
});

it("accepts signed positions, relative adjustments and bounded arithmetic, never JavaScript", () => {
	for (const [raw, result] of [["-12.25", -12.25], ["+16", 116], ["375 / 2", 187.5], ["12+3*2", 18], ["2*-3", -6], ["/4", 25], [".2+.1", 0.3]] as const) {
		expect(values.fieldNumber(raw, 100)).toBe(result);
	}
	for (const raw of ["", "1/0", "1//2", "2 +", "Math.random()", "3e2", "2 2", "0x40", "3;alert()", "1+".repeat(200) + "1"]) {
		expect(values.fieldNumber(raw, 100)).toBeNaN();
	}
});

it("distinguishes opacity from layer opacity and doesn't lose alpha precision on RGB replacement", () => {
	expect(values.colorAlpha("#007bff80")).toBeCloseTo(128 / 255);
	expect(values.colorAlpha("#f007")).toBeCloseTo(7 / 15);
	expect(values.colorAlpha("rgba(1, 2, 3, .125)")).toBe(0.125);
	expect(values.withPickerColor("#01020300", "#abcdef")).toBe("#abcdef00");
	expect(values.withPickerColor("rgba(1,2,3,0.00390625)", "#001122")).toBe("rgba(0,17,34,0.00390625)");
	expect(values.withPickerColor("#fff", "#112233")).toBe("#112233");
});

it("converts ellipse radii against the short edge only when split into absolute corners", () => {
	expect(values.cornerRadii("50%", 48, 22)).toEqual([11, 11, 11, 11]);
	expect(values.cornerRadii(2.5, 100, 32)).toEqual([2.5, 2.5, 2.5, 2.5]);
	expect(values.cornerRadii("1px 2px 3px 4px", 40, 24)).toEqual([1, 2, 3, 4]);
	expect(values.cornerRadii("var(--radius)", 40, 24)).toBeNull();
});
