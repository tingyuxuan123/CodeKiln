import { fileChangeStats } from '@shared/fileChangeStats';
import { toWorkspaceRelativePath } from '@shared/markdownLinks';
import type { ProjectedEditDiff, TurnDiffRef, TurnDiffSnapshot } from '@shared/types/fileChanges';
import { fileChangeKeys } from '@/lib/fileChangeKeys';
import { type TimelineItem, toProjectRelativePath } from '@/stores/sessions/timeline';
import { toolLineDelta } from './toolLineDelta';

type ToolItem = Extract<TimelineItem, { kind: 'tool' }>;

export interface TurnFileChange {
  path: string;
  added: number;
  removed: number;
  firstChangedLine?: number;
  largeRewrite?: true;
  snapshot?: TurnDiffSnapshot;
  /** Only present when the complete snapshots need to be fetched from Main. */
  refs?: TurnDiffRef[];
  partialTurn?: true;
}

export interface TurnFileSummary {
  added: number;
  removed: number;
  /** 按改动量（增+删）降序；同量按路径 */
  files: TurnFileChange[];
}

/** 行 key `${absIndex}-${part}` 的消息绝对下标 */
const messageIndexOf = (key: string): number => Number(key.split('-')[0]);

function* toolRows(items: readonly TimelineItem[]): Generator<ToolItem> {
  for (const item of items) {
    if (item.kind === 'tool') yield item;
    else if (item.kind === 'tool-group') yield* toolRows(item.children);
  }
}

interface Operation {
  change?: ProjectedEditDiff;
  ref?: TurnDiffRef;
  added: number;
  removed: number;
}

function mergeFile(path: string, operations: Operation[], partialTurn: boolean): TurnFileChange {
  const first = operations[0].change;
  const last = operations[operations.length - 1].change;
  if (!partialTurn && first && last && !first.truncated && !last.truncated) {
    const snapshot = { oldText: first.oldText, newText: last.newText };
    const stats = operations.length === 1 ? first.stats : undefined;
    return { path, snapshot, ...(stats ?? fileChangeStats(snapshot.oldText, snapshot.newText)) };
  }
  // A truncated preview (or a legacy replacement block) isn't a file. Never diff it as one.
  const refs = operations.flatMap((op) => op.ref ?? []);
  const file: TurnFileChange = { path, added: 0, removed: 0 };
  if (refs.length === operations.length) file.refs = refs;
  if (operations.length === 1 && first?.stats?.largeRewrite) file.largeRewrite = true;
  if (partialTurn) file.partialTurn = true;
  for (const op of operations) {
    file.added += op.added;
    file.removed += op.removed;
    const line = op.change?.stats?.firstChangedLine;
    if (line) file.firstChangedLine = Math.min(file.firstChangedLine ?? line, line);
  }
  return file;
}

export function summarizeTurnFiles(files: TurnFileChange[]): TurnFileSummary {
  files.sort((a, b) => b.added + b.removed - (a.added + a.removed) || a.path.localeCompare(b.path));
  return {
    added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0),
    files,
  };
}

/**
 * 每轮结束时按文件汇总本轮工具改动（edit / write / apply_patch，真正落盘的才算）。
 * 键为该轮最终回复所在消息的绝对下标；没改文件、未结束的轮没有条目。
 * bash 等命令改的文件不计——与 ZCode 同口径，只认工具写盘。
 */
export function turnFileChanges(
  items: readonly TimelineItem[],
  cwd?: string,
  historyBaseIndex = 0
): Map<number, TurnFileSummary> {
  const result = new Map<number, TurnFileSummary>();
  const pending = new Map<string, Operation[]>();
  let partialTurn = historyBaseIndex > 0;
  const add = (tool: ToolItem, rawPath: string, change?: ProjectedEditDiff, index = 0) => {
    const relative = toProjectRelativePath(rawPath, cwd);
    const path = toWorkspaceRelativePath(relative) ?? relative;
    if (!path) return;
    const delta = change
      ? (change.stats ??
        (change.truncated ? null : fileChangeStats(change.oldText, change.newText)))
      : toolLineDelta(tool);
    if (!delta && !change) return;
    const operations = pending.get(path) ?? [];
    operations.push({
      change,
      ref: tool.fileToolCallId ? { toolCallId: tool.fileToolCallId, index } : undefined,
      added: delta?.added ?? 0,
      removed: delta?.removed ?? 0,
    });
    pending.set(path, operations);
  };
  for (const item of items) {
    if (item.kind === 'user') {
      pending.clear();
      partialTurn = false;
      continue;
    }
    if (item.kind === 'tool' || item.kind === 'tool-group') {
      const tools = [...toolRows([item])];
      const landed = fileChangeKeys(tools);
      for (const tool of tools) {
        if (!landed.has(tool.key)) continue;
        if (tool.name === 'apply_patch') {
          tool.fileChanges?.forEach((change, index) => {
            add(tool, change.path, change, index);
          });
          continue;
        }
        add(tool, tool.summary, tool.editDiff);
      }
      continue;
    }
    if (item.kind === 'text' && item.turnEnd && !item.streaming) {
      if (pending.size > 0) {
        const files = Array.from(pending, ([path, operations]) =>
          mergeFile(path, operations, partialTurn)
        );
        result.set(messageIndexOf(item.key), summarizeTurnFiles(files));
      }
      pending.clear();
    }
  }
  return result;
}
