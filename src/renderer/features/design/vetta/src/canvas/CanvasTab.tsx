import { useActivityTab, useTranslation } from "@vetta-org/plugin-sdk";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
	type EngineProgress,
	startDesignServer,
	stopDesignServer,
} from "../engine/engine-manager";
import { planEngineRestart } from "../engine/engine-recovery";
import { exportDesign } from "../export/export-design";
import { NotesStore } from "../notes/notes-store";
import { useNotesVisibility } from "../notes/notes-visibility";
import { getPluginCtx, notify } from "../plugin-context";
import { InteractionView } from "../interaction/InteractionView";
import type { CheckViewport } from "../responsive-check/model";
import { DesignSession } from "../vetd/design-session";
import { findVetdFiles } from "../vetd/discover";
import { scaffoldDesign } from "../vetd/scaffold";
import { BridgeHub, type ElementQuery, type SelectedElementPayload } from "./bridge-client";
import {
	clearFrameActivity,
	onPendingDesignPath,
	setCanvasController,
	setPendingDesignPath,
	takePendingDesignPath,
	takePendingDesignRequest,
} from "./design-runtime";
import { DesignCanvas, type FrameCapture } from "./DesignCanvas";
import { byCanvasOrder } from "./frame-order";
import { useStudioShell } from "../../../studio/StudioShell";
import { StudioSelect } from "../../../studio/controls/StudioSelect";
import { Play, Square } from 'lucide-react';
import { ConfirmDialog } from './ConfirmDialog';
import { workspaceDesignsDir } from '../vetd/manifest-types';
import { SHARE_PREVIEW_EXTENSIONS } from '../export/share-format';

type Phase =
	| { kind: "idle" }
	| { kind: "preparing"; progress: EngineProgress }
	| { kind: "restarting"; attempt: number; maxAttempts: number }
	| { kind: "ready"; port: number }
	| { kind: "error"; message: string };

/** 暂时隐藏顶栏「导出分享」入口（导入/导出链路本身保留）。 */
const SHOW_EXPORT_SHARE = false;

function storageKey(cwd: string): string {
	return `vetta-ui-design:file:${cwd}`;
}

