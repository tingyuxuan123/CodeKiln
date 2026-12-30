import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  type ApprovalAllowThreshold,
  DEFAULT_APPROVAL_ALLOW_THRESHOLD,
  parseApprovalAllowThreshold,
} from '@shared/approvalReviewRecord';
import { normalizeAutoRetryLimit } from '@shared/autoRetry';
import {
  type AgentTypeKey,
  type AgentTypeRegistrySnapshot,
  buildAgentTypeRegistrySnapshot,
  type ChildSessionIdentity,
  DESIGNER_AGENT_TYPE_KEY,
  ENSO_AGENT_TYPE_KEY,
  ENSO_LOCKED_PROFILE,
  effectiveDisabledBuiltinAgentTypes,
  isReservedAgentTypeName,
  type SessionIdentity,
  TESTER_AGENT_TYPE_KEY,
} from '@shared/builtinAgents';
import type { CapabilityExecutionEnvelope } from '@shared/capabilities/types';
import {
  type ChildProfileToolOptions,
  childProfileShell,
  childProfileToolIds,
  WORKSPACE_WRITE_TOOL_ID,
} from '@shared/childProfileTools';
import { type CodeSearchConfig, parseCodeSearchAccountKey } from '@shared/codeSearch';
import { normalizeCollaboration } from '@shared/collaboration';
import { resolveCompactStrategy } from '@shared/compactStrategy';
import {
  type DefaultModelRef,
  isUsableApprovalClassifier,
  type ModelCredentialContext,
  modelUsability,
} from '@shared/defaultModel';
import { designToolSettings } from '@shared/design/settings';
import { presetOverlay } from '@shared/extensionPlugins/preset';
import { PLUGIN_INJECT_MAX_CHARS } from '@shared/extensionPlugins/protocol';
import { normalizeMaxActiveCoworkers } from '@shared/maxActiveCoworkers';
import { mcpTimeoutsForSpawn } from '@shared/mcpTimeout';
import { pickModelCapabilityOverrides } from '@shared/modelCatalog';
import { materializeProviders } from '@shared/modelDirectory';
import { supportsFastMode } from '@shared/modelFastMode';
import { eligibleOauthPoolAccountKeys, isOauthAccountPool } from '@shared/oauthAccountPool';
import { ensureAccountProvider } from '@shared/piAccounts';
import { isClassifierOnlyProvider } from '@shared/providerCatalog';
import { providerKeyFor } from '@shared/providers/providerKey';
import { proxyEnvPatchFromEnv } from '@shared/proxy';
import { parseSmartCompactMode } from '@shared/smartCompactMode';
import {
  normalizeSwarmSettings,
  type SwarmChildConfig,
  type SwarmEvent,
  type SwarmToolResponse,
} from '@shared/swarm';
import {
  projectDisabledBuiltinTools,
  projectTrustedCode,
  resolveDisabledBuiltinTools,
  resolveEditMode,
} from '@shared/types';
import type {
  AgentCommand,
  AgentRemoteConfig,
  AgentSessionCustomEntry,
  AgentSpawnRequest,
  AgentTypeSpawnConfig,
  AgentWorkerEvent,
  ApprovalDecision,
  ApprovalMode,
  AttachedImage,
  McpOAuthRefreshResult,
  McpServerSpawnConfig,
  ModelRef,
  ResolvedAgentTypeSpawnConfig,
  SessionModelReasoning,
  SessionReloadResult,
  SnapshotSyncGuard,
  SpawnModelConfig,
  SubagentModelOption,
  ThinkingLevel,
  TitleSummaryInput,
  VirtualClassifierCredentials,
  VirtualSpawnClassifier,
  WorkerCustomProvider,
} from '@shared/types/agent';
import {
  isSessionModelReasoning,
  parseAgentWorkerEvent,
  THINKING_LEVELS,
} from '@shared/types/agent';
import type { SubagentModelEntry } from '@shared/types/assets';
import {
  type AgentTypeEntry,
  type AgentTypeModelMode,
  BUILTIN_AGENT_TYPES,
  DEFAULT_PRESET_ID,
  DESIGNER_AGENT_NAME,
  type McpServerEntry,
  type Preset,
  type SkillEntry,
} from '@shared/types/assets';
import { BROWSER_TOOL_NAMES } from '@shared/types/browser';
import { persistedSettingsState } from '@shared/types/builtinTools';
import { DESIGN_TOOL_NAMES, type DesignToolResult } from '@shared/types/design';
import {
  MODEL_REASONING_OVERRIDES,
  MODEL_THINKING_LEVEL_OVERRIDES,
  type ModelEntry,
  type ModelProvider,
  type ModelReasoningOverride,
  type ModelThinkingLevelOverride,
} from '@shared/types/llm';
import type { AgentDispatchTask } from '@shared/types/mentions';
import {
  canBeVirtualMember,
  classifierProviderFor,
  directMemberRef,
  findVirtualModel,
  isVirtualRef,
  parseVirtualModels,
  VIRTUAL_PROVIDER_ID,
  type VirtualClassifierConfig,
  type VirtualModelEntry,
} from '@shared/virtualModels';
import { parseWebSearchChain, type WebSearchChainEntry } from '@shared/webSearchChain';
import { parseWindowsLocalShell } from '@shared/windowsLocalShell';
import { app, type UtilityProcess, utilityProcess } from 'electron';
import { ENSO_SYSTEM_PROMPT } from '../../agent/ensoPrompt';
import agentWorkerPath from '../../agent/index?modulePath';
import { readSettings } from '../ipc/settings';
import { agentCommandDispatch } from './agentCommandDispatch';
import { beginAgentWorkerDiagnostics } from './agentWorkerDiagnostics';
import { sessionDisabledSkillKeys } from './assetScan/skillPreferences';
import { BuiltinToolScopes, sessionDisabledTools } from './builtinToolScopes';
import type { ResolvedPlugins } from './claudePlugins';
import { isComputerPlatformSupported } from './computer/support';
import { bundledDesignSkillPaths, getDesignPaths } from './design/appPaths';
import type { DreamRunner, DreamSessionRequest, DreamSessionResult } from './dreaming/runner';
import { PluginAgentRuns } from './extensionPlugins/agentRuns';
import { PluginInjectionRequests } from './extensionPlugins/injectionRequests';
import { independentImageProvider } from './imageGeneration/providerHost';
import { resolveImageProvider } from './imageGenerationConfig';
import { resolveGlobalInstruction } from './instructionStore';
import { refreshMcpOAuthAccess } from './mcpOAuthRefresh';
import { getMcpOAuthStore } from './mcpOAuthStore';
import { getMcpToolCatalog } from './mcpToolCatalog';
import type { MemoryHost } from './memory/host';
import {
  computeWorkerRules,
  WORKER_RULES_BACKEND,
  workerRulesDelivery,
} from './memory/workerRules';
import { getModelDirectorySnapshot, onModelDirectoryChanged } from './modelDirectory';
import { nativePluginResources } from './nativePluginResources';
import { OAUTH_POOL_EXHAUSTED } from './oauthAccountPool';
import {
  getOauthQuotaCoordinator,
  getRuntime as getOauthRuntime,
  readStoredOauthCredentialKeys,
} from './oauthProviders';
import { PendingReloadRegistry } from './pendingReloads';
import {
  enabledPlugins,
  getNativePluginRuntime,
  type NativePluginAgentDef,
  type RuntimeAgentType,
  setNativePluginSessionBridge,
  withPluginAgentTypes,
} from './pluginRuntime';
import { killAndWaitExit } from './processExit';
import { pickSubagentModelPresets, pickSubagentModelRefs } from './subagentModels';
import { bundledSwarmSkillPaths } from './swarmSkillPaths';
import { readStoredSystemPrompt } from './systemPromptStore';
import { titleModelCandidates } from './titleSummary';
import { workspaceCommandBlocked } from './workspaceCommandGate';
import { WorkspaceLockRequests } from './workspaceLockRequests';

export interface ResolvedModelSelection {
  ref: ModelRef;
  runtimeRef: ModelRef;
  config: SpawnModelConfig;
  preset?: SubagentModelOption['preset'];
}

export type ModelSelectionResult =
  | { ok: true; selection: ResolvedModelSelection }
  | { ok: false; error: string };

export type AgentTypeResolution =
  | {
      ok: true;
      config: ResolvedAgentTypeSpawnConfig;
      expectedModel: ModelRef;
      modelMode: AgentTypeModelMode;
      expectedToolIds: readonly string[];
      allowsModelOverride?: boolean;
    }
  | { ok: false; error: string };

/** 管理 agent worker（utilityProcess）的生命周期与命令下发。故障域 A：一个 worker 装全部会话。 */
let worker: UtilityProcess | null = null;
let memoryHost: MemoryHost | undefined;
let dreamRunner: DreamRunner | undefined;
let memoryChangedListener: ((projectKey: string) => void) | undefined;
let dreamChangedListener: ((projectKey: string, projectId?: string) => void) | undefined;

interface ActiveDreamSession {
  identity: SessionIdentity;
  openingPrompt: string;
  prompted: boolean;
  settled: boolean;
  timer?: ReturnType<typeof setTimeout>;
  finish: (result: DreamSessionResult) => void;
}
const dreamSessions = new Map<string, ActiveDreamSession>();
const dreamSessionFiles = new Map<string, string>();
const DREAM_SESSION_TIMEOUT_MS = 30 * 60 * 1000;
const DREAM_DISABLED_TOOLS = [
  'subagent',
  'todo',
  'plan',
  'ask_user',
  'browser',
  'design',
  'web',
  'code_search',
  'image_generation',
  'background_tasks',
  'computer',
  'mobile_devices',
] as const;

export function setMemoryChangedListener(listener: ((projectKey: string) => void) | undefined) {
  memoryChangedListener = listener;
  memoryHost?.setChanged(listener);
}

export function setDreamChangedListener(
  listener: ((projectKey: string, projectId?: string) => void) | undefined
) {
  dreamChangedListener = listener;
}

function isDreamSessionLive(identity: SessionIdentity): boolean {
  const active = dreamSessions.get(identity.sessionId);
  return (
    !!active &&
    !active.settled &&
    active.identity.sessionId === identity.sessionId &&
    active.identity.generation === identity.generation
  );
}

function finishDreamSession(sessionId: string, error?: string): void {
  const active = dreamSessions.get(sessionId);
  if (!active || active.settled) return;
  active.settled = true;
  if (active.timer) clearTimeout(active.timer);
  dreamSessions.delete(sessionId);
  active.finish({ sessionId, ...(error ? { error } : {}) });
}

function failAllDreamSessions(error: string): void {
  for (const sessionId of [...dreamSessions.keys()]) {
    finishDreamSession(sessionId, error);
  }
}

function settleDreamEvent(event: AgentWorkerEvent): boolean {
  if (!('identity' in event) || !event.identity) return false;
  const active = dreamSessions.get(event.identity.sessionId);
  if (!active) return false;
  if (
    active.identity.sessionId !== event.identity.sessionId ||
    active.identity.generation !== event.identity.generation
  ) {
    return true;
  }
  if (event.type === 'parent-ready' && !active.prompted) {
    active.prompted = true;
    if (event.sessionFile) dreamSessionFiles.set(event.identity.sessionId, event.sessionFile);
    sendAgentCommand({
      type: 'prompt',
      identity: active.identity,
      text: active.openingPrompt,
    });
    return true;
  }
  if (event.type === 'parent-rejected') {
    finishDreamSession(event.identity.sessionId, event.reason);
    return true;
  }
  if (event.type === 'turn-failed') {
    const err =
      'error' in event && typeof event.error === 'string' ? event.error : 'dream turn failed';
    finishDreamSession(event.identity.sessionId, err);
    return true;
  }
  if (event.type === 'turn-completed') {
    finishDreamSession(event.identity.sessionId);
    return true;
  }
  return true;
}

function resolveDreamModel(
  state: Record<string, unknown> | undefined,
  authenticatedAccountKeys: ReadonlySet<string>
): SpawnModelConfig | undefined {
  const candidates: Array<DefaultModelRef | null> = [
    asModelRef(state?.dreamModel),
    asModelRef(state?.smartCompactModel),
    asModelRef(state?.defaultModel),
  ];
  for (const ref of candidates) {
    if (!ref) continue;
    const resolved = resolveModelSelection(ref.providerId, ref.modelId, authenticatedAccountKeys, {
      allowVirtual: false,
    });
    if (resolved.ok) return resolved.selection.config;
  }
  // OAuth 的 models 只保存稀疏覆盖。遍历和可用性校验共用一次物化的目录。
  const providers = providersFromSettings();
  for (const provider of providers) {
    if (!Array.isArray(provider.models)) continue;
    for (const model of provider.models) {
      if (typeof model?.id !== 'string') continue;
      const resolved = resolvePhysicalModelSelection(
        provider.id,
        model.id,
        authenticatedAccountKeys,
        providers
      );
      if (resolved.ok) return resolved.selection.config;
    }
  }
  return undefined;
}

async function executeDreamSession(request: DreamSessionRequest): Promise<DreamSessionResult> {
  const accountKeys = await readStoredOauthCredentialKeys().catch(() => new Set<string>());
  const state = readSettingsState();
  const model = resolveDreamModel(state, accountKeys);
  const reasoning = state?.dreamReasoning;
  if (!model) {
    return {
      sessionId: request.sessionId ?? '',
      error: 'No usable model configured for dreaming',
    };
  }
  if (!worker && workerExited) startAgentWorker();
  const sessionId = request.sessionId?.startsWith('dream-')
    ? request.sessionId
    : `dream-${request.projectKey.slice(0, 12)}-${randomUUID()}`;
  const identity: SessionIdentity = { sessionId, generation: randomUUID() };
  const knownFile = dreamSessionFiles.get(sessionId);
  const resumeFile = knownFile && existsSync(knownFile) ? knownFile : undefined;

  // Bind BEFORE spawn-parent so the very first memory/publish RPC resolves the source project.
  request.bindSession(sessionId);

  const result = await new Promise<DreamSessionResult>((resolve) => {
    const timer = setTimeout(() => {
      finishDreamSession(sessionId, 'dream session timed out');
    }, DREAM_SESSION_TIMEOUT_MS);
    dreamSessions.set(sessionId, {
      identity,
      openingPrompt: request.openingPrompt,
      prompted: false,
      settled: false,
      timer,
      finish: resolve,
    });
    const sent = sendAgentCommand({
      type: 'spawn-parent',
      identity,
      cwd: request.dreamingRoot,
      model,
      ...(isSessionModelReasoning(reasoning) && reasoning.reasoningEnabled
        ? { reasoningEnabled: true, thinkingLevel: reasoning.thinkingLevel }
        : { reasoningEnabled: false }),
      ...(resumeFile ? { resumeFile } : {}),
      loadLocalSkills: false,
      compactStrategy: 'autonomous-range',
      approvalMode: 'auto-edits',
      disabledTools: [...DREAM_DISABLED_TOOLS],
      dream: {
        runId: request.runId,
        projectKey: request.projectKey,
        writeScope: request.writeScope,
      },
    });
    if (!sent.ok) {
      finishDreamSession(sessionId, sent.error ?? 'failed to spawn dream session');
    }
  }).finally(() => {
    sendAgentCommand({ type: 'release-parent', identity });
  });

  return result;
}

