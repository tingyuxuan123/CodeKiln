import { isUsableModel, resolveChatModel, scopedDefaultModels } from '@shared/defaultModel';
import { resolveCustomModelView } from '@shared/modelCatalog';
import { visibleThinkingLevels } from '@shared/modelThinking';
import type { AttachedImage } from '@shared/types/agent';
import type { DesignWindowChatChange } from '@shared/types/design';
import { findVirtualModel } from '@shared/virtualModels';
import { addSidePanelDesign, setSidePanelDesignVisible } from '@/lib/sidePanelDock';
import { useModelDirectoryStore } from '@/stores/modelDirectory';
import { readMaterializedProviders } from '@/stores/modelDirectory/useProviders';
import { oauthCredentialContext, useOauthCredentialStore } from '@/stores/oauthCredentials';
import { type Conversation, useSessionsStore } from '@/stores/sessions';
import { sessionWorkspaceCwd } from '@/stores/sessions/workspaceCwd';
import { useSettingsStore } from '@/stores/settings';
import { useSidePanelStore } from '@/stores/sidePanel';
import type { SendPromptResult } from '../vetta/sdk/conversation';
import { claimCanvasReveal } from '../vetta/src/gallery/open-project';
import { CANVAS_TAB_ID, GALLERY_VIEW_ID } from '../vetta/src/tab-ids';
import {
  resolveDesignActivitySession,
  resolveDesignPromptTarget,
  viewedDesignSessionId,
} from './activity-route';
import { isDesignViewingCwd } from './canvas-target';
import { insertDesignComposerText, setDesignPromptAttachment } from './composer';
import { currentDesignConversation, type DesignContextHost } from './context';
import { designPaths, resolveDesignRoot } from './paths';
import { updateDesignUi, useDesignRegistry } from './registry';
import { canChangeChat } from './studio-chats';
import { openStudioProject } from './studio-host';
import { translate } from './translation';
import { closeDesignGallery, openDesignGallery } from './workspace-view';

/*
 * 主窗口宿主：会话选择、侧栏 Dock、Composer、画廊导航都依赖主窗口独有的
 * sessions / sidePanel store。独立设计窗口绝不能导入本文件——那些 store 会从
 * settings.json 水合并把旧快照写回，覆盖主窗口的会话元数据。
 */

export function designConversationCwd(id: string): string | undefined {
  const state = useSessionsStore.getState();
  const conversation = state.conversations[id];
  const project = useSettingsStore
    .getState()
    .projects.find((p) => p.id === conversation?.projectId);
  return sessionWorkspaceCwd(project, id, state.conversations);
}

/** Same session → project → group → default resolution as the main Composer. */
function designModel(session: Conversation) {
  const settings = useSettingsStore.getState();
  const project = settings.projects.find((item) => item.id === session.projectId);
  return resolveChatModel({
    defaultModel: settings.defaultModel,
    ...scopedDefaultModels(project, settings.projectGroups),
    lastProviderId: session.lastProviderId,
    lastModelId: session.lastModelId,
    providers: readMaterializedProviders(),
    credentials: oauthCredentialContext(useOauthCredentialStore.getState().snapshot),
    virtualModels: settings.virtualModels,
  });
}

export function designChatControls(id: string) {
  const session = useSessionsStore.getState().conversations[id];
  if (!session) return {};
  const model = designModel(session);
  return {
    providerId: model.providerId ?? undefined,
    model: model.modelId ?? undefined,
    reasoningEnabled: session.reasoningEnabled ?? false,
    thinkingLevel: session.thinkingLevel ?? 'medium',
  };
}

/** Provider hydration and project defaults can change the effective model independently of chat. */
export function watchDesignChatModels(refresh: () => void) {
  const settings = useSettingsStore.subscribe((next, prev) => {
    if (
      next.defaultModel !== prev.defaultModel ||
      next.projects !== prev.projects ||
      next.projectGroups !== prev.projectGroups ||
      next.providers !== prev.providers ||
      next.virtualModels !== prev.virtualModels
    )
      refresh();
  });
  const credentials = useOauthCredentialStore.subscribe(refresh);
  const directory = useModelDirectoryStore.subscribe(refresh);
  return () => {
    settings();
    credentials();
    directory();
  };
}

