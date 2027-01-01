import { afterEach, expect, it, vi } from "vitest";
import { hitElementLayers, measureElementLayers, mountElementStyles, previewElementStyle, registerElementStyles, setLayerEditActive, suspendLayerEdit } from "@design-engine/src/element-layers";
import { ELEMENT_LIMIT, type ElementRule, elementRules, parseElementLayers, updateElementRule, validElementRule } from "@design-engine/src/element-styles";
import { formatShadows, parseShadows, parseStroke } from "@design-engine/src/layer-style";
import { framePalette } from "../src/canvas/layer-colors";
import { pickerColor } from "../src/canvas/layer-gestures";
import { colorAlpha, withPickerColor } from "../src/canvas/layer-values";

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const off of cleanups.splice(0).reverse()) off();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	document.body.replaceChildren();
});

function page(html: string) {
	document.body.innerHTML = `<div id="root">${html}</div>`;
	const root = document.getElementById("root")!;
	for (const node of root.querySelectorAll("*")) {
		vi.spyOn(node, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 120, 50));
	}
	return root;
}

function mockPaintStack(stack: () => Element[]) {
	const original = Object.getOwnPropertyDescriptor(document, "elementsFromPoint");
	Object.defineProperty(document, "elementsFromPoint", { value: stack, configurable: true });
	cleanups.push(() => {
		if (original) Object.defineProperty(document, "elementsFromPoint", original);
		else Reflect.deleteProperty(document, "elementsFromPoint");
	});
}

it("实测定位原点使用左、上描边，不把描边当作可写样式或接受坏坐标", () => {
	page('<div style="border-left:3px solid red;border-top:1px solid blue"></div>');
	const layers = measureElementLayers();
	expect(parseElementLayers(layers)?.[0]).toMatchObject({ borderInset: { left: 3, top: 1 }, style: { left: 10, top: 20 } });
	for (const borderInset of [{ left: -1, top: 0 }, { left: NaN, top: 2 }, { left: 0 }, null]) {
		expect(parseElementLayers([{ ...layers[0], borderInset }])).toBeNull();
	}
});

it("按祖先和视口裁切而不改变真实尺寸，跳过零尺寸中间层，保留可恢复的隐藏行", () => {
	const root = page(`<section style="overflow:hidden"><div><button>进度</button></div><b>裁出</b></section>
		<div style="visibility:hidden">隐藏</div><i>超出</i><article>部分</article>`);
	vi.mocked(root.querySelector("div")!.getBoundingClientRect).mockReturnValue(new DOMRect());
	vi.mocked(root.querySelector("button")!.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 80, 40));
	vi.mocked(root.querySelector("b")!.getBoundingClientRect).mockReturnValue(new DOMRect(20, 70, 20, 20));
	vi.mocked(root.querySelector("i")!.getBoundingClientRect).mockReturnValue(new DOMRect(0, innerHeight, 10, 10));
	vi.mocked(root.querySelector("article")!.getBoundingClientRect).mockReturnValue(new DOMRect(0, innerHeight - 5, 10, 20));
	const layers = measureElementLayers();
	expect(layers.map(({ tag }) => tag)).toEqual(["section", "button", "div", "article"]);
	expect(layers[0]).toMatchObject({ parentKey: null });
	expect(layers[1]).toMatchObject({ parentKey: layers[0].key, style: { left: 0, top: 0, width: 80, height: 40 }, clip: { left: 10, top: 20, width: 70, height: 20 } });
	expect(layers[2].style.visibility).toBe("hidden");
	expect(layers[3].clip).toEqual({ left: 0, top: innerHeight - 5, width: 10, height: 5 });
	expect(parseElementLayers(layers)).toEqual(layers);
});

it("容器名称不拼接整页与不可见文案，保留无障碍标签及单控件可读名称", () => {
	page('<main><section aria-label="收银台"><button><b>支付</b></button><i>隐藏</i></section><div>说明</div></main>');
	const layers = measureElementLayers();
	expect(layers[0].name).toBe("main");
	expect(layers[1].name).toBe("收银台");
	expect(layers[2].name).toBe("支付");
});

