export type MessageRef = `m${string}`;
export type BlockRef = `b${string}`;
export type ObjectRef =
  | { kind: 'message'; ref: MessageRef; sessionId?: string }
  | { kind: 'delivery'; runId: string; projectKey?: string }
  | { kind: 'event'; runId: string; sequence: number; projectKey?: string }
  | { kind: 'memory'; id: string; projectKey?: string }
  | { kind: 'wiki'; slug: string; projectKey?: string };

function padded(n: number) {
  if (!Number.isSafeInteger(n) || n <= 0)
    throw new RangeError('Expected positive reference number');
  return String(n).padStart(5, '0');
}

export function messageRef(n: number): MessageRef {
  return `m${padded(n)}`;
}
export function blockRef(n: number): BlockRef {
  return `b${padded(n)}`;
}

function indexed(value: unknown, prefix: string) {
  if (typeof value !== 'string' || value[0] !== prefix) return false;
  const n = Number(value.slice(1));
  return Number.isSafeInteger(n) && n > 0 && value.slice(1) === padded(n);
}
export function isMessageRef(value: unknown): value is MessageRef {
  return indexed(value, 'm');
}
export function isBlockRef(value: unknown): value is BlockRef {
  return indexed(value, 'b');
}

export function isMemoryId(value: unknown): boolean {
  if (typeof value !== 'string' || !/^[nfpuqe]\d{4,16}$/.test(value)) return false;
  const n = Number(value.slice(1));
  return Number.isSafeInteger(n) && n > 0 && value.slice(1) === String(n).padStart(4, '0');
}

export function validWikiSlug(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
}

/** Parse identities only. Never reflect an untrusted reference (possibly a secret) into an error. */
export function parseObjectRef(input: unknown): ObjectRef {
  if (typeof input !== 'string') throw new Error('Invalid object reference');
  if (isMessageRef(input)) return { kind: 'message', ref: input };
  const session = /^s([a-zA-Z0-9][\w-]{0,127})\/(m\d+)$/.exec(input);
  if (session && isMessageRef(session[2]))
    return { kind: 'message', sessionId: session[1], ref: session[2] };
  const scope = /^(?:global|project:([\w-]{1,128})):(.+)$/.exec(input);
  const projectKey = scope?.[1];
  const local = scope?.[2] ?? input;
  if (scope) {
    if (isMemoryId(local)) return { kind: 'memory', id: local, projectKey };
    const slug = local.slice(5);
    if (local.startsWith('wiki/') && validWikiSlug(slug)) return { kind: 'wiki', slug, projectKey };
  }
  const task = /^t([a-z0-9_-]{1,64})\/(delivery|events#([1-9]\d*))$/.exec(local);
  if (task && (!scope || projectKey)) {
    const runId = task[1];
    if (task[2] === 'delivery') return { kind: 'delivery', runId, projectKey };
    const sequence = Number(task[3]);
    if (Number.isSafeInteger(sequence)) return { kind: 'event', runId, sequence, projectKey };
  }
  throw new Error('Invalid object reference');
}
