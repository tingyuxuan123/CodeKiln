/**
 * Swarm 工作副本契约（仅 Main 进程托管，Renderer 永不传递磁盘路径）。
 *
 * Adapted from Open-Vetta Swarm working-copy (Apache-2.0).
 */

export type WorkingCopyKind = 'git-worktree' | 'clone';

export interface WorkingCopy {
  readonly id: string;
  readonly kind: WorkingCopyKind;
  /** 改动合回的目标目录：Git 仓库顶层目录或被克隆的非 Git 目录。 */
  readonly coordinatorDir: string;
  /** 副本根目录。 */
  readonly path: string;
  /** 工蜂实际运行目录（支持在仓库子目录启动）。 */
  readonly cwd: string;
  readonly status: 'open' | 'discarded';
  /** 归属父会话 ID，用于删除会话时级联清理。 */
  readonly ownerId?: string;
}

export type UseClaimsReason =
  | 'no-cheap-clone'
  | 'git-unavailable'
  | 'unborn-repository'
  | 'copies-inside-directory';

export type OpenResult =
  | { readonly kind: 'copy'; readonly copy: WorkingCopy }
  | { readonly kind: 'use-claims'; readonly reason: UseClaimsReason };

export type SyncConflict =
  | { readonly path: string; readonly kind: 'text' }
  /** 符号链接或 Git 子模块发生变动，须手动处理，不能当作普通文件或删除。 */
  | { readonly path: string; readonly kind: 'unsupported' }
  /** 同步或落地的实际目标不符合快照（如已存在忽略文件）。保留两边原件，须移开冲突项。 */
  | { readonly path: string; readonly kind: 'obstructed' }
  /** 副本原路径暂放主目录版本。把旁存版（null 表示删除）或新内容写回原路径后重试。 */
  | { readonly path: string; readonly kind: 'whole-file'; readonly copyVersion: string | null };

export type SyncResult =
  | { readonly status: 'synced'; readonly updated: readonly string[] }
  | { readonly status: 'conflicted'; readonly conflicts: readonly SyncConflict[] };

export type MergeBackResult =
  | {
      readonly status: 'landed';
      readonly files: readonly string[];
      readonly landingId: string | null;
      /** 与 measure 同口径，取自同步后实际写回的冻结版本，而非写回后已变干净的副本。 */
      readonly sourceHash?: string;
    }
  | { readonly status: 'retry'; readonly files: readonly string[] }
  | { readonly status: 'conflicted'; readonly conflicts: readonly SyncConflict[] };

export type LandResult = MergeBackResult;

export interface LandOptions {
  /** 明确保留主目录版，仅接受此前返回且仍未解决的 whole-file 冲突的原始相对路径。 */
  readonly acceptCoordinator?: readonly string[];
}

export type UndoResult =
  | { readonly status: 'unavailable' }
  | { readonly status: 'changed'; readonly files: readonly string[] }
  | { readonly status: 'undone'; readonly files: readonly string[] };

export interface CopyMeasure {
  readonly hash: string;
  readonly files: number;
}

export interface LandingFileDiff {
  readonly before: string | null;
  readonly after: string | null;
  readonly binary: boolean;
}

export interface WorkingCopyPort {
  open(input: {
    readonly id: string;
    readonly dir: string;
    readonly ownerId?: string;
  }): Promise<OpenResult>;
  get(id: string): Promise<WorkingCopy | undefined>;
  sync(id: string): Promise<SyncResult>;
  mergeBack(id: string): Promise<MergeBackResult>;
  land(id: string, options?: LandOptions): Promise<LandResult>;
  undo(id: string, landingId: string, options?: { readonly force?: boolean }): Promise<UndoResult>;
  measure(id: string): Promise<CopyMeasure>;
  discard(id: string): Promise<WorkingCopy>;
  restore(id: string): Promise<WorkingCopy>;
  forget(id: string): Promise<void>;
  forgetByOwner(ownerId: string): Promise<readonly string[]>;
  prune(idleMs: number): Promise<readonly string[]>;
  readLandingFileDiff(
    id: string,
    landingId: string,
    relPath: string
  ): Promise<LandingFileDiff | null>;
}
