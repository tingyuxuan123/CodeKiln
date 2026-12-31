import type { Disposable, PluginContext } from "@vetta-org/plugin-sdk";
import { isFrameFile } from "@design-engine/src/routes";
import { toDesignSdkPath } from "@shared/design/paths";
import { bootstrapHistory } from "../history/history-bootstrap";
import { type ParsedFrameMeta, parseFrameMeta, sameMeta, sanitizeFrameTitle, withFrameTitle } from "./frame-meta";
import { FALLBACK_FRAME_SIZE, resolveFrameSizes } from "./frame-size";
import type { InteractionMode } from "./interaction-mode";
import type { LayerRemap, LayerTransition } from "./layer-remap";
import {
	designNameOf,
	emptyManifest,
	type FrameMeta,
	manifestPathOf,
	type VetdCanvasViewport,
	type VetdFrameEntry,
	type VetdFrameGroup,
	type VetdManifest,
} from "./manifest-types";
import { blankFrameBackground, blankFrameSource } from "./scaffold";
import { appendFramePosition } from "./size-presets";
import {
	type FrameFields,
	entryKind,
	fieldsOf,
	type LayerNudge,
	sameFields,
	type UndoEntry,
	UndoHistory,
	type UndoKind,
} from "./undo-history";

export const FRAME_GAP = 80;
const RECONCILE_DEBOUNCE_MS = 150;

interface ManifestSnapshot {
	readonly fingerprint: string;
	readonly manifest: VetdManifest;
	readonly needsRepair: boolean;
}

interface RecoveredFrameEntry {
	readonly frame: VetdFrameEntry;
	readonly repaired: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function finiteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

/** A group never owns a second copy of a frame. Keep empty groups as valid drop targets. */
function frameGroups(value: unknown, frames: readonly VetdFrameEntry[]): VetdFrameGroup[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const available = new Set(frames.map((frame) => frame.id));
	const seen = new Set<string>();
	const groups: VetdFrameGroup[] = [];
	for (const group of value) {
		if (!isRecord(group) || typeof group.id !== "string" || !group.id.trim() || seen.has(group.id) ||
			typeof group.name !== "string" || !group.name.trim() || !Array.isArray(group.frameIds)) continue;
		seen.add(group.id);
		groups.push({ id: group.id, name: group.name.trim(),
			frameIds: group.frameIds.filter((id): id is string => typeof id === "string" && available.delete(id)),
			...(group.collapsed === true ? { collapsed: true } : {}) });
	}
	return groups.length ? groups : undefined;
}

function validViewport(value: unknown): VetdCanvasViewport | null {
	if (!isRecord(value) || !finiteNumber(value.x) || !finiteNumber(value.y) || !finiteNumber(value.zoom) || value.zoom <= 0) {
		return null;
	}
	return { x: value.x, y: value.y, zoom: value.zoom };
}

function viewportKey(dirPath: string): string {
	return `vetd:viewport:${toDesignSdkPath(dirPath)}`;
}

function readViewport(dirPath: string): VetdCanvasViewport | null {
	try {
		const raw = localStorage.getItem(viewportKey(dirPath));
		return raw ? validViewport(JSON.parse(raw)) : null;
	} catch {
		return null;
	}
}

/** Converts externally edited manifest data into the complete internal frame contract. */
function recoverFrameEntry(value: unknown): RecoveredFrameEntry | null {
	if (!isRecord(value)) return null;
	if (typeof value.id !== "string" || value.id.length === 0) return null;
	if (typeof value.file !== "string" || value.file.length === 0) return null;
	if (!finiteNumber(value.x) || !finiteNumber(value.y)) return null;
	if (!finiteNumber(value.width) || !finiteNumber(value.height)) return null;

	const title = typeof value.title === "string" ? value.title : value.id;
	const rawMeta = value.meta;
	// 逐字段取出来而不是把 rawMeta 原样收下：外部写的 manifest 里什么都可能有。
	const meta: FrameMeta | null =
		isRecord(rawMeta) && finiteNumber(rawMeta.width) && finiteNumber(rawMeta.height) && typeof rawMeta.title === "string"
			? {
					width: rawMeta.width,
					height: rawMeta.height,
					title: rawMeta.title,
					...(finiteNumber(rawMeta.radius) && rawMeta.radius >= 0 ? { radius: rawMeta.radius } : {}),
				}
			: null;
	const hasMeta = meta !== null;
	return {
		frame: {
			id: value.id,
			file: value.file,
			x: value.x,
			y: value.y,
			width: value.width,
			height: value.height,
			title,
			// An invalid snapshot must differ from every resolved frame declaration so reconcile repairs it.
			meta: meta ?? { width: -1, height: -1, title: "" },
			...(value.expanded === true ? { expanded: true as const } : {}),
			...(finiteNumber(value.radius) && value.radius >= 0 ? { radius: value.radius } : {}),
		},
		repaired: !hasMeta || title !== value.title,
	};
}

export type DesignChange = "frames" | "theme" | "history" | "externalReload";
type LayerReplay = (id: string, before: string, after: string, remap?: LayerRemap) => void;

/** 撤销 / 重做的结果：done 带上受影响且仍存在的 frame（画布据此选中）；conflict = 这一步已被改动过，无法执行。 */
export type UndoOutcome =
	| { status: "empty" }
	| { status: "done"; kind: UndoKind; ids: string[] }
	| { status: "conflict"; kind: UndoKind };

/**
 * One open design bundle (`x.vetd/`). Owns the manifest (single writer): the
 * agent and the user only touch the sources; every manifest mutation flows
 * through this class. Reconcile rules (ADR-0053): tsx meta is the DECLARATION
 * (initial size / follow on change), the manifest is the CURRENT state (user
 * drags win until the meta changes again).
 */
export class DesignSession {
	private readonly saveListeners = new Set<() => void>();
	private manifestState: "saving" | "saved" | "failed" = "saved";
	get saveState() { return this.manifestState; }
	onSaveState(listener: () => void) {
		this.saveListeners.add(listener);
		return () => { this.saveListeners.delete(listener); };
	}
	private markSave(state: typeof this.manifestState) {
		if (this.manifestState === state) return;
		this.manifestState = state;
		for (const listener of this.saveListeners) listener();
	}
	/** The bundle directory. Same value as {@link dirPath} — see ADR-0066. */
	readonly vetdPath: string;
	readonly dirPath: string;
	readonly manifestPath: string;
	readonly name: string;
	manifest: VetdManifest = emptyManifest();
	/** 当前用户的浏览位置只在首次打开时回退到旧包的 canvas，重载不改变它。 */
	viewport: VetdCanvasViewport = this.manifest.canvas;

