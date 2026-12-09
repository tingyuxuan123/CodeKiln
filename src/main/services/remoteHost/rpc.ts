import { randomUUID } from 'node:crypto';
import { parseMessage, type RpcResponse } from '@enso/remote';
import { normalizeSessionImageRel } from '@shared/pair/imageRel';
import { PAIR_FILE_MAX_BYTES, type PairAdapterResult } from '@shared/remoteData';
import {
  type ApprovalDecision,
  type AttachedImage,
  THINKING_LEVELS,
  type ThinkingLevel,
} from '@shared/types/agent';
import type { PairCreatedSession, PairQueueAction, PairSessionConfig } from '@shared/types/pair';
import {
  PAIR_FILE_UPLOAD_MAX_BYTES,
  type PairFilePort,
  sanitizeUploadFileName,
} from '../pairFiles';
import type { PairImagePort } from '../pairImages';
import { identifier, onlyKeys, record, safeIndex } from '../pairPolicy';
import {
  applyPairQueueActionHeadless,
  applyPairSessionConfigHeadless,
  isPairHeadless,
  resumePairSessionHeadless,
} from '../pairSessionHost';
import type { SubagentModelPreset } from '../subagentModels';
import { getPairCatalog, getRemoteWhitelist, remoteCatalogSnapshot } from './catalog';

type Completion = void | Promise<void>;
export interface RemoteAgentBridge {
  /** Resolve only after Main has admitted and dispatched the exact-generation worker command. */
  prompt(sessionId: string, text: string, images?: AttachedImage[]): Completion;
  steer(sessionId: string, text: string, images?: AttachedImage[]): Completion;
  abort(sessionId: string): Completion;
  respondApproval(sessionId: string, requestId: string, decision: ApprovalDecision): Completion;
  respondAsk(sessionId: string, requestId: string, answer: string): Completion;
  createSession(session: PairCreatedSession, assertOperate: () => void): Promise<void>;
  listDispatchModels?(): Promise<SubagentModelPreset[]>;
  snapshot(sessionId: string): Promise<unknown>;
  history(sessionId: string, beforeIndex?: number): Promise<unknown>;
  /** Foreground store actions: correlated renderer ACK with timeout; never fire-and-forget. */
  sessionConfig?(config: PairSessionConfig): Promise<void>;
  queueAction?(action: PairQueueAction): Promise<void>;
}
export interface RemoteRequestContext {
  scope: 'read' | 'operate';
  /** Rechecks the device row after every await. A snapshot is not authorization. */
  assertOperate?: () => void;
  subscriptions: Set<string>;
  /** Server emits response.stream metadata and final binary bytes (no base64 JSON). */
  stream(id: number, data: Uint8Array, final?: boolean): void;
  /** Only completed inbound streams owned by this device session. Consumed exactly once. */
  uploads?: Map<number, Uint8Array>;
  hostInfo?: () => unknown;
}
export type RemoteResponse = RpcResponse;

let bridge: RemoteAgentBridge | null = null;
let filePort: PairFilePort | null = null;
let imagePort: PairImagePort | null = null;
let nextStreamId = 1;
export function setRemoteAgentBridge(value: RemoteAgentBridge): void {
  bridge = value;
}
export function setRemoteFilePort(value: PairFilePort): void {
  filePort = value;
}
export function setRemoteImagePort(value: PairImagePort): void {
  imagePort = value;
}

