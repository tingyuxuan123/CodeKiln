import { useTranslation } from "@vetta-org/plugin-sdk";
import { Eye, EyeOff, GripVertical, Minus, MoveHorizontal, Plus } from "lucide-react";
import { useStudioStrings } from "../../../studio/useStudioStrings";
import { useIsStudio } from "../../../studio/ThemeTokensContext";
import { useMemo, useRef, useState, type DragEvent } from "react";
import { isValidLayerPatch, type LayerPatch } from "../vetd/layer-source";
import { type Fill, type LayerShadow, formatFills, formatShadows, parseFills, parseShadows } from "../vetd/layer-style";
import { ColorField, LayerChoice, Field, type LayerActions, NumberField, ToolButton } from "./LayerFields";

type PaintProps = { css: string; actions: LayerActions };
type Gradient = Exclude<Fill, { kind: "solid" }>;

function PaintEye({ hidden, shadow, toggle }: { hidden?: boolean; shadow?: boolean; toggle(): void }) {
	const { t } = useStudioStrings();
	const label = t(shadow ? (hidden ? "Show shadow" : "Hide shadow") : (hidden ? "Show fill" : "Hide fill"));
	return <button type="button" aria-label={label} title={label} aria-pressed={!hidden} onClick={toggle}
		className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground">
		{hidden ? <EyeOff size={14} /> : <Eye size={14} />}
	</button>;
}

function replace<T>(items: T[], index: number, item: T): T[] {
	return items.map((current, i) => i === index ? item : current);
}

/** CSS paints are already top-first. Only a drag originating in this exact stack can move a row. */
function usePaintOrder<T>(items: T[] | null, kind: "Fill" | "Shadow", update: (next: T[]) => LayerPatch, actions: LayerActions) {
	const { t } = useTranslation();
	const drag = useRef<{ items: T[]; index: number } | null>(null);
	const [drop, setDrop] = useState<{ index: number; above: boolean } | null>(null);
	const end = () => { drag.current = null; setDrop(null); };
	const move = (from: number, to: number) => {
		if (!items || from === to || to < 0 || to >= items.length) return;
		const next = [...items];
		next.splice(to, 0, ...next.splice(from, 1));
		const patch = update(next);
		if (isValidLayerPatch(patch)) actions.commit(patch);
	};
	const insertion = (event: DragEvent, index: number) => {
		if (drag.current?.items !== items) return null;
		event.preventDefault();
		event.stopPropagation();
		const rect = event.currentTarget.getBoundingClientRect();
		return { index, above: event.clientY < rect.top + rect.height / 2 };
	};
	const label = t(`layer.reorder${kind}`);
	return (index: number) => ({
		row: {
			onDragOver: (e: DragEvent) => setDrop(insertion(e, index)),
			onDragLeave(e: DragEvent) {
				if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDrop(null);
			},
			onDrop(e: DragEvent) {
				const target = insertion(e, index);
				const from = drag.current?.index;
				end();
				if (!target || from === undefined) return;
				const boundary = index + (target.above ? 0 : 1);
				move(from, boundary - (from < boundary ? 1 : 0));
			},
		},
		mark: drop?.index === index && drag.current?.items === items && <div data-insertion="" className={`pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-[var(--vetd-selected)] ${drop.above ? "top-0" : "bottom-0"}`} />,
		grip: items && items.length > 1 && <button type="button" draggable title={label} aria-label={label}
			className="inline-flex h-6 w-4 shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-accent active:cursor-grabbing"
			onDragStart={(e) => {
				drag.current = { items, index };
				e.dataTransfer.effectAllowed = "move";
				e.dataTransfer.setData("application/x-vetd-paint", String(index));
			}} onDragEnd={end} onKeyDown={(e) => {
				if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
				e.preventDefault();
				move(index, index + (e.key === "ArrowUp" ? -1 : 1));
			}}><GripVertical size={14} /></button>,
	});
}

