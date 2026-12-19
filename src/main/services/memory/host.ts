import { join } from 'node:path';
import type { SessionIdentity } from '@shared/builtinAgents';
import { parseObjectRef } from '@shared/contextEngine';
import type { MemoryRequest, MemoryResult } from '@shared/memory/rpc';
import { MemoryError } from '@shared/memory/types';
import type { SourceAuthorityRegistry } from '../sourceAuthorityRegistry';
import { projectKeyForRoot } from './paths';
import { MemoryQueryBridge } from './queryBridge';
import { MemoryService } from './store';

export class MemoryHost {
  readonly memory: MemoryService;
  constructor(
    readonly userData: string,
    readonly registry: SourceAuthorityRegistry,
    private readonly ready: (id: SessionIdentity) => boolean,
    private readonly changed?: (key: string) => void
  ) {
    this.memory = new MemoryService(userData);
  }
  project(projectId: string) {
    const project = this.registry.project(projectId);
    if (project?.state !== 'active' || (project.kind !== undefined && project.kind !== 'local'))
      throw new MemoryError('ScopeDenied', 'A registered local project is required');
    return { project, projectKey: projectKeyForRoot(project.canonicalPath) };
  }
  bind(conversationId: string) {
    const conversation = this.registry.conversation(conversationId);
    if (conversation?.lifecycle !== 'ready' || conversation.kind !== 'root')
      throw new MemoryError('ScopeDenied', 'Unregistered conversation');
    const { project, projectKey } = this.project(conversation.projectId);
    const query = new MemoryQueryBridge({
      registry: this.registry,
      memory: this.memory,
      sessionRoot: join(this.userData, 'agent', 'sessions'),
      projectId: project.projectId,
      conversationId,
      projectKey,
    });
    return { conversation, project, projectKey, query };
  }
  async handle(event: MemoryRequest): Promise<MemoryResult> {
    const { identity, requestId } = event;
    const reply = (result: MemoryResult['result']): MemoryResult => ({
      type: 'memory-rpc-result',
      identity,
      requestId,
      result,
    });
    const live = () => {
      if (!this.ready(identity))
        throw new MemoryError('ScopeDenied', 'Stale or foreign session generation');
    };
    try {
      live();
      const { projectKey, query } = this.bind(identity.sessionId);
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
      if (event.type === 'memory-write') {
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
        this.changed?.(projectKey);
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
