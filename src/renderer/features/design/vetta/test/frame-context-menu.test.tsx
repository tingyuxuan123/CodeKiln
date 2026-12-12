import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { FrameContextMenu } from "../src/canvas/FrameContextMenu";

vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let unmount: (() => void) | undefined;
afterEach(() => unmount?.());

function mountAssets(disabled = false) {
	const host = document.createElement("div");
	const root = createRoot(host);
	const fill = vi.fn();
	const upload = vi.fn();
	act(() => root.render(
		<FrameContextMenu
			anchor={{ frameId: "hero", x: 10, y: 10 }}
			onRename={vi.fn()}
			onCopyImage={vi.fn()}
			onExportMockup={vi.fn()}
			onDelete={vi.fn()}
			onClose={vi.fn()}
			assetActions={{ onFill: fill, onUpload: upload, disabled }}
		/>,
	));
	unmount = () => act(() => root.unmount());
	return {
		fill,
		upload,
		button: (key: string) => [...host.querySelectorAll("button")].find((node) => node.textContent === key),
	};
}

it("自主补素材和指定本地图是两个独立的明确操作", () => {
	const menu = mountAssets();
	const fill = menu.button("canvas.assets.fill");
	expect(fill).toBeDefined();
	act(() => fill?.click());
	expect(menu.fill).toHaveBeenCalledOnce();
	expect(menu.upload).not.toHaveBeenCalled();

	const upload = menu.button("canvas.assets.upload");
	expect(upload).toBeDefined();
	act(() => upload?.click());
	expect(menu.upload).toHaveBeenCalledOnce();
	expect(menu.fill).toHaveBeenCalledOnce();
});

it("会话不能接收时，两项素材操作都禁用", () => {
	const menu = mountAssets(true);
	expect(menu.button("canvas.assets.fill")?.disabled).toBe(true);
	expect(menu.button("canvas.assets.upload")?.disabled).toBe(true);
});

it("只在有元素目标时展示首屏必检操作，标记和取消操作可区分", () => {
	const host = document.createElement("div");
	const root = createRoot(host);
	unmount = () => act(() => root.unmount());
	const toggle = vi.fn();
	const paint = (marked?: boolean) => act(() => root.render(
		<FrameContextMenu anchor={{ frameId: "hero", x: 10, y: 10 }}
			onRename={vi.fn()} onCopyImage={vi.fn()} onExportMockup={vi.fn()} onDelete={vi.fn()} onClose={vi.fn()}
			requiredAction={marked === undefined ? undefined : { marked, onToggle: toggle }} />,
	));
	const buttons = () => [...host.querySelectorAll("button")];
	paint();
	expect(buttons().some((button) => button.textContent === "responsiveCheck.mark")).toBe(false);
	paint(false);
	act(() => buttons().find((button) => button.textContent === "responsiveCheck.mark")?.click());
	expect(toggle).toHaveBeenCalledOnce();
	paint(true);
	expect(buttons().some((button) => button.textContent === "responsiveCheck.unmark")).toBe(true);
});
