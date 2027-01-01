import { expect, it } from "vitest";
import { elementRevision } from "@design-engine/src/source-revision";
import { elementRules, updateElementRule, type ElementLayer } from "@design-engine/src/element-styles";
import { blankFrameSource } from "../src/vetd/scaffold";
import { insertLayer, inspectLayerSource, parseLayers } from "../src/vetd/layer-source";
import { layerTree } from "../src/vetd/layer-structure";

const rect = { kind: "rect", left: 25, top: 10, width: 80, height: 40 } as const;
const blank = blankFrameSource('空白 "A"', 600, 400, "bg-surface");
const free = () => insertLayer(insertLayer(blank, rect)!, { ...rect, left: 130, top: 14 })!;
const tree = (file: string) => layerTree(file, "home")!;

it("copies sibling groups and hug text in paint order, without flattening children or forcing a size", () => {
	const group = tree(free()).groupLayers(["0", "1"])!;
	const withIcon = tree(group).insertIcon("0", [["path", { d: "M2 2L3 4" }]], 40, 30)!;
	const file = tree(withIcon).insertLayer("", { ...rect, kind: "text", textSizing: "hug", text: "字号" })!;
	const ast = tree(file);
	const copied = ast.copyLayers(["1", "0"])!;
	const result = ast.pasteLayers("", copied, { x: 16, y: -3 })!;
	expect(result.paths).toEqual(["2", "3"]);
	const next = tree(result.source);
	expect(next.nodes.get("2")?.style).toMatchObject({ left: 41, top: 7 });
	expect(next.nodes.get("2.2")?.style).toEqual(ast.nodes.get("0.2")?.style);
	expect(next.nodes.get("3")?.style).toMatchObject({ left: 41, top: 7, width: "fit-content", height: "auto" });
	expect(next.nodes.get("0")?.style).toEqual(ast.nodes.get("0")?.style);
	expect(ast.copyLayers(["0", "0.0"])).toBeNull();
	expect(ast.copyLayers(["0", "0"])).toBeNull();
	expect(ast.pasteLayers("", copied, { x: Infinity, y: 0 })).toBeNull();
});

it("pastes only local asset bindings, not unsafe attributes, handlers or repeated source slots", () => {
	const asset = 'assets/slice-one.png';
	const from = tree(blank).insertLayer("", { ...rect, kind: "image", asset })!;
	const dest = tree(blank).insertLayer("", { ...rect, kind: "image", asset: 'assets/slice-two.png' })!;
	const copied = tree(from).copyLayers(["0"])!;
	const pasted = tree(dest).pasteLayers("", copied, { x: 0, y: 0 })!;
	expect(pasted.source).toContain('import image1 from "../assets/slice-one.png"');
	expect(pasted.source).toContain('src={image1}');
	for (const attr of ['id="unique"', 'onClick="unsafe"', 'ref="instance"', 'key="fixed"']) {
		expect(tree(free().replace('<div style=', `<div ${attr} style=`)).copyLayers(["0"])).toBeNull();
	}
	const file = 'export default () => <main><p>A</p></main>';
	const item = measure(file, 'p', file.indexOf('<p>'));
	expect(layerTree(file, 'home', [{ ...item, instances: 2 }])!.copyLayers(['0'])).toBeNull();
});

it("does not transport resource URLs in nested style, SVG paint or class tokens", () => {
	for (const child of ['<div style={{backgroundImage:"url(https://example.org/a)"}} />',
		'<svg fill="url(https://example.org/a)"><path d="M0 0L4 4" /></svg>',
		'<span className="bg-[url(https://example.org/a)]" />']) {
		const file = `export default () => <main><section>${child}</section></main>`;
		expect(tree(file).copyLayers(["0"])).toBeNull();
	}
});

it("never mistakes a shadowed local image for its namesake import", () => {
	for (const fn of ['function Card(){ const photo = "./other"; return <main><img src={photo}/></main> }',
		'({photo}) => <main><img src={photo}/></main>']) {
		const file = `import photo from "../assets/slice-one.png"; export default ${fn}`;
		expect(tree(file).copyLayers(["0"])).toBeNull();
	}
});

