import path from 'node:path';
import { type PricingTable, parseUsageModelPricing } from '@shared/usage/pricing';
import { app } from 'electron';
import { readSettings } from '../../ipc/settings';
import { getSharedWorktreeRegistry } from '../worktree/registry';
import {
  buildUsageProjectAliases,
  type UsageProjectAliases,
  type UsageProjectRef,
} from './projectLabel';

function settingsState(settings: Record<string, unknown> | null): Record<string, unknown> | null {
  const store = settings?.['enso-settings'];
  if (!store || typeof store !== 'object') return null;
  const state = (store as Record<string, unknown>).state;
  return state && typeof state === 'object' ? (state as Record<string, unknown>) : null;
}

function readSettingsProjects(): UsageProjectRef[] {
  const projects = settingsState(readSettings())?.projects;
  if (!Array.isArray(projects)) return [];
  const out: UsageProjectRef[] = [];
  for (const raw of projects) {
    if (!raw || typeof raw !== 'object') continue;
    const project = raw as Record<string, unknown>;
    if (typeof project.id !== 'string' || !project.id) continue;
    if (typeof project.path !== 'string' || !project.path) continue;
    out.push({
      id: project.id,
      name: typeof project.name === 'string' ? project.name : '',
      path: project.path,
    });
  }
  return out;
}

export function loadUsageProjectAliases(): UsageProjectAliases {
  return buildUsageProjectAliases({
    projects: readSettingsProjects(),
    worktrees: getSharedWorktreeRegistry(
      path.join(app.getPath('userData'), 'worktrees.json')
    ).usageRecords(),
  });
}

export function loadUsageModelPricing(): PricingTable {
  return parseUsageModelPricing(settingsState(readSettings())?.usageModelPricing);
}

/** 从 settings.json 的 enso-conversations 提取会话标题，按 sessionId 与 sessionFile basename 索引 */
export function loadUsageSessionTitles(): Map<string, string> {
  const titles = new Map<string, string>();
  const settings = readSettings();
  const store = settings?.['enso-conversations'];
  if (!store || typeof store !== 'object') return titles;
  const state = (store as Record<string, unknown>).state;
  if (!state || typeof state !== 'object') return titles;
  const conversations = (state as Record<string, unknown>).conversations;
  if (!conversations || typeof conversations !== 'object') return titles;
  for (const [id, raw] of Object.entries(conversations as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue;
    const conv = raw as Record<string, unknown>;
    const title = typeof conv.title === 'string' ? conv.title.trim() : '';
    if (!title) continue;
    titles.set(id, title);
    if (typeof conv.sessionFile === 'string' && conv.sessionFile) {
      titles.set(path.basename(conv.sessionFile, '.jsonl'), title);
    }
  }
  return titles;
}