/** Read catalog metadata before the final Main binding check. The returned mutation is synchronous. */
export async function prepareDesignChatChange(id: string, change: DesignWindowChatChange) {
  const idle = () => {
    const c = useSessionsStore.getState().conversations[id];
    if (
      !c ||
      c.parentId ||
      c.btwParentId ||
      c.archived ||
      c.historyOnly ||
      c.ended ||
      c.workspaceMigrating ||
      c.worktreeMissing ||
      c.modelSwitchPending ||
      c.pendingCapabilityAsks?.length ||
      c.activeOauthAsk ||
      !canChangeChat(c)
    )
      throw new Error('Design conversation changed or busy');
    return c;
  };
  const initial = idle();
  const resolve = (session: Conversation) => {
    const selection = change.kind === 'model' ? change : designModel(session);
    const providers = readMaterializedProviders();
    const { virtualModels } = useSettingsStore.getState();
    const credentials = oauthCredentialContext(useOauthCredentialStore.getState().snapshot);
    if (
      !selection.providerId ||
      !selection.modelId ||
      !isUsableModel(selection, providers, credentials, virtualModels)
    )
      throw new Error('The selected model is unavailable');
    const target = findVirtualModel(virtualModels, selection)?.primary ?? selection;
    const provider = providers.find((item) => item.id === target.providerId);
    const row = provider?.models.find((item) => item.id === target.modelId);
    if (!provider || !row) throw new Error('The selected model is unavailable');
    return { provider, row };
  };
  const { provider, row } = resolve(initial);
  const result = await window.electronAPI.providers.modelMeta({
    ...(provider.oauthAccountKey ? { oauthAccountKey: provider.oauthAccountKey } : {}),
    modelIds: [row.id],
  });
  const meta = result.ok
    ? result.models.find((item) => item.modelId === row.id && item.source !== 'unknown')
    : undefined;
  // OAuth follows catalog metadata. Custom rows use the same override precedence as ModelPicker.
  const capability = (model: typeof row) => {
    const view = provider.oauthAccountKey ? undefined : resolveCustomModelView(model, meta);
    const reasoning = view?.reasoning ?? meta?.reasoning;
    const levels = view?.thinkingLevels ?? meta?.thinkingLevels;
    if (
      (change.kind === 'thinking' || (change.kind === 'reasoning' && change.enabled)) &&
      (reasoning === false || levels?.length === 0)
    )
      throw new Error('This model does not support reasoning');
    if (change.kind === 'thinking' && !visibleThinkingLevels(levels).includes(change.level))
      throw new Error('Unsupported thinking level');
    return {
      reasoning,
      declaredThinkingLevels:
        view?.source.thinkingLevel === 'override' || meta?.thinkingLevels !== undefined
          ? levels
          : undefined,
    };
  };
  capability(row);
  return () => {
    const current = idle();
    const next = resolve(current);
    if (
      current.projectId !== initial.projectId ||
      current.generation !== initial.generation ||
      current.lastProviderId !== initial.lastProviderId ||
      current.lastModelId !== initial.lastModelId ||
      provider.id !== next.provider.id ||
      provider.oauthAccountKey !== next.provider.oauthAccountKey ||
      row.id !== next.row.id
    )
      throw new Error('Design conversation changed');
    const limits = capability(next.row);
    const store = useSessionsStore.getState();
    if (change.kind === 'model') {
      store.setModel(id, change.providerId, change.modelId, limits);
      return;
    }
    if (change.kind === 'reasoning') store.setReasoning(id, change.enabled);
    else store.setThinking(id, change.level);
  };
}

/**
 * 主窗口里把一段派活交给指定会话：忙碌闸门、Composer 同款模型解析、经 sessions store 发送。
 * 主窗口画布与独立设计窗口的转发请求共用这一条路径。
 */
export async function deliverDesignPrompt(
  id: string,
  text: string,
  skipIfStreaming: boolean,
  images?: AttachedImage[],
  failureRecovery?: 'caller'
): Promise<SendPromptResult> {
  const state = useSessionsStore.getState();
  const session = state.conversations[id];
  const cwd = designConversationCwd(id);
  if (!session || !cwd) throw new Error('Design conversation workspace is unavailable');
  if (skipIfStreaming && (session.status === 'running' || session.spawning || session.compaction))
    return { status: 'failed' };
  const model = designModel(session);
  if (model.source === 'none') throw new Error('Design prompt requires an available session model');
  const target = { providerId: model.providerId, modelId: model.modelId, cwd };
  const error =
    failureRecovery === 'caller'
      ? await state.send(text, target, images, id, undefined, failureRecovery)
      : await state.send(text, target, images, id);
  return error
    ? { status: 'failed', error: { message: error } }
    : { status: session.status === 'running' ? 'queued' : 'sent' };
}