it("offsets finite literal px positions and preserves Studio-generated paints and translations", () => {
	const file = 'export default () => <main><div style={{position:"absolute",left:"20px",top:"-2.5px",width:"30px",height:"40px",translate:"3px -5px",backgroundColor:"#123456",backgroundImage:"none"}} /></main>';
	const ast = tree(file);
	const next = ast.pasteLayers("", ast.copyLayers(["0"])!, { x: 4, y: 8 })!;
	expect(tree(next.source).nodes.get("1")?.style).toMatchObject({ left: "24px", top: "5.5px", translate: "3px -5px", backgroundImage: "none" });
	expect(tree(file.replace('"20px"','"2e666px"')).copyLayers(["0"])).toBeNull();
});

it("orders selected sibling blocks by paint slot and restores their paths without swapping parent contexts", () => {
	const file = 'export default () => <main><section><p>A</p><p>B</p><p>C</p><p>D</p></section><aside /></main>';
	const ast = tree(file);
	for (const [mode, letters, paths] of [["raise", "ADBC", ["0.2", "0.3"]], ["front", "ADBC", ["0.2", "0.3"]],
		["lower", "BCAD", ["0.0", "0.1"]], ["back", "BCAD", ["0.0", "0.1"]]] as const) {
		const result = ast.reorderLayers(["0.1", "0.2"], mode)!;
		expect([...result.source.matchAll(/<p>(.)<\/p>/g)].map((m) => m[1]).join("")).toBe(letters);
		expect(result.paths).toEqual(paths);
	}
	expect(ast.reorderLayers(["0.0", "1"], "back")).toBeNull();
	const z = tree('export default () => <main><div style={{zIndex:5}}>A</div><div style={{zIndex:1}}>B</div></main>');
	const moved = z.reorderLayers(["0"], "back")!;
	expect(tree(moved.source).nodes.get("0")?.style.zIndex).toBe(0);
	expect(tree(moved.source).nodes.get("1")?.style.zIndex).toBe(1);
});

it("blank frames are drawable and retain the theme class", () => {
	expect(inspectLayerSource(blank).structural).toBe(true);
	expect(blank).toContain("bg-surface");
	expect(parseLayers(free())).toHaveLength(2);
});

it("wraps sibling bounds and restores coordinates on ungroup, including a nested group", () => {
	const grouped = tree(free()).groupLayers(["1", "0"])!;
	expect(parseLayers(grouped)[0]).toMatchObject({ name: "编组", style: { left: 25, top: 10, width: 185, height: 44 } });
	expect(tree(grouped).nodes.get("0.1")?.style).toMatchObject({ left: 105, top: 4 });
	const nested = tree(grouped).groupLayers(["0.1"])!;
	expect(tree(nested).nodes.get("0.1.0")?.style).toMatchObject({ left: 0, top: 0 });
	const restored = tree(tree(nested).ungroupLayer("0.1")!).ungroupLayer("0")!;
	expect(parseLayers(restored).map((l) => l.style)).toEqual(parseLayers(free()).map((l) => l.style));
	expect(tree(grouped).groupLayers(["0", "0.0"])).toBeNull();
	expect(tree(grouped).groupLayers(["0.1", "0.1"])).toBeNull();
});

it("infers flex direction and gap and takes children out of absolute positioning", () => {
	const row = tree(tree(free()).wrapWithAutoLayout(["1", "0"])!);
	expect(row.nodes.get("0")?.style).toMatchObject({ display: "flex", gap: 25, flexDirection: "row" });
	expect(row.nodes.get("0.1")?.style.position).not.toBe("absolute");
	const column = insertLayer(insertLayer(blank, rect)!, { ...rect, top: 72 })!;
	expect(tree(tree(column).wrapWithAutoLayout(["0", "1"])!).nodes.get("0")?.style).toMatchObject({ gap: 22, flexDirection: "column" });
});

