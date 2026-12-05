import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { CipherState } from './noise';
import type { RawTransport } from './transport';

const MAX = 32 * 1024 * 1024;
const FRAGMENT = 16384;
export type Priority = 'high' | 'normal';
export interface BytesEvent {
  streamId: number;
  data: Uint8Array;
  final: boolean;
}
interface Assembly {
  kind: number;
  flags: number;
  stream: number;
  count: number;
  next: number;
  parts: Buffer[];
  size: number;
  time: number;
}
interface Pending {
  kind: number;
  flags: number;
  id: number;
  stream: number;
  data: Buffer;
  index: number;
  count: number;
}
export class Channel {
  private readonly transport: RawTransport;
  private readonly sendCipher: CipherState;
  private readonly receiveCipher: CipherState;
  private jsonListeners = new Set<(value: unknown) => void>();
  private bytesListeners = new Set<(event: BytesEvent) => void>();
  private closeListeners = new Set<() => void>();
  private pendingJson: unknown[] = [];
  private pendingBytes: BytesEvent[] = [];
  private pendingSize = 0;
  private assemblies = new Map<number, Assembly>();
  private assemblyBytes = 0;
  private lastId = 0;
  private queues: Record<Priority, Pending[]> = { high: [], normal: [] };
  private queuedBytes = 0;
  private nextId = 1;
  private scheduled?: ReturnType<typeof setImmediate>;
  private closed = false;
  private sentBytes = 0;
  private lastRekey = Date.now();
  private timer: ReturnType<typeof setInterval>;
  private unsubscribe: (() => void)[] = [];
  constructor(options: { transport: RawTransport; send: CipherState; receive: CipherState }) {
    this.transport = options.transport;
    this.sendCipher = options.send;
    this.receiveCipher = options.receive;
    this.unsubscribe.push(
      this.transport.onClose(() => this.close()),
      this.transport.onMessage((data) => {
        try {
          this.receive(data);
        } catch {
          this.close();
        }
      })
    );
    this.timer = setInterval(() => {
      if ([...this.assemblies.values()].some((a) => Date.now() - a.time >= 30000)) this.close();
    }, 1000);
    this.timer.unref();
  }
  sendJson(value: unknown, priority: Priority = 'normal'): void {
    const text = JSON.stringify(value);
    if (text === undefined) throw new Error('Not JSON');
    let data = Buffer.from(text);
    let flags = 0;
    if (data.length > MAX) throw new Error('Message too large');
    if (data.length > 1024) {
      const compressed = deflateRawSync(data);
      if (compressed.length < data.length) {
        data = compressed;
        flags = 1;
      }
    }
    this.enqueue(0, flags, 0, data, priority);
  }
  sendBytes(streamId: number, data: Uint8Array, final = false): void {
    if (!Number.isInteger(streamId) || streamId < 1 || streamId > 0xffffffff)
      throw new Error('Invalid stream id');
    this.enqueue(1, final ? 2 : 0, streamId, Buffer.from(data), 'normal');
  }
  onJson(listener: (value: unknown) => void): () => void {
    this.jsonListeners.add(listener);
    queueMicrotask(() => {
      if (this.closed || !this.jsonListeners.size) return;
      const pending = this.pendingJson;
      this.pendingJson = [];
      for (const value of pending) this.emitJson(value);
      this.recountPending();
    });
    return () => this.jsonListeners.delete(listener);
  }
  onBytes(listener: (event: BytesEvent) => void): () => void {
    this.bytesListeners.add(listener);
    queueMicrotask(() => {
      if (this.closed || !this.bytesListeners.size) return;
      const pending = this.pendingBytes;
      this.pendingBytes = [];
      for (const event of pending) this.emitBytes(event);
      this.recountPending();
    });
    return () => this.bytesListeners.delete(listener);
  }
  onClose(listener: () => void): () => void {
    if (this.closed) queueMicrotask(listener);
    else this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.scheduled) clearImmediate(this.scheduled);
    clearInterval(this.timer);
    for (const off of this.unsubscribe) off();
    this.unsubscribe = [];
    this.transport.close();
    this.assemblies.clear();
    this.assemblyBytes = 0;
    this.queues = { high: [], normal: [] };
    this.pendingJson = [];
    this.pendingBytes = [];
    this.pendingSize = 0;
    for (const f of [...this.closeListeners]) f();
    this.closeListeners.clear();
    this.jsonListeners.clear();
    this.bytesListeners.clear();
  }
  /** Explicit barrier: previously queued normal records finish before this rekey control. */
  rekey(): void {
    this.enqueue(2, 0, 0, Buffer.alloc(0), 'normal');
  }
  private enqueue(
    kind: number,
    flags: number,
    stream: number,
    data: Buffer,
    priority: Priority
  ): void {
    if (this.closed || (priority !== 'normal' && priority !== 'high'))
      throw new Error('Closed/invalid channel');
    if (
      data.length > MAX ||
      this.queuedBytes + data.length > MAX ||
      this.queues.high.length + this.queues.normal.length >= 4096
    )
      throw new Error('Channel queue limit');
    if (kind !== 2 && this.nextId > 0xffffffff) throw new Error('Message id exhausted');
    // IDs are assigned at first send, not enqueue, to preserve monotonic wire starts with priority.
    this.queues[priority].push({
      kind,
      flags,
      stream,
      data,
      id: 0,
      index: 0,
      count: Math.max(1, Math.ceil(data.length / FRAGMENT)),
    });
    this.queuedBytes += data.length;
    this.schedule();
  }
  private schedule(): void {
    if (!this.scheduled && !this.closed)
      this.scheduled = setImmediate(() => {
        this.scheduled = undefined;
        try {
          this.flush();
        } catch {
          this.close();
        }
      });
  }
  private controlRekey(): void {
    this.write(2, 0, 0, 0, 0, 1, Buffer.alloc(0));
    this.sendCipher.rekey();
    this.sentBytes = 0;
    this.lastRekey = Date.now();
  }
  private flush(): void {
    if (this.closed) return;
    const queue = this.queues.high.length ? this.queues.high : this.queues.normal;
    const item = queue[0];
    if (!item) return;
    if (item.kind === 2) {
      queue.shift();
      this.controlRekey();
    } else {
      if (this.sentBytes >= 1024 ** 3 || Date.now() - this.lastRekey >= 3600000)
        this.controlRekey();
      if (!item.id) {
        if (this.nextId > 0xffffffff) throw new Error('Message id exhausted');
        item.id = this.nextId++;
      }
      const part = item.data.subarray(item.index * FRAGMENT, (item.index + 1) * FRAGMENT);
      this.write(item.kind, item.flags, item.id, item.stream, item.index, item.count, part);
      item.index++;
      if (item.index === item.count) {
        queue.shift();
        this.queuedBytes -= item.data.length;
      }
    }
    if (this.queues.high.length || this.queues.normal.length) this.schedule();
  }
  private write(
    kind: number,
    flags: number,
    id: number,
    stream: number,
    index: number,
    count: number,
    body: Buffer
  ): void {
    const size = 2 ** Math.ceil(Math.log2(Math.max(32, 18 + body.length)));
    const plain = Buffer.alloc(size);
    plain[0] = kind;
    plain[1] = flags;
    plain.writeUInt32BE(id, 2);
    plain.writeUInt16BE(index, 6);
    plain.writeUInt16BE(count, 8);
    plain.writeUInt32BE(stream, 10);
    plain.writeUInt32BE(body.length, 14);
    body.copy(plain, 18);
    this.transport.send(this.sendCipher.encrypt(plain));
    this.sentBytes += plain.length;
  }
  private receive(record: Uint8Array): void {
    if (record.length > 65535 || this.closed) throw new Error('Invalid record');
    const plain = Buffer.from(this.receiveCipher.decrypt(record));
    if (plain.length < 32 || plain.length > 32768 || plain.length & (plain.length - 1))
      throw new Error('Invalid padded size');
    const kind = plain[0],
      flags = plain[1],
      id = plain.readUInt32BE(2),
      index = plain.readUInt16BE(6),
      count = plain.readUInt16BE(8),
      stream = plain.readUInt32BE(10),
      length = plain.readUInt32BE(14);
    if (
      length > FRAGMENT ||
      length + 18 > plain.length ||
      plain.subarray(18 + length).some((b) => b !== 0) ||
      plain.length !== 2 ** Math.ceil(Math.log2(Math.max(32, 18 + length)))
    )
      throw new Error('Invalid body/padding');
    if (kind === 2) {
      if (flags || id || index || count !== 1 || stream || length) throw new Error('Invalid rekey');
      this.receiveCipher.rekey();
      return;
    }
    if (
      (kind !== 0 && kind !== 1) ||
      !id ||
      !count ||
      count > MAX / FRAGMENT ||
      index >= count ||
      (kind === 0 ? !!stream || !!(flags & ~1) : !stream || !!(flags & ~2))
    )
      throw new Error('Invalid frame header');
    if (index < count - 1 && length !== FRAGMENT) throw new Error('Short intermediate fragment');
    let assembly = this.assemblies.get(id);
    if (!assembly) {
      if (index !== 0 || id <= this.lastId || this.assemblies.size >= 128)
        throw new Error('Invalid message start');
      this.lastId = id;
      assembly = { kind, flags, stream, count, next: 0, parts: [], size: 0, time: Date.now() };
      this.assemblies.set(id, assembly);
    }
    if (
      assembly.kind !== kind ||
      assembly.flags !== flags ||
      assembly.stream !== stream ||
      assembly.count !== count ||
      assembly.next !== index ||
      Date.now() - assembly.time >= 30000
    )
      throw new Error('Fragment mismatch');
    assembly.size += length;
    this.assemblyBytes += length;
    if (assembly.size > MAX || this.assemblyBytes + this.pendingSize > MAX)
      throw new Error('Assembly limit');
    assembly.parts.push(Buffer.from(plain.subarray(18, 18 + length)));
    assembly.next++;
    if (assembly.next === count) {
      this.assemblies.delete(id);
      this.assemblyBytes -= assembly.size;
      let data: Buffer = Buffer.concat(assembly.parts);
      if (flags & 1) {
        // Node's runtime info:true result is not represented by @types/node's sync overload.
        const available = MAX - this.assemblyBytes - this.pendingSize;
        if (available <= 0) throw new Error('Aggregate decode limit');
        const result = inflateRawSync(data, {
          maxOutputLength: available,
          info: true,
        }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
        if (result.engine.bytesWritten !== data.length) throw new Error('Trailing compressed data');
        data = result.buffer;
      }
      if (kind === 0) {
        const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
        if (!this.jsonListeners.size) {
          this.pendingSize += data.length;
          this.pendingJson.push(value);
          this.checkPending();
        } else this.emitJson(value);
      } else {
        const event = { streamId: stream, data, final: !!(flags & 2) };
        if (!this.bytesListeners.size) {
          this.pendingSize += data.length;
          this.pendingBytes.push(event);
          this.checkPending();
        } else this.emitBytes(event);
      }
    }
  }
  private emitJson(value: unknown): void {
    for (const f of [...this.jsonListeners]) f(value);
  }
  private emitBytes(event: BytesEvent): void {
    for (const f of [...this.bytesListeners]) f(event);
  }
  private checkPending(): void {
    if (
      this.pendingSize + this.assemblyBytes > MAX ||
      this.pendingJson.length + this.pendingBytes.length > 128
    )
      throw new Error('Unconsumed channel limit');
  }
  private recountPending(): void {
    this.pendingSize =
      this.pendingBytes.reduce((n, e) => n + e.data.length, 0) +
      this.pendingJson.reduce<number>((n, v) => n + Buffer.byteLength(JSON.stringify(v)), 0);
  }
}
