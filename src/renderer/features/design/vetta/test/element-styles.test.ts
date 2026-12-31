import { afterEach, expect, it, vi } from "vitest";
import { parse } from "@babel/parser";
import { ELEMENT_LIMIT, composeTranslate, elementRules, parseElementHits, parseElementLayers, updateElementRule, updateElementRules, validElementRule } from "@design-engine/src/element-styles";
import { measureElementLayers, mountElementStyles, previewElementStyle, registerElementStyles } from "@design-engine/src/element-layers";
import { inspectLayerSource } from "../src/vetd/layer-source";

const source = 'export const frame = {width: 750, height: 2400};\r\nexport default function Screen() { return <Orders id="closed" />; }\r\n';
const key = "1.2.3:ad298e22";
const style = { left: -18, top: 22, color: "#1188aa" };

it("流式样式接受字体、填充与尺寸模式，测量几何仍必须是像素数值", () => {
	const patch = { width: "auto", height: 48, paddingTop: 0, paddingRight: 4.5, paddingBottom: 4, paddingLeft: 8, lineHeight: "20px", textAlign: "center", fontStyle: "italic", textDecoration: "underline", visibility: "hidden", border: "1px solid #eee", boxShadow: "0 2px 4px #0003", background: "rgb(12 34 56 / 50%)" };
	expect(elementRules(updateElementRule(source, key, patch) ?? "")).toEqual([{ key, style: patch }]);
	expect(validElementRule({ key, style: { width: 1, height: "auto", lineHeight: "normal" } })).toBe(true);
	expect(validElementRule({ key, style: { width: "100%", fontFamily: "Arial", background: "linear-gradient(#000,#fff)" } })).toBe(true);
	for (const invalid of [{ width: 0 }, { height: -1 }, { width: "50%" }, { paddingTop: -1 }, { paddingLeft: "5px" }, { paddingBottom: Infinity }, { paddingRight: 100001 }, { lineHeight: 20 }, { lineHeight: "1.5" }, { fontFamily: "Arial;" }, { visibility: "collapse" }, { background: "linear-gradient(#000,url(x))" }, { boxShadow: "url(foo)" }, { border: "1px solid var(--ink)" }]) {
		expect(validElementRule({ key, style: invalid }), JSON.stringify(invalid)).toBe(false);
	}
});

it("只读测量透传安全层级和来源，旧来源、旧帧或污染字段不能冒充单实例源码", () => {
	const old = { key, kind: "text", name: "Label", text: "Label", style: { ...style, width: 60, height: 40, fontFamily: '"PingFang SC", sans-serif' } };
	const meta = { parentKey: null, simple: false, source: "frames/home.tsx:19:0", revision: "a1df093c", instances: 2, tag: "input", placeholder: true, translate: "calc(-50% + 8px) 0px", inline: false, clip: { left: 0, top: 22, width: 42, height: 40 } };
	expect(parseElementLayers([{ ...old, ...meta }])).toEqual([{ ...old, ...meta }]);
	expect(parseElementLayers([{ ...old, source: "components/ui/Icon.tsx:1:2" }])).toEqual([{ ...old, source: "components/ui/Icon.tsx:1:2" }]);
	for (const source of [undefined, "frames/Home.tsx:3", "frames/foo.tsx:0:1", "frames/x.tsx:1:-2", "/frames/a.tsx:1:2", "frames/../a.tsx:1:1", "components/../a.tsx:1:2", "other/file.tsx:1:2", "frames/a.tsx:1:2#bad"]) {
		expect(parseElementLayers([{ ...old, source, instances: 1, revision: "a1df093c", extra: "do not copy" }])).toEqual([old]);
	}
	expect(parseElementLayers([{ ...old, source: meta.source, revision: "BAD", instances: -1 }])).toEqual([{ ...old, source: meta.source }]);
	for (const extra of [{ parentKey: "body" }, { parentKey: key }, { simple: 1 }, { inline: "yes" }, { placeholder: {} }, { tag: "SVG" }, { tag: "input onclick" }, { translate: "var(--bad)" }, { clip: { ...meta.clip, width: 0 } }, { clip: { ...meta.clip, top: Infinity } }, { style: { ...old.style, width: "auto" } }]) {
		expect(parseElementLayers([{ ...old, ...extra }])).toBeNull();
	}
});

