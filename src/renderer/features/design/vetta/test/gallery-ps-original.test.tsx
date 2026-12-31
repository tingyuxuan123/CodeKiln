import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GalleryView } from "../src/gallery/GalleryView";
import { getCachedSnapshot } from "../src/gallery/gallery-store";

const fake = vi.hoisted(() => ({
	list: vi.fn(), archive: vi.fn(), reveal: vi.fn(), navigation: vi.fn(), openCanvas: vi.fn(),
	commit: vi.fn(), header: vi.fn(),
}));
vi.mock("@vetta-org/plugin-sdk", () => {
	const t = (key: string, params?: { count?: number }) => params?.count === undefined ? key : `${key}:${params.count}`;
	return { useTranslation: () => ({ t, locale: "zh" }) };
});
vi.mock("../src/plugin-context", () => ({
	getPluginCtx: () => ({
		ui: { setWorkspaceViewHeader: fake.header },
		official: {
			projects: { list: fake.list, archive: fake.archive },
			shell: { showItemInFolder: fake.reveal },
			sessions: { listRunningCwds: async () => [] },
			navigation: { open: fake.navigation },
		},
		fs: {
			readDir: async (path: string) => path.endsWith("/designs") ? [] : [
				{ name: "editable.vetd", path: `${path}/editable.vetd`, isDirectory: true, modifiedAt: 1 },
			],
			stat: async () => null,
			readFile: async () => ({ content: "" }),
		},
	}),
	notify: vi.fn(),
}));
vi.mock("../src/canvas/raster-cache", () => ({ loadCover: async () => "data:image/jpeg;cached" }));
vi.mock("../src/design-systems/index", () => ({ refreshDesignCatalog: vi.fn(), useCatalogState: () => ({ systems: [] }) }));
vi.mock("../src/gallery/DesignSystemGrid", () => ({ DesignSystemGrid: () => null }));
vi.mock("../src/gallery/use-gallery-columns", () => ({ useGalleryColumns: () => ({ ref: null, columns: 1 }) }));
vi.mock("../src/gallery/open-project", () => ({ openProjectFromGallery: fake.openCanvas, startDesignProject: vi.fn() }));
vi.mock("../src/gallery/start-from-system", () => ({ startDesignFromSystem: vi.fn() }));
vi.mock("../../host/ps-import", () => ({ commitPsHandoff: fake.commit }));
vi.mock("../../host/ps-original", () => ({
	readPsOriginal: async (projectId: string) => projectId === "alpha" ? {
		projectId, name: "Checkout", scale: 2, modifiedAt: 2, boards: [{ title: "Payment" }, { title: "Receipt" }], assets: [],
	} : null,
	readPsCover: async () => "data:image/jpeg;thumbnail",
}));
vi.mock("../../mounts/PsOriginalView", () => ({
	PsOriginalView: ({ projectId, cwd, onBack }: { projectId: string; cwd: string; onBack(): void }) => (
		<button type="button" data-viewer={projectId} onClick={onBack}>{cwd}</button>
	),
}));

const snapshot = {
	workspacePath: "/w",
	projects: ["alpha", "beta", "gamma"].map((name) => ({ name, path: `/w/${name}`, projectId: name })),
};
const host = document.createElement("div");
let root: Root;
beforeEach(async () => {
	vi.clearAllMocks();
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	fake.list.mockResolvedValue(snapshot);
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root.render(<GalleryView />));
});
afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
	vi.unstubAllGlobals();
});

function button(text: string) {
	const node = [...document.querySelectorAll("button")].find((element) => element.textContent?.includes(text));
	if (!node) throw new Error(`Missing button: ${text}`);
	return node;
}
const click = (text: string) => act(async () => button(text).click());
const header = () => fake.header.mock.calls.at(-1)?.[1];

it("首页与全部列表按项目去重，同一目录的 PS 和 .vetd 卡分别进原稿与编辑器", async () => {
	expect(host.textContent).toContain("gallery.hero.stat.projects:3");
	expect(host.textContent).toContain("gallery.hero.stat.designs:4");
	expect(host.textContent).toContain("gallery.count:3");
	expect(button("gallery.ps.original").textContent).toContain("gallery.ps.boardCount:2");
	await click("gallery.ps.original");
	expect(host.querySelector('[data-viewer="alpha"]')?.textContent).toBe("/w/alpha");
	expect(header()).toEqual({ hideTitle: true, immersive: false });
	await click("/w/alpha");
	expect(header().immersive).toBe(true);
	await click("gallery.section.more");
	expect(renderToStaticMarkup(header().left as ReactNode)).toContain("gallery.count:3");
	await click("gallery.ps.original");
	expect(header()).toEqual({ hideTitle: true, immersive: false });
	await click("/w/alpha");
	expect(host.textContent).toContain("gallery.projects.loadedAll");
	expect(fake.navigation).not.toHaveBeenCalled();
	expect(fake.openCanvas).not.toHaveBeenCalled();
	const editable = host.querySelector('img[src="data:image/jpeg;cached"]')?.closest("button");
	await act(async () => editable?.click());
	expect(fake.openCanvas).toHaveBeenCalledExactlyOnceWith({ cwd: "/w/alpha", vetdPath: "/w/alpha/editable.vetd" });
});

