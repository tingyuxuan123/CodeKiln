import { randomBytes, randomUUID } from 'node:crypto';
import {
  Channel,
  DirectListener,
  encodePairingCode,
  type Hello,
  type Json,
  NoiseHandshake,
  negotiateVersion,
  Outbox,
  type PairingData,
  PairingWindow,
  parseMessage,
  type RawTransport,
  RelayHost,
  ResumeTokens,
  type RpcEvent,
  type RpcResponse,
  relayHostId,
  type SequencedMessage,
  verificationCode,
} from '@enso/remote';
import type { RendererAgentEvent } from '@shared/types/agent';
import type { RemoteStatus } from '@shared/types/remote';
import { onRemoteCatalogChanged, remoteCatalogSnapshot } from './catalog';
import { dispatchRemoteRequest, type RemoteRequestContext, RpcError } from './rpc';
import type { RemoteStore } from './store';

type Kind = 'direct' | 'relay';
interface Connection {
  channel: Channel;
  kind: Kind;
  deviceId: string;
  session?: DeviceSession;
  rtt?: number;
  pingAt?: number;
  closed: boolean;
  authorized: boolean;
  timer?: ReturnType<typeof setTimeout>;
}
interface CachedRequest {
  fingerprint: string;
  promise: Promise<RpcResponse>;
  createdAt: number;
  message?: SequencedMessage;
  metadata?: SequencedMessage;
  streamBytes?: number;
  streams?: Map<number, Buffer>;
}
interface DeviceSession {
  id: string;
  token: string;
  outbox: Outbox;
  ack: number;
  foreground: boolean;
  active?: Connection;
  standby?: Connection;
  subscriptions: Set<string>;
  requests: Map<string, CachedRequest>;
  uploads: Map<number, Uint8Array>;
  partialUploads: Map<number, Buffer>;
  timer?: ReturnType<typeof setTimeout>;
}
interface PendingPair {
  id: string;
  name: string;
  model: string;
  code: string;
  key: Uint8Array;
  connection: Connection;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected object');
  return value as Record<string, unknown>;
}
function json(value: unknown): Json {
  return JSON.parse(JSON.stringify(value)) as Json;
}
function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
const FEATURES = ['rpc', 'bytes', 'resume', 'standby', 'pace'];

/** No Electron dependency: pairing/authentication/session ownership live at the Host boundary. */
export class RemoteHost {
  private direct?: DirectListener;
  private directPort = 0;
  private relay?: RelayHost;
  private relayState = 'disconnected';
  private error?: string;
  private connections = new Set<Connection>();
  private handshakes = new Set<RawTransport>();
  private sessions = new Map<string, DeviceSession>();
  private tokens = new ResumeTokens({ ttlMs: 24 * 60 * 60 * 1000 });
  private pairing?: PairingWindow;
  private pairingTimer?: ReturnType<typeof setTimeout>;
  private pending?: PendingPair;
  private listeners = new Set<() => void>();
  private heartbeat?: ReturnType<typeof setInterval>;
  private stopCatalog?: () => void;
  private stopped = false;
  constructor(
    readonly store: RemoteStore,
    private options: {
      directPort?: number;
      dispatch?: typeof dispatchRemoteRequest;
      onSubscriptions?: (sessionIds: string[]) => void;
    } = {}
  ) {}