export async function getMemoryHost() {
  const [{ getSourceAuthorityRegistry }, { agentSessionIndex }, { MemoryHost }] = await Promise.all(
    [import('../ipc/agent'), import('../ipc/capabilities'), import('./memory/host')]
  );
  const registry = getSourceAuthorityRegistry();
  if (!registry) throw new Error('Project registry is not ready');
  if (!memoryHost || memoryHost.registry !== registry) {
    memoryHost = new MemoryHost(
      app.getPath('userData'),
      registry,
      (identity) => {
        const current = agentSessionIndex.currentIdentity(identity.sessionId);
        return (
          !!current &&
          !('parent' in current) &&
          agentSessionIndex.isReady(identity) &&
          !agentSessionIndex.isDetached(identity)
        );
      },
      memoryChangedListener
    );
    if (dreamRunner) memoryHost.setDreamRunner(dreamRunner, isDreamSessionLive);
  }
  return memoryHost;
}

export async function getDreamRunner(): Promise<DreamRunner> {
  const [host, { DreamRunner }] = await Promise.all([getMemoryHost(), import('./dreaming/runner')]);
  if (!dreamRunner) {
    dreamRunner = new DreamRunner({
      userData: app.getPath('userData'),
      memory: host.memory,
      registry: host.registry,
      executeSession: executeDreamSession,
      resolveSource: async (projectId, projectKey, ref) => {
        const { query } = host.bindProjectReadOnly(
          projectId,
          `dream-resolve-${projectKey.slice(0, 8)}`
        );
        return query.resolveSource(ref);
      },
      onChanged: (projectKey, projectId) => {
        dreamChangedListener?.(projectKey, projectId);
        memoryChangedListener?.(projectKey);
      },
    });
    host.setDreamRunner(dreamRunner, isDreamSessionLive);
  }
  return dreamRunner;
}

export async function startDreamRunner(): Promise<void> {
  try {
    const runner = await getDreamRunner();
    runner.start();
  } catch (error) {
    console.warn('[dream] failed to start runner:', error);
  }
}

export function stopDreamRunner(): void {
  dreamRunner?.stop();
  failAllDreamSessions('dream runner stopped');
}

async function parentStillCurrent(parent: SessionIdentity): Promise<boolean> {
  try {
    const { agentSessionIndex } = await import('../ipc/capabilities');
    const current = agentSessionIndex.currentIdentity(parent.sessionId);
    if (!current) return true;
    if ('parent' in current) return false;
    return current.sessionId === parent.sessionId && current.generation === parent.generation;
  } catch {
    return true;
  }
}

async function resolveChildMemoryFields(
  parent: SessionIdentity,
  childSessionId: string,
  resumeFile?: string
): Promise<ChildMemoryFields> {
  const host = await getMemoryHost();
  const bound = host.bind(parent.sessionId);
  const resident = await host.memory.scanResident(bound.projectKey);
  const current = computeWorkerRules(resident, WORKER_RULES_BACKEND);
  const delivered =
    readDeliveredChildRulesHash(resumeFile) ?? deliveredChildRules.get(childSessionId);
  const delivery = workerRulesDelivery(current, delivered);
  return {
    ...(delivery.systemPromptAppend !== undefined
      ? { systemPromptAppend: delivery.systemPromptAppend }
      : {}),
    ...(delivery.memoryRulesHash !== undefined
      ? { memoryRulesHash: delivery.memoryRulesHash }
      : {}),
  };
}

function scheduleChildSpawn(
  childSessionId: string,
  parent: SessionIdentity,
  resumeFile: string | undefined,
  command: Extract<AgentCommand, { type: 'spawn-child' | 'resume-coworker' }>
): { ok: boolean } {
  const run = (async () => {
    let fields: ChildMemoryFields = {};
    try {
      fields = await withTimeout(
        resolveChildMemoryFields(parent, childSessionId, resumeFile),
        CHILD_MEMORY_RULES_TIMEOUT_MS
      );
    } catch {
      // Memory is optional context; an unavailable store must never block spawning.
    }
    if (!(await parentStillCurrent(parent))) return;
    const next = {
      ...command,
      ...(fields.systemPromptAppend !== undefined
        ? { systemPromptAppend: fields.systemPromptAppend }
        : {}),
      ...(fields.memoryRulesHash !== undefined ? { memoryRulesHash: fields.memoryRulesHash } : {}),
    } as AgentCommand;
    if (fields.memoryRulesHash !== undefined)
      deliveredChildRules.set(childSessionId, fields.memoryRulesHash);
    dispatchAgentCommand(next);
  })();
  let settled: Promise<void>;
  settled = run.finally(() => {
    if (pendingChildSpawns.get(childSessionId) === settled)
      pendingChildSpawns.delete(childSessionId);
  });
  pendingChildSpawns.set(childSessionId, settled);
  return { ok: true };
}
const requestedWorkerStops = new WeakSet<UtilityProcess>();

/**
 * worker 每次请求都向 Main 选号。账号成员、启用状态、模型目录和真实 OAuth 存储实时核验，失败原因只影响该账号的有限窗口。
 *
 * Every worker request selects through Main. Membership, enabled state, catalog and stored OAuth credentials are checked live; evidence blocks only that account for a bounded window.
 */
export async function selectOauthPoolAccount(
  event: Extract<AgentWorkerEvent, { type: 'oauth-pool-select' }>
): Promise<Extract<AgentCommand, { type: 'oauth-pool-result' }>> {
  try {
    const providers = providersFromSettings();
    const provider = providers.find((entry) => entry.id === event.settingsProviderId);
    if (!provider || !isOauthAccountPool(provider)) throw new Error(OAUTH_POOL_EXHAUSTED);
    const runtime = await getOauthRuntime();
    const loggedIn = new Set(
      (await runtime.listCredentials())
        .filter((entry) => entry.type === 'oauth')
        .map((entry) => entry.providerId)
    );
    const eligible = eligibleOauthPoolAccountKeys(
      provider,
      event.modelId,
      providers,
      loggedIn
    ).filter((key) => {
      if (event.excludedAccountKeys?.includes(key)) return false;
      ensureAccountProvider(runtime, key);
      return runtime.getModel(key, event.modelId) !== undefined;
    });
    const quota = getOauthQuotaCoordinator();
    quota.reconcileKeys(loggedIn);
    const failed = await quota.validateFailure(provider.id, event.failed);
    const selected = await quota.select(
      provider.id,
      provider.oauthAccountPool?.accountKeys ?? [],
      eligible,
      failed
    );
    const { accountKey } = selected;
    const selectionReceipt = accountKey
      ? await quota.issueSelectionReceipt(provider.id, accountKey)
      : undefined;
    if (selected.warning) console.warn(`[OAuthQuota] ${selected.warning}`);
    if (accountKey) {
      // 查额度期间配置或登录态可能变化；返回 worker 前再次按权威记录核验，禁止发给已停用成员。
      //
      // Configuration/credentials may change while querying usage; validate authoritative records again before allowing the worker to use the selected account.
      const latestKeys = new Set(
        (await runtime.listCredentials())
          .filter((entry) => entry.type === 'oauth')
          .map((entry) => entry.providerId)
      );
      const receiptStillCurrent =
        selectionReceipt &&
        (await quota.validateFailure(provider.id, {
          accountKey,
          reason: 'login-invalid',
          selectionReceipt,
        }));
      const latestProviders = providersFromSettings();
      const latestProvider = latestProviders.find((entry) => entry.id === event.settingsProviderId);
      quota.reconcileKeys(latestKeys);
      if (
        !receiptStillCurrent ||
        !latestProvider ||
        !eligibleOauthPoolAccountKeys(
          latestProvider,
          event.modelId,
          latestProviders,
          latestKeys
        ).includes(accountKey) ||
        !runtime.getModel(accountKey, event.modelId)
      ) {
        return {
          type: 'oauth-pool-result',
          requestId: event.requestId,
          error:
            'OAuth pool membership changed while checking quota. Retry with the current configuration.',
        };
      }
    }
    return accountKey
      ? { type: 'oauth-pool-result', requestId: event.requestId, accountKey, selectionReceipt }
      : {
          type: 'oauth-pool-result',
          requestId: event.requestId,
          error: selected.error ?? OAUTH_POOL_EXHAUSTED,
        };
  } catch (error) {
    return {
      type: 'oauth-pool-result',
      requestId: event.requestId,
      error: error instanceof Error ? error.message : OAUTH_POOL_EXHAUSTED,
    };
  }
}
/** worker 已过 'spawn'：在此之前 postMessage 不保证送达（含已 fork 未 spawn 的窗口） */
let workerReady = false;
let onEvent: ((event: AgentWorkerEvent | { type: 'worker-exited' }) => void) | null = null;
/** worker 就绪前到达的快照请求，spawn 后补发。 */
type SnapshotCommand = Extract<AgentCommand, { type: 'snapshot' }>;
let snapshotPending: SnapshotCommand | undefined;
/** worker 已 fork 未 spawn 窗口内到达的命令：postMessage 不保证送达，spawn 后按序补发 */
let commandsPending: AgentCommand[] = [];
/** worker 曾启动后退出：spawn 时可按需重建（首次启动前不行，要等 env/PATH 探测） */
let workerExited = false;
/** 不可闲置回收的会话，按来源（桌面查看 / 手机订阅）分桶；worker 重启后需重发并集 */
const pinnedBySource = new Map<string, readonly string[]>();
let lastPinnedKey = '';

function pushPinnedSessions(force = false): void {
  const sessionIds = [...new Set([...pinnedBySource.values()].flat())].sort();
  const key = sessionIds.join('\n');
  if (!force && key === lastPinnedKey) return;
  lastPinnedKey = key;
  if (worker && workerReady)
    worker.postMessage({ type: 'pin-sessions', sessionIds } satisfies AgentCommand);
}

/** 替换某一来源的 pinned 会话集；并集变化才下发 worker。 */
export function setPinnedSessions(
  source: 'viewed' | 'remote',
  sessionIds: readonly string[]
): void {
  pinnedBySource.set(source, sessionIds);
  pushPinnedSessions();
}

type BrowserCancellationPhase = 'abort' | 'release' | 'resume';
let browserCancellationListener:
  | ((identity?: SessionIdentity, phase?: BrowserCancellationPhase) => void)
  | null = null;
const parentSessionToolPolicies = new Map<
  string,
  {
    generation: string;
    browserEnabled: boolean;
    designEnabled: boolean;
    approvalMode: ApprovalMode;
    companion?: boolean;
  }
>();
let designSettingsListener: (() => void) | undefined;
export function setDesignSettingsListener(listener: () => void): void {
  designSettingsListener = listener;
}
let designCanvasCwds: string[] = [];
export function setDesignCanvasCwds(cwds: readonly string[]): void {
  const next = [...new Set(cwds)].sort();
  if (JSON.stringify(next) === JSON.stringify(designCanvasCwds)) return;
  designCanvasCwds = next;
  pushDesignCanvasCwds();
}
function pushDesignCanvasCwds(): void {
  if (worker && workerReady)
    worker.postMessage({ type: 'design-canvas', cwds: designCanvasCwds } satisfies AgentCommand);
}

export function isBrowserSessionToolEnabled(identity: SessionIdentity): boolean {
  const policy = parentSessionToolPolicies.get(identity.sessionId);
  return policy?.generation === identity.generation && policy.browserEnabled === true;
}

export function isDesignSessionToolEnabled(identity: SessionIdentity): boolean {
  const policy = parentSessionToolPolicies.get(identity.sessionId);
  return policy?.generation === identity.generation && policy.designEnabled === true;
}

export function getSessionApprovalMode(identity: SessionIdentity): ApprovalMode | undefined {
  const policy = parentSessionToolPolicies.get(identity.sessionId);
  return policy?.generation === identity.generation ? policy.approvalMode : undefined;
}

export function isImageGenerationSessionEnabled(identity: SessionIdentity): boolean {
  return (
    builtinToolScopes.has(identity) &&
    parentToolProfiles.get(identity.sessionId)?.workspaceWrite === true
  );
}

export function setBrowserCancellationListener(
  listener: (identity?: SessionIdentity, phase?: BrowserCancellationPhase) => void
): void {
  browserCancellationListener = listener;
}

export function setAgentEventListener(
  listener: (event: AgentWorkerEvent | { type: 'worker-exited' }) => void
): void {
  onEvent = listener;
}

/** worker 数据根（ENSO_AGENT_DATA_DIR）。 */
export function agentDataDir(): string {
  return path.join(app.getPath('userData'), 'agent');
}

export function startAgentWorker(): void {
  if (worker) return;
  const diagnostics = beginAgentWorkerDiagnostics(path.join(app.getPath('userData'), 'logs'));
  const child = utilityProcess.fork(agentWorkerPath, [], {
    serviceName: diagnostics.serviceName,
    env: {
      ...process.env,
      ENSO_AGENT_DATA_DIR: agentDataDir(),
      PI_CODING_AGENT_DIR: path.join(app.getPath('userData'), 'agent', 'pi-agent'),
    },
  });
  worker = child;
  workerExited = false;
  const activeQueries = new Map<string, AbortController>();

  child.once('spawn', () => {
    diagnostics.spawned(child.pid);
    workerReady = true;
    // Canvas state predates the worker and must precede queued session/prompt commands.
    pushDesignCanvasCwds();
    // fork 前 ProxyConfig 的 set-proxy-env 因 worker 不存在被丢；spawn 后按 main 当前 env 补发一次
    child.postMessage({
      type: 'set-proxy-env',
      env: proxyEnvPatchFromEnv(process.env),
    } satisfies AgentCommand);
    pushMcpWarmup();
    pushPinnedSessions(true);
    if (snapshotPending) {
      const command = snapshotPending;
      snapshotPending = undefined;
      child.postMessage(command);
    }
    const queued = commandsPending;
    commandsPending = [];
    for (const command of queued) child.postMessage(command);
    pushApprovalReviewer();
    pushMaxActiveCoworkers();
    pushAutoRetryLimit();
    pushBuiltinTools();
    pushModelDirectory();
    pushWebSearchConfig();
    replayCodeSearchConfig();
    pushImageGenerationConfig();
  });
  child.on('message', (raw) => {
    if (worker !== child) return;
    const event = parseAgentWorkerEvent(raw);
    if (event) {
      if (
        event.type === 'memory-write' ||
        event.type === 'memory-resident' ||
        event.type === 'context-remote-query' ||
        event.type === 'publish-wiki'
      ) {
        const key =
          event.type === 'context-remote-query'
            ? JSON.stringify([event.identity.sessionId, event.identity.generation, event.requestId])
            : undefined;
        if ('cancel' in event) {
          if (key) activeQueries.get(key)?.abort();
          return;
        }
        // Register before loading the host: cancellation may arrive during the dynamic imports.
        if (key && activeQueries.has(key)) return;
        const controller = key ? new AbortController() : undefined;
        if (key && controller) activeQueries.set(key, controller);
        void getMemoryHost()
          .then((host) => {
            if (worker === child && !controller?.signal.aborted)
              return host.handle(event, controller?.signal);
          })
          .catch(
            () =>
              ({
                type: 'memory-rpc-result',
                identity: event.identity,
                requestId: event.requestId,
                result: { ok: false, error: 'Knowledge memory unavailable' },
              }) satisfies AgentCommand
          )
          .then((reply) => {
            if (key) activeQueries.delete(key);
            if (worker === child && reply && !controller?.signal.aborted) child.postMessage(reply);
          });
        return;
      }
      if (event.type === 'oauth-pool-select') {
        void selectOauthPoolAccount(event).then((result) => {
          if (worker === child) child.postMessage(result);
        });
        return;
      }
      if (event.type === 'mcp-oauth-refresh') {
        const { requestId } = event;
        void refreshMcpOAuthAccess(event.serverId, event.rejected)
          .catch(
            (error: unknown): McpOAuthRefreshResult => ({
              ok: false,
              unauthorized: false,
              error: error instanceof Error ? error.message : String(error),
            })
          )
          .then((result) => {
            if (worker === child) {
              child.postMessage({
                type: 'mcp-oauth-refresh-result',
                requestId,
                result,
              } satisfies AgentCommand);
            }
          });
        return;
      }
      resolveReleaseWaiters(event);
      // 手动重读结果只回给发起 invoke 的等待者，不进普通事件流（renderer 的通用
      // snapshot 分支会顺手改 started / 清 asks，手动刷新不能有这些副作用）
      if (pendingReloads.settle(event) || workspaceLocks.settle(event)) return;
      if (pluginAgents.settle(event)) return;
      if (settleDreamEvent(event)) return;
      if (pluginInjections?.settle(event)) return;
      if (settleCompletion(event) || settleChoice(event)) return;
      onEvent?.(event);
    }
  });
  child.once('exit', (code) => {
    for (const query of activeQueries.values()) query.abort();
    activeQueries.clear();
    diagnostics.exited(code, requestedWorkerStops.has(child));
    if (worker && worker !== child) return;
    if (worker === child) {
      worker = null;
      workerReady = false;
      workerExited = true;
    }
    browserCancellationListener?.();
    parentSessionToolPolicies.clear();
    builtinToolScopes.clear();
    parentToolProfiles.clear();
    parentPluginScopes.clear();
    pendingReloads.failAll('agent worker exited');
    for (const waiters of releaseWaiters.values()) for (const done of waiters) done();
    releaseWaiters.clear();
    workspaceLocks.failAll('agent worker exited');
    pluginAgents.failAll('agent worker exited');
    failAllDreamSessions('agent worker exited');
    pluginInjections?.failAll('agent worker exited');
    for (const [id, p] of pendingCompletions) {
      pendingCompletions.delete(id);
      p.reject(new Error('agent worker exited'));
    }
    for (const [id, p] of pendingChoices) {
      pendingChoices.delete(id);
      p.reject(new Error('agent worker exited'));
    }
    onEvent?.({ type: 'worker-exited' });
  });
}

