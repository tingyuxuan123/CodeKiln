import { useTranslation } from "@vetta-org/plugin-sdk";
import { useId, useState } from "react";
import { Dialog, DialogHeader, DialogPanel, DialogFooter, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { DesignRoot } from "../../../mounts/DesignRoot";
import { formatSize, SIZE_CATEGORIES, type SizePreset } from "../vetd/size-presets";
import { toProjectName } from "./gallery-actions";

export type DesignStart = { mode: "canvas"; preset?: SizePreset } | { mode: "ai"; brief: string };
const presets = SIZE_CATEGORIES.flatMap(category => category.presets);

interface CreateDesignDialogProps {
	/** 新项目会建在哪儿，直接显示给用户看，省得建完不知道东西去了哪。 */
	workspacePath: string;
	busy: boolean;
	/** 从风格库进来时带上体系名：用户刚点的是风格，得让他确认自己在给什么起名。 */
	styleName?: string;
	onCreate(name: string, start: DesignStart): void;
	onClose(): void;
}

/** Manual and AI paths share the name, but never scaffold two competing documents. */
export function CreateDesignDialog({ workspacePath, busy, styleName, onCreate, onClose }: CreateDesignDialogProps) {
	const { t } = useTranslation();
	const [name, setName] = useState("");
	const [mode, setMode] = useState<DesignStart["mode"]>(styleName ? "ai" : "canvas");
	const [presetId, setPresetId] = useState("");
	const [brief, setBrief] = useState("");
	const formId = useId();
	const normalized = toProjectName(name);
	// 清洗后为空（全是分隔符之类）就不给建，否则会落成一个叫 "design" 的意外项目。
	const canSubmit = !busy && name.trim().length > 0 && normalized.length > 0;

	return (
		<Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
			<DialogPopup className="max-w-sm" bottomStickOnMobile={false}>
				<DesignRoot>
					<DialogHeader>
						<DialogTitle>
							{styleName ? t("gallery.create.withStyle", { name: styleName }) : t("gallery.create.title")}
						</DialogTitle>
					</DialogHeader>
					<DialogPanel>
						<form
							id={formId}
							onSubmit={(event) => {
								event.preventDefault();
								if (canSubmit) onCreate(normalized, mode === "ai" ? { mode, brief: brief.trim() } : { mode, preset: presets.find(p => p.id === presetId) });
							}}
						>
							<input
								// biome-ignore lint/a11y/noAutofocus: 对话框只有这一个输入框，打开就该能直接敲
								autoFocus
								value={name}
								onChange={(event) => setName(event.target.value)}
								placeholder={t("gallery.create.placeholder")}
								aria-label={t("gallery.create.title")}
								className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus:border-primary"
							/>
							<p className="mt-2 truncate text-[11px] text-muted-foreground" title={workspacePath}>
								{t("gallery.create.location", { path: `${workspacePath}/${normalized || "…"}` })}
							</p>
							{!styleName && <div className="mt-4 flex gap-1 rounded-lg bg-muted p-1">
								{(["canvas", "ai"] as const).map(choice => <button key={choice} type="button" data-start-mode={choice} aria-pressed={mode === choice} disabled={busy}
									onClick={() => setMode(choice)} className={`flex-1 whitespace-nowrap rounded-md py-1.5 text-xs font-medium ${mode === choice ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
									{t(choice === "canvas" ? "gallery.create.canvas" : "gallery.create.ai")}
								</button>)}
							</div>}
							{mode === "canvas" ? (
								<select className="mt-3 h-9 w-full rounded-lg border border-border bg-background px-2 text-xs" value={presetId} aria-label={t("gallery.create.firstFrame")} onChange={e => setPresetId(e.target.value)}>
									<option value="">{t("gallery.create.blank")}</option>
									{presets.map(p => <option key={p.id} value={p.id}>{p.name} · {formatSize(p)}</option>)}
								</select>
							) : (
								<textarea className="mt-3 min-h-24 w-full resize-y rounded-lg border border-border bg-background p-2.5 text-sm outline-none focus:border-primary" value={brief} aria-label={t("gallery.create.brief")} placeholder={t("gallery.create.brief")} onChange={e => setBrief(e.target.value)} />
							)}
						</form>
					</DialogPanel>
					<DialogFooter>
						<button
							type="button"
							onClick={onClose}
							disabled={busy}
							className="rounded-lg px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent"
						>
							{t("gallery.action.cancel")}
							</button>
						<button
							type="submit"
							form={formId}
							disabled={!canSubmit}
							className="rounded-lg bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
						>
							{busy ? t("gallery.create.busy") : mode === "ai" && brief.trim() ? t("gallery.create.send") : t("gallery.create.confirm")}
						</button>
					</DialogFooter>
				</DesignRoot>
			</DialogPopup>
		</Dialog>
	);
}
