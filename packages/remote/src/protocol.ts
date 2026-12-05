import { hasControls } from './validation';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Hello = {
  type: 'hello';
  minVersion: number;
  maxVersion: number;
  features: string[];
  resume?: { token: string; seq: number };
};
export type RpcResponse = { type: 'res'; id: string; seq?: number } & (
  | { ok: true; result: Json }
  | { ok: false; error: { code: string; message: string } }
);
export type RpcEvent = { type: 'evt'; event: string; data: Json; seq?: number };
export type ProtocolMessage =
  | Hello
  | { type: 'welcome'; version: number; features: string[]; token: string; resumed: boolean }
  | { type: 'req'; id: string; method: string; params: Json }
  | RpcResponse
  | RpcEvent
  | { type: 'ack'; seq: number }
  | { type: 'pace'; mode: 'foreground' | 'background' }
  | { type: 'closing'; reason: string }
  | { type: 'resync' }
  | { type: 'standby.promote' };
function record(v: unknown): Record<string, unknown> {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.getPrototypeOf(v) !== Object.prototype
  )
    throw new Error('Expected plain object');
  return v as Record<string, unknown>;
}
function fields(v: Record<string, unknown>, required: string[], optional: string[] = []): void {
  if (
    required.some((k) => !Object.hasOwn(v, k)) ||
    Object.keys(v).some((k) => !required.includes(k) && !optional.includes(k))
  )
    throw new Error('Invalid fields');
}
function text(v: unknown, max = 256): asserts v is string {
  if (typeof v !== 'string' || !v.length || v.length > max || hasControls(v))
    throw new Error('Invalid string');
}
function seq(v: unknown): asserts v is number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0)
    throw new Error('Invalid integer');
}
function features(v: unknown): void {
  if (!Array.isArray(v) || v.length > 64 || new Set(v).size !== v.length)
    throw new Error('Invalid features');
  for (const f of v) text(f);
}
function json(v: unknown, depth = 0, budget = { n: 0 }): void {
  if (depth > 64 || ++budget.n > 1000000) throw new Error('JSON too complex');
  if (
    v === null ||
    typeof v === 'boolean' ||
    typeof v === 'string' ||
    (typeof v === 'number' && Number.isFinite(v))
  )
    return;
  if (Array.isArray(v)) {
    for (const x of v) json(x, depth + 1, budget);
    return;
  }
  for (const [k, x] of Object.entries(record(v))) {
    if (k === '__proto__') throw new Error('Unsafe key');
    json(x, depth + 1, budget);
  }
}
export function parseMessage(input: unknown): ProtocolMessage {
  const v = record(input);
  switch (v.type) {
    case 'hello': {
      fields(v, ['type', 'minVersion', 'maxVersion', 'features'], ['resume']);
      seq(v.minVersion);
      seq(v.maxVersion);
      if (v.minVersion < 1 || v.maxVersion < v.minVersion) throw new Error('Version range');
      features(v.features);
      if (v.resume !== undefined) {
        const r = record(v.resume);
        fields(r, ['token', 'seq']);
        text(r.token);
        seq(r.seq);
      }
      break;
    }
    case 'welcome':
      fields(v, ['type', 'version', 'features', 'token', 'resumed']);
      seq(v.version);
      if (v.version < 1 || typeof v.resumed !== 'boolean') throw new Error('Invalid welcome');
      text(v.token);
      features(v.features);
      break;
    case 'req':
      fields(v, ['type', 'id', 'method', 'params']);
      text(v.id);
      text(v.method);
      json(v.params);
      break;
    case 'res':
      text(v.id);
      if (v.ok === true) {
        fields(v, ['type', 'id', 'ok', 'result'], ['seq']);
        json(v.result);
      } else if (v.ok === false) {
        fields(v, ['type', 'id', 'ok', 'error'], ['seq']);
        const e = record(v.error);
        fields(e, ['code', 'message']);
        text(e.code);
        text(e.message, 8192);
      } else throw new Error('Invalid result');
      if (v.seq !== undefined) seq(v.seq);
      break;
    case 'evt':
      fields(v, ['type', 'event', 'data'], ['seq']);
      text(v.event);
      json(v.data);
      if (v.seq !== undefined) seq(v.seq);
      break;
    case 'ack':
      fields(v, ['type', 'seq']);
      seq(v.seq);
      break;
    case 'pace':
      fields(v, ['type', 'mode']);
      if (v.mode !== 'foreground' && v.mode !== 'background') throw new Error('Invalid pace');
      break;
    case 'closing':
      fields(v, ['type', 'reason']);
      text(v.reason, 8192);
      break;
    case 'resync':
    case 'standby.promote':
      fields(v, ['type']);
      break;
    default:
      throw new Error('Unknown message');
  }
  return v as ProtocolMessage;
}
export function negotiateVersion(hello: Hello, min = 1, max = 1): number {
  parseMessage(hello);
  const version = Math.min(max, hello.maxVersion);
  if (version < Math.max(min, hello.minVersion)) throw new Error('Incompatible versions');
  return version;
}
