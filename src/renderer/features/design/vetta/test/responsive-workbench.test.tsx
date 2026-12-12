import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ResponsiveCheckDialog } from "../src/responsive-check/ResponsiveCheckDialog";

const mocks = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../host/workbench-dialog", () => ({
	DesignWorkbenchDialog: ({ children }: { children: ReactNode }) => <div>{children}</div>,
	DesignWorkbenchPanel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../src/plugin-context", () => ({ getPluginCtx: () => ({ capture: { offscreen: mocks.capture } }) }));

let cleanup: (() => void) | undefined;
afterEach(() => { cleanup?.(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("compares one frame at four sizes, forwards its selected size, and invalidates stale passes", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const host = document.createElement("div");
	const root = createRoot(host);
	cleanup = () => act(() => root.unmount());
	const listeners = new Set<() => void>();
	let revision = "revision-one";
	const frame = { id: "index", title: "Long page", width: 1440, height: 2400 };
	const preview = vi.fn();
	mocks.capture.mockImplementation(async ({ width, height }: { width: number; height: number }) => ({
		dataUrl: "data:image/jpeg;base64,YQ==",
		scaleFactor: 1,
		probe: { width, height, overflow: width === 390 ? 12 : 0, clippedText: [], blockedControls: [], required: [], limited: false },
	}));
	await act(async () => root.render(<ResponsiveCheckDialog
		open
		frame={frame}
		frames={[frame]}
		port={5173}
		marks={[]}
		onRemoveMark={vi.fn()}
		getRevision={() => revision}
		subscribe={(listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }}
		onPickFrame={vi.fn()}
		onPreview={preview}
		onClose={vi.fn()}
	/>));
	const statuses = () => [...host.querySelectorAll('[role="status"]')].map((element) => element.textContent);
	expect(statuses()).toEqual(Array(4).fill("responsiveCheck.status.untested"));
	const run = [...host.querySelectorAll("button")].find((button) => button.textContent === "responsiveCheck.run");
	await act(async () => run?.click());
	expect(mocks.capture.mock.calls.map(([value]) => [value.width, value.height])).toEqual([[1920, 1080], [1366, 768], [768, 1024], [390, 844]]);
	expect(statuses()).toEqual([...Array(3).fill("responsiveCheck.status.passed"), "responsiveCheck.status.issues"]);
	const phone = host.querySelector('[aria-label="390×844"]');
	const action = [...(phone?.querySelectorAll("button") ?? [])].find((button) => button.textContent === "responsiveCheck.preview");
	await act(async () => action?.click());
	expect(preview).toHaveBeenCalledExactlyOnceWith({ width: 390, height: 844 });
	await act(async () => { revision = "revision-two"; for (const listener of listeners) listener(); });
	expect(statuses()).toEqual(Array(4).fill("responsiveCheck.status.stale"));
	expect(host.querySelectorAll("img")).toHaveLength(4);
});

it("forgets a removed custom size's screenshot even if it is added back", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const host = document.createElement("div");
	const root = createRoot(host);
	cleanup = () => act(() => root.unmount());
	const frame = { id: "index", title: "Home", width: 1200, height: 850 };
	mocks.capture.mockResolvedValue({ dataUrl: "data:image/jpeg;base64,YQ==", scaleFactor: 1 });
	await act(async () => root.render(<ResponsiveCheckDialog open frame={frame} frames={[frame]} port={5173}
		marks={[]} onRemoveMark={vi.fn()} getRevision={() => "current"} subscribe={() => () => {}}
		onPickFrame={vi.fn()} onPreview={vi.fn()} onClose={vi.fn()} />));
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
	await act(async () => {
		for (const input of host.querySelectorAll("input")) {
			setter.call(input, "720");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		}
	});
	const add = () => act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
	await add();
	await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "responsiveCheck.run")!.click());
	expect(host.querySelectorAll("img")).toHaveLength(5);
	await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="responsiveCheck.removeSize"]')!.click());
	await add();
	expect(host.querySelectorAll("img")).toHaveLength(4);
	expect(host.querySelector('[aria-label="720×720"] [role="status"]')?.textContent).toBe("responsiveCheck.status.untested");
});
