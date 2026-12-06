import type { CatalogEntry, ProjectEntry } from '@shared/remoteData';
import type { PairCatalogPayload } from '@shared/types/pair';
import { identifier, record } from '../pairPolicy';

type Provider = PairCatalogPayload['providers'][number];
let catalog: CatalogEntry[] = [];
let projects: ProjectEntry[] = [];
let providers: Provider[] = [];
let projectPaths: { id: string; path: string }[] = [];
type Appearance = Pick<
  PairCatalogPayload,
  | 'theme'
  | 'terminalFontFamily'
  | 'compactReadOnlyTools'
  | 'expandLiveEdits'
  | 'expandLiveReasoning'
  | 'autoCollapseTurns'
  | 'collapseCompletedActivity'
  | 'pinUnfinishedTodos'
>;
let appearance: Appearance = { theme: 'system' };
let pinnedOrder: string[] = [];
let projectGroups: NonNullable<PairCatalogPayload['projectGroups']> = [];
const listeners = new Set<() => void>();
const unpublishedSessions = new Set<string>();

function catalogEntry(value: unknown): CatalogEntry {
  const v = record(value);
  if (
    !v ||
    !identifier(v.id) ||
    !identifier(v.projectId) ||
    typeof v.title !== 'string' ||
    typeof v.projectName !== 'string' ||
    typeof v.status !== 'string'
  )
    throw new Error('invalid catalog entry');
  const entry: CatalogEntry = {
    id: v.id,
    projectId: v.projectId,
    title: v.title,
    projectName: v.projectName,
    status: v.status,
  };
  for (const key of ['parentId', 'providerId', 'modelId', 'thinkingLevel'] as const) {
    if (v[key] !== undefined) {
      if (typeof v[key] !== 'string') throw new Error(`invalid ${key}`);
      entry[key] = v[key];
    }
  }
  for (const key of ['unread', 'muted', 'reasoningEnabled', 'pinned', 'archived'] as const) {
    if (v[key] !== undefined) {
      if (typeof v[key] !== 'boolean') throw new Error(`invalid ${key}`);
      entry[key] = v[key];
    }
  }
  for (const key of ['pendingAskCount', 'pendingApprovalCount', 'updatedAt'] as const) {
    if (v[key] !== undefined) {
      if (typeof v[key] !== 'number' || !Number.isFinite(v[key]) || v[key] < 0)
        throw new Error(`invalid ${key}`);
      entry[key] = v[key];
    }
  }
  if (v.queued !== undefined) {
    if (!Array.isArray(v.queued)) throw new Error('invalid queue');
    entry.queued = v.queued.map((item: unknown) => {
      const q = record(item);
      if (
        !q ||
        !identifier(q.id) ||
        typeof q.text !== 'string' ||
        (q.hasImages !== undefined && typeof q.hasImages !== 'boolean')
      )
        throw new Error('invalid queue entry');
      return {
        id: q.id,
        text: q.text,
        ...(typeof q.hasImages === 'boolean' ? { hasImages: q.hasImages } : {}),
      };
    });
  }
  if (v.goal !== undefined) {
    const g = record(v.goal);
    if (
      !g ||
      typeof g.text !== 'string' ||
      (g.status !== 'active' &&
        g.status !== 'paused' &&
        g.status !== 'completed' &&
        g.status !== 'blocked' &&
        g.status !== 'waiting') ||
      typeof g.autoTurns !== 'number' ||
      !Number.isSafeInteger(g.autoTurns) ||
      g.autoTurns < 0 ||
      (g.note !== undefined && typeof g.note !== 'string')
    )
      throw new Error('invalid goal');
    entry.goal = {
      text: g.text,
      status: g.status,
      autoTurns: g.autoTurns,
      ...(typeof g.note === 'string' ? { note: g.note } : {}),
    };
  }
  if (v.slashCommands !== undefined) {
    if (!Array.isArray(v.slashCommands)) throw new Error('invalid slash commands');
    entry.slashCommands = v.slashCommands.map((item: unknown) => {
      const c = record(item);
      if (!c || typeof c.name !== 'string' || typeof c.description !== 'string')
        throw new Error('invalid command');
      return { name: c.name, description: c.description };
    });
  }
  if (v.context !== undefined) {
    const c = record(v.context);
    if (
      !c ||
      typeof c.used !== 'number' ||
      !Number.isFinite(c.used) ||
      c.used < 0 ||
      (c.window !== undefined &&
        (typeof c.window !== 'number' || !Number.isFinite(c.window) || c.window <= 0))
    )
      throw new Error('invalid context');
    entry.context = { used: c.used, ...(typeof c.window === 'number' ? { window: c.window } : {}) };
  }
  if (v.usageTotals !== undefined) {
    const u = record(v.usageTotals);
    if (
      !u ||
      typeof u.inputTokens !== 'number' ||
      !Number.isFinite(u.inputTokens) ||
      u.inputTokens < 0 ||
      typeof u.outputTokens !== 'number' ||
      !Number.isFinite(u.outputTokens) ||
      u.outputTokens < 0
    )
      throw new Error('invalid usage');
    entry.usageTotals = { inputTokens: u.inputTokens, outputTokens: u.outputTokens };
    for (const key of ['cacheHitPercent', 'ttftAvgMs', 'tokensPerSecond'] as const) {
      if (u[key] !== undefined) {
        if (typeof u[key] !== 'number' || !Number.isFinite(u[key]) || u[key] < 0)
          throw new Error('invalid usage');
        entry.usageTotals[key] = u[key];
      }
    }
  }
  return entry;
}

