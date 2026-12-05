import { hostById, pendingTotal, type Session } from "./data";

/**
 * 分诊台的核心对象：一张「待你处理」工单。
 * 整屏只有它带描边和颗粒（.grain），让它像一张实体单据而不是列表里的一行。
 * 红标是 pendingApprovalCount + pendingAskCount 的真实计数。
 */
export function AttentionCard(props: { session: Session; onOpen?: () => void }) {
	const { session, onOpen } = props;
	const host = hostById(session.hostId);
	const pending = pendingTotal(session);
	return (
		<button
			type="button"
			onClick={onOpen}
			className="grain flex w-full flex-col gap-2.5 rounded-card border border-line bg-card px-4 py-3.5 text-left"
		>
			<div className="flex items-start gap-3">
				<span className="mt-1 size-2 shrink-0 rounded-full bg-red" />
				<div className="min-w-0 flex-1">
					<div className="truncate text-[16px] font-medium leading-snug text-ink">{session.title}</div>
					<div className="mt-0.5 truncate text-[13px] leading-snug text-dim">
						{host.name} · {session.projectName}
					</div>
				</div>
				<span className="shrink-0 font-mono text-[13px] font-medium tabular-nums text-red">
					{pending} 待处理
				</span>
			</div>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-5 text-[12px]">
				{session.pendingApprovalCount > 0 ? (
					<span className="text-ink2">审批 {session.pendingApprovalCount}</span>
				) : null}
				{session.pendingAskCount > 0 ? (
					<span className="text-ink2">提问 {session.pendingAskCount}</span>
				) : null}
				{session.goal ? (
					<span className="text-yellow">目标 · 第 {session.goal.autoTurns} 轮</span>
				) : null}
				{session.queued && session.queued.length > 0 ? (
					<span className="text-dim">待发 {session.queued.length}</span>
				) : null}
				<span className="ml-auto text-dim">{session.updatedAt}</span>
			</div>
		</button>
	);
}
