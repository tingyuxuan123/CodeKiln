export const SEARCH_ANYTHING_BROWSER_LIMIT = 20;
export const SEARCH_ANYTHING_SETTINGS_LIMIT = 20;
export const SEARCH_ANYTHING_RECENT_BROWSER = 5;

export interface BrowserSearchTab {
  tabId: string;
  conversationId: string;
  title: string;
  url: string;
  at: number;
  live: boolean;
}

export interface SettingsSearchEntry {
  id: string;
  category: string;
  title: string;
  description?: string;
}

export interface SettingsCatalogSnapshot {
  providers?: Array<{ id: string; name: string }>;
  skills?: Array<{ id: string; name: string }>;
  mcpServers?: Array<{ id: string; name: string }>;
  instructions?: Array<{ id: string; name: string }>;
  sshConnections?: Array<{ id: string; name: string }>;
}

const TOKEN_RE = /[\p{Letter}\p{Number}]+/gu;
const CJK_RE = /[\u3400-\u9fff]/u;

function tokenize(text: string): string[] {
  return text.toLowerCase().match(TOKEN_RE) ?? [];
}

function isCjkToken(token: string): boolean {
  return CJK_RE.test(token);
}

function fieldMatches(text: string, tokens: string[]): boolean {
  if (tokens.length === 0) return false;
  const lower = text.toLowerCase();
  const textTokens = tokenize(text);
  return tokens.every((token) =>
    isCjkToken(token) ? lower.includes(token) : textTokens.some((part) => part.startsWith(token))
  );
}

export function mergeBrowserSearchTabs(
  live: BrowserSearchTab[],
  persisted: Array<{
    tabId: string;
    conversationId: string;
    title: string;
    url: string;
    at?: number;
  }>
): BrowserSearchTab[] {
  const byId = new Map<string, BrowserSearchTab>();
  for (const tab of live) byId.set(tab.tabId, tab);
  for (const tab of persisted) {
    if (!tab.url) continue;
    if (byId.has(tab.tabId)) continue;
    byId.set(tab.tabId, {
      tabId: tab.tabId,
      conversationId: tab.conversationId,
      title: tab.title,
      url: tab.url,
      at: tab.at ?? 0,
      live: false,
    });
  }
  return [...byId.values()];
}

export function recentBrowserTabs(
  tabs: BrowserSearchTab[],
  limit = SEARCH_ANYTHING_RECENT_BROWSER
): BrowserSearchTab[] {
  return [...tabs].sort((a, b) => b.at - a.at).slice(0, limit);
}

export function searchBrowserTabs(
  tabs: BrowserSearchTab[],
  query: string,
  limit = SEARCH_ANYTHING_BROWSER_LIMIT
): BrowserSearchTab[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];
  const hits: Array<BrowserSearchTab & { rank: number }> = [];
  for (const tab of tabs) {
    const titleHit = fieldMatches(tab.title, tokens);
    const urlHit = fieldMatches(tab.url, tokens);
    if (!titleHit && !urlHit) continue;
    hits.push({ ...tab, rank: titleHit ? 0 : 1 });
  }
  hits.sort((a, b) => a.rank - b.rank || b.at - a.at);
  return hits.slice(0, limit).map(({ rank: _rank, ...tab }) => tab);
}

export function searchSettingsEntries(
  entries: SettingsSearchEntry[],
  query: string,
  options: { translate?: (text: string) => string; limit?: number } = {}
): SettingsSearchEntry[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];
  // 界面显示的是译文，原文与译文都参与匹配
  const matches = (text = '') =>
    fieldMatches(text, tokens) ||
    (!!options.translate && fieldMatches(options.translate(text), tokens));
  const hits: Array<SettingsSearchEntry & { rank: number }> = [];
  for (const entry of entries) {
    const titleHit = matches(entry.title);
    const otherHit = fieldMatches(entry.id, tokens) || matches(entry.description);
    if (!titleHit && !otherHit) continue;
    hits.push({ ...entry, rank: titleHit ? 0 : 1 });
  }
  hits.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
  return hits
    .slice(0, options.limit ?? SEARCH_ANYTHING_SETTINGS_LIMIT)
    .map(({ rank: _rank, ...entry }) => entry);
}