export function CanvasTab() {
	const { cwd } = useActivityTab();
	const studio = useStudioShell() !== null;
	const { t } = useTranslation();
	const [files, setFiles] = useState<string[]>([]);
	const [selectedPath, setSelectedPath] = useState<string | null>(null);
	const [missingPath, setMissingPath] = useState<string | null>(null);
	const [phase, setPhase] = useState<Phase>({ kind: "idle" });
	const [session, setSession] = useState<DesignSession | null>(null);
	const [switching, setSwitching] = useState(false);
	const sessionRef = useRef(session);
	sessionRef.current = session;
	const switchVersion = useRef(0);
	const scanVersion = useRef(0);
	useEffect(()=>()=>{++switchVersion.current;},[cwd]);
	const switchDocument = useCallback(async (path: string, stillCurrent?: () => boolean) => {
		const current = sessionRef.current;
		const scan=++scanVersion.current;
		const request = ++switchVersion.current;
		// A programmatic file-tree switch need not focus a button. Settle the active draft first.
		const focus = document.activeElement;
		if (focus instanceof HTMLElement && focus.closest("[data-studio-inspector], [data-layer-panel], [data-layer-surface]")) focus.blur();
		setSwitching(true);
		try {
			await current?.waitForEdits();
			if (request === switchVersion.current && scanVersion.current===scan && sessionRef.current === current && stillCurrent?.() !== false) {
				if (current?.saveState==='failed') {
					notify({message:t('mockup.save.failed'),variant:'error'});
					return;
				}
				setMissingPath(null);
				setSelectedPath(path);
			}
		} catch(error) {
			if (request === switchVersion.current) notify({message:t('mockup.save.failed'),error});
		} finally {
			if (request === switchVersion.current) setSwitching(false);
		}
	}, [t]);
	// The first frame can arrive after this tab mounts. DesignCanvas only re-renders itself.
	const hasFrames = useSyncExternalStore(
		useCallback((onStoreChange: () => void) => {
			const handle = session?.on((change) => {
				if (change === "frames") onStoreChange();
			});
			return () => handle?.dispose();
		}, [session]),
		useCallback(() => (session?.manifest.frames.length ?? 0) > 0, [session]),
	);
	const [notesStore, setNotesStore] = useState<NotesStore | null>(null);
	/** 画布备注气泡的显隐。开关在顶栏，自动规则（切工具/建备注/定位）只往显示推。 */
	const notesVisibility = useNotesVisibility();
	const [exporting, setExporting] = useState(false);
	const [busy, setBusy] = useState(false);
	const [pendingImport,setPendingImport]=useState<{name:string;data:string;owner:DesignSession}|null>(null);
	useEffect(()=>{setPendingImport(null);},[session]);
	const [reloadNonce, setReloadNonce] = useState(0);
	/** 当前设计在稳定窗口内的异常退出时间；切设计或手动重试会清零。 */
	const recoveryHistoryRef = useRef<readonly number[]>([]);
	const recoveryKeyRef = useRef<string | null>(null);
	/** 离屏截图可作为退出事件的后备探针，两条路径汇入同一个幂等恢复函数。 */
	const requestEngineRecoveryRef = useRef<(reason: unknown) => void>(() => undefined);
	const onEngineUnavailable = useCallback((reason: unknown): void => {
		requestEngineRecoveryRef.current(reason);
	}, []);
	const bridgeRef = useRef(new BridgeHub());
	/** 画布挂载后填入，见 DesignCanvas 的 captureRef。 */
	const captureRef = useRef<FrameCapture | null>(null);
	/**
	 * 设计 / 交互。只存在内存里，换设计回到设计模式。交互视图首次进入才挂载（要起 iframe），
	 * 之后常驻：路径、滚动位置和表单输入都留着，画布也一直挂着，切回来缩放平移选中原样。
	 */
	const [interacting, setInteracting] = useState(false);
	const [interactionMounted, setInteractionMounted] = useState(false);
	const [checkedPreview, setCheckedPreview] = useState<{ generation: number; frameId: string; size: CheckViewport } | null>(null);
	const enterInteraction = (): void => {
		setInteractionMounted(true);
		setInteracting(true);
	};
	/** 同 captureRef：vetd_notes 的锚点保鲜入口，画布挂载后填入。 */
	const resolveNoteElementsRef = useRef<
		((frameId: string, queries: ElementQuery[]) => Promise<(SelectedElementPayload | null)[]>) | null
	>(null);

	// 换设计：交互视图连同它的 iframe 一起丢掉，回到设计模式。
	useEffect(() => {
		void session;
		setInteracting(false);
		setInteractionMounted(false);
		setCheckedPreview(null);
	}, [session]);

	// 画布很吃宽度：每次激活本标签卡（切走会卸载，故每次都触发）把活动面板拉满，
	// 用户之后仍可自行拖窄。
	useEffect(() => {
		if (!studio) getPluginCtx().ui.setActivityPanelWidth("max");
	}, [studio]);

	const refreshFiles = useCallback(async (): Promise<string[] | null> => {
		const scan = ++scanVersion.current;
		if (!cwd) {
			setFiles([]);
			return [];
		}
		const ctx = getPluginCtx();
		// 设计包是目录，认的是里面的 design.json——不再需要按内容嗅探区分工作态与
		// 打包分享文件（后者是 `.vetdz`，压根不会出现在这个列表里）。
		const found = await findVetdFiles(ctx.fs, cwd);
		if (scan !== scanVersion.current) return null;
		// A transient read error must not unmount an open document and discard its edits.
		const open=sessionRef.current?.vetdPath;
		setFiles(open && !found.includes(open)?[open,...found]:found);
		return found;
	}, [cwd]);

	// Initial load and the empty-state rescan must both claim and select the requested document.
	const scanAndSelect = useCallback(async () => {
		const found = await refreshFiles();
		if (!found) return;
		const pending = takePendingDesignPath(cwd ?? undefined);
		// A gallery request identifies a document, not a suggestion. Never edit an unrelated fallback.
		const missing = pending && !found.includes(pending) ? pending : null;
		setMissingPath(missing);
		const remembered = cwd ? localStorage.getItem(storageKey(cwd)) : null;
		setSelectedPath(missing ? null : (pending ?? (remembered && found.includes(remembered) ? remembered : found[0]) ?? null));
	}, [cwd, refreshFiles]);
	useEffect(() => {
		void scanAndSelect();
		return () => { ++scanVersion.current; };
	}, [scanAndSelect]);

	// 画布开着时的打开请求（vetd_create、画廊、文件树右键）：目标多半是刚落盘的新设计，
	// 先重扫再切，否则下拉里没有它、选中也会被当成无效路径。
	useEffect(() => {
		let disposed = false;
		const unsubscribe = onPendingDesignPath((scope) => {
			if (scope && scope !== cwd) return;
			// During cold start the user can still click Rescan. Only the last completed scan
			// may consume the target; taking it here would let that rescan select the wrong file.
			if (!sessionRef.current) {
				void scanAndSelect();
				return;
			}
			const pending = takePendingDesignRequest(cwd ?? undefined);
			if (!pending) return;
			void refreshFiles().then((found) => {
				if (disposed || !found || pending.current?.() === false) return;
				if (!found.includes(pending.path)) {
					if (sessionRef.current) notify({message:t("gallery.open.failed"),variant:"error"});
					else setMissingPath(pending.path);
					return;
				}
				void switchDocument(pending.path, () => !disposed && pending.current?.() !== false);
			});
		});
		return () => {
			disposed = true;
			unsubscribe();
		};
	}, [cwd, refreshFiles, scanAndSelect, switchDocument, t]);

	// Open the selected design: session + engine server; teardown on switch.
	useEffect(() => {
		if (!selectedPath || !cwd) {
			setSession(null);
			setNotesStore(null);
			setPhase({ kind: "idle" });
			return;
		}
		localStorage.setItem(storageKey(cwd), selectedPath);
		const recoveryKey = `${cwd}\0${selectedPath}`;
		if (recoveryKeyRef.current !== recoveryKey) {
			recoveryKeyRef.current = recoveryKey;
			recoveryHistoryRef.current = [];
		}
		const ctx = getPluginCtx();
		const nextSession = new DesignSession(ctx, selectedPath);
		const nextNotes = new NotesStore(ctx.fs, nextSession.dirPath);
		let cancelled = false;
		let restartTimer: number | null = null;
		let recoverCurrent: ((reason: unknown) => void) | null = null;
		setPhase({ kind: "preparing", progress: { phase: "checking" } });
		setSession(nextSession);
		setNotesStore(nextNotes);
		void nextNotes.load();
		void (async () => {
			await nextSession.open();
			const server = await startDesignServer(ctx, nextSession.dirPath, (progress) => {
				if (!cancelled) setPhase({ kind: "preparing", progress });
			});
			if (cancelled) return;
			let recoveryStarted = false;
			recoverCurrent = (reason: unknown): void => {
				if (cancelled || recoveryStarted) return;
				recoveryStarted = true;
				const decision = planEngineRestart(recoveryHistoryRef.current);
				recoveryHistoryRef.current = decision.history;
				// 先撤掉所有旧端口消费者，再等待退避：工具调用和位图队列都不该在这段
				// 时间继续碰已经确认失效的 localhost 服务。
				setCanvasController(null);
				captureRef.current = null;
				clearFrameActivity();
				if (decision.kind === "restart") {
					setPhase({ kind: "restarting", attempt: decision.attempt, maxAttempts: decision.maxAttempts });
					restartTimer = window.setTimeout(() => {
						restartTimer = null;
						if (!cancelled) setReloadNonce((value) => value + 1);
					}, decision.delayMs);
					return;
				}
				const detail = reason instanceof Error ? reason.message : String(reason);
				const message = t("engine.error.exited", { reason: detail });
				setPhase({ kind: "error", message });
				notify({ message: t("engine.status.error"), error: new Error(message) });
			};
			requestEngineRecoveryRef.current = recoverCurrent;
			void server.whenExited.then((exit) => {
				const reason =
					exit.exitCode === null
						? `signal ${exit.signal ?? "unknown"}`
						: `exit code ${exit.exitCode}`;
				recoverCurrent?.(new Error(reason));
			});
			setCanvasController({
				cwd,
				session: nextSession,
				notes: nextNotes,
				port: server.port,
				captureFrame: (frameId) => {
					const capture = captureRef.current;
					// 画布还没挂上（引擎刚就绪那一瞬），直接说清楚，别让工具卡到超时。
					if (!capture) return Promise.reject(new Error("design canvas is not rendered yet"));
					return capture(frameId);
				},
				resolveNoteElements: (frameId, queries) => {
					const resolve = resolveNoteElementsRef.current;
					if (!resolve) return Promise.reject(new Error("design canvas is not rendered yet"));
					return resolve(frameId, queries);
				},
				openDesign: (vetdPath) => setPendingDesignPath(vetdPath),
			});
			setPhase({ kind: "ready", port: server.port });
		})().catch((error: unknown) => {
			if (cancelled) return;
			setPhase({ kind: "error", message: error instanceof Error ? error.message : String(error) });
			notify({ message: t("engine.status.error"), error });
		});
		return () => {
			cancelled = true;
			if (restartTimer !== null) window.clearTimeout(restartTimer);
			if (requestEngineRecoveryRef.current === recoverCurrent) {
				requestEngineRecoveryRef.current = () => undefined;
			}
			nextSession.dispose();
			nextNotes.dispose();
			setCanvasController(null);
			clearFrameActivity();
			void stopDesignServer(nextSession.dirPath).catch((error: unknown) => {
				console.warn("[vetd] 设计引擎清理失败，交由宿主生命周期兜底", error);
			});
		};
	}, [selectedPath, cwd, t, reloadNonce]);


	const createDesign = async (): Promise<void> => {
		if (!cwd || busy) return;
		const request=switchVersion.current;
		setBusy(true);
		try {
			const ctx = getPluginCtx();
			const result = await scaffoldDesign(ctx.fs, cwd, "design");
			notify({ message: t("create.done", { path: result.vetdPath }), variant: "success", durationMs: 4000 });
			if (request!==switchVersion.current || !await refreshFiles() || sessionRef.current!==session || request!==switchVersion.current) return;
			await switchDocument(result.vetdPath);
		} catch (error) {
			notify({ message: t("create.failed"), error });
		} finally {setBusy(false);}
	};
	const importFile = async (confirmed=false) => {
		if(!cwd || !session || busy)return;
		const request=switchVersion.current;
		const current=()=>sessionRef.current===session && request===switchVersion.current;
		setBusy(true);
		try {
			const ctx=getPluginCtx();
			if(!confirmed){
				const [file]=await ctx.official.dialog.openFiles({title:t('gallery.import.title'),filters:[{name:t('gallery.import.filter'),extensions:[...SHARE_PREVIEW_EXTENSIONS]}]});
				if(file && current())setPendingImport({...file,owner:session});
				return;
			}
			setPendingImport(null);
			if(!pendingImport || pendingImport.owner!==session)return;
			const {parsePackagedVetd,importPackagedVetd}=await import('../export/import-design');
			if(!current())return;
			const bytes=Uint8Array.from(atob(pendingImport.data),c=>c.charCodeAt(0));
			const path=await importPackagedVetd(ctx,parsePackagedVetd(bytes),workspaceDesignsDir(cwd),pendingImport.name);
			if(!current() || !await refreshFiles() || !current())return;
			await switchDocument(path);
		} catch(error){notify({message:t('gallery.import.failed'),error});}
		finally{setBusy(false);}
	};

	const runExport = async (): Promise<void> => {
		if (!session || exporting) return;
		setExporting(true);
		try {
			await session.waitForEdits();
			if (sessionRef.current!==session || session.saveState==='failed') return notify({message:t('canvas.export.failed'),variant:'error'});
			const path = await exportDesign(getPluginCtx(), session);
			// 用户在另存为对话框里取消：什么都没写盘，也不需要提示。
			if (path === null) return;
			notify({ message: t("canvas.export.done", { path }), variant: "success", durationMs: 6000 });
		} catch (error) {
			notify({ message: t("canvas.export.failed"), error });
		} finally {
			setExporting(false);
		}
	};

	const progressText = useMemo(() => {
		if (phase.kind === "restarting") {
			return t("engine.status.restarting", { attempt: phase.attempt, max: phase.maxAttempts });
		}
		if (phase.kind !== "preparing") return "";
		switch (phase.progress.phase) {
			case "checking":
				return t("engine.status.checking");
			case "materializing":
				return t("engine.status.materializing");
			case "installing":
				return t("engine.status.installing");
			case "installing-design":
				return t("engine.status.installingDesign");
			case "starting":
				return t("engine.status.starting");
		}
	}, [phase, t]);

	if (missingPath) {
		return <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm">
			<span>{t("gallery.open.failed")} · {missingPath.split('/').pop()}</span>
			<button type="button" className="rounded-lg bg-primary px-3 py-1.5 text-xs text-primary-foreground" onClick={() => setPendingDesignPath(missingPath, cwd ?? undefined)}>{t("canvas.empty.rescan")}</button>
		</div>;
	}
	if (files.length === 0) {
		return (
			<div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
				<span className="text-sm font-medium text-foreground">
					{t("canvas.empty.title")}
				</span>
				<p className="max-w-64 text-xs text-muted-foreground">{t("canvas.empty.desc")}</p>
				{/* 空态里没有工具栏，重扫入口只能放这儿：目录里明明有设计却扫不到时
				    （v1 旧格式刚被放进来、或上一次扫描时目录还没就绪），这是用户
				    唯一能自救的按钮，否则只剩「新建」这一条会让人以为设计丢了。 */}
				<button
					type="button"
					onClick={() => void scanAndSelect()}
					className="rounded-lg px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent"
				>
					{t("canvas.empty.rescan")}
				</button>
				<button
					type="button"
					onClick={() => void createDesign()}
					className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
				>
					{t("canvas.empty.create")}
				</button>
			</div>
		);
	}

	/** 设计 / 交互开关：两个模式下都在右上角，交互视图里没有设计稿切换，所以单独成块。 */
	const modeToggle = studio ? (
		<button type="button" disabled={!hasFrames&&!interacting} aria-label={t(interacting?'studio.exitPreview':'studio.preview')}
			title={t(interacting?'studio.exitPreview':'studio.preview')}
			onClick={()=>interacting?setInteracting(false):enterInteraction()}
			className="inline-flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-md px-1.5 text-xs font-medium hover:bg-accent disabled:opacity-40">
			{interacting?<><Square size={13} fill="currentColor"/>{t('studio.exitPreview')}</>:<Play size={16}/>}
		</button>
	) : (
		phase.kind === "ready" && session ? (
			<div
				className="flex h-8 shrink-0 items-center rounded-full border border-border bg-popover p-0.5"
				role="radiogroup"
				aria-label={t("interaction.toggle.label")}
			>
				{(["design", "interaction"] as const).map((entry) => {
					const selected = (entry === "interaction") === interacting;
					return (
						// biome-ignore lint/a11y/useSemanticElements: segmented control, not a form field
						<button
							key={entry}
							type="button"
							role="radio"
							aria-checked={selected}
							disabled={entry === "interaction" && !hasFrames}
							onClick={() => (entry === "interaction" ? enterInteraction() : setInteracting(false))}
							className={`h-7 rounded-full px-3 text-xs font-medium transition-colors disabled:opacity-40 ${
								selected
									? "bg-primary text-primary-foreground"
									: "text-muted-foreground hover:text-foreground"
							}`}
						>
							{t(`interaction.toggle.${entry}`)}
						</button>
					);
				})}
			</div>
		) : null
	);

	/**
	 * 画布左上角的标题区：设计切换（就是这张画布的标题，所以不套卡片底）。
	 * 定位交给画布（它要给查看模式的横幅让位），这里只管内容。
	 */
	const titleSlot = studio ? (
		<StudioSelect value={selectedPath??''} label={t('canvas.picker.label')} className="max-w-full bg-transparent font-medium hover:bg-accent"
			disabled={switching||busy} options={files.map(path=>({value:path,label:path.split('/').pop()?.replace(/\.vetd$/i,'')??path}))}
			onChange={path=>{if(path!==selectedPath)void switchDocument(path);}} />
	) : (
		<>
			<select
				value={selectedPath ?? ""}
				disabled={switching}
				onChange={(event) => void switchDocument(event.target.value)}
				title={t("canvas.picker.label")}
				aria-label={t("canvas.picker.label")}
				className="h-7 min-w-0 max-w-52 truncate rounded-md border-none bg-transparent px-1 text-sm font-medium text-foreground outline-none transition-colors hover:bg-accent focus:outline-none"
			>
				{files.map((file) => (
					<option key={file} value={file}>
						{file.split("/").pop()}
					</option>
				))}
			</select>
			{SHOW_EXPORT_SHARE ? (
				<button
					type="button"
					disabled={exporting || phase.kind !== "ready"}
					onClick={() => void runExport()}
					className="flex h-7 shrink-0 items-center rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
				>
					{exporting ? t("canvas.export.running") : t("canvas.export")}
				</button>
			) : null}
		</>
	);

	return (
		<div className="relative flex h-full flex-col">
			{studio && pendingImport && pendingImport.owner===session && <ConfirmDialog title={`${t('gallery.action.import')} ${pendingImport.name}`}
				description={t('studio.importWarning')} confirmLabel={t('gallery.action.import')} cancelLabel={t('gallery.action.cancel')}
				onConfirm={()=>void importFile(true)} onCancel={()=>setPendingImport(null)}/>}
			<div className="relative min-h-0 flex-1">
				{/* 画布还没起来时也要能切设计：ready 之后这块由画布自己摆（它要给查看
				    模式的横幅让位），这里只补上引擎准备/失败期间的那段空窗。 */}
				{phase.kind !== "ready" ? (
					<div className="absolute left-3 top-3 z-40 flex items-center gap-1">{titleSlot}</div>
				) : null}
				{phase.kind === "preparing" || phase.kind === "restarting" ? (
					<div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
						<span className="size-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
						<p className="max-w-72 whitespace-pre-wrap text-xs text-muted-foreground">{progressText}</p>
						{phase.kind === "preparing" &&
						(phase.progress.phase === "installing" || phase.progress.phase === "installing-design") &&
						phase.progress.outputTail ? (
							<pre className="max-h-24 max-w-full overflow-hidden text-ellipsis rounded-md bg-accent p-2 text-left text-[10px] text-muted-foreground">
								{phase.progress.outputTail}
							</pre>
						) : null}
					</div>
				) : null}
				{phase.kind === "error" ? (
					<div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
						<span className="text-sm font-medium text-red-500">{t("engine.status.error")}</span>
						<pre className="max-h-40 max-w-full overflow-auto whitespace-pre-wrap rounded-md bg-accent p-2 text-left text-[10px] text-muted-foreground">
							{phase.message}
						</pre>
						<button
							type="button"
							onClick={() => {
								recoveryHistoryRef.current = [];
								setReloadNonce((value) => value + 1);
							}}
							className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
						>
							{t("engine.status.retry")}
						</button>
					</div>
				) : null}
				{phase.kind === "ready" && session && notesStore ? (
					<>
						{/* 交互模式下画布整块隐藏（工具栏、标题、顶部渐隐、版本历史 / 导出都属于它），
						    但保持挂载：缩放、平移、选中、撤销栈切回来原样不动。 */}
						<div className="absolute inset-0" style={{ visibility: interacting ? "hidden" : "visible" }}>
							<DesignCanvas
								session={session}
								notes={notesStore}
								cwd={cwd}
								port={phase.port}
								bridge={bridgeRef.current}
								onEngineUnavailable={onEngineUnavailable}
								captureRef={captureRef}
								suspended={interacting || switching}
								resolveNoteElementsRef={resolveNoteElementsRef}
								notesVisible={notesVisibility.visible}
								showNotes={notesVisibility.show}
								onToggleNotes={notesVisibility.toggle}
								titleSlot={titleSlot}
								modeToggle={modeToggle}
								fileActions={studio?{create:createDesign,importFile:()=>void importFile(),exportFile:runExport,busy:busy||switching||exporting,
									reveal:()=>void getPluginCtx().official.shell.showItemInFolder(session.vetdPath).catch(error=>notify({message:t('gallery.reveal.failed'),error}))}:undefined}
								onPreviewViewport={(frameId, size) => {
									setCheckedPreview((previous) => ({ generation: (previous?.generation ?? 0) + 1, frameId, size }));
									enterInteraction();
								}}
							/>
						</div>
						{interactionMounted ? (
							<InteractionView key={checkedPreview?.generation ?? 0} port={phase.port} session={session} active={interacting} trailingSlot={studio ? null : modeToggle} initialCheck={checkedPreview ?? undefined} />
						) : null}
					</>
				) : null}
			</div>
		</div>
	);
}
