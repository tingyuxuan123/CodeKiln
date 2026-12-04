import { utf8Length } from './insertText';

/**
 * 外置浏览器桥：CodeKiln 与用户自己浏览器里的扩展之间的线上协议。
 * 纯校验，不做任何 I/O —— Main 负责 socket，扩展负责页面动作。
 *
 * 协议形状沿用扩展既有实现：Main 发 `{id, method, params}`，扩展回
 * `{id, result}` 或 `{id, error}`；扩展自己发起 `{type:'hello'}` 与
 * `{type:'event', event, …}`。改这里必须同步 background.js。
 */
export const EXTERNAL_BRIDGE_PROTOCOL = 1;

/** 单条消息上限：扩展被攻破时也不能把 Main 拖垮。 */
export const EXTERNAL_BRIDGE_MAX_MESSAGE_BYTES = 1024 * 1024;

/**
 * 外置后端真正实现的语义 op 闭集。不在集合里的 op 一律拒绝，
 * 不静默降级 —— 否则模型会以为操作发生在用户的浏览器里。
 */
export const EXTERNAL_BROWSER_OPS = [
  'act',
  'navigate',
  'snapshot',
  'click',
  'type',
  'fill',
  'press_key',
  'scroll',
  'select_option',
  'click_xy',
  'drag',
  'highlight',
  'bounding_box',
  'screenshot',
  'tabs',
  'close',
  'navigation',
  'read_text',
  'read_elements',
  'hover',
  'set_checked',
  'scroll_into_view',
  'wait',
] as const;
export type ExternalBrowserOp = (typeof EXTERNAL_BROWSER_OPS)[number];

const EXTERNAL_OP_SET: ReadonlySet<string> = new Set(EXTERNAL_BROWSER_OPS);

/** 内置专有、外置没有对应物的 op：拒绝时给出人能读懂的理由。 */
const UNSUPPORTED_REASONS: Readonly<Record<string, string>> = {
  cdp: 'arbitrary CDP would bypass every domain and input check on the user browser',
  device: 'device emulation belongs to the built-in browser',
  history: 'the external browser keeps its own history',
  downloads: "downloads stay the browser's, not the agent's",
  lock: 'there is no panel to lock in the user browser',
  plugin_copy_selection: 'plugin page bridges run only in the built-in browser',
  plugin_insert_text: 'plugin page bridges run only in the built-in browser',
  plugin_read_wps_range: 'plugin page bridges run only in the built-in browser',
};

export function isExternalBrowserOp(op: string): op is ExternalBrowserOp {
  return EXTERNAL_OP_SET.has(op);
}

/**
 * 外置模式下放行前的最后一道闸。故意把两种拒绝分开：
 * 拼错的 op 是调用方 bug，已知不支持的 op 是产品边界。
 */
export function assertExternalBrowserOp(op: string): asserts op is ExternalBrowserOp {
  if (EXTERNAL_OP_SET.has(op)) return;
  const reason = UNSUPPORTED_REASONS[op];
  if (reason)
    throw new Error(`Browser op ${op} is not available for the external browser: ${reason}`);
  throw new Error(`Unknown browser op: ${op || '(empty)'}`);
}

/** 配对令牌：32 字节 hex。用户粘贴一次，扩展存进 chrome.storage.local。 */
const PAIRING_TOKEN = /^[0-9a-f]{64}$/;

/** 粘贴会带上空间、换行、分组连字符：先抹掉再判，不因为格式让用户配对失败。 */
export function normalizePairingToken(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const token = value.replace(/[\s-]+/g, '').toLowerCase();
  return PAIRING_TOKEN.test(token) ? token : null;
}

const BRIDGE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const BRIDGE_METHOD = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)?$/;
const BRIDGE_EVENT = /^[A-Za-z][A-Za-z0-9.-]{0,63}$/;
const MAX_CAPABILITIES = 32;
const MAX_CAPABILITY = 64;
const MAX_LABEL = 256;

export interface ExternalBridgeHello {
  kind: 'hello';
  protocol: number;
  capabilities: string[];
  browser: string;
  engine: string;
  version: string;
  fileAccess: boolean | null;
  /** 浏览器可执行文件路径，由 native host 补；WebSocket 下没有。 */
  path: string | null;
}

export type ExternalBridgeInbound =
  | ExternalBridgeHello
  | { kind: 'result'; id: string; result: unknown }
  | { kind: 'error'; id: string; error: string }
  | { kind: 'event'; event: string; payload: Record<string, unknown> };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const label = (value: unknown): string =>
  typeof value === 'string' ? value.slice(0, MAX_LABEL) : '';

function parseHello(message: Record<string, unknown>): ExternalBridgeHello | null {
  if (typeof message.protocol !== 'number' || !Number.isInteger(message.protocol)) return null;
  const raw = message.capabilities;
  const capabilities = Array.isArray(raw)
    ? raw
        .filter((item): item is string => typeof item === 'string' && item.length <= MAX_CAPABILITY)
        .slice(0, MAX_CAPABILITIES)
    : [];
  const fileAccess = message.fileAccess;
  return {
    kind: 'hello',
    protocol: message.protocol,
    capabilities,
    browser: label(message.browser),
    engine: label(message.engine),
    version: label(message.version),
    fileAccess: typeof fileAccess === 'boolean' ? fileAccess : null,
    path: typeof message.path === 'string' && message.path.length <= 4096 ? message.path : null,
  };
}

function parseEvent(message: Record<string, unknown>): ExternalBridgeInbound | null {
  const name = message.event;
  if (typeof name !== 'string' || !BRIDGE_EVENT.test(name)) return null;
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(message)) {
    if (key === 'type' || key === 'event') continue;
    payload[key] = value;
  }
  return { kind: 'event', event: name, payload };
}

/**
 * 读一条来自扩展的消息。任何不能完全信任的输入都返回 null：
 * 调用方据此直接把这条丢掉，不猜、不部分接受。
 */
export function parseExternalBridgeMessage(raw: unknown): ExternalBridgeInbound | null {
  if (!isRecord(raw)) return null;
  let encoded: string;
  try {
    encoded = JSON.stringify(raw);
  } catch {
    // 循环引用或 BigInt：不是扩展会发出的东西。
    return null;
  }
  if (utf8Length(encoded) > EXTERNAL_BRIDGE_MAX_MESSAGE_BYTES) return null;
  if (raw.type === 'hello') return parseHello(raw);
  if (raw.type === 'event') return parseEvent(raw);
  const id = raw.id;
  if (typeof id !== 'string' || !BRIDGE_ID.test(id)) return null;
  const hasResult = Object.hasOwn(raw, 'result');
  const hasError = Object.hasOwn(raw, 'error');
  // 既没有结果也没有错误，或两个都给：请求和应答对不上，丢掉。
  if (hasResult === hasError) return null;
  if (hasError) {
    const error = raw.error;
    if (typeof error !== 'string') return null;
    return { kind: 'error', id, error: error.slice(0, MAX_LABEL * 4) };
  }
  return { kind: 'result', id, result: raw.result };
}

/** 写一条发给扩展的请求。畸形入参在序列化前就拒绝，不指望对面兜住。 */
export function serializeExternalBridgeRequest(
  id: string,
  method: string,
  params: Record<string, unknown>
): string {
  if (!BRIDGE_ID.test(id)) throw new Error(`Invalid bridge request id: ${id}`);
  if (!BRIDGE_METHOD.test(method)) throw new Error(`Invalid bridge method: ${method}`);
  return JSON.stringify({ id, method, params });
}
