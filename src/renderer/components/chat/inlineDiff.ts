import { type FileDiffMetadata, processFile } from '@pierre/diffs';
import type { FileChangeStats, ProjectedEditDiff } from '@shared/types/fileChanges';
import { createTwoFilesPatch } from 'diff';
import { buildChangeItems } from '@/lib/changesItems';
import { diffCacheKey } from '@/lib/diffCacheKey';
import { fileLanguage } from '@/lib/fileLanguage';
import { diffBudgetPolicy } from './renderBudget';

export type DiffInput = ProjectedEditDiff & { path: string };
export type DiffResult = {
  fileDiff?: FileDiffMetadata;
  replacement?: FileChangeStats;
  preview?: ProjectedEditDiff;
};

// Worker 专用。池只接收 FileDiffMetadata，不能代为求差。即使求差在后台，
// 仍要限制挂给非虚拟 FileDiff 的行数，避免一次性构建几千行 DOM。
export function parseInlineDiff(input: DiffInput): DiffResult | null {
  const plan = diffBudgetPolicy(input);
  if (plan.mode === 'preview') return null;
  const { path } = input;
  const oldText = input.oldText.replace(/\r\n/g, '\n');
  const newText = input.newText.replace(/\r\n/g, '\n');
  const file = { path, oldText, newText };
  function replacement(range: FileChangeStats): DiffResult {
    const { firstChangedLine, removed, added } = range;
    if (removed + added <= 240) {
      const [item] = buildChangeItems([{ ...file, rewrite: range }], new Set(), new Map());
      return { fileDiff: item.fileDiff, replacement: range };
    }
    const start = firstChangedLine - 1;
    const excerpt = (text: string, count: number) =>
      text
        .match(/[^\n]*\n|[^\n]+$/g)
        ?.slice(start, start + count)
        .join('') ?? '';
    return {
      replacement: range,
      preview: { oldText: excerpt(oldText, removed), newText: excerpt(newText, added) },
    };
  }
  if (plan.mode === 'replacement') return replacement(plan.rewrite);
  if (plan.mode === 'regular') {
    const [item] = buildChangeItems([file], new Set(), new Map());
    return { fileDiff: item.fileDiff };
  }
  // 与 fileChangeStats 共用相同的上限，只做一次 Myers。超预算退化为首尾相同区域之间的替换。
  const patch = createTwoFilesPatch(path, path, oldText, newText, undefined, undefined, {
    timeout: 100,
    maxEditLength: 4096,
  });
  if (patch === undefined) return replacement(plan.rewrite);
  const lang = fileLanguage(path);
  const fileDiff = processFile(patch, {
    oldFile: { name: path, contents: oldText, lang },
    newFile: { name: path, contents: newText, lang },
    cacheKey: diffCacheKey(path, oldText, newText),
  });
  if (!fileDiff) return null;
  if (lang) fileDiff.lang = lang;
  if (fileDiff.hunks.reduce((n, h) => n + h.additionLines + h.deletionLines, 0) > 240)
    return replacement(plan.rewrite);
  return { fileDiff };
}
