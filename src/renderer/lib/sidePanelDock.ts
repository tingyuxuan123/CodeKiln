import type { PluginAuthoringDraft } from '@shared/extensionPlugins/types';
import { parseMarkdownHttpUrl } from '@shared/markdownLinks';
import type { DockviewApi, DockviewPanelApi } from 'dockview-react';
import { agentCardTitle } from '@/components/chat/taskDock';
import type { TurnFileChange } from '@/components/chat/turnFileChanges';
import { releaseTerminal } from '@/lib/terminalRegistry';
import { useSessionsStore } from '@/stores/sessions';
import { useSidePanelStore } from '@/stores/sidePanel';
import { filterSidePanelLayout } from '@/stores/sidePanel/layoutSanitize';
import {
  FILE_CITATION_PANEL,
  isFileCitationPanel,
  isSubagentPanel,
  PLUGIN_AUTHORING_PANEL,
  SWARM_PANEL,
  TURN_DIFF_PANEL,
} from '@/stores/sidePanel/transientPanels';
import { resolveSidePanelDockConversationId } from './sidePanelDockId';
import { resolveSubagentTarget } from './subagentTargets';

const docks = new Map<string, DockviewApi>();
const draftOwners = new Map<string, Set<symbol>>();
const pinListeners = new Set<() => void>();
let pinnedDockIds: ReadonlySet<string> = new Set();

export function getPinnedDockIds(): ReadonlySet<string> {
  return pinnedDockIds;
}

export function subscribeDockPins(notify: () => void) {
  pinListeners.add(notify);
  return () => {
    pinListeners.delete(notify);
  };
}

function publishDockPins() {
  pinnedDockIds = new Set(draftOwners.keys());
  for (const notify of pinListeners) notify();
}

/** 一个 Dock 可以有多份独立的本地草稿；旧实例的迟到 cleanup 不能解锁新实例。 */
export function pinSidePanelDock(conversationId: string): () => void {
  const owners = draftOwners.get(conversationId) ?? new Set<symbol>();
  const token = Symbol();
  owners.add(token);
  draftOwners.set(conversationId, owners);
  if (owners.size === 1) publishDockPins();
  return () => {
    if (!owners.delete(token) || owners.size || draftOwners.get(conversationId) !== owners) return;
    draftOwners.delete(conversationId);
    publishDockPins();
  };
}

const filesTabClosers = new Map<string, () => boolean>();
type FileTarget = [rel: string, line?: number, viewer?: 'text' | 'markdown'];
const filesOpeners = new Map<string, (...target: FileTarget) => void>();
/** Files 视图未挂载时挂起的待开文件，视图注册 opener 时补开 */
const pendingFileOpens = new Map<string, FileTarget>();
/** dock 未挂载时挂起的 Files 面板，dock 绑定后补建 */
const pendingFilesReveal = new Set<string>();
export interface FileCitationPreview {
  path: string;
  content: string;
  line?: number;
  revision?: string;
}
export interface FileCitationPanelParams extends FileCitationPreview {
  conversationId: string;
  projectId: string;
  citationId: string;
}
const pendingFileCitations = new Map<string, Map<string, FileCitationPreview>>();
export interface TurnDiffPanelParams {
  conversationId: string;
  files: TurnFileChange[];
  selectedPath: string | null;
  requestId: number;
}
let nextTurnDiffRequest = 0;
const pendingTurnDiffs = new Map<string, TurnDiffPanelParams>();
const citationClosers = new WeakMap<DockviewPanelApi, () => void>();

export function registerFileCitationCloser(panel: DockviewPanelApi, close: () => void): () => void {
  citationClosers.set(panel, close);
  return () => {
    citationClosers.delete(panel);
  };
}

export function requestSidePanelTabClose(panel: DockviewPanelApi): void {
  const close = citationClosers.get(panel);
  if (close) close();
  else panel.close();
}
type DesignReveal = { conversationId: string; title?: string; width?: number | 'max' };
const pendingDesignReveal = new Map<string, DesignReveal>();
const pendingMobileDevices = new Set<string>();
const pendingSwarmReveal = new Set<string>();
export type PluginAuthoringPanelParams = PluginAuthoringDraft & {
  sessionId: string;
  projectId: string;
  cwd: string;
  prompt: string;
  filled: boolean;
};
const pendingPluginAuthoring = new Map<string, PluginAuthoringPanelParams & { title: string }>();
type PluginViewReveal = { conversationId: string; pluginId: string; viewId: string; title: string };
const pendingPluginViews = new Map<string, Map<string, PluginViewReveal>>();
const pendingBrowserReveal: {
  conversationId: string;
  tabId?: string;
  ownerId?: string;
  background?: boolean;
}[] = [];
type SubagentReveal = {
  parentConversationId: string;
  childConversationId: string;
  title?: string;
};
const pendingSubagentReveal = new Map<string, Map<string, SubagentReveal>>();
type PendingPanelOpen = {
  kind: 'changes' | 'files' | 'terminal' | 'browser' | 'btw' | 'context' | 'memory';
  title?: string;
};
const pendingPanelOpens = new Map<string, PendingPanelOpen[]>();

