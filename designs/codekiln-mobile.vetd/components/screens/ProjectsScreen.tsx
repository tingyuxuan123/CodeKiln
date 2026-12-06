import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { TopBar } from "../TopBar";
import {
	hostById,
	hosts,
	pendingTotal,
	projectGroups,
	projects,
	sessions,
	withThemeRoute,
} from "../data";

/**
 * 项目列表（一级 Tab，取代低频的「电脑」Tab）：
 * - 用户写代码的心智是按「项目」而非按「机器」找工作；
 * - 每个项目行右侧直接提供 `+` 快捷新建按钮，点一下直接在该项目开新会话，完全不用重选电脑/项目；
 * - 多台电脑时顶部可按电脑轻筛选，单台电脑时自动隐藏筛选条。
 */
export function ProjectsScreen() {
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const [hostFilter, setHostFilter] = useState<string>("all");
	const [query, setQuery] = useState("");
	const [showArchived, setShowArchived] = useState(false);

	const onlineHosts = hosts.filter((h) => h.status === "online");
	const activeProjects = projects.filter((p) => {
		if (p.archived) return false;
		if (hostFilter !== "all" && p.hostId !== hostFilter) return false;
		if (query.trim() === "") return true;
		const q = query.trim().toLowerCase();
		return p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q);
	});
	const archivedProjects = projects.filter((p) => p.archived);

	return (
		<div className="flex h-full flex-col bg-page">
			<TopBar title="项目" subtitle={`${activeProjects.length} 个活跃项目 · 点 + 直接开聊`} />

			<div className="shrink-0 px-4">
				<label className="flex h-10 items-center gap-2 rounded-control border border-line bg-card px-3">
					<span className="icon-[lucide--search] size-4 text-faint" />
					<input
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="搜索项目名或路径"
						className="w-full bg-transparent text-[14px] text-ink outline-none placeholder:text-faint"
					/>
				</label>

				{onlineHosts.length > 1 ? (
					<div className="mt-2.5 flex gap-1.5 overflow-x-auto">
						<button
							type="button"
							onClick={() => setHostFilter("all")}
							className={`h-8 shrink-0 rounded-full px-3 text-[13px] font-medium ${
								hostFilter === "all" ? "bg-pill text-pill-ink" : "bg-card text-ink2"
							}`}
						>
							全部电脑
						</button>
						{onlineHosts.map((h) => (
							<button
								key={h.id}
								type="button"
								onClick={() => setHostFilter(h.id)}
								className={`flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium ${
									hostFilter === h.id ? "bg-pill text-pill-ink" : "bg-card text-ink2"
								}`}
							>
								<span className="size-1.5 rounded-full bg-green" />
								{h.name}
							</button>
						))}
					</div>
				) : null}
			</div>

			<div className="min-h-0 flex-1 overflow-auto px-4 pb-6 pt-3.5">
				{projectGroups.map((group) => {
					const groupItems = activeProjects.filter((p) => p.groupId === group.id);
					if (groupItems.length === 0) return null;
					return (
						<section key={group.id} className="mb-5">
							<h2 className="mb-1.5 text-[12px] font-medium text-dim">
								{group.name} · {groupItems.length}
							</h2>
							<div className="rounded-card bg-card px-3.5">
								{groupItems.map((project) => {
									const host = hostById(project.hostId);
									const projSessions = sessions.filter((s) => s.projectId === project.id);
									const runningCount = projSessions.filter((s) => s.status === "running").length;
									const pendingCount = projSessions.reduce((sum, s) => sum + pendingTotal(s), 0);
									const isSsh = project.kind === "ssh";

									return (
										<div
											key={project.id}
											className="flex items-center gap-3 border-b border-line py-3 last:border-b-0"
										>
											<button
												type="button"
												onClick={() =>
													navigate(
														withThemeRoute(
															projSessions.length > 0 ? "/conversation" : "/new",
															pathname,
														),
													)
												}
												className="min-w-0 flex-1 text-left"
											>
												<div className="flex items-center gap-2">
													<span className="truncate text-[15px] font-medium text-ink">
														{project.name}
													</span>
													{pendingCount > 0 ? (
														<span className="rounded-full bg-red/12 px-1.5 py-0.5 font-mono text-[11px] font-medium text-red">
															{pendingCount} 待处理
														</span>
													) : runningCount > 0 ? (
														<span className="rounded-full bg-blue/12 px-1.5 py-0.5 text-[11px] font-medium text-blue">
															运行中
														</span>
													) : null}
													{isSsh ? (
														<span className="rounded-full bg-card2 px-1.5 py-0.5 font-mono text-[10px] text-dim">
															SSH
														</span>
													) : null}
												</div>
												<div className="mt-1 flex items-center gap-1.5 text-[12px] text-dim">
													<span className="truncate">{host.name}</span>
													<span className="text-faint">·</span>
													<span className="shrink-0">
														{projSessions.length > 0
															? `${projSessions.length} 个会话`
															: isSsh
																? "仅桌面新建"
																: "暂无会话"}
													</span>
												</div>
											</button>

											{!isSsh ? (
												<Link
													to={withThemeRoute("/new", pathname)}
													aria-label={`在 ${project.name} 新建会话`}
													className="flex size-9 shrink-0 items-center justify-center rounded-full bg-card2 text-ink"
												>
													<span className="icon-[lucide--plus] size-4.5" />
												</Link>
											) : (
												<span className="flex size-9 shrink-0 items-center justify-center rounded-full text-faint">
													<span className="icon-[lucide--chevron-right] size-4" />
												</span>
											)}
										</div>
									);
								})}
							</div>
						</section>
					);
				})}

				{archivedProjects.length > 0 ? (
					<div className="mt-2">
						<button
							type="button"
							onClick={() => setShowArchived(!showArchived)}
							className="flex w-full items-center gap-2 rounded-card bg-card px-3.5 py-3 text-[13px] text-dim"
						>
							<span className="icon-[lucide--archive] size-4" />
							<span>已归档项目（{archivedProjects.length}）</span>
							<span
								className={`icon-[lucide--chevron-down] ml-auto size-4 transition ${
									showArchived ? "rotate-180" : ""
								}`}
							/>
						</button>
						{showArchived ? (
							<div className="mt-1.5 rounded-card bg-card px-3.5">
								{archivedProjects.map((p) => (
									<div
										key={p.id}
										className="flex items-center justify-between border-b border-line py-2.5 text-[13px] text-dim last:border-b-0"
									>
										<span>{p.name}</span>
										<span>{hostById(p.hostId).name}</span>
									</div>
								))}
							</div>
						) : null}
					</div>
				) : null}
			</div>
		</div>
	);
}
