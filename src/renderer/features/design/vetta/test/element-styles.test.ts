import { afterEach, expect, it, vi } from "vitest";
import { parse } from "@babel/parser";
import { elementRules, parseElementLayers, updateElementRule } from "@design-engine/src/element-styles";
import { measureElementLayers, mountElementStyles, previewElementStyle, registerElementStyles } from "@design-engine/src/element-layers";
import { inspectLayerSource } from "../src/vetd/layer-source";

const source = 'export const frame = {width: 750, height: 2400};\r\nexport default function Screen() { return <Orders id="closed" />; }\r\n';
const key = "1.2.3:ad298e22";
const style = { left: -18, top: 22, color: "#1188aa" };

it("merges only the targeted instance, keeps the component code intact and removes the last rule cleanly", () => {
	const first = updateElementRule(source, key, style)!;
	expect(first.startsWith(source)).toBe(true);
	expect(inspectLayerSource(first)).toMatchObject({ layers: [], structural: false });
	const second = updateElementRule(first, "1.3.3:12345678", { opacity: 0.65 })!;
	const changed = updateElementRule(second, key, { color: "#222", fontSize: 28 })!;
	expect(elementRules(changed)).toEqual([
		{ key, style: { ...style, color: "#222", fontSize: 28 } },
		{ key: "1.3.3:12345678", style: { opacity: 0.65 } },
	]);
	expect(parse(changed, { sourceType: "module", plugins: ["jsx", "typescript"] }).program.body).toHaveLength(2);
	expect(updateElementRule(first, key, style)).toBe(first);
	expect(updateElementRule(first, key, null)).toBe(source);
	expect(updateElementRule(changed, "1.3.3:12345678", null)).toBe(updateElementRule(first, key, { color: "#222", fontSize: 28 }));
});

it("distinguishes a rendered component from a flat image or a blank drawable frame", () => {
	expect(inspectLayerSource(source).rendered).toBe(true);
	const frame = (child: string) => `export default () => <div style={{position:"relative"}}>${child}</div>`;
	expect(inspectLayerSource(frame("<span>Click</span>")).rendered).toBe(true);
	expect(inspectLayerSource(frame('<img src="original.png" />')).rendered).toBe(false);
	expect(inspectLayerSource(frame("")).rendered).toBe(false);
	expect(inspectLayerSource(null).rendered).toBe(false);
});

it("rejects arbitrary CSS, selectors, corrupt data and duplicate identities from the preview", () => {
	for (const bad of ["body", "1:abc\nalert(1)", "0.1:ad298e22", "1:ad298e22,body"]) {
		expect(updateElementRule(source, bad, style)).toBeNull();
	}
	const invalid: Record<string, string | number>[] = [{ color: "url(file)" }, { background: "red!important" }, { left: Infinity }, { position: "fixed" }, { opacity: -1 }, { text: "<b />" }];
	for (const patch of invalid) {
		expect(updateElementRule(source, key, patch)).toBeNull();
	}
	const corrupt = updateElementRule(source, key, style)!.replace("#1188aa", "url(file)");
	expect(elementRules(corrupt)).toBeNull();
	expect(updateElementRule(corrupt, key, { left: 10 })).toBeNull();
	const item = { key, kind: "text", name: "Hello", style: { ...style, width: 120, height: 30 } };
	expect(parseElementLayers([item])).toEqual([item]);
	for (const bad of [[item, item], [{ ...item, kind: "script" }], [{ ...item, style }], [{ ...item, name: {} }], [{ ...item, style: { ...item.style, position: "absolute" } }]]) {
		expect(parseElementLayers(bad)).toBeNull();
	}
});

it("does not trim user code when the footer and the rest of the file have different line endings", () => {
	const mixed = source.trimEnd();
	const edited = updateElementRule(mixed, key, style)!.replace("\r\n// @vetd-", "\n// @vetd-");
	expect(updateElementRule(edited, key, null)).toBe(mixed);
	// Never consume expressions on a source line after a comment.
	expect(updateElementRule(source + "// @vetd-element-styles \n[]", key, style)).toBeNull();
});

