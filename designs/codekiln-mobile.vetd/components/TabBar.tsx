import { Link, useLocation } from "react-router";
import { pendingTotal, sessions } from "./data";

/**
 * 全应用唯一的底部导航定义：三个平级目的地。
 * 导航退后——选中态只换文字色，不填药丸；唯一的颜色是收件箱上的待处理红点。
 */
const items = [
	{ to: "/", label: "会话", icon: "icon-[lucide--inbox]" },
	{ to: "/computers", label: "电脑", icon: "icon-[lucide--laptop]" },
	{ to: "/settings", label: "设置", icon: "icon-[lucide--settings]" },
];

export function TabBar() {
	const { pathname } = useLocation();
	const attention = sessions.filter((s) => pendingTotal(s) > 0).length;
	return (
		<nav aria-label="主导航" className="shrink-0 border-t border-line bg-page px-4 pb-[34px] pt-2">
			<div className="flex">
				{items.map((item) => {
					const active = item.to === "/" ? pathname === "/" : pathname.startsWith(item.to);
					return (
						<Link
							key={item.to}
							to={item.to}
							aria-current={active ? "page" : undefined}
							className={`flex flex-1 flex-col items-center gap-1 py-1 ${
								active ? "text-ink" : "text-dim"
							}`}
						>
							<span className="relative flex size-6 items-center justify-center">
								<span className={`${item.icon} size-5`} />
								{item.to === "/" && attention > 0 ? (
									<span className="absolute -right-1 -top-0.5 size-2 rounded-full bg-red" />
								) : null}
							</span>
							<span className={`text-[11px] ${active ? "font-medium" : ""}`}>{item.label}</span>
						</Link>
					);
				})}
			</div>
		</nav>
	);
}