it("命中栈只接受有界唯一的真实图层 key，并保留视觉顺序", () => {
	expect(parseElementHits).toBeTypeOf("function");
	expect(parseElementHits([key, "1:00000000"])).toEqual([key, "1:00000000"]);
	expect(parseElementHits([])).toEqual([]);
	for (const bad of [null, {}, [key, key], ["body"], [key, 1], Array(1), Array.from({ length: 1501 }, (_, i) => `${i + 1}:01234567`)]) expect(parseElementHits(bad)).toBeNull();
});

it("合成位移支持百分比居中和重复拖拽，绝不把任意 CSS 拼回源码", () => {
	expect(composeTranslate).toBeTypeOf("function");
	expect(composeTranslate("none", 12, -8)).toBe("12px -8px");
	expect(composeTranslate("-50%", 12, 0)).toBe("calc(-50% + 12px) 0px");
	expect(composeTranslate("-50% 10%", 0, -3)).toBe("-50% calc(10% - 3px)");
	expect(composeTranslate("calc(-50% + 12px) calc(10% - 3px)", -20, 3)).toBe("calc(-50% - 8px) 10%");
	expect(composeTranslate("-0.5px 12px", 1, -2)).toBe("0.5px 10px");
	for (const base of ["", "none;opacity:0", "0px 0px 1px", "-50% var(--y)", "calc(-50% + var(--x))", "999999px", "NaNpx", "url(foo)", "5em", "0px\n"]) expect(composeTranslate(base, 1, 1), base).toBeNull();
	expect(composeTranslate("none", 1, NaN)).toBeNull();
	expect(composeTranslate("1px", 100000, 0)).toBeNull();
});

it("三分量 translate 仅折叠字面零 Z，不放行百分比、表达式或额外分量", () => {
	expect(composeTranslate("-50% 8px 0px", 12, -6)).toBe("calc(-50% + 12px) 2px");
	expect(composeTranslate("calc(-50% + 12px) 8% 0", -5, -2)).toBe("calc(-50% + 7px) calc(8% - 2px)");
	for (const z of ["0%", "0em", "1px", "-1px", "var(--z)", "calc(0px)", "calc(0% + 0px)", "0px 0px", "0px;display:none"]) {
		expect(composeTranslate(`-50% 8px ${z}`, 3, 4), z).toBeNull();
	}
	expect(composeTranslate("var(--x) 8px 0px", 3, 4)).toBeNull();
	expect(composeTranslate("-50% calc(0px + var(--y)) 0px", 3, 4)).toBeNull();
});

it("stores literal text separately from styles and keeps the frame executable unchanged", () => {
	const text = "确认\n</script><b>🪴</b>\u2028alert(1)\u2029// @vetd-element-styles $&";
	const label = updateElementRule(source, key, {}, text)!;
	expect(elementRules(label)).toEqual([{ key, style: {}, text }]);
	expect(label).not.toContain("</script>");
	expect(parse(label, { sourceType: "module", plugins: ["jsx", "typescript"] }).program.body).toHaveLength(2);
	const painted = updateElementRule(label, key, style)!;
	expect(elementRules(painted)).toEqual([{ key, style, text }]);
	expect(elementRules(updateElementRule(painted, key, {}, "继续")!)).toEqual([{ key, style, text: "继续" }]);
	expect(updateElementRule(painted, key, null)).toBe(source);
	expect(updateElementRule(source, key, {}, "x".repeat(8193))).toBeNull();
	const item = { key, kind: "text", name: "short", text, style: { ...style, width: 80, height: 30 } };
	expect(parseElementLayers([item])).toEqual([item]);
	expect(parseElementLayers([{ ...item, kind: "group" }])).toBeNull();
	expect(parseElementLayers([{ ...item, text: { html: "x" } }])).toBeNull();
});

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

