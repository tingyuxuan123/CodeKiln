import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  created: vi.fn(),
  calls: [] as string[],
  navigation: vi.fn(),
  native: vi.fn(() => false),
  displayScale: 1,
  hangCapture: false,
  hangProbe: false,
  actualNativeScale: undefined as number | undefined,
  backingScale: undefined as number | undefined,
  dimensions: [] as number[][],
  hangCalibration: false,
}));
vi.mock('./captureImage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./captureImage')>()),
  prefersNativeCapture: mock.native,
}));
vi.mock('electron', () => {
  class FakeWindow {
    private destroyed = false;
    private zoom = 1;
    private width = 100;
    private height = 100;
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler: vi.fn(),
      setZoomFactor: vi.fn((zoom: number) => {
        this.zoom = zoom;
      }),
      getZoomFactor: () => this.zoom,
      stopPainting: vi.fn(),
      capturePage: vi.fn(async () => {
        mock.calls.push('capturePage');
        const scale = mock.backingScale ?? mock.actualNativeScale;
        const size =
          scale === undefined
            ? { width: 100, height: 100 }
            : {
                width: Math.round(this.width * scale),
                height: Math.round(this.height * scale),
              };
        mock.dimensions.push([size.width, size.height]);
        return {
          isEmpty: () => false,
          getScaleFactors: () => [1],
          getSize: () => size,
          toBitmap: () => Buffer.alloc(40000, 255),
          toPNG: () => Buffer.from('native'),
          toJPEG: () => Buffer.from('native-jpeg'),
        };
      }),
      executeJavaScript: vi.fn(async (script: string) => {
        if (script === 'Number(window.devicePixelRatio)') {
          if (mock.hangCalibration) return new Promise(() => {});
          return mock.actualNativeScale === undefined
            ? undefined
            : mock.actualNativeScale * this.zoom;
        }
        mock.calls.push(script);
        if (mock.hangProbe && script.includes('JSON.stringify')) return new Promise(() => {});
        if (script === 'bad-probe') throw new Error('bad');
        return true;
      }),
      debugger: {
        isAttached: () => true,
        attach: vi.fn(),
        sendCommand: vi.fn(async (method: string) => {
          if (method === 'Page.captureScreenshot') {
            mock.calls.push('capture');
            if (mock.hangCapture) return new Promise(() => {});
            await new Promise((resolve) => setTimeout(resolve, 5));
            const jpeg = Buffer.from([255, 216, 255, 192, 0, 7, 8, 0, 100, 0, 100]);
            if (mock.actualNativeScale !== undefined) {
              jpeg.writeUInt16BE(Math.round(this.width * mock.actualNativeScale), 9);
              jpeg.writeUInt16BE(Math.round(this.height * mock.actualNativeScale), 7);
            }
            mock.dimensions.push([jpeg.readUInt16BE(9), jpeg.readUInt16BE(7)]);
            return { data: jpeg.toString('base64') };
          }
          return {};
        }),
      },
    });
    constructor(options: unknown) {
      mock.created(this, options);
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
    }
    setContentSize = vi.fn((width: number, height: number) => {
      this.width = width;
      this.height = height;
    });
    async loadURL(url: string) {
      mock.calls.push(url);
    }
  }
  return {
    BrowserWindow: FakeWindow,
    // Deliberate channel mismatch exercises native PNG fallback without launching a real worker.
    nativeImage: { createFromBuffer: () => ({ toBitmap: () => Buffer.from([255, 0, 0, 255]) }) },
    screen: { getPrimaryDisplay: () => ({ scaleFactor: mock.displayScale }) },
    session: {
      fromPartition: () => ({
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        webRequest: { onBeforeRequest: mock.navigation },
        on: vi.fn(),
      }),
    },
  };
});

import { DesignCaptureService } from './capture';

it('takes the screenshot before the JSON probe can reset the page', async () => {
  const service = new DesignCaptureService(() => ({ port: 12345 }));
  try {
    await service.request(1, {
      op: 'offscreen',
      engineId: 'engine',
      path: '/',
      width: 100,
      height: 100,
      probeScript: 'resetAfterCapture()',
    });
    expect(mock.calls.findIndex((s) => s.includes('resetAfterCapture'))).toBeGreaterThan(
      mock.calls.indexOf('capture')
    );
  } finally {
    service.dispose();
  }
});

