/**
 * 新会话页输入框下方的风格选择器。
 *
 * 选画幅、写需求用户自己会做，选风格不会——多数人根本不知道有这一步，于是每份设计都长成
 * 模型的默认审美。把风格库摆在开工前最后一屏，是这条链路上性价比最高的一次干预。
 *
 * 这里只负责「让用户选」，不负责选中之后发生什么：组件是**受控**的，点卡只回调
 * `onSelect`，选中态由调用方的草稿持有。于是它不写项目文件、不发送、也不记得
 * 上一次选了什么——用户反悔（再点一次同一张、点「清除」）时状态必须真的回到没选。
 *
 * 高度是这一块的主要约束：它在输入框下面，铺开几十张就会把输入框顶出首屏。所以默认只
 * 铺 4 张（窄容器两列两行），60 多套靠搜索和翻页看，不靠往下滚。
 *
 * 只铺静态封面（`demo={false}`）：一张 demo 是一份完整文档，4 张同时挂就会和输入框
 * 抢主线程；这一屏要的是「一眼认出风格」，看细节属于详情页。
 *
 * 搜索、翻页、视口变化都只影响「看得见哪些卡」，一律不回调 `onSelect`：用户改搜索词
 * 不等于改主意。
 */
import { useTranslation } from "@vetta-org/plugin-sdk";
import { useCallback, useMemo, useState } from "react";
import { DesignSystemTileContent } from "../cards/DesignSystemTileContent";
import {
	designSystemCategoryLabel,
	designSystemTagline,
	refreshDesignCatalog,
	useCatalogState,
} from "../design-systems/index";
import type { DesignSystem } from "../design-systems/types";
import { getPluginCtx } from "../plugin-context";

/** 一屏 4 张：输入框下只占一块，看全 60 多套靠搜索和翻页。 */
const PAGE_SIZE = 4;
/** 宫格：窄容器两列（2×2），够宽时一行 4 张。 */
const GRID_CLASS = "grid grid-cols-2 gap-2.5 @min-[520px]:grid-cols-4";

export interface DesignStyleLibraryProps {
	/** 当前选中的体系 id；`null` 表示没选（交给模型自己定）。 */
	selectedId: string | null;
	/** 正在忙（发送中 / 引擎未就绪）时整块不可操作，但选择仍要看得见。 */
	disabled?: boolean;
	onSelect: (id: string | null) => void;
}

/** 搜索命中：名称、标语、类目、摘要都算，用户记得哪一部分是随机的。 */
function matches(system: DesignSystem, needle: string, locale: string | undefined, t: (key: string) => string): boolean {
	const haystack = [
		system.name,
		designSystemTagline(system, locale, t),
		designSystemCategoryLabel(system, t),
		system.blurb,
	]
		.join(" ")
		.toLowerCase();
	return haystack.includes(needle);
}

