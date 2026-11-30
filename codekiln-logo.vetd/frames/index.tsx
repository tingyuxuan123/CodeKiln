export const frame = { width: 1080, height: 1440, title: "标识 · 主形态" };

import { CkMark } from "../components/CkMark";

export default function Index() {
	return (
		<div className="flex h-full flex-col justify-between bg-surface p-20 text-surface-foreground">
			<div className="flex items-baseline justify-between font-mono text-[12px] text-muted">
				<span>CodeKiln</span>
				<span>标识</span>
			</div>

			<div className="flex flex-col items-start">
				<CkMark size={430} />
				<div className="mt-14 font-display text-[104px] font-medium leading-none tracking-[-0.045em]">
					CodeKiln
				</div>
				<p className="mt-9 max-w-[560px] text-[21px] leading-[1.55] text-muted">
					C 是腔，窑膛的剖面：一个容器，朝右开 96°，只在口子中间留一颗点。
					这颗蓝点是整个标识里唯一的彩色，其余全是单色。
				</p>
			</div>

			<div className="flex items-baseline justify-between border-t border-border pt-7 font-mono text-[12px] text-muted">
				<span>环厚 110 · 开口 96° · 单颗强调色</span>
				<span>512 · 256 · 128 · 64</span>
			</div>
		</div>
	);
}