it("测量保留语义图层名，不把具名组件折叠，也不让名称覆盖可编辑文案", () => {
	page('<div data-layer-name="  顶部模块  "><span data-layer-name="标题">开通超级宠物卡</span></div><svg data-layer-name="印章"/><div data-layer-name="' + "猫".repeat(160) + '"></div>');
	const layers = parseElementLayers(measureElementLayers())!;
	expect(layers.map(({ name }) => name)).toEqual(["顶部模块", "标题", "印章", "猫".repeat(120)]);
	expect(layers[0].simple).not.toBe(true);
	expect(layers[1].text).toBe("开通超级宠物卡");
});

it("中心旋转仍返回原始实测盒，支持预览翻转且不把矩阵当作可编辑变换", () => {
	const root = page('<div style="position:absolute;width:50px;height:120px;transform:rotate(90deg)"></div><div style="transform:matrix(1,0,1,1,0,0)"></div>');
	const layers = parseElementLayers(measureElementLayers())!;
	expect(layers[0].style).toMatchObject({ transform: "rotate(90deg)", left: 45, top: -15, width: 50, height: 120 });
	expect(layers[1].style.transform).toBeUndefined();
	cleanups.push(mountElementStyles("home"));
	previewElementStyle({ key: layers[0].key, style: { transform: "scaleX(-1)" } });
	expect(getComputedStyle(root.firstElementChild!).transform).toBe("scaleX(-1)");
	previewElementStyle(null);
	expect(getComputedStyle(root.firstElementChild!).transform).toBe("rotate(90deg)");
});

it("只有无背景、边框和自身文本的单子 div 可精简，文本测量保留排版与盒模型", () => {
	page(`<div><span style="display:inline;font-family:Arial;line-height:18px;font-style:italic;text-align:center;padding:1px 2px 3px 4px">文本</span></div>
		<div style="background-color:#fff"><i></i></div><div style="border:1px solid #eee"><i></i></div>
		<div>标签<i></i></div><div><b></b><i></i></div><section><i></i></section>`);
	const layers = measureElementLayers();
	expect(layers.filter(({ simple }) => simple).map(({ key }) => key)).toEqual([layers[0].key]);
	expect(layers[1]).toMatchObject({ inline: true, style: { fontFamily: "Arial", lineHeight: "18px", textAlign: "center", fontStyle: "italic", paddingTop: 1, paddingRight: 2, paddingBottom: 3, paddingLeft: 4 } });
	expect(parseElementLayers(layers)).toEqual(layers);
});

it("非平移的祖先坐标系不能直接套用画框增量，纯平移与元素自身缩放仍可移动", () => {
	page(`<div style="transform:matrix(0.5, 0, 0, 0.5, 0, 0)"><section><button>小</button></section></div>
		<div style="transform:matrix(1, 0, 0, 1, 20, 5)"><button>平移</button></div>`);
	const measured = parseElementLayers(measureElementLayers())!;
	expect(measured.map((item) => !!item.transformedParent)).toEqual([false, true, true, false, false]);
	expect(parseElementLayers([{ ...measured[0], transformedParent: "yes" }])).toBeNull();
});

