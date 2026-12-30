/**
 * 位图队列的 React 外壳（useFrameRasters）：截图门禁、离屏会话、活体/位图交接。
 *
 * 分层：排队的优先级、失效代数、缓存的新旧判定都在 raster/scheduler 与 raster/store 的
 * 用例里，这里只测这个外壳独有的几件事——首次同步尺寸与指纹之前不动手、热开命中缓存不
 * 重截、离屏引擎失联只上报一次、与交付物截图共用的串行锁、强制活体/交互期停放/取消选中
 * 后的交接、以及尺寸变化后的重新出图。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { PluginContext } from "@vetta-org/plugin-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFrameErrors, setFrameError } from "../src/canvas/design-runtime";
import { type FrameRasterState, useFrameRasters } from "../src/canvas/frame-raster";
import { captureFrameOffscreen, OFFSCREEN_RASTER_SLOTS } from "../src/canvas/offscreen-raster";
import { IDLE_MS, MAX_CAPTURE_ATTEMPTS, RETRY_BACKOFF_MS } from "../src/canvas/raster/scheduler";
import { selectTiles } from "../src/canvas/raster/view";
import type { TileRecord } from "../src/canvas/raster-cache";
import type { VetdFrameEntry } from "../src/vetd/manifest-types";
import { setPluginCtx } from "../src/plugin-context";

/** 合法的 jpeg data URL：摄入在主线程退路上只做 base64 → Blob，不解码像素。 */
const CAPTURED = "data:image/jpeg;base64,/9j/AA==";
const RECAPTURED = "data:image/jpeg;base64,/9j/AQ==";

/** 位图库的读换成内存清单；其余（帧索引、清理）仍是真实现。 */
const CACHED = vi.hoisted(() => [] as TileRecord[]);
vi.mock("../src/canvas/raster-cache", async (importOriginal) => {
	const original = await importOriginal<typeof import("../src/canvas/raster-cache")>();
	return { ...original, loadTiles: async () => CACHED };
});

interface OffscreenOptions {
	url: string;
	width: number;
	height: number;
	sessionKey?: string;
	pixelRatio?: number;
	format?: string;
	prepareScript?: string;
}

interface OffscreenResult {
	dataUrl: string;
	scaleFactor: number;
}

interface HarnessProps {
	activeFrameId: string | null;
	interacting?: boolean;
	suspended?: boolean;
	offscreen?: { port: number; onUnavailable?(error: unknown): void };
}

let latest: FrameRasterState;
let root: Root | null = null;
let container: HTMLElement | null = null;

function Harness({
	activeFrameId,
	interacting = false,
	suspended = false,
	offscreen = { port: 5173 },
}: HarnessProps): null {
	latest = useFrameRasters({
		cacheKey: "/design/demo.vetd",
		activeFrameId,
		interacting,
		suspended,
		offscreen,
	});
	return null;
}

function installOffscreen(capture: (options: OffscreenOptions) => Promise<OffscreenResult>): void {
	setPluginCtx({
		capture: { offscreen: capture, releaseOffscreen: async () => undefined },
	} as unknown as PluginContext);
}

/** 截图立即成功；交回它收到的每个请求，供断言槽位/尺寸/倍率。 */
function installCapturing(): OffscreenOptions[] {
	const seen: OffscreenOptions[] = [];
	installOffscreen(async (options) => {
		seen.push(options);
		return { dataUrl: CAPTURED, scaleFactor: 1 };
	});
	return seen;
}

function frame(id: string, size: { width?: number; height?: number } = {}): VetdFrameEntry {
	const width = size.width ?? 390;
	const height = size.height ?? 844;
	return { id, file: `frames/${id}.tsx`, x: 0, y: 0, width, height, title: id, meta: { width, height, title: id } };
}

function stampsOf(...ids: readonly string[]): Map<string, string> {
	return new Map(ids.map((id) => [id, "s1"]));
}

async function flushMicrotasks(): Promise<void> {
	await act(async () => {
		for (let i = 0; i < 12; i += 1) await Promise.resolve();
	});
}

