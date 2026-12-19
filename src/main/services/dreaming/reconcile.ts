import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type DreamConfig,
  type DreamState,
  parseDreamConfig,
  parseDreamState,
  parseRunManifest,
  type RunManifest,
} from '@shared/memory/dreamPolicy';
import type { PublishToml, Scope } from '@shared/memory/types';
import { parse, stringify } from 'smol-toml';
import { atomicWriteText, dreamStateDir } from './workspace';

const stateLocks = new Map<string, Promise<unknown>>();

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

async function withDirLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const prev = stateLocks.get(dir) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  stateLocks.set(
    dir,
    prev.then(() => current)
  );
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (stateLocks.get(dir) === current) stateLocks.delete(dir);
  }
}

export async function loadDreamConfig(dir: string): Promise<DreamConfig> {
  try {
    const raw = await readFile(path.join(dir, 'config.toml'), 'utf8');
    return parseDreamConfig(parse(raw));
  } catch (error) {
    if (isNotFound(error)) return { strategy: 'off' };
    throw error;
  }
}

export async function saveDreamConfig(dir: string, config: DreamConfig): Promise<void> {
  const validated = parseDreamConfig(config);
  await atomicWriteText(path.join(dir, 'config.toml'), `${stringify(validated)}\n`);
}

export async function loadDreamState(dir: string): Promise<DreamState> {
  try {
    const raw = await readFile(path.join(dir, 'state.json'), 'utf8');
    return parseDreamState(JSON.parse(raw) as unknown);
  } catch (error) {
    if (isNotFound(error)) return { pending: { manual: false, auto: false } };
    throw error;
  }
}

export async function updateDreamState(
  dir: string,
  apply: (state: DreamState) => void
): Promise<DreamState> {
  return withDirLock(dir, async () => {
    const state = await loadDreamState(dir);
    apply(state);
    const validated = parseDreamState(state);
    await atomicWriteText(path.join(dir, 'state.json'), `${JSON.stringify(validated, null, 2)}\n`);
    return validated;
  });
}

export function formalManifestDir(userData: string, projectKey: string, runId: string): string {
  return path.join(dreamStateDir(userData, projectKey), 'runs', runId);
}

export async function loadRunManifest(dir: string): Promise<RunManifest> {
  const raw = await readFile(path.join(dir, 'manifest.toml'), 'utf8');
  return parseRunManifest(parse(raw));
}

export async function saveRunManifest(dir: string, manifest: RunManifest): Promise<void> {
  const validated = parseRunManifest(manifest);
  await atomicWriteText(path.join(dir, 'manifest.toml'), `${stringify(validated)}\n`);
}

export interface ReconcileDeps {
  userData: string;
  liveRuns: ReadonlyMap<string, string>;
  wikiRunCommitted: (
    scope: Scope,
    projectKey: string | undefined,
    runId: string
  ) => Promise<PublishToml | undefined>;
  now?: () => Date;
}

export interface ReconcileResult {
  changed: boolean;
  blocked: boolean;
  error?: string;
}

/**
 * Reconcile an in-flight `state.running` record against the immutable wiki version chain.
 * - Live runs owned by this process are untouched.
 * - Corrupt/unreadable wiki chains leave `state.running` intact (fail-closed).
 * - Committed runs mark `published` (and restore cooldown for auto runs).
 * - Interrupted runs mark `no_publish` and re-arm the exact trigger bit they consumed.
 */
export async function reconcileProjectDream(
  deps: ReconcileDeps,
  projectKey: string
): Promise<ReconcileResult> {
  const dir = dreamStateDir(deps.userData, projectKey);
  const state = await loadDreamState(dir);
  const inFlight = state.running;
  if (!inFlight) return { changed: false, blocked: false };

  if (deps.liveRuns.get(projectKey) === inFlight.run_id) {
    return { changed: false, blocked: false };
  }

  let committed: PublishToml | undefined;
  try {
    committed = await deps.wikiRunCommitted('project', projectKey, inFlight.run_id);
  } catch (error) {
    return {
      changed: false,
      blocked: true,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const nowIso = (deps.now ?? (() => new Date()))().toISOString();
  let changed = false;
  await updateDreamState(dir, (current) => {
    if (current.running?.run_id !== inFlight.run_id) return;
    current.running = undefined;
    if (committed) {
      current.last_result = { kind: 'published', version: committed.version };
      if (!inFlight.manual) current.last_auto_finished = nowIso;
    } else {
      current.last_result = {
        kind: 'no_publish',
        detail: 'interrupted before the wiki committed',
      };
      if (inFlight.manual) current.pending.manual = true;
      else current.pending.auto = true;
    }
    changed = true;
  });

  return { changed, blocked: false };
}