  async start(): Promise<void> {
    this.stopped = false;
    await this.startDirect();
    this.startRelay();
    this.stopCatalog = onRemoteCatalogChanged(() =>
      this.broadcast('catalog.updated', remoteCatalogSnapshot())
    );
    this.heartbeat = setInterval(() => {
      this.expireRequests();
      for (const connection of this.connections) {
        if (connection.closed || !connection.session) continue;
        if (connection.pingAt && Date.now() - connection.pingAt > 30_000) {
          connection.channel.close();
          continue;
        }
        if (!connection.pingAt) {
          connection.pingAt = Date.now();
          this.sendControl(connection, {
            type: 'evt',
            event: 'connection.ping',
            data: { at: connection.pingAt },
          });
        }
      }
      this.changed();
    }, 10_000);
    this.heartbeat.unref();
    this.changed();
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.cancelPairing();
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.stopCatalog?.();
    this.relay?.close();
    this.relay = undefined;
    for (const raw of this.handshakes) raw.close();
    this.handshakes.clear();
    for (const session of this.sessions.values()) this.disposeSession(session);
    this.sessions.clear();
    for (const connection of this.connections) connection.channel.close();
    await this.direct?.close();
    this.direct = undefined;
    this.updateSubscriptions();
  }
  onStatus(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private changed(): void {
    for (const listener of this.listeners) listener();
  }
  status(): RemoteStatus {
    const relay = this.store.relay;
    return {
      name: this.store.name,
      secureStorage: true,
      ...(this.error ? { error: this.error } : {}),
      relay: {
        origin: relay?.origin,
        state: this.relayState,
        rttMs: this.relay?.rtt,
        pinned: !!relay?.pin,
      },
      direct: {
        ...this.store.direct,
        port: this.directPort || this.store.direct.port,
        addresses: this.direct?.addresses() ?? [],
      },
      ...(this.pairing?.valid()
        ? {
            pairing: {
              inviteUri: encodePairingCode(this.pairing.data),
              expiresAt: this.pairing.data.expiresAt,
            },
          }
        : {}),
      ...(this.pending
        ? {
            pending: {
              id: this.pending.id,
              name: this.pending.name,
              model: this.pending.model,
              code: this.pending.code,
            },
          }
        : {}),
      devices: this.store.devices.map((device) => {
        const session = this.sessions.get(device.id);
        return {
          ...device,
          online: !!session?.active,
          standby: !!session?.standby,
          ...(session?.active ? { transport: session.active.kind, rttMs: session.active.rtt } : {}),
        };
      }),
    };
  }
  async configureDirect(enabled: boolean, port: number): Promise<void> {
    this.store.setDirect(enabled, port);
    this.cancelPairing();
    await this.direct?.close();
    this.direct = undefined;
    this.directPort = 0;
    await this.startDirect();
    this.addressesChanged();
    this.changed();
  }
  configureRelay(link: string): void {
    this.store.setRelay(link);
    this.cancelPairing();
    this.relay?.close();
    this.relay = undefined;
    this.startRelay();
    this.changed();
  }
  renameHost(name: string): void {
    this.store.setName(name);
    this.broadcast('host.renamed', { name: this.store.name });
    this.changed();
  }
  updateDevice(id: string, patch: { name?: string; scope?: 'read' | 'operate' }): void {
    this.store.updateDevice(id, patch);
    // A scope downgrade discards unfinished uploads before another request can use them.
    if (patch.scope === 'read') {
      this.sessions.get(id)?.uploads.clear();
      this.sessions.get(id)?.partialUploads.clear();
    }
    this.changed();
  }
  revoke(id: string): void {
    this.store.removeDevice(id);
    const session = this.sessions.get(id);
    if (session) {
      this.sessions.delete(id);
      this.disposeSession(session);
    }
    for (const connection of this.connections)
      if (connection.deviceId === id) connection.channel.close();
    this.updateSubscriptions();
    this.changed();
  }
  beginPairing(): string {
    this.cancelPairing();
    const relay = this.relayState === 'ready' ? this.store.relay : undefined;
    const addresses = this.direct?.addresses() ?? [];
    if (!addresses.length && !relay)
      throw new Error('Enable a reachable direct listener or connect a relay first');
    const data: PairingData = {
      version: relay ? (relay.pin ? 3 : 2) : 1,
      expiresAt: Date.now() + 300_000,
      id: randomBytes(16),
      hostKey: this.store.noiseKey.publicKey,
      psk: randomBytes(32),
      name: this.store.name,
      addresses,
      ...(relay
        ? {
            relay: {
              origin: relay.origin,
              hostId: relayHostId(this.store.identity.publicKey),
              ...(relay.pin ? { pin: relay.pin } : {}),
            },
          }
        : {}),
    };
    this.pairing = new PairingWindow(data);
    this.pairingTimer = setTimeout(() => this.cancelPairing(), 300_000);
    this.pairingTimer.unref();
    this.changed();
    return encodePairingCode(data);
  }
  cancelPairing(): void {
    if (this.pairingTimer) clearTimeout(this.pairingTimer);
    this.pairingTimer = undefined;
    this.pairing?.consume();
    this.pairing = undefined;
    if (this.pending) {
      this.rejectPair(this.pending.connection);
      this.pending = undefined;
    }
    this.changed();
  }
  confirmPairing(id: string, allow: boolean): void {
    const pending = this.pending;
    if (!pending || pending.id !== id || !this.pairing?.valid() || pending.connection.closed)
      throw new Error('Pairing request expired');
    this.pending = undefined;
    if (!allow) {
      this.pairing.fail();
      this.rejectPair(pending.connection);
      if (!this.pairing.valid()) this.cancelPairing();
    } else {
      this.store.pair(pending.key, pending.name, pending.model);
      pending.connection.authorized = true;
      this.pairing.consume();
      this.pairing = undefined;
      if (this.pairingTimer) clearTimeout(this.pairingTimer);
      this.sendControl(pending.connection, {
        type: 'evt',
        event: 'pair.result',
        data: {
          ok: true,
          hostKey: Buffer.from(this.store.noiseKey.publicKey).toString('base64url'),
        },
      });
      this.expectHello(pending.connection);
    }
    this.changed();
  }
  addressesChanged(): void {
    this.broadcast('host.addresses', { addresses: this.direct?.addresses() ?? [] });
    this.changed();
  }
  forwardAgentEvent(event: RendererAgentEvent): void {
    if (event.type === 'snapshot') {
      for (const session of this.sessions.values()) {
        const snapshots = event.sessions.filter((row) =>
          session.subscriptions.has(row.identity.sessionId)
        );
        if (snapshots.length)
          this.emit(session, {
            type: 'evt',
            event: 'session.event',
            data: json({ ...event, sessions: snapshots, partial: true }),
          });
      }
      return;
    }
    const id =
      'identity' in event && event.identity
        ? event.identity.sessionId
        : 'sessionId' in event
          ? event.sessionId
          : undefined;
    if (typeof id !== 'string') return;
    for (const session of this.sessions.values())
      if (session.subscriptions.has(id))
        this.emit(session, { type: 'evt', event: 'session.event', data: json(event) });
  }
  private async startDirect(): Promise<void> {
    if (!this.store.direct.enabled || this.stopped) return;
    const listener = new DirectListener((raw) => this.accept(raw, 'direct'), {
      port: this.options.directPort ?? this.store.direct.port,
    });
    try {
      this.directPort = await listener.listen();
      this.direct = listener;
      this.error = undefined;
    } catch (error) {
      await listener.close();
      this.error = error instanceof Error ? error.message : 'Direct listener unavailable';
    }
  }
  private startRelay(): void {
    const relay = this.store.relay;
    this.relayState = 'disconnected';
    if (!relay || this.stopped) return;
    const host = new RelayHost({
      ...relay,
      identity: this.store.identity,
      onConnection: (raw) => this.accept(raw, 'relay'),
      onState: (state) => {
        if (this.relay === host) {
          this.relayState = state;
          if (state === 'ready') this.error = undefined;
          this.changed();
        }
      },
    });
    this.relay = host;
    void host.start().catch((error) => {
      if (this.relay === host) {
        this.error = error instanceof Error ? error.message : 'Relay unavailable';
        this.changed();
      }
    });
  }
  private accept(raw: RawTransport, kind: Kind): void {
    if (this.stopped || this.handshakes.size + this.connections.size >= 64) {
      raw.close();
      return;
    }
    this.handshakes.add(raw);
    const timer = setTimeout(() => raw.close(), 10_000);
    timer.unref();
    const offClose = raw.onClose(() => {
      this.handshakes.delete(raw);
      clearTimeout(timer);
      offMessage();
    });
    const offMessage = raw.onMessage((packet) => {
      offMessage();
      let pairing: PairingWindow | undefined;
      try {
        if (packet.length < 2 || (packet[0] !== 1 && packet[0] !== 2))
          throw new Error('Invalid handshake');
        const paired = packet[0] === 1;
        if (!paired) {
          pairing = this.pairing;
          if (
            !pairing?.valid() ||
            this.pending ||
            packet.length < 18 ||
            !Buffer.from(packet.subarray(1, 17)).equals(Buffer.from(pairing.data.id))
          )
            throw new Error('Pairing unavailable');
        }
        const noise = new NoiseHandshake({
          role: 'responder',
          staticKey: this.store.noiseKey,
          ...(pairing ? { psk: pairing.data.psk } : {}),
        });
        const identity = object(
          JSON.parse(
            new TextDecoder('utf-8', { fatal: true }).decode(
              noise.readMessage(packet.subarray(paired ? 1 : 17))
            )
          )
        );
        if (
          typeof identity.name !== 'string' ||
          !identity.name.trim() ||
          identity.name.length > 128 ||
          typeof identity.model !== 'string' ||
          !identity.model.trim() ||
          identity.model.length > 128 ||
          [...identity.name, ...identity.model].some((char) => char.charCodeAt(0) < 32)
        )
          throw new Error('Invalid device identity');
        const remoteKey = noise.remoteStatic;
        if (!remoteKey) throw new Error('Missing device key');
        const deviceId = Buffer.from(remoteKey).toString('base64url');
        if (paired && !this.store.device(deviceId)) throw new Error('Unpaired device');
        raw.send(noise.writeMessage(Buffer.from(JSON.stringify({ name: this.store.name }))));
        clearTimeout(timer);
        offClose();
        this.handshakes.delete(raw);
        const channel = new Channel({ transport: raw, ...noise.split() });
        const connection: Connection = {
          channel,
          kind,
          deviceId,
          closed: false,
          authorized: paired,
        };
        this.connections.add(connection);
        channel.onClose(() => this.disconnected(connection));
        channel.onJson((value) => {
          try {
            this.receive(connection, value);
          } catch {
            channel.close();
          }
        });
        channel.onBytes((event) => {
          try {
            this.upload(connection, event.streamId, event.data, event.final);
          } catch {
            channel.close();
          }
        });
        if (!paired) {
          const pending: PendingPair = {
            id: randomUUID(),
            name: identity.name.trim(),
            model: identity.model.trim(),
            key: remoteKey,
            code: verificationCode(noise.handshakeHash),
            connection,
          };
          this.pending = pending;
          connection.timer = setTimeout(
            () => {
              if (this.pending === pending) {
                this.pending = undefined;
                this.rejectPair(connection);
                this.changed();
              }
            },
            Math.max(1, (pairing?.data.expiresAt ?? Date.now()) - Date.now())
          );
          connection.timer.unref();
          this.sendControl(connection, {
            type: 'evt',
            event: 'pair.pending',
            data: { code: pending.code, name: pending.name, model: pending.model },
          });
        } else this.expectHello(connection);
        this.changed();
      } catch {
        if (pairing) {
          pairing.fail();
          if (!pairing.valid()) this.cancelPairing();
        }
        raw.close();
      }
    });
  }
  private rejectPair(connection: Connection): void {
    if (connection.closed) return;
    this.sendControl(connection, { type: 'evt', event: 'pair.result', data: { ok: false } });
    if (connection.timer) clearTimeout(connection.timer);
    // Leave time for the queued authenticated result to drain; no application input is authorized.
    connection.timer = setTimeout(() => connection.channel.close(), 5_000);
    connection.timer.unref();
  }
  private expectHello(connection: Connection): void {
    if (connection.timer) clearTimeout(connection.timer);
    connection.timer = setTimeout(() => connection.channel.close(), 10_000);
    connection.timer.unref();
  }
  private expireRequests(): void {
    const now = Date.now();
    for (const session of this.sessions.values())
      for (const [id, request] of session.requests)
        if (now - request.createdAt > 10 * 60 * 1000) session.requests.delete(id);
  }
  private receive(connection: Connection, value: unknown): void {
    const message = parseMessage(value);
    if (!connection.session) {
      if (
        message.type !== 'hello' ||
        !connection.authorized ||
        !this.store.device(connection.deviceId)
      )
        throw new Error('Not authorized');
      this.hello(connection, message);
      return;
    }
    const session = connection.session;
    if (!this.store.device(session.id) || this.sessions.get(session.id) !== session)
      throw new Error('Revoked session');
    if (message.type === 'evt' && message.event === 'connection.pong') {
      const at = object(message.data).at;
      if (typeof at !== 'number' || at !== connection.pingAt) throw new Error('Invalid pong');
      connection.rtt = Math.max(0, Date.now() - at);
      connection.pingAt = undefined;
      this.connectionState(connection, session.active === connection ? 'active' : 'standby');
      this.changed();
      return;
    }
    if (message.type === 'evt' && message.event === 'connection.ping') {
      const at = object(message.data).at;
      if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0)
        throw new Error('Invalid ping');
      this.sendControl(connection, { type: 'evt', event: 'connection.pong', data: { at } });
      return;
    }
    if (message.type === 'standby.promote') {
      this.promote(session, connection);
      return;
    }
    if (session.active !== connection)
      throw new Error('Standby cannot execute application messages');
    if (message.type === 'ack') {
      session.outbox.ack(message.seq);
      session.ack = message.seq;
      for (const req of session.requests.values()) {
        if (req.message?.seq !== undefined && req.message.seq <= message.seq) {
          req.streams?.clear();
          req.streamBytes = 0;
        }
      }
      return;
    }
    if (message.type === 'pace') {
      session.foreground = message.mode === 'foreground';
      session.outbox.setPace(message.mode);
      return;
    }
    if (message.type === 'closing') {
      connection.channel.close();
      return;
    }
    if (message.type !== 'req') throw new Error('Unexpected message');
    this.expireRequests();
    if (session.requests.size >= 4096 && !session.requests.has(message.id))
      throw new Error('Request cache exhausted; reconnect with a fresh session');
    const fingerprint = canonical({ method: message.method, params: message.params });
    const cached = session.requests.get(message.id);
    if (cached) {
      if (cached.fingerprint !== fingerprint)
        throw new Error('Request id reused with different input');
      if (cached.metadata) this.sendControl(connection, cached.metadata);
      if (cached.streams)
        for (const [streamId, data] of cached.streams)
          connection.channel.sendBytes(streamId, data, true);
      if (cached.message) this.sendControl(connection, cached.message);
      return;
    }
    const device = this.store.device(session.id);
    if (!device) throw new Error('Revoked device');
    const context: RemoteRequestContext = {
      scope: device.scope,
      assertOperate: () => {
        const current = this.store.device(session.id);
        if (current?.scope !== 'operate' || this.sessions.get(session.id) !== session)
          throw new RpcError('FORBIDDEN', 'Device can no longer operate on this connection');
      },
      subscriptions: session.subscriptions,
      uploads: session.uploads,
      hostInfo: () => ({ name: this.store.name, addresses: this.direct?.addresses() ?? [] }),
      stream: (streamId, data, final = true) => {
        if (!this.store.device(session.id) || !session.active)
          throw new Error('Device disconnected');
        const previous = request.streams?.get(streamId);
        const previousBytes = request.streamBytes ?? 0;
        if (previousBytes + data.length > 32 * 1024 * 1024)
          throw new Error('Stream limit exceeded');
        if (previous && previous.length + data.length > 32 * 1024 * 1024)
          throw new Error('Stream limit exceeded');
        if (!previous && request.streams && request.streams.size >= 16)
          throw new Error('Stream limit exceeded');
        const next = previous ? Buffer.concat([previous, data]) : Buffer.from(data);
        request.streams?.set(streamId, next);
        request.streamBytes = previousBytes + data.length;
        if (!final) return;
      },
    };
    const request: CachedRequest = {
      fingerprint,
      createdAt: Date.now(),
      streams: new Map(),
      promise: Promise.resolve().then(() =>
        (this.options.dispatch ?? dispatchRemoteRequest)(message, context)
      ),
    };
    session.requests.set(message.id, request);
    void request.promise
      .then((response) => {
        if (this.sessions.get(session.id) !== session || !this.store.device(session.id)) return;
        const result =
          response.ok &&
          response.result !== null &&
          typeof response.result === 'object' &&
          !Array.isArray(response.result)
            ? (response.result as Record<string, unknown>)
            : undefined;
        const streamId = result?.streamId;
        if (
          typeof streamId === 'number' &&
          Number.isSafeInteger(streamId) &&
          streamId >= 0 &&
          typeof result?.size === 'number' &&
          result.size >= 0
        ) {
          request.metadata = this.emit(session, {
            type: 'evt',
            event: 'response.stream',
            data: { id: message.id, streamId, size: result.size },
          });
        }
        if (session.active && request.streams?.size) {
          for (const [id, data] of request.streams)
            session.active.channel.sendBytes(id, data, true);
        }
        request.message = this.emit(session, response);
        this.updateSubscriptions();
      })
      .catch(() => {
        if (this.sessions.get(session.id) === session)
          request.message = this.emit(session, {
            type: 'res',
            id: message.id,
            ok: false,
            error: { code: 'INTERNAL', message: 'Request could not be accepted' },
          });
      });
  }
  private hello(connection: Connection, message: Hello): void {
    const version = negotiateVersion(message);
    let session = this.sessions.get(connection.deviceId);
    const replay =
      session &&
      message.resume &&
      this.tokens.verify(message.resume.token, connection.deviceId) &&
      message.resume.token === session.token
        ? session.outbox.replay(message.resume.seq)
        : undefined;
    const resumed = replay !== undefined;
    if (session?.active && message.resume && !resumed)
      throw new Error('Live session resume unavailable');
    if (!resumed) {
      if (session) {
        this.sessions.delete(session.id);
        this.disposeSession(session);
      }
      session = {
        id: connection.deviceId,
        token: this.tokens.issue(connection.deviceId),
        outbox: new Outbox(),
        ack: 0,
        foreground: true,
        subscriptions: new Set(),
        requests: new Map(),
        uploads: new Map(),
        partialUploads: new Map(),
      };
      this.sessions.set(session.id, session);
    }
    if (!session) throw new Error('Session unavailable');
    if (session.timer) clearTimeout(session.timer);
    if (connection.timer) clearTimeout(connection.timer);
    connection.session = session;
    this.sendControl(connection, {
      type: 'welcome',
      version,
      features: FEATURES.filter((feature) => message.features.includes(feature)),
      token: session.token,
      resumed,
    });
    if (message.resume && !resumed) this.sendControl(connection, { type: 'resync' });
    if (!session.active) {
      session.active = connection;
      this.deliverReplay(session, connection, replay, message.resume?.seq ?? 0);
      this.connectionState(connection, 'active');
    } else if (connection.kind === 'direct' && session.active.kind === 'relay') {
      session.standby?.channel.close();
      session.standby = session.active;
      session.active = connection;
      this.connectionState(session.standby, 'standby');
      this.connectionState(connection, 'active');
      this.deliverReplay(session, connection, replay, message.resume?.seq ?? 0);
    } else {
      session.standby?.channel.close();
      session.standby = connection;
      this.connectionState(connection, 'standby');
    }
    this.updateSubscriptions();
    this.changed();
  }
  private deliverReplay(
    session: DeviceSession,
    connection: Connection,
    replay: SequencedMessage[] | undefined,
    afterSeq: number
  ): void {
    if (!replay) return;
    for (const event of replay) this.sendControl(connection, event);
    for (const request of session.requests.values()) {
      const seq = request.message?.seq ?? request.metadata?.seq;
      if (seq !== undefined && seq <= afterSeq) continue;
      if (request.streams?.size)
        for (const [streamId, data] of request.streams)
          connection.channel.sendBytes(streamId, data, true);
    }
  }
  private connectionState(connection: Connection, role: 'active' | 'standby'): void {
    this.sendControl(connection, {
      type: 'evt',
      event: 'connection.state',
      data: {
        role,
        transport: connection.kind,
        ...(connection.rtt !== undefined ? { rttMs: connection.rtt } : {}),
      },
    });
  }
  private promote(session: DeviceSession, connection: Connection): void {
    if (connection !== session.active && connection !== session.standby)
      throw new Error('Unknown standby');
    if (session.active === connection) return;
    const previous = session.active;
    session.active = connection;
    session.standby = previous;
    this.sendControl(connection, { type: 'standby.promote' });
    this.connectionState(connection, 'active');
    if (previous) this.connectionState(previous, 'standby');
    const replay = session.outbox.replay(session.ack);
    if (replay) {
      this.deliverReplay(session, connection, replay, session.ack);
    } else {
      session.outbox = new Outbox();
      session.outbox.setPace(session.foreground ? 'foreground' : 'background');
      session.ack = 0;
      for (const req of session.requests.values()) {
        req.streams?.clear();
        req.streamBytes = 0;
      }
      this.sendControl(connection, { type: 'resync' });
    }
    this.changed();
  }
  private disconnected(connection: Connection): void {
    if (connection.closed) return;
    connection.closed = true;
    this.connections.delete(connection);
    if (connection.timer) clearTimeout(connection.timer);
    if (this.pending?.connection === connection) this.pending = undefined;
    const session = connection.session;
    if (session && this.sessions.get(session.id) === session) {
      if (session.standby === connection) session.standby = undefined;
      if (session.active === connection) {
        session.active = undefined;
        if (session.standby && !session.standby.closed) this.promote(session, session.standby);
        else {
          session.timer = setTimeout(
            () => {
              if (this.sessions.get(session.id) !== session || session.active) return;
              this.sessions.delete(session.id);
              this.disposeSession(session);
              this.updateSubscriptions();
              this.changed();
            },
            session.foreground ? 60_000 : 300_000
          );
          session.timer.unref();
        }
      }
    }
    this.changed();
  }
  private upload(
    connection: Connection,
    streamId: number,
    bytes: Uint8Array,
    final: boolean
  ): void {
    const session = connection.session;
    if (
      !session ||
      session.active !== connection ||
      this.store.device(session.id)?.scope !== 'operate'
    )
      throw new Error('Upload forbidden');
    const before = session.partialUploads.get(streamId);
    if (session.uploads.has(streamId)) throw new Error('Duplicate upload');
    const size =
      [...session.uploads.values(), ...session.partialUploads.values()].reduce(
        (sum, data) => sum + data.length,
        0
      ) + bytes.length;
    if (
      size > 32 * 1024 * 1024 ||
      (!before && session.uploads.size + session.partialUploads.size >= 16)
    )
      throw new Error('Upload limit');
    const data = before ? Buffer.concat([before, bytes]) : Buffer.from(bytes);
    if (final) {
      session.partialUploads.delete(streamId);
      session.uploads.set(streamId, data);
    } else session.partialUploads.set(streamId, data);
  }
  private emit(session: DeviceSession, event: RpcEvent | RpcResponse): SequencedMessage {
    const message = session.outbox.enqueue(event);
    if (session.active) this.sendControl(session.active, message);
    return message;
  }
  private broadcast(event: string, data: unknown): void {
    for (const session of this.sessions.values())
      this.emit(session, { type: 'evt', event, data: json(data) });
  }
  private sendControl(connection: Connection, message: unknown): void {
    if (connection.closed) return;
    try {
      // The channel's high queue can overtake normal frames. Never split the
      // logical seq stream by size: a small reply must follow its catalog event.
      const sequenced = message !== null && typeof message === 'object' && 'seq' in message;
      connection.channel.sendJson(
        message,
        !sequenced && Buffer.byteLength(JSON.stringify(message)) <= 1024 ? 'high' : 'normal'
      );
    } catch {
      connection.channel.close();
    }
  }
  private disposeSession(session: DeviceSession): void {
    this.tokens.revoke(session.token);
    if (session.timer) clearTimeout(session.timer);
    session.active?.channel.close();
    session.standby?.channel.close();
    session.uploads.clear();
    session.partialUploads.clear();
    session.requests.clear();
    session.subscriptions.clear();
  }
  private updateSubscriptions(): void {
    this.options.onSubscriptions?.([
      ...new Set([...this.sessions.values()].flatMap((session) => [...session.subscriptions])),
    ]);
  }
}
