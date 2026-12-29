import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parseSwarmEvent, type SwarmEvent } from '@shared/swarm';

/**
 * 从权威父会话 JSONL 只读提取所有合法的 swarm_*_v1 自定义条目。
 * 校验文件必须落在 sessionDir 真实路径边界内（防符号链接与路径穿越），损坏条目安全跳过。
 */
export function readSwarmEventsFromJsonl(
  sessionFile: string | undefined,
  sessionDir: string
): SwarmEvent[] {
  if (!sessionFile) return [];
  let rootReal: string;
  let fileReal: string;
  try {
    rootReal = realpathSync(path.resolve(sessionDir));
    fileReal = realpathSync(path.resolve(sessionFile));
  } catch {
    return [];
  }
  if (!fileReal.startsWith(`${rootReal}${path.sep}`)) return [];
  let raw: string;
  try {
    raw = readFileSync(fileReal, 'utf8');
  } catch {
    return [];
  }
  const events: SwarmEvent[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const record = parsed as { type?: unknown; customType?: unknown; data?: unknown };
    if (record.type !== 'custom' || typeof record.customType !== 'string') continue;
    if (!record.customType.startsWith('swarm_')) continue;
    const event = parseSwarmEvent(record.customType, record.data);
    if (event) events.push(event);
  }
  return events;
}
