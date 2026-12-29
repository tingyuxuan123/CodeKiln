import type { AgentTypeKey } from '@shared/builtinAgents';
import { parseMemberName, type SwarmPhase, type SwarmWorkerSnapshot } from '@shared/swarm';
import type { AttachedImage } from '@shared/types/agent';
import type { AgentDispatchTask, FileMentionCandidate } from '@shared/types/mentions';
import type { ComposerPayload } from './mentionComposer';

export function routeComposerPayload(
  payload: ComposerPayload,
  handlers: {
    dispatchAgent: (typeKey: AgentTypeKey, task: AgentDispatchTask) => void;
    sendCoding: (text: string, images: AttachedImage[]) => void;
    swarm?: {
      swarmId: string;
      phase: SwarmPhase['kind'];
      workers: readonly Pick<SwarmWorkerSnapshot, 'name' | 'retired'>[];
      directMessage: (worker: string, text: string) => void;
      reject: (reason: 'paused' | 'images' | 'empty' | 'unavailable') => void;
    };
  }
): 'agent' | 'coding' | 'worker' | 'blocked' {
  if (payload.recipient) {
    handlers.dispatchAgent(payload.recipient.typeKey, {
      text: payload.text,
      images: payload.images,
      fileMentions: payload.mentions
        .filter((mention): mention is FileMentionCandidate => mention.kind === 'file')
        .map((mention) => ({ id: mention.id, relativePath: mention.relativePath })),
    });
    return 'agent';
  }
  // 先确定收件人再判断能否投递。即使只有 @名字 和图片，也不能回退到协调者。
  const { swarm } = handlers;
  const picked = payload.swarmRecipient;
  if (picked && picked.swarmId !== swarm?.swarmId) {
    swarm?.reject('unavailable');
    return 'blocked';
  }
  if (swarm && !payload.leadingFile) {
    const text = payload.text.trim();
    const token = /^@\S+/.exec(text)?.[0] ?? '';
    const parsed = token ? parseMemberName(token) : null;
    const worker = parsed?.ok && swarm.workers.find((item) => item.name === parsed.name);
    if (picked && (!worker || worker.name !== picked.name)) {
      swarm.reject('unavailable');
      return 'blocked';
    }
    if (worker) {
      const body = text.slice(token.length).trim();
      if (swarm.phase === 'paused') swarm.reject('paused');
      else if (swarm.phase !== 'running' || worker.retired) swarm.reject('unavailable');
      else if (payload.images.length) swarm.reject('images');
      else if (!body) swarm.reject('empty');
      else {
        swarm.directMessage(worker.name, body);
        return 'worker';
      }
      return 'blocked';
    }
  }
  handlers.sendCoding(payload.text, payload.images);
  return 'coding';
}