export function stopAgentWorker(): void {
  browserCancellationListener?.();
  parentSessionToolPolicies.clear();
  builtinToolScopes.clear();
  parentToolProfiles.clear();
  parentPluginScopes.clear();
  workspaceLocks.failAll('agent worker stopped');
  pluginAgents.failAll('agent worker stopped');
  failAllDreamSessions('agent worker stopped');
  pluginInjections?.failAll('agent worker stopped');
  if (worker) {
    requestedWorkerStops.add(worker);
    worker.kill();
  }
  worker = null;
  workerReady = false;
  snapshotPending = undefined;
  commandsPending = [];
  workerExited = false;
}

export function agentWorkerAlive(): boolean {
  return worker !== null;
}

/**
 * 应用退出时 Electron 不给 utility 进程发 SIGTERM，worker 的收尾（中止会话→pi 杀 detached
 * bash 进程组、断开 MCP）跑不到，命令会成孤儿进程。退出前主动发信号并等它自行退出。
 */
export function stopAgentWorkerForQuit(timeoutMs: number): Promise<void> {
  browserCancellationListener?.();
  const child = worker;
  if (!child) return Promise.resolve();
  requestedWorkerStops.add(child);
  return killAndWaitExit(child, timeoutMs);
}

/**
 * 向存活 worker 重新下发 MCP server（带最新 OAuth 凭据）。给 serverId 时只下发该条目，
 * 且不过 enabled/preset 过滤——授权的 server 可能被禁用或只被某 agentType 引用。
 * 返回是否真的下发了。
 */
export function pushMcpWarmup(serverId?: string): boolean {
  if (!worker || !workerReady) return false;
  const servers = serverId ? mcpServerById(serverId) : enabledMcpServers();
  if (servers.length === 0) return false;
  worker.postMessage({ type: 'warm-mcp', servers } satisfies AgentCommand);
  return true;
}

export function isAgentWorkerRunning(): boolean {
  return worker !== null;
}

type WorkspaceBusyResolver = (id: string, command?: AgentCommand['type']) => boolean;
let workspaceBusy: WorkspaceBusyResolver = () => false;

const workspaceLocks = new WorkspaceLockRequests(sendAgentCommand);
/** 插件代理在发起会话所在的 worker 里跑，用该会话的模型与只读工具 */
const pluginAgents = new PluginAgentRuns((command) => sendAgentCommand(command).ok);
let pluginInjections: PluginInjectionRequests | undefined;
const workspaceWorkers = new Map<string, UtilityProcess | null>();

const CHILD_MEMORY_RULES_ENTRY = 'enso.memory-rules';
const CHILD_MEMORY_RULES_TIMEOUT_MS = 2000;
/** Last rules hash Main delivered to a child session, used when the session file has no record yet. */
const deliveredChildRules = new Map<string, string>();
/** Spawn commands waiting for Main memory rules; later child commands must not overtake them. */
const pendingChildSpawns = new Map<string, Promise<void>>();

interface ChildMemoryFields {
  systemPromptAppend?: string;
  memoryRulesHash?: string;
}

function childCommandTarget(command: AgentCommand): string | undefined {
  if (
    command.type === 'spawn-child' ||
    command.type === 'prompt-child' ||
    command.type === 'capability-result'
  ) {
    return command.type === 'capability-result'
      ? command.child.sessionId
      : command.identity.sessionId;
  }
  if (command.type === 'dismiss-child') return command.child.sessionId;
  if (command.type === 'dismiss-coworker' || command.type === 'resume-coworker')
    return command.coworkerId;
  return 'identity' in command ? command.identity.sessionId : undefined;
}

function readDeliveredChildRulesHash(file: string | undefined): string | undefined {
  if (!file) return undefined;
  try {
    let found: string | undefined;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      if (record.type !== 'custom' || record.customType !== CHILD_MEMORY_RULES_ENTRY) continue;
      const data = record.data;
      if (!data || typeof data !== 'object') continue;
      const value = data as Record<string, unknown>;
      if (value.version === 1 && typeof value.hash === 'string' && value.hash.length > 0) {
        found = value.hash;
      }
    }
    return found;
  } catch {
    return undefined;
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Memory rules lookup timed out')), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function freezeWorkspace(
  requestId: string,
  conversationIds: string[]
): Promise<{ ok: boolean; error?: string; needsThaw?: boolean }> {
  const expectedWorker = worker;
  if (!worker) {
    if (commandsPending.some((command) => workspaceCommandBlocked(command, workspaceBusy)))
      return { ok: false, error: 'A workspace command is pending.' };
    workspaceWorkers.set(requestId, null);
    return { ok: true };
  }
  const result = await workspaceLocks.request({
    type: 'lock-workspace',
    requestId,
    conversationIds,
  });
  if (!result.ok && worker === expectedWorker) {
    const cleanup = await workspaceLocks.request({
      type: 'unlock-workspace',
      requestId,
      conversationIds,
    });
    if (!cleanup.ok && worker === expectedWorker) {
      workspaceWorkers.set(requestId, expectedWorker);
      return { ...result, needsThaw: true };
    }
  }
  if (result.ok) workspaceWorkers.set(requestId, expectedWorker);
  return result;
}

export async function thawWorkspace(
  requestId: string,
  conversationIds: string[],
  branch?: string
): Promise<{ ok: boolean; error?: string }> {
  const expectedWorker = workspaceWorkers.get(requestId);
  if (!worker || expectedWorker !== worker) {
    workspaceWorkers.delete(requestId);
    return { ok: true };
  }
  const result = await workspaceLocks.request({
    type: 'unlock-workspace',
    requestId,
    conversationIds,
    ...(branch ? { branch } : {}),
  });
  if (result.ok || worker !== expectedWorker) workspaceWorkers.delete(requestId);
  return worker !== expectedWorker ? { ok: true } : result;
}

export function setWorkspaceBusyResolver(resolver: WorkspaceBusyResolver): void {
  workspaceBusy = resolver;
}

export function sendAgentCommand(command: AgentCommand): { ok: boolean; error?: string } {
  const target = childCommandTarget(command);
  const pending = target ? pendingChildSpawns.get(target) : undefined;
  if (pending) {
    void pending.then(() => {
      dispatchAgentCommand(command);
    });
    return { ok: true };
  }
  return dispatchAgentCommand(command);
}

function dispatchAgentCommand(command: AgentCommand): { ok: boolean; error?: string } {
  if (
    command.type === 'set-approval-mode' ||
    command.type === 'set-builtin-tools' ||
    command.type === 'spawn-parent'
  ) {
    const current = parentSessionToolPolicies.get(command.identity.sessionId);
    if (current?.companion) return { ok: false, error: 'Chrome companion policy is fixed.' };
  }
  if (workspaceCommandBlocked(command, (id) => workspaceBusy(id, command.type)))
    return { ok: false, error: 'Workspace operation in progress.' };
  if (command.type === 'abort' || command.type === 'release-parent') {
    browserCancellationListener?.(command.identity, command.type === 'abort' ? 'abort' : 'release');
  } else if (command.type === 'dismiss-child') {
    browserCancellationListener?.(command.child, 'release');
  } else if (
    command.type === 'prompt' ||
    command.type === 'prompt-child' ||
    command.type === 'retry' ||
    command.type === 'spawn-parent' ||
    command.type === 'spawn-child'
  ) {
    browserCancellationListener?.(command.identity, 'resume');
  }
  if (command.type === 'spawn-parent' && !builtinToolScopes.has(command.identity)) {
    parentSessionToolPolicies.set(command.identity.sessionId, {
      generation: command.identity.generation,
      browserEnabled: !command.disabledTools?.includes('browser'),
      designEnabled: !command.toolProfile && !command.disabledTools?.includes('design'),
      companion: command.toolProfile === 'chrome-companion',
      // Match the worker spawn default and use the final mode after preset restrictions.
      approvalMode: command.approvalMode ?? 'full',
    });
  } else if (command.type === 'set-builtin-tools' || command.type === 'set-approval-mode') {
    const policy = parentSessionToolPolicies.get(command.identity.sessionId);
    if (policy?.generation === command.identity.generation) {
      if (command.type === 'set-approval-mode') policy.approvalMode = command.mode;
      else {
        policy.browserEnabled = !command.disabledTools.includes('browser');
        policy.designEnabled = !command.disabledTools.includes('design');
      }
    }
  }
  const action = agentCommandDispatch({
    hasWorker: worker !== null,
    workerReady,
    workerExited,
  });
  if (action === 'restart-then-queue') startAgentWorker();
  if (action === 'post' && worker) {
    worker.postMessage(command);
    return { ok: true };
  }
  commandsPending.push(command);
  return { ok: true };
}

export function agentTypeRegistrySnapshot(): AgentTypeRegistrySnapshot {
  const state = readSettingsState();
  const disabledBuiltinAgentTypes = effectiveDisabledBuiltinAgentTypes(state);
  const customAgentTypes = withPluginAgentTypes(
    Array.isArray(state?.agentTypes) ? state.agentTypes.filter(isAgentTypeEntry) : [],
    state
  );
  return buildAgentTypeRegistrySnapshot({
    revision: settingsRevision(state, disabledBuiltinAgentTypes),
    disabledBuiltinAgentTypes,
    customAgentTypes,
  });
}

/**
 * 解析模型引用并组装下发配置。虚拟模型只在 `allowVirtual` 的场景（会话主模型）下发为虚拟配置；
 * 其他场景（标题、代审、子代理固定模型…）落到虚拟引用时取其快模型（无则主模型）。
 */
export function resolveModelSelection(
  providerId: string,
  modelId: string,
  authenticatedAccountKeys: ReadonlySet<string>,
  options?: { allowVirtual?: boolean }
): ModelSelectionResult {
  if (isVirtualRef({ providerId })) {
    const entry = findVirtualModel(virtualModelsFromSettings(), { providerId, modelId });
    if (!entry) return { ok: false, error: 'Model is unavailable: model-missing' };
    if (!entry.enabled) return { ok: false, error: 'Model is unavailable: model-disabled' };
    if (!options?.allowVirtual) {
      const direct = directMemberRef(entry);
      const resolved = resolvePhysicalModelSelection(
        direct.providerId,
        direct.modelId,
        authenticatedAccountKeys
      );
      return resolved.ok || direct === entry.primary
        ? resolved
        : resolvePhysicalModelSelection(
            entry.primary.providerId,
            entry.primary.modelId,
            authenticatedAccountKeys
          );
    }
    return resolveVirtualModelSelection(entry, authenticatedAccountKeys);
  }
  return resolvePhysicalModelSelection(providerId, modelId, authenticatedAccountKeys);
}

function resolveVirtualModelSelection(
  entry: VirtualModelEntry,
  authenticatedAccountKeys: ReadonlySet<string>
): ModelSelectionResult {
  const member = (ref: DefaultModelRef): SpawnModelConfig | undefined => {
    const provider = providersFromSettings().find((item) => item.id === ref.providerId);
    if (!provider || !canBeVirtualMember(provider)) return undefined;
    const resolved = resolvePhysicalModelSelection(
      ref.providerId,
      ref.modelId,
      authenticatedAccountKeys
    );
    return resolved.ok ? resolved.selection.config : undefined;
  };
  const fast = entry.fast ? member(entry.fast) : undefined;
  const fallbacks = entry.fallbacks
    .map(member)
    .filter((config): config is SpawnModelConfig => config !== undefined);
  const primary = member(entry.primary) ?? fallbacks.shift() ?? fast;
  if (!primary) return { ok: false, error: '虚拟模型没有可用成员' };
  // 分类器只在有快模型可分档时下发；解析失败静默不分类（路由回到主模型）
  const classifier =
    fast && entry.classifier
      ? resolveVirtualClassifier(entry.classifier, authenticatedAccountKeys)
      : undefined;
  const config: SpawnModelConfig = {
    ...primary,
    modelId: entry.id,
    settingsProviderId: VIRTUAL_PROVIDER_ID,
    virtual: {
      name: entry.name,
      primary,
      ...(fast ? { fast } : {}),
      fallbacks,
      ...(classifier ? { classifier } : {}),
    },
  };
  return {
    ok: true,
    selection: {
      ref: { providerId: VIRTUAL_PROVIDER_ID, modelId: entry.id },
      runtimeRef: { providerId: VIRTUAL_PROVIDER_ID, modelId: entry.id },
      config,
    },
  };
}

export function resolveVirtualClassifier(
  classifier: VirtualClassifierConfig,
  authenticatedAccountKeys: ReadonlySet<string>
): VirtualSpawnClassifier | undefined {
  if (classifier.source === 'judge') {
    const resolved = resolvePhysicalModelSelection(
      classifier.model.providerId,
      classifier.model.modelId,
      authenticatedAccountKeys
    );
    return resolved.ok
      ? { source: 'judge', timeoutMs: classifier.timeoutMs, model: resolved.selection.config }
      : undefined;
  }
  const provider = providersFromSettings().find((item) => item.id === classifier.model.providerId);
  if (!provider?.enabled) return undefined;
  const piProvider = classifierProviderFor(provider);
  if (!piProvider) return undefined;
  if (provider.oauthAccountKey) {
    if (!authenticatedAccountKeys.has(provider.oauthAccountKey)) return undefined;
  } else if (!provider.apiKey) {
    return undefined;
  }
  return {
    source: 'pi-classifier',
    timeoutMs: classifier.timeoutMs,
    classifier: {
      provider: piProvider,
      modelId: classifier.model.modelId,
      ...(provider.oauthAccountKey ? {} : { apiKey: provider.apiKey }),
    },
  };
}

