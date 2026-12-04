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

/** 渲染层看到的完整状态：连接情况、可用性、以及抄进扩展的配对令牌。 */
export interface ExternalBrowserUiState {
  target: BrowserTarget;
  connected: boolean;
  browser: string | null;
  engine: string | null;
  /** 只下发给主窗口渲染进程，用于设置页显示。 */
  pairingToken: string | null;
  unavailableReason: string | null;
}
