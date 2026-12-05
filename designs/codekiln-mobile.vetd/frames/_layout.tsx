import { Outlet, useLocation } from "react-router";
import { StatusBar } from "@vetta/ios";
import { TabBar } from "../components/TabBar";

/**
 * 全局壳：按路由决定白天/黑色（文件名以 -dark 结尾即黑色），
 * 状态栏与底部导航都只在这里出现一次。会话详情、配对、新建任务是栈式推入的
 * 页面，底部让给输入框和主操作，不显示导航。
 */
export default function Layout() {
	const { pathname } = useLocation();
	const dark = pathname.endsWith("-dark");
	const pushed =
		pathname.startsWith("/conversation") ||
		pathname.startsWith("/pairing") ||
		pathname.startsWith("/new");
	return (
		<div className={dark ? "dark flex h-full flex-col bg-page" : "flex h-full flex-col bg-page"}>
			<StatusBar variant="island" tone={dark ? "light" : "dark"} />
			<div className="min-h-0 flex-1">
				<Outlet />
			</div>
			{pushed ? null : <TabBar />}
		</div>
	);
}
