import { connect, createServer, type Server } from 'node:net';
import { networkInterfaces } from 'node:os';
import { StreamTransport } from './streamTransport';
import type { RawTransport } from './transport';
import { parseAddress } from './validation';

const LINK_LOCAL_IPV6 = /^fe[89ab][0-9a-f]:/i;
export function localAddresses(port: number): string[] {
  const ipv4 = new Set<string>();
  const ipv6 = new Set<string>();
  for (const entries of Object.values(networkInterfaces()))
    for (const item of entries ?? []) {
      if (item.internal || item.address.includes('%')) continue;
      if (item.family === 'IPv6') {
        if (LINK_LOCAL_IPV6.test(item.address)) continue;
        ipv6.add(`[${item.address}]:${port}`);
      } else {
        ipv4.add(`${item.address}:${port}`);
      }
    }
  return [...ipv4, ...ipv6];
}
export class DirectListener {
  private server: Server;
  private connections = new Set<RawTransport>();
  private port = 0;
  constructor(
    onConnection: (transport: RawTransport) => void,
    private options: { host?: string; port?: number } = {}
  ) {
    this.server = createServer((socket) => {
      if (this.connections.size >= 64) {
        socket.destroy();
        return;
      }
      const t = new StreamTransport(socket);
      this.connections.add(t);
      t.onClose(() => this.connections.delete(t));
      try {
        onConnection(t);
      } catch {
        t.close();
      }
    });
  }
  listen(): Promise<number> {
    const attempt = (host: string, ipv6Only?: boolean): Promise<number> =>
      new Promise((resolve, reject) => {
        this.server.once('error', reject);
        this.server.listen(
          { port: this.options.port ?? 0, host, ...(ipv6Only !== undefined ? { ipv6Only } : {}) },
          () => {
            this.server.removeListener('error', reject);
            const address = this.server.address();
            if (!address || typeof address === 'string') {
              reject(new Error('No TCP address'));
              return;
            }
            this.port = address.port;
            resolve(this.port);
          }
        );
      });
    if (this.options.host) return attempt(this.options.host);
    return attempt('::', false).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EAFNOSUPPORT' || error.code === 'EADDRNOTAVAIL')
        return attempt('0.0.0.0');
      throw error;
    });
  }
  addresses(): string[] {
    return localAddresses(this.port);
  }
  close(): Promise<void> {
    for (const t of this.connections) t.close();
    return new Promise((resolve) => {
      if (!this.server.listening) resolve();
      else this.server.close(() => resolve());
    });
  }
}
export function connectDirect(address: string): Promise<RawTransport> {
  const { host, port } = parseAddress(address);
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    const transport = new StreamTransport(socket);
    const timer = setTimeout(() => {
      transport.close();
      reject(new Error('TCP connect timeout'));
    }, 10000);
    timer.unref();
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(transport);
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
