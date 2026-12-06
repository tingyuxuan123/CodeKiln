/**
 * 设计稿数据模型：字段对应真实线协议（src/main/services/remoteHost/catalog.ts、
 * rpc.ts、src/shared/types/agent.ts），并补充会话摘要与工作区投影数据。
 */

export type Transport = "direct" | "relay";

export interface Host {
	id: string;
	name: string;
	/** ConnectionState.status: online | connecting | offline */
	status: "online" | "connecting" | "offline";
	/** ConnectionState.transport */
	transport: Transport;
	/** ConnectionState.standby：LAN 热备就绪 */
	standby: boolean;
	/** ConnectionState.rtt（毫秒） */
	rtt: number | null;
	/** ConnectionState.error */
	error: string | null;
	/** 已保存的局域网地址数（credentials.addresses） */
	addresses: number;
	/** 桌面系统信息（辅助识别） */
	platform: string;
}

export interface Goal {
	text: string;
	/** 'active' | 'paused' | 'completed' | 'blocked' | 'waiting' */
	status: "active" | "paused" | "completed" | "blocked" | "waiting";
	autoTurns: number;
	note?: string;
}

export interface Queued {
	id: string;
	text: string;
	hasImages?: boolean;
}

export interface Session {
	id: string;
	hostId: string;
	projectId: string;
	projectName: string;
	title: string;
	/** NodeStatus: idle | running | failed */
	status: "idle" | "running" | "failed";
	/** pendingApprovalCount / pendingAskCount */
	pendingApprovalCount: number;
	pendingAskCount: number;
	/** 待处理预览摘要（审批命令或提问首句），让分诊台一眼可决策 */
	pendingPreview?: string;
	pendingPreviewKind?: "approval" | "ask";
	/** 当前实时进度或最后一条消息摘要 */
	activitySummary?: string;
	providerId?: string;
	modelId?: string;
	reasoningEnabled?: boolean;
	thinkingLevel?: string;
	updatedAt: string;
	pinned?: boolean;
	unread?: boolean;
	muted?: boolean;
	queued?: Queued[];
	goal?: Goal;
	/** context: { used, window? } */
	context?: { used: number; window?: number };
	/** usageTotals */
	usageTotals?: {
		inputTokens: number;
		outputTokens: number;
		cacheHitPercent?: number;
		ttftAvgMs?: number;
		tokensPerSecond?: number;
	};
}

export interface Project {
	id: string;
	hostId: string;
	name: string;
	path: string;
	/** kind: local | ssh */
	kind: "local" | "ssh";
	archived?: boolean;
	groupId?: string;
	sshConnectionName?: string;
	recent?: boolean;
}

export interface ProjectGroup {
	id: string;
	name: string;
	order: number;
}

export interface Provider {
	id: string;
	name: string;
	models: { id: string; label: string; shortLabel: string }[];
}

export interface WorkspaceChange {
	path: string;
	status: "modified" | "added" | "deleted";
	added: number;
	removed: number;
	sizeLabel: string;
	kind: "code" | "doc" | "image";
	downloaded?: boolean;
}

export interface AttachedFile {
	id: string;
	name: string;
	sizeLabel: string;
	kind: "doc" | "image" | "code";
}

export interface BackgroundTask {
	id: string;
	kind: "subagent" | "command";
	title: string;
	status: "running" | "done";
	detail: string;
}

/** 展平在 Catalog 顶层，不是嵌套对象 */
export interface Appearance {
	theme: "light" | "dark" | "system" | "sync-terminal";
	compactReadOnlyTools?: boolean;
	expandLiveEdits?: boolean;
	expandLiveReasoning?: boolean;
	autoCollapseTurns?: boolean;
	collapseCompletedActivity?: boolean;
	pinUnfinishedTodos?: boolean;
}

export const hosts: Host[] = [
	{
		id: "mbp",
		name: "MacBook Pro",
		status: "online",
		transport: "direct",
		standby: true,
		rtt: 24,
		error: null,
		addresses: 2,
		platform: "macOS · 局域网",
	},
	{
		id: "studio",
		name: "工作室台式机",
		status: "online",
		transport: "relay",
		standby: false,
		rtt: 96,
		error: null,
		addresses: 0,
		platform: "Windows · 远程中继",
	},
	{
		id: "mini",
		name: "Mac mini",
		status: "offline",
		transport: "relay",
		standby: false,
		rtt: null,
		error: "中继连接超时（10s），电脑可能已休眠",
		addresses: 1,
		platform: "macOS · 离线",
	},
];

export const projectGroups: ProjectGroup[] = [
	{ id: "g1", name: "EnsoCode", order: 0 },
	{ id: "g2", name: "个人项目", order: 1 },
];

