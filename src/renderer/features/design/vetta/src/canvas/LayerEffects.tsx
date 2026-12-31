import { useTranslation } from "@vetta-org/plugin-sdk";
import { FlipHorizontal2, FlipVertical2, ImagePlus, Minus, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { parseFilters, formatFilters } from "@design-engine/src/layer-style";
import { ImageCropSection } from "../../../studio/ImageCropSection";
import { useIsStudio } from "../../../studio/ThemeTokensContext";
import { StudioSelect, studioAction } from "../../../studio/controls";
import { FRAME_ASSET_ACCEPT } from "../assets/frame-assets";
import type { EditableLayer, IndexedPatch } from "../vetd/layer-source";
import { blendModes, blurRadius, formatTransform, parseTransform, type LayerTransform } from "../vetd/layer-style";
import { control, type LayerActions, NumberField, ToolButton } from "./LayerFields";

interface Props {
	layers: readonly EditableLayer[];
	actions: LayerActions;
}

export interface LayerBatchActions {
	preview(patches: IndexedPatch[] | null): void;
	commit(patches: IndexedPatch[]): void;
}

function same<T>(values: readonly T[]) {
	return values.every((value) => value === values[0]) ? values[0] : null;
}

export function LayerOrientation({ layers, actions, batch }: Props & { batch?: LayerBatchActions }) {
	const current = layers.map(({ style }) => parseTransform(String(style.transform ?? "none"))!);
	if (current.some((item) => !item)) return null;
	const angle = same(current.map((value) => value.angle));
	const apply = (update: Partial<LayerTransform>, commit: boolean) => {
		const patches = layers.map(({ index }, i) => ({ index, patch: { style: { transform: formatTransform({ ...current[i], ...update }) } } }));
		if (batch) {
			if (commit) batch.commit(patches); else batch.preview(patches);
		} else if (commit) actions.commit(patches[0].patch);
		else actions.preview(patches[0].patch);
	};
	// Update only the changed component. A mixed rotation must not copy the primary's flips.
	const rotation: LayerActions = {
		preview(patch) {
			const next = parseTransform(String(patch?.style?.transform));
			if (next) apply({ angle: next.angle }, false);
			else actions.preview(null);
		},
		commit(patch) {
			const next = parseTransform(String(patch.style?.transform));
			if (next) apply({ angle: next.angle }, true);
		},
	};
	return <>
		<NumberField name="rotation" value={angle} unit="°" actions={rotation}
			patch={(value) => ({ style: { transform: formatTransform({ angle: value, flipX: false, flipY: false }) } })} />
		<div className="flex items-center justify-evenly rounded-md bg-muted/65">
			{([["flipX", FlipHorizontal2], ["flipY", FlipVertical2]] as const).map(([key, Icon]) => {
				const state = same(current.map((value) => value[key]));
				return <ToolButton name={key} key={key} active={state ?? "mixed"} onClick={() => apply({ [key]: state !== true }, true)}><Icon size={15} /></ToolButton>;
			})}
		</div>
	</>;
}

function Choice({ name, options, value, actions }: {
	name: "mixBlendMode" | "overflow" | "objectFit"; options: readonly string[]; value: string | null; actions: LayerActions;
}) {
	const { t } = useTranslation();
	const studio = useIsStudio();
	if(studio) return <StudioSelect value={value??""} label={t(`layer.${name}`)} placeholder={t(value==="crop"?"layer.originalCrop":"layer.mixed")}
		options={options.map(value=>({value,label:t(`layer.${name}.${value}`)}))} onChange={next=>actions.commit({style:{[name]:next}})} />;
	return <select className={`${control} min-w-0 w-full text-xs`} aria-label={t(`layer.${name}`)} title={t(`layer.${name}`)} value={value ?? ""}
		onChange={(e) => actions.commit({ style: { [name]: e.currentTarget.value } })}>
		{value === null && <option value="" disabled>{t("layer.mixed")}</option>}
		{value === "crop" && <option value="crop" disabled>{t("layer.originalCrop")}</option>}
		{options.map((item) => <option key={item} value={item}>{t(`layer.${name}.${item}`)}</option>)}
	</select>;
}

export function LayerEffects({ layers, actions }: Props) {
	const { t } = useTranslation();
	const studio=useIsStudio();
	const [open, setOpen] = useState(false);
	const filters = layers.map(({style}) => parseFilters(String(style.filter ?? "none")));
	const common = same(filters.map(filter => filter && formatFilters({ ...filter, blur: 0 })));
	const layerBlur = common ? same(filters.map(filter => filter!.blur)) : undefined;
	const backdropBlur = same(layers.map(({ style }) => blurRadius(String(style.backdropFilter ?? "none"))));
	const hasEffect = (layerBlur !== undefined && (layerBlur === null || layerBlur > 0)) || backdropBlur === null || backdropBlur > 0;
	if (studio && !hasEffect && !open) {
		return (
			<div className="flex items-center justify-between">
				<h4 className="font-medium">{t("layer.effects")}</h4>
				<button
					type="button"
					data-add-effect=""
					className={studioAction}
					aria-label={t("layer.effects")}
					title={t("layer.effects")}
					onClick={() => {
						setOpen(true);
						if (common) actions.commit({ style: { filter: formatFilters({ ...filters[0]!, blur: 4 }) } });
					}}
				>
					<Plus size={15} />
				</button>
			</div>
		);
	}
	return <section className="grid grid-cols-2 gap-2">
		<div className="col-span-2 flex items-center justify-between">
			<h4 className="font-medium">{t("layer.effects")}</h4>
			{studio && (
				<button
					type="button"
					data-clear-effect=""
					className={studioAction}
					aria-label={t("layer.clear")}
					title={t("layer.clear")}
					onClick={() => {
						setOpen(false);
						actions.commit({
							style: {
								...(common ? { filter: formatFilters({ ...filters[0]!, blur: 0 }) } : {}),
								backdropFilter: "none",
							},
						});
					}}
				>
					<Minus size={14} />
				</button>
			)}
		</div>
		{!studio && <>
			<Choice name="mixBlendMode" options={blendModes} value={same(layers.map(({ style }) => String(style.mixBlendMode ?? "normal")))} actions={actions} />
			<Choice name="overflow" options={["visible", "hidden"]} value={same(layers.map(({ style }) => String(style.overflow ?? "visible")))} actions={actions} />
		</>}
		{common && <NumberField name="layerBlur" value={layerBlur!} unit="px" actions={actions}
			patch={(blur) => ({ style: { filter: formatFilters({ ...filters[0]!, blur }) } })} />}
		<NumberField name="backgroundBlur" value={backdropBlur} unit="px" actions={actions}
			patch={(radius) => ({ style: { backdropFilter: radius === 0 ? "none" : `blur(${radius}px)` } })} />
	</section>;
}

export function ImageFields({ layers, actions, onReplace }: Props & { onReplace?(file: File): void }) {
	const { t } = useTranslation();
	const studio=useIsStudio();
	const input = useRef<HTMLInputElement>(null);
	const fit = same(layers.map(({ crop, style }) => String(style.objectFit ?? (crop ? "crop" : "fill"))));
	return <section className="flex flex-col gap-2">
		<div className="flex items-center justify-between gap-1">
			<h4 className="font-medium">{t("layer.image")}</h4>
			{onReplace && <>
				<input type="file" hidden ref={input} aria-label={t("layer.replaceImage")} accept={FRAME_ASSET_ACCEPT} onChange={(event) => {
					const file = event.currentTarget.files?.[0];
					event.currentTarget.value = "";
					if (file) onReplace(file);
				}} />
				<button type="button" className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 hover:bg-accent" onClick={() => input.current?.click()}>
					<ImagePlus size={14} />{t("layer.replaceImage")}
				</button>
			</>}
		</div>
		{(!studio || layers.length > 1) && <Choice name="objectFit" options={["cover", "contain", "fill"]} value={fit} actions={actions} />}
		{layers.length === 1 && <ImageCropSection layer={layers[0]} actions={actions} />}
		{!studio&&<p className="leading-relaxed text-muted-foreground">{t(layers.some((item) => item.crop && !item.style.objectFit) ? "layer.cropHint" : "layer.fitHint")}</p>}
	</section>;
}
