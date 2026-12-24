import { takeSnapshotTail } from '@shared/snapshotTail';
import type { ProjectedMessage } from '@shared/types/agent';
import { projectMessage } from './projection';

export interface ResumeSnapshotPayload {
  messages: ProjectedMessage[];
  baseIndex: number;
}

export function projectMessages(raw: unknown[]): ProjectedMessage[] {
  return raw.map(projectMessage).filter((message): message is ProjectedMessage => message !== null);
}

/** File-tool snapshots can dwarf the actual page. Charge only their bounded projection,
 * keeping the original limits and byte accounting for unrelated messages and pair clients. */
export function projectHistoryWindow(raw: unknown[], end: number): ResumeSnapshotPayload {
  const projected = new Map<unknown, ProjectedMessage | null>();
  const fileTool = (name: unknown) => name === 'write' || name === 'edit' || name === 'apply_patch';
  const window = takeSnapshotTail(raw, end, (message) => {
    if (!message || typeof message !== 'object' || !('role' in message)) return message;
    const isResult =
      message.role === 'toolResult' && 'toolName' in message && fileTool(message.toolName);
    const isCall =
      message.role === 'assistant' &&
      'content' in message &&
      Array.isArray(message.content) &&
      message.content.some((part) => part?.type === 'toolCall' && fileTool(part.name));
    if (!isResult && !isCall) return message;
    const value = projectMessage(message);
    projected.set(message, value);
    return value;
  });
  return {
    baseIndex: window.baseIndex,
    messages: window.messages.flatMap(
      (message) => (projected.has(message) ? projected.get(message) : projectMessage(message)) ?? []
    ),
  };
}

/** 尾窗立刻给 UI；是否还要全量由调用方在门外投影，避免挡住 prompt。 */
export function projectResumeTail(raw: unknown[]): {
  immediate: ResumeSnapshotPayload;
  deferFull: boolean;
} {
  const window = projectHistoryWindow(raw, raw.length);
  return {
    immediate: window,
    deferFull: window.baseIndex > 0 || window.messages.length !== raw.length,
  };
}
