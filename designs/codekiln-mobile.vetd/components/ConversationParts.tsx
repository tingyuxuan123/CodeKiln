/**
 * 时间线里每一类内容块。
 * 字段名对应 ProjectedMessage / ProjectedPart / ApprovalRequestInfo / AskRequestInfo，
 * 补齐手机端文件上传回显、AI 生图预览卡（images.get）与改完文件交付下载卡（files.read）。
 */

/** 用户消息：靠右弱区分气泡，支持附带图片或上传的文档文件 */
export function UserBubble(props: {
	text: string;
	images?: number;
	file?: { name: string; sizeLabel: string };
}) {
	return (
		<div className="flex justify-end">
			<div className="max-w-[85%] rounded-card bg-card2 px-3.5 py-2.5 text-[15px] leading-relaxed text-ink">
				{props.file ? (
					<div className="mb-2 flex items-center gap-2.5 rounded-control border border-line bg-card px-2.5 py-2">
						<span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-yellow/12 text-yellow">
							<span className="icon-[lucide--file-text] size-4" />
						</span>
						<div className="min-w-0 flex-1">
							<div className="truncate text-[13px] font-medium text-ink">{props.file.name}</div>
							<div className="font-mono text-[11px] text-dim">{props.file.sizeLabel} · 已传到电脑</div>
						</div>
					</div>
				) : null}
				<div>{props.text}</div>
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
			{props.model ? <div className="mb-1 text-[12px] text-faint">{props.model}</div> : null}
			<div className="text-[15px] leading-relaxed text-ink">{props.children}</div>
		</div>
	);
}

/** AI 生图预览卡：通过 images.get 二进制流拉取展示，支持点开大图预览与保存相册 */
export function GeneratedImageCard(props: {
	title: string;
	relPath: string;
	meta: string;
	onPreview?: () => void;
}) {
	return (
		<div className="overflow-hidden rounded-card border border-line bg-card">
			<button
				type="button"
				onClick={props.onPreview}
				className="relative block w-full text-left"
			>
				{/* 模拟高清生成的海报/概念图视觉 */}
				<div className="relative h-44 w-full overflow-hidden bg-[#141720]">
					<div className="absolute -left-8 -top-10 size-48 rounded-full bg-[#3b82f6]/35 blur-2xl" />
					<div className="absolute -bottom-10 right-0 size-52 rounded-full bg-[#f0524f]/30 blur-2xl" />
					<div className="absolute inset-x-4 bottom-4 top-4 flex flex-col justify-between rounded-control border border-white/12 bg-black/25 p-3.5 backdrop-blur-sm">
						<div className="flex items-center justify-between">
							<span className="rounded-full bg-white/15 px-2 py-0.5 font-mono text-[10px] text-white/90">
								AI 生成图片
							</span>
							<span className="flex size-7 items-center justify-center rounded-full bg-black/40 text-white">
								<span className="icon-[lucide--maximize-2] size-3.5" />
							</span>
						</div>
						<div>
							<div className="font-display text-[17px] font-semibold text-white">
								CodeKiln 2.0 Release
							</div>
							<div className="mt-0.5 text-[11px] text-white/75">
								{props.title}
							</div>
						</div>
					</div>
				</div>
			</button>

			<div className="flex items-center gap-2 px-3 py-2.5">
				<div className="min-w-0 flex-1">
					<div className="truncate font-mono text-[12px] text-ink">{props.relPath}</div>
					<div className="mt-0.5 font-mono text-[11px] text-dim">{props.meta}</div>
				</div>
				<button
					type="button"
					className="flex h-8 shrink-0 items-center gap-1 rounded-full bg-pill px-3 text-[12px] font-medium text-pill-ink"
				>
					<span className="icon-[lucide--download] size-3.5" />
					存相册
				</button>
				<button
					type="button"
					aria-label="分享图片"
					className="flex size-8 shrink-0 items-center justify-center rounded-full bg-card2 text-ink"
				>
					<span className="icon-[lucide--share-2] size-3.5" />
				</button>
			</div>
		</div>
	);
}

