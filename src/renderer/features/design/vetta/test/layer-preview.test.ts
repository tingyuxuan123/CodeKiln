import { afterEach, expect, it } from "vitest";
import * as preview from "@design-engine/src/layer-preview";

afterEach(() => { document.body.replaceChildren(); });

function fixture() {
	document.body.innerHTML = `<div id="root"><div><div style="left: 1px; position: absolute" data-vetd-source="frames/a.tsx:7">Hi</div><div data-vetd-source="frames/a.tsx:8"><span>Rich</span></div></div></div>`;
	const element = document.querySelector<HTMLElement>("[data-vetd-source]")!;
	return { element, show: preview.createLayerPreview(() => "a") };
}

it("previews the exact layer, replaces the draft and restores its original inline style", () => {
	const { show, element } = fixture();
	show({ index: 0, line: 7, style: { left: -3, opacity: 0.5 }, text: "<b>你好</b>" });
	expect(element.style.left).toBe("-3px");
	expect(element.style.opacity).toBe("0.5");
	expect(element.children.length).toBe(0);
	expect(element.textContent).toBe("<b>你好</b>");
	show({ index: 0, line: 7, style: { fontSize: 16 } });
	expect(element.style.left).toBe("1px");
	expect(element.style.fontSize).toBe("16px");
	expect(element.textContent).toBe("Hi");
	show(null);
	expect(element.style.fontSize).toBe("");
	expect(element.style.position).toBe("absolute");
});

it("ignores another frame/line, unsupported fields and attempts to flatten rich text", () => {
	const { show, element } = fixture();
	show({ index: 0, line: 8, text: "wrong" });
	show({ index: 1, line: 8, text: "flatten" });
	show({ index: 0, line: 7, style: { position: "fixed", background: "url(example)" } });
	expect(element.style.position).toBe("absolute");
	expect(element.style.background).toBe("");
	expect(document.querySelector("span")?.textContent).toBe("Rich");
	element.dataset.vetdSource = "frames/b.tsx:7";
	show({ index: 0, line: 7, text: "wrong" });
	expect(element.textContent).toBe("Hi");
});