it("实例数按全 DOM 同源统计，隐藏、未测量及根外实例也计入；旧坐标和错误版本安全降级", () => {
	const source = "frames/home.tsx:2:0";
	const root = page(`<button class="btn" data-vetd-source="${source}" data-vetd-revision="abcdef12">保存</button>
		<button style="display:none" data-vetd-source="${source}">保存</button>
		<span data-vetd-source="frames/home.tsx:3" data-vetd-revision="12345678">旧帧</span>
		<i data-vetd-source="components/ui/Icon.tsx:1:2" data-vetd-revision="dirty"></i>`);
	root.insertAdjacentHTML("afterend", `<aside data-vetd-source="${source}"></aside>`);
	const layers = measureElementLayers();
	expect(layers).toHaveLength(3);
	expect(layers[0]).toMatchObject({ key: "1:6168cdb2", tag: "button", source, revision: "abcdef12", instances: 3 });
	expect(layers[1].source).toBeUndefined();
	expect(layers[1].revision).toBeUndefined();
	expect(layers[2]).toMatchObject({ source: "components/ui/Icon.tsx:1:2", instances: 1 });
	expect(layers[2].revision).toBeUndefined();
	expect(parseElementLayers(layers)).toEqual(layers);
});

it("真实命中按浏览器顺序归并 SVG 片段，不改 DOM、不重测，异常也恢复 inert", () => {
	const root = page('<div><svg><g><path></path></g></svg></div><span>下层</span><i style="pointer-events:none"></i>');
	const [group, icon, under] = measureElementLayers();
	expect(icon).toMatchObject({ tag: "svg", parentKey: group.key });
	expect(under.tag).toBe("span");
	const path = root.querySelector("path")!;
	const rect = vi.mocked(path.getBoundingClientRect).mockClear();
	const other = vi.mocked(root.querySelector("i")!.getBoundingClientRect).mockClear();
	document.documentElement.inert = true;
	root.setAttribute("inert", "blocked");
	const dom = document.body.innerHTML;
	const stack = vi.fn(() => {
		expect(document.documentElement.inert || root.inert).toBe(false);
		return [path, path.parentElement!, root.querySelector("svg")!, root.firstElementChild!, root.querySelector("span")!, root, document.body];
	});
	mockPaintStack(stack);
	cleanups.push(() => { document.documentElement.inert = false; });
	expect(hitElementLayers(16, 24)).toEqual([icon.key, group.key, under.key]);
	expect(hitElementLayers(NaN, 24)).toEqual([]);
	expect(stack).toHaveBeenCalledTimes(1);
	expect(rect).not.toHaveBeenCalled();
	expect(other).not.toHaveBeenCalled();
	stack.mockImplementationOnce(() => { throw Error("detached"); });
	expect(hitElementLayers(16, 24)).toEqual([]);
	expect(document.documentElement.inert && root.inert).toBe(true);
	expect(document.body.innerHTML).toBe(dom);
});

it("编辑态只临时关闭页面过渡，并发截图全部结束才恢复，退出后不会被旧回调重新开启", () => {
	const root = page('<button style="transition:all .3s;animation:fade 2s">点击</button>');
	const head = document.head.innerHTML;
	expect(setLayerEditActive).toBeTypeOf("function");
	cleanups.push(() => setLayerEditActive(false));
	setLayerEditActive(true);
	const on = document.head.innerHTML;
	expect(on).toMatch(/transition:\s*none\s*!important/);
	expect(on).toMatch(/animation:\s*none\s*!important/);
	setLayerEditActive(true);
	expect(document.head.innerHTML).toBe(on);
	const first = suspendLayerEdit(), last = suspendLayerEdit();
	first();
	first();
	expect(document.head.innerHTML).toBe(head);
	last();
	expect(document.head.innerHTML).toBe(on);
	const late = suspendLayerEdit();
	setLayerEditActive(false);
	late();
	expect(document.head.innerHTML).toBe(head);
	expect(root.firstElementChild!.getAttribute("style")).toBe("transition:all .3s;animation:fade 2s");
});