it('rejects direct service calls bypassing parser validation', async () => {
  const service = new DesignCaptureService(() => ({ port: 12345 }));
  try {
    await expect(
      service.request(1, {
        op: 'offscreen',
        engineId: 'engine',
        path: '/',
        width: 0,
        height: 100,
      })
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(mock.created).not.toHaveBeenCalled();
  } finally {
    service.dispose();
  }
});

afterEach(() => {
  mock.calls.length = 0;
  vi.clearAllMocks();
  mock.native.mockReturnValue(false);
  mock.displayScale = 1;
  mock.hangCapture = false;
  mock.hangProbe = false;
  mock.actualNativeScale = undefined;
  mock.backingScale = undefined;
  mock.dimensions.length = 0;
  mock.hangCalibration = false;
});

it.each([{ format: 'jpeg', native: false }] as const)(
  'calibrates native scale 1 at provisional zoom .5 before prepare and $format (native=$native)',
  async ({ format, native }) => {
    mock.displayScale = 2;
    mock.actualNativeScale = 1;
    mock.native.mockReturnValue(native);
    const service = new DesignCaptureService(() => ({ port: 12345 }));
    const base = {
      op: 'offscreen',
      engineId: 'engine',
      path: '/',
      width: 720,
      height: 480,
      sessionKey: 'calibration',
      exactPixelRatio: true,
      format,
    } as const;
    try {
      expect(
        await service.request(1, { ...base, pixelRatio: 1, prepareScript: 'prepare-calibrated' })
      ).toMatchObject({ ok: true, scaleFactor: 1 });
      const win = mock.created.mock.calls[0][0];
      expect(win.setContentSize.mock.calls[0]).toEqual([360, 240]);
      expect(win.setContentSize).toHaveBeenLastCalledWith(720, 480);
      expect(win.webContents.setZoomFactor).toHaveBeenLastCalledWith(1);
      const scripts = win.webContents.executeJavaScript.mock.calls.map(
        ([script]: [string]) => script
      );
      expect(scripts.indexOf('Number(window.devicePixelRatio)')).toBeLessThan(
        scripts.indexOf('prepare-calibrated')
      );
      expect(win.setContentSize.mock.invocationCallOrder.at(-1)).toBeLessThan(
        win.webContents.executeJavaScript.mock.invocationCallOrder[
          scripts.indexOf('prepare-calibrated')
        ]
      );
      expect(mock.calls.includes('capture')).toBe(true);
      expect(await service.request(1, { ...base, pixelRatio: 1 })).toMatchObject({
        scaleFactor: 1,
      });
      expect(mock.created).toHaveBeenCalledOnce();
      expect(await service.request(1, { ...base, pixelRatio: 2 })).toMatchObject({
        scaleFactor: 2,
      });
      expect(mock.created).toHaveBeenCalledTimes(2);
      expect(win.isDestroyed()).toBe(true);
      expect(mock.created.mock.calls.filter(([entry]) => !entry.isDestroyed())).toHaveLength(1);
    } finally {
      service.dispose();
    }
  }
);

it.each([false, true])(
  'separates CDP DPR 1 from native backing 2 in one delivery slot (Windows=%s)',
  async (windows) => {
    mock.displayScale = 2;
    mock.actualNativeScale = 1;
    mock.backingScale = 2;
    mock.native.mockReturnValue(windows);
    const service = new DesignCaptureService(() => ({ port: 12345 }));
    try {
      for (const [format, pixelRatio] of [
        ['jpeg', 1],
        ['png', 1],
        ['jpeg', 2],
        ['png', 2],
        ['jpeg', 1],
        ['png', 1],
      ] as const) {
        const dprReads = () =>
          mock.created.mock.calls
            .flatMap(([win]) => win.webContents.executeJavaScript.mock.calls)
            .filter(([script]) => script === 'Number(window.devicePixelRatio)').length;
        const before = dprReads();
        const result = await service.request(1, {
          op: 'offscreen',
          engineId: 'engine',
          path: '/',
          width: 600,
          height: 400,
          sessionKey: 'delivery',
          exactPixelRatio: true,
          pixelRatio,
          format,
        });
        expect(result).toMatchObject({ ok: true, scaleFactor: pixelRatio });
        expect(mock.dimensions.at(-1)).toEqual([600 * pixelRatio, 400 * pixelRatio]);
        const win = mock.created.mock.calls.at(-1)?.[0];
        const backendScale = format === 'png' || windows ? 2 : 1;
        const contentWidth = (600 * pixelRatio) / backendScale;
        expect(win.setContentSize).toHaveBeenLastCalledWith(
          contentWidth,
          (400 * pixelRatio) / backendScale
        );
        expect(win.webContents.getZoomFactor()).toBe(pixelRatio / backendScale);
        expect(contentWidth / win.webContents.getZoomFactor()).toBe(600);
        if (format === 'png' || windows) expect(dprReads()).toBe(before);
        expect(mock.created.mock.calls.filter(([entry]) => !entry.isDestroyed())).toHaveLength(1);
      }
      // Small/default captures retain the display's expected 2x rather than offscreen DOM 1x.
      for (const format of ['jpeg', 'png'] as const) {
        expect(
          await service.request(1, {
            op: 'offscreen',
            engineId: 'engine',
            path: '/',
            width: 600,
            height: 400,
            sessionKey: 'delivery',
            format,
          })
        ).toMatchObject({ scaleFactor: 2 });
      }
    } finally {
      service.dispose();
    }
  }
);

it('calibration has a small bounded budget and invalid or unavailable DPR retains the estimate', async () => {
  vi.useFakeTimers();
  mock.displayScale = 2;
  mock.hangCalibration = true;
  const service = new DesignCaptureService(() => ({ port: 12345 }));
  try {
    const result = service.request(1, {
      op: 'offscreen',
      engineId: 'engine',
      path: '/',
      width: 720,
      height: 480,
      pixelRatio: 1,
      exactPixelRatio: true,
      sessionKey: 'k',
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(await result).toMatchObject({ ok: true });
    const win = mock.created.mock.calls[0][0];
    expect(win.webContents.setZoomFactor).toHaveBeenLastCalledWith(0.5);
    expect(win.isDestroyed()).toBe(false);
  } finally {
    service.dispose();
    vi.useRealTimers();
  }
});

it('only screenshot windows stop painting and become inert on each dom-ready', async () => {
  const service = new DesignCaptureService(() => ({ port: 12345 }));
  try {
    await service.request(1, {
      op: 'offscreen',
      engineId: 'engine',
      path: '/',
      width: 100,
      height: 100,
      sessionKey: 'k',
    });
    const [win, options] = mock.created.mock.calls[0];
    expect(options.webPreferences.offscreen).toBe(true);
    expect(win.webContents.stopPainting).toHaveBeenCalledOnce();
    win.webContents.emit('dom-ready');
    win.webContents.emit('dom-ready');
    expect(mock.calls.filter((s) => s === 'document.documentElement.inert = true')).toHaveLength(2);
  } finally {
    service.dispose();
  }
});

it('keeps exact CSS width and recreates a session on significant zoom changes', async () => {
  mock.displayScale = 2;
  const service = new DesignCaptureService(() => ({ port: 12345 }));
  const base = {
    op: 'offscreen',
    engineId: 'engine',
    path: '/',
    width: 391,
    height: 844,
    sessionKey: 'k',
  } as const;
  try {
    await service.request(1, { ...base, pixelRatio: 1, exactPixelRatio: true });
    const first = mock.created.mock.calls[0][0];
    expect(first.webContents.setZoomFactor).toHaveBeenLastCalledWith(196 / 391);
    await service.request(1, { ...base, pixelRatio: 2, exactPixelRatio: true });
    expect(first.isDestroyed()).toBe(true);
    expect(mock.created).toHaveBeenCalledTimes(2);
    const second = mock.created.mock.calls[1][0];
    // A late crash event from the retired window must not kill its replacement.
    first.webContents.emit('render-process-gone');
    expect(second.isDestroyed()).toBe(false);
  } finally {
    service.dispose();
  }
});

it('keeps owner isolation and at most four idle windows globally', async () => {
  const service = new DesignCaptureService(() => ({ port: 12345 }));
  const base = {
    op: 'offscreen',
    engineId: 'engine',
    path: '/',
    width: 100,
    height: 100,
    sessionKey: 'same',
  } as const;
  try {
    for (let owner = 1; owner <= 5; owner++) await service.request(owner, base);
    expect(mock.created.mock.calls.filter(([win]) => !win.isDestroyed())).toHaveLength(4);
    service.releaseOwner(2);
    expect(mock.created.mock.calls[1][0].isDestroyed()).toBe(true);
    expect(mock.created.mock.calls[2][0].isDestroyed()).toBe(false);
  } finally {
    service.dispose();
  }
});

it('destroys a screenshot timeout so the next session is fresh', async () => {
  mock.hangCapture = true;
  const service = new DesignCaptureService(() => ({ port: 12345 }));
  const base = {
    op: 'offscreen',
    engineId: 'engine',
    path: '/',
    width: 100,
    height: 100,
    sessionKey: 'k',
  } as const;
  try {
    await expect(service.request(1, { ...base, timeoutMs: 10 })).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
    expect(mock.created.mock.calls[0][0].isDestroyed()).toBe(true);
    mock.hangCapture = false;
    await service.request(1, base);
    expect(mock.created).toHaveBeenCalledTimes(2);
  } finally {
    service.dispose();
  }
});

it('a stuck optional probe has its own bounded budget and cannot discard an image', async () => {
  vi.useFakeTimers();
  mock.hangProbe = true;
  const service = new DesignCaptureService(() => ({ port: 12345 }));
  try {
    const result = service.request(1, {
      op: 'offscreen',
      engineId: 'engine',
      path: '/',
      width: 100,
      height: 100,
      sessionKey: 'k',
      timeoutMs: 20,
      probeScript: 'neverReturns()',
    });
    await vi.advanceTimersByTimeAsync(25);
    expect(mock.created.mock.calls[0][0].isDestroyed()).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toMatchObject({ ok: true, scaleFactor: 1 });
    expect(mock.created.mock.calls[0][0].isDestroyed()).toBe(true);
  } finally {
    service.dispose();
    vi.useRealTimers();
  }
});
it('只能捕获已登记 engine，窗口沙箱无 preload，导航与新窗口均拦截', async () => {
  const service = new DesignCaptureService((_owner, id) =>
    id === 'engine' ? { port: 12345 } : null
  );
  try {
    await expect(
      service.request(1, {
        op: 'offscreen',
        engineId: 'unknown',
        path: '/',
        width: 100,
        height: 100,
      })
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(mock.created).not.toHaveBeenCalled();
    expect(
      await service.request(1, {
        op: 'offscreen',
        engineId: 'engine',
        path: '/frame',
        width: 100,
        height: 100,
        sessionKey: 'key',
        format: 'png',
      })
    ).toMatchObject({
      dataUrl: `data:image/png;base64,${Buffer.from('native').toString('base64')}`,
      scaleFactor: 1,
    });
    expect(mock.created.mock.calls[0]?.[1]).toMatchObject({
      show: false,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
    });
    const policy = mock.navigation.mock.calls[0]?.[0];
    const callback = vi.fn();
    policy({ resourceType: 'mainFrame', url: 'https://evil.test' }, callback);
    expect(callback).toHaveBeenCalledWith({ cancel: true });
    policy({ resourceType: 'subFrame', url: 'file:///etc/passwd' }, callback);
    expect(callback).toHaveBeenLastCalledWith({ cancel: true });
  } finally {
    service.dispose();
  }
});
it('同 key 串行复用，CDP 截图，不调用 capturePage，release 幂等', async () => {
  const service = new DesignCaptureService(() => ({ port: 12345 }));
  try {
    const base = {
      op: 'offscreen',
      engineId: 'engine',
      path: '/',
      width: 100,
      height: 100,
      sessionKey: 'key',
    } as const;
    await Promise.all([
      service.request(1, { ...base, prepareScript: 'prepare-1' }),
      service.request(1, { ...base, prepareScript: 'prepare-2' }),
    ]);
    expect(mock.created).toHaveBeenCalledOnce();
    expect(mock.calls).toEqual([
      'http://127.0.0.1:12345/',
      'prepare-1',
      'capture',
      'prepare-2',
      'capture',
    ]);
    expect(await service.request(1, { op: 'release', sessionKey: 'key' })).toEqual({ ok: true });
    expect(await service.request(1, { op: 'release', sessionKey: 'key' })).toEqual({ ok: true });
  } finally {
    service.dispose();
  }
});
it('Windows 隐藏窗口改用 capturePage，不走会挂起的 CDP 截图', async () => {
  mock.native.mockReturnValue(true);
  const service = new DesignCaptureService(() => ({ port: 12345 }));
  try {
    expect(
      await service.request(1, {
        op: 'offscreen',
        engineId: 'engine',
        path: '/',
        width: 100,
        height: 100,
        format: 'png',
      })
    ).toMatchObject({
      dataUrl: `data:image/png;base64,${Buffer.from('native').toString('base64')}`,
      scaleFactor: 1,
    });
    expect(mock.calls).toEqual(['http://127.0.0.1:12345/', 'capturePage']);
  } finally {
    service.dispose();
  }
});