export function hasPendingReveal(id: string): boolean {
  return (
    pendingPanelOpens.has(id) ||
    pendingFilesReveal.has(id) ||
    pendingFileCitations.has(id) ||
    pendingTurnDiffs.has(id) ||
    pendingMobileDevices.has(id) ||
    pendingSwarmReveal.has(id) ||
    pendingPluginAuthoring.has(id) ||
    pendingDesignReveal.has(id) ||
    pendingPluginViews.has(id) ||
    Boolean(pendingSubagentReveal.get(id)?.size) ||
    pendingBrowserReveal.some((item) => item.conversationId === id)
  );
}

function queuePanelOpen(conversationId: string, item: PendingPanelOpen): void {
  const list = pendingPanelOpens.get(conversationId) ?? [];
  if (
    item.kind === 'changes' ||
    item.kind === 'files' ||
    item.kind === 'terminal' ||
    item.kind === 'browser' ||
    item.kind === 'context' ||
    item.kind === 'memory'
  ) {
    if (list.some((existing) => existing.kind === item.kind)) return;
  }
  list.push(item);
  pendingPanelOpens.set(conversationId, list);
}

export function registerFilesTabCloser(conversationId: string, close: () => boolean): () => void {
  filesTabClosers.set(conversationId, close);
  return () => {
    if (filesTabClosers.get(conversationId) === close) filesTabClosers.delete(conversationId);
  };
}

/**
 * 注册按会话归属的 Files 打开入口；冷挂载时保留行号与查看器意图并只消费一次。
 *
 * Register the conversation-owned Files opener; retain line and viewer intent across cold mounts and consume it once.
 */
export function registerFilesOpener(
  conversationId: string,
  open: (...target: FileTarget) => void
): () => void {
  filesOpeners.set(conversationId, open);
  const pending = pendingFileOpens.get(conversationId);
  if (pending !== undefined) {
    pendingFileOpens.delete(conversationId);
    open(...pending);
  }
  return () => {
    if (filesOpeners.get(conversationId) === open) filesOpeners.delete(conversationId);
  };
}

export function bindSidePanelDock(conversationId: string, api: DockviewApi): void {
  docks.set(conversationId, api);
  // onReady restores the saved layout synchronously; reveal only after fromJSON completes.
  queueMicrotask(() => {
    if (docks.get(conversationId) !== api) return;
    if (pendingFilesReveal.delete(conversationId)) {
      const projectId = useSessionsStore.getState().conversations[conversationId]?.projectId;
      if (projectId) revealFilesPanel(api, conversationId, projectId);
    }
    const turn = pendingTurnDiffs.get(conversationId);
    pendingTurnDiffs.delete(conversationId);
    if (turn) openSidePanelTurnDiff(turn.conversationId, turn.files, turn.selectedPath);
    const citations = pendingFileCitations.get(conversationId);
    pendingFileCitations.delete(conversationId);
    for (const [citationId, file] of citations ?? []) {
      openSidePanelFileCitation(conversationId, citationId, file);
    }
    if (pendingMobileDevices.delete(conversationId)) addSidePanelMobileDevices(conversationId);
    if (pendingSwarmReveal.delete(conversationId)) openSidePanelSwarm(conversationId);
    const authoring = pendingPluginAuthoring.get(conversationId);
    pendingPluginAuthoring.delete(conversationId);
    if (authoring) addSidePanelPluginAuthoring(authoring);
    const design = pendingDesignReveal.get(conversationId);
    const pluginViews = pendingPluginViews.get(conversationId);
    pendingPluginViews.delete(conversationId);
    for (const view of pluginViews?.values() ?? []) openSidePanelPluginView(view);
    if (design) {
      pendingDesignReveal.delete(conversationId);
      addSidePanelDesign(design);
    }
    const pending = pendingSubagentReveal.get(conversationId);
    pendingSubagentReveal.delete(conversationId);
    for (const item of pending?.values() ?? []) {
      addSidePanelSubagent(item);
    }
    const due = pendingBrowserReveal.filter((item) => item.conversationId === conversationId);
    pendingBrowserReveal.splice(
      0,
      pendingBrowserReveal.length,
      ...pendingBrowserReveal.filter((item) => item.conversationId !== conversationId)
    );
    for (const item of due) {
      addSidePanelBrowser({
        conversationId: item.ownerId ?? item.conversationId,
        tabId: item.tabId,
        background: item.background,
      });
    }
    const panelOpens = pendingPanelOpens.get(conversationId);
    pendingPanelOpens.delete(conversationId);
    const projectId = useSessionsStore.getState().conversations[conversationId]?.projectId;
    if (projectId && panelOpens) {
      for (const item of panelOpens) {
        if (item.kind === 'changes') {
          revealChangesPanel(api, conversationId, projectId, item.title);
        } else if (item.kind === 'files') {
          revealFilesPanel(api, conversationId, projectId, item.title);
        } else if (item.kind === 'terminal') {
          revealTerminalPanel(api, conversationId, projectId, item.title, true);
        } else if (item.kind === 'browser') {
          revealBrowserPanel(api, conversationId, projectId, item.title);
        } else if (item.kind === 'btw') {
          revealBtwPanel(api, conversationId, projectId, item.title);
        } else if (item.kind === 'context') {
          revealSingletonSidePanel(api, 'context', conversationId, projectId, item.title);
        } else if (item.kind === 'memory') {
          revealSingletonSidePanel(api, 'memory', conversationId, projectId, item.title);
        }
      }
    }
  });
}

