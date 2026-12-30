import { afterEach, expect, it, vi } from "vitest";
import * as preview from "@design-engine/src/layer-preview";

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

it("编辑画框的视口变化按帧合并，退出时取消待发通知", () => {
	vi.useFakeTimers();
	try {
		const resize = vi.fn();
		const stop = preview.watchLayerViewport(resize);
		const original = window.innerHeight;
		const change = (height: number) => {
			vi.stubGlobal("innerHeight", height);
			window.dispatchEvent(new Event("resize"));
		};
		change(original);
		vi.advanceTimersToNextFrame();
		expect(resize).not.toHaveBeenCalled();
		change(original + 200);
		change(original + 500);
		expect(resize).not.toHaveBeenCalled();
		vi.advanceTimersToNextFrame();
		expect(resize).toHaveBeenCalledTimes(1);
		change(original);
		vi.advanceTimersToNextFrame();
		expect(resize).toHaveBeenCalledTimes(2);
		change(original + 500);
		stop();
		vi.advanceTimersToNextFrame();
		change(original + 900);
		vi.advanceTimersToNextFrame();
		expect(resize).toHaveBeenCalledTimes(2);
	} finally { vi.useRealTimers(); }
});

it("仅 file 宿主的直接父窗可使用 Chromium 的 null 来源；网络父窗要求精确匹配", () => {
	const source = window;
	const from = (origin: string, parentOrigin?: string, sender: MessageEventSource | null = source) =>
		preview.layerEditorMessage({ origin, source: sender }, source, parentOrigin);
	expect(from("null", "file://")).toBe(true);
	expect(from("file://", "file://")).toBe(true);
	expect(from("http://127.0.0.1:4567", "http://127.0.0.1:4567")).toBe(true);
	expect(from("http://127.0.0.1:4567", "http://127.0.0.1:4568")).toBe(false);
	expect(from("null", "http://127.0.0.1:4567")).toBe(false);
	expect(from("null", "file://", null)).toBe(false);
	expect(from("null", "null")).toBe(false);
	expect(from("null")).toBe(false);
});

function fixture() {
	document.body.innerHTML = `<div id="root"><div><div style="left: 1px; position: absolute" data-vetd-source="frames/a.tsx:7">Hi</div><div data-vetd-source="frames/a.tsx:8"><span>Rich</span></div></div></div>`;
	const element = document.querySelector<HTMLElement>("[data-vetd-source]")!;
	return { element, show: preview.createLayerPreview(() => "a") };
}

it("静态预览兼容精确列号，但不接受伪造行号后缀", () => {
	const { element, show } = fixture();
	for (const [where, expected] of [["7:0", "45px"], ["7:185", "45px"], ["70:7", "1px"], ["7:4:4", "1px"]]) {
		element.dataset.vetdSource = `frames/a.tsx:${where}`;
		show({ index: 0, line: 7, style: { left: 45 } });
		expect(element.style.left).toBe(expected);
	}
});

it.each([true, false])("预览保持到 React 刷新前，缺少刷新钩子时沿用 Vite 清理（钩子可用 %s）", (available) => {
	const { element, show } = fixture();
	let viteUpdate = () => {};
	let reactRefresh = () => {};
	vi.stubGlobal("__registerBeforePerformReactRefresh", available ? (run: () => void) => { reactRefresh = run; } : undefined);
	preview.onLayerRefresh({ on: (_, run) => { viteUpdate = run; } }, () => show(null));
	show({ index: 0, line: 7, style: { left: 45 } });
	viteUpdate();
	expect(element.style.left).toBe(available ? "45px" : "1px");
	reactRefresh();
	expect(element.style.left).toBe("1px");
	element.style.left = "45px";
	show(null);
	expect(element.style.left).toBe("45px");
});

it("previews a batch without ever restoring over a newer HMR write; stale or duplicate targets cancel the whole preview", () => {
	const { element, show } = fixture();
	const other = element.nextElementSibling as HTMLElement;
	const a = { index: 0, line: 7, style: { left: 45, opacity: 0.6 } };
	const b = { index: 1, line: 8, style: { left: 70, width: 220 } };
	show([a, b]);
	expect(element.style.left).toBe("45px");
	expect(other.style.width).toBe("220px");
	other.style.left = "105px";
	show(null);
	expect(element.style.left).toBe("1px");
	expect(other.style.left).toBe("105px");
	expect(other.style.width).toBe("");
	show([a, { ...b, line: 1 }]);
	expect(element.style.left).toBe("1px");
	show([a, a]);
	expect(element.style.left).toBe("1px");
	show([a, b]);
	show(b);
	expect(element.style.left).toBe("1px");
	expect(other.style.left).toBe("70px");
});