it("已保存的隐藏行仍能选中恢复，内联文字相对移动且不覆盖原生位移", () => {
	const root = page('<span style="display:inline">隐藏文案</span><div>普通容器</div>');
	const [span, block] = measureElementLayers();
	expect(span).toMatchObject({ inline: true, translate: "none" });
	expect(block).toMatchObject({ inline: false, translate: "none" });
	const rule = { key: span.key, style: { visibility: "hidden", left: 12, top: -8 } };
	cleanups.push(registerElementStyles("sample", [rule]), mountElementStyles("sample"));
	const node = root.querySelector("span")!;
	vi.mocked(node.getBoundingClientRect).mockReturnValue(new DOMRect(22, 12, 120, 50));
	expect(getComputedStyle(node).position).toBe("relative");
	expect(getComputedStyle(node).left).toBe("12px");
	const [hidden] = parseElementLayers(measureElementLayers())!;
	expect(hidden).toMatchObject({ key: span.key, style: { left: 10, top: 20, visibility: "hidden" } });
	previewElementStyle({ ...rule, style: { ...rule.style, visibility: "visible" } });
	expect(getComputedStyle(node).visibility).toBe("visible");
	previewElementStyle(null);
	expect(getComputedStyle(node).visibility).toBe("hidden");
	cleanups.pop()!();
	expect(getComputedStyle(node).visibility).not.toBe("hidden");
});

it("透明度直写后保留单实例行可恢复，透明容器及子孙始终不进入鼠标命中栈", () => {
	const root = page('<section data-vetd-source="frames/home.tsx:1:0" data-vetd-revision="aabbccdd"><button data-vetd-source="frames/home.tsx:1:10">子孙</button></section><span>底层</span>');
	const section = root.querySelector("section")!, child = root.querySelector("button")!, under = root.querySelector("span")!;
	mockPaintStack(() => [child, section, under]);
	const [parent, button, back] = measureElementLayers();
	expect(hitElementLayers(15, 25)).toEqual([button.key, parent.key, back.key]);
	cleanups.push(mountElementStyles("home"));
	previewElementStyle({ key: parent.key, style: { opacity: 0 } });
	// Chromium still includes opacity:0 nodes in elementsFromPoint, even before another measurement.
	expect.soft(hitElementLayers(15, 25)).toEqual([back.key]);
	previewElementStyle(null);
	section.style.opacity = "0";
	const rows = parseElementLayers(measureElementLayers())!;
	expect(rows.map((row) => row.key)).toEqual([parent.key, back.key]);
	expect(rows[0]).toMatchObject({ source: parent.source, instances: 1, style: { opacity: 0 } });
	expect(hitElementLayers(15, 25)).toEqual([back.key]);
	previewElementStyle({ key: rows[0].key, style: { opacity: 1 } });
	expect(measureElementLayers().map((row) => row.key)).toEqual([parent.key, button.key, back.key]);
	expect(hitElementLayers(15, 25)).toEqual([button.key, parent.key, back.key]);
});

it("带 title 的图标和 br 两侧文字可独立预览，取消恢复原始节点与历史指纹", () => {
	const root = page('<button><svg><title>Search</title><path/></svg> 查找</button><p>第一行<br>第二行</p>');
	const before = root.innerHTML;
	const [button, , paragraph] = measureElementLayers();
	expect(button.text).toBe(" 查找");
	expect(paragraph.text).toBe("第一行\n第二行");
	const br = root.querySelector("br"), icon = root.querySelector("svg");
	cleanups.push(mountElementStyles("sample"));
	previewElementStyle({ key: button.key, text: " 搜索", style: {} });
	expect(root.querySelector("button")!.textContent).toBe("Search 搜索");
	expect(root.querySelector("svg")).toBe(icon);
	previewElementStyle({ key: paragraph.key, text: "One\r\nTwo", style: {} });
	expect(root.querySelector("p")!.innerHTML).toBe("One<br>Two");
	expect(root.querySelector("br")).toBe(br);
	expect(measureElementLayers().find(({ key }) => key === paragraph.key)?.text).toBe(paragraph.text);
	previewElementStyle(null);
	expect(root.innerHTML).toBe(before);
});

