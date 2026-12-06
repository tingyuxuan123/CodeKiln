import { Link, useLocation } from "react-router";
import { withThemeRoute } from "../data";

/**
 * 首次启动 / 0 台已配对电脑的空状态引导页。
 * 新用户安装后第一时间明确价值并一键进入扫码配对，而不是面对一个空白列表。
 */
export function OnboardingScreen() {
	const { pathname } = useLocation();
	const features = [
		{
			icon: "icon-[lucide--shield-check]",
			title: "离桌随时审批与回复",
			desc: "敏感命令审批、AI 提问第一时间推送到手机，不用守在屏幕前",
		},
		{
			icon: "icon-[lucide--folder-kanban]",
			title: "多台电脑按项目聚合",
			desc: "Mac 与台式机上的 AI 会话统一浏览，点一下项目直接开聊",
		},
		{
			icon: "icon-[lucide--lock]",
			title: "端到端加密直连",
			desc: "局域网自动直连，出门切中继，密钥仅保存在本机安全芯片",
		},
	];

	return (
		<div className="flex h-full flex-col bg-page px-5 pb-8 pt-6">
			<div className="flex flex-1 flex-col justify-center">
				<div className="flex size-14 items-center justify-center rounded-[18px] bg-pill text-pill-ink">
					<span className="icon-[lucide--flame] size-7" />
				</div>

				<h1 className="mt-5 font-display text-[28px] font-semibold leading-tight tracking-tight text-ink">
					口袋里的 CodeKiln
				</h1>
				<p className="mt-2 text-[15px] leading-relaxed text-ink2">
					连接你电脑上的 CodeKiln 桌面端，随时查看进度、审批工具或发起新任务。
				</p>

				<div className="mt-7 flex flex-col gap-3">
					{features.map((item) => (
						<div
							key={item.title}
							className="flex items-start gap-3 rounded-card bg-card p-3.5"
						>
							<div className="flex size-9 shrink-0 items-center justify-center rounded-control bg-card2 text-ink">
								<span className={`${item.icon} size-4.5`} />
							</div>
							<div className="min-w-0 flex-1">
								<div className="text-[14px] font-semibold text-ink">{item.title}</div>
								<p className="mt-0.5 text-[12px] leading-relaxed text-dim">{item.desc}</p>
							</div>
						</div>
					))}
				</div>
			</div>

			<div className="shrink-0 pt-4">
				<Link
					to={withThemeRoute("/pairing", pathname)}
					className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-pill text-[15px] font-medium text-pill-ink"
				>
					<span className="icon-[lucide--scan-line] size-4.5" />
					扫码配对第一台电脑
				</Link>
				<Link
					to={withThemeRoute("/pairing", pathname)}
					className="mt-2.5 flex h-11 w-full items-center justify-center rounded-full bg-card text-[14px] font-medium text-ink2"
				>
					粘贴配对链接
				</Link>
				<p className="mt-3 text-center text-[12px] text-dim">
					在电脑端打开「设置 → 手机配对」即可生成二维码
				</p>
			</div>
		</div>
	);
}
