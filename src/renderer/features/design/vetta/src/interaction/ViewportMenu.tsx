import { useTranslation } from "@vetta-org/plugin-sdk";
import { useEffect, useRef, useState } from "react";
import { checkSizeKey, CHECK_PRESETS, type CheckViewport } from "../responsive-check/model";
import { secondaryAction, ViewportFields } from "../responsive-check/ViewportFields";
import { CapsuleButton } from "./Capsule";

const icon = <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 8h18m-14 7h10m-8-2-2 2 2 2m6-4 2 2-2 2" strokeLinecap="round" strokeLinejoin="round" /></>;

export function ViewportMenu({ size, custom, iconOnly, onChange }: {
	size: CheckViewport;
	custom: boolean;
	iconOnly: boolean;
	onChange(size: CheckViewport | null): void;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		const close = () => setOpen(false);
		const outside = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) close(); };
		const escape = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			close();
			ref.current?.querySelector("button")?.focus();
		};
		window.addEventListener("pointerdown", outside, true);
		window.addEventListener("keydown", escape, true);
		window.addEventListener("blur", close);
		return () => {
			window.removeEventListener("pointerdown", outside, true);
			window.removeEventListener("keydown", escape, true);
			window.removeEventListener("blur", close);
		};
	}, [open]);

	const select = (value: CheckViewport | null) => { onChange(value); setOpen(false); ref.current?.querySelector("button")?.focus(); };
	const sizeKey = checkSizeKey(size);
	return (
		<div ref={ref} className="relative shrink-0">
			<CapsuleButton label={`${t("responsiveCheck.viewport")} ${sizeKey}`} title={`${t("responsiveCheck.viewport")} ${sizeKey} CSS px`} icon={icon} iconOnly={iconOnly} aria-expanded={open} onClick={() => setOpen((value) => !value)} />
			{open ? (
				<section aria-label={t("responsiveCheck.viewport")} className="absolute right-0 top-full z-50 mt-1.5 w-60 space-y-1 rounded-xl border border-border bg-card p-2 text-foreground shadow-lg">
					<p className="px-2 py-1 text-xs text-muted-foreground">{t("responsiveCheck.viewportHint")}</p>
					<button type="button" aria-pressed={!custom} className={`${secondaryAction} w-full text-left`} onClick={() => select(null)}>{t("responsiveCheck.defaultViewport")}</button>
					{Object.entries(CHECK_PRESETS).map(([key, value]) => (
						<button key={key} type="button" aria-pressed={custom && sizeKey === checkSizeKey(value)} className={`${secondaryAction} flex w-full items-center justify-between gap-2 aria-pressed:bg-accent`} onClick={() => select(value)}>
							<span>{t(`responsiveCheck.preset.${key}`)}</span><span className="tabular-nums text-muted-foreground">{checkSizeKey(value)}</span>
						</button>
					))}
					<div className="px-1 py-1"><ViewportFields initial={size} label={t("responsiveCheck.apply")} onApply={select} /></div>
				</section>
			) : null}
		</div>
	);
}