it("输入框只编辑原有 placeholder，不碰用户输入，也不覆盖 React 后续写入", () => {
	const root = page('<input placeholder="手机号" value="123"><textarea placeholder="备注">实际文本</textarea><input value="不编辑">');
	const [phone, note, plain] = measureElementLayers();
	expect(phone).toMatchObject({ text: "手机号", kind: "text", placeholder: true });
	expect(note).toMatchObject({ text: "备注", kind: "text", placeholder: true });
	expect(plain.text).toBeUndefined();
	const input = root.querySelector("input")!, area = root.querySelector("textarea")!;
	cleanups.push(mountElementStyles("sample"));
	previewElementStyle({ key: phone.key, text: "电话", style: {} });
	expect(input.placeholder).toBe("电话");
	expect(input.value).toBe("123");
	expect(measureElementLayers()[0]).toMatchObject({ key: phone.key, text: "手机号" });
	previewElementStyle({ key: note.key, text: "详情", style: {} });
	expect(input.placeholder).toBe("手机号");
	expect(area.placeholder).toBe("详情");
	expect(area.value).toBe("实际文本");
	area.placeholder = "更新";
	previewElementStyle(null);
	expect(area.placeholder).toBe("更新");
});

it.each(["input", "textarea"])("%s 实例过滤后原占位文案指纹不串行，预览不改变自身指纹", async (tag) => {
	const field = (label: string) => tag === "input" ? `<input placeholder="${label}">` : `<textarea placeholder="${label}"></textarea>`;
	const root = page(field("姓名") + field("地址"));
	const [first, second] = root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(tag);
	const [before] = measureElementLayers();
	const edit = { key: before.key, text: "联系人", style: { opacity: 0.6 } };
	cleanups.push(registerElementStyles("form", [edit]), mountElementStyles("form"));
	expect(first.placeholder).toBe(edit.text);
	previewElementStyle({ ...edit, text: "正在输入" });
	expect(measureElementLayers()[0]).toMatchObject({ key: before.key, text: "姓名" });
	previewElementStyle(null);
	first.remove();
	await vi.waitFor(() => expect(first.placeholder).toBe("姓名"));
	expect(second.placeholder).toBe("地址");
	expect(getComputedStyle(second).opacity).not.toBe("0.6");
	expect(measureElementLayers()[0].key).not.toBe(before.key);
});

it.each(["input", "textarea"])("%s 旧键只回读历史样式，绝不接受占位文案或作为新测量键", (tag) => {
	const root = page(tag === "input" ? "<input>" : "<textarea></textarea>");
	const field = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(tag)!;
	const [legacy] = measureElementLayers(); // The old fingerprint did not include a placeholder.
	field.placeholder = "输入姓名";
	const oldRule = { key: legacy.key, style: { opacity: 0.4, left: 3 } };
	cleanups.push(registerElementStyles("form", [oldRule]), mountElementStyles("form"));
	expect(getComputedStyle(field).opacity).toBe("0.4");
	const [current] = measureElementLayers();
	expect(current.key).not.toBe(legacy.key);
	expect(parseElementLayers([current])?.[0]).toMatchObject({ legacyKey: legacy.key, style: { left: Number(legacy.style.left) - 3 } });
	expect(parseElementLayers([{ ...current, legacyKey: "2:11111111" }])).toBeNull();
	expect(parseElementLayers([{ ...current, placeholder: false, legacyKey: legacy.key }])).toBeNull();
	previewElementStyle({ ...oldRule, text: "不可串写" });
	expect(field.placeholder).toBe("输入姓名");
	previewElementStyle({ key: current.key, style: {}, text: "新姓名" });
	expect(field.placeholder).toBe("新姓名");
	expect(getComputedStyle(field).opacity).toBe("0.4");
	previewElementStyle(null);
	expect(field.placeholder).toBe("输入姓名");
});