export function unbindSidePanelDock(conversationId: string, api: DockviewApi): void {
  if (docks.get(conversationId) === api) docks.delete(conversationId);
}

/** fromJSON 后接入。先停监听再让 Dockview dispose，视图回收不等同于用户关 tab。 */
export function observeSidePanelDock(
  conversationId: string,
  api: DockviewApi,
  ignoreEmptySave: boolean
) {
  let disposing = false;
  // fromJSON 的布局通知可能延后且不止一次；比较 Dockview 自己规范化后的输出。
  let restored =
    !ignoreEmptySave && useSidePanelStore.getState().layouts[conversationId]
      ? JSON.stringify(api.toJSON())
      : undefined;
  const layout = api.onDidLayoutChange(() => {
    if (disposing || docks.get(conversationId) !== api) return;
    const json = api.toJSON();
    if (ignoreEmptySave && Object.keys(json.panels ?? {}).length === 0) return;
    ignoreEmptySave = false;
    if (restored !== undefined && restored === JSON.stringify(json)) return;
    restored = undefined;
    useSidePanelStore.getState().saveLayout(conversationId, json);
  });
  const removed = api.onDidRemovePanel(({ id }) => {
    if (disposing || docks.get(conversationId) !== api) return;
    if (id === 'browser' || id.startsWith('browser:')) {
      void window.electronAPI.browser.closeTab(id);
    } else if (id.startsWith('btw:')) {
      void useSessionsStore.getState().disposeBtwConversation(id.slice(4));
    } else if (isTerminalPanel({ id })) {
      releaseTerminal(id);
      void window.electronAPI.terminal.dispose(id);
    }
  });
  return () => {
    disposing = true;
    unbindSidePanelDock(conversationId, api);
    layout.dispose();
    removed.dispose();
  };
}

function activeConversation(): { conversationId: string; projectId: string } | null {
  const sessions = useSessionsStore.getState();
  const conversationId = sessions.activeId;
  if (!conversationId) return null;
  const conversation = sessions.conversations[conversationId];
  if (!conversation) return null;
  return { conversationId, projectId: conversation.projectId };
}

function activeDock(): { api: DockviewApi; conversationId: string; projectId: string } | null {
  const active = activeConversation();
  if (!active) return null;
  const api = docks.get(active.conversationId);
  if (!api) return null;
  return { ...active, api };
}

function isTerminalPanel(panel: { id: string }): boolean {
  return (
    !isSubagentPanel(panel.id) &&
    !isFileCitationPanel(panel.id) &&
    panel.id !== TURN_DIFF_PANEL &&
    panel.id !== PLUGIN_AUTHORING_PANEL &&
    panel.id !== SWARM_PANEL &&
    panel.id !== 'context' &&
    panel.id !== 'memory' &&
    panel.id !== 'changes' &&
    !panel.id.startsWith('git:') &&
    panel.id !== 'files' &&
    panel.id !== 'design' &&
    panel.id !== 'mobile-devices' &&
    panel.id !== 'browser' &&
    !panel.id.startsWith('browser:') &&
    !panel.id.startsWith('btw:') &&
    !panel.id.startsWith('plugin:')
  );
}

function revealTerminalPanel(
  api: DockviewApi,
  conversationId: string,
  projectId: string,
  title: string | undefined,
  reuseExisting: boolean
): void {
  if (reuseExisting) {
    const existing = api.panels.find((panel) => isTerminalPanel(panel));
    if (existing) {
      existing.focus();
      return;
    }
  }
  const label = title ?? 'Terminal';
  const count = api.panels.length;
  api.addPanel({
    id: crypto.randomUUID(),
    component: 'terminal',
    title: count === 0 ? label : `${label} ${count + 1}`,
    params: { conversationId, projectId },
  });
}

function revealChangesPanel(
  api: DockviewApi,
  conversationId: string,
  projectId: string,
  title?: string
): void {
  const existing = api.getPanel('changes');
  if (existing) {
    existing.focus();
    return;
  }
  api.addPanel({
    id: 'changes',
    component: 'changes',
    title: title ?? 'Changes',
    params: { conversationId, projectId },
  });
}

function revealBrowserPanel(
  api: DockviewApi,
  conversationId: string,
  projectId: string,
  title?: string
): void {
  const existing = api.panels.find(
    (panel) => panel.id === 'browser' || panel.id.startsWith('browser:')
  );
  if (existing) {
    existing.focus();
    return;
  }
  api.addPanel({
    id: `browser:${crypto.randomUUID()}`,
    component: 'browser',
    title: title ?? 'Browser',
    params: { conversationId, projectId },
  });
}

