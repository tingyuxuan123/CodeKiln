import { parse } from "@babel/parser";
import { elementRules, type ElementLayer } from "@design-engine/src/element-styles";
import { describe, expect, it } from "vitest";
import { jsxElementCapabilities, patchJsxElement } from "../src/vetd/jsx-element-patch";
import type { LayerPatch } from "../src/vetd/layer-source";

const frame = (body: string) => `export const frame = { width: 390 };\r\nexport default function Home() {\r\n\tconst n = 1;\r\n\treturn (<main>${body}</main>);\r\n}\r\n`;

function target(source: string, at: string, text?: string): ElementLayer {
	const index = source.indexOf(at);
	if (index < 0) throw new Error(`Missing ${at}`);
	const lines = source.slice(0, index).split("\n");
	return {
		key: "1.2:01234567", kind: text === undefined ? "shape" : "text", name: "short", text,
		style: { left: 120, top: 100, width: 80, height: 24 }, translate: "none",
		source: `frames/home.tsx:${lines.length}:${lines.at(-1)!.length}`, instances: 1, tag: /^<(\w+)/.exec(at)![1],
	};
}

const none = { direct: false, text: false, delete: false, earlier: false, later: false };
const paint = { style: { color: "#fedcba" } };
const parsed = (source: string) => parse(source, { sourceType: "module", plugins: ["jsx", "typescript"] });

describe("单实例 JSX 定位", () => {
	it("同行相邻同名标签按 UTF-16 列号区分，保留注释、图标、缩进、事件和 CRLF", () => {
		const source = frame(`<section><button>🎉</button><button onClick={() => go(n)}><Search />{/* 注 */}\r\n\t\t提交\r\n\t</button></section>`);
		const item = target(source, "<button onClick", "提交");
		expect(jsxElementCapabilities(source, "home", item)).toMatchObject({ direct: true, text: true });
		expect(patchJsxElement(source, "home", item, { text: "确认" })).toBe(source.replace("提交", '{"确认"}'));
	});

	it("拒绝错误文件、错列、旧行号、错误标签、无唯一实例证明和损坏的 TSX", () => {
		const source = frame("<p>订单</p>");
		const item = target(source, "<p>", "订单");
		for (const fields of [
			{ source: undefined }, { source: 1 as unknown as string }, { source: "frames/home.tsx:4" }, { source: item.source + "1" },
			{ source: item.source!.replace("frames/", "components/") }, { source: item.source!.replace("home", "other") },
			{ tag: undefined }, { tag: "P" }, { tag: "div" }, { instances: undefined }, { instances: 0 }, { instances: 2 },
		]) {
			const invalid = { ...item, ...fields };
			expect(jsxElementCapabilities(source, "home", invalid)).toEqual(none);
			expect(patchJsxElement(source, "home", invalid, paint)).toBeNull();
		}
		for (const id of ["_layout", "../home", "foo/bar"]) {
			expect(patchJsxElement(source, id, { ...item, source: item.source!.replace("home", id) }, paint)).toBeNull();
		}
		expect(patchJsxElement(source + "<", "home", item, paint)).toBeNull();
	});

	it.each([
		frame("{[1].map(x => <p>hi</p>)}"), frame("{Array.from(xs, () => <div><p>hi</p></div>)}"),
		frame("{ok && <p>hi</p>}"), frame("<Repeat>{() => <p>hi</p>}</Repeat>"),
		"export default function Frame() { if (!ready) return null; return <p>hi</p> }",
		"export default () => { const renderRow = () => <p>hi</p>; return <div>{[1].map(renderRow)}</div> }",
		"function Row() { return <p>hi</p> } export default () => <main><Row />{show && <Row />}</main>",
		"export default function Frame() { const nodes = []; for (const x of xs) nodes.push(<p>hi</p>); return <>{nodes}</> }",
		frame('<p data-vetd-source="frames/home.tsx:4:0">hi</p>'), frame("<p {...props}>hi</p>"),
		frame('<p data-vetd-revision="01234567">hi</p>'), frame("<p<string>>hi</p>"),
		frame('<p className="a" className="b">hi</p>'), frame('<p dangerouslySetInnerHTML={data}>hi</p>'),
	])("即使报告单实例也不改循环模板、条件分支和来源不明的属性：%#", (source) => {
		const item = target(source, "<p", "hi");
		expect(jsxElementCapabilities(source, "home", item)).toEqual(none);
		expect(patchJsxElement(source, "home", item, paint)).toBeNull();
		expect(patchJsxElement(source, "home", item, "delete")).toBeNull();
	});
});

