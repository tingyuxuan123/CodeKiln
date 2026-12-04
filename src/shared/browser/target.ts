/**
 * 本会话用哪个浏览器。默认内置：外置是更高的权限（用户的登录态、扩展、
 * 内网站点），必须由用户主动选择，不能由模型或默认值决定。
 */

export const BROWSER_TARGETS = ['builtin', 'external'] as const;
export type BrowserTarget = (typeof BROWSER_TARGETS)[number];

export function parseBrowserTarget(value: unknown): BrowserTarget | null {
  return typeof value === 'string' && (BROWSER_TARGETS as readonly string[]).includes(value)
    ? (value as BrowserTarget)
    : null;
}

/** 渲染层只拿到可观察状态，不接触原生宿主的连接凭据。 */
export interface ExternalBrowserUiState {
  target: BrowserTarget;
  connected: boolean;
  browser: string | null;
  engine: string | null;
  unavailableReason: string | null;
}

export type ExternalBrowserChange = { connected: boolean; sessionId?: string };