function revealBtwPanel(
  api: DockviewApi,
  conversationId: string,
  projectId: string,
  title?: string
): void {
  const label = title ?? 'Btw';
  const count = api.panels.filter((panel) => panel.id.startsWith('btw:')).length;
  api.addPanel({
    id: `btw:${crypto.randomUUID()}`,
    component: 'btw',
    title: count === 0 ? label : `${label} ${count + 1}`,
    params: { conversationId, projectId },
  });
}

export function addSidePanelTerminal(opts?: { title?: string }): void {
  const active = activeConversation();
  if (!active) return;
  useSidePanelStore.getState().ensureOpen(active.conversationId);
  const api = docks.get(active.conversationId);
  if (!api) {
    queuePanelOpen(active.conversationId, { kind: 'terminal', title: opts?.title });
    return;
  }
  revealTerminalPanel(api, active.conversationId, active.projectId, opts?.title, false);
}

/** Rail shortcut: focus an existing terminal tab if open, otherwise create one. */
export function focusOrAddSidePanelTerminal(opts?: { title?: string }): void {
  const active = activeConversation();
  if (!active) return;
  useSidePanelStore.getState().ensureOpen(active.conversationId);
  const api = docks.get(active.conversationId);
  if (!api) {
    queuePanelOpen(active.conversationId, { kind: 'terminal', title: opts?.title });
    return;
  }
  revealTerminalPanel(api, active.conversationId, active.projectId, opts?.title, true);
}

/** Rail shortcut: focus an existing browser tab if open, otherwise create one. */
export function focusOrAddSidePanelBrowser(opts?: { title?: string }): void {
  const active = activeConversation();
  if (!active) return;
  useSidePanelStore.getState().ensureOpen(active.conversationId);
  const api = docks.get(active.conversationId);
  if (!api) {
    queuePanelOpen(active.conversationId, { kind: 'browser', title: opts?.title });
    return;
  }
  revealBrowserPanel(api, active.conversationId, active.projectId, opts?.title);
}

export function addSidePanelChanges(opts?: { title?: string }): void {
  const active = activeConversation();
  if (!active) return;
  useSidePanelStore.getState().ensureOpen(active.conversationId);
  const api = docks.get(active.conversationId);
  if (!api) {
    queuePanelOpen(active.conversationId, { kind: 'changes', title: opts?.title });
    return;
  }
  revealChangesPanel(api, active.conversationId, active.projectId, opts?.title);
}

export function addSidePanelFiles(opts?: { title?: string }): void {
  const active = activeConversation();
  if (!active) return;
  useSidePanelStore.getState().ensureOpen(active.conversationId);
  const api = docks.get(active.conversationId);
  if (!api) {
    queuePanelOpen(active.conversationId, { kind: 'files', title: opts?.title });
    return;
  }
  revealFilesPanel(api, active.conversationId, active.projectId, opts?.title);
}

function revealSingletonSidePanel(
  api: DockviewApi,
  kind: 'context' | 'memory',
  conversationId: string,
  projectId: string,
  title?: string
): void {
  const existing = api.getPanel(kind);
  if (existing) {
    existing.focus();
    return;
  }
  api.addPanel({
    id: kind,
    component: kind,
    title: title ?? (kind === 'context' ? 'Context & todos' : 'Memory'),
    params: { conversationId, projectId },
  });
}

export function addSidePanelContext(opts?: { title?: string }): void {
  const active = activeConversation();
  if (!active) return;
  useSidePanelStore.getState().ensureOpen(active.conversationId);
  const api = docks.get(active.conversationId);
  if (!api) {
    queuePanelOpen(active.conversationId, { kind: 'context', title: opts?.title });
    return;
  }
  revealSingletonSidePanel(api, 'context', active.conversationId, active.projectId, opts?.title);
}

export function addSidePanelMemory(opts?: { title?: string }): void {
  const active = activeConversation();
  if (!active) return;
  useSidePanelStore.getState().ensureOpen(active.conversationId);
  const api = docks.get(active.conversationId);
  if (!api) {
    queuePanelOpen(active.conversationId, { kind: 'memory', title: opts?.title });
    return;
  }
  revealSingletonSidePanel(api, 'memory', active.conversationId, active.projectId, opts?.title);
}

function revealFilesPanel(
  api: DockviewApi,
  conversationId: string,
  projectId: string,
  title?: string
): void {
  const existing = api.getPanel('files');
  if (existing) {
    existing.focus();
    return;
  }
  api.addPanel({
    id: 'files',
    component: 'files',
    title: title ?? 'Files',
    params: { conversationId, projectId },
  });
}

/**
 * 在会话所属 dock 打开文件，btw 沿既有父路由；Markdown 查看器选择预览，行号入口使用源码。
 *
 * Open files in their conversation-owned dock, preserving the existing btw parent route; Markdown requests preview and line references use source.
 */
