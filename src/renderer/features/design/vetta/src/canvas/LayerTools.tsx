import { useTranslation } from "@vetta-org/plugin-sdk";
import { Circle, Hand, Image, Minus, MousePointer2, Square, Type } from "lucide-react";
import { useRef } from "react";
import { FRAME_ASSET_ACCEPT } from "../assets/frame-assets";
import type { LayerDockTool } from "./layer-commands";

const tools = [["select", MousePointer2, "V"], ["hand", Hand, "H"], ["rect", Square, "R"], ["ellipse", Circle, "O"], ["text", Type, "T"], ["line", Minus, "L"], ["image", Image, ""]] as const;

export function LayerTools({ tool, structural, choose, onFile }: {
	tool: LayerDockTool; structural: boolean; choose(tool: LayerDockTool): void; onFile?(file: File): void;
}) {
	const { t } = useTranslation();
	const input = useRef<HTMLInputElement>(null);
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
				className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-foreground hover:bg-accent disabled:opacity-40 aria-pressed:bg-primary aria-pressed:text-primary-foreground"
				onClick={() => kind === "image" ? input.current?.click() : choose(kind)}><Icon size={16} /></button>;
		})}
	</>;
}