const STATIC_CATALOG: SettingsSearchEntry[] = [
  { id: 'general.language', category: 'general', title: 'Language' },
  {
    id: 'general.notifyMainAgentOnly',
    category: 'general',
    title: 'Notify only for the main agent',
    description:
      'Skip coworker completion and failure notifications on this computer and the paired phone. Questions and approvals still notify.',
  },
  {
    id: 'general.fileOpening',
    category: 'general',
    title: 'File opening',
    description: 'Configure how local workspace file links open by extension.',
  },
  {
    id: 'general.windowsLocalShell',
    category: 'general',
    title: 'Windows local command shell',
    description:
      'Only the Windows local agent command tool. SSH and other platforms stay on bash. Takes effect on the next session.',
  },
  {
    id: 'general.terminalShell',
    category: 'general',
    title: 'Terminal shell',
    description: 'Applies to new side panel terminals. SSH projects keep the remote login shell.',
  },
  {
    id: 'general.worktreeRoot',
    category: 'general',
    title: 'Worktree root directory',
    description:
      'Where isolated session worktrees are created. Leave empty to use the app data directory. Existing worktrees stay where they are.',
  },
  {
    id: 'general.proxy',
    category: 'general',
    title: 'Network proxy',
    description: 'Used by model requests, the built-in browser, and agent tools',
  },
  {
    id: 'general.configSync',
    category: 'general',
    title: 'Configuration transfer',
    description:
      'Move models, presets, agent types, skills, MCP servers and instruction files between devices.',
  },
  { id: 'general.updates', category: 'general', title: 'Updates' },
  {
    id: 'chat.root',
    category: 'chat',
    title: 'Conversations',
    description: 'Timeline display, context compaction, execution resilience and auto-archiving',
  },
  {
    id: 'general.openChangesOnFileEdit',
    category: 'chat',
    title: 'Open Changes when files are edited',
  },
  {
    id: 'general.compactReadOnlyTools',
    category: 'chat',
    title: 'Compact read-only tool calls',
  },
  {
    id: 'general.expandLiveEdits',
    category: 'chat',
    title: 'Expand file edits while running',
  },
  {
    id: 'general.expandLiveReasoning',
    category: 'chat',
    title: 'Expand reasoning while streaming',
  },
  {
    id: 'general.autoCollapseTurns',
    category: 'chat',
    title: 'Auto-collapse previous turns',
  },
  {
    id: 'general.collapseCompletedActivity',
    category: 'chat',
    title: 'Collapse activity after reply',
  },
  {
    id: 'general.pinUnfinishedTodos',
    category: 'chat',
    title: 'Pin unfinished todos',
  },
  {
    id: 'general.smartCompactEnabled',
    category: 'chat',
    title: 'Context compaction strategy',
    description:
      'Standard uses default compact. Smart compaction uses CodeKiln verified summary at compact time. Codex native compaction additionally stores an official Codex checkpoint on Codex models and uses smart compaction otherwise. Continuous memory records observations in the background so compact keeps more context; all fall back to default compact on failure. Switching strategy takes effect on the next session. The summary model and compaction mode apply to open conversations on the next compaction.',
  },
  {
    id: 'general.compactReserveTokens',
    category: 'chat',
    title: 'Compaction reserve tokens',
    description:
      'Context window compaction threshold; larger values compact earlier; new sessions only.',
  },
  {
    id: 'tools.exploreFold',
    category: 'chat',
    title: 'Explore fold',
    description:
      'Let the agent mark exploratory reads and keep only a short report in later model context. Timeline stays intact.',
  },
  {
    id: 'tools.rtkEnabled',
    category: 'chat',
    title: 'RTK command compression',
    description:
      'Compress supported command output before it enters the model context. Takes effect on new conversations.',
  },
  {
    id: 'general.generationStallTimeout',
    category: 'chat',
    title: 'Stop if no output',
  },
  {
    id: 'general.autoRetryLimit',
    category: 'chat',
    title: 'Auto-retry on transient errors',
    description: 'Retry count after 429, 5xx or network errors; off, fixed count or unlimited',
  },
  {
    id: 'general.autoArchiveIdleDays',
    category: 'chat',
    title: 'Archive idle conversations',
    description:
      'Move conversations that have been idle this long into Archived. Does not delete them.',
  },
  { id: 'shortcuts.root', category: 'shortcuts', title: 'Shortcuts' },
  {
    id: 'appearance.theme',
    category: 'appearance',
    title: 'Appearance mode',
    description: 'Choose a light or dark theme, or follow the system',
  },
  { id: 'appearance.workspaceLayout', category: 'appearance', title: 'Workspace layout' },
  { id: 'appearance.accent', category: 'appearance', title: 'Accent color' },
  {
    id: 'appearance.chatTypography',
    category: 'appearance',
    title: 'Chat typography',
    description: 'Chat body, headings, tables, code blocks and inline code font size and weight',
  },
  {
    id: 'appearance.terminal',
    category: 'appearance',
    title: 'Terminal',
    description: 'Terminal appearance',
  },
  {
    id: 'appearance.background',
    category: 'appearance',
    title: 'Background image',
    description: 'Show a custom image behind the interface',
  },
  { id: 'providers.root', category: 'providers', title: 'Model Providers' },
  { id: 'providers.defaultModel', category: 'providers', title: 'Default model' },
  { id: 'providers.virtualModels', category: 'providers', title: 'Virtual models' },
  { id: 'providers.titleSummary', category: 'providers', title: 'Conversation title summary' },
  { id: 'providers.approvalReviewer', category: 'providers', title: 'Assistant approval model' },
  { id: 'providers.subagentModels', category: 'providers', title: 'Subagent models' },
  { id: 'agents.root', category: 'agents', title: 'Agent types' },
  {
    id: 'agents.maxActiveCoworkers',
    category: 'agents',
    title: 'Max active coworkers',
    description:
      'How many coworkers one conversation can keep at once. Existing ones stay if you lower the limit; hire more only after dismissing. Subagents are not counted.',
  },
  {
    id: 'tools.imageGeneration',
    category: 'images',
    title: 'Image generation',
    description: 'OpenAI-compatible image service, API address and API key',
  },
  {
    id: 'tools.imageModels',
    category: 'images',
    title: 'Image models',
    description: 'Text to image and image to image models',
  },
  {
    id: 'tools.imageOutput',
    category: 'images',
    title: 'Output parameters',
    description: 'Image dimensions, quality and extra parameters',
  },
  {
    id: 'tools.computer',
    category: 'computer',
    title: 'Computer control',
    description: 'Control desktop apps with the mouse and keyboard',
  },
  {
    id: 'tools.computerPermissions',
    category: 'computer',
    title: 'System permissions',
    description: 'Screen Recording and Accessibility',
  },
  { id: 'tools.computerApps', category: 'computer', title: 'Apps the AI may control' },
  { id: 'tools.root', category: 'tools', title: 'Built-in tools' },
  {
    id: 'tools.editMode',
    category: 'tools',
    title: 'File edit mode',
    description:
      'Choose how files are modified. Apply patch is the default. New and cold-restored sessions use this mode; already warm sessions keep their current mode.',
  },
  { id: 'skills.root', category: 'skills', title: 'Skills' },
  { id: 'mcp.root', category: 'mcp', title: 'MCP Servers' },
  { id: 'instructions.root', category: 'instructions', title: 'Instruction Files' },
  {
    id: 'phone.root',
    category: 'phone',
    title: 'Devices',
    description: 'Generate a pairing code to let a phone or another desktop connect.',
  },
  { id: 'ssh.root', category: 'ssh', title: 'SSH' },
  {
    id: 'ssh.timeout',
    category: 'ssh',
    title: 'SSH timeout',
    description:
      'Time limit for connection tests, loading remote AGENTS.md, remote folder browsing and file panel actions. Agent tool commands are not affected.',
  },
];

function named(
  prefix: string,
  category: string,
  items: Array<{ id: string; name: string }> | undefined
): SettingsSearchEntry[] {
  return (items ?? []).map((item) => ({
    id: `${prefix}.${item.id}`,
    category,
    title: item.name,
  }));
}

export function buildSettingsCatalog(snapshot?: SettingsCatalogSnapshot): SettingsSearchEntry[] {
  return [
    ...STATIC_CATALOG,
    ...named('providers', 'providers', snapshot?.providers),
    ...named('skills', 'skills', snapshot?.skills),
    ...named('mcp', 'mcp', snapshot?.mcpServers),
    ...named('instructions', 'instructions', snapshot?.instructions),
    ...named('ssh', 'ssh', snapshot?.sshConnections),
  ];
}