it.each(["-50% 4px", "-50% 4px 0", "-50% 4px 0px"])("原生 translate %s 持久化后预览/重测/取消不叠加，纯色覆盖渐变可还原", (base) => {
	const root = page(`<div style="translate:${base};background-image:linear-gradient(#fff,#000)">居中</div>`);
	const node = root.firstElementChild!;
	const original = node.getAttribute("style");
	const [item] = parseElementLayers(measureElementLayers())!;
	expect(item.translate).toBe(base);
	const rule = { key: item.key, style: { left: 12, top: -2, background: "#fff", paddingLeft: 8, width: "auto" } };
	const source = updateElementRule("export default () => <Screen />;", rule.key, rule.style)!;
	cleanups.push(registerElementStyles("sample", elementRules(source)!), mountElementStyles("sample"));
	expect(getComputedStyle(node).translate).toBe("calc(-50% + 12px) 2px");
	expect(getComputedStyle(node).backgroundImage).toBe("none");
	expect(getComputedStyle(node).paddingLeft).toBe("8px");
	previewElementStyle({ ...rule, style: { ...rule.style, left: 19 } });
	expect(getComputedStyle(node).translate).toBe("calc(-50% + 19px) 2px");
	expect(parseElementLayers(measureElementLayers())?.[0].translate).toBe(base);
	previewElementStyle(null);
	expect(getComputedStyle(node).translate).toBe("calc(-50% + 12px) 2px");
	cleanups.pop()!();
	expect(node.getAttribute("style")).toBe(original);
	expect(getComputedStyle(node).translate).toBe(base);
	expect(getComputedStyle(node).backgroundImage).toContain("linear-gradient");
});

it("批量预览只替换选中规则，多次移动不叠加位移，切换、热更新和退出恢复对应版本", () => {
	const root = page('<div style="translate:-50% 4px">甲</div><span style="display:inline">乙</span><div>丙</div>');
	const original = root.innerHTML;
	const [one, two, three] = root.children;
	const [a, b, c] = measureElementLayers();
	const saved: ElementRule[] = [
		{ key: a.key, style: { left: 3, opacity: 0.4 }, text: "甲保存" },
		{ key: b.key, style: { left: 5 }, text: "乙保存" },
		{ key: c.key, style: { opacity: 0.6 }, text: "丙保存" },
	];
	const release = registerElementStyles("home", saved);
	const unmount = mountElementStyles("home");
	cleanups.push(release, unmount);
	const draft = [{ key: a.key, style: { left: 12, top: -2 }, text: "甲预览" }, { key: b.key, style: { left: 9, top: 3 } }] as const;
	previewElementStyle(draft);
	previewElementStyle(draft);
	expect(root.textContent).toBe("甲预览乙丙保存");
	expect(getComputedStyle(one).translate).toBe("calc(-50% + 12px) 2px");
	expect(getComputedStyle(one).opacity).not.toBe("0.4");
	expect(getComputedStyle(two).left).toBe("9px");
	expect(getComputedStyle(three).opacity).toBe("0.6");
	vi.mocked(one.getBoundingClientRect).mockReturnValue(new DOMRect(22, 18, 120, 50));
	vi.mocked(two.getBoundingClientRect).mockReturnValue(new DOMRect(19, 23, 120, 50));
	expect(measureElementLayers()).toMatchObject([
		{ key: a.key, translate: "-50% 4px", style: { left: 10, top: 20 }, text: "甲" },
		{ key: b.key, style: { left: 10, top: 20 }, text: "乙" },
		{ key: c.key, text: "丙" },
	]);
	previewElementStyle(draft[1]);
	expect(root.textContent).toBe("甲保存乙丙保存");
	expect(getComputedStyle(one).translate).toBe("calc(-50% + 3px) 4px");
	previewElementStyle(draft);
	cleanups.push(registerElementStyles("home", [{ key: b.key, style: { left: 7 }, text: "乙更新" }]));
	release();
	previewElementStyle(null);
	expect(root.textContent).toBe("甲乙更新丙");
	expect(getComputedStyle(two).left).toBe("7px");
	previewElementStyle(draft);
	unmount();
	cleanups.push(mountElementStyles("other"));
	expect(root.innerHTML).toBe(original);
	expect(getComputedStyle(one).translate).toBe("-50% 4px");
});

