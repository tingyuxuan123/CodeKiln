import { useState } from "react";
import { useNavigate } from "react-router";
import { TopBar } from "../TopBar";
import { hosts, projects, providers } from "../data";

const thinkingLevels = ["low", "medium", "high"];

export function NewTaskScreen() {
	const navigate = useNavigate();
	const online = hosts.filter((h) => h.status === "online");
	const [hostId, setHostId] = useState(online[0]?.id ?? "");
	const selectable = projects.filter((p) => !p.archived && p.kind !== "ssh");
	const [projectId, setProjectId] = useState(selectable[0]?.id ?? "");
	const [providerId, setProviderId] = useState(providers[0].id);
	const provider = providers.find((p) => p.id === providerId) ?? providers[0];
	const [modelId, setModelId] = useState(provider.models[0].id);
	const [reasoning, setReasoning] = useState(true);
	const [thinking, setThinking] = useState("medium");
	const [first, setFirst] = useState("");
	const sshProjects = projects.filter((p) => p.kind === "ssh");

	return (
		<div className="flex h-full flex-col bg-page">
			<TopBar title="新建任务" backTo="/" />
			<div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
				<section className="rounded-card bg-card p-4">
					<h2 className="text-[13px] text-dim">电脑</h2>
					<div className="mt-2 flex flex-col gap-1.5">
						{online.map((host) => (
							<button
								key={host.id}
								type="button"
								onClick={() => setHostId(host.id)}
								className={`flex h-11 items-center gap-2 rounded-control px-3 text-left text-[15px] ${
									hostId === host.id ? "bg-card2 text-ink" : "text-ink2"
								}`}
							>
								<span
									className={`size-2 shrink-0 rounded-full ${
										hostId === host.id ? "bg-pill" : "bg-line"
									}`}
								/>
								<span className="min-w-0 flex-1 truncate">{host.name}</span>
								<span className="shrink-0 whitespace-nowrap font-mono text-[12px] text-dim">
									{host.transport === "direct" ? "直连" : "中继"}
									{host.rtt != null ? ` ${host.rtt}ms` : ""}
								</span>
							</button>
						))}
					</div>
				</section>

				<section className="mt-3 rounded-card bg-card p-4">
					<h2 className="text-[13px] text-dim">项目</h2>
					<div className="mt-2 flex flex-wrap gap-1.5">
						{selectable.map((project) => (
							<button
								key={project.id}
								type="button"
								onClick={() => setProjectId(project.id)}
								className={`h-9 rounded-full px-3.5 text-[14px] ${
									projectId === project.id ? "bg-pill text-pill-ink" : "bg-card2 text-ink2"
								}`}
							>
								{project.name}
							</button>
						))}
					</div>
					{sshProjects.length > 0 ? (
						<p className="mt-2.5 text-[12px] leading-relaxed text-dim">
							{sshProjects.map((p) => p.name).join("、")} 是 SSH 项目，手机上不能新建。
						</p>
					) : null}
				</section>

				<section className="mt-3 rounded-card bg-card p-4">
					<h2 className="text-[13px] text-dim">模型</h2>
					<div className="mt-2 flex gap-1.5">
						{providers.map((p) => (
							<button
								key={p.id}
								type="button"
								onClick={() => {
									setProviderId(p.id);
									setModelId(p.models[0].id);
								}}
								className={`h-9 rounded-full px-3.5 text-[14px] ${
									providerId === p.id ? "bg-pill text-pill-ink" : "bg-card2 text-ink2"
								}`}
							>
								{p.name}
							</button>
						))}
					</div>
					<div className="mt-2 flex flex-wrap gap-1.5">
						{provider.models.map((model) => (
							<button
								key={model.id}
								type="button"
								onClick={() => setModelId(model.id)}
								className={`h-9 rounded-full px-3.5 text-[14px] ${
									modelId === model.id ? "bg-card2 text-ink" : "text-ink2"
								}`}
							>
								{model.label}
							</button>
						))}
					</div>
					<div className="mt-3 flex items-center gap-3 border-t border-line pt-3">
						<span className="text-[14px] text-ink">思考深度</span>
						<div className="ml-auto flex gap-1">
							{thinkingLevels.map((level) => (
								<button
									key={level}
									type="button"
									onClick={() => {
										setReasoning(true);
										setThinking(level);
									}}
									className={`h-8 rounded-full px-3 text-[13px] ${
										reasoning && thinking === level
											? "bg-pill text-pill-ink"
											: "bg-card2 text-ink2"
									}`}
								>
									{level}
								</button>
							))}
						</div>
					</div>
				</section>

			</div>
			<div className="shrink-0 px-4 pb-6 pt-2">
				<label className="mb-2 block">
					<span className="text-[13px] text-dim">首条指令（可选）</span>
					<input
						value={first}
						onChange={(e) => setFirst(e.target.value)}
						placeholder="创建后立刻发送"
						className="mt-1.5 h-11 w-full rounded-control border border-line bg-card px-3 text-[15px] text-ink outline-none placeholder:text-faint"
					/>
				</label>
				<button
					type="button"
					disabled={hostId === "" || projectId === ""}
					onClick={() => navigate(`/conversation/${hostId}/s1`)}
					className="h-12 w-full rounded-full bg-pill text-[15px] font-medium text-pill-ink disabled:bg-card2 disabled:text-faint"
				>
					创建任务
				</button>
			</div>
		</div>
	);
}
