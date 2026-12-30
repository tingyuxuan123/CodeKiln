import { useTranslation } from "@vetta-org/plugin-sdk";
import { Check, Hash, Search } from "lucide-react";
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useScrollChain } from "@/hooks/useScrollChain";
import { cn } from "@/lib/utils";
import { DesignRoot } from "../../../mounts/DesignRoot";
import type { VetdFrameEntry } from "../vetd/manifest-types";

interface FrameMoveDialogProps {
	frames: readonly VetdFrameEntry[];
	selectedIds: readonly string[];
	/** 移出所选画框后，整组首张从零开始的插入位置。 */
	onMove(index: number): void;
	onClose(): void;
}

interface Destination {
	id: string | null; // null 是直接输入的最终位置，不是参照画框。
	title: string;
	ordinal: number;
	index: number;
}

export function FrameMoveDialog({ frames, selectedIds, onMove, onClose }: FrameMoveDialogProps) {
	const { t } = useTranslation();
	const [query, setQuery] = useState("");
	const [anchorId, setAnchorId] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const beforeRef = useRef<HTMLButtonElement>(null);
	const activeRef = useRef<HTMLButtonElement>(null);
	const composing = useRef(false);
	const listId = useId();
	const scrollChain = useScrollChain();

	// 序号取自整张画布；插入索引只扣掉所选画框，不扣搜索没命中的画框。
	const selected = new Set(selectedIds);
	const term = query.trim().toLowerCase();
	const options: Destination[] = [];
	let remaining = 0;
	frames.forEach((frame, i) => {
		if (selected.has(frame.id)) return;
		const title = frame.title || frame.id;
		if (title.toLowerCase().includes(term)) {
			options.push({ id: frame.id, title, ordinal: i + 1, index: remaining });
		}
		remaining++;
	});
	const count = frames.length - remaining;
	const max = remaining + 1;
	const position = Number(term);
	const valid = /^\d+$/.test(term) && position >= 1 && position <= max;
	const invalidPosition = term !== "" && !Number.isNaN(position) && !valid;
	// 纯数字既可以是序号，也可以是标题；回车默认用序号，仍可选下方同名画框。
	if (valid) {
		options.unshift({ id: null, title: t("canvas.moveDialog.position", { position }), ordinal: 0, index: position - 1 });
	}
	const defaultIndex = term && !invalidPosition ? 0 : -1;
	const activeIndex = anchorId === null ? defaultIndex : options.findIndex((item) => item.id === anchorId);
	const active = options[activeIndex];
	const showError = invalidPosition && !active;
	const placeholder = t("canvas.moveDialog.placeholder");

	useLayoutEffect(() => {
		activeRef.current?.scrollIntoView({ block: "nearest" });
	}, [activeIndex, query]);

	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
		if (event.key === "Enter" && active && count > 0) {
			event.preventDefault();
			if (active.id === null) onMove(active.index);
			else beforeRef.current?.focus();
		} else if (options.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
			event.preventDefault();
			const next = event.key === "ArrowDown" ? activeIndex + 1 : activeIndex - 1;
			setAnchorId(options[next < 0 ? options.length - 1 : next % options.length].id);
		}
	};

	return (
		<Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
			<DialogPopup className="max-w-md" bottomStickOnMobile={false} initialFocus={inputRef}>
				<DesignRoot>
					<DialogHeader>
						<DialogTitle>{t("canvas.moveDialog.title")}</DialogTitle>
						<DialogDescription>{t("canvas.moveDialog.description", { count, max })}</DialogDescription>
					</DialogHeader>
					<DialogPanel className="space-y-3">
						<div className="relative">
							<Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
							<Input
								ref={inputRef}
								className="[&_input]:pl-10"
								role="combobox"
								aria-label={placeholder}
								aria-controls={listId}
								aria-expanded={options.length > 0}
								aria-autocomplete="list"
								aria-activedescendant={active ? `${listId}-${activeIndex}` : undefined}
								aria-invalid={showError}
								aria-describedby={showError ? `${listId}-error` : undefined}
								autoComplete="off"
								placeholder={placeholder}
								value={query}
								onChange={(event) => { setQuery(event.target.value); setAnchorId(null); }}
								onCompositionStart={() => { composing.current = true; }}
								onCompositionEnd={() => { composing.current = false; }}
								onKeyDown={onKeyDown}
							/>
						</div>
						{showError && (
							<p id={`${listId}-error`} role="alert" className="text-[calc(12rem/14)] text-destructive">
								{t("canvas.moveDialog.range", { max })}
							</p>
						)}
						<div ref={scrollChain} id={listId} role="listbox" aria-label={placeholder}
							className="max-h-[min(36vh,15rem)] overflow-y-auto empty:hidden">
							{options.map((item, i) => (
								<button
									key={item.ordinal}
									ref={active === item ? activeRef : undefined}
									id={`${listId}-${i}`}
									type="button"
									role="option"
									aria-selected={active === item}
									tabIndex={-1}
									className={cn(
										"flex w-full cursor-pointer items-center gap-3 rounded-[8px] px-3 py-2 text-left text-[calc(13rem/14)]",
										active === item ? "bg-selection text-selection-foreground" : "hover:bg-accent",
									)}
									onClick={() => { setAnchorId(item.id); inputRef.current?.focus(); }}
								>
									<span className="flex w-6 shrink-0 justify-end text-[calc(12rem/14)] tabular-nums text-muted-foreground">
										{item.ordinal || <Hash aria-hidden className="size-4" />}
									</span>
									<span className="min-w-0 flex-1 truncate" title={item.title}>{item.title}</span>
									{active === item && <Check aria-hidden className="size-4 shrink-0" />}
								</button>
							))}
						</div>
						{!options.length && !showError && (
							<p role="status" className="py-4 text-center text-[calc(12rem/14)] text-muted-foreground">{t("canvas.moveDialog.empty")}</p>
						)}
					</DialogPanel>
					<DialogFooter>
						<Button variant="ghost" size="sm" onClick={onClose}>{t("canvas.moveDialog.cancel")}</Button>
						{active && active.id !== null ? (
							<>
								<Button ref={beforeRef} variant="outline" size="sm" disabled={!count} onClick={() => onMove(active.index)}>
									{t("canvas.moveDialog.before")}
								</Button>
								<Button size="sm" disabled={!count} onClick={() => onMove(active.index + 1)}>{t("canvas.moveDialog.after")}</Button>
							</>
						) : (
							<Button size="sm" disabled={!active || !count} onClick={() => onMove(active.index)}>{t("canvas.moveDialog.move")}</Button>
						)}
					</DialogFooter>
				</DesignRoot>
			</DialogPopup>
		</Dialog>
	);
}