export function openSidePanelFile(
  conversationId: string,
  rel: string,
  line?: number,
  viewer?: 'text' | 'markdown'
): void {
  const sessions = useSessionsStore.getState();
  const dockId = resolveSidePanelDockConversationId(sessions.conversations, conversationId);
  // An unproven or different-workspace child must not open a file in another host.
  if (sessions.conversations[conversationId]?.child && dockId === conversationId) return;
  const projectId = sessions.conversations[dockId]?.projectId;
  if (!projectId) return;
  useSidePanelStore.getState().ensureOpen(dockId);
  const target: FileTarget = viewer ? [rel, line, viewer] : line ? [rel, line] : [rel];
  const open = filesOpeners.get(dockId);
  if (open) open(...target);
  else pendingFileOpens.set(dockId, target);
  const api = docks.get(dockId);
  if (api) revealFilesPanel(api, dockId, projectId);
  else pendingFilesReveal.add(dockId);
}

/** One transient review per dock. Keep the originating conversation for historical reads. */
export function openSidePanelTurnDiff(
  conversationId: string,
  files: TurnFileChange[],
  selectedPath: string | null = null
): void {
  const { conversations } = useSessionsStore.getState();
  const dockId = resolveSidePanelDockConversationId(conversations, conversationId);
  const owner = conversations[conversationId];
  if (!owner || !conversations[dockId]?.projectId || (owner.child && dockId === conversationId))
    return;
  useSidePanelStore.getState().ensureOpen(dockId);
  const params = { conversationId, files, selectedPath, requestId: ++nextTurnDiffRequest };
  const dock = docks.get(dockId);
  if (!dock) {
    pendingTurnDiffs.set(dockId, params);
    return;
  }
  pendingTurnDiffs.delete(dockId);
  const existing = dock.getPanel(TURN_DIFF_PANEL);
  if (existing) {
    existing.api.updateParameters(params);
    existing.focus();
    return;
  }
  dock.addPanel({ id: TURN_DIFF_PANEL, component: TURN_DIFF_PANEL, title: 'Turn Diff', params });
}

export function openSidePanelSwarm(conversationId: string): void {
  const { conversations } = useSessionsStore.getState();
  const dockId = resolveSidePanelDockConversationId(conversations, conversationId);
  if (!conversations[dockId]) return;
  useSidePanelStore.getState().ensureOpen(dockId);
  const dock = docks.get(dockId);
  if (!dock) {
    pendingSwarmReveal.add(dockId);
    return;
  }
  pendingSwarmReveal.delete(dockId);
  const existing = dock.getPanel(SWARM_PANEL);
  if (existing) {
    existing.api.updateParameters({ conversationId: dockId });
    existing.focus();
    return;
  }
  dock.addPanel({
    id: SWARM_PANEL,
    component: SWARM_PANEL,
    title: 'Swarm',
    params: { conversationId: dockId },
  });
}

/** Open only bytes returned from the clicked citation, independently of the Files workspace editor. */
export function openSidePanelFileCitation(
  conversationId: string,
  citationId: string,
  file: FileCitationPreview
): void {
  // The citation IPC accepts saved local root chats only. Its owner is the original chat, not the active one.
  const projectId = useSessionsStore.getState().conversations[conversationId]?.projectId;
  if (!projectId) return;
  useSidePanelStore.getState().ensureOpen(conversationId);
  const dock = docks.get(conversationId);
  if (!dock) {
    const pending = pendingFileCitations.get(conversationId) ?? new Map();
    pending.set(citationId, file);
    pendingFileCitations.set(conversationId, pending);
    return;
  }
  const id = `${FILE_CITATION_PANEL}:${citationId}`;
  const title = file.path.split(/[/\\]/).at(-1) || file.path;
  const params: FileCitationPanelParams = {
    ...file,
    line: file.line,
    revision: file.revision,
    conversationId,
    projectId,
    citationId,
  };
  const existing = dock.getPanel(id);
  if (existing) {
    if (existing.api.title !== title) existing.api.setTitle(title);
    existing.api.updateParameters(params);
    existing.focus();
    return;
  }
  dock.addPanel({ id, component: FILE_CITATION_PANEL, title, params, renderer: 'always' });
}

/** A historical receipt can focus an existing tab, never create or navigate one. */
export function focusExistingBrowserTab(conversationId: string, tabId: string): boolean {
  const { conversations } = useSessionsStore.getState();
  if (!conversations[conversationId]) return false;
  const dockId = resolveSidePanelDockConversationId(conversations, conversationId);
  const panel = docks.get(dockId)?.getPanel(tabId);
  if (
    panel?.api.component !== 'browser' ||
    panel.api.getParameters()?.conversationId !== conversationId
  )
    return false;
  useSidePanelStore.getState().ensureOpen(dockId);
  panel.focus();
  return true;
}