it("批量预览整批拒绝重复、超限、非法或已失效的键，不能借旧占位键覆盖历史样式", () => {
	const root = page("<input><button>提交</button>");
	const input = root.querySelector("input")!;
	const [legacy] = measureElementLayers();
	input.placeholder = "姓名";
	const [current, button] = measureElementLayers();
	cleanups.push(registerElementStyles("form", [{ key: legacy.key, style: { opacity: 0.4, left: 5 } }]), mountElementStyles("form"));
	const edit = { key: button.key, style: {}, text: "已提交" };
	const field = { key: current.key, style: { opacity: 0.8, left: 0 }, text: "联系人" };
	const tooMany = Array.from({ length: ELEMENT_LIMIT }, (_, i) => ({ key: `${i + 3}:12345678`, style: {} }));
	const sparse = Array(2);
	sparse[0] = edit;
	for (const bad of [[], [edit, edit], [edit, null], sparse, [edit, { ...field, style: { top: Infinity } }],
		[edit, ...tooMany], [edit, { key: legacy.key, style: { opacity: 0.2 } }], [edit, { ...field, key: "1:12345678" }]]) {
		previewElementStyle([edit, field]);
		expect(root.textContent).toBe("已提交");
		expect(input.placeholder).toBe("联系人");
		expect(getComputedStyle(input).translate).not.toBe("5px 0px");
		previewElementStyle(bad);
		expect(root.textContent).toBe("提交");
		expect(input.placeholder).toBe("姓名");
		expect(getComputedStyle(input).opacity).toBe("0.4");
		expect(getComputedStyle(input).translate).toBe("5px 0px");
	}
});

it("每项文案均合法但转义后超过尾注容量时不显示部分预览", () => {
	const root = page("<button>甲</button>".repeat(6));
	const edits = measureElementLayers().map(({ key }) => ({ key, style: {}, text: "<".repeat(8192) }));
	cleanups.push(mountElementStyles("large"));
	previewElementStyle(edits.slice(0, 5));
	expect(root.textContent).toHaveLength(5 * 8192 + 1);
	previewElementStyle(edits);
	expect(root.textContent).toBe("甲".repeat(6));
});

it("CSS Color 4 用浏览器像素结果回显，并保留透明背景", () => {
	const root = page("<div>颜色</div>");
	const node = root.firstElementChild!;
	const computed = getComputedStyle(node);
	const old = getComputedStyle;
	vi.stubGlobal("getComputedStyle", (element: Element) => element === node ? { ...computed, color: "oklch(55% .25 245)", backgroundColor: "transparent" } : old(element));
	const ctx = { fillStyle: "", clearRect() {}, fillRect() {}, getImageData: () => ({ data: new Uint8ClampedArray([5, 126, 200, 255]) }) };
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
	expect(measureElementLayers()[0].style).toMatchObject({ color: "#057ec8", background: "rgba(0, 0, 0, 0)" });
});

it("CSS Color 4 的字面透明度不被画布 8 位量化，读像素失败时按白名单回退", () => {
	const root = page("<div>颜色</div>");
	const node = root.firstElementChild!;
	const old = getComputedStyle;
	vi.stubGlobal("getComputedStyle", (element: Element) => element === node ? { color: "color(srgb 0 1 0 / 0.5)", backgroundColor: "lab(20% 0 0)" } : old(element));
	const ctx = { fillStyle: "", clearRect() {}, fillRect() {}, getImageData() {
		if (this.fillStyle.startsWith("lab")) throw new Error("unavailable");
		return { data: new Uint8ClampedArray([0, 255, 0, 128]) };
	} };
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
	expect(measureElementLayers()[0].style).toMatchObject({ color: "rgba(0, 255, 0, 0.5)", background: "lab(20% 0 0)" });
});