/** 改完/产出文件交付卡：通过 files.read 分块下载（≤ 32 MiB），支持直接保存或转发微信/其他 App */
export function DeliverableFileCard(props: {
	name: string;
	detail: string;
	sizeLabel: string;
	state?: "ready" | "downloading" | "saved";
}) {
	const state = props.state ?? "ready";
	return (
		<div className="rounded-card border border-line bg-card p-3.5">
			<div className="flex items-start gap-3">
				<div className="flex size-10 shrink-0 items-center justify-center rounded-control bg-blue/12 text-blue">
					<span className="icon-[lucide--file-check-2] size-5" />
				</div>
				<div className="min-w-0 flex-1">
					<div className="truncate text-[14px] font-semibold text-ink">{props.name}</div>
					<div className="mt-0.5 text-[12px] text-dim">
						{props.sizeLabel} · {props.detail}
					</div>
				</div>
			</div>

			<div className="mt-3 flex items-center gap-2">
				{state === "saved" ? (
					<button
						type="button"
						className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full bg-green/12 text-[13px] font-medium text-green"
					>
						<span className="icon-[lucide--check] size-4" />
						已保存到手机 · 打开
					</button>
				) : (
					<button
						type="button"
						className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full bg-pill text-[13px] font-medium text-pill-ink"
					>
						<span className="icon-[lucide--download] size-3.5" />
						下载到手机
					</button>
				)}
				<button
					type="button"
					className="flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full border border-line bg-card2 px-3.5 text-[13px] font-medium text-ink"
				>
					<span className="icon-[lucide--share-2] size-3.5" />
					转发
				</button>
			</div>
		</div>
	);
}

/** 思考折叠条 */
export function Thinking(props: { text: string; live?: boolean; defaultOpen?: boolean }) {
	const { text, live, defaultOpen } = props;
	return (
		<details
			open={defaultOpen}
			className="group rounded-control border border-line bg-card px-3 py-2"
		>
			<summary className="flex cursor-pointer list-none items-center gap-2 text-[13px] text-dim">
				<span className="icon-[lucide--brain] size-4 text-yellow" />
				<span>{live ? "思考中…" : `已思考 · ${text.length} 字`}</span>
				<span className="icon-[lucide--chevron-down] ml-auto size-4 text-faint transition group-open:rotate-180" />
			</summary>
			<p className="mt-2 text-[13px] leading-relaxed text-ink2">{text}</p>
		</details>
	);
}

/** 只读工具紧凑合并行 */
export function ReadOnlyTool(props: { name: string; target: string; count?: number }) {
	return (
		<div className="flex items-center gap-2 rounded-full bg-card2 px-3 py-1.5 text-[12px]">
			<span className="icon-[lucide--search] size-3.5 shrink-0 text-dim" />
			<span className="shrink-0 font-medium text-ink2">{props.name}</span>
			<span className="min-w-0 flex-1 truncate font-mono text-dim">{props.target}</span>
			{props.count && props.count > 1 ? (
				<span className="shrink-0 font-mono text-[11px] text-faint">共 {props.count} 项</span>
			) : null}
		</div>
	);
}

