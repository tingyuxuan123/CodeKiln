import { readFile } from 'node:fs/promises';
import { emptyWorkingState } from '@shared/contextEngine';
import type {
  ContextClassBytes,
  ContextMapClassKey,
  ContextProjectionBlockStat,
  ContextProjectionMessageRow,
  ContextProjectionPiece,
  ContextProjectionResult,
  ContextProjectionView,
} from '@shared/contextMemoryIpc';
import { IPC_CHANNELS } from '@shared/types';
import { ipcMain } from 'electron';
import { readContextSnapshot } from '../../agent/contextEngine/ledger';
import { parsePiHistoryBranch } from '../services/childHistory';
import { isMainWebContents } from '../windows/MainWindow';
import { isSettingsWebContents } from '../windows/SettingsWindow';
import { getSourceAuthorityRegistry } from './agent';

const authorized = (senderId: number) =>
  isMainWebContents(senderId) || isSettingsWebContents(senderId);

const FULL_TEXT_LIMIT = 8000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function byteLength(text: string): number {
  return text ? Buffer.byteLength(text, 'utf8') : 0;
}

function estimateTokens(bytes: number): number {
  return bytes > 0 ? Math.max(1, Math.ceil(bytes / 3.5)) : 0;
}

function extractMessageDetails(message: unknown): {
  preview: string;
  fullText: string;
  calls: Array<{ callId: string; name: string }>;
  results: Array<{ callId: string; isError: boolean }>;
  classBytes: Map<ContextMapClassKey, number>;
  totalBytes: number;
} {
  const calls: Array<{ callId: string; name: string }> = [];
  const results: Array<{ callId: string; isError: boolean }> = [];
  const classBytes = new Map<ContextMapClassKey, number>();
  const addBytes = (key: ContextMapClassKey, amount: number) => {
    if (amount > 0) classBytes.set(key, (classBytes.get(key) ?? 0) + amount);
  };

  if (!isRecord(message)) {
    return { preview: '', fullText: '', calls, results, classBytes, totalBytes: 0 };
  }
  const role = typeof message.role === 'string' ? message.role : '';
  const content = message.content;
  const textParts: string[] = [];
  const fullParts: string[] = [];

  if (typeof content === 'string') {
    const bytes = byteLength(content);
    textParts.push(content);
    fullParts.push(content);
    if (role === 'toolResult') addBytes('results', bytes);
    else if (role === 'user' || role === 'assistant') addBytes('conversation', bytes);
    else addBytes('runtime', bytes);
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (!isRecord(block)) continue;
      if (block.type === 'text' && typeof block.text === 'string') {
        const bytes = byteLength(block.text);
        textParts.push(block.text);
        fullParts.push(block.text);
        if (role === 'toolResult') addBytes('results', bytes);
        else if (role === 'user' || role === 'assistant') addBytes('conversation', bytes);
        else addBytes('runtime', bytes);
      } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
        addBytes('runtime', byteLength(block.thinking));
      } else if (block.type === 'toolCall' && typeof block.name === 'string') {
        const callId = typeof block.id === 'string' ? block.id : `${block.name}-${calls.length}`;
        calls.push({ callId, name: block.name });
        const serialized = JSON.stringify(block.arguments ?? {});
        addBytes('runtime', byteLength(block.name) + byteLength(serialized));
        textParts.push(`[${block.name}]`);
        fullParts.push(`→ ${block.name} ${serialized}`);
      } else if (block.type === 'image') {
        addBytes('conversation', 256);
        textParts.push('[image]');
        fullParts.push('[image]');
      }
    }
  }

  if (role === 'toolResult') {
    const callId =
      typeof message.toolCallId === 'string'
        ? message.toolCallId
        : typeof message.toolName === 'string'
          ? message.toolName
          : 'tool';
    results.push({ callId, isError: Boolean(message.isError) });
  }

  const single = textParts.join(' ').replace(/\s+/g, ' ').trim();
  const preview = single.length > 240 ? `${single.slice(0, 239)}…` : single;
  const fullRaw = fullParts.join('\n').trim();
  const fullText =
    fullRaw.length > FULL_TEXT_LIMIT ? `${fullRaw.slice(0, FULL_TEXT_LIMIT)}\n…` : fullRaw;
  let totalBytes = 0;
  for (const amount of classBytes.values()) totalBytes += amount;
  return { preview, fullText, calls, results, classBytes, totalBytes };
}

