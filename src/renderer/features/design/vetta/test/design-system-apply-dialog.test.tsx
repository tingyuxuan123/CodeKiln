/**
 * 「应用设计体系」的二次确认必须真的看得见、点得动。
 *
 * 复现的 bug：点「应用 X」之后确认框已经挂上，但它的内容走宿主 Dialog 的
 * portal，拿到的是宿主 Z_INDEX（51），而宫格自己用插件私有的 z-1000 —— 于是
 * 确认框被宫格整个盖住，唯一在桌面最上层的是 ConfirmLayer 那个**透明**的
 * z-1010 壳：所有鼠标命中它，宫格和确认框都点不动，用户看到的就是「应用之后
 * 整个应用卡死」。
 *
 * 第二条断言盯的是同一个入口上的另一个坑：浮层的 pointerdown 会沿 React 树冒泡
 * 到画布根，画布根无条件 setPointerCapture，把随后的 click 改派走（见
 * TemplateGalleryDialog / HistoryDrawer 里的同名说明），确认按钮就永远收不到点击。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@vetta-org/plugin-sdk", () => ({
	useTranslation: () => ({
		t: (key: string, params?: Record<string, string>) =>
			params ? `${key}:${Object.values(params).join(",")}` : key,
		locale: "zh",
	}),
}));

const ctxMock = vi.hoisted(() => ({
	fs: {
		readFile: () => Promise.reject(new Error("missing")),
		listFilesRecursive: () => Promise.resolve([]),
		stat: () => Promise.resolve(null),
	},
	ui: { openExternal: () => Promise.resolve() },
	conversation: { sendPrompt: () => Promise.resolve() },
	i18n: { locale: "zh" },
}));
vi.mock("../src/plugin-context", () => ({
	getPluginCtx: () => ctxMock,
	notify: () => undefined,
}));

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DesignSystemDialog } from "../src/canvas/DesignSystemDialog";
import { resetDesignSystems, setDesignSystems } from "../src/design-systems/registry";
import type { DesignSystem } from "../src/design-systems/types";
import type { DesignSession } from "../src/vetd/design-session";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class InertObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}
vi.stubGlobal("IntersectionObserver", InertObserver);
vi.stubGlobal("ResizeObserver", InertObserver);

function system(id: string, name: string): DesignSystem {
	return {
		id,
		name,
		category: "dev",
		vibe: "dark",
		blurb: "blurb",
		resources: [],
		themeCss: "@theme { --color-primary: #000; }",
		designMd: `# ${name}`,
	};
}

const session = {
	dirPath: "/designs/space-atlas.vetd",
	vetdPath: "/designs/space-atlas.vetd",
	manifest: { frames: [{ id: "index", file: "frames/index.tsx", title: "Index" }] },
} as unknown as DesignSession;

let host: HTMLDivElement;
let root: Root;
let canvasPointerDowns: number;

/** 画布根：真实实现里这里会 setPointerCapture，把事件从浮层手里抢走。 */
function CanvasRoot({ children }: { children: React.ReactNode }) {
	return (
		<div data-testid="canvas-root" onPointerDown={() => (canvasPointerDowns += 1)}>
			{children}
		</div>
	);
}

function buttonStartingWith(text: string, scope: ParentNode = document): HTMLButtonElement {
	const found = [...scope.querySelectorAll("button")].find((button) =>
		(button.textContent ?? "").startsWith(text),
	);
	if (!found) throw new Error(`button not found: ${text}`);
	return found;
}

/** 宫格里的体系卡片：文案前面还压着缩略图（"Aa"、列表行…），只能按包含匹配。 */
function systemCard(name: string): HTMLButtonElement {
	const found = [...document.querySelectorAll<HTMLButtonElement>(".grid > button")].find((button) =>
		(button.textContent ?? "").includes(name),
	);
	if (!found) throw new Error(`system card not found: ${name}`);
	return found;
}

function zIndexOf(element: Element | null): number {
	if (!element) return Number.NaN;
	return Number.parseInt(getComputedStyle(element).zIndex, 10);
}

/** 宫格本体：单个 fixed 节点同时当遮罩和面板，所以就是 role=dialog 的父节点。 */
function galleryLayer(): Element | null {
	return document.querySelector(`[role="dialog"]`)?.parentElement ?? null;
}

async function flush(): Promise<void> {
	await act(async () => {
		for (let index = 0; index < 8; index += 1) await Promise.resolve();
	});
}

async function openConfirm(): Promise<void> {
	await act(async () => root.render(<CanvasRoot><DesignSystemDialog session={session} open onClose={() => undefined} /></CanvasRoot>));
	await flush();
	await act(async () => systemCard("Stripe").click());
	await act(async () => buttonStartingWith("ds.apply.named").click());
	await flush();
}

beforeEach(() => {
	canvasPointerDowns = 0;
	setDesignSystems([system("linear", "Linear"), system("stripe", "Stripe")]);
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	document.body.innerHTML = "";
	resetDesignSystems();
	vi.unstubAllGlobals();
});

it("keeps the apply confirmation above the gallery instead of under a transparent shell", async () => {
	await openConfirm();

	const popup = document.querySelector('[data-slot="dialog-popup"]');
	const viewport = document.querySelector('[data-slot="dialog-viewport"]');
	expect(popup).not.toBeNull();
	// 确认框的内容层必须真的高过宫格，否则它被盖住、点击全落在遮罩上。
	expect(zIndexOf(viewport)).toBeGreaterThan(zIndexOf(galleryLayer()));
});

it("does not let the gallery confirm hand its clicks to the canvas root", async () => {
	await openConfirm();

	const confirmButton = buttonStartingWith("ds.confirm.apply");
	await act(async () => {
		confirmButton.dispatchEvent(new Event("pointerdown", { bubbles: true }));
	});
	expect(canvasPointerDowns).toBe(0);

	// 对照：真正落在画布上的 pointerdown 仍然要进画布根，别把画布手势一起关掉。
	await act(async () => {
		document.querySelector('[data-testid="canvas-root"]')?.dispatchEvent(
			new Event("pointerdown", { bubbles: true }),
		);
	});
	expect(canvasPointerDowns).toBe(1);
});

it("shows the picked system's own tagline instead of a raw i18n key", async () => {
	await act(async () =>
		root.render(
			<CanvasRoot>
				<DesignSystemDialog session={session} open onClose={() => undefined} />
			</CanvasRoot>,
		),
	);
	await flush();
	await act(async () => systemCard("Stripe").click());

	// 远端条目的 id 不会预先出现在 locales 里：兜底文案是条目自带的 blurb，
	// 绝不能把 `ds.tagline.stripe` 这种裸键念给用户。
	expect(document.body.textContent).toContain("blurb");
	expect(document.body.textContent).not.toContain("ds.tagline.");
});
