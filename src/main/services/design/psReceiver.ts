import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { toDesignSdkPath } from '@shared/design/paths';
import {
  buildPsHandoffDraft,
  buildPsHandoffFiles,
  isPsHandoffFileName,
  mergePsHandoffFiles,
  type ParsedPsHandoff,
  PS_HANDOFF_EXTENSION,
  PS_HANDOFF_MAX_BYTES,
  PS_HANDOFF_MAX_FILE_BYTES,
  PS_HANDOFF_RESOURCE_DIR,
  type PsBoardSpec,
  parsePsBoardSpec,
  parsePsHandoffArchive,
  parsePsHandoffManifest,
} from '@shared/design/psHandoff';
import type {
  DesignPsIncomingEvent,
  DesignPsRequest,
  DesignPsResponse,
  PsHandoffPackageSummary,
  PsReceiverStatus,
} from '@shared/types/design';
import { IPC_CHANNELS } from '@shared/types/ipc';
import { type BrowserWindow, dialog } from 'electron';
import { DesignServiceError, isErrno, tooLarge } from './errors';
import { readBounded } from './files';
import type { DesignProjectsService } from './projects';
import { checkedPath } from './security';

interface StagedPackage {
  owner: number;
  parsed: ParsedPsHandoff;
  summary: PsHandoffPackageSummary;
}

const MAX_STAGED_PACKAGES = 3;

function createPairingToken(): string {
  return `ck-${randomBytes(6).toString('hex')}`;
}

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function lanIpv4Addresses(): string[] {
  const result: string[] = [];
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const item of entries ?? []) {
      if (item.family !== 'IPv4' || item.internal) continue;
      if (!result.includes(item.address)) result.push(item.address);
    }
  }
  return result.sort();
}

function summarizePackage(
  packageId: string,
  parsed: ParsedPsHandoff,
  source: 'push' | 'file'
): PsHandoffPackageSummary {
  return {
    packageId,
    name: parsed.name,
    exportedAt: parsed.exportedAt,
    scale: parsed.scale,
    source,
    boards: parsed.boards.map(
      ({ id, title, width, height, x, y, textCount, boxCount, assetCount }) => ({
        id,
        title,
        width,
        height,
        x,
        y,
        textCount,
        boxCount,
        assetCount,
      })
    ),
    assetCount: parsed.assets.size,
  };
}

/**
 * Local controlled receiver for Photoshop UXP handoff packages (.psvet).
 * Only accepts authenticated static ZIP archives validated via parsePsHandoffArchive;
 * never writes to disk until the user explicitly confirms board selection in CodeKiln.
 */
export class DesignPsReceiverService {
  private owner: number | null = null;
  private server?: Server;
  private port: number | null = null;
  private preferredPort: number | null = null;
  private token: string | null = null;
  private allowLan = false;
  private uploading = false;
  private disposed = false;
  private lifecycle: Promise<void> = Promise.resolve();
  private readonly staged = new Map<string, StagedPackage>();

  constructor(
    private readonly send: (owner: number, channel: string, event: DesignPsIncomingEvent) => void,
    private readonly projects: DesignProjectsService
  ) {}

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.lifecycle.then(task, task);
    this.lifecycle = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private status(): PsReceiverStatus {
    if (!this.server || !this.port || !this.token) {
      return { running: false, port: null, token: null, allowLan: this.allowLan, urls: [] };
    }
    const urls = [`http://127.0.0.1:${this.port}`];
    if (this.allowLan) {
      for (const ip of lanIpv4Addresses()) urls.push(`http://${ip}:${this.port}`);
    }
    return {
      running: true,
      port: this.port,
      token: this.token,
      allowLan: this.allowLan,
      urls,
    };
  }

  private stage(
    owner: number,
    parsed: ParsedPsHandoff,
    source: 'push' | 'file'
  ): PsHandoffPackageSummary {
    const packageId = randomUUID();
    const summary = summarizePackage(packageId, parsed, source);
    this.staged.set(packageId, { owner, parsed, summary });
    while (this.staged.size > MAX_STAGED_PACKAGES) {
      const oldest = this.staged.keys().next().value;
      if (oldest) this.staged.delete(oldest);
      else break;
    }
    return summary;
  }

