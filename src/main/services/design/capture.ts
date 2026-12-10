import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { DesignCaptureRequest, DesignCaptureResponse } from '@shared/types/design';
import { BrowserWindow, nativeImage, screen, session } from 'electron';
import { captureGeometry, captureNativeScale } from './captureGeometry';
import {
  encodeCapturedImage,
  encodeCapturedPng,
  jpegWidth,
  prefersNativeCapture,
} from './captureImage';
import { DesignServiceError, record } from './errors';
import { capturePath, parseCapture } from './parsers';
import { encodeOpaqueBgraToPng } from './pngEncode';
import { PngEncodeClient } from './pngEncodeClient';

type Offscreen = Extract<DesignCaptureRequest, { op: 'offscreen' }>;
interface CaptureSession {
  owner: number;
  key: string;
  win: BrowserWindow;
  chain: Promise<unknown>;
  loaded: string | null;
  origin: string;
  idle?: NodeJS.Timeout;
  queued: number;
  zoom?: number;
  nativeScale?: number;
  cdpScale?: number;
}
export class DesignCaptureService {
  private readonly sessions = new Map<string, CaptureSession>();
  private readonly closed = new Set<number>();
  private disposed = false;
  private readonly pngEncoder = new PngEncodeClient();
  private bitmapIsBgra?: boolean;
  constructor(private readonly engine: (owner: number, id: string) => { port: number } | null) {}
  private destroy(s: CaptureSession): void {
    if (s.idle) clearTimeout(s.idle);
    if (this.sessions.get(s.key) === s) this.sessions.delete(s.key);
    if (!s.win.isDestroyed()) s.win.destroy();
  }
  private create(
    owner: number,
    key: string,
    request: Offscreen,
    origin: string,
    reuse?: CaptureSession
  ): CaptureSession {
    if (this.sessions.size >= 4) {
      const idle = [...this.sessions.values()].find((s) => !s.queued);
      if (idle) this.destroy(idle);
      else throw new DesignServiceError('FAILED', 'At most 4 design capture sessions can run');
    }
    const isolated = session.fromPartition(`design-capture-${randomUUID()}`, { cache: false });
    isolated.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);
    const win = new BrowserWindow({
      show: false,
      frame: false,
      width: request.width,
      height: request.height,
      useContentSize: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        offscreen: true,
        session: isolated,
      },
    });
    // This dedicated screenshot window has no paint consumer and no interactive UI.
    win.webContents.stopPainting();
    win.webContents.on('dom-ready', () => {
      if (!win.isDestroyed())
        void win.webContents
          .executeJavaScript('document.documentElement.inert = true')
          .catch(() => undefined);
    });
    const s: CaptureSession = reuse ?? {
      owner,
      key,
      win,
      chain: Promise.resolve(),
      loaded: null,
      origin,
      queued: 0,
    };
    if (reuse) Object.assign(s, { win, loaded: null, origin, zoom: undefined, idle: undefined });
    const allowed = (raw: string) => {
      try {
        return new URL(raw).origin === s.origin;
      } catch {
        return false;
      }
    };
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
      if (!allowed(url)) event.preventDefault();
    });
    win.webContents.on('will-frame-navigate', (event) => {
      if (!allowed(event.url)) event.preventDefault();
    });
    win.webContents.on('will-redirect', (event, url) => {
      if (!allowed(url)) event.preventDefault();
    });
    // Block cross-origin document requests as well: loadURL itself bypasses will-navigate.
    isolated.webRequest.onBeforeRequest((details, callback) =>
      callback({
        cancel:
          (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame') &&
          !allowed(details.url),
      })
    );
    isolated.on('will-download', (event) => event.preventDefault());
    win.webContents.on('render-process-gone', () => {
      if (s.win === win) this.destroy(s);
    });
    this.sessions.set(key, s);
    return s;
  }
  async request(owner: number, request: DesignCaptureRequest): Promise<DesignCaptureResponse> {
    const validated = parseCapture(request);
    if (!validated) throw new DesignServiceError('INVALID_ARGUMENT', 'Invalid capture request');
    request = validated;
    if (request.op === 'release') {
      const s = this.sessions.get(`${owner}:${request.sessionKey}`);
      if (s) this.destroy(s);
      return { ok: true };
    }
    if (this.disposed || this.closed.has(owner))
      throw new DesignServiceError('ABORTED', 'Design owner closed');
    const registered = this.engine(owner, request.engineId);
    if (!registered || !capturePath(request.path))
      throw new DesignServiceError(
        'PERMISSION_DENIED',
        'Capture requires a registered design engine'
      );
    const origin = `http://127.0.0.1:${registered.port}`;
    const key = `${owner}:${request.sessionKey ?? randomUUID()}`;
    let s = this.sessions.get(key);
    if (s?.win.isDestroyed()) {
      this.destroy(s);
      s = undefined;
    }
    s ??= this.create(owner, key, request, origin);
    if (s.idle) clearTimeout(s.idle);
    s.queued++;
    const entry = s;
    const next = s.chain.catch(() => {}).then(() => this.perform(entry, request));
    s.chain = next;
    try {
      return await next;
    } catch (error) {
      this.destroy(entry);
      throw error;
    } finally {
      entry.queued--;
      if (!request.sessionKey) this.destroy(entry);
      else if (!entry.win.isDestroyed() && !entry.queued) {
        entry.idle = setTimeout(() => this.destroy(entry), 60000);
        entry.idle.unref();
      }
    }
  }
  private async perform(s: CaptureSession, request: Offscreen): Promise<DesignCaptureResponse> {
    const registered = this.engine(s.owner, request.engineId);
    if (!registered || s.win.isDestroyed())
      throw new DesignServiceError('PERMISSION_DENIED', 'Design engine or capture session closed');
    const origin = `http://127.0.0.1:${registered.port}`;
    const url = `${origin}${request.path}`;
    const deadline = Date.now() + (request.timeoutMs ?? 20000);
    const bounded = <T>(promise: Promise<T>, end = deadline): Promise<T> =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new DesignServiceError('TIMEOUT', 'Design capture timed out')),
          Math.max(0, end - Date.now())
        );
        timer.unref();
        promise.then(
          (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          (error) => {
            clearTimeout(timer);
            reject(error);
          }
        );
      });
    const format = request.format ?? 'jpeg';
    const nativeCapture = format === 'png' || prefersNativeCapture();
    const displayScale = screen.getPrimaryDisplay().scaleFactor || 1;
    const pixelRatio = request.pixelRatio ?? displayScale;
    let geometry = captureGeometry(
      request.width,
      request.height,
      (nativeCapture ? s.nativeScale : s.cdpScale) ?? displayScale,
      pixelRatio,
      request.exactPixelRatio
    );
    // Changing page scale can reuse stale font glyphs. Recreate rather than parking extra
    // renderers: the existing global four-window bound remains authoritative.
    if (s.zoom !== undefined && Math.abs(geometry.zoom / s.zoom - 1) > 0.05) {
      this.destroy(s);
      this.create(s.owner, s.key, request, origin, s);
    }
    const win = s.win;
    const contents = win.webContents;
    win.setContentSize(geometry.width, geometry.height);
    s.origin = origin;
    if (s.loaded !== url) {
      s.loaded = null;
      const zoomAtCommit = () => contents.setZoomFactor(geometry.zoom);
      contents.once('did-navigate', zoomAtCommit);
      try {
        await bounded(win.loadURL(url));
      } finally {
        if (!win.isDestroyed()) contents.removeListener('did-navigate', zoomAtCommit);
      }
      s.loaded = url;
    }
    contents.setZoomFactor(geometry.zoom);
    // CDP follows page DPR, but capturePage's NativeImage backing can still use the
    // primary display scale. Never feed a DOM measurement into the native backend.
    if (!nativeCapture)
      try {
        const zoom = contents.getZoomFactor();
        const dpr: unknown = await bounded(
          contents.executeJavaScript('Number(window.devicePixelRatio)'),
          Math.min(deadline, Date.now() + 500)
        );
        const nativeScale = captureNativeScale(dpr, zoom);
        if (nativeScale !== undefined) {
          s.cdpScale = nativeScale;
          geometry = captureGeometry(
            request.width,
            request.height,
            nativeScale,
            pixelRatio,
            request.exactPixelRatio
          );
          win.setContentSize(geometry.width, geometry.height);
          contents.setZoomFactor(geometry.zoom);
        }
      } catch {
        // Old behavior is safer than guessing when DPR evaluation is unavailable.
      }
    s.zoom = geometry.zoom;
    // Never attach before the first dom-ready (pairPreviewBrowser's Electron crash guard).
    // Native bitmap capture needs no debugger at all.
    if (!nativeCapture) {
      if (!contents.debugger.isAttached()) contents.debugger.attach('1.3');
      await bounded(contents.debugger.sendCommand('Page.enable'));
    }
    if (request.prepareScript)
      await bounded(contents.executeJavaScript(request.prepareScript, true));
    if (request.readyExpression) {
      const script = `(()=>{try{return !!(${request.readyExpression})}catch{return false}})()`;
      while (!(await bounded(contents.executeJavaScript(script, true)))) await bounded(delay(100));
    }
    if (request.settleMs) await bounded(delay(request.settleMs));
    let data: string;
    let imageWidth: number;
    if (nativeCapture) {
      const image = await bounded(contents.capturePage());
      if (format === 'png') {
        const encoded = await bounded(
          encodeCapturedPng(image, this.pngEncoder, () => {
            if (this.bitmapIsBgra === undefined) {
              const back = nativeImage
                .createFromBuffer(encodeOpaqueBgraToPng(Uint8Array.of(0, 0, 255, 255), 1, 1))
                .toBitmap();
              this.bitmapIsBgra = back[0] === 0 && back[2] === 255;
            }
            return this.bitmapIsBgra;
          })
        );
        data = encoded.data;
        imageWidth = encoded.width;
      } else {
        data = encodeCapturedImage(image, format, request.quality);
        imageWidth = image.getSize(Math.max(1, ...image.getScaleFactors())).width;
      }
    } else {
      const screenshot: unknown = await bounded(
        contents.debugger.sendCommand('Page.captureScreenshot', {
          format,
          ...(format === 'jpeg'
            ? { quality: Math.max(1, Math.round((request.quality ?? 0.92) * 100)) }
            : {}),
          captureBeyondViewport: false,
          fromSurface: true,
        })
      );
      if (!record(screenshot) || typeof screenshot.data !== 'string' || !screenshot.data.length)
        throw new DesignServiceError('FAILED', 'Capture returned no image');
      data = screenshot.data;
      imageWidth = jpegWidth(Buffer.from(data, 'base64'));
    }
    const scaleFactor = imageWidth / request.width;
    if (!Number.isFinite(scaleFactor) || scaleFactor <= 0)
      throw new DesignServiceError('FAILED', 'Capture returned invalid image size');
    // Learn only from this backend's physical output, for subsequent native captures.
    // The current image and scaleFactor always describe actual pixels, never DOM DPR.
    if (nativeCapture)
      s.nativeScale = captureNativeScale(imageWidth, geometry.width) ?? s.nativeScale;
    // Probe may reset a tall frame's last tile: pixels must already be safely captured.
    let probe: unknown;
    if (request.probeScript) {
      try {
        const raw: unknown = await bounded(
          contents.executeJavaScript(
            `(()=>{try{return JSON.stringify((${request.probeScript}))??null}catch{return null}})()`,
            true
          ),
          Date.now() + 2000
        );
        if (typeof raw === 'string') probe = JSON.parse(raw);
      } catch {
        // Optional JSON probe never discards a completed image. A timed-out renderer is not reusable.
        this.destroy(s);
      }
    }
    return {
      ok: true,
      dataUrl: `data:image/${format};base64,${data}`,
      scaleFactor,
      ...(probe === undefined ? {} : { probe }),
    };
  }
  releaseOwner(owner: number): void {
    this.closed.add(owner);
    for (const s of [...this.sessions.values()]) if (s.owner === owner) this.destroy(s);
  }
  dispose(): void {
    this.disposed = true;
    for (const s of [...this.sessions.values()]) this.destroy(s);
    this.pngEncoder.dispose();
  }
}
