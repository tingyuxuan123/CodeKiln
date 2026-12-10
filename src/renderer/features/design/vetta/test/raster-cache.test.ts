/**
 * 位图库的打开：库被别的窗口挡住升级时，画布照样能用（这一回不用缓存），而不是一直等。
 * 还有画廊封面这一路旧接口（StyleCover 用）：存进去、读回来、通知订阅者。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

interface FakeRequest {
	result: { close(): void; onversionchange: (() => void) | null };
	transaction: null;
	onupgradeneeded: (() => void) | null;
	onsuccess: (() => void) | null;
	onerror: (() => void) | null;
	onblocked: (() => void) | null;
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

/**
 * 够用的假 IndexedDB：建表、读写单个键、清表。真 IDB 的成功回调早于事务完成，
 * 这里用微任务连 `onsuccess`、宏任务再连 `oncomplete`，顺序与真库一致。
 */
class FakeStore {
	readonly data = new Map<string, unknown>();
}

class FakeTransaction {
	oncomplete: (() => void) | null = null;
	onerror: (() => void) | null = null;
	onabort: (() => void) | null = null;
	constructor(private readonly stores: Map<string, FakeStore>) {
		setTimeout(() => this.oncomplete?.(), 0);
	}
	objectStore(name: string) {
		const data = this.stores.get(name)?.data;
		if (!data) throw new Error(`missing store ${name}`);
		return {
			put(value: unknown, key: string) {
				data.set(key, value);
				return {};
			},
			get(key: string) {
				const request = { result: data.get(key), onsuccess: null as (() => void) | null };
				queueMicrotask(() => request.onsuccess?.());
				return request;
			},
			delete(key: string) {
				data.delete(key);
				return {};
			},
			clear() {
				data.clear();
				return {};
			},
			getAll() {
				const request = { result: [...data.values()], onsuccess: null as (() => void) | null };
				queueMicrotask(() => request.onsuccess?.());
				return request;
			},
			getAllKeys() {
				const request = { result: [...data.keys()], onsuccess: null as (() => void) | null };
				queueMicrotask(() => request.onsuccess?.());
				return request;
			},
		};
	}
}

/** 装一个内存里的库。`seeded` 是升级前就有的表（模拟旧版渲染进程写下的旧格式）。 */
function fakeIndexedDb(seeded: Record<string, Record<string, unknown>> = {}, version = 3): ReadonlyMap<string, FakeStore> {
	const stores = new Map<string, FakeStore>();
	for (const [name, entries] of Object.entries(seeded)) {
		const store = new FakeStore();
		for (const [key, value] of Object.entries(entries)) store.data.set(key, value);
		stores.set(name, store);
	}
	let current = version;
	vi.stubGlobal("indexedDB", {
		open: (_name: string, next: number) => {
			const request = {
				result: null as unknown,
				transaction: null as FakeTransaction | null,
				onupgradeneeded: null as ((event: { oldVersion: number }) => void) | null,
				onsuccess: null as (() => void) | null,
				onerror: null as (() => void) | null,
				onblocked: null as (() => void) | null,
			};
			const db = {
				version: current,
				objectStoreNames: { contains: (name: string) => stores.has(name) },
				createObjectStore(name: string) {
					stores.set(name, new FakeStore());
					return {};
				},
				transaction(names: string | string[]) {
					const list = Array.isArray(names) ? names : [names];
					for (const name of list) if (!stores.has(name)) throw new Error(`missing store ${name}`);
					return new FakeTransaction(stores);
				},
				onversionchange: null as (() => void) | null,
				close() {},
			};
			request.result = db;
			queueMicrotask(() => {
				if (next > current) {
					const oldVersion = current;
					current = next;
					db.version = current;
					request.transaction = new FakeTransaction(stores);
					request.onupgradeneeded?.({ oldVersion });
					request.transaction = null;
				}
				request.onsuccess?.();
			});
			return request;
		},
	});
	return stores;
}

describe("raster cache", () => {
	it("runs without the cache instead of waiting when another window blocks the upgrade", async () => {
		const requests: FakeRequest[] = [];
		const connection = {
			closed: false,
			close() {
				connection.closed = true;
			},
			onversionchange: null,
		};
		vi.stubGlobal("indexedDB", {
			open: () => {
				const request: FakeRequest = {
					result: connection,
					transaction: null,
					onupgradeneeded: null,
					onsuccess: null,
					onerror: null,
					onblocked: null,
				};
				requests.push(request);
				// 旧渲染进程开着旧版本的库：升级被挡，onsuccess 迟迟不来。
				queueMicrotask(() => request.onblocked?.());
				return request;
			},
		});
		const { loadTiles } = await import("../src/canvas/raster-cache");
		await expect(loadTiles("/design.vetd")).resolves.toEqual([]);
		// 旧窗口终于让路：迟到的连接用不上，要关掉。
		requests[0].onsuccess?.();
		expect(connection.closed).toBe(true);
	});

	it("clears the old whole-frame data URLs and adds the tile store when upgrading from v3", async () => {
		const stores = fakeIndexedDb({ rasters: { "/design.vetd::home": "data:image/jpeg;base64,OLD" } }, 3);
		const { loadTiles } = await import("../src/canvas/raster-cache");
		await expect(loadTiles("/design.vetd")).resolves.toEqual([]);
		// 旧版的整张 data URL 占地方又用不上：升级时清掉。
		expect(stores.get("rasters")?.data.size).toBe(0);
	});

	it("saves the gallery cover as a jpeg data URL and tells the listeners waiting for it", async () => {
		fakeIndexedDb();
		const { deleteCover, loadCover, onCoverSaved, saveCover } = await import("../src/canvas/raster-cache");
		const seen: string[] = [];
		const off = onCoverSaved("/design.vetd", (dataUrl) => void seen.push(dataUrl));
		await saveCover("/design.vetd", "data:image/jpeg;base64,AA");
		expect(seen).toEqual(["data:image/jpeg;base64,AA"]);
		await expect(loadCover("/design.vetd")).resolves.toBe("data:image/jpeg;base64,AA");
		await deleteCover("/design.vetd");
		await expect(loadCover("/design.vetd")).resolves.toBeNull();
		off();
		await saveCover("/design.vetd", "data:image/jpeg;base64,BB");
		expect(seen).toHaveLength(1);
	});
});
