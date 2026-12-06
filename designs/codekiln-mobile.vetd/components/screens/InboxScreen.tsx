import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { AttentionCard } from "../AttentionCard";
import { SessionRow } from "../SessionRow";
import { TopBar } from "../TopBar";
import { hostById, hosts, pendingTotal, sessions, withThemeRoute, type Session } from "../data";

type Filter = "all" | "attention" | "running";

const filters: { id: Filter; label: string }[] = [
	{ id: "all", label: "全部" },
	{ id: "attention", label: "待处理" },
	{ id: "running", label: "运行中" },
];

/**
 * 会话收件箱（一级 Tab）：
 * - 去掉与底部 Tab 重复的顶栏电脑图标，改为轻量的「在线状态胶囊」入口；
 * - 概念命名统一：「待处理」不再与「需要关注」混用；
 * - 去掉底部土气的「手动刷新」卡片（默认实时推送 + 下拉刷新）；
 * - 右下角拇指区悬浮 `+`（FAB）直接进入零前置配置的新建会话。
 */
export function InboxScreen() {
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const [filter, setFilter] = useState<Filter>("all");
	const [query, setQuery] = useState("");

	const open = (_session: Session) => navigate(withThemeRoute("/conversation", pathname));

	const online = hosts.filter((h) => h.status === "online");
	const offline = hosts.filter((h) => h.status !== "online");

	const visible = sessions.filter((s) => {
		const text = `${s.title} ${s.projectName} ${hostById(s.hostId).name} ${s.activitySummary ?? ""}`;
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

	return (
		<div className="relative flex h-full flex-col bg-page">
			<TopBar
				title="CodeKiln"
				actions={
					<Link
						to={withThemeRoute("/computers", pathname)}
						className="flex h-8 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12px] font-medium text-ink2"
					>
						<span
							className={`size-2 rounded-full ${
								offline.length > 0 ? "bg-yellow" : "bg-green"
							}`}
						/>
						<span className="tabular-nums">
							{online.length}/{hosts.length} 台在线
						</span>
						<span className="icon-[lucide--chevron-right] size-3.5 text-faint" />
					</Link>
				}
			/>

			<div className="shrink-0 px-4">
				<label className="flex h-10 items-center gap-2 rounded-control border border-line bg-card px-3">
					<span className="icon-[lucide--search] size-4 text-faint" />
					<input
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="搜索会话、项目或内容"
						className="w-full bg-transparent text-[14px] text-ink outline-none placeholder:text-faint"
					/>
				</label>

				<div className="mt-2.5 flex gap-1.5">
					{filters.map((f) => {
						const count =
							f.id === "attention" ? attentionCount : f.id === "running" ? runningCount : null;
						return (
							<button
								key={f.id}
								type="button"
								onClick={() => setFilter(f.id)}
								className={`h-8 shrink-0 rounded-full px-3.5 text-[13px] font-medium ${
									filter === f.id ? "bg-pill text-pill-ink" : "bg-card text-ink2"
								}`}
							>
								{f.label}
								{count != null && count > 0 ? (
									<span className="ml-1 font-mono text-[12px] tabular-nums opacity-75">
										{count}
									</span>
								) : null}
							</button>
						);
					})}
				</div>
			</div>

			<div className="min-h-0 flex-1 overflow-auto px-4 pb-20 pt-3.5">
				{attention.length > 0 ? (
					<section>
						<h2 className="mb-2 text-[12px] font-medium text-dim">待你处理</h2>
						<div className="flex flex-col gap-2.5">
							{attention.map((s) => (
								<AttentionCard key={s.id} session={s} onOpen={() => open(s)} />
							))}
						</div>
					</section>
				) : null}

				{running.length > 0 ? (
					<section className={attention.length > 0 ? "mt-5" : ""}>
						<h2 className="mb-1.5 text-[12px] font-medium text-dim">运行中</h2>
						<div className="rounded-card bg-card px-3.5">
							{running.map((s) => (
								<SessionRow key={s.id} session={s} onOpen={() => open(s)} />
							))}
						</div>
					</section>
				) : null}

				{resting.length > 0 ? (
					<section className="mt-5">
						<h2 className="mb-1.5 text-[12px] font-medium text-dim">最近空闲</h2>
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
			</div>

			{/* 右下角拇指区悬浮新建按钮：默认带入上次项目与模型，一步开聊 */}
			<Link
				to={withThemeRoute("/new", pathname)}
				aria-label="新建会话"
				className="absolute bottom-4 right-4 flex h-12 items-center gap-1.5 rounded-full bg-pill px-4 text-[14px] font-medium text-pill-ink shadow-lg"
			>
				<span className="icon-[lucide--plus] size-4.5" />
				新会话
			</Link>
		</div>
	);
}
