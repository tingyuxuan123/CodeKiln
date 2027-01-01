import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@vetta-org/plugin-sdk", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../src/plugin-context", () => ({
	getPluginCtx: () => ({ ui: { openExternal: () => Promise.resolve() } }),
	notify: () => {},
}));

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { InteractionView } from "../src/interaction/InteractionView";
import type { DesignSession } from "../src/vetd/design-session";
import type { InteractionMode } from "../src/vetd/interaction-mode";
import type { VetdFrameEntry, VetdManifest } from "../src/vetd/manifest-types";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class StubResizeObserver {
	observe(): void {}
	disconnect(): void {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= StubResizeObserver;

function frame(id: string, width: number, height: number, x = 0): VetdFrameEntry {
	return { id, title: id, file: `frames/${id}.tsx`, x, y: 0, width, height, meta: { width, height, title: id } };
}

function fakeSession(manifest: Partial<VetdManifest>): { session: DesignSession; modes: InteractionMode[] } {
	const modes: InteractionMode[] = [];
	const session = {
		manifest: { version: 1, type: "vetta-design", canvas: { x: 0, y: 0, zoom: 1 }, frames: [], ...manifest },
		on: () => ({ dispose: () => {} }),
		readThemeCss: async () => "@theme {\n  --color-background: #faf7f2;\n}",
		setInteractionMode: (mode: InteractionMode) => {
			modes.push(mode);
			(session as unknown as { manifest: VetdManifest }).manifest.interactionMode = mode;
		},
	} as unknown as DesignSession;
	return { session, modes };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

let instance = 0;

/** 每次渲染都是新实例（key 不同）：iframe 的 src 只在挂载时算一次。 */
async function render(session: DesignSession, active = true): Promise<void> {
	instance += 1;
	await act(async () => {
		root.render(<InteractionView key={instance} port={5173} session={session} active={active} trailingSlot={<span>toggle</span>} />);
		await Promise.resolve();
	});
}

async function pickPhone(name: string): Promise<void> {
	act(() => host.querySelector<HTMLButtonElement>("[aria-label='interaction.switchDevice']")!.click());
	const item = [...host.querySelectorAll<HTMLElement>("[role=menuitemradio]")].find((el) => el.textContent?.startsWith(name));
	await act(async () => item!.click());
}

describe("InteractionView", () => {
	it("桌面首屏仍为 900，按当前路由下发清单稿高；检查视口和手选设备不继承稿高", async () => {
		const home = frame("frame-1", 1440, 900);
		home.height = 1680; // Inspector 只写清单；TSX 元数据仍是 900。
		const { session } = fakeSession({ frames: [home, frame("next", 1440, 2000)] });
		await render(session);
		const iframe = host.querySelector("iframe")!;
		expect([iframe.style.width, iframe.style.height]).toEqual(["1440px", "900px"]);
		const postMessage = vi.fn();
		Object.defineProperty(iframe, "contentWindow", { value: { postMessage } });
		const config = () => postMessage.mock.calls.findLast(([data]) => data.type === "interaction-config")?.[0];
		act(() => { iframe.dispatchEvent(new Event("load")); });
		expect(config()).toMatchObject({ frameId: "frame-1", artboardHeight: 1680 });
		act(() => {
			window.dispatchEvent(new MessageEvent("message", {
				source: iframe.contentWindow, origin: "http://127.0.0.1:5173",
				data: { vetd: true, type: "navigated", path: "/next", frameId: "next" },
			}));
		});
		expect(config()).toMatchObject({ frameId: "next", artboardHeight: 2000 });
		const viewport = (action: string) => {
			act(() => host.querySelector<HTMLButtonElement>("[aria-label^='responsiveCheck.viewport ']")!.click());
			act(() => [...host.querySelectorAll("button")].find((el) => el.textContent?.startsWith(action))!.click());
		};
		viewport("responsiveCheck.preset.phone");
		expect(iframe.style.height).toBe("844px");
		expect(config().artboardHeight).toBeNull();
		viewport("responsiveCheck.defaultViewport");
		expect(config().artboardHeight).toBe(2000);
		await pickPhone('MacBook Pro 14"');
		expect(config().artboardHeight).toBeNull();
		expect(host.querySelector("iframe")).toBe(iframe);
	});

	it("二倍稿切换手机时按屏宽等比适配，高度跟随设备，切回原稿保留页面", async () => {
		const home = frame("index", 750, 1547);
		const { session, modes } = fakeSession({ frames: [home], interactionMode: "mobile", statusBar: "none" });
		await render(session);
		const iframe = host.querySelector("iframe")!;
		const size = () => [iframe.style.width, iframe.style.height];
		expect(size()).toEqual(["750px", "1547px"]);
		expect(host.querySelector(".device.vetd-no-island")).not.toBeNull();
		for (const [name, w, h] of [["iPhone 17 Pro Max", 440, 956], ["iPhone 17 Pro402", 402, 874], ["iPhone SE", 375, 667]] as const) {
			await pickPhone(name);
			const screen = host.querySelector<HTMLElement>(".device-screen")!;
			expect([screen.style.width, screen.style.height]).toEqual([`${w}px`, `${h}px`]);
			expect(host.querySelector("iframe")).toBe(iframe);
			expect(iframe.style.width).toBe("750px");
			const scale = Number(iframe.style.transform.match(/^scale\((.+)\)$/)?.[1]);
			expect(scale * 750).toBeCloseTo(w);
			expect(parseFloat(iframe.style.height) * scale).toBeGreaterThanOrEqual(h - 0.01);
			expect(parseFloat(iframe.style.height) * scale).toBeLessThan(h + 1);
			if (name !== "iPhone SE") expect(host.querySelector(".device.vetd-no-island")).not.toBeNull();
			expect(host.querySelector(`[aria-label="responsiveCheck.viewport ${w}×${h}"]`)).not.toBeNull();
		}
		await pickPhone("interaction.device.follow");
		expect(size()).toEqual(["750px", "1547px"]);
		expect(iframe.style.transform).toBe("");
		expect(modes).toEqual([]);
		expect(home).toMatchObject({ width: 750, height: 1547 });
	});

	it("13 mini 预览倍图时按页面比例裁圆角，状态栏两端可见，屏幕自身不可滚动", async () => {
		await render(fakeSession({ frames: [frame("index", 750, 1547)], interactionMode: "mobile", statusBar: "none" }).session);
		await pickPhone("iPhone 13 mini");
		const screen = host.querySelector<HTMLElement>(".device-screen")!;
		expect(screen.style.borderRadius).toBe("24.5px");
		expect(screen.parentElement!.style.borderRadius).toBe("43.5px");
		expect(screen.style.overflow).toBe("clip");
		await pickPhone("interaction.device.follow");
		expect(host.querySelector<HTMLElement>(".device-screen")!.style.borderRadius).toBe("");
	});

	it.each(["none", "flat"] as const)("手选刘海机型仍遵守 %s 状态栏设置，普通宽度按设备实际尺寸重排", async (statusBar) => {
		await render(fakeSession({ frames: [frame("index", 393, 852)], statusBar }).session);
		await pickPhone("iPhone 14");
		const iframe = host.querySelector("iframe")!;
		expect([iframe.style.width, iframe.style.height, iframe.style.transform]).toEqual(["390px", "844px", ""]);
		expect(host.querySelector(".device-iphone-14.vetd-no-island")).not.toBeNull();
	});

	it("二倍稿的自定义视口仍按原始 CSS 像素检查，切回默认预览恢复手机适配", async () => {
		await render(fakeSession({ frames: [frame("index", 750, 1547)], interactionMode: "mobile" }).session);
		await pickPhone("iPhone 17 Pro Max");
		const changeViewport = async (size: string, action: string) => {
			act(() => host.querySelector<HTMLButtonElement>(`[aria-label='responsiveCheck.viewport ${size}']`)!.click());
			const item = [...host.querySelectorAll("button")].find((el) => el.textContent?.startsWith(action));
			await act(async () => item!.click());
		};
		await changeViewport("440×956", "responsiveCheck.preset.phone");
		const iframe = host.querySelector("iframe")!;
		expect([iframe.style.width, iframe.style.height, iframe.style.transform]).toEqual(["390px", "844px", ""]);
		await changeViewport("390×844", "responsiveCheck.defaultViewport");
		expect(host.querySelector("iframe")?.style.width).toBe("750px");
	});

	it("默认进入首页：有 index 就是它，iframe 以首页画框的设计尺寸渲染", async () => {
		const { session } = fakeSession({ frames: [frame("login", 390, 844), frame("index", 1440, 900, 500)] });
		await render(session);
		const iframe = host.querySelector("iframe");
		expect(iframe?.getAttribute("src")).toBe("http://127.0.0.1:5173/");
		expect(iframe?.style.width).toBe("1440px");
		expect(iframe?.style.height).toBe("900px");
	});

	it("没有 index 时首页回落到字典序第一帧（视口尺寸取它），没有画框不起 iframe", async () => {
		await render(fakeSession({ frames: [frame("b", 390, 844), frame("a", 1280, 800)] }).session);
		expect((host.querySelector("iframe") as HTMLElement).style.width).toBe("1280px");
		await render(fakeSession({ frames: [] }).session);
		expect(host.querySelector("iframe")).toBeNull();
	});

	it("设备类别：存了用存的，老文档按首页尺寸推断（按钮的图标和提示反映它）", async () => {
		const title = (): string => (host.querySelector("[aria-label='interaction.switchDevice']") as HTMLElement).title;
		await render(fakeSession({ frames: [frame("index", 390, 844)] }).session);
		expect(title()).toContain("interaction.mode.mobile");
		await render(fakeSession({ frames: [frame("index", 390, 844)], interactionMode: "other" }).session);
		expect(title()).toContain("interaction.mode.other");
	});

	it("选一个纸张预设，设备类型随之写回会话（没有单独的类型选择）", async () => {
		const { session, modes } = fakeSession({ frames: [frame("index", 1440, 900)] });
		await render(session);
		act(() => (host.querySelector("[aria-label='interaction.switchDevice']") as HTMLElement).click());
		expect(host.textContent).not.toContain("interaction.deviceType");
		act(() => (host.querySelector("[aria-label='canvas.size.category.paper']") as HTMLElement).click());
		const a4 = [...host.querySelectorAll<HTMLElement>("[role=menuitemradio]")].find((item) => item.textContent?.startsWith("A4"));
		await act(async () => a4?.click());
		expect(modes).toEqual(["other"]);
	});

	it("不在交互模式时整块隐藏但保持挂载", async () => {
		const { session } = fakeSession({ frames: [frame("index", 390, 844)] });
		await render(session, false);
		const view = host.firstElementChild as HTMLElement;
		expect(view.style.visibility).toBe("hidden");
		expect(host.querySelector("iframe")).not.toBeNull();
	});

	it("顶部条：左边是导航，设备类别在右边，开关在最右端，且顶部条没有自己的底色", async () => {
		const { session } = fakeSession({ frames: [frame("index", 1440, 900)] });
		await render(session);
		const header = host.querySelector("[aria-hidden] > .z-10") as HTMLElement;
		expect(header.className).not.toMatch(/\bbg-/);
		const order = [...header.querySelectorAll<HTMLElement>("button, select")].map(
			(element) => element.getAttribute("aria-label") ?? element.textContent ?? "",
		);
		const index = (label: string): number => order.findIndex((entry) => entry.includes(label));
		// 设计 / 交互开关在最右端。
		expect(header.lastElementChild?.textContent).toBe("toggle");
		expect(index("interaction.back")).toBeLessThan(index("interaction.switchDevice"));
		expect(index("interaction.home")).toBeLessThan(index("interaction.openExternal.short"));
	});

	it("底色和点阵与画布一致（vetd-canvas-bg），之上只有一层不挡点击的底部渐变", async () => {
		await render(fakeSession({ frames: [frame("index", 1440, 900)] }).session);
		const root = host.querySelector("[aria-hidden]") as HTMLElement;
		expect(root.className).toContain("vetd-canvas-bg");
		// 不再自己指定底色，也没有灰色夹层。
		expect(root.style.backgroundColor).toBe("");
		// 渐变的具体取值见 stage.ts 的 stageGlow 单测（happy-dom 解析不了 color-mix）。
		expect(root.querySelectorAll(":scope > .pointer-events-none.absolute.inset-0")).toHaveLength(1);
	});

	it("头部不换行：不带 flex-wrap，宽度不够靠逐级收起而不是掉到第二行", async () => {
		await render(fakeSession({ frames: [frame("index", 1440, 900)] }).session);
		const header = host.querySelector("[aria-hidden] > .z-10") as HTMLElement;
		expect(header.className).not.toContain("flex-wrap");
	});

	it("选了别的类别的设备预设：设备类型跟着切，视口就是预设的尺寸；选回跟随设计稿则恢复", async () => {
		const { session, modes } = fakeSession({ frames: [frame("index", 393, 852)], interactionMode: "mobile" });
		await render(session);
		const iframeWidth = (): string => (host.querySelector("iframe") as HTMLElement).style.width;
		expect(iframeWidth()).toBe("393px");
		const open = (): void => act(() => (host.querySelector("[aria-label='interaction.switchDevice']") as HTMLElement).click());
		open();
		act(() => (host.querySelector("[aria-label='canvas.size.category.desktop']") as HTMLElement).click());
		const mac = [...host.querySelectorAll<HTMLElement>("[role=menuitemradio]")].find((item) => item.textContent?.startsWith('MacBook Pro 14"'));
		await act(async () => mac?.click());
		expect(modes).toEqual(["desktop"]);
		expect(iframeWidth()).toBe("1512px");
		// 选回「跟随设计稿」：设备类型还是桌面端（它已经改了），但视口回到稿子自己的尺寸。
		open();
		const follow = [...host.querySelectorAll<HTMLElement>("[role=menuitemradio]")].find((item) => item.textContent === "interaction.device.follow");
		await act(async () => follow?.click());
		expect(iframeWidth()).toBe("393px");
	});
});
