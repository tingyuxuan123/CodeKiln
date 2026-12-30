import { describe, expect, it } from "vitest";
import { ENGINE_FILES } from "../src/engine/engine-files";
import { formatFills, formatShadows, parseFills, parseShadows, parseStroke, formatTransform, parseTransform, validStyle } from "../src/vetd/layer-style";

it("颜色接受透明和有界 CSS Color 4 数值，不接受变量、外链或嵌套表达式", () => {
	for (const color of ["transparent", "rgba(12,\t34,56,0.5)", "rgb(0 128 255 / 0.5)", "rgba(10% 20% 30%/25%)", "hsl(245deg 60% 50%)", "oklch(62.3% 0.214 259.815)", "oklab(.7 -.1 0 / 40%)", "lab(38.5 3 -6)", "lch(45% 60 180)", "color(srgb 1 0 .5 / .6)", "color(display-p3 1 0 0)"]) {
		expect(validStyle("color", color), color).toBe(true);
		expect(parseFills(color)).toEqual([{ kind: "solid", color }]);
	}
	for (const bad of ["transparent; display:none", "rgb(0 0 256)", "rgb(0 0 0 / 120%)", "rgb(0 0 0 / -.2)", "rgb(1, 2 3)", "rgb(0 0 0 / 1 / 1)", "rgb(0 0 0) !important", "oklch(100% -1 220)", "oklab(200% 0 0)", "lab(100% var(--a) 0)", "color(--custom 1 0 1)", "color(srgb 1 2)", "url(file)", "color(srgb 1 0 0);background:url(x)", "rgb(1 2 calc(3))"]) {
		expect(validStyle("color", bad), bad).toBe(false);
	}
});

it("测量兼容浏览器将颜色置前、inset 置后的阴影序列化", () => {
	const css = "rgba(0, 0, 0, 0.2) 0px 2px 6px 0px inset";
	expect(parseShadows(css)?.[0]).toEqual({ inset: true, color: "rgba(0, 0, 0, 0.2)", x: 0, y: 2, blur: 6, spread: 0 });
	expect(formatShadows(parseShadows(css)!)).toBe(css);
});

it("parses editable strokes with exactly the border and outline whitelist, except explicit removal", () => {
	const css = ".5px  dotted rgba(1, 2, 3, .25)";
	expect(parseStroke(css)).toEqual({ width: 0.5, kind: "dotted", color: "rgba(1, 2, 3, .25)" });
	for (const input of [css, "0px solid #fff", "4px dashed #1234", "5px hidden #aaa", "100001px solid #fff", "2px solid url(a)", "1px solid var(--x)", "1px dotted expression(0)", "-1px solid #123", 4, undefined]) {
		for (const key of ["outline", "border"]) expect(validStyle(key, input)).toBe(parseStroke(input) !== null);
	}
	expect(validStyle("border", "none")).toBe(true);
	expect(parseStroke("none")).toBeNull();
});

it("只接受规范顺序的旋转和翻转，不执行未知函数、重复参数或单位换算", () => {
	for (const css of ["none", "scaleX(-1)", "scaleY(-1)", "rotate(-18.25deg)", "rotate(45deg) scaleX(-1) scaleY(-1)", "scaleX(-1) scaleY(-1)"]) {
		expect(validStyle("transform", css), css).toBe(true);
		expect(formatTransform(parseTransform(css)!)).toBe(css);
	}
	expect(parseTransform("rotate(-12deg) scaleY(-1)")).toEqual({ angle: -12, flipX: false, flipY: true });
	for (const css of ["", " ", "scaleX(1)", "scale(-1)", "scaleY(-1) scaleX(-1)", "rotate(5rad)", "rotate(1deg) rotate(1deg)", "rotate(4deg)scaleX(-1)", "rotate(2deg) url(x)", "translate(0)", "rotate(100001deg)", "rotate(1e4deg)", "scaleY(-1)\n", "none;position:fixed"]) {
		expect(parseTransform(css), css).toBeNull();
	}
	expect(formatTransform({ angle: NaN, flipX: false, flipY: false })).toBe("");
});

it("效果只接受独立的有界模糊及混合、溢出和图片适配枚举", () => {
	for (const [key, choices] of Object.entries({ filter: ["blur(2.5px)", "none"], backdropFilter: ["blur(0px)", "none"], mixBlendMode: ["normal", "multiply", "soft-light"], overflow: ["visible", "hidden"], objectFit: ["cover", "contain", "fill"] })) {
		for (const value of choices) expect(validStyle(key, value)).toBe(true);
		for (const bad of [0, "initial", "var(--x)", "expression(x)", "url(image)", "blur(-1px)", "blur(99999px)", "blur(5px) blur(4px)", "blur(5px);color:red", "cover\n", "scroll", "unset"]) expect(validStyle(key, bad), `${key}: ${bad}`).toBe(false);
	}
});

it("独立 engine 模板物化与编辑器共用的校验模块", () => {
	expect(ENGINE_FILES["src/layer-style.ts"]).toContain("validStyle");
});

it("非法 UI 草稿格式化成不可写的空串，不能静默清空原有列表", () => {
	expect(formatFills([{ kind: "solid", color: "url(test)" }])).toBe("");
	expect(
		formatFills([
			{
				kind: "radial",
				angle: NaN,
				stops: [
					{ color: "#abc", position: 10 },
					{ color: "#def", position: 100 },
				],
			},
		]),
	).toBe("");
	expect(formatFills([{ kind: "linear", angle: 12, stops: [] }])).toBe("");
	expect(formatShadows([{ inset: true, x: NaN, y: 0, blur: 1, spread: 0, color: "#111" }])).toBe("");
});

