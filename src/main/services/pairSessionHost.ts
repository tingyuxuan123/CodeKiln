import { randomUUID } from 'node:crypto';
import {
  catalogEntryFromPairSession,
  catalogQueued,
  patchCatalogEntry,
  upsertCatalogEntry,
} from '@shared/pair/headlessCatalog';
import {
  applyHeadlessQueueAction,
  emptyHeadlessRuntime,
  type HeadlessDelivery,
  type HeadlessSessionRuntime,
  onHeadlessIdle,
} from '@shared/pair/headlessQueue';
import { type PersistedPairConversation, planPairResume } from '@shared/pair/headlessResume';
import type { CatalogEntry } from '@shared/remoteData';
import type { AgentSpawnRequest, AttachedImage, RendererAgentEvent } from '@shared/types/agent';
import type { PairCreatedSession, PairQueueAction, PairSessionConfig } from '@shared/types/pair';
import { patchConversationsState, readPersistedConversation } from '../ipc/settings';
import { getPairCatalog, getPairProjects, mutatePairCatalog } from './remoteHost/catalog';

export interface PairSessionHostAgent {
  isAlive(sessionId: string): boolean;
  requestSnapshot(sessionId: string): void;
  spawn(request: AgentSpawnRequest): Promise<{ ok: boolean; error?: string }>;
  prompt(sessionId: string, text: string, images?: AttachedImage[]): void | Promise<void>;
  steer(sessionId: string, text: string, images?: AttachedImage[]): void | Promise<void>;
  abort(sessionId: string): void | Promise<void>;
  setModel(sessionId: string, providerId: string, modelId: string): void | Promise<void>;
  setReasoning(sessionId: string, enabled: boolean, level?: string): void | Promise<void>;
  setThinking(sessionId: string, level: string): void | Promise<void>;
  compact(sessionId: string, instructions?: string): void | Promise<void>;
  rewind(sessionId: string, userIndexFromEnd: number, restoreFiles?: boolean): void | Promise<void>;
  retry(sessionId: string): void | Promise<void>;
  stopTask(sessionId: string, taskId: string): void | Promise<void>;
  stopSubagent(sessionId: string, agentId: string): void | Promise<void>;
  worktreePath(sessionId: string): string | undefined;
  worktreeMissing(sessionId: string): boolean;
  projectPath(projectId: string): string | undefined;
  loadLocalSkills(): boolean;
}

let agent: PairSessionHostAgent | null = null;
let headless = false;
const runtimes = new Map<string, HeadlessSessionRuntime>();
const pendingInterrupt = new Map<string, string>();
const mutations = new Map<string, Promise<void>>();

/** Admission may await credentials; concurrent requests must not compute from the same old queue. */
function serializeMutation(sessionId: string, action: () => Promise<void>): Promise<void> {
  const previous = mutations.get(sessionId);
  const current = previous ? previous.then(action, action) : action();
  const tail = current.then(
    () => {},
    () => {}
  );
  mutations.set(sessionId, tail);
  void tail.then(() => {
    if (mutations.get(sessionId) === tail) mutations.delete(sessionId);
  });
  return current;
}

export function configurePairSessionHost(next: PairSessionHostAgent): void {
  agent = next;
}

export function setPairHeadless(active: boolean): void {
  headless = active;
  if (!active) {
    runtimes.clear();
    pendingInterrupt.clear();
    return;
  }
  seedRuntimes();
}

export function isPairHeadless(): boolean {
  return headless;
}

export function headlessIdleBlocks(): {
  queuedCount: number;
  pendingAskCount: number;
  pendingApprovalCount: number;
} {
  let queuedCount = 0;
  let pendingAskCount = 0;
  let pendingApprovalCount = 0;
  for (const runtime of runtimes.values()) {
    queuedCount += runtime.queued.length;
    pendingAskCount += runtime.pendingAsks;
    pendingApprovalCount += runtime.pendingApprovals;
  }
  return { queuedCount, pendingAskCount, pendingApprovalCount };
}

