/**
 * 时间线里每一类内容一块。字段名对应 ProjectedMessage / ProjectedPart / ApprovalRequestInfo /
 * AskRequestInfo / BackgroundTaskInfo / SubagentInfo（src/shared/types/agent.ts）。
 */

/** 用户消息：靠右、弱区分底，长按复制由实现层做 */
export function UserBubble(props: { text: string; images?: number }) {
	return (
		<div className="flex justify-end">
			<div className="max-w-[82%] rounded-card bg-card2 px-3.5 py-2.5 text-[15px] leading-relaxed text-ink">
				{props.text}
				{props.images ? (
					<div className="mt-1.5 flex items-center gap-1 text-[12px] text-dim">
						<span className="icon-[lucide--image] size-3.5" />
						{props.images} 张图片
					</div>
				) : null}
			</div>
		</div>
	);
}

/** 助手消息：全宽铺排，不套卡片 */
export function AssistantText(props: { model?: string; children: React.ReactNode }) {
	return (
		<div>
			{props.model ? (
				<div className="mb-1 text-[12px] text-faint">{props.model}</div>
			) : null}
			<div className="text-[15px] leading-relaxed text-ink">{props.children}</div>
		</div>
	);
}

/** thinking part：折叠条，EnsoIcon.Brain 对应 lucide--brain */
export function Thinking(props: { text: string; live?: boolean; defaultOpen?: boolean }) {
	const { text, live, defaultOpen } = props;
	return (
		<details
			open={defaultOpen}
			className="group rounded-control border border-line bg-card px-3 py-2"
		>
			<summary className="flex cursor-pointer list-none items-center gap-2 text-[13px] text-dim">
				<span className="icon-[lucide--brain] size-4 text-yellow" />
				<span>{live ? "思考中…" : `思考 · ${text.length} 字`}</span>
				<span className="icon-[lucide--chevron-down] ml-auto size-4 text-faint transition group-open:rotate-180" />
			</summary>
			<p className="mt-2 text-[13px] leading-relaxed text-ink2">{text}</p>
		</details>
	);
}

/** 只读工具：紧凑一行胶囊，连续多条由调用方折叠 */
export function ReadOnlyTool(props: { name: string; target: string }) {
	return (
		<div className="flex items-center gap-2 rounded-full bg-card2 px-3 py-1.5 text-[13px]">
			<span className="icon-[lucide--search] size-3.5 text-dim" />
			<span className="font-medium text-ink2">{props.name}</span>
			<span className="min-w-0 flex-1 truncate font-mono text-[12px] text-dim">{props.target}</span>
		</div>
	);
}

