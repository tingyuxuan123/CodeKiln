export interface GitRequest {
  conversationId: string;
  projectId: string;
}

export interface GitStatusRequest extends GitRequest {
  /** 仅 Git 面板请求行数、工作树及上次提交信息。 */
  includePanelDetails?: boolean;
}

export interface GitPathsRequest extends GitRequest {
  /** 省略表示全部；空数组不会操作任何文件。 */
  paths?: string[];
}

export interface GitDiscardRequest extends GitRequest {
  paths: string[];
  confirmUntracked?: boolean;
}

export type GitFileDiffRequest = GitRequest & {
  path: string;
} & ({ staged: boolean } | { comparison: 'worktree' });

export interface GitHistoryRequest extends GitRequest {
  skip?: number;
  limit?: number;
  head?: string;
}

export interface GitCommitRequest extends GitRequest {
  hash: string;
  base?: string;
}

export interface GitCommitDiffRequest extends GitCommitRequest {
  path: string;
}

export interface GitCommitSelection {
  paths: string[];
  head: string | null;
  branch: string | null;
}

export type GitCreateCommitRequest = GitRequest & {
  message: string;
} & (
    | { selection: GitCommitSelection; amend?: boolean }
    | { selection?: undefined; amend?: false }
    | { selection?: undefined; amend: true; expectedHead: string; expectedBranch: string | null }
  );

export interface GitCommitAndPushRequest extends GitRequest {
  message: string;
  selection: GitCommitSelection;
  /** 上次 Git 状态中展示并由用户确认的上游名称。 */
  upstream: string;
}

export interface GitGenerateCommitMessageRequest extends GitRequest {
  selection: GitCommitSelection;
  language: 'en' | 'zh';
}

export interface GitLineCounts {
  added: number;
  deleted: number;
}

export interface GitFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'untracked' | 'conflicted';
  /** 勾选面板中的净增删行；无法统计时省略。 */
  lineCounts?: GitLineCounts;
}

export type GitErrorCode =
  | 'invalid-request'
  | 'unavailable'
  | 'workspace-busy'
  | 'workspace-running'
  | 'workspace-blocked'
  | 'invalid-path'
  | 'stale-file'
  | 'confirmation-required'
  | 'empty-index'
  | 'empty-selection'
  | 'invalid-message'
  | 'stale-head'
  | 'git-busy'
  | 'conflict'
  | 'no-upstream'
  | 'no-remote'
  | 'dirty'
  | 'binary'
  | 'too-large'
  | 'unsupported'
  | 'invalid-encoding'
  | 'git-error';

export type GitFailure = { ok: false; code?: GitErrorCode; error: string; unavailable?: true };
export type GitOperationResult = { ok: true } | GitFailure;
export type GitCommitAndPushResult = { ok: true } | (GitFailure & { committed?: true });
export type GitGenerateCommitMessageResult = { ok: true; message: string } | GitFailure;

export type GitStatusResult =
  | {
      ok: true;
      branch: string | null;
      head: string | null;
      upstream: string | null;
      ahead: number;
      behind: number;
      staged: GitFile[];
      unstaged: GitFile[];
      /** 仅 Git 面板读取：HEAD → 工作区的改动，同一路径只出现一次。 */
      worktreeChanges?: GitFile[];
      headMessage?: string;
      worktrees?: GitWorktreeInfo[];
      operation?: import('./gitTools').GitOperation;
      repository?: string;
      indexSnapshot?: string;
    }
  | GitFailure;

export interface GitWorktreeInfo {
  path: string;
  name: string;
  branch: string | null;
  head: string | null;
  primary: boolean;
  current: boolean;
  missing: boolean;
  /** 提交已在当前树的历史中；不代表无未提交改动或可删除。 */
  merged: boolean | null;
}

export type GitFileDiffResult =
  | { ok: true; path: string; oldText: string; newText: string }
  | GitFailure;

export interface GitHistoryEntry {
  hash: string;
  subject: string;
  author: string;
  date: string;
}

export type GitHistoryResult =
  | { ok: true; commits: GitHistoryEntry[]; hasMore: boolean }
  | GitFailure;

export type GitCommitFilesResult = { ok: true; files: GitFile[] } | GitFailure;
