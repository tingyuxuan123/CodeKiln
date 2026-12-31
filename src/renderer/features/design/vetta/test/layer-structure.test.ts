import { expect, it } from "vitest";
import { elementRevision } from "@design-engine/src/source-revision";
import { updateElementRule, type ElementLayer } from "@design-engine/src/element-styles";
import { blankFrameSource } from "../src/vetd/scaffold";
import { insertLayer, inspectLayerSource, parseLayers } from "../src/vetd/layer-source";
import { layerTree } from "../src/vetd/layer-structure";

const rect = { kind: "rect", left: 25, top: 10, width: 80, height: 40 } as const;
const blank = blankFrameSource('空白 "A"', 600, 400, "bg-surface");
const free = () => insertLayer(insertLayer(blank, rect)!, { ...rect, left: 130, top: 14 })!;
const tree = (file: string) => layerTree(file, "home")!;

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