it("moves across static containers, rebases frame coordinates, and refuses cycles", () => {
	const group = tree(free()).groupLayers(["0"])!;
	const moved = tree(group).reparentLayer("1", "0", "inside")!;
	expect(tree(moved).nodes.get("0.1")?.style).toMatchObject({ left: 105, top: 4 });
	expect(tree(moved).reparentLayer("0", "0.1", "inside")).toBeNull();
	expect(tree(moved).nodes.get("0.1")?.style.left).toBe(105);
	const out = tree(moved).reparentLayer("0.1", "0", "before")!;
	expect(tree(out).nodes.get("0")?.style).toMatchObject({ left: 130, top: 14 });
	expect(tree(tree(out).reparentLayer("0", "1", "after")!).nodes.get("1")?.style.left).toBe(130);
});

const flow = 'export default () => <main className="flex"><section><span>First</span></section><section /></main>';
function measure(source: string, tag: string, column: number): ElementLayer {
	return { key: `1.${column}:12345678`, name: tag, kind: "group", style: { left: 0, top: 0, width: 120, height: 32 }, tag, source: `frames/home.tsx:1:${column}`, instances: 1, revision: elementRevision(source) };
}

it("keeps batch fill → remove → stroke directly editable for a named shape and an ellipse", () => {
	let source = insertLayer(insertLayer(blank, rect)!, { ...rect, kind: "ellipse", left: 130 })!
		.replace('<div style={{"position"', '<div data-layer-name="导航" style={{"position"');
	const changes: ElementLayer["style"][] = [{ background: "#2B2233" }, { background: "none" }, { border: "1px solid #abc" }];
	for (const style of changes) {
		const ast = tree(source);
		const items = ["0", "1"].map((path) => {
			const node = ast.nodes.get(path)!;
			return { ...measure(source, "div", node.column), key: `1.${Number(path) + 1}:abcd1234`, source: ast.location(node) };
		});
		const next = layerTree(source, "home", items)?.patchStyles(items.map(({ key }) => ({ key, style })));
		expect(next).toBeTruthy();
		source = next!;
		expect(source).not.toContain("backgroundImage");
		expect(elementRules(source)).toEqual([]);
	}
	expect(tree(source).nodes.get("0")?.name).toBe("导航");
	expect(tree(source).nodes.get("1")?.style.borderRadius).toBe("50%");
	expect(tree(source).groupLayers(["0", "1"])).toBeTruthy();
});

it("keeps unrelated verified layers editable without moving a saved override or changing its ancestor text", () => {
	const file = 'export default () => <main><span>A</span><div data-layer-name="导航"/><div/><section><b>B</b></section></main>';
	const items = ["<span", "<div data", "<div/", "<section"].map((fragment, i) => ({ ...measure(file, fragment.slice(1).split(/[ /]/)[0], file.indexOf(fragment)), key: `1.${i + 1}:abcd1234` }));
	const source = updateElementRule(file, items[0].key, { opacity: 0.3 })!;
	const ast = layerTree(source, "home", items);
	expect(ast?.target("1")?.name).toBe("导航");
	expect(ast?.target("0")).toBeUndefined();
	expect(ast?.patchStyles([{ key: items[0].key, style: { opacity: 0.5 } }])).toBeNull();
	expect(ast?.renameLayer("1", "新导航")).toContain("新导航");
	const grouped = ast?.groupLayers(["1", "2"]);
	expect(grouped).toContain("编组");
	expect(elementRules(grouped!)).toEqual(elementRules(source));
	expect(ast?.reorderLayers(["1"], "back")).toBeNull();
	expect(ast?.deleteLayers(["3"])).toBeNull();
	expect(ast?.deleteLayers(["0"])).toBeNull();
	expect(layerTree(source + "bad", "home", items)).toBeNull();
});

it("compares compiled JSX whitespace when preserving an existing override", () => {
	const file = 'export default () => <main><span>A</span> <div style={{height:20}}/>\n</main>';
	const items = ["span", "div"].map((tag, i) => ({ ...measure(file, tag, file.indexOf(`<${tag}`)), key: `1.${i+1}:abcd1234` }));
	const source = updateElementRule(file, items[0].key, { opacity: 0.3 })!;
	expect(layerTree(source, "home", items)?.deleteLayers(["1"])).toBeNull();
});