function resolvePhysicalModelSelection(
  providerId: string,
  modelId: string,
  authenticatedAccountKeys: ReadonlySet<string>,
  providers = providersFromSettings()
): ModelSelectionResult {
  const credentials: ModelCredentialContext = {
    oauthCredentials: { status: 'ready', authenticatedAccountKeys },
  };
  const reason = modelUsability({ providerId, modelId }, providers, credentials);
  if (reason !== 'usable') {
    return { ok: false, error: `Model is unavailable: ${reason}` };
  }
  const provider = providers.find((entry) => entry.id === providerId);
  if (!provider) return { ok: false, error: 'Model provider is unavailable.' };
  const config = spawnModelConfig(provider, modelId);
  return {
    ok: true,
    selection: {
      ref: { providerId, modelId },
      runtimeRef: { providerId: config.oauthAccountKey ?? config.api, modelId: config.modelId },
      config,
    },
  };
}

const parentToolProfiles = new Map<string, ChildProfileToolOptions>();
const parentPluginScopes = new Map<
  string,
  {
    native: boolean;
    activePresetId?: string;
  }
>();
const builtinToolScopes = new BuiltinToolScopes();

export interface AgentTypeProfileContext {
  /** Main-resolved explicit or restored Swarm selection; never a raw tool argument. */
  swarmModel?: ResolvedModelSelection;
  parentSessionId?: string;
  projectId?: string;
  remote?: boolean;
}

/** All fields here are spawn-fixed: hot toggles must not change child proof or lift restrictions. */
export function rememberParentToolProfile(
  sessionId: string,
  profile: ChildProfileToolOptions
): void {
  parentToolProfiles.set(sessionId, profile);
}

export function forgetParentToolProfile(sessionId: string): void {
  parentToolProfiles.delete(sessionId);
  parentPluginScopes.delete(sessionId);
  builtinToolScopes.forget(sessionId);
  parentSessionToolPolicies.delete(sessionId);
}

export function expectedAgentTypeToolIds(
  tools: AgentTypeEntry['tools'],
  options?: ChildProfileToolOptions & AgentTypeProfileContext
): readonly string[] {
  const remembered = options?.parentSessionId
    ? parentToolProfiles.get(options.parentSessionId)
    : undefined;
  return childProfileToolIds(tools, remembered ?? options);
}

export function resolveAgentTypeSpawnConfig(
  typeKey: AgentTypeKey,
  parentModel: ResolvedModelSelection | undefined,
  authenticatedAccountKeys: ReadonlySet<string>,
  context?: AgentTypeProfileContext
): AgentTypeResolution {
  const snapshot = agentTypeRegistrySnapshot();
  const candidate = snapshot.candidates.find((entry) => entry.typeKey === typeKey);
  if (!candidate) return { ok: false, error: 'Agent type is unavailable.' };

  if (typeKey === ENSO_AGENT_TYPE_KEY) {
    if (!parentModel) return { ok: false, error: 'Parent model is unavailable.' };
    return {
      ok: true,
      config: {
        typeKey,
        displayName: candidate.displayName,
        description: candidate.description,
        spawnSpecId: randomUUID(),
        systemPrompt: ENSO_SYSTEM_PROMPT,
        model: parentModel.config,
        tools: 'enso-locked',
        skillPaths: [],
        skillBindingIds: [],
        mcpServers: [],
        mcpBindingIds: [],
        systemPromptHash: createHash('sha256').update(ENSO_SYSTEM_PROMPT).digest('hex'),
        lockedProfileId: ENSO_LOCKED_PROFILE.profileId,
      },
      expectedModel: parentModel.ref,
      modelMode: 'follow',
      expectedToolIds: ENSO_LOCKED_PROFILE.toolIds,
      allowsModelOverride: false,
    };
  }

  const state = readSettingsState();
  let definition: Omit<AgentTypeEntry, 'id'> | RuntimeAgentType | undefined;
  if (typeKey.startsWith('builtin:')) {
    const name = typeKey.slice('builtin:'.length);
    definition = BUILTIN_AGENT_TYPES.find((entry) => entry.name === name);
  } else {
    const id = typeKey.slice('custom:'.length);
    const scope = context?.parentSessionId
      ? parentPluginScopes.get(context.parentSessionId)
      : undefined;
    const extension = context?.remote || scope?.native === false ? null : getNativePluginRuntime();
    definition = withPluginAgentTypes(
      Array.isArray(state?.agentTypes) ? state.agentTypes.filter(isAgentTypeEntry) : [],
      state,
      undefined,
      context?.remote || scope?.native === false
        ? []
        : extension?.agentTypesForSpawn({ activePresetId: scope?.activePresetId })
    ).find((entry) => entry.id === id);
  }
  if (!definition || isReservedAgentTypeName(definition.name)) {
    return { ok: false, error: 'Agent type definition is invalid.' };
  }

  // 只有未声明模式的旧配置才从完整绑定推断 fixed，忽略非固定模式残留的模型字段。
  const modelMode =
    definition.modelMode ??
    (definition.providerId && definition.modelId
      ? 'fixed'
      : typeKey.startsWith('builtin:')
        ? 'agent_pick'
        : 'follow');
  let selectedModel = context?.swarmModel ?? parentModel;
  if (modelMode === 'fixed' && !context?.swarmModel) {
    if (!definition.providerId || !definition.modelId) {
      return { ok: false, error: 'Agent type model binding is incomplete.' };
    }
    const resolved = resolveModelSelection(
      definition.providerId,
      definition.modelId,
      authenticatedAccountKeys
    );
    if (!resolved.ok) return { ok: false, error: resolved.error };
    selectedModel = resolved.selection;
  }
  if (!selectedModel) return { ok: false, error: 'Parent model is unavailable.' };

  const resources = resolveAgentTypeResources(definition);
  if (!resources.ok) return resources;
  const disabledTools = resolveDisabledBuiltinTools(state?.disabledBuiltinTools, {
    disabledBuiltinTools: projectDisabledBuiltinTools(state?.projects, context?.projectId),
  });
  const parentPolicy = context?.parentSessionId
    ? parentSessionToolPolicies.get(context.parentSessionId)
    : undefined;
  // Child readiness verifies every registered definition, not just those currently visible.
  const designerWithTools =
    typeKey === DESIGNER_AGENT_TYPE_KEY &&
    context?.remote !== true &&
    (parentPolicy?.designEnabled ?? !disabledTools.includes('design'));
  const testerWithBrowser =
    typeKey === TESTER_AGENT_TYPE_KEY &&
    definition.tools === 'all' &&
    parentPolicy?.companion !== true &&
    (parentPolicy?.browserEnabled ?? !disabledTools.includes('browser'));
  const skillPaths = designerWithTools
    ? [...new Set([...resources.skillPaths, getDesignPaths().skillsDir])]
    : resources.skillPaths;
  const liveProfile: ChildProfileToolOptions = {
    editMode: resolveEditMode(state?.editMode, state?.hashlineEditEnabled),
    shell: childProfileShell({
      platform: process.platform,
      remote: context?.remote === true,
      preference: state?.windowsLocalShell,
    }),
    workspaceWrite: !disabledTools.includes(WORKSPACE_WRITE_TOOL_ID),
  };
  const profileToolIds = expectedAgentTypeToolIds(definition.tools, {
    ...liveProfile,
    ...(context?.parentSessionId ? { parentSessionId: context.parentSessionId } : {}),
  });
  const expectedToolIds = [
    ...profileToolIds,
    ...(designerWithTools ? DESIGN_TOOL_NAMES : []),
    ...(testerWithBrowser ? BROWSER_TOOL_NAMES : []),
  ];
  return {
    ok: true,
    config: {
      typeKey,
      displayName: candidate.displayName,
      description: candidate.description,
      spawnSpecId: randomUUID(),
      systemPrompt: definition.systemPrompt,
      model: selectedModel.config,
      tools: definition.tools,
      // 类型级推理预设透传（与 configuredAgentTypes 同口径：非法值不透传）。
      // 此前只在 coworker 直雇路径生效，typed-spawn 静默丢弃导致子会话回落 medium。
      ...(MODEL_REASONING_OVERRIDES.includes(definition.reasoning as ModelReasoningOverride)
        ? { reasoning: definition.reasoning as ModelReasoningOverride }
        : {}),
      ...(MODEL_THINKING_LEVEL_OVERRIDES.includes(
        definition.thinkingLevel as ModelThinkingLevelOverride
      )
        ? { thinkingLevel: definition.thinkingLevel as ModelThinkingLevelOverride }
        : {}),
      allowedToolIds: expectedToolIds,
      skillPaths,
      skillBindingIds: skillPaths.map(() => randomUUID()),
      mcpServers: resources.mcpServers,
      mcpBindingIds: resources.mcpServers.map(() => randomUUID()),
      systemPromptHash: createHash('sha256').update(definition.systemPrompt).digest('hex'),
    },
    expectedModel: selectedModel.ref,
    modelMode,
    expectedToolIds,
    allowsModelOverride:
      modelMode === 'agent_pick' && configuredSubagentModels(authenticatedAccountKeys).length > 0,
  };
}

export function spawnSession(
  identity: SessionIdentity,
  request: AgentSpawnRequest,
  authenticatedAccountKeys: ReadonlySet<string>,
  /** 由 main 从项目权威派生(渲染层不可伪造):ssh 项目的会话工具走远端执行 */
  remote?: AgentRemoteConfig,
  /** 由 main 从会话权威派生，渲染层不可伪造 */
  projectId?: string,
  options?: {
    toolProfile?: 'chrome-companion';
    rolePrompt?: string;
    extraDisabledTools?: readonly string[];
    omitDispatchTools?: boolean;
  }
): { ok: boolean; error?: string } {
  if (request.resumeFile && !existsSync(request.resumeFile)) {
    return { ok: false, error: '会话文件已丢失，无法恢复历史' };
  }
  const resolved = resolveModelSelection(
    request.providerId,
    request.modelId,
    authenticatedAccountKeys,
    { allowVirtual: true }
  );
  if (!resolved.ok) return { ok: false, error: resolved.error };
  // Do not resolve plugins, presets, MCP, project code or hot-load scopes for a Chrome root.
  if (options?.toolProfile === 'chrome-companion') {
    if (!worker && workerExited) startAgentWorker();
    return sendAgentCommand({
      type: 'spawn-parent',
      identity,
      cwd: request.cwd,
      model: resolved.selection.config,
      toolProfile: options.toolProfile,
      approvalMode: 'supervised',
      loadLocalSkills: false,
    });
  }
  const reviewer = resolveApprovalReviewer(authenticatedAccountKeys);
  if (!reviewer.ok) {
    if (request.approvalMode === 'assistant') return { ok: false, error: reviewer.error };
  }
  if (request.approvalMode === 'assistant' && (!reviewer.ok || !reviewer.source)) {
    return { ok: false, error: 'Select an assistant approval model in Settings first.' };
  }
  const approvalReviewerSource = reviewer.ok ? reviewer.source : null;
  // 本机插件不并入 远程会话；读取资源不会执行插件代码。
  const extensionPlugins = remote ? null : getNativePluginRuntime();
  const overlay = remote ? undefined : presetOverlay(request.presetId, resolvePreset);
  // 保留旧的轻量资源注入，供尚未初始化新运行时的宿主使用。
  const native = remote || extensionPlugins ? null : nativePluginResources(overlay?.pluginPresetId);
  const overlayResult = extensionPlugins?.presetForSpawn(overlay?.pluginPresetId) ?? native?.preset;
  if (overlayResult && !overlayResult.ok && overlay?.required) {
    return { ok: false, error: overlayResult.error };
  }
  const pluginPreset = overlayResult?.ok ? overlayResult : undefined;
  const preset = overlay?.preset ?? resolvePreset(request.presetId);
  const ownKit = resolvePresetPromptKit(preset);
  if (!ownKit.ok) {
    return { ok: false, error: '无法读取此旧会话的预设提示词。你可以新建会话继续。' };
  }
  const promptKit = mergePresetPromptKit(ownKit, pluginPreset);
  const instruction = pluginPresetInstruction(pluginPreset?.instruction, () =>
    resolveGlobalInstruction(preset ? { instructionId: preset.instructionId } : undefined)
  );
  const state = readSettingsState();
  // Claude 插件：按各自开关现读安装目录，不受预设影响
  const plugins = enabledPlugins(state);
  const activePluginPreset = pluginPreset ? overlay?.pluginPresetId : undefined;
  const disabledSkillKeys = sessionDisabledSkillKeys(state, projectId, preset);
  const skillPaths = [
    ...enabledSkillPaths(preset),
    ...plugins.skillPaths,
    ...(extensionPlugins?.skillPathsForSpawn(activePluginPreset) ?? native?.skillPaths ?? []),
    ...(remote ? [] : bundledDesignSkillPaths(state)),
    ...(remote ? [] : bundledSwarmSkillPaths(state)),
  ];
  const mcpServers = enabledMcpServers(preset);
  const mcpNames = new Set(mcpServers.map((server) => server.name));
  for (const server of [
    ...plugins.mcpServers,
    ...(extensionPlugins?.mcpServersForSpawn(activePluginPreset) ?? native?.mcpServers ?? []),
  ]) {
    if (!mcpNames.has(server.name)) mcpServers.push(server);
    mcpNames.add(server.name);
  }
  const pluginTools = extensionPlugins?.toolsForSpawn() ?? native?.tools ?? [];
  // hooks 在本机起进程，远程会话的 cwd 不在本机
  const pluginHooks = remote ? [] : plugins.hooks;
  const subagentModels = options?.omitDispatchTools
    ? []
    : configuredSubagentModels(authenticatedAccountKeys);
  const agentTypes = options?.omitDispatchTools
    ? []
    : configuredAgentTypes(
        authenticatedAccountKeys,
        subagentModels.length > 0,
        plugins,
        remote ? [] : extensionPlugins?.agentTypesForSpawn({ activePresetId: activePluginPreset })
      );
  const presetOverrides = pluginPreset ? readPluginPresetOverrides(pluginPreset) : undefined;
  // 固定禁用必须进入 scope，避免全局工具热更新重新启用插件预设禁止的工具。
  const extraDisabledTools = [
    ...new Set([...(options?.extraDisabledTools ?? []), ...(presetOverrides?.disabledTools ?? [])]),
  ];
  const disabledTools = sessionDisabledTools(
    designToolSettings(state),
    projectId,
    extraDisabledTools,
    isComputerPlatformSupported()
  );
  const loadHarnessAssets = state?.loadHarnessAssets === true;
  const trustedProjectCode = projectTrustedCode(state?.projects, projectId);
  const windowsLocalShell = parseWindowsLocalShell(state?.windowsLocalShell);
  const editMode = resolveEditMode(state?.editMode, state?.hashlineEditEnabled);
  const compactStrategy = resolveCompactStrategy(
    state?.compactStrategy,
    state?.smartCompactEnabled
  );
  const smartCompactEnabled = compactStrategy === 'smart';
  const smartCompactRef = asModelRef(state?.smartCompactModel);
  const smartCompactSummary =
    compactStrategy !== 'standard' && smartCompactRef
      ? resolveModelSelection(
          smartCompactRef.providerId,
          smartCompactRef.modelId,
          authenticatedAccountKeys
        )
      : undefined;
  const smartCompactSummaryModel = smartCompactSummary?.ok
    ? smartCompactSummary.selection.config
    : undefined;
  const smartCompactMode = parseSmartCompactMode(state?.smartCompactMode) ?? undefined;
  const presetApplied = applyPluginPresetOverrides({
    model: resolved.selection.config,
    thinkingLevel: request.thinkingLevel,
    approvalMode: request.approvalMode,
    disabledTools,
    preset: presetOverrides,
    resolveModel: (model) => {
      const next = resolveModelSelection(
        model.providerId,
        model.modelId,
        authenticatedAccountKeys,
        { allowVirtual: true }
      );
      return next.ok
        ? { ok: true as const, model: next.selection.config }
        : { ok: false as const, error: next.error };
    },
  });
  if (!presetApplied.ok) return presetApplied;
  const pluginEvents = extensionPlugins?.eventPlanForSpawn() ?? null;
  // worker 崩溃/退出后不自动拉起的话，所有会话都只能靠重启 app 恢复；在 spawn 入口按需重建
  if (!worker && workerExited) startAgentWorker();
  // Uses the caller's already-read authoritative credential keys. Queue before spawn
  // so cold workers cannot create a permanent tool directory before async replay.
  seedCodeSearchConfig(authenticatedAccountKeys);
  const sent = sendAgentCommand({
    type: 'spawn-parent',
    identity,
    cwd: request.cwd,
    model: presetApplied.model,
    ...(request.resumeFile ? { resumeFile: request.resumeFile } : {}),
    ...(request.reasoningEnabled ? { reasoningEnabled: true } : {}),
    ...(presetApplied.thinkingLevel ? { thinkingLevel: presetApplied.thinkingLevel } : {}),
    ...(preset || request.loadLocalSkills === false ? { loadLocalSkills: false } : {}),
    ...(loadHarnessAssets ? { loadHarnessAssets: true } : {}),
    ...(trustedProjectCode.length > 0 ? { trustedProjectCode } : {}),
    ...(windowsLocalShell !== 'auto' ? { windowsLocalShell } : {}),
    microcompactEnabled: state?.microcompactEnabled !== false,
    editMode,
    ...(compactStrategy !== 'standard' ? { compactStrategy } : {}),
    ...(smartCompactEnabled ? { smartCompactEnabled: true } : {}),
    ...(smartCompactSummaryModel ? { smartCompactSummaryModel } : {}),
    ...(smartCompactMode ? { smartCompactMode } : {}),
    ...(skillPaths.length > 0 ? { skillPaths } : {}),
    ...(disabledSkillKeys.length > 0 ? { disabledSkillKeys } : {}),
    ...(mcpServers.length > 0 ? { mcpServers } : {}),
    ...(plugins.commands.length > 0 ? { pluginCommands: plugins.commands } : {}),
    ...(pluginHooks.length > 0 ? { pluginHooks } : {}),
    ...(pluginTools.length > 0 ? { pluginTools } : {}),
    ...(pluginEvents ? { pluginEvents } : {}),
    ...(presetApplied.approvalMode ? { approvalMode: presetApplied.approvalMode } : {}),
    ...(request.planMode !== undefined ? { planMode: request.planMode } : {}),
    ...(!remote && normalizeSwarmSettings(state?.swarm).enabled ? { swarmEnabled: true } : {}),
    ...approvalReviewerSpawnFields(approvalReviewerSource),
    ...(agentTypes.length > 0 ? { agentTypes } : {}),
    ...(subagentModels.length > 0 ? { subagentModels } : {}),
    ...(state?.collaboration !== undefined
      ? { collaboration: normalizeCollaboration(state.collaboration) }
      : {}),
    ...(presetApplied.disabledTools.length > 0
      ? { disabledTools: presetApplied.disabledTools }
      : {}),
    ...(instruction ? { instruction } : {}),
    ...(remote ? { remote } : {}),
    ...(options?.rolePrompt ? { rolePrompt: options.rolePrompt } : {}),
    ...(promptKit.systemPrompt ? { systemPrompt: promptKit.systemPrompt } : {}),
    ...(promptKit.systemPromptAppend ? { systemPromptAppend: promptKit.systemPromptAppend } : {}),
    ...(promptKit.systemPromptBoost ? { systemPromptBoost: promptKit.systemPromptBoost } : {}),
    ...(promptKit.refusalRetryPrompt ? { refusalRetryPrompt: promptKit.refusalRetryPrompt } : {}),
    ...(state?.protectedActionsInCode === true ? { protectedActions: true } : {}),
  });
  if (
    sent.ok &&
    builtinToolScopes.remember(identity, projectId, extraDisabledTools, presetApplied.disabledTools)
  ) {
    parentPluginScopes.set(identity.sessionId, {
      native: !remote,
      ...(activePluginPreset ? { activePresetId: activePluginPreset } : {}),
    });
    rememberParentToolProfile(identity.sessionId, {
      editMode,
      shell: childProfileShell({
        platform: process.platform,
        remote: remote !== undefined,
        preference: windowsLocalShell,
      }),
      workspaceWrite: !presetApplied.disabledTools.includes(WORKSPACE_WRITE_TOOL_ID),
    });
  }
  return sent;
}

