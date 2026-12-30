import { join } from 'node:path';
import type { SessionIdentity } from '@shared/builtinAgents';
import { parseObjectRef } from '@shared/contextEngine';
import type { MemoryRequest, MemoryResult } from '@shared/memory/rpc';
import { MemoryError } from '@shared/memory/types';
import type { DreamRunner } from '../dreaming/runner';
import type { SourceAuthorityRegistry } from '../sourceAuthorityRegistry';
import { projectKeyForRoot } from './paths';
import { MemoryQueryBridge } from './queryBridge';
import { MemoryService } from './store';

export class MemoryHost {
  readonly memory: MemoryService;
  private dream?: DreamRunner;
  private onChanged?: (key: string) => void;
  private dreamSessionAuth?: (id: SessionIdentity) => boolean;

  constructor(
    readonly userData: string,
    readonly registry: SourceAuthorityRegistry,
    private readonly ready: (id: SessionIdentity) => boolean,
    changed?: (key: string) => void
  ) {
    this.memory = new MemoryService(userData);
    this.onChanged = changed;
  }

  setChanged(listener: ((key: string) => void) | undefined): void {
    this.onChanged = listener;
  }

  setDreamRunner(
    dream: DreamRunner | undefined,
    isDreamSessionLive?: (id: SessionIdentity) => boolean
  ): void {
    this.dream = dream;
    this.dreamSessionAuth = isDreamSessionLive;
  }

  project(projectId: string) {
    const project = this.registry.project(projectId);
    if (project?.state !== 'active' || (project.kind !== undefined && project.kind !== 'local'))
      throw new MemoryError('ScopeDenied', 'A registered local project is required');
    return { project, projectKey: projectKeyForRoot(project.canonicalPath) };
  }

  bind(conversationId: string, signal?: AbortSignal) {
    const conversation = this.registry.conversation(conversationId);
    if (conversation?.lifecycle !== 'ready' || conversation.kind !== 'root')
      throw new MemoryError('ScopeDenied', 'Unregistered conversation');
    const { project, projectKey } = this.project(conversation.projectId);
    const query = new MemoryQueryBridge({
      registry: this.registry,
      memory: this.memory,
      signal,
      sessionRoot: join(this.userData, 'agent', 'sessions'),
      projectId: project.projectId,
      conversationId,
      projectKey,
    });
    return { conversation, project, projectKey, query };
  }

  bindProjectReadOnly(projectId: string, sessionId: string, signal?: AbortSignal) {
    const { project, projectKey } = this.project(projectId);
    const query = new MemoryQueryBridge({
      registry: this.registry,
      memory: this.memory,
      signal,
      sessionRoot: join(this.userData, 'agent', 'sessions'),
      projectId: project.projectId,
      conversationId: sessionId,
      projectKey,
      readOnlyProjectSession: true,
    });
    return { project, projectKey, query };
  }

  async handle(event: MemoryRequest, signal?: AbortSignal): Promise<MemoryResult> {
    const { identity, requestId } = event;
    const reply = (result: MemoryResult['result']): MemoryResult => ({
      type: 'memory-rpc-result',
      identity,
      requestId,
      result,
    });
    const dreamTarget = this.dream?.getTargetForSession(identity.sessionId);
    const isDream = Boolean(dreamTarget);
    const live = () => {
      if (signal?.aborted) throw new MemoryError('Unavailable', 'Query cancelled');
      if (isDream) {
        if (!this.dreamSessionAuth?.(identity)) {
          throw new MemoryError('ScopeDenied', 'Stale or foreign dream session');
        }
        return;
      }
      if (!this.ready(identity))
        throw new MemoryError('ScopeDenied', 'Stale or foreign session generation');
    };
    try {
      live();
      const bound = dreamTarget
        ? this.bindProjectReadOnly(dreamTarget.projectId, identity.sessionId, signal)
        : this.bind(identity.sessionId, signal);
      const { projectKey, query } = bound;
      const resolve = async (ref: string) => {
        live();
        const parsed = parseObjectRef(ref);
        if (parsed.kind === 'message' && !parsed.sessionId)
          throw new MemoryError('InvalidArguments', 'Use a qualified message reference');
        if ('projectKey' in parsed && parsed.projectKey && parsed.projectKey !== projectKey)
          throw new MemoryError('ScopeDenied', 'Foreign project');
        const source = await query.resolveSource(ref);
        live();
        return source;
      };
      if (event.type === 'publish-wiki') {
        if (!isDream || !this.dream) {
          throw new MemoryError(
            'ScopeDenied',
            'publish_wiki is only available inside a dream session'
          );
        }
        const outcome = await this.dream.publishForSession(identity.sessionId, {
          consumed: event.consumed,
          manifest_revision: event.manifest_revision,
          summary: event.summary,
        });
        this.onChanged?.(projectKey);
        live();
        return reply({ ok: true, value: outcome });
      }
      if (event.type === 'memory-write') {
        if (isDream) {
          throw new MemoryError('ScopeDenied', 'Dream sessions must publish via publish_wiki');
        }
        const { project_id, ...write } = event.request;
        if (project_id !== undefined && (write.scope !== 'project' || project_id !== projectKey))
          throw new MemoryError('ScopeDenied', 'Foreign project');
        const receipt = await this.memory.write(
          {
            ...write,
            ...(write.scope === 'project' ? { project_id: projectKey } : {}),
            created_session: identity.sessionId,
          },
          resolve,
          () => {
            live();
            if (this.bind(identity.sessionId).projectKey !== projectKey)
              throw new MemoryError('ScopeDenied', 'Project binding changed');
          }
        );
        this.onChanged?.(projectKey);
        live();
        return reply({ ok: true, value: receipt });
      }
      const value =
        event.type === 'memory-resident'
          ? await this.memory.scanResident(projectKey)
          : event.tool === 'resolve-source' && typeof event.args.ref === 'string'
            ? await resolve(event.args.ref)
            : await query.query(event.tool, event.args);
      live();
      if (!value) throw new MemoryError('UnknownRef', 'No such reference');
      return reply({ ok: true, value });
    } catch (error) {
      if (error instanceof MemoryError)
        return reply({
          ok: false,
          code: error.code,
          error: error.message,
          ...(error.read_with ? { read_with: error.read_with } : {}),
        });
      return reply({ ok: false, code: 'Unavailable', error: 'Knowledge memory unavailable' });
    }
  }
}