export function DesignStyleLibrary({ selectedId, disabled = false, onSelect }: DesignStyleLibraryProps): JSX.Element {
	const { t, locale } = useTranslation();
	const { systems, status } = useCatalogState();
	const [query, setQuery] = useState("");
	const [page, setPage] = useState(0);

	const keyword = query.trim().toLowerCase();
	const filtered = useMemo(
		() => (keyword ? systems.filter((system) => matches(system, keyword, locale, t)) : systems),
		[keyword, systems, locale, t],
	);

	// 清单可能变短（远端删了条目 / 换了清单），页码跟着收窄，绝不停在一页空白上。
	const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
	const currentPage = Math.min(page, pageCount - 1);
	const visible = filtered.slice(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE);
	const selected = selectedId === null ? null : (systems.find((system) => system.id === selectedId) ?? null);
	// 只有一页时搜索框就是噪音：这时整份都在眼前，找什么直接看。
	const searchable = systems.length > PAGE_SIZE;

	const retry = useCallback(() => {
		// 用户主动要「现在去拉一次」，不能再用 TTL 挡住他。
		void refreshDesignCatalog(getPluginCtx(), Date.now(), { force: true });
	}, []);

	const changeKeyword = (value: string): void => {
		setQuery(value);
		// 换搜索词回到第一页：否则用户看到「第 3 页」，而结果集只剩一页。
		setPage(0);
	};

	const toggle = (system: DesignSystem): void => {
		// 再点同一张就是反悔——收在同一个控件里，键盘用户也能取消。
		onSelect(selectedId === system.id ? null : system.id);
	};

	return (
		<section
			data-design-style-picker=""
			aria-busy={status === "loading" && systems.length === 0}
			className="flex w-full flex-col gap-2"
		>
			<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
				<h2 className="shrink-0 text-[13px] font-semibold text-foreground">{t("newSession.styles.title")}</h2>
				<span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
					{t("newSession.styles.hint")}
				</span>
				{selectedId !== null ? (
					<button
						type="button"
						disabled={disabled}
						onClick={() => onSelect(null)}
						aria-label={t("newSession.styles.clear")}
						title={t("newSession.styles.clear")}
						className="flex max-w-[220px] shrink-0 items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] text-foreground outline-none hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-40"
					>
						<span className="truncate">{t("newSession.styles.selected", { name: selected?.name ?? selectedId })}</span>
						<span aria-hidden="true" className="shrink-0 text-muted-foreground">
							×
						</span>
					</button>
				) : null}
			</div>

			{searchable ? (
				<div className="flex items-center gap-2">
					<input
						type="search"
						value={query}
						disabled={disabled}
						onChange={(event) => changeKeyword(event.target.value)}
						placeholder={t("newSession.styles.search")}
						aria-label={t("newSession.styles.search")}
						className="h-7 min-w-0 flex-1 rounded-lg border border-border bg-card px-2 text-[11px] text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-primary disabled:opacity-40"
					/>
					{pageCount > 1 ? (
						<div className="flex shrink-0 items-center gap-1">
							<button
								type="button"
								disabled={disabled || currentPage <= 0}
								onClick={() => setPage(currentPage - 1)}
								aria-label={t("newSession.styles.prev")}
								title={t("newSession.styles.prev")}
								className="flex size-6 items-center justify-center rounded-md text-[11px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-30 disabled:hover:bg-transparent"
							>
								<span aria-hidden="true">‹</span>
							</button>
							<span className="text-[11px] tabular-nums text-muted-foreground">
								{t("newSession.styles.page", { page: String(currentPage + 1), pages: String(pageCount) })}
							</span>
							<button
								type="button"
								disabled={disabled || currentPage >= pageCount - 1}
								onClick={() => setPage(currentPage + 1)}
								aria-label={t("newSession.styles.next")}
								title={t("newSession.styles.next")}
								className="flex size-6 items-center justify-center rounded-md text-[11px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-30 disabled:hover:bg-transparent"
							>
								<span aria-hidden="true">›</span>
							</button>
						</div>
					) : null}
				</div>
			) : null}

			{systems.length === 0 && status === "loading" ? (
				<div className="flex flex-col gap-2">
					<p className="text-[11px] text-muted-foreground">{t("newSession.styles.loading")}</p>
					<div className={GRID_CLASS} aria-hidden="true">
						{Array.from({ length: PAGE_SIZE }, (_, index) => (
							<div key={`skeleton-${index}`} className="aspect-[4/3] rounded-xl bg-accent/40 motion-safe:animate-pulse" />
						))}
					</div>
				</div>
			) : systems.length === 0 && status === "failed" ? (
				<div className="flex flex-col items-start gap-1.5 rounded-xl border border-dashed border-border px-3 py-2.5">
					<p className="text-[11px] text-foreground">{t("newSession.styles.failed.title")}</p>
					<p className="text-[11px] leading-relaxed text-muted-foreground">
						{t("newSession.styles.failed.description")}
					</p>
					<button
						type="button"
						disabled={disabled}
						onClick={retry}
						aria-label={t("newSession.styles.retry")}
						className="rounded-md border border-border px-2 py-0.5 text-[11px] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-40"
					>
						{t("newSession.styles.retry")}
					</button>
				</div>
			) : visible.length === 0 ? (
				<p className="rounded-xl border border-dashed border-border px-3 py-2.5 text-[11px] text-muted-foreground">
					{t("newSession.styles.empty")}
				</p>
			) : (
				// 容器查询要有一层「量宽度的父级」：网格自身既当容器又当被查询元素是不成立的。
				<div className="@container">
					<div className={GRID_CLASS}>
						{visible.map((system) => (
							<button
								key={system.id}
								type="button"
								disabled={disabled}
								onClick={() => toggle(system)}
								aria-pressed={selectedId === system.id}
								aria-label={t("newSession.styles.pick", { name: system.name })}
								title={t("newSession.styles.pick", { name: system.name })}
								className={`vetd-style-card flex aspect-[4/3] w-full min-w-0 flex-col gap-1.5 overflow-hidden rounded-xl p-2 text-left outline-none disabled:opacity-40 ${
									selectedId === system.id ? "vetd-style-card-picked" : ""
								}`}
							>
								<DesignSystemTileContent system={system} demo={false} />
							</button>
						))}
					</div>
				</div>
			)}
		</section>
	);
}
