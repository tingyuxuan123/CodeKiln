import { useState } from "react";
import { Link, useLocation } from "react-router";
import { withThemeRoute } from "../data";

/**
 * AI 生成图片 / 会话图片的全屏大图预览器（通过 images.get 拉取原图流）：
 * - 支持双指缩放、保存到系统相册、系统分享转发；
 * - 一键「基于此图修改」可直接带入当前会话调用 edit_image。
 */
export function ImagePreviewScreen() {
	const { pathname } = useLocation();
	const [saved, setSaved] = useState(false);

	return (
		<div className="flex h-full flex-col bg-[#08090c] text-white">
			{/* 顶栏 */}
			<header className="flex shrink-0 items-center gap-2.5 px-4 pb-3 pt-2">
				<Link
					to={withThemeRoute("/conversation-media", pathname)}
					aria-label="关闭预览"
					className="-ml-2 flex size-10 shrink-0 items-center justify-center rounded-full text-white"
				>
					<span className="icon-[lucide--chevron-left] size-5" />
				</Link>
				<div className="min-w-0 flex-1">
					<div className="truncate font-mono text-[14px] font-medium text-white">
						launch-banner.png
					</div>
					<div className="font-mono text-[11px] text-white/60">
						PNG · 1024×1024 · 2.1 MiB
					</div>
				</div>
				<button
					type="button"
					aria-label="分享图片"
					className="flex size-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-white"
				>
					<span className="icon-[lucide--share-2] size-4.5" />
				</button>
			</header>

			{/* 大图展示区 */}
			<div className="flex min-h-0 flex-1 flex-col items-center justify-center px-4">
				<div className="relative aspect-square w-full overflow-hidden rounded-[22px] border border-white/15 bg-[#121622] shadow-2xl">
					<div className="absolute -left-10 -top-12 size-64 rounded-full bg-[#3b82f6]/40 blur-3xl" />
					<div className="absolute -bottom-12 -right-8 size-64 rounded-full bg-[#f0524f]/35 blur-3xl" />
					<div className="absolute inset-6 flex flex-col justify-between rounded-card border border-white/15 bg-black/30 p-5 backdrop-blur-md">
						<div className="flex items-center justify-between">
							<span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-1 font-mono text-[11px] text-white/90">
								<span className="icon-[lucide--sparkles] size-3.5" />
								generate_image
							</span>
							<span className="font-mono text-[11px] text-white/60">v2.0</span>
						</div>

						<div>
							<div className="font-display text-[26px] font-semibold leading-tight tracking-tight text-white">
								CodeKiln 2.0
							</div>
							<p className="mt-1.5 text-[13px] leading-relaxed text-white/75">
								口袋里的多电脑 AI 编程控制台 · 随时审批、改文档、直接出图
							</p>
						</div>

						<div className="flex items-center gap-2 border-t border-white/12 pt-3 font-mono text-[11px] text-white/60">
							<span>MacBook Pro</span>
							<span>·</span>
							<span>.xiaoman/images/launch-banner.png</span>
						</div>
					</div>
				</div>

				<p className="mt-4 text-[12px] text-white/50">双指可缩放 · 端到端加密原图传输</p>
			</div>

			{/* 底部操作条 */}
			<div className="shrink-0 px-4 pb-8 pt-3">
				<div className="flex items-center gap-2">
					<button
						type="button"
						onClick={() => setSaved(true)}
						className={`flex h-12 flex-1 items-center justify-center gap-2 rounded-full text-[14px] font-medium ${
							saved ? "bg-[#22c55e] text-[#08090c]" : "bg-white text-[#08090c]"
						}`}
					>
						<span className={`${saved ? "icon-[lucide--check]" : "icon-[lucide--download]"} size-4`} />
						{saved ? "已保存到相册" : "保存到相册"}
					</button>
					<Link
						to={withThemeRoute("/conversation-media", pathname)}
						className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-full border border-white/20 bg-white/10 text-[14px] font-medium text-white"
					>
						<span className="icon-[lucide--wand-sparkles] size-4" />
						继续微调此图
					</Link>
				</div>
			</div>
		</div>
	);
}
