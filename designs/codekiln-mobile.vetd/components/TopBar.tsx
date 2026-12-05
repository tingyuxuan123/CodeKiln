import { Link } from "react-router";

/**
 * 全应用唯一的顶栏定义。分诊台是纯栈式导航，没有底部标签栏：
 * 返回 / 标题 / 右侧动作三者按屏传入。
 */
export function TopBar(props: {
	title: string;
	subtitle?: string;
	backTo?: string;
	actions?: React.ReactNode;
}) {
	const { title, subtitle, backTo, actions } = props;
	return (
		<header className="flex shrink-0 items-center gap-3 px-4 pb-3 pt-2">
			{backTo ? (
				<Link
					to={backTo}
					aria-label="返回"
					className="-ml-2 flex size-10 shrink-0 items-center justify-center rounded-full text-ink"
				>
					<span className="icon-[lucide--chevron-left] size-5" />
				</Link>
			) : null}
			<div className="min-w-0 flex-1">
				<h1 className="truncate font-display text-[20px] font-semibold leading-tight tracking-tight text-ink">
					{title}
				</h1>
				{subtitle ? (
					<p className="mt-0.5 truncate text-[13px] leading-tight text-dim">{subtitle}</p>
				) : null}
			</div>
			{actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
		</header>
	);
}

/** 顶栏右侧的图标动作，44px 触控区 */
export function IconAction(props: {
	to?: string;
	onClick?: () => void;
	icon: string;
	label: string;
	tone?: "ink" | "red";
}) {
	const { to, onClick, icon, label, tone = "ink" } = props;
	const className = `flex size-10 items-center justify-center rounded-full ${
		tone === "red" ? "text-red" : "text-ink"
	}`;
	const glyph = <span className={`${icon} size-5`} />;
	return to ? (
		<Link to={to} aria-label={label} className={className}>
			{glyph}
		</Link>
	) : (
		<button type="button" onClick={onClick} aria-label={label} className={className}>
			{glyph}
		</button>
	);
}
