import { type BrowserTarget, parseBrowserTarget } from './target';

/**
 * 回执里的路由事实：这次请求实际落在哪个浏览器。
 * 只有 Main 分派时写入；模型对该会话的描述不构成证据，时间线也不自行猜测。
 */
export const BROWSER_TARGET_FIELD = 'browserTarget';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** 只给对象结果加一个字段，原有字段与顺序不动；非对象结果原样返回。 */
export function withBrowserTarget<T>(value: T, target: BrowserTarget): T {
  if (!isRecord(value)) return value;
  return { ...value, [BROWSER_TARGET_FIELD]: target } as T;
}

/** 读回执里的目标；缺字段、非法值一律当作「没有回执」。 */
export function browserTargetOf(value: unknown): BrowserTarget | undefined {
  if (!isRecord(value)) return undefined;
  return parseBrowserTarget(value[BROWSER_TARGET_FIELD]) ?? undefined;
}
