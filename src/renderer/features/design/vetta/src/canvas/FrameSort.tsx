import { useTranslation } from "@vetta-org/plugin-sdk";
import { ListOrdered } from "lucide-react";
import type { VetdFrameEntry } from "../vetd/manifest-types";
import type { prepareFrameMove } from "./arrange";

type FrameMove = ReturnType<typeof prepareFrameMove<VetdFrameEntry>>;

/** 命中区跟着原画框，不随悬停重排。蓝线标出插入缝，旁边的数字是移动后的首张序号。 */
export function FrameSortSurface({ move, visible, zoom, onPick, onMove, onMenu }: {
	move: FrameMove;
	visible: readonly VetdFrameEntry[];
	zoom: number;
	onPick(id: string): void;
	onMove(index: number): void;
	onMenu(id: string, clientX: number, clientY: number): void;
}) {
	const { t } = useTranslation();
	const rendered = new Set(visible.map((frame) => frame.id));
	return move.ordered.map(({ id, title, x, y, width, height }, i) => {
		if (!rendered.has(id)) return null;
		const before = move.before.get(id);
		const selected = before === undefined;
		const picking = !move.moving.length || selected;
		// 全览常低至 4%，序号要比普通标题大，但不能盖住相邻页面。
		const scale = Math.min(1 / zoom, width / 34, height / 28);
		const name = title || id;
		const number = (
			<span aria-hidden className={`pointer-events-none absolute left-0 top-0 z-10 flex h-5 min-w-5 origin-top-left items-center justify-center rounded-md px-1 text-[11px] font-semibold tabular-nums shadow-sm ${
				selected ? "bg-primary text-primary-foreground" : "border border-border bg-popover text-foreground"
			}`} style={{ transform: `scale(${scale}) translate(4px, 4px)` }}>{i + 1}</span>
		);
		return (
			<div key={id} className="absolute z-10" style={{ left: x, top: y, width, height }}
				onPointerDown={(event) => { if (event.button === 0) event.stopPropagation(); }}
				onContextMenu={(event) => {
					event.preventDefault();
					event.stopPropagation();
					onMenu(id, event.clientX, event.clientY);
				}}>
				{picking ? (
					<button type="button" data-sort-frame={id} data-sort-side="pick" aria-pressed={selected} aria-label={`${i + 1} · ${name}`}
						className={`absolute inset-0 cursor-pointer hover:bg-[var(--vetd-selected)]/10 focus-visible:outline-ring ${selected ? "vetd-marquee-fill" : ""}`}
						style={{ outline: selected ? `${2 / zoom}px solid var(--vetd-selected)` : undefined }}
						onClick={() => onPick(id)}>{number}</button>
				) : (
					<>
						{number}
						{(["before", "after"] as const).map((side) => {
							const left = side === "before";
							const { extent, half } = move.gaps.get(id)![side];
							const index = before + (left ? 0 : 1);
							const enabled = move.canInsert(index);
							return (
								<button key={side} type="button" data-sort-frame={id} data-sort-side={side}
									aria-label={t(`canvas.sort.${side}`, { name })}
									className={`group absolute inset-y-0 ${enabled ? "cursor-pointer" : "cursor-default"}`}
									style={{ [left ? "left" : "right"]: -extent, width: width / 2 + extent }}
									onClick={(event) => {
										if (event.shiftKey) onPick(id);
										else if (enabled) onMove(index);
									}}>
									{enabled && (
										<span aria-hidden className="pointer-events-none absolute inset-y-0 z-20 hidden rounded-full bg-[var(--vetd-selected)] group-hover:block group-focus-visible:block"
											style={{ [left ? "left" : "right"]: extent - half - 1.5 / zoom, width: 3 / zoom }}>
											<span className="absolute left-1/2 top-1/2 rounded-md bg-foreground px-2 py-1 text-xs font-semibold tabular-nums text-background shadow-md"
												style={{ transform: `translate(-50%, -50%) scale(${1 / zoom})` }}>{index + 1}</span>
										</span>
									)}
								</button>
							);
						})}
					</>
				)}
			</div>
		);
	});
}

export function FrameSortTools({ move, once, compact, onPosition, onClose }: {
	move: FrameMove;
	once: boolean;
	compact: boolean;
	onPosition(): void;
	onClose(): void;
}) {
	const { t } = useTranslation();
	const count = move.moving.length;
	const message = !count ? "select" : !move.before.size ? "all" : compact ? "short" : "insert";
	return (
		<>
			<span role="status" className="whitespace-nowrap text-xs text-foreground">{t(`canvas.sort.${message}`, { count })}</span>
			{count > 0 && move.before.size > 0 && (
				<button type="button" aria-label={t("canvas.sort.position")} title={t("canvas.sort.position")}
					className="flex size-7 items-center justify-center rounded-full bg-secondary text-foreground hover:bg-accent" onClick={onPosition}>
					<ListOrdered className="size-4" aria-hidden />
				</button>
			)}
			<button type="button" className="h-7 whitespace-nowrap rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90" onClick={onClose}>
				{t(once ? "canvas.sort.cancel" : "canvas.sort.done")}
			</button>
		</>
	);
}