it("描边、Chromium 前置色阴影和 Tailwind 透明占位可取色、入色板、保留透明度二次改色", () => {
	const node = page("<div>卡片</div>").firstElementChild!;
	const old = getComputedStyle;
	const computed = {
		border: "1.5px solid oklch(60% .1 30 / 35%)",
		boxShadow: [
			"rgba(0, 0, 0, 0) 0px 0px 0px 0px",
			"transparent 0px 0px 0px 0px inset",
			"color(srgb 0.2 0.4 0.6 / 0.5) -3px 4px 10px -1px inset",
			"lab(50% 5 2) 1px 2px 5px 0px",
		].join(", "),
	};
	vi.stubGlobal("getComputedStyle", (element: Element) => element === node ? computed : old(element));
	const samples = new Map([["oklch(60% .1 30)", [18, 52, 86]], ["color(srgb 0.2 0.4 0.6)", [51, 102, 153]], ["lab(50% 5 2)", [23, 45, 67]]]);
	const ctx = { fillStyle: "", clearRect() {}, fillRect() {}, getImageData() {
		return { data: new Uint8ClampedArray([...samples.get(this.fillStyle)!, 255]) };
	} };
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
	const [layer] = parseElementLayers(measureElementLayers())!;
	const stroke = parseStroke(layer.style.border)!;
	const shadows = parseShadows(String(layer.style.boxShadow))!;
	expect.soft(pickerColor(stroke.color)).toBe("#123456");
	expect(colorAlpha(stroke.color)).toBe(0.35);
	expect.soft(shadows.map(({ color }) => pickerColor(color))).toEqual(["#000000", "#000000", "#336699", "#172d43"]);
	expect(shadows.map(({ color }) => colorAlpha(color))).toEqual([0, 0, 0.5, 1]);
	expect(shadows[2]).toMatchObject({ inset: true, x: -3, y: 4, blur: 10, spread: -1 });
	expect(framePalette([{ ...layer, index: 0, line: 1 }])).toEqual(expect.arrayContaining(["rgba(18,52,86,0.35)", "rgba(51,102,153,0.5)", "#172d43"]));
	shadows[2].color = withPickerColor(shadows[2].color, "#ffeedd");
	const border = `${stroke.width}px ${stroke.kind} ${withPickerColor(stroke.color, "#102030")}`;
	const boxShadow = formatShadows(shadows);
	expect(validElementRule({ key: layer.key, style: { border, boxShadow } })).toBe(true);
	expect(parseStroke(border)?.color).toBe("rgba(16,32,48,0.35)");
	expect(parseShadows(boxShadow)?.[2].color).toBe("rgba(255,238,221,0.5)");
});

it("非法色值不经 Canvas 洗白，浏览器忽略赋值时不串用上一种颜色", () => {
	const root = page("<i></i><b></b>");
	const old = getComputedStyle;
	const invalid = { color: "var(--ink)", backgroundColor: "url(file)", border: "1px solid var(--bad)", boxShadow: "oklch(50% 0.1 10) 0 2px;display:none" };
	const colors = { color: "oklch(64% .12 120)", backgroundColor: "color(display-p3 1 0 0)" };
	vi.stubGlobal("getComputedStyle", (node: Element) => node === root.firstElementChild ? colors : node === root.lastElementChild ? invalid : old(node));
	let ink = "#000000";
	const ctx = {
		get fillStyle() { return ink; },
		set fillStyle(value: string) { if (!value.startsWith("color(display-p3")) ink = value; },
		clearRect() {}, fillRect() {}, getImageData: () => ({ data: new Uint8ClampedArray([5, 126, 200, 255]) }),
	};
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
	const [valid, bad] = parseElementLayers(measureElementLayers())!;
	expect(valid.style.color).toBe("#057ec8");
	expect.soft(valid.style.background).toBe(colors.backgroundColor);
	for (const field of ["color", "background", "border", "boxShadow"]) expect.soft(bad.style[field]).toBeUndefined();
});
