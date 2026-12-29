import type { ChildSessionIdentity, SessionIdentity } from '@shared/builtinAgents';
import type { SwarmToolRequest, SwarmToolResponse } from '@shared/swarm/protocol';
import type { AgentWorkerEvent } from '@shared/types/agent';

/** Worker → Main 的 Swarm RPC 调用器（与 AgentControlInvoker 同构）。 */
export class SwarmControlInvoker {
  private readonly pending = new Map<
    string,
    {
      resolve(response: SwarmToolResponse): void;
      reject(error: Error): void;
      signal?: AbortSignal;
      onAbort?: () => void;
    }
  >();
  private seq = 0;

  constructor(
    private readonly identity: SessionIdentity | ChildSessionIdentity,
    private readonly emit: (event: AgentWorkerEvent) => void,
    private readonly randomUuid: () => string = crypto.randomUUID,
    private readonly nextSeq: () => number = () => ++this.seq
  ) {}

  invoke(request: SwarmToolRequest, signal?: AbortSignal): Promise<SwarmToolResponse> {
    if (signal?.aborted) return Promise.reject(new Error('Swarm tool call aborted.'));
    const requestId = this.randomUuid();
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const entry = this.take(requestId);
        if (entry) entry.reject(new Error('Swarm tool call aborted.'));
      };
      this.pending.set(requestId, {
        resolve,
        reject,
        ...(signal ? { signal, onAbort } : {}),
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      this.emit({
        type: 'swarm-control-invoke',
        identity: this.identity,
        seq: this.nextSeq(),
        requestId,
        request,
      });
    });
  }

  resolve(requestId: string, response: SwarmToolResponse): boolean {
    const entry = this.take(requestId);
    if (!entry) return false;
    entry.resolve(response);
    return true;
  }

  close(reason: string): void {
    for (const requestId of [...this.pending.keys()]) {
      this.take(requestId)?.reject(new Error(reason));
    }
  }

  private take(requestId: string) {
    const entry = this.pending.get(requestId);
    if (!entry) return undefined;
    this.pending.delete(requestId);
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener('abort', entry.onAbort);
    }
    return entry;
  }
}
