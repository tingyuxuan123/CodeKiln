import type WebSocket from 'ws';
import { connectWebSocket, websocketUrl } from './relay';
import { type RawTransport, WebSocketTransport } from './transport';
import { validateHostId } from './validation';
import { listenWebSocket } from './wsMailbox';

export class RelayDevice {
  private socket?: WebSocket;
  private transport?: RawTransport;
  private stopped = false;
  constructor(private options: { origin: string; hostId: string; pin?: string }) {
    validateHostId(options.hostId);
  }
  async connect(): Promise<RawTransport> {
    if (this.stopped || this.socket) throw new Error('Device closed/already connecting');
    const ws = await connectWebSocket(
      websocketUrl(this.options.origin, `/v1/hosts/${this.options.hostId}/connect`),
      this.options.pin
    );
    this.socket = ws;
    if (this.stopped) {
      ws.close();
      throw new Error('Device closed');
    }
    return new Promise((resolve, reject) => {
      let joined = false;
      const timeout = setTimeout(() => {
        ws.terminate();
        reject(new Error('Relay join timeout'));
      }, 10000);
      timeout.unref();
      const onMessage = (data: import('ws').RawData, binary: boolean): void => {
        try {
          if (binary) throw new Error('Binary before joined');
          const text = data.toString();
          if (text === 'ping') {
            ws.send('pong');
            return;
          }
          if (text === 'pong') return;
          const v: unknown = JSON.parse(text);
          if (!v || typeof v !== 'object' || !('type' in v)) throw new Error('Invalid joined');
          if (v.type !== 'joined') return;
          joined = true;
          clearTimeout(timeout);
          ws.removeListener('message', onMessage);
          this.transport = new WebSocketTransport(ws);
          resolve(this.transport);
        } catch {
          ws.close(4400);
          reject(new Error('Invalid relay join'));
        }
      };
      listenWebSocket(ws, onMessage);
      ws.once('close', (code) => {
        clearTimeout(timeout);
        if (!joined) reject(new Error(`Relay join closed (${code})`));
      });
      ws.send(JSON.stringify({ type: 'connect', features: ['drain'] }));
    });
  }
  close(): void {
    this.stopped = true;
    this.transport?.close();
    this.socket?.close();
  }
}
