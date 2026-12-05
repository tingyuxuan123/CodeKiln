import type { Socket } from 'node:net';
import { BufferedTransport } from './transport';

export class StreamTransport extends BufferedTransport {
  private buffer: Buffer = Buffer.alloc(0);
  constructor(readonly socket: Socket) {
    super();
    socket.setNoDelay(true);
    socket.on('data', (chunk) => {
      if (this.closed) return;
      this.buffer = Buffer.concat([
        this.buffer,
        typeof chunk === 'string' ? Buffer.from(chunk) : chunk,
      ]);
      while (this.buffer.length >= 2) {
        const length = this.buffer.readUInt16BE();
        if (!length) {
          this.close();
          return;
        }
        if (this.buffer.length < length + 2) break;
        const record = this.buffer.subarray(2, length + 2);
        this.buffer = this.buffer.subarray(length + 2);
        this.push(record);
        if (this.closed) return;
      }
    });
    socket.on('close', () => {
      this.buffer = Buffer.alloc(0);
      this.finish();
    });
    socket.on('error', () => this.close());
  }
  send(data: Uint8Array): void {
    if (
      this.closed ||
      data.length < 1 ||
      data.length > 65535 ||
      this.socket.writableLength > 32 * 1024 * 1024
    )
      throw new Error('Invalid/closed TCP record');
    const h = Buffer.alloc(2);
    h.writeUInt16BE(data.length);
    this.socket.write(Buffer.concat([h, data]));
  }
  close(): void {
    this.buffer = Buffer.alloc(0);
    this.finish();
    this.socket.destroy();
  }
}
