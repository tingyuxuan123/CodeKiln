import { Link, useLocation } from "react-router";
import { pendingTotal, sessions, withThemeRoute } from "./data";

/**
 * 底部主导航：三个真正高频的一级目的地 —— 会话 / 项目 / 设置。
 * 「我的电脑」作为低频运维能力，收进收件箱顶栏状态胶囊与「设置」首项，不再占主 Tab。
 */
const items = [
	{ id: "inbox", to: "/", label: "会话", icon: "icon-[lucide--inbox]" },
	{ id: "projects", to: "/projects", label: "项目", icon: "icon-[lucide--folder-kanban]" },
	{ id: "settings", to: "/settings", label: "设置", icon: "icon-[lucide--settings]" },
];

function isActiveTab(id: string, pathname: string) {
	if (id === "inbox") {
		return pathname === "/" || pathname === "/index" || pathname === "/index-dark";
	}
	if (id === "projects") {
		return pathname.startsWith("/projects");
	}
	if (id === "settings") {
		return pathname.startsWith("/settings");
	}
	return false;
}

export function TabBar() {
	const { pathname } = useLocation();
	const attention = sessions.filter((s) => pendingTotal(s) > 0).length;
	return (
		<nav aria-label="主导航" className="shrink-0 border-t border-line bg-page px-4 pb-[26px] pt-2">
			<div className="flex">
				{items.map((item) => {
					const active = isActiveTab(item.id, pathname);
					return (
						<Link
							key={item.id}
							to={withThemeRoute(item.to, pathname)}
							aria-current={active ? "page" : undefined}
							className={`flex flex-1 flex-col items-center gap-1 py-1 ${
								active ? "text-ink" : "text-dim"
							}`}
						>
							<span className="relative flex size-6 items-center justify-center">
								<span className={`${item.icon} size-5`} />
								{item.id === "inbox" && attention > 0 ? (
									<span className="absolute -right-1 -top-0.5 size-2 rounded-full bg-red" />
								) : null}
							</span>
							<span className={`text-[11px] ${active ? "font-semibold" : "font-normal"}`}>
								{item.label}
							</span>
						</Link>
					);
				})}
			</div>
		</nav>
	);
}
