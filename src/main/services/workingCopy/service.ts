import { createHash, randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { normalizeClaimPath } from '@shared/swarm/claims';
import {
  type CopyBackend,
  type CopyChanges,
  type CopyState,
  type FileVersion,
  looksBinary,
  sameVersion,
  writeVersion,
} from './backend';
import {
  type CloneEntries,
  canCloneCheaply,
  cloneBackend,
  openClones,
  platformCloneEntries,
} from './cloneBackend';
import { Git } from './git';
import { findRepository, gitBackend, openGitCopy } from './gitBackend';
import type {
  CopyMeasure,
  LandingFileDiff,
  LandOptions,
  MergeBackResult,
  OpenResult,
  SyncConflict,
  SyncResult,
  UndoResult,
  WorkingCopy,
  WorkingCopyPort,
} from './types';
import { contentIdOf, type FileUpdate, prepareWrites } from './writePlan';

export interface WorkingCopyServiceOptions {
  readonly root: string;
  readonly resolveGit: () => Promise<string | null>;
  readonly platform?: NodeJS.Platform;
  readonly cloneEntries?: CloneEntries;
}

const COPY_LABEL = 'working-copy';
const COORDINATOR_LABEL = 'coordinator';
const LEFTOVER_MARKER = new RegExp(
  `^(?:${'<'.repeat(7)} ${COPY_LABEL}|${'>'.repeat(7)} ${COORDINATOR_LABEL})$`,
  'm'
);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

interface LandingFile {
  readonly path: string;
  readonly existed: boolean;
  readonly executable: boolean;
  readonly after: string | null;
}

interface LandingRecord {
  readonly id: string;
  readonly at: number;
  readonly files: readonly LandingFile[];
  readonly status: 'landed' | 'undone';
}

function canonicalPath(value: string): string {
  const resolved = resolve(value);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/** 判断目标路径是否位于 Swarm 托管的工作副本根目录下（供 Git 面板隐藏内部 worktree）。 */
export function isSwarmWorkingCopyPath(targetPath: string, root: string): boolean {
  const rel = relative(canonicalPath(root), canonicalPath(targetPath));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * 统一落地协议（Git worktree / 写时复制克隆共用）：
 * 先同步协调者最新状态到副本（冲突留副本），无冲突再写回主目录未提交改动，串行、可撤销、可丢弃恢复。
 *
 * Adapted from Open-Vetta Swarm WorkingCopyService (Apache-2.0).
 */
export class WorkingCopyService implements WorkingCopyPort {
  private readonly platform: NodeJS.Platform;
  private readonly clone: CloneEntries;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: WorkingCopyServiceOptions) {
    this.platform = options.platform ?? process.platform;
    this.clone = options.cloneEntries ?? platformCloneEntries(this.platform);
  }

  open(input: {
    readonly id: string;
    readonly dir: string;
    readonly ownerId?: string;
  }): Promise<OpenResult> {
    return this.serial(() => this.openNow(input.id, input.dir, input.ownerId));
  }

  async get(id: string): Promise<WorkingCopy | undefined> {
    if (!SAFE_ID.test(id)) return undefined;
    const state = await this.load(id);
    return state ? toWorkingCopy(state) : undefined;
  }

  sync(id: string): Promise<SyncResult> {
    return this.serial(async () => this.syncNow(await this.openState(id)));
  }

  mergeBack(id: string): Promise<MergeBackResult> {
    return this.serial(async () => this.mergeBackNow(await this.openState(id)));
  }

  land(id: string, options?: LandOptions): Promise<MergeBackResult> {
    return this.serial(async () => {
      const synced = await this.syncNow(await this.openState(id), options?.acceptCoordinator);
      if (synced.status === 'conflicted') return synced;
      return this.mergeBackNow(await this.openState(id));
    });
  }

  undo(id: string, landingId: string, options?: { readonly force?: boolean }): Promise<UndoResult> {
    return this.serial(() => this.undoNow(id, landingId, options?.force === true));
  }

  measure(id: string): Promise<CopyMeasure> {
    return this.serial(async () => {
      const result = await this.measureNow(await this.openState(id));
      await this.touch(id);
      return result;
    });
  }

  discard(id: string): Promise<WorkingCopy> {
    return this.serial(async () => {
      const state = await this.openState(id);
      const next = await (await this.backend(state)).discard();
      await this.save(next);
      return toWorkingCopy(next);
    });
  }

  restore(id: string): Promise<WorkingCopy> {
    return this.serial(async () => {
      const state = await this.load(id);
      if (state?.status !== 'discarded') throw new Error(`Working copy ${id} is not discarded`);
      if (existsSync(state.path)) throw new Error(`Something is already at ${state.path}`);
      const next = await (await this.backend(state)).restore();
      await this.save(next);
      return toWorkingCopy(next);
    });
  }

  forget(id: string): Promise<void> {
    return this.serial(() => this.forgetNow(id));
  }

  async forgetByOwner(ownerId: string): Promise<readonly string[]> {
    const ids = await readdir(this.options.root).catch((): string[] => []);
    const forgotten: string[] = [];
    for (const id of ids.filter((name) => SAFE_ID.test(name))) {
      const removed = await this.serial(async () => {
        const state = await this.load(id);
        if (!state || state.ownerId !== ownerId) return false;
        await this.forgetNow(id);
        return true;
      }).catch(() => false);
      if (removed) forgotten.push(id);
    }
    return forgotten;
  }

  async prune(idleMs: number): Promise<readonly string[]> {
    const ids = await readdir(this.options.root).catch((): string[] => []);
    const forgotten: string[] = [];
    for (const id of ids.filter((name) => SAFE_ID.test(name))) {
      const gone = await this.serial(() => this.pruneNow(id, idleMs)).catch(() => false);
      if (gone) forgotten.push(id);
    }
    return forgotten;
  }

  async readLandingFileDiff(
    id: string,
    landingId: string,
    relPath: string
  ): Promise<LandingFileDiff | null> {
    if (!SAFE_ID.test(id) || !SAFE_ID.test(landingId)) return null;
    const clean = normalizeClaimPath(relPath);
    if (!clean || clean === '.') return null;
    const landing = await this.loadLanding(id, landingId);
    const file = landing?.files.find((entry) => entry.path === clean);
    if (!file) return null;
    const recordDir = join(this.storage(id), 'landings', landingId);
    const beforeBuf = file.existed ? await readIfExists(join(recordDir, 'before', clean)) : null;
    const afterBuf =
      file.after !== null ? await readIfExists(join(recordDir, 'after', clean)) : null;
    const binary = Boolean(
      (beforeBuf && looksBinary(beforeBuf)) || (afterBuf && looksBinary(afterBuf))
    );
    if (binary) return { before: null, after: null, binary: true };
    return {
      before: beforeBuf ? beforeBuf.toString('utf8') : null,
      after: afterBuf ? afterBuf.toString('utf8') : null,
      binary: false,
    };
  }

  private async pruneNow(id: string, idleMs: number): Promise<boolean> {
    const used = await stat(this.stateFile(id));
    if (Date.now() - used.mtimeMs < idleMs) return false;
    const state = await this.load(id);
    if (
      !state ||
      state.unresolved?.length ||
      (state.status === 'open' && (await this.measureNow(state)).files > 0)
    ) {
      return false;
    }
    await this.forgetNow(id);
    return true;
  }

  private async forgetNow(id: string): Promise<void> {
    const state = await this.load(id);
    if (state) await (await this.backend(state)).remove();
    await rm(this.storage(id), { recursive: true, force: true });
  }

  private async measureNow(state: CopyState): Promise<CopyMeasure> {
    const backend = await this.backend(state);
    const copy = await backend.freezeCopy();
    try {
      const hash = createHash('sha1');
      const { files, unsupported } = await backend.changed(state.base, copy);
      for (const filePath of files.sort()) {
        hash.update(measureEntry(filePath, await backend.read(copy, filePath)));
      }
      for (const path of [...unsupported.keys()].sort()) {
        hash.update(`${path}\0unsupported:${unsupported.get(path)}\0`);
      }
      const pending = pendingWholeFiles(state, new Set([...files, ...unsupported.keys()]));
      for (const conflict of pending) hash.update(`${conflict.path}\0unresolved\0`);
      return { hash: hash.digest('hex'), files: files.length + unsupported.size + pending.length };
    } finally {
      await backend.release(copy);
    }
  }

  private stateFile(id: string): string {
    return join(this.storage(id), 'state.json');
  }

  private async touch(id: string): Promise<void> {
    const now = new Date();
    await utimes(this.stateFile(id), now, now);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work);
    this.tail = next.catch(() => {});
    return next;
  }

  private async openNow(id: string, dir: string, ownerId?: string): Promise<OpenResult> {
    const existing = await this.load(id);
    if (existing) {
      await this.touch(id);
      return { kind: 'copy', copy: toWorkingCopy(existing) };
    }
    const executable = await this.options.resolveGit();
    if (!executable) return { kind: 'use-claims', reason: 'git-unavailable' };
    const git = new Git(executable);
    const realDir = await realpath(dir);
    const storage = this.storage(id);
    await mkdir(storage, { recursive: true });
    try {
      const repository = await findRepository(git, realDir);
      if (isInside(repository?.toplevel ?? realDir, await realpath(storage))) {
        await rm(storage, { recursive: true, force: true });
        return { kind: 'use-claims', reason: 'copies-inside-directory' };
      }
      if (repository) {
        if (!repository.head) {
          await rm(storage, { recursive: true, force: true });
          return { kind: 'use-claims', reason: 'unborn-repository' };
        }
        const copyPath = join(storage, basename(repository.toplevel));
        const cwd = join(copyPath, relative(repository.toplevel, realDir));
        const state = await openGitCopy(
          git,
          { ...repository, head: repository.head },
          { id, path: copyPath, cwd, storage, ownerId }
        );
        await this.save(state);
        return { kind: 'copy', copy: toWorkingCopy(state) };
      }
      if (!this.options.cloneEntries && !(await canCloneCheaply(this.platform, realDir, storage))) {
        await rm(storage, { recursive: true, force: true });
        return { kind: 'use-claims', reason: 'no-cheap-clone' };
      }
      const base = join(storage, 'trees', randomUUID());
      const copyPath = join(storage, basename(realDir));
      try {
        await openClones(this.clone, realDir, base, copyPath);
      } catch {
        await rm(storage, { recursive: true, force: true });
        return { kind: 'use-claims', reason: 'no-cheap-clone' };
      }
      const state: CopyState = {
        version: 1,
        id,
        kind: 'clone',
        coordinatorDir: realDir,
        path: copyPath,
        cwd: copyPath,
        status: 'open',
        base,
        ...(ownerId ? { ownerId } : {}),
      };
      await this.save(state);
      return { kind: 'copy', copy: toWorkingCopy(state) };
    } catch (error) {
      await rm(storage, { recursive: true, force: true });
      throw error;
    }
  }

  private async syncNow(
    state: CopyState,
    acceptCoordinator: readonly string[] = []
  ): Promise<SyncResult> {
    const backend = await this.backend(state);
    const coordinator = await backend.freezeCoordinator();
    const copy = await backend.freezeCopy();
    let adopted = false;
    try {
      const theirs = await backend.changed(state.base, coordinator);
      const worker = await backend.changed(state.base, copy);
      const unsupported = unsupportedConflict(theirs, worker);
      if (unsupported) return unsupported;
      const ours = new Set(worker.files);
      const pending = pendingWholeFiles(state, ours);
      if (!Array.isArray(acceptCoordinator)) throw new Error('acceptCoordinator must be an array');
      const accepted = new Set(acceptCoordinator);
      const pendingPaths = new Set(pending.map((conflict) => conflict.path));
      for (const path of accepted) {
        if (!pendingPaths.has(path))
          throw new Error(`Not an unresolved whole-file conflict: ${path}`);
      }
      // Git 把新忽略的未跟踪项也投影为删除；不能据此清掉整文件冲突。
      for (const { path } of state.unresolved ?? []) {
        if (
          ours.has(path) &&
          !(await backend.read(copy, path)) &&
          (await stillFile(state.path, path))
        ) {
          return obstructed([path]);
        }
      }
      if (accepted.size) {
        await this.save({
          ...state,
          unresolved: state.unresolved?.filter((c) => !accepted.has(c.path)),
        });
      }
      const remaining = pending.filter((c) => !accepted.has(c.path));
      if (remaining.length) return { status: 'conflicted', conflicts: remaining };

      const updated: string[] = [];
      const conflicts: SyncConflict[] = [];
      const updates: FileUpdate[] = [];
      const asideDir = join(this.storage(state.id), 'aside', randomUUID());
      const asides = new Map<string, FileVersion>();
      for (const filePath of theirs.files) {
        const coordinatorVersion = await backend.read(coordinator, filePath);
        const copyVersion = await backend.read(copy, filePath);
        const target = { path: filePath, expected: contentId(copyVersion) };
        if (!ours.has(filePath)) {
          updates.push({ ...target, version: coordinatorVersion });
          updated.push(filePath);
          continue;
        }
        if (sameVersion(copyVersion, coordinatorVersion)) continue;
        const baseVersion = await backend.read(state.base, filePath);
        const merged = await this.mergeText(state, baseVersion, copyVersion, coordinatorVersion);
        if (merged) {
          updates.push({ ...target, version: merged.version });
          if (merged.conflicted) conflicts.push({ path: filePath, kind: 'text' });
          else updated.push(filePath);
          continue;
        }
        const aside = copyVersion ? join(asideDir, filePath) : null;
        if (copyVersion) asides.set(filePath, copyVersion);
        updates.push({ ...target, version: coordinatorVersion });
        conflicts.push({ path: filePath, kind: 'whole-file', copyVersion: aside });
      }
      const plan = await prepareWrites(state.path, updates);
      if (plan.blocked.length) return obstructed(plan.blocked);
      for (const [path, version] of asides) await writeVersion(asideDir, path, version);
      const changed = await plan.apply();
      if (changed.length) {
        if (asides.size) await rm(asideDir, { recursive: true, force: true });
        return obstructed(changed);
      }
      const unresolved = conflicts.filter((conflict) => conflict.kind === 'whole-file');
      await this.save({ ...state, base: await backend.adoptBase(coordinator), unresolved });
      adopted = true;
      return conflicts.length > 0
        ? { status: 'conflicted', conflicts }
        : { status: 'synced', updated };
    } finally {
      if (!adopted) await backend.release(coordinator);
      await backend.release(copy);
    }
  }

  private async mergeBackNow(state: CopyState): Promise<MergeBackResult> {
    const backend = await this.backend(state);
    const copy = await backend.freezeCopy();
    let adopted = false;
    try {
      const worker = await backend.changed(state.base, copy);
      const unsupported = unsupportedConflict(worker);
      if (unsupported) return unsupported;
      const files = worker.files.sort();
      const versions = new Map<string, FileVersion | null>();
      const unresolved: SyncConflict[] = pendingWholeFiles(state, new Set(files));
      const hash = createHash('sha1');
      for (const filePath of files) {
        const version = await backend.read(copy, filePath);
        if (!version && (await stillFile(state.path, filePath))) return obstructed([filePath]);
        versions.set(filePath, version);
        hash.update(measureEntry(filePath, version));
        if (
          version &&
          !looksBinary(version.content) &&
          LEFTOVER_MARKER.test(version.content.toString('utf8'))
        ) {
          unresolved.push({ path: filePath, kind: 'text' });
        }
      }
      if (unresolved.length > 0) return { status: 'conflicted', conflicts: unresolved };
      const sourceHash = hash.digest('hex');
      const coordinator = await backend.freezeCoordinator();
      try {
        const theirs = await backend.changed(state.base, coordinator);
        const blocked = unsupportedConflict(theirs);
        if (blocked) return blocked;
        const touched = new Set(theirs.files);
        const retry = files.filter((filePath) => touched.has(filePath));
        if (retry.length > 0) return { status: 'retry', files: retry };
      } finally {
        await backend.release(coordinator);
      }
      if (files.length === 0) return { status: 'landed', files: [], landingId: null, sourceHash };

      const updates: Array<FileUpdate & { before: FileVersion | null }> = [];
      for (const [path, version] of versions) {
        const before = await backend.read(state.base, path);
        updates.push({ path, version, before, expected: contentId(before) });
      }
      const plan = await prepareWrites(state.coordinatorDir, updates);
      if (plan.blocked.length) return obstructed(plan.blocked);

      const landingId = randomUUID();
      const recordDir = join(this.storage(state.id), 'landings', landingId);
      const beforeDir = join(recordDir, 'before');
      const afterDir = join(recordDir, 'after');
      const record: LandingFile[] = [];
      for (const { path: filePath, version: after, before } of updates) {
        if (before) await writeVersion(beforeDir, filePath, before);
        if (after) await writeVersion(afterDir, filePath, after);
        record.push({
          path: filePath,
          existed: before !== null,
          executable: before?.executable ?? false,
          after: contentId(after),
        });
      }
      await this.saveLanding(state.id, {
        id: landingId,
        at: Date.now(),
        files: record,
        status: 'landed',
      });
      const changed = await plan.apply();
      if (changed.length) {
        await rm(`${recordDir}.json`, { force: true });
        await rm(recordDir, { recursive: true, force: true });
        return obstructed(changed);
      }
      await this.save({ ...state, base: await backend.adoptBase(copy), unresolved: undefined });
      adopted = true;
      return { status: 'landed', files, landingId, sourceHash };
    } finally {
      if (!adopted) await backend.release(copy);
    }
  }

  private async undoNow(id: string, landingId: string, force: boolean): Promise<UndoResult> {
    const state = await this.load(id);
    const landing = await this.loadLanding(id, landingId);
    if (!state || landing?.status !== 'landed' || landing.files.length === 0) {
      return { status: 'unavailable' };
    }
    const beforeDir = join(this.storage(id), 'landings', landingId, 'before');
    const updates = await Promise.all(
      landing.files.map(async (file) => {
        const version = file.existed
          ? { content: await readFile(join(beforeDir, file.path)), executable: file.executable }
          : null;
        return { path: file.path, expected: file.after, version };
      })
    );
    const plan = await prepareWrites(state.coordinatorDir, updates, force);
    if (plan.blocked.length) return { status: 'changed', files: plan.blocked };
    const backend = await this.backend(state);
    const patches: Array<{ path: string; version: FileVersion | null }> = [];
    for (const { path, version, expected } of updates) {
      if (contentId(await backend.read(state.base, path)) === expected) {
        patches.push({ path, version });
      }
    }
    const changed = await plan.apply();
    if (changed.length) return { status: 'changed', files: changed };
    // Git 临时索引也必须先删子项，才能在其父路径恢复文件。
    patches.sort((a, b) => Number(!!a.version) - Number(!!b.version));
    if (patches.length > 0) await this.save({ ...state, base: await backend.patchBase(patches) });
    await this.saveLanding(id, { ...landing, status: 'undone' });
    return { status: 'undone', files: landing.files.map((file) => file.path) };
  }

  private async mergeText(
    state: CopyState,
    base: FileVersion | null,
    copy: FileVersion | null,
    coordinator: FileVersion | null
  ): Promise<{ version: FileVersion; conflicted: boolean } | null> {
    if (!copy || !coordinator) return null;
    if ([base, copy, coordinator].some((version) => version && looksBinary(version.content))) {
      return null;
    }
    const temp = await mkdtemp(join(this.storage(state.id), 'merge-'));
    try {
      const files = {
        copy: join(temp, 'copy'),
        base: join(temp, 'base'),
        coordinator: join(temp, 'coordinator'),
      };
      await writeFile(files.copy, copy.content);
      await writeFile(files.base, base?.content ?? Buffer.alloc(0));
      await writeFile(files.coordinator, coordinator.content);
      const git = await this.git();
      const merged = await git.raw(temp, [
        'merge-file',
        '-p',
        '-L',
        COPY_LABEL,
        '-L',
        'base',
        '-L',
        COORDINATOR_LABEL,
        files.copy,
        files.base,
        files.coordinator,
      ]);
      if (merged.code < 0 || merged.code >= 128) return null;
      const executable =
        copy.executable === base?.executable ? coordinator.executable : copy.executable;
      return { version: { content: merged.stdout, executable }, conflicted: merged.code > 0 };
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  private async git(): Promise<Git> {
    const executable = await this.options.resolveGit();
    if (!executable) throw new Error('No git executable is available');
    return new Git(executable);
  }

  private async backend(state: CopyState): Promise<CopyBackend> {
    const storage = this.storage(state.id);
    return state.kind === 'git-worktree'
      ? gitBackend(await this.git(), state, storage)
      : cloneBackend(state, storage);
  }

  private storage(id: string): string {
    if (!SAFE_ID.test(id)) throw new Error(`Invalid working copy id: ${id}`);
    return join(this.options.root, id);
  }

  private async openState(id: string): Promise<CopyState> {
    const state = await this.load(id);
    if (!state) throw new Error(`No working copy ${id}`);
    if (state.status !== 'open') throw new Error(`Working copy ${id} was discarded`);
    return state;
  }

  private async load(id: string): Promise<CopyState | undefined> {
    const raw = await readIfExists(this.stateFile(id));
    return raw ? (JSON.parse(raw.toString('utf8')) as CopyState) : undefined;
  }

  private async save(state: CopyState): Promise<void> {
    await writeJson(this.stateFile(state.id), state);
  }

  private async loadLanding(id: string, landingId: string): Promise<LandingRecord | undefined> {
    if (!SAFE_ID.test(landingId)) return undefined;
    const raw = await readIfExists(join(this.storage(id), 'landings', `${landingId}.json`));
    return raw ? (JSON.parse(raw.toString('utf8')) as LandingRecord) : undefined;
  }

  private async saveLanding(id: string, record: LandingRecord): Promise<void> {
    await writeJson(join(this.storage(id), 'landings', `${record.id}.json`), record);
  }
}

function toWorkingCopy(state: CopyState): WorkingCopy {
  const { id, kind, coordinatorDir, path, cwd, status, ownerId } = state;
  return { id, kind, coordinatorDir, path, cwd, status, ...(ownerId ? { ownerId } : {}) };
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function contentId(version: FileVersion | null): string | null {
  return contentIdOf(version?.content ?? null);
}

function measureEntry(path: string, version: FileVersion | null): string {
  return `${path}\0${version ? `${version.executable ? 'x' : '-'}${contentId(version)}` : '-'}\0`;
}

/** 上次同步已把主目录版本写进副本并设为基准；只有工蜂再改动同一路径才算选择了结果。 */
function pendingWholeFiles(state: CopyState, changed: ReadonlySet<string>) {
  return state.unresolved?.filter((conflict) => !changed.has(conflict.path)) ?? [];
}

function obstructed(paths: readonly string[]): Extract<SyncResult, { status: 'conflicted' }> {
  return { status: 'conflicted', conflicts: paths.map((path) => ({ path, kind: 'obstructed' })) };
}

function unsupportedConflict(
  ...changes: CopyChanges[]
): Extract<SyncResult, { status: 'conflicted' }> | undefined {
  const paths = new Set(changes.flatMap((change) => [...change.unsupported.keys()]));
  if (!paths.size) return undefined;
  return {
    status: 'conflicted',
    conflicts: [...paths].sort().map((path) => ({ path, kind: 'unsupported' })),
  };
}

/** 目录替换文件属于有效删除；仍在磁盘的普通文件或链接则不能按快照缺失当作删除。 */
async function stillFile(root: string, path: string): Promise<boolean> {
  try {
    return !(await lstat(join(root, path))).isDirectory();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

async function readIfExists(targetPath: string): Promise<Buffer | null> {
  try {
    return await readFile(targetPath);
  } catch {
    return null;
  }
}

async function writeJson(targetPath: string, value: unknown): Promise<void> {
  await mkdir(join(targetPath, '..'), { recursive: true });
  const temp = `${targetPath}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temp, targetPath);
}