describe("同文件局部组件", () => {
	it.each([
		'function Hero() { return <section><p>hi</p><span /></section> } export default () => <main><Hero /></main>',
		'const Hero = () => <section><p>hi</p><span /></section>; export default () => <Hero />',
		'export default function Frame() { function Hero(){return <section><p>hi</p><span /></section>} return <div><Hero /></div>; }',
	])("只改一次显式调用的组件定义内的字面量，保留调用和模块边界：%#", (source) => {
		const item = target(source, "<p>", "hi");
		expect(jsxElementCapabilities(source, "home", item)).toMatchObject({ direct: true, text: true, delete: true, later: true });
		expect(patchJsxElement(source, "home", item, { text: "标题" })).toBe(source.replace("hi", '{"标题"}'));
		expect(patchJsxElement(source, "home", item, "later")).toBe(source.replace("<p>hi</p><span />", "<span /><p>hi</p>"));
		expect(patchJsxElement(source, "home", { ...item, instances: 2 }, paint)).toBeNull();
	});
	it.each([
		'<Hero/><Hero/>', '{rows.map(() => <Hero/>)}', '{ok && <Hero/>}', '<Card><Hero/></Card>', '<Hero {...props}/>',
		'<Hero/>{render(Hero)}', '<Hero/><Card badge={<Hero/>}/>', '<Hero/>{() => {const Hero = other; return Hero()}}',
	])("即使只测到一个实例也不穿透歧义或动态引用：%s", (body) => {
		const source = `function Hero(){ return <p>hi</p> } export default () => <div>${body}</div>`;
		expect(patchJsxElement(source, "home", target(source, "<p>", "hi"), paint)).toBeNull();
	});
});

