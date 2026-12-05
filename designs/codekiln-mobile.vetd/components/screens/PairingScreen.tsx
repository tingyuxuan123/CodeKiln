import { useState } from "react";
import { TopBar } from "../TopBar";

type Step = "paste" | "handshake" | "verify";

export function PairingScreen() {
	const [code, setCode] = useState("");
	const [step, setStep] = useState<Step>("paste");
	return (
		<div className="flex h-full flex-col bg-page">
			<TopBar title="添加电脑" backTo="/" />
			<div className="flex min-h-0 flex-1 flex-col overflow-auto px-4 pb-4">
				{step === "paste" ? (
					<>
						<p className="text-[15px] leading-relaxed text-ink2">
							在电脑 CodeKiln 打开「设置 → 设备」，生成配对二维码。
						</p>
						<div className="mt-4 flex min-h-[200px] flex-1 items-center justify-center rounded-card border border-line bg-card">
							<div className="flex flex-col items-center gap-2 text-dim">
								<span className="icon-[lucide--scan-line] size-8" />
								<span className="text-[13px]">对准二维码</span>
							</div>
						</div>
						<label className="mt-4 block text-[13px] text-dim">或者粘贴配对链接</label>
						<textarea
							value={code}
							onChange={(e) => setCode(e.target.value)}
							rows={3}
							placeholder="codekiln://pair#…"
							className="mt-1.5 w-full resize-none rounded-control border border-line bg-card p-3 font-mono text-[13px] text-ink outline-none placeholder:text-faint"
						/>
						<button
							type="button"
							disabled={code.trim() === ""}
							onClick={() => setStep("handshake")}
							className="mt-3 h-12 w-full rounded-full bg-pill text-[15px] font-medium text-pill-ink disabled:bg-card2 disabled:text-faint"
						>
							开始配对
						</button>
						<p className="mt-4 text-[12px] leading-relaxed text-dim">
							密钥只在本机 Android Keystore 加密保存；每台电脑独立授权，可随时移除。
						</p>
					</>
				) : step === "handshake" ? (
					<div className="flex flex-col items-center gap-3 py-24">
						<span className="icon-[lucide--loader-circle] size-8 animate-spin text-dim" />
						<p className="text-[15px] text-ink2">正在建立端到端加密连接…</p>
						<button type="button" onClick={() => setStep("paste")} className="mt-2 text-[14px] text-dim">
							取消配对
						</button>
					</div>
				) : (
					<div className="py-12">
						<p className="text-[14px] leading-relaxed text-ink2">
							请核对电脑显示的 6 位码，仅在一致时在电脑点击允许。
						</p>
						<div className="mt-5 rounded-card bg-card py-8 text-center">
							<div className="font-mono text-[40px] font-medium tracking-[0.14em] text-ink">3F9A2C</div>
						</div>
						<p className="mt-4 text-center text-[13px] text-yellow">等待桌面确认…</p>
					</div>
				)}
			</div>
			<div className="shrink-0 px-4 pb-6">
				{step === "verify" ? null : (
					<button
						type="button"
						onClick={() => setStep("verify")}
						className="h-11 w-full text-[14px] text-dim"
					>
						已扫码，看核验码
					</button>
				)}
			</div>
		</div>
	);
}
