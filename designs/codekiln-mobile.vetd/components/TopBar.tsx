import { Link, useLocation } from "react-router";
import { withThemeRoute } from "./data";

/**
 * 全应用统一的顶栏定义。
 * 规则：
 * - 一级 Tab 页（会话 / 项目 / 设置）严禁出现返回箭头；
 * - 二级推入页（新建会话 / 会话详情 / 我的电脑 / 配对）左侧显示返回箭头。
 */
export function TopBar(props: {
	title: string;
	subtitle?: React.ReactNode;
	backTo?: string;
	titleSlot?: React.ReactNode;
	actions?: React.ReactNode;
}) {
	const { title, subtitle, backTo, titleSlot, actions } = props;
	const { pathname } = useLocation();
	return (
		<header className="flex shrink-0 items-center gap-2.5 px-4 pb-3 pt-2">
			{backTo ? (
				<Link
					to={withThemeRoute(backTo, pathname)}
					aria-label="返回"
					className="-ml-2 flex size-10 shrink-0 items-center justify-center rounded-full text-ink"
				>
					<span className="icon-[lucide--chevron-left] size-5" />
				</Link>
			) : null}
			<div className="min-w-0 flex-1">
				{titleSlot ? (
					titleSlot
				) : (
					<>
						<h1 className="truncate font-display text-[20px] font-semibold leading-tight tracking-tight text-ink">
							{title}
						</h1>
						{subtitle ? (
							<div className="mt-0.5 truncate text-[12px] leading-tight text-dim">{subtitle}</div>
						) : null}
					</>
				)}
			</div>
			{actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
		</header>
	);
}

/** 顶栏右侧图标动作，40px 触控区 */
export function IconAction(props: {
	to?: string;
	onClick?: () => void;
	icon: string;
	label: string;
	tone?: "ink" | "red";
	badge?: number;
}) {
	const { to, onClick, icon, label, tone = "ink", badge } = props;
	const { pathname } = useLocation();
	const className = `relative flex size-10 items-center justify-center rounded-full ${
		tone === "red" ? "text-red" : "text-ink"
	}`;
	const glyph = (
		<>
			<span className={`${icon} size-5`} />
			{badge && badge > 0 ? (
				<span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-red" />
			) : null}
		</>
	);
	return to ? (
		<Link to={withThemeRoute(to, pathname)} aria-label={label} className={className}>
			{glyph}
		</Link>
	) : (
		<button type="button" onClick={onClick} aria-label={label} className={className}>
			{glyph}
		</button>
	);
}
