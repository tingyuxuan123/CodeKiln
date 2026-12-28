import { useTranslation } from "@vetta-org/plugin-sdk";
import { Minus, Plus } from "lucide-react";
import { useMemo } from "react";
import { type Fill, type LayerShadow, formatFills, formatShadows, parseFills, parseShadows } from "../vetd/layer-style";
import { ColorField, control, Field, type LayerActions, NumberField, ToolButton } from "./LayerFields";

type PaintProps = { css: string; actions: LayerActions };
type Gradient = Exclude<Fill, { kind: "solid" }>;

function replace<T>(items: T[], index: number, item: T): T[] {
	return items.map((current, i) => i === index ? item : current);
}

function switchFill(fill: Fill, kind: string): Fill {
	if (fill.kind === kind) return fill;
	const first = fill.kind === "solid" ? fill.color : fill.stops[0].color;
	if (kind === "solid") return { kind, color: first };
	if (kind !== "linear" && kind !== "radial") return fill;
	const stops = fill.kind !== "solid" ? fill.stops : [
		{ position: 0, color: first }, { position: 100, color: "#ffffff" },
	];
	return { kind, angle: kind === "linear" ? 180 : 0, stops };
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
					<div key={index} className="grid grid-cols-[minmax(0,1fr)_56px_24px] items-center gap-1">
						<ColorField name="stopColor" value={stop.color} actions={actions} patch={(color) => update({ color })} />
						<NumberField name="stopPosition" short="" unit="%" value={stop.position} actions={actions} patch={(position) => update({ position })} />
						<ToolButton name="removeStop" disabled={fill.stops.length <= 2} onClick={() => actions.commit(patch({ ...fill, stops: fill.stops.filter((_, i) => index !== i) }))}>
							<Minus size={13} />
						</ToolButton>
					</div>
				);
			})}
		</>
	);
}

export function FillFields({ css, actions }: PaintProps) {
	const { t } = useTranslation();
	const fills = useMemo(() => parseFills(css), [css]);
	const update = (next: Fill[]) => ({ style: { background: formatFills(next) } });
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
				return (
					<div key={index} className="flex flex-col gap-1.5">
						<div className="flex items-center gap-1">
							<select className={`${control} flex-1 text-xs`} aria-label={t("layer.fillType")} value={fill.kind}
								onChange={(e) => actions.commit(patch(switchFill(fill, e.currentTarget.value)))}>
								{["solid", "linear", "radial"].map((mode) => <option key={mode} value={mode}>{t(`layer.fill.${mode}`)}</option>)}
							</select>
							{fill.kind === "linear" && <div className="w-[94px]"><NumberField name="angle" value={fill.angle} unit="°" actions={actions} patch={(angle) => patch({ ...fill, angle })} /></div>}
							<ToolButton name="removeFill" onClick={() => actions.commit(update(fills.filter((_, i) => i !== index)))}><Minus size={14} /></ToolButton>
						</div>
						{fill.kind === "solid"
							? <ColorField name="background" value={fill.color} actions={actions} patch={(color) => patch({ ...fill, color })} />
							: <GradientFields fill={fill} actions={actions} patch={patch} />}
					</div>
				);
			})}
		</section>
	);
}

export function ShadowFields({ css, actions }: PaintProps) {
	const { t } = useTranslation();
	const shadows = useMemo(() => parseShadows(css), [css]);
	const update = (next: LayerShadow[]) => ({ style: { boxShadow: formatShadows(next) } });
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
				return (
					<div key={index} className="flex flex-col gap-1.5">
						<div className="flex items-center gap-1">
							<select aria-label={t("layer.shadowType")} className={`${control} flex-1 text-xs`} value={shadow.inset ? "inset" : "outset"}
								onChange={(event) => actions.commit(patch({ inset: event.currentTarget.value === "inset" }))}>
								<option value="outset">{t("layer.outerShadow")}</option>
								<option value="inset">{t("layer.innerShadow")}</option>
							</select>
							<ToolButton name="removeShadow" onClick={() => actions.commit(update(shadows.filter((_, i) => i !== index)))}><Minus size={14} /></ToolButton>
						</div>
						<div className="grid grid-cols-2 gap-1.5">
							<NumberField name="offsetX" short="X" value={shadow.x} actions={actions} patch={(x) => patch({ x })} />
							<NumberField name="offsetY" short="Y" value={shadow.y} actions={actions} patch={(y) => patch({ y })} />
							<NumberField name="blur" value={shadow.blur} actions={actions} patch={(blur) => patch({ blur })} />
							<NumberField name="spread" value={shadow.spread} actions={actions} patch={(spread) => patch({ spread })} />
						</div>
						<ColorField name="shadowColor" value={shadow.color} actions={actions} patch={(color) => patch({ color })} />
					</div>
				);
			})}
		</section>
	);
}
