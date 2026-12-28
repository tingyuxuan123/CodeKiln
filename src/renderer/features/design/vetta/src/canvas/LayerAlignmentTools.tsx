import { useTranslation } from "@vetta-org/plugin-sdk";
import {
	AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical,
	AlignHorizontalDistributeCenter, AlignStartHorizontal, AlignStartVertical, AlignVerticalDistributeCenter,
} from "lucide-react";
import type { LayerAlignment } from "./layer-align";
import { ToolButton } from "./LayerFields";

const commands = [
	["left", AlignStartVertical], ["centerX", AlignCenterVertical], ["right", AlignEndVertical],
	["top", AlignStartHorizontal], ["centerY", AlignCenterHorizontal], ["bottom", AlignEndHorizontal],
	["distributeX", AlignHorizontalDistributeCenter], ["distributeY", AlignVerticalDistributeCenter],
] as const;

export function LayerAlignmentTools({ count, onAlign }: { count: number; onAlign?(mode: LayerAlignment): void }) {
	const { t } = useTranslation();
	return (
		<div role="group" aria-label={t(count === 1 ? "layer.align.frame" : "layer.align.selection")}
			className="sticky top-0 z-10 flex min-w-0 items-center justify-between border-b border-border/60 bg-popover py-2">
			{commands.map(([mode, Icon]) => (
				<ToolButton key={mode} name={`align.${mode}`} onClick={() => onAlign?.(mode)}
					disabled={!onAlign || (count < 3 && (mode === "distributeX" || mode === "distributeY"))}>
					<Icon size={15} />
				</ToolButton>
			))}
		</div>
	);
}
