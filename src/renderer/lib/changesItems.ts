import {
  type CodeViewDiffItem,
  type FileContents,
  type FileDiffMetadata,
  parseDiffFromFile,
  processFile,
} from '@pierre/diffs';
import type { FileChangeStats } from '@shared/types/fileChanges';
import { FILE_HEADERS_ONLY, formatPatch } from 'diff';
import { diffCacheKey } from './diffCacheKey';
import { fileLanguage } from './fileLanguage';
import type { SessionChangeFile } from './sessionChanges';

interface MemoEntry {
  oldText: string;
  newText: string;
  collapsed: boolean;
  version: number;
  fileDiff: FileDiffMetadata;
  rewrite?: boolean;
}

/** Don't run an unbounded second Myers pass on a known high-distance rewrite. */
function parseReplacement(before: FileContents, after: FileContents, stats: FileChangeStats) {
  const { firstChangedLine: start, removed, added } = stats;
  const lines: string[] = [];
  const append = (text: string, prefix: string, count: number) => {
    const parts = text.split('\n');
    for (let i = start - 1; i < start - 1 + count; i++) {
      lines.push(prefix + parts[i]);
      if (i === parts.length - 1) lines.push('\\ No newline at end of file');
    }
  };
  append(before.contents, '-', removed);
  append(after.contents, '+', added);
  const patch = formatPatch(
    {
      oldFileName: before.name,
      newFileName: after.name,
      oldHeader: undefined,
      newHeader: undefined,
      hunks: [{ oldStart: start, oldLines: removed, newStart: start, newLines: added, lines }],
    },
    FILE_HEADERS_ONLY
  );
  const parsed = processFile(patch, { oldFile: before, newFile: after });
  if (!parsed) throw new Error('Unable to parse replacement');
  return parsed;
}

/** 按 item id 记住上次的内容/折叠态/version；CodeView 只在 version 变时才更新 item */
export type ChangeItemMemo = Map<string, MemoEntry>;

export function buildChangeItems(
  files: (SessionChangeFile & { rewrite?: FileChangeStats })[],
  collapsedIds: ReadonlySet<string>,
  memo: ChangeItemMemo,
  options: { ignoreLineEndings?: boolean } = {}
): CodeViewDiffItem[] {
  const seen = new Set<string>();
  const items = files.map((file) => {
    const id = `diff:${file.path}`;
    seen.add(id);
    const collapsed = collapsedIds.has(id);
    const prev = memo.get(id);
    const oldText = options.ignoreLineEndings ? file.oldText.replace(/\r\n/g, '\n') : file.oldText;
    const newText = options.ignoreLineEndings ? file.newText.replace(/\r\n/g, '\n') : file.newText;
    const rewrite = !!file.rewrite;
    const contentChanged =
      !prev || prev.oldText !== oldText || prev.newText !== newText || prev.rewrite !== rewrite;
    const lang = fileLanguage(file.path);
    const before = { name: file.path, contents: oldText, lang };
    const after = { name: file.path, contents: newText, lang };
    const fileDiff =
      contentChanged || !prev
        ? file.rewrite
          ? parseReplacement(before, after, file.rewrite)
          : parseDiffFromFile(before, after)
        : prev.fileDiff;
    if (contentChanged || !prev)
      fileDiff.cacheKey = diffCacheKey(file.path, oldText, newText) + (rewrite ? ':rewrite' : '');
    const version = !prev
      ? 0
      : contentChanged || prev.collapsed !== collapsed
        ? prev.version + 1
        : prev.version;
    memo.set(id, { oldText, newText, collapsed, version, fileDiff, rewrite });
    return { id, type: 'diff' as const, fileDiff, version, collapsed };
  });
  for (const id of memo.keys()) if (!seen.has(id)) memo.delete(id);
  return items;
}
