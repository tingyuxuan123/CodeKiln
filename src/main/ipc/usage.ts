import { IPC_CHANNELS } from '@shared/types';
import {
  isUsageRange,
  isUsageRangeDays,
  type UsageFilters,
  type UsageLogFilter,
  type UsageQuery,
  type UsageRangeDays,
} from '@shared/usage/types';
import { ipcMain } from 'electron';
import { getUsageSummary } from '../services/usage/usageService';

function str(value: unknown, maxLen = 200): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

function parseFilters(raw: unknown): UsageFilters | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: UsageFilters = {};
  const model = str(obj.model);
  const project = str(obj.project);
  const effort = str(obj.effort, 32);
  if (model) out.model = model;
  if (project) out.project = project;
  if (effort) out.effort = effort;
  if (obj.source === 'main' || obj.source === 'subagent') out.source = obj.source;
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseUsageInput(raw: unknown): UsageRangeDays | UsageQuery | null {
  if (isUsageRangeDays(raw)) return raw;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const query: UsageQuery = {};

  if (obj.range !== undefined) {
    if (!isUsageRange(obj.range)) return null;
    query.range = obj.range;
  }
  if (obj.days !== undefined) {
    if (!isUsageRangeDays(obj.days)) return null;
    query.days = obj.days;
  }
  if (query.range === undefined && query.days === undefined) return null;

  const filters = parseFilters(obj.filters);
  if (filters) query.filters = filters;

  if (typeof obj.selectedDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.selectedDay)) {
    query.selectedDay = obj.selectedDay;
  }
  if (obj.logFilter === 'all' || obj.logFilter === 'error' || obj.logFilter === 'slow') {
    query.logFilter = obj.logFilter as UsageLogFilter;
  }
  const logSearch = str(obj.logSearch, 120);
  if (logSearch) query.logSearch = logSearch;
  const logSessionId = str(obj.logSessionId, 128);
  if (logSessionId) query.logSessionId = logSessionId;

  if (typeof obj.logPage === 'number' && Number.isFinite(obj.logPage) && obj.logPage >= 1) {
    query.logPage = Math.floor(obj.logPage);
  }
  if (
    typeof obj.logPageSize === 'number' &&
    Number.isFinite(obj.logPageSize) &&
    obj.logPageSize >= 10 &&
    obj.logPageSize <= 100
  ) {
    query.logPageSize = Math.floor(obj.logPageSize);
  }

  return query;
}

export function registerUsageHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.USAGE_SUMMARY, (_event, input: unknown) => {
    const parsed = parseUsageInput(input);
    if (parsed === null) return { ok: false, error: 'Invalid range' };
    return getUsageSummary(parsed);
  });
}
