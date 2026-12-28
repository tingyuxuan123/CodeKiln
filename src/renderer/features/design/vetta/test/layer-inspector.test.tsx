import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { LayerProperties } from "../src/canvas/LayerProperties";
import { type LayerPatch, type LayerStyle, normalizeLayerPatch, parseLayers, patchLayer } from "../src/vetd/layer-source";

vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let dispose: () => void;
afterEach(() => dispose());

function inspect(style: LayerStyle) {
	const box = { position: "absolute", left: 0, top: 0, width: 69, height: 180, ...style };
	let source = `export default () => <div style={{position:'relative'}}><div style={${JSON.stringify(box)}} /></div>`;
	const layer = () => parseLayers(source)[0];
	const host = document.createElement("div");
	host.style.width = "268px";
	document.body.append(host);
	const root = createRoot(host);
	dispose = () => { act(() => root.unmount()); host.remove(); };
	let preview: LayerPatch | null = null;
	const actions = {
		preview(patch: LayerPatch | null) { preview = patch && normalizeLayerPatch(layer(), patch); },
		commit(patch: LayerPatch) {
			const next = patchLayer(source, 0, patch);
			expect(next).not.toBeNull();
			source = next!;
			render();
		},
	};
	const render = () => root.render(<LayerProperties layer={layer()} actions={actions} />);
	act(render);
	const input = (name: string, index = 0) => host.querySelectorAll<HTMLInputElement>(`input[aria-label="layer.${name}"]`)[index];
	return { host, input, style: () => layer().style, preview: () => preview?.style };
}

function press(input: HTMLInputElement, key: string, modifiers?: KeyboardEventInit) {
	act(() => {
		input.focus();
		input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...modifiers }));
	});
}

it("steps an ellipse from half its shorter side without converting it on focus or cancel", () => {
	const { input, style, preview } = inspect({ borderRadius: "50%" });
	const radius = input("borderRadius");
	expect(radius.value).toBe("50%");
	press(radius, "ArrowUp");
	expect(preview()).toEqual({ borderRadius: 35.5 });
	press(radius, "ArrowDown", { shiftKey: true });
	expect(radius.value).toBe("25.5");
	press(radius, "Escape");
	expect(style().borderRadius).toBe("50%");
	expect(radius.value).toBe("50%");
	press(radius, "ArrowDown", { altKey: true });
	press(radius, "Enter");
	expect(style().borderRadius).toBe(34.4);
});

it("gives each stop a color and swatch row above its opacity, position and remove controls", () => {
	const { host, input, style } = inspect({ background: "linear-gradient(90deg,#000 0%,#11223380 50%,#fff 100%)" });
	const color = input("stopColor", 1);
	const alpha = input("alpha", 1);
	const position = input("stopPosition", 1);
	const remove = host.querySelectorAll<HTMLButtonElement>('button[aria-label="layer.removeStop"]')[1];
	expect(color.value).toBe("#112233");
	expect(color.parentElement!.querySelector<HTMLInputElement>('input[type="color"]')?.value).toBe(color.value);
	expect(alpha.value).toBe("50.2");
	const secondRow = color.parentElement!.nextElementSibling!;
	expect(secondRow.contains(alpha) && secondRow.contains(position) && secondRow.contains(remove)).toBe(true);
	press(position, "ArrowUp");
	press(position, "Enter");
	expect(style().background).toContain("#11223380 51%");
	act(() => remove.click());
	expect(style().background).toBe("linear-gradient(90deg,#000 0%,#fff 100%)");
});

it("moves a stroke inside and back out, preserving the ink and clearing the previous property", () => {
	const ink = "3.5px dashed rgba(14,15,16,0.4)";
	const { host, style } = inspect({ outline: ink });
	const position = host.querySelector<HTMLSelectElement>('select[aria-label="layer.strokePosition"]');
	expect(position?.value).toBe("outside");
	const choose = (value: string) => act(() => {
		position!.value = value;
		position!.dispatchEvent(new Event("change", { bubbles: true }));
	});
	choose("inside");
	expect(style()).toMatchObject({ border: ink, outline: "none", boxSizing: "border-box", width: 69, height: 180 });
	expect(position?.value).toBe("inside");
	choose("outside");
	expect(style()).toMatchObject({ border: "none", outline: ink, width: 69, height: 180 });
});

it("does not leave an imported second stroke visible during preview or after commit", () => {
	const { input, style, preview } = inspect({ border: "1px solid #000", outline: "3px dotted #abc" });
	const width = input("strokeWidth");
	press(width, "ArrowUp");
	expect(preview()).toMatchObject({ border: "none", outline: "4px dotted #abc" });
	press(width, "Enter");
	expect(style()).toMatchObject({ border: "none", outline: "4px dotted #abc" });
});
