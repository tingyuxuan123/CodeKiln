export const frame = { width: 1080, height: 1440, title: "尺寸" };

import { CkMark } from "../components/CkMark";

export default function Sizes() {
	return (
		<div className="flex h-full flex-col justify-between bg-surface p-20 text-surface-foreground">
			<div className="flex items-baseline justify-between font-mono text-[12px] text-muted">
				<span>CodeKiln</span>
				<span>尺寸</span>
			</div>

			<div className="flex flex-col gap-y-20">
				<div className="flex flex-col gap-6">
					<div className="flex items-end gap-8">
						{[256, 160, 96, 64, 48].map((s) => (
							<CkMark key={s} size={s} />
						))}
					</div>
					<span className="font-mono text-[11px] text-muted">256 · 160 · 96 · 64 · 48</span>
				</div>

				<div className="flex flex-col gap-6">
					<div className="flex items-end gap-6">
						{[40, 32, 24, 16].map((s) => (
							<CkMark key={s} size={s} />
						))}
						<span className="ml-4 pb-1 text-[17px] text-muted">16px 仍读得出 C。</span>
					</div>
					<span className="font-mono text-[11px] text-muted">40 · 32 · 24 · 16</span>
				</div>

				<div className="flex items-end gap-10">
					<CkMark size={150} plate={false} />
					<CkMark size={150} plate={false} mono />
					<p className="max-w-[380px] pb-2 text-[17px] leading-relaxed text-muted">
						左：不带板的墨色版，用于页眉与文档。中：单色版，托盘与通知使用，
						系统自行着色，蓝点跟着压黑。
					</p>
				</div>
			</div>

			<div className="flex items-baseline justify-between border-t border-border pt-7 font-mono text-[12px] text-muted">
				<span>一个标记走全部尺寸，不做双字母分级</span>
				<span>256 → 16</span>
			</div>
		</div>
	);
}
