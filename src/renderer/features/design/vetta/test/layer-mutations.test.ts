import { moonvyFrame } from "@shared/design/moonvyLayers";
import { describe, expect, it } from "vitest";
import {
	canEditLayerStructure,
	deleteLayers,
	duplicateLayers,
	insertLayer,
	layerOrder,
	type LayerSpec,
	parseLayers,
	pasteLayers,
	patchLayer,
	renameLayer,
	reorderLayer,
} from "../src/vetd/layer-source";

const geometry = `position:'absolute',left:-2,top:3,width:80,height:20`;
const text = (label: string, css = "") => `<div style={{${geometry}${css}}}>{"${label}"}</div>`;
const root = `style={{position:'relative',width:400,height:240}}`;
const meta = `export const frame = { width: 400, height: 240, title: '示例' };`;
const frame = (body = "") => `${meta}\nexport default function Frame(){return <div ${root}>${body}</div>}`;
const spec: LayerSpec = { kind: "rect", left: 1, top: -4, width: 60, height: 22 };
const asset = `assets/image-${"ab".repeat(32)}-2.png`;
const image = (id: string) => `<img src={${id}} alt="" style={{${geometry},maxWidth:'none'}} />`;
const labels = (source: string) => parseLayers(source).map((layer) => layer.text);
const visual = (source: string) => layerOrder(parseLayers(source)).map((layer) => layer.text);

describe("静态根和结构边界", () => {
	it("空 relative 根包括自闭合形式，允许从零新建和删除到空", () => {
		for (const source of [frame(), `export default () => <div ${root} />`]) {
			expect(canEditLayerStructure(source)).toBe(true);
			const one = insertLayer(source, spec)!;
			expect(parseLayers(one)).toMatchObject([
				{ kind: "shape", style: { left: 1, top: -4, width: 60, height: 22 } },
			]);
			const empty = deleteLayers(one, [0])!;
			expect(parseLayers(empty)).toEqual([]);
			expect(canEditLayerStructure(empty)).toBe(true);
			expect(parseLayers(insertLayer(empty, { ...spec, kind: "text", text: "" })!)[0].text).toBe("");
		}
	});

	it("只替换自闭合根的斜杠，不误删闭合符前的空白或注释", () => {
		const source = `export default () => <div ${root} / /* keep / */ >`;
		const next = insertLayer(source, spec)!;
		expect(next).toContain("/* keep / */");
		expect(parseLayers(next)).toHaveLength(1);
	});

	it("部分可编辑根、动态节点、非静态 zIndex 和原图回退不触发结构写入", () => {
		const first = text("a");
		for (const source of [
			frame(first + "<header />"),
			frame(first + "{cond && <div/>}"),
			frame(first + "<Other/>"),
			frame(first + `<div style={{${geometry}}}>{value}</div>`),
			frame(first + text("b", ",zIndex:'var(--x)'")),
			frame(first + text("b", ",zIndex:1.5")),
			frame(first + `<div style={{...x,${geometry}}}/>`),
			frame(`<img src={image0} style={{width:400,height:240}} />`),
			frame().replace("relative", "static"),
			"broken {",
		]) {
			expect(canEditLayerStructure(source), source).toBe(false);
			expect(insertLayer(source, spec)).toBeNull();
			expect(deleteLayers(source, [0])).toBeNull();
			expect(duplicateLayers(source, [0])).toBeNull();
			expect(reorderLayer(source, 0, 1)).toBeNull();
			expect(renameLayer(source, 0, "a")).toBeNull();
			expect(pasteLayers(frame(), source, [0])).toBeNull();
			expect(pasteLayers(source, frame(first), [0])).toBeNull();
		}
	});

	it("拒绝脏 spec、越界下标、部分命中、重复选择或偏移溢出", () => {
		const source = frame(text("a"));
		for (const bad of [
			{ width: 0 },
			{ height: NaN },
			{ left: Infinity },
			{ top: -100001 },
			{ kind: "script" },
			{ src: "https://example.test" },
			{ style: { position: "fixed" } },
			{ kind: "image" },
			{ kind: "text", text: 3 },
		]) {
			expect(insertLayer(source, { ...spec, ...bad } as LayerSpec)).toBeNull();
		}
		for (const bad of [-1, 0.1, NaN, 2]) {
			expect(insertLayer(source, spec, bad)).toBeNull();
			expect(renameLayer(source, bad, "x")).toBeNull();
			expect(reorderLayer(source, bad, 0)).toBeNull();
			expect(reorderLayer(source, 0, bad)).toBeNull();
		}
		for (const indices of [[], [0, 0], [0, 1], [NaN], [-1], [0.5], new Array<number>(1)]) {
			expect(duplicateLayers(source, indices)).toBeNull();
			expect(deleteLayers(source, indices)).toBeNull();
			expect(pasteLayers(frame(), source, indices)).toBeNull();
		}
		expect(duplicateLayers(source, [0], { x: -100000, y: 0 })).toBeNull();
		expect(pasteLayers(frame(), source, [0], { x: 0, y: Infinity })).toBeNull();
	});
});

