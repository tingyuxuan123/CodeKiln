import { useTranslation } from "@vetta-org/plugin-sdk";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { DesignWorkbenchDialog, DesignWorkbenchPanel } from "../../../host/workbench-dialog";
import { getPluginCtx } from "../plugin-context";
import { captureResponsivePage, captureResponsiveViewport } from "./capture";
import { checkSizeKey, checkStatus, DEFAULT_CHECKS, MAX_CHECKS, type CheckResult, type CheckStatus, type CheckViewport, type RequiredElement } from "./model";
import { secondaryAction, ViewportFields, viewportPreset } from "./ViewportFields";

interface CheckFrame extends CheckViewport { id: string; title: string }
type Props = {
	open: boolean;
	frame: CheckFrame;
	frames: readonly CheckFrame[];
	port: number;
	marks: readonly RequiredElement[];
	onRemoveMark(index: number): void;
	getRevision(): string | null;
	subscribe(listener: () => void): () => void;
	onPickFrame(id: string): void;
	onPreview(size: CheckViewport): void;
	onClose(): void;
};

const primaryAction = "rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50";
const statusTone: Record<CheckStatus, string> = {
	untested: "text-muted-foreground", passed: "text-foreground", issues: "text-destructive",
	stale: "text-muted-foreground", failed: "text-destructive", unverified: "text-muted-foreground",
};

function Findings({ status, result, marks }: { status: CheckStatus; result?: CheckResult; marks: readonly RequiredElement[] }) {
	const { t } = useTranslation();
	if (!result) return null;
	if (status === "stale") return <p>{t("responsiveCheck.staleHint")}</p>;
	if (result.error) return <p className="break-words" title={result.error}>{t("responsiveCheck.captureFailed")}</p>;
	const probe = result.probe;
	if (!probe) return <p>{t("responsiveCheck.probeMissing")}</p>;
	return (
		<ul className="space-y-1 break-words">
			{probe.overflow > 1 ? <li>{t("responsiveCheck.overflow", { count: probe.overflow })}</li> : null}
			{probe.clippedText.length ? <li>{t("responsiveCheck.clippedText", { text: probe.clippedText.join(" · ") })}</li> : null}
			{probe.blockedControls.length ? <li>{t("responsiveCheck.blockedControls", { text: probe.blockedControls.join(" · ") })}</li> : null}
			{probe.required.map((state, index) => {
				const mark = marks[index];
				return mark ? <li key={mark.domPath}>{mark.text || mark.tag} · {t(`responsiveCheck.element.${state}`)}</li> : null;
			})}
			{probe.limited ? <li>{t("responsiveCheck.probeLimited")}</li> : null}
			{status === "passed" && marks.length === 0 ? <li>{t("responsiveCheck.noFindings")}</li> : null}
		</ul>
	);
}

