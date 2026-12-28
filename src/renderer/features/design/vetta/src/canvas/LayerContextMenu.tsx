import { useTranslation } from "@vetta-org/plugin-sdk";
import { useLayoutEffect, useRef, type MouseEvent } from "react";
import { PluginPortal } from "../plugin-portal";
import type { EditableLayer } from "../vetd/layer-source";
import type { LayerCommand } from "./layer-commands";

export type OpenLayerMenu = (index: number, event: MouseEvent<HTMLElement>) => void;
export type LayerMenuAnchor = {
	x: number; y: number; trigger: HTMLElement;
	layers: readonly EditableLayer[]; indices: readonly number[];
};

const sections = [
	["copy", "paste", "duplicate"], ["copyStyle", "pasteStyle"], ["front", "raise", "lower", "back"],
	["visibility", "lock", "rename"], ["delete"],
] as const;
type Action = (typeof sections)[number][number];

interface Props {
	anchor: LayerMenuAnchor;
	selection: readonly EditableLayer[];
	locked: ReadonlySet<number>;
	structural: boolean;
	canPaste: boolean;
	canPasteStyle: boolean;
	onCommand(command: LayerCommand | "rename"): void;
	onClose(): void;
}

/** The menu is in screen space, even when its trigger is in the transformed canvas world. */
export function LayerContextMenu({ anchor, selection, structural, locked, canPaste, canPasteStyle, onCommand, onClose }: Props) {
	const { t } = useTranslation();
	const menu = useRef<HTMLDivElement>(null);
	const frozen = selection.some(({ index }) => locked.has(index));
	const hidden = selection.at(-1)?.style.visibility === "hidden";
	const disabled = (action: Action) => {
		if (action === "lock") return false;
		if (action === "paste") return !structural || !canPaste;
		if (frozen) return true;
		if (action === "pasteStyle") return !canPasteStyle;
		if (action === "copyStyle" || action === "visibility") return false;
		return !structural || (action === "rename" && selection.length !== 1);
	};
	const restore = () => anchor.trigger.focus({ preventScroll: true });
	useLayoutEffect(() => {
		const el = menu.current!;
		const place = () => {
			el.style.left = `${Math.max(6, Math.min(anchor.x, innerWidth - el.offsetWidth - 6))}px`;
			el.style.top = `${Math.max(6, Math.min(anchor.y, innerHeight - el.offsetHeight - 6))}px`;
		};
		place();
		el.focus({ preventScroll: true });
		const outside = (e: Event) => { if (!(e.target instanceof Node && el.contains(e.target))) onClose(); };
		window.addEventListener("pointerdown", outside, true);
		window.addEventListener("blur", outside);
		window.addEventListener("resize", place);
		return () => {
			window.removeEventListener("pointerdown", outside, true);
			window.removeEventListener("blur", outside);
			window.removeEventListener("resize", place);
		};
	}, [anchor, onClose]);
	return <PluginPortal>
		<div ref={menu} role="menu" data-layer-menu="" tabIndex={-1}
			className="fixed z-[1010] max-h-[calc(100vh-12px)] w-52 max-w-[calc(100vw-12px)] divide-y divide-border/60 overflow-auto overscroll-contain rounded-lg border border-border bg-popover px-1 text-xs text-popover-foreground shadow-lg outline-none"
			onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
			onKeyDown={(e) => {
				e.stopPropagation();
				if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); onClose(); restore(); return; }
				if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
				e.preventDefault();
				const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
				const i = buttons.findIndex((el) => el === document.activeElement);
				const delta = e.key === "ArrowDown" ? 1 : -1;
				const from = i < 0 && delta < 0 ? 0 : i;
				buttons[(from + delta + buttons.length) % buttons.length]?.focus();
			}}>
			{sections.map((items) => <div role="group" className="py-1" key={items[0]}>
				{items.map((action) => {
					const key = action === "lock" ? frozen ? "unlock" : "lock" : action === "visibility" ? hidden ? "show" : "hide" : action;
					const label = t(`layer.${key}`);
					return <button type="button" role="menuitem" key={action} aria-label={label} disabled={disabled(action)}
						className={`block w-full truncate rounded px-2 py-1.5 text-left enabled:hover:bg-accent focus-visible:bg-accent disabled:opacity-40 ${action === "delete" ? "text-destructive" : ""}`}
						onClick={() => { restore(); onClose(); onCommand(action); }}>{label}</button>;
				})}
			</div>)}
		</div>
	</PluginPortal>;
}
