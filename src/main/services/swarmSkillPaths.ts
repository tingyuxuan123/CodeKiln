import path from 'node:path';
import { normalizeSwarmSettings } from '@shared/swarm';
import { app } from 'electron';

/** Bundled Swarm skill directory (packaged extraResources first, then repo resources/skills). */
export function getSwarmSkillsDir(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'skills')
    : path.join(app.getAppPath(), 'resources', 'skills');
}

export function bundledSwarmSkillPaths(state: Record<string, unknown> | undefined): string[] {
  return normalizeSwarmSettings(state?.swarm).enabled ? [getSwarmSkillsDir()] : [];
}