describe("局部插入、命名和删除", () => {
	it("矩形、椭圆、线、文本按 DOM 槽位插入，文本始终是可编辑纯字面量", () => {
		const source = frame(text("before") + text("after"));
		const value = `"}{boom()}<img src=x />\n\u2028\\$&`;
		const inserted = insertLayer(source, { ...spec, kind: "text", text: value }, 1)!;
		expect(labels(inserted)).toEqual(["before", value, "after"]);
		expect(inserted).not.toContain("<img");
		expect(labels(patchLayer(inserted, 1, { text: "edited" })!)).toEqual(["before", "edited", "after"]);
		const ellipse = insertLayer(source, { ...spec, kind: "ellipse" }, 0)!;
		expect(parseLayers(ellipse)[0].style.borderRadius).toBe("50%");
		const line = parseLayers(insertLayer(source, { ...spec, kind: "line", height: 1 })!)[2];
		expect(line).toMatchObject({ kind: "shape", style: { width: 60, height: 1 } });
		expect(line.style.background).toBeTruthy();
	});

	it("支持 textSizing 的 hug 自动宽度与 wrap 固定宽换行，并拒绝非法或非文本用法", () => {
		const source = frame();
		const hug = insertLayer(source, { ...spec, kind: "text", text: "你好", textSizing: "hug" })!;
		expect(hug).toContain('"width":"fit-content"');
		expect(hug).toContain('"height":"auto"');
		expect(hug).toContain('"lineHeight":"22px"');
		expect(hug).toContain('"whiteSpace":"pre"');
		expect(hug).toContain('"overflowWrap":"normal"');
		expect(hug).toContain('{"你好"}');

		const wrap = insertLayer(source, { ...spec, kind: "text", width: 120, text: "折行文本", textSizing: "wrap" })!;
		expect(wrap).toContain('"width":120');
		expect(wrap).toContain('"height":"auto"');
		expect(wrap).toContain('"lineHeight":"22px"');
		expect(wrap).toContain('"whiteSpace":"pre-wrap"');
		expect(wrap).toContain('"overflowWrap":"anywhere"');

		expect(insertLayer(source, { ...spec, kind: "rect", textSizing: "hug" })).toBeNull();
		expect(insertLayer(source, { ...spec, kind: "text", textSizing: "fixed" as unknown as "hug" })).toBeNull();
	});

	it("同一行按索引改名；兼容 JSX 属性和表达式原值，转义后保留其他属性", () => {
		const name = `图层 "{x}<script>\n$&`;
		for (const attr of ["", ` data-layer-name="A &amp; B"`, ` data-layer-name={"old"}`]) {
			const body = `<div${attr} data-extra="keep" style={{${geometry}}} />`;
			const source = frame(body + body);
			const next = renameLayer(source, 1, name)!;
			expect(next).toContain(body);
			expect(next.split('data-extra="keep"')).toHaveLength(3);
			expect(next).not.toContain("<script>");
			expect(parseLayers(next)[1].name).toBe(name);
			expect(renameLayer(next, 1, name)).toBe(next);
			expect(renameLayer(source, 0, "x".repeat(129))).toBeNull();
		}
	});

	it("按原 DOM 下标批删，不碰帧元数据、注释、其它 JSX 或 CRLF", () => {
		const before = `const decoy = ${text("a")};\r\n`;
		const body = `\r\n  ${text("a")}\r\n  {/* keep */}${text("b")}\r\n  ${text("c")}\r\n`;
		const source = before + frame(body).replace(`${meta}\n`, `${meta}\r\n`);
		const next = deleteLayers(source, [2, 0])!;
		expect(next).toBe(source.replace(`  ${text("a")}\r\n`, "").replace(`  ${text("c")}\r\n`, ""));
		const again = insertLayer(source, spec, 0)!;
		expect(again.replaceAll("\r\n", "")).not.toContain("\n");
		expect(again).toContain(`\r\n  ${text("a")}\r\n`);
	});
});