it("restores unrelated preview properties after a partial HMR update, including crop and shorthand styles", () => {
	const { element, show } = fixture();
	element.innerHTML = `<img style="position:absolute;left:-40px;top:-10px;width:300px;height:100px" />`;
	element.style.setProperty("background-color", "red", "important");
	const image = element.querySelector("img")!;
	show({ index: 0, line: 7, style: { left: 33, filter: "blur(6px)", objectFit: "contain", background: "#000" } });
	expect(element.style.filter).toBe("blur(6px)");
	image.style.width = "308px";
	element.style.left = "21px";
	element.style.opacity = "0.7";
	show(null);
	expect(image.style).toMatchObject({ width: "308px", left: "-40px", top: "-10px", height: "100px", objectFit: "" });
	expect(element.style).toMatchObject({ filter: "", left: "21px", opacity: "0.7", backgroundColor: "red" });
	expect(element.style.getPropertyPriority("background-color")).toBe("important");
});

it("previews controlled effects and fits the inner crop image without mutating its original offsets", () => {
	const { element, show } = fixture();
	element.innerHTML = '<img style="position:absolute;left:-40px;top:-80px;width:420px;height:800px" />';
	const img = element.querySelector("img")!;
	const original = img.getAttribute("style");
	show({ index: 0, line: 7, style: { width: 102 } });
	expect(img.getAttribute("style")).toBe(original);
	show({ index: 0, line: 7, style: { transform: "rotate(15deg) scaleX(-1)", objectFit: "contain", filter: "blur(3px)", mixBlendMode: "multiply", overflow: "hidden" } });
	expect(img.style).toMatchObject({ objectFit: "contain", left: "0px", top: "0px", width: "100%", height: "100%" });
	expect(element.style).toMatchObject({ transform: "rotate(15deg) scaleX(-1)", filter: "blur(3px)", mixBlendMode: "multiply", overflow: "hidden", objectFit: "" });
	show(null);
	expect(img.getAttribute("style")).toBe(original);
	expect(element.style.transform).toBe("");
});

it("previews text metrics, flex anchors, corner radii, shadows and restores the original style", () => {
	const { element, show } = fixture();
	const original = element.getAttribute("style");
	const style = {
		borderRadius: "1px 2px 3px 4px",
		boxSizing: "border-box",
		boxShadow: "inset 0px 1px 2px 0px #1234",
		textAlign: "right",
		justifyContent: "flex-end",
		lineHeight: "24px",
		textTransform: "uppercase",
		textDecoration: "underline",
		fontStyle: "italic",
	};
	show({ index: 0, line: 7, style: { ...style, letterSpacing: -0.25 } });
	expect(element.style).toMatchObject({ ...style, letterSpacing: "-0.25px" });
	show({ index: 0, line: 7, style: { lineHeight: 1.2, borderRadius: "50%" } });
	expect(element.style.lineHeight).toBe("1.2");
	expect(element.style.borderRadius).toBe("50%");
	show(null);
	expect(element.getAttribute("style")).toBe(original);
});

it("does not preview CSS variables or external images embedded in paint layers", () => {
	const { element, show } = fixture();
	for (const value of [
		"var(--asset)",
		"image-set('x' 1x)",
		"linear-gradient(var(--a),#fff)",
		"url(example)",
		"env(test)",
	]) {
		show({ index: 0, line: 7, style: { background: value, boxShadow: value, lineHeight: value } });
		expect(element.style.background).toBe("");
		expect(element.style.boxShadow).toBe("");
		expect(element.style.lineHeight).toBe("");
	}
});

it("previews and clears both linear and radial paint layers", () => {
	const { element, show } = fixture();
	const background = "linear-gradient(45deg,#abc,#fff),radial-gradient(circle,#abc,#fff)";
	show({ index: 0, line: 7, style: { background } });
	expect(element.style.backgroundImage.replaceAll(" ", "")).toBe(background);
	show(null);
	expect(element.style.backgroundImage).toBe("");
});

it("previews the exact layer, replaces the draft and restores its original inline style", () => {
	const { show, element } = fixture();
	show({ index: 0, line: 7, style: { left: -3, opacity: 0.5 }, text: "<b>你好</b>" });
	expect(element.style.left).toBe("-3px");
	expect(element.style.opacity).toBe("0.5");
	expect(element.children.length).toBe(0);
	expect(element.textContent).toBe("<b>你好</b>");
	show({ index: 0, line: 7, style: { fontSize: 16 } });
	expect(element.style.left).toBe("1px");
	expect(element.style.fontSize).toBe("16px");
	expect(element.textContent).toBe("Hi");
	show(null);
	expect(element.style.fontSize).toBe("");
	expect(element.style.position).toBe("absolute");
});

it("ignores another frame/line, unsupported fields and attempts to flatten rich text", () => {
	const { show, element } = fixture();
	show({ index: 0, line: 8, text: "wrong" });
	show({ index: 1, line: 8, text: "flatten" });
	show({ index: 0, line: 7, style: { position: "fixed", background: "url(example)" } });
	expect(element.style.position).toBe("absolute");
	expect(element.style.background).toBe("");
	expect(document.querySelector("span")?.textContent).toBe("Rich");
	element.dataset.vetdSource = "frames/b.tsx:7";
	show({ index: 0, line: 7, text: "wrong" });
	expect(element.textContent).toBe("Hi");
});
