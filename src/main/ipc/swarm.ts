import type {
  ResumeMode,
  SwarmActionResult,
  SwarmGetViewResult,
  SwarmLandingDiffResult,
  SwarmReadEarlierResult,
  SwarmReadPostsResult,
  SwarmRendererEvent,
} from '@shared/swarm';
import { IPC_CHANNELS } from '@shared/types/ipc';
import { ipcMain } from 'electron';
import type { SwarmEndDecision, SwarmService } from '../services/swarmService';
import { sendToAllWindows } from '../windows/createAppWindow';
import { isMainWebContents } from '../windows/MainWindow';

let swarmService: SwarmService | null = null;

export function bindSwarmService(service: SwarmService | null): void {
  swarmService = service;
}

export function getSwarmService(): SwarmService | null {
  return swarmService;
}

export function broadcastSwarmEvent(event: SwarmRendererEvent): void {
  sendToAllWindows(IPC_CHANNELS.SWARM_EVENT, event);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseRootConversationId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.length > 200 ||
    trimmed.includes('::cw-') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes('\0')
  ) {
    return null;
  }
  return trimmed;
}

function parseNonEmptyId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || trimmed.includes('\0')) return null;
  return trimmed;
}

function parseSafeRelativePath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.replaceAll('\\', '/').trim();
  if (
    !normalized ||
    normalized.includes('\0') ||
    normalized.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalized)
  ) {
    return null;
  }
  const segments = normalized.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return null;
  return segments.join('/');
}

function parseEndDecision(value: unknown): SwarmEndDecision | undefined | null {
  if (value === undefined) return undefined;
  const record = asRecord(value);
  if (!record || typeof record.action !== 'string') return null;
  if (record.keep !== undefined) {
    const keep = asRecord(record.keep);
    const swarmId = parseNonEmptyId(keep?.swarmId);
    const seq = parsePositiveInt(keep?.seq);
    const indices = keep?.indices;
    if (
      record.action !== 'resolve-one' ||
      record.choice !== 'land' ||
      typeof record.worker !== 'string' ||
      !record.worker.trim() ||
      !swarmId ||
      !seq ||
      !Array.isArray(indices) ||
      !indices.length ||
      !indices.every((i) => Number.isSafeInteger(i) && i >= 0) ||
      new Set(indices).size !== indices.length
    )
      return null;
    return {
      action: 'resolve-one',
      worker: record.worker.trim(),
      choice: 'land',
      keep: { swarmId, seq, indices },
    };
  }
  if (record.action === 'land-all' || record.action === 'discard-all') {
    return { action: record.action };
  }
  if (
    record.action === 'resolve-one' &&
    typeof record.worker === 'string' &&
    record.worker.trim() &&
    (record.choice === 'land' || record.choice === 'discard')
  ) {
    return { action: 'resolve-one', worker: record.worker.trim(), choice: record.choice };
  }
  return null;
}

function parsePositiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