function runtimeOf(sessionId: string): HeadlessSessionRuntime {
  const current = runtimes.get(sessionId);
  if (current) return current;
  const seeded = emptyHeadlessRuntime();
  runtimes.set(sessionId, seeded);
  return seeded;
}

function setRuntime(sessionId: string, runtime: HeadlessSessionRuntime): void {
  runtimes.set(sessionId, runtime);
}

function persistRuntime(sessionId: string, runtime: HeadlessSessionRuntime): void {
  patchConversationsState((state) => {
    const current = state.conversations[sessionId];
    if (!current) return;
    state.conversations[sessionId] = {
      ...current,
      queuedMessages: runtime.queued,
      ...(runtime.goal ? { goal: runtime.goal } : { goal: undefined }),
    };
  });
}

function pushCatalog(sessionId: string, runtime: HeadlessSessionRuntime, extra?: object): void {
  mutatePairCatalog(
    (catalog) =>
      patchCatalogEntry(catalog, sessionId, {
        status: runtime.status,
        queued: catalogQueued(runtime.queued),
        ...(runtime.goal
          ? {
              goal: {
                text: runtime.goal.text,
                status: runtime.goal.status,
                ...(runtime.goal.note ? { note: runtime.goal.note } : {}),
                autoTurns: runtime.goal.autoTurns,
              },
            }
          : { goal: undefined }),
        ...extra,
      }) as CatalogEntry[]
  );
}

async function deliver(sessionId: string, delivery: HeadlessDelivery): Promise<void> {
  if (!agent) throw new Error('headless session host unavailable');
  if (delivery.kind === 'steer') await agent.steer(sessionId, delivery.text, delivery.images);
  else await agent.prompt(sessionId, delivery.text, delivery.images);
}

function seedRuntimes(): void {
  runtimes.clear();
  for (const entry of getPairCatalog()) {
    const persisted = readPersistedConversation(entry.id);
    const queued = Array.isArray(persisted?.queuedMessages)
      ? persisted.queuedMessages.filter(
          (
            item
          ): item is {
            id: string;
            text: string;
            images?: HeadlessSessionRuntime['queued'][number]['images'];
          } =>
            Boolean(
              item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'
            )
        )
      : (entry.queued ?? []).map((item) => ({ id: item.id, text: item.text }));
    const goal =
      entry.goal ??
      (persisted?.goal && typeof persisted.goal === 'object'
        ? (persisted.goal as HeadlessSessionRuntime['goal'])
        : undefined);
    runtimes.set(entry.id, {
      status: entry.status,
      started: agent?.isAlive(entry.id) === true || entry.status === 'running',
      queued,
      goal,
      pendingApprovals: entry.pendingApprovalCount ?? 0,
      pendingAsks: entry.pendingAskCount ?? 0,
      compaction: false,
      abortRequested: false,
    });
  }
}

function persistedForResume(sessionId: string): PersistedPairConversation | null {
  const row = readPersistedConversation(sessionId);
  if (!row) return null;
  const projectId = typeof row.projectId === 'string' ? row.projectId : '';
  if (!projectId) return null;
  return {
    sessionId,
    projectId,
    ...(typeof row.sessionFile === 'string' ? { sessionFile: row.sessionFile } : {}),
    ...(typeof row.lastProviderId === 'string' ? { lastProviderId: row.lastProviderId } : {}),
    ...(typeof row.lastModelId === 'string' ? { lastModelId: row.lastModelId } : {}),
    ...(typeof row.reasoningEnabled === 'boolean'
      ? { reasoningEnabled: row.reasoningEnabled }
      : {}),
    ...(typeof row.thinkingLevel === 'string' ? { thinkingLevel: row.thinkingLevel } : {}),
    ...(typeof row.presetId === 'string' ? { presetId: row.presetId } : {}),
    ...(typeof row.approvalMode === 'string' ? { approvalMode: row.approvalMode } : {}),
  };
}

