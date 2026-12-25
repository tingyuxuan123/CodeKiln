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
}

export function formatPsConnectionString(url: string, token: string): string {
  return `${url}#${token}`;
}

export function sanitizePsProjectName(raw: string): string {
  return sanitizeDesignName(raw).replace(/^\.+|\.+$/g, '') || 'Photoshop Design';
}

/** Commit staged PS handoff in Main, register the created project, and hand back the Vetta draft. */
export async function commitPsHandoff(input: {
  packageId: string;
  projectName: string;
  boardIds: string[];
  scale: PsHandoffScale;
  locale: string;
}): Promise<CommittedPsHandoff> {
  const projectName = sanitizePsProjectName(input.projectName);
  const result = await window.electronAPI.design.ps({
    op: 'commit',
    packageId: input.packageId,
    projectName,
    boardIds: input.boardIds,
    scale: input.scale,
    locale: input.locale,
  });
  if (!result.ok) throw new Error(result.error);
  if (!('cwd' in result)) throw new Error('Missing committed Photoshop handoff result');
  const project = await useSettingsStore.getState().addProject(result.cwd);
  if (!project) throw new Error('Could not register design project');
  return result;
}
