import type { PluginContext } from "@vetta-org/plugin-sdk";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { translate } from "../../host/translation";
import { BridgeHub } from "../src/canvas/bridge-client";
import { DesignCanvas } from "../src/canvas/DesignCanvas";
import { NotesStore } from "../src/notes/notes-store";
import { DesignSession } from "../src/vetd/design-session";

const subscribe = () => ({ dispose() {} });
const ctx = {
	fs: { watchDirectory: subscribe, listFilesRecursive: async () => [] },
	ui: { registerShortcutScope: subscribe },
	conversation: { on: subscribe },
} as unknown as PluginContext;
vi.mock("../src/plugin-context", () => ({ getPluginCtx: () => ctx, notify: vi.fn() }));
// 右键选中仍走真实 FrameView；无需为选中的画框加载跨源预览。
vi.mock("../src/canvas/live-frame", () => ({ liveFrameIdOf: () => null, pressHoldOrphaned: () => false }));

afterEach(() => { vi.unstubAllGlobals(); });

it.each(["cancel", "close", "confirm"])("画框删除确认框的 %s 不会把点击交给画布框选", async (action) => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const session = new DesignSession(ctx, "/w/demo.vetd");
	const meta = { title: "Home", width: 390, height: 844 };
	session.manifest.frames.push({ id: "home", file: "frames/home.tsx", x: 0, y: 0, ...meta, meta });
	const remove = vi.spyOn(session, "deleteFrame").mockResolvedValue(undefined);
	try {
		await act(async () => root.render(
			<DesignCanvas session={session} bridge={new BridgeHub()} port={5173} cwd="/w"
				notes={new NotesStore(ctx.fs, session.dirPath)} notesVisible suspended={false}
				captureRef={{ current: null }} resolveNoteElementsRef={{ current: null }} titleSlot={null}
				onEngineUnavailable={vi.fn()} showNotes={vi.fn()} onToggleNotes={vi.fn()} />,
		));
		const canvas = host.querySelector<HTMLElement>('[role="application"]')!;
		const capture = vi.fn();
		canvas.setPointerCapture = capture;
		const frame = canvas.querySelector('[data-vetd-frame="home"]')!;
		await act(async () => { frame.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })); });
		const menuItem = [...canvas.querySelectorAll("button")].find((b) => b.textContent === translate("canvas.frame.menu.delete"));
		await act(async () => menuItem!.click());
		const popup = document.querySelector('[data-slot="dialog-popup"]')!;
		expect(popup.textContent).toContain("frames/home.tsx");
		const button = action === "close" ? popup.querySelector<HTMLButtonElement>('[aria-label="Close"]')
			: [...popup.querySelectorAll("button")].find((b) => b.textContent === translate(`canvas.frame.delete.${action}`));

		// happy-dom 不会像 Chromium 一样把随后的 click 改派给捕获者，必须先验证按下这一步。
		const press = (target: Element) => act(async () => {
			target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 }));
		});
		await press(button!);
		expect(capture).not.toHaveBeenCalled();
		expect(canvas.querySelector(".vetd-marquee-fill")).toBeNull();
		await act(async () => button!.click());
		expect(popup.isConnected).toBe(false);
		expect(remove.mock.calls).toEqual(action === "confirm" ? [["home"]] : []);

		await press(canvas);
		expect(canvas.querySelector(".vetd-marquee-fill")).not.toBeNull();
	} finally {
		await act(async () => root.unmount());
		host.remove();
	}
});