export async function resumePairSessionHeadless(sessionId: string): Promise<void> {
  if (!agent) return;
  const conversation = persistedForResume(sessionId);
  const plan = planPairResume({
    alive: agent.isAlive(sessionId),
    conversation,
    projectPath: conversation ? agent.projectPath(conversation.projectId) : undefined,
    worktreePath: agent.worktreePath(sessionId),
    worktreeMissing: agent.worktreeMissing(sessionId),
    loadLocalSkills: agent.loadLocalSkills(),
  });
  if (plan.type === 'snapshot') {
    agent.requestSnapshot(sessionId);
    const runtime = runtimeOf(sessionId);
    setRuntime(sessionId, { ...runtime, started: true });
    return;
  }
  if (plan.type === 'skip') return;
  const result = await agent.spawn(plan.request);
  if (result.ok) {
    const runtime = runtimeOf(sessionId);
    setRuntime(sessionId, { ...runtime, started: true, status: 'idle' });
  }
}

/** The caller has already registered the authority and received parent-ready. */
export function adoptPairSessionHeadless(session: PairCreatedSession, sessionFile: string): void {
  const createdAt = Date.now();
  const persisted = patchConversationsState((state) => {
    const previous = state.conversations[session.sessionId];
    if (previous) {
      state.conversations[session.sessionId] = { ...previous, sessionFile };
      return;
    }
    state.conversations[session.sessionId] = {
      id: session.sessionId,
      projectId: session.projectId,
      sessionFile,
      title: '',
      createdAt,
      lastActiveAt: createdAt,
      messages: [],
      commands: [],
      customEntries: [],
      dispatchMainEvents: {},
      lastSeq: 0,
      spawning: false,
      status: 'idle',
      started: false,
      reasoningEnabled: session.reasoningEnabled,
      thinkingLevel: session.thinkingLevel ?? 'medium',
      lastProviderId: session.providerId,
      lastModelId: session.modelId,
      ...(session.presetId ? { presetId: session.presetId } : {}),
      ...(session.approvalMode ? { approvalMode: session.approvalMode } : {}),
    };
    state.order = [session.sessionId, ...state.order.filter((id) => id !== session.sessionId)];
  });
  if (!persisted) throw new Error('Could not persist the remote conversation.');
  const projectName =
    getPairProjects().find((project) => project.id === session.projectId)?.name ?? '';
  mutatePairCatalog(
    (catalog) =>
      upsertCatalogEntry(
        catalog,
        catalogEntryFromPairSession(session, projectName)
      ) as CatalogEntry[]
  );
  setRuntime(session.sessionId, {
    ...emptyHeadlessRuntime(),
    started: true,
    status: 'idle',
  });
}

export function forgetPendingPairSession(sessionId: string): void {
  runtimes.delete(sessionId);
  pendingInterrupt.delete(sessionId);
}

export function applyPairSessionConfigHeadless(config: PairSessionConfig): Promise<void> {
  return serializeMutation(config.sessionId, () => applyConfig(config));
}

async function applyConfig(config: PairSessionConfig): Promise<void> {
  if (!headless || !agent) throw new Error('headless session host unavailable');
  const sessionId = config.sessionId;
  const runtime = runtimeOf(sessionId);
  if (config.type === 'set-model') {
    if (runtime.started) await agent.setModel(sessionId, config.providerId, config.modelId);
    patchConversationsState((state) => {
      const current = state.conversations[sessionId];
      if (!current) return;
      state.conversations[sessionId] = {
        ...current,
        lastProviderId: config.providerId,
        lastModelId: config.modelId,
      };
    });
    pushCatalog(sessionId, runtime, { providerId: config.providerId, modelId: config.modelId });
    return;
  }
  if (config.type === 'set-reasoning') {
    if (runtime.started) {
      const level = readPersistedConversation(sessionId)?.thinkingLevel;
      await agent.setReasoning(
        sessionId,
        config.enabled,
        typeof level === 'string' ? level : undefined
      );
    }
    patchConversationsState((state) => {
      const current = state.conversations[sessionId];
      if (!current) return;
      state.conversations[sessionId] = { ...current, reasoningEnabled: config.enabled };
    });
    pushCatalog(sessionId, runtime, { reasoningEnabled: config.enabled });
    return;
  }
  if (runtime.started) await agent.setThinking(sessionId, config.level);
  patchConversationsState((state) => {
    const current = state.conversations[sessionId];
    if (!current) return;
    state.conversations[sessionId] = { ...current, thinkingLevel: config.level };
  });
  pushCatalog(sessionId, runtime, { thinkingLevel: config.level });
}

