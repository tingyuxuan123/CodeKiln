import { PAIR_FILE_MAX_BYTES, type PairFileCommand, type PairFileTarget } from '@shared/remoteData';
import { takeSnapshotTail } from '@shared/snapshotTail';

export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
export function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
export function identifier(value: unknown, max = 200): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    ![...value].some((char) => char.charCodeAt(0) < 0x20)
  );
}
export function safeIndex(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
}
export function parsePairFileTarget(value: unknown): PairFileTarget | null {
  const v = record(value);
  return v && onlyKeys(v, ['sessionId']) && identifier(v.sessionId)
    ? { sessionId: v.sessionId }
    : null;
}
/** Local file-adapter validation. Network requests are separately validated by remoteHost/rpc. */
export function parsePairFileCommand(value: unknown): PairFileCommand | null {
  const v = record(value);
  if (!v || !identifier(v.requestId, 100)) return null;
  const target = parsePairFileTarget(v.target);
  if (!target) return null;
  if (v.type === 'file-list' && onlyKeys(v, ['type', 'requestId', 'target']))
    return { type: v.type, requestId: v.requestId, target };
  if (
    v.type === 'file-read' &&
    onlyKeys(v, ['type', 'requestId', 'target', 'fileId', 'offset']) &&
    typeof v.fileId === 'string' &&
    /^[a-f0-9]{64}$/.test(v.fileId) &&
    safeIndex(v.offset, PAIR_FILE_MAX_BYTES)
  )
    return { type: v.type, requestId: v.requestId, target, fileId: v.fileId, offset: v.offset };
  return null;
}

export function sliceHistory(
  messages: unknown[],
  beforeIndex: number
): { messages: unknown[]; baseIndex: number } {
  const end = Math.max(0, Math.min(beforeIndex, messages.length));
  return end === 0 ? { messages: [], baseIndex: 0 } : takeSnapshotTail(messages, end);
}
