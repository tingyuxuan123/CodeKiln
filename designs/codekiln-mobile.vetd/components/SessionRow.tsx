import { contextPercent, hostById, modelLabel, tokens, type Session } from "./data";
import { StatusDot } from "./StatusDot";

/**
 * 安静的小行：运行中 / 空闲 / 失败都走这里。
 * 两行式——第一行身份，第二行 13px 的关键数字。
 */
export function SessionRow(props: { session: Session; onOpen?: () => void }) {
	const { session, onOpen } = props;
	const host = hostById(session.hostId);
	const percent = contextPercent(session);
	return (
		<button
			type="button"
			onClick={onOpen}
			className="flex w-full items-start gap-3 border-b border-line py-3 text-left last:border-b-0"
		>
			<span className="mt-1.5 size-2 shrink-0">
				{session.unread ? <span className="block size-2 rounded-full bg-blue" /> : null}
			</span>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-1.5">
					{session.pinned ? <span className="icon-[lucide--pin] size-3.5 shrink-0 text-dim" /> : null}
					<span className="truncate text-[15px] leading-snug text-ink">{session.title}</span>
					{session.muted ? <span className="icon-[lucide--bell-off] size-3.5 shrink-0 text-faint" /> : null}
				</div>
				<div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-dim">
					<StatusDot status={session.status} />
					<span>{host.name}</span>
					<span>{session.projectName}</span>
					{percent != null ? (
						<span className="font-mono tabular-nums">
							{tokens(session.context!.used)}
							{session.context?.window ? ` / ${tokens(session.context.window)}` : ""} · {percent}%
						</span>
					) : null}
					{session.queued && session.queued.length > 0 ? (
						<span className="text-ink2">待发 {session.queued.length}</span>
					) : null}
				</div>
			</div>
			<div className="flex shrink-0 flex-col items-end gap-1">
				<span className="text-[12px] text-dim">{session.updatedAt}</span>
				<span className="max-w-[92px] truncate text-[11px] text-faint">{modelLabel(session)}</span>
			</div>
		</button>
	);
}