export function createMainDesignHost(): DesignContextHost {
  const activityTarget = (cwd?: string) => {
    const currentConversation = currentDesignConversation();
    const state = useSessionsStore.getState();
    const viewed = viewedDesignSessionId(state.conversations, state.activeId);
    if (cwd === undefined) return viewed === currentConversation.id ? viewed : null;
    // Main has already resolved the viewed session's root. Its stored worktree
    // path can still be an alias (/tmp versus /private/tmp on macOS).
    if (viewed === currentConversation.id && cwd === currentConversation.cwd) return viewed;
    return resolveDesignActivitySession(
      Object.keys(state.conversations).map((id) => ({
        id,
        cwd: designConversationCwd(id),
      })),
      viewed,
      cwd
    );
  };
  const promptTarget = () => {
    const state = useSessionsStore.getState();
    return resolveDesignPromptTarget(
      viewedDesignSessionId(state.conversations, state.activeId),
      useDesignRegistry.getState().canvasSessionId,
      currentDesignConversation().id
    );
  };
  return {
    ui: {
      // 宿主核心已登记 activity 状态；这里只负责把画布 Dock 露出到正确的会话。
      openActivityTab: (id, options) => {
        if (id !== CANVAS_TAB_ID) return;
        // Explicit-cwd requests can arrive late from background/cancelled tools.
        const state = useSessionsStore.getState();
        const viewed = viewedDesignSessionId(state.conversations, state.activeId);
        if (
          options?.cwd &&
          (!isDesignViewingCwd(options.cwd) || !viewed || currentDesignConversation().id !== viewed)
        )
          return;
        const target = activityTarget(options?.cwd);
        if (!target) return;
        const sessions = useSessionsStore.getState();
        const parentId = sessions.conversations[target]?.parentId;
        if (parentId) {
          sessions.selectConversation(parentId);
          sessions.selectTab(parentId, target);
        } else if (sessions.activeId !== target) sessions.selectConversation(target);
        updateDesignUi(`visible:${designConversationCwd(target)}:${id}`, true);
        addSidePanelDesign({
          conversationId: target,
          title: translate('tab.label'),
          width: options?.width,
        });
      },
      setActivityTabVisible: (id, visible, options) => {
        const target = activityTarget(options?.cwd);
        updateDesignUi(
          `visible:${target ? designConversationCwd(target) : (options?.cwd ?? currentDesignConversation().cwd)}:${id}`,
          visible
        );
        if (id === CANVAS_TAB_ID && target) setSidePanelDesignVisible(target, visible);
      },
      setActivityPanelWidth: (width) => {
        const target = useSessionsStore.getState().activeId;
        if (!target) return;
        // 画布每次挂载都会要「max」：拉满面板，但不全屏盖住会话区
        if (width === 'max') useSidePanelStore.getState().maximize(target);
        else useSidePanelStore.getState().setWidth(target, width);
      },
      openWorkspaceView: (id) => {
        if (id === GALLERY_VIEW_ID) openDesignGallery();
        else throw new Error(`Unknown design workspace view: ${id}`);
      },
      setPromptAttachment: (attachment) => {
        const id = promptTarget();
        if (!id) throw new Error('No matching design composer');
        setDesignPromptAttachment(id, attachment);
      },
    },
    conversation: {
      async sendPrompt(text, canvas) {
        const id = promptTarget();
        if (!id) throw new Error('No active design conversation');
        const cwd = designConversationCwd(id);
        if (!useSessionsStore.getState().conversations[id] || !cwd)
          throw new Error('Design conversation workspace is unavailable');
        if (
          canvas &&
          (!('sessionId' in canvas) ||
            canvas.sessionId !== id ||
            (canvas.cwd !== cwd && canvas.cwd !== currentDesignConversation().cwd))
        ) {
          throw new Error('The design canvas is no longer in the active conversation');
        }
        return deliverDesignPrompt(id, text, Boolean(canvas?.skipIfStreaming));
      },
      async createSession(cwd) {
        const project = useSettingsStore
          .getState()
          .projects.find((p) => p.path === cwd && p.kind !== 'ssh');
        if (!project) throw new Error('Design session requires an existing local project');
        const id = await useSessionsStore.getState().newConversation(project.id);
        if (!id) throw new Error('Could not create design conversation');
        await resolveDesignRoot({ kind: 'session', sessionId: id });
        return { id, cwd, sessionPath: null, model: null, isStreaming: false };
      },
      insertText: (text) => {
        const id = promptTarget();
        if (!id) throw new Error('No matching design composer');
        insertDesignComposerText(id, text);
      },
    },
    sessions: {
      async list(cwd) {
        const state = useSessionsStore.getState();
        return Object.values(state.conversations)
          .filter(
            (c) =>
              !c.parentId &&
              !c.btwParentId &&
              !c.historyOnly &&
              designConversationCwd(c.id) === cwd &&
              c.sessionFile
          )
          .map((c) => ({
            path: c.sessionFile!,
            cwd,
            modifiedAt: c.lastActiveAt ?? c.createdAt,
            access: {
              readHistory: true,
              interactiveResume: c.status !== 'running',
              rename: true,
              delete: true,
            },
          }))
          .sort((a, b) => b.modifiedAt - a.modifiedAt);
      },
      async listRunningCwds() {
        return [
          ...new Set(
            Object.values(useSessionsStore.getState().conversations)
              .filter((c) => c.status === 'running')
              .map((c) => designConversationCwd(c.id))
              .filter((cwd): cwd is string => Boolean(cwd))
          ),
        ];
      },
      async open(input) {
        const state = useSessionsStore.getState();
        const conversation = Object.values(state.conversations).find(
          (c) => c.sessionFile === input.sessionPath && designConversationCwd(c.id) === input.cwd
        );
        if (!conversation) throw new Error('Design session not found');
        if (conversation.parentId || conversation.btwParentId || conversation.historyOnly)
          throw new Error('Gallery navigation requires a root conversation');
        if (useDesignRegistry.getState().ui.workspaceView !== GALLERY_VIEW_ID) return;
        closeDesignGallery();
        if (conversation.activeTabId) state.selectTab(conversation.id);
        state.selectConversation(conversation.id);
        // Selecting an already active root does not emit conversation-changed. Queue
        // the explicit reveal against this exact dock even before it has remounted.
        if (claimCanvasReveal(input.cwd))
          addSidePanelDesign({
            conversationId: conversation.id,
            width: 'max',
            title: translate('tab.label'),
          });
      },
    },
    navigation: {
      async open(input) {
        if (input.target === 'design-studio' && input.cwd) {
          await openStudioProject(input.cwd, input);
          return;
        }
        if (input.target !== 'new-session' || !input.cwd)
          throw new Error('Unsupported design navigation target');
        const ps = input.psProjectId !== undefined;
        const project = useSettingsStore
          .getState()
          .projects.find(
            (entry) =>
              entry.kind !== 'ssh' &&
              (ps
                ? entry.id === input.psProjectId
                : entry.path === input.cwd || entry.id === designPaths.projectAt(input.cwd ?? ''))
          );
        if (!project) throw new Error('Local design project not found');
        const root = await resolveDesignRoot({ kind: 'project', projectId: project.id });
        if (!ps && root.path !== input.cwd && project.path !== input.cwd)
          throw new Error('Design project moved');
        if (
          ps &&
          (root.ref.kind !== 'project' ||
            root.ref.projectId !== project.id ||
            root.path !== input.cwd ||
            useDesignRegistry.getState().ui.workspaceView !== GALLERY_VIEW_ID)
        )
          throw new Error('Photoshop project is no longer active');
        closeDesignGallery();
        // A previous, unsent conversion may carry a design skill. Never mix it with a code task.
        const id = await useSessionsStore
          .getState()
          .newConversation(project.id, ps ? { forceNew: true } : undefined);
        if (!id) throw new Error('Could not create design conversation');
        // This is a user-initiated navigation, never an automatic send. Append to
        // an existing empty session's local draft rather than discarding it.
        if (input.draft)
          useSessionsStore.setState((state) => {
            const conversation = state.conversations[id];
            if (!conversation) return state;
            return {
              conversations: {
                ...state.conversations,
                [id]: { ...conversation, draftText: input.draft, draftAppend: true },
              },
            };
          });
        if (!ps && claimCanvasReveal(input.cwd))
          addSidePanelDesign({ conversationId: id, width: 'max', title: translate('tab.label') });
        updateDesignUi('navigation', { ...input, sessionId: id });
        return input;
      },
    },
  };
}