	private readonly ctx: PluginContext;
	private readonly listeners = new Set<(change: DesignChange) => void>();
	private readonly layerReplays = new Set<LayerReplay>();
	private readonly watchHandles: Disposable[] = [];
	private readonly pendingPlacements = new Map<string, { x: number; y: number }>();
	private reconcileTimer: number | null = null;
	private reconcilePauses = 0;
	private watchGeneration = 0;
	private watchQueue = Promise.resolve();
	/** 上一次读到的 theme.css，用来把「真的改了色板」从自触发的监听事件里分出来。 */
	private lastThemeCss: string | null = null;
	private manifestFingerprint: string | null = null;
	private revision = 0;
	private disposed = false;
	private writing = Promise.resolve();
	private manifestNeedsRepair = false;
	/** 用户操作的撤销 / 重做栈（只在内存里，关掉设计就清空；跨重启由版本历史兜底）。 */
	readonly undoHistory = new UndoHistory();
	/** 进行中的事务：把同一次用户操作里的多步写入合成一条记录。 */
	private txn: { kind: UndoKind; before: Map<string, FrameFields> } | null = null;
	private editQueue = Promise.resolve();
	private queuedEdits = 0;
	get isSaving() { return this.queuedEdits > 0 || this.manifestState === "saving"; }
	private edits = new AbortController();
	private pendingPatches: { signal: AbortSignal; entries: UndoEntry[] } | null = null;

	constructor(ctx: PluginContext, vetdPath: string) {
		this.ctx = ctx;
		this.vetdPath = vetdPath;
		this.dirPath = vetdPath;
		this.manifestPath = manifestPathOf(vetdPath);
		this.name = designNameOf(vetdPath);
	}

	on(listener: (change: DesignChange) => void): Disposable {
		this.listeners.add(listener);
		return { dispose: () => this.listeners.delete(listener) };
	}

	/** 只通知已落盘的本地图层回放。结构变化携带目标下标映射，不从 HMR 推断身份。 */
	onLayerReplay(listener: LayerReplay): Disposable {
		this.layerReplays.add(listener);
		return { dispose: () => this.layerReplays.delete(listener) };
	}

	private emit(change: DesignChange): void {
		for (const listener of this.listeners) listener(change);
	}

	private async readManifest(): Promise<ManifestSnapshot | null> {
		try {
			const raw = await this.ctx.fs.readFile(this.manifestPath);
			const parsed: unknown = JSON.parse(raw.content);
			if (isRecord(parsed) && parsed.type === "vetta-design" && Array.isArray(parsed.frames)) {
				const recovered = parsed.frames.map(recoverFrameEntry);
				const frames = recovered.filter((entry): entry is RecoveredFrameEntry => entry !== null);
				return {
					fingerprint: JSON.stringify(parsed),
					needsRepair: frames.length !== parsed.frames.length || frames.some((entry) => entry.repaired),
					manifest: {
						...emptyManifest(),
						...parsed,
						canvas: validViewport(parsed.canvas) ?? emptyManifest().canvas,
						frames: frames.map((entry) => entry.frame),
						frameGroups: frameGroups(parsed.frameGroups, frames.map((entry) => entry.frame)),
					},
				};
			}
		} catch {
			// 打开时可以从源码重建，监听期间则保留上一次可用的布局。
		}
		return null;
	}

	private adoptManifest(snapshot: ManifestSnapshot | null): void {
		if (snapshot) this.markSave("saved");
		this.manifestFingerprint = snapshot?.fingerprint ?? null;
		this.manifestNeedsRepair = snapshot?.needsRepair ?? false;
		this.manifest = snapshot?.manifest ?? emptyManifest();
	}

	reload(): Promise<void> {
		return this.reloadBundle();
	}

