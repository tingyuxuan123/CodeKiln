import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

/**
 * 设计开稿页的风格选择器：
 * - 受控：点卡只回调 `onSelect`，组件自己不留选中态、不写盘、不发送；
 * - 有界：默认只列 6 套，其余靠搜索和翻页；同一屏最多挂一个隔离样稿；
 * - 搜索 / 翻页 / 视口变化不得偷偷改选择；
 * - 加载中、无结果、失败+强制重试各有真实状态。
 */

// t 固定为稳定引用，对齐真实 plugin-sdk（useCallback 缓存）。
vi.mock("@vetta-org/plugin-sdk", () => {
	const t = (key: string, params?: Record<string, string>) =>
		params ? `${key}:${Object.values(params).join(",")}` : key;
	return { useTranslation: () => ({ t, locale: "zh" }) };
});

const refreshDesignCatalog = vi.hoisted(() => vi.fn(async () => {}));
// 只替换联网入口，列表与状态仍走真实 registry，才能覆盖 loading / failed 两条真实路径。
vi.mock("../src/design-systems/index", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/design-systems/index")>();
	return { ...actual, refreshDesignCatalog: refreshDesignCatalog as unknown as typeof actual.refreshDesignCatalog };
});
vi.mock("../src/plugin-context", () => ({ getPluginCtx: () => ({}) }));

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DesignDraftStarter } from "../../mounts/DesignDraftStarter";
import type { DesignSystem } from "../src/design-systems/types";
import {
	markCatalogFailed,
	markCatalogLoading,
	resetDesignSystems,
	setDesignSystems,
} from "../src/design-systems/registry";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function system(id: string, name: string): DesignSystem {
	return {
		id,
		name,
		category: "dev",
		vibe: "dark",
		blurb: `${name} blurb`,
		resources: [],
		themeCss: "@theme { --color-primary: #000; }",
		designMd: `# ${name}`,
	};
}

/** 8 套 = 两页，够验证「默认 6 张 + 翻页」，又不至于假装有 62 套。 */
const SYSTEMS: DesignSystem[] = [
	system("linear", "Linear"),
	system("stripe", "Stripe"),
	system("notion", "Notion"),
	system("vercel", "Vercel"),
	system("raycast", "Raycast"),
	system("framer", "Framer"),
	system("supabase", "Supabase"),
	system("resend", "Resend"),
];

let host: HTMLDivElement;
let root: Root;
let onSelect: Mock<(id: string | null) => void>;

