import { moonvyFrame } from "@shared/design/moonvyLayers";
import { describe, expect, it } from "vitest";
import {
	acceptsPatch,
	duplicateLayers,
	inspectLayerSource,
	isValidLayerPatch,
	type LayerStyle,
	normalizeLayerPatch,
	parseLayers,
	patchLayer,
	patchLayers,
} from "../src/vetd/layer-source";
import { formatFills, formatShadows, parseFills, parseShadows } from "../src/vetd/layer-style";

const box = `position:'absolute',left:-1.5,top:2,width:100,height:40`;
const shape = `<div style={{${box}}} />`;
const root = (body: string, style = `position:'relative',width:750,height:1547`) =>
	`<div style={{${style}}}>${body}</div>`;
const frame = (body: string) => `export default function Frame() { return (${root(body)}); }`;

it("混排只有一套渲染态选区，不拿局部静态图层覆盖流式内容", () => {
	const mixed = frame(shape + "<nav><button>确认</button></nav>");
	expect(inspectLayerSource(mixed)).toEqual({ layers: [], structural: false, rendered: true });
	expect(parseLayers(mixed)).toHaveLength(1);
	expect(inspectLayerSource(frame(shape))).toMatchObject({ structural: true, rendered: false });
});

it("保留格式化 JSXText 的缩进、实体前后的源码与 CRLF", () => {
	const original = frame(`<div style={{${box}}}>\r\n    确认 &amp; 继续\r\n  </div>`);
	expect(parseLayers(original)[0].text).toBe("确认 & 继续");
	const updated = patchLayer(original, 0, { text: "<保存>" });
	expect(updated).toBe(original.replace("确认 &amp; 继续", '{"\\u003c保存>"}'));
	expect(parseLayers(updated!)[0].text).toBe("<保存>");
});

it("中心旋转与翻转可回读、克隆；富文本组仅增加 transform 权限", () => {
	const transform = "rotate(15deg) scaleX(-1) scaleY(-1)";
	const group = `<div style={{${box},transformOrigin:'50% 50%'}}><span>Hi</span></div>`;
	const source = frame(group + shape);
	const style = {
		transform: "rotate(-12.5deg)",
		filter: "blur(8px)",
		backdropFilter: "none",
		mixBlendMode: "multiply",
	};
	const layer = parseLayers(source)[0];
	expect(acceptsPatch(layer, { style: { transform } })).toBe(true);
	const forbidden = {
		filter: "none",
		backdropFilter: "blur(8px)",
		mixBlendMode: "multiply",
		overflow: "hidden",
		objectFit: "fill",
	};
	for (const [key, value] of Object.entries(forbidden)) {
		expect(acceptsPatch(layer, { style: { [key]: value } })).toBe(false);
	}
	const edited = patchLayers(source, [
		{ index: 0, patch: { style: { transform } } },
		{ index: 1, patch: { style } },
	])!;
	expect(parseLayers(edited)).toMatchObject([{ kind: "group", style: { transform } }, { style }]);
	expect(parseLayers(duplicateLayers(edited, [0, 1])!).slice(2)).toMatchObject([
		{ kind: "group", style: { transform } },
		{ style },
	]);
	expect(parseLayers(patchLayer(edited, 0, { style: { transform: "none" } })!)[0].style.transform).toBe("none");
});

it("拒绝旋转根、非中心原点与未知变换，不能只因允许规范 transform 就失去静态坐标约束", () => {
	expect(parseLayers(`export default () => ${root(shape, `position:'relative',transform:'rotate(10deg)'`)}`)).toEqual(
		[],
	);
	for (const field of [
		"transformOrigin:'top left'",
		"transformOrigin:'0 0'",
		"transform:'matrix(1,0,0,1,0,0)'",
		"transform:'scale(2)'",
		"rotate:'15deg'",
		"scale:'-1'",
		"translate:'10px'",
		"WebkitTransform:'translateX(10px)'",
		"webkitTransformOrigin:'10% 10%'",
	]) {
		const source = frame(`<div style={{${box},${field}}} />` + shape);
		expect(parseLayers(source), field).toMatchObject([{ index: 1 }]);
		expect(patchLayer(source, 0, { style: { transform: "scaleX(-1)" } })).toBeNull();
	}
});