export function registerSwarmHandlers(): void {
  ipcMain.handle(
    IPC_CHANNELS.SWARM_GET_VIEW,
    async (event, conversationId: unknown): Promise<SwarmGetViewResult> => {
      if (!isMainWebContents(event.sender.id)) {
        return { ok: false, view: null, error: 'Unauthorized caller.' };
      }
      const id = parseRootConversationId(conversationId);
      if (!id || !swarmService) {
        return { ok: false, view: null, error: 'Invalid conversationId or swarm unavailable.' };
      }
      return swarmService.getView(id);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.SWARM_READ_POSTS,
    async (event, raw: unknown): Promise<SwarmReadPostsResult> => {
      if (!isMainWebContents(event.sender.id)) {
        return { ok: false, posts: [], hasMore: false, error: 'Unauthorized caller.' };
      }
      const record = asRecord(raw);
      const id = record ? parseRootConversationId(record.conversationId) : null;
      if (!record || !id || !swarmService) {
        return { ok: false, posts: [], hasMore: false, error: 'Invalid readPosts request.' };
      }
      const swarmId = record.swarmId !== undefined ? parseNonEmptyId(record.swarmId) : undefined;
      if (record.swarmId !== undefined && !swarmId) {
        return { ok: false, posts: [], hasMore: false, error: 'Invalid swarmId.' };
      }
      const afterSeq = parsePositiveInt(record.afterSeq);
      const beforeSeq = parsePositiveInt(record.beforeSeq);
      const limit = parsePositiveInt(record.limit);
      return swarmService.readPosts(id, {
        ...(swarmId ? { swarmId } : {}),
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        ...(beforeSeq !== undefined ? { beforeSeq } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.SWARM_READ_EARLIER,
    async (event, raw: unknown): Promise<SwarmReadEarlierResult> => {
      if (!isMainWebContents(event.sender.id)) {
        return { ok: false, view: null, posts: [], error: 'Unauthorized caller.' };
      }
      const record = asRecord(raw);
      const id = record ? parseRootConversationId(record.conversationId) : null;
      const swarmId = record ? parseNonEmptyId(record.swarmId) : null;
      if (!id || !swarmId || !swarmService) {
        return { ok: false, view: null, posts: [], error: 'Invalid readEarlier request.' };
      }
      return swarmService.readEarlier(id, swarmId);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.SWARM_PAUSE,
    async (event, conversationId: unknown): Promise<SwarmActionResult> => {
      if (!isMainWebContents(event.sender.id)) return { ok: false, error: 'Unauthorized caller.' };
      const id = parseRootConversationId(conversationId);
      if (!id || !swarmService) return { ok: false, error: 'Invalid pause request.' };
      return swarmService.pause(id, 'user-stop');
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.SWARM_RESUME,
    async (event, raw: unknown): Promise<SwarmActionResult> => {
      if (!isMainWebContents(event.sender.id)) return { ok: false, error: 'Unauthorized caller.' };
      const record = asRecord(raw);
      const id = record ? parseRootConversationId(record.conversationId) : null;
      if (!record || !id || !swarmService) return { ok: false, error: 'Invalid resume request.' };
      const mode: ResumeMode = record.mode === 'redirect' ? 'redirect' : 'continue';
      return swarmService.resume(id, mode);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.SWARM_END,
    async (event, raw: unknown): Promise<SwarmActionResult> => {
      if (!isMainWebContents(event.sender.id)) return { ok: false, error: 'Unauthorized caller.' };
      const record = asRecord(raw);
      const id = record ? parseRootConversationId(record.conversationId) : null;
      const decision = record ? parseEndDecision(record.decision) : null;
      if (!record || !id || decision === null || !swarmService) {
        return { ok: false, error: 'Invalid end request.' };
      }
      return swarmService.endByUser(id, decision);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.SWARM_DIRECT_MESSAGE,
    async (event, raw: unknown): Promise<SwarmActionResult> => {
      if (!isMainWebContents(event.sender.id)) return { ok: false, error: 'Unauthorized caller.' };
      const record = asRecord(raw);
      const id = record ? parseRootConversationId(record.conversationId) : null;
      const worker = record ? parseNonEmptyId(record.worker) : null;
      const text = record && typeof record.text === 'string' ? record.text : null;
      const swarmId = parseNonEmptyId(record?.swarmId);
      if (!id || !swarmId || !worker || text === null || !text.trim() || !swarmService) {
        return { ok: false, error: 'Invalid direct message request.' };
      }
      return swarmService.directMessage(id, worker, text, swarmId);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.SWARM_LAND_UNDO,
    async (event, raw: unknown): Promise<SwarmActionResult> => {
      if (!isMainWebContents(event.sender.id)) return { ok: false, error: 'Unauthorized caller.' };
      const record = asRecord(raw);
      const id = record ? parseRootConversationId(record.conversationId) : null;
      const landingId = record ? parseNonEmptyId(record.landingId) : null;
      if (!record || !id || !landingId || !swarmService) {
        return { ok: false, error: 'Invalid undo request.' };
      }
      return swarmService.undoLanding(id, landingId, record.force === true);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.SWARM_DISCARD_RESTORE,
    async (event, raw: unknown): Promise<SwarmActionResult> => {
      if (!isMainWebContents(event.sender.id)) return { ok: false, error: 'Unauthorized caller.' };
      const record = asRecord(raw);
      const id = record ? parseRootConversationId(record.conversationId) : null;
      const landingId = record ? parseNonEmptyId(record.landingId) : null;
      if (!id || !landingId || !swarmService) {
        return { ok: false, error: 'Invalid restore request.' };
      }
      return swarmService.restoreDiscard(id, landingId);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.SWARM_LANDING_DIFF,
    async (event, raw: unknown): Promise<SwarmLandingDiffResult> => {
      if (!isMainWebContents(event.sender.id)) return { ok: false, error: 'Unauthorized caller.' };
      const record = asRecord(raw);
      const id = record ? parseRootConversationId(record.conversationId) : null;
      const landingId = record ? parseNonEmptyId(record.landingId) : null;
      const relPath = record ? parseSafeRelativePath(record.relPath) : null;
      if (!id || !landingId || !relPath || !swarmService) {
        return { ok: false, error: 'Invalid landing diff request.' };
      }
      return swarmService.readLandingFileDiff(id, landingId, relPath);
    }
  );
}
