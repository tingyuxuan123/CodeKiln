import type { PairCatalogPayload } from './types/pair';

/** Business projections and in-process adapter messages, never a transport protocol. */
export type CatalogEntry = PairCatalogPayload['catalog'][number];
export type ProjectEntry = PairCatalogPayload['projects'][number];
export type PairFileTarget = { sessionId: string };
export interface PairFileEntry {
  id: string;
  rel: string;
  name: string;
  size: number;
}
export const PAIR_FILE_MAX_BYTES = 32 * 1024 * 1024;
export const PAIR_FILE_CHUNK_BYTES = 192 * 1024;
export type PairFileCommand =
  | { type: 'file-list'; requestId: string; target: PairFileTarget }
  | {
      type: 'file-read';
      requestId: string;
      target: PairFileTarget;
      fileId: string;
      offset: number;
    };
export type SessionImageCommand = {
  type: 'session-image';
  requestId: string;
  sessionId: string;
} & ({ rel: string } | { toolCallId: string });
export type PairAdapterResult =
  | { type: 'file-list-result'; requestId: string; files: PairFileEntry[]; error?: string }
  | {
      type: 'file-read-result';
      requestId: string;
      name?: string;
      size?: number;
      offset?: number;
      data?: string;
      error?: string;
    }
  | { type: 'session-image-result'; requestId: string; dataUrl?: string; error?: string };
export type PairReply = (result: PairAdapterResult) => Promise<unknown>;

export function toPairProjectEntry(project: ProjectEntry): ProjectEntry {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    ...(project.alias?.trim() ? { alias: project.alias.trim() } : {}),
    ...(project.groupId ? { groupId: project.groupId } : {}),
    ...(project.kind === 'ssh'
      ? {
          kind: 'ssh',
          ...(project.sshConnectionName ? { sshConnectionName: project.sshConnectionName } : {}),
          ...(project.sshHost ? { sshHost: project.sshHost } : {}),
        }
      : {}),
  };
}
export function pairProjectListLabel(project: ProjectEntry): string {
  const name = project.alias?.trim() || project.name;
  const badge =
    project.kind === 'ssh' ? project.sshConnectionName?.trim() || project.sshHost : undefined;
  return badge ? `${name} (${badge})` : name;
}