it("批量属性按同一份 DOM 下标反向改写，同一行未知占位不丢，任一非法则整批拒绝", () => {
	const text = `<div style={{${box},whiteSpace:'pre',lineHeight:'40px'}}>ok</div>`;
	const source = frame(shape + "<header />" + text);
	const a = { index: 0, patch: { style: { left: 3000, width: 27, opacity: 0.55 } } };
	const b = { index: 2, patch: { style: { height: 80 }, text: "<标题>" } };
	const after = patchLayers(source, [b, a])!;
	expect(after).toBe(patchLayer(patchLayer(source, 0, a.patch)!, 2, b.patch));
	expect(after).toContain("<header />");
	expect(parseLayers(after)[1]).toMatchObject({ text: "<标题>", style: { height: 80, lineHeight: "80px" } });
	for (const bad of [a, { ...b, index: 1 }, { ...b, index: -1 }, { index: 2, patch: { style: { background: "url(x)" } } }]) {
		expect(patchLayers(source, [a, bad])).toBeNull();
	}
	expect(patchLayers(source, [])).toBe(source);
});

function convert(...children: unknown[]) {
	return moonvyFrame({
		title: "大厅",
		width: 750,
		height: 1547,
		original: "original-1.png",
		slices: new Map([["hash", "slice-1.png"]]),
		genome: { pages: [{ type: "group", isFrame: true, children }] },
	}).source;
}