function switchFill(fill: Fill, kind: string): Fill {
	if (fill.kind === kind) return fill;
	const first = fill.kind === "solid" ? fill.color : fill.stops[0].color;
	if (kind === "solid") return { kind, color: first, hidden: fill.hidden };
	if (kind !== "linear" && kind !== "radial") return fill;
	const stops = fill.kind !== "solid" ? fill.stops : [
		{ position: 0, color: first }, { position: 100, color: "#ffffff" },
	];
	return { kind, angle: kind === "linear" ? 180 : 0, stops, hidden: fill.hidden };
}

function addStop(fill: Gradient): Gradient {
	const stops = [...fill.stops];
	let at = 1;
	for (let i = 2; i < stops.length; i++) {
		if (stops[i].position - stops[i - 1].position > stops[at].position - stops[at - 1].position) at = i;
	}
	const { color, position } = stops[at - 1];
	stops.splice(at, 0, { color, position: (position + stops[at].position) / 2 });
	return { ...fill, stops };
}

function GradientFields({ fill, actions, patch }: {
	fill: Gradient; actions: LayerActions; patch(fill: Fill): { style: { background: string } };
}) {
	const { t } = useTranslation();
	return (
		<>
			<div className="h-4 rounded-md border border-border/60" style={{ background: formatFills([fill]) }} />
			<div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
				{t("layer.stops")}
				<ToolButton name="addStop" disabled={fill.stops.length >= 32} onClick={() => actions.commit(patch(addStop(fill)))}><Plus size={14} /></ToolButton>
			</div>
			{fill.stops.map((stop, index) => {
				const update = (change: Partial<typeof stop>) => patch({ ...fill, stops: replace(fill.stops, index, { ...stop, ...change }) });
				return (
					<ColorField key={index} name="stopColor" value={stop.color} actions={actions} patch={(color) => update({ color })}>
						<NumberField name="stopPosition" short={<MoveHorizontal size={13} />} unit="%" value={stop.position} actions={actions} patch={(position) => update({ position })} />
						<ToolButton name="removeStop" disabled={fill.stops.length <= 2} onClick={() => actions.commit(patch({ ...fill, stops: fill.stops.filter((_, i) => index !== i) }))}>
							<Minus size={13} />
						</ToolButton>
					</ColorField>
				);
			})}
		</>
	);
}

export function FillFields({ css, actions }: PaintProps) {
	const { t } = useTranslation();
	const studio = useIsStudio();
	const fills = useMemo(() => parseFills(css), [css]);
	const update = (next: Fill[]) => ({ style: { background: formatFills(next) } });
	const order = usePaintOrder(fills, "Fill", update, actions);
	return (
		<section className="flex flex-col gap-2">
			<h4 className="flex items-center justify-between font-medium">
				{t("layer.fill")}
				{fills && <ToolButton name="addFill" disabled={fills.length >= 8}
					onClick={() => actions.commit(update([{ kind: "solid", color: fills.length ? "rgba(0,0,0,0.2)" : "#cccccc" }, ...fills]))}>
					<Plus size={15} />
				</ToolButton>}
			</h4>
			{!fills && <Field name="background" value={css} actions={actions} patch={(background) => ({ style: { background } })} />}
			{fills?.map((fill, index) => {
				const patch = (next: Fill) => update(replace(fills, index, next));
				const { row, mark, grip } = order(index);
				return (
					<div key={index} {...row} className="relative flex flex-col gap-1.5">
						{mark}
						{studio && fill.kind === "solid" ? (
							<div className="flex items-center gap-1">
								{grip}
								<div className="min-w-0 flex-1">
									<ColorField name="background" value={fill.color} actions={actions} patch={(color) => patch({ ...fill, color })}
										hidden={fill.hidden}
										paintMode={{ value: fill.kind, onChange: (kind) => actions.commit(patch(switchFill(fill, kind))) }}
										onToggle={() => actions.commit(patch({ ...fill, hidden: !fill.hidden }))}
										onRemove={() => actions.commit(update(fills.filter((_, i) => i !== index)))} />
								</div>
							</div>
						) : (
							<>
								<div className="flex items-center gap-1">
									{grip}
									<LayerChoice className="flex-1" label={t("layer.fillType")} value={fill.kind} options={["solid", "linear", "radial"].map(value=>({value,label:t(`layer.fill.${value}`)}))}
										onChange={value => actions.commit(patch(switchFill(fill, value)))} />
									{fill.kind === "linear" && <div className="w-16"><NumberField name="angle" short="" value={fill.angle} unit="°" actions={actions} patch={(angle) => patch({ ...fill, angle })} /></div>}
									<PaintEye hidden={fill.hidden} toggle={() => actions.commit(patch({ ...fill, hidden: !fill.hidden }))} />
									<ToolButton name="removeFill" onClick={() => actions.commit(update(fills.filter((_, i) => i !== index)))}><Minus size={14} /></ToolButton>
								</div>
								{fill.kind === "solid"
									? <ColorField name="background" value={fill.color} actions={actions} patch={(color) => patch({ ...fill, color })} />
									: <GradientFields fill={fill} actions={actions} patch={patch} />}
							</>
						)}
					</div>
				);
			})}
		</section>
	);
}

