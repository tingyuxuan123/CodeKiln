import type { FileChangeStats, ProjectedEditDiff } from '@shared/types/fileChanges';

// 小块也交给 Worker，避免首个围栏在主线程初始化正则引擎。
export function highlightPolicy(code: string, streaming = false) {
  if (streaming || code.length > 60_000) return 'plain';
  let lines = 1;
  let start = 0;
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '\n' || code[i] === '\r') {
      if (++lines > 1500) return 'plain';
      if (code[i] === '\r' && code[i + 1] === '\n') i++;
      start = i + 1;
    } else if (i - start >= 4096) return 'plain';
  }
  return 'worker';
}

type Plan =
  | { mode: 'preview' }
  | { mode: 'regular' }
  | { mode: 'replacement' | 'bounded'; rewrite: FileChangeStats };

// 仅在求差 Worker 执行。保留行尾换行，按 fileChangeStats 的规则忽略 CRLF 差异。
export function diffBudgetPolicy({ oldText, newText, stats, truncated }: ProjectedEditDiff): Plan {
  if (truncated || oldText.length + newText.length > 512_000) return { mode: 'preview' };
  const lines = (s: string) => s.replace(/\r\n/g, '\n').match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const before = lines(oldText);
  const after = lines(newText);
  const total = before.length + after.length;
  if (
    total > 30_000 ||
    before.some((line) => line.length > 4096) ||
    after.some((line) => line.length > 4096)
  )
    return { mode: 'preview' };
  let start = 0;
  let left = before.length,
    right = after.length;
  while (start < left && start < right && before[start] === after[start]) start++;
  while (left > start && right > start && before[left - 1] === after[right - 1]) {
    left--;
    right--;
  }
  const rewrite = {
    firstChangedLine: start + 1,
    removed: left - start,
    added: right - start,
    largeRewrite: true,
  } as const;
  if (
    stats?.largeRewrite &&
    stats.firstChangedLine === rewrite.firstChangedLine &&
    stats.added === rewrite.added &&
    stats.removed === rewrite.removed &&
    (rewrite.added || rewrite.removed)
  ) {
    return { mode: 'replacement', rewrite };
  }
  return total <= 240 && oldText.length + newText.length <= 16_000
    ? { mode: 'regular' }
    : { mode: 'bounded', rewrite };
}
