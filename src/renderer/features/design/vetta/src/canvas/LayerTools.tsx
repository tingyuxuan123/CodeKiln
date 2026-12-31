import { useTranslation } from "@vetta-org/plugin-sdk";
import { Circle, Hand, Image, Minus, MousePointer2, Shapes, Square, Type } from "lucide-react";
import { lazy, Suspense, useRef } from "react";
import { FRAME_ASSET_ACCEPT } from "../assets/frame-assets";
import type { LayerDockTool } from "./layer-commands";
import { useStudioStrings } from "../../../studio/useStudioStrings";

const tools = [["select", MousePointer2, "V"], ["hand", Hand, "H"], ["rect", Square, "R"], ["ellipse", Circle, "O"], ["text", Type, "T"], ["line", Minus, "L"], ["image", Image, ""]] as const;

const IconPickerPopover = lazy(() => import("../../../studio/IconPickerPopover"));

export function LayerTools({ tool, structural, choose, onFile, icons }: {
	tool: LayerDockTool; structural: boolean; choose(tool: LayerDockTool): void; onFile?(file: File): void;
	icons?: { open: boolean; enabled: boolean; toggle(): void; close(): void; insert(data: unknown): void };
}) {
	const { t } = useTranslation();
	const { t: st } = useStudioStrings();
	const input = useRef<HTMLInputElement>(null);
	const iconButton = useRef<HTMLButtonElement>(null);
	return <>
		<input ref={input} type="file" hidden aria-label={t("layer.importImage")} accept={FRAME_ASSET_ACCEPT} onChange={(event) => {
			const file = event.currentTarget.files?.[0]; event.currentTarget.value = "";
			if (file) onFile?.(file);
		}} />
		{tools.map(([kind, Icon, key]) => {
			const label = t(kind === "hand" ? "controlbar.hand" : `layer.${kind}`);
			return <button key={kind} type="button" data-layer-tool={kind} aria-label={label} title={key ? `${label} (${key})` : label}
				aria-pressed={tool === kind} disabled={kind !== "select" && kind !== "hand" && (!structural || (kind === "image" && !onFile))}
				onPointerDown={(event) => { event.stopPropagation(); event.currentTarget.focus({ preventScroll: true }); }}
				className={icons ? "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40 aria-pressed:bg-selection aria-pressed:text-selection-foreground" : "inline-flex size-8 shrink-0 items-center justify-center rounded-full text-foreground hover:bg-accent disabled:opacity-40 aria-pressed:bg-primary aria-pressed:text-primary-foreground"}
				onClick={() => kind === "image" ? input.current?.click() : choose(kind)}><Icon size={16} /></button>;
		})}
		{icons && <button type="button" ref={iconButton} data-layer-tool="icon" aria-label={st("Insert icon")} title={`${st("Insert icon")} (I)`} aria-expanded={icons.open}
			className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40 aria-expanded:bg-selection"
			disabled={!icons.enabled} onClick={icons.toggle}><Shapes size={16} /></button>}
		{icons?.open && iconButton.current && <Suspense fallback={null}><IconPickerPopover anchor={iconButton.current} insert={icons.insert} close={icons.close} /></Suspense>}
	</>;
}
