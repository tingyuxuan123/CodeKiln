import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseBrowserActInterruption } from '@shared/browser/actionReceipt';
import { withBuiltinBrowserTarget, withExternalBrowserTarget } from '@shared/browser/targetReceipt';
import {
  type ChildSessionIdentity,
  DESIGNER_AGENT_TYPE_KEY,
  isSameChildSessionIdentity,
  type SessionIdentity,
  TESTER_AGENT_TYPE_KEY,
} from '@shared/builtinAgents';
import { conversationCwd } from '@shared/conversationCwd';
import { DEVICE_TOOL_NAMES } from '@shared/device-agent';
import { DEVICE_TOOLS_BUILTIN_ID, type DeviceToolAnswer } from '@shared/device-tools';
import type { PluginBrowserBridgeInput } from '@shared/extensionPlugins/browserBridge';
import { resolveSshTarget } from '@shared/ssh';
import {
  normalizeSwarmSettings,
  parseSwarmThinking,
  resolveSwarmRoleDefaultModel,
  swarmLimitsFromSettings,
} from '@shared/swarm';
import {
  IPC_CHANNELS,
  projectDisabledBuiltinTools,
  resolveDisabledBuiltinTools,
} from '@shared/types';
import type {
  AgentActionResult,
  AgentControlContext,
  AgentControlToolResponse,
  AgentRemoteConfig,
  AgentSpawnRequest,
  AgentWorkerEvent,
  ApprovalMode,
  AttachedImage,
  BrowserOp,
  ChildHistoryResult,
  ConversationReloadResult,
  McpStatusPush,
  ParentHistoryTailResult,
  RendererAgentEvent,
  SpawnModelConfig,
  ThinkingLevel,
} from '@shared/types/agent';
import {
  APPROVAL_MODES,
  CHROME_COMPANION_BROWSER_TOOLS,
  isDeliveryId,
  isSessionModelReasoning,
  parseAgentCommand,
  parseConversationAuthorityRequest,
  parseCreateConversationAuthorityRequest,
  parseModelRef,
  parseTitleSummaryInput,
  parseUpdateConversationSelectionRequest,
  STALE_SESSION_ERROR,
  THINKING_LEVELS,
} from '@shared/types/agent';
import { DESIGNER_AGENT_NAME, TESTER_AGENT_NAME } from '@shared/types/assets';
import { effectiveSubagentAllowedModes } from '@shared/types/builtinTools';
import { type DesignHookEvent, designToolTimeoutMs } from '@shared/types/design';
import type { TurnDiffResult } from '@shared/types/fileChanges';
import {
  parseAgentDispatchRequest,
  parseParentModelSelectionRequest,
  parseParentSourceBindingRequest,
} from '@shared/types/mentions';
import type { PairCreatedSession } from '@shared/types/pair';
import { app, BrowserWindow, ipcMain, powerMonitor, type WebContents, webContents } from 'electron';
import { deviceToolCall } from '../../agent-host/devices/main';
import { ActiveConversationRegistry } from '../services/activeConversationRegistry';
import { AgentDispatchService } from '../services/agentDispatchService';
import {
  abortRetrySession,
  abortSession,
  agentTypeRegistrySnapshot,
  appendSessionCustomEntry,
  appendSwarmEvents,
  backgroundForegroundTool,
  compactSession,
  completeText,
  configuredSubagentDispatchModels,
  dismissChildSession,
  dismissCoworkerSession,
  forgetParentToolProfile,
  forgetUnsentParentSpawn,
  forkSession,
  getSessionApprovalMode,
  isAgentWorkerReady,
  isBrowserSessionToolEnabled,
  isDesignSessionToolEnabled,
  isImageGenerationSessionEnabled,
  pluginHostMcpServers,
  promptChildSession,
  promptSession,
  readSettingsState,
  registerPluginSessionBridge,
  releaseParentSession,
  reloadSession,
  requestSnapshot,
  resolveAgentTypeSpawnConfig,
  resolveModelSelection,
  resolveSubagentModelSelection,
  respondApproval,
  respondAsk,
  resumeCoworkerSession,
  retrySession,
  rewindSession,
  sendAgentCommand,
  sendBrowserResultToSession,
  sendComputerResultToSession,
  sendDesignResultToSession,
  sendPluginInterceptResultToSession,
  sendPluginToolProgressToSession,
  sendPluginToolResultToSession,
  sendSwarmControlResult,
  setAgentEventListener,
  setBrowserCancellationListener,
  setDesignSettingsListener,
  setPinnedSessions,
  setSessionApprovalMode,
  setSessionFastMode,
  setSessionModel,
  setSessionReasoning,
  setSessionThinking,
  spawnChildSession,
  spawnSession,
  steerSession,
  stopBackgroundTask,
  stopSubagent,
  summarizeConversationTitle,
  syncSwarmGates,
  withdrawSteer,
} from '../services/agentHost';
import { validateAgentRun } from '../services/agentRunValidation';
import { AgentService } from '../services/agentService';
import { pickBrowserFileRoot, setBrowserFileRootResolver } from '../services/browserFileRoot';
import { browserHost } from '../services/browserHost';
import { chatModelsRoot } from '../services/chatModels';
import { readChildHistory as readPersistedChildHistory } from '../services/childHistory';
import {
  clearChromeCompanionSession,
  configureChromeCompanionAgent,
  forwardChromeCompanionAgentEvent,
  invokeChromeCompanionBrowser,
  isChromeCompanionSession,
} from '../services/chromeCompanion';
import { collectCompanionModels } from '../services/chromeCompanion/models';
import { computerHost } from '../services/computerHost';
import { reloadConversation } from '../services/conversationReload';
import { getDesignToolBroker } from '../services/design';
import { deviceHost } from '../services/deviceHost';
import {
  bindDeviceToolMain,
  destroyDeviceAccessSession,
  deviceToolGateway,
} from '../services/deviceTools';
import { getExtensionPlugins } from '../services/extensionPlugins';
import type { McpTarget } from '../services/extensionPlugins/gate';
import { PluginMcpRequests } from '../services/extensionPlugins/mcpRequests';
import { observePluginPlanEvent, PluginPlanStates } from '../services/extensionPlugins/planPolicy';
import { SessionStateTracker } from '../services/extensionPlugins/sessionState';
import { listAllSessions, listProjectSessions } from '../services/extensionPlugins/sessions';
import { searchFiles } from '../services/fileSearch';
import { HumanRequestTimeouts } from '../services/humanRequestTimeouts';
import { independentImageProvider } from '../services/imageGeneration/providerHost';
import { generateImage } from '../services/imageGeneration/service';
import { ImageGenerationBridge } from '../services/imageGenerationBridge';
import { resolveImageProvider } from '../services/imageGenerationConfig';
import { resolveLegacyDispatchedHistoryFile } from '../services/legacyDispatchedHistory';
import { createLocalComplete } from '../services/llama/chat';
import {
  localChatModelPathIfReady,
  REMOTE_CHAT_MODEL_ID,
  resolveChatModelSpec,
  voiceCorrectionModelIdFromSettings,
} from '../services/llama/chatModels';
import { clearMcpStatuses, recordMcpStatus } from '../services/mcpStatusCache';
import { getModelDirectorySnapshot } from '../services/modelDirectory';
import { setNativePluginResources } from '../services/nativePluginResources';
import { maybeNotify, setViewedSession } from '../services/notifications';
import { readStoredOauthCredentialKeys } from '../services/oauthProviders';
import {
  adoptPairSessionHeadless,
  configurePairSessionHost,
  forgetPendingPairSession,
  handlePairHeadlessAgentEvent,
  isPairHeadless,
} from '../services/pairSessionHost';
import {
  createPluginBrowserBridge,
  type PluginBrowserInspectInput,
  type PluginBrowserRunInput,
} from '../services/pluginBrowserBridge';
import { forwardAgentEvent } from '../services/remoteHost';
import {
  finishRemoteSessionStage,
  getRemoteWhitelist,
  hasRemoteSessionProjection,
  stageRemoteSession,
} from '../services/remoteHost/catalog';
import { RpcError, setRemoteAgentBridge } from '../services/remoteHost/rpc';
import { remoteCandidates } from '../services/remoteModels';
import { resolveScratchWorkspace } from '../services/scratchWorkspace';
import { removeConversationSessionFiles } from '../services/sessionFileCleanup';
import {
  projectParentHistoryPage,
  projectParentHistoryTail,
  resolveParentHistoryFile,
} from '../services/sessionHistoryTail';
import {
  importExternalSession,
  listExternalSessions,
  readExternalSession,
} from '../services/sessionImport';
import { setSessionMuteOverride } from '../services/sessionMuteGate';
import { SourceAuthorityRegistry } from '../services/sourceAuthorityRegistry';
import { setSpeechCorrector } from '../services/speech/service';
import { buildCorrectionRequest } from '../services/speech/text';
import { getSshConnectionStore } from '../services/sshConnectionStore';
import { SubagentProgressPush } from '../services/subagentProgressPush';
import { SwarmService } from '../services/swarmService';
import { readSwarmEventsFromJsonl } from '../services/swarmSessionReader';
import { titleModelCandidates } from '../services/titleSummary';
import { parseTurnDiffRequest, readTurnDiff } from '../services/turnDiff';
import { ingestSessionJsonl } from '../services/usage/ledgerStore';
import { resolveSystemGit, WorkingCopyService } from '../services/workingCopy';
import { getWindowWebContents, sendToAllWindows } from '../windows/createAppWindow';
import { isMainWebContents } from '../windows/MainWindow';
import { agentSessionIndex, capabilityGateway, handleCapabilityInvoke } from './capabilities';
import { isDeviceSender, registerDeviceAccessHandlers } from './deviceHost';
import { requestRemoteRendererAction } from './remoteRenderer';
import { patchConversationsState, readSettings, readSshTimeoutSeconds } from './settings';
import { bindSwarmService, broadcastSwarmEvent } from './swarm';
import {
  removeRegisteredWorktree,
  sessionWorktree,
  sessionWorktreeBusy,
  shareSessionWorktree,
} from './worktree';

const pendingWorktreeForks = new Map<
  string,
  { identity: SessionIdentity; worktree: ReturnType<typeof sessionWorktree> }
>();
function discardForkWorktree(conversationId: string): void {
  const pending = pendingWorktreeForks.get(conversationId);
  pendingWorktreeForks.delete(conversationId);
  if (!pending?.worktree) return;
  void removeRegisteredWorktree(conversationId, pending.worktree).catch((error) => {
    console.warn('[worktree] failed to remove fork binding', error);
  });
}

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const isValidImages = (value: unknown): value is { data: string; mimeType: string }[] | undefined =>
  value === undefined ||
  (Array.isArray(value) &&
    value.every(
      (image) =>
        image &&
        typeof image === 'object' &&
        typeof (image as Record<string, unknown>).data === 'string' &&
        typeof (image as Record<string, unknown>).mimeType === 'string'
    ));

const isValidMessageInput = (sessionId: unknown, text: unknown, images: unknown): boolean =>
  isNonEmptyString(sessionId) &&
  typeof text === 'string' &&
  isValidImages(images) &&
  (text.length > 0 || (Array.isArray(images) && images.length > 0));

let dispatchService: AgentDispatchService | null = null;
let agentService: AgentService | null = null;
let swarmService: SwarmService | null = null;
const pendingAgentControl = new Map<string, AbortController>();
const pendingComputer = new Map<string, AbortController>();
const pendingDeviceTools = new Map<
  string,
  { identity: SessionIdentity; controller: AbortController }
>();
const deviceRequestKey = (identity: SessionIdentity, requestId: string) =>
  JSON.stringify([identity.sessionId, identity.generation, requestId]);
// A turn can still own a native device after its last IPC call has finished.
const deviceTurns = new Map<string, string>();
let deviceRequestsDisposed = false;

function cancelDeviceRequests(sessionId?: string, generation?: string): void {
  for (const [key, { identity, controller }] of pendingDeviceTools) {
    if (sessionId !== undefined && identity.sessionId !== sessionId) continue;
    if (generation !== undefined && identity.generation !== generation) continue;
    pendingDeviceTools.delete(key);
    controller.abort();
  }
  for (const [id, ownerGeneration] of deviceTurns) {
    if (sessionId !== undefined && sessionId !== id) continue;
    if (generation !== undefined && generation !== ownerGeneration) continue;
    deviceTurns.delete(id);
    deviceToolGateway.turnEnded(id);
    // post() never starts a host just to report cleanup.
    deviceHost.post({ type: 'device-host:turn-ended', sessionId: id });
  }
}

function destroyDeviceSession(sessionId: string): void {
  cancelDeviceRequests(sessionId);
  destroyDeviceAccessSession(sessionId);
  deviceHost.post({ type: 'device-host:sessions-ended', sessionIds: [sessionId] });
}

export function disposeDeviceRequests(): void {
  deviceRequestsDisposed = true;
  cancelDeviceRequests();
}
const pendingPluginTools = new Map<
  string,
  { identity: SessionIdentity; root: SessionIdentity; controller: AbortController }
>();
const pluginSessionStates = new SessionStateTracker();
interface PendingBrowser {
  identity: SessionIdentity | ChildSessionIdentity;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
}
type PendingBrowserRequest = PendingBrowser & { batch: boolean };
const pendingBrowser = new Map<string, PendingBrowserRequest>();
const seenBrowserRequests = new Map<string, string>();
const pendingDesign = new Map<string, PendingBrowser>();
const seenDesignRequests = new Set<string>();
const endedBrowserGenerations = new Set<string>();
const pausedBrowserGenerations = new Set<string>();
const browserGenerationKey = (identity: SessionIdentity) =>
  JSON.stringify([identity.sessionId, identity.generation]);

function sameBrowserIdentity(
  left: SessionIdentity | ChildSessionIdentity,
  right: SessionIdentity | ChildSessionIdentity
): boolean {
  if (left.sessionId !== right.sessionId || left.generation !== right.generation) return false;
  if ('parent' in left) return 'parent' in right && isSameChildSessionIdentity(left, right);
  return !('parent' in right);
}

function currentBrowserIdentity(
  identity: SessionIdentity | ChildSessionIdentity,
  allowPaused = false
): boolean {
  const companion = companionSessions.get(identity.sessionId);
  if (companion)
    return (
      companion.active &&
      !companion.closing &&
      sameBrowserIdentity(companion.identity, identity) &&
      isChromeCompanionSession(identity.sessionId) &&
      (allowPaused || !pausedBrowserGenerations.has(browserGenerationKey(identity)))
    );
  const current = agentSessionIndex.currentIdentity(identity.sessionId);
  if (
    !current ||
    !sameBrowserIdentity(current, identity) ||
    !agentSessionIndex.isAlive(identity.sessionId) ||
    endedBrowserGenerations.has(browserGenerationKey(identity)) ||
    (!allowPaused && pausedBrowserGenerations.has(browserGenerationKey(identity)))
  )
    return false;
  if ('parent' in identity) {
    const parent = agentSessionIndex.currentIdentity(identity.parent.sessionId);
    return (
      !!parent &&
      sameBrowserIdentity(parent, identity.parent) &&
      agentSessionIndex.isAlive(parent.sessionId) &&
      !endedBrowserGenerations.has(browserGenerationKey(parent)) &&
      (allowPaused || !pausedBrowserGenerations.has(browserGenerationKey(parent)))
    );
  }
  return true;
}

function canReportCancelledBrowserBatch(entry: PendingBrowserRequest): boolean {
  // A paused generation cannot start actions; only an admitted batch can report its stop.
  return (
    entry.batch && entry.controller.signal.aborted && currentBrowserIdentity(entry.identity, true)
  );
}

function abortBrowserRequest(
  requestId: string,
  entry: PendingBrowserRequest,
  keepBatchReceipt: boolean
): void {
  if (!keepBatchReceipt || !entry.batch) {
    pendingBrowser.delete(requestId);
    clearTimeout(entry.timer);
  }
  entry.controller.abort(new Error('Browser action aborted'));
}

// A visual turn outlives individual browser requests. It grants no permissions and
// must end even if the last tool has already returned when the user presses Stop.
const browserTurns = new Map<
  string,
  { identity: SessionIdentity | ChildSessionIdentity; controller: AbortController }
>();

function browserTurnSignal(identity: SessionIdentity | ChildSessionIdentity): AbortSignal {
  const previous = browserTurns.get(identity.sessionId);
  if (previous && sameBrowserIdentity(previous.identity, identity))
    return previous.controller.signal;
  previous?.controller.abort();
  const controller = new AbortController();
  browserTurns.set(identity.sessionId, { identity, controller });
  return controller.signal;
}

function cancelBrowserRequests(
  identity?: SessionIdentity,
  phase?: 'abort' | 'release' | 'resume'
): void {
  if (phase !== 'resume') cancelDeviceRequests(identity?.sessionId, identity?.generation);
  else if (identity) {
    // A new spawn may replace a generation before an ended event arrives.
    const previous = deviceTurns.get(identity.sessionId);
    if (previous !== undefined && previous !== identity.generation)
      cancelDeviceRequests(identity.sessionId, previous);
  }
  if (phase !== 'resume') imageGenerationBridge.cancel(identity);
  if (phase !== 'resume') cancelDesignRequests(identity);
  if (phase !== 'resume') {
    for (const [requestId, entry] of pendingPluginTools) {
      if (
        identity &&
        !(
          entry.identity.sessionId === identity.sessionId &&
          entry.identity.generation === identity.generation
        ) &&
        !(
          entry.root.sessionId === identity.sessionId &&
          entry.root.generation === identity.generation
        )
      )
        continue;
      pendingPluginTools.delete(requestId);
      entry.controller.abort();
    }
  }
  if (identity && phase === 'resume') {
    pausedBrowserGenerations.delete(browserGenerationKey(identity));
    return;
  }
  if (identity && phase) pausedBrowserGenerations.add(browserGenerationKey(identity));
  for (const [id, turn] of browserTurns) {
    const owner = turn.identity;
    const matches = (key: SessionIdentity) =>
      !identity || (key.sessionId === identity.sessionId && key.generation === identity.generation);
    if (matches(owner) || ('parent' in owner && matches(owner.parent))) {
      browserTurns.delete(id);
      turn.controller.abort();
    }
  }
  for (const [requestId, entry] of pendingBrowser) {
    if (
      identity &&
      !(
        entry.identity.sessionId === identity.sessionId &&
        entry.identity.generation === identity.generation
      ) &&
      !(
        'parent' in entry.identity &&
        entry.identity.parent.sessionId === identity.sessionId &&
        entry.identity.parent.generation === identity.generation
      )
    )
      continue;
    abortBrowserRequest(requestId, entry, phase === 'abort');
  }
}

function cancelDesignRequests(identity?: SessionIdentity, error?: string): void {
  for (const [requestId, entry] of pendingDesign) {
    const own = !identity || sameBrowserIdentity(entry.identity, identity);
    const child =
      identity &&
      'parent' in entry.identity &&
      sameBrowserIdentity(entry.identity.parent, identity);
    if (!own && !child) continue;
    pendingDesign.delete(requestId);
    clearTimeout(entry.timer);
    entry.controller.abort();
    if (error && currentBrowserIdentity(entry.identity))
      sendDesignResultToSession(entry.identity, requestId, { ok: false, error });
  }
}