const APPROVAL_RANK: Record<ApprovalMode, number> = {
  supervised: 3,
  'auto-edits': 2,
  assistant: 1,
  full: 1,
};

export interface PluginPresetSpawnOverrides {
  model?: { providerId: string; modelId: string };
  thinkingLevel?: ThinkingLevel;
  approvalMode?: Extract<ApprovalMode, 'supervised' | 'auto-edits'>;
  disabledTools?: readonly string[];
}

export function pluginPresetInstruction<T>(
  own: T | undefined,
  global: () => T | undefined
): T | undefined {
  return own ?? global();
}

export function pluginSkillPathsForMenu(
  presetId: string | undefined,
  deps: {
    resolve: (id?: string) => Preset | undefined;
    claude: readonly string[];
    extension: {
      presetForSpawn(id?: string): { ok: boolean } | undefined;
      skillPathsForSpawn(activePresetId?: string): string[];
    } | null;
  }
): string[] {
  const active = activePluginPresetForMenu(presetId, deps.resolve, deps.extension);
  return [...deps.claude, ...(deps.extension?.skillPathsForSpawn(active) ?? [])];
}

function activePluginPresetForMenu(
  presetId: string | undefined,
  resolve: (id?: string) => Preset | undefined,
  extension: { presetForSpawn(id?: string): { ok: boolean } | undefined } | null
): string | undefined {
  const { pluginPresetId } = presetOverlay(presetId, resolve);
  return extension?.presetForSpawn(pluginPresetId)?.ok ? pluginPresetId : undefined;
}

export function menuPluginSkillPaths(presetId?: string): string[] {
  return pluginSkillPathsForMenu(presetId, {
    resolve: resolvePreset,
    claude: enabledPlugins(readSettingsState()).skillPaths,
    extension: getNativePluginRuntime(),
  });
}

interface PresetPromptKit {
  systemPrompt?: string;
  systemPromptAppend?: string;
  systemPromptBoost?: string;
  refusalRetryPrompt?: string;
}

/** Own tail precedes plugin tail; other prompt slots prefer the plugin when present. */
export function mergePresetPromptKit(
  own: PresetPromptKit,
  plugin?: PresetPromptKit
): PresetPromptKit {
  const pick = (key: keyof PresetPromptKit) => {
    const value = plugin?.[key] || own[key];
    return value ? { [key]: value } : {};
  };
  const tail = [own.systemPromptAppend, plugin?.systemPromptAppend].filter(Boolean).join('\n\n');
  return {
    ...pick('systemPrompt'),
    ...(tail ? { systemPromptAppend: tail } : {}),
    ...pick('systemPromptBoost'),
    ...pick('refusalRetryPrompt'),
  };
}

export function applyPluginPresetOverrides<T>(input: {
  model: T;
  thinkingLevel?: ThinkingLevel;
  approvalMode?: ApprovalMode;
  disabledTools: readonly string[];
  preset?: PluginPresetSpawnOverrides;
  resolveModel: (model: {
    providerId: string;
    modelId: string;
  }) => { ok: true; model: T } | { ok: false; error: string };
}):
  | {
      ok: true;
      model: T;
      thinkingLevel?: ThinkingLevel;
      approvalMode?: ApprovalMode;
      disabledTools: string[];
    }
  | { ok: false; error: string } {
  let model = input.model;
  if (input.preset?.model) {
    const resolved = input.resolveModel(input.preset.model);
    if (!resolved.ok) return resolved;
    model = resolved.model;
  }
  const current = input.approvalMode;
  const preset = input.preset?.approvalMode;
  const approvalMode = !preset
    ? current
    : !current || APPROVAL_RANK[preset] > APPROVAL_RANK[current]
      ? preset
      : current;
  const disabledTools = [
    ...new Set([...input.disabledTools, ...(input.preset?.disabledTools ?? [])]),
  ];
  const thinkingLevel = input.preset?.thinkingLevel ?? input.thinkingLevel;
  return {
    ok: true,
    model,
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(approvalMode ? { approvalMode } : {}),
    disabledTools,
  };
}

function readPluginPresetOverrides(preset: object): PluginPresetSpawnOverrides | undefined {
  const value = preset as {
    model?: unknown;
    thinkingLevel?: unknown;
    approvalMode?: unknown;
    disabledTools?: unknown;
  };
  const modelRecord =
    value.model && typeof value.model === 'object' && !Array.isArray(value.model)
      ? (value.model as { providerId?: unknown; modelId?: unknown })
      : undefined;
  const model =
    modelRecord &&
    typeof modelRecord.providerId === 'string' &&
    typeof modelRecord.modelId === 'string'
      ? { providerId: modelRecord.providerId, modelId: modelRecord.modelId }
      : undefined;
  const thinkingLevel = (THINKING_LEVELS as readonly unknown[]).includes(value.thinkingLevel)
    ? (value.thinkingLevel as ThinkingLevel)
    : undefined;
  const approvalMode =
    value.approvalMode === 'supervised' || value.approvalMode === 'auto-edits'
      ? value.approvalMode
      : undefined;
  const disabledTools = Array.isArray(value.disabledTools)
    ? value.disabledTools.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : undefined;
  if (!model && !thinkingLevel && !approvalMode && !disabledTools?.length) return undefined;
  return {
    ...(model ? { model } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(approvalMode ? { approvalMode } : {}),
    ...(disabledTools?.length ? { disabledTools } : {}),
  };
}

function readPresetPrompt(id?: string): { ok: true; content?: string } | { ok: false } {
  if (!id) return { ok: true };
  const result = readStoredSystemPrompt(id);
  return result.ok ? { ok: true, content: result.content } : { ok: false };
}

export function resolvePresetPromptKit(
  preset?: Preset
): ({ ok: true } & PresetPromptKit) | { ok: false } {
  if (!preset) return { ok: true };
  const role = readPresetPrompt(preset.systemPromptId);
  const tail = readPresetPrompt(preset.systemPromptTailId);
  const boost = readPresetPrompt(preset.boostPromptId);
  const retry = readPresetPrompt(preset.refusalRetryPromptId);
  if (!role.ok || !tail.ok || !boost.ok || !retry.ok) return { ok: false };
  return {
    ok: true,
    ...(role.content ? { systemPrompt: role.content } : {}),
    ...(tail.content ? { systemPromptAppend: tail.content } : {}),
    ...(boost.content ? { systemPromptBoost: boost.content } : {}),
    ...(preset.refusalRetry === true && retry.content ? { refusalRetryPrompt: retry.content } : {}),
  };
}

export function resolvePresetSystemPrompt(
  preset?: Pick<Preset, 'systemPromptId'>
): { ok: true; content?: string } | { ok: false } {
  return readPresetPrompt(preset?.systemPromptId);
}

/**
 * 已启动会话就地换模型。不做这件事的后果见 issue #30：选择器显示新模型、
 * 请求却仍打旧 provider，且该会话后续所有 @Agent 派发被永久拒绝。
 */
export function setSessionModel(
  identity: SessionIdentity | ChildSessionIdentity,
  providerId: string,
  modelId: string,
  authenticatedAccountKeys: ReadonlySet<string>,
  reasoning?: SessionModelReasoning
): { ok: boolean; error?: string } {
  const resolved = resolveModelSelection(providerId, modelId, authenticatedAccountKeys, {
    allowVirtual: true,
  });
  if (!resolved.ok) return { ok: false, error: resolved.error };
  return sendAgentCommand({
    type: 'set-model',
    identity,
    model: resolved.selection.config,
    ...(reasoning ? { reasoning } : {}),
  });
}

export function spawnChildSession(
  identity: ChildSessionIdentity,
  cwd: string,
  config: ResolvedAgentTypeSpawnConfig,
  resumeFile?: string,
  swarm?: SwarmChildConfig
): { ok: boolean; error?: string } {
  if (resumeFile && !existsSync(resumeFile)) {
    return { ok: false, error: 'coworker 会话文件已丢失，无法恢复' };
  }
  const command: Extract<AgentCommand, { type: 'spawn-child' }> = {
    type: 'spawn-child',
    identity,
    cwd,
    config,
    ...(resumeFile ? { resumeFile } : {}),
    ...(swarm ? { swarm } : {}),
  };
  if (workspaceCommandBlocked(command, (id) => workspaceBusy(id, command.type)))
    return { ok: false, error: 'Workspace operation in progress.' };
  return scheduleChildSpawn(identity.sessionId, identity.parent, resumeFile, command);
}

export function sendSwarmControlResult(
  identity: SessionIdentity | ChildSessionIdentity,
  requestId: string,
  response: SwarmToolResponse
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'swarm-control-result', identity, requestId, response });
}

export function syncSwarmGates(
  identity: SessionIdentity | ChildSessionIdentity,
  patch: {
    readonly coordinatorReadOnly?: boolean;
    readonly writeClaims?: readonly string[];
    readonly allowedCopyPaths?: readonly string[];
  }
): { ok: boolean; error?: string } {
  return sendAgentCommand({
    type: 'swarm-sync-gates',
    identity,
    ...(patch.coordinatorReadOnly !== undefined
      ? { coordinatorReadOnly: patch.coordinatorReadOnly }
      : {}),
    ...(patch.writeClaims !== undefined ? { writeClaims: [...patch.writeClaims] } : {}),
    ...(patch.allowedCopyPaths !== undefined
      ? { allowedCopyPaths: [...patch.allowedCopyPaths] }
      : {}),
  });
}

export function appendSwarmEvents(
  identity: SessionIdentity,
  events: readonly SwarmEvent[]
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'append-swarm-events', identity, events });
}

export function promptChildSession(
  identity: ChildSessionIdentity,
  requestId: string,
  task: AgentDispatchTask,
  requestBudget = false
): { ok: boolean; error?: string } {
  return sendAgentCommand({
    type: 'prompt-child',
    identity,
    requestId,
    task,
    ...(requestBudget ? { requestBudget: true } : {}),
  });
}

export function dismissChildSession(
  parent: SessionIdentity,
  child: ChildSessionIdentity,
  notify = false
): { ok: boolean; error?: string } {
  return sendAgentCommand({
    type: 'dismiss-child',
    parent,
    child,
    ...(notify ? { notify: true } : {}),
  });
}

/** 重启后恢复 worker 直雇 coworker：name/agentType/resumeFile 由 Main 从自读持久化取 */
export function resumeCoworkerSession(
  parent: SessionIdentity,
  coworkerId: string,
  name: string,
  agentType: string | undefined,
  resumeFile: string
): { ok: boolean; error?: string } {
  if (!existsSync(resumeFile)) {
    return { ok: false, error: 'coworker 会话文件已丢失，无法恢复' };
  }
  const command: Extract<AgentCommand, { type: 'resume-coworker' }> = {
    type: 'resume-coworker',
    parent,
    coworkerId,
    name,
    ...(agentType ? { agentType } : {}),
    resumeFile,
  };
  if (workspaceCommandBlocked(command, (id) => workspaceBusy(id, command.type)))
    return { ok: false, error: 'Workspace operation in progress.' };
  return scheduleChildSpawn(coworkerId, parent, resumeFile, command);
}