	/** 历史恢复、同步和外部更新共用整份重载。监听已核验过的快照不再二次读盘。 */
	private async reloadBundle(external?: ManifestSnapshot): Promise<void> {
		if (this.disposed) return;
		const revision = ++this.revision;
		this.watchGeneration++;
		this.edits.abort();
		if (this.reconcileTimer !== null) {
			window.clearTimeout(this.reconcileTimer);
			this.reconcileTimer = null;
		}
		await this.writing;
		const snapshot = external ?? (await this.readManifest());
		if (this.disposed || revision !== this.revision) return;
		// 整份内容被换掉（版本恢复、进出历史预览）：栈里的前后状态全部作废。
		this.undoHistory.clear();
		this.emit("history");
		this.adoptManifest(snapshot);
		await this.reconcile();
		if (this.disposed || revision !== this.revision) return;
		this.edits = new AbortController();
		this.emit("frames");
		if (external) this.emit("externalReload");
		await this.emitThemeIfChanged();
	}

	async open(): Promise<void> {
		this.adoptManifest(await this.readManifest());
		this.viewport = readViewport(this.dirPath) ?? this.manifest.canvas;
		await this.reconcile();
		// 版本历史在这里接上（ADR-0069）。放在 reconcile 之后：基础版本应该包含
		// 已经收敛的 design.json，而不是打开瞬间的中间态。不等它——历史不可用
		// 时设计照常打开。
		void bootstrapHistory(this.ctx, this);
		this.lastThemeCss = await this.readThemeCss();
		const schedule = () => this.scheduleReconcile();
		this.watchHandles.push(this.ctx.fs.watchDirectory(this.dirPath, schedule));
		this.watchHandles.push(this.ctx.fs.watchDirectory(`${this.dirPath}/frames`, schedule));
	}

	dispose(): void {
		this.disposed = true;
		this.edits.abort();
		for (const handle of this.watchHandles) handle.dispose();
		this.watchHandles.length = 0;
		if (this.reconcileTimer !== null) window.clearTimeout(this.reconcileTimer);
		this.listeners.clear();
		this.layerReplays.clear();
	}

	/** 批量换稿时先暂停目录监听，再 waitForEdits 等在途操作结束。解锁时补扫一次。 */
	pauseReconcile(): () => void {
		this.reconcilePauses++;
		this.watchGeneration++;
		let released = false;
		return () => {
			if (released) return;
			released = true;
			if (--this.reconcilePauses === 0) this.scheduleReconcile();
		};
	}

	/**
	 * 目录监听回调。manifest 就在被监听的包里（ADR-0066），所以**我们自己**的每一次
	 * 落盘（如拖动画框）都会绕回这里；宿主的事件只带被监听的目录路径，认不出
	 * 是哪个文件变的。因此对外的通知一律按「内容真的变了」再发：reconcile 只在
	 * frame 集合/声明变化时 emit，theme 按内容比对。否则拖一下画框就会全画布重渲染
	 * 加一次重截图。
	 */
	private scheduleReconcile(): void {
		if (this.disposed || this.reconcilePauses > 0) return;
		const generation = ++this.watchGeneration;
		if (this.reconcileTimer !== null) window.clearTimeout(this.reconcileTimer);
		this.reconcileTimer = window.setTimeout(() => {
			this.reconcileTimer = null;
			this.watchQueue = this.watchQueue
				.then(() => this.reconcileWatchedFiles(generation))
				.catch((error: unknown) => console.error("vetd reconcile failed", error));
		}, RECONCILE_DEBOUNCE_MS);
	}

	private async reconcileWatchedFiles(generation: number): Promise<void> {
		await this.drainEdits();
		if (this.disposed || generation !== this.watchGeneration) return;
		const queue = this.editQueue;
		const writing = this.writing;
		const snapshot = await this.readManifest();
		if (this.disposed || generation !== this.watchGeneration) return;
		if (this.edits.signal.aborted || queue !== this.editQueue || writing !== this.writing) {
			this.scheduleReconcile();
			return;
		}
		if (snapshot && snapshot.fingerprint !== this.manifestFingerprint) {
			// 外部正在改写的残缺数据不能触发修复并反写；等下一次有效通知。
			if (!snapshot.needsRepair) await this.reloadBundle(snapshot);
			return;
		}
		if (snapshot || this.manifestFingerprint === null) await this.reconcile();
		await this.emitThemeIfChanged();
	}

	private async emitThemeIfChanged(): Promise<void> {
		if (this.disposed) return;
		const css = await this.readThemeCss();
		if (css === this.lastThemeCss) return;
		this.lastThemeCss = css;
		this.emit("theme");
	}

