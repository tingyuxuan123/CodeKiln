import type WebSocket from 'ws';
import { listenWebSocket } from './wsMailbox';

export interface RawTransport {
  send(data: Uint8Array): void;
  close(): void;
  onMessage(listener: (data: Uint8Array) => void): () => void;
  onClose(listener: () => void): () => void;
}
/** Bounded early-record mailbox, shared by TCP and WS. Listener callbacks never run during registration. */
export abstract class BufferedTransport implements RawTransport {
  private listeners = new Set<(data: Uint8Array) => void>();
  private closeListeners = new Set<() => void>();
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  protected closed = false;
  abstract send(data: Uint8Array): void;
  abstract close(): void;
  onMessage(listener: (data: Uint8Array) => void): () => void {
    this.listeners.add(listener);
    queueMicrotask(() => {
      if (!this.listeners.size || this.closed) return;
      const pending = this.pending;
      this.pending = [];
      this.pendingBytes = 0;
      for (const data of pending) this.deliver(data);
    });
    return () => this.listeners.delete(listener);
  }
  onClose(listener: () => void): () => void {
    if (this.closed) queueMicrotask(listener);
    else this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }
  protected push(data: Uint8Array): void {
    if (this.closed) return;
    if (data.length < 1 || data.length > 65535) {
      this.close();
      return;
    }
    if (!this.listeners.size || this.pending.length) {
      if (this.pendingBytes + data.length > 1024 * 1024 || this.pending.length >= 256) {
        this.close();
        return;
      }
      this.pending.push(Buffer.from(data));
      this.pendingBytes += data.length;
      if (this.listeners.size)
        queueMicrotask(() => {
          const pending = this.pending;
          this.pending = [];
          this.pendingBytes = 0;
          for (const v of pending) this.deliver(v);
        });
    } else this.deliver(data);
  }
  private deliver(data: Uint8Array): void {
    if (this.closed) return;
    for (const listener of [...this.listeners]) {
      try {
        listener(data);
      } catch {
        this.close();
        return;
      }
    }
  }
  protected finish(): void {
    if (this.closed) return;
    this.closed = true;
    this.pending = [];
    this.pendingBytes = 0;
    this.listeners.clear();
    for (const f of [...this.closeListeners]) f();
    this.closeListeners.clear();
  }
}
export class WebSocketTransport extends BufferedTransport {
  constructor(readonly socket: WebSocket) {
    super();
    socket.on('close', () => this.finish());
    socket.on('error', () => this.close());
    listenWebSocket(socket, (data, binary) => {
      if (binary) this.push(Buffer.from(data as Buffer));
      else if (data.toString() === 'ping') socket.send('pong');
      else if (data.toString() !== 'pong') this.close();
    });
  }
  send(data: Uint8Array): void {
    if (
      this.closed ||
      this.socket.readyState !== 1 ||
      data.length < 1 ||
      data.length > 65535 ||
      this.socket.bufferedAmount > 32 * 1024 * 1024
    )
      throw new Error('Invalid/closed WS record');
    this.socket.send(data, { binary: true });
  }
  close(): void {
    this.finish();
    this.socket.close();
  }
}
