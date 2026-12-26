import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parsePsHandoffArchive } from '@shared/design/psHandoff';
import { unzipSync } from 'fflate';
import { type HTMLElement, type HTMLInputElement, Window } from 'happy-dom';
import { describe, expect, it, vi } from 'vitest';

// Opt-in integration check: no vendor code, real user documents or installed plugins in CI.
const artifact = process.env.MOONVY_DIRECT_CCX;
describe.skipIf(!artifact)('patched Moonvy 1.2.30 CCX', () => {
  const picture = Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
      'base64'
    )
  );
  const connection = 'http://127.0.0.1:49323#ck-abcdef012345';
  async function start(
    mode: 'board' | 'empty' | 'document' | 'fixed' | 'unmarked' | 'solid' = 'board'
  ) {
    const files = unzipSync(readFileSync(artifact!));
    const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString());
    expect(manifest.id).toBe('com.codekiln.moonvy.direct');
    const source = Buffer.from(files['main.js']).toString();
    expect(source).not.toMatch(
      /moonvy\.com|\/anynode\/|moonvy-diagnostics|umami\.track|api\.initAPI|ps-uxp-plugin/
    );
    const win = new Window({
      settings: { disableJavaScriptFileLoading: true, disableJavaScriptEvaluation: true },
    });
    win.document.body.innerHTML = '<div id="app"></div>';
    const doc: any = { id: 900, name: '找车.psd', width: 750, height: 1547, resolution: 72 };
    const bounds = { left: 850, top: 0, right: 1600, bottom: 1547, width: 750, height: 1547 };
    const base = { visible: true, kind: 'pixel', opacity: 100, fillOpacity: 100, document: doc };
    const board: any = {
      ...base,
      id: 10,
      kind: 'group',
      name: '找车',
      bounds,
      boundsNoEffects: bounds,
    };
    const box = { left: 872, top: 50, right: 920, bottom: 98, width: 48, height: 48 };
    const layer = {
      ...base,
      id: 11,
      name: '-h-头像',
      bounds: box,
      boundsNoEffects: box,
      parent: board,
    };
    const second = { ...layer, id: 12, name: '新图' };
    const hidden = { ...layer, id: 13, name: '-m-隐藏', visible: false };
    const marker: any = { ...layer, id: 14, name: '-slice-' };
    const inactive = { ...board, id: 20, name: '另一个画板', layers: [marker] };
    board.layers = [layer, second, hidden];
    doc.layers = doc.artboards = [board, inactive];
    doc.activeLayers = [second];
    if (mode === 'document') {
      const local = { ...box, left: 22, right: 70 };
      doc.layers = [{ ...layer, parent: null, bounds: local, boundsNoEffects: local, opacity: 50 }];
      doc.artboards = [];
    }
    const fixed = { ...layer, id: 15, kind: 'group', name: '-s-返回', layers: [marker, second] };
    if (mode === 'fixed') {
      marker.parent = fixed;
      marker.visible = false;
      fixed.bounds = fixed.boundsNoEffects = { ...box, left: 888, right: 904, width: 16 };
      board.layers = [fixed];
      inactive.layers = [];
    }
    if (mode === 'unmarked') board.layers = [second];
    const exports: number[] = [];
    const scales: number[] = [];
    const close = vi.fn();
    const host = {
      app: {
        activeDocument: doc,
        documents: [doc],
        Document: class {
          constructor() {
            Object.assign(this, doc);
          }
        },
        Layer: class {
          constructor(id: number) {
            Object.assign(this, id === 15 ? fixed : board);
          }
        },
      },
      core: { executeAsModal: async (fn: () => Promise<void>) => fn() },
      action: {
        addNotificationListener() {},
        removeNotificationListener() {},
        batchPlay: async (commands: any[]) =>
          commands.map(({ _obj, _target }) => {
            const id = _target.find((target: any) => target._ref === 'layer')?._id;
            if (mode === 'fixed' && _obj === 'make') {
              host.app.documents.push({
                id: 999,
                layers: [{ ...layer, id: 16 }],
                closeWithoutSaving: close,
              });
              return {};
            }
            if (mode === 'fixed' && (_obj === 'editArtboardEvent' || _obj === 'select')) return {};
            if (_obj === 'hide' || _obj === 'show') {
              expect(id).toBe(14);
              marker.visible = _obj === 'show';
              return {};
            }
            expect(_obj).toBe('get');
            return {
              itemIndex: id + 1,
              layerKind:
                id === 10 ? 7 : mode === 'solid' || (mode === 'fixed' && id === 14) ? 11 : 1,
              ...(id === 10 ? { artboard: { artboardRect: bounds } } : {}),
            };
          }),
      },
      exportmanager: {
        exportImageAsync: async (conf: any) => {
          const id = Number(conf.exportOptions.layers ?? 0);
          scales.push(conf.exportOptions.scaleHorizontal);
          exports.push(id);
          if (mode === 'empty' && id === 11) throw new Error('Empty pixels');
        },
      },
    };
    const dir = {
      nativePath: '/sandbox',
      getEntry: async () => ({ ...dir, delete: async () => {}, read: async () => picture.buffer }),
    };
    const modules: Record<string, unknown> = {
      photoshop: host,
      uxp: {
        host: { name: 'Photoshop', version: '27.0' },
        storage: {
          localFileSystem: { getTemporaryFolder: async () => dir },
          formats: { binary: 'binary' },
        },
      },
    };
    const requests: string[] = [];
    let sent: Uint8Array | undefined;
    const fetcher = async (url: string, init: RequestInit) => {
      requests.push(url);
      if (url === 'http://127.0.0.1:49323/health')
        return Response.json({ ok: true, app: 'codekiln-ps-receiver' });
      expect(url).toBe('http://127.0.0.1:49323/api/ps-handoff');
      expect(init.headers).toMatchObject({ Authorization: 'Bearer ck-abcdef012345' });
      sent = new Uint8Array(init.body as ArrayBuffer);
      return Response.json({ ok: true, boardCount: 1, packageId: 'received' });
    };
    const errors: unknown[] = [];
    runInNewContext(
      source,
      {
        window: win,
        document: win.document,
        SVGElement: win.SVGElement,
        Element: win.Element,
        Node: win.Node,
        Uint8Array,
        ArrayBuffer,
        DataView,
        Blob,
        performance,
        console: {
          log: vi.fn(),
          warn: vi.fn(),
          group: vi.fn(),
          groupEnd: vi.fn(),
          error: (e: unknown) => errors.push(e),
        },
        setTimeout,
        clearTimeout,
        fetch: fetcher,
        require: (id: string) => {
          if (!Object.hasOwn(modules, id)) throw new Error(id);
          return modules[id];
        },
      },
      { timeout: 3000 }
    );
    await vi.waitFor(() => expect(win.document.body.textContent).toContain('找车'));
    const click = (label: string) => {
      const el = Array.from(
        win.document.querySelectorAll<HTMLElement>('.tab-head,.button,button')
      ).find((el) => el.textContent?.trim() === label);
      if (!el) throw new Error(`缺少「${label}」：${win.document.body.textContent}`);
      el.click();
    };
    expect(requests).toEqual([]);
    const send = () => {
      const input = win.document.querySelector<HTMLInputElement>('#connection')!;
      input.value = connection;
      input.dispatchEvent(new win.Event('input'));
      click('发送到 CodeKiln');
    };
    return {
      win,
      click,
      send,
      errors,
      second,
      marker,
      requests,
      exports,
      scales,
      close,
      bytes: () => sent,
    };
  }

  it('保留原版切图页并实际执行普通标记、导出、Genome 转换和上传', async () => {
    const ui = await start();
    try {
      ui.click('切图');
      await vi.waitFor(() => expect(ui.win.document.body.textContent).toContain('固定尺寸切图'));
      ui.click('标记切图');
      await vi.waitFor(() => expect(ui.second.name).toBe('-m-新图'));
      ui.click('上传标注');
      await vi.waitFor(() => expect(ui.win.document.querySelector('#connection')).toBeTruthy());
      ui.send();
      await vi.waitFor(() => expect(ui.win.document.body.textContent).toContain('已接收'));
      const parsed = parsePsHandoffArchive(ui.bytes()!);
      expect(parsed.boards).toMatchObject([{ title: '找车', x: 850, width: 750, assetCount: 2 }]);
      expect(parsed.specs.get('board-01')?.assets.map((a) => [a.name, a.x])).toEqual([
        ['新图', 22],
        ['头像', 22],
      ]);
      expect(ui.exports.sort()).toEqual([10, 11, 12]);
      expect(ui.marker.visible).toBe(true);
      expect(ui.errors).toEqual([]);
    } finally {
      await ui.win.happyDOM.close();
    }
  });

  it('原版会跳过的空像素切图必须阻止上传，并恢复边界可见性', async () => {
    const ui = await start('empty');
    try {
      ui.send();
      await vi.waitFor(() => expect(ui.win.document.body.textContent).toContain('头像'));
      expect(ui.marker.visible).toBe(true);
      expect(ui.bytes()).toBeUndefined();
    } finally {
      await ui.win.happyDOM.close();
    }
  });

  it('无画板时交付整份文档，不引用宿主 fs 全局', async () => {
    const ui = await start('document');
    try {
      ui.click('@1x');
      ui.send();
      await vi.waitFor(() => expect(ui.win.document.body.textContent).toContain('已接收'));
      expect(ui.exports).toEqual([11, 0]);
      expect(ui.scales).toEqual([100, 100]);
      const parsed = parsePsHandoffArchive(ui.bytes()!);
      expect(parsed.boards[0]).toMatchObject({ width: 750, height: 1547 });
      expect(parsed.specs.get('board-01')?.assets[0].opacity).toBe(0.5);
    } finally {
      await ui.win.happyDOM.close();
    }
  });

  it('明确标记的填充层不能被数值图层类型过滤', async () => {
    const ui = await start('solid');
    try {
      ui.send();
      await vi.waitFor(() => expect(ui.win.document.body.textContent).toContain('已接收'));
      expect(ui.exports).toEqual([11, 10]);
      expect(parsePsHandoffArchive(ui.bytes()!).specs.get('board-01')?.assets).toMatchObject([
        { name: '头像', x: 22, y: 50, w: 48, h: 48 },
      ]);
    } finally {
      await ui.win.happyDOM.close();
    }
  });

  it('3x 设计稿不缩小画板原图，无标记不自动猜切图', async () => {
    const ui = await start('unmarked');
    try {
      ui.click('@3x');
      ui.send();
      await vi.waitFor(() => expect(ui.win.document.body.textContent).toContain('已接收'));
      expect(ui.exports).toEqual([10]);
      expect(ui.scales).toEqual([100]);
      expect(parsePsHandoffArchive(ui.bytes()!).scale).toBe(3);
    } finally {
      await ui.win.happyDOM.close();
    }
  });

  it('固定切图按隐藏辅助层的 48×48 边界只导出一次并关闭临时文档', async () => {
    const ui = await start('fixed');
    try {
      ui.send();
      await vi.waitFor(() => expect(ui.win.document.body.textContent).toContain('已接收'));
      expect(ui.exports).toEqual([16, 10]);
      expect(ui.close).toHaveBeenCalledOnce();
      expect(ui.marker.visible).toBe(false);
      expect(parsePsHandoffArchive(ui.bytes()!).specs.get('board-01')?.assets).toMatchObject([
        { name: '返回', x: 22, y: 50, w: 48, h: 48 },
      ]);
    } finally {
      await ui.win.happyDOM.close();
    }
  });
});
