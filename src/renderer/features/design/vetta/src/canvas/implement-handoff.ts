import { useContext } from "react";
import { DesignProjectOwner } from "../../../host/owned-context";
import { useActivityTab } from "../../sdk/activity-tab";
import { getPluginCtx, notify } from "../plugin-context";

export interface ImplementFrameRef {
	id: string;
	title: string;
	file: string;
}

export interface BuildImplementPromptInput {
	/** Workspace-relative `.vetd` directory path, e.g. `designs/app.vetd`. */
	dirPath: string;
	/** Ordered frames in the design document (canvas order). */
	frames: readonly ImplementFrameRef[];
	/** Currently selected frame IDs; empty means all frames. */
	selectedIds: readonly string[];
	locale: string;
}

/**
 * Build the user-initiated prompt that turns a Vetta `.vetd` canvas draft into real
 * production UI code in the current repository.
 */
export function buildImplementToCodebasePrompt({
	dirPath,
	frames,
	selectedIds,
	locale,
}: BuildImplementPromptInput): string | null {
	if (frames.length === 0) return null;
	const selectedSet = new Set(selectedIds);
	const targets =
		selectedSet.size > 0
			? frames.filter((frame) => selectedSet.has(frame.id))
			: [...frames];
	const effective = targets.length > 0 ? targets : [...frames];
	const frameBullets = effective
		.map((frame) => `- ${dirPath}/${frame.file}（${frame.title || frame.id}）`)
		.join("\n");
	const frameBulletsEn = effective
		.map((frame) => `- ${dirPath}/${frame.file} (${frame.title || frame.id})`)
		.join("\n");

	if (locale.toLowerCase().startsWith("zh")) {
		return [
			`请把这份 Vetta 设计稿落地实现到当前项目的真实前端代码中（不是继续修改 .vetd 画布）。`,
			"",
			`设计稿目录：${dirPath}`,
			`参考文件：`,
			`- ${dirPath}/theme.css`,
			`- ${dirPath}/DESIGN.md（若存在）`,
			`目标画框（共 ${effective.length} 个）：`,
			frameBullets,
			"",
			"实现要求：",
			"1. 先读取上述 theme.css、DESIGN.md（若有）、目标画框 TSX 以及它们引用的共享组件或 frames/_layout.tsx，完整还原视觉层次、配色 token、间距节奏、排版与交互状态。",
			"2. 结合 `vetta-ui-craft` 规范，按当前项目现有的框架、组件库、样式/token 体系、图标库和路由结构落地到业务源码；不要把 `.vetd` 专属语法（如 `export const frame`、硬编码画布宽高、Iconify 占位或假数据）带进业务代码。",
			"3. 保留并接好原有业务逻辑与数据流；改动后检查编译与页面渲染效果（对齐、换行、对比度）。",
		].join("\n");
	}

	return [
		"Please implement this Vetta canvas design into the real production frontend code of the current repository (do not keep editing the .vetd canvas).",
		"",
		`Design bundle: ${dirPath}`,
		"Reference files:",
		`- ${dirPath}/theme.css`,
		`- ${dirPath}/DESIGN.md (if present)`,
		`Target frames (${effective.length}):`,
		frameBulletsEn,
		"",
		"Requirements:",
		"1. Read theme.css, DESIGN.md (if present), the target frame TSX files, and any shared components or frames/_layout.tsx they import to faithfully reproduce the visual hierarchy, palette tokens, spacing rhythm, typography, and interactive states.",
		"2. Follow `vetta-ui-craft` and translate the design natively into this repository's framework, component library, styling tokens, icon set, and routing — never leak `.vetd`-only boilerplate (such as `export const frame`, fixed canvas dimensions, or placeholder arrays) into production code.",
		"3. Preserve real business logic and state bindings; verify the build and visual rendering (alignment, wrapping, contrast) before finishing.",
	].join("\n");
}

export interface ImplementHandoffMessages {
	sent(count: number): string;
	queued(): string;
	failed(): string;
}

/**
 * Send the implement-to-codebase prompt to the canvas's owning conversation,
 * matching `useNotesHandoff`'s session target rules (works in both sidepanel and popout window).
 */
export function useImplementHandoff(cwd: string | null) {
	const { sessionId } = useActivityTab();
	const projectId = useContext(DesignProjectOwner);

	return (
		input: Omit<BuildImplementPromptInput, "locale">,
		messages: ImplementHandoffMessages,
	): void => {
		const ctx = getPluginCtx();
		const prompt = buildImplementToCodebasePrompt({ ...input, locale: ctx.i18n.locale });
		if (!prompt) return;
		const count =
			input.selectedIds.length > 0
				? input.frames.filter((frame) => input.selectedIds.includes(frame.id)).length || input.frames.length
				: input.frames.length;
		const fail = (error: unknown): void => notify({ message: messages.failed(), error });
		const ref = sessionId ? { sessionId } : projectId ? { projectId } : undefined;
		const target = ref && cwd !== null ? { ...ref, cwd, skipIfStreaming: true } : undefined;
		void (target ? ctx.conversation.sendPrompt(prompt, target) : ctx.conversation.sendPrompt(prompt))
			.then((result) => {
				if (result?.status === "failed" && result.error) {
					fail(result.error.message);
					return;
				}
				if (result?.status === "queued") {
					notify({ variant: "info", message: messages.queued(), durationMs: 3500 });
					return;
				}
				notify({ variant: "success", message: messages.sent(count), durationMs: 4000 });
			})
			.catch(fail);
	};
}
