import { parseObjectRef } from '@shared/contextEngine/refs';
import type {
  MemoryCreateRequest,
  MemoryListResult,
  MemoryMutationResult,
  MemoryShowResult,
  MemoryWikiPageResult,
  MemoryWikiVersionSummary,
  MemoryWikiVersionsResult,
} from '@shared/contextMemoryIpc';
import type { Kind, Scope } from '@shared/memory/types';
import { IPC_CHANNELS } from '@shared/types';
import { ipcMain } from 'electron';
import { getMemoryHost, setMemoryChangedListener } from '../services/agentHost';
import { sendToAllWindows } from '../windows/createAppWindow';
import { isMainWebContents } from '../windows/MainWindow';
import { isSettingsWebContents } from '../windows/SettingsWindow';

const SCOPES: readonly Scope[] = ['global', 'project'];
const KINDS: readonly Kind[] = ['note', 'user_rule', 'proposal', 'lesson', 'fact', 'procedure'];

const authorized = (senderId: number) =>
  isMainWebContents(senderId) || isSettingsWebContents(senderId);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseScope(value: unknown): Scope | null {
  return typeof value === 'string' && (SCOPES as readonly string[]).includes(value)
    ? (value as Scope)
    : null;
}

function parseKind(value: unknown): Kind | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === 'string' && (KINDS as readonly string[]).includes(value)
    ? (value as Kind)
    : null;
}

function parseProjectId(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 256 ? trimmed : null;
}

const CREATE_FIELDS = new Set([
  'scope',
  'projectId',
  'kind',
  'title',
  'body',
  'audience',
  'applies',
]);

