import path from 'node:path';
import type { InstructionEntry, McpServerEntry, SkillEntry } from '@shared/types';
import { IPC_CHANNELS } from '@shared/types';
import { projectTrustedCode } from '@shared/types/project';
import { ipcMain } from 'electron';
import { snapshotBuiltinOccupancyTools } from '../../agent/builtinOccupancy';
import { agentDataDir, readSettingsState } from '../services/agentHost';
import {
  instructionReader,
  occupancyForBuiltinTools,
  occupancyForInstructions,
  occupancyForMcp,
  occupancyForSkills,
  parseOccupancyIds,
} from '../services/assetOccupancy';
import { collectAssetImport, scanLocalAssets } from '../services/assetScan';
import { listProjectSkills } from '../services/assetScan/skills';
import { listInstalledPluginInfo } from '../services/claudePlugins';
import { bundledDesignSkillPaths } from '../services/design/appPaths';
import {
  deleteInstruction,
  readInstruction,
  writeInstruction,
  writeInstructionSource,
} from '../services/instructionStore';
import { listMcpOccupancyTools } from '../services/mcpOccupancy';
import { getMcpToolCatalog } from '../services/mcpToolCatalog';
import { settingsSecrets } from '../services/settingsSecrets';
import { getSourceAuthorityRegistry } from './agent';
import { readSettings } from './settings';

function settingsState(): Record<string, unknown> {
  const packed = readSettings()?.['enso-settings'];
  if (!packed || typeof packed !== 'object') return {};
  const state = (packed as { state?: unknown }).state;
  return state && typeof state === 'object' && !Array.isArray(state)
    ? (state as Record<string, unknown>)
    : {};
}

function asSkills(value: unknown): SkillEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is SkillEntry =>
      Boolean(entry) &&
      typeof entry === 'object' &&
      typeof (entry as SkillEntry).id === 'string' &&
      typeof (entry as SkillEntry).path === 'string'
  );
}

function asMcp(value: unknown): McpServerEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is McpServerEntry =>
      Boolean(entry) &&
      typeof entry === 'object' &&
      typeof (entry as McpServerEntry).id === 'string' &&
      typeof (entry as McpServerEntry).name === 'string'
  );
}

function asInstructions(value: unknown): InstructionEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is InstructionEntry =>
      Boolean(entry) &&
      typeof entry === 'object' &&
      typeof (entry as InstructionEntry).id === 'string'
  );
}

export function registerAssetHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.ASSETS_SCAN_LOCAL, () => scanLocalAssets());

  ipcMain.handle(IPC_CHANNELS.PLUGINS_LIST_INSTALLED, () => listInstalledPluginInfo());

  ipcMain.handle(
    IPC_CHANNELS.ASSETS_COLLECT_IMPORT,
    (_event, scanId: unknown, candidateIds: unknown) => {
      if (typeof scanId !== 'string' || !Array.isArray(candidateIds)) return [];
      return collectAssetImport(
        scanId,
        candidateIds.filter((id): id is string => typeof id === 'string')
      ).map((asset) => (asset.kind === 'mcp' ? settingsSecrets.mcp(asset, true) : asset));
    }
  );

  ipcMain.handle(IPC_CHANNELS.ASSETS_LIST_PROJECT_SKILLS, (_event, projectId: unknown) => {
    if (typeof projectId !== 'string' || !projectId) return [];
    const project = getSourceAuthorityRegistry()?.project(projectId);
    if (project?.state !== 'active' || project.kind === 'ssh') {
      return [];
    }
    const state = readSettingsState();
    // 临时会话只预览内置技能，不扫描共用的 scratch 父目录。
    const includeLocal = project.kind !== 'scratch' && state?.loadLocalSkills !== false;
    return listProjectSkills(project.canonicalPath, {
      agentDir: path.join(agentDataDir(), 'pi-agent'),
      trustedProjectCode: projectTrustedCode(state?.projects, projectId),
      includeLocal,
      includeHarness: includeLocal && state?.loadHarnessAssets === true,
      additionalSkillPaths: bundledDesignSkillPaths(state),
    }).catch((error: unknown) => {
      console.error('[assets] list project skills failed:', error);
      return [];
    });
  });

  ipcMain.handle(IPC_CHANNELS.ASSETS_SKILL_OCCUPANCY, (_event, ids: unknown) =>
    occupancyForSkills(parseOccupancyIds(ids), asSkills(settingsState().skills))
  );

  ipcMain.handle(IPC_CHANNELS.ASSETS_INSTRUCTION_OCCUPANCY, (_event, ids: unknown) =>
    occupancyForInstructions(
      parseOccupancyIds(ids),
      instructionReader(asInstructions(settingsState().instructions), readInstruction)
    )
  );

  ipcMain.handle(IPC_CHANNELS.ASSETS_MCP_OCCUPANCY, (_event, ids: unknown) => {
    const servers = asMcp(settingsState().mcpServers);
    getMcpToolCatalog().retain(servers.map((server) => server.id));
    return occupancyForMcp(parseOccupancyIds(ids), servers, listMcpOccupancyTools);
  });

  ipcMain.handle(IPC_CHANNELS.ASSETS_BUILTIN_TOOL_OCCUPANCY, () =>
    occupancyForBuiltinTools(snapshotBuiltinOccupancyTools())
  );

  ipcMain.handle(
    IPC_CHANNELS.INSTRUCTIONS_READ,
    (_event, id: unknown, local: unknown, sourcePath: unknown) => {
      if (typeof id !== 'string') return { ok: false, content: '', error: 'Invalid id' };
      return readInstruction(
        id,
        local === true,
        typeof sourcePath === 'string' ? sourcePath : undefined
      );
    }
  );

  ipcMain.handle(IPC_CHANNELS.INSTRUCTIONS_WRITE, (_event, id: unknown, content: unknown) => {
    if (typeof id !== 'string' || typeof content !== 'string') return { ok: false, bytes: 0 };
    return writeInstruction(id, content);
  });

  ipcMain.handle(
    IPC_CHANNELS.INSTRUCTIONS_WRITE_SOURCE,
    (_event, id: unknown, sourcePath: unknown, content: unknown) => {
      if (typeof id !== 'string' || typeof sourcePath !== 'string' || typeof content !== 'string') {
        return { ok: false, bytes: 0, error: 'Invalid arguments' };
      }
      return writeInstructionSource(id, sourcePath, content);
    }
  );

  ipcMain.handle(IPC_CHANNELS.INSTRUCTIONS_DELETE, (_event, id: unknown) => {
    if (typeof id === 'string') deleteInstruction(id);
  });
}
