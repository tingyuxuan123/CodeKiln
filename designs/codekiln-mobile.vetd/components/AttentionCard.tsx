import { hostById, pendingTotal, type Session } from "./data";

/**
 * 分诊台核心对象：「待你处理」工单卡片。
 * 相比旧版只显示“审批 1”，新版直接透出一行待审批命令或提问内容，扫一眼即可判断是否紧急。
 */
export function AttentionCard(props: { session: Session; onOpen?: () => void }) {
	const { session, onOpen } = props;
	const host = hostById(session.hostId);
	const pending = pendingTotal(session);
	const isApproval = session.pendingPreviewKind === "approval";

	return (
		<button
			type="button"
			onClick={onOpen}
			className="grain flex w-full flex-col gap-2.5 rounded-card border border-line bg-card px-4 py-3.5 text-left"
		>
			<div className="flex items-start gap-2.5">
				<span className="mt-1.5 size-2 shrink-0 rounded-full bg-red" />
				<div className="min-w-0 flex-1">
					<div className="truncate text-[15px] font-semibold leading-snug text-ink">
						{session.title}
					</div>
					<div className="mt-0.5 truncate text-[12px] text-dim">
						{session.projectName} · {host.name}
					</div>
				</div>
				<span className="shrink-0 rounded-full bg-red/12 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-red">
					{pending} 待处理
				</span>
			</div>

			{session.pendingPreview ? (
				<div className="flex items-center gap-2 rounded-control bg-card2 px-2.5 py-2">
					<span
						className={`shrink-0 text-[11px] font-medium ${
							isApproval ? "text-red" : "text-blue"
						}`}
					>
						{isApproval ? "审批" : "提问"}
					</span>
					<span
						className={`min-w-0 flex-1 truncate text-[12px] text-ink2 ${
							isApproval ? "font-mono" : ""
						}`}
					>
						{session.pendingPreview}
					</span>
				</div>
			) : null}

			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-dim">
				{session.pendingApprovalCount > 0 ? (
					<span className="text-ink2">审批 {session.pendingApprovalCount}</span>
				) : null}
				{session.pendingAskCount > 0 ? (
					<span className="text-ink2">提问 {session.pendingAskCount}</span>
				) : null}
				{session.goal ? (
					<span className="text-yellow">目标 · 第 {session.goal.autoTurns} 轮</span>
				) : null}
				<span className="ml-auto">{session.updatedAt}</span>
			</div>
		</button>
	);
}
