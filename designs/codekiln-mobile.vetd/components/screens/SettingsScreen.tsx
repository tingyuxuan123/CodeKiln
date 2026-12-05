import { useState } from "react";
import { TopBar } from "../TopBar";
import { appearance } from "../data";

const themes = [
	{ id: "system", label: "跟随系统" },
	{ id: "desktop", label: "跟随桌面" },
	{ id: "light", label: "浅色" },
	{ id: "dark", label: "深色" },
] as const;

/** 外观字段展平在 Catalog 顶层（catalog.ts 的 ...appearance），不是嵌套对象 */
export function SettingsScreen() {
	const [theme, setTheme] = useState<(typeof themes)[number]["id"]>("desktop");
	const [compact, setCompact] = useState(appearance.compactReadOnlyTools ?? false);
	const [liveReasoning, setLiveReasoning] = useState(appearance.expandLiveReasoning ?? false);
	const [notifications, setNotifications] = useState(false);
	return (
		<div className="flex h-full flex-col bg-page">
			<TopBar title="设置" subtitle="手机端 · 只影响这台手机" />
			<div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
				<section className="rounded-card bg-card p-4">
					<h2 className="text-[13px] text-dim">外观</h2>
					<div className="mt-2 flex flex-wrap gap-1.5">
						{themes.map((item) => (
							<button
								key={item.id}
								type="button"
								onClick={() => setTheme(item.id)}
								className={`h-9 rounded-full px-3.5 text-[14px] ${
									theme === item.id ? "bg-pill text-pill-ink" : "bg-card2 text-ink2"
								}`}
							>
								{item.label}
							</button>
						))}
					</div>
					<p className="mt-2.5 text-[12px] leading-relaxed text-dim">
						桌面当前是 {appearance.theme === "dark" ? "深色" : appearance.theme}。
					</p>
				</section>

				<section className="mt-3 rounded-card bg-card">
					<ToggleRow
						label="只读工具自动折叠"
						hint="read / grep / glob 收成一行"
						checked={compact}
						onChange={setCompact}
					/>
					<ToggleRow
						label="流式思考自动展开"
						hint="思考进行中直接显示内容"
						checked={liveReasoning}
						onChange={setLiveReasoning}
					/>
					<ToggleRow
						label="后台提醒"
						hint="审批、提问、任务完成时通知"
						checked={notifications}
						onChange={setNotifications}
					/>
				</section>

				<section className="mt-3 rounded-card bg-card p-4">
					<h2 className="text-[13px] text-dim">存储</h2>
					<div className="mt-1.5 flex items-baseline gap-2">
						<span className="font-mono text-[20px] tabular-nums text-ink">38.4 MiB</span>
						<span className="text-[13px] text-dim">图片与文件缓存</span>
					</div>
					<button type="button" className="mt-3 h-9 rounded-full bg-card2 px-3.5 text-[14px] text-ink2">
						清理缓存
					</button>
				</section>

				<section className="mt-3 rounded-card bg-card">
					<InfoRow label="版本" value="0.4.2" />
					<InfoRow label="协议" value="v1" />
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
				<span className="block text-[15px] text-ink">{props.label}</span>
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
			<span className="flex-1 text-[15px] text-ink">{props.label}</span>
			<span className="font-mono text-[13px] tabular-nums text-dim">{props.value}</span>
		</div>
	);
}
