import type WebSocket from 'ws';
import type { RawData } from 'ws';

type Listener = (data: RawData, binary: boolean) => void;
const mailboxes = new WeakMap<WebSocket, { records: [RawData, boolean][]; capture: Listener }>();
/** Upgrade and its first frame can arrive in the same TCP chunk, before awaiting open resumes. */
export function bufferWebSocket(ws: WebSocket): void {
  const records: [RawData, boolean][] = [];
  let bytes = 0;
  const capture: Listener = (data, binary) => {
    bytes += Buffer.byteLength(data as Buffer);
    if (bytes > 1024 * 1024 || records.length >= 256) {
      ws.terminate();
      return;
    }
    records.push([data, binary]);
  };
  mailboxes.set(ws, { records, capture });
  ws.on('message', capture);
}
export function listenWebSocket(ws: WebSocket, listener: Listener): void {
  const mailbox = mailboxes.get(ws);
  if (mailbox) {
    ws.removeListener('message', mailbox.capture);
    mailboxes.delete(ws);
  }
  ws.on('message', listener);
  if (mailbox) for (const [data, binary] of mailbox.records) listener(data, binary);
}