/** State is kept while the workbench is closed, but never across frame or engine identity. */
export function ResponsiveCheckDialog(props: Props) {
	const { open, frame, frames, port, marks, onRemoveMark, getRevision, subscribe, onPickFrame, onPreview, onClose } = props;
	const { t } = useTranslation();
	const revision = useSyncExternalStore(subscribe, getRevision);
	const requiredKey = JSON.stringify(marks);
	const [sizes, setSizes] = useState<readonly CheckViewport[]>(DEFAULT_CHECKS);
	const [results, setResults] = useState<Record<string, CheckResult>>({});
	const [detail, setDetail] = useState<CheckViewport | null>(null);
	const [zoom, setZoom] = useState(false);
	const [fullPage, setFullPage] = useState<{ url: string; revision: string } | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState<{ kind: "batch"; index: number } | { kind: "page" } | null>(null);
	const jobRef = useRef<AbortController | null>(null);
	useEffect(() => () => jobRef.current?.abort(), []);

	const cancel = (): void => {
		jobRef.current?.abort();
		jobRef.current = null;
		setBusy(null);
	};
	const finish = (job: AbortController): void => {
		if (jobRef.current !== job) return;
		jobRef.current = null;
		setBusy(null);
	};
	const removeSize = (key: string): void => {
		setSizes((before) => before.filter((item) => checkSizeKey(item) !== key));
		setResults((before) => {
			const next = { ...before };
			delete next[key];
			return next;
		});
	};

	const run = async (): Promise<void> => {
		if (jobRef.current || revision === null) return;
		const capture = getPluginCtx().capture;
		if (!capture) return;
		const job = new AbortController();
		jobRef.current = job;
		const runId = crypto.randomUUID();
		setError(null);
		try {
			for (const [index, size] of sizes.entries()) {
				if (job.signal.aborted || getRevision() !== revision) break;
				setBusy({ kind: "batch", index });
				let result: CheckResult;
				try {
					const shot = await captureResponsiveViewport((options) => capture.offscreen(options), { port, frameId: frame.id, size, runId }, marks);
					result = { ...shot, revision, requiredKey };
				} catch (cause) {
					result = { error: String(cause), revision, requiredKey };
				}
				if (job.signal.aborted) break;
				setResults((previous) => ({ ...previous, [checkSizeKey(size)]: result }));
			}
		} finally {
			finish(job);
		}
	};

	const showFull = async (size: CheckViewport): Promise<void> => {
		if (jobRef.current || revision === null) return;
		const capture = getPluginCtx().capture;
		if (!capture) return;
		const job = new AbortController();
		jobRef.current = job;
		setError(null);
		setBusy({ kind: "page" });
		try {
			const url = await captureResponsivePage((options) => capture.offscreen(options), { port, frameId: frame.id, size, runId: crypto.randomUUID() }, job.signal);
			if (!job.signal.aborted && getRevision() === revision) setFullPage({ url, revision });
		} catch (cause) {
			if (!job.signal.aborted) setError(String(cause));
		} finally {
			finish(job);
		}
	};

	if (!open) return null;
	const current = detail ? results[checkSizeKey(detail)] : null;
	const freshPage = fullPage?.revision === revision ? fullPage : null;
	const leaveDetail = () => { cancel(); setDetail(null); setFullPage(null); setZoom(false); setError(null); };
	return (
		<DesignWorkbenchDialog title={t("responsiveCheck.title")} subtitle={t("responsiveCheck.description")} onClose={() => { cancel(); onClose(); }}>
			<DesignWorkbenchPanel>
				<div className="flex min-h-0 min-w-0 flex-1 flex-col text-foreground">
					{detail && current?.dataUrl ? (
						<>
							<div className="flex shrink-0 flex-wrap items-center gap-2 px-5 py-2.5">
								<button type="button" className={secondaryAction} onClick={leaveDetail}>{t("responsiveCheck.back")}</button>
								<span className="text-xs font-semibold tabular-nums">{checkSizeKey(detail)} CSS px</span>
								<div className="ml-auto flex flex-wrap gap-1">
									<button type="button" className={secondaryAction} aria-pressed={!freshPage} disabled={Boolean(busy)} onClick={() => { setFullPage(null); setError(null); }}>{t("responsiveCheck.firstScreen")}</button>
									<button type="button" className={secondaryAction} aria-pressed={Boolean(freshPage)} disabled={Boolean(busy) || current.revision !== revision || revision === null} onClick={() => void showFull(detail)}>{busy?.kind === "page" ? t("responsiveCheck.capturing") : t("responsiveCheck.fullPage")}</button>
									<button type="button" className={secondaryAction} aria-pressed={zoom} onClick={() => setZoom(!zoom)}>{zoom ? t("responsiveCheck.fit") : "100%"}</button>
									<button type="button" className={primaryAction} onClick={() => { cancel(); onPreview(detail); }}>{t("responsiveCheck.preview")}</button>
								</div>
							</div>
							{error ? <p role="status" title={error} className="px-5 pb-2 text-xs text-destructive">{t("responsiveCheck.fullFailed")}</p> : null}
							{current.revision !== revision ? <p className="px-5 pb-2 text-xs text-muted-foreground">{t("responsiveCheck.staleHint")}</p> : null}
							<div className="min-h-0 flex-1 overflow-auto bg-muted/50 p-5">
								<img alt={`${frame.title} · ${checkSizeKey(detail)}`} src={freshPage?.url ?? current.dataUrl} className={`mx-auto block h-auto ${zoom ? "max-w-none" : "max-w-full"}`} style={{ width: detail.width }} />
							</div>
						</>
					) : (
						<>
							<div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-2.5">
								<select aria-label={t("interaction.pages")} className="max-w-48 truncate rounded-md border border-border bg-background px-2 py-1.5 text-xs" value={frame.id} onChange={(e) => onPickFrame(e.target.value)} disabled={Boolean(busy)}>
									{frames.map(({ id, title }) => <option key={id} value={id}>{title || id}</option>)}
								</select>
								<span className="text-xs tabular-nums text-muted-foreground">{t("responsiveCheck.artboard", { size: checkSizeKey(frame) })}</span>
								<div className="ml-auto flex flex-wrap items-center gap-2">
									<ViewportFields label={t("responsiveCheck.addSize")} disabled={Boolean(busy) || sizes.length >= MAX_CHECKS} onApply={(size) => {
										setSizes((before) => before.some((item) => checkSizeKey(item) === checkSizeKey(size)) ? before : [...before, size]);
									}} />
									{busy?.kind === "batch" ? (
											<button type="button" className={secondaryAction} onClick={cancel}>{t("responsiveCheck.stop", { current: busy.index + 1, total: sizes.length })}</button>
									) : <button type="button" className={primaryAction} disabled={revision === null} onClick={() => void run()}>{t("responsiveCheck.run")}</button>}
								</div>
							</div>
							<div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-5 pb-3 text-xs text-muted-foreground">
								<span className="font-medium text-foreground">{t("responsiveCheck.required")}</span>
								{marks.length === 0 ? <span>{t("responsiveCheck.markHint")}</span> : marks.map((mark, index) => (
									<button type="button" key={mark.domPath} disabled={Boolean(busy)} title={t("responsiveCheck.removeMark")} className="max-w-44 truncate rounded-md bg-muted px-2 py-1 hover:bg-accent" onClick={() => onRemoveMark(index)}>{mark.text || mark.tag} ×</button>
								))}
								{revision === null ? <span>{t("responsiveCheck.waiting")}</span> : null}
							</div>
							<div className="min-h-0 flex-1 overflow-auto bg-muted/50 p-5">
								<div className="grid grid-flow-col auto-cols-[minmax(10rem,1fr)] gap-4">
									{sizes.map((size, index) => {
											const key = checkSizeKey(size);
											const preset = viewportPreset(size);
											const result = results[key];
											const status = checkStatus(result, revision, requiredKey);
											return (
												<section key={key} className="min-w-0 space-y-2" aria-label={key}>
													<div className="space-y-0.5">
														<div className="flex items-center gap-1">
															<h3 className="min-w-0 truncate text-sm font-semibold">{t(preset ? `responsiveCheck.preset.${preset}` : "responsiveCheck.custom")}</h3>
															{index >= DEFAULT_CHECKS.length ? <button type="button" aria-label={t("responsiveCheck.removeSize", { size: key })} className={`${secondaryAction} ml-auto !py-0`} disabled={Boolean(busy)} onClick={() => removeSize(key)}>×</button> : null}
														</div>
														<div className="text-xs tabular-nums text-muted-foreground">{key} CSS px</div>
														<div className={`text-xs ${statusTone[status]}`} role="status">{busy?.kind === "batch" && busy.index === index ? t("responsiveCheck.capturing") : t(`responsiveCheck.status.${status}`)}</div>
													</div>
													{result?.dataUrl ? (
														<button type="button" className="block w-full rounded-md text-left" aria-label={t("responsiveCheck.enlarge", { size: key })} onClick={() => { cancel(); setDetail(size); setFullPage(null); }}>
															<img alt={key} src={result.dataUrl} className="mx-auto block h-auto max-h-64 max-w-full rounded-md object-contain object-top" />
														</button>
													) : <div aria-hidden className="w-full rounded-md bg-background/70" style={{ aspectRatio: size.width / size.height, maxHeight: "16rem" }} />}
													<div className="text-xs text-muted-foreground"><Findings status={status} result={result} marks={marks} /></div>
													<button type="button" className={secondaryAction} onClick={() => { cancel(); onPreview(size); }}>{t("responsiveCheck.preview")}</button>
												</section>
											);
										})}
								</div>
							</div>
						</>
					)}
					<div className="shrink-0 px-5 py-2 text-xs text-muted-foreground">{t("responsiveCheck.scope")}</div>
				</div>
			</DesignWorkbenchPanel>
		</DesignWorkbenchDialog>
	);
}