export function ShadowFields({ css, actions }: PaintProps) {
	const { t } = useTranslation();
	const studio = useIsStudio();
	const {t:st} = useStudioStrings();
	const shadows = useMemo(() => parseShadows(css), [css]);
	const update = (next: LayerShadow[]) => ({ style: { boxShadow: formatShadows(next) } });
	const order = usePaintOrder(shadows, "Shadow", update, actions);
	return (
		<section className="flex flex-col gap-2">
			<h4 className="flex items-center justify-between font-medium">
				{t("layer.shadow")}
				{shadows && <ToolButton name="addShadow" disabled={shadows.length >= 8}
					onClick={() => actions.commit(update([{ inset: false, x: 0, y: 4, blur: 12, spread: 0, color: "rgba(0,0,0,0.16)" }, ...shadows]))}>
					<Plus size={15} />
				</ToolButton>}
			</h4>
			{!shadows && <Field name="shadow" value={css} actions={actions} patch={(boxShadow) => ({ style: { boxShadow } })} />}
			{shadows?.map((shadow, index) => {
				const patch = (next: Partial<LayerShadow>) => update(replace(shadows, index, { ...shadow, ...next }));
				const { row, mark, grip } = order(index);
				return (
					<div key={index} {...row} className="relative flex flex-col gap-1.5">
						{mark}
						<div className="flex items-center gap-1">
							{grip}
							<LayerChoice label={t("layer.shadowType")} className="flex-1" value={shadow.inset ? "inset" : "outset"} options={[{value:"outset",label:t("layer.outerShadow")},{value:"inset",label:t("layer.innerShadow")}]} onChange={value=>actions.commit(patch({inset:value==="inset"}))}/>
							{!studio && <>
								<PaintEye shadow hidden={shadow.hidden} toggle={() => actions.commit(patch({ hidden: !shadow.hidden }))} />
								<ToolButton name="removeShadow" onClick={() => actions.commit(update(shadows.filter((_, i) => i !== index)))}><Minus size={14} /></ToolButton>
							</>}
						</div>
						<div className="grid grid-cols-2 gap-1.5">
							<NumberField name="offsetX" short="X" value={shadow.x} actions={actions} patch={(x) => patch({ x })} />
							<NumberField name="offsetY" short="Y" value={shadow.y} actions={actions} patch={(y) => patch({ y })} />
							<NumberField name="blur" value={shadow.blur} actions={actions} patch={(blur) => patch({ blur })} />
							<NumberField name="spread" value={shadow.spread} actions={actions} patch={(spread) => patch({ spread })} />
						</div>
						<ColorField name="shadowColor" value={shadow.color} actions={actions} patch={(color) => patch({ color })} hidden={shadow.hidden}
							onToggle={() => actions.commit(patch({hidden:!shadow.hidden}))} toggleLabel={st(shadow.hidden ? "Show shadow" : "Hide shadow")}
							removeLabel={t("layer.removeShadow")} onRemove={() => actions.commit(update(shadows.filter((_,i)=>i!==index)))} />
					</div>
				);
			})}
		</section>
	);
}
