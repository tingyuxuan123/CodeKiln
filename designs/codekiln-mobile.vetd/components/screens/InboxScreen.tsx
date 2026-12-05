import { useState } from "react";
import { useNavigate } from "react-router";
import { AttentionCard } from "../AttentionCard";
import { SessionRow } from "../SessionRow";
import { IconAction, TopBar } from "../TopBar";
import { hostById, hosts, pendingTotal, sessions, type Session } from "../data";

type Filter = "all" | "attention" | "running" | "project";

const filters: { id: Filter; label: string }[] = [
	{ id: "all", label: "全部" },
	{ id: "attention", label: "需要关注" },
	{ id: "running", label: "运行中" },
	{ id: "project", label: "按项目" },
];

/** 收件箱 = 分诊台：待你处理的工单最大最重，其余折叠成安静的小行 */
export function InboxScreen() {
	const navigate = useNavigate();
	const [filter, setFilter] = useState<Filter>("all");
	const [query, setQuery] = useState("");
	const open = (session: Session) => navigate(`/conversation/${session.hostId}/${session.id}`);

	const online = hosts.filter((h) => h.status === "online");
	const offline = hosts.filter((h) => h.status !== "online");
	const visible = sessions.filter((s) => {
		const text = `${s.title} ${s.projectName} ${hostById(s.hostId).name}`;
		const hit = query.trim() === "" || text.toLowerCase().includes(query.trim().toLowerCase());
		if (!hit) return false;
		if (filter === "attention") return pendingTotal(s) > 0;
		if (filter === "running") return s.status === "running";
		return true;
	});
	const attention = visible.filter((s) => pendingTotal(s) > 0);
	const running = visible.filter((s) => pendingTotal(s) === 0 && s.status === "running");
	const resting = visible.filter((s) => pendingTotal(s) === 0 && s.status !== "running");
	const attentionCount = sessions.filter((s) => pendingTotal(s) > 0).length;
	const runningCount = sessions.filter((s) => s.status === "running" && pendingTotal(s) === 0).length;

	const byProject = new Map<string, Session[]>();
	for (const s of visible) byProject.set(s.projectName, [...(byProject.get(s.projectName) ?? []), s]);

	return (
		<div className="flex h-full flex-col bg-page">
			<TopBar
				title="CodeKiln"
				subtitle={`${online.length} 台电脑在线 · ${sessions.length} 个会话`}
				actions={
					<>
						<IconAction to="/computers" icon="icon-[lucide--laptop]" label="我的电脑" />
						<IconAction to="/new" icon="icon-[lucide--plus]" label="新建任务" />
					</>
				}
			/>

			<div className="shrink-0 px-4">
				<label className="flex h-10 items-center gap-2 rounded-control border border-line bg-card px-3">
					<span className="icon-[lucide--search] size-4 text-faint" />
					<input
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="搜索会话、项目或电脑"
						className="w-full bg-transparent text-[15px] text-ink outline-none placeholder:text-faint"
					/>
				</label>
				<div className="mt-3 flex gap-1.5">
					{filters.map((f) => {
						const count = f.id === "attention" ? attentionCount : f.id === "running" ? runningCount : null;
						return (
							<button
								key={f.id}
								type="button"
								onClick={() => setFilter(f.id)}
								className={`h-9 shrink-0 rounded-full px-3.5 text-[14px] ${
									filter === f.id ? "bg-pill text-pill-ink" : "bg-card text-ink2"
								}`}
							>
								{f.label}
								{count != null ? (
									<span className="ml-1 font-mono text-[13px] tabular-nums opacity-70">{count}</span>
								) : null}
							</button>
						);
					})}
				</div>
			</div>

			<div className="min-h-0 flex-1 overflow-auto px-4 pb-8 pt-4">
				{offline.length > 0 ? (
					<div className="mb-4 flex items-center gap-3 rounded-card bg-card2 px-3.5 py-2.5">
						<span className="icon-[lucide--wifi-off] size-4 shrink-0 text-dim" />
						<span className="min-w-0 flex-1 truncate text-[13px] text-ink2">
							{offline.map((h) => h.name).join("、")} 离线
						</span>
						<button type="button" className="shrink-0 text-[13px] font-medium text-ink">
							重连
						</button>
					</div>
				) : null}

				{filter === "project" ? (
					[...byProject.entries()].map(([project, rows]) => (
						<section key={project} className="mb-5">
							<h2 className="mb-1 text-[13px] font-medium text-dim">
								{project} · {rows.length}
							</h2>
							<div className="rounded-card bg-card px-3.5">
								{rows.map((s) => (
									<SessionRow key={s.id} session={s} onOpen={() => open(s)} />
								))}
							</div>
						</section>
					))
				) : (
					<>
						{attention.length > 0 ? (
							<section>
								<h2 className="mb-2.5 text-[13px] font-medium text-dim">待你处理</h2>
								<div className="flex flex-col gap-2.5">
									{attention.map((s) => (
										<AttentionCard key={s.id} session={s} onOpen={() => open(s)} />
									))}
								</div>
							</section>
						) : null}

						{running.length > 0 ? (
							<section className="mt-6">
								<h2 className="mb-1 text-[13px] font-medium text-dim">运行中</h2>
								<div className="rounded-card bg-card px-3.5">
									{running.map((s) => (
										<SessionRow key={s.id} session={s} onOpen={() => open(s)} />
									))}
								</div>
							</section>
						) : null}

						{resting.length > 0 ? (
							<section className="mt-6">
								<h2 className="mb-1 text-[13px] font-medium text-dim">空闲</h2>
								<div className="rounded-card bg-card px-3.5">
									{resting.map((s) => (
										<SessionRow key={s.id} session={s} onOpen={() => open(s)} />
									))}
								</div>
							</section>
						) : null}

						{visible.length === 0 ? (
							<p className="py-12 text-center text-[14px] text-dim">没有匹配的会话</p>
						) : null}
					</>
				)}

				<div className="mt-6 flex items-center justify-between rounded-card bg-card px-3.5 py-2.5">
					<span className="text-[12px] text-dim">上次同步 刚刚</span>
					<button type="button" className="text-[13px] font-medium text-ink">
						刷新
					</button>
				</div>
			</div>
		</div>
	);
}