it("maintains paint order after a drawing row with explicit z-index is dragged", () => {
	const file = 'export default () => <main><div style={{position:"absolute",left:0,top:0,width:20,height:20,zIndex:2}}/><div style={{position:"absolute",left:0,top:0,width:30,height:20,zIndex:1}}/></main>';
	const result = tree(file).reparentLayer("1", "0", "after")!;
	const sorted = tree(result).nodes;
	expect(sorted.get("1")?.style.width).toBe(30);
	expect(sorted.get("1")?.style.zIndex).toBeGreaterThan(Number(sorted.get("0")?.style.zIndex));
});

it("addresses a local component by call order while editing children in the definition", () => {
	const file = 'function Banner(){return <section data-layer-name="特权"><div>标题</div><div>副标题</div></section>} function Bar(){return <header/>} export default () => <main><Bar/><Banner/></main>';
	const ast = tree(file);
	expect(ast.nodes.get("1")?.name).toBe("特权");
	expect(ast.renameLayer("1.0", "名称")).toContain('<div data-layer-name={"名称"}>标题');
	expect(ast.reorderLayers(["1.1"], "back")?.source).toContain("<div>副标题</div><div>标题</div>");
	const copy = ast.copyLayers(["1.0"]);
	expect(copy && ast.pasteLayers("1", copy, { x: 0, y: 0 })?.source).toContain("<div>标题</div></section>");
	expect(ast.deleteLayers(["1.0"])).toBe(file.replace("<div>标题</div>", ""));
	expect(ast.reorderLayers(["1"], "back")?.source).toBe(file.replace("<Bar/><Banner/>", "<Banner/><Bar/>"));
	expect(ast.deleteLayers(["1"])).toBe(file.replace("<Banner/>", ""));
	const measured = ["<div>标题", "<div>副标题"].map((fragment) => measure(file, "div", file.indexOf(fragment)));
	const grouped = layerTree(file, "home", measured)?.wrapWithAutoLayout(["1.0", "1.1"]);
	expect(grouped).toContain("自动布局");
	expect(grouped).toContain("<Bar/><Banner/>");
	expect(tree(grouped!).nodes.get("1.0.1")?.tag).toBe("div");
	expect(tree(file.replace("<Bar/>", "<Banner/>")).nodes.size).toBe(0);
});

it("inserts text, shapes and icons at the requested frame point inside a measured stroked card", () => {
	const file = 'export default () => <main><div style={{position:"absolute",left:10,top:20,width:120,height:70,border:"1px solid #eee",borderLeftWidth:3}} /></main>';
	const item = { ...measure(file, "div", file.indexOf("<div")), style: { left: 10, top: 20, width: 120, height: 70 }, borderInset: { left: 3, top: 1 } };
	const ast = layerTree(file, "home", [item])!;
	const point = { left: 40, top: 38 };
	for (const next of [ast.insertLayer("0", { ...rect, ...point, kind: "text", text: "搜索", textSizing: "hug" }),
		ast.insertLayer("0", { ...rect, ...point, kind: "ellipse" }), ast.insertIcon("0", [["path", { d: "M0 0L5 5" }]], 40, 38)]) {
		expect(next).not.toBeNull();
		expect(tree(next!).nodes.get("0.0")?.style).toMatchObject({ left: 27, top: 17 });
	}
});

it("accounts for literal nested borders without measurements and refuses unknown offsets", () => {
	const file = 'export default () => <main style={{position:"relative",border:"1px solid #eee"}}><div style={{position:"absolute",left:10,top:20,width:120,height:70,borderWidth:2}} /></main>';
	const next = tree(file).insertLayer("0", { ...rect, left: 30, top: 40 });
	expect(next).not.toBeNull();
	expect(tree(next!).nodes.get("0.0")?.style).toMatchObject({ left: 17, top: 17 });
	expect(tree(file.replace('borderWidth:2', 'borderWidth:"var(--stroke)"')).insertLayer("0", rect)).toBeNull();
});

