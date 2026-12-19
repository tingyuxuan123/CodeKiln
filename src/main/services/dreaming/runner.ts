import { existsSync } from 'node:fs';
import {
  computeDreamFingerprint,
  DREAM_COOLDOWN_MS,
  DREAM_SCAN_INTERVAL_MS,
  type DreamConfig,
  type DreamState,
  decideDreamTrigger,
  isValidBranchBinding,
  parseDreamConfig,
} from '@shared/memory/dreamPolicy';
import { MemoryError, type ReviewedHead } from '@shared/memory/types';
import { projectKeyForRoot } from '../memory/paths';
import type { MemoryService } from '../memory/store';
import type { SourceAuthorityRegistry } from '../sourceAuthorityRegistry';
import { type BranchCandidates, listBranchCandidates, readRefTip } from './gitInspect';
import { type PreparedDreamRun, prepareDreamRun, selectDreamNotes } from './prepareRun';
import { type PublishTarget, type PublishWikiInput, publishWikiForRun } from './publish';
import {
  loadDreamConfig,
  loadDreamState,
  reconcileProjectDream,
  saveDreamConfig,
  updateDreamState,
} from './reconcile';
import { dreamingRoot, dreamStateDir, dreamWriteScope, newDreamRunId } from './workspace';

export interface DreamSessionRequest {
  projectId: string;
  projectKey: string;
  projectRoot: string;
  dreamingRoot: string;
  runId: string;
  runDir: string;
  writeScope: string[];
  sessionId?: string;
  openingPrompt: string;
  hasSourceDiff: boolean;
  hasSourceTree: boolean;
  manifestRevision: number;
  /** Must be called before spawning/prompting a new or rotated dream session ID. */
  bindSession: (sessionId: string) => void;
}

export interface DreamSessionResult {
  sessionId: string;
  /** Error message if the turn failed or was aborted before completing. */
  error?: string;
}

export interface DreamProjectStatus {
  projectId: string;
  projectKey: string;
  isGitRepo: boolean;
  config: DreamConfig;
  state: DreamState;
  branchCandidates: BranchCandidates | null;
  runningGlobal: boolean;
  activeProjectKey?: string;
  inCooldown: boolean;
  cooldownRemainingMs: number;
}

export interface DreamRunnerOptions {
  userData: string;
  memory: MemoryService;
  registry: Pick<SourceAuthorityRegistry, 'project' | 'conversation' | 'projection'>;
  executeSession?: (request: DreamSessionRequest) => Promise<DreamSessionResult>;
  resolveSource?: (projectId: string, projectKey: string, ref: string) => Promise<unknown>;
  onChanged?: (projectKey: string, projectId?: string) => void;
  scanIntervalMs?: number;
  now?: () => Date;
}

interface ActiveDreamTarget extends PublishTarget {
  projectId: string;
  sessionId?: string;
}

function buildOpeningPrompt(
  projectKey: string,
  prepared: PreparedDreamRun,
  writeScope: string[]
): string {
  const lines = [
    `Dreaming run opened for project:${projectKey}`,
    `Run ID: ${prepared.runId}`,
    `Run directory (relative to dreaming workspace): runs/${projectKey.slice(0, 12)}/${prepared.runId}`,
    `Absolute run directory: ${prepared.runDir}`,
    `Write scope: ${writeScope.join(', ')}`,
    `Manifest revision: ${prepared.manifest.revision}`,
    `Notes to digest (${Object.keys(prepared.manifest.consume).length}): ${Object.keys(prepared.manifest.consume).sort().join(', ') || '(none)'}`,
    `Base wiki dependency notes (${Object.keys(prepared.manifest.deps).length}): ${Object.keys(prepared.manifest.deps).sort().join(', ') || '(none)'}`,
  ];
  if (prepared.manifest.head) {
    lines.push(
      `Reviewed branch head: ${prepared.manifest.head.ref} @ ${prepared.manifest.head.oid}`
    );
  }
  if (prepared.hasSourceDiff) {
    lines.push('Source changes frozen at: inputs/source.diff');
  } else if (prepared.hasSourceTree) {
    lines.push('Source tree snapshot frozen at: inputs/source.tree');
  }
  lines.push(
    '',
    'Follow sop.md in the dreaming workspace:',
    '1. Read inputs/notes/, inputs/base_pages/, and inputs/source.diff (or source.tree) if present.',
    '2. Verify details using read-only context query tools against the source project.',
    '3. Edit candidate/<slug>.md directly within your write scope.',
    '4. Call publish_wiki with consumed note IDs, manifest_revision, and a one-line secret-free summary.'
  );
  return lines.join('\n');
}

