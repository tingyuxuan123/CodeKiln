import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { InteractionView } from "../src/interaction/InteractionView";
import type { DesignSession } from "../src/vetd/design-session";

vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let cleanup: (() => void) | undefined;
afterEach(() => { cleanup?.(); vi.unstubAllGlobals(); });

it.each([[1280, 901, 901], [1920, 1080, 1080], [1280, 2400, 900]])(
	"preserves desktop artboard width and only limits long pages: %i × %i", async (width, height, expectedHeight) => {
		vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
		const session = {
			manifest: { frames: [{ id: "index", title: "Home", width, height }], interactionMode: "desktop" },
			on: () => ({ dispose: () => undefined }), readThemeCss: async () => null,
		} as unknown as DesignSession;
		const host = document.createElement("div");
		const root = createRoot(host);
		cleanup = () => act(() => root.unmount());
		await act(async () => root.render(<InteractionView port={5173} session={session} active trailingSlot={null} />));
		const iframe = host.querySelector("iframe");
		expect([iframe?.style.width, iframe?.style.height]).toEqual([`${width}px`, `${expectedHeight}px`]);
	},
);

it("opens the selected route at a checked CSS size and switches sizes without changing the artboard or mode", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const frame = { id: "catalog", title: "Catalog", width: 1440, height: 2400 };
	const setInteractionMode = vi.fn();
	const session = {
		manifest: { frames: [frame], interactionMode: "desktop" },
		on: () => ({ dispose: () => undefined }),
		readThemeCss: async () => null,
		setInteractionMode,
	} as unknown as DesignSession;
	const host = document.createElement("div");
	const root = createRoot(host);
	cleanup = () => act(() => root.unmount());
	await act(async () => root.render(<InteractionView port={5173} session={session} active trailingSlot={null}
		initialCheck={{ frameId: "catalog", size: { width: 2560, height: 1324 } }} />));
	const iframe = host.querySelector("iframe");
	expect(iframe?.getAttribute("src")).toBe("http://127.0.0.1:5173/catalog");
	expect([iframe?.style.width, iframe?.style.height]).toEqual(["2560px", "1324px"]);
	await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="responsiveCheck.viewport 2560×1324"]')?.click());
	const landscape = [...host.querySelectorAll("button")].find((button) => button.textContent?.startsWith("responsiveCheck.preset.landscape"));
	await act(async () => landscape?.click());
	expect(host.querySelector("iframe")).toBe(iframe);
	expect([iframe?.style.width, iframe?.style.height]).toEqual(["844px", "390px"]);
	expect(setInteractionMode).not.toHaveBeenCalled();
	expect(frame).toMatchObject({ width: 1440, height: 2400 });
});