it("按原稿名和画板名搜索，只命中 PS，不误带同项目的编辑卡", async () => {
	const input = host.querySelector<HTMLInputElement>('input[aria-label="gallery.search"]');
	for (const query of ["CHECKout", "Receipt"]) {
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, query);
			input?.dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect(host.textContent).toContain("gallery.ps.original");
		expect(host.querySelectorAll("img")).toHaveLength(1);
		expect(host.textContent).toContain("gallery.hero.stat.projects:1");
	}
});

it("可编辑卡右键和默认点击走同一独立窗口入口、定位同一份稿，不跳转聊天",async()=>{
	const editable=host.querySelector('img[src="data:image/jpeg;cached"]')?.closest("button");
	await act(async () => editable?.click());
	await act(async()=>{editable?.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}));});
	expect(host.textContent).toContain("gallery.menu.code");
	await click("gallery.menu.window");
	expect(fake.openCanvas.mock.calls).toEqual(Array(2).fill([{ cwd: "/w/alpha", vetdPath: "/w/alpha/editable.vetd" }]));
	expect(fake.navigation).not.toHaveBeenCalled();
});

it("原稿右键只提供定位和隐藏，隐藏后同目录两张卡都不再出现", async () => {
	const menu = () => act(async () => {
		button("gallery.ps.original").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
	});
	await menu();
	expect(host.textContent).not.toContain("gallery.menu.export");
	await click("gallery.menu.reveal");
	expect(fake.reveal).toHaveBeenCalledExactlyOnceWith("/w/alpha");
	await menu();
	await click("gallery.menu.archive");
	await click("gallery.archive.confirm");
	expect(fake.archive).toHaveBeenCalledExactlyOnceWith("/w/alpha");
	expect(host.textContent).not.toContain("alpha");
	expect(host.textContent).not.toContain("gallery.ps.original");
	expect(getCachedSnapshot()?.cards.map((card) => card.cwd)).toEqual(["/w/beta", "/w/gamma"]);
});

it("拖入 .psvet 须先确认，成功后直接打开返回的原稿，不等重扫也不打开聊天或画布", async () => {
	const pkg = { packageId: "pkg", name: "Fresh", scale: 2, boards: [{ id: "b1", title: "A", width: 2, height: 2 }] };
	vi.stubGlobal("electronAPI", { design: {
		ps: async ({ op }: { op: string }) => op === "loadBuffer" ? { ok: true, package: pkg } : { ok: true },
		onPsIncoming: () => () => {},
	} });
	const refresh = Promise.withResolvers<typeof snapshot>();
	fake.list.mockReturnValueOnce(refresh.promise);
	fake.commit.mockResolvedValue({ projectId: "new-id", cwd: "/w/Fresh", boardCount: 1, assetCount: 0 });
	const event = new Event("drop", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "dataTransfer", { value: { files: [new File(["ps"], "fresh.psvet")] } });
	await act(async () => { host.firstElementChild?.dispatchEvent(event); });
	expect(document.querySelector("form")).not.toBeNull();
	expect(fake.commit).not.toHaveBeenCalled();
	await act(async () => {
		document.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
	});
	expect(fake.commit).toHaveBeenCalledTimes(1);
	expect(fake.list).toHaveBeenCalledTimes(2);
	expect(host.querySelector('[data-viewer="new-id"]')?.textContent).toBe("/w/Fresh");
	expect(document.querySelector("form")).toBeNull();
	await act(async () => refresh.resolve(snapshot));
	expect(host.querySelector('[data-viewer="new-id"]')).not.toBeNull();
	expect(fake.navigation).not.toHaveBeenCalled();
	expect(fake.openCanvas).not.toHaveBeenCalled();
});

it("设计卡按项目标识同步并刷新画廊，原稿和无远端的项目不显示入口", async () => {
	const gitSync = vi.fn(async ({ op }) => op === "status" ? { ok: true, status: { state: "behind" } } : { ok: true });
	vi.stubGlobal("electronAPI", { design: { gitSync } });
	const menu = (element: Element) => act(async () => {
		element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
	});
	await menu(button("gallery.ps.original"));
	expect(gitSync).not.toHaveBeenCalled();
	const editable = host.querySelector('img[src="data:image/jpeg;cached"]')!.closest("button")!;
	await menu(editable);
	const project = { kind: "project", projectId: "alpha" };
	expect(gitSync).toHaveBeenCalledWith({ op: "status", root: project });
	await click("gallery.menu.syncProject");
	expect(gitSync).toHaveBeenCalledWith({ op: "pullProject", root: project });
	expect(fake.list).toHaveBeenCalledTimes(2);
	gitSync.mockResolvedValueOnce({ ok: true, status: { state: "unavailable" } });
	await menu(editable);
	expect(host.textContent).not.toContain("gallery.menu.syncProject");
});