export function addSidePanelBrowser(opts?: {
  title?: string;
  conversationId?: string;
  tabId?: string;
  /** Agent 导航/恢复通知只登记面板，不抢用户输入焦点或当前正在查看的 tab。 */
  background?: boolean;
}): void {
  const sessions = useSessionsStore.getState();
  const ownerId = opts?.conversationId ?? sessions.activeId;
  if (!ownerId) return;
  const conversation = sessions.conversations[ownerId];
  if (!conversation) return;
  const dockId = resolveSidePanelDockConversationId(sessions.conversations, ownerId);
  const api = docks.get(dockId);
  useSidePanelStore.getState().ensureOpen(dockId);
  const tabId = opts?.tabId ?? `browser:${crypto.randomUUID()}`;
  if (!api) {
    pendingBrowserReveal.push({
      conversationId: dockId,
      tabId,
      ownerId,
      background: opts?.background,
    });
    return;
  }
  const existing = api.getPanel(tabId);
  if (existing) {
    if (!opts?.background) existing.focus();
    return;
  }
  api.addPanel({
    id: tabId,
    component: 'browser',
    title: opts?.title ?? 'Browser',
    params: { conversationId: ownerId, projectId: conversation.projectId },
    // 空 dock 的首个页必须成为 active 才会上报 viewport；激活不等于调用 focus()。
    ...(opts?.background ? { inactive: api.panels.length > 0 } : {}),
  });
}

/** 用户点击网页链接：每次新建所属会话的 tab，失败交还调用者提示，不静默吞掉。 */
export async function openSidePanelBrowserUrl(conversationId: string, raw: string): Promise<void> {
  if (!useSessionsStore.getState().conversations[conversationId]) {
    throw new Error('Conversation is unavailable.');
  }
  const url = parseMarkdownHttpUrl(raw);
  if (!url) throw new Error('Invalid URL');
  const tabId = `browser:${crypto.randomUUID()}`;
  addSidePanelBrowser({ conversationId, tabId });
  const result = await window.electronAPI.browser.navigate(tabId, conversationId, url);
  if (!result.ok) throw new Error(result.error || 'Navigation failed');
}

/** Single design surface per dock; defer until fromJSON has finished. */
export function addSidePanelDesign(opts?: Partial<DesignReveal>): void {
  const sessions = useSessionsStore.getState();
  const ownerId = opts?.conversationId ?? sessions.activeId;
  if (!ownerId || !sessions.conversations[ownerId]) return;
  const dockId = resolveSidePanelDockConversationId(sessions.conversations, ownerId);
  const side = useSidePanelStore.getState();
  // maximize opens and sizes atomically, before a cold dock first renders at the default width.
  if (opts?.width === 'max') side.maximize(dockId);
  side.ensureOpen(dockId);
  const api = docks.get(dockId);
  if (!api) {
    pendingDesignReveal.set(dockId, {
      ...opts,
      conversationId: ownerId,
      width: opts?.width === 'max' ? undefined : opts?.width,
    });
    return;
  }
  // 「max」= 面板拉满但保留会话区；全屏会把正在对话的会话框整个盖掉
  if (typeof opts?.width === 'number') side.setWidth(dockId, opts.width);
  const existing = api.getPanel('design');
  if (existing) {
    existing.api.updateParameters({ conversationId: ownerId });
    existing.focus();
    return;
  }
  api.addPanel({
    id: 'design',
    component: 'design',
    title: opts?.title ?? 'Design',
    params: { conversationId: ownerId, projectId: sessions.conversations[ownerId].projectId },
  });
}

export function revealMobileDevicesPanel(
  api: DockviewApi,
  group?: Parameters<DockviewApi['addPanel']>[0]['position']
) {
  const id = 'mobile-devices';
  const existing = api.getPanel(id);
  if (existing) existing.focus();
  else
    api.addPanel({ id, component: id, title: 'Mobile devices', ...(group && { position: group }) });
}

/** A direct entry into the current local Code session, without an intermediate external window. */
export function addSidePanelMobileDevices(conversationId: string): void {
  const conversation = useSessionsStore.getState().conversations[conversationId];
  if (!conversation || conversation.btwParentId) return;
  useSidePanelStore.getState().ensureOpen(conversationId);
  const api = docks.get(conversationId);
  if (api) revealMobileDevicesPanel(api);
  else pendingMobileDevices.add(conversationId);
}

export function addSidePanelPluginAuthoring(
  options: PluginAuthoringPanelParams & { title: string }
): void {
  const { sessionId, title, ...draft } = options;
  const sessions = useSessionsStore.getState();
  const conversation = sessions.conversations[sessionId];
  if (
    !conversation ||
    conversation.parentId ||
    conversation.btwParentId ||
    sessions.activeId !== sessionId
  )
    return;
  useSidePanelStore.getState().ensureOpen(sessionId);
  const api = docks.get(sessionId);
  if (!api) {
    pendingPluginAuthoring.set(sessionId, options);
    return;
  }
  const existing = api.getPanel(PLUGIN_AUTHORING_PANEL);
  const params = { sessionId, ...draft };
  if (existing) {
    existing.api.updateParameters(params);
    existing.focus();
  } else {
    api.addPanel({ id: PLUGIN_AUTHORING_PANEL, component: PLUGIN_AUTHORING_PANEL, title, params });
  }
}