export class DreamRunner {
  private readonly liveRuns = new Map<string, string>();
  private readonly activeTargets = new Map<string, ActiveDreamTarget>();
  private readonly activeBySession = new Map<string, string>();
  private slotHeld = false;
  private activeProjectKey?: string;
  private admissionQueue: Promise<unknown> = Promise.resolve();
  private timer?: ReturnType<typeof setInterval>;
  private stopped = false;
  private readonly now: () => Date;

  constructor(private readonly options: DreamRunnerOptions) {
    this.now = options.now ?? (() => new Date());
  }

  private resolveLocalProject(projectId: string) {
    const project = this.options.registry.project(projectId);
    if (project?.state !== 'active' || (project.kind !== undefined && project.kind !== 'local')) {
      throw new MemoryError('ScopeDenied', 'A registered local project is required');
    }
    return {
      projectId: project.projectId,
      projectRoot: project.canonicalPath,
      projectKey: projectKeyForRoot(project.canonicalPath),
    };
  }

  private activeLocalProjects() {
    const list: Array<{ projectId: string; projectRoot: string; projectKey: string }> = [];
    const seen = new Set<string>();
    for (const project of this.options.registry.projection().projects) {
      if (project.state !== 'active' || (project.kind !== undefined && project.kind !== 'local'))
        continue;
      const projectKey = projectKeyForRoot(project.canonicalPath);
      if (seen.has(projectKey)) continue;
      seen.add(projectKey);
      list.push({ projectId: project.projectId, projectRoot: project.canonicalPath, projectKey });
    }
    return list;
  }

  private withAdmission<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.admissionQueue.then(fn, fn);
    this.admissionQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private cooldownInfo(state: DreamState): { inCooldown: boolean; remainingMs: number } {
    if (!state.last_auto_finished) return { inCooldown: false, remainingMs: 0 };
    const finished = Date.parse(state.last_auto_finished);
    if (!Number.isFinite(finished)) return { inCooldown: false, remainingMs: 0 };
    const elapsed = this.now().getTime() - finished;
    const remaining = Math.max(0, DREAM_COOLDOWN_MS - elapsed);
    return { inCooldown: remaining > 0, remainingMs: remaining };
  }

  /** Bind a live dream session ID to the active run before its first tool/RPC call. */
  bindActiveSession(projectKey: string, sessionId: string): void {
    const target = this.activeTargets.get(projectKey);
    if (!target || !sessionId) return;
    if (target.sessionId && target.sessionId !== sessionId) {
      this.activeBySession.delete(target.sessionId);
    }
    target.sessionId = sessionId;
    this.activeBySession.set(sessionId, projectKey);
  }

  /** Lookup active run target by source projectKey or dream session ID. */
  getTargetForSession(sessionId: string): ActiveDreamTarget | undefined {
    const key = this.activeBySession.get(sessionId);
    return key ? this.activeTargets.get(key) : undefined;
  }

  /** Lookup any bound source project for a dream session ID (even between runs). */
  async findProjectByDreamSessionId(
    sessionId: string
  ): Promise<{ projectId: string; projectKey: string; projectRoot: string } | undefined> {
    const active = this.getTargetForSession(sessionId);
    if (active) {
      const resolved = this.resolveLocalProject(active.projectId);
      return resolved;
    }
    for (const project of this.activeLocalProjects()) {
      const state = await loadDreamState(
        dreamStateDir(this.options.userData, project.projectKey)
      ).catch(() => undefined);
      if (state?.session_id === sessionId) return project;
    }
    return undefined;
  }

