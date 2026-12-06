import { useState } from "react";
import { Link, useLocation } from "react-router";
import { TopBar } from "../TopBar";
import { appearance, hosts, withThemeRoute } from "../data";

const themes = [
	{ id: "system", label: "跟随系统" },
	{ id: "light", label: "浅色" },
	{ id: "dark", label: "深色" },
] as const;

const notifyModes = [
	{ id: "attention", label: "仅审批与提问" },
	{ id: "all", label: "全部（含完成）" },
] as const;

/**
 * 设置（一级 Tab）：
 * - 首卡承接「我的电脑」汇总入口与状态点，点击进入二级管理页；
 * - 明确提供「默认新建偏好」（自动记住上次项目 + 默认模型），解释零配置新建会话的来源；
 * - 去掉多电脑下有歧义的「跟随桌面」主题，改为清晰的 3 选 1；
 * - 后台通知默认开启并提供粒度选择。
 */
export function SettingsScreen() {
	const { pathname } = useLocation();
	const [theme, setTheme] = useState<(typeof themes)[number]["id"]>("system");
	const [notifyMode, setNotifyMode] = useState<(typeof notifyModes)[number]["id"]>("attention");
	const [compact, setCompact] = useState(appearance.compactReadOnlyTools ?? true);
	const [liveReasoning, setLiveReasoning] = useState(appearance.expandLiveReasoning ?? true);
	const [notifications, setNotifications] = useState(true);

	const online = hosts.filter((h) => h.status === "online");
	const offline = hosts.filter((h) => h.status !== "online");

	return (
		<div className="flex h-full flex-col bg-page">
			<TopBar title="设置" />

			<div className="min-h-0 flex-1 overflow-auto px-4 pb-6">
				{/* 我的电脑入口卡 */}
				<Link
					to={withThemeRoute("/computers", pathname)}
					className="flex items-center gap-3 rounded-card bg-card p-4"
				>
					<div className="flex size-10 shrink-0 items-center justify-center rounded-control bg-card2 text-ink">
						<span className="icon-[lucide--laptop] size-5" />
					</div>
					<div className="min-w-0 flex-1">
						<div className="flex items-center gap-2">
							<span className="text-[15px] font-semibold text-ink">我的电脑</span>
							<span className="rounded-full bg-green/12 px-2 py-0.5 text-[11px] font-medium text-green">
								{online.length} 台在线
							</span>
						</div>
						<p className="mt-0.5 truncate text-[12px] text-dim">
							{online.map((h) => h.name).join("、")}
							{offline.length > 0 ? ` · ${offline[0].name} 离线` : ""}
						</p>
					</div>
					<span className="icon-[lucide--chevron-right] size-4.5 shrink-0 text-faint" />
				</Link>

				{/* 默认新建偏好：让用户掌控“记住上次”的行为 */}
				<section className="mt-3 rounded-card bg-card">
					<div className="px-4 pb-1 pt-3 text-[12px] font-medium text-dim">新建会话默认</div>
					<Link
						to={withThemeRoute("/new-picker", pathname)}
						className="flex items-center gap-3 border-b border-line px-4 py-3"
					>
						<span className="flex-1 text-[14px] text-ink">默认项目与电脑</span>
						<span className="text-[13px] text-dim">记住上次（EnsoCode/kit）</span>
						<span className="icon-[lucide--chevron-right] size-4 text-faint" />
					</Link>
					<Link
						to={withThemeRoute("/new-picker", pathname)}
						className="flex items-center gap-3 px-4 py-3"
					>
						<span className="flex-1 text-[14px] text-ink">默认模型</span>
						<span className="text-[13px] text-dim">Sonnet 4.5 · 思考中</span>
						<span className="icon-[lucide--chevron-right] size-4 text-faint" />
					</Link>
				</section>

				{/* 外观 */}
				<section className="mt-3 rounded-card bg-card p-4">
					<h2 className="text-[12px] font-medium text-dim">外观主题</h2>
					<div className="mt-2.5 flex gap-1.5">
						{themes.map((item) => (
							<button
								key={item.id}
								type="button"
								onClick={() => setTheme(item.id)}
								className={`h-9 flex-1 rounded-full text-[13px] font-medium ${
									theme === item.id ? "bg-pill text-pill-ink" : "bg-card2 text-ink2"
								}`}
							>
								{item.label}
							</button>
						))}
					</div>
				</section>

				{/* 提醒与阅读体验 */}
				<section className="mt-3 rounded-card bg-card">
					<ToggleRow
						label="离桌通知提醒"
						hint="后台保持连接，及时推送需要你确认的事件"
						checked={notifications}
						onChange={setNotifications}
					/>
					{notifications ? (
						<div className="flex items-center gap-1.5 border-b border-line px-4 pb-3 pt-1">
							{notifyModes.map((m) => (
								<button
									key={m.id}
									type="button"
									onClick={() => setNotifyMode(m.id)}
									className={`h-8 flex-1 rounded-full text-[12px] font-medium ${
										notifyMode === m.id ? "bg-pill text-pill-ink" : "bg-card2 text-ink2"
									}`}
								>
									{m.label}
								</button>
							))}
						</div>
					) : null}
					<ToggleRow
						label="只读工具自动合并"
						hint="连续的 read / grep / glob 折叠为一行"
						checked={compact}
						onChange={setCompact}
					/>
					<ToggleRow
						label="流式思考自动展开"
						hint="模型思考进行中直接展示内容"
						checked={liveReasoning}
						onChange={setLiveReasoning}
					/>
				</section>

				{/* 存储与关于 */}
				<section className="mt-3 rounded-card bg-card">
					<div className="flex items-center gap-3 border-b border-line px-4 py-3">
						<div className="min-w-0 flex-1">
							<div className="text-[14px] text-ink">图片与文件缓存</div>
							<div className="mt-0.5 font-mono text-[12px] text-dim">38.4 MiB</div>
						</div>
						<button
							type="button"
							className="h-8 rounded-full bg-card2 px-3 text-[12px] font-medium text-ink2"
						>
							清理
						</button>
					</div>
					<InfoRow label="客户端版本" value="0.4.2 (协议 v1)" />
					<InfoRow label="开源许可" value="查看" />
				</section>
			</div>
		</div>
	);
}

function ToggleRow(props: {
	label: string;
	hint: string;
	checked: boolean;
	onChange: (value: boolean) => void;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={props.checked}
			onClick={() => props.onChange(!props.checked)}
			className="flex w-full items-center gap-3 border-b border-line px-4 py-3 text-left last:border-b-0"
		>
			<span className="min-w-0 flex-1">
				<span className="block text-[14px] font-medium text-ink">{props.label}</span>
				<span className="mt-0.5 block text-[12px] text-dim">{props.hint}</span>
			</span>
			<span
				className={`relative h-7 w-12 shrink-0 rounded-full transition ${
					props.checked ? "bg-pill" : "bg-card2"
				}`}
			>
				<span
					className={`absolute top-1 size-5 rounded-full transition-all ${
						props.checked ? "left-6 bg-pill-ink" : "left-1 bg-faint"
					}`}
				/>
			</span>
		</button>
	);
}

function InfoRow(props: { label: string; value: string }) {
	return (
		<div className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-b-0">
			<span className="flex-1 text-[14px] text-ink">{props.label}</span>
			<span className="font-mono text-[12px] tabular-nums text-dim">{props.value}</span>
		</div>
	);
}