export function setSidePanelDesignVisible(conversationId: string, visible: boolean): void {
  if (visible) return; // Availability is not an instruction to steal focus/open.
  const dockId = resolveSidePanelDockConversationId(
    useSessionsStore.getState().conversations,
    conversationId
  );
  pendingDesignReveal.delete(dockId);
  closeDockTab(dockId, 'design');
}
/** 「右侧栏是插件 open 时才打开的」记录：只有这类侧栏才允许关页面时一并收起 */
const pluginOpenedPanel = new Set<string>();

/** Open only a Main-authorized registered view in its conversation-owned dock. */
export function openSidePanelPluginView(opts: PluginViewReveal): void {
  const conversations = useSessionsStore.getState().conversations;
  if (!conversations[opts.conversationId]) return;
  const dockId = resolveSidePanelDockConversationId(conversations, opts.conversationId);
  const id = `plugin:${opts.pluginId}:${opts.viewId}`;
  const key = `${dockId}\n${id}`;
  const panelWasOpen = useSidePanelStore.getState().uiByConversation[dockId]?.open === true;
  useSidePanelStore.getState().ensureOpen(dockId);
  const api = docks.get(dockId);
  // 用户本来就开着右侧栏时清掉旧记录，免得之后 close 收起用户自己开的栏
  if (panelWasOpen) pluginOpenedPanel.delete(key);
  else if (!api?.getPanel(id)) pluginOpenedPanel.add(key);
  if (!api) {
    let pending = pendingPluginViews.get(dockId);
    if (!pending) {
      pending = new Map();
      pendingPluginViews.set(dockId, pending);
    }
    pending.set(id, opts);
    return;
  }
  const existing = api.getPanel(id);
  if (existing) {
    existing.api.updateParameters({ conversationId: opts.conversationId });
    existing.focus();
    return;
  }
  api.addPanel({
    id,
    component: 'plugin',
    title: opts.title,
    params: { conversationId: opts.conversationId, pluginId: opts.pluginId, viewId: opts.viewId },
  });
}

/**
 * 关掉本插件的侧栏页面。与 `open` 对称：
 * - 只关 `pluginId:viewId` 这一页，别人的页面和用户自己的布局不动；
 * - 右侧栏是为它打开的、且它仍是当前标签时一并收起；
 * - 用户原本开着的侧栏永远不因插件 close 收起。
 */
export function closeSidePanelPluginView(opts: {
  conversationId: string;
  pluginId: string;
  viewId: string;
}): void {
  const dockId = resolveSidePanelDockConversationId(
    useSessionsStore.getState().conversations,
    opts.conversationId
  );
  const id = `plugin:${opts.pluginId}:${opts.viewId}`;
  const restore = pluginOpenedPanel.delete(`${dockId}\n${id}`);
  const pending = pendingPluginViews.get(dockId);
  const cancelled = pending?.delete(id);
  if (cancelled && pending?.size === 0) pendingPluginViews.delete(dockId);
  const active = closeDockTab(dockId, id);
  // 未挂载时区分「尚未兑现的打开请求」和「已淘汰的真实布局」。
  if (!restore || !(active ?? cancelled)) return;
  useSidePanelStore.setState((state) => {
    const ui = state.uiByConversation[dockId] ?? { open: true, width: state.lastWidth };
    return ui.open
      ? { uiByConversation: { ...state.uiByConversation, [dockId]: { ...ui, open: false } } }
      : {};
  });
}

export function addSidePanelBtw(opts?: { title?: string }): void {
  const active = activeConversation();
  if (!active) return;
  useSidePanelStore.getState().ensureOpen(active.conversationId);
  const api = docks.get(active.conversationId);
  if (!api) {
    queuePanelOpen(active.conversationId, { kind: 'btw', title: opts?.title });
    return;
  }
  revealBtwPanel(api, active.conversationId, active.projectId, opts?.title);
}

/** Explicit, read-only reveal in the parent's owner dock. Never switches the main chat selection. */
export function addSidePanelSubagent(opts: {
  parentConversationId: string;
  childConversationId: string;
  title?: string;
}): void {
  const conversations = useSessionsStore.getState().conversations;
  const agentId = conversations[opts.childConversationId]?.child?.agentInstanceId;
  if (!agentId) return;
  const target = resolveSubagentTarget(conversations, opts.parentConversationId, agentId);
  if (!target || target.childConversationId !== opts.childConversationId) return;
  revealSubagentPanel({ ...target, title: opts.title ?? target.title });
}

function revealSubagentPanel(opts: SubagentReveal): void {
  const conversations = useSessionsStore.getState().conversations;
  const dockId = resolveSidePanelDockConversationId(conversations, opts.parentConversationId);
  if (!conversations[dockId]) return;
  const id = `subagent:${opts.childConversationId}`;
  useSidePanelStore.getState().ensureOpen(dockId);
  const api = docks.get(dockId);
  if (!api) {
    let pending = pendingSubagentReveal.get(dockId);
    if (!pending) {
      pending = new Map();
      pendingSubagentReveal.set(dockId, pending);
    }
    pending.set(id, opts);
    return;
  }
  const existing = api.getPanel(id);
  if (existing) {
    existing.focus();
    return;
  }
  api.addPanel({
    id,
    component: 'subagent-session',
    title: opts.title ? agentCardTitle(opts.title) : 'Agents',
    params: opts,
  });
}

