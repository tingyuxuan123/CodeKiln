import type { GitStatusResult } from '@shared/types/git';

export interface DesignListingSnapshot {
  sessionId: string;
  cwd: string;
  paths: readonly string[];
}

export function countGitChangedFiles(result: GitStatusResult | null | undefined): number {
  if (!result?.ok) return 0;
  const unique = new Set<string>();
  for (const file of result.staged) unique.add(file.path);
  for (const file of result.unstaged) unique.add(file.path);
  return unique.size;
}

export function formatRailBadge(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  return count > 99 ? '99+' : String(Math.floor(count));
}

export function countRunningTasks(tasks: readonly { status: string }[] | undefined): number {
  if (!tasks || tasks.length === 0) return 0;
  let running = 0;
  for (const task of tasks) {
    if (task.status === 'running') running += 1;
  }
  return running;
}

export function shouldShowSidePanelRail(opts: {
  sideOpen: boolean;
  conversationId?: string;
}): boolean {
  return !opts.sideOpen && Boolean(opts.conversationId);
}

export function relativeDesignPaths(
  listing: DesignListingSnapshot | null,
  sessionId: string | undefined,
  enabled: boolean
): string[] {
  if (!enabled || !listing || !sessionId || listing.sessionId !== sessionId) return [];
  const prefix = `${listing.cwd.replace(/\/$/, '')}/`;
  return listing.paths.flatMap((path) =>
    path.startsWith(prefix) ? [path.slice(prefix.length)] : []
  );
}
