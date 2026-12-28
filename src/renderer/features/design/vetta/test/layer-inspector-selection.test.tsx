import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { LayerProperties } from "../src/canvas/LayerProperties";
import type { EditableLayer, LayerStyle } from "../src/vetd/layer-source";

vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function shape(index: number, style: LayerStyle = {}): EditableLayer {
	return { index, line: index + 1, kind: "shape", style: { left: index * 10, top: 5, width: 120, height: 60, ...style } };
}

let dispose: () => void;
afterEach(() => dispose());

function inspect(...layers: EditableLayer[]) {
	const host = document.createElement("div");
	host.style.width = "268px";
	document.body.append(host);
	const root = createRoot(host);
	dispose = () => { act(() => root.unmount()); host.remove(); };
	const actions = { preview: vi.fn(), commit: vi.fn() };
	const batch = { preview: vi.fn(), commit: vi.fn() };
	const onAlign = vi.fn();
	const select = (...selection: EditableLayer[]) => act(() => {
		root.render(<LayerProperties layer={selection[0]} layers={selection} actions={actions} batch={batch} onAlign={onAlign} />);
	});
	select(...layers);
	const field = (name: string) => host.querySelector<HTMLInputElement>(`input[aria-label="layer.${name}"]`)!;
	const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="layer.${name}"]`)!;
	return { ...actions, batch, onAlign, select, host, field, button };
}

function type(input: HTMLInputElement, value: string) {
	act(() => {
		input.focus();
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

function press(input: HTMLInputElement, key: string) {
	act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
}

it("keeps eight alignment commands visible, enabling distribution only with three or more layers", () => {
	const { host, button, select, onAlign, commit, preview } = inspect(shape(1));
	const modes = ["left", "centerX", "right", "top", "centerY", "bottom", "distributeX", "distributeY"];
	expect(host.querySelectorAll('button[aria-label^="layer.align."]')).toHaveLength(8);
	for (const mode of modes.slice(0, 6)) {
		act(() => button(`align.${mode}`).click());
		expect(onAlign).toHaveBeenLastCalledWith(mode);
	}
	expect(button("align.distributeX").disabled).toBe(true);
	select(shape(1), shape(2));
	expect(button("align.distributeY").disabled).toBe(true);
	act(() => button("align.centerX").click());
	expect(onAlign).toHaveBeenLastCalledWith("centerX");
	select(shape(1), shape(2), shape(3));
	for (const mode of modes.slice(6)) {
		act(() => button(`align.${mode}`).click());
		expect(onAlign).toHaveBeenLastCalledWith(mode);
	}
	expect(onAlign).toHaveBeenCalledTimes(9);
	expect(commit).not.toHaveBeenCalled();
	expect(preview).not.toHaveBeenCalled();
});

it("uses mixed placeholders, never a primary-layer base or an implicit aspect ratio, for a batch edit", () => {
	const { field, button, preview, commit } = inspect(shape(1, { borderRadius: 4 }), shape(2, { width: 400, opacity: 1 }));
	expect(field("width").value).toBe("");
	expect(field("width").placeholder).toBe("layer.mixed");
	expect(field("left").placeholder).toBe("layer.mixed");
	expect(field("height").value).toBe("60");
	expect(field("opacity").value).toBe("100");
	expect(field("borderRadius").placeholder).toBe("layer.mixed");
	expect(button("splitCorners").disabled).toBe(true);
	expect(button("linkSize").disabled).toBe(true);
	const width = field("width");
	act(() => width.focus());
	press(width, "ArrowUp");
	expect(width.value).toBe("");
	type(width, "+10");
	press(width, "Enter");
	expect(commit).not.toHaveBeenCalled();
	type(width, "120");
	expect(preview).toHaveBeenLastCalledWith({ style: { width: 120 } });
	press(width, "Enter");
	expect(commit.mock.calls).toEqual([[{ style: { width: 120 } }]]);
});

it("resets drafts when only the secondary selection changes and never writes as a side effect", () => {
	const primary = shape(1);
	const { field, select, commit } = inspect(primary, shape(2));
	type(field("height"), "88");
	select(primary, shape(3));
	expect(field("height").value).toBe("60");
	act(() => { field("left").focus(); field("left").blur(); });
	expect(commit).not.toHaveBeenCalled();
});

it("intersects capabilities for text, shape, image and group selections, regardless of the primary", () => {
	const text: EditableLayer = { ...shape(1), kind: "text", text: "Caption" };
	const { host, select, button, field, commit } = inspect(text, shape(2));
	expect(host.querySelector("textarea")).toBeNull();
	expect(button("addFill")).not.toBeNull();
	select(text, { ...shape(2), kind: "image" });
	expect(button("addFill")).toBeNull();
	expect(field("strokeWidth")).not.toBeNull();
	expect(button("addShadow")).not.toBeNull();
	select(text, { ...shape(3), kind: "group" });
	expect(field("height").value).toBe("60");
	expect(field("borderRadius")).toBeNull();
	expect(field("strokeWidth")).toBeNull();
	expect(button("addShadow")).toBeNull();
	expect(commit).not.toHaveBeenCalled();
});

it("compares effective text values and toggles a mixed style on instead of inverting the primary", () => {
	const { host, field, button, commit } = inspect(
		{ ...shape(1, { fontSize: 12, lineHeight: 1.5, fontStyle: "italic", textTransform: "uppercase", color: "#123" }), kind: "text", text: "A" },
		{ ...shape(2, { fontSize: 18, lineHeight: "18px", color: "#456" }), kind: "text", text: "B" },
	);
	expect(host.querySelector("textarea")?.placeholder).toBe("layer.mixed");
	expect(field("fontSize").placeholder).toBe("layer.mixed");
	expect(field("lineHeight").value).toBe("18");
	expect(field("color").placeholder).toBe("layer.mixed");
	expect(host.querySelector<HTMLSelectElement>('select[aria-label="layer.textCase"]')?.selectedOptions[0].textContent).toBe("layer.mixed");
	expect(button("italic").getAttribute("aria-pressed")).toBe("mixed");
	act(() => button("italic").click());
	expect(commit.mock.calls).toEqual([[{ style: { fontStyle: "italic" } }]]);
});

it("allows an explicit replacement of different solid colors without copying the primary opacity", () => {
	const { field, commit, preview } = inspect(shape(1, { background: "#1238" }), shape(2, { background: "#456" }));
	const fill = field("background");
	expect(fill.placeholder).toBe("layer.mixed");
	expect(fill.value).toBe("");
	type(fill, "#778899");
	expect(preview).toHaveBeenLastCalledWith({ style: { background: "#778899" } });
	press(fill, "Enter");
	expect(commit.mock.calls).toEqual([[{ style: { background: "#778899" } }]]);
});

it("overrides only the chosen stroke component, including outside strokes, with preview matching commit", () => {
	const { field, button, batch, commit, select } = inspect(shape(4, { border: "2px dashed #abc" }), shape(7, { outline: "3px dotted #101010" }));
	const width = field("strokeWidth");
	expect(width?.placeholder).toBe("layer.mixed");
	type(width, "5");
	const expected = [{ index: 4, patch: { style: { border: "5px dashed #abc" } } }, { index: 7, patch: { style: { outline: "5px dotted #101010" } } }];
	expect(batch.preview).toHaveBeenLastCalledWith(expected);
	press(width, "Enter");
	expect(batch.commit).toHaveBeenCalledExactlyOnceWith(expected);
	type(field("strokeColor"), "#edf");
	press(field("strokeColor"), "Enter");
	expect(batch.commit).toHaveBeenLastCalledWith([{ index: 4, patch: { style: { border: "2px dashed #edf" } } }, { index: 7, patch: { style: { outline: "3px dotted #edf" } } }]);
	act(() => button("clearStroke").click());
	expect(commit).toHaveBeenCalledExactlyOnceWith({ style: { border: "none", outline: "none" } });
	select(shape(1), shape(2, { border: "3px solid #fff" }));
	type(field("strokeColor"), "url(bad)");
	press(field("strokeColor"), "Enter");
	expect(batch.commit).toHaveBeenCalledTimes(2);
	type(field("strokeWidth"), "2");
	press(field("strokeWidth"), "Enter");
	expect(batch.commit).toHaveBeenLastCalledWith([{ index: 1, patch: { style: { border: "2px solid #000000" } } }, { index: 2, patch: { style: { border: "2px solid #fff" } } }]);
});

it("keeps both strokes when recoloring a mixed selection with a double-stroked layer", () => {
	const { field, batch } = inspect(shape(4, { border: "2px dashed #abc", outline: "4px solid #fed" }), shape(7, { border: "3px dotted #101010" }));
	type(field("strokeColor"), "#abcdef");
	press(field("strokeColor"), "Enter");
	expect(batch.commit).toHaveBeenLastCalledWith([
		{ index: 4, patch: { style: { border: "2px dashed #abcdef", outline: "4px solid #abcdef" } } },
		{ index: 7, patch: { style: { border: "3px dotted #abcdef" } } },
	]);
	type(field("strokeWidth"), "6");
	press(field("strokeWidth"), "Enter");
	expect(batch.commit).toHaveBeenLastCalledWith([
		{ index: 4, patch: { style: { border: "6px dashed #abc", outline: "6px solid #fed" } } },
		{ index: 7, patch: { style: { border: "6px dotted #101010" } } },
	]);
});

it("recolors each shadow without overwriting inset, offset, blur, spread or stack order; clear applies once", () => {
	const { field, button, batch, commit } = inspect(shape(2, { boxShadow: "inset 1px 2px 3px -1px #123,0 4px #f00" }), shape(5, { boxShadow: "2px 3px 6px #fff" }));
	expect(field("shadow")).not.toBeNull();
	expect(field("shadowColor")?.placeholder).toBe("layer.mixed");
	type(field("shadowColor"), "#ccbbaa");
	press(field("shadowColor"), "Enter");
	expect(batch.commit).toHaveBeenCalledExactlyOnceWith([
		{ index: 2, patch: { style: { boxShadow: "inset 1px 2px 3px -1px #ccbbaa,0px 4px 0px 0px #ccbbaa" } } },
		{ index: 5, patch: { style: { boxShadow: "2px 3px 6px 0px #ccbbaa" } } },
	]);
	act(() => button("clearShadow").click());
	expect(commit).toHaveBeenCalledExactlyOnceWith({ style: { boxShadow: "none" } });
});

it("does not expose destructive edits of different paint stacks, but keeps identical gradients editable", () => {
	const paint = { background: "linear-gradient(90deg,#000 0%,#fff 100%)", boxShadow: "1px 2px 3px #123", border: "1px solid #fff" };
	const { host, select, button, field, commit } = inspect(shape(1, paint), shape(2, { background: "#abc" }));
	expect(host.textContent).toContain("layer.mixed");
	expect(button("addFill")).toBeNull();
	expect(button("addShadow")).toBeNull();
	expect(field("stopColor")).toBeNull();
	expect(field("blur")).toBeNull();
	expect(field("strokeWidth")?.placeholder).toBe("layer.mixed");
	select(shape(1, paint), shape(2, paint));
	expect(field("stopColor").value).toBe("#000000");
	expect(field("blur").value).toBe("3");
	expect(field("strokeWidth").value).toBe("1");
	expect(commit).not.toHaveBeenCalled();
});