describe("DOM 索引与视觉顺序", () => {
	const source = frame(text("a", ",zIndex:9") + text("b") + text("c", ",zIndex:'-2'") + text("d", ",zIndex:'9'"));
	it("按 zIndex 再按原始 DOM 序号排序，重排到原目标视觉槽位，规范化显式 zIndex", () => {
		const layers = parseLayers(source);
		expect(layerOrder([...layers].reverse()).map((item) => item.text)).toEqual(["c", "b", "a", "d"]);
		const next = reorderLayer(source, 2, 0)!;
		expect(labels(next)).toEqual(["b", "a", "c", "d"]);
		expect(visual(next)).toEqual(labels(next));
		expect(parseLayers(next).map((item) => item.style.zIndex)).toEqual([0, 1, 2, 3]);
		expect(visual(reorderLayer(source, 3, 2)!)).toEqual(["d", "c", "b", "a"]);
		expect(reorderLayer(source, 2, 2)).toBe(source);
		expect(patchLayer(source, 0, { style: { zIndex: 10 } })).toBeNull();
	});

	it("没有显式层级只交换目标 JSX，保留相邻注释和原有排版", () => {
		const a = text("a");
		const b = text("b");
		expect(reorderLayer(frame(a + "{/* gap */}" + b), 1, 0)).toBe(frame(b + "{/* gap */}" + a));
	});

	it("新增和批复制默认追加到顶层，已有层 DOM 不变，克隆顺序与选择顺序无关", () => {
		const next = duplicateLayers(source, [0, 2])!;
		expect(labels(next)).toEqual(["a", "b", "c", "d", "c", "a"]);
		expect(visual(next)).toEqual(["c", "b", "a", "d", "c", "a"]);
		expect(parseLayers(next)[4].style).toMatchObject({ left: 14, top: 19 });
		expect(next).toContain(
			text("a", ",zIndex:9") + text("b") + text("c", ",zIndex:'-2'") + text("d", ",zIndex:'9'"),
		);
		const inserted = insertLayer(source, { ...spec, kind: "text", text: "new" })!;
		expect(visual(inserted)).toEqual(["c", "b", "a", "d", "new"]);
		expect(visual(pasteLayers(frame(text("dest")), source, [1, 2])!)).toEqual(["dest", "c", "b"]);
	});
});