const READ = new Set([
  'host.info',
  'catalog.get',
  'sessions.open',
  'sessions.close',
  'sessions.history',
  'files.list',
  'files.read',
  'images.get',
]);
const QUEUE_METHODS = {
  'queue.enqueue': 'enqueue',
  'queue.update': 'queue-update',
  'queue.remove': 'queue-remove',
  'queue.sendNow': 'queue-send-now',
  'queue.interruptSend': 'queue-interrupt-send',
  'goal.set': 'goal-set',
  'goal.pause': 'goal-pause',
  'goal.resume': 'goal-resume',
  'goal.clear': 'goal-clear',
  'sessions.compact': 'compact',
  'sessions.retry': 'retry',
  'sessions.rewind': 'rewind',
  'tasks.stop': 'task-stop',
  'subagents.stop': 'subagent-stop',
} as const;
const OPERATE = new Set([
  // Strategy descriptions are deliberately not published to read-only devices.
  'subagents.models',
  'sessions.create',
  'sessions.prompt',
  'sessions.steer',
  'sessions.abort',
  'sessions.setConfig',
  'approvals.respond',
  'asks.respond',
  'files.upload',
  ...Object.keys(QUEUE_METHODS),
]);
export class RpcError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
function invalid(message = 'Invalid parameters'): never {
  throw new RpcError('INVALID_PARAMS', message);
}
function requireOperate(ctx: RemoteRequestContext): void {
  ctx.assertOperate?.();
}
function available<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new RpcError('NOT_AVAILABLE', 'Service unavailable');
  return value;
}
function keys(p: Record<string, unknown>, allowed: string[]): void {
  if (!onlyKeys(p, allowed)) invalid('Unexpected parameter');
}
function text(value: unknown, allowEmpty = false, max = 200000): string {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim()))
    invalid('Invalid text');
  return value;
}
function id(value: unknown): string {
  if (!identifier(value)) invalid('Invalid identifier');
  return value;
}
function thinking(value: unknown): ThinkingLevel {
  for (const level of THINKING_LEVELS) if (value === level) return level;
  return invalid('Invalid thinking level');
}
function session(p: Record<string, unknown>) {
  const sessionId = id(p.sessionId);
  const entry = getPairCatalog().find((entry) => entry.id === sessionId);
  if (!entry) throw new RpcError('NOT_FOUND', 'Session not found');
  return entry;
}
function images(value: unknown, ctx: RemoteRequestContext): AttachedImage[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 10) invalid('Invalid images');
  const streams = new Set<number>();
  let total = 0;
  const result = value.map((item: unknown) => {
    const image = record(item);
    if (
      !image ||
      !onlyKeys(image, ['streamId', 'mimeType']) ||
      !safeIndex(image.streamId, 0xffffffff) ||
      image.streamId === 0 ||
      streams.has(image.streamId) ||
      typeof image.mimeType !== 'string' ||
      !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(image.mimeType)
    )
      invalid('Invalid image reference');
    const bytes = ctx.uploads?.get(image.streamId);
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > 20 * 1024 * 1024)
      invalid('Image upload unavailable or too large');
    total += bytes.byteLength;
    if (total > 20 * 1024 * 1024) invalid('Images too large');
    streams.add(image.streamId);
    return { data: Buffer.from(bytes).toString('base64'), mimeType: image.mimeType };
  });
  for (const streamId of streams) ctx.uploads?.delete(streamId);
  return result;
}
function model(providerId: unknown, modelId: unknown): { providerId: string; modelId: string } {
  const provider = id(providerId);
  const selected = id(modelId);
  if (
    !getRemoteWhitelist().providers.some(
      (p) => p.id === provider && p.models.some((m) => m.id === selected)
    )
  )
    invalid('Model not enabled');
  return { providerId: provider, modelId: selected };
}
function stream(ctx: RemoteRequestContext, data: Uint8Array) {
  if (nextStreamId > 0xffffffff)
    throw new RpcError('NOT_AVAILABLE', 'Stream identifiers exhausted');
  const streamId = nextStreamId++;
  ctx.stream(streamId, new Uint8Array(data), true);
  return { streamId, size: data.byteLength };
}
async function files(
  method: string,
  p: Record<string, unknown>,
  requestId: string,
  ctx: RemoteRequestContext
) {
  const port = available(filePort);
  keys(p, method === 'files.list' ? ['sessionId'] : ['sessionId', 'fileId', 'offset']);
  const target = { sessionId: session(p).id };
  if (port.canAccess?.(target) === false)
    throw new RpcError('FORBIDDEN', 'File access unavailable');
  const stamp = port.accessKey?.(target);
  if (stamp === null) throw new RpcError('FORBIDDEN', 'File access unavailable');
  let result: PairAdapterResult | undefined;
  if (method === 'files.list') {
    await port.handle({ type: 'file-list', requestId, target }, async (value) => {
      result = value;
    });
  } else {
    if (
      typeof p.fileId !== 'string' ||
      !/^[a-f0-9]{64}$/.test(p.fileId) ||
      (p.offset !== undefined && !safeIndex(p.offset, PAIR_FILE_MAX_BYTES))
    )
      invalid('Invalid file reference');
    await port.handle(
      { type: 'file-read', requestId, target, fileId: p.fileId, offset: p.offset ?? 0 },
      async (value) => {
        result = value;
      }
    );
  }
  const value = available(result);
  session(p);
  if (port.canAccess?.(target) === false || (port.accessKey && port.accessKey(target) !== stamp))
    throw new RpcError('FORBIDDEN', 'File authorization changed');
  if (value.error) throw new RpcError('FILE_ERROR', value.error);
  if (method === 'files.list' && value.type === 'file-list-result') return { files: value.files };
  if (
    method !== 'files.read' ||
    value.type !== 'file-read-result' ||
    typeof value.data !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.offset !== 'number' ||
    typeof value.size !== 'number'
  )
    throw new RpcError('FILE_ERROR', 'Invalid adapter response');
  const bytes = Buffer.from(value.data, 'base64');
  // size is the transferred chunk size; totalSize is the complete authorized file size.
  return { ...stream(ctx, bytes), name: value.name, offset: value.offset, totalSize: value.size };
}
async function uploadFile(p: Record<string, unknown>, ctx: RemoteRequestContext) {
  keys(p, ['sessionId', 'name', 'streamId']);
  const target = { sessionId: session(p).id };
  const safeName = sanitizeUploadFileName(p.name);
  if (!safeName || !safeIndex(p.streamId, 0xffffffff) || p.streamId === 0)
    invalid('Invalid upload reference');
  const port = available(filePort);
  if (!port.upload) throw new RpcError('NOT_AVAILABLE', 'File upload unavailable');
  requireOperate(ctx);
  if (port.canAccess?.(target) === false)
    throw new RpcError('FORBIDDEN', 'File access unavailable');
  const stamp = port.accessKey?.(target);
  if (stamp === null) throw new RpcError('FORBIDDEN', 'File access unavailable');
  const bytes = ctx.uploads?.get(p.streamId);
  if (!bytes?.byteLength || bytes.byteLength > PAIR_FILE_UPLOAD_MAX_BYTES)
    invalid('File upload unavailable or too large');
  ctx.uploads?.delete(p.streamId);
  const unknown = new RpcError('OUTCOME_UNKNOWN', 'The desktop could not confirm the file upload');
  const result = await port.upload(target, safeName, bytes).catch(() => {
    throw unknown;
  });
  if ('error' in result) {
    if (result.error === 'changed' || result.error === 'write-failed') throw unknown;
    throw new RpcError('FILE_ERROR', result.error);
  }
  try {
    requireOperate(ctx);
    session(p);
    if (port.canAccess?.(target) === false || (port.accessKey && port.accessKey(target) !== stamp))
      throw unknown;
  } catch {
    // An authorized write may already have happened; don't leak its path or invite a duplicate.
    throw unknown;
  }
  return result;
}
async function image(p: Record<string, unknown>, requestId: string, ctx: RemoteRequestContext) {
  keys(p, ['sessionId', 'rel', 'toolCallId']);
  const sessionId = session(p).id;
  const rel = p.rel !== undefined ? normalizeSessionImageRel(p.rel) : null;
  if (
    (p.rel === undefined) === (p.toolCallId === undefined) ||
    (p.rel !== undefined && !rel) ||
    (p.toolCallId !== undefined && !identifier(p.toolCallId, 512))
  )
    invalid('Invalid image reference');
  const port = available(imagePort);
  const stamp = port.accessKey?.(sessionId);
  if (stamp === null || port.canAccess?.(sessionId) === false)
    throw new RpcError('FORBIDDEN', 'Image access unavailable');
  let result: PairAdapterResult | undefined;
  const reference = rel ? { rel } : { toolCallId: id(p.toolCallId) };
  await port.handle(
    { type: 'session-image', requestId, sessionId, ...reference },
    async (value) => {
      result = value;
    }
  );
  const value = available(result);
  session(p);
  if (
    port.canAccess?.(sessionId) === false ||
    (port.accessKey && port.accessKey(sessionId) !== stamp)
  )
    throw new RpcError('FORBIDDEN', 'Image authorization changed');
  if (value.error) throw new RpcError('IMAGE_ERROR', value.error);
  if (value.type !== 'session-image-result' || typeof value.dataUrl !== 'string')
    throw new RpcError('IMAGE_ERROR', 'Invalid adapter response');
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(
    value.dataUrl
  );
  if (!match) throw new RpcError('IMAGE_ERROR', 'Invalid encoded image');
  return { ...stream(ctx, Buffer.from(match[2], 'base64')), mimeType: match[1] };
}

