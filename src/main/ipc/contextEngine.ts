import { readFile } from 'node:fs/promises';
import type {
  ContextProjectionMessageRow,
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function previewText(message: unknown): string {
  if (!isRecord(message)) return '';
  const content = message.content;
  let text = '';
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .map((block) => {
        if (!isRecord(block)) return '';
        if (block.type === 'text' && typeof block.text === 'string') return block.text;
        if (block.type === 'toolCall' && typeof block.name === 'string')
          return `[tool:${block.name}]`;
        return '';
      })
      .filter(Boolean)
      .join(' ');
  }
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length > 240 ? `${single.slice(0, 239)}…` : single;
}

export async function buildContextProjectionForConversation(
  conversationId: string
): Promise<ContextProjectionResult> {
  const registry = getSourceAuthorityRegistry();
  if (!registry) return { ok: false, error: 'Project registry is not ready' };
  const conversation = registry.conversation(conversationId);
  if (!conversation?.sessionFile) {
    return { ok: false, error: 'Conversation not found' };
  }
  let raw: string;
  try {
    raw = await readFile(conversation.sessionFile, 'utf8');
  } catch {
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
  const messages: ContextProjectionMessageRow[] = snapshot.messages.map((msg) => ({
    ref: msg.ref,
    role: msg.message.role,
    realUser: Boolean(msg.realUser),
    archived: msg.archived,
    ...(blockByRef.has(msg.ref) ? { blockId: blockByRef.get(msg.ref) } : {}),
    preview: previewText(msg.message),
    ...(Number.isFinite(msg.timestamp) ? { timestamp: msg.timestamp } : {}),
  }));
  const samples = snapshot.budget.samples;
  const lastSample = samples.at(-1);
  const projection: ContextProjectionView = {
    conversationId,
    rawCount: snapshot.messages.length,
    visibleCount: snapshot.messages.filter((m) => !m.archived).length,
    activeBlockCount: snapshot.blocks.length,
    supersededBlockCount: Math.max(0, snapshot.allBlocks.length - snapshot.blocks.length),
    workingState: snapshot.working,
    blocks: snapshot.blocks,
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
