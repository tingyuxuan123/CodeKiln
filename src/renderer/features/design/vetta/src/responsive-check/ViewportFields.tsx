import { useTranslation } from "@vetta-org/plugin-sdk";
import { useState } from "react";
import { checkSizeKey, CHECK_PRESETS, parseCheckViewport, type CheckViewport } from "./model";

const field = "h-7 w-[4.25rem] rounded-md border border-border bg-background px-1.5 text-xs tabular-nums text-foreground";
export const secondaryAction = "shrink-0 rounded-md px-2 py-1.5 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-50";

export function viewportPreset(size: CheckViewport): keyof typeof CHECK_PRESETS | null {
	for (const key of Object.keys(CHECK_PRESETS) as (keyof typeof CHECK_PRESETS)[]) {
		if (checkSizeKey(CHECK_PRESETS[key]) === checkSizeKey(size)) return key;
	}
	return null;
}

export function ViewportFields({ initial, label, disabled, onApply }: {
	initial?: CheckViewport;
	label: string;
	disabled?: boolean;
	onApply(size: CheckViewport): void;
}) {
	const { t } = useTranslation();
	const [width, setWidth] = useState(initial ? String(initial.width) : "");
	const [height, setHeight] = useState(initial ? String(initial.height) : "");
	const size = parseCheckViewport(width, height);
	return (
		<form className="flex flex-wrap items-center gap-1.5" onSubmit={(event) => {
			event.preventDefault();
			if (size && !disabled) onApply(size);
		}}>
			<input aria-label={t("responsiveCheck.width")} title={t("responsiveCheck.sizeHint")} placeholder={t("responsiveCheck.width")} inputMode="numeric" maxLength={4} className={field} value={width} onChange={(e) => setWidth(e.target.value)} />
			<span aria-hidden className="text-xs text-muted-foreground">×</span>
			<input aria-label={t("responsiveCheck.height")} title={t("responsiveCheck.sizeHint")} placeholder={t("responsiveCheck.height")} inputMode="numeric" maxLength={4} className={field} value={height} onChange={(e) => setHeight(e.target.value)} />
			<button type="submit" disabled={!size || disabled} className={secondaryAction}>{label}</button>
		</form>
	);
}