function designToolAllowed(identity: SessionIdentity | ChildSessionIdentity): boolean {
  const rootId = rootSessionId(identity);
  if ('parent' in identity) {
    if (
      identity.typeKey !== DESIGNER_AGENT_TYPE_KEY ||
      !agentSessionIndex.childProof(identity)?.toolIds.some((tool) => tool.startsWith('vetd_')) ||
      !isDesignSessionToolEnabled(identity.parent)
    )
      return false;
  } else if (rootId !== identity.sessionId) {
    // Legacy coworker recovery has a plain identity; require the live parent's indexed coworker.
    const parent = agentSessionIndex.currentIdentity(rootId);
    if (
      !parent ||
      'parent' in parent ||
      !currentBrowserIdentity(parent) ||
      !isDesignSessionToolEnabled(parent) ||
      agentSessionIndex.coworkerOf(parent, identity.sessionId)?.agentType !== DESIGNER_AGENT_NAME
    )
      return false;
  } else if (!isDesignSessionToolEnabled(identity)) return false;
  const state = readSettingsState() ?? {};
  const conversation = sourceAuthority?.conversation(rootId);
  const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
  return (
    state.designEnabled !== false &&
    !resolveDisabledBuiltinTools(state.disabledBuiltinTools, {
      disabledBuiltinTools: projectDisabledBuiltinTools(
        state.projects,
        project?.state === 'active' ? project.projectId : undefined
      ),
    }).includes('design')
  );
}

function emitDesignHook(
  identity: SessionIdentity,
  event: DesignHookEvent['event'],
  prompt?: string
): void {
  // The parent owns history for this workspace, even when a child produced the design.
  if (
    rootSessionId(identity) !== identity.sessionId ||
    readSettingsState()?.designEnabled === false
  )
    return;
  const cwd = pluginProjectRoot(identity.sessionId);
  if (cwd)
    getDesignToolBroker().emitHook({
      event,
      sessionId: identity.sessionId,
      cwd,
      ...(prompt !== undefined ? { prompt } : {}),
    });
}

function browserToolAllowed(identity: SessionIdentity | ChildSessionIdentity): boolean {
  const rootId = rootSessionId(identity);
  if ('parent' in identity) {
    if (
      identity.typeKey !== TESTER_AGENT_TYPE_KEY ||
      !agentSessionIndex
        .childProof(identity)
        ?.toolIds.some((tool) => tool.startsWith('browser_')) ||
      !isBrowserSessionToolEnabled(identity.parent)
    )
      return false;
  } else if (rootId !== identity.sessionId) {
    // Legacy coworker recovery has a plain identity; require the live parent's indexed coworker.
    const parent = agentSessionIndex.currentIdentity(rootId);
    if (
      !parent ||
      'parent' in parent ||
      !currentBrowserIdentity(parent) ||
      !isBrowserSessionToolEnabled(parent) ||
      agentSessionIndex.coworkerOf(parent, identity.sessionId)?.agentType !== TESTER_AGENT_NAME
    )
      return false;
  } else if (!isBrowserSessionToolEnabled(identity)) return false;
  const conversation = sourceAuthority?.conversation(rootId);
  const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
  const projectId = project?.state === 'active' ? project.projectId : undefined;
  const state = readSettingsState() ?? {};
  return !resolveDisabledBuiltinTools(state.disabledBuiltinTools, {
    disabledBuiltinTools: projectDisabledBuiltinTools(state.projects, projectId),
  }).includes('browser');
}
let sourceBindings: ActiveConversationRegistry | null = null;
/**
 * 移动设备工具在设置或项目里被显式关闭时拒绝；默认开启。
 * 工具开启与设备授权是两层；授权在 Main 按当前档位或明确的设备许可判断。
 */
function _mobileToolAllowed(sessionId: string): boolean {
  // 模型入口只允许父会话，sessionId 本身就是根会话，不需要再回溯 parent。
  const conversation = sourceAuthority?.conversation(sessionId);
  const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
  const projectId = project?.state === 'active' ? project.projectId : undefined;
  const state = readSettingsState() ?? {};
  return !resolveDisabledBuiltinTools(state.disabledBuiltinTools, {
    disabledBuiltinTools: projectDisabledBuiltinTools(state.projects, projectId),
  }).includes(DEVICE_TOOLS_BUILTIN_ID);
}

let sourceAuthority: SourceAuthorityRegistry | null = null;
const selectionClockOwners = new WeakSet<WebContents>();

function watchSelectionClock(sender: WebContents): void {
  if (selectionClockOwners.has(sender)) return;
  selectionClockOwners.add(sender);
  sender.once('destroyed', () => {
    sourceBindings?.invalidateOwner(sender.id);
    sourceBindings?.forgetRendererSelectionClock(sender.id);
  });
}

export function getAgentDispatchService(): AgentDispatchService | null {
  return dispatchService;
}

export function getAgentService(): AgentService | null {
  return agentService;
}

export function getSourceAuthorityRegistry(): SourceAuthorityRegistry | null {
  return sourceAuthority;
}

/** 面板授权前校验：该会话必须是这个窗口当前选中的本地根会话。 */
export function isSelectedLocalRoot(owner: number, id: string): boolean {
  return sourceBindings?.isSelectedLocalRoot(owner, id) ?? false;
}

const agentEventSubscribers = new Set<WebContents>();
const watchedAgentSubscribers = new WeakSet<WebContents>();

function setAgentEventSubscription(
  event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
  subscribe: unknown
): void {
  const { sender, senderFrame } = event;
  if (
    typeof subscribe !== 'boolean' ||
    !senderFrame ||
    sender.isDestroyed() ||
    senderFrame !== sender.mainFrame
  )
    return;
  if (!subscribe) {
    agentEventSubscribers.delete(sender);
    return;
  }
  if (agentEventSubscribers.has(sender)) return;
  // 主工作台是 WebContentsView，排除窗口空壳、子 frame 和独立 guest。
  if (
    !BrowserWindow.getAllWindows().some(
      (win) => !win.isDestroyed() && getWindowWebContents(win) === sender
    )
  )
    return;
  agentEventSubscribers.add(sender);
  if (!watchedAgentSubscribers.has(sender)) {
    watchedAgentSubscribers.add(sender);
    sender.once('destroyed', () => agentEventSubscribers.delete(sender));
  }
}

function broadcastAgentEvent(event: RendererAgentEvent): void {
  for (const change of pluginSessionStates.observe(event)) {
    const conversation = sourceAuthority?.conversation(change.sessionId);
    if (!conversation || !localPluginConversation(change.sessionId)) continue;
    const generation = agentSessionIndex.currentIdentity(change.sessionId)?.generation;
    void import('../services/extensionPlugins')
      .then(({ getExtensionPlugins }) =>
        getExtensionPlugins().dispatchEvent({
          sessionId: change.sessionId,
          generation,
          projectRoot: pluginProjectRoot(change.sessionId),
          event: 'session_status',
          data: change,
        })
      )
      .catch((error) => console.warn('[plugins] session_status failed:', error));
  }
  if (event.type === 'message-upsert' || event.type === 'tool-output') {
    for (const contents of agentEventSubscribers) {
      if (contents.isDestroyed()) {
        agentEventSubscribers.delete(contents);
        continue;
      }
      try {
        contents.send(IPC_CHANNELS.AGENT_EVENT, event);
      } catch {
        // 单个窗口重载期间 frame 可能已释放，继续投递给其他订阅者。
      }
    }
  } else {
    try {
      sendToAllWindows(IPC_CHANNELS.AGENT_EVENT, event);
    } catch {
      // renderer 已崩但 webContents 对象还在：Render frame was disposed
    }
  }
  maybeNotify(event);
  if (event.type === 'snapshot' && event.snapshotSeq !== undefined) {
    const { snapshotSeq: _, ...remote } = event;
    event = remote;
  }
  // 手机第二屏：按订阅过滤后加密下发（host 在 main，不依赖窗口焦点）
  forwardAgentEvent(event);
  handlePairHeadlessAgentEvent(event);
}

export function pushMcpStatus(push: McpStatusPush): void {
  try {
    sendToAllWindows(IPC_CHANNELS.MCP_STATUS_EVENT, push);
  } catch {
    // renderer 已崩但 webContents 对象还在
  }
}

const subagentProgressPush = new SubagentProgressPush((sessionId, runs) => {
  try {
    sendToAllWindows(IPC_CHANNELS.AGENT_SUBAGENT_PROGRESS_CHANGED, { sessionId, runs });
  } catch {
    // renderer 已崩但 webContents 对象还在
  }
});

function exactIdentity(sessionId: unknown): SessionIdentity | ChildSessionIdentity | undefined {
  return isNonEmptyString(sessionId) && !companionSessions.has(sessionId)
    ? agentSessionIndex.currentIdentity(sessionId)
    : undefined;
}

const DETACHED_SESSION_ERROR = '会话已从后台释放（闲置回收或重启），请重新发送以恢复会话';

function rootIdentity(sessionId: unknown): SessionIdentity | undefined {
  const identity = exactIdentity(sessionId);
  return identity && !('parent' in identity) ? identity : undefined;
}

function authoritativeSpawnCwd(conversationId: string): string | null {
  const conversation = sourceAuthority?.conversation(conversationId);
  const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
  if (
    conversation?.kind !== 'root' ||
    conversation.superAssistant ||
    conversation.lifecycle === 'ended' ||
    project?.state !== 'active'
  )
    return null;
  if (project.kind === 'scratch')
    return resolveScratchWorkspace(project.canonicalPath, conversationId);
  return conversationCwd({
    kind: project.kind,
    canonicalPath: project.canonicalPath,
    conversationId,
    worktreePath: sessionWorktree(conversationId)?.path,
  });
}

function persistedRootSpawn(request: AgentSpawnRequest, ownerWebContentsId: number): boolean {
  if (companionSessions.has(request.sessionId)) return false;
  if (!isMainWebContents(ownerWebContentsId) || request.sessionId.includes('::cw-')) return false;
  const conversation = sourceAuthority?.conversation(request.sessionId);
  const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
  if (
    conversation?.kind !== 'root' ||
    conversation.superAssistant ||
    conversation.lifecycle === 'ended' ||
    project?.state !== 'active'
  ) {
    return false;
  }
  if (project.kind === 'scratch') return authoritativeSpawnCwd(request.sessionId) === request.cwd;
  // cwd 授权：项目主工作树，或该会话在 main 登记过的隔离 worktree（不信任其它路径）
  if (project.canonicalPath === request.cwd) return true;
  // ssh 项目无 worktree：cwd 只允许等于远端 canonicalPath
  if (project.kind === 'ssh') return false;
  return sessionWorktree(request.sessionId)?.path === request.cwd;
}

/** ssh 项目→远程执行配置。只认 main 侧项目权威,渲染层请求里不存在也不采信此字段 */
function remoteConfigFor(sessionId: string): AgentRemoteConfig | undefined {
  const conversation = sourceAuthority?.conversation(sessionId);
  const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
  if (project?.kind !== 'ssh') return undefined;
  const secret = project.sshConnectionId
    ? getSshConnectionStore().getSecret(project.sshConnectionId)
    : undefined;
  const timeoutSeconds = readSshTimeoutSeconds();
  if (secret) {
    return {
      host: resolveSshTarget(secret),
      auth: secret.auth,
      ...(secret.port ? { port: secret.port } : {}),
      ...(secret.auth === 'password' && secret.password ? { password: secret.password } : {}),
      timeoutSeconds,
    };
  }
  return project.sshHost ? { host: project.sshHost, auth: 'key', timeoutSeconds } : undefined;
}

function projectIdFor(sessionId: string): string | undefined {
  const id = sourceAuthority?.conversation(sessionId)?.projectId;
  // 临时载体不接受 Renderer 配置的项目级覆盖，始终沿用全局权限与模型规则。
  return id && sourceAuthority?.project(id)?.kind !== 'scratch' ? id : undefined;
}

/** Authoring writes only into a live local Code root's registered project/worktree. */
export function pluginAuthoringWorkspace(
  sessionId: string
): { cwd: string; projectId: string } | null {
  const conversation = sourceAuthority?.conversation(sessionId);
  const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
  if (
    !conversation ||
    !project ||
    (project.kind && project.kind !== 'local') ||
    sessionWorktreeBusy(sessionId)
  )
    return null;
  const cwd = authoritativeSpawnCwd(sessionId);
  return cwd ? { cwd, projectId: conversation.projectId } : null;
}

/** 插件 fs 代办的项目根：只认权威记录；SSH 会话的目录不在本机，返回 null。 */
export function pluginProjectRoot(sessionId: string): string | null {
  const conversation = sourceAuthority?.conversation(sessionId);
  const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
  if (project?.kind === 'ssh') return null;
  return authoritativeSpawnCwd(sessionId);
}

/** 设计子系统会话根：子会话 tab 归到根会话，与 designWindowSessionId / design-invoke 同口径。 */
export function designSessionRoot(sessionId: string): string | null {
  return pluginProjectRoot(agentSessionIndex.workspaceRoot(sessionId));
}

/**
 * 独立设计窗口的绑定目标：子会话 tab 归到根会话；只接受设计功能开启时本机、
 * 未结束的会话。与 design-invoke 一样按根会话路由工具调用。
 */
export function designWindowSessionId(sessionId: string): string | null {
  if (readSettingsState()?.designEnabled === false) return null;
  const rootId = agentSessionIndex.workspaceRoot(sessionId);
  const conversation = sourceAuthority?.conversation(rootId);
  if (!conversation || conversation.lifecycle === 'ended') return null;
  return pluginProjectRoot(rootId) ? rootId : null;
}

/** 旁路会话继承父会话工作区；路径由 Main 从权威记录推导，不采信 renderer。 */
export function resolveConversationWorkspace(conversationId: string): {
  cwd: string;
  projectId: string;
  remote?: AgentRemoteConfig;
} | null {
  const rootId = agentSessionIndex.workspaceRoot(conversationId);
  const conversation = sourceAuthority?.conversation(rootId);
  const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
  if (!conversation || conversation.lifecycle === 'ended' || project?.state !== 'active') {
    return null;
  }
  const cwd = authoritativeSpawnCwd(rootId);
  if (!cwd) return null;
  const remote = remoteConfigFor(rootId);
  return { cwd, projectId: conversation.projectId, ...(remote ? { remote } : {}) };
}

async function spawnBoundSession(
  identity: SessionIdentity,
  request: AgentSpawnRequest,
  credentialKeys: ReadonlySet<string>,
  beforeDispatch?: () => void
) {
  try {
    const { getExtensionPlugins } = await import('../services/extensionPlugins');
    await getExtensionPlugins().prepareForSpawn();
  } catch {
    /* A failed plugin must not prevent the ordinary session from starting. */
  }
  const authority = sourceAuthority?.conversation(request.sessionId);
  if (authority?.superAssistant) return { ok: false, error: 'Conversation unavailable.' };
  const currentCwd = authoritativeSpawnCwd(request.sessionId);
  if (!currentCwd || authority?.lifecycle === 'ended' || sessionWorktreeBusy(request.sessionId))
    return { ok: false, error: 'conversation authority changed' };
  beforeDispatch?.();
  return spawnSession(
    identity,
    { ...request, cwd: currentCwd },
    credentialKeys,
    remoteConfigFor(request.sessionId),
    projectIdFor(request.sessionId)
  );
}

