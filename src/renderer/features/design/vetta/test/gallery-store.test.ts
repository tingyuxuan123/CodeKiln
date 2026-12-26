import { beforeEach, describe, expect, it, vi } from "vitest";

const listProjects = vi.fn();
const readDir = vi.fn();
const readPsOriginal = vi.fn();
const readPsCover = vi.fn();
const loadCover = vi.fn(async (..._args: unknown[]): Promise<string | null> => "data:image/jpeg;cached");
const composeCover = vi.fn(async (..._args: unknown[]) => "data:image/jpeg;composed");

vi.mock("../src/plugin-context", () => ({
	getPluginCtx: () => ({
		official: {
			projects: { list: () => listProjects() },
			sessions: { listRunningCwds: async () => [] },
		},
		fs: {
			readDir: (path: string) => readDir(path),
			stat: async () => ({ size: 1, modifiedAt: 1, createdAt: 0 }),
			readFile: async () => ({ content: ":root { --color-primary: #111; }" }),
		},
	}),
}));
vi.mock("../src/canvas/raster-cache", () => ({
	loadCover: (...args: unknown[]) => loadCover(...args),
	saveCover: async () => undefined,
}));
vi.mock("../src/canvas/cover-compose", () => ({
	composeCover: (...args: unknown[]) => composeCover(...args),
}));
vi.mock("../../host/ps-original", () => ({
	readPsOriginal: (projectId: string) => readPsOriginal(projectId),
	readPsCover: (original: unknown) => readPsCover(original),
}));

function project(path: string) {
	return { path, name: path.split("/").at(-1) };
}

function entries(path: string) {
	return [{ name: "main.vetd", path: `${path}/main.vetd`, isDirectory: true, size: 0, modifiedAt: 1 }];
}

function original(projectId: string) {
	return { projectId, name: "Shop PS", modifiedAt: 3, scale: 2, boards: [{ title: "Checkout" }], assets: [] };
}

beforeEach(() => {
	vi.resetModules();
	listProjects.mockReset().mockImplementation(async () => ({
		workspacePath: "/work",
		projects: [project("/work/a"), project("/work/b"), project("/work/c")],
	}));
	readDir.mockReset().mockImplementation(async (path: string) => (path.endsWith("/designs") ? [] : entries(path)));
	readPsOriginal.mockReset().mockImplementation(async (projectId: string) => original(projectId));
	readPsCover.mockReset().mockResolvedValue("data:image/jpeg;thumbnail");
	loadCover.mockReset().mockResolvedValue("data:image/jpeg;cached");
	composeCover.mockReset().mockResolvedValue("data:image/jpeg;composed");
});