beforeEach(() => {
	refreshDesignCatalog.mockClear();
	onSelect = vi.fn<(id: string | null) => void>();
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	setDesignSystems(SYSTEMS);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	document.body.innerHTML = "";
	resetDesignSystems();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function render(selectedId: string | null, disabled?: boolean): void {
	act(() => root.render(<DesignDraftStarter selectedId={selectedId} disabled={disabled} onSelect={onSelect} />));
}

function picker(): HTMLElement {
	const node = document.querySelector<HTMLElement>("[data-design-style-picker]");
	if (!node) throw new Error("missing design style picker");
	return node;
}

/** 风格卡：带 aria-pressed 的原生按钮。 */
function tiles(): HTMLButtonElement[] {
	return [...picker().querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
}

function tileNames(): string[] {
	return tiles().map((tile) => tile.getAttribute("aria-label")?.replace("newSession.styles.pick:", "") ?? "");
}

function searchBox(): HTMLInputElement {
	const input = picker().querySelector<HTMLInputElement>('input[aria-label="newSession.styles.search"]');
	if (!input) throw new Error("missing style search box");
	return input;
}

function buttonByLabel(label: string): HTMLButtonElement {
	const button = picker().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
	if (!button) throw new Error(`missing button ${label}`);
	return button;
}

function type(value: string): void {
	act(() => {
		const input = searchBox();
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
		setter?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

describe("DesignDraftStarter", () => {
	it("默认只列 6 套，点一项只上报一次选择", () => {
		render(null);

		expect(picker()).not.toBeNull();
		expect(tiles()).toHaveLength(6);
		expect(tileNames()).toEqual(["Linear", "Stripe", "Notion", "Vercel", "Raycast", "Framer"]);
		// 没有样稿的体系不挂空白 iframe。
		expect(document.querySelectorAll("iframe")).toHaveLength(0);

		act(() => tiles()[1]?.click());
		expect(onSelect).toHaveBeenCalledExactlyOnceWith("stripe");
		// 受控：自身的 aria-pressed 由 selectedId 决定，不因点击自说自话地变化。
		expect(tiles()[1]?.getAttribute("aria-pressed")).toBe("false");
	});

	it("浏览时用清单内的真实样稿，不依赖封面下载，也不改变选择", () => {
		vi.useFakeTimers();
		vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
		vi.stubGlobal("IntersectionObserver", class {
			constructor(private readonly visible: (entries: Array<{ isIntersecting: boolean }>) => void) {}
			observe() { this.visible([{ isIntersecting: true }]); }
			disconnect() {}
		});
		setDesignSystems(SYSTEMS.map((entry) => ({
			...entry,
			resources: [{ path: "demo.html", role: "demo", encoding: "text", bytes: 80,
				content: `<h1>${entry.name} actual sample</h1><script>never executed</script>` }],
		})));
		render(null);
		const frames = () => [...picker().querySelectorAll("iframe")];
		expect(frames()).toHaveLength(1);
		expect(frames()[0]?.srcdoc).toContain("Linear actual sample");
		expect(frames()[0]?.srcdoc).not.toContain("<script>");
		expect(frames()[0]?.getAttribute("sandbox")).toBe("allow-same-origin");
		expect(onSelect).not.toHaveBeenCalled();

		act(() => tiles()[1]?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
		act(() => vi.advanceTimersByTime(260));
		expect(frames()).toHaveLength(1);
		expect(frames()[0]?.srcdoc).toContain("Stripe actual sample");
		expect(onSelect).not.toHaveBeenCalled();
		act(() => tiles()[0]?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
		act(() => tiles()[2]?.focus());
		act(() => vi.advanceTimersByTime(260));
		expect(frames()[0]?.srcdoc).toContain("Notion actual sample");
		expect(onSelect).not.toHaveBeenCalled();

		act(() => tiles()[1]?.click());
		expect(onSelect).toHaveBeenCalledExactlyOnceWith("stripe");
	});

	it("aria-pressed 跟随 selectedId，再点已选中的卡就是清除", () => {
		render("stripe");

		expect(tiles().filter((tile) => tile.getAttribute("aria-pressed") === "true")).toHaveLength(1);
		expect(tiles()[1]?.getAttribute("aria-pressed")).toBe("true");

		act(() => tiles()[1]?.click());
		expect(onSelect).toHaveBeenCalledExactlyOnceWith(null);
	});

	it("显示当前选择，并给一个键盘可达的清除入口", () => {
		render("stripe");

		const clear = buttonByLabel("newSession.styles.clear");
		expect(clear.textContent).toContain("newSession.styles.selected:Stripe");

		act(() => clear.click());
		expect(onSelect).toHaveBeenCalledExactlyOnceWith(null);
	});

	it("搜索只改可见项，不动选择也不回调", () => {
		render("linear");

		type("notion");
		expect(tileNames()).toEqual(["Notion"]);
		expect(onSelect).not.toHaveBeenCalled();
		// 选择被搜索藏起来后依然有效，用户可以清除它。
		expect(buttonByLabel("newSession.styles.clear").textContent).toContain("newSession.styles.selected:Linear");

		type("");
		expect(tiles()).toHaveLength(6);
		expect(onSelect).not.toHaveBeenCalled();
	});

	it("搜索无结果时给空态，不回调", () => {
		render(null);

		type("zzz");
		expect(tiles()).toHaveLength(0);
		expect(picker().textContent).toContain("newSession.styles.empty");
		expect(onSelect).not.toHaveBeenCalled();
	});

	it("翻页有界，翻页不改选择", () => {
		render("resend");

		const prev = buttonByLabel("newSession.styles.prev");
		const next = buttonByLabel("newSession.styles.next");
		expect(prev.disabled).toBe(true);
		expect(picker().textContent).toContain("newSession.styles.page:1,2");

		act(() => next.click());
		expect(tileNames()).toEqual(["Supabase", "Resend"]);
		expect(picker().textContent).toContain("newSession.styles.page:2,2");
		expect(buttonByLabel("newSession.styles.next").disabled).toBe(true);
		expect(onSelect).not.toHaveBeenCalled();

		act(() => buttonByLabel("newSession.styles.prev").click());
		expect(tileNames()).toEqual(["Linear", "Stripe", "Notion", "Vercel", "Raycast", "Framer"]);
		expect(buttonByLabel("newSession.styles.prev").disabled).toBe(true);
		expect(onSelect).not.toHaveBeenCalled();
	});

	it("加载中给加载态，失败给解释和强制重试", () => {
		resetDesignSystems();
		act(() => markCatalogLoading());
		render(null);
		expect(picker().getAttribute("aria-busy")).toBe("true");
		expect(picker().textContent).toContain("newSession.styles.loading");
		expect(picker().querySelectorAll("button[aria-pressed]")).toHaveLength(0);

		act(() => markCatalogFailed());
		expect(picker().textContent).toContain("newSession.styles.failed.title");
		act(() => buttonByLabel("newSession.styles.retry").click());
		// 用户主动重试要跳过 TTL：force 是这条路径的全部意义。
		expect(refreshDesignCatalog).toHaveBeenCalledExactlyOnceWith({}, expect.any(Number), { force: true });
	});

	it("disabled 时不可选、不可搜索", () => {
		render("stripe", true);

		for (const tile of tiles()) expect(tile.disabled).toBe(true);
		expect(searchBox().disabled).toBe(true);
		act(() => tiles()[0]?.click());
		expect(onSelect).not.toHaveBeenCalled();
	});
});
