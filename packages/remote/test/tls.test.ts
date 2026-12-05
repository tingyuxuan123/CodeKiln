import { createHash, X509Certificate } from 'node:crypto';
import { createServer } from 'node:https';
import { expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { connectWebSocket, WebSocketTransport } from '../src/index';

// Public test-only key. Wrong DNS name, self-signed, dates deliberately irrelevant for pin-only trust.
const key = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgNAFxBAS2TquHHBh8
UVMc8OThw0g1+lyy0fNdZb6SfrahRANCAARxA4z7z6OSh/AD/YDLnuNH5HuOPQY1
e0TgkZPiCG7QzCE2+l/udaY76ADHUZXkzKOTc4/VNWOrBjO0KUYp2ggn
-----END PRIVATE KEY-----`;
const cert = `-----BEGIN CERTIFICATE-----
MIIBoDCCAUWgAwIBAgIUJjmN3Vp0p9QPCwqh9QCe7y6DZLwwCgYIKoZIzj0EAwIw
JTEjMCEGA1UEAwwaZGVsaWJlcmF0ZWx5LXdyb25nLmludmFsaWQwHhcNMjYxMjA1
MDYxOTA0WhcNMzYxMjAyMDYxOTA0WjAlMSMwIQYDVQQDDBpkZWxpYmVyYXRlbHkt
d3JvbmcuaW52YWxpZDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABHEDjPvPo5KH
8AP9gMue40fke449BjV7ROCRk+IIbtDMITb6X+51pjvoAMdRleTMo5Nzj9U1Y6sG
M7QpRinaCCejUzBRMB0GA1UdDgQWBBQoG4n6rrCHNXMI0wHYyUf2feYkIjAfBgNV
HSMEGDAWgBQoG4n6rrCHNXMI0wHYyUf2feYkIjAPBgNVHRMBAf8EBTADAQH/MAoG
CCqGSM49BAMCA0kAMEYCIQDqJ7cFtQUmEmWCpad0Tq/FPXuftJu1YZC/SAq2Zzoy
SQIhAIp31XpFBXYxEqfWGZuuEnDuZZveP/8eyk/IzbYi0IGB
-----END CERTIFICATE-----`;

it('real WSS enforces SPKI pin-only during TLS before any HTTP upgrade, ordinary TLS validation otherwise; buffers first binary', async () => {
  const server = createServer({ key, cert });
  const wss = new WebSocketServer({ server, perMessageDeflate: false });
  let upgradeRequests = 0;
  let applicationPackets = 0;
  const servernames: unknown[] = [];
  server.on('secureConnection', (tlsSocket) => {
    servernames.push((tlsSocket as { servername?: unknown }).servername);
  });
  server.on('upgrade', () => {
    upgradeRequests++;
  });
  wss.on('connection', (ws) => {
    ws.send(Buffer.from('early binary'));
    ws.on('message', () => applicationPackets++);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('address');
  const url = `wss://127.0.0.1:${address.port}`;
  const spki = new X509Certificate(cert).publicKey.export({ format: 'der', type: 'spki' });
  const pin = createHash('sha256').update(spki).digest('base64url');
  try {
    await expect(connectWebSocket(url)).rejects.toThrow();
    await expect(connectWebSocket(url, Buffer.alloc(32).toString('base64url'))).rejects.toThrow(
      'SPKI'
    );
    expect(upgradeRequests).toBe(0);
    expect(applicationPackets).toBe(0);
    const socket = await connectWebSocket(url, pin);
    await new Promise((r) => setImmediate(r));
    const transport = new WebSocketTransport(socket);
    const message = await new Promise<Uint8Array>((resolve) => transport.onMessage(resolve));
    expect(Buffer.from(message).toString()).toBe('early binary');
    expect(upgradeRequests).toBe(1);
    expect(servernames.length).toBeGreaterThan(0);
    expect(servernames.every((s) => !s)).toBe(true);
    transport.close();
  } finally {
    for (const client of wss.clients) client.terminate();
    wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