	/** Scan `frames/*.tsx`, apply the meta/manifest ownership rules, persist if changed. */
	async reconcile(): Promise<void> {
		if (this.disposed) return;
		const revision = this.revision;
		let files: { name: string; path: string }[] = [];
		try {
			const entries = await this.ctx.fs.readDir(`${this.dirPath}/frames`);
			files = entries
				// isFrameFile 排掉 `_` 开头的路由结构件（`_layout.tsx`）：它是公共外壳，
				// 不是一屏内容，画布上不该为它多出一个空画板。
				.filter((entry) => !entry.isDirectory && entry.name.endsWith(".tsx") && isFrameFile(entry.name))
				.map((entry) => ({ name: entry.name, path: entry.path }));
		} catch {
			// 临时读取失败不是删除全部画框，保留既有坐标等下次扫描。
			return;
		}

		const sorted = files.sort((a, b) => a.name.localeCompare(b.name));
		const parsedFiles: { file: { name: string; path: string }; id: string; parsed: ParsedFrameMeta }[] = [];
		for (const file of sorted) {
			const id = file.name.replace(/\.tsx$/, "");
			let source = "";
			try {
				source = (await this.ctx.fs.readFile(file.path)).content;
			} catch {
				// unreadable frame: keep going with defaults
			}
			parsedFiles.push({ file, id, parsed: parseFrameMeta(source, id) });
		}
		// 逐页读取期间用户仍可整理画布。读完后再取当前坐标，避免旧快照覆盖刚完成的操作。
		if (this.disposed || revision !== this.revision) return;
		const known = new Map(this.manifest.frames.map((frame) => [frame.id, frame]));
		const nextFrames: VetdFrameEntry[] = [];
		const unplaced = new Set<VetdFrameEntry>();
		let dirty = this.manifestNeedsRepair;

		// 尺寸解析先于建条目：漏声明的画框拿多数派尺寸上画布，而不是掉出去。缺声明
		// 本身照常由 checkSources 报成 `frame-size-missing`——渲染和报错是两件事。
		// 整份设计都没有多数派时退到创建时声明的品类，而不是写死的桌面尺寸。
		const sizes = resolveFrameSizes(
			parsedFiles.map(({ id, parsed }) => ({ id, parsed, existing: known.get(id)?.meta ?? null })),
			this.manifest.defaultFrameSize ?? null,
		);

		for (const { file, id, parsed } of parsedFiles) {
			const existing = known.get(id);
			const size = sizes.get(id) ?? FALLBACK_FRAME_SIZE;
			const meta: FrameMeta = {
				width: size.width,
				height: size.height,
				title: parsed.title,
				...(parsed.radius !== null ? { radius: parsed.radius } : {}),
			};
			if (!existing) {
				const placement = this.pendingPlacements.get(id);
				this.pendingPlacements.delete(id);
				const frame: VetdFrameEntry = {
					id,
					file: `frames/${file.name}`,
					x: placement?.x ?? 0,
					y: placement?.y ?? 0,
					width: meta.width,
					height: meta.height,
					title: meta.title,
					meta,
					...(meta.radius !== undefined ? { radius: meta.radius } : {}),
				};
				nextFrames.push(frame);
				if (!placement) unplaced.add(frame);
				dirty = true;
				continue;
			}
			known.delete(id);
			if (!sameMeta(meta, existing.meta)) {
				// Agent changed the declaration → manifest follows (last writer wins).
				nextFrames.push({
					...existing,
					width: meta.width,
					height: meta.height,
					title: meta.title,
					meta,
					// 圆角只在 agent 改了「圆角这一项声明」时才跟：只改了尺寸 / 标题不能把用户调过的
					// 圆角冲掉；声明被删掉（没意见）同样保留现有圆角。
					...(meta.radius !== undefined && meta.radius !== existing.meta.radius ? { radius: meta.radius } : {}),
				});
				dirty = true;
			} else {
				nextFrames.push(existing);
			}
		}
		if (known.size > 0) dirty = true; // deleted frames

		// 先确认本轮全部保留和手动指定的位置，文件名字典序不代表画布顺序。
		if (unplaced.size) {
			const occupied = nextFrames.filter((frame) => !unplaced.has(frame));
			for (const frame of unplaced) {
				Object.assign(frame, appendFramePosition(frame, occupied, FRAME_GAP));
				occupied.push(frame);
			}
		}

		this.manifest = { ...this.manifest, frames: nextFrames, frameGroups: frameGroups(this.manifest.frameGroups, nextFrames) };
		if (!dirty) return;
		await this.persist();
		this.manifestNeedsRepair = false;
		this.emit("frames");
	}

	/**
	 * 记录一次 manifest 级别的用户操作：改动前先抓住受影响 frame 的字段，改完比较，有变化就入栈。
	 * 在 {@link transact} 里调用时只抓字段，由外层事务统一入栈（一次用户动作 = 一条记录）。
	 */
	private tracked(kind: UndoKind, ids: Iterable<string>, mutate: () => void): void {
		if (this.edits.signal.aborted) return;
		const owner = this.txn === null;
		const txn = this.txn ?? { kind, before: new Map<string, FrameFields>() };
		for (const id of ids) {
			if (txn.before.has(id)) continue;
			const frame = this.manifest.frames.find((entry) => entry.id === id);
			if (frame) txn.before.set(id, fieldsOf(frame));
		}
		if (!owner) {
			mutate();
			return;
		}
		this.txn = txn;
		try {
			mutate();
		} finally {
			this.txn = null;
		}
		this.recordPatch(txn);
	}

	/** 把里面的多步写入（比如「收起展开 + 改尺寸 + 改圆角」）合成撤销栈里的一条。 */
	transact(kind: UndoKind, fn: () => void): void {
		if (this.txn !== null) {
			fn();
			return;
		}
		const txn = { kind, before: new Map<string, FrameFields>() };
		this.txn = txn;
		try {
			fn();
		} finally {
			this.txn = null;
		}
		this.recordPatch(txn);
	}

	private recordPatch(txn: { kind: UndoKind; before: Map<string, FrameFields> }): void {
		const changes: { id: string; before: FrameFields; after: FrameFields }[] = [];
		for (const [id, before] of txn.before) {
			const frame = this.manifest.frames.find((entry) => entry.id === id);
			if (!frame) continue;
			const after = fieldsOf(frame);
			if (!sameFields(before, after)) changes.push({ id, before, after });
		}
		if (changes.length === 0) return;
		const entry: UndoEntry = { type: "patch", kind: txn.kind, changes };
		// 源码落盘时仍可拖动画框。只推迟入栈，避免撤销错弹刚发生的移动。
		if (this.pendingPatches && !this.pendingPatches.signal.aborted) this.pendingPatches.entries.push(entry);
		else this.recordEntry(entry);
	}