export function applyPairQueueActionHeadless(action: PairQueueAction): Promise<void> {
  return serializeMutation(action.sessionId, () => applyQueueAction(action));
}

async function applyQueueAction(action: PairQueueAction): Promise<void> {
  if (!headless || !agent) throw new Error('headless session host unavailable');
  const sessionId = action.sessionId;
  if (action.type === 'compact') {
    await agent.compact(sessionId, action.instructions);
    return;
  }
  if (action.type === 'rewind') {
    await agent.rewind(sessionId, action.userIndexFromEnd, action.restoreFiles);
    return;
  }
  if (action.type === 'retry') {
    await agent.retry(sessionId);
    return;
  }
  if (action.type === 'task-stop') {
    await agent.stopTask(sessionId, action.taskId);
    return;
  }
  if (action.type === 'subagent-stop') {
    await agent.stopSubagent(sessionId, action.agentId);
    return;
  }
  const applied = applyHeadlessQueueAction(runtimeOf(sessionId), action, randomUUID);
  // Worker admission must happen before optimistic queue/catalog publication.
  if (applied.abort) await agent.abort(sessionId);
  else if (applied.deliver) await deliver(sessionId, applied.deliver);
  setRuntime(sessionId, applied.runtime);
  persistRuntime(sessionId, applied.runtime);
  pushCatalog(sessionId, applied.runtime);
  if (applied.abort) {
    pendingInterrupt.set(sessionId, action.type === 'queue-interrupt-send' ? action.messageId : '');
    return;
  }
}

export function handlePairHeadlessAgentEvent(event: RendererAgentEvent): void {
  if (!headless) return;
  const sessionId =
    'identity' in event && event.identity && 'sessionId' in event.identity
      ? event.identity.sessionId
      : 'sessionId' in event
        ? event.sessionId
        : undefined;
  if (typeof sessionId !== 'string' || !sessionId) return;
  const runtime = runtimeOf(sessionId);
  if (event.type === 'approval-request') {
    setRuntime(sessionId, { ...runtime, pendingApprovals: runtime.pendingApprovals + 1 });
    return;
  }
  if (event.type === 'ask-request') {
    setRuntime(sessionId, { ...runtime, pendingAsks: runtime.pendingAsks + 1 });
    return;
  }
  if (event.type === 'status') {
    const status = event.status;
    if (status === 'running') {
      const next = { ...runtime, started: true, status };
      setRuntime(sessionId, next);
      pushCatalog(sessionId, next);
      return;
    }
    if (status === 'idle' || status === 'failed') {
      finishTurn(sessionId, { ...runtime, started: true, status });
    }
    return;
  }
  if (event.type === 'turn-completed' || event.type === 'turn-failed') {
    finishTurn(sessionId, { ...runtime, started: true, pendingApprovals: 0, pendingAsks: 0 });
  }
}

function finishTurn(sessionId: string, runtime: HeadlessSessionRuntime): void {
  const interruptId = pendingInterrupt.get(sessionId);
  const idle = onHeadlessIdle(runtime);
  let next = idle.runtime;
  let delivery = idle.deliver;
  if (interruptId) {
    pendingInterrupt.delete(sessionId);
    const sent = applyHeadlessQueueAction(
      next,
      { type: 'queue-send-now', sessionId, messageId: interruptId },
      randomUUID
    );
    next = sent.runtime;
    delivery = sent.deliver;
  }
  setRuntime(sessionId, next);
  persistRuntime(sessionId, next);
  pushCatalog(sessionId, next);
  if (delivery)
    void deliver(sessionId, delivery).catch((error) =>
      console.warn('headless queue delivery rejected', error)
    );
}
