import { Outlet, useLocation } from "react-router";
import { StatusBar } from "@vetta/ios";
import { TabBar } from "../components/TabBar";

const ROOT_TABS = new Set([
	"/",
	"/index",
	"/index-dark",
	"/projects",
	"/projects-dark",
	"/settings",
	"/settings-dark",
]);

/**
 * 全局壳：
 * - 按路由尾缀 -dark 切换深色/浅色主题；
 * - 只有 3 个一级 Tab（会话 / 项目 / 设置）显示底部导航栏；
 * - 大图预览器始终采用深黑沉浸画布配白色状态栏；
 * - 引导、配对、新建会话、会话详情、我的电脑均为推入/全屏页面，不显示底部导航栏。
 */
export default function Layout() {
	const { pathname } = useLocation();
	const dark = pathname.endsWith("-dark");
	const immersiveDark = pathname.startsWith("/image-preview");
	const showTabBar = ROOT_TABS.has(pathname);

	return (
		<div
			className={
				immersiveDark
					? "dark flex h-full flex-col bg-[#08090c]"
					: dark
						? "dark flex h-full flex-col bg-page"
						: "flex h-full flex-col bg-page"
			}
		>
			<StatusBar variant="island" tone={dark || immersiveDark ? "light" : "dark"} />
			<div className="min-h-0 flex-1">
				<Outlet />
			</div>
			{showTabBar ? <TabBar /> : null}
		</div>
	);
}