	private recordEntry(entry: UndoEntry, nudge?: LayerNudge): void {
		this.undoHistory.record(entry, nudge);
		this.emit("history");
	}

	/** 读改写和撤销共用队列；在入队时捕获版本，重载连尚未开始的旧操作也一并作废。 */
	private enqueueEdit<T>(edit: (signal: AbortSignal) => Promise<T>): Promise<T> {
		const { signal } = this.edits;
		this.queuedEdits++;
		const run = this.editQueue.then(async () => {
			const patches: UndoEntry[] = [];
			this.pendingPatches = { signal, entries: patches };
			try {
				return await edit(signal);
			} finally {
				this.pendingPatches = null;
				if (!signal.aborted) {
					for (const patch of patches) this.recordEntry(patch);
				}
			}
		});
		this.editQueue = run.then(
			() => undefined,
			() => this.undoHistory.endNudge(),
		).finally(() => { this.queuedEdits--; });
		return run;
	}

	/** 切换工作区内容前，先停止接收新编辑，再等已经发出的写入结束。 */
	async waitForEdits(): Promise<void> {
		await this.watchQueue;
		await this.drainEdits();
	}

	private async drainEdits(): Promise<void> {
		for (;;) {
			const queue = this.editQueue;
			await queue;
			const writing = this.writing;
			await writing;
			if (queue === this.editQueue && writing === this.writing) return;
		}
	}

	private frameSourcePath(id: string): string | null {
		if (!id || /[/\\:\0]/.test(id) || !isFrameFile(`${id}.tsx`)) return null;
		const frame = this.manifest.frames.find((entry) => entry.id === id);
		return frame?.file === `frames/${id}.tsx` ? `${this.dirPath}/${frame.file}` : null;
	}

	readFrameSource(id: string): Promise<string> {
		return this.enqueueEdit(async (signal) => {
			const path = this.frameSourcePath(id);
			if (!path || signal.aborted) throw new Error("Invalid frame");
			const file = await this.ctx.fs.readFile(path);
			if (signal.aborted || path !== this.frameSourcePath(id) || file.encoding === "base64") {
				throw new Error("Invalid frame source");
			}
			return file.content;
		});
	}

	saveLayerEdit(
		id: string,
		before: string,
		after: string,
		options?: { transition?: LayerTransition; nudge?: readonly number[]; verify?: () => Promise<boolean> },
	): Promise<boolean> {
		const transition = options?.transition;
		// 按键间隔和目标在入队时确定，不能受前面尚未完成的磁盘操作影响。
		const nudge = options?.nudge && { at: performance.now(), indices: [...options.nudge] };
		return this.enqueueEdit(async (signal) => {
			const saved = await this.replaceLayerSource(id, before, after, signal, options?.verify);
			if (!saved || signal.aborted || before === after) {
				this.undoHistory.endNudge();
				return saved && !signal.aborted;
			}
			this.recordEntry({ type: "layer", id, before, after, transition }, nudge);
			return true;
		});
	}

	/** 保存、撤销和重做均比较整份源码，不能只核对改动的那一小段。 */
	private async replaceLayerSource(id: string, before: string, after: string, signal: AbortSignal, verify?: () => Promise<boolean>): Promise<boolean> {
		const path = this.frameSourcePath(id);
		if (!path || signal.aborted) return false;
		let file;
		try {
			file = await this.ctx.fs.readFile(path);
		} catch (error) {
			// 宿主的 readFile 异常不带 errno。只有帧确实消失才是冲突，其他 IO 错误上抛。
			if (signal.aborted || (await this.ctx.fs.stat(path)) === null) return false;
			throw error;
		}
		if (signal.aborted || path !== this.frameSourcePath(id) || file.encoding === "base64" || file.content !== before) {
			return false;
		}
		// 这次预读允许重载/销毁取消尚未发出的编辑；跨窗口的最终核对和写入必须由宿主执行。
		if (before === after) return true;
		if (!this.ctx.fs.replaceFrameSource) return false;
		// Recheck live instance identity only after waiting for the queue and reading
		// the source. A measurement can veto a host gesture, never supply an edit.
		if (verify && (!(await verify()) || signal.aborted || path !== this.frameSourcePath(id))) return false;
		return (await this.ctx.fs.replaceFrameSource(path, before, after)) && !signal.aborted;
	}

	/** User drag/resize on the canvas — manifest-only, never written back to tsx. */
	updateFramePlacement(
		id: string,
		patch: Partial<Pick<VetdFrameEntry, "x" | "y" | "width" | "height" | "radius">>,
		kind: UndoKind = "resize",
	): void {
		this.tracked(kind, [id], () => {
			let changed = false;
			this.manifest = {
				...this.manifest,
				frames: this.manifest.frames.map((frame) => {
					if (frame.id !== id) return frame;
					changed = true;
					return { ...frame, ...patch };
				}),
			};
			if (!changed) return;
			this.emit("frames");
			void this.persist();
		});
	}