function parseCreate(input: unknown): MemoryCreateRequest | null {
  if (!isRecord(input) || Object.keys(input).some((key) => !CREATE_FIELDS.has(key))) return null;
  const { scope, kind, title, body, audience, applies } = input;
  const projectId = parseProjectId(input.projectId);
  if (
    (scope !== 'global' && scope !== 'project') ||
    (scope === 'project' ? !projectId : projectId !== undefined) ||
    (kind !== 'user_rule' && kind !== 'note') ||
    typeof title !== 'string' ||
    !title.trim() ||
    typeof body !== 'string' ||
    !body.trim() ||
    (audience !== undefined &&
      audience !== 'main' &&
      audience !== 'worker' &&
      audience !== 'both') ||
    (applies !== undefined && typeof applies !== 'string') ||
    (kind === 'note' && (scope !== 'project' || audience !== undefined || applies !== undefined))
  )
    return null;
  return { scope, projectId: projectId ?? undefined, kind, title, body, audience, applies };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function resolveScope(scope: Scope, projectId?: string) {
  const host = await getMemoryHost();
  if (scope === 'global') return { host, projectKey: undefined };
  if (!projectId) throw new Error('projectId is required for project scope');
  const { projectKey } = host.project(projectId);
  return { host, projectKey };
}

export function registerMemoryHandlers(): void {
  setMemoryChangedListener((projectKey) => {
    sendToAllWindows(IPC_CHANNELS.MEMORY_CHANGED, { projectKey });
  });

  ipcMain.handle(
    IPC_CHANNELS.MEMORY_CREATE,
    async (event, input: unknown): Promise<MemoryMutationResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      const request = parseCreate(input);
      if (!request) return { ok: false, error: 'invalid arguments' };
      const { projectId, ...draft } = request;
      try {
        const { host, projectKey } = await resolveScope(draft.scope, projectId);
        const receipt = await host.memory.createManual({ ...draft, projectKey });
        sendToAllWindows(IPC_CHANNELS.MEMORY_CHANGED, { projectKey: projectKey ?? 'global' });
        return { ok: true, ref: receipt.ref, state: receipt.state };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.MEMORY_LIST,
    async (event, input: unknown): Promise<MemoryListResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      if (!isRecord(input)) return { ok: false, error: 'invalid request' };
      const scope = parseScope(input.scope);
      const projectId = parseProjectId(input.projectId);
      const kind = parseKind(input.kind);
      if (!scope || projectId === null || kind === null) {
        return { ok: false, error: 'invalid arguments' };
      }
      try {
        const { host, projectKey } = await resolveScope(scope, projectId);
        const all = await host.memory.list(scope, projectKey);
        const entries = kind ? all.filter((item) => item.entry.kind === kind) : all;
        const wiki = await host.memory.readWikiVersion(scope, projectKey).catch(() => undefined);
        return { ok: true, entries, digestedIds: Object.keys(wiki?.consumed ?? {}) };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.MEMORY_SHOW,
    async (event, input: unknown): Promise<MemoryShowResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      if (!isRecord(input) || typeof input.ref !== 'string' || !input.ref.trim()) {
        return { ok: false, error: 'invalid ref' };
      }
      try {
        const parsed = parseObjectRef(input.ref);
        if (parsed.kind !== 'memory' && parsed.kind !== 'wiki') {
          return { ok: false, error: 'expected memory or wiki reference' };
        }
        const host = await getMemoryHost();
        const item = await host.memory.preciseRead(input.ref);
        return { ok: true, item };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.MEMORY_SEARCH,
    async (event, input: unknown): Promise<MemoryListResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      if (!isRecord(input) || typeof input.query !== 'string') {
        return { ok: false, error: 'invalid request' };
      }
      const scope = parseScope(input.scope);
      const projectId = parseProjectId(input.projectId);
      if (!scope || projectId === null) return { ok: false, error: 'invalid arguments' };
      const q = input.query.trim().toLowerCase();
      try {
        const { host, projectKey } = await resolveScope(scope, projectId);
        const all = await host.memory.list(scope, projectKey);
        const entries = q
          ? all.filter((item) => {
              const hay =
                `${item.entry.title}\n${item.entry.body}\n${item.entry.quote ?? ''}\n${item.entry.applies ?? ''}\n${item.ref}`.toLowerCase();
              return hay.includes(q);
            })
          : all;
        const wiki = await host.memory.readWikiVersion(scope, projectKey).catch(() => undefined);
        return { ok: true, entries, digestedIds: Object.keys(wiki?.consumed ?? {}) };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.MEMORY_WIKI_VERSIONS,
    async (event, input: unknown): Promise<MemoryWikiVersionsResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      if (!isRecord(input)) return { ok: false, error: 'invalid request' };
      const scope = parseScope(input.scope);
      const projectId = parseProjectId(input.projectId);
      if (!scope || projectId === null) return { ok: false, error: 'invalid arguments' };
      try {
        const { host, projectKey } = await resolveScope(scope, projectId);
        const versions: MemoryWikiVersionSummary[] = [];
        let meta = await host.memory.readWikiMeta(scope, projectKey);
        const current = meta?.version;
        const seen = new Set<number>();
        while (meta && !seen.has(meta.version) && versions.length < 100) {
          seen.add(meta.version);
          const wiki = await host.memory.readWikiVersion(scope, projectKey, meta.version);
          if (wiki) {
            versions.push({
              meta: wiki.meta,
              consumedCount: Object.keys(wiki.consumed).length,
              pages: wiki.pages.map((page) => ({
                ref: page.ref,
                slug: page.slug,
                title: page.header.title,
                summary: page.header.summary,
                listed: page.header.listed,
                sources: page.header.sources,
              })),
            });
          }
          meta = meta.base
            ? await host.memory.readWikiMeta(scope, projectKey, meta.base)
            : undefined;
        }
        return { ok: true, current, versions };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.MEMORY_WIKI_PAGE,
    async (event, input: unknown): Promise<MemoryWikiPageResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      if (!isRecord(input) || typeof input.ref !== 'string' || !input.ref.trim()) {
        return { ok: false, error: 'invalid ref' };
      }
      const version =
        input.version === undefined
          ? undefined
          : typeof input.version === 'number' &&
              Number.isSafeInteger(input.version) &&
              input.version >= 1
            ? input.version
            : null;
      if (version === null) return { ok: false, error: 'invalid version' };
      try {
        const host = await getMemoryHost();
        const page = await host.memory.readWikiPage(input.ref, version);
        return { ok: true, page };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.MEMORY_REVOKE,
    async (event, input: unknown): Promise<MemoryMutationResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      if (!isRecord(input) || typeof input.id !== 'string' || !input.id.trim()) {
        return { ok: false, error: 'invalid arguments' };
      }
      const scope = parseScope(input.scope);
      const projectId = parseProjectId(input.projectId);
      if (!scope || projectId === null) return { ok: false, error: 'invalid arguments' };
      try {
        const { host, projectKey } = await resolveScope(scope, projectId);
        const receipt = await host.memory.revoke(scope, projectKey, input.id.trim());
        sendToAllWindows(IPC_CHANNELS.MEMORY_CHANGED, { projectKey: projectKey ?? 'global' });
        return { ok: true, ref: receipt.ref, state: receipt.state };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.MEMORY_DECIDE,
    async (event, input: unknown): Promise<MemoryMutationResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      if (
        !isRecord(input) ||
        typeof input.id !== 'string' ||
        !input.id.trim() ||
        typeof input.accept !== 'boolean'
      ) {
        return { ok: false, error: 'invalid arguments' };
      }
      const scope = parseScope(input.scope);
      const projectId = parseProjectId(input.projectId);
      if (!scope || projectId === null) return { ok: false, error: 'invalid arguments' };
      try {
        const { host, projectKey } = await resolveScope(scope, projectId);
        const result = await host.memory.decide(scope, projectKey, input.id.trim(), input.accept);
        sendToAllWindows(IPC_CHANNELS.MEMORY_CHANGED, { projectKey: projectKey ?? 'global' });
        return {
          ok: true,
          ref: result.proposal_ref,
          state: result.accepted ? 'accepted' : 'rejected',
          ...(result.lesson_ref ? { lessonRef: result.lesson_ref } : {}),
        };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
  );
}
