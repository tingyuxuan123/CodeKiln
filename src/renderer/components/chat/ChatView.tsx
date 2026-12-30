import {
  agentTypeDisplayName,
  ENSO_AGENT_TYPE_KEY,
  SYSTEM_ASSISTANT_DISPLAY_NAME,
} from '@shared/builtinAgents';
import { conversationCwd } from '@shared/conversationCwd';
import { resolveChatModel, scopedDefaultModels } from '@shared/defaultModel';
import { isSameModelRef } from '@shared/modelFavorites';
import { planPhase } from '@shared/planMode';
import { projectDisplayName } from '@shared/projectName';
import { normalizeSwarmSettings } from '@shared/swarm';
import type { AttachedImage } from '@shared/types/agent';
import type { ProjectSkillPreview } from '@shared/types/assets';
import { isBuiltinToolEnabledForProject } from '@shared/types/builtinTools';
import type { AgentTypeMentionCandidate } from '@shared/types/mentions';
import { isVirtualRef, modelDisplayName } from '@shared/virtualModels';
import { Loader2 } from 'lucide-react';
import {
  type ComponentProps,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import { AgentChildOauthHost } from '@/components/agent/AgentChildOauthHost';
import { SidePanelRail } from '@/components/sidepanel/SidePanelRail';
import { SubagentSessionView } from '@/components/sidepanel/SubagentSessionView';
import { SwarmDecisionBar } from '@/components/swarm/SwarmDecisionBar';
import { addToast } from '@/components/ui/toast';
import {
  consumeDesignAttachment,
  serializeDesignAttachment,
  setDesignPromptAttachment,
  useDesignComposer,
} from '@/features/design/host/composer';
import { canPickDraftStyle, prepareDraftDesignStyle } from '@/features/design/host/draft-style';
import { DesignRoot } from '@/features/design/mounts/DesignRoot';
import { DeviceRequest } from '@/features/devices/device-request';
import { toChatMentionCandidates } from '@/hooks/useMentionSearch';
import { useSubagentDirectory } from '@/hooks/useSubagentDirectory';
import { SubagentTabContext } from '@/hooks/useSubagentProcess';
import { useI18n } from '@/i18n';
import { openSidePanelSwarm } from '@/lib/sidePanelDock';
import { hasPendingDeviceAccess } from '@/stores/deviceAccess';
import { useMaterializedProviders, useUsableProviders } from '@/stores/modelDirectory/useProviders';
import { oauthCredentialContext, useOauthCredentialStore } from '@/stores/oauthCredentials';
import { useSessionsStore } from '@/stores/sessions';
import { selectChatChrome } from '@/stores/sessions/chatChrome';
import { canSelectCoworkerTab } from '@/stores/sessions/coworkerTabPolicy';
import { selectChatCandidateConversations } from '@/stores/sessions/sidebarDirectory';
import { useSettingsStore } from '@/stores/settings';
import { flushElectronPersist } from '@/stores/settings/storage';
import { useSwarmStore } from '@/stores/swarm';
import { ApprovalBar } from './ApprovalBar';
import { ApprovalModePicker } from './ApprovalModePicker';
import { AskBar } from './AskBar';
import { ChatSessionTimeline } from './ChatSessionTimeline';
import { CollapsingToolbar } from './CollapsingToolbar';
import { Composer } from './Composer';
import { CoworkerTabs } from './CoworkerTabs';
import type { ComposerCommandPrompt } from './composerCommands';
import { insertComposerText, requestFocusComposer } from './composerMentionBridge';
import { routeComposerPayload } from './composerRouting';
import { DeliveryReviewFooter } from './DeliveryReviewFooter';
import {
  applyExecutionModePrefix,
  ExecutionModePicker,
  resolveExecutionMode,
} from './ExecutionModePicker';
import { GoalBar } from './GoalBar';
import { MarkdownLinkContext } from './Markdown';
import { MessageQueue } from './MessageQueue';
import { CHAT_COL, type MessageTimelineHandle } from './MessageTimeline';
import { ModelPicker } from './ModelPicker';
import type { ChatMentionMeta } from './mentionPickerDisplay';
import { PlanBar } from './PlanBar';
import { ProjectCodeTrustBar } from './ProjectCodeTrustBar';
import { RetryBar } from './RetryBar';
import { StatsLine } from './StatsLine';
import { SubagentInput } from './SubagentObservation';
import { resolveSessionUsageAccount } from './sessionUsageAccount';
import { dedupeSlashCommands, sessionSkillCommands } from './skillCompletion';
import { TaskBar } from './TaskBar';
import { usePinnedTodos } from './TodoBar';
import { WorktreeMissingDialog } from './WorktreeMissingDialog';
import { WorktreePicker } from './WorktreePicker';

const DesignDraftStarter = lazy(() =>
  import('@/features/design/mounts/DesignDraftStarter').then(({ DesignDraftStarter }) => ({
    default: DesignDraftStarter,
  }))
);

/** 虚拟模型最近一次实际路由到的真实模型：取最后一条成功回复记录的 model */
function lastReplyModel(
  messages: readonly { role: string; model?: string; stopReason?: string }[] | undefined
) {
  if (!messages) return undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role !== 'assistant' || !message.model) continue;
    if (message.stopReason === 'error' || message.stopReason === 'aborted') continue;
    return message.model;
  }
  return undefined;
}

