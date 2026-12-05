/**
 * 设计稿里出现的每一条数据都对应真实线协议字段（src/main/services/remoteHost/catalog.ts、
 * rpc.ts、src/shared/types/agent.ts）。字段名注释在类型旁；改数据时不要发明新字段。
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
	projectName: string;
	title: string;
	/** NodeStatus: idle | running | failed */
	status: "idle" | "running" | "failed";
	/** pendingApprovalCount / pendingAskCount */
	pendingApprovalCount: number;
	pendingAskCount: number;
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
	name: string;
	/** kind: local | ssh */
	kind: "local" | "ssh";
	archived?: boolean;
	groupId?: string;
	sshConnectionName?: string;
}

export interface ProjectGroup {
	id: string;
	name: string;
	order: number;
}

export interface Provider {
	id: string;
	name: string;
	models: { id: string; label: string }[];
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
	{ id: "mbp", name: "MacBook Pro", status: "online", transport: "direct", standby: true, rtt: 24, error: null, addresses: 2 },
	{ id: "studio", name: "工作室台式机", status: "online", transport: "relay", standby: false, rtt: 96, error: null, addresses: 0 },
	{ id: "mini", name: "Mac mini", status: "offline", transport: "relay", standby: false, rtt: null, error: "中继连接超时（10s）", addresses: 1 },
];

export const projectGroups: ProjectGroup[] = [
	{ id: "g1", name: "EnsoCode", order: 0 },
	{ id: "g2", name: "个人项目", order: 1 },
];

export const projects: Project[] = [
	{ id: "p1", name: "EnsoCode/kit", kind: "local", groupId: "g1" },
	{ id: "p2", name: "EnsoCode/android", kind: "local", groupId: "g1" },
	{ id: "p3", name: "EnsoCode/docs", kind: "local", groupId: "g1" },
	{ id: "p4", name: "EnsoCode/ci", kind: "local", groupId: "g1" },
	{ id: "p5", name: "blog-engine", kind: "local", groupId: "g2" },
	{ id: "p6", name: "build-box", kind: "ssh", groupId: "g1", sshConnectionName: "root@10.0.0.8" },
	{ id: "p7", name: "old-prototype", kind: "local", archived: true, groupId: "g2" },
];

export const providers: Provider[] = [
	{
		id: "anthropic",
		name: "Anthropic",
		models: [
			{ id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" },
			{ id: "claude-opus-4-1", label: "Claude Opus 4.1" },
			{ id: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
		],
	},
	{
		id: "openai",
		name: "OpenAI",
		models: [
			{ id: "gpt-5.1-codex", label: "GPT-5.1 Codex" },
			{ id: "gpt-5.1", label: "GPT-5.1" },
		],
	},
	{
		id: "deepseek",
		name: "DeepSeek",
		models: [
			{ id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" },
			{ id: "deepseek-r2", label: "DeepSeek R2" },
		],
	},
];

export const sessions: Session[] = [
	{
		id: "s1",
		hostId: "mbp",
		projectName: "EnsoCode/kit",
		title: "把 Noise 握手换成 IKpsk1",
		status: "running",
		pendingApprovalCount: 1,
		pendingAskCount: 1,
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
		projectName: "EnsoCode/android",
		title: "修 Android 通知渠道注册崩溃",
		status: "running",
		pendingApprovalCount: 2,
		pendingAskCount: 0,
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
		projectName: "EnsoCode/docs",
		title: "llmdoc 文档同步",
		status: "running",
		pendingApprovalCount: 0,
		pendingAskCount: 0,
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
		projectName: "EnsoCode/ci",
		title: "发布流水线改造",
		status: "idle",
		pendingApprovalCount: 0,
		pendingAskCount: 0,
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
		projectName: "EnsoCode",
		title: "整理 release notes",
		status: "failed",
		pendingApprovalCount: 0,
		pendingAskCount: 0,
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
		projectName: "blog-engine",
		title: "把 RSS 生成改成增量",
		status: "idle",
		pendingApprovalCount: 0,
		pendingAskCount: 0,
		providerId: "openai",
		modelId: "gpt-5.1",
		reasoningEnabled: true,
		thinkingLevel: "low",
		updatedAt: "2 天前",
		queued: [{ id: "q3", text: "跑一遍基准测试对比", hasImages: false }],
	},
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
export const modelLabel = (session: Session) => {
	const provider = providers.find((p) => p.id === session.providerId);
	return provider?.models.find((m) => m.id === session.modelId)?.label ?? session.modelId ?? "未设置模型";
};
export const pendingTotal = (session: Session) => session.pendingApprovalCount + session.pendingAskCount;
export const tokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
export const contextPercent = (session: Session) =>
	session.context?.window ? Math.round((session.context.used / session.context.window) * 100) : null;
