/** 界面文字大小：控制 `:root` 的 `--font-size-base`（`html { font-size }`），独立于聊天排版与终端。 */
export const UI_FONT_SIZE_DEFAULT = 14;
export const UI_FONT_SIZE_MIN = 10;
export const UI_FONT_SIZE_MAX = 24;

function isValidUiFontSize(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= UI_FONT_SIZE_MIN &&
    value <= UI_FONT_SIZE_MAX
  );
}

/** 本机旧设置或手改坏配置：拒绝字符串与越界值，回落默认 14px。 */
export function normalizeUiFontSize(value: unknown): number {
  return isValidUiFontSize(value) ? value : UI_FONT_SIZE_DEFAULT;
}

/** 配置导入 / IPC 写入边界：只接受 10–24 的整数，坏值一律拒绝。 */
export function parseUiFontSize(value: unknown): number | null {
  return isValidUiFontSize(value) ? value : null;
}

/** 仅用于 v26 → v27 迁移：将旧版兼任根字号的 terminalFontSize 夹回界面范围。 */
export function clampLegacyUiFontSize(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(UI_FONT_SIZE_MAX, Math.max(UI_FONT_SIZE_MIN, Math.round(value)));
}

/** 聊天区补偿系数：抵消根字号缩放，使聊天排版设置精确按 px 生效而不二次放大。 */
export function chatFontCompensation(uiFontSize: unknown): string {
  const resolved = normalizeUiFontSize(uiFontSize);
  return String(UI_FONT_SIZE_DEFAULT / resolved);
}