/** 解雇 worker 直雇 coworker（双形状过渡：无 ChildSessionIdentity，按裸 id + exact 父代下发） */
export function dismissCoworkerSession(
  parent: SessionIdentity,
  coworkerId: string,
  notify = false
): { ok: boolean; error?: string } {
  return sendAgentCommand({
    type: 'dismiss-coworker',
    parent,
    coworkerId,
    ...(notify ? { notify: true } : {}),
  });
}

export function appendSessionCustomEntry(
  identity: SessionIdentity,
  entry: AgentSessionCustomEntry
): { ok: boolean; error?: string } {
  return sendAgentCommand({
    type: 'append-session-custom-entry',
    identity: { sessionId: identity.sessionId, generation: identity.generation },
    entry,
  });
}

export function sendBrowserResultToSession(
  identity: SessionIdentity | ChildSessionIdentity,
  requestId: string,
  outcome: { ok: true; result: unknown } | { ok: false; error: string }
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'browser-result', identity, requestId, ...outcome });
}

export function sendDesignResultToSession(
  identity: SessionIdentity | ChildSessionIdentity,
  requestId: string,
  outcome: { ok: true; result: DesignToolResult } | { ok: false; error: string }
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'design-result', identity, requestId, ...outcome });
}

export function sendComputerResultToSession(
  identity: SessionIdentity | ChildSessionIdentity,
  requestId: string,
  outcome: { ok: true; result: unknown } | { ok: false; error: string }
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'computer-result', identity, requestId, ...outcome });
}

export function sendCapabilityResultToSession(
  child: ChildSessionIdentity,
  turnId: string,
  requestId: string,
  envelope: CapabilityExecutionEnvelope
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'capability-result', child, turnId, requestId, envelope });
}

export function sendPluginToolResultToSession(
  identity: SessionIdentity,
  requestId: string,
  outcome: { ok: true; result: unknown } | { ok: false; error: string }
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'plugin-tool-result', identity, requestId, ...outcome });
}

export function sendPluginToolProgressToSession(
  identity: SessionIdentity,
  requestId: string,
  text: string
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'plugin-tool-progress', identity, requestId, text });
}

export function sendPluginInterceptResultToSession(
  identity: SessionIdentity,
  requestId: string,
  outcome: { ok: true; result?: unknown } | { ok: false; error: string }
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'plugin-intercept-result', identity, requestId, ...outcome });
}

export function registerPluginSessionBridge(
  lookup: (sessionId: string) => SessionIdentity | undefined
): void {
  pluginInjections?.failAll('会话桥已重新注册');
  const injections = new PluginInjectionRequests((command) => {
    // Injection is never persisted in the generic pre-ready/restart command backlog.
    if (!worker || !workerReady) return { ok: false, error: 'Agent worker is not ready.' };
    if (command.type === 'plugin-inject' && workspaceBusy(command.identity.sessionId))
      return { ok: false, error: 'Workspace operation in progress.' };
    return sendAgentCommand(command);
  }, lookup);
  pluginInjections = injections;
  setNativePluginSessionBridge({
    inject(sessionId, message, signal) {
      if (message.text.length > PLUGIN_INJECT_MAX_CHARS)
        return { ok: false, error: '注入文本过长' };
      const identity = lookup(sessionId);
      if (!identity) return { ok: false, error: '会话不在运行', notRunning: true };
      return injections.inject(identity, message, signal);
    },
    abort(sessionId) {
      const identity = lookup(sessionId);
      if (!identity) return { ok: false, error: '会话不在运行' };
      const sent = abortSession(identity);
      return sent.ok ? { ok: true } : { ok: false, error: sent.error ?? '无法中止会话' };
    },
    generation(sessionId) {
      return lookup(sessionId)?.generation;
    },
    agentRun(sessionId, input, onEvent) {
      const identity = lookup(sessionId);
      if (!identity) return { ok: false, error: '会话不在运行', notRunning: true };
      // 精确代次：异步解析模型/唤醒后可能已换新会话，旧代调用不能投到新代
      if (input.generation !== identity.generation)
        return { ok: false, error: '会话代次已变化，请重新发起代理' };
      const { generation: _generation, ...run } = input;
      return pluginAgents.start(identity, run, onEvent);
    },
    async resolveModel(choice) {
      const keys = await readStoredOauthCredentialKeys();
      if (choice === 'title') {
        // 标题模型 → 全局默认；都不可用就跟随会话
        for (const ref of titleModelCandidates(readSettingsState())) {
          const resolved = resolveModelSelection(ref.providerId, ref.modelId, keys);
          if (resolved.ok) return { ok: true, model: resolved.selection.config };
        }
        return { ok: true };
      }
      const resolved = resolveModelSelection(choice.providerId, choice.modelId, keys);
      return resolved.ok
        ? { ok: true, model: resolved.selection.config }
        : { ok: false, error: `插件设置的模型不可用：${resolved.error}` };
    },
  });
}

export function setSessionFastMode(identity: SessionIdentity, model: ModelRef | null) {
  if (model) {
    const provider = providersFromSettings().find((entry) => entry.id === model.providerId);
    if (!supportsFastMode(provider, model.modelId)) {
      return { ok: false, error: 'Fast mode is unavailable for this model.' };
    }
  }
  return sendAgentCommand({ type: 'set-fast-mode', identity, model });
}

export function setSessionThinking(
  identity: SessionIdentity,
  level: ThinkingLevel
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'set-thinking', identity, level });
}

export function setSessionReasoning(
  identity: SessionIdentity,
  enabled: boolean,
  level?: ThinkingLevel
): { ok: boolean; error?: string } {
  return sendAgentCommand({
    type: 'set-reasoning',
    identity,
    enabled,
    ...(level ? { level } : {}),
  });
}

export function promptSession(
  identity: SessionIdentity,
  text: string,
  images?: AttachedImage[],
  deliveryId?: string
): { ok: boolean; error?: string } {
  return sendAgentCommand({
    type: 'prompt',
    identity,
    text,
    ...(images?.length ? { images } : {}),
    ...(deliveryId ? { deliveryId } : {}),
  });
}

export function steerSession(
  identity: SessionIdentity,
  text: string,
  images?: AttachedImage[],
  deliveryId?: string
): { ok: boolean; error?: string } {
  return sendAgentCommand({
    type: 'steer',
    identity,
    text,
    ...(images?.length ? { images } : {}),
    ...(deliveryId ? { deliveryId } : {}),
  });
}

/** Never replay a withdrawal against a replacement worker. */
export function withdrawSteer(
  identity: SessionIdentity,
  deliveryId: string
): { ok: boolean; error?: string } {
  if (!worker || !workerReady) return { ok: false, error: 'Agent worker is not running.' };
  worker.postMessage({ type: 'withdraw-steer', identity, deliveryId } satisfies AgentCommand);
  return { ok: true };
}

const pendingCompletions = new Map<
  string,
  { resolve: (text: string) => void; reject: (error: Error) => void }
>();

function settleCompletion(event: AgentWorkerEvent): boolean {
  if (event.type !== 'text-completed' && event.type !== 'text-failed') return false;
  const p = pendingCompletions.get(event.requestId);
  if (!p) return true;
  pendingCompletions.delete(event.requestId);
  if (event.type === 'text-completed') p.resolve(event.text);
  else p.reject(new Error(event.error));
  return true;
}

/** 后台任务（记忆蒸馏）用：worker 不在线时保留任务而不是白跑一次失败 */
export function isAgentWorkerReady(): boolean {
  return Boolean(worker && workerReady);
}

/**
 * 通用一次性文本补全（记忆蒸馏用）：只在 worker 在线时下发，结果按 requestId 回流；
 * worker 不在 / 退出 / 超时都以 reject 收尾，调用方自己决定重试。
 */
export function completeText(input: {
  requestId?: string;
  systemPrompt: string;
  userText: string;
  candidates: SpawnModelConfig[];
  timeoutMs: number;
  maxTokens?: number;
  stream?: boolean;
  reasoning?: ThinkingLevel | 'off';
  /** 连通性探测：模型已响应但正文为空（被预算截断 / 只输出思考）也算完成 */
  probe?: boolean;
  signal?: AbortSignal;
}): Promise<string> {
  const abortError = () => Object.assign(new Error('completion aborted'), { name: 'AbortError' });
  if (input.signal?.aborted) return Promise.reject(abortError());
  if (!worker || !workerReady) return Promise.reject(new Error('Agent worker is not running.'));
  const requestId = input.requestId?.trim() || randomUUID();
  const { requestId: _requestId, stream, reasoning, probe, signal, ...rest } = input;
  return new Promise<string>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (!pendingCompletions.delete(requestId)) return;
      cleanup();
      reject(abortError());
      sendAgentCommand({ type: 'abort-complete-text', requestId });
    };
    // 每个候选各自 timeoutMs，整体再留一点余量做兑底
    const timer = setTimeout(
      () => {
        const pending = pendingCompletions.get(requestId);
        if (!pending) return;
        pendingCompletions.delete(requestId);
        pending.reject(new Error('completion timed out'));
        sendAgentCommand({ type: 'abort-complete-text', requestId });
      },
      rest.timeoutMs * rest.candidates.length + 5_000
    );
    pendingCompletions.set(requestId, {
      resolve: (text) => {
        cleanup();
        resolve(text);
      },
      reject: (error) => {
        cleanup();
        reject(error);
      },
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    const posted = sendAgentCommand({
      type: 'complete-text',
      requestId,
      ...rest,
      ...(stream ? { stream: true as const } : {}),
      ...(reasoning ? { reasoning } : {}),
      ...(probe ? { probe: true as const } : {}),
    });
    if (!posted.ok) {
      pendingCompletions.get(requestId)?.reject(new Error(posted.error ?? 'post failed'));
      pendingCompletions.delete(requestId);
    }
  });
}

const pendingChoices = new Map<
  string,
  { resolve: (probabilities: Record<string, number>) => void; reject: (error: Error) => void }
>();

function settleChoice(event: AgentWorkerEvent): boolean {
  if (event.type !== 'choice-classified' && event.type !== 'choice-failed') return false;
  const p = pendingChoices.get(event.requestId);
  if (!p) return true;
  pendingChoices.delete(event.requestId);
  if (event.type === 'choice-classified') p.resolve(event.probabilities);
  else p.reject(new Error(event.error));
  return true;
}

/**
 * 一次性 pi 分类器 choice 问题（群聊智能选人）：worker 跑 runtime.classify，按 requestId 回流概率。
 * signal 中止时先拒绝等待者再通知 worker 停止；worker 不在 / 退出 / 超时都 reject。
 */
export function classifyChoice(
  input: {
    classifier: VirtualClassifierCredentials;
    state: Record<string, unknown>;
    instructions: string;
    criteria: Record<string, string>;
    timeoutMs: number;
  },
  signal?: AbortSignal
): Promise<Record<string, number>> {
  if (!worker || !workerReady) return Promise.reject(new Error('Agent worker is not running.'));
  if (signal?.aborted) return Promise.reject(new Error('aborted'));
  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const timer = setTimeout(() => {
      pendingChoices.delete(requestId);
      cleanup();
      reject(new Error('classify timed out'));
    }, input.timeoutMs + 2_000);
    const onAbort = () => {
      if (!pendingChoices.delete(requestId)) return;
      cleanup();
      reject(new Error('aborted'));
      sendAgentCommand({ type: 'abort-classify-choice', requestId });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    pendingChoices.set(requestId, {
      resolve: (probabilities) => {
        cleanup();
        resolve(probabilities);
      },
      reject: (error) => {
        cleanup();
        reject(error);
      },
    });
    const posted = sendAgentCommand({ type: 'classify-choice', requestId, ...input });
    if (!posted.ok) {
      pendingChoices.get(requestId)?.reject(new Error(posted.error ?? 'post failed'));
      pendingChoices.delete(requestId);
    }
  });
}

/** 中止一次性补全：先拒绝 Main 侧等待者，再通知 worker 停推理 */
export function abortCompleteText(requestId: string): { ok: boolean; error?: string } {
  const id = requestId.trim();
  if (!id) return { ok: false, error: 'invalid request' };
  const pending = pendingCompletions.get(id);
  if (pending) {
    pendingCompletions.delete(id);
    pending.reject(new Error('aborted'));
  }
  return sendAgentCommand({ type: 'abort-complete-text', requestId: id });
}

/** 标题总结：一次性补全命令，不绑会话身份；worker 按序尝试 candidates，结果经 title-generated / title-failed 回流 */
export function summarizeConversationTitle(
  conversationId: string,
  input: TitleSummaryInput,
  candidates: SpawnModelConfig[]
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'summarize-title', conversationId, input, candidates });
}

export function abortSession(identity: SessionIdentity): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'abort', identity });
}

const RELOAD_TIMEOUT_MS = 10_000;
const pendingReloads = new PendingReloadRegistry({ timeoutMs: RELOAD_TIMEOUT_MS });

/**
 * 手动重读活会话：只在 worker 真正在线时下发，结果按 requestId 回流。
 * worker 未就绪 / 已退出时不入队等待——「已入队」不是「已读到」，直接返回失败让调用方
 * 走离线 safe journal 路径或提示用户。
 */
export function reloadSession(sessionId: string): Promise<SessionReloadResult> {
  if (!worker || !workerReady) {
    return Promise.resolve({ ok: false, error: 'Agent worker is not running.' });
  }
  const requestId = randomUUID();
  const pending = pendingReloads.wait(requestId);
  worker.postMessage({ type: 'reload-session', requestId, sessionId } satisfies AgentCommand);
  return pending;
}

/** Only exact parent-ended or worker exit proves a release (spawn rejection is not a release ACK). */
const releaseWaiters = new Map<string, (() => void)[]>();
const releaseKey = (identity: SessionIdentity) => `${identity.sessionId}\0${identity.generation}`;

/** A discarded remote start must never be replayed from the pre-ready queue on worker restart. */
export function forgetUnsentParentSpawn(identity: SessionIdentity): void {
  const key = releaseKey(identity);
  commandsPending = commandsPending.filter(
    (command) => command.type !== 'spawn-parent' || releaseKey(command.identity) !== key
  );
}

function resolveReleaseWaiters(event: AgentWorkerEvent): void {
  if (event.type !== 'parent-ended') return;
  const key = releaseKey(event.identity);
  const waiters = releaseWaiters.get(key);
  if (!waiters) return;
  releaseWaiters.delete(key);
  for (const resolve of waiters) resolve();
}

/**
 * 释放父会话（销毁 worker 侧会话树，jsonl 留盘），之后可携新 cwd resume。
 * 必须等到 parent-ended 回流才返回：否则后续 spawn 会和 release 竞态，
 * 老会话还在 map 里被同 generation 短路复用，新 cwd 永远不生效（CDP 实测踩到）。
 */
export function releaseParentSession(
  identity: SessionIdentity
): Promise<{ ok: boolean; error?: string }> {
  const posted = sendAgentCommand({ type: 'release-parent', identity });
  if (!posted.ok) return Promise.resolve(posted);
  const key = releaseKey(identity);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      // 超时兕底：不永久挂起调用方；调用方拿到失败后不会继续建 worktree
      const rest = releaseWaiters.get(key)?.filter((w) => w !== done);
      if (rest?.length) releaseWaiters.set(key, rest);
      else releaseWaiters.delete(key);
      resolve({ ok: false, error: 'release timed out' });
    }, 8000);
    const done = () => {
      clearTimeout(timer);
      resolve({ ok: true });
    };
    releaseWaiters.set(key, [...(releaseWaiters.get(key) ?? []), done]);
  });
}

