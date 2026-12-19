import type {
  DreamBranchesResult,
  DreamConfigureResult,
  DreamRunResult,
  DreamStatusResult,
} from '@shared/contextMemoryIpc';
import { parseDreamConfig } from '@shared/memory/dreamPolicy';
import { IPC_CHANNELS } from '@shared/types';
import { ipcMain } from 'electron';
import { getDreamRunner, setDreamChangedListener } from '../services/agentHost';
import { sendToAllWindows } from '../windows/createAppWindow';
import { isMainWebContents } from '../windows/MainWindow';
import { isSettingsWebContents } from '../windows/SettingsWindow';

const authorized = (senderId: number) =>
  isMainWebContents(senderId) || isSettingsWebContents(senderId);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseProjectId(input: unknown): string | null {
  if (!isRecord(input) || typeof input.projectId !== 'string') return null;
  const id = input.projectId.trim();
  return id.length > 0 && id.length <= 256 ? id : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function registerDreamingHandlers(): void {
  setDreamChangedListener((projectKey, projectId) => {
    sendToAllWindows(IPC_CHANNELS.DREAM_CHANGED, { projectKey, projectId });
  });

  ipcMain.handle(
    IPC_CHANNELS.DREAM_STATUS,
    async (event, input: unknown): Promise<DreamStatusResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      const projectId = parseProjectId(input);
      if (!projectId) return { ok: false, error: 'invalid projectId' };
      try {
        const runner = await getDreamRunner();
        const status = await runner.status(projectId);
        return { ok: true, status };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.DREAM_BRANCHES,
    async (event, input: unknown): Promise<DreamBranchesResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      const projectId = parseProjectId(input);
      if (!projectId) return { ok: false, error: 'invalid projectId' };
      try {
        const runner = await getDreamRunner();
        const branches = await runner.branches(projectId);
        return { ok: true, branches };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.DREAM_CONFIGURE,
    async (event, input: unknown): Promise<DreamConfigureResult> => {
      if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
      const projectId = parseProjectId(input);
      if (!projectId || !isRecord(input)) return { ok: false, error: 'invalid arguments' };
      try {
        const config = parseDreamConfig({
          strategy: input.strategy,
          ...(input.branch !== undefined ? { branch: input.branch } : {}),
        });
        const runner = await getDreamRunner();
        const saved = await runner.configure(projectId, config);
        return { ok: true, config: saved };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.DREAM_RUN, async (event, input: unknown): Promise<DreamRunResult> => {
    if (!authorized(event.sender.id)) return { ok: false, error: 'forbidden' };
    const projectId = parseProjectId(input);
    if (!projectId) return { ok: false, error: 'invalid projectId' };
    try {
      const runner = await getDreamRunner();
      const result = await runner.runNow(projectId);
      return { ok: true, ...result };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
}