  private readBody(request: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const contentLength = Number(request.headers['content-length']);
      if (Number.isFinite(contentLength) && contentLength > PS_HANDOFF_MAX_BYTES) {
        reject(new DesignServiceError('TOO_LARGE', 'Photoshop package exceeds size limit'));
        return;
      }
      const chunks: Buffer[] = [];
      let received = 0;
      let settled = false;
      const done = (error?: unknown) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve(Buffer.concat(chunks));
      };
      request.on('data', (chunk: Buffer) => {
        if (settled) return;
        received += chunk.byteLength;
        if (received > PS_HANDOFF_MAX_BYTES) {
          request.destroy();
          done(new DesignServiceError('TOO_LARGE', 'Photoshop package exceeds size limit'));
          return;
        }
        chunks.push(chunk);
      });
      request.on('end', () => done());
      request.on('error', (error) => done(error));
      request.on('aborted', () => done(new DesignServiceError('ABORTED', 'Upload aborted')));
    });
  }

  private async stopServer(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.port = null;
    this.owner = null;
    if (!server) return;
    server.closeAllConnections();
    if (server.listening) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  private async startServer(owner: number, allowLan: boolean): Promise<PsReceiverStatus> {
    if (this.disposed) throw new DesignServiceError('ABORTED', 'Receiver is closed');
    if (this.server && this.allowLan === allowLan && this.owner === owner) {
      return this.status();
    }
    await this.stopServer();
    this.allowLan = allowLan;
    this.token = this.token ?? createPairingToken();
    this.owner = owner;
    const host = allowLan ? '0.0.0.0' : '127.0.0.1';

    const server = createServer((request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Referrer-Policy', 'no-referrer');
      const url = request.url?.split('?')[0] ?? '';

      // Block web-browser origins to prevent cross-site probing/CSRF against localhost.
      const origin = request.headers.origin;
      if (typeof origin === 'string' && /^https?:\/\//i.test(origin)) {
        response.writeHead(403, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ ok: false, error: 'Browser origin is not allowed' }));
        return;
      }

      if (request.method === 'GET' && url === '/health') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ ok: true, app: 'codekiln-ps-receiver', version: 1 }));
        return;
      }

      if (request.method !== 'POST' || url !== '/api/ps-handoff') {
        response.writeHead(404, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ ok: false, error: 'Not found' }));
        return;
      }

      const auth = request.headers.authorization;
      const expected = this.token ? `Bearer ${this.token}` : '';
      if (!expected || typeof auth !== 'string' || !constantTimeEquals(auth, expected)) {
        response.writeHead(401, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ ok: false, error: 'Invalid pairing token' }));
        return;
      }

      if (this.uploading) {
        response.writeHead(429, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ ok: false, error: 'Another upload is in progress' }));
        return;
      }

      this.uploading = true;
      void this.readBody(request)
        .then((body) => {
          const parsed = parsePsHandoffArchive(
            new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
          );
          const targetOwner = this.owner;
          if (targetOwner === null || this.disposed) {
            response.writeHead(503, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({ ok: false, error: 'Receiver unavailable' }));
            return;
          }
          const summary = this.stage(targetOwner, parsed, 'push');
          this.send(targetOwner, IPC_CHANNELS.DESIGN_PS_INCOMING, { package: summary });
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(
            JSON.stringify({
              ok: true,
              packageId: summary.packageId,
              name: summary.name,
              boardCount: summary.boards.length,
            })
          );
        })
        .catch((error: unknown) => {
          const isTooLarge = error instanceof DesignServiceError && error.code === 'TOO_LARGE';
          const statusCode = isTooLarge ? 413 : 400;
          const message = error instanceof Error ? error.message : 'Invalid Photoshop package';
          if (!response.headersSent) {
            response.writeHead(statusCode, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({ ok: false, error: message }));
          }
        })
        .finally(() => {
          this.uploading = false;
        });
    });
    this.server = server;

    const listenOn = (port: number) =>
      new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          server.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.off('error', onError);
          this.port = (server.address() as AddressInfo).port;
          this.preferredPort = this.port;
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, host);
      });

    if (this.preferredPort !== null) {
      try {
        await listenOn(this.preferredPort);
      } catch (error) {
        if (!isErrno(error, 'EADDRINUSE') && !isErrno(error, 'EACCES')) throw error;
        await listenOn(0);
      }
    } else {
      await listenOn(0);
    }

    return this.status();
  }

  async request(
    owner: number,
    request: DesignPsRequest,
    ownerWindow?: BrowserWindow | null
  ): Promise<DesignPsResponse> {
    switch (request.op) {
      case 'status':
        return this.serialize(async () => ({ ok: true as const, status: this.status() }));
      case 'start':
        return this.serialize(async () => ({
          ok: true as const,
          status: await this.startServer(owner, Boolean(request.allowLan)),
        }));
      case 'stop':
        return this.serialize(async () => {
          await this.stopServer();
          return { ok: true as const, status: this.status() };
        });
      case 'rotateToken':
        return this.serialize(async () => {
          this.token = createPairingToken();
          return { ok: true as const, status: this.status() };
        });
      case 'pickFile': {
        if (!ownerWindow) throw new DesignServiceError('FAILED', 'No owner window available');
        const picked = await dialog.showOpenDialog(ownerWindow, {
          title: 'Import Photoshop Vetta Package',
          filters: [{ name: 'Photoshop Vetta Package', extensions: [PS_HANDOFF_EXTENSION] }],
          properties: ['openFile'],
        });
        if (picked.canceled || !picked.filePaths[0]) return { ok: true, cancelled: true };
        const filePath = picked.filePaths[0];
        if (!isPsHandoffFileName(filePath))
          throw new DesignServiceError(
            'INVALID_ARGUMENT',
            `Only .${PS_HANDOFF_EXTENSION} files are supported`
          );
        const bytes = await readBounded(filePath, PS_HANDOFF_MAX_BYTES);
        const parsed = parsePsHandoffArchive(
          new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        );
        return { ok: true, package: this.stage(owner, parsed, 'file') };
      }
      case 'loadBuffer': {
        if (!isPsHandoffFileName(request.fileName))
          throw new DesignServiceError(
            'INVALID_ARGUMENT',
            `Only .${PS_HANDOFF_EXTENSION} files are supported`
          );
        const bytes = Buffer.from(request.data, 'base64');
        if (bytes.byteLength > PS_HANDOFF_MAX_BYTES) tooLarge();
        const parsed = parsePsHandoffArchive(
          new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        );
        return { ok: true, package: this.stage(owner, parsed, 'file') };
      }
      case 'preview': {
        const entry = this.staged.get(request.packageId);
        if (!entry || entry.owner !== owner)
          throw new DesignServiceError('NOT_FOUND', 'Photoshop handoff package not found');
        const bytes = entry.parsed.previews.get(request.boardId);
        const mime = entry.parsed.previewMimes.get(request.boardId);
        if (!bytes || !mime)
          throw new DesignServiceError('NOT_FOUND', 'Artboard preview not found');
        return {
          ok: true,
          dataUrl: `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`,
        };
      }
      case 'discard': {
        const entry = this.staged.get(request.packageId);
        if (entry && entry.owner === owner) this.staged.delete(request.packageId);
        return { ok: true, discarded: true };
      }
      case 'commit': {
        const entry = this.staged.get(request.packageId);
        if (!entry || entry.owner !== owner)
          throw new DesignServiceError('NOT_FOUND', 'Photoshop handoff package not found');

        if (request.targetProjectId) {
          const existingProject = this.projects.resolveProject(request.targetProjectId);
          if (!existingProject)
            throw new DesignServiceError('NOT_FOUND', 'Local project is unavailable');
          const projectRoot = existingProject.path;

          let existingManifestBytes: Buffer | null = null;
          try {
            const manifestTarget = await checkedPath(
              projectRoot,
              `${PS_HANDOFF_RESOURCE_DIR}/manifest.json`
            );
            existingManifestBytes = await readBounded(manifestTarget, PS_HANDOFF_MAX_FILE_BYTES);
          } catch (error) {
            if (!isErrno(error, 'ENOENT')) throw error;
          }

          if (existingManifestBytes) {
            const existingManifest = parsePsHandoffManifest(
              new Uint8Array(
                existingManifestBytes.buffer,
                existingManifestBytes.byteOffset,
                existingManifestBytes.byteLength
              )
            );
            const existingSpecs = new Map<string, PsBoardSpec>();
            for (const board of existingManifest.boards) {
              try {
                const specTarget = await checkedPath(
                  projectRoot,
                  `${PS_HANDOFF_RESOURCE_DIR}/${board.spec}`
                );
                const specBytes = await readBounded(specTarget, PS_HANDOFF_MAX_FILE_BYTES);
                existingSpecs.set(
                  board.id,
                  parsePsBoardSpec(
                    new Uint8Array(specBytes.buffer, specBytes.byteOffset, specBytes.byteLength),
                    board,
                    existingManifest.assets
                  )
                );
              } catch {
                // Skip unreadable specs; merge keeps existing assets intact when a spec is missing.
              }
            }
            const merged = mergePsHandoffFiles(
              { manifest: existingManifest, specs: existingSpecs },
              entry.parsed,
              request.boardIds,
              { ...(request.scale ? { scale: request.scale } : {}) }
            );
            let assetCount = 0;
            for (const [relPath, bytes] of merged.files.entries()) {
              const targetRel = `${PS_HANDOFF_RESOURCE_DIR}/${relPath}`;
              const target = await checkedPath(projectRoot, targetRel, true);
              await mkdir(path.dirname(target), { recursive: true });
              await writeFile(target, bytes);
              if (relPath.startsWith('assets/')) assetCount++;
            }
            this.staged.delete(request.packageId);
            const draft = buildPsHandoffDraft(
              existingManifest.name || request.projectName,
              merged.boards,
              merged.scale,
              request.locale ?? 'zh'
            );
            return {
              ok: true,
              projectId: existingProject.projectId,
              cwd: toDesignSdkPath(projectRoot),
              resourcesDir: PS_HANDOFF_RESOURCE_DIR,
              draft,
              boardCount: merged.boards.length,
              assetCount,
              updated: true,
              replacedBoardCount: merged.replacedBoardCount,
              addedBoardCount: merged.addedBoardCount,
            };
          }

          const built = buildPsHandoffFiles(entry.parsed, request.boardIds, {
            ...(request.scale ? { scale: request.scale } : {}),
          });
          let assetCount = 0;
          for (const [relPath, bytes] of built.files.entries()) {
            const targetRel = `${PS_HANDOFF_RESOURCE_DIR}/${relPath}`;
            const target = await checkedPath(projectRoot, targetRel, 'createOnly');
            await mkdir(path.dirname(target), { recursive: true });
            await writeFile(target, bytes, { flag: 'wx' });
            if (relPath.startsWith('assets/')) assetCount++;
          }
          this.staged.delete(request.packageId);
          const draft = buildPsHandoffDraft(
            request.projectName,
            built.boards,
            built.scale,
            request.locale ?? 'zh'
          );
          return {
            ok: true,
            projectId: existingProject.projectId,
            cwd: toDesignSdkPath(projectRoot),
            resourcesDir: PS_HANDOFF_RESOURCE_DIR,
            draft,
            boardCount: built.boards.length,
            assetCount,
            updated: false,
          };
        }

        const built = buildPsHandoffFiles(entry.parsed, request.boardIds, {
          ...(request.scale ? { scale: request.scale } : {}),
        });
        const created = await this.projects.request({ op: 'create', name: request.projectName });
        if (!created.ok || !('project' in created)) {
          throw new DesignServiceError(
            created.ok ? 'FAILED' : created.code,
            created.ok ? 'Could not create design project' : created.error
          );
        }
        const projectRoot = created.project.path;
        let assetCount = 0;
        for (const [relPath, bytes] of built.files.entries()) {
          const targetRel = `${PS_HANDOFF_RESOURCE_DIR}/${relPath}`;
          const target = await checkedPath(projectRoot, targetRel, 'createOnly');
          await mkdir(path.dirname(target), { recursive: true });
          await writeFile(target, bytes, { flag: 'wx' });
          if (relPath.startsWith('assets/')) assetCount++;
        }
        this.staged.delete(request.packageId);
        const draft = buildPsHandoffDraft(
          request.projectName,
          built.boards,
          built.scale,
          request.locale ?? 'zh'
        );
        return {
          ok: true,
          projectId: created.project.projectId,
          cwd: toDesignSdkPath(projectRoot),
          resourcesDir: PS_HANDOFF_RESOURCE_DIR,
          draft,
          boardCount: built.boards.length,
          assetCount,
        };
      }
    }
  }

  releaseOwner(owner: number): void {
    for (const [id, entry] of this.staged) {
      if (entry.owner === owner) this.staged.delete(id);
    }
    void this.serialize(async () => {
      if (this.owner === owner) {
        await this.stopServer();
      }
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.staged.clear();
    await this.serialize(() => this.stopServer());
  }
}