/** 取消自动重试倒计时（立即落终态失败，不中断正在流式输出的轮） */
export function abortRetrySession(identity: SessionIdentity): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'abort-retry', identity });
}

/** 终态失败后手动续跑：不新增 user 消息，从当前上下文 continue */
export function retrySession(identity: SessionIdentity): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'retry', identity });
}

export function respondApproval(
  identity: SessionIdentity,
  requestId: string,
  decision: ApprovalDecision
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'approval-respond', identity, requestId, decision });
}

export function respondAsk(
  identity: SessionIdentity,
  requestId: string,
  answer: string
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'ask-respond', identity, requestId, answer });
}

export function compactSession(
  identity: SessionIdentity,
  instructions?: string
): { ok: boolean; error?: string } {
  return sendAgentCommand({
    type: 'compact',
    identity,
    ...(instructions ? { instructions } : {}),
  });
}

export function rewindSession(
  identity: SessionIdentity,
  anchor: string | number,
  restoreFiles?: boolean
): { ok: boolean; error?: string } {
  return sendAgentCommand({
    type: 'rewind',
    identity,
    ...(typeof anchor === 'string' ? { entryId: anchor } : { userIndexFromEnd: anchor }),
    ...(restoreFiles ? { restoreFiles } : {}),
  });
}

export function forkSession(
  identity: SessionIdentity,
  targetConversationId: string,
  anchor: { entryId: string } | { userIndexFromEnd: number }
): { ok: boolean; error?: string } {
  return sendAgentCommand({
    type: 'fork',
    identity,
    targetConversationId,
    ...('entryId' in anchor
      ? { entryId: anchor.entryId }
      : { userIndexFromEnd: anchor.userIndexFromEnd }),
  });
}

export function stopBackgroundTask(
  identity: SessionIdentity,
  taskId: string
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'task-stop', identity, taskId });
}

export function backgroundForegroundTool(
  identity: SessionIdentity,
  toolCallId: string
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'tool-background', identity, toolCallId });
}

export function stopSubagent(
  identity: SessionIdentity,
  agentId: string
): { ok: boolean; error?: string } {
  return sendAgentCommand({ type: 'subagent-stop', identity, agentId });
}

export function setSessionApprovalMode(
  identity: SessionIdentity,
  mode: ApprovalMode,
  authenticatedAccountKeys: ReadonlySet<string> = new Set()
): { ok: boolean; error?: string } {
  if (mode === 'assistant') {
    const reviewer = resolveApprovalReviewer(authenticatedAccountKeys);
    if (!reviewer.ok) return reviewer;
    if (!reviewer.source) {
      return { ok: false, error: 'Select an assistant approval model in Settings first.' };
    }
    pushApprovalReviewer(authenticatedAccountKeys);
  }
  return sendAgentCommand({ type: 'set-approval-mode', identity, mode });
}

export function requestSnapshot(
  sessionId?: string,
  ifSynced?: SnapshotSyncGuard
): { ok: boolean; error?: string } {
  const command: SnapshotCommand = sessionId
    ? { type: 'snapshot', sessionId, ...(ifSynced ? { ifSynced } : {}) }
    : { type: 'snapshot' };
  // renderer rehydrate 时就会要快照，而打包版 worker 要等 hydrateShellPath 才 fork；
  // 已 fork 未 spawn 的窗口里 postMessage 也不保证送达。直接拒绝或直发都会让
  // 请求丢失（调用方 void 掉返回值，无重试），会话消息接不回来。
  // 挂起等 spawn 后补发。注意：此处 ok:true 语义是「已入队」而非「已送达」。
  if (!worker || !workerReady) {
    // 不同目标合并为全量；同一目标仅在所有请求水位一致时才可免发。
    if (!snapshotPending) snapshotPending = command;
    else if (!sessionId || snapshotPending.sessionId !== sessionId)
      snapshotPending = { type: 'snapshot' };
    else if (
      snapshotPending.ifSynced?.generation !== ifSynced?.generation ||
      snapshotPending.ifSynced?.lastSeq !== ifSynced?.lastSeq
    )
      snapshotPending = { type: 'snapshot', sessionId };
    return { ok: true };
  }
  return sendAgentCommand(command);
}

export function configuredAgentTypes(
  authenticatedAccountKeys: ReadonlySet<string>,
  hasSubagentModels = false,
  plugins?: ResolvedPlugins,
  nativePluginAgents?: readonly NativePluginAgentDef[]
): AgentTypeSpawnConfig[] {
  const state = readSettingsState();
  const disabled = new Set(effectiveDisabledBuiltinAgentTypes(state));
  const custom = withPluginAgentTypes(
    Array.isArray(state?.agentTypes) ? state.agentTypes.filter(isAgentTypeEntry) : [],
    state,
    plugins,
    nativePluginAgents
  );
  // 与 registry 同口径（trim + 小写）：同名 custom 覆盖 builtin
  const customNames = new Set(custom.map((entry) => entry.name.trim().toLowerCase()));
  const builtins = BUILTIN_AGENT_TYPES.filter(
    (type) => !disabled.has(type.name) && !customNames.has(type.name)
  ).map((type) => {
    // 只有配置了允许主 agent 选择的模型时，'agent_pick' 才生效；否则优雅回退到跟随会话（allowModelOverride = false）
    const effectiveMode =
      (type.modelMode ?? 'agent_pick') === 'agent_pick' && hasSubagentModels
        ? 'agent_pick'
        : 'follow';
    return {
      name: type.name,
      description: type.description,
      systemPrompt: type.systemPrompt,
      tools: type.tools,
      ...(type.writeScope ? { writeScope: [...type.writeScope] } : {}),
      ...(type.name === DESIGNER_AGENT_NAME ? { skillPaths: [getDesignPaths().skillsDir] } : {}),
      allowModelOverride: effectiveMode === 'agent_pick',
    };
  });
  const customs = custom.map((entry): AgentTypeSpawnConfig => {
    const resources = resolveAgentTypeResources(entry);
    const mode = entry.modelMode ?? (entry.providerId && entry.modelId ? 'fixed' : 'follow');
    const effectiveMode = mode === 'agent_pick' && !hasSubagentModels ? 'follow' : mode;
    const bound =
      effectiveMode === 'fixed' && entry.providerId && entry.modelId
        ? resolveModelSelection(entry.providerId, entry.modelId, authenticatedAccountKeys)
        : null;
    return {
      name: entry.name,
      description: entry.description,
      systemPrompt: entry.systemPrompt,
      tools: entry.tools,
      ...(entry.writeScope ? { writeScope: [...entry.writeScope] } : {}),
      allowModelOverride: effectiveMode === 'agent_pick',
      ...(resources.ok && resources.skillPaths.length > 0
        ? { skillPaths: [...resources.skillPaths] }
        : {}),
      ...(resources.ok && resources.mcpServers.length > 0
        ? { mcpServers: [...resources.mcpServers] }
        : {}),
      ...(bound?.ok ? { model: bound.selection.config } : {}),
      // 非法值不透传（与 pickSubagentModelRefs 同口径）
      ...(MODEL_REASONING_OVERRIDES.includes(entry.reasoning as ModelReasoningOverride)
        ? { reasoning: entry.reasoning }
        : {}),
      ...(MODEL_THINKING_LEVEL_OVERRIDES.includes(entry.thinkingLevel as ModelThinkingLevelOverride)
        ? { thinkingLevel: entry.thinkingLevel }
        : {}),
    };
  });
  return [...builtins, ...customs];
}

function configuredSubagentModelEntries() {
  const state = readSettingsState();
  if (state?.subagentModelsEnabled !== true) return [];
  return Array.isArray(state.subagentModels)
    ? state.subagentModels.filter(isSubagentModelEntry)
    : [];
}

/** 设置页「允许子代理指定模型」列表 → 解析凭证后随 spawn-parent 下发（开关关闭/不可用静默跳过） */
function configuredSubagentModels(
  authenticatedAccountKeys: ReadonlySet<string>
): SubagentModelOption[] {
  const entries = configuredSubagentModelEntries();
  if (!entries.length) return [];
  const options: SubagentModelOption[] = [];
  for (const ref of pickSubagentModelRefs(entries, providersFromSettings())) {
    const resolved = resolveModelSelection(ref.providerId, ref.modelId, authenticatedAccountKeys);
    if (resolved.ok) {
      const preset = {
        ...(ref.reasoning ? { reasoning: ref.reasoning } : {}),
        ...(ref.thinkingLevel ? { thinkingLevel: ref.thinkingLevel } : {}),
      };
      options.push({
        name: ref.name,
        config: resolved.selection.config,
        ...(ref.reasoning || ref.thinkingLevel ? { preset } : {}),
        ...(ref.description ? { description: ref.description } : {}),
        ...(ref.strengths ? { strengths: ref.strengths } : {}),
      });
    }
  }
  return options;
}

/** 配对调度只读模型引用。即使解析出了可用凭证也绝不返回 worker 配置。 */
export function configuredSubagentDispatchModels(authenticatedAccountKeys: ReadonlySet<string>) {
  const entries = configuredSubagentModelEntries();
  if (!entries.length) return [];
  return pickSubagentModelPresets(entries, providersFromSettings()).filter(
    (preset) =>
      resolveModelSelection(preset.providerId, preset.modelId, authenticatedAccountKeys).ok
  );
}

export function resolveSubagentModelSelection(
  name: string,
  authenticatedAccountKeys: ReadonlySet<string>
): { ok: true; selection: ResolvedModelSelection } | { ok: false; error: string } {
  const selected = configuredSubagentModels(authenticatedAccountKeys).find(
    (entry) => entry.name === name
  );
  if (!selected) return { ok: false, error: `Subagent model is unavailable: ${name}` };
  return {
    ok: true,
    selection: {
      ref: {
        providerId: selected.config.settingsProviderId,
        modelId: selected.config.modelId,
      },
      runtimeRef: {
        providerId: selected.config.oauthAccountKey ?? selected.config.settingsProviderId,
        modelId: selected.config.modelId,
      },
      config: selected.config,
      ...(selected.preset ? { preset: selected.preset } : {}),
    },
  };
}

function isSubagentModelEntry(value: unknown): value is SubagentModelEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Partial<SubagentModelEntry>;
  return (
    typeof entry.id === 'string' &&
    typeof entry.providerId === 'string' &&
    typeof entry.modelId === 'string' &&
    typeof entry.description === 'string'
  );
}

function resolveAgentTypeResources(
  definition: Pick<RuntimeAgentType, 'skillIds' | 'mcpServerIds' | 'pluginSkillPaths'>
):
  | { ok: true; skillPaths: readonly string[]; mcpServers: readonly McpServerSpawnConfig[] }
  | { ok: false; error: string } {
  const state = readSettingsState();
  const skills = Array.isArray(state?.skills) ? state.skills.filter(isSkillEntry) : [];
  const servers = Array.isArray(state?.mcpServers) ? state.mcpServers.filter(isMcpServerEntry) : [];
  const skillPaths = (definition.skillIds ?? []).map(
    (id) => skills.find((skill) => skill.id === id)?.path
  );
  if (skillPaths.some((entry) => !entry)) {
    return { ok: false, error: 'Agent type references an unavailable skill.' };
  }
  const mcpEntries = (definition.mcpServerIds ?? []).map((id) =>
    servers.find((server) => server.id === id)
  );
  if (mcpEntries.some((entry) => !entry)) {
    return { ok: false, error: 'Agent type references an unavailable MCP server.' };
  }
  return {
    ok: true,
    skillPaths: [...(skillPaths as string[]), ...(definition.pluginSkillPaths ?? [])],
    mcpServers: mcpEntries.map((entry) => toMcpSpawnConfig(entry!)),
  };
}

function resolvePreset(presetId?: string): Preset | undefined {
  if (!presetId || presetId === DEFAULT_PRESET_ID) return undefined;
  const state = readSettingsState();
  const presets = Array.isArray(state?.presets) ? (state.presets as Preset[]) : [];
  return presets.find((preset) => preset?.id === presetId);
}

function enabledSkillPaths(preset?: Preset): string[] {
  const state = readSettingsState();
  const skills = Array.isArray(state?.skills) ? state.skills.filter(isSkillEntry) : [];
  const picked = preset
    ? skills.filter((skill) => preset.skillIds.includes(skill.id))
    : skills.filter((skill) => skill.enabled !== false);
  return picked.map((skill) => skill.path);
}

/** 插件调宿主 MCP：用户已启用的全部 server，凭据由 Main 组装，不经插件。 */
export function pluginHostMcpServers(): McpServerSpawnConfig[] {
  return enabledMcpServers();
}

function enabledMcpServers(preset?: Preset): McpServerSpawnConfig[] {
  const state = readSettingsState();
  const servers = Array.isArray(state?.mcpServers) ? state.mcpServers.filter(isMcpServerEntry) : [];
  const picked = preset
    ? servers.filter((server) => preset.mcpServerIds.includes(server.id))
    : servers.filter((server) => server.enabled !== false);
  return picked.map((server) => toSessionMcpConfig(server));
}

function mcpServerById(serverId: string): McpServerSpawnConfig[] {
  const state = readSettingsState();
  const servers = Array.isArray(state?.mcpServers) ? state.mcpServers.filter(isMcpServerEntry) : [];
  const entry = servers.find((server) => server.id === serverId);
  return entry ? [toMcpSpawnConfig(entry)] : [];
}

function toMcpSpawnConfig(server: McpServerEntry): McpServerSpawnConfig {
  const oauth = server.transport === 'stdio' ? undefined : getMcpOAuthStore().access(server.id);
  return {
    ...(server.id ? { id: server.id } : {}),
    name: server.name,
    ...(server.description?.trim() ? { description: server.description.trim() } : {}),
    transport: server.transport,
    ...(server.command ? { command: server.command } : {}),
    ...(server.args?.length ? { args: server.args } : {}),
    ...(server.env && Object.keys(server.env).length > 0 ? { env: server.env } : {}),
    ...(server.url ? { url: server.url } : {}),
    ...(server.transport !== 'stdio' && server.headers && Object.keys(server.headers).length > 0
      ? { headers: server.headers }
      : {}),
    ...(oauth ? { oauth } : {}),
    ...mcpTimeoutsForSpawn(server),
  };
}

/** 会话级配置才带 loadMode：typed profile 与定向预热始终直接连接 */
export function toSessionMcpConfig(
  server: McpServerEntry,
  catalog = getMcpToolCatalog()
): McpServerSpawnConfig {
  const config = toMcpSpawnConfig(server);
  if (server.loadMode !== 'deferred') return config;
  const toolNames = catalog.names(server);
  return { ...config, loadMode: 'deferred', ...(toolNames ? { toolNames } : {}) };
}

function asModelRef(value: unknown): DefaultModelRef | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as { providerId?: unknown; modelId?: unknown };
  return typeof candidate.providerId === 'string' &&
    candidate.providerId.trim() &&
    typeof candidate.modelId === 'string' &&
    candidate.modelId.trim()
    ? { providerId: candidate.providerId, modelId: candidate.modelId }
    : null;
}

export type ApprovalReviewerSource =
  | { model: SpawnModelConfig }
  | {
      classifier: VirtualClassifierCredentials;
      managed?: true;
      allowThreshold?: ApprovalAllowThreshold;
    };