/** 文件编辑：标题是文件名与变更类型，展开是红/绿 Diff（editDiff.oldText / newText） */
export function DiffCard(props: {
	tool: string;
	file: string;
	added: number;
	removed: number;
	lines: { kind: "ctx" | "del" | "add"; text: string }[];
}) {
	return (
		<details className="group rounded-control border border-line bg-card">
			<summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2">
				<span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink">{props.file}</span>
				<span className="shrink-0 font-mono text-[12px] tabular-nums text-green">+{props.added}</span>
				<span className="shrink-0 font-mono text-[12px] tabular-nums text-red">-{props.removed}</span>
				<span className="icon-[lucide--chevron-down] size-4 text-faint transition group-open:rotate-180" />
			</summary>
			<div className="border-t border-line px-3 py-2">
				{props.lines.map((line, index) => (
					<div
						key={index}
						className={`flex gap-2 font-mono text-[12px] leading-[18px] ${
							line.kind === "add"
								? "bg-green/10 text-ink"
								: line.kind === "del"
									? "bg-red/10 text-ink"
									: "text-dim"
						}`}
					>
						<span className="w-3 shrink-0 select-none">
							{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
						</span>
						<span className="whitespace-pre">{line.text}</span>
					</div>
				))}
			</div>
		</details>
	);
}

/** 命令执行：tool-output 是覆盖语义，所以这里只显示当前这一份 */
export function TerminalCard(props: {
	command: string;
	output: string;
	failed?: boolean;
	durationMs?: number;
}) {
	return (
		<details className="group rounded-control border border-line bg-card">
			<summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2">
				<span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink">{props.command}</span>
				{props.durationMs ? (
					<span className="shrink-0 font-mono text-[12px] tabular-nums text-dim">
						{(props.durationMs / 1000).toFixed(1)}s
					</span>
				) : null}
				<span className="icon-[lucide--chevron-down] size-4 text-faint transition group-open:rotate-180" />
			</summary>
			<pre className="max-h-40 overflow-auto border-t border-line px-3 py-2 font-mono text-[12px] leading-[18px] text-ink2">
				{props.output}
			</pre>
		</details>
	);
}

/** 审批卡：tool / kind / summary / filePaths / phase / protected */
export function ApprovalCard(props: {
	tool: string;
	kind: "command" | "file-edit" | "file-write" | "mcp";
	summary: string;
	reviewing?: boolean;
	protectedCategory?: string;
	onAllow?: () => void;
	onAllowSession?: () => void;
	onDeny?: () => void;
}) {
	const { reviewing, protectedCategory } = props;
	const kindLabel = {
		command: "命令",
		"file-edit": "改文件",
		"file-write": "写文件",
		mcp: "MCP",
	}[props.kind];
	return (
		<div className="grain rounded-card border border-line bg-card p-4">
			<div className="flex items-center gap-2">
				<span className="size-2 shrink-0 rounded-full bg-red" />
				<span className="text-[14px] font-semibold text-ink">
					审批 · {props.tool} · {kindLabel}
				</span>
			</div>
			{protectedCategory ? (
				<p className="mt-1.5 text-[12px] font-medium text-red">受保护操作 · {protectedCategory}</p>
			) : null}
			<p className="mt-2 font-mono text-[13px] leading-relaxed text-ink2">{props.summary}</p>
			{reviewing ? (
				<p className="mt-3 text-[13px] text-yellow">桌面正在 AI 代审…</p>
			) : (
				<div className="mt-3 flex flex-wrap items-center gap-2">
					<button
						type="button"
						onClick={props.onAllow}
						className="h-11 rounded-full bg-pill px-4 text-[14px] font-medium text-pill-ink"
					>
						允许一次
					</button>
					<button
						type="button"
						onClick={props.onDeny}
						className="h-11 rounded-full border border-line px-4 text-[14px] text-ink"
					>
						拒绝
					</button>
					{protectedCategory ? null : (
						<button
							type="button"
							onClick={props.onAllowSession}
							className="h-11 px-2 text-[14px] text-ink2"
						>
							本会话允许
						</button>
					)}
				</div>
			)}
		</div>
	);
}

/** 提问卡：question / options / selectionOnly */
export function AskCard(props: {
	question: string;
	options?: string[];
	selectionOnly?: boolean;
	answer: string;
	onAnswer: (value: string) => void;
	onCancel?: () => void;
}) {
	return (
		<div className="grain rounded-card border border-line bg-card p-4">
			<div className="flex items-center gap-2">
				<span className="size-2 shrink-0 rounded-full bg-red" />
				<span className="text-[14px] font-semibold text-ink">需要你的回答</span>
			</div>
			<p className="mt-2 text-[15px] leading-relaxed text-ink">{props.question}</p>
			<div className="mt-3 flex flex-col gap-2">
				{props.options?.map((option) => (
					<button
						key={option}
						type="button"
						onClick={() => props.onAnswer(option)}
						className="h-11 w-full rounded-control border border-line bg-card px-3 text-left text-[14px] text-ink"
					>
						{option}
					</button>
				))}
			</div>
			{props.selectionOnly ? null : (
				<div className="mt-2 flex items-center gap-2">
					<input
						value={props.answer}
						onChange={(e) => props.onAnswer(e.target.value)}
						placeholder="或者自己写一个"
						className="h-11 min-w-0 flex-1 rounded-control border border-line bg-card px-3 text-[14px] text-ink outline-none placeholder:text-faint"
					/>
					<button
						type="button"
						disabled={props.answer.trim() === ""}
						className="h-11 shrink-0 rounded-full bg-pill px-4 text-[14px] font-medium text-pill-ink disabled:bg-card2 disabled:text-faint"
					>
						提交
					</button>
				</div>
			)}
			<button type="button" onClick={props.onCancel} className="mt-2 text-[13px] text-dim">
				取消回答
			</button>
		</div>
	);
}
