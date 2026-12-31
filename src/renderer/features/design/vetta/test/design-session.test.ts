/**
 * manifest 是外部可写文件的回归测试。
 *
 * 复现的 bug：skill 里写着「never edit the .vetd manifest」，但 agent 照样会直接
 * Write 它，写出来的 frame 条目没有 `meta` 字段。reconcile 拿它去比对就读到
 * undefined.width，整个 open() 抛异常——画布停在「设计引擎启动失败」，而且
 * watchDirectory 在 reconcile 之后才注册，于是文件监听一次都没挂上：此后 agent
 * 写多少 frame 画布都不动，点「重试」只是再崩一次。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesignSession } from "../src/vetd/design-session";

vi.mock("../src/history/history-bootstrap", () => ({ bootstrapHistory: async () => {} }));

interface FakeFile {
	content: string;
}

function fakeCtx(files: Record<string, string>) {
	const written: Record<string, string> = {};
	const fs = {
		readFile: vi.fn(async (path: string): Promise<FakeFile> => {
			const content = written[path] ?? files[path];
			if (content === undefined) throw new Error(`ENOENT: ${path}`);
			return { content };
		}),
		writeFile: vi.fn(async (path: string, content: string): Promise<void> => {
			written[path] = content;
		}),
		readDir: vi.fn(async (dir: string) => {
			const prefix = `${dir}/`;
			const names = new Set<string>();
			for (const path of [...Object.keys(files), ...Object.keys(written)]) {
				if (!path.startsWith(prefix)) continue;
				const rest = path.slice(prefix.length);
				if (rest.includes("/")) continue;
				names.add(rest);
			}
			if (names.size === 0) throw new Error(`ENOENT: ${dir}`);
			return [...names].map((name) => ({ name, path: `${dir}/${name}`, isDirectory: false }));
		}),
		watchDirectory: vi.fn((_path: string, _listener: () => void) => ({ dispose: vi.fn() })),
	};
	return { ctx: { fs } as never, fs, written };
}

const VETD = "/w/demo.vetd";
const DIR = VETD;
const MANIFEST = `${VETD}/design.json`;

const frameSource = (title: string) =>
	`export const frame = { width: 390, height: 844, title: "${title}" };\nexport default function F() { return null; }\n`;

describe("本机视口和外部画布更新", () => {
	const legacy = { x: 40, y: -50, zoom: 0.5 };
	const local = { x: -88, y: 108, zoom: 1.25 };
	const meta = { width: 390, height: 844, title: "首页" };
	const index = { id: "index", file: "frames/index.tsx", x: 10, y: 20, ...meta, meta };
	const manifest = { type: "vetta-design", version: 1, canvas: legacy, frames: [index] };
	const cache = new Map<string, string>();
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal("localStorage", {
			getItem: (key: string) => cache.get(key) ?? null,
			setItem: (key: string, value: string) => cache.set(key, value),
		});
	});
	afterEach(() => {
		cache.clear();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	async function open() {
		const { ctx, fs, written } = fakeCtx({
			[MANIFEST]: JSON.stringify(manifest),
			[`${DIR}/frames/index.tsx`]: frameSource("首页"),
		});
		const session = new DesignSession(ctx, VETD);
		await session.open();
		const changes: string[] = [];
		session.on((change) => changes.push(change));
		const notify = fs.watchDirectory.mock.calls[0][1];
		return { ctx, fs, written, session, notify, changes };
	}

	it('画布保存状态不会在未写完或写入失败时谎报成功',async()=>{
		const {session,fs}=await open();
		const error=vi.spyOn(console,'error').mockImplementation(()=>{});
		try{
			fs.writeFile.mockRejectedValueOnce(new Error('disk full'));
			session.updateFramePlacement('index',{x:55});
			expect(session.saveState).toBe('saving');
			await session.waitForEdits();
			expect(session.saveState).toBe('failed');
			session.updateFramePlacement('index',{x:66});
			await session.waitForEdits();
			expect(session.saveState).toBe('saved');
		}finally{error.mockRestore();session.dispose();}
	});

	it("旧稿不新增空分组，分组跨重开保留且不接受重复归属、幽灵画板或损坏的组", async () => {
		const { session, ctx, written } = await open();
		expect(session.manifest.frameGroups).toBeUndefined();
		const groups = [
			{ id: "a", name: " Home ", frameIds: ["index", "gone", "index"], collapsed: true },
			{ id: "b", name: "Second", frameIds: ["index"] },
		];
		const expected = [{ id: "a", name: "Home", frameIds: ["index"], collapsed: true }, { id: "b", name: "Second", frameIds: [] }];
		expect(session.setFrameGroups).toBeTypeOf("function");
		session.setFrameGroups(groups);
		await session.waitForEdits();
		expect(JSON.parse(written[MANIFEST]).frameGroups).toEqual(expected);
		session.dispose();
		written[MANIFEST] = JSON.stringify({ ...manifest, frameGroups: [null, {}, ...groups, groups[0], {id:"bad",name:"x",frameIds:"index"}] });
		const reopened = new DesignSession(ctx, VETD);
		await reopened.open();
		expect(reopened.manifest.frameGroups).toEqual(expected);
		reopened.setFrameGroups([]);
		await reopened.waitForEdits();
		expect(JSON.parse(written[MANIFEST]).frameGroups).toBeUndefined();
		reopened.dispose();
	});

	it("平移缩放不改清单，重开同一目录优先恢复本机视口，编辑仍保留原始 canvas", async () => {
		const { session, fs, written, ctx } = await open();
		session.saveViewport(local);
		await vi.advanceTimersByTimeAsync(1000);
		expect(fs.writeFile).not.toHaveBeenCalled();
		expect(session.manifest.canvas).toEqual(legacy);
		session.updateFramePlacement("index", { x: 99 });
		await session.waitForEdits();
		expect(JSON.parse(written[MANIFEST]).canvas).toEqual(legacy);
		session.dispose();
		const reopened = new DesignSession(ctx, VETD);
		await reopened.open();
		expect(reopened.viewport).toEqual(local);
		reopened.dispose();
		const other = new DesignSession(ctx, "/other/demo.vetd");
		await other.open();
		expect(other.viewport).toEqual({ x: 0, y: 0, zoom: 1 });
		other.dispose();
	});

	it("本机无记录或记录不合法时使用旧包视口，非法缩放不落本机", async () => {
		const { session, ctx } = await open();
		expect(session.viewport).toEqual(legacy);
		session.saveViewport({ ...local, zoom: 0 });
		session.saveViewport({ ...local, x: NaN });
		expect(cache.size).toBe(0);
		session.saveViewport(local);
		session.dispose();
		for (const bad of ["[", '{"x":0,"y":0,"zoom":-1}', '{"x":1e400,"y":0,"zoom":1}']) {
			for (const key of cache.keys()) cache.set(key, bad);
			const reopened = new DesignSession(ctx, VETD);
			await reopened.open();
			expect(reopened.viewport).toEqual(legacy);
			reopened.dispose();
		}
	});

	it("自身写入与换行变更不触发重载，外部修改清空旧撤销栈并保留视口", async () => {
		const { session, notify, written, changes } = await open();
		session.saveViewport(local);
		session.updateFramePlacement("index", { x: 500 });
		await session.waitForEdits();
		written[MANIFEST] = written[MANIFEST].replaceAll("\n", "\r\n");
		notify();
		await vi.advanceTimersByTimeAsync(200);
		expect(changes).not.toContain("externalReload");
		expect(session.undoHistory.canUndo).toBe(true);
		written[MANIFEST] = JSON.stringify({ ...manifest, frames: [{ ...index, x: 765 }] });
		notify();
		notify();
		await vi.advanceTimersByTimeAsync(200);
		expect(session.manifest.frames[0].x).toBe(765);
		expect(session.viewport).toEqual(local);
		expect(session.undoHistory.canUndo).toBe(false);
		expect(changes.filter((change) => change === "externalReload")).toHaveLength(1);
		session.dispose();
	});

	it("外部更换清单时先等待已排队图层读取，半写清单不会覆盖当前布局", async () => {
		const { session, fs, notify, written, changes } = await open();
		for (const bad of ["{", '{"type":"vetta-design","frames":[null]}']) {
			written[MANIFEST] = bad;
			notify();
			await vi.advanceTimersByTimeAsync(200);
			expect(session.manifest.frames[0].x).toBe(10);
			expect(written[MANIFEST]).toBe(bad);
		}
		const pending = Promise.withResolvers<FakeFile>();
		fs.readFile.mockImplementationOnce(() => pending.promise);
		const reading = session.readFrameSource("index");
		written[MANIFEST] = JSON.stringify({ ...manifest, frames: [{ ...index, y: 789 }] });
		notify();
		await vi.advanceTimersByTimeAsync(200);
		expect(changes).not.toContain("externalReload");
		pending.resolve({ content: "source" });
		await expect(reading).resolves.toBe("source");
		await vi.advanceTimersByTimeAsync(200);
		expect(session.manifest.frames[0].y).toBe(789);
		expect(changes).toContain("externalReload");
		session.dispose();
	});

	it("监听防抖期间排队的旧布局不会反写覆盖外部清单", async () => {
		const { session, notify, written } = await open();
		const external = JSON.stringify({ ...manifest, frames: [{ ...index, x: 1000 }] });
		written[MANIFEST] = external;
		notify();
		session.updateFramePlacement("index", { y: 999 });
		await session.waitForEdits();
		await vi.advanceTimersByTimeAsync(200);
		expect(written[MANIFEST]).toBe(external);
		expect(session.manifest.frames[0].x).toBe(1000);
		session.dispose();
	});

	it("同步期间暂停监听，显式重载后不再重复重载，失败解锁也会补读错过的变动", async () => {
		const { session, notify, written, changes } = await open();
		const resume = session.pauseReconcile();
		written[MANIFEST] = JSON.stringify({ ...manifest, frames: [{ ...index, x: 123 }] });
		notify();
		await vi.advanceTimersByTimeAsync(200);
		expect(session.manifest.frames[0].x).toBe(10);
		await session.reload();
		resume();
		await vi.advanceTimersByTimeAsync(200);
		expect(session.manifest.frames[0].x).toBe(123);
		expect(changes).not.toContain("externalReload");
		const release = session.pauseReconcile();
		written[MANIFEST] = JSON.stringify({ ...manifest, frames: [{ ...index, x: 456 }] });
		notify();
		release();
		await vi.advanceTimersByTimeAsync(200);
		expect(session.manifest.frames[0].x).toBe(456);
		expect(changes).toContain("externalReload");
		session.dispose();
	});

	it("监听尚在读取旧副本时收到更新的通知，最终采用最新内容", async () => {
		const { session, fs, notify, written } = await open();
		const pending = Promise.withResolvers<FakeFile>();
		fs.readFile.mockImplementationOnce(() => pending.promise);
		notify();
		await vi.advanceTimersByTimeAsync(200);
		written[MANIFEST] = JSON.stringify({ ...manifest, frames: [{ ...index, x: 999 }] });
		notify();
		pending.resolve({ content: JSON.stringify({ ...manifest, frames: [{ ...index, x: 555 }] }) });
		await vi.advanceTimersByTimeAsync(200);
		expect(session.manifest.frames[0].x).toBe(999);
		session.dispose();
	});
});

it("连续发现新画框会按行放置，换行越过高画框，再次扫描不移动旧画框", async () => {
	const files: Record<string, string> = {};
	for (let i = 0; i < 8; i++) files[`${DIR}/frames/f${i}.tsx`] = frameSource(String(i));
	files[`${DIR}/frames/f1.tsx`] = frameSource("long").replace("844", "2800");
	const { ctx, fs } = fakeCtx(files);
	const session = new DesignSession(ctx, VETD);
	await session.open();
	try {
		const initial = session.manifest.frames.map(({ id, x, y }) => ({ id, x, y }));
		expect(initial.every((frame) => frame.y === 0)).toBe(true);
		files[`${DIR}/frames/a.tsx`] = frameSource("a");
		files[`${DIR}/frames/b.tsx`] = frameSource("b");
		await session.reconcile();
		const [a, b, ...kept] = session.manifest.frames;
		expect(a.x).toBe(0);
		expect(a.y).toBeGreaterThan(2800);
		expect(b).toMatchObject({ x: 470, y: a.y });
		expect(kept.map(({ id, x, y }) => ({ id, x, y }))).toEqual(initial);
		const before = session.manifest.frames;
		fs.readDir.mockRejectedValueOnce(new Error("temporarily unavailable"));
		await session.reconcile();
		expect(session.manifest.frames).toEqual(before);
		await session.reconcile();
		expect(session.manifest.frames).toEqual(before);
	} finally {
		session.dispose();
	}
});

it("逐页扫描期间完成的整理不会被旧坐标覆盖，新画框接在整理后的位置", async () => {
	const files: Record<string, string> = { [`${DIR}/frames/index.tsx`]: frameSource("首页") };
	const { ctx, fs, written } = fakeCtx(files);
	const session = new DesignSession(ctx, VETD);
	await session.open();
	try {
		files[`${DIR}/frames/second.tsx`] = frameSource("第二页");
		fs.readFile.mockImplementationOnce(async (path) => {
			session.updateFramePlacements(new Map([["index", { x: 100, y: 200 }]]), "arrange");
			return { content: files[path] };
		});
		await session.reconcile();
		expect(session.manifest.frames).toMatchObject([
			{ id: "index", x: 100, y: 200 },
			{ id: "second", x: 570, y: 200 },
		]);
		expect(JSON.parse(written[MANIFEST]).frames).toEqual(session.manifest.frames);
	} finally {
		session.dispose();
	}
});

it("agent 手写的、缺 meta 的 manifest 不会让 open 崩掉", async () => {
	// agent 直接 Write 出来的样子：有 frame 条目，但没有插件才会写的 meta 快照。
	const manifest = {
		version: 1,
		type: "vetta-design",
		canvas: { x: 0, y: 0, zoom: 1 },
		frames: [{ id: "index", file: "frames/index.tsx", x: 0, y: 0, width: 390, height: 844, title: "首页" }],
	};
	const { ctx, fs, written } = fakeCtx({
		[MANIFEST]: JSON.stringify(manifest),
		[`${DIR}/frames/index.tsx`]: frameSource("首页"),
	});
	const session = new DesignSession(ctx, VETD);

	await expect(session.open()).resolves.toBeUndefined();

	// frame 必须还在画布上，并且 meta 被补齐（否则下一轮 reconcile 又崩）。
	expect(session.manifest.frames).toHaveLength(1);
	expect(session.manifest.frames[0].meta).toEqual({ width: 390, height: 844, title: "首页" });
	// 崩在 reconcile 里就等于监听一行都没挂上——那才是「画布永远不更新」的根源。
	expect(fs.watchDirectory).toHaveBeenCalledTimes(2);
	expect(written[MANIFEST]).toBeDefined();

	session.dispose();
});

it("agent 自创 schema 写的 manifest：条目丢弃后由 tsx 全量重建，一帧不少", async () => {
	// 线上现场（parking-miniapp.vetd）原样：字段名是 agent 编的 `path`，没有 x/y，
	// 没有 meta。这种条目留不得——位置信息本来就是它凭空写的——但内容一帧都不能丢，
	// 因为 sidecar 里的 tsx 都在。
	const manifest = {
		version: 1,
		type: "vetta-design",
		canvas: { x: 0, y: 0, zoom: 1 },
		frames: [
			{ id: "index", title: "首页", path: "frames/index.tsx", width: 390, height: 844 },
			{ id: "search", title: "找车位", path: "frames/search.tsx", width: 390, height: 844 },
			"garbage",
		],
	};
	const { ctx } = fakeCtx({
		[MANIFEST]: JSON.stringify(manifest),
		[`${DIR}/frames/index.tsx`]: frameSource("首页"),
		[`${DIR}/frames/search.tsx`]: frameSource("找车位"),
	});
	const session = new DesignSession(ctx, VETD);

	await expect(session.open()).resolves.toBeUndefined();

	const frames = session.manifest.frames;
	expect(frames.map((frame) => frame.id).sort()).toEqual(["index", "search"]);
	for (const frame of frames) {
		expect(Number.isFinite(frame.x)).toBe(true);
		expect(Number.isFinite(frame.y)).toBe(true);
		expect(frame.width).toBe(390);
		expect(frame.file).toBe(`frames/${frame.id}.tsx`);
	}
	// 重建的位置必须错开，否则两帧叠在一起等于只剩一帧。
	expect(new Set(frames.map((frame) => `${frame.x},${frame.y}`)).size).toBe(frames.length);

	session.dispose();
});

it("展开是显示状态：存进 manifest、重开还在，收缩后字段消失，标准尺寸始终不动", async () => {
	const manifest = {
		version: 1,
		type: "vetta-design",
		canvas: { x: 0, y: 0, zoom: 1 },
		frames: [
			{
				id: "index",
				file: "frames/index.tsx",
				x: 0,
				y: 0,
				width: 390,
				height: 844,
				title: "首页",
				meta: { width: 390, height: 844, title: "首页" },
			},
		],
	};
	const { ctx, written } = fakeCtx({
		[MANIFEST]: JSON.stringify(manifest),
		[`${DIR}/frames/index.tsx`]: frameSource("首页"),
	});
	const session = new DesignSession(ctx, VETD);
	await session.open();

	session.setFrameExpanded("index", true);
	await vi.waitFor(() => expect(JSON.parse(written[MANIFEST] ?? "{}").frames?.[0]?.expanded).toBe(true));
	expect(session.manifest.frames[0]).toMatchObject({ width: 390, height: 844, expanded: true });

	// 重开：从磁盘读回来的条目保留展开状态。
	const reopened = new DesignSession(ctx, VETD);
	await reopened.open();
	expect(reopened.manifest.frames[0]?.expanded).toBe(true);
	reopened.dispose();

	session.setFrameExpanded("index", false);
	await vi.waitFor(() => expect("expanded" in JSON.parse(written[MANIFEST] ?? "{}").frames[0]).toBe(false));
	expect(session.manifest.frames[0]).toMatchObject({ width: 390, height: 844 });

	session.dispose();
});