describe("图层填充", () => {
	it("混合列表保留未编辑元素及其周围空格", () => {
		const css = "linear-gradient(#abc, #def),  radial-gradient(circle, #111, #222) , #abc";
		const fills = parseFills(css)!;
		expect(formatFills(fills)).toBe(css);
		fills[0] = { kind: "solid", color: "#bbb" };
		expect(formatFills(fills)).toBe(css.replace("linear-gradient(#abc, #def)", "linear-gradient(#bbb,#bbb)"));
	});

	it("按月维顺序保留叠色、重复层、带小数的角度和 rgba 参数", () => {
		const solid = "linear-gradient(rgba(1,2,3,0.25),rgba(1,2,3,0.25))";
		const linear = "linear-gradient(-25.4deg, rgba(1, 2, 3, .5) 0%,#eee 86.5%)";
		const radial = "radial-gradient(circle,#1234 0%,rgb(3,4,5) 100%)";
		const css = [solid, solid, linear, radial, "#fff"].join(",");
		const fills = parseFills(css)!;
		expect(fills).toEqual([
			{ kind: "solid", color: "rgba(1,2,3,0.25)" },
			{ kind: "solid", color: "rgba(1,2,3,0.25)" },
			{
				kind: "linear",
				angle: -25.4,
				stops: [
					{ color: "rgba(1, 2, 3, .5)", position: 0 },
					{ color: "#eee", position: 86.5 },
				],
			},
			{
				kind: "radial",
				angle: 0,
				stops: [
					{ color: "#1234", position: 0 },
					{ color: "rgb(3,4,5)", position: 100 },
				],
			},
			{ kind: "solid", color: "#fff" },
		]);
		expect(formatFills(fills)).toBe(css);
		fills[1] = { kind: "solid", color: "#1234" };
		expect(formatFills(fills)).toBe([solid, "linear-gradient(#1234,#1234)", linear, radial, "#fff"].join(","));
		expect(formatFills([fills[0]])).toBe("rgba(1,2,3,0.25)");
	});

	it("缺省角度、圆形渐变和区间内缺失色标可编辑；只重写修改的层", () => {
		const linear = "linear-gradient(#000, #fff, #fae 80%, #123)";
		const radial = "radial-gradient(#aad, #bbe)";
		const fills = parseFills(`${linear},${radial}`)!;
		expect(fills[0]).toMatchObject({
			kind: "linear",
			angle: 180,
			stops: [{ position: 0 }, { position: 40 }, { position: 80 }, { position: 100 }],
		});
		expect(fills[1]).toMatchObject({ kind: "radial", angle: 0 });
		if (fills[0].kind !== "linear") throw new Error("expected linear");
		fills[0].stops[2].position = 90;
		expect(formatFills(fills)).toBe(`linear-gradient(180deg,#000 0%,#fff 40%,#fae 90%,#123 100%),${radial}`);
		expect(parseFills(formatFills([]))).toEqual([]);
	});

	it("拒绝残缺、不合法、越界和非白名单语法", () => {
		for (const css of [
			"",
			"#fff,#aaa",
			"#fff,",
			"none,#fff",
			"#12345",
			"url(foo)",
			"var(--color)",
			"linear-gradient(30deg,#fff)",
			"linear-gradient(#123 101%,#fff)",
			"linear-gradient(999999deg,#fff,#000)",
			"linear-gradient(#123,#fff))",
			"linear-gradient(url(foo),#123)",
			"linear-gradient(#000,rgba(1,2,3,2))",
			"radial-gradient(circle,#aaa,#eee);color:red",
			"radial-gradient(ellipse at top,#000,#fff)",
			`linear-gradient(${Array(33).fill("#000").join(",")})`,
			Array(9).fill("linear-gradient(#fff,#000)").join(","),
			" ".repeat(70000) + "#eee",
		])
			expect(parseFills(css), css.slice(0, 120)).toBeNull();
	});
});

describe("图层阴影", () => {
	it("支持 inset、负扩展、零值省略单位，编辑时保留相邻原始写法", () => {
		const first = "inset -4px 0px 5px -1px rgba(10, 20, 30, .5)";
		const last = "0 2px 8px #0004";
		const shadows = parseShadows(`${first},${last}`)!;
		expect(shadows).toEqual([
			{ inset: true, x: -4, y: 0, blur: 5, spread: -1, color: "rgba(10, 20, 30, .5)" },
			{ inset: false, x: 0, y: 2, blur: 8, spread: 0, color: "#0004" },
		]);
		shadows[0].x = 3.5;
		expect(formatShadows(shadows)).toBe(`inset 3.5px 0px 5px -1px rgba(10, 20, 30, .5),${last}`);
		expect(formatShadows([])).toBe("none");
		expect(parseShadows("none")).toEqual([]);
	});

	it("拒绝超量、负模糊半径、颜色或单位异常", () => {
		for (const css of [
			"",
			"0 #fff",
			"0 1rem #fff",
			"0 3 #fff",
			"0 0 -1px #fff",
			"1px 2px url(a)",
			"0 2px #fff inset inset",
			"0 1px rgb(256,0,0)",
			"0 0 #fff,",
			"100001px 0 #abc",
			Array(9).fill("0 0 #fff").join(","),
		]) {
			expect(parseShadows(css), css).toBeNull();
		}
	});
});