/** 空会话建议：填入输入框并聚焦，由用户确认后再发送 */
const pickSuggestion = (prompt: string) => {
  if (insertComposerText(prompt)) requestFocusComposer();
};

export function ChatView({
  headerActions,
  windowDragRegion,
}: {
  headerActions?: ReactNode;
  windowDragRegion?: boolean;
}) {
  const { t } = useI18n();
  const providers = useMaterializedProviders();
  const virtualModels = useSettingsStore((state) => state.virtualModels);
  const customAgentTypes = useSettingsStore((state) => state.agentTypes);
  const defaultModel = useSettingsStore((state) => state.defaultModel);
  const projects = useSettingsStore((state) => state.projects);
  const projectGroups = useSettingsStore((state) => state.projectGroups);
  const chrome = useSessionsStore(useShallow(selectChatChrome));
  const [observation, setObservation] = useState<{ parentId: string; id: string }>();
  const openSubagentTab = useCallback((parentId: string, id: string) => {
    const state = useSessionsStore.getState();
    if (state.activeId !== parentId) return;
    if (canSelectCoworkerTab(state.conversations, parentId, id)) {
      setObservation(undefined);
      state.selectTab(parentId, id);
      return;
    }
    if (state.conversations[parentId]?.activeTabId) state.selectTab(parentId);
    setObservation({ parentId, id });
  }, []);
  // 观察页不修改 store 的发送目标；切换主会话或外部打开协作者时退出观察。
  const observedId = useSessionsStore((state) => {
    if (!observation || observation.parentId !== chrome?.id) return undefined;
    const child = state.conversations[observation.id];
    return child?.parentId === observation.parentId &&
      child.child?.parentId === observation.parentId
      ? observation.id
      : undefined;
  });
  useEffect(() => {
    if (observation && !observedId) setObservation(undefined);
  }, [observation, observedId]);
  const [draftStyleHost, setDraftStyleHost] = useState<HTMLDivElement | null>(null);
  const newDesignDraft = useSessionsStore((state) =>
    canPickDraftStyle(state.conversations[chrome?.id ?? ''])
  );
  const designAttachment = useDesignComposer((state) => state.bySession[chrome?.id ?? '']);
  const oauthSnapshot = useOauthCredentialStore((state) => state.snapshot);
  const enabledProviders = useUsableProviders();
  const candidateConversations = useSessionsStore((state) =>
    selectChatCandidateConversations(state.conversations)
  );
  const parentId = chrome?.parentId;
  const parentProjectId = chrome?.parentProjectId;
  const chatCandidates = useMemo(
    () =>
      parentId !== undefined && parentProjectId !== undefined
        ? toChatMentionCandidates(candidateConversations, parentProjectId, parentId)
        : [],
    [candidateConversations, parentId, parentProjectId]
  );
  const chatMeta = useMemo(() => {
    if (chatCandidates.length === 0) return undefined;
    const projectNameById = new Map(projects.map((entry) => [entry.id, projectDisplayName(entry)]));
    const meta = new Map<string, ChatMentionMeta>();
    for (const conversation of candidateConversations) {
      meta.set(conversation.id, {
        createdAt: conversation.createdAt,
        projectName: projectNameById.get(conversation.projectId),
        sameProject: conversation.projectId === parentProjectId,
      });
    }
    return meta;
  }, [candidateConversations, chatCandidates.length, parentProjectId, projects]);
  // 会话显式选择优先；新草稿沿 项目默认 → 分组默认 → 全局默认，不再退化到 providers 第一项。
  const conversationProject = useMemo(
    () => projects.find((entry) => entry.id === chrome?.projectId),
    [chrome?.projectId, projects]
  );
  const parentProject = useMemo(
    () => projects.find((entry) => entry.id === chrome?.parentProjectId),
    [chrome?.parentProjectId, projects]
  );
  const conversationDefaults = useMemo(
    () => scopedDefaultModels(conversationProject, projectGroups),
    [conversationProject, projectGroups]
  );
  const parentDefaults = useMemo(
    () => scopedDefaultModels(parentProject, projectGroups),
    [parentProject, projectGroups]
  );
  const modelResolution = useMemo(
    () =>
      resolveChatModel({
        defaultModel,
        ...conversationDefaults,
        lastProviderId: chrome?.lastProviderId,
        lastModelId: chrome?.lastModelId,
        providers,
        credentials: oauthCredentialContext(oauthSnapshot),
        virtualModels,
      }),
    [
      chrome?.lastModelId,
      chrome?.lastProviderId,
      conversationDefaults,
      defaultModel,
      oauthSnapshot,
      providers,
      virtualModels,
    ]
  );
  const parentModelResolution = useMemo(
    () =>
      resolveChatModel({
        defaultModel,
        ...parentDefaults,
        lastProviderId: chrome?.parentLastProviderId,
        lastModelId: chrome?.parentLastModelId,
        providers,
        credentials: oauthCredentialContext(oauthSnapshot),
        virtualModels,
      }),
    [
      defaultModel,
      oauthSnapshot,
      chrome?.parentLastModelId,
      chrome?.parentLastProviderId,
      parentDefaults,
      providers,
      virtualModels,
    ]
  );
  const parentSelectedModel =
    parentModelResolution.source === 'none'
      ? null
      : {
          providerId: parentModelResolution.providerId,
          modelId: parentModelResolution.modelId,
        };
  const provider =
    modelResolution.source === 'none'
      ? undefined
      : enabledProviders.find((entry) => entry.id === modelResolution.providerId);
  const effectiveModelId = modelResolution.source === 'none' ? '' : modelResolution.modelId;
  const selectedProviderId =
    modelResolution.source === 'none'
      ? ''
      : isVirtualRef(modelResolution)
        ? modelResolution.providerId
        : (provider?.id ?? '');
  const routedModelLabel = useSessionsStore((state) =>
    isVirtualRef(modelResolution) && chrome?.id
      ? lastReplyModel(state.conversations[chrome.id]?.messages)
      : undefined
  );
  const activeAccount = useSessionsStore(
    useShallow((state) =>
      resolveSessionUsageAccount(providers, chrome?.id ? state.conversations[chrome.id] : undefined)
    )
  );
  const modelBlockMessage =
    modelResolution.source !== 'none'
      ? null
      : modelResolution.reason === 'oauth-credentials-error'
        ? t(
            'Subscription credentials could not be loaded. Choose an API-key model or retry the credential refresh.'
          )
        : modelResolution.reason === 'oauth-credentials-loading' ||
            modelResolution.reason === 'oauth-credentials-unloaded'
          ? t('Subscription credentials are loading. Choose an API-key model or wait, then retry.')
          : enabledProviders.length > 0
            ? t(
                'Choose a model for this conversation or set a project, group, or global default before sending.'
              )
            : t(
                'No usable model is available. Configure provider credentials and enable a model first.'
              );

  const project = projects.find((p) => p.id === chrome?.projectId);
  const skillSources = useSettingsStore(
    useShallow((state) => ({
      skills: state.skills,
      plugins: state.plugins,
      disabled: state.disabledSkillKeys,
      local: state.loadLocalSkills,
      harness: state.loadHarnessAssets,
      design: state.designEnabled,
    }))
  );
  const designEnabled = useSettingsStore((state) => state.designEnabled);
  const planAvailable = useSettingsStore((state) =>
    isBuiltinToolEnabledForProject(
      state.disabledBuiltinTools,
      state.projects,
      chrome?.projectId,
      'plan'
    )
  );
  const swarmEnabled = useSettingsStore((state) => normalizeSwarmSettings(state.swarm).enabled);
  const imagePromptEnabled = useSettingsStore((state) =>
    isBuiltinToolEnabledForProject(
      state.disabledBuiltinTools,
      state.projects,
      chrome?.projectId,
      'image_generation'
    )
  );
  const [skillPreview, setSkillPreview] = useState<{
    projectId: string;
    sources: typeof skillSources;
    skills: ProjectSkillPreview[];
  }>();
  const projectId = project?.id;
  const projectKind = project?.kind;

  useEffect(() => {
    setSkillPreview(undefined);
    if (!projectId || projectKind === 'ssh') return;
    let cancelled = false;
    flushElectronPersist()
      .then(() => window.electronAPI.assets.listProjectSkills(projectId))
      .then((listed) => {
        if (!cancelled) setSkillPreview({ projectId, sources: skillSources, skills: listed });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId, projectKind, skillSources]);

  const chromeCommands = chrome?.commands;
  const slashCommands = useMemo(() => {
    if (!chromeCommands) return [];
    const goal = {
      name: '/goal',
      description: t('Set a session goal (/goal <objective> · pause · resume · clear)'),
    };
    const compact = {
      name: '/compact',
      description: t('Compact the context now (/compact [summary focus])'),
    };
    const plan = {
      name: '/plan',
      description: t('Plan mode: research read-only, then approve a plan (/plan [task] · off)'),
    };
    const preview =
      skillPreview && skillPreview.projectId === projectId && skillPreview.sources === skillSources
        ? skillPreview.skills
        : skillSources.skills.filter((skill) => skill.enabled !== false);
    return dedupeSlashCommands([
      goal,
      compact,
      ...(planAvailable ? [plan] : []),
      ...sessionSkillCommands(!!chrome?.started, chromeCommands, preview),
    ]);
  }, [t, skillSources, skillPreview, projectId, chromeCommands, chrome?.started, planAvailable]);

  const commandPrompts: ComposerCommandPrompt[] = [];
  if (chrome && !chrome.displayedParentId) {
    if (imagePromptEnabled) commandPrompts.push('image');
    if (
      project?.path &&
      (!project.kind || project.kind === 'local') &&
      !chrome.parentWorktreeMissing &&
      typeof window.electronAPI.extensionPlugins?.createAuthoringDraft === 'function'
    ) {
      commandPrompts.push('plugin');
    }
  }

  const timelineRef = useRef<MessageTimelineHandle>(null);
  const planning =
    !chrome?.displayedParentId &&
    ['planning', 'awaiting_review'].includes(planPhase(chrome?.planState));
  const running = chrome?.status === 'running';
  const busy = chrome?.busy === true;
  const toolCwd =
    project && chrome
      ? (conversationCwd({
          kind: project.kind,
          canonicalPath: project.path,
          conversationId: chrome.parentId,
          worktreePath: chrome.parentWorktreePath,
        }) ?? undefined)
      : undefined;
  const designStarterAvailable =
    designEnabled && project?.kind !== 'ssh' && toolCwd && newDesignDraft;
  const capabilityApprovals = useMemo(
    () =>
      (chrome?.pendingCapabilityAsks ?? []).map((request) => ({
        requestId: request.requestId,
        tool: request.capabilityId,
        kind: 'mcp' as const,
        summary: request.summary,
      })),
    [chrome?.pendingCapabilityAsks]
  );

  const activateParent = useCallback(() => {
    if (
      chrome &&
      !chrome.parentStarted &&
      chrome.parentSessionFile &&
      !chrome.parentWorktreeMissing &&
      chrome.parentStatus !== 'failed'
    ) {
      void useSessionsStore.getState().resumeConversation(chrome.parentId);
    }
  }, [chrome]);

  useEffect(() => {
    const error = chrome?.compactionError;
    if (!error || !chrome) return;
    addToast({ type: 'error', title: t('Compaction failed'), description: error });
    useSessionsStore.getState().clearCompactionError(chrome.id);
  }, [chrome, t]);

  const swarmView = useSwarmStore((s) =>
    chrome && !chrome.displayedParentId ? (s.viewByConversation[chrome.id] ?? null) : null
  );
  const swarmLive = Boolean(
    swarmView &&
      (swarmView.phase === 'running' ||
        swarmView.phase === 'paused' ||
        swarmView.phase === 'ending')
  );
  const swarmAvailable = swarmEnabled && project?.kind !== 'ssh';
  const swarmSelected = swarmAvailable && chrome?.swarmMode === true;
  const executionMode = resolveExecutionMode({
    planActive: Boolean(chrome?.planState?.active),
    swarmSelected,
    swarmPhase: swarmView?.phase ?? null,
  });
  const activeSwarmWorkers = swarmView ? swarmView.workers.filter((w) => !w.retired).length : 0;
  const swarmMentionWorkers = useMemo(() => {
    if (!swarmView || (swarmView.phase !== 'running' && swarmView.phase !== 'paused')) {
      return undefined;
    }
    const live = swarmView.workers
      .filter((w) => !w.retired)
      .map((w) => ({
        swarmId: swarmView.swarmId,
        name: w.name,
        colorIndex: w.colorIndex,
        activity: w.state.kind,
        title: w.title,
      }));
    return live.length > 0 ? live : undefined;
  }, [swarmView]);

  if (!chrome) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-1 bg-background text-center">
        <p className="text-lg font-medium">CodeKiln</p>
        <p className="text-sm text-muted-foreground">
          {t('Create or select a project to start a conversation')}
        </p>
        {projects.find((entry) => entry.kind === 'scratch') && (
          <>
            <button
              type="button"
              className="mt-3 rounded-md bg-brand px-4 py-2 text-sm text-white hover:opacity-90"
              onClick={() => {
                const scratch = projects.find((entry) => entry.kind === 'scratch');
                if (scratch) void useSessionsStore.getState().newConversation(scratch.id);
              }}
            >
              {t('Start a temporary chat')}
            </button>
            <p className="mt-1 text-xs text-muted-foreground">
              {t('Temporary chats are kept until you delete them.')}
            </p>
          </>
        )}
      </div>
    );
  }

  const tabs = (
    <CoworkerTabs
      key={chrome.parentId}
      parentId={chrome.parentId}
      displayedId={observedId ?? chrome.id}
      onObserve={(id) => (id ? openSubagentTab(chrome.parentId, id) : setObservation(undefined))}
      windowDragRegion={windowDragRegion}
      trailing={
        headerActions ? (
          <div className="flex min-w-0 shrink-0 items-center gap-1.5">{headerActions}</div>
        ) : undefined
      }
    />
  );
  if (observedId) {
    return (
      <div data-slot="chat-view" className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {tabs}
        <div className="relative min-h-0 min-w-0 flex-1">
          <SidePanelRail />
          <SubagentSessionView
            key={observedId}
            parentConversationId={chrome.parentId}
            childConversationId={observedId}
            visible
            inTab
          />
        </div>
      </div>
    );
  }

  const sendMessage = async (text: string, images?: AttachedImage[], review = false) => {
    if (!project) return 'conversation workspace is unavailable';
    timelineRef.current?.scrollToBottom();
    return useSessionsStore.getState().send(
      text,
      {
        providerId: selectedProviderId,
        modelId: effectiveModelId,
        cwd: project.path,
      },
      images,
      chrome.id,
      review ? chrome.deliveryReview : undefined
    );
  };

  return (
    <div data-slot="chat-view" className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      {tabs}
      <WorktreeMissingDialog conversationId={chrome.parentId} />
      <div data-slot="chat-stage" className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <SidePanelRail />
        <SubagentTabContext.Provider value={chrome.displayedParentId ? null : openSubagentTab}>
          <ChatSessionTimeline
            conversationId={chrome.id}
            cwd={toolCwd}
            afterReply={
              chrome.deliveryReview && !chrome.displayedParentId ? (
                <DeliveryReviewFooter
                  key={chrome.deliveryReview.turnId}
                  conversationId={chrome.id}
                  onContinue={
                    project && selectedProviderId && effectiveModelId
                      ? (text) => sendMessage(text, undefined, true)
                      : undefined
                  }
                />
              ) : undefined
            }
            emptyViewRef={designStarterAvailable ? setDraftStyleHost : undefined}
            emptyTitle={
              project?.kind === 'scratch'
                ? t('Temporary chats')
                : project
                  ? projectDisplayName(project)
                  : 'CodeKiln'
            }
            onSuggestion={project && !chrome.displayedParentId ? pickSuggestion : undefined}
            timelineRef={timelineRef}
          />
        </SubagentTabContext.Provider>

        {/* 第二列对齐时间线的 scroll-stable 槽，容器查询仍按整栏宽度判断断点。 */}
        <div
          data-slot="chat-composer-dock"
          className="@container grid shrink-0 grid-cols-[minmax(0,1fr)_var(--scrollbar-size)] pt-[4px] pb-[12px]"
        >
          <div className={CHAT_COL}>
            {project &&
              project.kind !== 'ssh' &&
              project.kind !== 'scratch' &&
              !chrome.displayedParentId && (
                <ProjectCodeTrustBar projectId={project.id} conversationId={chrome.id} />
              )}
            {chrome.retry && (
              <RetryBar
                retry={chrome.retry}
                onCancel={() => void window.electronAPI.agent.abortRetry(chrome.id)}
              />
            )}
            {(chrome.rewinding || chrome.restoringFiles) && (
              <div
                role="status"
                className="mb-[6px] flex items-center gap-2 rounded-[6px] border border-border/70 px-[12px] py-[6px] text-[calc(12rem/14)] text-muted-foreground"
              >
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                <span>
                  {chrome.restoringFiles && !chrome.rewinding
                    ? t('Restoring files…')
                    : chrome.restoringFiles
                      ? t('Rewinding conversation and files…')
                      : t('Rewinding…')}
                </span>
              </div>
            )}
            <MarkdownLinkContext.Provider
              value={{
                conversationId: chrome.id,
                projectId: chrome.projectId,
                ...(toolCwd ? { cwd: toolCwd } : {}),
              }}
            >
              <PinnedTodoHost
                key={chrome.id}
                agentsInTabs={!chrome.displayedParentId}
                sessionId={chrome.id}
                tasks={chrome.backgroundTasks ?? []}
                subagents={chrome.subagents ?? []}
                cwd={toolCwd}
              />
            </MarkdownLinkContext.Provider>
            <DeviceRequest sessionId={chrome.id} surface="chat" />
            <ApprovalBar
              key={capabilityApprovals[0]?.requestId ?? 'no-capability-approval'}
              approvals={capabilityApprovals}
              allowSession={false}
              onRespond={(requestId, decision) => {
                if (decision === 'allowSession') return;
                void useSessionsStore
                  .getState()
                  .respondCapabilityAsk(chrome.id, requestId, decision);
              }}
            />
            <ApprovalBar
              approvals={chrome.pendingApprovals ?? []}
              allowSession={chrome.childLockedProfileId === undefined}
              onRespond={(requestId, decision) =>
                void window.electronAPI.agent.respondApproval(chrome.id, requestId, decision)
              }
            />
            <AskBar
              asks={chrome.pendingAsks ?? []}
              onAnswer={(requestId, answer) =>
                void window.electronAPI.agent.respondAsk(chrome.id, requestId, answer)
              }
            />
            {chrome.activeOauthAsk && (
              <AgentChildOauthHost
                key={chrome.activeOauthAsk.requestId}
                request={chrome.activeOauthAsk}
                conversationId={chrome.id}
              />
            )}
            {!chrome.displayedParentId && (
              <PlanBar
                conversationId={chrome.id}
                planState={chrome.planState}
                approvalMode={chrome.approvalMode ?? 'full'}
              />
            )}
            {!chrome.displayedParentId && swarmView && (
              <SwarmDecisionBar
                conversationId={chrome.id}
                view={swarmView}
                onOpenPanel={() => openSidePanelSwarm(chrome.id)}
              />
            )}
            <MessageQueue conversationId={chrome.id} queued={chrome.queuedMessages ?? []} />
            {chrome.goal && <GoalBar conversationId={chrome.id} goal={chrome.goal} />}
            {!chrome.displayedParentId && modelBlockMessage && (
              <div
                role="status"
                className="rounded-md border border-dashed px-3 py-2 text-muted-foreground text-[calc(11rem/14)]"
              >
                {modelBlockMessage}
              </div>
            )}
            <ChatInput
              parentId={chrome.displayedParentId}
              designStyle={
                designStarterAvailable
                  ? {
                      canSend: Boolean(selectedProviderId && effectiveModelId),
                      render: (props) =>
                        draftStyleHost &&
                        createPortal(
                          <DesignRoot>
                            <Suspense>
                              <DesignDraftStarter key={chrome.id} cwd={toolCwd} {...props} />
                            </Suspense>
                          </DesignRoot>,
                          draftStyleHost
                        ),
                      prepare: (id, current) => prepareDraftDesignStyle(chrome.id, id, current),
                    }
                  : undefined
              }
              attachment={
                designAttachment
                  ? {
                      label: designAttachment.label,
                      text: serializeDesignAttachment(designAttachment),
                      onRemove: () => {
                        try {
                          setDesignPromptAttachment(chrome.id, null);
                        } catch (error) {
                          addToast({ type: 'warning', description: String(error) });
                        }
                      },
                      onConsumed: () => consumeDesignAttachment(chrome.id),
                    }
                  : undefined
              }
              cwd={toolCwd}
              chatCandidates={chatCandidates}
              chatMeta={chatMeta}
              swarmWorkers={swarmMentionWorkers}
              commands={slashCommands}
              commandPrompts={commandPrompts}
              running={running}
              busy={busy}
              deviceAccessSessionId={chrome.id}
              locked={
                (chrome.pendingApprovals ?? []).length > 0 ||
                capabilityApprovals.length > 0 ||
                Boolean(chrome.rewinding || chrome.restoringFiles) ||
                chrome.coworkerModelControl === 'pending'
              }
              focusKey={chrome.id}
              presetId={chrome.presetId ?? 'default'}
              planMode={planning}
              savePastedText={
                project?.kind === 'ssh'
                  ? undefined
                  : (text) =>
                      window.electronAPI.files.savePastedText({ conversationId: chrome.id, text })
              }
              placeholder={
                planning
                  ? t('Describe the task — a plan comes first')
                  : executionMode === 'swarm' && !swarmLive
                    ? t('Describe the task — Swarm will split it across workers')
                    : undefined
              }
              injectedDraft={chrome.draftText}
              injectedImages={chrome.draftImages}
              injectedDraftAppend={chrome.draftAppend}
              onDraftConsumed={() => useSessionsStore.getState().clearDraft(chrome.id)}
              queuedCount={chrome.queuedMessages?.length ?? 0}
              onSteerQueued={() => {
                if (!hasPendingDeviceAccess(chrome.id))
                  useSessionsStore.getState().steerQueued(chrome.id);
              }}
              initialRecipient={
                chrome.prefillAgentTypeKey === ENSO_AGENT_TYPE_KEY
                  ? ENSO_PREFILL_CANDIDATE
                  : undefined
              }
              onInitialRecipientConsumed={() =>
                useSessionsStore.getState().clearAgentPrefill(chrome.id)
              }
              toolbar={
                <>
                  {!chrome.displayedParentId && (
                    <>
                      {/* 放不下时按 rank 逐个收成图标，再逐个收进「…」：审批 → 工作区 → 计划 */}
                      <CollapsingToolbar
                        items={[
                          {
                            id: 'worktree',
                            rank: 2,
                            render: (compact) => (
                              <WorktreePicker compact={compact} conversationId={chrome.id} />
                            ),
                          },
                          ...(planAvailable ||
                          chrome.planState?.active ||
                          swarmAvailable ||
                          swarmLive
                            ? [
                                {
                                  id: 'mode',
                                  rank: 3,
                                  render: (compact: boolean) => (
                                    <ExecutionModePicker
                                      compact={compact}
                                      mode={executionMode}
                                      planAvailable={planAvailable}
                                      swarmAvailable={swarmAvailable}
                                      swarmLive={swarmLive}
                                      swarmRunning={swarmView?.phase === 'running'}
                                      activeWorkers={activeSwarmWorkers}
                                      onOpenHive={() => openSidePanelSwarm(chrome.id)}
                                      onSelect={(mode) =>
                                        useSessionsStore
                                          .getState()
                                          .setExecutionMode(chrome.id, mode)
                                      }
                                    />
                                  ),
                                },
                              ]
                            : []),
                          {
                            id: 'approval',
                            rank: 1,
                            render: (compact) => (
                              <ApprovalModePicker
                                compact={compact}
                                mode={chrome.approvalMode ?? 'full'}
                                onSelect={(mode) =>
                                  useSessionsStore.getState().setApprovalMode(chrome.id, mode)
                                }
                              />
                            ),
                          },
                        ]}
                      />
                      <div
                        className="ml-auto min-w-0 max-w-full shrink [&_[data-model-picker=trigger]]:max-w-full"
                        data-slot="composer-model"
                      >
                        <ModelPicker
                          listenHotkey
                          providers={enabledProviders}
                          virtualModels={virtualModels}
                          routedModelLabel={routedModelLabel}
                          activeAccount={activeAccount}
                          providerId={selectedProviderId}
                          modelId={effectiveModelId}
                          fastMode={
                            !!chrome.fastModeModel &&
                            isSameModelRef(chrome.fastModeModel, {
                              providerId: selectedProviderId,
                              modelId: effectiveModelId,
                            })
                          }
                          onFastModeChange={(enabled) =>
                            useSessionsStore.getState().setFastMode(chrome.id, enabled)
                          }
                          reasoningEnabled={chrome.reasoningEnabled ?? false}
                          thinkingLevel={chrome.thinkingLevel ?? 'medium'}
                          onSelectWithCapabilities={(pid, mid, capability) =>
                            useSessionsStore.getState().setModel(chrome.id, pid, mid, capability)
                          }
                          onReasoningChange={(enabled) =>
                            useSessionsStore.getState().setReasoning(chrome.id, enabled)
                          }
                          onThinkingChange={(level) =>
                            useSessionsStore.getState().setThinking(chrome.id, level)
                          }
                          onReasoningNormalize={(enabled) =>
                            useSessionsStore
                              .getState()
                              .setReasoning(chrome.id, enabled, 'normalize')
                          }
                          onThinkingNormalize={(level) =>
                            useSessionsStore.getState().setThinking(chrome.id, level, 'normalize')
                          }
                        />
                      </div>
                    </>
                  )}
                  {chrome.displayedParentId && (
                    <>
                      <span className="min-w-0 truncate text-[calc(11rem/14)] text-muted-foreground">
                        {chrome.agentType
                          ? agentTypeDisplayName(chrome.agentType, customAgentTypes)
                          : 'coworker'}
                        {chrome.coworkerModelControl !== 'ready' && chrome.lastModelId
                          ? ` · ${modelDisplayName(virtualModels, chrome.lastModelId)}`
                          : ''}
                      </span>
                      {chrome.coworkerModelControl === 'ready' && (
                        <div
                          className="ml-auto min-w-0 max-w-full shrink [&_[data-model-picker=trigger]]:max-w-full"
                          data-slot="composer-model"
                        >
                          <ModelPicker
                            listenHotkey
                            providers={enabledProviders}
                            virtualModels={virtualModels}
                            providerId={chrome.lastProviderId ?? ''}
                            modelId={chrome.lastModelId ?? ''}
                            reasoningEnabled={false}
                            thinkingLevel="medium"
                            showReasoningControls={false}
                            onSelect={(pid, mid) =>
                              void useSessionsStore.getState().setCoworkerModel(chrome.id, pid, mid)
                            }
                            onReasoningChange={ignoreCoworkerReasoningChange}
                            onThinkingChange={ignoreCoworkerReasoningChange}
                          />
                        </div>
                      )}
                      {chrome.coworkerModelControl !== 'hidden' &&
                        chrome.coworkerModelControl !== 'ready' && (
                          <span
                            className="ml-auto min-w-0 truncate text-[calc(11rem/14)] text-muted-foreground"
                            role="status"
                          >
                            {chrome.coworkerModelControl === 'pending'
                              ? t('Switching model…')
                              : chrome.coworkerModelControl === 'busy'
                                ? t('Model can be changed when the coworker is idle.')
                                : t('Model selection is unavailable.')}
                          </span>
                        )}
                    </>
                  )}
                </>
              }
              onActivate={activateParent}
              onSend={async (payload) => {
                // 恢复会话时偏好可能先于蜂群视图就绪。不要把尚未读到当作已结束。
                if (
                  swarmSelected &&
                  chrome.sessionFile &&
                  !payload.recipient &&
                  !useSwarmStore.getState().loadedConversations[chrome.id]
                ) {
                  await useSwarmStore.getState().loadConversation(chrome.id);
                  const current = selectChatChrome(useSessionsStore.getState());
                  if (
                    current?.id !== chrome.id ||
                    !current.swarmMode ||
                    current.planState?.active !== chrome.planState?.active
                  )
                    return false;
                  if (!useSwarmStore.getState().loadedConversations[chrome.id]) {
                    addToast({
                      type: 'error',
                      title: t('Could not check Swarm status. Your draft was kept.'),
                    });
                    return false;
                  }
                }
                if (hasPendingDeviceAccess(chrome.id)) return false;
                const view = !chrome.displayedParentId
                  ? useSwarmStore.getState().viewByConversation[chrome.id]
                  : null;
                if (!view && payload.swarmRecipient && !payload.recipient) {
                  addToast({ type: 'warning', title: t('This worker is no longer available.') });
                  return false;
                }
                let accepted = Promise.resolve(false);
                routeComposerPayload(payload, {
                  swarm: view
                    ? {
                        swarmId: view.swarmId,
                        phase: view.phase,
                        workers: view.workers,
                        reject: (reason) => {
                          const messages = {
                            paused: 'Resume Swarm before messaging a worker.',
                            images: 'Remove images before messaging a worker.',
                            empty: 'Add a message after the worker name.',
                            unavailable: 'This worker is no longer available.',
                          };
                          addToast({ type: 'warning', title: t(messages[reason]) });
                        },
                        directMessage: (worker, text) => {
                          accepted = window.electronAPI.swarm
                            .directMessage(chrome.id, worker, text, view.swarmId)
                            .catch(() => null)
                            .then((result) => {
                              if (result?.ok) return true;
                              addToast({
                                type: 'error',
                                title: t('Could not send the message to the worker.'),
                                description: result?.error,
                              });
                              return false;
                            });
                        },
                      }
                    : undefined,
                  dispatchAgent: (typeKey, task) => {
                    accepted = useSessionsStore
                      .getState()
                      .dispatchAgent(typeKey, task, parentSelectedModel)
                      .then((result) => result.accepted);
                  },
                  sendCoding: (text, images) => {
                    if (!project) return;
                    if (!chrome.displayedParentId && (!selectedProviderId || !effectiveModelId))
                      return;
                    const outgoing = swarmSelected
                      ? applyExecutionModePrefix(
                          text,
                          executionMode,
                          Boolean(view && view.phase !== 'ended')
                        )
                      : text;
                    accepted = sendMessage(outgoing, images).then((error) => !error);
                  },
                });
                return accepted;
              }}
              onAbort={() => void useSessionsStore.getState().abort()}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
// 待办随消息更新，订阅留在任务条内，避免正文流穿透 selectChatChrome。
function PinnedTodoHost(props: Omit<ComponentProps<typeof TaskBar>, 'todos'>) {
  const todos = usePinnedTodos(props.sessionId);
  return <TaskBar {...props} todos={todos} />;
}

function ChatInput({
  parentId,
  ...props
}: ComponentProps<typeof Composer> & { parentId?: string; focusKey: string }) {
  const input = (
    <>
      <Composer {...props} />
      <StatsLine conversationId={props.focusKey} />
    </>
  );
  if (!parentId) return input;
  return (
    <CoworkerInput key={props.focusKey} parentId={parentId} id={props.focusKey}>
      {input}
    </CoworkerInput>
  );
}

function CoworkerInput({
  parentId,
  id,
  children,
}: {
  parentId: string;
  id: string;
  children: ReactNode;
}) {
  const entry = useSubagentDirectory(parentId, false).find(
    (item) => item.childConversationId === id
  );
  // 老会话没有 typed child 目录，沿用其原有输入路径。
  return entry ? <SubagentInput entry={entry}>{children}</SubagentInput> : children;
}

const ignoreCoworkerReasoningChange = () => {};

const ENSO_PREFILL_CANDIDATE: AgentTypeMentionCandidate = {
  kind: 'agent-type',
  id: ENSO_AGENT_TYPE_KEY,
  typeKey: ENSO_AGENT_TYPE_KEY,
  label: SYSTEM_ASSISTANT_DISPLAY_NAME,
  displayName: SYSTEM_ASSISTANT_DISPLAY_NAME,
  description: 'CodeKiln system agent for product capabilities and team setup',
  source: 'system',
  locked: true,
  canDisable: false,
  canEdit: false,
};
