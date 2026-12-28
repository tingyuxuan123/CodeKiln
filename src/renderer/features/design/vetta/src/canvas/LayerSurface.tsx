import { useTranslation } from "@vetta-org/plugin-sdk";
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { EditableLayer, LayerPatch } from "../vetd/layer-source";
import type { VetdFrameEntry } from "../vetd/manifest-types";
import { dragLayer, handles, hitLayer, layerBox, type LayerEdge } from "./layer-gestures";
import { LayerText, type LayerActions } from "./LayerProperties";
import { useFrameInput } from "./frame-input";

interface LayerSurfaceProps {
	frame: VetdFrameEntry;
	layers: readonly EditableLayer[];
	locked: ReadonlySet<number>;
	selected: EditableLayer | undefined;
	draft: LayerPatch | null;
	panActive: boolean;
	getZoom(): number;
	pick(index: number | null): void;
	actions: LayerActions;
	onClose(): void;
}

type Drag = { id: number; x: number; y: number; zoom: number; edge: LayerEdge; layer: EditableLayer };

const scale = "var(--vetd-lscale, 1)";
const outline = `calc(1.5px * ${scale}) solid var(--vetd-selected)`;

/** This surface lives in the transformed canvas world, not inside the untrusted design iframe. */
export function LayerSurface({ frame, layers, locked, selected, draft, panActive, getZoom, pick, actions, onClose }: LayerSurfaceProps) {
	const { t } = useTranslation();
	const drag = useRef<Drag | null>(null);
	const surface = useRef<HTMLDivElement>(null);
	const [hover, setHover] = useState<number | null>(null);
	const [typing, setTyping] = useState<number | null>(null);
	const hoverLayer = layers.find((layer) => layer.index === hover && layer.index !== selected?.index);
	const box = selected && selected.style.visibility !== "hidden" ? layerBox({ ...selected.style, ...draft?.style }) : null;
	const hit = (x: number, y: number) => {
		const rect = surface.current!.getBoundingClientRect();
		return hitLayer(layers, (x - rect.left) / getZoom(), (y - rect.top) / getZoom(), locked);
	};
	const sample = useFrameInput(({ x, y }: { x: number; y: number }) => {
		const start = drag.current;
		if (!start) { setHover(hit(x, y)); return; }
		if (Math.hypot(x - start.x, y - start.y) < 2) { actions.preview(null); return; }
		actions.preview({ style: dragLayer(layerBox(start.layer.style), start.edge, x - start.x, y - start.y, start.zoom) });
	});
	const cancelDrag = () => {
		sample.cancel();
		if (!drag.current) return;
		drag.current = null;
		actions.preview(null);
	};
	useEffect(() => {
		if (panActive) cancelDrag();
	}, [panActive]);
	const begin = (event: PointerEvent<HTMLDivElement>) => {
		event.stopPropagation();
		if (event.button !== 0 || drag.current) return;
		const edge = handles.find((edge) => event.target instanceof HTMLElement && event.target.dataset.layerHandle === edge) ?? "move";
		const index = edge !== "move" ? selected?.index ?? null : hit(event.clientX, event.clientY);
		event.currentTarget.focus({ preventScroll: true });
		setTyping(null);
		sample.cancel();
		setHover(null);
		pick(index);
		const layer = layers.find((item) => item.index === index);
		if (!layer || locked.has(layer.index)) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		drag.current = { id: event.pointerId, edge, layer, x: event.clientX, y: event.clientY, zoom: getZoom() };
	};
	const finish = (event: PointerEvent<HTMLDivElement>) => {
		const start = drag.current;
		if (start?.id !== event.pointerId) return;
		sample.cancel();
		drag.current = null;
		const dx = event.clientX - start.x;
		const dy = event.clientY - start.y;
		if (Math.hypot(dx, dy) < 2 || start.layer !== selected) { actions.preview(null); return; }
		actions.commit({ style: dragLayer(layerBox(start.layer.style), start.edge, dx, dy, start.zoom) });
	};
	return (
		<div ref={surface} data-layer-surface="" role="application" tabIndex={0} aria-label={t("layer.edit")}
			className="absolute z-20 touch-none outline-none"
			style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height, pointerEvents: panActive ? "none" : "auto", cursor: hover !== null ? "move" : "default" }}
			onPointerDown={begin}
			onPointerMove={(e) => {
				if (typing !== null || (drag.current && drag.current.id !== e.pointerId)) return;
				sample.push({ x: e.clientX, y: e.clientY });
			}}
			onPointerLeave={() => { if (!drag.current) { sample.cancel(); setHover(null); } }}
			onPointerUp={finish} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag}
			onDoubleClick={(event) => {
				const index = hit(event.clientX, event.clientY);
				if (index === null || !layers.some((layer) => layer.index === index && layer.text !== undefined)) return;
				pick(index);
				setTyping(index);
			}}
			onKeyDown={(event) => {
				if (event.target !== event.currentTarget) return;
				if (event.key === "Escape") {
					if (drag.current) cancelDrag();
					else if (selected) pick(null);
					else onClose();
					return;
				}
				if (!selected || !box || locked.has(selected.index) || drag.current || event.ctrlKey || event.metaKey || event.altKey) return;
				if (event.key === "Enter" && selected.text !== undefined) setTyping(selected.index);
				const step = event.shiftKey ? 10 : 1;
				const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
				const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
				if (dx || dy) {
					event.preventDefault();
					actions.commit({ style: { left: box.left + dx, top: box.top + dy } });
				}
			}}
		>
			{!panActive && hoverLayer && <div className="pointer-events-none absolute opacity-70" style={{ ...layerBox(hoverLayer.style), outline }} />}
			{!panActive && selected && box && !locked.has(selected.index) ? (
				<div className="pointer-events-none absolute" style={{ ...box, outline }}>
					{handles.map((edge) => (
						<div key={edge} data-layer-handle={edge} className="pointer-events-auto absolute size-2 border border-[var(--vetd-selected)] bg-popover"
							style={{
								top: edge.includes("n") ? 0 : edge.includes("s") ? "100%" : "50%",
								left: edge.includes("w") ? 0 : edge.includes("e") ? "100%" : "50%",
								transform: `translate(-50%, -50%) scale(${scale})`, cursor: `${edge}-resize`,
							}} />
					))}
					<span className="absolute left-1/2 top-full origin-top whitespace-nowrap rounded-sm bg-[var(--vetd-selected)] px-1.5 py-0.5 text-[11px] text-white tabular-nums"
						style={{ transform: `translateX(-50%) scale(${scale}) translateY(8px)` }}>
						{Math.round(box.width)} × {Math.round(box.height)}
					</span>
				</div>
			) : null}
			{selected && selected.index === typing && selected.text !== undefined && box ? (
				<LayerText value={selected.text} actions={actions} onFinish={() => { setTyping(null); }}
					inline={{ ...box, minHeight: `calc(28px * ${scale})`, minWidth: `calc(68px * ${scale})`,
						fontSize: `max(${Number(selected.style.fontSize) || 16}px, calc(13px * ${scale}))`,
						fontFamily: String(selected.style.fontFamily ?? "inherit"), fontWeight: selected.style.fontWeight,
						textAlign: selected.style.textAlign as CSSProperties["textAlign"], lineHeight: 1.2 }} />
			) : null}
		</div>
	);
}