it("labels nested controls by visible content and excludes descendants of invisible containers", () => {
	document.body.innerHTML = '<div id="root"><nav><button class="btn"><b>详情</b></button></nav><div style="opacity:0"><b>hidden</b></div></div>';
	for (const node of document.querySelectorAll("#root *")) {
		vi.spyOn(node, "getBoundingClientRect").mockReturnValue(new DOMRect(4, 10, 65, 45));
	}
	const layers = measureElementLayers();
	expect(layers.some(({ name }) => name === "hidden")).toBe(false);
	expect(layers.some(({ name, kind }) => kind === "group" && name === "详情")).toBe(true);
	expect(parseElementLayers(layers)).toEqual(layers);
});

it("does not let an offscreen measuring node or a subpixel spacer disable an entire frame", () => {
	const { one } = orders();
	for (const rect of [new DOMRect(-999999, 0, 1, 1), new DOMRect(0, 0, 0.001, 1)]) {
		vi.spyOn(one, "getBoundingClientRect").mockReturnValue(rect);
		expect(parseElementLayers(measureElementLayers())).toHaveLength(1);
	}
});

it("invalidates a replaced card even if only one row is visible", () => {
	const { one, two } = orders();
	two.parentElement!.remove();
	const original = measureElementLayers()[0].key;
	one.parentElement!.firstChild!.textContent = "订单 30";
	expect(measureElementLayers()[0].key).not.toBe(original);
});

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const off of cleanups.splice(0)) off();
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

function orders() {
	document.body.innerHTML = '<div id="root"><main><section>订单 10<span>保证金</span></section><section>订单 20<span>保证金</span></section></main></div>';
	const [one, two] = document.querySelectorAll("span");
	for (const node of [one, two]) {
		node.style.color = "rgb(1, 2, 3)";
		vi.spyOn(node, "getBoundingClientRect").mockReturnValue(new DOMRect(48, node === one ? 120 : 240, 99, 32));
	}
	const layers = measureElementLayers();
	expect(layers.map((layer) => layer.name)).toEqual(["保证金", "保证金"]);
	expect(layers[0].key).not.toBe(layers[1].key);
	expect(parseElementLayers(layers)).toEqual(layers);
	return { one, two, first: layers[0] };
}

it("previews a single order and scopes saved styles to the active frame, even after navigation", () => {
	const { one, two, first } = orders();
	const original = one.getAttribute("style");
	const rule = { key: first.key, style: { ...style, opacity: 0.7 } };
	const release = registerElementStyles("closed", [rule]);
	cleanups.push(release);
	const unmount = mountElementStyles("other");
	expect(getComputedStyle(one).opacity).not.toBe("0.7");
	unmount();
	const close = mountElementStyles("closed");
	cleanups.push(close);
	expect(getComputedStyle(one).opacity).toBe("0.7");
	// A second drag starts from the original layout plus the saved offset exactly once.
	vi.spyOn(one, "getBoundingClientRect").mockReturnValue(new DOMRect(30, 142, 99, 32));
	expect(measureElementLayers()[0].style).toMatchObject({ left: 48, top: 120 });
	expect(getComputedStyle(two).opacity).not.toBe("0.7");
	previewElementStyle({ key: first.key, style: { opacity: 0.3 } });
	expect(getComputedStyle(one).opacity).toBe("0.3");
	previewElementStyle(null);
	expect(getComputedStyle(one).opacity).toBe("0.7");
	expect(one.getAttribute("style")).toBe(original);
	close();
	expect(getComputedStyle(one).opacity).not.toBe("0.7");
});

it("does not transfer edits to the next order when filtering or replacing a row in place", async () => {
	const { one, two, first } = orders();
	cleanups.push(registerElementStyles("closed", [{ key: first.key, style: { opacity: 0.41 } }]), mountElementStyles("closed"));
	expect(getComputedStyle(one).opacity).toBe("0.41");
	one.parentNode!.firstChild!.textContent = "订单 30";
	await vi.waitFor(() => expect(getComputedStyle(one).opacity).not.toBe("0.41"));
	one.parentElement!.remove();
	await vi.waitFor(() => expect(getComputedStyle(two).opacity).not.toBe("0.41"));
	expect(measureElementLayers()[0].key).not.toBe(first.key);
});