	/**
	 * 一次落多个 frame 的位置（自动排列、拖 gap、多选拖动）。
	 *
	 * 逐个调 {@link updateFramePlacement} 也能达到同样结果，但那是 N 次 emit + N 次
	 * 写盘：二十帧的整理会让画布连着重渲染二十遍，写队列也排二十个。
	 */
	updateFramePlacements(
		patches: ReadonlyMap<string, Partial<Pick<VetdFrameEntry, "x" | "y" | "width" | "height">>>,
		kind: UndoKind = "move",
	): void {
		if (patches.size === 0) return;
		this.tracked(kind, patches.keys(), () => {
			let changed = false;
			this.manifest = {
				...this.manifest,
				frames: this.manifest.frames.map((frame) => {
					const patch = patches.get(frame.id);
					if (!patch) return frame;
					changed = true;
					return { ...frame, ...patch };
				}),
			};
			if (!changed) return;
			this.emit("frames");
			void this.persist();
		});
	}

	/** 画布上展开/收缩 frame：只动显示状态，标准尺寸不变。 */
	setFrameExpanded(id: string, expanded: boolean): void {
		this.tracked("expand", [id], () => {
			let changed = false;
			this.manifest = {
				...this.manifest,
				frames: this.manifest.frames.map((frame) => {
					if (frame.id !== id || (frame.expanded === true) === expanded) return frame;
					changed = true;
					if (expanded) return { ...frame, expanded: true };
					const { expanded: _expanded, ...rest } = frame;
					return rest;
				}),
			};
			if (!changed) return;
			this.emit("frames");
			void this.persist();
		});
	}

	/**
	 * 用户在交互模式工具条里改设备类别。不进撤销栈：它不是画布上的编辑，
	 * 而且只影响交互模式怎么呈现，撤销键不该回滚它。
	 */
	setInteractionMode(mode: InteractionMode): void {
		if (this.edits.signal.aborted || this.manifest.interactionMode === mode) return;
		this.manifest = { ...this.manifest, interactionMode: mode };
		this.emit("frames");
		void this.persist();
	}

	setFrameGroups(next: VetdFrameGroup[]): void {
		if (this.edits.signal.aborted) return;
		const groups = frameGroups(next, this.manifest.frames);
		if (JSON.stringify(groups) === JSON.stringify(this.manifest.frameGroups)) return;
		const entry: UndoEntry = { type: "groups", before: this.manifest.frameGroups, after: groups };
		this.manifest = { ...this.manifest, frameGroups: groups };
		if (this.pendingPatches && !this.pendingPatches.signal.aborted) this.pendingPatches.entries.push(entry);
		else this.recordEntry(entry);
		this.emit("frames");
		void this.persist();
	}

	saveViewport(viewport: VetdCanvasViewport): void {
		const next = validViewport(viewport);
		if (!next || this.disposed) return;
		this.viewport = next;
		try {
			// useViewport 仅在交互落定时提交。立刻保存，避免关闭画布时丢失最后一次位置。
			localStorage.setItem(viewportKey(this.dirPath), JSON.stringify(next));
		} catch {
			// 本机存储不可用时仍保留内存视口。
		}
	}

	/**
	 * Canvas "Frame" tool: scaffold a blank frame tsx at an explicit canvas spot.
	 * `radius` 随新建一并落进 manifest（预设尺寸带设备圆角），这样新建仍是撤销栈里的一条。
	 */
	createFrame(
		title: string,
		width: number,
		height: number,
		x: number,
		y: number,
		radius?: number,
	): Promise<string> {
		return this.enqueueEdit((signal) => this.createFrameInner(signal, title, width, height, x, y, radius));
	}

	private async createFrameInner(
		signal: AbortSignal,
		title: string,
		width: number,
		height: number,
		x: number,
		y: number,
		radius?: number,
	): Promise<string> {
		signal.throwIfAborted();
		const existing = new Set(this.manifest.frames.map((frame) => frame.id));
		let index = this.manifest.frames.length + 1;
		let id = `frame-${index}`;
		while (existing.has(id)) {
			index += 1;
			id = `frame-${index}`;
		}
		const background = blankFrameBackground(await this.readThemeCss());
		signal.throwIfAborted();
		// 带圆角的预设把声明也写进 tsx：agent 读源码就知道这是一台有圆角的设备。
		const source = blankFrameSource(title, width, height, background, radius);
		if (!this.ctx.fs.createFrameSource) throw new Error("Exclusive frame creation unavailable");
		for (let attempt = 0; ; attempt++) {
			signal.throwIfAborted();
			if (attempt >= 32) throw new Error("Could not reserve an unused artboard name");
			if (await this.ctx.fs.createFrameSource(`${this.dirPath}/frames/${id}.tsx`, source)) break;
			do { id = `frame-${++index}`; } while (existing.has(id));
		}
		signal.throwIfAborted();
		this.pendingPlacements.set(id, { x, y });
		await this.reconcile();
		signal.throwIfAborted();
		const created = this.manifest.frames.find((frame) => frame.id === id);
		if (created) {
			if (radius !== undefined) {
				this.applyFields(id, { ...fieldsOf(created), radius });
				this.emit("frames");
				void this.persist();
			}
			const fresh = this.manifest.frames.find((frame) => frame.id === id);
			if (fresh) this.recordEntry({ type: "create", id, source, fields: fieldsOf(fresh) });
		}
		return id;
	}