function parseSpawnRequest(value: unknown): AgentSpawnRequest | null {
  const request = asRecord(value);
  if (!request) return null;
  const allowed = new Set([
    'sessionId',
    'providerId',
    'modelId',
    'cwd',
    'resumeFile',
    'reasoningEnabled',
    'thinkingLevel',
    'loadLocalSkills',
    'disabledTools',
    'presetId',
    'approvalMode',
    'planMode',
  ]);
  if (
    Object.keys(request).some((key) => !allowed.has(key)) ||
    !isNonEmptyString(request.sessionId) ||
    request.sessionId.startsWith('builtin-agent:') ||
    !isNonEmptyString(request.providerId) ||
    !isNonEmptyString(request.modelId) ||
    typeof request.cwd !== 'string' ||
    (request.resumeFile !== undefined && typeof request.resumeFile !== 'string') ||
    (request.reasoningEnabled !== undefined && typeof request.reasoningEnabled !== 'boolean') ||
    (request.thinkingLevel !== undefined &&
      !THINKING_LEVELS.includes(request.thinkingLevel as ThinkingLevel)) ||
    (request.loadLocalSkills !== undefined && typeof request.loadLocalSkills !== 'boolean') ||
    (request.disabledTools !== undefined &&
      (!Array.isArray(request.disabledTools) ||
        request.disabledTools.some((id) => typeof id !== 'string'))) ||
    (request.presetId !== undefined && typeof request.presetId !== 'string') ||
    (request.approvalMode !== undefined &&
      !APPROVAL_MODES.includes(request.approvalMode as ApprovalMode)) ||
    (request.planMode !== undefined && typeof request.planMode !== 'boolean')
  ) {
    return null;
  }
  return request as unknown as AgentSpawnRequest;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 历史服务只读文件；不进入 worker 生命周期、容量或能力授权。 */
async function readChildHistory(
  conversationId: string,
  beforeIndex?: number
): Promise<ChildHistoryResult> {
  return readPersistedChildHistory(conversationId, beforeIndex, {
    sessionDir: path.join(app.getPath('userData'), 'agent', 'sessions'),
    persistedConversation: (id) => agentSessionIndex.persistedConversation(id),
  });
}

const VOICE_CORRECTION_TIMEOUT_MS = 15_000;

/** 语音纠错：本地 GGUF 走 llama.cpp；远程用单独选的模型，未选跟随标题模型。不可用返 null，保留原文 */
async function voiceCorrection(text: string): Promise<string | null> {
  const state = readSettingsState();
  if (!state) return null;
  const modelId = voiceCorrectionModelIdFromSettings(state);
  const request = buildCorrectionRequest(modelId, text);
  if (modelId === REMOTE_CHAT_MODEL_ID) {
    if (!isAgentWorkerReady()) return null;
    const candidates = await remoteCandidates(state, state.voiceCorrectionRemoteModel);
    if (candidates.length === 0) return null;
    return completeText({ ...request, candidates, timeoutMs: VOICE_CORRECTION_TIMEOUT_MS });
  }
  const gguf = localChatModelPathIfReady(chatModelsRoot(), modelId);
  if (!gguf) return null;
  const complete = createLocalComplete(gguf, {
    contextSize: resolveChatModelSpec(modelId)?.contextSize,
    timeoutMs: VOICE_CORRECTION_TIMEOUT_MS,
  });
  return complete(request.systemPrompt, request.userText, { maxTokens: request.maxTokens });
}

async function readParentHistoryTail(
  conversationId: string,
  beforeIndex?: number
): Promise<ParentHistoryTailResult> {
  const authority = sourceAuthority?.conversation(conversationId);
  if (authority?.superAssistant) return readSessionHistoryFile(undefined, beforeIndex);
  // Legacy dispatch could create a Code session before its renderer metadata was saved.
  if (authority?.dispatchedBySuperAssistant) {
    const sessionDir = path.join(app.getPath('userData'), 'agent', 'sessions');
    const file =
      authority.lifecycle === 'ready'
        ? resolveLegacyDispatchedHistoryFile(sessionDir, authority.sessionFile)
        : null;
    return readSessionHistoryFile(
      file ?? undefined,
      beforeIndex,
      file ? realpathSync(sessionDir) : sessionDir
    );
  }
  const persisted = agentSessionIndex.persistedConversation(conversationId);
  const sessionFile =
    typeof persisted?.sessionFile === 'string' ? persisted.sessionFile : undefined;
  return readSessionHistoryFile(sessionFile, beforeIndex);
}

/** 根会话 pi jsonl 的尾窗 / 分页投影；路径须落在 sessions 目录内 */
export async function readSessionHistoryFile(
  sessionFile: string | undefined,
  beforeIndex?: number,
  sessionDir = path.join(app.getPath('userData'), 'agent', 'sessions')
): Promise<ParentHistoryTailResult> {
  const resolved = resolveParentHistoryFile(sessionDir, sessionFile);
  if (!resolved) {
    return {
      ok: false,
      code: sessionFile ? 'unavailable' : 'not-found',
      error: 'No parent history file.',
    };
  }
  if (!existsSync(resolved)) {
    return { ok: false, code: 'not-found', error: 'History file is missing.' };
  }
  try {
    const { SessionManager } = await import('@earendil-works/pi-coding-agent');
    const manager = SessionManager.open(resolved, sessionDir);
    const branch = manager.getBranch();
    return {
      ok: true,
      ...(beforeIndex === undefined
        ? projectParentHistoryTail(branch)
        : projectParentHistoryPage(branch, beforeIndex)),
    };
  } catch (error) {
    return {
      ok: false,
      code: 'unavailable',
      error: error instanceof Error ? error.message : 'Failed to read parent history.',
    };
  }
}

/** Typed children and old `parent::child` IDs use the parent as the authority. */
function rootSessionId(identity: SessionIdentity | ChildSessionIdentity): string {
  const raw = 'parent' in identity ? identity.parent.sessionId : identity.sessionId;
  const separator = raw.indexOf('::');
  return separator === -1 ? raw : raw.slice(0, separator);
}

type WorkerSignal = AgentWorkerEvent | { type: 'worker-exited' };
const remoteWorkerReceipts = new Set<(event: WorkerSignal) => void>();

function waitForRemoteReceipt<T>(
  timeoutMs: number,
  timeout: RpcError,
  match: (event: WorkerSignal) => T | undefined
) {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const dispose = () => {
    remoteWorkerReceipts.delete(observe);
    clearTimeout(timer);
  };
  const observe = (event: WorkerSignal) => {
    try {
      const result = match(event);
      if (result === undefined) return;
      dispose();
      resolve(result);
    } catch (error) {
      dispose();
      reject(error);
    }
  };
  const timer = setTimeout(() => {
    dispose();
    reject(timeout);
  }, timeoutMs);
  timer.unref();
  remoteWorkerReceipts.add(observe);
  return { promise, dispose };
}

interface RemoteSessionStart {
  identity: SessionIdentity;
  discarded: boolean;
  workerExited?: boolean;
  sessionFile?: string;
  scratchRoot?: string;
}
const remoteSessionStarts = new Map<string, RemoteSessionStart>();

function cleanDiscardedRemoteSession(start: RemoteSessionStart): void {
  const { sessionId } = start.identity;
  if (remoteSessionStarts.get(sessionId) !== start) return;
  remoteSessionStarts.delete(sessionId);
  agentSessionIndex.forgetUnpublishedParent(start.identity);
  cleanRemoteSessionFiles(start);
}

function cleanRemoteSessionFiles(start: RemoteSessionStart): void {
  const { sessionId } = start.identity;
  forgetUnsentParentSpawn(start.identity);
  forgetParentToolProfile(sessionId);
  removeConversationSessionFiles({
    sessionDir: path.join(app.getPath('userData'), 'agent', 'sessions'),
    conversationId: sessionId,
    ...(start.sessionFile ? { sessionFile: start.sessionFile } : {}),
    ...(start.scratchRoot ? { scratchRoot: start.scratchRoot } : {}),
  });
}

async function releaseRemoteParent(start: RemoteSessionStart, dispatched: boolean) {
  if (!dispatched || start.workerExited) return { ok: true };
  try {
    return await releaseParentSession(start.identity);
  } catch {
    return { ok: false };
  }
}

async function createRemoteSession(
  session: PairCreatedSession,
  assertOperate: () => void
): Promise<void> {
  const { sessionId, projectId, providerId, modelId, reasoningEnabled, thinkingLevel } = session;
  const registry = sourceAuthority;
  const eligibleProject = () => {
    assertOperate();
    const project = registry?.project(projectId);
    const whitelist = getRemoteWhitelist();
    if (
      !registry ||
      registry !== sourceAuthority ||
      project?.state !== 'active' ||
      project.kind === 'ssh' ||
      !whitelist.projects.some((entry) => entry.id === projectId) ||
      !whitelist.providers.some(
        (provider) =>
          provider.id === providerId && provider.models.some((model) => model.id === modelId)
      )
    )
      throw new RpcError('COMMAND_REJECTED', 'The project or model is no longer available');
    return project;
  };
  const project = eligibleProject();
  if (!registry || remoteSessionStarts.size >= 64)
    throw new RpcError('NOT_AVAILABLE', 'Too many conversations are starting');
  if (registry.conversation(sessionId))
    throw new RpcError('COMMAND_REJECTED', 'The session identifier is already in use');
  const identity = { sessionId, generation: randomUUID() };
  const start: RemoteSessionStart = {
    identity,
    discarded: false,
    ...(project.kind === 'scratch' ? { scratchRoot: project.canonicalPath } : {}),
  };
  remoteSessionStarts.set(sessionId, start);
  stageRemoteSession(sessionId);
  let registered = false;
  let dispatched = false;
  let projectionAttempted = false;
  const guard = () => {
    if (start.discarded || eligibleProject().version !== project.version)
      throw new RpcError('COMMAND_REJECTED', 'The project changed while creating the conversation');
  };
  // Covers credentials + plugin preparation + worker readiness. Renderer ACK gets a separate 10s.
  const ready = waitForRemoteReceipt(
    25_000,
    new RpcError('COMMAND_REJECTED', 'The desktop worker did not start in time'),
    (event) => {
      if (event.type === 'worker-exited')
        throw new RpcError('COMMAND_REJECTED', 'The desktop worker stopped during startup');
      if (
        event.type !== 'parent-ready' &&
        event.type !== 'parent-rejected' &&
        event.type !== 'parent-ended'
      )
        return undefined;
      if (!sameBrowserIdentity(event.identity, identity)) return undefined;
      if (event.type !== 'parent-ready')
        throw new RpcError(
          'COMMAND_REJECTED',
          'The desktop worker could not start the conversation'
        );
      if (event.model.providerId !== providerId || event.model.modelId !== modelId)
        throw new RpcError('COMMAND_REJECTED', 'The worker did not start the selected model');
      return event.sessionFile;
    }
  );
  try {
    const dispatch = async () => {
      const credentialKeys = await readStoredOauthCredentialKeys();
      guard();
      registered = true;
      const created = registry.createConversation({
        requestId: randomUUID(),
        projectId,
        projectVersion: project.version,
        conversationId: sessionId,
      });
      if (!created.accepted) throw new RpcError('COMMAND_REJECTED', created.error);
      const result = await spawnBoundSession(
        identity,
        {
          sessionId,
          cwd: project.canonicalPath,
          providerId,
          modelId,
          reasoningEnabled,
          ...(thinkingLevel ? { thinkingLevel } : {}),
        },
        credentialKeys,
        () => {
          guard();
          agentSessionIndex.prepareParent(identity);
          dispatched = true;
        }
      );
      if (!result.ok) {
        dispatched = false;
        throw new RpcError('COMMAND_REJECTED', result.error ?? 'Session creation rejected');
      }
    };
    const [sessionFile] = await Promise.all([ready.promise, dispatch()]);
    const assertReady = () => {
      guard();
      const current = registry.conversation(sessionId);
      if (
        start.workerExited ||
        current?.lifecycle !== 'ready' ||
        current.sessionFile !== sessionFile ||
        !agentSessionIndex.isReady(identity) ||
        sessionWorktreeBusy(sessionId)
      )
        throw new RpcError('COMMAND_REJECTED', 'The new conversation is no longer ready');
    };
    assertReady();
    if (!isPairHeadless()) {
      projectionAttempted = true;
      try {
        await requestRemoteRendererAction({ kind: 'created', session, sessionFile });
      } catch (error) {
        if (!isPairHeadless()) throw error;
      }
      assertReady();
    }
    if (isPairHeadless()) {
      projectionAttempted = true;
      adoptPairSessionHeadless(session, sessionFile);
    }
    if (!hasRemoteSessionProjection(sessionId))
      throw new RpcError('COMMAND_REJECTED', 'The desktop did not publish the new conversation');
    remoteSessionStarts.delete(sessionId);
    finishRemoteSessionStage(sessionId, true);
  } catch (error) {
    start.discarded = true;
    forgetUnsentParentSpawn(identity);
    let authorityRemoved = true;
    if (registered) {
      const current = registry.conversation(sessionId);
      start.sessionFile ??= current?.sessionFile;
      if (current) {
        try {
          authorityRemoved = registry.removeConversation({
            requestId: randomUUID(),
            conversationId: sessionId,
            version: current.version,
          }).accepted;
        } catch {
          authorityRemoved = false;
        }
      }
      sourceBindings?.invalidateConversation(sessionId);
    }
    forgetPendingPairSession(sessionId);
    const discardProjection = async () => {
      if (!projectionAttempted) return true;
      if (!isPairHeadless()) {
        // These are unpublished, fresh IDs. A late renderer ACK must not re-adopt them.
        await requestRemoteRendererAction({ kind: 'discard-created', sessionId }).catch(() => {});
      }
      return patchConversationsState((state) => {
        delete state.conversations[sessionId];
        state.order = state.order.filter((id) => id !== sessionId);
        if (state.activeId === sessionId) state.activeId = null;
      });
    };
    const [released, projectionRemoved] = await Promise.all([
      releaseRemoteParent(start, dispatched),
      discardProjection().catch(() => false),
    ]);
    finishRemoteSessionStage(sessionId, false);
    if (released.ok) cleanDiscardedRemoteSession(start);
    // If a stuck worker eventually responds, preserve the tombstone to reap its exact files.
    if (
      !authorityRemoved ||
      !projectionRemoved ||
      (!released.ok && remoteSessionStarts.has(sessionId))
    )
      throw new RpcError('OUTCOME_UNKNOWN', 'The desktop is still cleaning up a failed start');
    throw error;
  } finally {
    ready.dispose();
  }
}

async function deliverRemotePrompt(
  identity: SessionIdentity,
  text: string,
  images?: AttachedImage[]
) {
  if (agentSessionIndex.isDetached(identity))
    throw new RpcError('COMMAND_REJECTED', 'Session is not live');
  const deliveryId = randomUUID();
  const unknown = new RpcError('OUTCOME_UNKNOWN', 'Message delivery could not be confirmed');
  const receipt = waitForRemoteReceipt(25_000, unknown, (event) => {
    if (event.type === 'worker-exited') throw unknown;
    if (
      event.type !== 'delivery-settled' &&
      event.type !== 'delivery-rejected' &&
      event.type !== 'parent-ended' &&
      event.type !== 'parent-rejected'
    )
      return undefined;
    if (!sameBrowserIdentity(event.identity, identity)) return undefined;
    if (!('deliveryId' in event)) throw unknown;
    if (event.deliveryId !== deliveryId) return undefined;
    if (event.type === 'delivery-rejected')
      throw new RpcError('COMMAND_REJECTED', 'The worker did not accept the message');
    return true;
  });
  try {
    const result = promptSession(identity, text, images, deliveryId);
    if (!result.ok) throw new RpcError('COMMAND_REJECTED', result.error ?? 'Message rejected');
    await receipt.promise;
  } finally {
    receipt.dispose();
  }
}

/** 手机端只提供 sessionId；本层解析 exact identity 并执行与桌面一致的 spawn 准入。 */
function wirePairAgentBridge(): void {
  const admitted = (result: { ok: boolean; error?: string }): void => {
    if (!result.ok) throw new Error(result.error ?? 'Worker command was not admitted');
  };
  const identityOf = (sessionId: string): SessionIdentity => {
    const identity = exactIdentity(sessionId);
    if (!identity) throw new Error('Session is not live');
    return identity;
  };
  setRemoteAgentBridge({
    listDispatchModels: async () =>
      configuredSubagentDispatchModels(await readStoredOauthCredentialKeys()),
    prompt: (sessionId, text, images) => deliverRemotePrompt(identityOf(sessionId), text, images),
    steer: (sessionId, text, images) => {
      admitted(steerSession(identityOf(sessionId), text, images));
    },
    abort: (sessionId) => {
      admitted(abortSession(identityOf(sessionId)));
    },
    respondApproval: (sessionId, requestId, decision) => {
      admitted(respondApproval(identityOf(sessionId), requestId, decision));
    },
    respondAsk: (sessionId, requestId, answer) => {
      admitted(respondAsk(identityOf(sessionId), requestId, answer));
    },
    createSession: createRemoteSession,
    snapshot: (sessionId) => reloadRemoteConversation(sessionId),
    history: (sessionId, beforeIndex) =>
      isRemoteChild(sessionId)
        ? readChildHistory(sessionId, beforeIndex)
        : readParentHistoryTail(sessionId, beforeIndex),
    sessionConfig: (config) => requestRemoteRendererAction({ kind: 'config', config }),
    queueAction: (action) => requestRemoteRendererAction({ kind: 'queue', action }),
  });
}

/** Private, generation-bound roots never enter desktop authority, session index or plugin scopes. */
interface CompanionSession extends RemoteSessionStart {
  active: boolean;
  dispatched: boolean;
  closing?: boolean;
  releasing?: Promise<void>;
  retry?: ReturnType<typeof setTimeout>;
}
const companionSessions = new Map<string, CompanionSession>();
const retiredCompanionGenerations = new Set<string>();
const companionBrowserOps = new Set<BrowserOp>(
  Object.values(CHROME_COMPANION_BROWSER_TOOLS).flat()
);

function cleanCompanionSession(session: CompanionSession): void {
  const { identity } = session;
  if (companionSessions.get(identity.sessionId) !== session) return;
  companionSessions.delete(identity.sessionId);
  clearTimeout(session.retry);
  retiredCompanionGenerations.add(browserGenerationKey(identity));
  cancelBrowserRequests(identity);
  pausedBrowserGenerations.delete(browserGenerationKey(identity));
  clearChromeCompanionSession(identity.sessionId);
  cleanRemoteSessionFiles(session);
}

function releaseCompanionSession(session: CompanionSession): Promise<void> {
  if (session.releasing) return session.releasing;
  const { identity } = session;
  if (companionSessions.get(identity.sessionId) !== session) return Promise.resolve();
  session.closing = true;
  clearTimeout(session.retry);
  forgetUnsentParentSpawn(identity);
  cancelBrowserRequests(identity);
  session.releasing = releaseRemoteParent(session, session.dispatched).then((released) => {
    if (companionSessions.get(identity.sessionId) !== session) return;
    if (released.ok) return cleanCompanionSession(session);
    session.releasing = undefined;
    // A failed creation has no caller left to retry close. Keep ownership until ACK or worker exit.
    if (session.discarded) {
      session.retry = setTimeout(
        () => void releaseCompanionSession(session).catch(() => {}),
        8_000
      );
      session.retry.unref();
    }
    throw new RpcError('OUTCOME_UNKNOWN', 'Chrome companion session release was not confirmed');
  });
  return session.releasing;
}

function liveCompanionIdentity(sessionId: string): SessionIdentity | undefined {
  const session = companionSessions.get(sessionId);
  return session?.active && !session.closing && isChromeCompanionSession(sessionId)
    ? session.identity
    : undefined;
}

/** Only events consumed by the Chrome controller may leave this private root. */
function observeCompanionEvent(session: CompanionSession, event: WorkerSignal): void {
  if (event.type === 'parent-ready') {
    session.sessionFile = event.sessionFile;
    if (session.discarded) {
      void releaseCompanionSession(session).catch(() => {});
      return;
    }
  }
  for (const observe of remoteWorkerReceipts) observe(event);
  if (event.type === 'turn-completed' || event.type === 'turn-failed')
    cancelBrowserRequests(session.identity);
  switch (event.type) {
    case 'parent-ended':
      // The controller must see the terminal event while it still owns the browser lease.
      try {
        forwardChromeCompanionAgentEvent(event);
      } finally {
        cleanCompanionSession(session);
      }
      return;
    case 'parent-rejected':
    case 'parent-ready':
    case 'model-changed':
    case 'status':
    case 'message-upsert':
    case 'messages-truncated':
    case 'turn-completed':
    case 'turn-failed':
    case 'approval-request':
    case 'approval-resolved':
    case 'ask-request':
    case 'ask-resolved':
      if (!session.discarded) forwardChromeCompanionAgentEvent(event);
      if (event.type === 'parent-rejected' && session.active) {
        session.discarded = true;
        void releaseCompanionSession(session).catch(() => {});
      }
  }
}

/** Chrome 侧边栏伴生插件：使用独立 scratch 会话与专属 browser-invoke 路由，不影响桌面会话。 */
function wireChromeCompanionAgent(): void {
  const admitted = (result: { ok: boolean; error?: string }): void => {
    if (!result.ok) throw new Error(result.error ?? 'Worker command was not admitted');
  };
  const identityOf = (sessionId: string): SessionIdentity => {
    const identity = liveCompanionIdentity(sessionId);
    if (!identity) throw new Error('Session is not live');
    return identity;
  };
  configureChromeCompanionAgent({
    listModels: async () => {
      const credentialKeys = await readStoredOauthCredentialKeys().catch(() => new Set<string>());
      return collectCompanionModels(
        readSettingsState(),
        getModelDirectorySnapshot(),
        (providerId, modelId) =>
          resolveModelSelection(providerId, modelId, credentialKeys, { allowVirtual: true }).ok
      );
    },
    createScratchSession: async ({ sessionId, generation, providerId, modelId }) => {
      const registry = sourceAuthority;
      if (!registry) throw new Error('Source authority is not ready');
      const identity: SessionIdentity = { sessionId, generation };
      if (
        !isChromeCompanionSession(sessionId) ||
        companionSessions.has(sessionId) ||
        retiredCompanionGenerations.has(browserGenerationKey(identity)) ||
        registry.conversation(sessionId) ||
        agentSessionIndex.currentIdentity(sessionId) ||
        remoteSessionStarts.has(sessionId)
      )
        throw new Error('Session identity is unavailable');
      const scratchDir = path.join(realpathSync(app.getPath('userData')), 'scratch');
      const scratch = registry.ensureScratchProject(scratchDir);
      if (!scratch) throw new Error('Scratch workspace is unavailable');
      const cwd = resolveScratchWorkspace(scratch.canonicalPath, sessionId, { create: true });
      if (!cwd) throw new Error('Failed to create isolated scratch directory');

      const session: CompanionSession = {
        identity,
        active: false,
        dispatched: false,
        discarded: false,
        scratchRoot: scratch.canonicalPath,
      };
      companionSessions.set(sessionId, session);
      const ready = waitForRemoteReceipt<{ providerId: string; modelId: string }>(
        25_000,
        new RpcError('COMMAND_REJECTED', 'CodeKiln Agent worker 未在超时内就绪'),
        (event) => {
          if (event.type === 'worker-exited')
            throw new RpcError('COMMAND_REJECTED', 'CodeKiln Agent worker 在启动过程中退出');
          if (
            event.type !== 'parent-ready' &&
            event.type !== 'parent-rejected' &&
            event.type !== 'parent-ended'
          )
            return undefined;
          if (!sameBrowserIdentity(event.identity, identity)) return undefined;
          if (event.type !== 'parent-ready')
            throw new RpcError('COMMAND_REJECTED', event.reason || 'CodeKiln 无法启动该会话');
          return event.model;
        }
      );

      const guard = () => {
        if (
          companionSessions.get(sessionId) !== session ||
          session.closing ||
          !isChromeCompanionSession(sessionId) ||
          sourceAuthority !== registry ||
          registry.conversation(sessionId) ||
          resolveScratchWorkspace(scratch.canonicalPath, sessionId) !== cwd
        )
          throw new Error('Companion session is no longer available');
      };
      try {
        const dispatch = async () => {
          const credentialKeys = await readStoredOauthCredentialKeys();
          guard();
          const result = spawnSession(
            identity,
            {
              sessionId,
              cwd,
              providerId,
              modelId,
              loadLocalSkills: false,
              approvalMode: 'supervised',
            },
            credentialKeys,
            undefined,
            undefined,
            { toolProfile: 'chrome-companion' }
          );
          admitted(result);
          session.dispatched = true;
        };
        const [resolvedModel] = await Promise.all([ready.promise, dispatch()]);
        guard();
        session.active = true;
        return {
          sessionId,
          providerId: resolvedModel.providerId,
          modelId: resolvedModel.modelId,
        };
      } catch (error) {
        session.discarded = true;
        await releaseCompanionSession(session);
        throw error;
      } finally {
        ready.dispose();
      }
    },
    prompt: (sessionId, text, images) => deliverRemotePrompt(identityOf(sessionId), text, images),
    reload: async (sessionId) => {
      const identity = liveCompanionIdentity(sessionId);
      const unavailable = { ok: false as const, error: 'Companion session is not live' };
      if (!identity) return unavailable;
      const result = await reloadSession(sessionId);
      if (
        liveCompanionIdentity(sessionId) !== identity ||
        (result.ok && !sameBrowserIdentity(result.snapshot.identity, identity))
      )
        return unavailable;
      return result;
    },
    abort: async (sessionId) => {
      admitted(abortSession(identityOf(sessionId)));
    },
    closeSession: async (sessionId) => {
      const session = companionSessions.get(sessionId);
      if (session) await releaseCompanionSession(session);
    },
    setModel: async (sessionId, providerId, modelId) => {
      const identity = identityOf(sessionId);
      const keys = await readStoredOauthCredentialKeys().catch(() => new Set<string>());
      if (identityOf(sessionId) !== identity) throw new Error('Session generation changed');
      admitted(setSessionModel(identity, providerId, modelId, keys));
    },
    respondApproval: async (sessionId, requestId, decision) => {
      admitted(respondApproval(identityOf(sessionId), requestId, decision));
    },
    respondAsk: async (sessionId, requestId, answer) => {
      admitted(respondAsk(identityOf(sessionId), requestId, answer));
    },
    cancelBrowserForSession: (sessionId) => {
      const identity = companionSessions.get(sessionId)?.identity;
      if (identity) cancelBrowserRequests(identity);
    },
  });
}

function isRemoteChild(id: string): boolean {
  const persisted = agentSessionIndex.persistedConversation(id);
  return isNonEmptyString(persisted?.parentId) || asRecord(persisted?.child) !== null;
}
function reloadRemoteConversation(sessionId: string): Promise<ConversationReloadResult> {
  if (companionSessions.has(sessionId))
    return Promise.resolve({ ok: false, error: 'Conversation unavailable' });
  return reloadConversation(sessionId, {
    isLive: (id) => {
      const identity = agentSessionIndex.currentIdentity(id);
      return Boolean(identity && agentSessionIndex.isReady(identity));
    },
    reloadLive: reloadSession,
    isChild: isRemoteChild,
    readHistory: readChildHistory,
    readParentTail: (id) => readParentHistoryTail(id),
  });
}

function wirePairSessionHost(): void {
  const admitted = (result: { ok: boolean; error?: string }): void => {
    if (!result.ok) throw new Error(result.error ?? 'Worker command was not admitted');
  };
  const identityOf = (sessionId: string): SessionIdentity => {
    const identity = exactIdentity(sessionId);
    if (!identity) throw new Error('Session is not live');
    return identity;
  };
  configurePairSessionHost({
    isAlive: (sessionId) =>
      !companionSessions.has(sessionId) && agentSessionIndex.isAlive(sessionId),
    requestSnapshot: (sessionId) => {
      requestSnapshot(sessionId);
    },
    spawn: async (request) => {
      if (companionSessions.has(request.sessionId))
        return { ok: false, error: 'Conversation unavailable' };
      const identity = rootIdentity(request.sessionId) ?? {
        sessionId: request.sessionId,
        generation: randomUUID(),
      };
      agentSessionIndex.prepareParent(identity);
      let credentialKeys: ReadonlySet<string>;
      try {
        credentialKeys = await readStoredOauthCredentialKeys();
      } catch {
        return { ok: false, error: 'model credentials unavailable' };
      }
      return spawnBoundSession(identity, request, credentialKeys);
    },
    prompt: (sessionId, text, images) => {
      admitted(promptSession(identityOf(sessionId), text, images));
    },
    steer: (sessionId, text, images) => {
      admitted(steerSession(identityOf(sessionId), text, images));
    },
    abort: (sessionId) => {
      admitted(abortSession(identityOf(sessionId)));
    },
    setModel: async (sessionId, providerId, modelId) => {
      const identity = rootIdentity(sessionId);
      if (!identity) throw new Error('Session is not live');
      const keys = await readStoredOauthCredentialKeys();
      admitted(setSessionModel(identity, providerId, modelId, keys));
    },
    setReasoning: (sessionId, enabled, level) => {
      const identity = identityOf(sessionId);
      const thinking =
        typeof level === 'string' && (THINKING_LEVELS as readonly string[]).includes(level)
          ? (level as ThinkingLevel)
          : undefined;
      admitted(setSessionReasoning(identity, enabled, thinking));
    },
    setThinking: (sessionId, level) => {
      const identity = identityOf(sessionId);
      if (!(THINKING_LEVELS as readonly string[]).includes(level))
        throw new Error('Invalid thinking level');
      admitted(setSessionThinking(identity, level as ThinkingLevel));
    },
    compact: (sessionId, instructions) => {
      admitted(compactSession(identityOf(sessionId), instructions));
    },
    rewind: (sessionId, userIndexFromEnd, restoreFiles) => {
      admitted(rewindSession(identityOf(sessionId), userIndexFromEnd, restoreFiles));
    },
    retry: (sessionId) => {
      admitted(retrySession(identityOf(sessionId)));
    },
    stopTask: (sessionId, taskId) => {
      admitted(stopBackgroundTask(identityOf(sessionId), taskId));
    },
    stopSubagent: (sessionId, agentId) => {
      admitted(stopSubagent(identityOf(sessionId), agentId));
    },
    worktreePath: (sessionId) => sessionWorktree(sessionId)?.path,
    worktreeMissing: (sessionId) => {
      const worktree = sessionWorktree(sessionId);
      return Boolean(worktree && !existsSync(worktree.path));
    },
    projectPath: (projectId) => {
      const project = sourceAuthority?.project(projectId);
      return project?.state === 'active' ? project.canonicalPath : undefined;
    },
    loadLocalSkills: () => readSettingsState()?.loadLocalSkills === true,
  });
}

function agentControlContext(
  identity: SessionIdentity | ChildSessionIdentity
): AgentControlContext | undefined {
  const root = 'parent' in identity ? identity.parent : identity;
  const conversation = sourceAuthority?.conversation(root.sessionId);
  const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
  if (project?.state !== 'active') return undefined;
  return {
    owner: { ownerId: root.sessionId, projectId: project.projectId, kind: 'chatSession' },
    actor: {
      kind: 'agent',
      actorId: root.sessionId,
      ownerId: root.sessionId,
      projectId: project.projectId,
      identity: root,
    },
  };
}

async function runAgentControl(
  identity: SessionIdentity | ChildSessionIdentity,
  requestId: string,
  request: Extract<AgentWorkerEvent, { type: 'agent-control-invoke' }>['request'],
  signal: AbortSignal
): Promise<AgentControlToolResponse> {
  const context = agentControlContext(identity);
  if (!context || !agentService) {
    return { ok: false, code: 'runtime-unavailable', error: 'Agent control is unavailable.' };
  }
  const base = { context, requestId };
  switch (request.operation) {
    case 'spawn': {
      const spawned = await agentService.spawn({
        ...base,
        mode: request.mode,
        ...(request.name ? { name: request.name } : {}),
        description: request.description,
        prompt: request.prompt,
        ...(request.agentType ? { agentType: request.agentType } : {}),
        ...(request.model ? { model: request.model } : {}),
        ...(request.thinking ? { thinking: request.thinking } : {}),
        ...(request.schema !== undefined ? { schema: request.schema } : {}),
        ...(request.gate ? { gate: request.gate } : {}),
      });
      if (!spawned.ok || !request.wait) return spawned;
      const waited = await agentService.wait(
        {
          context,
          requestId: `${requestId}:wait`,
          runIds: [spawned.value.runId],
          until: 'all',
          ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
        },
        signal
      );
      return waited.ok ? { ok: true, value: { ...spawned.value, report: waited.value } } : waited;
    }
    case 'send': {
      const sent = await agentService.send({
        ...base,
        agentId: request.agentId,
        message: request.message,
        delivery: request.delivery,
        ...(request.expectedRunId ? { expectedRunId: request.expectedRunId } : {}),
        ...(request.schema !== undefined ? { schema: request.schema } : {}),
        ...(request.gate ? { gate: request.gate } : {}),
      });
      if (!sent.ok || !request.wait) return sent;
      const waited = await agentService.wait(
        {
          context,
          requestId: `${requestId}:wait`,
          runIds: [sent.value.runId],
          until: 'all',
          ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
        },
        signal
      );
      return waited.ok ? { ok: true, value: { ...sent.value, report: waited.value } } : waited;
    }
    case 'wait':
      return agentService.wait(
        {
          ...base,
          runIds: request.runIds,
          until: request.until,
          ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
        },
        signal
      );
    case 'report':
      return agentService.report({ ...base, runId: request.runId });
    case 'list':
      return agentService.list({
        ...base,
        ...(request.status ? { status: request.status } : {}),
        ...(request.cursor ? { cursor: request.cursor } : {}),
        limit: request.limit,
      });
    case 'message':
      return agentService.message({ ...base, to: request.to, text: request.text });
    case 'stop':
      return agentService.stop({ ...base, runId: request.runId });
    case 'dismiss':
      return agentService.dismiss({ ...base, agentId: request.agentId });
  }
}

/** Main keeps the latest folded Plan state per live generation, for that-generation plugin policy. */
const pluginPlanStates = new PluginPlanStates();
const imageGenerationBridge = new ImageGenerationBridge({
  allowed: (identity) => {
    if (
      'parent' in identity ||
      !currentBrowserIdentity(identity) ||
      !isImageGenerationSessionEnabled(identity) ||
      rootSessionId(identity) !== identity.sessionId ||
      !pluginPlanStates.allows(identity)
    )
      return false;
    const conversation = sourceAuthority?.conversation(identity.sessionId);
    if (!conversation || conversation.lifecycle === 'ended') return false;
    const state = readSettingsState();
    return !resolveDisabledBuiltinTools(state?.disabledBuiltinTools, {
      disabledBuiltinTools: projectDisabledBuiltinTools(
        state?.projects,
        projectIdFor(identity.sessionId)
      ),
    }).includes('image_generation');
  },
  cwd: (identity) => pluginProjectRoot(identity.sessionId),
  config: (tool) => resolveImageProvider(readSettingsState(), tool, independentImageProvider()),
  run: generateImage,
  reply: ({ identity, requestId }, result) => {
    sendAgentCommand({ type: 'image-generation-result', identity, requestId, ok: true, result });
  },
});
const pluginMcp = new PluginMcpRequests((command) => sendAgentCommand(command).ok);

function pluginTargetIdentity(sessionId: string | null) {
  if (!sessionId || !localPluginConversation(sessionId)) return null;
  const identity = agentSessionIndex.currentIdentity(sessionId);
  return identity && !('parent' in identity) ? identity : null;
}

function localPluginConversation(sessionId: string): boolean {
  const conversation = sourceAuthority?.conversation(sessionId);
  const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
  return (
    !!conversation &&
    conversation.kind === 'root' &&
    conversation.lifecycle !== 'ended' &&
    !conversation.superAssistant &&
    project?.state === 'active' &&
    project.kind !== 'ssh'
  );
}
export function pluginSessionGeneration(sessionId: string): string | null {
  const identity = pluginTargetIdentity(sessionId);
  return identity && agentSessionIndex.isReady(identity) ? identity.generation : null;
}

/** Everything a plugin asks Main to do on behalf of a session re-checks that session's live state. */
async function pluginInvocationPolicy(target: McpTarget) {
  const blocked = { allowWrite: false, allowMcpCall: false };
  const identity = pluginTargetIdentity(target.sessionId);
  if (!identity || !target.projectRoot) return blocked;
  if (
    target.agent ||
    target.sessionGeneration !== identity.generation ||
    target.projectRoot !== pluginProjectRoot(identity.sessionId)
  )
    return blocked;
  if (!agentSessionIndex.isReady(identity)) return blocked;
  if (!pluginPlanStates.allows(identity)) return blocked;
  if (swarmService?.isCoordinatorReadOnly(identity.sessionId)) return blocked;
  return { allowWrite: true, allowMcpCall: true };
}

function pluginMcpServers() {
  return pluginHostMcpServers();
}

/**
 * 插件浏览器桥的真实依赖：本机根会话（必须已就绪）、tab 归属与 BrowserHost 队列。
 * 域名与 op 校验、动作前后复查都在 createPluginBrowserBridge 里，便于单测。
 */
function pluginBrowserDeps() {
  const uiReadAllowed = (input: PluginBrowserBridgeInput) => {
    if (
      input.kind !== 'ui' ||
      input.op !== 'read_range' ||
      input.agent ||
      !input.sessionId ||
      !localPluginConversation(input.sessionId) ||
      !input.projectRoot ||
      input.projectRoot !== pluginProjectRoot(input.sessionId)
    )
      return false;
    const state = readSettingsState() ?? {};
    return !resolveDisabledBuiltinTools(state.disabledBuiltinTools, {
      disabledBuiltinTools: projectDisabledBuiltinTools(
        state.projects,
        projectIdFor(input.sessionId)
      ),
    }).includes('browser');
  };
  return {
    authorizeSession: (input: PluginBrowserBridgeInput) => {
      if (input.kind === 'ui' && input.op === 'read_range') {
        if (!uiReadAllowed(input))
          return {
            ok: false as const,
            code: 'PERMISSION_DENIED',
            message: '当前项目或浏览器权限不允许读取这张表',
          };
        const conversation = sourceAuthority!.conversation(input.sessionId!)!;
        return {
          ok: true as const,
          sessionKey: input.sessionId!,
          authorityVersion: conversation.version,
        };
      }
      const identity = pluginTargetIdentity(input.sessionId);
      if (
        !identity ||
        input.agent ||
        !localPluginConversation(identity.sessionId) ||
        !agentSessionIndex.isReady(identity) ||
        input.sessionGeneration !== identity.generation ||
        !input.projectRoot ||
        input.projectRoot !== pluginProjectRoot(identity.sessionId)
      )
        return { ok: false as const, code: 'NO_SESSION', message: '插件浏览器会话不可用' };
      if (!currentBrowserIdentity(identity))
        return { ok: false as const, code: 'ABORTED', message: '浏览器会话已失效' };
      if (!browserToolAllowed(identity))
        return { ok: false as const, code: 'PERMISSION_DENIED', message: '当前会话未启用浏览器' };
      return { ok: true as const, sessionKey: identity.sessionId };
    },
    isSessionCurrent: (input: PluginBrowserBridgeInput, grant: { authorityVersion?: number }) => {
      if (input.kind === 'ui' && input.op === 'read_range')
        return (
          uiReadAllowed(input) &&
          sourceAuthority?.conversation(input.sessionId!)?.version === grant.authorityVersion
        );
      const identity = pluginTargetIdentity(input.sessionId);
      return (
        !!identity &&
        currentBrowserIdentity(identity) &&
        browserToolAllowed(identity) &&
        input.sessionGeneration === identity.generation
      );
    },
    authoritativeUrl: (sessionKey: string, tabId: string) => {
      try {
        return browserHost.tabUrl(tabId, sessionKey);
      } catch {
        // 未知 tab 与跨会话 tab 走同一句拒绝，不透露别的会话有没有这个 tab
        return null;
      }
    },
    currentTabId: (sessionKey: string) => browserHost.agentTabId(sessionKey),
    run: (run: PluginBrowserRunInput) =>
      browserHost.invoke(run.sessionKey, run.op, run.params, {
        signal: run.signal,
        guard: run.guard,
      }),
    inspect: (inspect: PluginBrowserInspectInput) =>
      browserHost.inspectElements(inspect.tabId, inspect.sessionKey, inspect.selector, {
        signal: inspect.signal,
        guard: inspect.guard,
      }),
  };
}

async function wireNativePluginHost(): Promise<void> {
  // 插件宿主只在真正需要时加载；测试与无插件场景不需要它的独立进程入口。
  const {
    getExtensionPlugins,
    setPluginBrowserBridge,
    setPluginInvocationPolicy,
    setPluginMcpBridge,
    setPluginSessionDirectory,
  } = await import('../services/extensionPlugins');
  setPluginInvocationPolicy(pluginInvocationPolicy);
  setPluginBrowserBridge(createPluginBrowserBridge(pluginBrowserDeps()));
  registerPluginSessionBridge((sessionId) => {
    const identity = pluginTargetIdentity(sessionId);
    return identity &&
      agentSessionIndex.isReady(identity) &&
      localPluginConversation(sessionId) &&
      pluginProjectRoot(sessionId)
      ? identity
      : undefined;
  });
  const sessionSource = () => ({
    conversations: (sourceAuthority?.projection().conversations ?? []).filter((conversation) =>
      localPluginConversation(conversation.conversationId)
    ),
    persisted: (id: string) => agentSessionIndex.persistedConversation(id),
    running: (id: string) => agentSessionIndex.workspaceTreeRunning(id),
    state: (id: string) => pluginSessionStates.status(id).state,
  });
  setPluginSessionDirectory({
    list: (origin) =>
      localPluginConversation(origin) ? listProjectSessions({ ...sessionSource(), origin }) : [],
    listAll: () =>
      listAllSessions({
        ...sessionSource(),
        projects: (sourceAuthority?.projection().projects ?? []).filter(
          (project) => project.kind !== 'ssh'
        ),
      }),
    listWorkspace: (root) =>
      listAllSessions({
        ...sessionSource(),
        conversations: sessionSource().conversations.filter(
          (conversation) => pluginProjectRoot(conversation.conversationId) === root
        ),
        projects: (sourceAuthority?.projection().projects ?? []).filter(
          (project) => project.kind !== 'ssh'
        ),
      }).filter((session) => !session.archived),
    workspaceRoot: (id) => (localPluginConversation(id) ? pluginProjectRoot(id) : null),
    status: (id) => {
      if (!localPluginConversation(id))
        return { sessionId: id, state: 'idle', pendingAsks: 0, pendingApprovals: 0 };
      const status = pluginSessionStates.status(id);
      return status.state === 'idle' && agentSessionIndex.workspaceTreeRunning(id)
        ? { ...status, state: 'running' }
        : status;
    },
  });
  setPluginMcpBridge({
    mcpTools: (_target, signal) => {
      const identity = pluginTargetIdentity(_target.sessionId);
      if (
        !identity ||
        _target.agent ||
        !agentSessionIndex.isReady(identity) ||
        _target.sessionGeneration !== identity.generation
      )
        return Promise.reject(new Error('Plugin MCP session is unavailable'));
      return pluginMcp.list({ identity, servers: pluginMcpServers() }, signal);
    },
    mcpCall: (_target, server, tool, args, signal) => {
      const identity = pluginTargetIdentity(_target.sessionId);
      if (
        !identity ||
        _target.agent ||
        !agentSessionIndex.isReady(identity) ||
        _target.sessionGeneration !== identity.generation
      )
        return Promise.reject(new Error('Plugin MCP session is unavailable'));
      return pluginMcp.call({ identity, servers: pluginMcpServers(), server, tool, args }, signal);
    },
  });
  // 只读取已启用插件的描述与资源，不执行插件代码；插件进程在首次真实调用时才启动。
  const service = getExtensionPlugins();
  setNativePluginResources((presetId) => service.sessionResources(presetId) as never);
}

export function registerAgentHandlers(): void {
  deviceRequestsDisposed = false;
  cancelBrowserRequests();
  seenBrowserRequests.clear();
  seenDesignRequests.clear();
  endedBrowserGenerations.clear();
  pausedBrowserGenerations.clear();
  setBrowserCancellationListener(cancelBrowserRequests);
  setDesignSettingsListener(() => {
    for (const entry of pendingDesign.values())
      if (!designToolAllowed(entry.identity))
        cancelDesignRequests(entry.identity, 'Design tool is disabled');
  });
  wirePairAgentBridge();
  wireChromeCompanionAgent();
  wirePairSessionHost();
  setSpeechCorrector(voiceCorrection);
  const agentDataDir = path.join(app.getPath('userData'), 'agent');
  sourceAuthority = new SourceAuthorityRegistry({
    registryFile: path.join(agentDataDir, 'source-registry.json'),
    safeSessionRoot: path.join(agentDataDir, 'sessions'),
    legacySettings: readSettings,
    resolveSshConnection: (id) => {
      const row = getSshConnectionStore().getSecret(id);
      return row ? { host: row.host, user: row.user, name: row.name } : null;
    },
    onChanged: (projection) => {
      sendToAllWindows(IPC_CHANNELS.SOURCE_AUTHORITY_CHANGED, projection);
    },
  });
  // OS 的 /tmp 等上层别名先正规化；scratch helper 仍拒绝自身或子目录的符号链接。
  void wireNativePluginHost().catch((error) => {
    console.warn('[plugins] native plugin host unavailable:', error);
  });
  sourceAuthority.ensureScratchProject(path.join(realpathSync(app.getPath('userData')), 'scratch'));
  setBrowserFileRootResolver((conversationId) => {
    const rootId = agentSessionIndex.workspaceRoot(conversationId);
    const conversation = sourceAuthority?.conversation(rootId);
    const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
    const cwd = pickBrowserFileRoot({
      conversation,
      project,
      worktree: sessionWorktree(rootId),
    });
    if (!cwd) return null;
    try {
      return statSync(cwd).isDirectory() ? cwd : null;
    } catch {
      return null;
    }
  });
  sourceBindings = new ActiveConversationRegistry({
    authority: sourceAuthority,
    sessionIndex: agentSessionIndex,
    isMainWebContents,
    resolveDefaultModel: () => {
      const state = asRecord(asRecord(readSettings()?.['enso-settings'])?.state);
      const selection = asRecord(state?.defaultModel);
      return selection &&
        typeof selection.providerId === 'string' &&
        typeof selection.modelId === 'string'
        ? { providerId: selection.providerId, modelId: selection.modelId }
        : null;
    },
  });
  // Access history and revocation survive worker eviction; issuing or answering calls requires
  // both the durable local-root authority and a live, unpaused generation.
  const localDeviceSession = (sessionId: string) => {
    const conversation = sourceAuthority?.conversation(sessionId);
    if (
      conversation?.kind !== 'root' ||
      conversation.lifecycle === 'ended' ||
      conversation.superAssistant
    )
      return null;
    const project = sourceAuthority?.project(conversation.projectId);
    if (project?.state !== 'active' || project.kind === 'ssh') return null;
    return {
      sessionId,
      agentName: conversation.displayTitle ?? sessionId,
      projectPath: project.canonicalPath,
    };
  };
  const deviceAuthority = (identity: SessionIdentity) => {
    if (
      deviceRequestsDisposed ||
      'parent' in identity ||
      !currentBrowserIdentity(identity) ||
      !agentSessionIndex.isReady(identity)
    )
      return null;
    const local = localDeviceSession(identity.sessionId);
    return local ? { ...local, approvalMode: getSessionApprovalMode(identity) } : null;
  };
  bindDeviceToolMain({
    authority: deviceAuthority,
    toolEnabled: _mobileToolAllowed,
    changed: (entry) => sendToAllWindows(IPC_CHANNELS.DEVICE_ACCESS_CHANGED, entry),
  });
  registerDeviceAccessHandlers(
    (id) => !!localDeviceSession(id),
    (id) => {
      const identity = exactIdentity(id);
      return !!identity && identity.sessionId === id && !!deviceAuthority(identity);
    }
  );
  dispatchService = new AgentDispatchService({
    sourceRegistry: sourceBindings,
    sessionIndex: agentSessionIndex,
    readStoredOauthCredentialKeys,
    emitRendererEvent: broadcastAgentEvent,
    emitDispatchEvent: (ownerWebContentsId, dispatchEvent) => {
      const owner = webContents.fromId(ownerWebContentsId);
      if (owner && !owner.isDestroyed()) {
        owner.send(IPC_CHANNELS.AGENT_DISPATCH_EVENT, dispatchEvent);
      }
    },
    host: {
      registrySnapshot: agentTypeRegistrySnapshot,
      // 派发继承父会话模型：父会话是虚拟模型时子会话同样按虚拟模型路由
      resolveModel: (providerId, modelId, credentialKeys) =>
        resolveModelSelection(providerId, modelId, credentialKeys, { allowVirtual: true }),
      resolveAgentType: (typeKey, parentModel, credentialKeys, parentConversationId, swarmModel) =>
        resolveAgentTypeSpawnConfig(
          typeKey,
          parentModel,
          credentialKeys,
          parentConversationId
            ? {
                parentSessionId: parentConversationId,
                ...(swarmModel ? { swarmModel } : {}),
                projectId: projectIdFor(parentConversationId),
                remote: remoteConfigFor(parentConversationId) !== undefined,
              }
            : undefined
        ),
      resolveSubagentModel: resolveSubagentModelSelection,
      spawnParent: spawnBoundSession,
      spawnChild: spawnChildSession,
      promptChild: promptChildSession,
      appendCustomEntry: appendSessionCustomEntry,
      dismissChild: dismissChildSession,
      resumeCoworker: resumeCoworkerSession,
    },
    registerCapabilityInvocation: (context) => capabilityGateway.registerInvocation(context),
    terminateGeneration: (child) => capabilityGateway.terminateGeneration(child),
  });

  agentService = new AgentService({
    collaboration: () => readSettingsState()?.collaboration,
    notify: (context, text, urgent) => {
      // 投给父会话当前 generation：换代前派出的 Run 结束后照样通知接续的会话
      const identity = rootIdentity(context.owner.ownerId);
      if (identity) sendAgentCommand({ type: 'agent-notify', identity, text, urgent });
    },
    onProgress: (ownerId, runs) => subagentProgressPush.update(ownerId, runs),
    onRunSettled: (identity, run, error) => {
      if (run.finishedAt === undefined) return;
      broadcastAgentEvent({
        type: 'subagent-run-settled',
        identity,
        run: {
          runId: run.runId,
          status: run.status,
          startedAt: run.startedAt ?? run.createdAt,
          finishedAt: run.finishedAt,
          ...(error !== undefined ? { error } : {}),
        },
      });
    },
    allowedModes: (context) => {
      const state = readSettingsState() ?? {};
      const projects = Array.isArray(state.projects) ? state.projects : [];
      const project =
        sourceAuthority?.project(context.owner.projectId)?.kind === 'scratch'
          ? undefined
          : (projects.find(
              (entry) =>
                entry &&
                typeof entry === 'object' &&
                (entry as { id?: unknown }).id === context.owner.projectId
            ) as { disabledBuiltinTools?: unknown; subagentAllowedModes?: unknown } | undefined);
      const disabled = resolveDisabledBuiltinTools(state.disabledBuiltinTools, {
        disabledBuiltinTools: project?.disabledBuiltinTools,
      });
      if (disabled.includes('subagent')) return new Set();
      return new Set(
        effectiveSubagentAllowedModes(
          project?.subagentAllowedModes ?? state.subagentAllowedModes,
          disabled
        )
      );
    },
    runtime: {
      spawn: (input) =>
        dispatchService!.spawnControlledAgent({
          agentId: input.agentId,
          parentConversationId: input.context.owner.ownerId,
          name: input.name ?? input.description,
          mode: input.mode,
          ...(input.agentType ? { agentType: input.agentType } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.thinking ? { thinking: input.thinking } : {}),
        }),
      prompt: async (input) =>
        promptChildSession(
          input.identity,
          input.runId,
          {
            text: input.prompt,
            images: [],
            fileMentions: [],
            // 只有 AgentService 的子代理 Run 计请求预算
          },
          true
        ),
      steer: async (input) => steerSession(input.identity, input.prompt),
      stop: async (input) => abortSession(input.identity),
      dismiss: async (input) => dismissChildSession(input.identity.parent, input.identity, false),
      validate: async (input) => {
        const source = sourceBindings?.resolveParentSource(input.context.owner.ownerId);
        if (!source) return { ok: false, error: 'Agent parent workspace is unavailable.' };
        const cwd = authoritativeSpawnCwd(source.parentConversationId);
        if (!cwd) return { ok: false, error: 'Agent parent workspace is unavailable.' };
        return validateAgentRun({
          cwd,
          ...(input.text !== undefined ? { text: input.text } : {}),
          ...(input.schema !== undefined ? { schema: input.schema } : {}),
          ...(input.gate ? { gate: input.gate } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        });
      },
    },
  });

  const swarmWorkingCopy = new WorkingCopyService({
    root: path.join(app.getPath('userData'), 'swarm', 'working-copies'),
    resolveGit: resolveSystemGit,
  });
  swarmService = new SwarmService({
    workingCopy: swarmWorkingCopy,
    runtime: {
      resolveCoordinatorCwd: (conversationId) => authoritativeSpawnCwd(conversationId) ?? undefined,
      resolveParentIdentity: (conversationId) => {
        const parent = rootIdentity(conversationId);
        return parent && agentSessionIndex.isReady(parent) && !agentSessionIndex.isDetached(parent)
          ? parent
          : undefined;
      },
      isWorkerReady: (identity) =>
        agentSessionIndex.isReady(identity) && !agentSessionIndex.isDetached(identity),
      isSwarmAllowedForConversation: (conversationId) => {
        const parent = rootIdentity(conversationId);
        if (!parent || !pluginPlanStates.allows(parent)) return false;
        if (!normalizeSwarmSettings(readSettingsState()?.swarm).enabled) return false;
        if (remoteConfigFor(conversationId) !== undefined) return false;
        const pid = projectIdFor(conversationId);
        const project = pid ? sourceAuthority?.project(pid) : undefined;
        return project?.kind !== 'ssh';
      },
      getLimits: () => swarmLimitsFromSettings(normalizeSwarmSettings(readSettingsState()?.swarm)),
      appendSwarmEvents,
      readPersistedSwarmEvents: (conversationId) => {
        const sessionDir = path.join(app.getPath('userData'), 'agent', 'sessions');
        const fromAuthority = sourceAuthority?.conversation(conversationId)?.sessionFile;
        const persisted = agentSessionIndex.persistedConversation(conversationId);
        const fromIndex =
          typeof persisted?.sessionFile === 'string' ? persisted.sessionFile : undefined;
        const file = fromAuthority ?? fromIndex;
        return file ? readSwarmEventsFromJsonl(file, sessionDir) : [];
      },
      spawnWorker: (input) => {
        const settings = normalizeSwarmSettings(readSettingsState()?.swarm);
        const thinking = parseSwarmThinking(input.thinking);
        if (input.thinking !== undefined && !thinking) {
          throw new Error('Invalid worker thinking level.');
        }
        return dispatchService!.spawnSwarmWorker({
          parentConversationId: input.parentConversationId,
          memberName: input.memberName,
          kind: input.kind,
          cwd: input.cwd,
          ...(input.agentType ? { agentType: input.agentType } : {}),
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.preferredModel ? { preferredModel: input.preferredModel } : {}),
          ...(input.preferredModelPreset
            ? { preferredModelPreset: input.preferredModelPreset }
            : {}),
          ...(input.preferredThinking ? { preferredThinking: input.preferredThinking } : {}),
          defaultModel: resolveSwarmRoleDefaultModel(settings, input.kind),
          defaultThinking: settings.roleDefaultThinking[input.kind],
          ...(thinking ? { thinking } : {}),
          swarmChild: input.swarmChild,
          ...(input.resumeFile ? { resumeFile: input.resumeFile } : {}),
        });
      },
      promptCoordinator: (parentIdentity, text) =>
        sendAgentCommand({ type: 'agent-notify', identity: parentIdentity, text, urgent: true }),
      promptWorker: (child, text, turnId) =>
        promptChildSession(child, turnId, {
          text,
          images: [],
          fileMentions: [],
        }),
      steerWorker: (child, text, deliveryId) => steerSession(child, text, undefined, deliveryId),
      withdrawSteer,
      abortSession: (identity) => {
        abortSession(identity);
      },
      dismissWorker: (parent, child) => {
        dismissChildSession(parent, child, false);
      },
      syncSwarmGates: (identity, patch) => {
        syncSwarmGates(identity, patch);
      },
      emitRendererEvent: (event) => {
        broadcastSwarmEvent(event);
      },
    },
  });
  bindSwarmService(swarmService);
  setInterval(() => {
    void swarmService?.checkStuckAll().catch(() => {});
  }, 60_000).unref();
  const SWARM_COPY_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
  setTimeout(() => {
    void swarmWorkingCopy.prune(SWARM_COPY_RETENTION_MS).catch(() => {});
  }, 30_000).unref();
  setInterval(
    () => {
      void swarmWorkingCopy.prune(SWARM_COPY_RETENTION_MS).catch(() => {});
    },
    6 * 60 * 60 * 1000
  ).unref();

  const humanTimeouts = new HumanRequestTimeouts({
    now: Date.now,
    expire: (identity, kind, requestId) => {
      sendAgentCommand({ type: 'request-timeout', identity, kind, requestId });
    },
  });
  setInterval(() => humanTimeouts.check(), 1000).unref();
  powerMonitor.on('resume', () => humanTimeouts.check());

  setAgentEventListener((incoming) => {
    if (
      incoming.type === 'snapshot' &&
      incoming.sessionId &&
      companionSessions.has(incoming.sessionId)
    )
      return;
    const workerEvent =
      incoming.type === 'snapshot'
        ? {
            ...incoming,
            sessions: incoming.sessions.filter(
              ({ identity }) =>
                !companionSessions.has(rootSessionId(identity)) &&
                !retiredCompanionGenerations.has(browserGenerationKey(identity))
            ),
          }
        : incoming;
    const owner =
      'identity' in workerEvent
        ? workerEvent.identity
        : workerEvent.type === 'capability-invoke'
          ? workerEvent.child
          : undefined;
    if (owner && retiredCompanionGenerations.has(browserGenerationKey(owner))) return;
    const companion = owner && companionSessions.get(rootSessionId(owner));
    if (companion && owner) {
      if (!sameBrowserIdentity(companion.identity, owner)) return;
      if (workerEvent.type !== 'browser-invoke' && workerEvent.type !== 'browser-cancel') {
        humanTimeouts.observe(workerEvent);
        observeCompanionEvent(companion, workerEvent);
        return;
      }
    }
    const remoteStart =
      workerEvent.type === 'parent-ready' ||
      workerEvent.type === 'parent-rejected' ||
      workerEvent.type === 'parent-ended'
        ? remoteSessionStarts.get(workerEvent.identity.sessionId)
        : undefined;
    if (
      remoteStart &&
      'identity' in workerEvent &&
      !sameBrowserIdentity(remoteStart.identity, workerEvent.identity)
    )
      return;
    if (remoteStart && workerEvent.type === 'parent-ready')
      remoteStart.sessionFile = workerEvent.sessionFile;
    if (remoteStart?.discarded) {
      if (workerEvent.type === 'parent-ended') cleanDiscardedRemoteSession(remoteStart);
      return;
    }
    // Plugin side-agent output belongs only to its initiating process, never chat/history/pair.
    if (workerEvent.type === 'plugin-agent-event') return;
    // MCP 旁路事件不属于任何会话：只转发到独立通道 / 落 token，不进 dispatch 与会话广播
    if (workerEvent.type === 'mcp-status') {
      recordMcpStatus(workerEvent);
      pushMcpStatus(workerEvent);
      return;
    }
    if (workerEvent.type === 'worker-exited') {
      forwardChromeCompanionAgentEvent(workerEvent);
      for (const session of companionSessions.values()) {
        session.workerExited = true;
        cleanCompanionSession(session);
      }
      retiredCompanionGenerations.clear();
      for (const start of remoteSessionStarts.values()) {
        start.workerExited = true;
        if (start.discarded) cleanDiscardedRemoteSession(start);
      }
      imageGenerationBridge.reset();
      cancelBrowserRequests();
      seenBrowserRequests.clear();
      seenDesignRequests.clear();
      endedBrowserGenerations.clear();
      pausedBrowserGenerations.clear();
      for (const controller of pendingAgentControl.values()) controller.abort();
      pendingAgentControl.clear();
      for (const controller of pendingComputer.values()) controller.abort();
      pendingComputer.clear();
      for (const entry of pendingPluginTools.values()) entry.controller.abort();
      pendingPluginTools.clear();
      computerHost.closeAll();
      for (const targetId of pendingWorktreeForks.keys()) discardForkWorktree(targetId);
      // worker 死后连接全部失效：清掉残留状态，避免设置页长期显示假 ready
      clearMcpStatuses();
      pushMcpStatus({ type: 'mcp-status-cleared' });
    }
    // 手动重读结果按 requestId 在 agentHost 结算给 invoke 等待者；无主的迟到结果直接丢弃，
    // 绝不进普通事件流（renderer 的 snapshot 分支有 started / 审批副作用）
    if (
      workerEvent.type === 'session-reloaded' ||
      workerEvent.type === 'workspace-lock-result' ||
      workerEvent.type === 'oauth-pool-select' ||
      workerEvent.type === 'mcp-oauth-refresh' ||
      workerEvent.type === 'plugin-mcp-result' ||
      workerEvent.type === 'workspace-unlock-result'
    )
      return;
    if (!companion) {
      if (dispatchService?.observe(workerEvent) === false) return;
      observePluginPlanEvent(pluginPlanStates, workerEvent);
      agentService?.observe(workerEvent);
      swarmService?.observeWorkerEvent(workerEvent);
    }
    humanTimeouts.observe(workerEvent);
    if (workerEvent.type === 'design-hook') {
      // Stop follows abort/release: the action admission pause must not suppress history hooks.
      const current = agentSessionIndex.currentIdentity(workerEvent.identity.sessionId);
      if (
        current &&
        sameBrowserIdentity(current, workerEvent.identity) &&
        !endedBrowserGenerations.has(browserGenerationKey(workerEvent.identity))
      )
        emitDesignHook(workerEvent.identity, workerEvent.event, workerEvent.prompt);
      return;
    }
    if (
      workerEvent.type === 'parent-ended' ||
      workerEvent.type === 'parent-rejected' ||
      workerEvent.type === 'child-ended' ||
      workerEvent.type === 'child-rejected'
    ) {
      const current = agentSessionIndex.currentIdentity(workerEvent.identity.sessionId);
      if (
        current &&
        sameBrowserIdentity(current, workerEvent.identity) &&
        !endedBrowserGenerations.has(browserGenerationKey(workerEvent.identity))
      )
        emitDesignHook(workerEvent.identity, 'session-end');
      endedBrowserGenerations.add(browserGenerationKey(workerEvent.identity));
      cancelBrowserRequests(workerEvent.identity);
    }
    if (
      (workerEvent.type === 'parent-ready' || workerEvent.type === 'child-ready') &&
      agentSessionIndex.isAlive(workerEvent.identity.sessionId)
    ) {
      const current = agentSessionIndex.currentIdentity(workerEvent.identity.sessionId);
      if (current && sameBrowserIdentity(current, workerEvent.identity))
        endedBrowserGenerations.delete(browserGenerationKey(workerEvent.identity));
    }
    for (const entry of pendingBrowser.values()) {
      if (
        (!currentBrowserIdentity(entry.identity) && !canReportCancelledBrowserBatch(entry)) ||
        !browserToolAllowed(entry.identity)
      )
        cancelBrowserRequests(entry.identity);
    }
    for (const entry of pendingDesign.values()) {
      if (!currentBrowserIdentity(entry.identity) || !designToolAllowed(entry.identity))
        cancelDesignRequests(entry.identity);
    }
    if (workerEvent.type === 'turn-completed' || workerEvent.type === 'turn-failed') {
      cancelBrowserRequests(workerEvent.identity);
      const file = agentSessionIndex.sessionFile(workerEvent.identity);
      if (file) {
        void ingestSessionJsonl(
          path.join(app.getPath('userData'), 'agent', 'sessions'),
          file
        ).catch(() => {});
      }
    }
    if (workerEvent.type === 'parent-ready') {
      sourceAuthority?.markReady(
        workerEvent.identity.sessionId,
        workerEvent.sessionFile,
        workerEvent.model
      );
      sourceBindings?.invalidateBindingsForConversation(workerEvent.identity.sessionId);
    }
    for (const observe of remoteWorkerReceipts) observe(workerEvent);
    // 非 STALE 的 parent-rejected 只来自 spawn 失败：真实原因落主进程日志，renderer 侧会被后续 STALE 掩盖
    if (
      workerEvent.type === 'parent-rejected' &&
      !workerEvent.reason.startsWith(STALE_SESSION_ERROR)
    ) {
      const selection = sourceAuthority?.conversation(workerEvent.identity.sessionId)?.selection;
      console.warn('[agent] spawn rejected', {
        sessionId: workerEvent.identity.sessionId,
        generation: workerEvent.identity.generation,
        providerId: selection?.providerId,
        modelId: selection?.modelId,
        reason: workerEvent.reason,
      });
    }
    if (workerEvent.type === 'fork-done') {
      const pending = pendingWorktreeForks.get(workerEvent.targetConversationId);
      if (
        !pending ||
        pending.identity.sessionId !== workerEvent.identity.sessionId ||
        pending.identity.generation !== workerEvent.identity.generation
      )
        return;
      const target = sourceAuthority?.conversation(workerEvent.targetConversationId);
      if (
        workerEvent.sessionFile &&
        !workerEvent.error &&
        target &&
        target.lifecycle !== 'ended' &&
        (!pending.worktree || sessionWorktree(workerEvent.targetConversationId))
      ) {
        pendingWorktreeForks.delete(workerEvent.targetConversationId);
        sourceAuthority?.markReady(
          workerEvent.targetConversationId,
          workerEvent.sessionFile,
          target.selection ?? { providerId: 'unknown', modelId: 'unknown' },
          workerEvent.entryId
            ? { conversationId: workerEvent.identity.sessionId, entryId: workerEvent.entryId }
            : target.forkedFrom
        );
      } else {
        discardForkWorktree(workerEvent.targetConversationId);
        if (workerEvent.sessionFile)
          removeConversationSessionFiles({
            sessionDir: path.join(app.getPath('userData'), 'agent', 'sessions'),
            conversationId: workerEvent.targetConversationId,
            sessionFile: workerEvent.sessionFile,
          });
        if (target) {
          const removed = sourceAuthority?.removeConversation({
            requestId: randomUUID(),
            conversationId: target.conversationId,
            version: target.version,
          });
          if (removed?.accepted) destroyDeviceSession(target.conversationId);
        }
        broadcastAgentEvent({
          ...workerEvent,
          sessionFile: undefined,
          error: workerEvent.error ?? 'Fork target is unavailable.',
        });
        return;
      }
    }
    if (workerEvent.type === 'capability-invoke') {
      handleCapabilityInvoke(workerEvent);
      return;
    }
    // 回合结束：agent 开的无头 tab 关掉（用户正看的 / 锁住的不动）；parent-ended 强关
    if (workerEvent.type === 'turn-completed' || workerEvent.type === 'turn-failed') {
      void browserHost.closeForSession(workerEvent.identity.sessionId);
    }
    if (workerEvent.type === 'turn-completed' || workerEvent.type === 'turn-failed') {
      cancelDeviceRequests(workerEvent.identity.sessionId, workerEvent.identity.generation);
    }
    if (workerEvent.type === 'child-ended') {
      void browserHost.closeForSession(workerEvent.identity.sessionId, { force: true });
    }
    if (workerEvent.type === 'parent-ended') {
      forgetParentToolProfile(workerEvent.identity.sessionId);

      void browserHost.closeForSession(workerEvent.identity.sessionId, { force: true });
      computerHost.close(workerEvent.identity.sessionId);
    }
    if (workerEvent.type === 'browser-cancel') {
      const pending = pendingBrowser.get(workerEvent.requestId);
      if (pending && sameBrowserIdentity(pending.identity, workerEvent.identity))
        abortBrowserRequest(workerEvent.requestId, pending, true);
      return;
    }
    if (workerEvent.type === 'image-generation-invoke') {
      void imageGenerationBridge.invoke(workerEvent);
      return;
    }
    if (workerEvent.type === 'image-generation-cancel') {
      imageGenerationBridge.cancel(workerEvent.identity, workerEvent.requestId);
      return;
    }
    if (workerEvent.type === 'design-cancel') {
      const entry = pendingDesign.get(workerEvent.requestId);
      if (entry && sameBrowserIdentity(entry.identity, workerEvent.identity)) {
        pendingDesign.delete(workerEvent.requestId);
        clearTimeout(entry.timer);
        entry.controller.abort();
      }
      return;
    }
    if (workerEvent.type === 'design-invoke') {
      const { identity, requestId, tool, params } = workerEvent;
      const reject = (error: string) =>
        sendDesignResultToSession(identity, requestId, { ok: false, error });
      if (!currentBrowserIdentity(identity)) {
        reject('Design session generation is stale or ended');
        return;
      }
      if (!designToolAllowed(identity)) {
        reject('Design tool is disabled or unavailable to this agent profile');
        return;
      }
      if (seenDesignRequests.has(requestId)) {
        reject('Design requestId has already been used');
        return;
      }
      if (seenDesignRequests.size >= 100_000) {
        reject('Design request budget exhausted; restart the worker');
        return;
      }
      seenDesignRequests.add(requestId);
      const sessionId = rootSessionId(identity);
      const cwd = pluginProjectRoot(sessionId);
      if (!cwd) {
        const conversation = sourceAuthority?.conversation(sessionId);
        const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
        reject(
          project?.kind === 'ssh' ? '设计功能暂不支持远程项目' : 'Design workspace is unavailable'
        );
        return;
      }
      const controller = new AbortController();
      const timeoutMs = designToolTimeoutMs(tool);
      const timer = setTimeout(() => {
        if (pendingDesign.get(requestId)?.controller !== controller) return;
        pendingDesign.delete(requestId);
        controller.abort();
        if (currentBrowserIdentity(identity)) reject('Design action timed out');
      }, timeoutMs);
      timer.unref();
      const entry = { identity, controller, timer };
      pendingDesign.set(requestId, entry);
      const current = () =>
        pendingDesign.get(requestId) === entry &&
        !controller.signal.aborted &&
        currentBrowserIdentity(identity) &&
        designToolAllowed(identity);
      void (async () => {
        try {
          const result = await getDesignToolBroker().request({
            sessionId,
            cwd,
            tool,
            params,
            timeoutMs,
            signal: controller.signal,
          });
          if (current()) sendDesignResultToSession(identity, requestId, { ok: true, result });
        } catch (error) {
          if (current()) reject(error instanceof Error ? error.message : String(error));
        } finally {
          if (pendingDesign.get(requestId) === entry) pendingDesign.delete(requestId);
          clearTimeout(timer);
        }
      })();
      return;
    }
    if (workerEvent.type === 'browser-invoke') {
      const { identity, requestId, op, params } = workerEvent;
      const reject = (error: string) =>
        sendBrowserResultToSession(identity, requestId, { ok: false, error });
      if (!currentBrowserIdentity(identity)) {
        reject('Browser session generation is stale or ended');
        return;
      }
      if (!browserToolAllowed(identity) || (companion && !companionBrowserOps.has(op))) {
        reject('Browser tool is disabled or unavailable to this agent profile');
        return;
      }
      if (seenBrowserRequests.has(requestId)) {
        reject('Browser requestId has already been used');
        return;
      }
      if (seenBrowserRequests.size >= 100_000) {
        reject('Browser request budget exhausted; restart the worker');
        return;
      }
      seenBrowserRequests.set(requestId, browserGenerationKey(identity));
      if (
        op === 'downloads' &&
        params &&
        typeof params === 'object' &&
        'action' in params &&
        params.action === 'reveal'
      ) {
        reject('Only the user can reveal downloaded files');
        return;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => {
        const pending = pendingBrowser.get(requestId);
        if (pending?.controller !== controller) return;
        pendingBrowser.delete(requestId);
        controller.abort();
        if (currentBrowserIdentity(identity)) reject('Browser action timed out');
      }, 65_000);
      timer.unref();
      const entry: PendingBrowserRequest = { identity, controller, timer, batch: op === 'act' };
      pendingBrowser.set(requestId, entry);
      const current = () =>
        pendingBrowser.get(requestId) === entry &&
        !controller.signal.aborted &&
        currentBrowserIdentity(identity) &&
        browserToolAllowed(identity);
      void (async () => {
        const stampTarget = <T>(value: T): T =>
          companion ? withExternalBrowserTarget(value) : withBuiltinBrowserTarget(value);
        try {
          const result = companion
            ? await invokeChromeCompanionBrowser(identity.sessionId, op, params, {
                signal: controller.signal,
                guard: () => {
                  if (!current()) throw new Error('Browser session is no longer current');
                },
              })
            : await browserHost.invoke(identity.sessionId, op, params, {
                signal: controller.signal,
                turnSignal: browserTurnSignal(identity),
                ...(workerEvent.toolCallId ? { toolCallId: workerEvent.toolCallId } : {}),
                guard: () => {
                  if (!current()) throw new Error('Browser session is no longer current');
                },
              });
          if (current()) {
            sendBrowserResultToSession(identity, requestId, {
              ok: true,
              result: stampTarget(result),
            });
          } else if (
            pendingBrowser.get(requestId) === entry &&
            canReportCancelledBrowserBatch(entry) &&
            browserToolAllowed(identity)
          ) {
            const receipt = parseBrowserActInterruption(result);
            if (receipt) {
              const { observation: _observation, ...progress } = receipt;
              sendBrowserResultToSession(identity, requestId, {
                ok: true,
                result: stampTarget(progress),
              });
            }
          }
        } catch (error) {
          if (current()) reject(error instanceof Error ? error.message : String(error));
        } finally {
          if (pendingBrowser.get(requestId) === entry) pendingBrowser.delete(requestId);
          clearTimeout(timer);
        }
      })();
      return;
    }
    if (workerEvent.type === 'plugin-tool-cancel') {
      const pending = pendingPluginTools.get(workerEvent.requestId);
      if (pending && sameBrowserIdentity(pending.identity, workerEvent.identity))
        pending.controller.abort();
      return;
    }
    if (workerEvent.type === 'plugin-event' || workerEvent.type === 'plugin-intercept') {
      const { identity } = workerEvent;
      const current = agentSessionIndex.currentIdentity(identity.sessionId);
      if (
        !current ||
        current.generation !== identity.generation ||
        !agentSessionIndex.isAlive(identity.sessionId)
      )
        return;
      const sessionId = rootSessionId(identity);
      // A child cannot pretend to be the root or inject/transform its own input.
      if (!localPluginConversation(sessionId)) return;
      if (
        sessionId !== identity.sessionId &&
        (!workerEvent.agent || workerEvent.agent.sessionId !== identity.sessionId)
      )
        return;
      const projectRoot = pluginProjectRoot(sessionId);
      const agent = workerEvent.agent;
      const generation = agentSessionIndex.currentIdentity(sessionId)?.generation;
      if (!generation) return;
      if (workerEvent.type === 'plugin-event') {
        void getExtensionPlugins()
          .dispatchEvent({
            sessionId,
            projectRoot,
            generation,
            event: workerEvent.event,
            data: workerEvent.data,
            ...(agent ? { agent } : {}),
          })
          .catch((error) => console.warn('[plugins] event failed:', error));
      } else {
        const { requestId, event, payload } = workerEvent;
        if (agent && event !== 'tool_call') return;
        const service = getExtensionPlugins();
        const task =
          event === 'before_compact'
            ? service.dispatchEvent({ sessionId, projectRoot, generation, event, data: payload })
            : service.intercept({
                sessionId,
                projectRoot,
                generation,
                event,
                payload,
                ...(agent ? { agent } : {}),
              });
        void Promise.resolve(task).then(
          (result) =>
            sendPluginInterceptResultToSession(identity, requestId, {
              ok: true,
              ...(event === 'before_compact' ? {} : { result: result ?? {} }),
            }),
          (error: unknown) =>
            sendPluginInterceptResultToSession(identity, requestId, {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            })
        );
      }
      return;
    }
    if (workerEvent.type === 'plugin-tool-invoke') {
      const { identity, requestId, toolName, fingerprint, args } = workerEvent;
      const current = agentSessionIndex.currentIdentity(identity.sessionId);
      if (
        !current ||
        current.generation !== identity.generation ||
        !agentSessionIndex.isAlive(identity.sessionId)
      )
        return;
      const sessionId = rootSessionId(identity);
      if (!localPluginConversation(sessionId)) return;
      if (
        sessionId !== identity.sessionId &&
        (!workerEvent.agent || workerEvent.agent.sessionId !== identity.sessionId)
      )
        return;
      const controller = new AbortController();
      if (pendingPluginTools.has(requestId)) return;
      const root = agentSessionIndex.currentIdentity(sessionId);
      if (!root) return;
      const entry = { identity, root, controller };
      pendingPluginTools.set(requestId, entry);
      const stillCurrent = () =>
        pendingPluginTools.get(requestId) === entry &&
        !controller.signal.aborted &&
        agentSessionIndex.currentIdentity(identity.sessionId)?.generation === identity.generation &&
        agentSessionIndex.currentIdentity(root.sessionId)?.generation === root.generation &&
        agentSessionIndex.isAlive(identity.sessionId) &&
        !pausedBrowserGenerations.has(browserGenerationKey(identity)) &&
        !pausedBrowserGenerations.has(browserGenerationKey(root));
      void (async () => {
        const { getExtensionPlugins } = await import('../services/extensionPlugins');
        return getExtensionPlugins().callTool({
          toolName,
          fingerprint,
          args,
          sessionId,
          generation: root.generation,
          projectRoot: pluginProjectRoot(sessionId),
          ...(workerEvent.agent ? { agent: workerEvent.agent } : {}),
          signal: controller.signal,
          onProgress: (text: string) => {
            if (stillCurrent() && typeof text === 'string' && text.length <= 16 * 1024)
              sendPluginToolProgressToSession(identity, requestId, text);
          },
        });
      })()
        .then(
          (result) => {
            if (stillCurrent())
              sendPluginToolResultToSession(identity, requestId, { ok: true, result });
          },
          (error: unknown) => {
            if (stillCurrent())
              sendPluginToolResultToSession(identity, requestId, {
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              });
          }
        )
        .finally(() => {
          if (pendingPluginTools.get(requestId) === entry) pendingPluginTools.delete(requestId);
        });
      return;
    }
    if (workerEvent.type === 'computer-cancel') {
      pendingComputer.get(workerEvent.requestId)?.abort();
      return;
    }
    if (workerEvent.type === 'computer-invoke') {
      const { identity, requestId, op, params } = workerEvent;
      // worker 只给父会话挂 computer；Main 再兜一层，child / coworker 一律拒绝
      if ('parent' in identity) {
        sendComputerResultToSession(identity, requestId, {
          ok: false,
          error: 'Computer is only available to the parent session',
        });
        return;
      }
      const conversation = sourceAuthority?.conversation(rootSessionId(identity));
      const project = conversation ? sourceAuthority?.project(conversation.projectId) : undefined;
      const projectId = project?.state === 'active' ? project.projectId : null;
      const state = readSettingsState() ?? {};
      const disabled = resolveDisabledBuiltinTools(state.disabledBuiltinTools, {
        disabledBuiltinTools: projectDisabledBuiltinTools(state.projects, projectId ?? undefined),
      });
      if (disabled.includes('computer') || project?.kind === 'ssh') {
        sendComputerResultToSession(identity, requestId, {
          ok: false,
          error:
            project?.kind === 'ssh'
              ? 'Computer is not available in SSH projects'
              : 'Computer tool is disabled',
        });
        return;
      }
      const controller = new AbortController();
      pendingComputer.set(requestId, controller);
      void computerHost
        .invoke(identity.sessionId, op, params, controller.signal)
        .then(
          (result) => {
            sendComputerResultToSession(identity, requestId, { ok: true, result });
          },
          (error: unknown) =>
            sendComputerResultToSession(identity, requestId, {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            })
        )
        .finally(() => pendingComputer.delete(requestId));
      return;
    }
    if (workerEvent.type === 'device-tool-cancel') {
      const entry = pendingDeviceTools.get(
        deviceRequestKey(workerEvent.identity, workerEvent.requestId)
      );
      if (entry && sameBrowserIdentity(entry.identity, workerEvent.identity))
        entry.controller.abort();
      return;
    }
    if (workerEvent.type === 'device-tool-invoke') {
      const { identity, requestId, toolName, args } = workerEvent;
      const reply = (outcome: DeviceToolAnswer) =>
        sendAgentCommand({
          type: 'device-tool-result',
          identity,
          requestId,
          ok: 'result' in outcome,
          ...('result' in outcome
            ? { result: outcome.result }
            : { error: `${outcome.error.code}: ${outcome.error.message}` }),
        });
      if (!deviceAuthority(identity)) {
        reply({
          error: { code: 'not_allowed', message: 'A current local root session is required' },
        });
        return;
      }
      if (!DEVICE_TOOL_NAMES.some((name) => name === toolName)) {
        reply({ error: { code: 'invalid_params', message: 'Unknown device tool' } });
        return;
      }
      const key = deviceRequestKey(identity, requestId);
      if (pendingDeviceTools.has(key)) {
        reply({
          error: { code: 'invalid_params', message: 'Device requestId has already been used' },
        });
        return;
      }
      const controller = new AbortController();
      deviceTurns.set(identity.sessionId, identity.generation);
      pendingDeviceTools.set(key, { identity, controller });
      const deliver = (answer: DeviceToolAnswer) => {
        if (!controller.signal.aborted && deviceAuthority(identity)) reply(answer);
      };
      void deviceToolCall(deviceToolGateway, {
        caller: { sessionId: identity.sessionId, generation: identity.generation },
        toolName,
        args,
        signal: controller.signal,
      })
        .then(deliver, (error: unknown) =>
          deliver({
            error: {
              code: 'failed',
              message: error instanceof Error ? error.message : String(error),
            },
          })
        )
        .finally(() => {
          if (pendingDeviceTools.get(key)?.controller === controller)
            pendingDeviceTools.delete(key);
        });
      return;
    }
    if (workerEvent.type === 'agent-control-cancel') {
      pendingAgentControl.get(workerEvent.requestId)?.abort(workerEvent.kind);
      return;
    }
    if (workerEvent.type === 'swarm-control-invoke') {
      const { identity, requestId, request } = workerEvent;
      // 工蜂沿用父代的 Plan 门。未启用 Plan 的父会话由 parent-ready 登记为可写。
      const owner = 'parent' in identity ? identity.parent : identity;
      if (request.op !== 'board_read' && !pluginPlanStates.allows(owner)) {
        sendSwarmControlResult(identity, requestId, {
          ok: false,
          error: 'Swarm changes require a current session outside Plan mode.',
        });
        return;
      }
      if (!swarmService) {
        sendSwarmControlResult(identity, requestId, {
          ok: false,
          error: 'Swarm service is unavailable.',
        });
        return;
      }
      void swarmService
        .handleToolInvoke(identity, request)
        .then((response) => sendSwarmControlResult(identity, requestId, response))
        .catch((error: unknown) =>
          sendSwarmControlResult(identity, requestId, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        );
      return;
    }
    if (workerEvent.type === 'agent-control-invoke') {
      const controller = new AbortController();
      pendingAgentControl.set(workerEvent.requestId, controller);
      const { identity, requestId, request } = workerEvent;
      void runAgentControl(identity, requestId, request, controller.signal)
        .then((response) =>
          sendAgentCommand({ type: 'agent-control-result', identity, requestId, response })
        )
        .catch((error: unknown) =>
          sendAgentCommand({
            type: 'agent-control-result',
            identity,
            requestId,
            response: {
              ok: false,
              code: 'runtime-unavailable',
              error: error instanceof Error ? error.message : String(error),
            },
          })
        )
        .finally(() => pendingAgentControl.delete(requestId));
      return;
    }
    if (workerEvent.type === 'child-reserved') {
      // 只有 Main 的预约能附带 modelOverride；不透传 worker 的额外字段。
      const { type, identity, seq, requestId, metadata } = workerEvent;
      broadcastAgentEvent({ type, identity, seq, requestId, metadata });
      return;
    }
    if (workerEvent.type === 'child-ready' && agentService) {
      const metadata = agentSessionIndex.childMetadata(workerEvent.identity);
      const context = agentControlContext(workerEvent.identity.parent);
      if (metadata?.dispatchOrigin === 'agent-tool' && metadata.mode === 'coworker' && context) {
        agentService.adoptCoworker(context, workerEvent.identity);
      }
    }
    if (workerEvent.type === 'child-ready') {
      const { proof, ...rendererEvent } = workerEvent;
      broadcastAgentEvent({ ...rendererEvent, model: proof.model });
      return;
    }
    if (workerEvent.type === 'plugin-inject-result') return;
    broadcastAgentEvent(workerEvent);
  });

  ipcMain.handle(IPC_CHANNELS.SOURCE_AUTHORITY_READ, () => sourceAuthority!.rendererProjection());

  ipcMain.handle(IPC_CHANNELS.SOURCE_CONVERSATION_CREATE, (event, request: unknown) => {
    if (!isMainWebContents(event.sender.id))
      return { accepted: false, error: 'Only MainWindow can create conversations.' };
    const parsed = parseCreateConversationAuthorityRequest(request);
    return parsed && !(parsed.conversationId && companionSessions.has(parsed.conversationId))
      ? sourceAuthority!.createConversation(parsed)
      : { accepted: false, error: 'Invalid conversation request.' };
  });
  ipcMain.handle(IPC_CHANNELS.SOURCE_CONVERSATION_SELECT, (event, request: unknown) => {
    const parsed = parseConversationAuthorityRequest(request);
    if (!parsed || !isMainWebContents(event.sender.id))
      return { accepted: false, error: 'Invalid conversation selection.' };
    const result = sourceAuthority!.selectConversation(parsed);
    if (!result.accepted) return result;
    watchSelectionClock(event.sender);
    const bound = sourceBindings!.selectConversation(
      event.sender.id,
      result.value.conversationId,
      parsed.selectionEpoch,
      parsed.selectionBootId
    );
    return bound ? result : { accepted: false, error: 'Stale conversation selection.' };
  });
  ipcMain.handle(IPC_CHANNELS.SOURCE_CONVERSATION_END, (event, request: unknown) => {
    const parsed = parseConversationAuthorityRequest(request);
    if (!parsed || !isMainWebContents(event.sender.id))
      return { accepted: false, error: 'Invalid conversation request.' };
    const result = sourceAuthority!.endConversation(parsed);
    if (result.accepted) {
      cancelDeviceRequests(parsed.conversationId);
      sourceBindings!.invalidateConversation(parsed.conversationId);
    }
    return result;
  });
  ipcMain.handle(IPC_CHANNELS.SOURCE_CONVERSATION_REMOVE, (event, request: unknown) => {
    const parsed = parseConversationAuthorityRequest(request);
    if (!parsed || !isMainWebContents(event.sender.id))
      return { accepted: false, error: 'Invalid conversation request.' };
    const result = sourceAuthority!.removeConversation(parsed);
    if (result.accepted) {
      destroyDeviceSession(parsed.conversationId);
      void swarmService?.onConversationDeleted(parsed.conversationId).catch(() => {});
      sendAgentCommand({ type: 'forget-notifications', conversationId: parsed.conversationId });
      sourceBindings!.invalidateConversation(parsed.conversationId);
      removeConversationSessionFiles({
        sessionDir: path.join(app.getPath('userData'), 'agent', 'sessions'),
        conversationId: parsed.conversationId,
        ...(result.value.sessionFile ? { sessionFile: result.value.sessionFile } : {}),
        ...(sourceAuthority!.project(result.value.projectId)?.kind === 'scratch'
          ? { scratchRoot: sourceAuthority!.project(result.value.projectId)!.canonicalPath }
          : {}),
      });
    }
    return result;
  });
  ipcMain.handle(
    IPC_CHANNELS.SOURCE_CONVERSATION_UPDATE_SELECTION,
    async (event, request: unknown) => {
      const parsed = parseUpdateConversationSelectionRequest(request);
      if (!parsed || !isMainWebContents(event.sender.id))
        return { accepted: false, error: 'Invalid model selection request.' };
      try {
        const keys = await readStoredOauthCredentialKeys();
        if (
          !resolveModelSelection(parsed.selection.providerId, parsed.selection.modelId, keys, {
            allowVirtual: true,
          }).ok
        ) {
          return { accepted: false, error: 'Selected model is unavailable.' };
        }
      } catch {
        return { accepted: false, error: 'Model credentials are unavailable.' };
      }
      const result = sourceAuthority!.updateSelection(parsed);
      if (result.accepted) sourceBindings!.invalidateBindingsForConversation(parsed.conversationId);
      return result;
    }
  );

  ipcMain.handle(IPC_CHANNELS.AGENT_TYPES_REGISTRY_LIST, () => agentTypeRegistrySnapshot());

  ipcMain.handle(
    IPC_CHANNELS.AGENT_TURN_DIFF_READ,
    async (event, raw: unknown): Promise<TurnDiffResult> => {
      const request = parseTurnDiffRequest(raw);
      if (!request || !isDeviceSender(event) || companionSessions.has(request.conversationId))
        return { ok: false };
      return readTurnDiff(request, {
        sessionDir: path.join(app.getPath('userData'), 'agent', 'sessions'),
        conversation: (id) => sourceAuthority?.conversation(id),
        persistedConversation: (id) => agentSessionIndex.persistedConversation(id),
      });
    }
  );

  // 已结束 child 的只读历史：渲染层只能给 conversationId，路径一律由 Main 从自己读的
  // 持久化会话里推导。接受渲染层传路径等于开放任意文件读取。
  ipcMain.handle(IPC_CHANNELS.AGENT_CHILD_HISTORY_READ, async (_event, request: unknown) => {
    const value = asRecord(request);
    if (!value || !isNonEmptyString(value.conversationId)) {
      return { ok: false, code: 'not-found', error: 'conversationId is required' };
    }
    const beforeIndex = value.beforeIndex;
    if (
      Object.keys(value).some((key) => key !== 'conversationId' && key !== 'beforeIndex') ||
      (beforeIndex !== undefined &&
        (typeof beforeIndex !== 'number' || !Number.isSafeInteger(beforeIndex) || beforeIndex < 0))
    ) {
      return { ok: false, code: 'unavailable', error: 'Invalid child history request.' };
    }
    return await readChildHistory(value.conversationId, beforeIndex);
  });

  // 手动重新读取会话：来源由 Main 按会话索引决定（worker 内存活着 → 带 seq 的快照，否则 safe journal）。
  // 只读：不 spawn / resume，不动生命周期；失败回原因，渲染层自己决定保留旧内容。
  ipcMain.handle(
    IPC_CHANNELS.AGENT_CONVERSATION_RELOAD,
    async (_event, request: unknown): Promise<ConversationReloadResult> => {
      const conversationId = asRecord(request)?.conversationId;
      if (!isNonEmptyString(conversationId)) {
        return { ok: false, error: 'conversationId is required' };
      }
      if (companionSessions.has(conversationId))
        return { ok: false, error: 'Conversation unavailable' };
      return await reloadConversation(conversationId, {
        isLive: (id) => {
          const identity = agentSessionIndex.currentIdentity(id);
          return Boolean(identity && agentSessionIndex.isReady(identity));
        },
        reloadLive: reloadSession,
        // 离线正文的位置由会话种类决定：child 的在 safe journal，根会话的在 pi jsonl。
        // 种类从 Main 自读的持久化元数据判断，不采信渲染层。
        isChild: (id) => {
          const persisted = agentSessionIndex.persistedConversation(id);
          return isNonEmptyString(persisted?.parentId) || asRecord(persisted?.child) !== null;
        },
        readHistory: readChildHistory,
        readParentTail: (id) => readParentHistoryTail(id),
      });
    }
  );

  ipcMain.handle(IPC_CHANNELS.AGENT_PARENT_HISTORY_TAIL, async (_event, request: unknown) => {
    const record = asRecord(request);
    const conversationId = record?.conversationId;
    if (!isNonEmptyString(conversationId)) {
      return { ok: false, code: 'not-found', error: 'conversationId is required' };
    }
    const rawBefore = record?.beforeIndex;
    const beforeIndex =
      typeof rawBefore === 'number' && Number.isFinite(rawBefore) ? rawBefore : undefined;
    return await readParentHistoryTail(conversationId, beforeIndex);
  });

  // 标题总结：渲染层只传 conversationId + 输入（首条即时 / 每轮滚动）；模型与凭证由 Main 从设置自读。
  // 回退链（独立标题模型 → 全局默认 → 会话模型）上全部可解析的候选一次性下发，worker 依次尝试。
  // 解析阶段失败同步返 error（渲染层当 title-failed 处理），不影响发消息。
  ipcMain.handle(
    IPC_CHANNELS.AGENT_SUMMARIZE_TITLE,
    async (_event, request: unknown): Promise<AgentActionResult> => {
      const record = asRecord(request);
      const conversationId = record?.conversationId;
      const input = parseTitleSummaryInput(record?.input);
      if (!isNonEmptyString(conversationId) || !input) {
        return { ok: false, error: 'invalid title summary request' };
      }
      // 会话模型是回退链末级：只收 id，凭证照样由 Main 补全；形状坏则当作未传
      const sessionModelRecord = asRecord(record?.sessionModel);
      const sessionModel =
        isNonEmptyString(sessionModelRecord?.providerId) &&
        isNonEmptyString(sessionModelRecord?.modelId)
          ? {
              providerId: sessionModelRecord.providerId,
              modelId: sessionModelRecord.modelId,
            }
          : undefined;
      const state = (
        readSettings()?.['enso-settings'] as { state?: Record<string, unknown> } | undefined
      )?.state;
      // 开关以 Main 自读的设置为准，不采信渲染层的调用时机
      if (state?.titleSummaryEnabled !== true) {
        return { ok: false, error: 'title summary disabled' };
      }
      let credentialKeys: ReadonlySet<string>;
      try {
        credentialKeys = await readStoredOauthCredentialKeys();
      } catch {
        return { ok: false, error: 'model credentials unavailable' };
      }
      const candidates: SpawnModelConfig[] = [];
      for (const candidate of titleModelCandidates(state, sessionModel)) {
        const resolved = resolveModelSelection(
          candidate.providerId,
          candidate.modelId,
          credentialKeys
        );
        if (resolved.ok && resolved.selection) candidates.push(resolved.selection.config);
      }
      if (candidates.length === 0) return { ok: false, error: 'no usable title model' };
      return summarizeConversationTitle(conversationId, input, candidates);
    }
  );

  ipcMain.handle(IPC_CHANNELS.AGENT_DISPATCH_BIND_SOURCE, (event, request: unknown) => {
    const parsed = parseParentSourceBindingRequest(request);
    if (!parsed) return { accepted: false, requestId: '', error: 'invalid source binding request' };
    event.sender.once('destroyed', () => sourceBindings?.invalidateOwner(event.sender.id));
    return sourceBindings!.bindSource(event.sender.id, parsed);
  });

  ipcMain.handle(IPC_CHANNELS.AGENT_MODEL_SELECTION_REGISTER, async (event, request: unknown) => {
    const parsed = parseParentModelSelectionRequest(request);
    if (!parsed) return { accepted: false, error: 'Invalid model selection request.' };
    let validated = false;
    try {
      const keys = await readStoredOauthCredentialKeys();
      validated = resolveModelSelection(
        parsed.selection.providerId,
        parsed.selection.modelId,
        keys,
        { allowVirtual: true }
      ).ok;
    } catch {}
    return sourceBindings!.registerModelSelection(event.sender.id, parsed, validated);
  });

  ipcMain.handle(IPC_CHANNELS.AGENT_DISPATCH, async (event, request: unknown) => {
    const snapshot = agentTypeRegistrySnapshot();
    const parsed = parseAgentDispatchRequest(
      request,
      new Set(snapshot.candidates.map((candidate) => candidate.typeKey))
    );
    if (!parsed) {
      const requestId = asRecord(request)?.requestId;
      return {
        accepted: false,
        requestId: typeof requestId === 'string' ? requestId : '',
        code: 'invalid-request',
        message: 'Invalid Agent dispatch request.',
      };
    }
    return dispatchService!.dispatch(parsed, event.sender.id);
  });

  ipcMain.handle(IPC_CHANNELS.AGENT_SPAWN, async (event, request: unknown) => {
    const parsedRaw = parseSpawnRequest(request);
    if (parsedRaw && sessionWorktreeBusy(parsedRaw.sessionId)) {
      return { ok: false, error: 'worktree operation in progress' };
    }
    // 隔离会话的 cwd 以 main 登记的 worktree 为准，无条件覆写：
    // 渲染层的自动 resume 可能携陈旧 cwd 抢先 spawn（Move to worktree 竞态，CDP 实测），
    // 在权威侧收口后整类问题消失。
    const registeredWorktree = parsedRaw ? sessionWorktree(parsedRaw.sessionId) : undefined;
    const scratch =
      parsedRaw &&
      sourceAuthority?.project(sourceAuthority?.conversation(parsedRaw.sessionId)?.projectId ?? '')
        ?.kind === 'scratch';
    const canonicalCwd =
      parsedRaw && scratch ? authoritativeSpawnCwd(parsedRaw.sessionId) : registeredWorktree?.path;
    const parsed = parsedRaw && canonicalCwd ? { ...parsedRaw, cwd: canonicalCwd } : parsedRaw;
    if (!parsed || !persistedRootSpawn(parsed, event.sender.id)) {
      return { ok: false, error: 'invalid spawn request' };
    }
    const identity = exactIdentity(parsed.sessionId) ?? {
      sessionId: parsed.sessionId,
      generation: randomUUID(),
    };
    agentSessionIndex.prepareParent(identity);
    let credentialKeys: ReadonlySet<string>;
    try {
      credentialKeys = await readStoredOauthCredentialKeys();
    } catch {
      return { ok: false, error: 'model credentials unavailable' };
    }
    if (sessionWorktreeBusy(parsed.sessionId)) {
      return { ok: false, error: 'worktree operation in progress' };
    }
    const currentWorktree = sessionWorktree(parsed.sessionId);
    const currentCwd = scratch ? authoritativeSpawnCwd(parsed.sessionId) : currentWorktree?.path;
    const currentRequest = currentCwd ? { ...parsed, cwd: currentCwd } : parsed;
    if (!persistedRootSpawn(currentRequest, event.sender.id)) {
      return { ok: false, error: 'conversation authority changed' };
    }
    return spawnBoundSession(identity, currentRequest, credentialKeys);
  });

  ipcMain.handle(
    IPC_CHANNELS.AGENT_PROMPT,
    (
      _event,
      sessionId: unknown,
      text: unknown,
      images?: unknown,
      deliveryId?: unknown
    ): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      if (
        !identity ||
        !isValidMessageInput(sessionId, text, images) ||
        (deliveryId !== undefined && !isDeliveryId(deliveryId))
      ) {
        return { ok: false, error: 'invalid prompt or stale session generation' };
      }
      if (agentSessionIndex.isDetached(identity))
        return { ok: false, error: DETACHED_SESSION_ERROR };
      if (!identity.sessionId.includes('::cw-')) {
        void swarmService?.onCoordinatorUserMessage(identity.sessionId).catch(() => {});
      }
      return promptSession(
        identity,
        text as string,
        images as { data: string; mimeType: string }[] | undefined,
        deliveryId
      );
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_STEER,
    (
      _event,
      sessionId: unknown,
      text: unknown,
      images?: unknown,
      deliveryId?: unknown
    ): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      if (
        !identity ||
        !isValidMessageInput(sessionId, text, images) ||
        (deliveryId !== undefined && !isDeliveryId(deliveryId))
      ) {
        return { ok: false, error: 'invalid steer or stale session generation' };
      }
      if (agentSessionIndex.isDetached(identity))
        return { ok: false, error: DETACHED_SESSION_ERROR };
      if (!identity.sessionId.includes('::cw-')) {
        void swarmService?.onCoordinatorUserMessage(identity.sessionId).catch(() => {});
      }
      return steerSession(
        identity,
        text as string,
        images as { data: string; mimeType: string }[] | undefined,
        deliveryId
      );
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_WITHDRAW_STEER,
    (_event, sessionId: unknown, generation: unknown, deliveryId: unknown): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      if (!identity || identity.generation !== generation || !isDeliveryId(deliveryId))
        return { ok: false, error: 'invalid withdrawal or stale session generation' };
      return withdrawSteer(identity, deliveryId);
    }
  );

  ipcMain.handle(IPC_CHANNELS.AGENT_ABORT, (_event, sessionId: unknown): AgentActionResult => {
    const identity = exactIdentity(sessionId);
    if (
      identity &&
      !identity.sessionId.includes('::cw-') &&
      swarmService?.hasActiveSwarm(identity.sessionId)
    ) {
      void swarmService.pause(identity.sessionId, 'user-stop').catch(() => {});
    }
    return identity
      ? abortSession(identity)
      : { ok: false, error: 'invalid abort or stale session generation' };
  });

  ipcMain.handle(
    IPC_CHANNELS.AGENT_ABORT_RETRY,
    (_event, sessionId: unknown): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      return identity
        ? abortRetrySession(identity)
        : { ok: false, error: 'invalid abort-retry or stale session generation' };
    }
  );

  ipcMain.handle(IPC_CHANNELS.AGENT_RETRY, (_event, sessionId: unknown): AgentActionResult => {
    const identity = exactIdentity(sessionId);
    return identity
      ? retrySession(identity)
      : { ok: false, error: 'invalid retry or stale session generation' };
  });

  ipcMain.handle(
    IPC_CHANNELS.AGENT_RELEASE,
    async (event, sessionId: unknown): Promise<AgentActionResult> => {
      // 仅主窗口可释放；等 parent-ended 回流才返回（避免与后续 spawn 竞态）
      if (!isMainWebContents(event.sender.id)) return { ok: false, error: 'not authorized' };
      const identity = exactIdentity(sessionId);
      return identity
        ? await releaseParentSession(identity)
        : { ok: false, error: 'invalid release or stale session generation' };
    }
  );

  ipcMain.on(IPC_CHANNELS.AGENT_EVENT_SUBSCRIBE, setAgentEventSubscription);
  ipcMain.handle(
    IPC_CHANNELS.AGENT_SNAPSHOT,
    (event, sessionId: unknown, ifSynced: unknown): AgentActionResult => {
      if (sessionId === undefined && ifSynced === undefined) {
        setAgentEventSubscription(event, true);
        return requestSnapshot();
      }
      const command = parseAgentCommand({
        type: 'snapshot',
        sessionId,
        ...(ifSynced === undefined ? {} : { ifSynced }),
      });
      if (command?.type !== 'snapshot' || !command.sessionId)
        return { ok: false, error: 'invalid snapshot request' };
      setAgentEventSubscription(event, true);
      // Main 尚未接到同代 ready 时仍需通过 snapshot 恢复索引，不能由某个窗口免掉。
      if (
        command.ifSynced &&
        agentSessionIndex.isReady({
          sessionId: command.sessionId,
          generation: command.ifSynced.generation,
        })
      )
        return requestSnapshot(command.sessionId, command.ifSynced);
      return requestSnapshot(command.sessionId);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_ASK_RESPOND,
    (_event, sessionId: unknown, requestId: unknown, answer: unknown): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      if (!identity || !isNonEmptyString(requestId) || typeof answer !== 'string') {
        return { ok: false, error: 'invalid ask response or stale session generation' };
      }
      return respondAsk(identity, requestId, answer);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_DISMISS_COWORKER,
    (_event, parentSessionId: unknown, coworkerId: unknown, notify: unknown): AgentActionResult => {
      const parent = exactIdentity(parentSessionId);
      if (!parent || 'parent' in parent || !isNonEmptyString(coworkerId)) {
        return { ok: false, error: 'invalid dismiss or stale generation' };
      }
      // 降级链：typed child（sessions 索引）→ 工具直雇 coworker（parent.coworkers 映射）
      // → 都查不到则 not-found，渲染层据此本地移除重启后无实体的死 tab。
      const child = exactIdentity(coworkerId);
      if (child && 'parent' in child) {
        return dismissChildSession(parent, child, notify === true);
      }
      if (agentSessionIndex.coworkerOf(parent, coworkerId)) {
        return dismissCoworkerSession(parent, coworkerId, notify === true);
      }
      return { ok: false, error: 'coworker not found' };
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_SET_MODEL,
    async (
      event,
      sessionId: unknown,
      providerId: unknown,
      modelId: unknown,
      childGeneration?: unknown,
      reasoning?: unknown
    ) => {
      const identity = exactIdentity(sessionId);
      if (!identity) {
        return { ok: false, error: 'invalid session or stale generation' };
      }
      const canChange = () =>
        'parent' in identity
          ? isMainWebContents(event.sender.id) &&
            childGeneration === identity.generation &&
            agentSessionIndex.canChangeCoworkerModel(identity)
          : childGeneration === undefined && !identity.sessionId.includes('::cw-');
      if (!canChange()) return { ok: false, error: 'This coworker cannot change models now.' };
      if (!isNonEmptyString(providerId) || !isNonEmptyString(modelId)) {
        return { ok: false, error: 'providerId and modelId are required' };
      }
      if (
        reasoning !== undefined &&
        ('parent' in identity || !isSessionModelReasoning(reasoning))
      ) {
        return { ok: false, error: 'invalid model reasoning settings' };
      }
      let credentialKeys: ReadonlySet<string>;
      try {
        credentialKeys = await readStoredOauthCredentialKeys();
      } catch {
        return { ok: false, error: 'model credentials unavailable' };
      }
      // 凭据读取期间 child 可能开始新轮或换代；仍以最初选中的 exact identity 下发。
      if ('parent' in identity && !canChange())
        return { ok: false, error: 'This coworker cannot change models now.' };
      return reasoning === undefined
        ? setSessionModel(identity, providerId, modelId, credentialKeys)
        : setSessionModel(identity, providerId, modelId, credentialKeys, reasoning);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_SET_FAST_MODE,
    (event, sessionId: unknown, model: unknown): AgentActionResult => {
      const identity = rootIdentity(sessionId);
      const ref = parseModelRef(model);
      if (!isMainWebContents(event.sender.id) || !identity || (model !== null && !ref)) {
        return { ok: false, error: 'Invalid Fast mode selection or stale session.' };
      }
      return setSessionFastMode(identity, ref);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_SET_THINKING,
    (_event, sessionId: unknown, level: unknown): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      if (!identity || !THINKING_LEVELS.includes(level as ThinkingLevel)) {
        return { ok: false, error: 'invalid thinking level or stale generation' };
      }
      return setSessionThinking(identity, level as ThinkingLevel);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_SET_REASONING,
    (_event, sessionId: unknown, enabled: unknown, level?: unknown): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      if (!identity || typeof enabled !== 'boolean') {
        return { ok: false, error: 'invalid reasoning input or stale generation' };
      }
      if (level !== undefined && !THINKING_LEVELS.includes(level as ThinkingLevel)) {
        return { ok: false, error: 'invalid thinking level' };
      }
      return setSessionReasoning(identity, enabled, level as ThinkingLevel | undefined);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_APPROVAL_RESPOND,
    (_event, sessionId: unknown, requestId: unknown, decision: unknown): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      if (
        !identity ||
        !isNonEmptyString(requestId) ||
        (decision !== 'allow' && decision !== 'allowSession' && decision !== 'deny')
      ) {
        return { ok: false, error: 'invalid approval response or stale generation' };
      }
      return respondApproval(identity, requestId, decision);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_SET_APPROVAL_MODE,
    async (event, sessionId: unknown, mode: unknown): Promise<AgentActionResult> => {
      // Full access also authorizes devices; embedded frames must not be able to select it.
      if (!isDeviceSender(event))
        return { ok: false, error: 'Only the workbench may change approval.' };
      const identity = exactIdentity(sessionId);
      const approvalMode = APPROVAL_MODES.find((candidate) => candidate === mode);
      if (!identity || !approvalMode) {
        return { ok: false, error: 'invalid approval mode or stale generation' };
      }
      return setSessionApprovalMode(identity, approvalMode, await readStoredOauthCredentialKeys());
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_SET_PLAN_MODE,
    (_event, sessionId: unknown, active: unknown): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      const command = identity && parseAgentCommand({ type: 'set-plan-mode', identity, active });
      if (!command) return { ok: false, error: 'invalid plan mode or stale generation' };
      return sendAgentCommand(command);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_PLAN_RESPOND,
    (_event, sessionId: unknown, response: unknown): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      const record =
        response && typeof response === 'object' ? (response as Record<string, unknown>) : null;
      const command =
        identity &&
        record &&
        parseAgentCommand({
          type: 'plan-respond',
          identity,
          planId: record.planId,
          action: record.action,
          ...(record.feedback !== undefined ? { feedback: record.feedback } : {}),
        });
      if (
        !command ||
        Object.keys(record ?? {}).some((key) => !['planId', 'action', 'feedback'].includes(key))
      )
        return { ok: false, error: 'invalid plan response or stale generation' };
      return sendAgentCommand(command);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_COMPACT,
    (_event, sessionId: unknown, instructions: unknown): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      if (
        !identity ||
        (instructions !== undefined &&
          (typeof instructions !== 'string' || instructions.trim().length === 0))
      ) {
        return { ok: false, error: 'invalid compact request or stale generation' };
      }
      return compactSession(identity, instructions as string | undefined);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_REWIND,
    (_event, sessionId: unknown, entryId: unknown, restoreFiles: unknown): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      if (
        !identity ||
        typeof entryId !== 'string' ||
        !entryId.trim() ||
        (restoreFiles !== undefined && typeof restoreFiles !== 'boolean')
      ) {
        return { ok: false, error: 'invalid rewind or stale generation' };
      }
      return rewindSession(identity, entryId, restoreFiles);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_FORK,
    (
      event,
      sessionId: unknown,
      targetConversationId: unknown,
      anchor: unknown
    ): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      const record = asRecord(anchor);
      const entryId = typeof record?.entryId === 'string' ? record.entryId : undefined;
      const userIndexFromEnd =
        typeof record?.userIndexFromEnd === 'number' ? record.userIndexFromEnd : undefined;
      if (
        !isMainWebContents(event.sender.id) ||
        !identity ||
        'parent' in identity ||
        typeof targetConversationId !== 'string' ||
        !/^[0-9a-f-]{36}$/i.test(targetConversationId) ||
        (entryId
          ? userIndexFromEnd !== undefined
          : userIndexFromEnd === undefined || userIndexFromEnd < 0)
      ) {
        return { ok: false, error: 'invalid fork or stale generation' };
      }
      const source = sourceAuthority?.conversation(identity.sessionId);
      const target = sourceAuthority?.conversation(targetConversationId);
      if (
        !source ||
        source.lifecycle === 'ended' ||
        !target ||
        target.kind !== 'root' ||
        target.lifecycle !== 'draft' ||
        target.sessionFile ||
        target.projectId !== source.projectId ||
        target.forkedFrom?.conversationId !== identity.sessionId ||
        pendingWorktreeForks.has(targetConversationId)
      ) {
        return { ok: false, error: 'invalid fork target authority' };
      }
      try {
        shareSessionWorktree(identity.sessionId, targetConversationId);
        pendingWorktreeForks.set(targetConversationId, {
          identity,
          worktree: sessionWorktree(targetConversationId),
        });
        const result = forkSession(
          identity,
          targetConversationId,
          entryId ? { entryId } : { userIndexFromEnd: userIndexFromEnd as number }
        );
        if (!result.ok) discardForkWorktree(targetConversationId);
        return result;
      } catch (error) {
        if (pendingWorktreeForks.has(targetConversationId))
          discardForkWorktree(targetConversationId);
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  );

  // 系统通知抑制依据：renderer 上报当前正在查看的会话（null = 没在看任何会话）
  ipcMain.on(IPC_CHANNELS.NOTIFICATION_ACTIVE_SESSION, (event, sessionId: unknown) => {
    if (!isMainWebContents(event.sender.id)) return;
    setViewedSession(isNonEmptyString(sessionId) ? sessionId : null);
    // 正在查看的会话不参与 worker 侧闲置回收，否则 release 后 ChatView 会立刻 resume 形成拉锯
    setPinnedSessions('viewed', isNonEmptyString(sessionId) ? [sessionId] : []);
  });

  ipcMain.on(IPC_CHANNELS.AGENT_SESSION_MUTED, (event, sessionId: unknown, muted: unknown) => {
    if (
      !isMainWebContents(event.sender.id) ||
      !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame
    )
      return;
    if (!isNonEmptyString(sessionId) || sessionId.length > 256 || typeof muted !== 'boolean')
      return;
    // Only a known root may be toggled. Children inherit the root's mute flag.
    const conversation = sourceAuthority?.conversation(sessionId);
    if (conversation?.kind !== 'root' || conversation.lifecycle === 'ended') return;
    setSessionMuteOverride(sessionId, muted);
  });

  ipcMain.handle(
    IPC_CHANNELS.AGENT_TASK_STOP,
    (_event, sessionId: unknown, taskId: unknown): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      if (!identity || !isNonEmptyString(taskId)) {
        return { ok: false, error: 'invalid task stop or stale generation' };
      }
      return stopBackgroundTask(identity, taskId);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AGENT_TOOL_BACKGROUND,
    (_event, sessionId: unknown, toolCallId: unknown): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      if (!identity || !isNonEmptyString(toolCallId) || toolCallId.length > 512) {
        return { ok: false, error: 'invalid tool background request or stale generation' };
      }
      return backgroundForegroundTool(identity, toolCallId);
    }
  );

  ipcMain.handle(IPC_CHANNELS.AGENT_SUBAGENT_PROGRESS, (_event, sessionId: unknown) => {
    const identity = exactIdentity(sessionId);
    return identity ? (agentService?.progress(identity.sessionId) ?? []) : [];
  });

  ipcMain.handle(
    IPC_CHANNELS.AGENT_SUBAGENT_STOP,
    (_event, sessionId: unknown, agentId: unknown): AgentActionResult => {
      const identity = exactIdentity(sessionId);
      if (!identity || !isNonEmptyString(agentId)) {
        return { ok: false, error: 'invalid subagent stop or stale generation' };
      }
      return stopSubagent(identity, agentId);
    }
  );

  ipcMain.handle(IPC_CHANNELS.FILES_SEARCH, async (_event, root: unknown, query: unknown) => {
    if (!isNonEmptyString(root) || typeof query !== 'string') return [];
    return searchFiles(root, query);
  });

  ipcMain.handle(IPC_CHANNELS.FILES_READ, (_event, filePath: unknown): string | null => {
    if (!isNonEmptyString(filePath)) return null;
    try {
      const stat = statSync(filePath);
      if (!stat.isFile() || stat.size > 2_000_000) return null;
      return readFileSync(filePath, 'utf8');
    } catch {
      return null;
    }
  });

  ipcMain.handle(IPC_CHANNELS.SESSIONS_SCAN_EXTERNAL, (_event, projectPath: unknown) => {
    if (!isNonEmptyString(projectPath)) return [];
    return listExternalSessions(projectPath);
  });

  ipcMain.handle(
    IPC_CHANNELS.SESSIONS_READ_EXTERNAL,
    (_event, sourceId: unknown, sessionPath: unknown) => {
      if (!isNonEmptyString(sourceId) || !isNonEmptyString(sessionPath)) return [];
      return readExternalSession(sourceId, sessionPath);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.SESSIONS_IMPORT_EXTERNAL,
    (_event, sourceId: unknown, sessionPath: unknown, projectPath: unknown) => {
      if (
        !isNonEmptyString(sourceId) ||
        !isNonEmptyString(sessionPath) ||
        !isNonEmptyString(projectPath)
      ) {
        return null;
      }
      const sessionDir = path.join(app.getPath('userData'), 'agent', 'sessions');
      return importExternalSession(sourceId, sessionPath, projectPath, sessionDir);
    }
  );
}