describe("月维画框", () => {
	it("月维转换出的多层叠色、径向渐变、内外阴影和四角能无损往返", () => {
		const color = { r: 35, g: 40, b: 50, alpha: 67 };
		const stops = [
			{ color, position: 0 },
			{ color, position: 0.755 },
		];
		const source = convert({
			type: "layer",
			rect: { x: 2, y: 3, w: 200, h: 100 },
			borderRadius: [1, 3, 5, 9],
			fills: [
				{ type: "gradient", gradient: { type: "linear", angle: -1.5, stops } },
				{ type: "gradient", gradient: { type: "radial", stops } },
				{ type: "color", color },
			],
			effects: [
				{ type: "shadow", color, spread: -3, blur: 2 },
				{ type: "shadow", color, inset: true },
			],
		});
		const { background, boxShadow, borderRadius } = parseLayers(source)[0].style;
		const fills = parseFills(String(background))!;
		const shadows = parseShadows(String(boxShadow))!;
		expect(fills.map((f) => f.kind)).toEqual(["solid", "radial", "linear"]);
		expect(shadows.map((s) => s.inset)).toEqual([false, true]);
		const style = { background: formatFills(fills), boxShadow: formatShadows(shadows), borderRadius };
		expect(patchLayer(source, 0, { style })).toBe(source);
	});

	it("按新转换器的真实层次读写文字、描边、切图和原图裁剪，裁剪只改外框", () => {
		const rect = { x: 306, y: 103, w: 139, h: 35 };
		const ink = { type: "color", color: { r: 51, g: 51, b: 51 } };
		const source = convert(
			{ type: "text", rect, textbox: { text: "货源大厅", fontSize: 36, align: "center" } },
			{
				type: "layer",
				_psKind: "solidColor",
				rect,
				blend: { visible: true, opacity: 0 },
				strokes: [{ fills: [ink], w: 2, align: "outside", dash: [4, 4] }],
			},
			{ type: "group", rect, slices: { base: { id: "hash" } } },
			{ type: "layer", _psKind: "pixel", rect: { x: 16, y: 23, w: 90, h: 30 } },
		);
		expect(parseLayers(source)).toMatchObject([
			{ index: 0, line: 8, kind: "text", text: "货源大厅", style: { display: "flex", fontSize: 36 } },
			{ index: 1, line: 9, kind: "shape", style: { outline: "2px dashed rgb(51,51,51)" } },
			{ index: 2, line: 10, kind: "image", style: { left: 306, width: 139 } },
			{ index: 3, line: 11, kind: "image", style: { left: 16, width: 90, overflow: "hidden" } },
		]);
		expect(patchLayer(source, 3, { style: { left: -8, width: 104 } })).toBe(
			source.replace('"left":16', '"left":-8').replace('"width":90', '"width":104'),
		);
		expect(patchLayer(source, 1, { style: { outline: "none" } })).toBe(
			source.replace("2px dashed rgb(51,51,51)", "none"),
		);
	});

	it("旧版 JSON 样式和文案按字面量局部替换；特殊字符、换行和空串可再次编辑", () => {
		const source = `export const frame = { width: 750, height: 1547, title: "货源大厅", radius: 0 };

export default function Frame() {
  return (
    <div style={{"position":"relative","width":750,"height":1547,"overflow":"hidden"}}>
      <div style={{"position":"absolute","left":306,"top":103,"width":139,"height":35,"whiteSpace":"pre","lineHeight":"35px"}}>{"货源大厅"}</div>
      <div style={{"position":"absolute","left":306,"top":103,"width":139,"height":35,"background":"rgb(51,51,51)"}} />
    </div>
  );
}
`;
		const text = `"}{boom()}<script>\n</div>\\$&$1\u2028\u2029`;
		const edited = patchLayer(source, 0, { style: { width: 145 }, text })!;
		expect(edited).toBe(
			source
				.replace('"width":139', '"width":145')
				.replace('{"货源大厅"}', () => '{"\\"}{boom()}\\u003cscript>\\n\\u003c/div>\\\\$&$1\\u2028\\u2029"}'),
		);
		expect(parseLayers(edited)).toMatchObject([
			{ index: 0, line: 6, text },
			{ index: 1, line: 7 },
		]);
		const empty = patchLayer(edited, 0, { text: "" })!;
		expect(parseLayers(empty)[0]).toMatchObject({ kind: "text", text: "" });
		expect(patchLayer(empty, 0, { text: "货源大厅", style: { width: 139 } })).toBe(source);
	});

	it("保留新旧两种富文本结构，只编辑外框位置、尺寸、显隐和透明度", () => {
		const rich = (autoResizeBox?: string) => ({
			type: "text",
			rect: { x: 20, y: 20, w: 200, h: 80 },
			textbox: {
				text: "货源大厅",
				autoResizeBox,
				segments: [
					{ start: 0, end: 2, fontSize: 20 },
					{ start: 2, end: 3, fontSize: 16 },
				],
			},
		});
		const source = convert(rich(), rich("all"));
		const layers = parseLayers(source);
		expect(layers.map((layer) => layer.kind)).toEqual(["group", "group"]);
		for (const layer of layers) {
			expect(layer).not.toHaveProperty("text");
			expect(patchLayer(source, layer.index, { text: "" })).toBeNull();
			expect(patchLayer(source, layer.index, { style: { left: 40, color: "#fff" } })).toBeNull();
		}
		const style = { left: 46, height: 54, opacity: 0.5, visibility: "hidden" };
		const edited = patchLayer(source, 1, { style })!;
		expect(parseLayers(edited)[1].style).toMatchObject(style);
		expect(edited.slice(edited.indexOf("<span>"))).toBe(source.slice(source.indexOf("<span>")));
	});

	it("未标注的原图回退不伪造成图层", () => {
		const source = convert();
		expect(source).toContain("original-1.png");
		expect(parseLayers(source)).toEqual([]);
		expect(patchLayer(source, 0, { style: { top: 0 } })).toBeNull();
	});
});

