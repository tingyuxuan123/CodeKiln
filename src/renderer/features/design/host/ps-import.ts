import type { PsHandoffScale } from '@shared/types/design';
import { useSettingsStore } from '@/stores/settings';
import { sanitizeDesignName } from '../vetta/src/vetd/scaffold';

export interface CommittedPsHandoff {
  projectId: string;
  cwd: string;
  resourcesDir: string;
  draft: string;
  boardCount: number;
  assetCount: number;
  updated?: boolean;
  replacedBoardCount?: number;
  addedBoardCount?: number;
}

export interface PsTargetProjectOption {
  projectId: string;
  name: string;
  path: string;
}

export function formatPsConnectionString(url: string, token: string): string {
  return `${url}#${token}`;
}

export function sanitizePsProjectName(raw: string): string {
  return sanitizeDesignName(raw).replace(/^\.+|\.+$/g, '') || 'Photoshop Design';
}

/** List active registered local projects eligible to receive a PS handoff package. */
export async function listPsTargetProjects(): Promise<PsTargetProjectOption[]> {
  const result = await window.electronAPI.design.projects?.({ op: 'list' });
  if (!result?.ok || !('projects' in result)) return [];
  const names = new Map(
    useSettingsStore.getState().projects.map((project) => [project.id, project.name])
  );
  return result.projects.map((entry) => ({
    projectId: entry.projectId,
    name:
      names.get(entry.projectId)?.trim() ||
      entry.path.split(/[/\\]/).filter(Boolean).pop() ||
      entry.path,
    path: entry.path,
  }));
}

/** Commit staged PS handoff in Main, registering a new project when not targeting an existing one. */
export async function commitPsHandoff(input: {
  packageId: string;
  projectName: string;
  boardIds: string[];
  scale: PsHandoffScale;
  locale: string;
  targetProjectId?: string;
}): Promise<CommittedPsHandoff> {
  const projectName = sanitizePsProjectName(input.projectName);
  const result = await window.electronAPI.design.ps({
    op: 'commit',
    packageId: input.packageId,
    projectName,
    boardIds: input.boardIds,
    scale: input.scale,
    locale: input.locale,
    ...(input.targetProjectId ? { targetProjectId: input.targetProjectId } : {}),
  });
  if (!result.ok) throw new Error(result.error);
  if (!('cwd' in result)) throw new Error('Missing committed Photoshop handoff result');
  if (!input.targetProjectId) {
    const project = await useSettingsStore.getState().addProject(result.cwd);
    if (!project) throw new Error('Could not register design project');
  }
  return result;
}
