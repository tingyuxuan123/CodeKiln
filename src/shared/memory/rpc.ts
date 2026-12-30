import { parseSessionIdentity, type SessionIdentity } from '../builtinAgents';
import type { MemoryWriteRequest } from './types';
import { parseMemoryWriteRequest } from './validate';

export type MemoryAction =
  | { type: 'memory-write'; request: MemoryWriteRequest }
  | { type: 'memory-resident' }
  | { type: 'context-remote-query'; tool: string; args: Record<string, unknown> }
  | { type: 'publish-wiki'; consumed: string[]; manifest_revision: number; summary: string };
export type MemoryRequest = MemoryAction & { identity: SessionIdentity; requestId: string };
export type MemoryQueryCancel = {
  type: 'context-remote-query';
  identity: SessionIdentity;
  requestId: string;
  cancel: true;
};
export type MemoryResult = {
  type: 'memory-rpc-result';
  identity: SessionIdentity;
  requestId: string;
  result:
    | { ok: true; value: unknown }
    | { ok: false; error: string; code?: string; read_with?: string };
};
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
function only(v: Record<string, unknown>, keys: string[]) {
  return Object.keys(v).every((k) => keys.includes(k));
}
function base(v: Record<string, unknown>) {
  const identity = parseSessionIdentity(v.identity);
  if (
    !identity ||
    !object(v.identity) ||
    !only(v.identity, ['sessionId', 'generation']) ||
    typeof v.requestId !== 'string' ||
    !v.requestId.trim() ||
    v.requestId.length > 128
  )
    return null;
  return { identity, requestId: v.requestId };
}
const baseKeys = ['type', 'requestId', 'identity'];
export function parseMemoryQueryCancel(v: unknown): MemoryQueryCancel | null {
  if (
    !object(v) ||
    v.type !== 'context-remote-query' ||
    v.cancel !== true ||
    !only(v, [...baseKeys, 'cancel'])
  )
    return null;
  const id = base(v);
  return id ? { ...id, type: v.type, cancel: true } : null;
}

export function parseMemoryRequest(v: unknown): MemoryRequest | null {
  if (!object(v)) return null;
  const id = base(v);
  if (!id) return null;
  if (v.type === 'memory-resident' && only(v, baseKeys)) return { ...id, type: v.type };
  if (v.type === 'memory-write' && only(v, [...baseKeys, 'request'])) {
    try {
      return { ...id, type: v.type, request: parseMemoryWriteRequest(v.request) };
    } catch {
      return null;
    }
  }
  if (
    v.type === 'context-remote-query' &&
    only(v, [...baseKeys, 'tool', 'args']) &&
    typeof v.tool === 'string' &&
    [
      'read_context',
      'search_context',
      'context_outline',
      'read_delivery',
      'resolve-source',
    ].includes(v.tool) &&
    object(v.args) &&
    !('path' in v.args) &&
    !('sessionFile' in v.args)
  )
    return { ...id, type: v.type, tool: v.tool, args: v.args };
  if (
    v.type === 'publish-wiki' &&
    only(v, [...baseKeys, 'consumed', 'manifest_revision', 'summary']) &&
    Array.isArray(v.consumed) &&
    v.consumed.length <= 4096 &&
    v.consumed.every((item) => typeof item === 'string' && /^n\d{4,}$/.test(item)) &&
    typeof v.manifest_revision === 'number' &&
    Number.isSafeInteger(v.manifest_revision) &&
    v.manifest_revision >= 0 &&
    typeof v.summary === 'string' &&
    v.summary.trim().length > 0 &&
    v.summary.length <= 1024
  ) {
    return {
      ...id,
      type: v.type,
      consumed: [...v.consumed],
      manifest_revision: v.manifest_revision,
      summary: v.summary,
    };
  }
  return null;
}
export function parseMemoryResult(v: unknown): MemoryResult | null {
  if (
    !object(v) ||
    v.type !== 'memory-rpc-result' ||
    !only(v, [...baseKeys, 'result']) ||
    !object(v.result)
  )
    return null;
  const id = base(v);
  if (!id) return null;
  const r = v.result;
  if (r.ok === true && only(r, ['ok', 'value']) && object(r.value))
    return { ...id, type: v.type, result: { ok: true, value: r.value } };
  if (
    r.ok === false &&
    only(r, ['ok', 'error', 'code', 'read_with']) &&
    typeof r.error === 'string' &&
    (r.code === undefined || typeof r.code === 'string') &&
    (r.read_with === undefined || typeof r.read_with === 'string')
  )
    return {
      ...id,
      type: v.type,
      result: {
        ok: false,
        error: r.error,
        ...(r.code ? { code: r.code } : {}),
        ...(r.read_with ? { read_with: r.read_with } : {}),
      },
    };
  return null;
}
