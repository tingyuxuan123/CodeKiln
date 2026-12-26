import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { moonvyFrame } from '@shared/design/moonvyLayers';
import type { DesignMoonvyRequest, DesignMoonvyResponse, MoonvyBoard } from '@shared/types/design';
import { WebContentsView } from 'electron';
import { browserHost } from '../browserHost';
import { isPublicAddress } from '../extensionPlugins/download';
import { DesignServiceError, tooLarge } from './errors';
import {
  downloadMoonvyBoards,
  MoonvyDownloadError,
  moonvyPageScript,
  readMoonvyProject,
} from './moonvy';

type ReadRequest = Exclude<DesignMoonvyRequest, { op: 'cancel' }>;

/** A disposable, unprivileged guest. Never navigate an existing conversation's browser tab. */
async function readFolder(request: ReadRequest, signal: AbortSignal) {
  signal.throwIfAborted();
  const view = new WebContentsView({
    webPreferences: {
      session: browserHost.getSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  const wc = view.webContents;
  view.setBounds({ x: 0, y: 0, width: 1440, height: 960 });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event) => event.preventDefault());
  wc.on('will-redirect', (event) => event.preventDefault());
  const close = () => {
    if (!wc.isDestroyed()) wc.close();
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    await wc.loadURL(request.url);
    const ids = request.op === 'convert' ? request.ids : [];
    const script = moonvyPageScript(request.url, ids);
    // Wait for Moonvy's own async folder hydration, not just Chromium's load event.
    for (let attempt = 0; attempt < 60; attempt++) {
      if (wc.getURL().split(/[?#]/)[0].replace(/\/$/, '') !== request.url) break;
      const raw: unknown = await wc.executeJavaScript(script);
      signal.throwIfAborted();
      if (raw !== null && wc.getURL().split(/[?#]/)[0].replace(/\/$/, '') === request.url)
        return readMoonvyProject(raw, ids);
      await delay(250, undefined, { signal });
    }
    throw new DesignServiceError('NOT_FOUND', 'Moonvy folder unavailable');
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}

function boardFingerprint(board: {
  image: string;
  width: number;
  height: number;
  title: string;
  updatedAt?: string;
}): string {
  return createHash('sha256')
    .update(
      `${board.image}\0${board.width}x${board.height}\0${board.title}\0${board.updatedAt ?? ''}`
    )
    .digest('hex')
    .slice(0, 16);
}

export async function requestMoonvy(
  request: ReadRequest,
  owner: AbortSignal
): Promise<DesignMoonvyResponse> {
  const signal = AbortSignal.any([
    owner,
    AbortSignal.timeout(request.op === 'scan' ? 30000 : 240000),
  ]);
  try {
    const { name, boards } = await readFolder(request, signal);
    const fingerprints = new Map(boards.map((board) => [board.id, boardFingerprint(board)]));
    if (request.op === 'scan') {
      return {
        ok: true,
        name,
        boards: boards.map(
          ({ id, title, width, height, x, y }): MoonvyBoard => ({
            id,
            title,
            width,
            height,
            x,
            y,
            fingerprint: fingerprints.get(id),
          })
        ),
      };
    }
    // Use Chromium's proxy, DNS and connection pool just like Moonvy itself. The downloader
    // accepts only the fixed HTTPS file origin, never a caller-provided host or redirect.
    const guest = browserHost.getSession();
    const local = await downloadMoonvyBoards(boards, signal, async (url, init) => {
      const { endpoints } = await guest.resolveHost('fs.moonvy.com');
      if (!endpoints.length || endpoints.some(({ address }) => !isPublicAddress(address)))
        throw new DesignServiceError('HOST_NOT_ALLOWED', 'Invalid Moonvy file host');
      init.signal?.throwIfAborted();
      return guest.fetch(url, { ...init, bypassCustomProtocolHandlers: true });
    });
    let bytes = 0;
    const frames = local.boards.map(({ id, title, width, height, x, y, ...input }) => {
      signal.throwIfAborted();
      const converted = moonvyFrame({ title, width, height, ...input });
      bytes += Buffer.byteLength(converted.source);
      if (bytes > 12 * 1024 * 1024) tooLarge();
      const fingerprint = fingerprints.get(id);
      return {
        id,
        title,
        width,
        height,
        x,
        y,
        ...(fingerprint ? { fingerprint } : {}),
        ...converted,
      };
    });
    return { ok: true, name, frames, assets: local.assets };
  } catch (error) {
    // Do not expose signed/private resource URLs or page errors to the workbench.
    const code = owner.aborted
      ? 'ABORTED'
      : signal.aborted
        ? 'TIMEOUT'
        : error instanceof DesignServiceError
          ? error.code
          : 'FAILED';
    return {
      ok: false,
      code,
      error: 'Could not read Moonvy artboards',
      ...(error instanceof MoonvyDownloadError ? { boardId: error.boardId } : {}),
    };
  }
}