async function advance(ms: number): Promise<void> {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

async function render(props: Partial<HarnessProps> = {}): Promise<void> {
	await act(async () => {
		root?.render(createElement(Harness, { activeFrameId: null, ...props }));
	});
	await flushMicrotasks();
}

async function mount(props: Partial<HarnessProps> = {}): Promise<void> {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	await render(props);
}

/** 把画布布局推给 hook；给了 stamps 就一并把源码指纹送到。 */
async function attach(frames: readonly VetdFrameEntry[], stamps?: ReadonlyMap<string, string>): Promise<void> {
	await act(async () => {
		latest.syncFrames(frames);
	});
	await flushMicrotasks();
	if (!stamps) return;
	await act(async () => {
		latest.setStamps(stamps);
	});
	await flushMicrotasks();
}

beforeEach(() => {
	vi.useFakeTimers();
	(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
	// 1 倍屏：只有基础层，截图的次数与内容都可数。
	Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
	// 测试环境没有可用的 IndexedDB：写入安静地失败，内存里的 Blob 照样能显示。
	vi.stubGlobal("indexedDB", undefined);
	CACHED.length = 0;
	clearFrameErrors();
	setPluginCtx(null as unknown as PluginContext);
});

afterEach(async () => {
	const mounted = root;
	await act(async () => {
		mounted?.unmount();
	});
	root = null;
	container?.remove();
	container = null;
	clearFrameErrors();
	setPluginCtx(null as unknown as PluginContext);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("useFrameRasters", () => {
	it("首次同步尺寸与指纹之前一张都不截", async () => {
		const calls = installCapturing();
		await mount();
		await advance(1_000);
		expect(calls).toHaveLength(0);

		// 有帧、有尺寸，但源码指纹还没到：缓存的新旧无从判断，先不动手。
		await attach([frame("a")]);
		await advance(1_000);
		expect(calls).toHaveLength(0);

		await act(async () => {
			latest.setStamps(stampsOf("a"));
		});
		await advance(0);
		await flushMicrotasks();
		expect(calls).toHaveLength(1);
		// 离屏截图不要求帧挂 iframe：冷启动第一轮就能出图。
		expect(latest.isMounted("a")).toBe(false);
	});

	it("热开时先等指纹核对，再用匹配的缓存平移，不重截", async () => {
		CACHED.push({
			frameId: "a",
			ratio: 1,
			index: 0,
			blob: new Blob(["cached"], { type: "image/jpeg" }),
			rect: { x: 0, y: 0, width: 390, height: 844 },
			frameWidth: 390,
			frameHeight: 844,
			stamp: "s1",
			usedAt: 1,
		});
		const calls = installCapturing();
		await mount();
		await attach([frame("a")]);
		await render({ activeFrameId: "a", interacting: true });
		expect(latest.isLive("a")).toBe(true);
		await act(async () => latest.setStamps(stampsOf("a")));
		expect(latest.isParked("a")).toBe(true);
		await render({ activeFrameId: null });
		await advance(IDLE_MS * 10);
		await flushMicrotasks();
		expect(latest.rasters?.store.snapshot("a")?.covered).toBe(true);
		expect(calls).toHaveLength(0);
	});

	it("截到基础层后不再重截，帧也不必挂 iframe", async () => {
		const calls = installCapturing();
		await mount();
		await attach([frame("a")], stampsOf("a"));
		await advance(IDLE_MS + 50);
		await flushMicrotasks();
		expect(calls).toHaveLength(1);
		expect(calls[0].pixelRatio).toBe(1);
		expect(latest.rasters?.store.snapshot("a")?.covered).toBe(true);
		expect(latest.isLive("a")).toBe(false);

		await advance(IDLE_MS * 10);
		await flushMicrotasks();
		expect(calls).toHaveLength(1);
	});

	it("离屏引擎失联时只上报一次，并发的槽不重复刷日志", async () => {
		const failure = new Error("ERR_CONNECTION_REFUSED (-102) loading 'http://127.0.0.1:53114/'");
		const onUnavailable = vi.fn();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		installOffscreen(() => Promise.reject(failure));
		await mount({ offscreen: { port: 53114, onUnavailable } });
		await attach([frame("a"), frame("b"), frame("c")], stampsOf("a", "b", "c"));
		await advance(IDLE_MS + 50);
		await flushMicrotasks();

		expect(onUnavailable).toHaveBeenCalledTimes(1);
		expect(onUnavailable).toHaveBeenCalledWith(failure);
		// 引擎失联不是「这一帧坏了」：不进失败兜底，也不为每个槽刷一条 warn。
		expect(warn).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it("离屏引擎失联重试用尽后，帧仍进活体兜底而不是一直空白", async () => {
		const failure = new Error("ERR_CONNECTION_REFUSED (-102) loading 'http://127.0.0.1:53114/'");
		const onUnavailable = vi.fn();
		const attempts: number[] = [];
		installOffscreen((options) => {
			attempts.push(options.height);
			return Promise.reject(failure);
		});
		await mount({ offscreen: { port: 53114, onUnavailable } });
		await attach([frame("a")], stampsOf("a"));

		// 第 1 次：等静置后开截；退避期内不重试，也不该提前挂兜底 iframe。
		await advance(IDLE_MS + 50);
		await flushMicrotasks();
		expect(attempts).toHaveLength(1);
		expect(latest.isMounted("a")).toBe(false);
		await advance(RETRY_BACKOFF_MS + 50);
		await flushMicrotasks();
		expect(attempts).toHaveLength(2);
		expect(latest.isMounted("a")).toBe(false);

		// 第 3 次仍失联：这一版内容不再重试，帧要退回活体兜底，不能没有位图又没 iframe。
		await advance(RETRY_BACKOFF_MS * 2 + 50);
		await flushMicrotasks();
		expect(attempts).toHaveLength(MAX_CAPTURE_ATTEMPTS);
		expect(onUnavailable).toHaveBeenCalledTimes(1);
		expect(latest.rasters?.store.snapshot("a")?.covered).toBe(false);
		expect(latest.isMounted("a")).toBe(true);
		expect(latest.isLive("a")).toBe(true);
	});

	it("三帧重试耗尽后，交付截图立即垫住没有兜底 iframe 的帧，只恢复这一帧的基础块", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		let recovered = false;
		const captures: string[] = [];
		installOffscreen(async (options) => {
			if (options.sessionKey?.endsWith(":delivery")) return { dataUrl: CAPTURED, scaleFactor: 2 };
			if (!recovered) throw new Error("Design capture timed out");
			captures.push(options.prepareScript ?? "");
			return { dataUrl: RECAPTURED, scaleFactor: 1 };
		});
		await mount();
		const ids = ["index", "projects", "task"];
		await attach(ids.map((id) => frame(id)), stampsOf(...ids));
		const store = latest.rasters!.store;
		latest.setViewport({ x: 0, y: 0, zoom: 1 }, { width: 1200, height: 900 }, false);
		await advance(100);
		warn.mockRestore();
		// 兜底按失败先后分配，不一定是画布上排在最后的那一帧没分到。
		const missing = ids.filter((id) => !latest.isMounted(id));
		expect(missing).toHaveLength(1);
		const [id] = missing;
		const release = store.retain(id);
		const image = () => selectTiles(store.snapshot(id), null, { x: 0, y: 0 }, 1).under?.tiles[0]?.url;
		expect(image()).toBeUndefined();
		recovered = true;
		const request = { port: 5173, frameId: id, width: 390, height: 844, quality: 0.9, probeLayout: true };
		await captureFrameOffscreen({ ...request, port: 5174 });
		await captureFrameOffscreen({ ...request, height: 700 });
		expect(image()).toBeUndefined();
		await captureFrameOffscreen(request);
		const preview = image();
		expect(preview).toBeTruthy();
		expect(store.snapshot(id)?.covered).toBe(false);
		expect(store.coverVersionOf(id)).toBeNull();
		await advance(100);
		expect(captures).toHaveLength(1);
		expect(store.snapshot(id)?.covered).toBe(true);
		expect(image()).toBeTruthy();
		expect(image()).not.toBe(preview);
		const actual = image();
		await captureFrameOffscreen(request);
		await advance(100);
		expect(image()).toBe(actual);
		expect(captures).toHaveLength(1);
		release();
	});

	it("恢复或移除的帧释放兜底名额，剩下的缺图帧不用等下一次改稿", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		let recovered = false;
		installOffscreen(async () => {
			if (!recovered) throw new Error("Design capture timed out");
			return { dataUrl: CAPTURED, scaleFactor: 1 };
		});
		await mount();
		const ids = ["a", "b", "c", "d"];
		await attach(ids.map((id) => frame(id)), stampsOf(...ids));
		latest.setViewport({ x: 0, y: 0, zoom: 1 }, { width: 1200, height: 900 }, false);
		await advance(100);
		warn.mockRestore();
		const live = ids.filter(latest.isLive);
		const waiting = ids.filter((id) => !latest.isLive(id));
		expect(live).toHaveLength(2);
		recovered = true;
		latest.invalidate(live[0]);
		await advance(100);
		expect(latest.rasters?.store.snapshot(live[0])?.covered).toBe(true);
		expect(waiting.filter(latest.isLive)).toHaveLength(1);
		await attach(ids.filter((id) => id !== live[1]).map((id) => frame(id)));
		expect(ids.filter(latest.isLive)).toEqual(waiting);
	});

	it("交付截图期间源码变了，不把上一版截图垫到新帧上", async () => {
		let finish!: (outcome: OffscreenResult) => void;
		installOffscreen(() => new Promise((resolve) => { finish = resolve; }));
		await mount();
		await attach([frame("task")], stampsOf("task"));
		const store = latest.rasters!.store;
		const release = store.retain("task");
		const pending = captureFrameOffscreen({ port: 5173, frameId: "task", width: 390, height: 844, quality: 0.9, probeLayout: true });
		latest.setStamps(new Map([["task", "s2"]]));
		finish({ dataUrl: CAPTURED, scaleFactor: 2 });
		await pending;
		expect(selectTiles(store.snapshot("task"), null, { x: 0, y: 0 }, 1).under).toBeNull();
		release();
	});

	it("构建失败的帧不截，错误清空后重新进队列", async () => {
		const calls = installCapturing();
		await mount();
		setFrameError("a", "Unexpected token");
		await attach([frame("a")], stampsOf("a"));
		await advance(IDLE_MS * 4);
		expect(calls).toHaveLength(0);

		// 改好了：design-runtime 的通知让调度器再看一遍能不能开工。
		setFrameError("a", null);
		await advance(0);
		await flushMicrotasks();
		expect(calls).toHaveLength(1);
	});

	it("交付物截图共用的串行锁：一次只跑一个，失败不堵后面的", async () => {
		await mount();
		const order: string[] = [];
		let release = (): void => undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const first = latest.withCaptureLock(async () => {
			order.push("a:start");
			await gate;
			order.push("a:end");
		});
		const second = latest.withCaptureLock(async () => {
			order.push("b");
		});
		await flushMicrotasks();
		expect(order).toEqual(["a:start"]);
		release();
		await act(async () => {
			await first;
			await second;
		});
		expect(order).toEqual(["a:start", "a:end", "b"]);

		await expect(latest.withCaptureLock(() => Promise.reject(new Error("tool failed")))).rejects.toThrow("tool failed");
		const after = vi.fn();
		await latest.withCaptureLock(async () => {
			after();
		});
		expect(after).toHaveBeenCalledTimes(1);
	});

	it("离屏并发占满槽位，空出来的槽位复用同一个会话", async () => {
		const pending: { sessionKey: string; resolve(result: OffscreenResult): void }[] = [];
		installOffscreen(
			(options) =>
				new Promise<OffscreenResult>((resolve) => {
					pending.push({ sessionKey: options.sessionKey ?? "", resolve });
				}),
		);
		await mount();
		await attach([frame("a"), frame("b"), frame("c"), frame("d")], stampsOf("a", "b", "c", "d"));
		await advance(IDLE_MS + 50);
		await flushMicrotasks();

		expect(pending).toHaveLength(OFFSCREEN_RASTER_SLOTS);
		expect(new Set(pending.map((call) => call.sessionKey)).size).toBe(OFFSCREEN_RASTER_SLOTS);

		pending[0].resolve({ dataUrl: CAPTURED, scaleFactor: 1 });
		await advance(0);
		await flushMicrotasks();
		expect(pending).toHaveLength(OFFSCREEN_RASTER_SLOTS + 1);
		expect(pending[OFFSCREEN_RASTER_SLOTS].sessionKey).toBe(pending[0].sessionKey);
	});

	it("刚取消选中的帧保持挂载，再次选中只翻显示", async () => {
		installCapturing();
		await mount();
		await attach([frame("a"), frame("b")], stampsOf("a", "b"));
		await advance(IDLE_MS + 50);
		await flushMicrotasks();
		expect(latest.isMounted("a")).toBe(false);

		await render({ activeFrameId: "a" });
		expect(latest.isMounted("a")).toBe(true);
		expect(latest.isLive("a")).toBe(true);

		// 取消选中：位图接管画面，但 iframe 留着，再次选中不必整页重启。
		await render({ activeFrameId: null });
		expect(latest.isMounted("a")).toBe(true);
		expect(latest.isLive("a")).toBe(false);
		expect(latest.isParked("a")).toBe(false);

		await render({ activeFrameId: "a" });
		expect(latest.isLive("a")).toBe(true);
	});

	it("交互期把有位图的选中帧降为位图，iframe 只收起不卸载", async () => {
		installCapturing();
		await mount();
		await attach([frame("a"), frame("b")], stampsOf("a", "b"));
		await advance(IDLE_MS + 50);
		await flushMicrotasks();

		await render({ activeFrameId: "a", interacting: false });
		expect(latest.isLive("a")).toBe(true);

		await render({ activeFrameId: "a", interacting: true });
		expect(latest.isParked("a")).toBe(true);
		expect(latest.isLive("a")).toBe(false);
		// 收起而不是卸载：手势锁定在这个跨源 iframe 上，卸掉会丢余下的滚轮事件。
		expect(latest.isMounted("a")).toBe(true);
		expect(latest.isParked("b")).toBe(false);

		await render({ activeFrameId: "a", interacting: false });
		expect(latest.isParked("a")).toBe(false);
		expect(latest.isLive("a")).toBe(true);
	});

	it("交互期没有位图的帧仍然保持活体", async () => {
		await mount();
		await render({ activeFrameId: "a", interacting: true });
		expect(latest.isLive("a")).toBe(true);
		expect(latest.isParked("a")).toBe(false);
	});

	it("编辑图层后再平移或缩放，选中帧不切回编辑前的位图", async () => {
		installCapturing();
		await mount();
		await attach([frame("a")], stampsOf("a"));
		await advance(IDLE_MS + 50);
		await render({ activeFrameId: "a" });
		// 热更新不改变画框尺寸，上一版的基础块依旧齐全。
		await act(async () => latest.invalidate("a"));
		expect(latest.rasters?.store.snapshot("a")?.covered).toBe(true);

		await render({ activeFrameId: "a", interacting: true });
		expect(latest.isLive("a")).toBe(true);
		expect(latest.isParked("a")).toBe(false);
		await render({ activeFrameId: "a" });
		expect(latest.isLive("a")).toBe(true);
	});

	it("平移途中源码指纹更新，立即恢复实时画面，重截后可再次使用位图", async () => {
		installCapturing();
		await mount();
		await attach([frame("a")], stampsOf("a"));
		await advance(IDLE_MS + 50);
		await render({ activeFrameId: "a", interacting: true });
		expect(latest.isParked("a")).toBe(true);

		await act(async () => latest.setStamps(new Map([["a", "s2"]])));
		expect(latest.isLive("a")).toBe(true);
		expect(latest.isParked("a")).toBe(false);

		await render({ activeFrameId: null });
		expect(latest.isLive("a")).toBe(true);
		await advance(IDLE_MS + 50);
		expect(latest.isLive("a")).toBe(false);
		await render({ activeFrameId: "a", interacting: true });
		expect(latest.isParked("a")).toBe(true);
	});

	it("runLive 期间强制活体，调用结束交回位图", async () => {
		installCapturing();
		await mount();
		await attach([frame("a")], stampsOf("a"));
		await advance(IDLE_MS + 50);
		await flushMicrotasks();
		expect(latest.isMounted("a")).toBe(false);

		let release = (): void => undefined;
		const work = new Promise<void>((resolve) => {
			release = resolve;
		});
		let running: Promise<string> = Promise.resolve("");
		await act(async () => {
			running = latest.runLive("a", () => work.then(() => "done"));
		});
		await advance(2_000);
		await flushMicrotasks();
		expect(latest.isMounted("a")).toBe(true);
		expect(latest.isLive("a")).toBe(true);

		release();
		await act(async () => {
			await running;
		});
		await flushMicrotasks();
		expect(latest.isLive("a")).toBe(false);
		expect(latest.isMounted("a")).toBe(false);
	});

	it("持久化状态变化后重载其他还挂着的 iframe，不动来源帧", async () => {
		installCapturing();
		await mount();
		await attach([frame("a"), frame("b"), frame("c")], stampsOf("a", "b", "c"));
		await advance(IDLE_MS + 50);
		await flushMicrotasks();

		// b 因为要跑一段只能在活体里做的事而挂着；c 没挂，a 是这次改动来源。
		let release = (): void => undefined;
		const work = new Promise<void>((resolve) => {
			release = resolve;
		});
		let running: Promise<void> = Promise.resolve();
		await act(async () => {
			running = latest.runLive("b", () => work);
		});
		await advance(2_000);
		await flushMicrotasks();
		expect(latest.isMounted("b")).toBe(true);

		const before = { a: latest.reloadNonceOf("a"), b: latest.reloadNonceOf("b"), c: latest.reloadNonceOf("c") };
		const sourceStamp = latest.rasters?.store.stampOf("a");
		await act(async () => {
			latest.storageChanged("a");
		});
		expect(latest.reloadNonceOf("a")).toBe(before.a);
		expect(latest.reloadNonceOf("b")).toBe(before.b + 1);
		expect(latest.reloadNonceOf("c")).toBe(before.c);
		// 此端口的临时 localStorage 不会随重开走；新图不能用新会话的默认内容指纹落盘。
		const seededStamp = latest.rasters?.store.stampOf("a");
		expect(seededStamp).not.toBe(sourceStamp);
		expect(seededStamp).toEqual(expect.any(String));
		await act(async () => latest.setStamps(stampsOf("a", "b", "c")));
		expect(latest.rasters?.store.stampOf("a")).toBe(seededStamp);

		release();
		await act(async () => {
			await running;
		});
	});

	it("选中的 frame 尺寸变了：交互期不拿旧尺寸的位图顶替，并按新尺寸重截", async () => {
		const heights: number[] = [];
		installOffscreen(async (options) => {
			heights.push(options.height);
			return { dataUrl: options.height === 844 ? CAPTURED : RECAPTURED, scaleFactor: 1 };
		});
		await mount();
		await attach([frame("a")], stampsOf("a"));
		await advance(IDLE_MS + 50);
		await flushMicrotasks();
		expect(heights).toEqual([844]);
		await render({ activeFrameId: "a", interacting: false });
		expect(latest.isLive("a")).toBe(true);

		// 展开：显示高度变了，旧位图对新尺寸不成立。
		await attach([frame("a", { height: 2_000 })]);
		await render({ activeFrameId: "a", interacting: true });
		expect(latest.isParked("a")).toBe(false);
		expect(latest.isLive("a")).toBe(true);

		// 选中着也要按新尺寸重截，不必等失焦。
		await advance(IDLE_MS + 50);
		await flushMicrotasks();
		expect(heights).toEqual([844, 2_000]);
		expect(latest.rasters?.store.snapshot("a")?.covered).toBe(true);

		// 新位图对得上了：交互期照常降为位图。
		await render({ activeFrameId: "a", interacting: true });
		expect(latest.isParked("a")).toBe(true);
	});
});