async function dispatchModelPresets(ctx: RemoteRequestContext) {
  requireOperate(ctx);
  const fetchPresets = available(bridge?.listDispatchModels);
  const presets = await fetchPresets();
  requireOperate(ctx);
  const { providers } = getRemoteWhitelist();
  return presets.filter((preset) =>
    providers.some(
      (p) => p.id === preset.providerId && p.models.some((m) => m.id === preset.modelId)
    )
  );
}

async function create(p: Record<string, unknown>, ctx: RemoteRequestContext) {
  const usesPreset = Object.hasOwn(p, 'modelPresetId');
  keys(
    p,
    usesPreset
      ? ['projectId', 'modelPresetId']
      : ['projectId', 'providerId', 'modelId', 'reasoningEnabled', 'thinkingLevel']
  );
  const projectId = id(p.projectId);
  const modelPresetId = usesPreset ? id(p.modelPresetId) : undefined;
  const preset = modelPresetId
    ? (await dispatchModelPresets(ctx)).find((entry) => entry.presetId === modelPresetId)
    : undefined;
  if (modelPresetId && !preset) invalid('Model preset not enabled');
  const selected = model(preset?.providerId ?? p.providerId, preset?.modelId ?? p.modelId);
  if (!getRemoteWhitelist().projects.some((entry) => entry.id === projectId))
    invalid('Project not enabled');
  if (p.reasoningEnabled !== undefined && typeof p.reasoningEnabled !== 'boolean')
    invalid('Invalid reasoning flag');
  const reasoningEnabled = preset
    ? preset.reasoning === 'on' ||
      (preset.reasoning !== 'off' && preset.thinkingLevel !== undefined)
    : (p.reasoningEnabled ?? false);
  const thinkingLevel = preset
    ? reasoningEnabled
      ? preset.thinkingLevel
      : undefined
    : p.thinkingLevel === undefined
      ? undefined
      : thinking(p.thinkingLevel);
  requireOperate(ctx);
  const agent = available(bridge);
  const sessionId = randomUUID();
  const created: PairCreatedSession = {
    sessionId,
    projectId,
    ...selected,
    reasoningEnabled,
    ...(thinkingLevel ? { thinkingLevel } : {}),
  };
  await agent.createSession(created, () => requireOperate(ctx));
  return { accepted: true, ...created, ...(modelPresetId ? { modelPresetId } : {}) };
}
async function config(p: Record<string, unknown>, ctx: RemoteRequestContext) {
  keys(p, ['sessionId', 'providerId', 'modelId', 'reasoningEnabled', 'thinkingLevel']);
  const sessionId = session(p).id;
  const actions: PairSessionConfig[] = [];
  if (p.providerId !== undefined || p.modelId !== undefined)
    actions.push({ type: 'set-model', sessionId, ...model(p.providerId, p.modelId) });
  if (p.reasoningEnabled !== undefined) {
    if (typeof p.reasoningEnabled !== 'boolean') invalid('Invalid reasoning flag');
    actions.push({ type: 'set-reasoning', sessionId, enabled: p.reasoningEnabled });
  }
  if (p.thinkingLevel !== undefined)
    actions.push({ type: 'set-thinking', sessionId, level: thinking(p.thinkingLevel) });
  if (!actions.length) invalid('Empty configuration');
  for (const action of actions) {
    requireOperate(ctx);
    if (isPairHeadless()) await applyPairSessionConfigHeadless(action);
    else await available(available(bridge).sessionConfig)(action);
  }
  return { accepted: true };
}
async function queue(
  method: keyof typeof QUEUE_METHODS,
  p: Record<string, unknown>,
  ctx: RemoteRequestContext
) {
  const entry = session(p);
  const sessionId = entry.id;
  const type = QUEUE_METHODS[method];
  let action: PairQueueAction;
  switch (type) {
    case 'enqueue': {
      keys(p, ['sessionId', 'text', 'images']);
      const content = text(p.text, true);
      if (!content.trim() && (!Array.isArray(p.images) || !p.images.length))
        invalid('Empty message');
      action = { type, sessionId, text: content, images: images(p.images, ctx) };
      break;
    }
    case 'queue-update':
    case 'queue-remove':
    case 'queue-send-now':
    case 'queue-interrupt-send': {
      keys(
        p,
        type === 'queue-update' ? ['sessionId', 'messageId', 'text'] : ['sessionId', 'messageId']
      );
      const messageId = id(p.messageId);
      if (!entry.queued?.some((q) => q.id === messageId))
        throw new RpcError('NOT_FOUND', 'Queued message not found');
      action =
        type === 'queue-update'
          ? { type, sessionId, messageId, text: text(p.text) }
          : { type, sessionId, messageId };
      break;
    }
    case 'goal-set':
      keys(p, ['sessionId', 'text']);
      action = { type, sessionId, text: text(p.text, false, 20000) };
      break;
    case 'compact':
      keys(p, ['sessionId', 'instructions']);
      action = {
        type,
        sessionId,
        ...(p.instructions !== undefined ? { instructions: text(p.instructions, true) } : {}),
      };
      break;
    case 'rewind':
      keys(p, ['sessionId', 'userIndexFromEnd', 'restoreFiles']);
      if (
        !safeIndex(p.userIndexFromEnd) ||
        (p.restoreFiles !== undefined && typeof p.restoreFiles !== 'boolean')
      )
        invalid('Invalid rewind');
      action = {
        type,
        sessionId,
        userIndexFromEnd: p.userIndexFromEnd,
        ...(typeof p.restoreFiles === 'boolean' ? { restoreFiles: p.restoreFiles } : {}),
      };
      break;
    case 'task-stop':
      keys(p, ['sessionId', 'taskId']);
      action = { type, sessionId, taskId: id(p.taskId) };
      break;
    case 'subagent-stop':
      keys(p, ['sessionId', 'agentId']);
      action = { type, sessionId, agentId: id(p.agentId) };
      break;
    default:
      keys(p, ['sessionId']);
      action = { type, sessionId };
  }
  if (isPairHeadless()) {
    if (
      ['enqueue', 'queue-send-now', 'queue-interrupt-send', 'goal-set', 'goal-resume'].includes(
        action.type
      )
    ) {
      requireOperate(ctx);
      await resumePairSessionHeadless(sessionId);
    }
    requireOperate(ctx);
    await applyPairQueueActionHeadless(action);
  } else await available(available(bridge).queueAction)(action);
  return { accepted: true };
}

