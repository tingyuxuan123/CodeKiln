import { type Static, Type as T } from 'typebox';
import type { GitFailure, GitHistoryEntry } from './git';

// Runtime schemas are imported by Main only. Preload and the renderer import types.
const text = T.String({ minLength: 1, maxLength: 4096, pattern: '^[^\\x00]+$' });
const hash = T.String({ pattern: '^[0-9a-f]{40}([0-9a-f]{24})?$' });
const name = T.String({
  minLength: 1,
  maxLength: 512,
  pattern: '^(?![-.])(?!.*\\.\\.)[^\\s~^:?*\\[\\\\\\x00-\\x1f]+$',
});
const remote = T.String({ pattern: '^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$' });
const url = T.String({
  maxLength: 2048,
  pattern:
    '^(?:https://[a-zA-Z0-9.-]+(?::[0-9]+)?/|ssh://(?:[\\w.-]+@)?[\\w.-]+(?::[0-9]+)?/|[\\w.-]+@[\\w.-]+:)[^\\s?#\\x00-\\x1f]+$',
});
const base = { conversationId: text, projectId: text };
const strict = { additionalProperties: false };
const choice = <const K extends string[]>(...values: K) => T.Enum<K>(values);
const operation = choice('merge', 'rebase', 'cherry-pick', 'revert');
const snapshot = T.String({ pattern: '^[0-9a-f]{64}$' });
const action = T.Union([
  T.Object({ kind: T.Literal('commitIndex'), message: text, snapshot }, strict),
  T.Object({ kind: choice('undo', 'prune') }, strict),
  T.Object(
    {
      kind: T.Literal('stash'),
      message: text,
      paths: T.Optional(T.Array(text, { minItems: 1, maxItems: 1000 })),
    },
    strict
  ),
  T.Object(
    { kind: choice('apply', 'pop', 'drop', 'merge', 'rebase', 'cherry-pick', 'revert'), hash },
    strict
  ),
  T.Object({ kind: T.Literal('reset'), hash, mode: choice('soft', 'mixed', 'hard') }, strict),
  T.Object({ kind: choice('continue', 'abort', 'skip'), operation }, strict),
  T.Object({ kind: choice('tag', 'branch'), name, hash }, strict),
  T.Object({ kind: choice('deleteTag', 'deleteBranch'), name }, strict),
  T.Object({ kind: T.Literal('rename'), name, next: name }, strict),
  T.Object({ kind: choice('addRemote', 'editRemote'), name: remote, url }, strict),
  T.Object({ kind: T.Literal('removeRemote'), name: remote }, strict),
  T.Object({ kind: choice('pushTag', 'deleteRemoteTag', 'publish'), name, remote }, strict),
  T.Object({ kind: choice('sync', 'pullMerge', 'pullRebase', 'push'), upstream: text }, strict),
  T.Object({ kind: T.Literal('lease'), upstream: text, hash }, strict),
  T.Object(
    {
      kind: T.Literal('lines'),
      mode: choice('stage', 'unstage', 'discard', 'commit'),
      path: text,
      snapshot,
      lines: T.Array(T.Integer({ minimum: 0, maximum: 2000000 }), {
        minItems: 1,
        maxItems: 100000,
      }),
      message: T.Optional(text),
    },
    strict
  ),
  T.Object(
    {
      kind: T.Literal('resolve'),
      path: text,
      snapshot,
      choices: T.Array(choice('current', 'incoming', 'both'), { maxItems: 10000 }),
    },
    strict
  ),
]);
export const gitActionSchema = T.Object(
  {
    ...base,
    expected: T.Object(
      { head: T.Union([hash, T.Null()]), branch: T.Union([text, T.Null()]) },
      strict
    ),
    action,
  },
  strict
);
export const gitLogSchema = T.Object(
  {
    ...base,
    filter: T.Object(
      {
        skip: T.Integer({ minimum: 0, maximum: 10000000 }),
        ref: T.Optional(hash),
        query: T.Optional(text),
        author: T.Optional(text),
        path: T.Optional(text),
        since: T.Optional(T.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
        until: T.Optional(T.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
      },
      strict
    ),
  },
  strict
);
export const gitInspectSchema = T.Object(
  { ...base, path: text, scope: choice('staged', 'unstaged', 'conflict') },
  strict
);
export const gitBlameSchema = T.Object({ ...base, path: text, hash: T.Optional(hash) }, strict);
export type GitActionRequest = Static<typeof gitActionSchema>;
export type GitAction = GitActionRequest['action'];
export type GitLogRequest = Static<typeof gitLogSchema>;
export type GitInspectRequest = Static<typeof gitInspectSchema>;
export type GitBlameRequest = Static<typeof gitBlameSchema>;
export type GitOperation = Static<typeof operation>;
export type GitRef = { name: string; hash: string };
export interface GitRefs {
  branches: GitRef[];
  remoteBranches: GitRef[];
  tags: GitRef[];
  stashes: GitRef[];
  remotes: { name: string; url: string }[];
}
export interface GitLogRow extends GitHistoryEntry {
  parents: string[];
  refs: string[];
  message: string;
}
export interface GitLine {
  id: number;
  added: boolean;
  number: number;
  text: string;
}
export interface GitInspection {
  snapshot: string;
  hunks: GitLine[][];
  conflicts: { offset: number; current: string; incoming: string }[];
}
export interface GitAttribution {
  line: number;
  hash: string;
  author: string;
  date: number;
  subject: string;
  text: string;
}
export type GitReadResult<T> = ({ ok: true } & T) | GitFailure;