describe("组件只透传显式 JSX 子节点", () => {
	it.each([
		'<Link to="/detail" onClick={() => track(id)}><span>查看详情</span><i /></Link>',
		'<PhoneShell><Card><><><i /><span>查看详情</span><b /></></></Card></PhoneShell>',
		'<UI.Card.Body title={title}><motion.div><span>查看详情</span></motion.div></UI.Card.Body>',
		'<Card icon={<Icon />}><React.Fragment><span>查看详情</span></React.Fragment></Card>',
	])("组件嵌套的原生标签可以改字和样式，但不可改变传入的子节点结构：%s", (body) => {
		const source = `export default () => ${body}`;
		const item = target(source, "<span>", "查看详情");
		expect(jsxElementCapabilities(source, "home", item)).toEqual({ ...none, direct: true, text: true });
		expect(patchJsxElement(source, "home", item, { ...paint, text: "打开" })).toBe(
			source.replace("<span>查看详情", '<span style={{ color: "#fedcba" }}>{"打开"}'),
		);
		for (const action of ["delete", "earlier", "later"] as const) expect(patchJsxElement(source, "home", item, action)).toBeNull();
	});

	it("进入真实父元素后恢复静态同级判断，同一行只命中对应列", () => {
		const source = frame("<Card><section><span>A</span><span>B</span></section></Card>");
		const item = target(source, "<span>B", "B");
		expect(patchJsxElement(source, "home", item, "earlier")).toBe(source.replace("A</span><span>B", "B</span><span>A"));
		expect(patchJsxElement(source, "home", { ...item, tag: "p" }, paint)).toBeNull();
	});

	it("组件本身和被组件重复渲染的显式子节点仍不可编辑", () => {
		const source = frame("<Repeat><p>hi</p></Repeat>");
		for (const item of [
			{ ...target(source, "<Repeat"), tag: "div" },
			{ ...target(source, "<p>", "hi"), instances: 2 },
		]) {
			expect(jsxElementCapabilities(source, "home", item)).toEqual(none);
			expect(patchJsxElement(source, "home", item, paint)).toBeNull();
		}
	});

	it.each([
		"<Card title={<p>hi</p>} />", "<Card children={<p>hi</p>} />", "<Card>{items.map(() => <p>hi</p>)}</Card>",
		"<Card>{ready && <p>hi</p>}</Card>", "<Card {...props}><p>hi</p></Card>", "<div {...props}><p>hi</p></div>",
		"<Link dangerouslySetInnerHTML={html}><p>hi</p></Link>", "<div dangerouslySetInnerHTML={html}><p>hi</p></div>",
		"<iframe><p>hi</p></iframe>", "<script><p>hi</p></script>",
	])("不穿透属性、表达式、展开或危险祖先：%s", (body) => {
		const source = frame(body);
		const item = target(source, "<p>", "hi");
		expect(jsxElementCapabilities(source, "home", item)).toEqual(none);
		expect(patchJsxElement(source, "home", item, { text: "改" })).toBeNull();
	});
});

describe("只改唯一字面量文案", () => {
	it("保留 br 两侧的文字槽、图标和括号内注释，不跨 br 合并", () => {
		const source = frame(`<button><Icon /> 继续<br />{/* keep */}{'下单'}</button>`);
		const item = target(source, "<button", " 继续\n下单");
		const after = patchJsxElement(source, "home", item, { text: " 确认\n支付" })!;
		expect(after).toContain('<Icon />');
		expect(after).toContain('<br />{/* keep */}{"支付"}');
		expect(after).toContain("确认");
		expect(after).not.toContain("继续");
		expect(patchJsxElement(source, "home", item, { text: "合并" })).toBeNull();
	});

	it.each([['input', '"搜索"'], ['textarea', "{/* keep */'搜索'}"]])("%s 只改 placeholder，不改 value 或事件", (tag, value) => {
		const source = frame(`<${tag} value={query} placeholder=${value} onChange={change} />`);
		const item = { ...target(source, `<${tag}`, "搜索"), placeholder: true };
		expect(jsxElementCapabilities(source, "home", item).text).toBe(true);
		const expected = value.startsWith("{") ? '{/* keep */"新词"}' : '{"新词"}';
		expect(patchJsxElement(source, "home", item, { text: "新词" })).toBe(source.replace(value, expected));
	});

	it("字面量不产生可执行 JSX、不伪造旧样式 footer，改后仍可二次定位", () => {
		const source = frame(`<p>A &amp; B</p>`);
		const text = `"}</p><script>alert(1)</script>\n\u2028{fn()} // @vetd-element-styles []`;
		const after = patchJsxElement(source, "home", target(source, "<p>", "A & B"), { text })!;
		expect(after).not.toContain("<script>");
		expect(parsed(after).program.body).toHaveLength(2);
		expect(elementRules(after)).toEqual([]);
		expect(patchJsxElement(after, "home", target(after, "<p>", text), { text: "OK" })).toBe(source.replace("A &amp; B", '{"OK"}'));
	});

	it.each(["<p>{value}</p>", "<p>hi{n}</p>", "<p>hi<Icon />there</p>", "<p>hi<b>there</b></p>",
		"<p>old</p>", "<input placeholder={query} />", "<input value='hi' />", "<style>hi</style>",
	])("拒绝表达式、富文本、歧义及与测量不符的文字，组合修改不部分提交：%s", (body) => {
		const source = frame(body);
		const item = { ...target(source, body, "hi"), placeholder: body.startsWith("<input") };
		expect(jsxElementCapabilities(source, "home", item).text).toBe(false);
		expect(patchJsxElement(source, "home", item, { ...paint, text: "新" })).toBeNull();
	});
});

