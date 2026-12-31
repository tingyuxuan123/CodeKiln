import { useTranslation } from "@vetta-org/plugin-sdk";
import {
	AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical,
	AlignHorizontalDistributeCenter, AlignStartHorizontal, AlignStartVertical, AlignVerticalDistributeCenter, LayoutGrid,
} from "lucide-react";
import type { LayerAlignment } from "./layer-align";
import { ToolButton } from "./LayerFields";

const commands = [
	["left", AlignStartVertical], ["centerX", AlignCenterVertical], ["right", AlignEndVertical],
	["top", AlignStartHorizontal], ["centerY", AlignCenterHorizontal], ["bottom", AlignEndHorizontal],
	["tidy", LayoutGrid], ["distributeY", AlignVerticalDistributeCenter], ["distributeX", AlignHorizontalDistributeCenter],
] as const;

export function LayerAlignmentTools({ count, onAlign, vertical = false, studio = false }: { count: number; onAlign?(mode: LayerAlignment): void; vertical?: boolean; studio?: boolean }) {
	const { t } = useTranslation();
	return (
		<div role="group" data-studio-alignment={studio ? "" : undefined} aria-label={t(count === 1 ? "layer.align.frame" : "layer.align.selection")}
			className={studio ? "sticky top-0 z-10 flex h-10 shrink-0 items-center justify-between border-b border-border/60 bg-background px-3" : vertical ? "flex min-h-0 flex-col items-center gap-1 overflow-y-auto overscroll-contain p-1.5" :
				"sticky top-0 z-10 flex min-w-0 flex-wrap items-center justify-between border-b border-border/60 bg-popover py-2"}>
			{commands.map(([mode, Icon]) => (mode !== "tidy" || (!studio && count > 1)) && (
				<ToolButton key={mode} name={`align.${mode}`} onClick={() => onAlign?.(mode)}
					disabled={!onAlign || (count < 3 && (mode === "distributeX" || mode === "distributeY"))}>
					<Icon size={16} className={studio || count === 1 ? undefined : mode === "left" || mode === "centerX" || mode === "right" || mode === "distributeX"
						? "text-[var(--usage-series-4,currentColor)]" : "text-[var(--usage-series-2,currentColor)]"} />
				</ToolButton>
			))}
		</div>
	);
}