it("批量排版按完整规则替换，迁移同路径旧样式键，保留其它图层和原稿换行", () => {
	expect(updateElementRules).toBeTypeOf("function");
	const keep = { key: "1.4:00000001", style: { opacity: 0.4 }, text: "保留" };
	const old = { key: "1.5:00000002", style: { color: "#eee" } };
	const before = source + `\r\n// @vetd-element-styles ${JSON.stringify([{ key, style, text: "旧字" }, keep, old])}\r\n`;
	const changed = { key, style: { top: 10 } };
	const migrated = { key: "1.5:00000003", style: { ...old.style, left: 10 }, text: "新\u2028</script>" };
	const after = updateElementRules(before, [migrated, changed], [old.key])!;
	expect(after.startsWith(source + "\r\n// @vetd-element-styles ")).toBe(true);
	expect(after).not.toContain("</script>");
	expect(elementRules(after)).toEqual([changed, keep, migrated]);
	expect(updateElementRules(after, [changed, migrated])).toBe(after);
	const spaced = after.replace("[{", "[  {");
	expect(updateElementRules(spaced, [])).toBe(spaced);
	expect(updateElementRules(source, [])).toBe(source);
});

it("坏尾注、坏项、重复键或非同路径纯样式迁移均拒绝整批写入", () => {
	const before = updateElementRule(source, key, style)!;
	const changed = { key: "1.2.3:01234567", style };
	const other = { key: "1:01234567", style };
	expect(updateElementRules(before.replace("#1188aa", "url(bad)"), [changed])).toBeNull();
	expect(updateElementRules(before, [changed, { ...other, style: { top: NaN } }])).toBeNull();
	expect(updateElementRules(before, [changed, changed])).toBeNull();
	expect(updateElementRules(before, Array(1))).toBeNull();
	for (const remove of [["body"], [key, key], [changed.key], ["1.2.3:00000000"]]) {
		expect(updateElementRules(before, [changed], remove)).toBeNull();
	}
	expect(updateElementRules(before, [{ key, style }], [key])).toBeNull();
	expect(updateElementRules(before, [other], [key])).toBeNull();
	expect(updateElementRules(updateElementRule(before, key, {}, "")!, [changed], [key])).toBeNull();
});