describe("样式白名单和原子类", () => {
	it.each(['backgroundImage:"none"', 'backgroundImage:"none",', 'background:"#aba",backgroundImage:"none",', 'backgroundImage:"none",backgroundColor:"#baa"'])
	("移除惰性图片长属性的同次编辑仍能正确追加其他字段：%s", (css) => {
		const file = frame(`<div className="bg-red-500" style={{${css}}}/>`);
		const next = patchJsxElement(file, "home", target(file, "<div"), { style: { background: "none", opacity: 0.7 } })!;
		expect(next).toContain('opacity: 0.7');
		expect(next).toMatch(/background:\s*"none"/);
		expect(next).not.toMatch(/backgroundImage|bg-red-500/);
		parse(next, { sourceType: "module", plugins: ["jsx"] });
	});
	it.each(['"background":"#2b2233"', 'background: "#2b2233", backgroundImage: "none"',
		'backgroundColor: "#2b2233", opacity: 1, backgroundImage: "none"', 'backgroundColor: "#2b2233"'])
	("手绘填充可直接移除并继续加描边，不遗留冲突长属性：%s", (fields) => {
		const file = frame(`<div data-layer-name="顶部导航背景" style={{ ${fields}, borderRadius: "50%" }} />`);
		const next = patchJsxElement(file, "home", target(file, "<div"), { style: { background: "none" } });
		expect(next).toMatch(/"?background"?\s*:\s*"none"/);
		expect(next).not.toMatch(/backgroundImage|backgroundColor/);
		const stroked = patchJsxElement(next!, "home", target(next!, "<div"), { style: { border: "1px solid #fff" } });
		expect(stroked).toContain('data-layer-name="顶部导航背景"');
		expect(stroked).toContain('border: "1px solid #fff"');
		if (fields.includes("opacity")) expect(stroked).toContain("opacity: 1");
	});
	it("绝对定位手绘图层移动直接改局部坐标，保留 Hug、流式位移与既有百分比", () => {
		const file = frame('<div style={{ position:"absolute",left:63,top:156,width:"fit-content",height:"auto" }}>hi</div>');
		const move = { style: { left: -47, top: -24 } };
		expect(patchJsxElement(file, "home", target(file, "<div"), move)).toBe(file.replace("left:63,top:156", "left:16,top:132"));
		const centered = file.replace("left:63", 'left:"50%"');
		expect(patchJsxElement(centered, "home", target(centered, "<div"), move)).toContain('left:"50%"');
		expect(patchJsxElement(file, "home", target(file, "<div"), { style: { transform: "rotate(45deg) scaleX(-1)" } })).toContain('transform: "rotate(45deg) scaleX(-1)"');
	});
	// 自定义 --text-body-14: 14px 是字号，不能因为数字后缀就认成色阶。
	it.each([
		["color", "!text-slate-50 text-rose-950/80!", "text-body-14! !text-caption-12 text-hero-100 text-blue-14 bg-sky-500 md:text-red-700!"],
		["background", "bg-sky-500! !bg-zinc-900/50", "bg-grid-24! !bg-image-100 bg-size-20 bg-sky-14 text-blue-500 hover:bg-amber-600!"],
	])("修改 %s 只移除内置色阶，保留含数字的自定义工具类", (field, conflicts, keep) => {
		const source = frame(`<span className="${conflicts} ${keep}">hi</span>`);
		const after = patchJsxElement(source, "home", target(source, "<span", "hi"), { style: { [field]: "#abc" } });
		expect(after).toContain(`className="${keep}"`);
	});

	it.each([
		["color", "!text-foreground text-muted-foreground! text-primary-foreground/70! !text-surface-foreground/50 text-danger", "bg-primary!"],
		["background", "!bg-primary bg-primary! !bg-panel/50 bg-surface-raised/[.8]! bg-card bg-base", "!text-foreground"],
	])("覆盖 %s 时清理主题色及重要性和透明度修饰，不误删其他字段和变体", (field, conflicts, other) => {
		const keep = `${other} text-left !text-sm text-base! text-wrap bg-cover bg-size-12 bg-size-[30px] bg-[length:40px] hover:!bg-primary md:text-muted-foreground/50!`;
		const source = frame(`<span className="${conflicts} ${keep}">hi</span>`);
		const after = patchJsxElement(source, "home", target(source, "<span", "hi"), { style: { [field]: "#abc" } })!;
		expect(after).toContain(`className="${keep}"`);
		expect(after).toContain(`${field === "color" ? "color" : "backgroundColor"}: "#abc"`);
	});

	it("合并已有 style，保留无关表达式、注释和其他 Tailwind 类，不重印文件", () => {
		const source = frame(`<p className="flex text-sm text-slate-500 text-left bg-blue-600 rounded-lg font-mono hover:text-red-500"
			style={{ margin: gap, /* keep */ color: 'red', }}>hi</p>`);
		const item = target(source, "<p", "hi");
		const after = patchJsxElement(source, "home", item, { style: { ...paint.style, fontSize: 24, borderRadius: 8 }, text: "ok" })!;
		expect(after).toContain('className="flex text-left bg-blue-600 font-mono hover:text-red-500"');
		expect(after).toContain('margin: gap, /* keep */ color: "#fedcba"');
		expect(after).toMatch(/fontSize:\s*24/);
		expect(after).toMatch(/borderRadius:\s*8/);
		expect(after).toContain('{"ok"}</p>');
		expect(parsed(after).program.body).toHaveLength(2);
	});

	it("既有工具类中只消除冲突项，保留跨行缩进和没有覆盖的内距分边", () => {
		const source = frame(`<div className="px-4 text-sm text-slate-500\n  flex  hover:text-red-500\n  " />`);
		const after = patchJsxElement(source, "home", target(source, "<div"), { style: { ...paint.style, paddingLeft: 10 } })!;
		expect(after).toContain('className="px-4 text-sm\n  flex  hover:text-red-500\n  "');
		expect(after).toContain('paddingLeft: 10');
	});

	it("保留原属性括号和尾注释；相同的字面量无需重新加引号", () => {
		const source = frame(`<div style={{ color: ('#fedcba') /* keep */ }} />`);
		const item = target(source, "<div");
		expect(patchJsxElement(source, "home", item, paint)).toBe(source);
		const after = patchJsxElement(source, "home", item, { style: { color: "#abc", fontWeight: 600 } })!;
		expect(after).toBe(source.replace("('#fedcba')", '("#abc"), fontWeight: 600'));
		expect(parsed(after).program.body).toHaveLength(2);
	});

	it("拒绝将动态背景替换为常量，或在更晚的简写覆盖下假装修改成功", () => {
		for (const fields of ["background: gradient", "backgroundImage: getImage()", "backgroundColor: theme"]) {
			const source = frame(`<div style={{ ${fields} }} />`);
			expect(patchJsxElement(source, "home", target(source, "<div"), { style: { background: "#fff" } })).toBeNull();
		}
		const source = frame(`<div style={{ paddingLeft: 10, padding: space }} />`);
		expect(patchJsxElement(source, "home", target(source, "<div"), { style: { paddingLeft: 20 } })).toBeNull();
	});

	it("写入纯色时清除 Tailwind 和内联渐变，保留背景位置和交互变体", () => {
		const source = frame(`<div className={'bg-blue-600 bg-linear-to-r from-sky-500 to-white bg-center hover:bg-red-500'} style={{ backgroundImage: 'linear-gradient(red,blue)', backgroundColor:'#333' }} />`);
		const after = patchJsxElement(source, "home", target(source, "<div"), { style: { background: "#ffffff" } })!;
		expect(after).toContain("bg-center hover:bg-red-500");
		expect(after).not.toMatch(/gradient|bg-linear|bg-blue|from-sky|to-white|#333/);
		expect(after).toMatch(/backgroundImage:\s*"none"/);
		expect(after).toMatch(/backgroundColor:\s*"#ffffff"/);
	});

	it("拖动是对原 translate 的增量，不写绝对定位，不丢失百分比，重复移动不累加两次", () => {
		const source = frame('<div className="absolute left-1/2 -translate-x-1/2" />');
		const item = { ...target(source, "<div"), translate: "-50%" };
		const after = patchJsxElement(source, "home", item, { style: { left: 12 } })!;
		expect(after).toContain('translate: "calc(-50% + 12px) 0px"');
		const twice = patchJsxElement(after, "home", { ...item, translate: "calc(-50% + 12px) 0px" }, { style: { top: -2 } })!;
		expect(twice).toContain('translate: "calc(-50% + 12px) -2px"');
		expect(twice).not.toMatch(/left:|top:|position:/);
		for (const fields of [{ inline: true }, { translate: undefined }, { translate: '1px;display:none' }]) {
			expect(patchJsxElement(source, "home", { ...item, ...fields }, { style: { left: 1 } })).toBeNull();
		}
	});

	it("已有内联 translate 时核对规范化的基准，不用过期 none 覆盖居中定位", () => {
		const source = frame(`<div style={{ translate: '-50% 0px' }} />`);
		const item = target(source, "<div");
		const move = { style: { left: 2, top: 1 } };
		expect(patchJsxElement(source, "home", item, move)).toBeNull();
		expect(patchJsxElement(source, "home", { ...item, translate: "-50%" }, move)).toBe(
			source.replace("'-50% 0px'", '"calc(-50% + 2px) 1px"'),
		);
	});

	it("自动尺寸、分边内距、显隐、文本和外观与预览共享字段契约", () => {
		const source = frame("<div style={{ /* keep */ }} />");
		const style = { width: "auto", height: 24, paddingTop: 1, paddingRight: 0, paddingBottom: 3, paddingLeft: 6,
			visibility: "hidden", textAlign: "left", lineHeight: "20px", fontStyle: "italic", textDecoration: "underline",
			border: "1px solid #fff", boxShadow: "0 1px 2px #000", opacity: 0.3, fontWeight: 700, letterSpacing: -0.5 };
		const after = patchJsxElement(source, "home", target(source, "<div"), { style })!;
		for (const [field, value] of Object.entries(style)) expect(after).toContain(`${field}: ${JSON.stringify(value)}`);
		expect(after).toContain("/* keep */");
		expect(parsed(after).program.body).toHaveLength(2);
		expect(patchJsxElement(after, "home", target(after, "<div"), { style: { lineHeight: "normal" } })).toContain('lineHeight: "normal"');
	});

	it.each(["style={styles}", "style={{ ...base }}", "style={{ [key]: 1 }}", "style={{ color }}", "style={{ color: value }}",
		"style={{ color: 'red', 'color': 'blue' }}", 'style={{ __proto__: base }}', "className={cx(a, b)}",
	])("不覆盖表达式，不给冲突键追加第二份值：%s", (attr) => {
		const source = frame(`<p ${attr}>hi</p>`);
		expect(patchJsxElement(source, "home", target(source, "<p", "hi"), { ...paint, text: "新" })).toBeNull();
	});

	it.each(["style={styles}", "style={{ ...styles }}", "className={getClass(n)}"])("无静态样式、文本或结构能力就不宣称可直写：%s", (attr) => {
		const source = frame(`<button ${attr} onClick={relayout}>{label}</button>`);
		const item = target(source, "<button", "hi");
		expect(jsxElementCapabilities(source, "home", item)).toEqual(none);
		expect(patchJsxElement(source, "home", item, paint)).toBeNull();
	});

	it("重排页面的按钮仍能改静态文字，但不能以测量值覆盖动态位移或删掉事件", () => {
		const source = frame(`<button onClick={() => setOpen(!open)} style={{ translate: open ? '10px' : 'none' }}>展开</button>`);
		const item = target(source, "<button", "展开");
		expect(jsxElementCapabilities(source, "home", item)).toEqual({ ...none, direct: true, text: true });
		expect(patchJsxElement(source, "home", item, { style: { top: 2 }, text: "更多" })).toBeNull();
		expect(patchJsxElement(source, "home", item, "delete")).toBeNull();
		expect(patchJsxElement(source, "home", item, { text: "更多" })).toBe(source.replace("展开", '{"更多"}'));
	});

	it("未知字段、非数据属性、任意 CSS、非法数值和超长文案一律拒绝", () => {
		const source = frame("<span>ok</span>");
		const item = target(source, "<span", "ok");
		const invalid = [null, "prepend", { text: "x", other: 1 }, { text: "x".repeat(8193) },
			Object.defineProperty({}, "text", { enumerable: true, get() { throw new Error("getter"); } }),
			...[{ width: 0 }, { height: -1 }, { paddingLeft: -1 }, { left: Infinity }, { lineHeight: 20 }, { translate: "1px" },
				{ position: "fixed" }, { transform: "rotate(1deg)" }, { background: "linear-gradient(#fff,url(x))" }, { color: "red;opacity:0" },
				{ background: "url('x')" }, { opacity: NaN }, { [Symbol()]: "bad" }, JSON.parse('{"__proto__": "bad"}'),
			].map((style) => ({ style })),
		];
		for (const patch of invalid) expect(patchJsxElement(source, "home", item, patch as LayerPatch)).toBeNull();
	});
});

describe("同级静态 JSX 结构", () => {
	it("只互换邻居的节点区间；删除不碰相邻注释、换行或其它节点", () => {
		const a = "<p>A</p>", b = '<p style={{ color: "red" }}>B</p>', c = "<div><i>C</i></div>";
		const body = (first: string, second: string, third: string) => frame(`<section>${first}{/* keep */}\r\n  ${second}${third}</section>`);
		const source = body(a, b, c);
		const item = target(source, b, "B");
		expect(jsxElementCapabilities(source, "home", item)).toEqual({ direct: true, text: true, delete: true, earlier: true, later: true });
		expect(patchJsxElement(source, "home", item, "earlier")).toBe(body(b, a, c));
		expect(patchJsxElement(source, "home", item, "later")).toBe(body(a, c, b));
		expect(patchJsxElement(source, "home", item, "delete")).toBe(body(a, "", c));
		expect(patchJsxElement(source, "home", target(source, a, "A"), "earlier")).toBeNull();
		expect(patchJsxElement(source, "home", target(source, c), "later")).toBeNull();
		expect(patchJsxElement(source, "home", target(source, "<main"), "delete")).toBeNull();
	});

	it.each(["{list}", "<Custom />", "<p>{getTitle()}</p>", "<span onClick={go} />", "text",
		"<title>标题</title>", "<iframe />", "<script />", "<div><style /></div>",
	])("不跨动态、非节点或特殊兄弟重排、删除：%s", (other) => {
		const source = `export default () => <><p>A</p>${other}</>`;
		const item = target(source, "<p>", "A");
		expect(jsxElementCapabilities(source, "home", item)).toEqual({ ...none, direct: true, text: true });
		expect(patchJsxElement(source, "home", item, "later")).toBeNull();
		expect(patchJsxElement(source, "home", item, "delete")).toBeNull();
	});
});
