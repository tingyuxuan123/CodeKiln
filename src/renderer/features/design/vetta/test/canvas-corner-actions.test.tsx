/**
 * 画布右上角按钮组的构成与顺序：运行在最右，中间是
 * 版本历史 / 导出。顺序是产品要求，不是实现细节，
 * 所以按 DOM 顺序断言。
 */
import { expect, it, vi } from "vitest";

vi.mock("@vetta-org/plugin-sdk", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

import { act } from "react";
import { createRoot } from "react-dom/client";
import { CanvasCornerActions } from "../src/canvas/CanvasCornerActions";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Rendered {
	buttons: HTMLButtonElement[];
	calls: string[];
	cleanup(): void;
}

function render(arrange = false): Rendered {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	const calls: string[] = [];
	act(() => {
		root.render(
			<CanvasCornerActions
				offsetTop={0}
				historyOpen={false}
				onExport={() => calls.push("export")}
				materials={{ selectedCount: 0, totalCount: arrange ? 136 : 1, progress: null, onPick: (action) => calls.push(action) }}
				onArrangeAll={arrange ? () => calls.push("arrange-all") : undefined}
				onToggleHistory={() => calls.push("history")}
			/>,
		);
	});
	return {
		buttons: [...host.querySelectorAll("button")],
		calls,
		cleanup: () => {
			act(() => root.unmount());
			host.remove();
		},
	};
}

it("无需框选即可整理全部画框，不触发历史或导出", () => {
	const { buttons, calls, cleanup } = render(true);
	try {
		const button = buttons.find((item) => item.getAttribute("aria-label") === "canvas.arrange.all");
		expect(button).toBeDefined();
		act(() => button?.click());
		expect(calls).toEqual(["arrange-all"]);
	} finally {
		cleanup();
	}
});

it("orders the group as history export, with no run or refresh button", () => {
	const { buttons, cleanup } = render();
	expect(buttons.map((button) => button.getAttribute("aria-label") ?? button.getAttribute("title"))).toEqual([
		"controlbar.history",
		"canvas.export.label",
	]);
	// 两个按钮各自是独立的全圆角胶囊，不再合在一条 bar 里。
	for (const button of buttons) expect(button.className).toMatch(/rounded-full/);
	expect(buttons[0]?.textContent).toContain("controlbar.history");
	expect(buttons[1]?.textContent).toContain("canvas.export.label");
	cleanup();
});

it("puts the trailing slot (design / interaction toggle) at the far right of the group", () => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	act(() => {
		root.render(
			<CanvasCornerActions
				offsetTop={0}
				historyOpen={false}
				onExport={() => {}}
				materials={{ selectedCount: 0, totalCount: 1, progress: null, onPick: () => {} }}
				onToggleHistory={() => {}}
				trailing={<span data-testid="toggle">t</span>}
			/>,
		);
	});
	expect(host.firstElementChild?.lastElementChild?.getAttribute("data-testid")).toBe("toggle");
	act(() => root.unmount());
	host.remove();
});

it("renders the apply-to-code button when provided, dispatches clicks, and respects disabled states", () => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	const onImplement = vi.fn();
	act(() => {
		root.render(
			<CanvasCornerActions
				offsetTop={0}
				historyOpen={false}
				onExport={() => {}}
				materials={{ selectedCount: 1, totalCount: 2, progress: null, onPick: () => {} }}
				implement={{ selectedCount: 1, totalCount: 2, disabledReason: null, onImplement }}
				onToggleHistory={() => {}}
			/>,
		);
	});
	const button = host.querySelector("button[aria-label='canvas.implement.label']") as HTMLButtonElement | null;
	expect(button).not.toBeNull();
	expect(button?.disabled).toBe(false);
	act(() => button?.click());
	expect(onImplement).toHaveBeenCalledOnce();

	act(() => {
		root.render(
			<CanvasCornerActions
				offsetTop={0}
				historyOpen={false}
				density="icons"
				onExport={() => {}}
				materials={{ selectedCount: 0, totalCount: 2, progress: null, onPick: () => {} }}
				implement={{ selectedCount: 0, totalCount: 2, disabledReason: "streaming", onImplement }}
				onToggleHistory={() => {}}
			/>,
		);
	});
	const disabledBtn = host.querySelector("button[aria-label='canvas.implement.label']") as HTMLButtonElement | null;
	expect(disabledBtn?.disabled).toBe(true);
	expect(disabledBtn?.title).toBe("streaming");
	expect(disabledBtn?.textContent).toBe("");
	act(() => root.unmount());
	host.remove();
});

it("renders the moonvy update action when provided and dispatches clicks", () => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	const onOpen = vi.fn();
	act(() => {
		root.render(
			<CanvasCornerActions
				offsetTop={0}
				historyOpen={false}
				onExport={() => {}}
				materials={{ selectedCount: 0, totalCount: 1, progress: null, onPick: () => {} }}
				moonvyUpdate={{ onOpen }}
				onToggleHistory={() => {}}
			/>,
		);
	});
	const button = host.querySelector("button[aria-label='canvas.moonvy.update']") as HTMLButtonElement | null;
	expect(button).not.toBeNull();
	act(() => button?.click());
	expect(onOpen).toHaveBeenCalledOnce();
	act(() => root.unmount());
	host.remove();
});

it("非同步项目无入口，有更新时提供同步，忙碌或查看历史时禁用", () => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	const onOpen = vi.fn();
	const renderStatus = (state: "unavailable" | "behind", busy = false, historyOpen = false) => act(() => {
		root.render(
			<CanvasCornerActions
				offsetTop={0}
				historyOpen={historyOpen}
				onExport={() => {}}
				materials={{ selectedCount: 0, totalCount: 1, progress: null, onPick: () => {} }}
				gitSync={{ status: { state, checkedAt: 0, behindCount: 1, aheadCount: 0, localChanges: [] }, busy, onOpen }}
				onToggleHistory={() => {}}
			/>,
		);
	});
	const button = () => host.querySelector<HTMLButtonElement>('button[aria-label^="gitSync."]');
	renderStatus("unavailable");
	expect(button()).toBeNull();
	renderStatus("behind");
	expect(button()?.textContent).toContain("gitSync.behind");
	act(() => button()?.click());
	expect(onOpen).toHaveBeenCalledOnce();
	renderStatus("behind", true);
	expect(button()?.disabled).toBe(true);
	renderStatus("behind", false, true);
	expect(button()?.disabled).toBe(true);
	act(() => root.unmount());
	host.remove();
});