export function closeSidePanelBrowser(conversationId: string, tabId: string): void {
  const dockId = resolveSidePanelDockConversationId(
    useSessionsStore.getState().conversations,
    conversationId
  );
  for (let i = pendingBrowserReveal.length - 1; i >= 0; i--) {
    const item = pendingBrowserReveal[i];
    if (item.conversationId === dockId && item.tabId === tabId) pendingBrowserReveal.splice(i, 1);
  }
  closeDockTab(dockId, tabId);
}

/** 返回关闭前是否为激活标签。若尚无 Dock 或布局，调用方再检查待展示队列。 */
function closeDockTab(dockId: string, tabId: string): boolean | undefined {
  const dock = docks.get(dockId);
  if (dock) {
    const panel = dock.getPanel(tabId);
    const active = !!panel && dock.activePanel?.id === tabId;
    panel?.api.close();
    return active;
  }
  const side = useSidePanelStore.getState();
  const layout = side.layouts?.[dockId];
  if (!layout) return undefined;
  if (!layout.panels[tabId]) return false;
  const activeInGrid = (node: unknown): boolean => {
    if (!node || typeof node !== 'object' || !('data' in node)) return false;
    const { data } = node;
    if (Array.isArray(data)) return data.some(activeInGrid);
    return (
      !!data &&
      typeof data === 'object' &&
      'activeView' in data &&
      data.activeView === tabId &&
      (!layout.activeGroup || ('id' in data && data.id === layout.activeGroup))
    );
  };
  const active = activeInGrid(layout.grid.root);
  const keep = new Set(Object.keys(layout.panels));
  keep.delete(tabId);
  const next = filterSidePanelLayout(layout, keep);
  if (next) side.saveLayout(dockId, next);
  else
    useSidePanelStore.setState((state) => ({ layouts: { ...state.layouts, [dockId]: undefined } }));
  return active;
}

export function disposeConversationResources(conversationId: string): void {
  if (draftOwners.delete(conversationId)) publishDockPins();
  pendingPluginViews.delete(conversationId);
  for (const key of pluginOpenedPanel) {
    if (key.startsWith(`${conversationId}\n`)) pluginOpenedPanel.delete(key);
  }
  pendingPluginAuthoring.delete(conversationId);
  pendingMobileDevices.delete(conversationId);
  pendingSwarmReveal.delete(conversationId);
  const api = docks.get(conversationId);
  docks.delete(conversationId);
  // A btw parent may own observers inside another dock. Close only its transient views.
  for (const dock of docks.values()) {
    for (const panel of [...dock.panels]) {
      if (
        panel.id === TURN_DIFF_PANEL &&
        panel.api.getParameters<TurnDiffPanelParams>()?.conversationId === conversationId
      ) {
        panel.api.close();
      }
      if (!isSubagentPanel(panel.id)) continue;
      const params = panel.api.getParameters<SubagentReveal>();
      if (
        params?.parentConversationId === conversationId ||
        params?.childConversationId === conversationId
      )
        panel.api.close();
    }
  }
  filesTabClosers.delete(conversationId);
  filesOpeners.delete(conversationId);
  pendingFileOpens.delete(conversationId);
  pendingFilesReveal.delete(conversationId);
  pendingPanelOpens.delete(conversationId);
  pendingFileCitations.delete(conversationId);
  for (const [dockId, pending] of pendingTurnDiffs) {
    if (dockId === conversationId || pending.conversationId === conversationId)
      pendingTurnDiffs.delete(dockId);
  }
  pendingDesignReveal.delete(conversationId);
  pendingSubagentReveal.delete(conversationId);
  for (const pending of pendingSubagentReveal.values()) {
    for (const [key, item] of pending) {
      if (
        item.parentConversationId === conversationId ||
        item.childConversationId === conversationId
      )
        pending.delete(key);
    }
  }
  pendingBrowserReveal.splice(
    0,
    pendingBrowserReveal.length,
    ...pendingBrowserReveal.filter((item) => item.conversationId !== conversationId)
  );
  // LRU 只解绑视图；真正删除会话仍须回收留在 registry / Main 的终端。
  const terminalIds = api
    ? api.panels.filter(isTerminalPanel).map((panel) => panel.id)
    : Object.entries(useSidePanelStore.getState().layouts?.[conversationId]?.panels ?? {})
        .filter(([, panel]) => panel.contentComponent === 'terminal')
        .map(([id]) => id);
  for (const id of terminalIds) {
    releaseTerminal(id);
    void window.electronAPI?.terminal?.dispose(id);
  }
  void window.electronAPI?.browser?.closeSession?.(conversationId);
  useSidePanelStore.getState().forgetConversation(conversationId);
}

export function closeActiveSidePanelTab(): void {
  const active = activeDock();
  if (!active) return;
  if (active.api.activePanel?.id === 'files') {
    const closeFile = filesTabClosers.get(active.conversationId);
    if (closeFile?.()) return;
  }
  if (active.api.activePanel) requestSidePanelTabClose(active.api.activePanel.api);
}