function toClassBytesArray(map: Map<ContextMapClassKey, number>): ContextClassBytes[] {
  const order: ContextMapClassKey[] = ['memory', 'history', 'conversation', 'results', 'runtime'];
  return order.map((key) => ({ key, bytes: map.get(key) ?? 0 })).filter((entry) => entry.bytes > 0);
}

function emptyProjection(conversationId: string): ContextProjectionView {
  return {
    conversationId,
    rawCount: 0,
    visibleCount: 0,
    activeBlockCount: 0,
    supersededBlockCount: 0,
    rawTokens: 0,
    projectedTokens: 0,
    workingState: emptyWorkingState(),
    blocks: [],
    blockStats: [],
    pieces: [],
    messages: [],
    calibration: {
      calibrated: false,
      sampleCount: 0,
    },
  };
}

export async function buildContextProjectionForConversation(
  conversationId: string
): Promise<ContextProjectionResult> {
  const registry = getSourceAuthorityRegistry();
  if (!registry) return { ok: false, error: 'Project registry is not ready' };
  const conversation = registry.conversation(conversationId);
  if (!conversation) {
    return { ok: false, error: 'Conversation not found' };
  }
  if (!conversation.sessionFile) {
    return { ok: true, projection: emptyProjection(conversationId) };
  }
  let raw: string;
  try {
    raw = await readFile(conversation.sessionFile, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { ok: true, projection: emptyProjection(conversationId) };
    }
    return { ok: false, error: 'Session history file is unavailable' };
  }
  const parsed: unknown[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      parsed.push(JSON.parse(line) as unknown);
    } catch {
      return { ok: false, error: 'Session history file is malformed' };
    }
  }
  const [header, ...rest] = parsed;
  const entries = parsePiHistoryBranch(header, rest);
  if (!entries) {
    return { ok: false, error: 'Session history file has invalid format' };
  }
  const snapshot = readContextSnapshot(entries);
  const blockById = new Map<string, (typeof snapshot.blocks)[number]>(
    snapshot.blocks.map((block) => [block.id, block])
  );
  const blockByRef = new Map<string, string>();
  const refNum = (ref: string) => Number(ref.slice(1));
  for (const block of snapshot.blocks) {
    const start = refNum(block.start_ref);
    const end = refNum(block.end_ref);
    for (const msg of snapshot.messages) {
      const n = refNum(msg.ref);
      if (n >= start && n <= end) {
        blockByRef.set(msg.ref, block.id);
      }
    }
  }

  // First pass: extract per-message bytes, tokens, and call/result links.
  const firstSeenBlock = new Set<string>();
  const detailsList = snapshot.messages.map((msg) => extractMessageDetails(msg.message));
  const messages: ContextProjectionMessageRow[] = snapshot.messages.map((msg, idx) => {
    const details = detailsList[idx];
    const blockId = blockByRef.get(msg.ref);
    let summaryBefore = false;
    if (blockId && !firstSeenBlock.has(blockId)) {
      firstSeenBlock.add(blockId);
      summaryBefore = true;
    }
    const rawTokens = estimateTokens(details.totalBytes);
    const projectedTokens = msg.archived ? 0 : rawTokens;
    return {
      ref: msg.ref,
      role: msg.message.role,
      realUser: Boolean(msg.realUser),
      archived: msg.archived,
      ...(blockId ? { blockId } : {}),
      preview: details.preview,
      ...(details.fullText ? { fullText: details.fullText } : {}),
      ...(details.calls.length > 0 ? { calls: details.calls } : {}),
      ...(details.results.length > 0 ? { results: details.results } : {}),
      ...(summaryBefore ? { summaryBefore: true } : {}),
      rawTokens,
      projectedTokens,
      ...(Number.isFinite(msg.timestamp) ? { timestamp: msg.timestamp } : {}),
    };
  });

  // Second pass: partition into contiguous pieces for the dual-track visualizer.
  const pieces: ContextProjectionPiece[] = [];
  const blockSummaryEmitted = new Set<string>();
  let idx = 0;
  while (idx < messages.length) {
    const startBlockId = messages[idx].blockId ?? null;
    const startIndex = idx;
    if (startBlockId !== null) {
      while (idx + 1 < messages.length && (messages[idx + 1].blockId ?? null) === startBlockId) {
        idx += 1;
      }
    } else {
      while (idx + 1 < messages.length) {
        const next = messages[idx + 1];
        if ((next.blockId ?? null) !== null) break;
        if (next.realUser && next.role === 'user') break;
        idx += 1;
      }
    }
    const endIndex = idx;
    const rawMap = new Map<ContextMapClassKey, number>();
    const projMap = new Map<ContextMapClassKey, number>();
    let rawTokens = 0;
    let projectedTokens = 0;
    for (let i = startIndex; i <= endIndex; i += 1) {
      rawTokens += messages[i].rawTokens;
      for (const [key, bytes] of detailsList[i].classBytes) {
        rawMap.set(key, (rawMap.get(key) ?? 0) + bytes);
        if (!messages[i].archived) {
          projMap.set(key, (projMap.get(key) ?? 0) + bytes);
        }
      }
      if (!messages[i].archived) {
        projectedTokens += messages[i].projectedTokens;
      }
    }
    let hasSummary = false;
    if (startBlockId !== null && !blockSummaryEmitted.has(startBlockId)) {
      const block = blockById.get(startBlockId);
      if (block) {
        blockSummaryEmitted.add(startBlockId);
        hasSummary = true;
        const summaryBytes = byteLength(block.summary);
        projectedTokens += estimateTokens(summaryBytes);
        projMap.set('history', (projMap.get('history') ?? 0) + summaryBytes);
      }
    }
    pieces.push({
      index: pieces.length,
      startIndex,
      endIndex,
      startRef: messages[startIndex].ref,
      endRef: messages[endIndex].ref,
      blockId: startBlockId,
      hasSummary,
      rawTokens,
      projectedTokens,
      rawClasses: toClassBytesArray(rawMap),
      projectedClasses: toClassBytesArray(projMap),
      messageCount: endIndex - startIndex + 1,
    });
    idx += 1;
  }

  const supersededIds = new Set<string>();
  for (const block of snapshot.allBlocks) {
    for (const oldId of block.supersedes) supersededIds.add(oldId);
  }
  const blockStats: ContextProjectionBlockStat[] = snapshot.allBlocks.map((block) => {
    const start = refNum(block.start_ref);
    const end = refNum(block.end_ref);
    let rawTokens = 0;
    let messageCount = 0;
    for (const msg of messages) {
      const n = refNum(msg.ref);
      if (n >= start && n <= end) {
        rawTokens += msg.rawTokens;
        messageCount += 1;
      }
    }
    const pieceIndices = pieces
      .filter((piece) => piece.blockId === block.id)
      .map((piece) => piece.index);
    return {
      blockId: block.id,
      rawTokens,
      summaryTokens: estimateTokens(byteLength(block.summary)),
      messageCount,
      pieceIndices,
      superseded: supersededIds.has(block.id),
    };
  });

  const totalRawTokens = pieces.reduce((sum, piece) => sum + piece.rawTokens, 0);
  const totalProjectedTokens = pieces.reduce((sum, piece) => sum + piece.projectedTokens, 0);

  const samples = snapshot.budget.samples;
  const lastSample = samples.at(-1);
  const projection: ContextProjectionView = {
    conversationId,
    rawCount: snapshot.messages.length,
    visibleCount: snapshot.messages.filter((m) => !m.archived).length,
    activeBlockCount: snapshot.blocks.length,
    supersededBlockCount: Math.max(0, snapshot.allBlocks.length - snapshot.blocks.length),
    rawTokens: totalRawTokens,
    projectedTokens: totalProjectedTokens,
    workingState: snapshot.working,
    blocks: snapshot.blocks,
    blockStats,
    pieces,
    messages,
    calibration: {
      calibrated: samples.length > 0,
      sampleCount: samples.length,
      ...(lastSample ? { lastActual: lastSample.actual, lastLocal: lastSample.local } : {}),
    },
  };
  return { ok: true, projection };
}

function parseConversationId(input: unknown): string | null {
  if (!isRecord(input) || typeof input.conversationId !== 'string') return null;
  const id = input.conversationId.trim();
  return id.length > 0 && id.length <= 256 ? id : null;
}

export function registerContextEngineHandlers(): void {
  ipcMain.handle(
    IPC_CHANNELS.CONTEXT_REPORT,
    async (event, input: unknown): Promise<ContextProjectionResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      const id = parseConversationId(input);
      if (!id) return { ok: false, error: 'invalid conversationId' };
      return buildContextProjectionForConversation(id);
    }
  );
  ipcMain.handle(
    IPC_CHANNELS.CONTEXT_PROJECTION,
    async (event, input: unknown): Promise<ContextProjectionResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      const id = parseConversationId(input);
      if (!id) return { ok: false, error: 'invalid conversationId' };
      return buildContextProjectionForConversation(id);
    }
  );
}