it("批量更新只按最终尾注计算数量和转义后的总长度，满额仍可换键", () => {
	const rules = Array.from({ length: ELEMENT_LIMIT }, (_, i) => ({ key: `${i + 1}:aaaaaaaa`, style: {} }));
	const full = updateElementRules(source, rules)!;
	const extra = { key: "1:bbbbbbbb", style };
	expect(updateElementRules(full, [extra])).toBeNull();
	expect(elementRules(updateElementRules(full, [extra], [rules[0].key])!)?.at(-1)).toEqual(extra);
	const large = rules.slice(0, 6).map((rule) => ({ ...rule, text: "<".repeat(8192) }));
	expect(updateElementRules(source, large)).toBeNull();
	const nearLimit = updateElementRules(source, large.slice(0, 5))!;
	const after = updateElementRules(nearLimit, [large[5], rules[0]])!;
	expect(elementRules(after)).toEqual([rules[0], ...large.slice(1)]);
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

it("preserves button identity and behavior through preview, cancel, save and a conditional React text change", async () => {
	document.body.innerHTML = '<div id="root"><section><button>确认接单并冻结</button><span>余额</span></section></div>';
	const button = document.querySelector("button")!;
	const listener = vi.fn();
	button.addEventListener("click", listener);
	for (const el of document.querySelectorAll("#root *")) {
		vi.spyOn(el, "getBoundingClientRect").mockReturnValue(new DOMRect(24, 411, 702, 92));
	}
	const before = measureElementLayers();
	const target = before[1];
	expect(target.text).toBe("确认接单并冻结");
	const original = button.firstChild!;
	const edit = { key: target.key, style: { opacity: 0.6 }, text: "确认 <b>订单</b>" };
	const stop = mountElementStyles("18");
	cleanups.push(stop);
	previewElementStyle(edit);
	expect(button.textContent).toBe(edit.text);
	expect(button.firstChild).toBe(original);
	expect(button.childElementCount).toBe(0);
	previewElementStyle(null);
	expect(button.textContent).toBe("确认接单并冻结");
	cleanups.push(registerElementStyles("18", [edit]));
	expect(measureElementLayers().map((layer) => layer.key)).toEqual(before.map((layer) => layer.key));
	expect(measureElementLayers()[1].text).toBe("确认接单并冻结");
	previewElementStyle({ ...edit, text: "输入中" });
	previewElementStyle(null);
	expect(button.textContent).toBe(edit.text);
	button.click();
	expect(listener).toHaveBeenCalledOnce();
	original.textContent = "确认接单";
	await vi.waitFor(() => expect(getComputedStyle(button).opacity).not.toBe("0.6"));
	expect(button.textContent).toBe("确认接单");
	original.textContent = "确认接单并冻结";
	await vi.waitFor(() => expect(button.textContent).toBe(edit.text));
	stop();
	expect(button.textContent).toBe("确认接单并冻结");
});

it.each(['<span class="icon-close"></span>', '×'])("标题旁带关闭按钮时只编辑标题并保留按钮交互（%s）", async (icon) => {
	document.body.innerHTML = `<div id="root"><div>确认接单<button aria-label="关闭">${icon}</button></div></div>`;
	const header = document.querySelector<HTMLElement>("#root > div")!;
	const title = header.firstChild!;
	const close = header.querySelector("button")!;
	const clicked = vi.fn();
	close.addEventListener("click", clicked);
	vi.spyOn(header, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 545, 750, 104));
	vi.spyOn(close, "getBoundingClientRect").mockReturnValue(new DOMRect(664, 555, 80, 80));
	const before = measureElementLayers();
	expect(parseElementLayers(before)?.[0]).toMatchObject({ kind: "text", text: "确认接单" });
	const edit = { key: before[0].key, style: { color: "#d80e0e" }, text: "确认订单" };
	const stop = mountElementStyles("18");
	cleanups.push(stop);
	previewElementStyle(edit);
	expect(title.textContent).toBe(edit.text);
	previewElementStyle(null);
	expect(title.textContent).toBe("确认接单");
	cleanups.push(registerElementStyles("18", [edit]));
	expect(header.firstChild).toBe(title);
	expect(title.textContent).toBe(edit.text);
	expect(measureElementLayers().map(({ key }) => key)).toEqual(before.map(({ key }) => key));
	expect(header.lastElementChild).toBe(close);
	expect(close.innerHTML).toBe(icon);
	close.click();
	expect(clicked).toHaveBeenCalledOnce();
	title.textContent = "请输入支付密码";
	await vi.waitFor(() => expect(measureElementLayers()[0].text).toBe("请输入支付密码"));
	stop();
	expect(title.textContent).toBe("请输入支付密码");
});

it("不拼接图标两侧的文字，也不把子层标题或富文本当作父层正文", () => {
	document.body.innerHTML = '<div id="root"><div>已接<i></i>订单</div><div><span>标题</span><button>关闭</button></div><div>确认<b>接单</b></div></div>';
	for (const el of document.querySelectorAll("#root > div")) {
		vi.spyOn(el, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 750, 104));
	}
	const layers = measureElementLayers();
	expect(layers.map(({ text }) => text)).toEqual([undefined, undefined, undefined]);
	const original = document.body.innerHTML;
	cleanups.push(mountElementStyles("18"), registerElementStyles("18", layers.map(({ key }) => ({ key, style: {}, text: "覆盖" }))));
	expect(document.body.innerHTML).toBe(original);
});

it("preserves separate React text nodes, sibling instances, mixed markup and form fields", () => {
	document.body.innerHTML = '<div id="root"><span>订单号 </span><span>订单号 23</span><button>再试<i>一次</i></button><textarea>原文</textarea></div>';
	const first = document.querySelector("span")!;
	const number = document.createTextNode("23");
	first.appendChild(number);
	for (const el of document.querySelectorAll("#root *")) {
		vi.spyOn(el, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 30));
	}
	const [one, two, button, , input] = measureElementLayers();
	expect(one.text).toBe("订单号 23");
	expect(button.text).toBeUndefined();
	expect(input.text).toBeUndefined();
	const stop = mountElementStyles("one");
	cleanups.push(stop, registerElementStyles("one", [one, button, input].map(({ key }) => ({ key, style: {}, text: "新内容" }))));
	expect(first.textContent).toBe("新内容");
	expect(first.nextElementSibling?.textContent).toBe(two.text);
	expect(document.querySelector("button")?.innerHTML).toBe("再试<i>一次</i>");
	expect(document.querySelector("textarea")?.value).toBe("原文");
	stop();
	expect(first.lastChild).toBe(number);
	expect(number.data).toBe("23");
	expect(first.textContent).toBe("订单号 23");
});
