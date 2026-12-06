import { hostById, type Session } from "./data";

/**
 * 安静会话行：去掉原本拥挤的 Token 占比与被截断的模型名，
 * 换成真正帮助判断进度的「一行实时摘要 + 项目归属 + 时间」。
 */
export function SessionRow(props: {
	session: Session;
	hideProject?: boolean;
	onOpen?: () => void;
}) {
	const { session, hideProject, onOpen } = props;
	const host = hostById(session.hostId);
	const dotClass =
		session.status === "running"
			? "bg-blue"
			: session.status === "failed"
				? "bg-red"
				: session.unread
					? "bg-ink"
					: "bg-line";

	return (
		<button
			type="button"
			onClick={onOpen}
			className="flex w-full items-start gap-3 border-b border-line py-3 text-left last:border-b-0"
		>
			<span className={`mt-1.5 size-2 shrink-0 rounded-full ${dotClass}`} />
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-1.5">
					{session.pinned ? (
						<span className="icon-[lucide--pin] size-3.5 shrink-0 text-dim" />
					) : null}
					<span className="min-w-0 flex-1 truncate text-[15px] font-medium leading-snug text-ink">
						{session.title}
					</span>
					<span className="shrink-0 text-[12px] text-dim">{session.updatedAt}</span>
				</div>

				{session.activitySummary ? (
					<p
						className={`mt-1 truncate text-[13px] leading-snug ${
							session.status === "failed" ? "text-red" : "text-ink2"
						}`}
					>
						{session.activitySummary}
					</p>
				) : null}

				<div className="mt-1 flex items-center gap-2 text-[12px] text-dim">
					{!hideProject ? <span className="truncate">{session.projectName}</span> : null}
					{!hideProject ? <span className="text-faint">·</span> : null}
					<span className="truncate">{host.name}</span>
					{session.queued && session.queued.length > 0 ? (
						<span className="ml-auto shrink-0 rounded-full bg-card2 px-2 py-0.5 text-[11px] text-ink2">
							待发 {session.queued.length}
						</span>
					) : null}
					{session.muted ? (
						<span className="icon-[lucide--bell-off] ml-auto size-3.5 shrink-0 text-faint" />
					) : null}
				</div>
			</div>
		</button>
	);
}