/** Renderer can publish projections, not credentials. Rebuild every allowed field before retaining it. */
export function updateRemoteCatalog(payload: unknown): void {
  const v = record(payload);
  if (
    !v ||
    !Array.isArray(v.catalog) ||
    !Array.isArray(v.projects) ||
    !Array.isArray(v.providers) ||
    !Array.isArray(v.projectPaths)
  )
    throw new Error('invalid catalog payload');
  if (v.catalog.length > 10000 || v.projects.length > 10000 || v.providers.length > 1000)
    throw new Error('catalog too large');
  const nextCatalog = v.catalog.map(catalogEntry);
  const nextProjects: ProjectEntry[] = v.projects.map((item: unknown) => {
    const p = record(item);
    if (!p || !identifier(p.id) || typeof p.name !== 'string' || typeof p.path !== 'string')
      throw new Error('invalid project');
    return {
      id: p.id,
      name: p.name,
      path: p.path,
      ...(typeof p.alias === 'string' ? { alias: p.alias } : {}),
      ...(p.kind === 'local' || p.kind === 'ssh' ? { kind: p.kind } : {}),
      ...(typeof p.sshConnectionName === 'string'
        ? { sshConnectionName: p.sshConnectionName }
        : {}),
      ...(typeof p.sshHost === 'string' ? { sshHost: p.sshHost } : {}),
      ...(p.archived === true ? { archived: true as const } : {}),
      ...(typeof p.groupId === 'string' ? { groupId: p.groupId } : {}),
    };
  });
  const nextProviders: Provider[] = v.providers.map((item: unknown) => {
    const p = record(item);
    if (!p || !identifier(p.id) || typeof p.name !== 'string' || !Array.isArray(p.models))
      throw new Error('invalid provider');
    return {
      id: p.id,
      name: p.name,
      models: p.models.map((item: unknown) => {
        const m = record(item);
        if (!m || !identifier(m.id)) throw new Error('invalid model');
        return { id: m.id, ...(typeof m.label === 'string' ? { label: m.label } : {}) };
      }),
    };
  });
  const nextPaths = v.projectPaths.map((item: unknown) => {
    const p = record(item);
    if (!p || !identifier(p.id) || typeof p.path !== 'string' || !p.path)
      throw new Error('invalid project path');
    return { id: p.id, path: p.path };
  });
  if (
    v.theme !== 'light' &&
    v.theme !== 'dark' &&
    v.theme !== 'system' &&
    v.theme !== 'sync-terminal'
  )
    throw new Error('invalid theme');
  const nextAppearance: Appearance = { theme: v.theme };
  if (v.terminalFontFamily !== undefined) {
    if (typeof v.terminalFontFamily !== 'string') throw new Error('invalid font');
    nextAppearance.terminalFontFamily = v.terminalFontFamily;
  }
  for (const key of [
    'compactReadOnlyTools',
    'expandLiveEdits',
    'expandLiveReasoning',
    'autoCollapseTurns',
    'collapseCompletedActivity',
    'pinUnfinishedTodos',
  ] as const) {
    if (v[key] !== undefined) {
      if (typeof v[key] !== 'boolean') throw new Error(`invalid ${key}`);
      nextAppearance[key] = v[key];
    }
  }
  if (
    v.pinnedOrder !== undefined &&
    (!Array.isArray(v.pinnedOrder) || !v.pinnedOrder.every((item: unknown) => identifier(item)))
  )
    throw new Error('invalid pinned order');
  const nextPinnedOrder: string[] = [];
  if (Array.isArray(v.pinnedOrder))
    for (const item of v.pinnedOrder) if (identifier(item)) nextPinnedOrder.push(item);
  if (v.projectGroups !== undefined && !Array.isArray(v.projectGroups))
    throw new Error('invalid project groups');
  const nextGroups = (Array.isArray(v.projectGroups) ? v.projectGroups : []).map(
    (item: unknown) => {
      const g = record(item);
      if (
        !g ||
        !identifier(g.id) ||
        typeof g.name !== 'string' ||
        typeof g.order !== 'number' ||
        !Number.isFinite(g.order)
      )
        throw new Error('invalid project group');
      return {
        id: g.id,
        name: g.name,
        order: g.order,
        ...(typeof g.emoji === 'string' ? { emoji: g.emoji } : {}),
        ...(typeof g.color === 'string' ? { color: g.color } : {}),
      };
    }
  );
  catalog = nextCatalog;
  projects = nextProjects;
  projectPaths = nextPaths;
  appearance = nextAppearance;
  pinnedOrder = nextPinnedOrder;
  projectGroups = nextGroups;
  if (v.providersSettled !== false) providers = nextProviders;
  changed();
}

