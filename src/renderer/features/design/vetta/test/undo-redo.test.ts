/**
 * 画布撤销 / 重做：
 * - 栈本身（纯逻辑）：入栈、重做栈作废、深度上限、冲突丢弃；
 * - 会话里的 manifest 类操作（移动 / 改尺寸 / 圆角 / 展开）一次用户动作一条；
 * - 新建 / 删除 / 重命名会动源码，撤销要把文件写回或删掉；
 * - agent 在中间改过的 frame 不被静默覆盖，而是报冲突并放弃这一条。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// 版本历史的 git 引导不是这里要测的，且依赖宿主的 runner。
vi.mock("../src/history/history-bootstrap", () => ({ bootstrapHistory: async () => {} }));

import { DesignSession } from "../src/vetd/design-session";
import { arrangeAllFrames } from "../src/canvas/arrange";
import { fieldsOf, sameFields, UNDO_LIMIT, UndoHistory } from "../src/vetd/undo-history";

const VETD = "/w/demo.vetd";

function memoryCtx(initial: Record<string, string>) {
	const files = new Map(Object.entries(initial));
	const fs = {
		readFile: vi.fn(async (path: string) => {
			const content = files.get(path);
			if (content === undefined) throw new Error(`ENOENT: ${path}`);
			return { content };
		}),
		writeFile: vi.fn(async (path: string, content: string) => {
			files.set(path, content);
		}),
		replaceFrameSource: vi.fn(async (path: string, before: string, after: string) => {
			if (files.get(path) !== before) return false;
			files.set(path, after);
			return true;
		}),
		replaceThemeCss: vi.fn(async (path: string, before: string, after: string) => {
			if (files.get(path) !== before) return false;
			files.set(path, after);
			return true;
		}),
		createFrameSource: vi.fn(async(path:string,after:string)=>{
			if(files.has(path))return false;
			files.set(path,after);
			return true;
		}),
		deleteFrameSource: vi.fn(async(path:string,before:string)=>files.get(path)===before && files.delete(path)),
		delete: vi.fn(async (path: string) => {
			files.delete(path);
		}),
		stat: vi.fn(async (path: string) => (files.has(path) ? { isDirectory: false } : null)),
		readDir: vi.fn(async (dir: string) => {
			const prefix = `${dir}/`;
			const names = [...files.keys()]
				.filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
				.map((path) => path.slice(prefix.length));
			if (names.length === 0) throw new Error(`ENOENT: ${dir}`);
			return names.map((name) => ({ name, path: `${dir}/${name}`, isDirectory: false }));
		}),
		watchDirectory: vi.fn(() => ({ dispose: vi.fn() })),
	};
	return { ctx: { fs } as never, files, fs };
}

const source = (title: string, width = 390, height = 844) =>
	`export const frame = { width: ${width}, height: ${height}, title: "${title}" };\nexport default function F() { return null; }\n`;

const homePath = `${VETD}/frames/home.tsx`;
const original = source("首页");
const edited = original.replace("return null", "return <div>图层</div>");

async function openSession(extra: Record<string, string> = {}) {
	const { ctx, files, fs } = memoryCtx({
		[homePath]: original,
		[`${VETD}/frames/detail.tsx`]: source("详情"),
		...extra,
	});
	const session = new DesignSession(ctx, VETD);
	await session.open();
	return { session, files, fs };
}

function pauseRead(fs: ReturnType<typeof memoryCtx>["fs"]) {
	const started = Promise.withResolvers<void>();
	const read = Promise.withResolvers<{ content: string }>();
	fs.readFile.mockImplementationOnce(() => {
		started.resolve();
		return read.promise;
	});
	return { started: started.promise, finish: (content: string) => read.resolve({ content }) };
}

const frameOf = (session: DesignSession, id: string) => {
	const frame = session.manifest.frames.find((entry) => entry.id === id);
	if (!frame) throw new Error(`no frame ${id}`);
	return frame;
};

it("主题色修改按全文基线保存，迟到草稿不覆盖新主题，也不降级普通写", async () => {
	const path = `${VETD}/theme.css`;
	const { session, files } = await openSession({[path]: "base"});
	expect(session.replaceThemeCss).toBeTypeOf("function");
	expect(await session.replaceThemeCss("base", "changed")).toBe(true);
	files.set(path, "external");
	expect(await session.replaceThemeCss("changed", "draft")).toBe(false);
	expect(files.get(path)).toBe("external");
	session.dispose();
});

it("分组可撤销、删除后恢复成员顺序，主题色回放拒绝覆盖外部改动",async()=>{
	const path = `${VETD}/theme.css`;
	const {session,files}=await openSession({[path]:"old"});
	const group = {id:"g",name:"One",frameIds:["detail","home"]};
	session.setFrameGroups([group]);
	expect((await session.undo()).status).toBe("done");
	expect(session.manifest.frameGroups).toBeUndefined();
	await session.redo();
	await session.deleteFrame("detail");
	expect(session.manifest.frameGroups?.[0].frameIds).toEqual(["home"]);
	await session.undo();
	expect(session.manifest.frameGroups).toEqual([group]);
	expect(await session.replaceThemeCss("old","mine")).toBe(true);
	expect((await session.undo()).status).toBe("done");
	expect(files.get(path)).toBe("old");
	files.set(path,"external");
	expect((await session.redo()).status).toBe("conflict");
	expect(files.get(path)).toBe("external");
	session.dispose();
});

it("UndoHistory: a new action clears redo, caps depth, and drops conflicting entries", () => {
	const history = new UndoHistory();
	const entry = { type: "rename", id: "a", before: "x", after: "y" } as const;
	history.record(entry);
	history.markUndone();
	expect(history.canRedo).toBe(true);
	history.record(entry);
	expect(history.canRedo).toBe(false);

	for (let i = 0; i < UNDO_LIMIT + 20; i += 1) history.record(entry);
	let depth = 0;
	while (history.canUndo) {
		history.dropUndoTop();
		depth += 1;
	}
	expect(depth).toBe(UNDO_LIMIT);
});

it("fieldsOf / sameFields treat missing radius and collapsed state as defaults", () => {
	const base = { x: 0, y: 0, width: 10, height: 10 };
	expect(sameFields(fieldsOf(base), fieldsOf({ ...base, expanded: undefined }))).toBe(true);
	expect(sameFields(fieldsOf(base), fieldsOf({ ...base, radius: 0 }))).toBe(false);
	expect(sameFields(fieldsOf({ ...base, expanded: true }), fieldsOf(base))).toBe(false);
});

it("大画框的源码撤销受总量限制，仍能撤销最近的编辑", () => {
	const history = new UndoHistory();
	const large = "x".repeat(1024 * 1024);
	for (let i = 0; i < UNDO_LIMIT; i++) {
		history.record({ type: "layer", id: String(i), before: large, after: `${large}${i}` });
	}
	expect(history.undoTop).toMatchObject({ type: "layer", id: String(UNDO_LIMIT - 1) });
	let count = 0;
	while (history.canUndo) {
		history.markUndone();
		count++;
	}
	expect(count).toBeLessThan(UNDO_LIMIT);
});

it("整理全部只写坐标，一次撤销和重做能还原整批位置", async () => {
	const { session, files } = await openSession();
	await session.createFrame("远处", 750, 1547, 199120, 20);
	const before = session.manifest.frames;
	const source = files.get(homePath);
	const layout = arrangeAllFrames(before, { width: 1057, height: 865 });
	expect(layout).toBeTruthy();
	session.updateFramePlacements(layout!.placements, "arrange");
	const after = session.manifest.frames;
	expect(after).not.toEqual(before);
	expect((await session.undo()).status).toBe("done");
	expect(session.manifest.frames).toEqual(before);
	expect((await session.redo()).status).toBe("done");
	expect(session.manifest.frames).toEqual(after);
	expect(files.get(homePath)).toBe(source);
});

it("图层编辑读写指定帧，撤销后原样保存不写盘也不丢失重做", async () => {
	const { session, files, fs } = await openSession();
	expect(await session.readFrameSource("home")).toBe(original);
	expect(await session.saveLayerEdit("home", original, edited)).toBe(true);
	expect(files.get(homePath)).toBe(edited);
	expect(await session.undo()).toEqual({ status: "done", kind: "layer", ids: ["home"] });
	expect(files.get(homePath)).toBe(original);
	fs.writeFile.mockClear();
	expect(await session.saveLayerEdit("home", original, original)).toBe(true);
	expect(fs.writeFile).not.toHaveBeenCalled();
	expect(session.undoHistory.canUndo).toBe(false);
	expect(await session.redo()).toEqual({ status: "done", kind: "layer", ids: ["home"] });
	expect(files.get(homePath)).toBe(edited);
});

it("批量编辑在写入队列里等实例校验，校验失败不写盘也不挤掉撤销", async () => {
	const { session, files, fs } = await openSession();
	const read = pauseRead(fs);
	let matches = true;
	const verify = vi.fn(async () => matches);
	const save = session.saveLayerEdit("home", original, edited, { verify });
	const undo = session.undo();
	await read.started;
	expect(verify).not.toHaveBeenCalled();
	matches = false;
	read.finish(original);
	expect(await save).toBe(false);
	expect(verify).toHaveBeenCalledOnce();
	expect((await undo).status).not.toBe("done");
	expect(fs.replaceFrameSource).not.toHaveBeenCalled();
	expect(files.get(homePath)).toBe(original);
	expect(session.undoHistory.canUndo).toBe(false);
	expect(session.undoHistory.canRedo).toBe(false);
	matches = true;
	expect(await session.saveLayerEdit("home", original, edited, { verify })).toBe(true);
	expect((await session.undo()).status).toBe("done");
	expect(files.get(homePath)).toBe(original);
});

it("保存和撤销重做以宿主条件写的结果为准，读盘后另一窗口抢先更新也不能盲写", async () => {
	const { session, files, fs } = await openSession();
	fs.writeFile.mockClear();
	fs.replaceFrameSource.mockImplementationOnce(async () => {
		files.set(homePath, "其他窗口");
		return false;
	});
	expect(await session.saveLayerEdit("home", original, edited)).toBe(false);
	expect(files.get(homePath)).toBe("其他窗口");
	expect(session.undoHistory.canUndo).toBe(false);
	files.set(homePath, original);
	expect(await session.saveLayerEdit("home", original, edited)).toBe(true);
	expect(await session.undo()).toMatchObject({ status: "done", kind: "layer" });
	fs.replaceFrameSource.mockResolvedValueOnce(false);
	expect(await session.redo()).toEqual({ status: "conflict", kind: "layer" });
	expect(files.get(homePath)).toBe(original);
	expect(fs.writeFile).not.toHaveBeenCalled();
});

it("仅在图层历史真正写回后通知编辑器，先于排队的回读；冲突不通知", async () => {
	const { session, files } = await openSession();
	const seen: string[] = [];
	const handle = session.onLayerReplay((id, before, after) => {
		expect(id).toBe("home");
		expect(files.get(homePath)).toBe(after);
		expect(before).toBe(after === original ? edited : original);
		seen.push(after === original ? "undo" : "redo");
	});
	await session.saveLayerEdit("home", original, edited);
	expect(seen).toEqual([]);
	await Promise.all([session.undo(), session.readFrameSource("home").then(() => seen.push("read")), session.redo()]);
	expect(seen).toEqual(["undo", "read", "redo"]);
	files.set(homePath, "different");
	expect((await session.undo()).status).toBe("conflict");
	expect(seen).toHaveLength(3);
	handle.dispose();
});

it("结构编辑回放按方向通知目标映射，属性编辑仍传三个参数，冲突不通知", async () => {
	const { session, files } = await openSession();
	const replay = vi.fn();
	session.onLayerReplay(replay);
	const transition = {
		forward: { order: [1, null], select: [1] },
		backward: { order: [null, 0], select: [0] },
	};
	expect(await session.saveLayerEdit("home", original, edited, { transition })).toBe(true);
	expect(replay).not.toHaveBeenCalled();
	await session.undo();
	await session.redo();
	await session.saveLayerEdit("home", edited, `${edited}\n`);
	await session.undo();
	files.set(homePath, "外部修改");
	expect(await session.undo()).toEqual({ status: "conflict", kind: "layer" });
	expect(replay.mock.calls).toEqual([
		["home", edited, original, transition.backward],
		["home", original, edited, transition.forward],
		["home", `${edited}\n`, edited],
	]);
});

describe("方向键微调历史", () => {
	const nudge = { nudge: [1, 3] };
	const twice = `${edited} // 2`;
	const final = `${edited} // 3`;
	beforeEach(() => { vi.useFakeTimers(); });
	afterEach(() => { vi.useRealTimers(); });

	it("同组乱序目标连续按键滚动计时，连按只回放起点和终点，仍逐次条件写", async () => {
		const { session, files, fs } = await openSession();
		const replay = vi.fn();
		session.onLayerReplay(replay);
		await session.saveLayerEdit("home", original, edited, nudge);
		vi.advanceTimersByTime(400);
		await session.saveLayerEdit("home", edited, twice, { nudge: [3, 1, 3] });
		vi.advanceTimersByTime(350);
		await session.saveLayerEdit("home", twice, final, nudge);
		expect(fs.replaceFrameSource).toHaveBeenCalledTimes(3);
		expect(await session.undo()).toMatchObject({ status: "done", kind: "layer" });
		expect(files.get(homePath)).toBe(original);
		expect(session.undoHistory.canUndo).toBe(false);
		await session.redo();
		expect(files.get(homePath)).toBe(final);
		expect(replay.mock.calls).toEqual([["home", final, original], ["home", original, final]]);
	});

	it.each([399, 401])("慢 IO 堵住队列时按入队间隔 %i ms 决定是否合并", async (gap) => {
		const { session, files, fs } = await openSession();
		const read = pauseRead(fs);
		const indices = [3, 1];
		const first = session.saveLayerEdit("home", original, edited, { nudge: indices });
		indices.pop();
		await read.started;
		vi.advanceTimersByTime(gap);
		const second = session.saveLayerEdit("home", edited, twice, nudge);
		vi.advanceTimersByTime(1000);
		read.finish(original);
		expect(await Promise.all([first, second])).toEqual([true, true]);
		await session.undo();
		expect(files.get(homePath)).toBe(gap <= 400 ? original : edited);
	});

	it("净零移动不留下空历史，也不能接上之前的另一组微调", async () => {
		const { session, files } = await openSession();
		await session.saveLayerEdit("home", original, edited, nudge);
		await session.saveLayerEdit("home", edited, twice, { nudge: [2] });
		await session.saveLayerEdit("home", twice, edited, { nudge: [2] });
		await session.saveLayerEdit("home", edited, final, nudge);
		await session.undo();
		expect(files.get(homePath)).toBe(edited);
		await session.undo();
		expect(files.get(homePath)).toBe(original);
		expect(session.undoHistory.canUndo).toBe(false);
	});

	it.each(["undo-redo", "empty-redo", "conflict", "rename-conflict", "failed-io", "reload", "external"])(
		"%s 切断合并，不能吞掉前一步或外部改动",
		async (boundary) => {
			const { session, files, fs } = await openSession();
			await session.saveLayerEdit("home", original, edited, nudge);
			if (boundary === "undo-redo") {
				await session.undo();
				await session.redo();
			} else if (boundary === "empty-redo") await session.redo();
			else if (boundary === "conflict") {
				fs.replaceFrameSource.mockResolvedValueOnce(false);
				expect(await session.saveLayerEdit("home", edited, twice, nudge)).toBe(false);
			} else if (boundary === "rename-conflict") {
				fs.replaceFrameSource.mockResolvedValueOnce(false);
				await expect(session.renameFrame("home", "其他标题")).rejects.toThrow();
			} else if (boundary === "failed-io") {
				fs.replaceFrameSource.mockRejectedValueOnce(new Error("ENOSPC"));
				await expect(session.saveLayerEdit("home", edited, twice, nudge)).rejects.toThrow("ENOSPC");
			} else if (boundary === "reload") await session.reload();
			else files.set(homePath, "来自外部");
			const before = files.get(homePath) ?? "";
			await session.saveLayerEdit("home", before, final, nudge);
			await session.undo();
			expect(files.get(homePath)).toBe(before);
			expect(session.undoHistory.canUndo).toBe(boundary !== "reload");
		},
	);

	it.each([
		undefined,
		{ nudge: [] },
		{ nudge: [1, -1] },
		{ nudge: [1, 1.5] },
		{
			nudge: [1, 3],
			transition: { forward: { order: [1, 0], select: [1] }, backward: { order: [1, 0], select: [0] } },
		},
	])("普通属性、无效集合或结构编辑永不合并：%o", async (options) => {
		const { session, files } = await openSession();
		await session.saveLayerEdit("home", original, edited, options);
		await session.saveLayerEdit("home", edited, twice, options);
		await session.undo();
		expect(files.get(homePath)).toBe(edited);
	});

	it("相同源码也不能跨画框或不同目标集合合并", async () => {
		const detail = `${VETD}/frames/detail.tsx`;
		const { session, files } = await openSession({ [detail]: edited });
		await session.saveLayerEdit("home", original, edited, nudge);
		await session.saveLayerEdit("detail", edited, twice, nudge);
		await session.saveLayerEdit("detail", twice, final, { nudge: [1] });
		await session.undo();
		expect(files.get(detail)).toBe(twice);
		await session.undo();
		expect(files.get(detail)).toBe(edited);
		await session.undo();
		expect(files.get(homePath)).toBe(original);
	});

	it("合并后的最终快照仍参与内存预算，保留最近一步", () => {
		const history = new UndoHistory();
		const press = { indices: [0], at: 1 };
		const layer = { type: "layer", id: "home" } as const;
		history.record({ ...layer, before: "a", after: "b" });
		history.record({ ...layer, before: "b", after: "c" }, press);
		history.record({ ...layer, before: "c", after: "x".repeat(16 * 1024 * 1024) }, press);
		expect(history.undoTop).toMatchObject({ before: "b" });
		history.markUndone();
		expect(history.canUndo).toBe(false);
	});
});

it("宿主未提供条件替换时不能回退到直接覆盖", async () => {
	const { session, files, fs } = await openSession();
	Reflect.deleteProperty(fs, "replaceFrameSource");
	expect(await session.saveLayerEdit("home", original, edited)).toBe(false);
	expect(files.get(homePath)).toBe(original);
});

it("不接受游离文件、跨帧路径、结构件或夹带目录的帧 id", async () => {
	const { session, files, fs } = await openSession();
	files.set(`${VETD}/frames/other.tsx`, original);
	const home = frameOf(session, "home");
	home.file = "frames/detail.tsx";
	fs.readFile.mockClear();
	fs.writeFile.mockClear();
	for (const id of ["../outside", "..\\outside", "_layout"]) {
		session.manifest.frames.push({ ...home, id, file: `frames/${id}.tsx` });
	}
	for (const id of ["other", "home", "../outside", "..\\outside", "_layout"]) {
		await expect(session.readFrameSource(id)).rejects.toThrow();
		expect(await session.saveLayerEdit(id, original, edited)).toBe(false);
	}
	expect(fs.readFile).not.toHaveBeenCalled();
	expect(fs.writeFile).not.toHaveBeenCalled();
});

it.each(["undo", "redo"] as const)("图层 %s 严格核对整份源码，不覆盖修改区域以外的变化", async (direction) => {
	const { session, files } = await openSession();
	await session.saveLayerEdit("home", original, edited);
	if (direction === "redo") await session.undo();
	const changed = `// agent\n${files.get(homePath)}`;
	files.set(homePath, changed);
	expect(await session[direction]()).toEqual({ status: "conflict", kind: "layer" });
	expect(await session[direction]()).toEqual({ status: "empty" });
	expect(await session.saveLayerEdit("home", original, edited)).toBe(false);
	expect(files.get(homePath)).toBe(changed);
	files.delete(homePath);
	expect(await session.saveLayerEdit("home", original, edited)).toBe(false);
	expect(files.has(homePath)).toBe(false);
});

it("真实读写错误向调用者报告，不记失败的操作，不阻塞后续编辑", async () => {
	const { session, files, fs } = await openSession();
	fs.readFile.mockRejectedValueOnce(new Error("EACCES"));
	await expect(session.saveLayerEdit("home", original, edited)).rejects.toThrow("EACCES");
	fs.replaceFrameSource.mockRejectedValueOnce(new Error("ENOSPC"));
	await expect(session.saveLayerEdit("home", original, edited)).rejects.toThrow("ENOSPC");
	expect(session.undoHistory.canUndo).toBe(false);
	expect(files.get(homePath)).toBe(original);
	expect(await session.saveLayerEdit("home", original, edited)).toBe(true);
});

it("同一队列按发起顺序保存、拒绝旧基线、连按撤销并等待落盘", async () => {
	const { session, files } = await openSession();
	const first = session.saveLayerEdit("home", original, edited);
	const stale = session.saveLayerEdit("home", original, "stale");
	const next = session.saveLayerEdit("home", edited, `${edited}\n`);
	const undo = [session.undo(), session.undo()];
	await session.waitForEdits();
	expect(session.undoHistory.canRedo).toBe(true);
	expect(files.get(homePath)).toBe(original);
	expect(await Promise.all([first, stale, next])).toEqual([true, false, true]);
	for (const step of undo) expect(await step).toMatchObject({ status: "done", kind: "layer" });
});

it("图层编辑后连续重命名、删除不会丢失内容，逆序撤销恢复各版", async () => {
	const { session, files } = await openSession();
	await Promise.all([
		session.saveLayerEdit("home", original, edited),
		session.renameFrame("home", "新首页"),
		session.deleteFrame("home"),
	]);
	expect(files.has(homePath)).toBe(false);
	expect(await session.undo()).toMatchObject({ status: "done", kind: "delete" });
	expect(files.get(homePath)).toBe(edited.replace("首页", "新首页"));
	expect(await session.undo()).toMatchObject({ status: "done", kind: "rename" });
	expect(files.get(homePath)).toBe(edited);
	expect(await session.undo()).toMatchObject({ status: "done", kind: "layer" });
	expect(files.get(homePath)).toBe(original);
});

it("重命名和图层编辑后连按撤销，不覆盖尚未同步到 manifest 的外部标题", async () => {
	const { session, files } = await openSession();
	await session.renameFrame("home", "新首页");
	await session.saveLayerEdit("home", original.replace("首页", "新首页"), edited.replace("首页", "新首页"));
	const external = edited.replace("首页", "外部标题");
	files.set(homePath, external);
	expect(await Promise.all([session.undo(), session.undo()])).toEqual([
		{ status: "conflict", kind: "layer" },
		{ status: "conflict", kind: "rename" },
	]);
	expect(files.get(homePath)).toBe(external);
});

it.each(["reload", "dispose"] as const)("%s 使读盘中和排队中的旧图层写入失效", async (action) => {
	const { session, files, fs } = await openSession();
	const read = pauseRead(fs);
	const saving = session.saveLayerEdit("home", original, edited);
	const queued = session.saveLayerEdit("home", original, "stale");
	await read.started;
	const changing = session[action]();
	read.finish(original);
	expect(await Promise.all([saving, queued])).toEqual([false, false]);
	await changing;
	expect(files.get(homePath)).toBe(original);
	expect(session.undoHistory.canUndo).toBe(false);
});

it("重载后旧撤销即使最后才返回，也不能修改源码或丢失新版本上的移动记录", async () => {
	const { session, files, fs } = await openSession();
	await session.saveLayerEdit("home", original, edited);
	const read = pauseRead(fs);
	const undo = session.undo();
	await read.started;
	await session.reload();
	session.updateFramePlacements(new Map([["detail", { x: 500 }]]));
	read.finish(edited);
	expect(await undo).toEqual({ status: "empty" });
	expect(files.get(homePath)).toBe(edited);
	expect(await session.undo()).toMatchObject({ status: "done", kind: "move" });
});

it("撤销读源码时新发生的移动不会被当成图层记录移到重做栈", async () => {
	const { session, files, fs } = await openSession();
	await session.saveLayerEdit("home", original, edited);
	const read = pauseRead(fs);
	const undo = session.undo();
	await read.started;
	session.updateFramePlacements(new Map([["detail", { x: 500 }]]));
	read.finish(edited);
	expect(await undo).toMatchObject({ status: "done", kind: "layer" });
	expect(files.get(homePath)).toBe(original);
	expect(session.undoHistory.canRedo).toBe(false);
	expect(await session.undo()).toMatchObject({ status: "done", kind: "move" });
	expect(await session.undo()).toEqual({ status: "empty" });
});

it("undoes and redoes a move, one entry per user action", async () => {
	const { session } = await openSession();
	const before = fieldsOf(frameOf(session, "home"));
	session.updateFramePlacements(new Map([["home", { x: 500, y: 40 }]]));
	session.updateFramePlacements(new Map([["home", { x: 900, y: 80 }]]));

	expect(await session.undo()).toMatchObject({ status: "done", kind: "move", ids: ["home"] });
	expect(frameOf(session, "home")).toMatchObject({ x: 500, y: 40 });
	expect(await session.undo()).toMatchObject({ status: "done", ids: ["home"] });
	expect(fieldsOf(frameOf(session, "home"))).toEqual(before);
	expect(await session.undo()).toEqual({ status: "empty" });

	expect(await session.redo()).toMatchObject({ status: "done" });
	expect(frameOf(session, "home")).toMatchObject({ x: 500, y: 40 });
});

it("merges a transaction (collapse + resize + radius) into a single entry", async () => {
	const { session } = await openSession();
	session.setFrameExpanded("home", true);
	session.undoHistory.clear();

	session.transact("size", () => {
		session.setFrameExpanded("home", false);
		session.updateFramePlacement("home", { width: 393, height: 852, radius: 62 }, "size");
	});
	expect(frameOf(session, "home")).toMatchObject({ width: 393, height: 852, radius: 62 });
	expect(frameOf(session, "home").expanded).toBeUndefined();

	expect(await session.undo()).toMatchObject({ status: "done", kind: "size" });
	expect(frameOf(session, "home")).toMatchObject({ width: 390, height: 844, expanded: true });
	expect(frameOf(session, "home").radius).toBeUndefined();
	// 整个事务只有一条。
	expect(await session.undo()).toEqual({ status: "empty" });
});

it("does not record no-op changes", async () => {
	const { session } = await openSession();
	session.updateFramePlacement("home", { x: frameOf(session, "home").x });
	expect(session.undoHistory.canUndo).toBe(false);
});

it("创建选号后、恢复前或撤销删除前被另一个窗口抢先，均不能盲写",async()=>{
	const {session,files,fs}=await openSession();
	const path=`${VETD}/frames/frame-3.tsx`;
	files.set(path,source("other"));
	const id=await session.createFrame("new",390,844,0,0);
	expect(files.get(path)).toEqual(source("other"));
	expect(id).not.toBe("frame-3");
	fs.deleteFrameSource.mockImplementationOnce(async file=>{files.set(file,source("newer"));return false;});
	expect((await session.undo()).status).toBe("conflict");
	expect(files.get(`${VETD}/frames/${id}.tsx`)).toBe(source("newer"));
	await session.deleteFrame("detail");
	fs.createFrameSource.mockImplementationOnce(async file=>{files.set(file,source("other"));return false;});
	expect((await session.undo()).status).toBe("conflict");
	expect(files.get(`${VETD}/frames/detail.tsx`)).toEqual(source("other"));
	session.dispose();
});

it("undoes a creation by deleting the file and redoes it with the same id, position and radius", async () => {
	const { session, files } = await openSession();
	const id = await session.createFrame("新画框", 393, 852, 2000, 100, 62);
	expect(files.has(`${VETD}/frames/${id}.tsx`)).toBe(true);
	expect(frameOf(session, id)).toMatchObject({ x: 2000, y: 100, radius: 62 });

	expect(await session.undo()).toMatchObject({ status: "done", kind: "create", ids: [] });
	expect(files.has(`${VETD}/frames/${id}.tsx`)).toBe(false);
	expect(session.manifest.frames.some((frame) => frame.id === id)).toBe(false);

	expect(await session.redo()).toMatchObject({ status: "done", ids: [id] });
	expect(files.has(`${VETD}/frames/${id}.tsx`)).toBe(true);
	expect(frameOf(session, id)).toMatchObject({ x: 2000, y: 100, width: 393, height: 852, radius: 62 });
});

it("undoes a deletion by restoring the source and the user's size, radius and position", async () => {
	const { session, files } = await openSession();
	session.updateFramePlacement("detail", { width: 500, height: 600, radius: 20 }, "size");
	session.updateFramePlacements(new Map([["detail", { x: 777, y: 55 }]]));
	const snapshot = fieldsOf(frameOf(session, "detail"));
	const original = files.get(`${VETD}/frames/detail.tsx`);

	await session.deleteFrame("detail");
	expect(files.has(`${VETD}/frames/detail.tsx`)).toBe(false);

	expect(await session.undo()).toMatchObject({ status: "done", kind: "delete", ids: ["detail"] });
	expect(files.get(`${VETD}/frames/detail.tsx`)).toBe(original);
	expect(fieldsOf(frameOf(session, "detail"))).toEqual(snapshot);

	// 重做 = 再删一次。
	expect(await session.redo()).toMatchObject({ status: "done", kind: "delete", ids: [] });
	expect(files.has(`${VETD}/frames/detail.tsx`)).toBe(false);
});

it("undoes and redoes a rename through the tsx meta", async () => {
	const { session, files } = await openSession();
	await session.renameFrame("home", "新首页");
	expect(frameOf(session, "home").title).toBe("新首页");
	expect(files.get(`${VETD}/frames/home.tsx`)).toContain("新首页");

	expect(await session.undo()).toMatchObject({ status: "done", kind: "rename" });
	expect(frameOf(session, "home").title).toBe("首页");
	expect(files.get(`${VETD}/frames/home.tsx`)).toContain("首页");

	expect(await session.redo()).toMatchObject({ status: "done" });
	expect(frameOf(session, "home").title).toBe("新首页");
});

it("reports a conflict instead of overwriting when the agent changed the frame in between", async () => {
	const { session, files } = await openSession();
	session.updateFramePlacement("home", { width: 500, height: 700 });
	// agent 改了画框的尺寸声明，reconcile 让 manifest 跟着它走。
	files.set(`${VETD}/frames/home.tsx`, source("首页", 600, 900));
	await session.reconcile();
	expect(frameOf(session, "home")).toMatchObject({ width: 600, height: 900 });

	expect(await session.undo()).toEqual({ status: "conflict", kind: "resize" });
	// 没有被覆盖，这一条也被放弃，不会反复报同一个冲突。
	expect(frameOf(session, "home")).toMatchObject({ width: 600, height: 900 });
	expect(session.undoHistory.canUndo).toBe(false);
});

it("will not delete a freshly created frame once the agent has drawn in it", async () => {
	const { session, files } = await openSession();
	const id = await session.createFrame("新画框", 393, 852, 2000, 100);
	files.set(`${VETD}/frames/${id}.tsx`, `${files.get(`${VETD}/frames/${id}.tsx`)}// agent 画的内容\n`);

	expect(await session.undo()).toEqual({ status: "conflict", kind: "create" });
	expect(files.has(`${VETD}/frames/${id}.tsx`)).toBe(true);
});

it("a new user action invalidates redo, and reload clears both stacks", async () => {
	const { session } = await openSession();
	session.updateFramePlacements(new Map([["home", { x: 10, y: 10 }]]));
	await session.undo();
	expect(session.undoHistory.canRedo).toBe(true);
	session.updateFramePlacements(new Map([["home", { x: 20, y: 20 }]]));
	expect(session.undoHistory.canRedo).toBe(false);

	await session.reload();
	expect(session.undoHistory.canUndo).toBe(false);
	expect(session.undoHistory.canRedo).toBe(false);
});

it("emits a history change so the toolbar can follow the stacks", async () => {
	const { session } = await openSession();
	const changes: string[] = [];
	session.on((change) => changes.push(change));
	session.updateFramePlacements(new Map([["home", { x: 33, y: 33 }]]));
	expect(changes).toContain("history");
});
