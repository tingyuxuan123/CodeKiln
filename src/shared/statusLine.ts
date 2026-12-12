/** 仅供旧版本配置同步、迁移和校验。保留原有 ID 和顺序，不驱动桌面用量摘要。 */
export const STATUS_LINE_SEGMENT_IDS = [
  'model',
  'approval',
  'cwd',
  'sessionName',
  'coworkers',
  'tokens',
  'cache',
  'context',
  'requestBody',
  'turns',
  'speed',
  'duration',
  'sessionTime',
  'usage',
] as const;

export type StatusLineSegmentId = (typeof STATUS_LINE_SEGMENT_IDS)[number];

export const DEFAULT_STATUS_LINE_SEGMENTS: readonly StatusLineSegmentId[] = [
  'tokens',
  'cache',
  'context',
];

/** v15 和 v19 的历史迁移需要识别旧版默认值。 */
export const STATUS_LINE_PRESETS = {
  default: DEFAULT_STATUS_LINE_SEGMENTS,
  full: STATUS_LINE_SEGMENT_IDS,
} as const;

/** 保留旧端的顺序与显式空数组，过滤未知项并去重。 */
export function normalizeStatusLineSegments(value: unknown): StatusLineSegmentId[] {
  if (!Array.isArray(value)) return [...DEFAULT_STATUS_LINE_SEGMENTS];
  const valid = new Set<string>(STATUS_LINE_SEGMENT_IDS);
  const seen = new Set<string>();
  const next: StatusLineSegmentId[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !valid.has(entry) || seen.has(entry)) continue;
    seen.add(entry);
    next.push(entry as StatusLineSegmentId);
  }
  return next;
}