/** 文件编辑 Diff 卡 */
export function DiffCard(props: {
	tool: string;
	file: string;
	added: number;
	removed: number;
	defaultOpen?: boolean;
	lines: { kind: "ctx" | "del" | "add"; text: string }[];
}) {
	return (
		<details open={props.defaultOpen} className="group rounded-control border border-line bg-card">
			<summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2">
				<span className="icon-[lucide--file-diff] size-3.5 shrink-0 text-dim" />
				<span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink">
					{props.file}
				</span>
				<span className="shrink-0 font-mono text-[12px] tabular-nums text-green">
					+{props.added}
				</span>
				<span className="shrink-0 font-mono text-[12px] tabular-nums text-red">
					-{props.removed}
				</span>
				<span className="icon-[lucide--chevron-down] size-4 text-faint transition group-open:rotate-180" />
			</summary>
			<div className="overflow-x-auto border-t border-line px-3 py-2">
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

/** 终端执行卡 */
export function TerminalCard(props: {
	command: string;
	output: string;
	failed?: boolean;
	durationMs?: number;
}) {
	return (
		<details className="group rounded-control border border-line bg-card">
			<summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2">
				<span
					className={`icon-[lucide--terminal] size-3.5 shrink-0 ${
						props.failed ? "text-red" : "text-green"
					}`}
				/>
				<span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink">
					{props.command}
				</span>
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

/** 审批卡 */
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
		command: "执行命令",
		"file-edit": "修改文件",
		"file-write": "写入文件",
		mcp: "MCP 工具",
	}[props.kind];
	return (
		<div className="grain rounded-card border border-line bg-card p-3.5">
			<div className="flex items-center gap-2">
				<span className="size-2 shrink-0 rounded-full bg-red" />
				<span className="text-[14px] font-semibold text-ink">
					{kindLabel} · {props.tool}
				</span>
				{protectedCategory ? (
					<span className="ml-auto rounded-full bg-red/12 px-2 py-0.5 text-[11px] font-medium text-red">
						高风险 · {protectedCategory}
					</span>
				) : null}
			</div>
			<p className="mt-2 rounded-control bg-card2 px-2.5 py-2 font-mono text-[12px] leading-relaxed text-ink">
				{props.summary}
			</p>
			{reviewing ? (
				<p className="mt-2.5 text-[13px] text-yellow">桌面正在 AI 代审…</p>
			) : (
				<div className="mt-3 flex items-center gap-2">
					<button
						type="button"
						onClick={props.onAllow}
						className="h-10 flex-1 rounded-full bg-pill text-[14px] font-medium text-pill-ink"
					>
						允许一次
					</button>
					<button
						type="button"
						onClick={props.onDeny}
						className="h-10 flex-1 rounded-full border border-line bg-card2 text-[14px] font-medium text-ink"
					>
						拒绝
					</button>
					{protectedCategory ? null : (
						<button
							type="button"
							onClick={props.onAllowSession}
							className="h-10 shrink-0 px-2 text-[13px] text-ink2"
						>
							本会话放行
						</button>
					)}
				</div>
			)}
		</div>
	);
}

/** 提问卡 */
export function AskCard(props: {
	question: string;
	options?: string[];
	selectedOption?: string;
	selectionOnly?: boolean;
	answer: string;
	onAnswer: (value: string) => void;
	onCancel?: () => void;
}) {
	return (
		<div className="grain rounded-card border border-line bg-card p-3.5">
			<div className="flex items-center gap-2">
				<span className="size-2 shrink-0 rounded-full bg-blue" />
				<span className="text-[14px] font-semibold text-ink">AI 向你提问</span>
				<button
					type="button"
					onClick={props.onCancel}
					className="ml-auto text-[12px] text-dim"
				>
					暂不回答
				</button>
			</div>
			<p className="mt-2 text-[14px] leading-relaxed text-ink">{props.question}</p>
			<div className="mt-2.5 flex flex-col gap-1.5">
				{props.options?.map((option) => {
					const active = props.selectedOption === option || props.answer === option;
					return (
						<button
							key={option}
							type="button"
							onClick={() => props.onAnswer(option)}
							className={`flex min-h-[40px] w-full items-center gap-2 rounded-control border px-3 py-2 text-left text-[13px] ${
								active
									? "border-pill bg-pill text-pill-ink font-medium"
									: "border-line bg-card2 text-ink"
							}`}
						>
							<span className="min-w-0 flex-1">{option}</span>
							{active ? <span className="icon-[lucide--check] size-4 shrink-0" /> : null}
						</button>
					);
				})}
			</div>
			{props.selectionOnly ? null : (
				<div className="mt-2 flex items-center gap-2">
					<input
						value={props.answer}
						onChange={(e) => props.onAnswer(e.target.value)}
						placeholder="或者补充你的要求…"
						className="h-10 min-w-0 flex-1 rounded-control border border-line bg-page px-3 text-[13px] text-ink outline-none placeholder:text-faint"
					/>
					<button
						type="button"
						disabled={props.answer.trim() === ""}
						className="h-10 shrink-0 rounded-full bg-pill px-4 text-[13px] font-medium text-pill-ink disabled:bg-card2 disabled:text-faint"
					>
						发送回答
					</button>
				</div>
			)}
		</div>
	);
}
