import type { DesignGitSyncStatus } from "@shared/types/design";
import { useTranslation } from "@vetta-org/plugin-sdk";
import { CloudCheck, CloudDownload, CloudOff, CloudUpload, LayoutGrid, ListOrdered, Loader2, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import type { CornerDensity } from "./responsive";
import { ExportMenu, type MaterialAction, type MaterialProgress } from "./ExportMenu";

export interface CanvasCornerActionsProps {
	inline?: boolean;
	/** 查看模式的横幅压在画布顶部，按钮组要给它让位。 */
	offsetTop: number;
	titleSlot?: ReactNode;
	historyOpen: boolean;
	onExport(): void;
	/** 「下载素材」下拉：每帧完整内容的原图 / PDF，直接落文件（与渲染图工作台分开）。 */
	materials: {
		selectedCount: number;
		totalCount: number;
		progress: MaterialProgress | null;
		onPick(action: MaterialAction): void;
	};
	/** 「应用到项目代码」：把选中或全部画框作为设计依据发回当前会话落地源码。 */
	implement?: {
		selectedCount: number;
		totalCount: number;
		disabledReason?: string | null;
		onImplement(): void;
	};
	/** 月维来源设计：重新读取月维画板并对比更新。 */
	moonvyUpdate?: { onOpen(): void };
	gitSync?: { status: DesignGitSyncStatus; busy: boolean; onOpen(): void };
	onArrangeAll?(): void;
	sort?: { active: boolean; onToggle(): void };
	onToggleHistory(): void;
	responsiveCheck?: { open: boolean; onOpen(): void };
	/** 画布变窄时的档位（见 responsive.ts）；缺省 full。 */
	density?: CornerDensity;
	/** 按钮组最右端的内容（设计 / 交互开关）。 */
	trailing?: ReactNode;
}

const icons = {
	responsive: (
		<svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
			<rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 8h18m-14 7h10m-8-2-2 2 2 2m6-4 2 2-2 2" strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	),
	history: (
		<svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
			<path d="M3 12a9 9 0 1 0 3-6.7L3 8" strokeLinecap="round" strokeLinejoin="round" />
			<path d="M3 4v4h4" strokeLinecap="round" strokeLinejoin="round" />
			<path d="M12 7.5V12l3 2" strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	),
	code: (
		<svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
			<path d="m8 8-4 4 4 4" strokeLinecap="round" strokeLinejoin="round" />
			<path d="m16 8 4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />
			<path d="m14 5-4 14" strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	),
	moonvyUpdate: (
		<svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
			<path d="M21 12a9 9 0 0 0-15.5-6.3L3 8m0-5v5h5" strokeLinecap="round" strokeLinejoin="round" />
			<path d="M3 12a9 9 0 0 0 15.5 6.3L21 16m0 5v-5h-5" strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	),
};

function Action({
	label,
	title,
	showLabel = false,
	active,
	disabled = false,
	onClick,
	children,
}: {
	label: string;
	title?: string;
	/** true 时把 label 写在图标右边（打开面板类的动作，纯 icon 认不出来）。 */
	showLabel?: boolean;
	/** 对应面板开着时高亮；一次性动作传 false。 */
	active: boolean;
	disabled?: boolean;
	onClick(): void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			title={title ?? label}
			aria-label={label}
			aria-pressed={active}
			disabled={disabled}
			onClick={onClick}
			className={`flex h-8 items-center justify-center rounded-full border border-border transition-colors ${
				showLabel ? "gap-1.5 px-3 text-xs font-medium" : "w-8"
			} ${
				disabled
					? "cursor-not-allowed bg-popover/60 text-muted-foreground opacity-60"
					: active
						? "bg-primary/10 text-primary"
						: "bg-popover text-foreground hover:bg-accent"
			}`}
		>
			{children}
			{showLabel ? <span className="whitespace-nowrap">{label}</span> : null}
		</button>
	);
}

/**
 * 画布右上角的动作按钮组：版本历史 / 导出 / 运行；各自独立的胶囊，不再合在一条 bar 上。
 *
 * 不放进 ControlBar：那一排是「用什么工具画」（选择、拖手、画框、备注、缩放；备注显隐开关也在那里），
 * 这些不是画布工具，混进去还会让本来就长的 dock 再长一截。
 */
export function CanvasCornerActions({
	inline = false,
	offsetTop,
	titleSlot,
	historyOpen,
	onExport,
	materials,
	implement,
	moonvyUpdate,
	gitSync,
	onArrangeAll,
	sort,
	onToggleHistory,
	responsiveCheck,
	density = "full",
	trailing,
}: CanvasCornerActionsProps) {
	const { t } = useTranslation();
	const sync = gitSync?.status.state === "unavailable" ? undefined : gitSync;
	const state = sync?.status.state;
	const SyncIcon = sync?.busy ? Loader2 : state === "offline" ? CloudOff : state === "behind" ? CloudDownload
		: state === "ahead" ? CloudUpload : state === "diverged" ? RefreshCw : CloudCheck;
	const syncLabel = sync?.busy ? t("gitSync.busy") : sync && t(`gitSync.${state}`, { count: sync.status.behindCount });
	const syncHint = state === "offline" ? t(`gitSync.error.${sync?.status.reason ?? "network_error"}`)
		: state === "ahead" ? t("gitSync.publish") : state === "synced" ? t("gitSync.check") : t("gitSync.pull");
	const implementDisabled =
		implement !== undefined && (implement.totalCount === 0 || Boolean(implement.disabledReason));
	const implementTitle =
		implement === undefined
			? undefined
			: implement.disabledReason
				? implement.disabledReason
				: implement.totalCount === 0
					? t("canvas.implement.empty")
					: implement.selectedCount > 0
						? t("canvas.implement.selectedHint", { count: implement.selectedCount })
						: t("canvas.implement.allHint", { count: implement.totalCount });
	return (
		<div
			style={inline ? undefined : { top: 12 + offsetTop }}
			className={inline ? "flex min-w-0 items-center gap-1 [&>:not(:first-child)]:shrink-0 [&>button]:rounded-md [&>button]:border-transparent" : `pointer-events-none absolute left-3 right-3 z-40 flex items-center [&>*]:pointer-events-auto [&>:not(:first-child)]:shrink-0 ${density === "minimal" ? "gap-1" : "gap-2"}`}
			// 同历史抽屉：不截断的话画布根会捕获指针，按钮点不动。
			onPointerDown={(event) => event.stopPropagation()}
			onPointerMove={(event) => event.stopPropagation()}
			onPointerUp={(event) => event.stopPropagation()}
		>
			{/* 按钮随稿件来源、语言和宽度变化，标题占剩余空间。中间空白留给画布手势。 */}
			<div className="mr-auto flex min-w-0 items-center gap-1">{titleSlot}</div>
			{sync && syncLabel ? (
				<Action
					label={syncLabel}
					title={`${syncLabel} · ${syncHint}`}
					showLabel={density !== "minimal"}
					active={false}
					disabled={sync.busy || historyOpen}
					onClick={sync.onOpen}
				>
					<SyncIcon aria-hidden strokeWidth={1.8} className={`size-4 ${sync.busy ? "animate-spin" : state === "offline" ? "text-muted-foreground" : state === "synced" ? "" : "text-primary"}`} />
				</Action>
			) : null}
			{implement ? (
				<Action
					label={t("canvas.implement.label")}
					title={implementTitle}
					showLabel={density === "full"}
					active={false}
					disabled={implementDisabled}
					onClick={implement.onImplement}
				>
					{icons.code}
				</Action>
			) : null}
			{moonvyUpdate ? (
				<Action
					label={t("canvas.moonvy.update")}
					showLabel={density === "full"}
					active={false}
					onClick={moonvyUpdate.onOpen}
				>
					{icons.moonvyUpdate}
				</Action>
			) : null}
			{sort ? (
				<Action label={t("canvas.sort.mode")} showLabel={density === "full"} active={sort.active} onClick={sort.onToggle}>
					<ListOrdered className="size-4" strokeWidth={1.8} aria-hidden />
				</Action>
			) : null}
			{onArrangeAll ? (
				<Action
					label={t("canvas.arrange.all")}
					title={t("canvas.arrange.allHint", { count: materials.totalCount })}
					showLabel={density === "full"}
					active={false}
					onClick={onArrangeAll}
				>
					<LayoutGrid className="size-4" strokeWidth={1.8} aria-hidden />
				</Action>
			) : null}
			<Action label={t("controlbar.history")} showLabel={density === "full"} active={historyOpen} onClick={onToggleHistory}>
				{icons.history}
			</Action>
			<ExportMenu
				selectedCount={materials.selectedCount}
				totalCount={materials.totalCount}
				progress={materials.progress}
				onPick={materials.onPick}
				onMakeMockup={onExport}
				iconOnly={density !== "full"}
			/>
			{responsiveCheck ? (
				<Action label={t("responsiveCheck.title")} showLabel={density === "full"} active={responsiveCheck.open} onClick={responsiveCheck.onOpen}>
					{icons.responsive}
				</Action>
			) : null}
			{trailing}
		</div>
	);
}