	/** 把 frame 的用户可调字段整体写成给定值（缺省的 radius / expanded 即去掉）。不入栈、不发事件。 */
	private applyFields(id: string, fields: FrameFields): void {
		this.manifest = {
			...this.manifest,
			frames: this.manifest.frames.map((frame) => {
				if (frame.id !== id) return frame;
				const { radius: _radius, expanded: _expanded, ...rest } = frame;
				return {
					...rest,
					x: fields.x,
					y: fields.y,
					width: fields.width,
					height: fields.height,
					...(fields.radius !== undefined ? { radius: fields.radius } : {}),
					...(fields.expanded === true ? { expanded: true as const } : {}),
				};
			}),
		};
	}

	/** 标题的真相在 tsx 的 meta 声明里；写回后立即同步 manifest，不等文件监听的防抖。 */
	renameFrame(id: string, rawTitle: string): Promise<void> {
		return this.enqueueEdit((signal) => this.renameFrameInner(id, rawTitle, true, signal));
	}

	private async renameFrameInner(id: string, rawTitle: string, record: boolean, signal: AbortSignal): Promise<void> {
		const frame = this.manifest.frames.find((entry) => entry.id === id);
		const path = this.frameSourcePath(id);
		if (!frame || signal.aborted) return;
		if (!path) throw new Error("Invalid frame");
		const title = sanitizeFrameTitle(rawTitle);
		if (!title || title === frame.title) return;
		const source = (await this.ctx.fs.readFile(path)).content;
		if (signal.aborted) return;
		if (path !== this.frameSourcePath(id) || parseFrameMeta(source, id).title !== frame.meta.title) {
			throw new Error("Frame title changed");
		}
		const next = withFrameTitle(source, title);
		if (next === null) throw new Error(`frame meta declaration not found in ${frame.file}`);
		if (!(await this.ctx.fs.replaceFrameSource?.(path, source, next))) throw new Error("Frame source changed");
		if (signal.aborted) return;
		this.manifest = {
			...this.manifest,
			frames: this.manifest.frames.map((entry) =>
				entry.id === id ? { ...entry, title, meta: { ...entry.meta, title } } : entry,
			),
		};
		this.emit("frames");
		await this.persist();
		if (record && !signal.aborted) this.recordEntry({ type: "rename", id, before: frame.title, after: title });
	}

	/**
	 * 画布右键「删除 Frame」：包里的 tsx 才是真相，删掉源码后 reconcile
	 * 自然会把它从 manifest 里摘掉，不必单独改 manifest。
	 */
	deleteFrame(id: string): Promise<void> {
		return this.enqueueEdit(async (signal) => {
			const frame = this.manifest.frames.find((entry) => entry.id === id);
			const path = this.frameSourcePath(id);
			if (!frame || !path || signal.aborted) return;
			const fields = fieldsOf(frame);
			// 删除前先把源码存下来：撤销要靠它把文件写回去（宿主的删除没有回收站）。
			const source = (await this.ctx.fs.readFile(path)).content;
			if (signal.aborted || path !== this.frameSourcePath(id)) return;
			const group = this.manifest.frameGroups?.find((g) => g.frameIds.includes(id));
			const member = group && {group: group.id,index: group.frameIds.indexOf(id)};
			if (!await this.ctx.fs.deleteFrameSource?.(path, source)) throw new Error("Frame changed before deletion");
			if (signal.aborted) return;
			await this.reconcile();
			if (!signal.aborted) this.recordEntry({ type: "delete", id, source, fields, member });
		});
	}

	/** 撤销用户的上一步操作。串行执行：连按快捷键时，上一步（可能要写文件）没落定不会开始下一步。 */
	undo(): Promise<UndoOutcome> {
		return this.enqueueEdit((signal) => this.stepHistory("undo", signal));
	}

	redo(): Promise<UndoOutcome> {
		return this.enqueueEdit((signal) => this.stepHistory("redo", signal));
	}

	private async stepHistory(direction: "undo" | "redo", signal: AbortSignal): Promise<UndoOutcome> {
		const history = this.undoHistory;
		history.endNudge();
		const entry = direction === "undo" ? history.undoTop : history.redoTop;
		if (!entry || signal.aborted) return { status: "empty" };
		const kind = entryKind(entry);
		const ids = await this.applyEntry(entry, direction, signal);
		if (signal.aborted) return { status: "empty" };
		if (ids === null) {
			// 这一步之后 frame 被别处改动过（多半是 agent）：放弃它，不静默覆盖。
			if (direction === "undo") history.dropUndoTop();
			else history.dropRedoTop();
			this.emit("history");
			return { status: "conflict", kind };
		}
		if (direction === "undo") history.markUndone();
		else history.markRedone();
		if (entry.type === "layer") {
			const undo = direction === "undo";
			const before = undo ? entry.after : entry.before;
			const after = undo ? entry.before : entry.after;
			const remap = undo ? entry.transition?.backward : entry.transition?.forward;
			for (const replay of this.layerReplays) {
				if (remap) replay(entry.id, before, after, remap);
				else replay(entry.id, before, after);
			}
		}
		this.emit("history");
		return { status: "done", kind, ids: ids.filter((id) => this.manifest.frames.some((frame) => frame.id === id)) };
	}

