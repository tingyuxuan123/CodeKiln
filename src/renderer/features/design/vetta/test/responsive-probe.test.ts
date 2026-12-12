import { afterEach, expect, it, vi } from "vitest";
import { parseCheckProbe, type RequiredElement } from "../src/responsive-check/model";
import { responsiveProbeScript } from "../src/responsive-check/probe";

const size = { width: 568, height: 320 };
const marker: RequiredElement = { tag: "button", domPath: "main > button", text: "开始问心", source: "frames/index.tsx:4" };

afterEach(() => {
	document.body.replaceChildren();
	document.documentElement.inert = false;
	vi.restoreAllMocks();
});

function fixture(top = 48) {
	Object.defineProperty(window, "innerWidth", { configurable: true, value: size.width });
	Object.defineProperty(window, "innerHeight", { configurable: true, value: size.height });
	document.body.innerHTML = '<main><button data-vetd-source="frames/index.tsx:4">开始问心</button></main><aside></aside>';
	const button = document.querySelector("button")!;
	vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(20, top, 112, 40));
	const overlay = document.querySelector("aside")!;
	const hit = vi.spyOn(document, "elementFromPoint").mockImplementation(() => document.documentElement.inert ? null : button);
	document.documentElement.inert = true;
	return { button, hit, overlay };
}

function measure(mark: RequiredElement = marker) {
	const value: unknown = new Function(`return (${responsiveProbeScript([mark])})`)();
	return parseCheckProbe(value, size, 1);
}

it("checks a marked control against the actual hit target without leaving the capture page interactive", () => {
	const { hit, overlay } = fixture();
	expect(measure()?.required).toEqual(["hittable"]);
	expect(document.documentElement.inert).toBe(true);
	hit.mockReturnValue(overlay);
	const blocked = measure();
	expect(blocked?.required).toEqual(["blocked"]);
	expect(blocked?.blockedControls).toContain("开始问心");
	expect(document.documentElement.inert).toBe(true);
});

it("does not pass controls below the fold or pick a different element when the marker is missing", () => {
	const { button } = fixture(301);
	expect(measure()?.required).toEqual(["clipped"]);
	button.textContent = "不同的操作";
	expect(measure()?.required).toEqual(["missing"]);
});

it("does not substitute another control with identical text from a different source", () => {
	const { button } = fixture();
	button.setAttribute("data-vetd-source", "frames/index.tsx:64");
	document.querySelector("aside")!.append(button);
	expect(measure()?.required).toEqual(["missing"]);
	button.setAttribute("data-vetd-source", marker.source!);
	expect(measure()?.required).toEqual(["hittable"]);
	button.after(button.cloneNode(true));
	expect(measure()?.required).toEqual(["ambiguous"]);
});

it("checks the marked child itself, even when its enclosing button remains hittable", () => {
	const { button, hit } = fixture();
	button.innerHTML = '<span style="display:none">购买</span><i>+</i>';
	const label = button.querySelector("span")!;
	const child = { ...marker, tag: "span", domPath: "main > button > span", text: "购买" };
	expect(measure(child)?.required).toEqual(["clipped"]);
	label.style.display = "inline";
	vi.spyOn(label, "getBoundingClientRect").mockReturnValue(new DOMRect(32, 55, 34, 20));
	expect(measure(child)?.required).toEqual(["hittable"]);
	hit.mockReturnValue(button.querySelector("i")!);
	expect(measure(child)?.required).toEqual(["blocked"]);
	expect(document.documentElement.inert).toBe(true);
});
