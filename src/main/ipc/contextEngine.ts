import { readFile } from 'node:fs/promises';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { ContextProjectionResult, ContextReportResult } from '@shared/contextMemoryIpc';
import { IPC_CHANNELS } from '@shared/types';
import { ipcMain } from 'electron';
import { parsePiHistoryBranch } from '../services/childHistory';
import { buildContextProjection } from '../services/contextProjection';
import { buildContextReport } from '../services/contextReport';
import { isMainWebContents } from '../windows/MainWindow';
import { isSettingsWebContents } from '../windows/SettingsWindow';
import { getSourceAuthorityRegistry } from './agent';

const authorized = (senderId: number) =>
  isMainWebContents(senderId) || isSettingsWebContents(senderId);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function readContextBranch(
  conversationId: string
): Promise<{ ok: true; entries: SessionEntry[] } | { ok: false; error: string }> {
  const registry = getSourceAuthorityRegistry();
  if (!registry) return { ok: false, error: 'Project registry is not ready' };
  const conversation = registry.conversation(conversationId);
  if (!conversation) {
    return { ok: false, error: 'Conversation not found' };
  }
  if (!conversation.sessionFile) {
    return { ok: true, entries: [] };
  }
  let raw: string;
  try {
    raw = await readFile(conversation.sessionFile, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { ok: true, entries: [] };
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
  return { ok: true, entries };
}

export async function buildContextProjectionForConversation(
  conversationId: string
): Promise<ContextProjectionResult> {
  const branch = await readContextBranch(conversationId);
  if (!branch.ok) return branch;
  try {
    return { ok: true, projection: buildContextProjection(conversationId, branch.entries) };
  } catch {
    return { ok: false, error: 'Session history file is malformed' };
  }
}

function parseConversationId(input: unknown): string | null {
  if (!isRecord(input) || typeof input.conversationId !== 'string') return null;
  const id = input.conversationId.trim();
  return id.length > 0 && id.length <= 256 ? id : null;
}

export function registerContextEngineHandlers(): void {
  ipcMain.handle(
    IPC_CHANNELS.CONTEXT_REPORT,
    async (event, input: unknown): Promise<ContextReportResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      const id = parseConversationId(input);
      if (!id) return { ok: false, error: 'invalid conversationId' };
      const branch = await readContextBranch(id);
      if (!branch.ok) return branch;
      try {
        return buildContextReport(id, branch.entries);
      } catch {
        return { ok: false, error: 'Session history file is malformed' };
      }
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