describe("gallery background work", () => {
	it("keeps the same ordered cards while processing at most two covers at once", async () => {
		let release!: () => void;
		let startedTwo!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const firstTwo = new Promise<void>((resolve) => { startedTwo = resolve; });
		let active = 0;
		let peak = 0;
		loadCover.mockImplementation(async () => {
			active++;
			peak = Math.max(peak, active);
			if (active === 2) startedTwo();
			await gate;
			active--;
			return "data:image/jpeg;cached";
		});
		const { loadGallery } = await import("../src/gallery/gallery-store");
		const pending = loadGallery();
		await firstTwo;
		expect(loadCover).toHaveBeenCalledTimes(2);
		expect(peak).toBe(2);
		release();
		const first = await pending;
		expect(first.cards.map((card) => card.name)).toEqual(["a", "b", "c"]);
		expect(peak).toBe(2);
		expect(composeCover).not.toHaveBeenCalled();

		listProjects.mockResolvedValue({ workspacePath: "/work", projects: [project("/work/new")] });
		readDir.mockImplementation(async (path: string) => (path === "/work/new/designs" ? entries(path) : []));
		const second = await loadGallery();
		expect(second.cards.map((card) => card.name)).toEqual(["new"]);
		expect(second.cards[0]?.cover?.vetdPath).toBe("/work/new/designs/main.vetd");
		expect(listProjects).toHaveBeenCalledTimes(2);
	});

	it("按登记 ID 找回历史 PS 原稿，同目录可编辑设计单列为卡，封面只走各自的读取器", async () => {
		listProjects.mockResolvedValue({
			workspacePath: "/work",
			projects: [
				{ ...project("/work/a"), projectId: "ps-a" },
				{ ...project("/work/b"), projectId: "ps-b" },
				project("/work/legacy"),
			],
			archivedProjects: [{ ...project("/work/hidden"), projectId: "hidden" }],
		});
		readDir.mockImplementation(async (path: string) => (path === "/work/b" ? entries(path) : []));
		const { loadGallery } = await import("../src/gallery/gallery-store");
		const { cards } = await loadGallery();
		expect(cards.map((card) => [card.cwd, card.psOriginal?.projectId, card.cover?.vetdPath])).toEqual([
			["/work/a", "ps-a", undefined],
			["/work/b", "ps-b", undefined],
			["/work/b", undefined, "/work/b/main.vetd"],
		]);
		expect(cards[0]).toMatchObject({ designs: [], coverDataUrl: "data:image/jpeg;thumbnail", modifiedAt: 3 });
		expect(readPsOriginal.mock.calls).toEqual([["ps-a"], ["ps-b"]]);
		expect(readPsCover).toHaveBeenCalledWith(original("ps-b"));
		expect(loadCover).toHaveBeenCalledExactlyOnceWith("/work/b/main.vetd");
		expect(readDir.mock.calls.flat()).not.toContain("/work/a/design-resources/ps-handoff");
	});

	it("坏原稿不影响同项目 .vetd，丢失缩略图或旧封面读失败仍保留卡", async () => {
		listProjects.mockResolvedValue({
			workspacePath: "/work",
			projects: ["a", "b", "c"].map((id) => ({ ...project(`/work/${id}`), projectId: id })),
		});
		readPsOriginal.mockRejectedValueOnce(new Error("broken")).mockResolvedValueOnce(null);
		readPsCover.mockRejectedValue(new Error("no thumbnail"));
		loadCover.mockRejectedValueOnce(new Error("cache unavailable"));
		const { loadGallery } = await import("../src/gallery/gallery-store");
		const { cards } = await loadGallery();
		expect(cards.map((card) => [card.name, !!card.psOriginal, !!card.coverDataUrl])).toEqual([
			["c", true, false], ["a", false, false], ["b", false, true], ["c", false, true],
		]);
	});

	it("原稿探测与缩略图解码有并发上限；中止后不继续探测或改写完整缓存", async () => {
		const { getCachedSnapshot, loadGallery } = await import("../src/gallery/gallery-store");
		listProjects.mockResolvedValue({
			workspacePath: "/work",
			projects: Array.from({ length: 10 }, (_, i) => ({ ...project(`/work/${i}`), projectId: `${i}` })),
		});
		readDir.mockResolvedValue([]);
		let scanning = 0, decoding = 0, scanPeak = 0, coverPeak = 0;
		readPsOriginal.mockImplementation(async (id: string) => {
			scanPeak = Math.max(scanPeak, ++scanning);
			await Promise.resolve();
			scanning--;
			return original(id);
		});
		readPsCover.mockImplementation(async () => {
			coverPeak = Math.max(coverPeak, ++decoding);
			await Promise.resolve();
			decoding--;
			return null;
		});
		const first = await loadGallery();
		expect(first.cards).toHaveLength(10);
		expect(scanPeak).toBeLessThanOrEqual(4);
		expect(coverPeak).toBe(2);
		const controller = new AbortController();
		readPsCover.mockClear();
		readPsOriginal.mockClear().mockImplementationOnce(async () => {
			await Promise.resolve();
			controller.abort();
			return null;
		});
		await expect(loadGallery(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
		expect(readPsOriginal.mock.calls.length).toBeLessThanOrEqual(4);
		expect(readPsCover).not.toHaveBeenCalled();
		expect(getCachedSnapshot()).toBe(first);
	});

	it("leaving during a scan keeps the previous complete snapshot and starts no more projects", async () => {
		const { getCachedSnapshot, loadGallery } = await import("../src/gallery/gallery-store");
		const first = await loadGallery();
		let resolveList!: (value: unknown) => void;
		listProjects.mockImplementation(() => new Promise((resolve) => { resolveList = resolve; }));
		readDir.mockClear();
		const controller = new AbortController();
		const pending = loadGallery(controller.signal);
		controller.abort();
		resolveList({ workspacePath: "/work", projects: [project("/work/new")] });
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		expect(readDir).not.toHaveBeenCalled();
		expect(getCachedSnapshot()).toBe(first);
	});
});