  async publishForSession(sessionId: string, args: PublishWikiInput) {
    const target = this.getTargetForSession(sessionId);
    if (!target) {
      throw new MemoryError('ScopeDenied', 'publish_wiki has no active dream run for this session');
    }
    const resolveSource =
      this.options.resolveSource ??
      (async () => {
        throw new MemoryError('Unavailable', 'Source resolver is not configured');
      });
    return publishWikiForRun(
      {
        memory: this.options.memory,
        resolveSource: (ref) => resolveSource(target.projectId, target.projectKey, ref),
        onPublished: (projectKey) => this.options.onChanged?.(projectKey, target.projectId),
      },
      target,
      args
    );
  }

  start(): void {
    this.stopped = false;
    void this.scanNow();
    const interval = this.options.scanIntervalMs ?? DREAM_SCAN_INTERVAL_MS;
    if (interval > 0 && !this.timer) {
      this.timer = setInterval(() => {
        void this.scanNow();
      }, interval);
      this.timer.unref?.();
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async branches(projectId: string): Promise<BranchCandidates | null> {
    const { projectRoot } = this.resolveLocalProject(projectId);
    if (!existsSync(projectRoot)) return null;
    return listBranchCandidates(projectRoot);
  }

  async configure(projectId: string, input: DreamConfig): Promise<DreamConfig> {
    const { projectKey, projectRoot } = this.resolveLocalProject(projectId);
    const config = parseDreamConfig(input);
    if (config.strategy === 'notes_and_branch') {
      if (!config.branch || !isValidBranchBinding(config.branch)) {
        throw new MemoryError(
          'InvalidArguments',
          'notes_and_branch requires a valid local branch (refs/heads/...)'
        );
      }
      const oid = await readRefTip(projectRoot, config.branch);
      if (!oid) {
        throw new MemoryError(
          'InvalidArguments',
          `Branch "${config.branch}" does not exist in this repository`
        );
      }
    }
    const dir = dreamStateDir(this.options.userData, projectKey);
    await saveDreamConfig(dir, config);
    this.options.onChanged?.(projectKey, projectId);
    return config;
  }

  async status(projectId: string): Promise<DreamProjectStatus> {
    const { projectKey, projectRoot } = this.resolveLocalProject(projectId);
    const dir = dreamStateDir(this.options.userData, projectKey);
    const [config, state, branchCandidates] = await Promise.all([
      loadDreamConfig(dir),
      loadDreamState(dir),
      existsSync(projectRoot)
        ? listBranchCandidates(projectRoot).catch(() => null)
        : Promise.resolve(null),
    ]);
    const cooldown = this.cooldownInfo(state);
    return {
      projectId,
      projectKey,
      isGitRepo: branchCandidates !== null,
      config,
      state,
      branchCandidates,
      runningGlobal: this.slotHeld,
      ...(this.activeProjectKey ? { activeProjectKey: this.activeProjectKey } : {}),
      inCooldown: cooldown.inCooldown,
      cooldownRemainingMs: cooldown.remainingMs,
    };
  }

  async runNow(
    projectId: string
  ): Promise<{ state: 'started' | 'queued' | 'already_running'; runId?: string }> {
    const { projectKey } = this.resolveLocalProject(projectId);
    const dir = dreamStateDir(this.options.userData, projectKey);
    const current = await loadDreamState(dir);
    if (this.liveRuns.get(projectKey) && current.running) {
      return { state: 'already_running', runId: current.running.run_id };
    }
    await updateDreamState(dir, (state) => {
      state.pending.manual = true;
    });
    this.options.onChanged?.(projectKey, projectId);
    const dispatched = await this.dispatchNext();
    if (dispatched?.projectKey === projectKey) {
      return { state: 'started', runId: dispatched.runId };
    }
    return { state: 'queued' };
  }

  async scanNow(): Promise<void> {
    if (this.stopped) return;
    for (const project of this.activeLocalProjects()) {
      const reconciled = await reconcileProjectDream(
        {
          userData: this.options.userData,
          liveRuns: this.liveRuns,
          wikiRunCommitted: (scope, key, runId) =>
            this.options.memory.wikiRunCommitted(scope, key, runId),
          now: this.now,
        },
        project.projectKey
      ).catch(() => ({ changed: false, blocked: true }));
      if (reconciled.changed) {
        this.options.onChanged?.(project.projectKey, project.projectId);
      }
      if (reconciled.blocked) continue;
      await this.evaluateAutoTrigger(project);
    }
    await this.dispatchNext();
  }

  private async evaluateAutoTrigger(project: {
    projectId: string;
    projectKey: string;
    projectRoot: string;
  }): Promise<void> {
    const dir = dreamStateDir(this.options.userData, project.projectKey);
    const config = await loadDreamConfig(dir).catch(() => ({ strategy: 'off' as const }));
    if (config.strategy === 'off') return;
    const state = await loadDreamState(dir).catch(() => undefined);
    if (!state || state.running || state.pending.auto || state.pending.manual) return;

    const baseWiki = await this.options.memory
      .readWikiVersion('project', project.projectKey)
      .catch(() => undefined);
    const notes = await this.options.memory.list('project', project.projectKey).catch(() => []);
    const activeNotes = notes.filter((entry) => entry.entry.kind === 'note');
    const selection = selectDreamNotes(activeNotes, project.projectKey, baseWiki);

    let head: ReviewedHead | undefined;
    let branchPresent = false;
    let branchChanged = false;
    if (
      config.strategy === 'notes_and_branch' &&
      config.branch &&
      existsSync(project.projectRoot)
    ) {
      const tip = await readRefTip(project.projectRoot, config.branch).catch(() => undefined);
      if (tip) {
        branchPresent = true;
        head = { ref: config.branch, oid: tip };
        const prev = baseWiki?.meta.reviewed_head;
        branchChanged = !prev || prev.ref !== head.ref || prev.oid !== head.oid;
      }
    }

    const firstBuild = !baseWiki;
    const notesMaterial =
      Object.keys(selection.consume).length > 0 || (firstBuild && activeNotes.length > 0);
    const fingerprint = await computeDreamFingerprint(selection.consume, firstBuild, head);
    const cooldown = this.cooldownInfo(state);

    const shouldTrigger = decideDreamTrigger({
      strategy: config.strategy,
      notesMaterial,
      branchPresent,
      branchChanged,
      inCooldown: cooldown.inCooldown,
      fingerprint,
      failedFingerprint: state.failed_fingerprint,
    });
    if (!shouldTrigger) return;

    await updateDreamState(dir, (draft) => {
      if (draft.running || draft.pending.auto || draft.pending.manual) return;
      draft.pending.auto = true;
      draft.last_fingerprint = fingerprint;
    });
    this.options.onChanged?.(project.projectKey, project.projectId);
  }

  private dispatchNext(): Promise<{ projectKey: string; runId: string } | undefined> {
    return this.withAdmission(async () => {
      if (this.stopped || this.slotHeld || !this.options.executeSession) return undefined;
      const projects = this.activeLocalProjects();

      let chosen:
        | { project: (typeof projects)[number]; state: DreamState; manual: boolean }
        | undefined;

      for (const project of projects) {
        const dir = dreamStateDir(this.options.userData, project.projectKey);
        const state = await loadDreamState(dir).catch(() => undefined);
        if (!state || state.running) continue;
        if (state.pending.manual) {
          chosen = { project, state, manual: true };
          break;
        }
        if (!chosen && state.pending.auto) {
          chosen = { project, state, manual: false };
        }
      }
      if (!chosen) return undefined;

      const { project, manual } = chosen;
      const dir = dreamStateDir(this.options.userData, project.projectKey);
      const runId = newDreamRunId();
      this.slotHeld = true;
      this.activeProjectKey = project.projectKey;
      this.liveRuns.set(project.projectKey, runId);

      let prepared: PreparedDreamRun;
      try {
        const config = await loadDreamConfig(dir);
        const baseWiki = await this.options.memory.readWikiVersion('project', project.projectKey);
        const allEntries = await this.options.memory.list('project', project.projectKey);
        const notes = allEntries.filter((entry) => entry.entry.kind === 'note');
        let head: ReviewedHead | undefined;
        if (config.strategy === 'notes_and_branch' && config.branch) {
          const tip = await readRefTip(project.projectRoot, config.branch);
          if (tip) head = { ref: config.branch, oid: tip };
        }
        prepared = await prepareDreamRun({
          userData: this.options.userData,
          projectKey: project.projectKey,
          projectRoot: project.projectRoot,
          runId,
          notes,
          baseWiki,
          head,
        });
        const nextFingerprint = await computeDreamFingerprint(
          prepared.manifest.consume,
          !baseWiki,
          head
        );
        await updateDreamState(dir, (state) => {
          if (manual) state.pending.manual = false;
          else state.pending.auto = false;
          state.running = { run_id: runId, manual };
          state.last_run_id = runId;
          state.last_fingerprint = nextFingerprint;
        });
      } catch (error) {
        this.liveRuns.delete(project.projectKey);
        this.slotHeld = false;
        this.activeProjectKey = undefined;
        await updateDreamState(dir, (state) => {
          if (manual) state.pending.manual = false;
          else state.pending.auto = false;
          state.last_result = {
            kind: 'no_publish',
            detail: error instanceof Error ? error.message : String(error),
          };
          if (!manual && state.last_fingerprint) state.failed_fingerprint = state.last_fingerprint;
        }).catch(() => {});
        this.options.onChanged?.(project.projectKey, project.projectId);
        return undefined;
      }

      const target: ActiveDreamTarget = {
        userData: this.options.userData,
        projectId: project.projectId,
        projectKey: project.projectKey,
        runId,
        runDir: prepared.runDir,
        sessionId: chosen.state.session_id,
      };
      this.activeTargets.set(project.projectKey, target);
      if (target.sessionId) this.activeBySession.set(target.sessionId, project.projectKey);
      this.options.onChanged?.(project.projectKey, project.projectId);

      const writeScope = dreamWriteScope(project.projectKey, runId);
      const openingPrompt = buildOpeningPrompt(project.projectKey, prepared, writeScope);

      void this.runSessionAndFinalize(project, target, manual, {
        projectId: project.projectId,
        projectKey: project.projectKey,
        projectRoot: project.projectRoot,
        dreamingRoot: dreamingRoot(this.options.userData),
        runId,
        runDir: prepared.runDir,
        writeScope,
        sessionId: chosen.state.session_id,
        openingPrompt,
        hasSourceDiff: prepared.hasSourceDiff,
        hasSourceTree: prepared.hasSourceTree,
        manifestRevision: prepared.manifest.revision,
        bindSession: (sessionId) => this.bindActiveSession(project.projectKey, sessionId),
      });

      return { projectKey: project.projectKey, runId };
    });
  }

  private async runSessionAndFinalize(
    project: { projectId: string; projectKey: string; projectRoot: string },
    target: ActiveDreamTarget,
    manual: boolean,
    request: DreamSessionRequest
  ): Promise<void> {
    const dir = dreamStateDir(this.options.userData, project.projectKey);
    let sessionId = request.sessionId;
    let sessionError: string | undefined;
    try {
      const result = await this.options.executeSession!(request);
      sessionId = result.sessionId;
      sessionError = result.error;
      if (sessionId && sessionId !== target.sessionId) {
        if (target.sessionId) this.activeBySession.delete(target.sessionId);
        target.sessionId = sessionId;
        this.activeBySession.set(sessionId, project.projectKey);
      }
    } catch (error) {
      sessionError = error instanceof Error ? error.message : String(error);
    } finally {
      const committed = await this.options.memory
        .wikiRunCommitted('project', project.projectKey, target.runId)
        .catch(() => undefined);
      const finishedAt = this.now().toISOString();
      await updateDreamState(dir, (state) => {
        if (sessionId) state.session_id = sessionId;
        if (state.running?.run_id === target.runId) {
          state.running = undefined;
        }
        if (committed) {
          state.last_result = { kind: 'published', version: committed.version };
          state.failed_fingerprint = undefined;
        } else {
          state.last_result = {
            kind: 'no_publish',
            detail: sessionError ?? 'turn ended without calling publish_wiki',
          };
          if (!manual && state.last_fingerprint) {
            state.failed_fingerprint = state.last_fingerprint;
          }
        }
        if (!manual) state.last_auto_finished = finishedAt;
      }).catch(() => {});

      if (target.sessionId) this.activeBySession.delete(target.sessionId);
      this.activeTargets.delete(project.projectKey);
      this.liveRuns.delete(project.projectKey);
      this.slotHeld = false;
      this.activeProjectKey = undefined;
      this.options.onChanged?.(project.projectKey, project.projectId);

      if (!this.stopped) {
        void this.dispatchNext();
      }
    }
  }
}