it("inserts a safe static child into a unique self-closing flow target, including imported bitmaps", () => {
	const item = measure(flow, "section", flow.lastIndexOf("<section"));
	const measured = layerTree(flow, "home", [item])!;
	const text = measured.insertLayer("1", { ...rect, kind: "text", text: '<b>{call()}</b>' })!;
	expect(text).not.toContain("<b>");
	expect(text).not.toContain("absolute");
	expect(tree(text).nodes.has("1.0")).toBe(true);
	const moved = tree(flow).reparentLayer("0.0", "1", "inside")!;
	expect(moved).toContain("<section></section>");
	expect(moved).toContain("<span>First</span></section>");
	const image = tree(flow).insertLayer("1", { ...rect, kind: "image", asset: "assets/moonvy-photo.png" })!;
	expect(image).toContain('from "../assets/moonvy-photo.png"');
	expect(image).toContain("<img src={image0}");
	expect(tree(flow).insertLayer("1", { ...rect, kind: "image", asset: "../bad.png" })).toBeNull();
});

it("rejects stale, repeated or unverifiable DOM targets, template children, malformed geometry and rule overlays", () => {
	const item = measure(flow, "section", flow.lastIndexOf("<section"));
	for (const patch of [{ tag: "div" }, { instances: 2 }, { source: "frames/other.tsx:1:2" }, { revision: "deadbeef" }, { revision: undefined }]) {
		expect(layerTree(flow, "home", [{ ...item, ...patch }])?.insertLayer("1", rect)).toBeNull();
	}
	for (const unsafe of ["{items.map(x => <div />)}", "<Card />", "<div {...props} />", "<div style={{ color: x }} />"]) {
		const file = `export default () => <div>${unsafe}</div>`;
		expect(layerTree(file, "home")?.insertLayer("", rect) ?? null).toBeNull();
	}
	expect(tree(flow).insertLayer("1", { ...rect, left: NaN })).toBeNull();
	const overlay = updateElementRule(flow, item.key, { opacity: 0.1 })!;
	expect(layerTree(overlay, "home")).toBeNull();
});

it("replaces only a verified static img src via the same local asset policy", () => {
	const file = 'export default () => <main><img src="/sample.png" alt="cover" /></main>';
	const img = measure(file, "img", file.indexOf("<img"));
	const snapshot = layerTree(file, "home", [img])!;
	const next = snapshot.replaceImage("0", "assets/moonvy-new.png")!;
	expect(next).toContain('import image0 from "../assets/moonvy-new.png";');
	expect(next).toContain('<img src={image0} alt="cover"');
	expect(snapshot.replaceImage("0", "../oops.png")).toBeNull();
	expect(tree(file.replace("alt=", 'srcSet="a, b" alt=')).replaceImage("0", "assets/moonvy-new.png")).toBeNull();
});

it("uses rendered measurements for a flex root, a nested group and existing instance overrides", () => {
	for (const file of [blank.replace('position: "relative"', 'position: "relative", display: "flex"'), tree(free()).groupLayers(["0", "1"])!,
		updateElementRule(free(), "1.1:abcd1234", { opacity: 0.5 })!]) {
		expect(inspectLayerSource(file, true)).toMatchObject({ structural: false, rendered: true });
	}
});

it("serializes only whitelisted Lucide geometry, never arbitrary SVG attributes or CSS", () => {
	const icon = tree(blank).insertIcon("", [["path", { d: "M5 5L9 9" }], ["circle", { cx: "10", cy: "10", r: "4" }]], 12, 16)!;
	expect(icon).toContain('stroke="currentColor"');
	expect(icon).toContain('<path d="M5 5L9 9"');
	expect(tree(icon).nodes.get("0")?.style).toMatchObject({ left: 12, top: 16 });
	for (const geom of [[['script', {}]], [['path', { d: 'M1 1\" onLoad={f()}' }]], [['path', { onLoad: 'x' }]], [['use', { href: '#a' }]], [['rect', { fill: 'url(file:)' }]]]) {
		expect(tree(blank).insertIcon("", geom, 0, 0)).toBeNull();
	}
});

