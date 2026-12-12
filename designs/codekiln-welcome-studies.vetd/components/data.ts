// Welcome and completion bookend the five individually skippable subjects.
export const subjects = [
	{
		id: 'provider', title: '模型中心', icon: 'icon-[lucide--box]',
		detail: '登录订阅账号、添加 API 密钥，或从本机导入模型服务。',
		options: ['添加模型或服务商', '从本地应用导入'],
	},
	{
		id: 'skill', title: '技能', icon: 'icon-[lucide--sparkles]',
		detail: '从 Claude Code、Codex 或 Cursor 导入常用技能。',
		options: ['从本地应用导入技能'],
	},
	{
		id: 'mcp', title: 'MCP 服务器', icon: 'icon-[lucide--plug]',
		detail: '沿用本地 AI 应用已连接的工具和服务。',
		options: ['导入 MCP 服务器'],
	},
	{
		id: 'instruction', title: '指令文件', icon: 'icon-[lucide--file-text]',
		detail: '导入全局指令，让模型遵循你的编码习惯。',
		options: ['导入指令文件'],
	},
	{
		id: 'agentType', title: '子代理类型', icon: 'icon-[lucide--bot]',
		detail: '为不同的子代理指定模型、技能和 MCP 服务器。',
		options: ['配置子代理类型'],
	},
];

export type Subject = (typeof subjects)[number];

// A small, self-contained example project, not a scan of the user's files.
export const examples = [
	{
		tab: '读项目', prompt: '项目名称是在哪儿显示的？',
		actions: ['搜索 ProjectTitle', '读取 src/ProjectTitle.tsx'],
		file: 'src/ProjectTitle.tsx',
		lines: ['type Props = { name: string };', 'export function ProjectTitle({ name }: Props) {', '  return <h1>{name}</h1>;', '}'],
		reply: '项目标题由 ProjectTitle 渲染。它直接显示传入的名称，没有设置默认值。',
	},
	{
		tab: '改代码', prompt: '项目名为空时，显示「未命名项目」。',
		actions: ['读取 src/ProjectTitle.tsx', '修改 src/ProjectTitle.tsx'],
		file: 'src/ProjectTitle.tsx',
		lines: ['export function ProjectTitle({ name }: Props) {', '-  return <h1>{name}</h1>;', '+  return <h1>{name.trim() || "未命名项目"}</h1>;', '}'],
		reply: '已更新标题。名称为空或只包含空格时，都会显示「未命名项目」。',
	},
	{
		tab: '跑测试', prompt: '补上空名称和纯空格的测试，再跑一次。',
		actions: ['修改 src/ProjectTitle.test.tsx', '运行 pnpm test ProjectTitle'],
		file: '终端',
		lines: ['$ pnpm test ProjectTitle', '✓ 空名称显示默认标题', '✓ 纯空格显示默认标题', '✓ 保留已有项目名称'],
		reply: '两个新增用例和原有用例全部通过。已有项目的名称仍然正常显示。',
	},
];
