import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { parseDesignGitUrl } from '@shared/design/gitUrl';
import type {
  DesignProjectEntry,
  DesignProjectsRequest,
  DesignProjectsResponse,
} from '@shared/types/design';
import type { SourceAuthorityRegistry } from '../sourceAuthorityRegistry';
import { DesignServiceError, isErrno } from './errors';
import {
  cloneDesignRepository,
  findImportedProject,
  importError,
  importFailure,
} from './gitImport';
import type { DesignStorage } from './storage';

const ARCHIVED = 'gallery/archived-projects.json';
export function validDesignProjectName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 120 &&
    value.trim() === value &&
    !/[\\/:*?"<>|]/.test(value) &&
    ![...value].some((char) => char.charCodeAt(0) < 32) &&
    !value.startsWith('.') &&
    !value.endsWith('.') &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)
  );
}

export class DesignProjectsService {
  private queue: Promise<unknown> = Promise.resolve();
  private importing?: { owner: number; controller: AbortController };
  constructor(
    private readonly workspace: string,
    private readonly registry: Pick<
      SourceAuthorityRegistry,
      'rendererProjection' | 'createProject'
    >,
    private readonly storage: DesignStorage
  ) {}
  request(request: DesignProjectsRequest, owner = 0): Promise<DesignProjectsResponse> {
    // A clone must not block gallery reads or its own cancellation behind the metadata queue.
    if (request.op === 'cancelGitImport') {
      this.releaseOwner(owner);
      return Promise.resolve({ ok: true });
    }
    if (request.op === 'importGit') return this.importGit(owner, request.url);
    const next = this.queue.catch(() => {}).then(() => this.perform(request));
    this.queue = next;
    return next;
  }
  resolveProject(projectId: string): DesignProjectEntry | null {
    const match = this.registry
      .rendererProjection()
      .projects.find(
        (p) =>
          p.projectId === projectId &&
          p.state === 'active' &&
          (p.kind === undefined || p.kind === 'local')
      );
    return match ? { projectId: match.projectId, path: match.canonicalPath } : null;
  }
  private async archived(): Promise<Set<string>> {
    const response = await this.storage.request({
      op: 'readFile',
      path: ARCHIVED,
      encoding: 'utf8',
    });
    if (!response.ok || !('data' in response))
      throw new Error('Could not read gallery preferences');
    if (response.data === null) return new Set();
    const ids: unknown = JSON.parse(response.data);
    if (!Array.isArray(ids) || ids.length > 10000 || !ids.every((id) => typeof id === 'string'))
      throw new Error('Invalid gallery archive preferences');
    return new Set(ids);
  }
  releaseOwner(owner: number) {
    if (this.importing?.owner === owner) this.importing.controller.abort();
  }
  dispose() {
    this.importing?.controller.abort();
  }
  private localProjects() {
    return this.registry
      .rendererProjection()
      .projects.filter((p) => p.state === 'active' && (p.kind === undefined || p.kind === 'local'))
      .map((p) => ({ projectId: p.projectId, path: p.canonicalPath }));
  }
  private async importGit(owner: number, input: string): Promise<DesignProjectsResponse> {
    const remote = parseDesignGitUrl(input);
    if (!remote || !validDesignProjectName(remote.name)) return importFailure('invalid_url');
    if (this.importing) return importFailure('busy');
    const controller = new AbortController();
    this.importing = { owner, controller };
    const { signal } = controller;
    try {
      const root = await this.workspaceRoot();
      const existing = await findImportedProject(root, this.localProjects(), remote.url, signal);
      signal.throwIfAborted();
      if (existing) {
        const archived = await this.archived();
        signal.throwIfAborted();
        if (archived.has(existing.projectId))
          await this.request({ op: 'setArchived', projectId: existing.projectId, archived: false });
        return { ok: true, project: existing, reused: true };
      }
      return await this.create(root, remote.name, { url: remote.url, signal });
    } catch (error) {
      return importError(error, signal);
    } finally {
      this.importing = undefined;
    }
  }
  private async workspaceRoot() {
    await mkdir(this.workspace, { recursive: true });
    return realpath(this.workspace);
  }
  private async create(
    root: string,
    name: string,
    remote?: { url: string; signal: AbortSignal }
  ): Promise<DesignProjectsResponse> {
    // A moved checkout may still own conversations under its previous canonical path.
    const key = (dir: string) =>
      process.platform === 'linux' ? dir : dir.normalize('NFC').toLowerCase();
    const reserved = new Set(this.localProjects().map((project) => key(project.path)));
    for (let suffix = 0; suffix < 10000; suffix++) {
      remote?.signal.throwIfAborted();
      const destination = path.join(root, `${name}${suffix ? `-${suffix}` : ''}`);
      if (reserved.has(key(destination))) continue;
      try {
        await mkdir(destination);
      } catch (error) {
        if (isErrno(error, 'EEXIST')) continue;
        throw error;
      }
      const created = await lstat(destination);
      const owned = async () => {
        const current = await lstat(destination);
        return (
          current.isDirectory() &&
          current.dev === created.dev &&
          current.ino === created.ino &&
          (await realpath(destination)) === destination
        );
      };
      let registered = false;
      try {
        if (remote) {
          if (!(await owned())) return importFailure('unsafe_path');
          await cloneDesignRepository(destination, remote.url, remote.signal);
          if (!(await owned())) return importFailure('unsafe_path');
          remote.signal.throwIfAborted();
        }
        const result = this.registry.createProject({ requestId: randomUUID(), path: destination });
        if (!result.accepted) {
          if (remote) return importFailure('registration_failed');
          throw new DesignServiceError('FAILED', result.error);
        }
        registered = true;
        return {
          ok: true,
          project: { projectId: result.value.projectId, path: result.value.canonicalPath },
          ...(remote ? { reused: false } : {}),
        };
      } finally {
        if (!registered && (await owned().catch(() => false)))
          await rm(destination, { recursive: true, force: true });
      }
    }
    throw new DesignServiceError('FAILED', 'Too many projects with the same name');
  }
  private async perform(
    request: Exclude<DesignProjectsRequest, { op: 'importGit' | 'cancelGitImport' }>
  ): Promise<DesignProjectsResponse> {
    if (request.op === 'create') {
      if (!validDesignProjectName(request.name))
        throw new DesignServiceError('INVALID_ARGUMENT', 'Invalid design project name');
      return this.create(await this.workspaceRoot(), request.name);
    }
    const projects = this.localProjects();
    const archived = await this.archived();
    if (request.op === 'list')
      return {
        ok: true,
        workspacePath: this.workspace,
        projects: projects.filter((p) => !archived.has(p.projectId)),
        archivedProjects: projects.filter((p) => archived.has(p.projectId)),
      };
    if (!projects.some((p) => p.projectId === request.projectId))
      throw new DesignServiceError('NOT_FOUND', 'Local project is unavailable');
    if (request.archived) archived.add(request.projectId);
    else archived.delete(request.projectId);
    const saved = await this.storage.request({
      op: 'commit',
      changes: [
        {
          type: 'write',
          path: ARCHIVED,
          data: JSON.stringify([...archived].sort()),
          encoding: 'utf8',
        },
      ],
    });
    if (!saved.ok) throw new DesignServiceError('FAILED', saved.error);
    return { ok: true };
  }
}