export const projects: Project[] = [
	{ id: "p1", hostId: "mbp", name: "EnsoCode/kit", path: "~/dev/EnsoCode/kit", kind: "local", groupId: "g1", recent: true },
	{ id: "p2", hostId: "studio", name: "EnsoCode/android", path: "D:/work/EnsoCode/android", kind: "local", groupId: "g1", recent: true },
	{ id: "p3", hostId: "mbp", name: "EnsoCode/docs", path: "~/dev/EnsoCode/docs", kind: "local", groupId: "g1" },
	{ id: "p4", hostId: "studio", name: "EnsoCode/ci", path: "D:/work/EnsoCode/ci", kind: "local", groupId: "g1" },
	{ id: "p5", hostId: "studio", name: "blog-engine", path: "D:/personal/blog-engine", kind: "local", groupId: "g2" },
	{ id: "p6", hostId: "mbp", name: "build-box", path: "/srv/build-box", kind: "ssh", groupId: "g1", sshConnectionName: "root@10.0.0.8" },
	{ id: "p7", hostId: "mbp", name: "old-prototype", path: "~/archive/old-prototype", kind: "local", archived: true, groupId: "g2" },
];

export const providers: Provider[] = [
	{
		id: "anthropic",
		name: "Anthropic",
		models: [
			{ id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", shortLabel: "Sonnet 4.5" },
			{ id: "claude-opus-4-1", label: "Claude Opus 4.1", shortLabel: "Opus 4.1" },
			{ id: "claude-haiku-4-5", label: "Claude Haiku 4.5", shortLabel: "Haiku 4.5" },
		],
	},
	{
		id: "openai",
		name: "OpenAI",
		models: [
			{ id: "gpt-5.1-codex", label: "GPT-5.1 Codex", shortLabel: "GPT-5.1 Codex" },
			{ id: "gpt-5.1", label: "GPT-5.1", shortLabel: "GPT-5.1" },
		],
	},
	{
		id: "deepseek",
		name: "DeepSeek",
		models: [
			{ id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", shortLabel: "DeepSeek V4.1" },
			{ id: "deepseek-r2", label: "DeepSeek R2", shortLabel: "DeepSeek R2" },
		],
	},
];

export const sessions: Session[] = [
	{
		id: "s1",
		hostId: "mbp",
		projectId: "p1",
		projectName: "EnsoCode/kit",
		title: "把 Noise 握手换成 IKpsk1",
		status: "running",
		pendingApprovalCount: 1,
		pendingAskCount: 1,
		pendingPreview: "rm kit/src/test/legacy/HandshakeV1Test.kt",
		pendingPreviewKind: "approval",
		activitySummary: "等待批准删除旧版握手测试文件",
		providerId: "anthropic",
		modelId: "claude-sonnet-4-5",
		reasoningEnabled: true,
		thinkingLevel: "high",
		updatedAt: "刚刚",
		pinned: true,
		unread: true,
		queued: [
			{ id: "q1", text: "顺便把黄金向量测试也更新一下", hasImages: false },
			{ id: "q2", text: "看一下这张报错截图", hasImages: true },
		],
		goal: { text: "握手改造完成且 Node ↔ Kotlin 联调通过", status: "active", autoTurns: 12 },
		context: { used: 84_200, window: 200_000 },
		usageTotals: { inputTokens: 412_800, outputTokens: 38_410, cacheHitPercent: 87, ttftAvgMs: 620, tokensPerSecond: 74 },
	},
	{
		id: "s2",
		hostId: "studio",
		projectId: "p2",
		projectName: "EnsoCode/android",
		title: "修 Android 通知渠道注册崩溃",
		status: "running",
		pendingApprovalCount: 0,
		pendingAskCount: 1,
		pendingPreview: "Android 13 以下是否保留静默通知渠道？",
		pendingPreviewKind: "ask",
		activitySummary: "已定位崩溃点，等待确认兼容策略",
		providerId: "openai",
		modelId: "gpt-5.1-codex",
		reasoningEnabled: false,
		updatedAt: "3 分钟前",
		unread: true,
		context: { used: 31_400, window: 400_000 },
	},
	{
		id: "s3",
		hostId: "mbp",
		projectId: "p3",
		projectName: "EnsoCode/docs",
		title: "llmdoc 文档同步",
		status: "running",
		pendingApprovalCount: 0,
		pendingAskCount: 0,
		activitySummary: "正在更新 docs/protocol/handshake.md（第 7/11 篇）",
		providerId: "deepseek",
		modelId: "deepseek-v4.1-flash",
		reasoningEnabled: false,
		updatedAt: "12 分钟前",
		goal: { text: "把 11 篇受影响文档对齐到当前源码", status: "active", autoTurns: 6, note: "还剩 4 篇" },
		context: { used: 52_900, window: 128_000 },
	},
	{
		id: "s4",
		hostId: "studio",
		projectId: "p4",
		projectName: "EnsoCode/ci",
		title: "发布流水线改造",
		status: "idle",
		pendingApprovalCount: 0,
		pendingAskCount: 0,
		activitySummary: "已完成 macOS arm64 签名脚本，等待合并验证",
		providerId: "anthropic",
		modelId: "claude-opus-4-1",
		reasoningEnabled: true,
		thinkingLevel: "medium",
		updatedAt: "1 小时前",
		context: { used: 118_000, window: 200_000 },
	},
	{
		id: "s5",
		hostId: "mbp",
		projectId: "p1",
		projectName: "EnsoCode/kit",
		title: "整理 release notes",
		status: "failed",
		pendingApprovalCount: 0,
		pendingAskCount: 0,
		activitySummary: "请求超时（Anthropic 529），点进可一键重试",
		providerId: "anthropic",
		modelId: "claude-haiku-4-5",
		reasoningEnabled: false,
		updatedAt: "昨天",
		muted: true,
		context: { used: 6_100, window: 200_000 },
	},
	{
		id: "s6",
		hostId: "studio",
		projectId: "p5",
		projectName: "blog-engine",
		title: "把 RSS 生成改成增量",
		status: "idle",
		pendingApprovalCount: 0,
		pendingAskCount: 0,
		activitySummary: "已提交增量缓存实现，1 条指令排队待发",
		providerId: "openai",
		modelId: "gpt-5.1",
		reasoningEnabled: true,
		thinkingLevel: "low",
		updatedAt: "2 天前",
		queued: [{ id: "q3", text: "跑一遍基准测试对比", hasImages: false }],
	},
];

export const workspaceChanges: WorkspaceChange[] = [
	{
		path: "docs/季度复盘报告_已修订.docx",
		status: "modified",
		added: 18,
		removed: 6,
		sizeLabel: "1.4 MiB",
		kind: "doc",
		downloaded: true,
	},
	{
		path: ".xiaoman/images/launch-banner.png",
		status: "added",
		added: 0,
		removed: 0,
		sizeLabel: "2.1 MiB",
		kind: "image",
	},
	{
		path: "kit/src/main/kotlin/io/codekiln/kit/Channel.kt",
		status: "modified",
		added: 38,
		removed: 14,
		sizeLabel: "14.2 KiB",
		kind: "code",
	},
	{
		path: "kit/src/main/kotlin/io/codekiln/kit/NoiseIKpsk1.kt",
		status: "added",
		added: 142,
		removed: 0,
		sizeLabel: "6.8 KiB",
		kind: "code",
	},
];

export const backgroundTasks: BackgroundTask[] = [
	{
		id: "t1",
		kind: "subagent",
		title: "核对 Node 侧握手黄金向量",
		status: "running",
		detail: "已比对 4 / 6 组测试用例",
	},
	{
		id: "t2",
		kind: "command",
		title: "./gradlew :kit:test",
		status: "done",
		detail: "18 tests passed · 42.0s",
	},
];

export const quickPrompts = [
	{ label: "/review 审查未提交改动", text: "/review 请帮我审查当前分支未提交的改动，重点看边界条件" },
	{ label: "/test 跑测试并修失败", text: "/test 运行测试套件并定位修复失败用例" },
	{ label: "梳理当前模块结构", text: "简要梳理这个项目的核心目录和入口调用链" },
];

export const appearance: Appearance = {
	theme: "dark",
	compactReadOnlyTools: true,
	expandLiveEdits: false,
	expandLiveReasoning: true,
	autoCollapseTurns: true,
	collapseCompletedActivity: true,
	pinUnfinishedTodos: true,
};

export const slashCommands = [
	{ name: "compact", description: "压缩上下文，可附侧重点" },
	{ name: "review", description: "审查当前改动" },
	{ name: "test", description: "跑测试并修复失败" },
	{ name: "clear", description: "清空当前会话" },
];

export const hostById = (id: string) => hosts.find((h) => h.id === id) ?? hosts[0];
export const projectById = (id: string) => projects.find((p) => p.id === id) ?? projects[0];
export const modelLabel = (session: Session) => {
	const provider = providers.find((p) => p.id === session.providerId);
	return provider?.models.find((m) => m.id === session.modelId)?.label ?? session.modelId ?? "未设置模型";
};
export const shortModelLabel = (providerId?: string, modelId?: string) => {
	const provider = providers.find((p) => p.id === providerId);
	return provider?.models.find((m) => m.id === modelId)?.shortLabel ?? modelId ?? "未设置";
};
export const pendingTotal = (session: Session) => session.pendingApprovalCount + session.pendingAskCount;
export const tokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
export const contextPercent = (session: Session) =>
	session.context?.window ? Math.round((session.context.used / session.context.window) * 100) : null;

/** 保持浅色/深色预览路由切换一致 */
export function withThemeRoute(to: string, pathname: string) {
	const dark = pathname.endsWith("-dark");
	if (!dark) return to;
	if (to === "/") return "/index-dark";
	if (to.endsWith("-dark")) return to;
	return `${to}-dark`;
}