	/** 执行一条记录；返回受影响的 frame id，前置条件不成立（已被改动）返回 null。 */
	private async applyEntry(entry: UndoEntry, direction: "undo" | "redo", signal: AbortSignal): Promise<string[] | null> {
		const undoing = direction === "undo";
		switch (entry.type) {
			case "groups": {
				const expected = undoing ? entry.after : entry.before;
				if (JSON.stringify(this.manifest.frameGroups) !== JSON.stringify(expected)) return null;
				this.manifest = { ...this.manifest, frameGroups: frameGroups(undoing ? entry.before : entry.after, this.manifest.frames) };
				this.emit("frames");
				void this.persist();
				return [];
			}
			case "theme": {
				const saved = await this.writeTheme(undoing ? entry.after : entry.before, undoing ? entry.before : entry.after, signal);
				return saved ? [] : null;
			}
			case "patch": {
				const expect = undoing ? "after" : "before";
				const target = undoing ? "before" : "after";
				for (const change of entry.changes) {
					const frame = this.manifest.frames.find((candidate) => candidate.id === change.id);
					if (!frame || !sameFields(fieldsOf(frame), change[expect])) return null;
				}
				for (const change of entry.changes) this.applyFields(change.id, change[target]);
				this.emit("frames");
				void this.persist();
				return entry.changes.map((change) => change.id);
			}
			case "layer": {
				const before = undoing ? entry.after : entry.before;
				const after = undoing ? entry.before : entry.after;
				return (await this.replaceLayerSource(entry.id, before, after, signal)) ? [entry.id] : null;
			}
			case "create":
			case "delete":
				return undoing === (entry.type === "create")
					? this.removeFrameFile(entry.id, entry.source, signal)
					: this.restoreFrameFile(entry, signal);
			case "rename": {
				const frame = this.manifest.frames.find((candidate) => candidate.id === entry.id);
				if (!frame || frame.title !== (undoing ? entry.after : entry.before)) return null;
				try {
					await this.renameFrameInner(entry.id, undoing ? entry.before : entry.after, false, signal);
				} catch {
					return null;
				}
				return [entry.id];
			}
		}
	}

	/** 删掉 frame 的源码；文件内容已不是记录里的那份（被 agent 画过）就不动它。 */
	private async removeFrameFile(id: string, source: string, signal: AbortSignal): Promise<string[] | null> {
		const path = this.frameSourcePath(id);
		if (!path || signal.aborted || !await this.ctx.fs.deleteFrameSource?.(path, source)) return null;
		if (signal.aborted) return null;
		await this.reconcile();
		return [id];
	}

	/** 把源码按原 id、原位置写回去，再补上用户调过的尺寸 / 圆角 / 展开态。id 已被占用就不动。 */
	private async restoreFrameFile(
		entry: Extract<UndoEntry, { type: "create" | "delete" }>,
		signal: AbortSignal,
	): Promise<string[] | null> {
		const path = `${this.dirPath}/frames/${entry.id}.tsx`;
		if (signal.aborted || this.manifest.frames.some((frame) => frame.id === entry.id)) return null;
		if (!await this.ctx.fs.createFrameSource?.(path, entry.source)) return null;
		if (signal.aborted) return null;
		this.pendingPlacements.set(entry.id, { x: entry.fields.x, y: entry.fields.y });
		await this.reconcile();
		if (signal.aborted || !this.manifest.frames.some((frame) => frame.id === entry.id)) return null;
		this.applyFields(entry.id, entry.fields);
		const member = entry.type === "delete" && entry.member;
		if (member) {
			const groups = this.manifest.frameGroups?.map((group) => {
				if (group.id !== member.group) return group;
				const ids = group.frameIds.slice();
				ids.splice(member.index, 0, entry.id);
				return {...group, frameIds:ids};
			});
			this.manifest = {...this.manifest,frameGroups:frameGroups(groups,this.manifest.frames)};
		}
		this.emit("frames");
		void this.persist();
		return [entry.id];
	}

	replaceThemeCss(before: string, after: string): Promise<boolean> {
		return this.enqueueEdit(async (signal) => {
			const saved = await this.writeTheme(before, after, signal);
			if (saved && before !== after) this.recordEntry({ type: "theme", before, after });
			return saved;
		});
	}

	private async writeTheme(before: string, after: string, signal: AbortSignal): Promise<boolean> {
		if (signal.aborted || !this.ctx.fs.replaceThemeCss) return false;
		const saved = await this.ctx.fs.replaceThemeCss(`${this.dirPath}/theme.css`, before, after);
		if (signal.aborted) return false;
		await this.emitThemeIfChanged();
		return saved && !signal.aborted;
	}

	async readThemeCss(): Promise<string> {
		try {
			return (await this.ctx.fs.readFile(`${this.dirPath}/theme.css`)).content;
		} catch {
			return "";
		}
	}

	private persist(): Promise<void> {
		// Serialize writes so rapid drag updates cannot interleave.
		this.markSave("saving");
		const snapshot = `${JSON.stringify(this.manifest, null, "\t")}\n`;
		const fingerprint = JSON.stringify(this.manifest);
		const writing = this.writing
			.then(async () => {
				// 目录通知有防抖延迟。此时旧布局的拖拽落盘不能覆盖已被外部换掉的文件。
				if (this.manifestFingerprint !== null && (await this.readManifest())?.fingerprint !== this.manifestFingerprint) {
					if (this.writing === writing) this.markSave("failed");
					this.scheduleReconcile();
					return;
				}
				await this.ctx.fs.writeFile(this.manifestPath, snapshot);
				this.manifestFingerprint = fingerprint;
				if (this.writing === writing) this.markSave("saved");
			})
			.catch((error: unknown) => {
				if (this.writing === writing) this.markSave("failed");
				console.error("vetd manifest write failed", error);
			});
		this.writing = writing;
		return this.writing;
	}
}