describe("静态 JSX 读写边界", () => {
	it("按直接 DOM 子元素编号，不按行号、可编辑层数或模块里的其他 JSX 编号", () => {
		const prelude = `const decoy = ${root(shape)};\r\n// ${shape}\r\n`;
		const source = prelude + frame(`<header />{/* 区隔 */}${shape}${shape}`);
		expect(parseLayers(source)).toMatchObject([
			{ index: 1, line: 3, kind: "shape", style: { left: -1.5 } },
			{ index: 2, line: 3, kind: "shape", style: { left: -1.5 } },
		]);
		expect(patchLayer(source, 2, { style: { left: 0 } })).toBe(
			prelude + frame(`<header />{/* 区隔 */}${shape}${shape.replace("-1.5", "0")}`),
		);
		for (const index of [-1, 0, 1.5, 3, NaN]) expect(patchLayer(source, index, {})).toBeNull();
		expect(patchLayer(source, 1, {})).toBe(source);
		expect(patchLayer(source, 2, { style: { left: -1.5 } })).toBe(source);
		expect(patchLayer(source, 2, { text: "", style: { left: 1 } })).toBeNull();
	});

	it("保留属性、注释、尾逗号和未知样式；原生 JSX 文本按实体解码再安全改写", () => {
		const body = `<span data-name="&quot;" style={{${box}, /* note */ '--a': 'x', opacity: (.5),}}>A &amp; B</span>`;
		const source = `export default () => (${root(body)})`;
		expect(parseLayers(source)[0]).toMatchObject({ text: "A & B", style: { "--a": "x", opacity: 0.5 } });
		const edited = patchLayer(source, 0, { text: "<tag>", style: { opacity: 0, color: "#abc" } })!;
		expect(edited).toContain(`data-name="&quot;"`);
		expect(edited).toContain(`/* note */ '--a': 'x', opacity: (0)`);
		expect(parseLayers(edited)[0]).toMatchObject({
			text: "<tag>",
			style: { "--a": "x", opacity: 0, color: "#abc" },
		});
	});

	it("拒绝非静态默认导出、歧义原点、动态根子节点和语法错误", () => {
		for (const source of [
			frame(shape).slice(0, -3),
			frame(shape).replace("export default ", ""),
			`const Main = () => ${root(shape)}; export default Main;`,
			`export default function() { if (a) return null; return ${root(shape)}; }`,
			`export default () => ${root(shape, "position:'static'")}`,
			`export default () => ${root(shape, "position:'relative',top:3")}`,
			`export default () => ${root(shape, "position:'relative',transform:'scale(2)'")}`,
			frame(shape).replace("<div ", "<div {...props} "),
			frame(shape).replace("<div ", "<div style={{}} "),
			frame(`{show && <div />}${shape}`),
			frame(`${shape}<Other />`),
			frame(`<><div /></>${shape}`),
		]) {
			expect(parseLayers(source), source).toEqual([]);
			expect(patchLayer(source, 0, { style: { width: 80 } }), source).toBeNull();
		}
	});

	it("跳过样式来源不明、重复键、非绝对、动态子树；静态兄弟索引不变", () => {
		for (const unsafe of [
			`<div {...props} style={{${box}}} />`,
			`<div style={{${box}}} style={other} />`,
			`<div style={{...base,${box}}} />`,
			`<div style={{${box},'left':3}} />`,
			`<div style={{${box},inset:0}} />`,
			`<div style={{${box},transform:'translateX(2px)'}} />`,
			`<div style={{${box},[key]:2}} />`,
			`<div style={{${box},color:getColor()}} />`,
			`<div style={{${box}}}>{text}</div>`,
			`<div style={{${box}}}><span>{get()}</span></div>`,
			shape.replace("-1.5", "left"),
			shape.replace("-1.5", "1+2"),
			shape.replace("-1.5", "'1px'"),
			shape.replace("40", "0"),
			shape.replace("40", "1e999"),
			shape.replace("absolute", "fixed"),
		]) {
			const source = frame(unsafe + shape);
			expect(parseLayers(source), unsafe).toMatchObject([{ index: 1 }]);
			expect(patchLayer(source, 0, { style: { top: 1 } }), unsafe).toBeNull();
		}
	});
});