it("text leaves are not containers; sibling reorder and pixel-translated reparent/group succeed", () => {
	const file =
		'export default () => <div style={{position:"relative",width:840,height:1547,border:"1px solid #eee"}}>' +
		'<div style={{position:"absolute",left:202.5,top:119,width:435,height:92,translate:"-27px 9px"}} />' +
		'<div style={{position:"absolute",left:240,top:150,width:"fit-content",height:"auto",whiteSpace:"pre"}}>{"空间看"}</div>' +
		"</div>";
	const rev = elementRevision(file);
	const rootCol = file.indexOf("<div");
	const pillCol = file.indexOf("<div", rootCol + 1);
	const textCol = file.indexOf("<div", pillCol + 1);
	const measured: ElementLayer[] = [
		{ key: "1:11111111", name: "root", kind: "group", tag: "div", style: { left: 0, top: 0, width: 840, height: 1547 }, source: `frames/home.tsx:1:${rootCol}`, instances: 1, revision: rev },
		{ key: "1.1:22222222", name: "div", kind: "shape", tag: "div", style: { left: 175.5, top: 128, width: 435, height: 92 }, source: `frames/home.tsx:1:${pillCol}`, instances: 1, revision: rev },
		{ key: "1.2:33333333", name: "空间看", kind: "text", tag: "div", text: "空间看", style: { left: 240, top: 150, width: 48, height: 22 }, source: `frames/home.tsx:1:${textCol}`, instances: 1, revision: rev },
	];
	const ast = layerTree(file, "home", measured)!;

	// Text leaf must never be treated as an insertable/drop-inside container.
	expect(ast.canInsert("0")).toBe(true);
	expect(ast.canInsert("1")).toBe(false);
	expect(ast.reparentLayer("0", "1", "inside")).toBeNull();

	// Reordering siblings under the same parent succeeds even with root border, fit-content, and translate.
	expect(ast.reparentLayer("0", "1", "before")).toBe(file);
	expect(ast.reparentLayer("1", "0", "after")).toBe(file);
	const swapped = ast.reparentLayer("0", "1", "after")!;
	expect(swapped.indexOf("空间看")).toBeLessThan(swapped.indexOf("435"));
	const swapped2 = ast.reparentLayer("1", "0", "before")!;
	expect(swapped2.indexOf("空间看")).toBeLessThan(swapped2.indexOf("435"));

	// Moving a pixel-translated element into a container or grouping folds translate into coordinates.
	const clean = file.replace(',border:"1px solid #eee"', "");
	const cleanRev = elementRevision(clean);
	const cleanRoot = clean.indexOf("<div");
	const cleanPill = clean.indexOf("<div", cleanRoot + 1);
	const cleanText = clean.indexOf("<div", cleanPill + 1);
	const cleanMeasured: ElementLayer[] = [
		{ ...measured[0], source: `frames/home.tsx:1:${cleanRoot}`, revision: cleanRev },
		{ ...measured[1], source: `frames/home.tsx:1:${cleanPill}`, revision: cleanRev },
		{ ...measured[2], source: `frames/home.tsx:1:${cleanText}`, revision: cleanRev },
	];
	const cleanAst = layerTree(clean, "home", cleanMeasured)!;
	const grouped = cleanAst.groupLayers(["0", "1"])!;
	expect(grouped).toContain('translate:"none"');
	expect(grouped).toContain("left:0");
	expect(grouped).toContain("top:0");

	// Percentage translates remain safely rejected when reparenting across containers.
	const pct = clean.replace('translate:"-27px 9px"', 'translate:"-50% 0px"');
	const pctRev = elementRevision(pct);
	const pctAst = layerTree(pct, "home", cleanMeasured.map((item) => ({ ...item, revision: pctRev })))!;
	expect(pctAst.groupLayers(["0", "1"])).toBeNull();
});
