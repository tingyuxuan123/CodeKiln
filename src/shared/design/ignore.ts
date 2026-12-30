/** 设计包内部的版本历史随 .vetdz 走，不进入外层仓库。 */
export const HISTORY_DIR = '.history';

export const DESIGN_IGNORE_LINES = [
  `${HISTORY_DIR}/`,
  '.snapshots/',
  '.vetd-build/',
  'node_modules/',
  '.notes.json',
  '.moonvy.json',
  '.DS_Store',
  'Thumbs.db',
] as const;

/** 只追加缺失项，保留用户原有内容。已齐全时跳过写入。 */
export function mergeIgnoreLines(existing: string | null): string | null {
  const lines = (existing ?? '').split('\n');
  const present = new Set(lines.map((line) => line.trim()).filter(Boolean));
  const missing = DESIGN_IGNORE_LINES.filter((line) => !present.has(line));
  if (missing.length === 0) return null;
  if (existing === null || existing.trim() === '') return `${DESIGN_IGNORE_LINES.join('\n')}\n`;
  const base = existing.endsWith('\n') ? existing : `${existing}\n`;
  return `${base}${missing.join('\n')}\n`;
}