describe("本地静态图片与跨帧粘贴", () => {
	it("函数表达式同名绑定遮蔽 import 时，不能把函数当成图片，也不能给新图复用被遮蔽的别名", () => {
		const source = (body: string) => `import hero from "../assets/moonvy-1.png";
export default (function hero(){return <div ${root}>${body}</div>});`;
		expect(pasteLayers(frame(), source(image("hero")), [0])).toBeNull();
		const next = insertLayer(source(""), { ...spec, kind: "image", asset: "assets/moonvy-1.png" })!;
		expect(next).not.toContain("src={hero}");
		expect(parseLayers(next)[0].kind).toBe("image");
	});

	it("复用目标已有的导入，新增时不与现有标识符冲突，拒绝任意路径", () => {
		const source = `const image0 = 1;\r\n${frame().replaceAll("\n", "\r\n")}`;
		const added = insertLayer(source, { ...spec, kind: "image", asset })!;
		expect(parseLayers(added)[0].kind).toBe("image");
		expect(added).not.toContain("src={image0}");
		expect(added).toContain(`from "../${asset}"`);
		expect(added.replaceAll("\r\n", "")).not.toContain("\n");
		const again = insertLayer(added, { ...spec, kind: "image", asset })!;
		expect(again.split(`../${asset}`)).toHaveLength(2);
		expect(parseLayers(again)).toHaveLength(2);
		for (const bad of [
			"image.png",
			"assets/image-abc.png",
			`../${asset}`,
			`/${asset}`,
			`https://example/${asset}`,
			"assets/../secret.png",
			"assets/..\\secret.png",
			"assets/moonvy-a.svg",
			"assets/moonvy-x.png?raw",
			"assets/moonvy-%2e.png",
			'assets/moonvy-x".png',
		]) {
			expect(insertLayer(source, { ...spec, kind: "image", asset: bad }), bad).toBeNull();
		}
	});

	it("月维外层裁剪和富文本原样保留，跨帧仅映射必要的安全图片导入", () => {
		const { source } = moonvyFrame({
			title: "source",
			width: 400,
			height: 240,
			original: "moonvy-1.png",
			slices: new Map([["a", "moonvy-2.png"]]),
			genome: {
				pages: [
					{ type: "layer", _psKind: "pixel", rect: { x: 10, y: 11, w: 20, h: 21 } },
					{
						type: "text",
						rect: { x: 100, y: 10, w: 100, h: 40 },
						textbox: {
							text: "标题",
							segments: [
								{ start: 0, end: 1 },
								{ start: 1, end: 2 },
							],
						},
					},
					{ type: "group", rect: { x: 5, y: 12, w: 50, h: 80 }, slices: { base: { id: "a" } } },
				],
			},
		});
		const copy = duplicateLayers(source, [0])!;
		expect(copy.split('from "../assets/moonvy-1.png"')).toHaveLength(2);
		expect(copy.split('"left":-10,"top":-11')).toHaveLength(3);
		const target = `import image0 from "../assets/moonvy-7.png";\nimport hero from "../assets/moonvy-1.png";\n${frame(image("image0"))}`;
		const pasted = pasteLayers(target, source, [1, 0], { x: 5, y: -1 })!;
		expect(pasted).not.toContain("moonvy-2");
		expect(pasted).toContain("<img src={hero}");
		expect(pasted).toContain('"left":-10,"top":-11');
		expect(pasted).toContain("<span");
		expect(parseLayers(pasted)).toMatchObject([
			{ kind: "image" },
			{ kind: "image", style: { left: 15, top: 10 } },
			{ kind: "group" },
		]);
	});

	it("同名不同图片建立新别名；只改 img src，不改文本和原有节点", () => {
		const source = `import image0 from '../assets/moonvy-1.png';\n${frame(image("image0") + text("image0"))}`;
		const dest = `import image0 from '../assets/moonvy-2.png';\n${frame(image("image0"))}`;
		const pasted = pasteLayers(dest, source, [0, 1], { x: 0, y: 0 })!;
		expect(pasted).toContain(image("image0"));
		expect(pasted).toContain(text("image0"));
		expect(pasted.match(/src=\{image0\}/g)).toHaveLength(1);
		expect(pasted).toContain('from "../assets/moonvy-1.png"');
		expect(canEditLayerStructure(pasted)).toBe(true);
	});

	it("不能跨帧引入模块语句、未解析绑定、外链、任意 DOM 标签或未知样式", () => {
		for (const bad of [
			frame(image("missing")),
			`const src = read(); ${frame(image("src"))}`,
			`import src from "../assets/../../secret.png"; ${frame(image("src"))}`,
			`import src from "https://example.test/x.png"; ${frame(image("src"))}`,
			`import type src from "../assets/moonvy-1.png"; ${frame(image("src"))}`,
			frame(image("src").replace("{src}", '"https://example.test/x.png"')),
			frame(`<iframe src="https://example.test/" style={{${geometry}}} />`),
			frame(`<div style={{${geometry}}}><span style={{background:'url(test)'}}>text</span></div>`),
			frame(`<div onLoad="run" style={{${geometry}}} />`),
			frame(text("x", ",'--x':'url(a)'")),
		])
			expect(pasteLayers(frame(), bad, [0]), bad).toBeNull();
		const pasted = pasteLayers(frame(), `run(); ${frame(text("safe"))}`, [0])!;
		expect(labels(pasted)).toEqual(["safe"]);
		expect(pasted).not.toContain("run()");
	});
});
