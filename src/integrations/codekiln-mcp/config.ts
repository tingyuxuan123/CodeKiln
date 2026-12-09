import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { base64url } from '../../../packages/remote/src/validation';
import type { HostEndpoint } from './host';
import type { Target } from './tasks';
import { identifier, record } from './values';

export type ProjectSelection = 'all' | string[];
export type ConnectionConfig = { endpoint: HostEndpoint; target: Target };

export interface CatalogProject {
  id: string;
  name: string;
  alias?: string;
  label: string;
}

function parseProjectScope(target: Record<string, unknown>): ProjectSelection | undefined {
  if ('projectId' in target && !('projectIds' in target)) {
    return identifier(target.projectId) ? [target.projectId] : undefined;
  }
  if (!('projectIds' in target) || 'projectId' in target) return undefined;
  if (target.projectIds === 'all') return 'all';
  if (!Array.isArray(target.projectIds) || target.projectIds.length === 0) return undefined;
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of target.projectIds) {
    if (!identifier(item) || seen.has(item)) return undefined;
    seen.add(item);
    ids.push(item);
  }
  return ids;
}

export function parseConnection(input: unknown): ConnectionConfig {
  const config = record(input);
  const endpoint = record(config?.endpoint);
  const target = record(config?.target);
  const projectIds = target ? parseProjectScope(target) : undefined;
  const providerId = target?.providerId;
  const modelId = target?.modelId;
  const legacy =
    identifier(providerId) && identifier(modelId) ? { providerId, modelId } : undefined;
  if (
    !config ||
    Object.keys(config).length !== 2 ||
    !endpoint ||
    Object.keys(endpoint).length !== 3 ||
    typeof endpoint.port !== 'number' ||
    !Number.isInteger(endpoint.port) ||
    endpoint.port < 1 ||
    endpoint.port > 65535 ||
    typeof endpoint.hostKey !== 'string' ||
    typeof endpoint.deviceKey !== 'string' ||
    !target ||
    Object.keys(target).length !== (legacy ? 3 : 1) ||
    !projectIds
  )
    throw new Error('配对配置无效，请重新运行 pair。');
  base64url(endpoint.hostKey, 32);
  base64url(endpoint.deviceKey, 32);
  return {
    endpoint: { port: endpoint.port, hostKey: endpoint.hostKey, deviceKey: endpoint.deviceKey },
    target: { projectIds, ...legacy },
  };
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value
    .replace(/\p{Cc}/gu, ' ')
    .trim()
    .slice(0, 120);
  return clean || undefined;
}

function label(value: unknown, fallback: string): string {
  return cleanText(value) ?? fallback;
}

export function catalogChoices(input: unknown) {
  const catalog = record(input);
  const projects: CatalogProject[] = [];
  const models: { providerId: string; modelId: string; label: string }[] = [];
  for (const value of Array.isArray(catalog?.projects) ? catalog.projects : []) {
    const p = record(value);
    if (identifier(p?.id) && p.archived !== true && (p.kind === undefined || p.kind === 'local')) {
      const name = label(p.name, p.id);
      const alias = cleanText(p.alias);
      projects.push({
        id: p.id,
        name,
        ...(alias ? { alias } : {}),
        label: alias ?? name,
      });
    }
  }
  for (const value of Array.isArray(catalog?.providers) ? catalog.providers : []) {
    const p = record(value);
    if (!identifier(p?.id) || !Array.isArray(p.models)) continue;
    for (const item of p.models) {
      const m = record(item);
      if (identifier(m?.id))
        models.push({
          providerId: p.id,
          modelId: m.id,
          label: `${label(p.name, p.id)} / ${label(m.label, m.id)}`,
        });
    }
  }
  return { projects, models };
}

export function parseProjectSelection(
  answer: string,
  projects: readonly CatalogProject[]
): ProjectSelection {
  const trimmed = answer.trim();
  if (!trimmed) throw new Error('没有选中有效的项目。');
  if (trimmed === '*' || trimmed.toLowerCase() === 'all') return 'all';
  const parts = trimmed.split(/[,，]/).map((part) => part.trim());
  const selected: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    if (!/^[1-9][0-9]*$/.test(part)) throw new Error('没有选中有效的项目。');
    const chosen = projects[Number(part) - 1];
    if (!chosen) throw new Error('没有选中有效的项目。');
    if (!seen.has(chosen.id)) {
      seen.add(chosen.id);
      selected.push(chosen.id);
    }
  }
  if (!selected.length) throw new Error('没有选中有效的项目。');
  return selected;
}

export function rootCandidates(roots: readonly { uri?: unknown; name?: unknown }[]): string[] {
  const names: string[] = [];
  const push = (value: unknown) => {
    const clean = cleanText(value);
    if (clean && !names.includes(clean)) names.push(clean);
  };
  for (const root of roots) {
    if (typeof root.uri === 'string' && root.uri.startsWith('file://')) {
      try {
        push(basename(fileURLToPath(root.uri)));
      } catch {
        // Ignore malformed file URIs.
      }
    }
    push(root.name);
  }
  return names;
}

export function filterAuthorizedProjects(
  projects: readonly CatalogProject[],
  scope: ProjectSelection
): CatalogProject[] {
  if (scope === 'all') return [...projects];
  const allowed = new Set(scope);
  return projects.filter((project) => allowed.has(project.id));
}

function matchByQuery(allowed: readonly CatalogProject[], query: string): CatalogProject[] {
  const byId = allowed.filter((project) => project.id === query);
  if (byId.length) return byId;
  const exact = allowed.filter((project) => project.alias === query || project.name === query);
  if (exact.length) return exact;
  const lower = query.toLowerCase();
  return allowed.filter(
    (project) => project.alias?.toLowerCase() === lower || project.name.toLowerCase() === lower
  );
}

export function resolveAuthorizedProject(
  projects: readonly CatalogProject[],
  scope: ProjectSelection,
  explicit: string | undefined,
  roots: readonly string[]
): CatalogProject {
  const allowed = filterAuthorizedProjects(projects, scope);
  if (!allowed.length) throw new Error('CodeKiln 当前没有可用的已授权本机项目。');

  if (explicit !== undefined) {
    const matches = matchByQuery(allowed, explicit);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1)
      throw new Error(
        'CodeKiln 中有多个同名的已授权项目，请先调用 codekiln_list_projects 并传入 projectId。'
      );
    throw new Error(
      '未找到匹配的已授权 CodeKiln 项目，请调用 codekiln_list_projects 查看可用项目。'
    );
  }

  if (allowed.length === 1) return allowed[0];

  const matched = new Map<string, CatalogProject>();
  for (const candidate of roots) {
    for (const project of matchByQuery(allowed, candidate)) matched.set(project.id, project);
  }
  if (matched.size === 1) return [...matched.values()][0];
  if (matched.size > 1)
    throw new Error(
      '当前工作区匹配到多个已授权 CodeKiln 项目，请先调用 codekiln_list_projects 并显式传入 project。'
    );
  throw new Error(
    '未能自动识别当前项目，请先调用 codekiln_list_projects 并传入当前项目名或 projectId。'
  );
}
