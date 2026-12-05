import { slashCommands } from "./data";

/**
 * 输入区：会话空闲时主按钮是发送；运行中且有内容时变成「入队 + 插话」；
 * 运行中且为空时变成红色「停止」。斜杠命令候选来自 SessionView.commands 与
 * CatalogSession.slashCommands。
 */
export function Composer(props: {
	running: boolean;
	draft: string;
	onDraft: (value: string) => void;
	images?: number;
	onSend?: () => void;
	onSteer?: () => void;
	onEnqueue?: () => void;
	onAbort?: () => void;
}) {
	const { running, draft, onDraft, images = 0 } = props;
	const showCommands = draft.startsWith("/") && !draft.includes(" ");
	const hasContent = draft.trim() !== "" || images > 0;

	return (
		<div className="shrink-0 border-t border-line bg-page px-3 pb-6 pt-2.5">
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
								<span className="min-w-0 flex-1 truncate text-[12px] text-dim">{c.description}</span>
							</button>
						))}
				</div>
			) : null}

			{images > 0 ? (
				<div className="mb-2 flex items-center gap-2 text-[12px] text-dim">
					<span className="icon-[lucide--image] size-3.5" />
					{images} 张图片 · 1.2 MiB
				</div>
			) : null}

			<div className="flex items-end gap-2 rounded-composer border border-line bg-card px-3 py-2">
				<button
					type="button"
					aria-label="添加图片"
					className="flex size-9 shrink-0 items-center justify-center rounded-full text-dim"
				>
					<span className="icon-[lucide--plus] size-5" />
				</button>
				<textarea
					value={draft}
					onChange={(e) => onDraft(e.target.value)}
					rows={1}
					placeholder={running ? "运行中：可以入队或插话" : "发消息，/ 打开命令"}
					className="max-h-28 min-h-[36px] flex-1 resize-none bg-transparent py-1.5 text-[15px] leading-snug text-ink outline-none placeholder:text-faint"
				/>
				{running && hasContent ? (
					<>
						<button
							type="button"
							onClick={props.onSteer}
							aria-label="插话"
							className="flex size-9 shrink-0 items-center justify-center rounded-full border border-line text-ink"
						>
							<span className="icon-[lucide--zap] size-4" />
						</button>
						<button
							type="button"
							onClick={props.onEnqueue}
							aria-label="入队"
							className="flex size-9 shrink-0 items-center justify-center rounded-full bg-pill text-pill-ink"
						>
							<span className="icon-[lucide--list-ordered] size-4" />
						</button>
					</>
				) : running ? (
					<button
						type="button"
						onClick={props.onAbort}
						aria-label="停止"
						className="flex size-9 shrink-0 items-center justify-center rounded-full bg-red text-white"
					>
						<span className="icon-[lucide--square] size-4" />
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
		</div>
	);
}
