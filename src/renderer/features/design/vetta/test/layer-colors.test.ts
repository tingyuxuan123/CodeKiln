import { expect, it } from "vitest";
import { pickerColor } from "../src/canvas/layer-gestures";
import { colorAlpha, withPickerColor } from "../src/canvas/layer-values";

it("reads the same RGB and alpha from tiny decimal and exponent alpha literals", () => {
	for (const literal of ["0.0000001", "1e-7", "0.1E-6"]) {
		const css = `rgba(16, 32, 48, ${literal})`;
		expect(pickerColor(css)).toBe("#102030");
		expect(colorAlpha(css)).toBe(1e-7);
		expect(withPickerColor(css, "#010203")).toBe("rgba(1,2,3,1e-7)");
	}
});

it("does not extract an editable color from malformed or out-of-range RGBA", () => {
	for (const alpha of ["3.0", "1e2", "1e", "-20", "0..5"]) {
		const css = `rgba(1,2,3,${alpha})`;
		expect(pickerColor(css)).toBeNull();
		expect(colorAlpha(css)).toBe(1);
	}
});