function changed(): void {
  for (const listener of listeners) listener();
}
export function onRemoteCatalogChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function getPairCatalog(): CatalogEntry[] {
  return structuredClone(publishedCatalog());
}
function publishedCatalog(): CatalogEntry[] {
  return catalog.filter((entry) => !unpublishedSessions.has(entry.id));
}
/** Hold the new row out of both routing and broadcasts until Main commits creation. */
export function stageRemoteSession(sessionId: string): void {
  unpublishedSessions.add(sessionId);
}
export function hasRemoteSessionProjection(sessionId: string): boolean {
  return catalog.some((entry) => entry.id === sessionId);
}
export function finishRemoteSessionStage(sessionId: string, keep: boolean): void {
  if (!keep) catalog = catalog.filter((entry) => entry.id !== sessionId);
  unpublishedSessions.delete(sessionId);
  changed();
}
export function getPairProjects(): ProjectEntry[] {
  return structuredClone(projects);
}
export function getRemoteWhitelist() {
  return structuredClone({
    projects: projectPaths.filter((p) =>
      projects.some((project) => project.id === p.id && project.kind !== 'ssh')
    ),
    providers,
  });
}
export function mutatePairCatalog(mutate: (entries: CatalogEntry[]) => CatalogEntry[]): void {
  catalog = mutate(structuredClone(catalog)).map(catalogEntry);
  changed();
}
export function remoteCatalogSnapshot() {
  return structuredClone({
    catalog: publishedCatalog(),
    projects: projects.map(({ path: _path, ...p }) => p),
    providers,
    pinnedOrder,
    projectGroups,
    ...appearance,
  });
}
