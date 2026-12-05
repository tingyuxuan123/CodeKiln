import { useState } from "react";
import { Link } from "react-router";
import { IconAction, TopBar } from "../TopBar";
import { TransportLabel } from "../TransportLabel";
import { hosts, sessions } from "../data";

export function ComputersScreen() {
	const [removing, setRemoving] = useState<string | null>(null);
	const [copied, setCopied] = useState<string | null>(null);
	return (
		<div className="flex h-full flex-col bg-page">
			<TopBar
				title="我的电脑"
				subtitle={`${hosts.length} 台已配对 · ${hosts.filter((h) => h.status === "online").length} 台在线`}
				backTo="/"
				actions={<IconAction to="/pairing" icon="icon-[lucide--plus]" label="配对新电脑" />}
			/>
			<div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
				<div className="flex flex-col gap-2.5">
					{hosts.map((host) => {
						const count = sessions.filter((s) => s.hostId === host.id).length;
						return (
							<div key={host.id} className="rounded-card bg-card p-4">
								<div className="flex items-start gap-3">
									<div className="min-w-0 flex-1">
										<div className="truncate text-[16px] font-medium text-ink">{host.name}</div>
										<div className="mt-1">
											<TransportLabel
												status={host.status}
												transport={host.transport}
												standby={host.standby}
												rtt={host.rtt}
											/>
										</div>
									</div>
									<span className="shrink-0 font-mono text-[12px] tabular-nums text-dim">
										{count} 个会话
									</span>
								</div>
								{host.error ? <p className="mt-2 text-[13px] text-red">{host.error}</p> : null}
								<div className="mt-3 flex items-center gap-4 text-[12px] text-dim">
									<span>局域网地址 {host.addresses}</span>
									<span>热备 {host.standby ? "就绪" : "未建立"}</span>
								</div>
								<div className="mt-3 flex items-center gap-4 text-[13px]">
									<button type="button" className="text-ink">
										立即重连
									</button>
									<button
										type="button"
										onClick={() => setCopied(copied === host.id ? null : host.id)}
										className="text-ink2"
									>
										{copied === host.id ? "收起诊断" : "复制诊断"}
									</button>
									<button
										type="button"
										onClick={() => setRemoving(host.id)}
										className="ml-auto text-red"
									>
										移除凭据
									</button>
								</div>
								{copied === host.id ? (
									<pre className="mt-2 overflow-auto rounded-control bg-card2 p-2.5 font-mono text-[11px] leading-[16px] text-dim">
										{`app 0.4.2 · protocol v1\n${host.name} · ${host.status} · ${host.transport}\nrtt ${host.rtt ?? "-"} ms · lan ${host.addresses}\n${host.error ?? "no error"}`}
									</pre>
								) : null}
							</div>
						);
					})}
				</div>

				<p className="mt-4 px-1 text-[12px] leading-relaxed text-dim">
					诊断只含版本、连接状态、传输方式、RTT 和最近错误码，不含密钥或地址。
				</p>
			</div>
			<div className="shrink-0 px-4 pb-6 pt-2">
				<Link
					to="/pairing"
					className="flex h-12 w-full items-center justify-center rounded-full bg-pill text-[15px] font-medium text-pill-ink"
				>
					配对新电脑
				</Link>
			</div>

			{removing ? (
				<div className="absolute inset-0 flex items-center justify-center bg-black/50 px-6">
					<div className="w-full rounded-sheet bg-card p-5">
						<h2 className="text-[17px] font-semibold text-ink">
							移除 {hosts.find((h) => h.id === removing)?.name}？
						</h2>
						<p className="mt-2 text-[14px] leading-relaxed text-ink2">
							会删除手机保存的该电脑密钥。桌面授权请在电脑的「设置 → 设备」里一并撤销。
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
								移除
							</button>
						</div>
					</div>
				</div>
			) : null}
		</div>
	);
}
