import { useState } from "react";
import { TopBar } from "../TopBar";

type Step = "scan" | "paste" | "verify";

/**
 * 添加电脑 / 配对流程：
 * - 默认沉浸式扫码取景框（去掉旧版忘删的「已扫码，看核验码」调试按钮）；
 * - 粘贴配对链接退为底部次要入口 / 弹层，不再挤占取景空间；
 * - 识别成功后自动进入 6 位核验码页等待桌面端点击允许。
 */
export function PairingScreen(props: { initialStep?: Step }) {
	const [step, setStep] = useState<Step>(props.initialStep ?? "scan");
	const [code, setCode] = useState("");
	const [pasteOpen, setPasteOpen] = useState(props.initialStep === "paste");

	if (step === "verify") {
		return (
			<div className="flex h-full flex-col bg-page">
				<TopBar title="核对验证码" backTo="/pairing" />
				<div className="flex min-h-0 flex-1 flex-col px-5 pt-4">
					<div className="flex items-center gap-2.5 rounded-card bg-card px-4 py-3">
						<span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-card2 text-ink">
							<span className="icon-[lucide--laptop] size-4.5" />
						</span>
						<div className="min-w-0 flex-1">
							<div className="truncate text-[15px] font-semibold text-ink">MacBook Pro</div>
							<div className="text-[12px] text-dim">已建立端到端加密通道</div>
						</div>
						<span className="rounded-full bg-green/12 px-2 py-0.5 text-[11px] font-medium text-green">
							局域网直连
						</span>
					</div>

					<div className="mt-6 flex-1">
						<p className="text-[14px] leading-relaxed text-ink2">
							请确认电脑屏幕上显示的 6 位安全码与下方完全一致，然后在电脑端点击「允许配对」。
						</p>

						<div className="mt-5 rounded-card border border-line bg-card px-4 py-8 text-center">
							<div className="text-[12px] text-dim">安全核验码</div>
							<div className="mt-2 font-mono text-[40px] font-semibold tracking-[0.18em] text-ink">
								3F9 A2C
							</div>
							<div className="mt-4 inline-flex items-center gap-2 rounded-full bg-card2 px-3 py-1.5 text-[12px] text-yellow">
								<span className="icon-[lucide--loader-circle] size-3.5 animate-spin" />
								等待电脑确认中…（剩余 52s）
							</div>
						</div>

						<div className="mt-4 flex items-start gap-2 px-1 text-[12px] leading-relaxed text-dim">
							<span className="icon-[lucide--shield-alert] mt-0.5 size-4 shrink-0 text-faint" />
							<span>若两侧数字不一致，请立即取消，不要在电脑端点击允许。</span>
						</div>
					</div>
				</div>

				<div className="shrink-0 px-5 pb-7 pt-2">
					<button
						type="button"
						onClick={() => setStep("scan")}
						className="h-12 w-full rounded-full border border-line bg-card text-[15px] font-medium text-ink"
					>
						取消配对
					</button>
				</div>
			</div>
		);
	}

	return (
		<div className="relative flex h-full flex-col bg-page">
			<TopBar title="添加电脑" subtitle="扫描电脑端配对二维码" backTo="/computers" />

			<div className="flex min-h-0 flex-1 flex-col px-4 pb-5">
				<div className="rounded-card bg-card px-3.5 py-2.5 text-[13px] leading-relaxed text-ink2">
					在电脑 CodeKiln 打开 <span className="font-medium text-ink">设置 → 手机配对</span>，
					将镜头对准屏幕二维码。
				</div>

				{/* 沉浸式扫码取景框 */}
				<div className="relative mt-3.5 flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden rounded-[26px] border border-line bg-[#101215]">
					{/* 四个取景角标 */}
					<div className="relative flex size-52 items-center justify-center">
						<span className="absolute left-0 top-0 size-7 rounded-tl-xl border-l-[3px] border-t-[3px] border-white/90" />
						<span className="absolute right-0 top-0 size-7 rounded-tr-xl border-r-[3px] border-t-[3px] border-white/90" />
						<span className="absolute bottom-0 left-0 size-7 rounded-bl-xl border-b-[3px] border-l-[3px] border-white/90" />
						<span className="absolute bottom-0 right-0 size-7 rounded-br-xl border-b-[3px] border-r-[3px] border-white/90" />
						<div className="h-[2px] w-44 rounded-full bg-blue/80 shadow-[0_0_12px_rgba(59,130,246,0.9)]" />
					</div>
					<p className="mt-5 text-[13px] text-white/75">将二维码放入框内，自动识别</p>

					{/* 相机辅助按钮（手电筒） */}
					<button
						type="button"
						aria-label="打开手电筒"
						className="absolute bottom-4 right-4 flex size-10 items-center justify-center rounded-full bg-white/12 text-white"
					>
						<span className="icon-[lucide--flashlight] size-4.5" />
					</button>
				</div>

				<div className="mt-4 flex flex-col gap-2">
					<button
						type="button"
						onClick={() => setPasteOpen(true)}
						className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-card text-[14px] font-medium text-ink"
					>
						<span className="icon-[lucide--clipboard-paste] size-4 text-dim" />
						改用配对链接粘贴
					</button>
					<p className="px-2 text-center text-[11px] leading-relaxed text-dim">
						端到端加密 · 密钥仅加密保存在本机，每台电脑独立授权可随时移除
					</p>
				</div>
			</div>

			{/* 粘贴配对链接 BottomSheet */}
			{pasteOpen ? (
				<div className="absolute inset-0 flex flex-col justify-end bg-black/55">
					<div className="rounded-t-sheet bg-card px-5 pb-8 pt-3">
						<div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line" />
						<div className="flex items-center justify-between">
							<h2 className="text-[17px] font-semibold text-ink">粘贴配对链接</h2>
							<button
								type="button"
								onClick={() => setPasteOpen(false)}
								className="flex size-8 items-center justify-center rounded-full bg-card2 text-dim"
							>
								<span className="icon-[lucide--x] size-4" />
							</button>
						</div>
						<p className="mt-1.5 text-[13px] text-dim">
							从电脑端复制以 <span className="font-mono">codekiln://pair#</span> 开头的链接。
						</p>
						<textarea
							value={code}
							onChange={(e) => setCode(e.target.value)}
							rows={3}
							placeholder="codekiln://pair#v3/…"
							className="mt-3 w-full resize-none rounded-control border border-line bg-page p-3 font-mono text-[13px] text-ink outline-none placeholder:text-faint"
						/>
						<button
							type="button"
							disabled={code.trim() === ""}
							onClick={() => {
								setPasteOpen(false);
								setStep("verify");
							}}
							className="mt-3 h-12 w-full rounded-full bg-pill text-[15px] font-medium text-pill-ink disabled:bg-card2 disabled:text-faint"
						>
							开始配对
						</button>
					</div>
				</div>
			) : null}
		</div>
	);
}