describe("预览和写回使用同一套字段约束", () => {
	it("月维单行文字按 flex 锚点对齐，高度仅联动原本贴合文本框的行高；写回幂等", () => {
		const source = convert({
			type: "text",
			rect: { x: 1, y: 2, w: 140, h: 40 },
			textbox: { text: "文字", autoResizeBox: "all" },
		});
		const layer = parseLayers(source)[0];
		const patch = { style: { textAlign: "right", height: 54 }, text: "新文字" };
		const expected = {
			style: { ...patch.style, justifyContent: "flex-end", lineHeight: "54px" },
			text: patch.text,
		};
		expect(normalizeLayerPatch(layer, patch)).toEqual(expected);
		expect(normalizeLayerPatch(layer, expected)).toEqual(expected);
		expect(patch.style).toEqual({ textAlign: "right", height: 54 });
		const changed = patchLayer(source, 0, patch)!;
		expect(parseLayers(changed)[0]).toMatchObject(expected);
		expect(patchLayer(changed, 0, patch)).toBe(changed);
		for (const lineHeight of [1, "normal", "36px"]) {
			const custom = patchLayer(source, 0, { style: { height: 60, lineHeight } })!;
			expect(parseLayers(patchLayer(custom, 0, patch)!)[0].style.lineHeight).toBe(lineHeight);
		}
	});

	it.each(["本次插入", "先前已插入"])("月维 flex 文字%s换行后仍联动对齐，不联动行高", (when) => {
		const original = convert({
			type: "text",
			rect: { x: 1, y: 2, w: 140, h: 40 },
			textbox: { text: "文字", autoResizeBox: "all" },
		});
		const text = "文\n字";
		const source = when === "本次插入" ? original : patchLayer(original, 0, { text })!;
		const style = { textAlign: "right", height: 80 };
		const patch = when === "本次插入" ? { style, text } : { style };
		const aligned = { ...style, justifyContent: "flex-end" };
		expect(normalizeLayerPatch(parseLayers(source)[0], patch).style).toEqual(aligned);
		expect(parseLayers(patchLayer(source, 0, patch)!)[0]).toMatchObject({
			text,
			style: { ...aligned, lineHeight: "40px" },
		});
	});

	it("边框补 border-box，外描边不补；旧版单行 pre 文本改对齐不加 flex 属性", () => {
		const source = frame(`<div style={{${box},whiteSpace:'pre',lineHeight:'40px'}}>{"Hi"}</div>`);
		const patch = { style: { border: "1px solid #345", height: 52, textAlign: "center" } };
		const edited = patchLayer(source, 0, patch)!;
		expect(parseLayers(edited)[0].style).toMatchObject({
			...patch.style,
			lineHeight: "52px",
			boxSizing: "border-box",
		});
		expect(edited).not.toContain("justifyContent");
		expect(patchLayer(source, 0, { style: { outline: "none" } })).not.toContain("boxSizing");
	});

	it("不联动普通文本和多行文本的行高", () => {
		for (const body of [
			`<div style={{${box},lineHeight:'40px'}}>{"Hi"}</div>`,
			`<div style={{${box},lineHeight:'40px',whiteSpace:'pre-wrap'}}>{"Hi"}</div>`,
			`<div style={{${box},lineHeight:'40px',whiteSpace:'pre'}}>{"Hi\\nthere"}</div>`,
		]) {
			const patch = { style: { height: 52, textAlign: "center" } };
			expect(normalizeLayerPatch(parseLayers(frame(body))[0], patch)).toEqual(patch);
		}
	});

	it("可写回渐变、阴影、四角和字体属性，不放宽其他 CSS 语法", () => {
		const source = frame(shape);
		const style = {
			background: `linear-gradient(-90deg,${Array(24).fill("rgba(12, 34, 56, .75)").join(",")}),radial-gradient(circle,#fff,#000)`,
			boxShadow: "inset 0px 1px 6px -2px rgba(12,14,20,.2),-2px 1px 0px 0px #1234",
			borderRadius: "4px 0px 8.5px 3px",
			letterSpacing: -0.4,
			fontStyle: "italic",
			textTransform: "uppercase",
			textDecoration: "line-through",
			lineHeight: 1.25,
		};
		expect(isValidLayerPatch({ style })).toBe(true);
		expect(parseLayers(patchLayer(source, 0, { style })!)[0].style).toMatchObject(style);
		expect(
			isValidLayerPatch({
				style: {
					borderRadius: "50%",
					lineHeight: "normal",
					textTransform: "capitalize",
					textDecoration: "none",
					fontStyle: "normal",
				},
			}),
		).toBe(true);
		const invalid: LayerStyle[] = [
			{ background: "linear-gradient(#eef,url(test))" },
			{ boxShadow: "0 0 var(--color)" },
			{ boxShadow: "0 0 -1px #fff" },
			{ borderRadius: "4px -1px 2px 3px" },
			{ borderRadius: "55%" },
			{ letterSpacing: "3px" },
			{ lineHeight: -1 },
			{ lineHeight: "-1px" },
			{ lineHeight: "1.2" },
			{ fontStyle: "oblique" },
			{ boxSizing: "content-box" },
			{ textDecoration: "blink" },
			{ textTransform: "inherit" },
			{ justifyContent: "space-evenly!important" },
			{ backgroundImage: "linear-gradient(#fff,#000)" },
		];
		for (const bad of invalid) expect(patchLayer(source, 0, { style: bad }), JSON.stringify(bad)).toBeNull();
	});

	it("不能借隐藏属性或取值器绕过样式校验", () => {
		const hidden = Object.defineProperty({}, "style", { value: { position: "fixed" } });
		const dynamic = {
			get style(): LayerStyle {
				throw new Error("不应读取动态样式");
			},
		};
		for (const patch of [hidden, dynamic]) {
			expect(isValidLayerPatch(patch)).toBe(false);
			expect(patchLayer(frame(shape), 0, patch)).toBeNull();
		}
	});

	it("支持月维颜色、描边及文本样式，新增键不妨碍下一次改写", () => {
		const style = {
			left: -100000,
			top: 0,
			width: 0.5,
			height: 100000,
			borderRadius: 0,
			opacity: 1,
			visibility: "visible",
			color: "#FFF8",
			background: "rgba(210, 231, 255, .5)",
			border: "0.5px dotted #ff0000",
			outline: "2px dashed rgb(51,51,51)",
			fontFamily: '"思源 黑体", sans-serif',
			fontSize: 18,
			fontWeight: 1000,
			textAlign: "justify",
		};
		const source = frame(`<div style={{${box}}}>{/* 保留 */ '原文'}</div>`);
		expect(isValidLayerPatch({ style, text: "" })).toBe(true);
		const edited = patchLayer(source, 0, { style, text: "新文" })!;
		expect(edited).toContain(`{/* 保留 */ "新文"}`);
		expect(parseLayers(edited)[0]).toMatchObject({ style, text: "新文" });
		const next = { visibility: "hidden", border: "2px solid #12345678", outline: "none" };
		expect(parseLayers(patchLayer(edited, 0, { style: next })!)[0].style).toMatchObject(next);
	});

	it("非法字段、越界数值、颜色及 CSS 注入使整次写回失败", () => {
		const source = frame(shape);
		const invalid: LayerStyle[] = [
			{ position: "absolute" },
			{ visibility: "collapse" },
			{ display: "none" },
			{ left: "2" },
			{ top: -100001 },
			{ left: Infinity },
			{ width: NaN },
			{ height: -1 },
			{ width: 0 },
			{ opacity: 1.1 },
			{ opacity: -0.1 },
			{ borderRadius: -1 },
			{ fontWeight: 1001 },
			{ fontSize: 0 },
			{ color: "#12345" },
			{ color: "rgb(256,2,3)" },
			{ background: "rgba(0,0,0,2)" },
			{ background: "url(https://example.test)" },
			{ border: "2px double #fff" },
			{ outline: "none; color:red" },
			{ fontFamily: "var(--remote)" },
			{ fontFamily: " " },
			{ textAlign: "auto" },
			{ constructor: "x" },
		];
		for (const style of invalid) {
			const patch = { style: { top: 5, ...style } };
			expect(isValidLayerPatch(patch), JSON.stringify(style)).toBe(false);
			expect(patchLayer(source, 0, patch), JSON.stringify(style)).toBeNull();
		}
		for (const patch of [null, 7, [], { style: [] }, { style: null }, { text: 4 }, { meta: {} }]) {
			expect(isValidLayerPatch(patch)).toBe(false);
		}
	});
});
