import { useState } from "react";
import { slashCommands, type AttachedFile } from "./data";

/**
 * 统一输入区（新建会话 & 会话详情共用）：
 * - 左下角 `+` 支持选择「手机文件 / 相册图片 / 拍照」上传到电脑工作区；
 * - 已挂载的文件或图片以可移除附件条展示在输入框上方；
 * - 运行中输入文字时明确展开「立即插话」与「加入队列」文字按钮，杜绝盲点图标。
 */
export function Composer(props: {
	running?: boolean;
	draft: string;
	onDraft: (value: string) => void;
	placeholder?: string;
	topBar?: React.ReactNode;
	images?: number;
	attachments?: AttachedFile[];
	showAttachMenu?: boolean;
	onSend?: () => void;
	onSteer?: () => void;
	onEnqueue?: () => void;
	onAbort?: () => void;
}) {
	const {
		running = false,
		draft,
		onDraft,
		placeholder,
		topBar,
		images = 0,
		attachments = [],
		showAttachMenu = false,
	} = props;
	const [menuOpen, setMenuOpen] = useState(showAttachMenu);
	const showCommands = draft.startsWith("/") && !draft.includes(" ");
	const hasContent = draft.trim() !== "" || images > 0 || attachments.length > 0;

	return (
		<div className="shrink-0 border-t border-line bg-page px-3 pb-6 pt-2">
			{topBar ? <div className="mb-2">{topBar}</div> : null}

			{showCommands ? (
				<div className="mb-2 overflow-hidden rounded-card border border-line bg-card">
					{slashCommands
						.filter((c) => c.name.startsWith(draft.slice(1)))
						.map((c) => (
							<button
								key={c.name}
								type="button"
								onClick={() => onDraft(`/${c.name} `)}
								className="flex w-full items-baseline gap-2 border-b border-line px-3.5 py-2 text-left last:border-b-0"
							>
								<span className="font-mono text-[13px] text-ink">/{c.name}</span>
								<span className="min-w-0 flex-1 truncate text-[12px] text-dim">
									{c.description}
								</span>
							</button>
						))}
				</div>
			) : null}

			{/* 添加附件菜单（文件 / 相册 / 拍照） */}
			{menuOpen ? (
				<div className="mb-2 grid grid-cols-3 gap-1.5 rounded-card border border-line bg-card p-2">
					{[
						{ icon: "icon-[lucide--file-up]", label: "传手机文件", hint: "docx / pdf / 代码" },
						{ icon: "icon-[lucide--image]", label: "选相册图片", hint: "最多 10 张" },
						{ icon: "icon-[lucide--camera]", label: "拍照上传", hint: "即拍即发" },
					].map((item) => (
						<button
							key={item.label}
							type="button"
							onClick={() => setMenuOpen(false)}
							className="flex flex-col items-center gap-1 rounded-control bg-page px-2 py-2.5 text-center"
						>
							<span className={`${item.icon} size-4.5 text-ink`} />
							<span className="text-[12px] font-medium text-ink">{item.label}</span>
							<span className="text-[10px] text-dim">{item.hint}</span>
						</button>
					))}
				</div>
			) : null}

			{/* 已挂载的文件/图片附件列表 */}
			{attachments.length > 0 ? (
				<div className="mb-2 flex gap-1.5 overflow-x-auto">
					{attachments.map((att) => (
						<div
							key={att.id}
							className="flex shrink-0 items-center gap-2 rounded-control border border-line bg-card px-2.5 py-1.5"
						>
							<span
								className={`${
									att.kind === "image"
										? "icon-[lucide--image] text-blue"
										: "icon-[lucide--file-text] text-yellow"
								} size-4 shrink-0`}
							/>
							<div className="min-w-0">
								<div className="max-w-[160px] truncate text-[12px] font-medium text-ink">
									{att.name}
								</div>
								<div className="font-mono text-[10px] text-dim">{att.sizeLabel}</div>
							</div>
							<button
								type="button"
								aria-label="移除附件"
								className="flex size-5 items-center justify-center rounded-full bg-card2 text-dim"
							>
								<span className="icon-[lucide--x] size-3" />
							</button>
						</div>
					))}
				</div>
			) : null}

			{images > 0 && attachments.length === 0 ? (
				<div className="mb-2 flex items-center gap-2 px-1 text-[12px] text-dim">
					<span className="icon-[lucide--image] size-3.5" />
					{images} 张图片 · 1.2 MiB
				</div>
			) : null}

			<div className="rounded-composer border border-line bg-card px-3 py-2">
				<div className="flex items-end gap-2">
					<button
						type="button"
						onClick={() => setMenuOpen(!menuOpen)}
						aria-label="添加文件或图片"
						className={`flex size-9 shrink-0 items-center justify-center rounded-full ${
							menuOpen ? "bg-pill text-pill-ink" : "text-dim"
						}`}
					>
						<span className={`icon-[lucide--plus] size-5 transition ${menuOpen ? "rotate-45" : ""}`} />
					</button>
					<textarea
						value={draft}
						onChange={(e) => onDraft(e.target.value)}
						rows={1}
						placeholder={
							placeholder ?? (running ? "输入补充指令，可插话或排队…" : "发消息、传文件，/ 打开命令")
						}
						className="max-h-28 min-h-[36px] flex-1 resize-none bg-transparent py-1.5 text-[15px] leading-snug text-ink outline-none placeholder:text-faint"
					/>
					{running && hasContent ? null : running ? (
						<button
							type="button"
							onClick={props.onAbort}
							aria-label="停止生成"
							className="flex size-9 shrink-0 items-center justify-center rounded-full bg-red text-white"
						>
							<span className="icon-[lucide--square] size-3.5" />
						</button>
					) : (
						<button
							type="button"
							onClick={props.onSend}
							disabled={!hasContent}
							aria-label="发送"
							className="flex size-9 shrink-0 items-center justify-center rounded-full bg-pill text-pill-ink disabled:bg-card2 disabled:text-faint"
						>
							<span className="icon-[lucide--arrow-up] size-4" />
						</button>
					)}
				</div>

				{/* 运行中输入文字时：明确展开双按钮，避免盲点图标 */}
				{running && hasContent ? (
					<div className="mt-2 flex items-center gap-2 border-t border-line pt-2">
						<button
							type="button"
							onClick={props.onSteer}
							className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full border border-line bg-card2 text-[13px] font-medium text-ink"
						>
							<span className="icon-[lucide--zap] size-3.5 text-yellow" />
							立即插话
						</button>
						<button
							type="button"
							onClick={props.onEnqueue}
							className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full bg-pill text-[13px] font-medium text-pill-ink"
						>
							<span className="icon-[lucide--list-plus] size-3.5" />
							加入队列
						</button>
					</div>
				) : null}
			</div>
		</div>
	);
}