async function execute(
  method: string,
  p: Record<string, unknown>,
  requestId: string,
  ctx: RemoteRequestContext
): Promise<unknown> {
  if (method === 'host.info') {
    keys(p, []);
    return ctx.hostInfo?.() ?? { protocolVersion: 1 };
  }
  if (method === 'catalog.get') {
    keys(p, []);
    return remoteCatalogSnapshot();
  }
  if (method === 'subagents.models') {
    keys(p, []);
    const presets = await dispatchModelPresets(ctx);
    return {
      models: presets.map(({ presetId, name, description, reasoning, thinkingLevel }) => ({
        presetId,
        name: name.slice(0, 256),
        ...(description ? { description: description.slice(0, 1200) } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
      })),
    };
  }
  if (method === 'sessions.create') return create(p, ctx);
  if (method === 'files.list' || method === 'files.read') return files(method, p, requestId, ctx);
  if (method === 'files.upload') return uploadFile(p, ctx);
  if (method === 'images.get') return image(p, requestId, ctx);
  if (method === 'sessions.setConfig') return config(p, ctx);
  for (const candidate of Object.keys(QUEUE_METHODS) as (keyof typeof QUEUE_METHODS)[]) {
    if (method === candidate) return queue(candidate, p, ctx);
  }
  const sessionId = session(p).id;
  if (method === 'sessions.close') {
    keys(p, ['sessionId']);
    ctx.subscriptions.delete(sessionId);
    return { accepted: true };
  }
  const agent = available(bridge);
  if (method === 'sessions.open') {
    keys(p, ['sessionId']);
    const alreadySubscribed = ctx.subscriptions.has(sessionId);
    ctx.subscriptions.add(sessionId);
    try {
      const snapshot = await agent.snapshot(sessionId);
      if (record(snapshot)?.ok === false)
        throw new RpcError('NOT_AVAILABLE', 'Session snapshot unavailable');
      session(p);
      return snapshot;
    } catch (error) {
      if (!alreadySubscribed) ctx.subscriptions.delete(sessionId);
      throw error;
    }
  }
  if (method === 'sessions.history') {
    keys(p, ['sessionId', 'beforeIndex']);
    if (p.beforeIndex !== undefined && !safeIndex(p.beforeIndex)) invalid('Invalid history cursor');
    const result = await agent.history(sessionId, p.beforeIndex);
    session(p);
    return result;
  }
  if (method === 'sessions.prompt' || method === 'sessions.steer') {
    keys(p, ['sessionId', 'text', 'images']);
    const content = text(p.text, true);
    if (!content.trim() && (!Array.isArray(p.images) || !p.images.length)) invalid('Empty message');
    requireOperate(ctx);
    const attached = images(p.images, ctx);
    await resumePairSessionHeadless(sessionId);
    session(p);
    requireOperate(ctx);
    if (method === 'sessions.prompt') await agent.prompt(sessionId, content, attached);
    else await agent.steer(sessionId, content, attached);
  } else if (method === 'sessions.abort') {
    keys(p, ['sessionId']);
    requireOperate(ctx);
    await agent.abort(sessionId);
  } else if (method === 'approvals.respond') {
    keys(p, ['sessionId', 'requestId', 'decision']);
    if (p.decision !== 'allow' && p.decision !== 'allowSession' && p.decision !== 'deny')
      invalid('Invalid approval decision');
    requireOperate(ctx);
    await agent.respondApproval(sessionId, id(p.requestId), p.decision);
  } else if (method === 'asks.respond') {
    keys(p, ['sessionId', 'requestId', 'answer']);
    requireOperate(ctx);
    await agent.respondAsk(sessionId, id(p.requestId), text(p.answer, true));
  }
  return { accepted: true };
}

/** The only network entry. Scope authorization precedes every mutation, including upload consumption. */
export async function dispatchRemoteRequest(
  request: unknown,
  context: RemoteRequestContext
): Promise<RemoteResponse> {
  const v = record(request);
  const requestId = v && identifier(v.id, 200) ? v.id : 'invalid';
  try {
    let parsed: ReturnType<typeof parseMessage>;
    try {
      parsed = parseMessage(request);
    } catch {
      throw new RpcError('INVALID_REQUEST', 'Invalid RPC request');
    }
    if (parsed.type !== 'req' || !v || !identifier(v.id, 200) || !identifier(v.method, 200))
      throw new RpcError('INVALID_REQUEST', 'Invalid RPC request');
    const method = v.method;
    if (!READ.has(method) && !OPERATE.has(method))
      throw new RpcError('METHOD_NOT_FOUND', 'Unknown RPC method');
    if (OPERATE.has(method) && context.scope !== 'operate')
      throw new RpcError('FORBIDDEN', 'Operate scope required');
    const params = record(v.params);
    if (!params) invalid();
    const result = await execute(method, params, requestId, context);
    // Strip undefined fields and fail closed on non-serializable adapter output.
    const json: unknown = JSON.parse(JSON.stringify(result));
    const response = parseMessage({ type: 'res', id: requestId, ok: true, result: json });
    if (response.type !== 'res') throw new Error('Invalid response');
    return response;
  } catch (error) {
    return {
      type: 'res',
      id: requestId,
      ok: false,
      error: {
        code: error instanceof RpcError ? error.code : 'COMMAND_REJECTED',
        message:
          error instanceof RpcError ? error.message : 'Command rejected or service unavailable',
      },
    };
  }
}
