import { usePluginShortcutScope, useTranslation } from "@vetta-org/plugin-sdk";
import { Layers } from "lucide-react";
import { createPortal } from "react-dom";
import { type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { StudioInspectorActionContext, useStudioShell } from "../../../studio/StudioShell";
import { StudioLeftRail } from "../../../studio/StudioLeftRail";
import { StudioInspector, defaultOptions } from "../../../studio/StudioInspector";
import { StudioTopBar, type StudioCapabilities, type StudioFileActions, type StudioTool, type StudioZoom } from "../../../studio/StudioTopBar";
import { useStudioCreation } from "../../../studio/useStudioCreation";
import { StudioLayerTreeProvider } from "../../../studio/StudioLayerTreeProvider";
import { ThemeTokensProvider } from "../../../studio/ThemeTokensContext";
import { DocumentFindBar } from "../../../studio/DocumentFindBar";
import type { FindOrigin } from "../../../studio/document-tools";
import { restoreView } from "../../../studio/document-tools";
import { QuickExportSection } from "../../../studio/QuickExportSection";
import { studioEscape, studioShortcut } from "../../../studio/layout";
import { studioCheckpoints } from "../../../studio/checkpoint";
import { solveStudioMove } from "../../../studio/smart-guides";
import { commitHistory } from "../history/history-client";
import { notifyHistoryChanged } from "../history/history-events";
import type { StudioLayerHost } from "./LayerEditor";
import {
	type CSSProperties,
	lazy,
	Suspense,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { FRAME_ASSET_ACCEPT } from "../assets/frame-assets";
import { homeFrameId } from "@design-engine/src/routes";
import { useNotesAutoDispatch, useNotesHandoff } from "../notes/handoff";
import type { NotesStore } from "../notes/notes-store";
import { noteWorldPosition, pendingNotes } from "../notes/types";
import { type FullFrameImage, type MaterialFormat, measureFullFrameHeight } from "../materials/capture-full-frame";
import { captureMaterial } from "../materials/capture-material";
import { copyFrameImage as copyCapturedImage } from "../materials/copy-frame-image";
import { loadImage } from "../mockup/load-image";
import { exportMaterials, type MaterialFrame } from "../materials/export-materials";
import { getPluginCtx, notify } from "../plugin-context";
import { MAX_REQUIRED, parseRequiredElement, type CheckViewport } from "../responsive-check/model";
import { ResponsiveCheckDialog } from "../responsive-check/ResponsiveCheckDialog";
import { useRequiredElements } from "../responsive-check/use-required-elements";
import { type DesignSession, FRAME_GAP } from "../vetd/design-session";
import { entryKind, type UndoKind } from "../vetd/undo-history";
import { isGeneratedPath } from "../vetd/bundle-paths";
import type { VetdFrameEntry, VetdManifest } from "../vetd/manifest-types";
import {
	arrangeAllFrames,
	type ArrangeItem,
	type GapBand,
	gapBands,
	type GridSpec,
	inferGrid,
	layoutGrid,
	OVERVIEW_PADDING,
	type Placement,
	prepareFrameMove,
} from "./arrange";
import { ArrangeToolbar } from "./ArrangeToolbar";
import {
	BridgeHub,
	type BridgeHubEvents,
	type ElementQuery,
	type FrameWheel,
	type SelectedElementPayload,
} from "./bridge-client";
import { useDesignGitSync } from "../../../host/git-sync";
import { designEngineId } from "../../../host/engine";
import { DesignGitSyncDialog } from "../../../mounts/DesignGitSyncDialog";
import { MoonvyImportDialog } from "../../../mounts/MoonvyImportDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { CanvasDotGlow } from "./CanvasDotGlow";
import { ControlBar, type CanvasTool } from "./ControlBar";
import {
	clearFrameErrors,
	type FrameActivity,
	getFrameError,
	notifyFrameSettled,
	onFrameActivity,
	onFrameErrors,
	requestMockupExport,
	setFrameError,
} from "./design-runtime";
import { DesignSystemDialog } from "./DesignSystemDialog";
import { BOTTOM_PANEL_LIFT, BottomPanel } from "./BottomPanel";
import { CanvasCornerActions, type CanvasCornerActionsProps } from "./CanvasCornerActions";
import type { MaterialAction, MaterialProgress } from "./ExportMenu";
import { byCanvasOrder } from "./frame-order";
import { useFrameInput } from "./frame-input";
import { type FrameMenuAnchor, FrameContextMenu } from "./FrameContextMenu";
import { FrameMoveDialog } from "./FrameMoveDialog";
import { FrameSortSurface, FrameSortTools } from "./FrameSort";
import { useFrameRasters } from "./frame-raster";
import { captureDeliveryShot } from "./delivery-capture";
import { liveFrameIdOf, type PressHold, pressHoldOrphaned } from "./live-frame";
import { adoptScan, frameStamps, scanSourceMtimes } from "./raster/stamps";
import { useBridgeEvents } from "./use-bridge-events";
import { displayFrames, isExpandable, useFrameExtents } from "./frame-extent";
import { offscreenRasterSupported, setOffscreenStorageSeed } from "./offscreen-raster";
import { type FrameDragEdge, type FrameDragResult, FrameView } from "./FrameView";
import { GapHandles } from "./GapHandles";
import { useImplementHandoff } from "./implement-handoff";
import { HistoryDrawer } from "../history/HistoryDrawer";
import type { HistoryCommit } from "../history/history-client";
import { PeekBanner } from "../history/PeekBanner";
import { enterPeek, exitPeek, type PeekState, readPeekState } from "../history/peek";
import { restoreDesign } from "../history/restore";
import { NOTES_PANEL_INSET, NotesDrawer } from "./NotesDrawer";
import { type NoteDraft, NotesLayer } from "./NotesLayer";
import { resolveAskMode, selectionAfterHmr } from "./selection-ask";
import { type FrameMenuItem, frameMenuIcons } from "./FrameMenu";
import { densityOf, useWidthLevel } from "./responsive";
import { FrameSizePanel, sizeIcon } from "./FrameSizeUi";
import { formatSize, placeNewFrame } from "../vetd/size-presets";
import { NoteIntentIcon } from "./NoteSurface";
import {
	boundsOf,
	describeSnap,
	NO_SNAP,
	type SnapDecoration,
	type SnapEdge,
	type SnapRect,
	type SnapSolution,
	solveSnap,
} from "./snap";
import {
	fitViewport,
	inverseScale,
	recoverViewportForFrames,
	resetZoomViewport,
	zoomAround,
	useViewport,
	type Viewport,
	viewportShowsAnyFrame,
} from "./use-viewport";
import { SelectionAskBadge } from "./SelectionAskBadge";
import { SnapGuides } from "./SnapGuides";
import { useFrameAssets } from "./use-frame-assets";
import { useLayerFocus } from "./layer-focus";
import { LayerLocks } from "./layer-locks";

// Do not load a TSX parser just to pan a design or ask about an element.
const LayerEditor = lazy(() => import("./LayerEditor").then(({ LayerEditor }) => ({ default: LayerEditor })));

export type CanvasSelection =
	| { kind: "frames"; ids: string[] }
	| { kind: "dom"; frameId: string; payload: SelectedElementPayload }
	| null;

/** agent 侧截图入口，见 {@link DesignCanvasProps.captureRef}。 */
export type FrameCapture = (frameId: string) => Promise<string>;

interface DesignCanvasProps {
	session: DesignSession;
	/** 当前设计的备注（与 session 同生命周期，CanvasTab 创建）。 */
	notes: NotesStore;
	/** 活动面板的 cwd，备注面板的「让 Vetta 处理」会话闸口用。 */
	cwd: string | null;
	port: number;
	bridge: BridgeHub;
	/** 离屏窗口发现 localhost 预览服务失联时，请外层结束旧会话并重启引擎。 */
	onEngineUnavailable(error: unknown): void;
	/**
	 * 出口：把「先拉回活体再截」的截图函数交给 CanvasTab，vetd_screenshot 用它。
	 * runLive 来自 useFrameRasters，只存在于本组件里；外层若直接调 bridge.capture，
	 * 位图态（display:none）的 frame 截不出任何东西，只会卡到超时。
	 */
	captureRef: RefObject<FrameCapture | null>;
	/**
	 * 交互模式开着。画布还挂着但被盖住了：整体降为位图，没必要继续养 N 份活体
	 * React 应用与 HMR 连接，也不响应选择、撤销这些画布编辑。
	 */
	suspended: boolean;
	/**
	 * 出口：vetd_notes 的锚点保鲜。拉活体后按 domPath/坐标逐条查元素，
	 * 与 captureRef 同型（runLive 只存在于本组件）。
	 */
	resolveNoteElementsRef: RefObject<
		((frameId: string, queries: ElementQuery[]) => Promise<(SelectedElementPayload | null)[]>) | null
	>;
	/** 右上角开关的当前值：备注气泡在不在画布上。 */
	notesVisible: boolean;
	/** 自动显示备注（只开不关）：切到备注工具、落下一条备注、从列表定位到某条。 */
	showNotes(): void;
	/** 右上角按钮组最左端的备注显隐开关。 */
	onToggleNotes(): void;
	/**
	 * 左上角标题区（设计切换 + 色卡）。内容归 CanvasTab（设计列表、色卡开合都是
	 * 它的状态），定位与「给查看模式横幅让位」归画布——右上角按钮组同理。
	 */
	titleSlot: ReactNode;
	fileActions?: StudioFileActions;
	/** 右上角最右端的「设计 / 交互」开关（挂在角落按钮组的末尾）。 */
	modeToggle?: ReactNode;
	onPreviewViewport?(frameId: string, size: CheckViewport): void;
}

interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface StudioFramePoint {
	frameId: string;
	x: number;
	y: number;
}

/** Below this the marquee counts as a click, not a drag. */
const MARQUEE_MIN = 4;
/** 右键「复制为图片」的截图倍率：粘到聊天/文档里要经得起看，1 倍太糊。 */
const COPY_PIXEL_RATIO = 2;
/**
 * 视口裁剪的预留量，单位是「屏」：可见区域外这么多才停止渲染 frame。
 *
 * 留一整屏是为了平移能先滑一段再需要重算列表；SLACK 是重算的触发线——可见区域
 * 逼近已裁剪范围边缘、余量不足半屏时才重新算一次，平移途中不必每帧都过一遍。
 */
const CULL_MARGIN_SCREENS = 1;
const CULL_SLACK_SCREENS = 0.5;
/** frame 的最小尺寸（世界单位），改尺寸拖过头时钳在这儿。 */
const MIN_WIDTH = 100;
const MIN_HEIGHT = 80;
/**
 * 吸附容差，单位是**屏幕**像素：换算成世界单位要除以 zoom，这样缩到 10% 还是放到
 * 400%，手感都是「鼠标移到差不多这么近就吸上」。
 */
const SNAP_THRESHOLD_PX = 8;

/** 四周同时外扩（负值即内缩）。 */
function inflate(rect: Rect, dx: number, dy: number): Rect {
	return { x: rect.x - dx, y: rect.y - dy, width: rect.width + dx * 2, height: rect.height + dy * 2 };
}

function contains(outer: Rect, inner: Rect): boolean {
	return (
		inner.x >= outer.x &&
		inner.y >= outer.y &&
		inner.x + inner.width <= outer.x + outer.width &&
		inner.y + inner.height <= outer.y + outer.height
	);
}

/** Frames the current selection covers — a DOM selection counts as its frame. */
function selectedFrameIds(selection: CanvasSelection): string[] {
	if (!selection) return [];
	return selection.kind === "frames" ? selection.ids : [selection.frameId];
}

function intersects(a: Rect, b: Rect): boolean {
	return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/**
 * 把手柄的指针位移作用到原始矩形上（含最小尺寸钳制），结果取整。
 *
 * 注意 `edge.includes("e")`：`"ne"` 也含 "e"，右上角本来就要同时动右边和上边，
 * 靠的正是这个；南北向则由下面两个显式判断分管。
 */
function applyResize(origin: SnapRect, edge: Exclude<FrameDragEdge, "move">, dx: number, dy: number): SnapRect {
	let { x, y, width, height } = origin;
	if (edge.includes("e")) width = origin.width + dx;
	if (edge.includes("s")) height = origin.height + dy;
	if (edge.includes("w")) {
		width = origin.width - dx;
		x = origin.x + dx;
	}
	if (edge === "nw" || edge === "ne") {
		height = origin.height - dy;
		y = origin.y + dy;
	}
	if (width < MIN_WIDTH) {
		if (edge.includes("w")) x -= MIN_WIDTH - width;
		width = MIN_WIDTH;
	}
	if (height < MIN_HEIGHT) {
		if (edge === "nw" || edge === "ne") y -= MIN_HEIGHT - height;
		height = MIN_HEIGHT;
	}
	return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/** 改尺寸时哪几条线参与吸附：只有被拖的那条边，对侧固定不动。 */
function resizeSnapEdges(edge: Exclude<FrameDragEdge, "move">): { x: readonly SnapEdge[]; y: readonly SnapEdge[] } {
	const x: SnapEdge[] = edge.includes("w") ? ["start"] : edge.includes("e") ? ["end"] : [];
	const y: SnapEdge[] = edge === "nw" || edge === "ne" ? ["start"] : edge.includes("s") ? ["end"] : [];
	return { x, y };
}

/**
 * 把吸附修正量落到改尺寸的结果上：动的是被拖的那条边，所以西/北向要同时改起点和
 * 尺寸。修正后跌破最小尺寸的轴整条放弃（连同它的引导线），宁可不吸也不缩过头。
 */
function applyResizeSnap(
	rect: SnapRect,
	edge: Exclude<FrameDragEdge, "move">,
	snap: SnapSolution,
): { rect: SnapRect; snap: SnapSolution } {
	const next = { ...rect };
	const applied: SnapSolution = { ...snap };
	if (snap.x) {
		if (edge.includes("w")) {
			next.x += snap.x.offset;
			next.width -= snap.x.offset;
		} else {
			next.width += snap.x.offset;
		}
		if (next.width < MIN_WIDTH) {
			next.x = rect.x;
			next.width = rect.width;
			applied.x = null;
		}
	}
	if (snap.y) {
		if (edge === "nw" || edge === "ne") {
			next.y += snap.y.offset;
			next.height -= snap.y.offset;
		} else {
			next.height += snap.y.offset;
		}
		if (next.height < MIN_HEIGHT) {
			next.y = rect.y;
			next.height = rect.height;
			applied.y = null;
		}
	}
	return { rect: next, snap: applied };
}

/** 查看模式横幅的高度，右上角的历史按钮与面板据此让位。 */
const PEEK_BANNER_HEIGHT = 40;
const DEFAULT_DENSITY = densityOf(1280);

function readUndoState(session: DesignSession): {
	canUndo: boolean;
	canRedo: boolean;
	undoKind: UndoKind | null;
	redoKind: UndoKind | null;
} {
	const { undoHistory } = session;
	const undoTop = undoHistory.undoTop;
	const redoTop = undoHistory.redoTop;
	return {
		canUndo: undoHistory.canUndo,
		canRedo: undoHistory.canRedo,
		undoKind: undoTop ? entryKind(undoTop) : null,
		redoKind: redoTop ? entryKind(redoTop) : null,
	};
}

export function DesignCanvas({
	session,
	notes,
	cwd,
	port,
	bridge,
	onEngineUnavailable,
	captureRef,
	suspended,
	resolveNoteElementsRef,
	notesVisible,
	showNotes,
	onToggleNotes,
	titleSlot,
	fileActions,
	modeToggle,
	onPreviewViewport,
}: DesignCanvasProps) {
	const { t } = useTranslation();
	const studio = useStudioShell();
	const inStudio = !!studio;
	const saveState = useSyncExternalStore((fn) => inStudio && session.onSaveState ? session.onSaveState(fn) : () => {}, () => session.saveState);
	const [leftSlot, setLeftSlot] = useState<HTMLDivElement | null>(null);
	const [rightSlot, setRightSlot] = useState<HTMLDivElement | null>(null);
	const [layerActions, setLayerActions] = useState<StudioCapabilities>();
	const [variablesRequest, setVariablesRequest] = useState(0);
	const [treeRevision, setTreeRevision] = useState(0);
	const [inspectAction, setInspectAction] = useState({cropRequest:0, layoutRequest:0});
	const [options, setOptions] = useState(defaultOptions);
	const [layerTarget, setLayerTarget] = useState<Parameters<StudioLayerHost["onSelection"]>[0]>(null);
	const [layerBusy, setLayerBusy] = useState(false);
	const [pick, setPick] = useState<{ frameId: string; point: NonNullable<StudioLayerHost["pick"]> }>();
	const pickNonce = useRef(0);
	// Capture the local point before FrameView selects the board. It owns pointer
	// capture and the drag threshold, even if LayerSurface mounts before release.
	const studioPress = useRef<{
		at: StudioFramePoint;
		repeated: boolean;
		released: boolean;
	} | null>(null);
	const [findOpen, setFindOpen] = useState(false);
	const [findOrigin, setFindOrigin] = useState<FindOrigin | null>(null);
	const [restore, setRestore] = useState<NonNullable<StudioLayerHost['restore']> & {frameId:string; owner?:DesignSession}>();
	/**
	 * manifest 原样（frame 是标准设计尺寸）。画布上的几何一律用下面派生的 `manifest`
	 * ——展开的 frame 在那里换成了完整内容高度（见 frame-extent）；只有写回尺寸、
	 * 判断展开状态时才看这一份。
	 */
	const [storedManifest, setManifest] = useState<VetdManifest>(session.manifest);
	const [inspectorDraft, setInspectorDraft] = useState<VetdFrameEntry | null>(null);
	// 下面那些交给 FrameView 的回调必须引用稳定（memo 的前提），所以它们读 ref 而不是
	// 闭包捕获随渲染变化的 state。赋值在派生出显示用的 manifest 之后。
	const manifestRef = useRef(storedManifest);
	const [tool, setTool] = useState<CanvasTool>("select");
	const toolRef = useRef(tool);
	toolRef.current = tool;
	const [spaceHeld, setSpaceHeld] = useState(false);
	/** 备注放置草稿（点了画布、输入框开着）与点开的备注 thread。 */
	const [noteDraft, setNoteDraft] = useState<NoteDraft | null>(null);
	const noteDraftRef = useRef(noteDraft);
	noteDraftRef.current = noteDraft;
	const [openNoteId, setOpenNoteId] = useState<string | null>(null);
	const openNoteIdRef = useRef(openNoteId);
	openNoteIdRef.current = openNoteId;
	const [selection, setSelection] = useState<CanvasSelection>(null);
	const [check, setCheck] = useState<{ owner: DesignSession; frameId: string; open: boolean } | null>(null);
	const checkFrame = check?.owner === session ? storedManifest.frames.find(({ id }) => id === check.frameId) : undefined;
	const required = useRequiredElements(session.dirPath, checkFrame?.id ?? null);
	const selectionRef = useRef(selection);
	selectionRef.current = selection;
	/** 追问 popover 开着。开着期间选中被钉住（见 onHmrUpdated），不能被热更新清掉。 */
	const [askOpen, setAskOpen] = useState(false);
	const askOpenRef = useRef(askOpen);
	askOpenRef.current = askOpen;
	const [activity, setActivity] = useState<ReadonlyMap<string, FrameActivity>>(new Map());
	/** 错误态存在 design-runtime（agent 工具也要读），这里只订阅它来渲染。 */
	const [frameErrors, setFrameErrors] = useState<ReadonlyMap<string, string>>(new Map());
	const [marquee, setMarquee] = useState<Rect | null>(null);
	const marqueeLatest = useRef<Rect | null>(null);
	/** 设计体系选择 Dialog（与会话里那张选择卡同一个宫格）。 */
	const [designDialogOpen, setDesignDialogOpen] = useState(false);
	/** 版本历史抽屉。与备注抽屉分居两侧，可以同时开着。 */
	const [historyOpen, setHistoryOpen] = useState(false);
	/** 下载素材的进度；非 null 时按钮上显示「2/5」且不再接受新的导出。 */
	const [materialProgress, setMaterialProgress] = useState<MaterialProgress | null>(null);
	/** 正在查看的旧版本。非 null 时画布上装的是那一版的内容，不是最新的。 */
	const [peek, setPeek] = useState<PeekState | null>(null);
	const [peekBusy, setPeekBusy] = useState(false);
	const moonvyEngine = inStudio ? designEngineId(session.dirPath) : undefined;
	const canMoonvyUpdate =
		(!inStudio || !!moonvyEngine) &&
		Boolean(typeof window !== "undefined" && window.electronAPI?.design?.moonvy);
	const [isMoonvyBundle, setIsMoonvyBundle] = useState(false);
	const [moonvyUpdateOpen, setMoonvyUpdateOpen] = useState(false);
	const [layerRevision, setLayerRevision] = useState(0);
	const gitSync = useDesignGitSync(session);
	const { filesChanged } = gitSync;
	const canEditLayers = !peek && !peekBusy && !suspended && !moonvyUpdateOpen && !historyOpen && !gitSync.blockEdits;
	const editingLayers = canEditLayers && !studio && tool === "layers";
	// The global hand clears frame selection. Keep the layer editor mounted while panning.
	const [layerHand, setLayerHand] = useState(false);
	const [references, setReferences] = useState(false);
	const [layerDock, setLayerDock] = useState<HTMLDivElement | null>(null);
	useEffect(() => { setReferences(false); setLayerHand(false); }, [session, editingLayers]);
	useEffect(() => {
		setMoonvyUpdateOpen(false);
		if (!canMoonvyUpdate) {
			setIsMoonvyBundle(false);
			return;
		}
		let cancelled = false;
		void import("../../../host/moonvy-import")
			.then(({ isMoonvyDesignBundle }) => isMoonvyDesignBundle(session.vetdPath, inStudio))
			.then((matched) => {
				if (!cancelled) setIsMoonvyBundle(matched);
			})
			.catch(() => {
				if (!cancelled) setIsMoonvyBundle(false);
			});
		return () => {
			cancelled = true;
		};
	}, [canMoonvyUpdate, session.vetdPath, inStudio]);

	/**
	 * 查看/退出/恢复共用的收尾：置忙、出错报到界面上。
	 *
	 * 这层 catch 不是可选的。这些动作全在异步链里，漏掉它时一次失败的表现是「点了
	 * 没有任何反应」——按钮看起来坏了，而控制台之外没有任何线索。
	 */
	/**
	 * 查看/恢复是把整份内容换掉，不能指望「按 mtime 比对 + HMR」那条增量路径：
	 * 已经挂着的 iframe src 不变、浏览器不会重新加载，位图化的那些也未必被判成变了。
	 * 实测表现就是画布纹丝不动，一直显示旧的那一版。所以走硬重载。
	 */
	const runPeekAction = async (action: () => Promise<void>): Promise<void> => {
		setPeekBusy(true);
		try {
			await session.waitForEdits();
			await action();
		} catch (error) {
			console.error("[vetta-ui-design] 查看历史版本失败", error);
			notify({ variant: "error", message: t("history.peek.failed"), error });
		} finally {
			setPeekBusy(false);
		}
	};
	const [menuAnchor, setMenuAnchor] = useState<FrameMenuAnchor | null>(null);
	const [moveDialog, setMoveDialog] = useState(false);
	const sorting = tool === "sort" || tool === "insert";
	/** 正在就地重命名的 frame id（标题栏变输入框）。 */
	const [renamingId, setRenamingId] = useState<string | null>(null);
	/** 待确认删除的 frame id，非 null 时显示二次确认。 */
	const [deletingId, setDeletingId] = useState<string | null>(null);
	const [pressHold, setPressHold] = useState<PressHold | null>(null);
	const [moveDelta, setMoveDelta] = useState<{ dx: number; dy: number } | null>(null);
	const moveDeltaRef = useRef(moveDelta);
	/** 改尺寸拖拽期间的实时矩形。提交前不落 manifest，只下发给那一个 FrameView。 */
	const [resizeRect, setResizeRect] = useState<{ frameId: string; rect: SnapRect } | null>(null);
	const resizeRectRef = useRef(resizeRect);
	/** 当前要画的吸附引导线与缝隙标注，只在拖拽/拉框期间非 null。 */
	const [snapView, setSnapView] = useState<(SnapDecoration & { visible?: SnapRect }) | null>(null);
	/**
	 * 用户在宫格里选定的列数。null 表示跟着当前摆放推断——只有明确选过才固定下来，
	 * 否则「自动排列」会把用户上一秒亲手摆出的行列关系抹掉。
	 */
	const [columnsOverride, setColumnsOverride] = useState<number | null>(null);
	/** 拖 gap 期间的实时位置预览（frameId → 新位置），松手才落盘。 */
	const [layoutOverride, setLayoutOverride] = useState<ReadonlyMap<string, Placement> | null>(null);
	/** 正在拖的那条缝，用来把手柄高亮钉住（指针早跑出命中区了）。 */
	const [activeGap, setActiveGap] = useState<{ axis: "x" | "y"; index: number } | null>(null);
	const gapDragRef = useRef<{
		band: GapBand;
		startClient: number;
		startGap: number;
		spec: GridSpec;
		items: ArrangeItem[];
		origin: Placement;
	} | null>(null);
	/** 拖 gap 松手时要落盘的位置，与 layoutOverride 同源（state 读不到最新值）。 */
	const layoutOverrideRef = useRef(layoutOverride);
	layoutOverrideRef.current = layoutOverride;
	const marqueeRef = useRef<{
		pointerId: number;
		startX: number;
		startY: number;
		mode: "create" | "select";
		/** 新建拉框时的吸附候选，起手时快照一次。 */
		targets: SnapRect[];
	} | null>(null);
	/**
	 * 进行中的 frame 拖拽（移动或改尺寸）。几何全在这儿：origins 是起手时的原始矩形，
	 * targets 是同一时刻快照下来的吸附候选（可见视口内、不在拖动集合里的 frame）。
	 */
	const dragRef = useRef<{
		edge: FrameDragEdge;
		origins: Map<string, SnapRect>;
		/** 移动时是整组包围盒，改尺寸时就是被拖那个 frame 的原始矩形。 */
		originBounds: SnapRect;
		primaryId: string;
		targets: SnapRect[];
		visible: SnapRect;
	} | null>(null);
	/**
	 * 当前允许渲染的世界矩形（可见区域 + CULL_MARGIN_SCREENS 屏预留）。null 表示还
	 * 没量到容器尺寸，那时不裁剪。
	 */
	const [cullRect, setCullRect] = useState<Rect | null>(null);
	const cullRectRef = useRef<Rect | null>(null);
	cullRectRef.current = cullRect;

	/**
	 * 按当前视口更新裁剪矩形。够用就原地不动——这个函数在平移的每一帧、缩放的每个
	 * wheel tick 都会被调用，每次都 setState 等于把「绕开 React」的努力还回去。
	 *
	 * 两种情况才重算：
	 * - 余量不足半屏：接着平移/缩小就要露出没渲染的区域了。
	 * - 范围比需要的大一倍以上：放大之后旧矩形还按老比例留着，会一直多渲染一堆 frame。
	 */
	const syncCullRect = useCallback((vp: Viewport, size: { width: number; height: number }): void => {
		const { width, height } = size;
		if (width === 0 || height === 0) return;
		const worldWidth = width / vp.zoom;
		const worldHeight = height / vp.zoom;
		const visible: Rect = { x: -vp.x / vp.zoom, y: -vp.y / vp.zoom, width: worldWidth, height: worldHeight };
		const next = inflate(visible, worldWidth * CULL_MARGIN_SCREENS, worldHeight * CULL_MARGIN_SCREENS);
		const current = cullRectRef.current;
		if (current) {
			const slack = inflate(current, -worldWidth * CULL_SLACK_SCREENS, -worldHeight * CULL_SLACK_SCREENS);
			const oversized = current.width > next.width * 2 || current.height > next.height * 2;
			if (contains(slack, visible) && !oversized) return;
		}
		cullRectRef.current = next;
		setCullRect(next);
	}, []);

	/**
	 * 视口（平移/缩放）全托管给共享控制器，只读预览画布用的是同一份实现。
	 * 这里额外挂 onPaint：平移的每一帧都要按新的可见范围核对裁剪矩形。
	 */
	const rasterDemandRef = useRef<(vp: Viewport, size: { width: number; height: number }, moving: boolean) => void>(() => {});
	const view = useViewport({
		initial: session.viewport,
		onCommit: (next) => { if (!editingLayers) session.saveViewport(next); },
		onPaint: (vp, size, moving) => {
			syncCullRect(vp, size);
			rasterDemandRef.current(vp, size, moving || dragRef.current !== null || marqueeRef.current !== null);
		},
	});
	const { viewport, viewportRef, containerRef, worldRef, sizeRef, toWorld } = view;
	// 画布容器的宽度档位：底部工具栏、右上角按钮组、左上角标题据此收紧，免得窄时互相挤出视口。
	const density = useWidthLevel(containerRef, densityOf, DEFAULT_DENSITY);

	// 缩放、平移落定：都要按新的可见范围核对一次裁剪范围（尺寸变化由 onPaint 覆盖）。
	useEffect(() => {
		syncCullRect(viewport, sizeRef.current);
	}, [viewport, syncCullRect, sizeRef]);

	// 打开设计稿时若持久化视口掉在画布空白处（零画框可见），自动把画框拉回视野一次。
	const recoveredViewportSessionRef = useRef<DesignSession | null>(null);
	useEffect(() => {
		if (recoveredViewportSessionRef.current === session) return;
		const size = sizeRef.current;
		if (size.width <= 0 || size.height <= 0 || storedManifest.frames.length === 0) return;
		recoveredViewportSessionRef.current = session;
		if (viewportShowsAnyFrame(viewportRef.current, size, storedManifest.frames)) return;
		const recovered = recoverViewportForFrames(storedManifest.frames, size);
		if (recovered) view.commitViewport(recovered);
	}, [session, storedManifest.frames, cullRect, sizeRef, viewportRef, view.commitViewport]);

	useEffect(() => {
		const handle = session.on((change) => {
			if (change === "frames") setManifest({ ...session.manifest });
			if (inStudio && (change === 'externalReload' || change === 'history')) setTreeRevision(n=>n+1);
		});
		setManifest({ ...session.manifest });
		return () => handle.dispose();
	}, [session,inStudio]);

	useEffect(() => onFrameActivity((next) => setActivity(new Map(next))), []);

	// 错误态属于「当前打开的这份设计」，换设计/关画布时清掉，免得留给下一份。
	useEffect(() => {
		clearFrameErrors();
		return clearFrameErrors;
	}, [session]);

	useEffect(() => onFrameErrors((next) => setFrameErrors(new Map(next))), []);

	/** frameId → 该 frame 上报「已经画到屏幕上」的次数，见 FrameView 的 paintTick。 */
	const [paintTicks, setPaintTicks] = useState<ReadonlyMap<string, number>>(new Map());

	/**
	 * 「在操作」的那个 frame 保持活体：单独选中一个就够。多选不算，那是在排版，
	 * 全转活体会把合成压力又拉回来。
	 */
	const activeFrameId = useMemo(() => {
		const ids = selectedFrameIds(selection);
		return ids.length === 1 ? ids[0] : null;
	}, [selection]);
	const studioEditing = inStudio && tool === "select" && !!activeFrameId && canEditLayers;
	const panActive = tool === "hand" || spaceHeld || ((studioEditing || editingLayers) && !!activeFrameId && layerHand);
	const studioLayer = studioEditing && layerTarget?.anchor.kind === "element" && layerTarget.anchor.frameId === activeFrameId ? layerTarget : null;
	useLayoutEffect(() => {
		setLayerTarget((old) => old?.anchor.kind === "element" && old.anchor.frameId === activeFrameId ? old : null);
		setRestore((old) => old?.frameId === activeFrameId ? old : undefined);
	}, [activeFrameId]);
	const askSelection: CanvasSelection = studioLayer?.anchor.kind === "element" ? {
		kind: "dom", frameId: studioLayer.anchor.frameId, payload: { ...studioLayer.anchor.element, rect: studioLayer.box },
	} : selection;

	/**
	 * 元素选择开在哪个 frame 上。
	 *
	 * 曾经要双击才「进入」frame 才能点元素，多一步且没人猜得到。现在单独选中一个
	 * frame 就直接开——选中它本来就是为了看/改它的内容。代价是画面区的指针事件全
	 * 归 iframe，frame 自身的移动改走标题栏、缩放改走四角手柄（手柄因此不再随
	 * 「进入」隐藏，见 FrameView）。
	 *
	 * 托手工具/按住空格时不开：那时整块画布都在平移，指针不该被 iframe 吃掉。
	 */
	const inspectFrameId = !studio && tool === "select" && !panActive && !suspended ? activeFrameId : null;
	const editedFrame = editingLayers || studioEditing ? storedManifest.frames.find((frame) => frame.id === activeFrameId) : undefined;
	const onPreviewChange = studio?.onPreviewChange;
	useLayoutEffect(() => {
		onPreviewChange?.(suspended);
		return () => onPreviewChange?.(false);
	}, [onPreviewChange, suspended]);
	const onSelectionChange = studio?.onSelectionChange;
	useLayoutEffect(()=>{
		if (!onSelectionChange) return;
		if (!editedFrame || !studioEditing) { onSelectionChange(null); return; }
		const document=session.vetdPath.split('/').pop()!;
		const root=cwd?.replace(/\/+$/,'');
		const underDesigns=session.vetdPath===`${root}/designs/${document}`;
		if (!underDesigns && session.vetdPath!==`${root}/${document}`) {onSelectionChange(null);return;}
		const element=studioLayer?.anchor.kind==='element'?studioLayer.anchor.element:undefined;
		const source=element?.source;
		onSelectionChange({
			document, ...(underDesigns?{location:'designs' as const}:{}), frameId: editedFrame.id, frameTitle: editedFrame.title||editedFrame.id,
			...(element && studioLayer ? {layerName: layerActions?.name || element.text || element.tag, rect: studioLayer.box,targets:studioLayer.targets,
				source:source?.startsWith(`frames/${editedFrame.id}.tsx:`)?source:undefined}:{}),
		});
	},[onSelectionChange,editedFrame,studioEditing,studioLayer,session.vetdPath,layerActions?.name,cwd]);
	useLayoutEffect(()=>()=>onSelectionChange?.(null),[onSelectionChange]);
	// The layer editor unmounts in preview. Keep only a one-shot locator, not the
	// hidden selection, the draft, or a pick coordinate that could hit another layer.
	const rememberPreviewSelection = useEffectEvent(() => {
		const target = layerTarget?.anchor.kind === 'element' && layerTarget.anchor.frameId === activeFrameId ? layerTarget : null;
		setRestore(activeFrameId && target?.targets?.length && target.fileVersion ? {
			owner: session, frameId: activeFrameId, targets: target.targets, fileVersion: target.fileVersion, nonce: ++pickNonce.current,
		} : undefined);
	});
	useEffect(() => {
		if (inStudio && suspended) rememberPreviewSelection();
		if (!studioEditing) { setLayerTarget(null); setPick(undefined); setLayerHand(false); }
		else setPick((current) => current?.frameId === activeFrameId ? current : undefined);
	}, [studioEditing, activeFrameId, inStudio, suspended]);
	const fitLayerFrame = useRef<(() => void) | null>(null);
	// Editors remount on frame change. Keep the locks here to follow undo on inactive frames too.
	const layerLocks = useMemo(() => new LayerLocks(), [session]);
	useEffect(() => {
		const handle = session.onLayerReplay((...args) => layerLocks.replay(...args));
		return () => handle.dispose();
	}, [session, layerLocks]);
	useEffect(() => { layerLocks.prune(storedManifest.frames.map(({ id }) => id)); }, [layerLocks, storedManifest.frames]);
	useLayerFocus(session.vetdPath, !!editedFrame && !studio, view);
	const changeTool = useCallback((next: CanvasTool) => {
		if (next === "layers") {
			// The button that entered layer editing disappears when the dock swaps tools.
			containerRef.current?.focus({ preventScroll: true });
			const id = activeFrameId ?? (storedManifest.frames.length === 1 ? storedManifest.frames[0].id : null);
			setSelection(id ? { kind: "frames", ids: [id] } : null);
			setMenuAnchor(null);
			setAskOpen(false);
		}
		setTool(next);
	}, [activeFrameId, storedManifest.frames, containerRef]);

	const liveFrameId = liveFrameIdOf({ suspended, activeFrameId, pressHold, frames: storedManifest.frames });
	const liveFrameIdRef = useRef(liveFrameId);
	liveFrameIdRef.current = liveFrameId;
	const {
		rasters,
		forced,
		isMounted,
		isLive,
		isParked,
		invalidate: invalidateRaster,
		runLive,
		withCaptureLock,
		refreshAll,
		reloadAll,
		storageChanged,
		reloadNonceOf,
		syncFrames,
		setViewport: setRasterViewport,
		setStamps,
		versionOf: rasterVersionOf,
		cachedHeightOf,
		freshCachedHeight,
		subscribeCoverage,
		cachedImage,
	} = useFrameRasters({
		cacheKey: session.vetdPath,
		activeFrameId: liveFrameId,
		interacting: view.interacting,
		suspended,
		offscreen: { port, onUnavailable: onEngineUnavailable },
	});
	rasterDemandRef.current = setRasterViewport;
	const updateRasterInteraction = useCallback((moving: boolean): void => {
		setRasterViewport(viewportRef.current, sizeRef.current, moving || view.isPanning());
	}, [setRasterViewport, viewportRef, sizeRef, view.isPanning]);
	useEffect(() => {
		if (pressHoldOrphaned(pressHold, storedManifest.frames)) setPressHold(null);
		const drag = dragRef.current;
		if (!drag || storedManifest.frames.some((frame) => frame.id === drag.primaryId)) return;
		dragRef.current = null;
		moveDeltaRef.current = null;
		resizeRectRef.current = null;
		setMoveDelta(null);
		setResizeRect(null);
		setSnapView(null);
		updateRasterInteraction(false);
	}, [pressHold, storedManifest.frames, updateRasterInteraction]);

	/** 要知道内容高度的 frame：单独选中的那个（决定显不显示展开按钮），以及展开着的。 */
	const extentWanted = useMemo(() => {
		const ids = storedManifest.frames.filter((frame) => frame.expanded === true).map((frame) => frame.id);
		return activeFrameId !== null && !ids.includes(activeFrameId) ? [activeFrameId, ...ids] : ids;
	}, [storedManifest.frames, activeFrameId]);
	const measureExtent = useMemo(() => {
		if (!offscreenRasterSupported()) return null;
		return (frame: VetdFrameEntry): Promise<number> => {
			// 构建失败的帧永远等不到「画完了」，量只会白等到超时。
			const buildError = getFrameError(frame.id);
			if (buildError) return Promise.reject(new Error(buildError));
			const capture = getPluginCtx().capture;
			if (!capture) return Promise.reject(new Error("offscreen capture unavailable"));
			return measureFullFrameHeight(
				{ capture: (options) => capture.offscreen(options), loadImage },
				{ port, frameId: frame.id, width: frame.width, height: frame.height, format: "jpeg", quality: 0.3 },
			);
		};
	}, [port]);
	// 位图块只更新自己那一帧。画布只订阅需要量高的帧的版本，而不是所有图片。
	const extentVersions = useSyncExternalStore(subscribeCoverage, () =>
		JSON.stringify(extentWanted.map((id) => rasterVersionOf(id))),
	);
	const extentVersionOf = useCallback((id: string) => rasterVersionOf(id), [rasterVersionOf, extentVersions]);
	const fullHeightOf = useFrameExtents({
		frames: storedManifest.frames,
		wanted: extentWanted,
		versionOf: extentVersionOf,
		freshCachedHeight,
		measure: measureExtent,
	});
	const unmeasured = useMemo(() => new Set(storedManifest.frames
		.filter((frame) => frame.expanded && fullHeightOf(frame.id) === null).map((frame) => frame.id)),
	[storedManifest.frames, fullHeightOf]);
	const cachedHeights = useSyncExternalStore(subscribeCoverage, () => JSON.stringify([...unmeasured].map(cachedHeightOf)));
	const manifest = useMemo(
		() => ({ ...storedManifest, frames: displayFrames(storedManifest.frames, (id) => fullHeightOf(id) ?? cachedHeightOf(id)) }),
		[storedManifest, fullHeightOf, cachedHeightOf, cachedHeights],
	);
	manifestRef.current = manifest;
	useEffect(() => syncFrames(manifest.frames, unmeasured), [manifest.frames, syncFrames, unmeasured]);
	// Inspector keystrokes affect the live iframe and its overlays, not the stored
	// dimensions, raster queue, export target or undo history. Only blur commits.
	const canvasFrames = useMemo(() => {
		if (!inspectorDraft || inspectorDraft.id !== activeFrameId || !canEditLayers || studioLayer) return manifest.frames;
		return manifest.frames.map((frame) => {
			if (frame.id !== inspectorDraft.id) return frame;
			return inspectorDraft.expanded ? { ...inspectorDraft, height: frame.height } : inspectorDraft;
		});
	}, [manifest.frames, inspectorDraft, activeFrameId, canEditLayers, studioLayer]);

	/** 单独选中的 frame 上该出现哪个按钮：展开着的给收缩，装不下的给展开。 */
	const expandActionOf = (frameId: string): "expand" | "collapse" | null => {
		const stored = storedManifest.frames.find((frame) => frame.id === frameId);
		if (!stored) return null;
		if (stored.expanded === true) return "collapse";
		return isExpandable(stored, fullHeightOf(frameId)) ? "expand" : null;
	};

	const toggleExpanded = useCallback(
		(frameId: string): void => {
			const frame = session.manifest.frames.find((entry) => entry.id === frameId);
			if (frame) session.setFrameExpanded(frameId, frame.expanded !== true);
		},
		[session],
	);


	/**
	 * 备注锚定的元素查询：位图态的 frame 先经 runLive 拉回活体，再逐条问引擎 bridge。
	 * 放置时的 hit-test 与 vetd_notes 的锚点保鲜共用这一条。
	 */
	const resolveNoteElements = useCallback(
		(frameId: string, queries: ElementQuery[]): Promise<(SelectedElementPayload | null)[]> =>
			runLive(frameId, async () => {
				const results: (SelectedElementPayload | null)[] = [];
				for (const query of queries) results.push(await bridge.resolveElement(frameId, query));
				return results;
			}),
		[bridge, runLive],
	);

	useEffect(() => {
		resolveNoteElementsRef.current = resolveNoteElements;
		return () => {
			resolveNoteElementsRef.current = null;
		};
	}, [resolveNoteElementsRef, resolveNoteElements]);

	// 面板「定位到备注」：视口居中到气泡上，顺带打开它的 thread。
	const focusNote = useCallback(
		(noteId: string): void => {
			const note = notes.noteById(noteId);
			if (!note) return;
			const pos = noteWorldPosition(note, (frameId) => manifestRef.current.frames.find((f) => f.id === frameId));
			const { width, height } = sizeRef.current;
			const zoom = viewportRef.current.zoom;
			// 定位只由面板里的条目发起，那时面板一定开着：按它让出的可见区域（面板右边
			// 那块）居中，否则「居中」正好把气泡送到面板底下。
			const visibleWidth = Math.max(width - NOTES_PANEL_INSET, width * 0.35);
			view.commitViewport({ zoom, x: width - visibleWidth / 2 - pos.x * zoom, y: height / 2 - pos.y * zoom });
			// 定位到一个被隐藏的气泡等于把视口挪到空白处：先把备注层拉回来。
			showNotes();
			setOpenNoteId(noteId);
		},
		[notes, view, sizeRef, viewportRef, showNotes],
	);

	/** 待处理备注数，挂在 ControlBar 备注按钮的角标上。 */
	const [pendingNoteCount, setPendingNoteCount] = useState(0);
	useEffect(() => {
		const update = (): void => setPendingNoteCount(pendingNotes(notes.notes).length);
		update();
		const handle = notes.on(update);
		return () => handle.dispose();
	}, [notes]);

	// 快捷键 c 切到备注工具。走宿主 ShortcutScopeStack（不裸挂 keydown），
	// not-editable：备注输入框里打字母 c 不能把工具切走。
	const registerShortcutScope = useMemo(() => {
		const ui = getPluginCtx().ui;
		return ui.registerShortcutScope.bind(ui);
	}, []);
	usePluginShortcutScope(registerShortcutScope, {
		id: "note-tool",
		kind: "surface",
		bindings: [{ key: "c", when: "not-editable", run: () => setTool("note") }],
	});

	// 撤销 / 重做：栈在会话里（session.undoHistory），这里只订阅「能不能撤、撤的是什么」来驱动按钮。
	const [undoState, setUndoState] = useState(() => readUndoState(session));
	useEffect(() => {
		const sync = (): void => setUndoState(readUndoState(session));
		sync();
		const handle = session.on((change) => {
			if (change === "history") sync();
		});
		return () => handle.dispose();
	}, [session]);

	const runHistory = useCallback(
		async (direction: "undo" | "redo"): Promise<void> => {
			try {
				const outcome = direction === "undo" ? await session.undo() : await session.redo();
				if (outcome.status === "conflict") {
					notify({ variant: "warning", message: t(`undo.conflict.${direction}`), durationMs: 5000 });
				} else if (outcome.status === "done" && outcome.ids.length > 0) {
					if (outcome.kind === "layer") setLayerRevision((revision) => revision + 1);
					// 选中受影响的 frame：用户一眼看到「刚才那一步」落在了哪。
					// 排序可能移动了整份稿件，不能把所有补位者当作下一次移动的选区。
					setSelection(outcome.kind === "sort" || toolRef.current === "sort" || toolRef.current === "insert"
						? null : { kind: "frames", ids: outcome.ids });
				}
			} catch (error) {
				notify({ message: t(`undo.failed.${direction}`), error });
			}
		},
		[session, t],
	);
	// 只读场景（历史预览、运行预览）里画布不能改，撤销也不该动。
	usePluginShortcutScope(registerShortcutScope, {
		id: "undo-redo",
		kind: "surface",
		enabled: () => canEditLayers,
		bindings: [
			{ key: "mod+z", when: "not-editable", run: () => void runHistory("undo") },
			{ key: "mod+shift+z", when: "not-editable", run: () => void runHistory("redo") },
			{ key: "mod+y", when: "not-editable", run: () => void runHistory("redo") },
		],
	});

	// 切离备注工具就收掉没提交的草稿；换设计时 thread 弹层也一并收掉。
	// 切到备注工具则自动显示备注层：这个工具下要做的每件事都得先看得见气泡。
	useEffect(() => {
		if (tool === "note") showNotes();
		else setNoteDraft(null);
	}, [tool, showNotes]);
	useEffect(() => {
		setNoteDraft(null);
		setOpenNoteId(null);
	}, [session]);

	// iframe 卸载后收不到 HMR。按源文件清单（含增删）比较指纹，缓存匹配时不安排重截。
	useEffect(() => {
		const ctx = getPluginCtx();
		const root = session.dirPath;
		let disposed = false;
		let running = false;
		let pending = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let snapshot: ReadonlyMap<string, number> | null = null;
		const handles = new Map<string, { dispose(): void }>();
		const pathsForSources = (sources: ReadonlyMap<string, number>): Set<string> => {
			const paths = new Set<string>([root]);
			for (const path of sources.keys()) {
				let at = path.lastIndexOf("/");
				while (at > 0) {
					paths.add(`${root}/${path.slice(0, at)}`);
					at = path.lastIndexOf("/", at - 1);
				}
			}
			return paths;
		};
		const scan = async (): Promise<void> => {
			if (running || disposed) return;
			running = true;
			try {
				do {
					pending = false;
					const read = await scanSourceMtimes(ctx.fs, root, () => disposed);
					if (disposed) return;
					snapshot = adoptScan(snapshot, read) ?? snapshot;
					setStamps(frameStamps(snapshot ?? new Map(), session.manifest.frames.map(({ id }) => id)));
					if (read) {
						const paths = pathsForSources(read);
						const dirs = await ctx.fs.readDir(root).catch(() => []);
						if (disposed) return;
						for (const dir of dirs) if (dir.isDirectory && !isGeneratedPath(`${dir.name}/`)) paths.add(dir.path);
						for (const [path, handle] of handles) if (!paths.has(path)) { handle.dispose(); handles.delete(path); }
						for (const path of paths) watch(path);
					}
				} while (pending && !disposed);
			} finally {
				running = false;
			}
		};
		const queueScan = (): void => {
			filesChanged();
			pending = true;
			if (running || disposed || timer !== undefined) return;
			timer = setTimeout(() => { timer = undefined; if(inStudio) setTreeRevision(n=>n+1); void scan(); }, 150);
		};
		const watch = (path: string): void => {
			if (handles.has(path)) return;
			handles.set(path, ctx.fs.watchDirectory(path, (changedDir) => { if (changedDir === path) queueScan(); }));
		};
		watch(root);
		const offManifest = session.on((change) => {
			if (change !== "frames") return;
			if (snapshot) setStamps(frameStamps(snapshot, session.manifest.frames.map(({ id }) => id)));
		});
		void scan();

		return () => {
			disposed = true;
			clearTimeout(timer);
			offManifest.dispose();
			for (const handle of handles.values()) handle.dispose();
		};
	}, [session, setStamps, filesChanged,inStudio]);

	/**
	 * 元素选择跟着 inspectFrameId 走：开在新的那个上，同时关掉上一个。
	 *
	 * 以前每个会改变选中的地方都得手动记着调 exitInspect（选别的 frame、右键菜单、
	 * 框选、删除、切工具…），漏一处就会出现两个 frame 同时高亮。收敛成一条派生
	 * 关系之后，选中变了模式自然跟着变，调用点一个都不用管。
	 */
	useEffect(() => {
		if (!inspectFrameId) return;
		bridge.setMode(inspectFrameId, "inspect");
		return () => bridge.setMode(inspectFrameId, "off");
	}, [bridge, inspectFrameId]);

	// 切到托手工具：清空选中（含 DOM 选中态），托手期间不产生任何选中。
	useEffect(() => {
		if (tool !== "hand") return;
		setSelection(null);
	}, [tool]);

	/**
	 * 右击 frame 弹菜单。菜单里的动作（重命名 / 复制为图片 / 导出渲染图）按当前选中执行，
	 * 所以右击一个没选中的 frame 要先把它选上——否则动作会落在别处，或者无从执行。
	 * 已在选中集合里的则保持原选中（含 DOM 选中态），多选右击不打散分组。
	 *
	 * 两个来源：画布层的 contextmenu（frame 没开元素选择时），以及元素选择期间由
	 * 引擎从 iframe 里转发出来的（那时右键落在跨源文档上，画布层根本收不到）。
	 */
	const openFrameMenu = useCallback((frameId: string, clientX: number, clientY: number): void => {
		containerRef.current?.focus();
		setSelection((current) =>
			selectedFrameIds(current).includes(frameId) ? current : { kind: "frames", ids: [frameId] },
		);
		const bounds = containerRef.current?.getBoundingClientRect();
		setMenuAnchor({ frameId, x: clientX - (bounds?.left ?? 0), y: clientY - (bounds?.top ?? 0) });
	}, []);

	const bridgeEvents = useMemo<BridgeHubEvents>(
		() => ({
			onSelected: (frameId, payload) => {
				if (inStudio || toolRef.current !== "select") return;
				setSelection(payload ? { kind: "dom", frameId, payload } : { kind: "frames", ids: [frameId] });
			},
			// 引擎侧 Esc 走到顶：还选着元素就只清元素（frame 仍选中，可以接着点下一个），
			// 已经什么都没选了才真的退出这个 frame。焦点在 iframe 里时画布层收不到
			// keydown，这两级都只能从引擎过来。
			onExitInspect: (frameId, hadSelection) => {
				if (inStudio || toolRef.current !== "select") return;
				setSelection(hadSelection ? { kind: "frames", ids: [frameId] } : null);
			},
			onHmrUpdated: (frameId) => {
				notifyFrameSettled(frameId);
				if (inStudio) setTreeRevision(n=>n+1);
				if (!frameId) return;
				invalidateRaster(frameId);
				if ((inStudio || toolRef.current === "layers") && frameId === liveFrameIdRef.current) setLayerRevision((revision) => revision + 1);
				setSelection((current) => selectionAfterHmr(current, frameId, askOpenRef.current));
			},
			onRendered: (frameId) => {
				// 离屏窗口自己确认就绪；可见 iframe 的提交只负责位图→活体的交接。
				setPaintTicks((current) => new Map(current).set(frameId, (current.get(frameId) ?? 0) + 1));
			},
			onFrameError: setFrameError,
			onFrameContextMenu: openFrameMenu,
			// frame 内的滚轮与空格：跨源 iframe 把事件全吃了，画布容器上的监听收不到，
			// 缩放/平移只能从这条路进来。
			onFrameWheel: view.applyWheel,
			onFrameSpace: setSpaceHeld,
			// 画布这一侧的 localStorage 才是用户看到的状态，离屏截图照它出图。只有用户
			// 操作引起的变化才重截全部位图：页面启动时自己写的那些，离屏窗口加载时同样
			// 会写，不值得为它把整块画布重截一遍。
			onStorage: (frameId, entries, byUser) => {
				const changed = setOffscreenStorageSeed(port, entries);
				if (changed && byUser) storageChanged(frameId);
			},
		}),
		[invalidateRaster, openFrameMenu, view.applyWheel, port, storageChanged, inStudio],
	);
	useBridgeEvents(bridge, bridgeEvents);

	/** Click / shift-click a frame. Shift toggles membership; a plain click replaces. */
	const selectFrame = useCallback((frameId: string, additive: boolean): void => {
		setSelection((current) => {
			if (!additive) return { kind: "frames", ids: [frameId] };
			const base = current ? (current.kind === "frames" ? current.ids : [current.frameId]) : [];
			if (!base.includes(frameId)) return { kind: "frames", ids: [...base, frameId] };
			const next = base.filter((id) => id !== frameId);
			return next.length > 0 ? { kind: "frames", ids: next } : null;
		});
	}, []);


	// Space → temporary hand tool; Esc at canvas level clears selection.
	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.defaultPrevented || event.isComposing || (inStudio && event.key === "Escape" && !["sort", "insert"].includes(toolRef.current))) return;
			// 画布里的输入框（frame 重命名）也在这个容器内，事件会冒泡上来。
			// 不放行的话空格会被 preventDefault 掉（打不出空格），Esc 也会顺带清空选中。
			const target = event.target as HTMLElement | null;
			if (target && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
				return;
			}
			if (event.key === "Escape" && toolRef.current === "layers") {
				// The editing surface handles its own selection and gesture cancellation first.
				if (!target?.closest("[data-layer-surface]")) setTool("select");
				return;
			}
			if (event.code === "Space" && !event.repeat) {
				event.preventDefault();
				setSpaceHeld(true);
			} else if (event.key === "Escape") {
				if (toolRef.current === "sort" || toolRef.current === "insert") {
					if (toolRef.current === "insert" || !selectionRef.current) setTool("select");
					setSelection(null);
					return;
				}
				// 备注态优先逐级退出：草稿 → thread 弹层 → 备注工具本身。
				if (noteDraftRef.current) {
					setNoteDraft(null);
				} else if (openNoteIdRef.current) {
					setOpenNoteId(null);
				} else if (toolRef.current === "note") {
					setTool("select");
				} else {
					// 焦点在画布上时的 Esc（元素选中期间焦点在 iframe 里，那时 Esc 由引擎侧
					// 处理：逐级选父元素，到顶再发 exit-inspect 把元素选中清掉）。
					// 到这里就是最后一级：取消 frame 选中。
					setSelection(null);
				}
			}
		};
		const onKeyUp = (event: KeyboardEvent): void => {
			if (event.code === "Space") setSpaceHeld(false);
		};
		const releaseSpace = () => setSpaceHeld(false);
		container.addEventListener("keydown", onKeyDown);
		window.addEventListener("keyup", onKeyUp);
		window.addEventListener("blur", releaseSpace);
		return () => {
			container.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("keyup", onKeyUp);
			window.removeEventListener("blur", releaseSpace);
		};
	}, [inStudio]);

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;
		const onWheel = (event: WheelEvent): void => {
			if (event.target instanceof Element && event.target.closest("[data-layer-panel], [data-layer-surface] textarea, [data-frame-context-menu]")) return;
			event.preventDefault();
			view.applyWheel(event);
		};
		container.addEventListener("wheel", onWheel, { passive: false });
		return () => container.removeEventListener("wheel", onWheel);
	}, [view.applyWheel]);

	const snapViewport = useCallback((): SnapRect => {
		const vp = viewportRef.current;
		const { width, height } = sizeRef.current;
		return {
			x: -vp.x / vp.zoom,
			y: -vp.y / vp.zoom,
			width: width / vp.zoom,
			height: height / vp.zoom,
		};
	}, [viewportRef, sizeRef]);
	// 仅快照起手时可见的画板（不含 cullRect 预留），避免屏幕外的东西隔空拽走选区。
	const snapTargetsOf = useCallback((exclude: ReadonlySet<string>, visible = snapViewport()): SnapRect[] => {
		if (inStudio && !options.snap) return [];
		return manifestRef.current.frames
			.filter((frame) => !exclude.has(frame.id) && intersects(visible, frame))
			.map((frame) => ({ x: frame.x, y: frame.y, width: frame.width, height: frame.height }));
	}, [inStudio, options.snap, snapViewport]);

	/** 世界单位的吸附容差（屏幕像素 ÷ 当前缩放）。 */
	const snapThreshold = useCallback((): number => SNAP_THRESHOLD_PX / viewportRef.current.zoom, []);

	// 切到托手（或按住空格）就是要平移画布，右键菜单与重命名编辑态都该让位。
	useEffect(() => {
		if (!panActive) return;
		setMenuAnchor(null);
		setRenamingId(null);
	}, [panActive]);

	const onBackgroundPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
		// Panel portals still bubble through the React canvas tree, but are not world gestures.
		if (!event.currentTarget.contains(event.target as Node)) return;
		containerRef.current?.focus();
		// 右键交给上下文菜单（空白处则什么都不做），别捕获指针起手平移/框选。
		const middlePan = (inStudio || editingLayers || sorting) && event.button === 1;
		if (event.button !== 0 && !middlePan) return;
		if (panActive || middlePan) {
			event.preventDefault();
			(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
			view.beginPan(event.pointerId, event.clientX, event.clientY);
			return;
		}
		if (tool === "insert") {
			setSelection(null);
			setTool("select");
			return;
		}
		if (editingLayers) {
			if (editedFrame) return; // LayerSurface owns clicks and marquee starts outside its frame.
			// A single click chooses a board. Dragging it here must never move the entire frame.
			const id = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-vetd-frame]")?.dataset.vetdFrame : null;
			setSelection(id ? { kind: "frames", ids: [id] } : null);
			return;
		}
		// 备注工具：点哪儿就在哪儿出草稿输入框（frame 上命中就锚 frame，空白处是自由
		// 备注）。frame 上的命中元素解析在后台跑，不阻塞输入；空内容提交即丢弃。
		if (tool === "note") {
			setOpenNoteId(null);
			// 备注工具下仍可手动隐藏；这一下要落的是一条新备注，落完必须看得见。
			showNotes();
			const world = toWorld(event.clientX, event.clientY);
			const hitFrame =
				[...manifestRef.current.frames]
					.reverse()
					.find(
						(frame) =>
							world.x >= frame.x &&
							world.x <= frame.x + frame.width &&
							world.y >= frame.y &&
							world.y <= frame.y + frame.height,
					) ?? null;
			if (hitFrame) {
				const fx = Math.round(world.x - hitFrame.x);
				const fy = Math.round(world.y - hitFrame.y);
				setNoteDraft({
					world: { x: Math.round(world.x), y: Math.round(world.y) },
					frameId: hitFrame.id,
					fx,
					fy,
					hit: resolveNoteElements(hitFrame.id, [{ x: fx, y: fy }])
						.then((results) => results[0] ?? null)
						.catch(() => null),
				});
			} else {
				setNoteDraft({ world: { x: Math.round(world.x), y: Math.round(world.y) }, frameId: null, fx: 0, fy: 0, hit: null });
			}
			return;
		}
		// 空白处起手（框选/新建）时点开的备注 thread 让位。
		setOpenNoteId(null);
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		const mode = tool === "frame" ? "create" : "select";
		marqueeRef.current = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			mode,
			// 框选不吸附（它不产生几何，只是选东西），只有新建才需要候选。
			targets: mode === "create" ? snapTargetsOf(new Set()) : [],
		};
		updateRasterInteraction(true);
		const world = toWorld(event.clientX, event.clientY);
		marqueeLatest.current = { x: world.x, y: world.y, width: 0, height: 0 };
		setMarquee(marqueeLatest.current);
		// Select tool on empty canvas: drop the current selection unless extending it.
		if (tool !== "frame" && !event.shiftKey) {
			setSelection(null);
		}
	};

	const marqueeInput = useFrameInput(({ x, y, bypassSnap }: { x: number; y: number; bypassSnap: boolean }) => {
		const mq = marqueeRef.current;
		if (mq) {
			const start = toWorld(mq.startX, mq.startY);
			const now = toWorld(x, y);
			// 新建时吸的是跟着指针跑的那个角：把它当成 0×0 的矩形去求解，起手那个角不动。
			const snap =
				mq.mode === "create" && !bypassSnap
					? solveSnap({
							moving: { x: now.x, y: now.y, width: 0, height: 0 },
							targets: mq.targets,
							threshold: snapThreshold(),
							edges: { x: ["start"], y: ["start"] },
						})
					: NO_SNAP;
			const cornerX = now.x + (snap.x?.offset ?? 0);
			const cornerY = now.y + (snap.y?.offset ?? 0);
			const rect = {
				x: Math.min(start.x, cornerX),
				y: Math.min(start.y, cornerY),
				width: Math.abs(cornerX - start.x),
				height: Math.abs(cornerY - start.y),
			};
			marqueeLatest.current = rect;
			setMarquee(rect);
			setSnapView(snap.x || snap.y ? describeSnap(rect, mq.targets, snap) : null);
		}
	});
	const onBackgroundPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
		// 平移只改外层那一个 transform，不进 state（见 use-viewport）。
		if (view.panMove(event.pointerId, event.clientX, event.clientY)) return;
		if (marqueeRef.current?.pointerId === event.pointerId) {
			marqueeInput.push({ x: event.clientX, y: event.clientY, bypassSnap: event.metaKey || event.ctrlKey });
		}
	};

	const onBackgroundPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
		if (view.endPan(event.pointerId)) return;
		const mq = marqueeRef.current;
		if (!mq || event.pointerId !== mq.pointerId) return;
		marqueeInput.flush();
		marqueeRef.current = null;
		updateRasterInteraction(false);
		const rect = marqueeLatest.current;
		marqueeLatest.current = null;
		setMarquee(null);
		setSnapView(null);
		if (!rect) return;

		if (mq.mode === "create") {
			setTool("select");
			if (rect.width >= 40 && rect.height >= 40) {
				void session
					.createFrame(
						t("canvas.newFrame.defaultTitle"),
						Math.round(rect.width),
						Math.round(rect.height),
						Math.round(rect.x),
						Math.round(rect.y),
					)
					.then((id) => setSelection({ kind: "frames", ids: [id] }))
					.catch((error: unknown) => notify({message:t("create.failed"),error}));
			}
			return;
		}

		if (rect.width < MARQUEE_MIN && rect.height < MARQUEE_MIN) return;
		const hits = manifest.frames.filter((frame) => intersects(rect, frame)).map((frame) => frame.id);
		if (hits.length === 0) return;
		setSelection((current) => {
			const base = event.shiftKey && current ? selectedFrameIds(current) : [];
			const ids = [...new Set([...base, ...hits])];
			return { kind: "frames", ids };
		});
	};

	/** Grab the placement of every frame that will travel with this drag. */
	const beginDrag = useCallback(
		(frameId: string, edge: FrameDragEdge, additive: boolean): void => {
			if (inStudio) containerRef.current?.focus({ preventScroll: true });
			const already = selectedFrameIds(selectionRef.current);
			let ids: string[];
			if (edge !== "move") {
				// 手柄只对单选出现，起手先把选中收敛到它，后续的提交/引导线才有唯一主体。
				setSelection({ kind: "frames", ids: [frameId] });
				ids = [frameId];
			} else if (additive) {
				selectFrame(frameId, true);
				ids = already.includes(frameId) ? already.filter((id) => id !== frameId) : [...already, frameId];
			} else if (already.includes(frameId)) {
				// Dragging a member of the current selection moves the whole group.
				ids = already;
			} else {
				setSelection({ kind: "frames", ids: [frameId] });
				ids = [frameId];
			}
			const origins = new Map<string, SnapRect>();
			for (const id of ids) {
				const frame = manifestRef.current.frames.find((entry) => entry.id === id);
				if (frame) origins.set(id, { x: frame.x, y: frame.y, width: frame.width, height: frame.height });
			}
			const originBounds = boundsOf([...origins.values()]);
			if (!originBounds) return;
			const visible = snapViewport();
			dragRef.current = {
				edge,
				origins,
				originBounds,
				primaryId: frameId,
				visible,
				targets: snapTargetsOf(new Set(origins.keys()), visible),
			};
			setPressHold({ frameId, liveFrameId: liveFrameIdRef.current });
			updateRasterInteraction(true);
		},
		[selectFrame, snapTargetsOf, snapViewport, updateRasterInteraction, inStudio],
	);

	/**
	 * 拖拽进行中：把原始指针位移换算成实时几何，顺带求吸附。
	 *
	 * 没吸上的轴照旧取整（frame 坐标一向是整数），吸上的轴用精确值——中线对齐在宽度
	 * 奇偶不同时就是 .5，取整回去等于差 1px 没对上，引导线会显得在撒谎。
	 */
	const dragInput = useFrameInput(({ dx, dy, bypassSnap }: { dx: number; dy: number; bypassSnap: boolean }): void => {
		const drag = dragRef.current;
		if (!drag) return;
		const threshold = snapThreshold();
		if (drag.edge === "move") {
			if (inStudio && !bypassSnap && drag.targets.length) {
				const result = solveStudioMove(drag.originBounds, dx, dy, drag.targets, threshold, { scale: 1 / viewportRef.current.zoom });
				moveDeltaRef.current = { dx: result.dx, dy: result.dy };
				setMoveDelta(moveDeltaRef.current);
				setSnapView(result.snap && { ...result.snap, visible: drag.visible });
				return;
			}
			const moved = { ...drag.originBounds, x: drag.originBounds.x + dx, y: drag.originBounds.y + dy };
			const snap = bypassSnap ? NO_SNAP : solveSnap({ moving: moved, targets: drag.targets, threshold });
			const finalDx = snap.x ? dx + snap.x.offset : Math.round(dx);
			const finalDy = snap.y ? dy + snap.y.offset : Math.round(dy);
			moveDeltaRef.current = { dx: finalDx, dy: finalDy };
			setMoveDelta(moveDeltaRef.current);
			const snapped = { ...drag.originBounds, x: drag.originBounds.x + finalDx, y: drag.originBounds.y + finalDy };
			setSnapView(snap.x || snap.y ? describeSnap(snapped, drag.targets, snap) : null);
			return;
		}
		const edge = drag.edge;
		const raw = applyResize(drag.originBounds, edge, dx, dy);
		const solution = bypassSnap
			? NO_SNAP
			: solveSnap({ moving: raw, targets: drag.targets, threshold, edges: resizeSnapEdges(edge) });
		const { rect, snap } = applyResizeSnap(raw, edge, solution);
		resizeRectRef.current = { frameId: drag.primaryId, rect };
		setResizeRect(resizeRectRef.current);
		setSnapView(snap.x || snap.y ? describeSnap(rect, drag.targets, snap) : null);
	});
	const handleDragDelta = useCallback((dx: number, dy: number, bypassSnap: boolean): void => {
		dragInput.push({ dx, dy, bypassSnap });
	}, [dragInput]);

	const sendStudioPick = useCallback(({ frameId, x, y }: StudioFramePoint, kind: "click" | "deep" | "enter") => {
		const ids = selectedFrameIds(selectionRef.current);
		if (ids.length !== 1 || ids[0] !== frameId) selectFrame(frameId, false);
		setRestore(undefined);
		setPick({ frameId, point: { x, y, deep: kind === "deep", ...(kind === "enter" ? { enter: true } : {}), nonce: ++pickNonce.current } });
	}, [selectFrame]);

	const commitDrag = useCallback((result?: FrameDragResult): void => {
		if (result === "cancel") dragInput.cancel();
		else dragInput.flush();
		const drag = dragRef.current;
		dragRef.current = null;
		setPressHold(null);
		updateRasterInteraction(false);
		const delta = moveDeltaRef.current;
		const resize = resizeRectRef.current;
		moveDeltaRef.current = null;
		resizeRectRef.current = null;
		setMoveDelta(null);
		setResizeRect(null);
		setSnapView(null);
		const press = studioPress.current;
		if (result === "click" && press && !press.released && press.at.frameId === drag?.primaryId) {
			press.released = true;
			sendStudioPick(press.at, "click");
		} else if (press) {
			studioPress.current = null;
			setPick(undefined);
		}
		if (!drag || result === "cancel") return;
		if (drag.edge === "move") {
			if (!delta || (delta.dx === 0 && delta.dy === 0)) return;
			const patches = new Map<string, Placement>();
			for (const [id, origin] of drag.origins) patches.set(id, { x: origin.x + delta.dx, y: origin.y + delta.dy });
			session.updateFramePlacements(patches);
			return;
		}
		if (!resize) return;
		// 展开着的 frame 显示的是内容高度，不是它的标准高度：只写回横向，标准高度不动。
		const stored = session.manifest.frames.find((frame) => frame.id === resize.frameId);
		void session.updateFramePlacement(
			resize.frameId,
			stored?.expanded === true ? { x: resize.rect.x, width: resize.rect.width } : resize.rect,
		);
		// 位图是按旧尺寸截的，改完尺寸再显示就是被 object-cover 拉伸裁剪
		// 的糊图——重新排队截一张。
		invalidateRaster(resize.frameId);
	}, [session, invalidateRaster, updateRasterInteraction, dragInput, sendStudioPick]);

	const resetForReload = useCallback(() => {
		// 换稿后旧图层草稿、选区和未松手的拖拽都已失效，不能再往新布局上提交。
		if (toolRef.current === "layers" || toolRef.current === "sort" || toolRef.current === "insert") setTool("select");
		setMoveDialog(false);
		setSelection(null);
		setAskOpen(false);
		setMenuAnchor(null);
		setRenamingId(null);
		setDeletingId(null);
		gapDragRef.current = null;
		setActiveGap(null);
		setLayoutOverride(null);
		marqueeRef.current = null;
		marqueeLatest.current = null;
		setMarquee(null);
		dragRef.current = null;
		commitDrag();
		reloadAll("sync");
	}, [commitDrag, reloadAll]);
	useEffect(() => {
		const handle = session.on((change) => {
			if (change === "externalReload") resetForReload();
		});
		return () => handle.dispose();
	}, [session, resetForReload]);

	/** 圆角手柄松手：只落 manifest（圆角是画布显示，不改 tsx）。 */
	const commitRadius = useCallback(
		(frameId: string, radius: number): void => {
			session.updateFramePlacement(frameId, { radius }, "radius");
		},
		[session],
	);

	/** FrameView 拖动/缩放要把指针位移换算成世界位移，但 zoom 不作为 prop 下发。 */
	const getZoom = useCallback((): number => viewportRef.current.zoom, []);
	const closeNoteDraft = useCallback((): void => setNoteDraft(null), []);

	/**
	 * 工具栏的缩放读数自己去订阅，不随画布的 state 下发。
	 *
	 * 缩放途中视口只走 DOM（见 use-viewport），画布整棵树刻意不重渲染；百分比要是当 prop
	 * 传，就得等落定后才更新。对象引用必须稳定，否则 useSyncExternalStore 每次渲染都重订阅。
	 */
	const zoomSource = useMemo(
		() => ({ get: getZoom, subscribe: view.subscribeZoom }),
		[getZoom, view.subscribeZoom],
	);

	/**
	 * 位图态的 frame 是 display:none，没有布局也就截不出东西，先经 runLive 拉回活体。
	 *
	 * 交付物这条路曾经开着 cacheBust 兜「素材缓存缺 CORS 头」，实测三条都不成立：
	 * 缺 CORS 头的图开着它照样内联不进来；html-to-image 把内联结果按*去掉 query 的*
	 * URL 缓存，cacheBust 加的随机串进不了 key，缓存在它生效前就短路了——连失败结果
	 * 都会被这么缓存住，所以拿它做重试兜底也没用。代价倒是实打实：30 张图 81ms→824ms，
	 * 80 张图 126ms→2272ms（本地服务器、单张 150ms 延迟；线上 CDN 只会更糟）。
	 * 一个从没兑现过的兜底不值这个价，关掉。
	 */
	const captureFaithfully = useCallback(
		(
			frameId: string,
			{ signal, ...options }: { keepHighlight?: boolean; pixelRatio?: number; signal?: AbortSignal } = {},
		): Promise<string> =>
			// 锁在最外层：runLive 的拉活体 + 静置也算这次截图的一部分，放进去等于让后台
			// 队列在这段时间里插一张进来，撞的还是同一个 iframe。
			// 拿到锁时先看调用方是否已经不要了（工作台关掉、画框移出渲染区）：排在锁上的
			// 废任务照跑的话，下一次打开工作台得先等上一轮整队截完。
			withCaptureLock(() => {
				if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("capture aborted"));
				return runLive(frameId, () => bridge.capture(frameId, { ...options, timeoutMs: 30_000 }));
			}),
		[bridge, runLive, withCaptureLock],
	);
	const captureDelivery = useCallback((frameId: string, pixelRatio: number, signal?: AbortSignal): Promise<string> => {
		const frame = manifestRef.current.frames.find((entry) => entry.id === frameId);
		if (!frame) return Promise.reject(new Error(`frame not on canvas: ${frameId}`));
		const error = getFrameError(frameId);
		if (error) return Promise.reject(new Error(error));
		return captureDeliveryShot({ port, frame, pixelRatio, signal }, {
			captureInCanvas: () => captureFaithfully(frameId, { pixelRatio, signal }),
		});
	}, [port, captureFaithfully]);

	// Studio notes can span artboards outside the viewport. Use the same offscreen
	// delivery slot as export; only older hosts need to rasterize a live iframe.
	useEffect(() => {
		captureRef.current = (frameId) => inStudio ? captureDelivery(frameId, 2) : captureFaithfully(frameId);
		return () => {
			captureRef.current = null;
		};
	}, [captureRef, captureFaithfully, captureDelivery, inStudio]);

	const selectedIds = useMemo(() => selectedFrameIds(selection), [selection]);
	/** Export / ask act on canvas order, not on click order. */
	const orderedSelection = manifest.frames.filter((frame) => selectedIds.includes(frame.id)).sort(byCanvasOrder);
	const canCheck = !peek && storedManifest.frames.length > 0 && offscreenRasterSupported() && !!onPreviewViewport;
	const canArrangeAll = canEditLayers && tool !== "layers" && manifest.frames.length > 1;
	const frameMove = useMemo(() => canArrangeAll && (sorting || menuAnchor || moveDialog)
		? prepareFrameMove(manifest.frames, selectedIds) : null,
	[canArrangeAll, sorting, menuAnchor, moveDialog, manifest.frames, selectedIds]);
	const canMove = !!frameMove && frameMove.moving.length > 0 && frameMove.before.size > 0;
	useEffect(() => {
		if (sorting && (!canArrangeAll || (tool === "insert" && !frameMove?.moving.length))) setTool("select");
		if (moveDialog && !canMove) setMoveDialog(false);
	}, [sorting, canArrangeAll, tool, frameMove, moveDialog, canMove]);
	useEffect(() => {
		setMoveDialog(false);
		if (toolRef.current === "sort" || toolRef.current === "insert") {
			setTool("select");
			setSelection(null);
		}
	}, [session]);

	const beginSort = (next: "sort" | "insert") => {
		if (!canArrangeAll || dragRef.current || gapDragRef.current || marqueeRef.current) return;
		setMenuAnchor(null);
		setOpenNoteId(null);
		setRenamingId(null);
		setSelection(selectedIds.length && selectedIds.length < manifest.frames.length ? { kind: "frames", ids: selectedIds } : null);
		setTool(next);
		containerRef.current?.focus({ preventScroll: true });
	};
	const endSort = () => {
		setMenuAnchor(null);
		setTool("select");
		setSelection(null);
		containerRef.current?.focus({ preventScroll: true });
	};
	const openPosition = () => {
		setMenuAnchor(null);
		setMoveDialog(true);
	};
	const moveFrames = (index: number) => {
		setMenuAnchor(null);
		setMoveDialog(false);
		containerRef.current?.focus({ preventScroll: true });
		if (!frameMove || dragRef.current || gapDragRef.current || marqueeRef.current) return;
		// 保存触发的无变化扫描会按文件名重建数组，但复用未变的条目；不要因数组换引用拒绝下一次移动。
		const current = new Set(session.manifest.frames);
		if (current.size !== storedManifest.frames.length || !storedManifest.frames.every((frame) => current.has(frame))) return;
		const placements = frameMove.placements(index);
		if (!placements?.size) return;
		session.updateFramePlacements(placements, "sort");
		if (tool === "insert") setTool("select");
		setSelection(tool === "sort" ? null : { kind: "frames", ids: frameMove.moving });
		// 远距离快移后让用户看见结果；已经能看到落点时不改视角。
		const first = session.manifest.frames.find(({ id }) => id === frameMove.moving[0]);
		const size = sizeRef.current;
		const vp = viewportRef.current;
		if (first && size.width && size.height && !viewportShowsAnyFrame(vp, size, [{ ...first, height: 1 }])) {
			view.commitViewport({ zoom: vp.zoom, x: (size.width - first.width * vp.zoom) / 2 - first.x * vp.zoom,
				y: Math.max(80, (size.height - first.height * vp.zoom) / 2) - first.y * vp.zoom });
		}
	};
	const openCheck = (frameId: string): void => setCheck({ owner: session, frameId, open: true });
	const closeCheck = (): void => setCheck((current) => current ? { ...current, open: false } : null);
	const mark = !peek && selection?.kind === "dom" && selection.frameId === menuAnchor?.frameId ? parseRequiredElement(selection.payload) : null;
	const marksForMenu = mark && menuAnchor ? required.get(menuAnchor.frameId) : [];
	const markIndex = mark ? marksForMenu.findIndex((item) => item.domPath === mark.domPath && item.tag === mark.tag && item.text === mark.text) : -1;

	/**
	 * 选中集的矩形，拖 gap 期间取预览位置——工具条与手柄都靠它定位，用 manifest 里
	 * 的旧位置会让它们在拖动中原地不动。
	 */
	const arrangeItems = useMemo<ArrangeItem[]>(
		() =>
			orderedSelection.map((frame) => {
				const placement = layoutOverride?.get(frame.id);
				return {
					id: frame.id,
					x: placement?.x ?? frame.x,
					y: placement?.y ?? frame.y,
					width: frame.width,
					height: frame.height,
				};
			}),
		// biome-ignore lint/correctness/useExhaustiveDependencies: orderedSelection 每次渲染都是新数组，用它的 id 序列做依赖
		[selectedIds, manifest.frames, layoutOverride],
	);
	const grid = useMemo(() => inferGrid(arrangeItems), [arrangeItems]);
	const arrangeColumns = columnsOverride ?? grid.columns;
	const arrangeBounds = useMemo(() => boundsOf(arrangeItems), [arrangeItems]);
	const gapHandles = useMemo(() => gapBands(arrangeItems), [arrangeItems]);

	// 选中集变了，上一次选的列数就不再适用（frame 数量都不一样了）。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 只按选中集变化重置
	useEffect(() => setColumnsOverride(null), [selectedIds]);

	/** 按给定列数重排选中集：顺序与间距沿用当前推断，起点钉在原包围盒左上角。 */
	const applyArrange = useCallback(
		(columns: number): void => {
			if (!arrangeBounds || arrangeItems.length < 2) return;
			const spec: GridSpec = { ...grid, columns: Math.max(1, columns) };
			const placements = layoutGrid(arrangeItems, spec, arrangeBounds);
			session.updateFramePlacements(placements, "arrange");
		},
		[arrangeBounds, arrangeItems, grid, session],
	);

	const handlePickColumns = useCallback(
		(columns: number): void => {
			setColumnsOverride(columns);
			applyArrange(columns);
		},
		[applyArrange],
	);

	// 画面外的画框可能没有挂载。按整份显示几何排版，只保存坐标，不把展开高度写回设计尺寸。
	const handleArrangeAll = (): void => {
		if (!canArrangeAll || dragRef.current || gapDragRef.current || marqueeRef.current) return;
		const size = {
			width: sizeRef.current.width || containerRef.current?.clientWidth || 0,
			height: sizeRef.current.height || containerRef.current?.clientHeight || 0,
		};
		const layout = arrangeAllFrames(manifest.frames, size);
		if (!layout) return;
		const overview = fitViewport(layout.bounds, size, OVERVIEW_PADDING);
		if (!overview) return;
		setMenuAnchor(null);
		setSelection(null);
		setColumnsOverride(null);
		setTool("select");
		// 先更新视口，让这次坐标落盘也带上全景，立即关稿重开仍能看全。
		view.commitViewport(overview);
		session.updateFramePlacements(layout.placements, "arrange");
	};

	/**
	 * 拖某条缝改间距：横向的统一改所有列间距，纵向的改所有行间距，然后整块按网格重排。
	 *
	 * 只改被拖的那一条缝是做不到的——画布没有布局容器，后面的 frame 不会自己跟着让位，
	 * 拉宽一条缝只会让它压到下一列身上。统一间距同时也是 Figma 里拖 gap 的语义。
	 */
	const startGapDrag = useCallback(
		(band: GapBand, event: ReactPointerEvent): void => {
			if (!arrangeBounds || arrangeItems.length < 2) return;
			const spec: GridSpec = { ...grid, columns: arrangeColumns };
			gapDragRef.current = {
				band,
				startClient: band.axis === "x" ? event.clientX : event.clientY,
				startGap: band.axis === "x" ? spec.gapX : spec.gapY,
				spec,
				items: arrangeItems,
				origin: { x: arrangeBounds.x, y: arrangeBounds.y },
			};
			setActiveGap({ axis: band.axis, index: band.index });
			(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		},
		[arrangeBounds, arrangeItems, arrangeColumns, grid],
	);

	// 拖 gap 的移动与收尾挂在 window 上：手柄本身会随着重排跑掉，指针很容易脱离它。
	useEffect(() => {
		const onMove = (event: PointerEvent): void => {
			const drag = gapDragRef.current;
			if (!drag) return;
			const client = drag.band.axis === "x" ? event.clientX : event.clientY;
			const next = Math.max(0, Math.round(drag.startGap + (client - drag.startClient) / viewportRef.current.zoom));
			const spec: GridSpec =
				drag.band.axis === "x" ? { ...drag.spec, gapX: next } : { ...drag.spec, gapY: next };
			setLayoutOverride(layoutGrid(drag.items, spec, drag.origin));
		};
		const onUp = (): void => {
			if (!gapDragRef.current) return;
			gapDragRef.current = null;
			setActiveGap(null);
			const placements = layoutOverrideRef.current;
			setLayoutOverride(null);
			if (placements) session.updateFramePlacements(placements, "arrange");
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
		return () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
		};
	}, [session]);

	/**
	 * 追问徽标与备注面板共用同一套会话闸口：能发消息就直接发，发不了（agent 在跑、
	 * 没有活跃会话、会话不在这个 workspace）就落一条备注。
	 */
	const { blocked, blockedReason } = useNotesHandoff(cwd);
	const checkpointAllowed = useRef(false);
	checkpointAllowed.current = inStudio && !peek && !peekBusy && !moonvyUpdateOpen && !gitSync.blockEdits && blocked !== "streaming";
	useEffect(() => {
		if (!inStudio) return;
		const ctx = getPluginCtx();
		const checkpoint = studioCheckpoints(() => checkpointAllowed.current, async () => {
			await session.waitForEdits();
			if (!checkpointAllowed.current || await readPeekState(ctx, session.dirPath)) return;
			if (checkpointAllowed.current && await commitHistory(ctx,session.dirPath,t("studio.checkpoint"))) notifyHistoryChanged(session.dirPath);
		});
		const handle = session.on((change) => {
			if (change === "history" && checkpointAllowed.current && (session.undoHistory.canUndo || session.undoHistory.canRedo)) checkpoint.touch();
		});
		// Native close destroys the renderer. Commit the focused field and drain the last writes first.
		let closing = false;
		let disposed = false;
		let allowClose = false;
		const pending = () => session.isSaving || session.saveState === 'failed' || notes.isSaving || checkpoint.pending;
		const beforeUnload = (event: BeforeUnloadEvent) => {
			if (allowClose) return;
			const focus = document.activeElement;
			if (focus instanceof HTMLElement && focus.closest('[data-studio-inspector], [data-layer-panel], [data-layer-surface]')) focus.blur();
			if (!closing && !pending()) return;
			event.preventDefault();
			event.returnValue = false;
			if (closing) return;
			closing = true;
			void (async () => {
				await session.waitForEdits();
				await Promise.all([notes.flush(), checkpoint.flush()]);
				if (disposed) return;
				closing = false;
				if (session.saveState === 'failed') {
					notify({ message: t('mockup.save.failed'), variant: 'error' });
					return;
				}
				if (pending()) return;
				allowClose = true;
				window.close();
			})();
		};
		window.addEventListener('beforeunload', beforeUnload);
		return () => {
			disposed = true;
			window.removeEventListener('beforeunload', beforeUnload);
			handle.dispose();
			void checkpoint.flush();
		};
	}, [inStudio,session,notes,t]);
	const sendImplementToCodebase = useImplementHandoff(cwd);
	const frameAssets = useFrameAssets(session, cwd, {
		canSendPrompt: !blockedReason && !peek && !suspended,
		canImportAsset: !peek && !suspended,
	});

	/**
	 * 备注自动派活：只要会话空闲，落下的备注就自己交给 agent。用户不必再去点「让
	 * Vetta 处理」——那个按钮退居兜底。
	 */
	useNotesAutoDispatch(notes, cwd);

	// 选中变了就收起 popover：它描述的是上一次选中，留着只会发错对象。
	const layerIdentity = studioLayer?.targets?.join(";");
	useEffect(() => setAskOpen(false), [selection, layerIdentity]);

	/**
	 * 追问提交完成，收起选中：两种提交都会在选框右上角长出一个备注气泡，也就是徽标
	 * 刚才的位置，不清掉就是两个圆叠在一起。要补充的话点那个气泡在 thread 里追加，
	 * 补充的内容还能跟原请求归在同一条线上。
	 */
	const handleAskSubmitted = useCallback((): void => {
		setAskOpen(false);
		setSelection(null);
		// 追问落的就是一条备注：刚提交完却看不到它，等于什么都没发生。
		showNotes();
	}, [showNotes]);

	/** 打开渲染图工作台。当前选中集先放进渲染区；没选中就是空工作台。 */
	const openExport = (): void => {
		requestMockupExport({
			session,
			initialFrameIds: orderedSelection.map((frame) => frame.id),
			cachedImage,
			capture: captureDelivery,
		});
	};

	/** 下载素材用的整帧截图（含视口外的滚动空间），见 materials/capture-material。 */
	const captureFrameMaterial = useCallback(
		(frame: VetdFrameEntry, format: MaterialFormat): Promise<FullFrameImage> =>
			captureMaterial(
				{
					port,
					frame,
					captureInCanvas: (frameId) => captureFaithfully(frameId, { pixelRatio: COPY_PIXEL_RATIO }),
				},
				format,
			),
		[port, captureFaithfully],
	);

	/** 「下载素材」的四个动作：范围（选中 / 全部）按画布顺序，形态（图片 / PDF）交给导出器。 */
	const runMaterialExport = (action: MaterialAction): void => {
		if (materialProgress) return;
		const scope = action.startsWith("selected") ? orderedSelection : [...manifest.frames].sort(byCanvasOrder);
		if (scope.length === 0) return;
		const byId = new Map(scope.map((frame) => [frame.id, frame]));
		const frames: MaterialFrame[] = scope.map((frame) => ({ id: frame.id, title: frame.title || frame.id }));
		setMaterialProgress({ done: 0, total: frames.length });
		void (async () => {
			try {
				const path = await exportMaterials({
					designName: session.name,
					frames,
					kind: action.endsWith("pdf") ? "pdf" : "images",
					capture: (frame, format) => {
						const entry = byId.get(frame.id);
						if (!entry) throw new Error(`frame not on canvas: ${frame.id}`);
						return captureFrameMaterial(entry, format);
					},
					saveAs: (fileName, base64, options) => getPluginCtx().fs.saveAs(fileName, base64, "base64", options),
					saveTitle: t("canvas.download.save.title"),
					onProgress: (done, total) => setMaterialProgress({ done, total }),
				});
				// 用户在另存为对话框里取消：什么都没写盘，也不需要提示。
				if (path !== null) {
					notify({ message: t("canvas.download.done", { path }), variant: "success", durationMs: 6000 });
				}
			} catch (error) {
				notify({ message: t("canvas.download.failed"), error });
			} finally {
				setMaterialProgress(null);
			}
		})();
	};

	/** 菜单「复制为图片」：按 2 倍截一张，走宿主原生剪贴板。 */
	const copyFrameImage = (frameId: string, full = false): void => {
		setMenuAnchor(null);
		void (async () => {
			try {
				const frame = session.manifest.frames.find((entry) => entry.id === frameId);
				if (!frame) throw new Error(`frame not on canvas: ${frameId}`);
				await copyCapturedImage({
					port, frame, pixelRatio: COPY_PIXEL_RATIO,
					captureInCanvas: (id) => captureFaithfully(id, { pixelRatio: COPY_PIXEL_RATIO }),
				}, full || frame.expanded ? "full" : "viewport");
				notify({ message: t("canvas.frame.copyImage.done"), variant: "success", durationMs: 3000 });
			} catch (error) {
				notify({ message: t("canvas.frame.copyImage.failed"), error });
			}
		})();
	};

	/** 提交重命名。空标题/没改动由 session 自行忽略，这里只管收编辑态。 */
	const commitRename = useCallback(
		(frameId: string, title: string): void => {
			setRenamingId(null);
			void session.renameFrame(frameId, title).catch((error: unknown) => {
				notify({ message: t("canvas.frame.rename.failed"), error });
			});
		},
		[session, t],
	);

	const startRename = useCallback((frameId: string): void => {
		setMenuAnchor(null);
		setSelection({ kind: "frames", ids: [frameId] });
		setRenamingId(frameId);
	}, []);

	const cancelRename = useCallback((): void => setRenamingId(null), []);

	const deleteFrame = (frameId: string): void => {
		setDeletingId(null);
		if (renamingId === frameId) setRenamingId(null);
		setSelection((current) => {
			const ids = selectedFrameIds(current).filter((id) => id !== frameId);
			return ids.length > 0 ? { kind: "frames", ids } : null;
		});
		void session.deleteFrame(frameId).catch((error: unknown) => {
			notify({ message: t("canvas.frame.delete.failed"), error });
		});
	};

	const deletingFrame = deletingId ? manifest.frames.find((frame) => frame.id === deletingId) : undefined;

	const creation = useStudioCreation({enabled:inStudio && canEditLayers && tool==='select' && !panActive,active:activeFrameId,
		frames:canvasFrames,view,snap:options.snap,select:selectFrame});
	const drawing = !!creation.tool;
	const frameInteractive = tool === "select" && !panActive && !drawing && (!studio || canEditLayers);
	useLayoutEffect(() => {
		const press = studioPress.current;
		if (!press || (inStudio && frameInteractive && selectedIds.includes(press.at.frameId))) return;
		if (!press.released) commitDrag("cancel");
		else {
			studioPress.current = null;
			setPick(undefined);
		}
	}, [inStudio, frameInteractive, selectedIds, commitDrag]);
	const cursor = panActive ? "grab" : creation.tool === "text" ? "text" : drawing || tool === "frame" || tool === "note" ? "crosshair" : "default";

	/**
	 * 整理相关的浮层出不出。拖动/改尺寸期间收起来：那时选区每帧都在动，工具条跟着
	 * 抖不说，gap 手柄还会去抢正在拖拽的指针。
	 */
	const arrangeActive =
		selectedIds.length >= 2 && tool === "select" && !panActive && moveDelta === null && resizeRect === null;

	/**
	 * 追问徽标出不出。抗噪条件与整理工具条同源：拖动/改尺寸/平移期间选框每帧都在动，
	 * 徽标跟着抖不说，还会去抢正在进行的指针。
	 */
	const askActive =
		selectedIds.length === 1 &&
		(!studioLayer || (studioLayer.targets?.length ?? 1) === 1) &&
		(!inStudio || (!layerBusy && !drawing && !view.interacting && !renamingId && canEditLayers)) &&
		tool === "select" &&
		!panActive &&
		!suspended &&
		moveDelta === null &&
		resizeRect === null;

	// 徽标都不在了就别留一个悬空的 popover。
	useEffect(() => {
		if (!askActive) setAskOpen(false);
	}, [askActive]);

	/** Frame Menu 挂在哪个 frame 上：单独选中的那一个（选中的是它里面的元素也算）。 */
	const menuFrameId = selectedIds.length === 1 ? selectedIds[0] : null;
	/** Frame Menu 按钮下方的挂载点，追问 popover 经 portal 挂进去。 */
	const [menuSlot, setMenuSlot] = useState<{ frameId: string; element: HTMLElement } | null>(null);
	const handleMenuSlot = useCallback((frameId: string, element: HTMLElement | null): void => {
		setMenuSlot((current) => {
			if (element) return current?.element === element ? current : { frameId, element };
			return current?.frameId === frameId ? null : current;
		});
	}, []);
	/**
	 * 「改尺寸」模式：Frame Menu 的尺寸胶囊把 Frame 工具切出来、底部面板弹起，这里记着改的是哪个
	 * frame。面板里选预设就改它而不是新建——新建和修改走同一块面板。离开 Frame 工具即退出。
	 */
	const [sizeTargetId, setSizeTargetId] = useState<string | null>(null);
	useEffect(() => {
		if (tool !== "frame") setSizeTargetId(null);
	}, [tool]);
	const askMode = resolveAskMode(blockedReason);
	const askInMenu = askActive && selection?.kind === "frames";
	const expandAction = menuFrameId === null ? null : expandActionOf(menuFrameId);
	/**
	 * Frame Menu 的按钮，自上而下：让 Vetta 去做、展开/收起画布高度。
	 *
	 * 「让 Vetta 去做」只在选中整个 frame 时放这里；选中的是 frame 里的元素时，徽标仍
	 * 钉在那个元素的选框上——追问的对象是它，不是整个 frame。
	 */
	const frameMenuItems = useMemo((): FrameMenuItem[] | null => {
		if (menuFrameId === null || editingLayers || inStudio) return null;
		const items: FrameMenuItem[] = [];
		if (askInMenu) {
			const frame = storedManifest.frames.find((entry) => entry.id === menuFrameId);
			const name = frame?.title || menuFrameId;
			items.push({
				key: "ask",
				variant: "hero",
				icon: <NoteIntentIcon intent={askMode} />,
				label: t(askMode === "ask" ? "canvas.ask.badge" : "canvas.ask.badge.note"),
				// 空闲：说清它要改的是哪个画框；忙：说清落下的是备注、不会打断它。
				caption: askMode === "ask" ? t("canvas.frameMenu.askCaption", { name }) : t("canvas.ask.note.hint"),
				active: askOpen,
				onSelect: () => setAskOpen((open) => !open),
			});
		}
		if (canEditLayers && tool === "select") {
			items.push({ key: "layers", icon: <Layers className="size-3.5" aria-hidden />, label: t("layer.edit"), onSelect: () => changeTool("layers") });
		}
		const sizeFrame = storedManifest.frames.find((entry) => entry.id === menuFrameId);
		if (sizeFrame) {
			items.push({
				key: "size",
				icon: sizeIcon,
				label: formatSize(sizeFrame),
				hint: t("canvas.frameMenu.sizeHint"),
				active: tool === "frame" && sizeTargetId === menuFrameId,
				onSelect: () => {
					setAskOpen(false);
					if (tool === "frame" && sizeTargetId === menuFrameId) {
						setTool("select");
						return;
					}
					setSizeTargetId(menuFrameId);
					setTool("frame");
				},
			});
		}
		if (expandAction !== null) {
			items.push({
				key: "expand",
				icon: frameMenuIcons[expandAction],
				label: t(expandAction === "expand" ? "canvas.frameMenu.expand" : "canvas.frameMenu.collapse"),
				hint: t(expandAction === "expand" ? "canvas.frameMenu.expandHint" : "canvas.frameMenu.collapseHint"),
				onSelect: () => toggleExpanded(menuFrameId),
			});
		}
		return items;
	}, [menuFrameId, askInMenu, askMode, askOpen, tool, sizeTargetId, storedManifest.frames, expandAction, toggleExpanded, t, canEditLayers, editingLayers, changeTool, inStudio]);

	const sizeTargetFrame =
		sizeTargetId === null ? null : (storedManifest.frames.find((entry) => entry.id === sizeTargetId) ?? null);
	const sizeTarget = sizeTargetFrame
		? { name: sizeTargetFrame.title || sizeTargetFrame.id, size: { width: sizeTargetFrame.width, height: sizeTargetFrame.height } }
		: null;

	/** 改选中 frame 的尺寸：左上角不动，展开态一并收起（展开高度对新尺寸已经没有意义）。 */
	const applySize = useCallback(
		(frameId: string, size: { width: number; height: number }, radius: number): void => {
			const frame = session.manifest.frames.find((entry) => entry.id === frameId);
			if (!frame) return;
			// 收起展开 + 改尺寸 + 套圆角是一次用户动作，撤销栈里只留一条。
			session.transact("size", () => {
				if (frame.expanded === true) session.setFrameExpanded(frameId, false);
				// 预设带着设备的屏幕圆角（桌面、纸张是 0）：套用预设就是「把它变成那台设备」。
				session.updateFramePlacement(frameId, { ...size, radius }, "size");
			});
			// 位图是按旧尺寸截的，不重截就是被拉伸的糊图。
			invalidateRaster(frameId);
			// 改完回到选择工具，面板收起，Frame 仍选中。
			setTool("select");
		},
		[session, invalidateRaster],
	);

	/** 底部面板选了预设：在当前视口中心（被占用则续排）新建，建完回到选择工具并选中它。 */
	const createFromPreset = useCallback(
		(size: { width: number; height: number }, radius: number): void => {
			const bounds = containerRef.current?.getBoundingClientRect();
			if (!bounds) return;
			// 底部面板盖住了视口下沿，可见区域的中心要往上让一让。
			const center = toWorld(bounds.left + bounds.width / 2, bounds.top + (bounds.height - BOTTOM_PANEL_LIFT) / 2);
			const at = placeNewFrame(size, center, session.manifest.frames, FRAME_GAP);
			setTool("select");
			void session
				.createFrame(t("canvas.newFrame.defaultTitle"), size.width, size.height, at.x, at.y, radius)
				.then((id) => setSelection({ kind: "frames", ids: [id] }))
				.catch((error: unknown) => notify({message:t("create.failed"),error}));
		},
		[containerRef, toWorld, session, t],
	);

	/**
	 * 视口裁剪：看不见的 frame 连 DOM 都不建。
	 *
	 * 位图化已经把「N 个活体 iframe」降成了「N 张 img」，但 img 一样有代价：每张
	 * 2x jpeg 解码后是 width*height*4 字节的位图，几十帧就是几百 MB，低配机上不断
	 * 被丢弃再重解码，一动就卡。屏幕外的那些根本不需要存在。
	 *
	 * 两类例外必须留着：
	 * - mounted 的（挂载窗口内、检查态、截图强制拉活的）：卸掉会连 iframe 一起卸，
	 *   bridge 注册断开，位图流水线就停在那儿了。
	 * - 选中的：选框/手柄是它「被选中」的唯一反馈，多选拖动时也要跟着动。
	 */
	const renderedFrames = useMemo(() => {
		if (!cullRect) return canvasFrames;
		return canvasFrames.filter(
			(frame) => intersects(cullRect, frame) || isMounted(frame.id) || selectedIds.includes(frame.id),
		);
	}, [canvasFrames, cullRect, isMounted, selectedIds]);

	// Chromium stops rAF in entirely clipped cross-origin iframes: ready arrives,
	// but FramePainted never does. Stage only leased, off-viewport frames at an
	// inert, transparent position. Never move the viewport or persist this placement.
	const staged = new Map<string, { x: number; y: number }>();
	if (inStudio && forced.size && !view.interacting && !moveDelta && !resizeRect && !layoutOverride && !sorting) {
		const vp = viewportRef.current;
		const size = containerRef.current ? { width: containerRef.current.clientWidth, height: containerRef.current.clientHeight } : sizeRef.current;
		for (const frame of renderedFrames) {
			if (forced.has(frame.id) && size.width && size.height && !viewportShowsAnyFrame(vp, size, [frame])) {
				staged.set(frame.id, { x: (size.width / 2 - vp.x) / vp.zoom, y: (size.height / 2 - vp.y) / vp.zoom });
			}
		}
	}

	const worldStyle = useMemo(
		() =>
			({
				transform: view.worldTransform,
				transformOrigin: "0 0",
				// frame 标题与手柄按它反向缩放。走 CSS 变量而不是 prop：否则每个 wheel
				// tick 都要重渲染全部 FrameView，而这里只是改一个元素的 style。
				"--vetd-lscale": inverseScale(viewport.zoom),
				// 刻意不加 will-change / translateZ：这一层的包围盒覆盖所有 frame，
				// 动辄上万像素，强行提升成合成层会超出 GPU 纹理上限，合成器降级后
				// 整窗口撕裂闪烁。让浏览器自己决定要不要提升。
			}) as CSSProperties,
		[view.worldTransform, viewport.zoom],
	);
	const fitStudio = (frames: readonly VetdFrameEntry[], region?: Rect, animate=false) => {
		const measured = containerRef.current;
		const size = measured?.clientWidth && measured.clientHeight ? {width: measured.clientWidth, height: measured.clientHeight} : sizeRef.current;
		const vp = fitViewport(region ?? boundsOf(frames), size, 48, region ? 2 : 1);
		if (vp) (animate ? view.flyTo : view.commitViewport)(vp);
	};
	const clearStudioLayer = () => {
		setPick(undefined);
		// Clear the selection in place: a remount would drop the measured layers' locks.
		setRestore(activeFrameId && studioLayer ? { frameId: activeFrameId, nonce: ++pickNonce.current, targets: [] } : undefined);
	};
	const locate = (id: string, additive = false, fit=true) => {
		const frame = manifestRef.current.frames.find((entry) => entry.id === id);
		if (!frame) return;
		creation.cancel();
		containerRef.current?.focus({ preventScroll: true });
		setTool("select");
		setLayerHand(false);
		if (id === activeFrameId && studioLayer) clearStudioLayer();
		selectFrame(id, additive);
		if (!additive && (fit || !viewportShowsAnyFrame(viewportRef.current,sizeRef.current,[frame]))) fitStudio([frame],undefined,fit);
	};
	const studioZoom=(action:StudioZoom,animate=false)=>{
		if(action==='fit') return fitStudio(manifest.frames);
		if(action==='focus') {
			const frame=orderedSelection[0];
			if(frame) fitStudio(orderedSelection, studioLayer ? {...studioLayer.box,x:frame.x+studioLayer.box.x,y:frame.y+studioLayer.box.y}:undefined,animate);
			return;
		}
		if(typeof action!=='number') return view.zoomBy(action==='zoomIn'?1:-1);
		const size=containerRef.current;
		view.commitViewport(zoomAround(viewportRef.current,action,(size?.clientWidth||sizeRef.current.width)/2,(size?.clientHeight||sizeRef.current.height)/2));
	};
	const chooseStudio=(next: StudioTool)=>{
		containerRef.current?.focus({preventScroll:true});
		setLayerHand(false);
		setMenuAnchor(null);
		setPick(undefined);
		setRestore(undefined);
		creation.cancel();
		if(next==='rect'||next==='ellipse'||next==='line'||next==='text') {
			changeTool('select');creation.choose(next);return;
		}
		changeTool(next);
	};
	const prepareAsset=(icon:boolean)=>{
		chooseStudio('select');
		return creation.prepare(icon);
	};
	const inspectorRequest=(key:'cropRequest'|'layoutRequest')=>{
		if (!studio?.right) studio?.toggle?.('right');
		// Mount a previously collapsed inspector before asking it to focus the section.
		requestAnimationFrame(()=>setInspectAction(old=>({...old,[key]:old[key]+1})));
	};
	const showFind = () => {
		if (!findOpen) setFindOrigin({viewport:{...viewportRef.current},ids:selectedIds,targets:studioLayer?.targets ?? []});
		setFindOpen(true);
		containerRef.current?.parentElement?.querySelector<HTMLInputElement>("[data-document-find] input")?.select();
	};
	const studioKey = (event: ReactKeyboardEvent) => {
		if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 || suspended) return;
		const target = event.target;
		if (!(target instanceof Element) || target.closest('[role=dialog], [role=menu], [data-layer-menu]')) return;
		const editing = !!target.closest('input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]');
		const consume = () => { event.preventDefault(); event.stopPropagation(); };
		if (event.key === "Escape") {
			const owner = studioEscape({ popup: !!(askOpen || menuAnchor || noteDraft || openNoteId || historyOpen), find: findOpen,
				editing, tool: tool !== "select" || drawing || layerHand, layer: !!studioLayer, frame: !!selection });
			if (owner === "popup") {
				if (askOpen) setAskOpen(false);
				else if (menuAnchor) setMenuAnchor(null);
				else if (noteDraft) setNoteDraft(null);
				else if (openNoteId) setOpenNoteId(null);
				else setHistoryOpen(false);
			} else if (owner === "find") setFindOpen(false);
			else if (owner === "tool" && !sorting) chooseStudio('select');
			else if (owner === "frame") setSelection(null);
			else return;
			consume(); containerRef.current?.focus({ preventScroll: true }); return;
		}
		const action = studioShortcut(event.nativeEvent, editing);
		if (!editing && !event.metaKey && !event.ctrlKey && !event.altKey && event.shiftKey && event.key.toLowerCase()==='a' && !studioLayer && editedFrame) {
			consume(); if (!event.repeat) inspectorRequest('layoutRequest');return;
		}
		switch (action) {
			case "ask": if (askActive) setAskOpen(true); break;
			case "find": showFind(); break;
			case "notes": onToggleNotes(); break;
			case 'fit':case 'focus':case 'zoomIn':case 'zoomOut':studioZoom(action);break;
			case 'actual':studioZoom(1);break;
			case 'icon':if(canEditLayers)prepareAsset(true);break;
			case 'hand':case 'select': chooseStudio(action);break;
			case 'frame':case 'note':case 'rect':case 'ellipse':case 'line':case 'text':if(canEditLayers)chooseStudio(action);break;
			default: return;
		}
		consume();
	};
	const studioPoint = (event: ReactMouseEvent) => {
		if (!inStudio || !frameInteractive || !(event.target instanceof Element) || !event.target.closest("[data-frame-hit]")) return;
		const frameId = event.target.closest<HTMLElement>("[data-vetd-frame]")?.dataset.vetdFrame;
		const frame = manifestRef.current.frames.find((entry) => entry.id === frameId);
		if (!frame) return;
		const at = toWorld(event.clientX, event.clientY);
		return {frameId: frame.id, x: at.x - frame.x, y: at.y - frame.y};
	};
	const pickStudio = (event: ReactMouseEvent, enter = false) => {
		const previous = studioPress.current;
		studioPress.current = null;
		if (!frameInteractive || event.button !== 0 || event.shiftKey) return;
		if (!enter && event.target instanceof Element && event.target.closest("[data-frame-title]")) {
			clearStudioLayer();
			return;
		}
		const at = studioPoint(event);
		if (!at) return;
		const deep = event.metaKey || event.ctrlKey;
		if (enter) {
			// Only a native dblclick after two clean body presses may enter a cold
			// board. A mounted surface handles its own double click instead.
			if (deep || !previous?.released || !previous.repeated || previous.at.frameId !== at.frameId) return;
		} else if (!deep) {
			// Selection precedes the cold surface. Until it mounts, the latest clean
			// press wins; an already mounted empty surface passes through to frame drag.
			if (activeFrameId === at.frameId && worldRef.current?.querySelector("[data-layer-surface]")) {
				setPick(undefined);
				return;
			}
			studioPress.current = {
				at, released: false,
				repeated: !!previous?.released && previous.at.frameId === at.frameId,
			};
			return;
		}
		event.preventDefault(); event.stopPropagation();
		containerRef.current?.focus({ preventScroll: true });
		sendStudioPick(at, enter ? "enter" : "deep");
	};
	const [hovered, setHovered] = useState<{ frameId: string; payload: SelectedElementPayload } | null>(null);
	const [hoverAt, setHoverAt] = useState<{ frameId: string; x: number; y: number } | null>(null);
	const hoverInput = useFrameInput(setHoverAt);
	useEffect(() => {
		if (!inStudio) return;
		const release = () => { hoverInput.cancel(); setHoverAt(null); };
		const up = (event: KeyboardEvent) => { if (!event.metaKey && !event.ctrlKey) release(); };
		window.addEventListener("keyup", up);
		window.addEventListener("blur", release);
		return () => { window.removeEventListener("keyup", up); window.removeEventListener("blur", release); };
	}, [inStudio, hoverInput]);
	useEffect(() => {
		if (!hoverAt || panActive || suspended || tool !== "select" || !inStudio) { setHovered(null); return; }
		let stale = false;
		const { frameId, x, y } = hoverAt;
		const timer = window.setTimeout(() => {
			void runLive(frameId, async () => {
				if (stale) return;
				const payload = await bridge.resolveElement(frameId, { x, y });
				if (!stale) setHovered(payload ? { frameId, payload } : null);
			}).catch(() => { if (!stale) setHovered(null); });
		}, frameId === activeFrameId ? 0 : 65);
		return () => { stale = true; window.clearTimeout(timer); };
	}, [hoverAt, activeFrameId, panActive, suspended, tool, inStudio, bridge, runLive]);
	const hoverFrame = hovered && hoverAt?.frameId === hovered.frameId ? manifest.frames.find((entry) => entry.id === hovered.frameId) : null;
	const focusCanvas = () => containerRef.current?.focus({preventScroll:true});
	const quickExport = inStudio && !suspended && orderedSelection.length === 1 && (studioLayer?.targets?.length ?? 1) === 1
		? <QuickExportSection frame={orderedSelection[0]} session={session} box={studioLayer?.box} capture={captureDelivery}/> : undefined;
	const studioHost: StudioLayerHost | undefined = studioEditing ? {
		quickExport: studioLayer ? quickExport : undefined,
		left: leftSlot, right: rightSlot, snap: options.snap,
		layers:creation.layers,command:creation.command?.frameId===activeFrameId?creation.command:undefined,
		onCommandDone:()=>creation.cancel(),onCapabilities:setLayerActions,onFit:box=>fitStudio([],box,true),
		// If a second body press beats the cold editor, do not replay the first
		// point while the user may already be dragging the board.
		pick: !pressHold && pick && pick.frameId === activeFrameId ? pick.point : undefined,
		restore: restore?.frameId === activeFrameId && (!restore.owner || restore.owner === session) ? restore : undefined,
		onRestoreDone: nonce => setRestore(current => current?.nonce === nonce ? undefined : current),
		onSelection: setLayerTarget, onAsk: () => setAskOpen(true), onBusyChange: setLayerBusy,
	} : undefined;

	const corner: CanvasCornerActionsProps = {
		titleSlot, offsetTop:peek?PEEK_BANNER_HEIGHT:0,historyOpen,density:density.corner,
		gitSync:gitSync.status && !peek && !peekBusy && !suspended && !moonvyUpdateOpen ? {
			status:gitSync.status,busy:gitSync.busy,onOpen:()=>{
				if(editingLayers)changeTool('select');
				gitSync.open(resetForReload);
			},
		}:undefined,
		sort:canArrangeAll ? {active:sorting,onToggle:sorting?endSort:()=>beginSort('sort')}:undefined,
		onArrangeAll:canArrangeAll&&!sorting?handleArrangeAll:undefined,
		onExport:openExport,
		materials:{selectedCount:orderedSelection.length,totalCount:manifest.frames.length,progress:materialProgress,onPick:runMaterialExport},
		implement:inStudio?undefined:{
			selectedCount:orderedSelection.length,totalCount:manifest.frames.length,disabledReason:blockedReason,
			onImplement:()=>sendImplementToCodebase({dirPath:session.dirPath,frames:[...manifest.frames].sort(byCanvasOrder),selectedIds:orderedSelection.map(f=>f.id)},
				{sent:count=>t('canvas.implement.sent',{count}),queued:()=>t('canvas.implement.queued'),failed:()=>t('canvas.implement.failed')}),
		},
		moonvyUpdate:isMoonvyBundle&&!peek?{onOpen:()=>{
			if(editingLayers)setTool('select');
			void session.waitForEdits().then(()=>setMoonvyUpdateOpen(true));
		}}:undefined,
		trailing:modeToggle,
		responsiveCheck:!inStudio&&canCheck?{open:check?.owner===session&&check.open,onOpen:()=>{
			const id=orderedSelection.length===1?orderedSelection[0]?.id:checkFrame?.id??homeFrameId(storedManifest.frames.map(f=>f.id).sort());
			if(id)openCheck(id);
		}}:undefined,
		onToggleHistory:()=>{if(editingLayers)setTool('select');setHistoryOpen(open=>!open);},
	};
	const canvas = (
		<div
			ref={containerRef}
			data-studio-surface={studio?'':undefined}
			inert={gitSync.blockEdits}
			data-layer-backdrop={editedFrame && !panActive ? "" : undefined}
			// select-none：画布外壳（frame 标题、尺寸标注等）不参与文本选择，
			// 否则拖动平移会把它们刷成蓝色高亮，看着像选中了 frame。
			// overflow-clip：画布只通过 world transform 平移。hidden 仍允许浏览器滚动
			// 容器来显示焦点/后代，从而把不在 world 内的工具栏也一起推走。
			// vetd-interacting：缩放/平移进行中把画布拍平，见 style.css 的同名段落。
			className={`relative h-full w-full select-none overflow-clip outline-none vetd-canvas-bg ${
				view.interacting ? "vetd-interacting" : ""
			}`}
			style={{ cursor, ...(studio ? {
				backgroundColor: options.background || undefined,
				backgroundImage: options.grid === 'none' ? 'none' : options.grid === 'pixels' ? 'linear-gradient(to right, var(--vetd-grid-dot) 1px, transparent 1px),linear-gradient(to bottom, var(--vetd-grid-dot) 1px, transparent 1px)' : undefined,
				backgroundSize: options.grid === 'pixels' ? `${Math.max(1,viewport.zoom*8)}px ${Math.max(1,viewport.zoom*8)}px` : undefined,
			} : {}) }}
			tabIndex={-1}
			role="application"
			// 画布是自己的操作面，任何位置都不弹浏览器原生菜单；frame 上的右键由
			// FrameView 拦截并上报（它会 stopPropagation，到不了这里）。
			onContextMenuCapture={studio && frameInteractive && activeFrameId && !studioLayer ? (event) => {
				// The surface now takes left presses before a layer is selected. A right
				// press still belongs to the frame, just as it did on data-frame-hit.
				if (!(event.target instanceof Element) || !event.target.closest("[data-layer-surface]")) return;
				event.preventDefault();
				event.stopPropagation();
				openFrameMenu(activeFrameId, event.clientX, event.clientY);
			} : undefined}
			onContextMenu={(event) => {
				event.preventDefault();
				setMenuAnchor(null);
			}}
			onPointerDownCapture={studio ? (e) => { hoverInput.cancel(); setHoverAt(null); if (!creation.press(e)) pickStudio(e); } : undefined}
			onDoubleClickCapture={studio && !drawing ? (e) => pickStudio(e, true) : undefined}
			onPointerMoveCapture={studio ? (e) => { if (!creation.drag(e) && !e.buttons) hoverInput.push((e.metaKey || e.ctrlKey) ? studioPoint(e) ?? null : null); } : undefined}
			onPointerUpCapture={studio ? (e)=>creation.drag(e,true):undefined}
			onLostPointerCaptureCapture={studio ? creation.lost:undefined}
			onPointerCancelCapture={studio ? creation.lost:undefined}
			onPointerLeave={studio ? () => { hoverInput.cancel(); setHoverAt(null); } : undefined}
			onPointerDown={onBackgroundPointerDown}
			onPointerMove={onBackgroundPointerMove}
			onPointerUp={onBackgroundPointerUp}
			onLostPointerCapture={(event) => { if (event.target === event.currentTarget) view.endPan(event.pointerId); }}
			onPointerCancel={(event) => {
				if (view.endPan(event.pointerId) || marqueeRef.current?.pointerId !== event.pointerId) return;
				marqueeInput.cancel();
				marqueeRef.current = null;
				marqueeLatest.current = null;
				setMarquee(null);
				setSnapView(null);
				updateRasterInteraction(false);
			}}
		>
			{(!studio || options.grid === 'dots') && <CanvasDotGlow />}
			<div ref={worldRef} data-layer-backdrop={editedFrame && !panActive ? "" : undefined} className="absolute left-0 top-0" style={worldStyle}>
				{renderedFrames.map((frame) => (
					<FrameView
						key={frame.id}
						frame={frame}
						port={port}
						getZoom={getZoom}
						bridge={bridge}
						studio={inStudio}
						selected={!sorting && !studioLayer && !drawing && selectedIds.includes(frame.id)}
						referenceOpacity={staged.has(frame.id) ? 0 : !studio && editedFrame && editedFrame.id !== frame.id ? references ? 0.2 : 0 : undefined}
						entered={inspectFrameId === frame.id}
						interactive={frameInteractive}
						resizable={selectedIds.length === 1 && !editingLayers && !studioLayer && !drawing && (!studio || canEditLayers)}
						menuItems={frame.id === menuFrameId ? frameMenuItems : null}
						onMenuSlot={handleMenuSlot}
						mounted={isMounted(frame.id)}
						live={isLive(frame.id)}
						parked={isParked(frame.id)}
						rasters={rasters}
						reloadNonce={reloadNonceOf(frame.id)}
						paintTick={paintTicks.get(frame.id) ?? 0}
						moveDelta={dragRef.current?.origins.has(frame.id) ? moveDelta : null}
						resizeRect={resizeRect?.frameId === frame.id ? resizeRect.rect : null}
						placement={staged.get(frame.id) ?? layoutOverride?.get(frame.id) ?? null}
						activity={activity.get(frame.id)}
						buildError={frameErrors.get(frame.id) ?? null}
						renaming={renamingId === frame.id}
						onRenameStart={startRename}
						onRenameCommit={commitRename}
						onRenameCancel={cancelRename}
						onSelect={selectFrame}
						onContextMenu={openFrameMenu}
						onDragStart={beginDrag}
						onDragDelta={handleDragDelta}
						onDragEnd={commitDrag}
						onRadiusCommit={commitRadius}
					/>
				))}
				{hoverFrame && hovered && <div className="pointer-events-none absolute z-30" data-studio-hover=""
					style={{...hovered.payload.rect,left:hoverFrame.x+hovered.payload.rect.x,top:hoverFrame.y+hovered.payload.rect.y,outline:'calc(1.5px * var(--vetd-lscale)) solid var(--vetd-selected)'}}>
					<span className="absolute bottom-full left-0 origin-bottom-left whitespace-nowrap rounded-sm bg-popover px-1 text-xs text-foreground" style={{transform:'scale(var(--vetd-lscale))'}}>{hovered.payload.tag} · {Math.round(hovered.payload.rect.width)} × {Math.round(hovered.payload.rect.height)}</span>
				</div>}
				{sorting && frameMove && !panActive ? (
					<FrameSortSurface move={frameMove} visible={renderedFrames} zoom={viewport.zoom} onMove={moveFrames} onMenu={openFrameMenu}
						onPick={(id) => {
							containerRef.current?.focus({ preventScroll: true });
							selectFrame(id, true);
						}} />
				) : null}
				{marquee ? (
					<div
						className="absolute border border-[var(--vetd-selected)] vetd-marquee-fill"
						style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }}
					/>
				) : null}
				{creation.overlay}
				{snapView ? <SnapGuides {...snapView} studio={inStudio} scale={1 / viewport.zoom} /> : null}
				<NotesLayer
					store={notes}
					frames={canvasFrames}
					interactive={(tool === "select" || tool === "note") && !panActive && !suspended}
					visible={notesVisible && (!editedFrame || !!studio) && !sorting}
					draft={noteDraft}
					blockedReason={blockedReason}
					onDraftClose={closeNoteDraft}
					openNoteId={openNoteId}
					onOpenNote={setOpenNoteId}
					getZoom={getZoom}
				/>
				{/* 选框右上角的追问徽标：单选（一个画框、或画框里的一个元素）时才有。 */}
				<SelectionAskBadge
					studio={studio ? {...viewport,...sizeRef.current} : undefined}
					notes={notes}
					selection={askSelection}
					frames={canvasFrames}
					visible={askActive}
					blockedReason={blockedReason}
					open={askOpen}
					onOpenChange={setAskOpen}
					onSubmitted={handleAskSubmitted}
					frameMenuSlot={menuSlot !== null && menuSlot.frameId === menuFrameId ? menuSlot.element : null}
				/>
				{/* 整理工具条与 gap 手柄：多选且不在拖动/缩放中才出，免得跟正在进行的操作抢指针。 */}
				{arrangeActive && arrangeBounds ? (
					<>
						<GapHandles
							bands={gapHandles}
							scale={1 / viewport.zoom}
							active={activeGap}
							onDragStart={startGapDrag}
						/>
						<ArrangeToolbar
							bounds={arrangeBounds}
							columns={arrangeColumns}
							count={arrangeItems.length}
							onTidy={() => applyArrange(arrangeColumns)}
							onColumns={handlePickColumns}
						/>
					</>
				) : null}
			</div>

			{/* 零 frame 引导：新建的设计稿不预置任何画框（不替用户押尺寸和品类），
			    所以画布第一眼是空的——把两条出路指出来。pointer-events-none：
			    别挡住用 Frame 工具在这片区域拖框。 */}
			{manifest.frames.length === 0 ? (
				<div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
					<svg
						viewBox="0 0 24 24"
						className="size-8 text-muted-foreground opacity-50"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
						strokeDasharray="3 3"
						aria-hidden
					>
						<rect x="3" y="3" width="18" height="18" rx="2" />
					</svg>
					<span className="text-sm font-medium text-foreground">{t("canvas.frames.empty.title")}</span>
					<p className="max-w-64 text-xs text-muted-foreground">{t("canvas.frames.empty.desc")}</p>
				</div>
			) : null}

			{/* Pan shield: 托手工具或按住空格时，盖住所有 frame 接管拖动（Figma 行为），
			    frame 内起手也只平移、不选中。 */}
			{panActive ? <div className="absolute inset-0 z-10" style={{ cursor: "grab" }} /> : null}

			<input
				ref={frameAssets.fileInput}
				type="file"
				hidden
				aria-label={t("canvas.assets.upload")}
				accept={FRAME_ASSET_ACCEPT}
				onChange={(event) => frameAssets.useFile(event.currentTarget.files?.[0])}
			/>
			{(editingLayers || studioEditing) && (editedFrame ? (
				<Suspense fallback={null}>
					<LayerEditor studio={studioHost} key={`${session.vetdPath}:${port}:${editedFrame.id}`} locks={layerLocks} frame={canvasFrames.find((f) => f.id === editedFrame.id) ?? editedFrame}
						expandAction={expandActionOf(editedFrame.id)} onToggleExpanded={toggleExpanded}
						onEditShared={(anchor, instruction) => {
							notes.addNote(anchor, `${t("layer.sharedInstruction")}\n${instruction}`);
							showNotes();
						}}
						handActive={layerHand} onHandChange={setLayerHand} onEditStart={invalidateRaster}
						paintTick={paintTicks.get(editedFrame.id) ?? 0}
						dock={layerDock} importImage={frameAssets.canImportAsset ? frameAssets.importLayerImage : undefined} fitRef={fitLayerFrame}
						frames={manifest.frames} onFrame={(id) => selectFrame(id, false)} references={references} onReferences={setReferences}
						session={session} bridge={bridge} view={view} revision={layerRevision} panActive={panActive} onClose={() => studio ? setSelection(null) : setTool("select")} />
				</Suspense>
			) : (
				<div className="pointer-events-none absolute bottom-20 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-full border border-border bg-popover px-3 py-1.5 text-xs text-foreground shadow-sm">{t("layer.pickFrame")}</div>
			))}
			{sorting && menuAnchor ? (
				<div data-sort-menu-shield="" className="absolute inset-0 z-50"
					onPointerDown={(event) => event.stopPropagation()}
					onClick={() => setMenuAnchor(null)} />
			) : null}
			{menuAnchor ? (
				<FrameContextMenu
					anchor={menuAnchor}
					quickExport={studio && !studioLayer ? quickExport : undefined}
					move={canMove && frameMove && frameMove.moving.includes(menuAnchor.frameId) ? {
						onPick: () => beginSort(sorting ? tool : "insert"),
						onFirst: frameMove.canInsert(0) ? () => moveFrames(0) : undefined,
						onLast: frameMove.canInsert(frameMove.before.size) ? () => moveFrames(frameMove.before.size) : undefined,
						onPosition: openPosition,
					} : undefined}
					onRename={() => startRename(menuAnchor.frameId)}
					onCopyImage={() => copyFrameImage(menuAnchor.frameId)}
					onCopyFullImage={offscreenRasterSupported() ? () => copyFrameImage(menuAnchor.frameId, true) : undefined}
					onExportMockup={() => {
						setMenuAnchor(null);
						openExport();
					}}
					assetActions={!peek && !suspended ? {
						disabled: frameAssets.disabled,
						onFill: () => {
							setMenuAnchor(null);
							frameAssets.fill(menuAnchor.frameId);
						},
						onUpload: () => {
							setMenuAnchor(null);
							frameAssets.pickFile(menuAnchor.frameId);
						},
					} : undefined}
					requiredAction={mark && !suspended ? {
						marked: markIndex >= 0,
						onToggle: () => {
							setMenuAnchor(null);
							if (markIndex >= 0) required.set(menuAnchor.frameId, marksForMenu.filter((_, index) => index !== markIndex));
							else if (marksForMenu.length < MAX_REQUIRED) required.set(menuAnchor.frameId, [...marksForMenu, mark]);
							else { notify({ message: t("responsiveCheck.markLimit", { count: MAX_REQUIRED }) }); return; }
							notify({ variant: "success", message: t(markIndex >= 0 ? "responsiveCheck.unmarked" : "responsiveCheck.marked") });
						},
					} : undefined}
					onDelete={() => {
						setDeletingId(menuAnchor.frameId);
						setMenuAnchor(null);
					}}
					onClose={() => setMenuAnchor(null)}
				/>
			) : null}

			{/* 备注面板与备注工具是同一个状态：选中工具即弹出，切走即收起，
			    所以它没有独立的开关，关闭按钮做的也是「退回选择工具」。 */}
			{tool === "note" ? (
				<NotesDrawer
					store={notes}
					session={session}
					cwd={cwd}
					onLocate={focusNote}
					offsetTop={peek ? PEEK_BANNER_HEIGHT : 0}
					onClose={() => setTool("select")}
				/>
			) : null}

			{/* 顶部沉浸层：画布内容(底) → 这层渐隐(中) → 标题区/按钮组(顶, z-40)。
			    实心底色压住从上方滚进来的画框，按钮组落在纯色上才读得清；60px 之后
			    完全透明，不影响看稿。pointer-events-none：它只是一层画面。 */}
			{!studio && <div aria-hidden className="pointer-events-none absolute inset-x-0 z-30 h-[60px] bg-gradient-to-b from-background to-transparent"
				style={{ top: peek ? PEEK_BANNER_HEIGHT : 0 }} />}

			{!studio && <CanvasCornerActions {...corner}/>}

			{peek ? (
				<PeekBanner
					title={peek.title}
					busy={peekBusy}
					onExit={() => {
						void runPeekAction(async () => {
							await exitPeek(getPluginCtx(), session);
							setPeek(null);
							reloadAll();
						});
					}}
					onRestore={() => {
						void runPeekAction(async () => {
							// 先退出再恢复：工作区此刻装的是旧版本，直接恢复会把它当成「现场」
							// 封存下来，历史里多出一个内容等于旧版的假版本。
							await exitPeek(getPluginCtx(), session);
							await restoreDesign(getPluginCtx(), session.dirPath, { ...peek, timestamp: 0, files: [] }, { session });
							setPeek(null);
							reloadAll();
						});
					}}
				/>
			) : null}

			{historyOpen ? (
				<HistoryDrawer
					session={session}
					peekSha={peek?.sha ?? null}
					onPeek={(target: HistoryCommit) => {
						void runPeekAction(async () => {
							const state = await enterPeek(getPluginCtx(), session, target);
							if (!state) {
								// 唯一会走到这里的正常情况是「目标就是当前版本」，此时确实无事
								// 可做；但静默返回会让按钮看起来是坏的，所以说一句。
								notify({ variant: "info", message: t("history.peek.alreadyCurrent") });
								return;
							}
							setPeek(state);
							reloadAll();
						});
					}}
					onRestored={reloadAll}
					offsetTop={peek ? PEEK_BANNER_HEIGHT : 0}
					onClose={() => setHistoryOpen(false)}
				/>
			) : null}

			{/* 底部面板：选中 Frame 工具时从底部伸起，列出常见设备 / 纸张尺寸。
			    新建模式点一下在视口中心新建；改尺寸模式（从 Frame Menu 进来）点一下改选中的那个 frame。 */}
			<BottomPanel open={tool === "frame"} label={t("canvas.size.panelLabel")}>
				<FrameSizePanel
					target={sizeTarget}
					onPick={(size, radius) =>
						sizeTargetId !== null ? applySize(sizeTargetId, size, radius) : createFromPreset(size, radius)
					}
				/>
			</BottomPanel>

			{(!studio || sorting) && <ControlBar
				tool={tool}
				sortTools={sorting && frameMove ? <FrameSortTools move={frameMove} once={tool === "insert"}
					compact={density.dock !== "full"} onPosition={openPosition} onClose={endSort} /> : undefined}
				layerDock={editedFrame ? setLayerDock : undefined}
				allowLayers={canEditLayers && manifest.frames.length > 0}
				zoom={zoomSource}
				designSystemsActive={designDialogOpen}
				pendingNotes={pendingNoteCount}
				lift={tool === "frame" ? BOTTOM_PANEL_LIFT : 0}
				density={density.dock}
				history={{
					canUndo: undoState.canUndo && canEditLayers,
					canRedo: undoState.canRedo && canEditLayers,
					undoLabel: undoState.undoKind ? t(`undo.action.${undoState.undoKind}`) : null,
					redoLabel: undoState.redoKind ? t(`undo.action.${undoState.redoKind}`) : null,
					onUndo: () => void runHistory("undo"),
					onRedo: () => void runHistory("redo"),
				}}
				notesVisible={notesVisible}
				onToggleNotes={onToggleNotes}
				onToolChange={changeTool}
				onZoomDelta={view.zoomBy}
				onZoomReset={() => {
					if (editedFrame) { fitLayerFrame.current?.(); return; }
					view.commitViewport(resetZoomViewport(viewportRef.current, sizeRef.current, manifestRef.current.frames));
				}}
				onDesignSystems={() => {
					setMenuAnchor(null);
					setDesignDialogOpen((open) => !open);
				}}
			/>}

			<DesignSystemDialog
				session={session}
				open={designDialogOpen}
				onClose={() => setDesignDialogOpen(false)}
			/>
		</div>
	);

	// Portal 仍沿 React 树冒泡。弹窗与画布并列，否则画布会在 pointerdown 时捕获指针，抢走按钮的 click。
	return (
		<>
			{studio ? <ThemeTokensProvider session={session}><StudioLayerTreeProvider><StudioInspectorActionContext.Provider value={inspectAction}>
				<div data-studio-body="" className="flex h-full min-h-0 min-w-0 overflow-clip" onKeyDownCapture={studioKey}>
					{studio.top && createPortal(suspended ? <div className="flex items-center gap-2">{titleSlot}{!studio.trailing && modeToggle}</div> :
						<StudioTopBar actions={corner} files={fileActions} saveState={saveState} tool={creation.tool??tool}
							canEdit={canEditLayers} canImport={frameAssets.canImportAsset} canAsk={askActive} canUndo={undoState.canUndo} canRedo={undoState.canRedo}
							pending={pendingNoteCount} notesVisible={notesVisible} onToggleNotes={onToggleNotes} onFocus={focusCanvas}
							zoom={zoomSource} onZoom={studioZoom} options={options} onOptions={setOptions}
							layer={studioLayer ? layerActions : editedFrame ? {group:false,ungroup:false,autoLayout:true,crop:false}:undefined}
							onChange={chooseStudio} icons={creation.icons} closeIcons={creation.closeIcons} onPrepareAsset={prepareAsset}
							onInsertIcon={data=>creation.asset({type:'icon',data})} onImage={file=>creation.asset({type:'image',file})}
							onAction={action=>{
								focusCanvas();creation.cancel();
								if(action==='redo'||action==='undo')void runHistory(action);
								else if(action==='ask')setAskOpen(true);
								else if(action==='crop')inspectorRequest('cropRequest');
								else if(action==='autoLayout'&&!studioLayer)inspectorRequest('layoutRequest');
								else if(activeFrameId)creation.setCommand({type:action,frameId:activeFrameId});
							}}/>,studio.top)}
					{suspended && studio.trailing && modeToggle && createPortal(modeToggle, studio.trailing)}
					<StudioLeftRail session={session} manifest={storedManifest} selected={selectedIds} activity={activity} editable={canEditLayers}
						activeFrameId={editedFrame?.id??null} activeLayerTargets={studioLayer?.targets} variablesRequest={variablesRequest}
						sourceRevision={treeRevision} onOpenDesignSystem={()=>setDesignDialogOpen(true)} onFitLayer={()=>studioZoom('focus',true)}
						onPickLayer={(frameId,target,fit)=>{locate(frameId,false,false);setPick(undefined);setRestore({frameId,targets:[target],nonce:++pickNonce.current,fit});}}
						onLocate={locate} onRename={commitRename} onFind={showFind} layerSlot={setLeftSlot}
						onAdd={() => { focusCanvas(); creation.cancel(); if (options.preset) createFromPreset(options.preset, options.preset.radius ?? 0); else changeTool("frame"); }} />
					<div className="relative isolate min-w-0 flex-1 overflow-clip" data-canvas-region="">
						{canvas}
						{findOpen && !suspended && <DocumentFindBar session={session} sourceRevision={treeRevision}
							onLocate={({frameId,source}) => {
								locate(frameId);
								setPick(undefined);
								setRestore({frameId,nonce:++pickNonce.current,targets:source?[source]:[]});
							}}
							onReturn={findOrigin ? () => {
								const {viewport,ids,targets}=restoreView(findOrigin,storedManifest.frames);
								setTool("select");setLayerHand(false);setPick(undefined);setLayerTarget(null);
								setSelection(ids.length?{kind:"frames",ids}:null);
								setRestore(ids.length===1?{frameId:ids[0],nonce:++pickNonce.current,targets}:undefined);
								view.commitViewport(viewport);setFindOpen(false);focusCanvas();
							} : undefined}
							onClose={()=>{setFindOpen(false);focusCanvas();}}/>}
					</div>
					<StudioInspector session={session} selection={storedManifest.frames.filter((frame)=>selectedIds.includes(frame.id))} editable={canEditLayers}
						onShowVariables={()=>{if(!studio.left)studio.toggle?.('left');setVariablesRequest(n=>n+1);}}
						onPreviewFrame={setInspectorDraft}
						actions={activeFrameId && !studioLayer ? {
							onCopy: () => copyFrameImage(activeFrameId), onFill: () => frameAssets.fill(activeFrameId),
							canFill: !frameAssets.disabled, onAsk: () => {focusCanvas();setAskOpen(true);},
						} : undefined}
						footer={quickExport}
						sourceRevision={layerRevision} onRootEdit={id=>{invalidateRaster(id);setLayerRevision(value=>value+1);}}
						layer={!!studioLayer} layerSlot={setRightSlot} onRename={commitRename} onResize={applySize} options={options} onOptions={setOptions}
						expandable={!!expandAction} onToggleExpanded={toggleExpanded}/>
				</div>
			</StudioInspectorActionContext.Provider></StudioLayerTreeProvider></ThemeTokensProvider> : canvas}
			{moveDialog && canMove && frameMove ? (
				<FrameMoveDialog frames={frameMove.ordered} selectedIds={frameMove.moving}
					onMove={moveFrames} onClose={() => setMoveDialog(false)} />
			) : null}
			{deletingFrame ? (
				<ConfirmDialog
					title={t("canvas.frame.delete.title")}
					description={t("canvas.frame.delete.desc", {
						name: deletingFrame.title || deletingFrame.id,
						file: deletingFrame.file,
					})}
					confirmLabel={t("canvas.frame.delete.confirm")}
					cancelLabel={t("canvas.frame.delete.cancel")}
					danger
					onConfirm={() => deleteFrame(deletingFrame.id)}
					onCancel={() => setDeletingId(null)}
				/>
			) : null}
			{gitSync.dialog ? (
				<DesignGitSyncDialog
					name={session.name}
					dialog={gitSync.dialog}
					busy={gitSync.busy}
					onClose={gitSync.close}
					onPublish={gitSync.publish}
					onApply={(choices) => gitSync.apply(choices, resetForReload)}
				/>
			) : null}
			{checkFrame && onPreviewViewport ? (
				<ResponsiveCheckDialog
					key={`${port}:${checkFrame.id}`}
					open={Boolean(check?.open && !peek && !suspended)}
					port={port}
					frame={checkFrame}
					frames={storedManifest.frames}
					marks={required.marks}
					onRemoveMark={(index) => required.set(checkFrame.id, required.marks.filter((_, i) => i !== index))}
					getRevision={() => rasterVersionOf(checkFrame.id)}
					subscribe={subscribeCoverage}
					onPickFrame={openCheck}
					onClose={closeCheck}
					onPreview={(size) => { closeCheck(); onPreviewViewport(checkFrame.id, size); }}
				/>
			) : null}
			{moonvyUpdateOpen ? (
				<MoonvyImportDialog
					updateTarget={{ cwd: cwd ?? session.dirPath, vetdPath: session.vetdPath, name: session.name, engineId: moonvyEngine }}
					onClose={() => setMoonvyUpdateOpen(false)}
					onUpdated={async (summary) => {
						setMoonvyUpdateOpen(false);
						await session.reload();
						reloadAll();
						if (
							session.manifest.frames.length > 0 &&
							!viewportShowsAnyFrame(viewportRef.current, sizeRef.current, session.manifest.frames)
						) {
							const preferred = [...summary.addedFrameIds, ...summary.updatedFrameIds];
							const recovered = recoverViewportForFrames(session.manifest.frames, sizeRef.current, preferred);
							if (recovered) view.commitViewport(recovered);
						}
					}}
				/>
			) : null}
		</>
	);
}
