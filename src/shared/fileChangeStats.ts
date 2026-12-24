import { diffLines } from 'diff';
import type { FileChangeStats } from './types/fileChanges';

function replacementRange(oldText: string, newText: string): FileChangeStats {
  const lines = (text: string) => text.replace(/\r\n/g, '\n').match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const before = lines(oldText);
  const after = lines(newText);
  let start = 0;
  let left = before.length;
  let right = after.length;
  while (start < left && start < right && before[start] === after[start]) start++;
  while (left > start && right > start && before[left - 1] === after[right - 1]) {
    left--;
    right--;
  }
  return {
    added: right - start,
    removed: left - start,
    firstChangedLine: start + 1,
    largeRewrite: true,
  };
}

/** Match the line tokens used by CodeView's createTwoFilesPatch, including final newlines. */
export function fileChangeStats(oldText: string, newText: string): FileChangeStats {
  let added = 0;
  let removed = 0;
  let firstChangedLine = 1;
  const parts = diffLines(oldText, newText, {
    stripTrailingCr: true,
    timeout: 100,
    maxEditLength: 4096,
  });
  if (!parts) return replacementRange(oldText, newText);
  for (const part of parts) {
    if (part.added) added += part.count;
    else if (part.removed) removed += part.count;
    else if (!added && !removed) firstChangedLine += part.count;
  }
  return { added, removed, firstChangedLine: added || removed ? firstChangedLine : 1 };
}
