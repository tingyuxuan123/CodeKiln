import { randomBytes } from 'node:crypto';
import { parseMessage, type RpcEvent, type RpcResponse } from './protocol';

type Outgoing = RpcEvent | RpcResponse;
export type SequencedMessage = Outgoing & { seq: number };
export class Outbox {
  private entries: { message: SequencedMessage; time: number; size: number }[] = [];
  private sequence = 0;
  private acknowledged = 0;
  private bytes = 0;
  private pace: 'foreground' | 'background' = 'foreground';
  private now: () => number;
  private maxBytes: number;
  private maxMessages: number;
  constructor(options: { now?: () => number; maxBytes?: number; maxMessages?: number } = {}) {
    this.now = options.now ?? Date.now;
    this.maxBytes = options.maxBytes ?? 32 * 1024 * 1024;
    this.maxMessages = options.maxMessages ?? 4096;
  }
  enqueue(message: Outgoing): SequencedMessage {
    const parsed = parseMessage(message);
    if (parsed.type !== 'evt' && parsed.type !== 'res')
      throw new Error('Only events/responses can be sequenced');
    if (this.sequence >= Number.MAX_SAFE_INTEGER) throw new Error('Sequence exhausted');
    const copy: SequencedMessage = structuredClone({ ...message, seq: ++this.sequence });
    const size = Buffer.byteLength(JSON.stringify(copy));
    this.entries.push({ message: copy, time: this.now(), size });
    this.bytes += size;
    this.prune();
    return structuredClone(copy);
  }
  ack(seq: number): void {
    if (!Number.isSafeInteger(seq) || seq < this.acknowledged || seq > this.sequence)
      throw new Error('Invalid acknowledgement');
    this.acknowledged = seq;
    while (this.entries.length && this.entries[0].message.seq <= seq) this.shift();
  }
  replay(after: number): SequencedMessage[] | undefined {
    this.prune();
    if (
      !Number.isSafeInteger(after) ||
      after < 0 ||
      after > this.sequence ||
      after < this.acknowledged
    )
      return undefined;
    const result = this.entries
      .filter((e) => e.message.seq > after)
      .map((e) => structuredClone(e.message));
    if (after < this.sequence && result[0]?.seq !== after + 1) return undefined;
    return result;
  }
  setPace(mode: 'foreground' | 'background'): void {
    if (mode !== 'foreground' && mode !== 'background') throw new Error('Invalid pace');
    this.pace = mode;
    this.prune();
  }
  private shift(): void {
    const e = this.entries.shift();
    if (e) this.bytes -= e.size;
  }
  private prune(): void {
    const cutoff = this.now() - (this.pace === 'foreground' ? 60000 : 300000);
    while (
      this.entries.length &&
      (this.entries[0].time <= cutoff ||
        this.bytes > this.maxBytes ||
        this.entries.length > this.maxMessages)
    )
      this.shift();
  }
}
export class ResumeTokens {
  private tokens = new Map<string, { identity: string; expires: number }>();
  private now: () => number;
  private ttl: number;
  constructor(options: { now?: () => number; ttlMs?: number } = {}) {
    this.now = options.now ?? Date.now;
    this.ttl = options.ttlMs ?? 300000;
  }
  issue(identity: string): string {
    for (const [t, v] of this.tokens) if (v.expires <= this.now()) this.tokens.delete(t);
    if (!identity || this.tokens.size >= 4096) throw new Error('Invalid identity/token limit');
    const token = randomBytes(32).toString('base64url');
    this.tokens.set(token, { identity, expires: this.now() + this.ttl });
    return token;
  }
  verify(token: string, identity: string): boolean {
    const value = this.tokens.get(token);
    return !!value && value.identity === identity && value.expires > this.now();
  }
  revoke(token: string): void {
    this.tokens.delete(token);
  }
}