export function resolveApprovalReviewer(
  authenticatedAccountKeys: ReadonlySet<string>
): { ok: false; error: string } | { ok: true; source: ApprovalReviewerSource | null } {
  const state = readSettingsState();
  const ref = asModelRef(state?.approvalReviewer);
  if (!ref) return { ok: true, source: null };
  const providers = providersFromSettings();
  const provider = providers.find((item) => item.id === ref.providerId);
  if (provider && isClassifierOnlyProvider(provider)) {
    const classifierProvider = classifierProviderFor(provider);
    if (!classifierProvider || !isUsableApprovalClassifier(ref, providers))
      return { ok: false, error: 'The assistant approval classifier is unavailable.' };
    const allowThreshold = parseApprovalAllowThreshold(state?.approvalAllowThreshold);
    return {
      ok: true,
      source: {
        classifier: { provider: classifierProvider, modelId: ref.modelId, apiKey: provider.apiKey },
        ...(state?.approvalAutoManage === true ? { managed: true } : {}),
        ...(allowThreshold === DEFAULT_APPROVAL_ALLOW_THRESHOLD ? {} : { allowThreshold }),
      },
    };
  }
  const resolved = resolveModelSelection(ref.providerId, ref.modelId, authenticatedAccountKeys);
  return resolved.ok ? { ok: true, source: { model: resolved.selection.config } } : resolved;
}

function approvalReviewerSpawnFields(source: ApprovalReviewerSource | null | undefined) {
  if (!source) return {};
  return 'model' in source
    ? { approvalReviewer: source.model }
    : {
        approvalReviewerClassifier: source.classifier,
        ...(source.managed ? { approvalReviewerManaged: true as const } : {}),
        ...(source.allowThreshold === undefined
          ? {}
          : { approvalReviewerAllowThreshold: source.allowThreshold }),
      };
}

export function pushApprovalReviewer(authenticatedAccountKeys?: ReadonlySet<string>): void {
  if (!worker || !workerReady) return;
  const keys = authenticatedAccountKeys ?? new Set<string>();
  const resolved = resolveApprovalReviewer(keys);
  const source = resolved.ok ? resolved.source : null;
  worker.postMessage({
    type: 'set-approval-reviewer',
    ...(source
      ? 'model' in source
        ? { model: source.model }
        : {
            classifier: source.classifier,
            ...(source.managed ? { managed: true as const } : {}),
            ...(source.allowThreshold === undefined
              ? {}
              : { allowThreshold: source.allowThreshold }),
          }
      : {}),
  } satisfies AgentCommand);
}

/** 已打开会话的下一次压缩用当前摘要模型，不沿用 spawn 时的那份 */
export function pushCompactRoute(authenticatedAccountKeys?: ReadonlySet<string>): void {
  if (!worker || !workerReady) return;
  const state = readSettingsState();
  const strategy = resolveCompactStrategy(state?.compactStrategy, state?.smartCompactEnabled);
  const ref = asModelRef(state?.smartCompactModel);
  const resolved =
    strategy !== 'standard' && ref
      ? resolveModelSelection(ref.providerId, ref.modelId, authenticatedAccountKeys ?? new Set())
      : undefined;
  const model = resolved?.ok ? resolved.selection.config : undefined;
  const mode = parseSmartCompactMode(state?.smartCompactMode) ?? undefined;
  worker.postMessage({
    type: 'set-compact-route',
    microcompactEnabled: state?.microcompactEnabled !== false,
    ...(model ? { model } : {}),
    ...(mode ? { mode } : {}),
  } satisfies AgentCommand);
}

export function pushMaxActiveCoworkers(): void {
  if (!worker || !workerReady) return;
  worker.postMessage({
    type: 'set-max-active-coworkers',
    limit: normalizeMaxActiveCoworkers(readSettingsState()?.maxActiveCoworkers),
  } satisfies AgentCommand);
}

export function pushAutoRetryLimit(): void {
  if (!worker || !workerReady) return;
  worker.postMessage({
    type: 'set-auto-retry-limit',
    limit: normalizeAutoRetryLimit(readSettingsState()?.autoRetryLimit),
  } satisfies AgentCommand);
}

/** Reuse the authoritative parent scopes; do not mutate existing child generations. */
export function pushBuiltinTools(): void {
  designSettingsListener?.();
  if (!worker || !workerReady) return;
  const state = designToolSettings(readSettingsState());
  const computerSupported = isComputerPlatformSupported();
  for (const change of builtinToolScopes.changes(state, computerSupported)) {
    sendAgentCommand({ type: 'set-builtin-tools', ...change });
  }
}

export function resolveWebSearchConfig(): { chain: WebSearchChainEntry[]; configured: boolean } {
  const rawChain = parseWebSearchChain(readSettingsState()?.webSearchChain);
  const providers = providersFromSettings();
  const chain: WebSearchChainEntry[] = [];
  for (const entry of rawChain) {
    const provider = providers.find((p) => p.id === entry.providerId);
    if (!provider || provider.enabled === false || provider.oauthAccountPool !== undefined)
      continue;
    if (
      !Array.isArray(provider.models) ||
      !provider.models.some((model) => model?.id === entry.modelId && model.enabled !== false)
    )
      continue;
    if (
      !provider.oauthAccountKey &&
      (typeof provider.api !== 'string' ||
        typeof provider.baseUrl !== 'string' ||
        typeof provider.apiKey !== 'string')
    )
      continue;
    const runtimeProviderId = provider.oauthAccountKey ?? providerKeyFor(provider);
    chain.push({ providerId: runtimeProviderId, modelId: entry.modelId });
  }
  return { chain, configured: rawChain.length > 0 };
}

/** web_search 候选链推送：只发引用，凭证由 worker 调用时经 modelRegistry 现取。 */
export function pushWebSearchConfig(): void {
  if (!worker || !workerReady) return;
  worker.postMessage({
    type: 'set-web-search-config',
    ...resolveWebSearchConfig(),
  } satisfies AgentCommand);
}

/** Availability only; image endpoint/key/model selection remain Main-owned and resolve per call. */
export function pushImageGenerationConfig(): void {
  if (!worker || !workerReady) return;
  const state = readSettingsState();
  worker.postMessage({
    type: 'set-image-generation-config',
    generate: resolveImageProvider(state, 'generate_image', independentImageProvider()) !== null,
    edit: resolveImageProvider(state, 'edit_image', independentImageProvider()) !== null,
  } satisfies AgentCommand);
}

/**
 * 代码搜索选号只认设置里显式选择的裸 `devin` / `devin#n`，且必须当前真有 OAuth 凭证。
 * 未配置、未知账号或已登出都降级为 `null`，绝不自动切到其它账号。
 */
export function resolveCodeSearchConfig(
  accountKeys: ReadonlySet<string>,
  revision: number
): CodeSearchConfig {
  const configured = parseCodeSearchAccountKey(readSettingsState()?.codeSearchAccountKey);
  return {
    accountKey: configured && accountKeys.has(configured) ? configured : null,
    revision,
  };
}

/** Main 持有的单调代际：账号真正变更、注销或同 key 强制失效时递增，worker 只按它比较新旧任务。 */
let codeSearchRevision = 0;
let lastCodeSearchConfig: CodeSearchConfig | null = null;
/** 串行化：迟到的 auth.json 读盘结果不能覆盖更新的配置 */
let codeSearchPushQueue: Promise<void> = Promise.resolve();

export function seedCodeSearchConfig(accountKeys: ReadonlySet<string>): void {
  const next = resolveCodeSearchConfig(accountKeys, codeSearchRevision);
  if (next.accountKey !== lastCodeSearchConfig?.accountKey) codeSearchRevision++;
  const config = { accountKey: next.accountKey, revision: codeSearchRevision };
  lastCodeSearchConfig = config;
  sendAgentCommand({ type: 'set-code-search-config', config });
}

async function applyCodeSearchConfig(
  invalidateAccountKey: string | undefined,
  force: boolean
): Promise<void> {
  let accountKeys: ReadonlySet<string>;
  try {
    accountKeys = await readStoredOauthCredentialKeys();
  } catch {
    // 权威凭证读不到时 fail-closed，不让在途搜索继续用未知账号
    accountKeys = new Set();
  }
  const previous = lastCodeSearchConfig;
  const next = resolveCodeSearchConfig(accountKeys, codeSearchRevision);
  const invalidated =
    invalidateAccountKey !== undefined &&
    (invalidateAccountKey === next.accountKey || invalidateAccountKey === previous?.accountKey);
  if (invalidated || next.accountKey !== previous?.accountKey) {
    codeSearchRevision = Math.max(codeSearchRevision + 1, 1);
  }
  const config: CodeSearchConfig = {
    accountKey: next.accountKey,
    revision: codeSearchRevision,
  };
  // 普通重复推送（设置保存、模型目录刷新）保持相同代际，不打断进行中的搜索
  if (
    !force &&
    previous &&
    previous.accountKey === config.accountKey &&
    previous.revision === config.revision
  ) {
    return;
  }
  lastCodeSearchConfig = config;
  if (worker && workerReady)
    worker.postMessage({ type: 'set-code-search-config', config } satisfies AgentCommand);
}

function queueCodeSearchConfig(
  invalidateAccountKey: string | undefined,
  force: boolean
): Promise<void> {
  const run = codeSearchPushQueue.then(() => applyCodeSearchConfig(invalidateAccountKey, force));
  codeSearchPushQueue = run.catch(() => {});
  return run;
}

/**
 * 下发代码搜索选号与代际（只发账号引用，不发凭据）。
 * `invalidateAccountKey` 用于 OAuth 登录同 key 更新 / 登出：即使账号选择没变也换新代际，
 * 让在途搜索取消并丢弃 worker 侧 JWT 缓存。
 */
export function pushCodeSearchConfig(
  options: { invalidateAccountKey?: string } = {}
): Promise<void> {
  return queueCodeSearchConfig(options.invalidateAccountKey, false);
}

/** worker 重建 ready 后必须重推（worker 侧代际从零开始）；同一配置也只重发，不递增代际。 */
function replayCodeSearchConfig(): void {
  void queueCodeSearchConfig(undefined, true);
}

let modelDirectoryListenerBound = false;

function bindModelDirectoryListener(): void {
  if (modelDirectoryListenerBound) return;
  modelDirectoryListenerBound = true;
  onModelDirectoryChanged(() => {
    pushModelDirectory();
    pushWebSearchConfig();
    void pushCodeSearchConfig();
  });
}

function customProvidersForWorker(): WorkerCustomProvider[] {
  const out: WorkerCustomProvider[] = [];
  for (const item of providersFromSettings()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const provider = item as Partial<ModelProvider>;
    if (provider.oauthAccountKey) continue;
    if (typeof provider.id !== 'string' || provider.id.length === 0) continue;
    if (typeof provider.name !== 'string') continue;
    if (
      typeof provider.api !== 'string' ||
      typeof provider.baseUrl !== 'string' ||
      typeof provider.apiKey !== 'string'
    ) {
      continue;
    }
    if (!Array.isArray(provider.models)) continue;
    out.push({
      settingsId: provider.id,
      name: provider.name,
      api: provider.api,
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      models: provider.models,
    });
  }
  return out;
}

/** 把目录快照和自定义 provider 注册信息推给 worker。worker 未就绪时丢掉，ready 时会再推一次。 */
export function pushModelDirectory(): void {
  bindModelDirectoryListener();
  if (!worker || !workerReady) return;
  worker.postMessage({
    type: 'set-model-directory',
    snapshot: getModelDirectorySnapshot(),
    customProviders: customProvidersForWorker(),
  } satisfies AgentCommand);
}

export function readSettingsState(): Record<string, unknown> | undefined {
  return persistedSettingsState(readSettings()?.['enso-settings']);
}

function virtualModelsFromSettings(): VirtualModelEntry[] {
  return parseVirtualModels(readSettingsState()?.virtualModels);
}

function providersFromSettings(): ModelProvider[] {
  const providers = readSettingsState()?.providers;
  const raw = Array.isArray(providers)
    ? providers.filter(
        (provider): provider is ModelProvider =>
          Boolean(provider) &&
          typeof provider === 'object' &&
          typeof (provider as ModelProvider).id === 'string'
      )
    : [];
  // OAuth 条目的 models 只是稀疏覆盖；存在性、enabled 与凭证校验都看目录物化后的清单。
  const materialized = materializeProviders(raw, getModelDirectorySnapshot());
  return materialized;
}

export function modelRefForSpawnConfig(config: SpawnModelConfig): ModelRef {
  if (
    'settingsProviderId' in config &&
    typeof config.settingsProviderId === 'string' &&
    config.settingsProviderId
  ) {
    return { providerId: config.settingsProviderId, modelId: config.modelId };
  }
  throw new Error('Spawn model is missing its settings provider identity.');
}

function spawnModelConfig(
  provider: ModelProvider,
  modelId: string
): SpawnModelConfig & { settingsProviderId: string } {
  if (provider.oauthAccountPool !== undefined && !isOauthAccountPool(provider))
    throw new Error('Invalid ChatGPT OAuth pool configuration.');
  const entry = provider.models.find((model: ModelEntry) => model.id === modelId);
  return {
    api: provider.api,
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    modelId,
    settingsProviderId: provider.id,
    ...(provider.oauthAccountKey ? { oauthAccountKey: provider.oauthAccountKey } : {}),
    ...(isOauthAccountPool(provider) ? { oauthAccountPool: provider.oauthAccountPool } : {}),
    // 统一目录后 OAuth 条目 models 只承载稀疏用户覆盖（enabled/别名/能力/档位），
    // 行覆盖对 OAuth 同样生效；旧守卫丢弃它们是因为那时行是 catalog 冻结拷贝。
    // 已知过渡窗口：renderer 水合才执行 v16 稀疏化，Main 先读（tray）时
    // v15 稠密行的 catalog 能力字段会被当覆盖透传——只影响子会话档位且水合后自愈，接受。
    ...pickModelCapabilityOverrides(entry),
  };
}

function isAgentTypeEntry(value: unknown): value is AgentTypeEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Partial<AgentTypeEntry>;
  return (
    typeof entry.id === 'string' &&
    typeof entry.name === 'string' &&
    typeof entry.description === 'string' &&
    typeof entry.systemPrompt === 'string' &&
    (entry.tools === 'all' || entry.tools === 'readonly') &&
    (entry.writeScope === undefined ||
      (Array.isArray(entry.writeScope) &&
        entry.writeScope.every((glob) => typeof glob === 'string' && glob.trim() !== '')))
  );
}

function isSkillEntry(value: unknown): value is SkillEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Partial<SkillEntry>;
  return typeof entry.id === 'string' && typeof entry.path === 'string';
}

function isMcpServerEntry(value: unknown): value is McpServerEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Partial<McpServerEntry>;
  return (
    // 空 id 会让状态落到 serverName 键上，同名 server 互相覆盖
    typeof entry.id === 'string' &&
    entry.id.length > 0 &&
    typeof entry.name === 'string' &&
    (entry.transport === 'stdio' || entry.transport === 'http' || entry.transport === 'sse')
  );
}

function settingsRevision(
  state: Record<string, unknown> | undefined,
  disabledBuiltinAgentTypes: readonly string[]
): number {
  const serialized = JSON.stringify({
    disabledBuiltinAgentTypes,
    agentTypes: state?.agentTypes ?? [],
  });
  let hash = 0;
  for (let index = 0; index < serialized.length; index += 1) {
    hash = (hash * 31 + serialized.charCodeAt(index)) >>> 0;
  }
  return hash;
}
