import { expect, it } from "vitest";
import { validStyle } from "@design-engine/src/layer-style";
import { validElementRule } from "@design-engine/src/element-styles";
import { createLayerPreview } from "@design-engine/src/layer-preview";
import { patchJsxElement } from "../src/vetd/jsx-element-patch";
import { normalizeLayerPatch } from "../src/vetd/layer-source";

const key = "1:12345678";
const numbers = ["padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "gap", "rowGap", "columnGap", "flexGrow", "flexShrink"];
const dimensions = ["width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight"];
const sides = ["borderTop", "borderRight", "borderBottom", "borderLeft"];
const enums = {
  display: ["block", "flex", "inline-flex"], flexDirection: ["row", "column", "row-reverse", "column-reverse"],
  flexWrap: ["wrap", "nowrap", "wrap-reverse"], justifyContent: ["space-evenly", "space-between", "space-around", "center"],
  alignItems: ["flex-start", "flex-end", "stretch", "baseline", "center"], alignSelf: ["auto", "stretch", "center"],
  whiteSpace: ["pre", "normal", "nowrap", "pre-wrap", "pre-line"], overflowWrap: ["normal", "anywhere", "break-word"],
  fontFamily: ['"PingFang SC"', 'Inter, sans-serif'],
};
function check(field: string, values: unknown[], valid: boolean) {
  for (const value of values) {
    expect(validStyle(field, value), `${field} ${value}`).toBe(valid);
    expect(validElementRule({ key, style: { [field]: value } }), `${field} ${value}`).toBe(valid);
  }
}

it("同一组 Flex、尺寸、字体、文本盒子与四边描边可预览和写入，拒绝非白名单值", () => {
  for (const [field, values] of Object.entries(enums)) check(field, values, true);
  for (const name of numbers) {
    check(name, [0, .5, 1000], true);
    check(name, [-1, NaN, Infinity, 100001, "2px", "auto"], false);
  }
  for (const name of dimensions) {
    check(name, [50, "100%", "auto", "fit-content"], true);
    check(name, [0, -5, Infinity, "99%", "max-content"], false);
  }
  for (const name of sides) {
    check(name, ["none", "2px solid #123", "0.5px dotted rgba(0,0,0,.6)"], true);
    check(name, ["-1px solid #abc", "2px inset red", "solid"], false);
  }
  for (const name of [...Object.keys(enums), ...numbers, ...dimensions, ...sides]) {
    check(name, [null, {}, [], true, "url(x)", "var(--x)", "calc(1px)", "flex;position:fixed", "none!important", "\n"], false);
  }
  for (const name of Object.keys(enums).filter(n => n !== "fontFamily")) check(name, ["none", "fixed", "hidden", "contents"], false);
});

it("样式预览仅为长度加 px，保留 Flex 无量纲数据", () => {
  document.body.innerHTML = '<div id="root"><div><div data-vetd-source="frames/home.tsx:4:0"></div></div></div>';
  const show = createLayerPreview(() => "home");
  const node = document.querySelector<HTMLElement>("[data-vetd-source]")!;
  show({ index: 0, line: 4, style: { padding: 4, gap: 10, minWidth: 80, flexShrink: 2, flexGrow: .5, height: "fit-content" } });
  expect(node.style).toMatchObject({ padding: "4px", gap: "10px", minWidth: "80px", flexShrink: "2", flexGrow: "0.5", height: "fit-content" });
  show(null);
  expect(node.hasAttribute("style")).toBe(false);
  document.body.replaceChildren();
});

it("更新布局与图片属性只清理对应基础 Tailwind 类，保留断点、相邻轴和字体粗细", () => {
  const source = 'export default () => <div className="grid flex-col! !flex-nowrap gap-2 items-end justify-center p-2 px-3 pl-2 grow-0 shrink min-w-2 max-h-4 self-start border-b-2 font-sans whitespace-nowrap break-words object-center object-cover md:flex hover:gap-2 font-bold border-t-2 text-xl bg-green-500" />';
  const item = { key, kind: "shape" as const, style: {}, name: "", tag: "div", instances: 1, source: `frames/home.tsx:1:${source.indexOf("<div")}` };
  const after = patchJsxElement(source, "home", item, { style: { display: "flex", flexDirection: "row", flexWrap: "wrap", gap: 12, padding: 4, justifyContent: "flex-end", alignItems: "center", alignSelf: "auto", flexGrow: 1, flexShrink: 0, minWidth: 20, maxHeight: 95, borderBottom: "1px solid #123", fontFamily: "Arial", whiteSpace: "pre-wrap", overflowWrap: "anywhere", objectFit: "fill", objectPosition: "20% 75%" } });
  expect(after).toContain('className="md:flex hover:gap-2 font-bold border-t-2 text-xl bg-green-500"');
  expect(after).toContain('objectPosition: "20% 75%"');
});

it("文本自动高度不产生 autopx；独立描边维持 border-box", () => {
  const layer = { index: 0, line: 1, kind: "text" as const, style: { display: "flex", height: 24, lineHeight: "24px" } };
  expect(normalizeLayerPatch(layer, { style: { height: "auto", borderBottom: "1px solid #333" } }).style).toEqual({ height: "auto", borderBottom: "1px solid #333", boxSizing: "border-box" });
  expect(normalizeLayerPatch({...layer,style:{...layer.style,flexDirection:'column'}}, {style:{textAlign:'right'}}).style).toEqual({textAlign:'right',alignItems:'flex-end'});
});
