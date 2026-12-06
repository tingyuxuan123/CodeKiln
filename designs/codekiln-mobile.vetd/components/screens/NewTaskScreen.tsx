import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { Composer } from "../Composer";
import { TopBar } from "../TopBar";
import {
	hostById,
	hosts,
	projects,
	providers,
	quickPrompts,
	shortModelLabel,
	withThemeRoute,
} from "../data";

const thinkingLevels = ["off", "low", "medium", "high"] as const;
type ThinkingLevel = (typeof thinkingLevels)[number];

const thinkingLabels: Record<ThinkingLevel, string> = {
	off: "关闭",
	low: "低",
	medium: "中",
	high: "高",
};

/**
 * 新建会话（零前置配置，直接进入空白对话页）：
 * - 自动记住上次使用的项目（含对应电脑）与模型，点进就能直接打字发送；
 * - 顶栏是紧凑的项目切换胶囊「EnsoCode/kit ▾」，输入框上方是模型与思考胶囊；
 * - 需要换电脑/项目或换模型时，点开统一 BottomSheet（支持搜索项目、按电脑分组、关闭思考）。
 */
export function NewTaskScreen(props: { initialSheet?: "none" | "project" | "model" }) {
	const navigate = useNavigate();
	const { pathname } = useLocation();

	const selectableProjects = projects.filter((p) => !p.archived && p.kind !== "ssh");
	const [projectId, setProjectId] = useState(selectableProjects[0]?.id ?? "p1");
	const [providerId, setProviderId] = useState(providers[0].id);
	const [modelId, setModelId] = useState(providers[0].models[0].id);
	const [thinking, setThinking] = useState<ThinkingLevel>("medium");
	const [draft, setDraft] = useState("");
	const [sheet, setSheet] = useState<"none" | "project" | "model">(props.initialSheet ?? "none");
	const [projectQuery, setProjectQuery] = useState("");

	const activeProject =
		selectableProjects.find((p) => p.id === projectId) ?? selectableProjects[0];
	const activeHost = hostById(activeProject.hostId);
	const onlineHosts = hosts.filter((h) => h.status === "online");
	const currentProvider = providers.find((p) => p.id === providerId) ?? providers[0];

	const filteredProjects = selectableProjects.filter((p) => {
		if (projectQuery.trim() === "") return true;
		const q = projectQuery.trim().toLowerCase();
		return (
			p.name.toLowerCase().includes(q) ||
			hostById(p.hostId).name.toLowerCase().includes(q)
		);
	});

	return (
		<div className="relative flex h-full flex-col bg-page">
			<TopBar
				title="新建会话"
				backTo="/"
				titleSlot={
					<button
						type="button"
						onClick={() => setSheet("project")}
						className="flex max-w-full flex-col text-left"
					>
						<span className="flex items-center gap-1 text-[17px] font-semibold leading-tight text-ink">
							<span className="truncate">{activeProject.name}</span>
							<span className="icon-[lucide--chevron-down] size-4 shrink-0 text-dim" />
						</span>
						<span className="mt-0.5 flex items-center gap-1.5 text-[12px] text-dim">
							<span className="size-1.5 rounded-full bg-green" />
							<span className="truncate">
								{onlineHosts.length > 1
									? `${activeHost.name} · 自动记住上次`
									: "自动记住上次项目"}
							</span>
						</span>
					</button>
				}
			/>

			{/* 空白对话引导区：直接聚焦「你要让 AI 做什么」，不再用表单拦路 */}
			<div className="flex min-h-0 flex-1 flex-col justify-between overflow-auto px-5 pb-4 pt-4">
				<div className="my-auto py-4">
					<div className="inline-flex items-center gap-1.5 rounded-full bg-card px-3 py-1 text-[12px] text-dim">
						<span className="icon-[lucide--folder-git-2] size-3.5 text-ink2" />
						<span className="font-mono">{activeProject.path}</span>
					</div>
					<h2 className="mt-3 font-display text-[24px] font-semibold leading-snug tracking-tight text-ink">
						现在想在这个项目做什么？
					</h2>
					<p className="mt-1.5 text-[14px] leading-relaxed text-dim">
						直接发指令即可在 {activeHost.name} 启动新会话；如需换项目或模型，点一下胶囊即可切换。
					</p>

					<div className="mt-5 flex flex-col gap-2">
						<div className="text-[12px] font-medium text-dim">快捷指令</div>
						{quickPrompts.map((item) => (
							<button
								key={item.label}
								type="button"
								onClick={() => setDraft(item.text)}
								className="flex items-center gap-2.5 rounded-card border border-line bg-card px-3.5 py-3 text-left"
							>
								<span className="icon-[lucide--sparkles] size-4 shrink-0 text-dim" />
								<span className="min-w-0 flex-1 truncate text-[14px] text-ink">
									{item.label}
								</span>
								<span className="icon-[lucide--arrow-up-right] size-4 shrink-0 text-faint" />
							</button>
						))}
					</div>
				</div>
			</div>

			{/* 统一输入器：上方挂两个轻量配置胶囊，默认不点也能直接发送 */}
			<Composer
				draft={draft}
				onDraft={setDraft}
				placeholder={`给 ${activeProject.name} 下达首条指令…`}
				onSend={() => navigate(withThemeRoute("/conversation", pathname))}
				topBar={
					<div className="flex items-center gap-2 overflow-x-auto px-0.5">
						<button
							type="button"
							onClick={() => setSheet("model")}
							className="flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line bg-card px-3 text-[12px] font-medium text-ink"
						>
							<span className="icon-[lucide--cpu] size-3.5 text-dim" />
							<span>{shortModelLabel(providerId, modelId)}</span>
							<span className="text-faint">·</span>
							<span className="text-dim">
								{thinking === "off" ? "不思考" : `思考 ${thinkingLabels[thinking]}`}
							</span>
							<span className="icon-[lucide--chevron-down] size-3.5 text-faint" />
						</button>
						<button
							type="button"
							onClick={() => setSheet("project")}
							className="flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line bg-card px-3 text-[12px] text-ink2"
						>
							<span className="icon-[lucide--laptop] size-3.5 text-dim" />
							<span>切换项目 / 电脑</span>
						</button>
					</div>
				}
			/>

			{/* BottomSheet：按需切换项目（自动关联电脑）或切换模型与思考深度 */}
			{sheet !== "none" ? (
				<div className="absolute inset-0 flex flex-col justify-end bg-black/55">
					<div className="flex max-h-[82%] flex-col rounded-t-sheet bg-card px-4 pb-7 pt-3">
						<div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line" />

						{/* 顶部 Tab 切换：项目与电脑 / 模型与思考 */}
						<div className="flex items-center gap-2 pb-3">
							<div className="flex flex-1 rounded-full bg-card2 p-1">
								<button
									type="button"
									onClick={() => setSheet("project")}
									className={`h-8 flex-1 rounded-full text-[13px] font-medium ${
										sheet === "project" ? "bg-pill text-pill-ink" : "text-ink2"
									}`}
								>
									项目与电脑
								</button>
								<button
									type="button"
									onClick={() => setSheet("model")}
									className={`h-8 flex-1 rounded-full text-[13px] font-medium ${
										sheet === "model" ? "bg-pill text-pill-ink" : "text-ink2"
									}`}
								>
									模型与思考
								</button>
							</div>
							<button
								type="button"
								onClick={() => setSheet("none")}
								aria-label="关闭"
								className="flex size-9 shrink-0 items-center justify-center rounded-full bg-card2 text-dim"
							>
								<span className="icon-[lucide--x] size-4" />
							</button>
						</div>

						{sheet === "project" ? (
							<div className="min-h-0 flex-1 overflow-auto">
								<label className="flex h-10 items-center gap-2 rounded-control border border-line bg-page px-3">
									<span className="icon-[lucide--search] size-4 text-faint" />
									<input
										value={projectQuery}
										onChange={(e) => setProjectQuery(e.target.value)}
										placeholder="搜索项目名或电脑"
										className="w-full bg-transparent text-[14px] text-ink outline-none placeholder:text-faint"
									/>
								</label>

								<div className="mt-3 flex flex-col gap-3">
									{onlineHosts.map((host) => {
										const items = filteredProjects.filter((p) => p.hostId === host.id);
										if (items.length === 0) return null;
										return (
											<div key={host.id}>
												<div className="mb-1.5 flex items-center gap-1.5 px-1 text-[12px] font-medium text-dim">
													<span className="size-1.5 rounded-full bg-green" />
													<span>{host.name}</span>
													<span className="text-faint">· {host.platform}</span>
												</div>
												<div className="rounded-card border border-line bg-page px-3">
													{items.map((p) => {
														const selected = p.id === projectId;
														return (
															<button
																key={p.id}
																type="button"
																onClick={() => {
																	setProjectId(p.id);
																	setSheet("none");
																}}
																className="flex w-full items-center gap-2.5 border-b border-line py-2.5 text-left last:border-b-0"
															>
																<div className="min-w-0 flex-1">
																	<div className="flex items-center gap-1.5">
																		<span className="truncate text-[14px] font-medium text-ink">
																			{p.name}
																		</span>
																		{p.recent ? (
																			<span className="rounded-full bg-card2 px-1.5 py-0.5 text-[10px] text-dim">
																				最近
																			</span>
																		) : null}
																	</div>
																	<div className="mt-0.5 truncate font-mono text-[11px] text-dim">
																		{p.path}
																	</div>
																</div>
																{selected ? (
																	<span className="icon-[lucide--check] size-4.5 shrink-0 text-ink" />
																) : null}
															</button>
														);
													})}
												</div>
											</div>
										);
									})}
								</div>

								<p className="mt-3 px-1 text-[12px] text-dim">
									切换后自动设为下次默认项目，无需重复选择。
								</p>
							</div>
						) : (
							<div className="min-h-0 flex-1 overflow-auto">
								<div className="text-[12px] font-medium text-dim">模型供应商</div>
								<div className="mt-2 flex gap-1.5">
									{providers.map((p) => (
										<button
											key={p.id}
											type="button"
											onClick={() => {
												setProviderId(p.id);
												setModelId(p.models[0].id);
											}}
											className={`h-9 flex-1 rounded-full text-[13px] font-medium ${
												providerId === p.id ? "bg-pill text-pill-ink" : "bg-card2 text-ink2"
											}`}
										>
											{p.name}
										</button>
									))}
								</div>

								<div className="mt-4 text-[12px] font-medium text-dim">模型</div>
								<div className="mt-2 rounded-card border border-line bg-page px-3">
									{currentProvider.models.map((m) => {
										const selected = m.id === modelId;
										return (
											<button
												key={m.id}
												type="button"
												onClick={() => setModelId(m.id)}
												className="flex w-full items-center justify-between border-b border-line py-3 text-left last:border-b-0"
											>
												<span className="text-[14px] font-medium text-ink">{m.label}</span>
												{selected ? (
													<span className="icon-[lucide--check] size-4.5 text-ink" />
												) : (
													<span className="size-4 rounded-full border border-line" />
												)}
											</button>
										);
									})}
								</div>

								<div className="mt-4 flex items-center justify-between">
									<span className="text-[13px] font-medium text-ink">深度思考</span>
									<div className="flex gap-1">
										{thinkingLevels.map((lvl) => (
											<button
												key={lvl}
												type="button"
												onClick={() => setThinking(lvl)}
												className={`h-8 rounded-full px-3 text-[12px] font-medium ${
													thinking === lvl ? "bg-pill text-pill-ink" : "bg-card2 text-ink2"
												}`}
											>
												{thinkingLabels[lvl]}
											</button>
										))}
									</div>
								</div>

								<button
									type="button"
									onClick={() => setSheet("none")}
									className="mt-5 h-11 w-full rounded-full bg-pill text-[14px] font-medium text-pill-ink"
								>
									应用并记住默认模型
								</button>
							</div>
						)}
					</div>
				</div>
			) : null}
		</div>
	);
}
