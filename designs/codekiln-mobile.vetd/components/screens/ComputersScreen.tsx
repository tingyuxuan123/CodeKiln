import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { IconAction, TopBar } from "../TopBar";
import { TransportLabel } from "../TransportLabel";
import { hosts, projects, sessions, withThemeRoute } from "../data";

/**
 * 我的电脑（从「设置」或「收件箱状态胶囊」进入的二级管理页）：
 * - 不再占一级底部 Tab，因此左上角返回箭头逻辑完全自洽；
 * - 去掉底部与顶栏 `+` 重复的巨大按钮；
 * - 去掉面向工程师的默认外露黑话（如「局域网地址 2 / 热备 / 移除凭据」），
 *   改为点开「连接详情」再展示 RTT/热备/复制诊断，在线电脑不显示无意义的「立即重连」。
 */
export function ComputersScreen() {
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const [removing, setRemoving] = useState<string | null>(null);
	const [expandedDiag, setExpandedDiag] = useState<string | null>("mbp");

	const onlineCount = hosts.filter((h) => h.status === "online").length;

	return (
		<div className="relative flex h-full flex-col bg-page">
			<TopBar
				title="我的电脑"
				subtitle={`${hosts.length} 台已配对 · ${onlineCount} 台在线`}
				backTo="/settings"
				actions={<IconAction to="/pairing" icon="icon-[lucide--plus]" label="添加电脑" />}
			/>

			<div className="min-h-0 flex-1 overflow-auto px-4 pb-8 pt-1">
				<div className="flex flex-col gap-3">
					{hosts.map((host) => {
						const hostSessions = sessions.filter((s) => s.hostId === host.id).length;
						const hostProjects = projects.filter((p) => p.hostId === host.id && !p.archived).length;
						const isOffline = host.status === "offline";
						const isOpen = expandedDiag === host.id;

						return (
							<div key={host.id} className="rounded-card bg-card p-4">
								<div className="flex items-start gap-3">
									<div
										className={`flex size-10 shrink-0 items-center justify-center rounded-control ${
											isOffline ? "bg-card2 text-faint" : "bg-card2 text-ink"
										}`}
									>
										<span className="icon-[lucide--laptop] size-5" />
									</div>
									<div className="min-w-0 flex-1">
										<div className="flex items-center gap-2">
											<span className="truncate text-[16px] font-semibold text-ink">
												{host.name}
											</span>
										</div>
										<div className="mt-1">
											<TransportLabel
												status={host.status}
												transport={host.transport}
												standby={host.standby}
												rtt={host.rtt}
											/>
										</div>
									</div>
									{!isOffline ? (
										<button
											type="button"
											onClick={() => navigate(withThemeRoute("/projects", pathname))}
											className="shrink-0 rounded-full bg-card2 px-2.5 py-1 text-[12px] font-medium text-ink2"
										>
											{hostProjects} 项目 · {hostSessions} 会话
										</button>
									) : null}
								</div>

								{host.error ? (
									<div className="mt-3 flex items-center gap-2 rounded-control bg-red/10 px-3 py-2 text-[12px] text-red">
										<span className="icon-[lucide--wifi-off] size-3.5 shrink-0" />
										<span className="min-w-0 flex-1">{host.error}</span>
									</div>
								) : null}

								<div className="mt-3 flex items-center gap-3 border-t border-line pt-3 text-[13px]">
									{isOffline ? (
										<button
											type="button"
											className="h-8 rounded-full bg-pill px-3.5 text-[12px] font-medium text-pill-ink"
										>
											重新连接
										</button>
									) : null}
									<button
										type="button"
										onClick={() => setExpandedDiag(isOpen ? null : host.id)}
										className="flex items-center gap-1 text-ink2"
									>
										<span>{isOpen ? "收起详情" : "连接详情"}</span>
										<span
											className={`icon-[lucide--chevron-down] size-3.5 transition ${
												isOpen ? "rotate-180" : ""
											}`}
										/>
									</button>
									<button
										type="button"
										onClick={() => setRemoving(host.id)}
										className="ml-auto text-red"
									>
										移除电脑
									</button>
								</div>

								{isOpen ? (
									<div className="mt-3 rounded-control bg-page p-3">
										<div className="grid grid-cols-2 gap-2 text-[12px]">
											<div>
												<span className="text-dim">连接通道</span>
												<div className="mt-0.5 font-mono text-ink">
													{host.transport === "direct" ? "局域网直连 TCP" : "公网加密中继"}
												</div>
											</div>
											<div>
												<span className="text-dim">局域网热备</span>
												<div className="mt-0.5 font-mono text-ink">
													{host.standby ? `就绪（${host.addresses} 个地址）` : "未建立"}
												</div>
											</div>
										</div>
										<button
											type="button"
											className="mt-2.5 flex items-center gap-1.5 text-[12px] font-medium text-ink2"
										>
											<span className="icon-[lucide--copy] size-3.5" />
											复制诊断信息（不含密钥与 IP）
										</button>
									</div>
								) : null}
							</div>
						);
					})}
				</div>
			</div>

			{removing ? (
				<div className="absolute inset-0 flex items-center justify-center bg-black/55 px-6">
					<div className="w-full rounded-sheet bg-card p-5">
						<h2 className="text-[17px] font-semibold text-ink">
							移除 {hosts.find((h) => h.id === removing)?.name}？
						</h2>
						<p className="mt-2 text-[14px] leading-relaxed text-ink2">
							将删除手机上保存的配对密钥并断开连接。如需彻底撤销权限，请在电脑的「设置 → 手机配对」里移除本设备。
						</p>
						<div className="mt-4 flex gap-2">
							<button
								type="button"
								onClick={() => setRemoving(null)}
								className="h-11 flex-1 rounded-full border border-line text-[15px] text-ink"
							>
								取消
							</button>
							<button
								type="button"
								onClick={() => setRemoving(null)}
								className="h-11 flex-1 rounded-full bg-red text-[15px] font-medium text-white"
							>
								确认移除
							</button>
						</div>
					</div>
				</div>
			) : null}
		</div>
	);
}
