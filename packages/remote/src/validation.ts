import { isIP } from 'node:net';

export function hasControls(value: string): boolean {
  for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) < 32) return true;
  return false;
}

export function base64url(value: string, length?: number): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid base64url');
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value || (length !== undefined && bytes.length !== length))
    throw new Error('Noncanonical base64url');
  return bytes;
}
export function validateOrigin(origin: string): string {
  const u = new URL(origin);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const loopback = host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.pathname !== '/' ||
    (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) ||
    origin !== u.origin
  )
    throw new Error('Invalid relay origin');
  return origin;
}
export function validateHostId(id: string): string {
  if (!/^[a-z2-7]{25}[aeimquy4]$/.test(id)) throw new Error('Invalid host id');
  return id;
}
export function parseAddress(address: string): { host: string; port: number } {
  const match = /^(?:\[([^\]]+)\]|([^:\s/]+)):(\d{1,5})$/.exec(address);
  if (!match) throw new Error('Invalid host:port');
  const host = match[1] ?? match[2];
  const port = Number(match[3]);
  if (
    port < 1 ||
    port > 65535 ||
    (match[1] && isIP(host) !== 6) ||
    (!match[1] && !/^[a-zA-Z0-9.-]+$/.test(host))
  )
    throw new Error('Invalid address');
  return { host, port };
}
