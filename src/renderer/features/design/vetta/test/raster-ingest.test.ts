/**
 * 摄入 Worker 的生命周期：随位图库一起关掉，Worker 与它开着的数据库连接不留下来。
 *
 * 另外两件在这个宿主里必须成立的事：data URL 自己解码（渲染层 CSP 的 connect-src 不放行
 * data:，Worker 继承同一份策略，不能 fetch）；落库键与摄入 Worker 同源。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithEsbuild } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createIngest, decodeDataUrl, type IngestJob } from "../src/canvas/raster/ingest";

class FakeWorker {
	static created: FakeWorker[] = [];
	readonly posted: unknown[] = [];
	terminated = false;
	onmessage: ((event: MessageEvent) => void) | null = null;
	onerror: (() => void) | null = null;
	constructor() {
		FakeWorker.created.push(this);
	}
	postMessage(message: unknown): void {
		this.posted.push(message);
	}
	terminate(): void {
		this.terminated = true;
	}
}

const job: IngestJob = {
	cacheKey: "/design.vetd",
	dataUrl: "data:image/jpeg;base64,AA",
	sourceRatio: 1,
	sourceRect: { x: 0, y: 0, width: 10, height: 10 },
	targetRatio: 1,
	quality: 0.9,
	tiles: [
		{
			rect: { x: 0, y: 0, width: 10, height: 10 },
			record: { frameId: "a", ratio: 1, index: 0, rect: { x: 0, y: 0, width: 10, height: 10 }, frameWidth: 10, frameHeight: 10, stamp: "s", usedAt: 1 },
			derived: [],
		},
	],
};

afterEach(() => {
	FakeWorker.created = [];
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("createIngest", () => {
	it("terminates its worker and fails what is still in flight when disposed", async () => {
		vi.stubGlobal("Worker", FakeWorker);
		vi.stubGlobal("OffscreenCanvas", class {});
		const ingest = createIngest();
		const pending = ingest(job);
		expect(FakeWorker.created).toHaveLength(1);
		ingest.dispose();
		expect(FakeWorker.created[0].terminated).toBe(true);
		await expect(pending).rejects.toThrow("disposed");
		await expect(ingest(job)).rejects.toThrow("disposed");
		expect(FakeWorker.created).toHaveLength(1);
	});

	it("posts the tile keys and the derived keys the worker needs to write the cache", async () => {
		vi.stubGlobal("Worker", FakeWorker);
		vi.stubGlobal("OffscreenCanvas", class {});
		const ingest = createIngest();
		const pending = ingest({
			...job,
			tiles: [
				{
					...job.tiles[0],
					derived: [
						{ ...job.tiles[0].record, ratio: 0.5 },
						{ ...job.tiles[0].record, ratio: 0.125 },
					],
				},
			],
		});
		const message = FakeWorker.created[0].posted[0] as { keys: string[]; derivedKeys: string[][] };
		expect(message.keys).toEqual(["/design.vetd::a::1::0"]);
		expect(message.derivedKeys).toEqual([["/design.vetd::a::0.5::0", "/design.vetd::a::0.125::0"]]);
		ingest.dispose();
		await expect(pending).rejects.toThrow("disposed");
	});

	it("starts a worker that decodes the data URL itself, because the CSP refuses connect-src data:", async () => {
		const sources: Blob[] = [];
		const create = URL.createObjectURL.bind(URL);
		vi.spyOn(URL, "createObjectURL").mockImplementation((object: Blob | MediaSource) => {
			if (object instanceof Blob) sources.push(object);
			return create(object);
		});
		vi.stubGlobal("Worker", FakeWorker);
		vi.stubGlobal("OffscreenCanvas", class {});
		const ingest = createIngest();
		const pending = ingest(job);
		const source = await sources[0].text();
		expect(source).not.toMatch(/\bfetch\s*\(/);
		expect(source).toContain("decodeDataUrl");
		ingest.dispose();
		await expect(pending).rejects.toThrow("disposed");
	});

	it("runs the generated worker after minification renames module-level helpers", async () => {
		const raw = readFileSync(resolve(import.meta.dirname, "../src/canvas/raster/ingest.ts"), "utf8")
			.replace(/^import\s+[\s\S]*?;\s*$/gm, "")
			.replace(/^\s*export\s+/gm, "");
		const wrapped = `function makeFactory(RASTER_DB_NAME: string, TILE_STORE: string, CAPTURE_PIXEL_BUDGET: number, tileKeyOf: (a: string, b: string, c: number, d: number) => string, saveTiles: () => Promise<boolean>) {\n${raw}\nreturn createIngest;\n}`;
		const minified = await transformWithEsbuild(wrapped, "ingest.ts", {
			loader: "ts",
			minify: true,
		});
		const factory = new Function(`${minified.code}; return makeFactory;`)() as (
			dbName: string,
			tileStore: string,
			budget: number,
			tileKeyOf: (a: string, b: string, c: number, d: number) => string,
			saveTiles: () => Promise<boolean>,
		) => typeof createIngest;
		const minifiedCreateIngest = factory(
			"vetta-ui-design",
			"tiles",
			6_000_000,
			(a, b, c, d) => `${a}::${b}::${c}::${d}`,
			async () => false,
		);

		const sources: Blob[] = [];
		const create = URL.createObjectURL.bind(URL);
		vi.spyOn(URL, "createObjectURL").mockImplementation((object: Blob | MediaSource) => {
			if (object instanceof Blob) sources.push(object);
			return create(object);
		});
		vi.stubGlobal("Worker", FakeWorker);
		vi.stubGlobal("OffscreenCanvas", class {});

		const ingest = minifiedCreateIngest();
		const pending = ingest(job);
		const workerSource = await sources[0].text();
		const message = FakeWorker.created[0].posted[0];

		const replies: Array<{ id: number; tiles: Array<{ blob: Blob }> | null; error?: string }> = [];
		const workerSelf: {
			onmessage: ((event: { data: unknown }) => void) | null;
			postMessage: (reply: { id: number; tiles: Array<{ blob: Blob }> | null; error?: string }) => void;
		} = {
			onmessage: null,
			postMessage: (reply) => replies.push(reply),
		};
		const fakeIndexedDb = {
			open: () => {
				const request: { onerror?: () => void } = {};
				queueMicrotask(() => request.onerror?.());
				return request;
			},
		};
		new Function("self", "indexedDB", workerSource)(workerSelf, fakeIndexedDb);
		workerSelf.onmessage?.({ data: message });
		await vi.waitFor(() => expect(replies).toHaveLength(1));

		expect(replies[0].error).toBeUndefined();
		expect(replies[0].tiles).toHaveLength(1);
		expect(replies[0].tiles?.[0].blob).toBeInstanceOf(Blob);
		expect(replies[0].tiles?.[0].blob.type).toBe("image/jpeg");

		ingest.dispose();
		await expect(pending).rejects.toThrow("disposed");
	});
});

describe("decodeDataUrl", () => {
	it("decodes a base64 image data URL itself instead of fetching it", async () => {
		const fetch = vi.fn(() => Promise.reject(new Error("blocked by CSP")));
		vi.stubGlobal("fetch", fetch);
		const blob = decodeDataUrl("data:image/jpeg;base64,/9j/AA==");
		expect(blob.type).toBe("image/jpeg");
		expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0xff, 0xd8, 0xff, 0x00]);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("keeps a data URL without a media type usable", async () => {
		const blob = decodeDataUrl("data:;base64,QQ==");
		expect(blob.type).toBe("text/plain");
		expect(await blob.text()).toBe("A");
	});

	// 它会被 toString 拼进 Worker：只能靠 Worker 里也有的全局量，不能引用模块里的任何名字。
	it("works when serialised into the worker source", () => {
		const serialised = new Function(`return (${decodeDataUrl.toString()})`)() as typeof decodeDataUrl;
		expect(serialised("data:image/jpeg;base64,AA").type).toBe("image/jpeg");
	});
});
