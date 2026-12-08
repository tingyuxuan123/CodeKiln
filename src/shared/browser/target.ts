/** 执行回执的落点；external 仅用于读取旧会话，不再是可选目标。 */
export type BrowserTarget = 'builtin' | 'external';

export function parseBrowserTarget(value: unknown): BrowserTarget | null {
  return value === 'builtin' || value === 'external' ? value : null;
}
