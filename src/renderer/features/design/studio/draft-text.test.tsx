import { elementRevision } from '@design-engine/src/source-revision';
import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LayerEditor, type StudioLayerHost } from '../vetta/src/canvas/LayerEditor';
import { StudioDraftText } from '../vetta/src/canvas/LayerFields';
import { LayerSurface } from '../vetta/src/canvas/LayerSurface';
import { LayerLocks } from '../vetta/src/canvas/layer-locks';
import { blankFrameSource } from '../vetta/src/vetd/scaffold';
import { type StudioCommand, type TextDraftIntent, useStudioCreation } from './useStudioCreation';

vi.mock('@vetta-org/plugin-sdk', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const frame = {
  id: 'home',
  title: 'Home',
  file: 'frames/home.tsx',
  x: 100,
  y: 50,
  width: 390,
  height: 844,
  meta: { title: 'Home', width: 390, height: 844 },
};

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
});

function setValue(input: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function mockMirrorSize(width: () => number, height: () => number) {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.tagName === 'SPAN' && this.getAttribute('aria-hidden') === 'true' ? width() : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.tagName === 'SPAN' && this.getAttribute('aria-hidden') === 'true' ? height() : 0;
  });
}

describe('StudioDraftText', () => {
  it('点文本默认预填全选“输入文本”并紧贴字宽，意外失焦或 Esc 保留文本，仅清空内容才取消', () => {
    let mirrorW = 64;
    let mirrorH = 22;
    mockMirrorSize(
      () => mirrorW,
      () => mirrorH
    );

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    cleanup = () => {
      act(() => root.unmount());
      host.remove();
    };

    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const mountDraft = (draft: TextDraftIntent, key = 1) =>
      act(() =>
        root.render(
          <StudioDraftText key={key} draft={draft} onCommit={onCommit} onCancel={onCancel} />
        )
      );

    // 1) Initial mount: pre-filled "输入文本", fully selected, tight auto-width (NOT 160px).
    mountDraft({ left: 48, top: 64, sizing: 'hug' }, 1);
    const box = host.querySelector<HTMLElement>('[data-inline-text-frame="draft"]')!;
    const textarea = box.querySelector('textarea')!;
    const mirror = box.querySelector('span[aria-hidden="true"]')!;

    expect(textarea.value).toBe('输入文本');
    expect(textarea.selectionStart).toBe(0);
    expect(textarea.selectionEnd).toBe(4);
    expect(textarea.getAttribute('rows')).toBe('1');
    expect(textarea.getAttribute('wrap')).toBe('off');
    expect(textarea.style.overflow).toBe('hidden');
    expect(textarea.style.backgroundColor).toBe('transparent');
    expect(box.style.width).toBe('66px');
    expect(box.style.height).toBe('22px');
    expect(box.style.boxShadow).toContain('--vetd-lscale');
    expect(mirror.textContent).toBe('输入文本');

    // Accidental blur keeps "输入文本" instead of vanishing.
    act(() => {
      textarea.focus();
      textarea.blur();
    });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('输入文本', { width: 66, height: 22 }, 'blur');
    expect(onCancel).not.toHaveBeenCalled();

    // 2) Clearing text to empty/whitespace and blurring cancels without committing.
    onCommit.mockClear();
    onCancel.mockClear();
    mountDraft({ left: 48, top: 64, sizing: 'hug' }, 2);
    const box2 = host.querySelector<HTMLElement>('[data-inline-text-frame="draft"]')!;
    const textarea2 = box2.querySelector('textarea')!;
    mirrorW = 0;
    act(() => setValue(textarea2, ''));
    expect(box2.style.width).toBe('4px');
    expect(box2.querySelector('span[aria-hidden="true"]')!.textContent).toBe('\u200b');
    act(() => {
      textarea2.focus();
      textarea2.blur();
    });
    expect(onCancel).toHaveBeenCalledWith('blur');
    expect(onCommit).not.toHaveBeenCalled();

    // 3) Replacing placeholder with IME text resizes live; IME Enter doesn't commit; Escape/Enter commits.
    onCommit.mockClear();
    onCancel.mockClear();
    mirrorW = 64;
    mirrorH = 22;
    mountDraft({ left: 48, top: 64, sizing: 'hug' }, 3);
    const box3 = host.querySelector<HTMLElement>('[data-inline-text-frame="draft"]')!;
    const textarea3 = box3.querySelector('textarea')!;
    mirrorW = 32;
    mirrorH = 22;
    act(() => {
      textarea3.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      setValue(textarea3, '测试');
      textarea3.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true }));
    });
    expect(box3.style.width).toBe('34px');

    // Enter during IME composition must not commit.
    act(() => {
      textarea3.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onCommit).not.toHaveBeenCalled();

    // End composition, Shift+Enter adds a newline without committing, Enter commits.
    mirrorW = 96;
    mirrorH = 44;
    act(() => {
      textarea3.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      textarea3.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })
      );
      setValue(textarea3, '测试文本\n第二行');
    });
    expect(onCommit).not.toHaveBeenCalled();
    expect(box3.style.width).toBe('98px');
    expect(box3.style.height).toBe('44px');

    act(() => {
      textarea3.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(
      '测试文本\n第二行',
      { width: 98, height: 44 },
      'Enter'
    );
    expect(onCancel).not.toHaveBeenCalled();

    // 4) Escape with non-empty text exits editing and commits (matches MasterGo).
    onCommit.mockClear();
    mirrorW = 64;
    mirrorH = 22;
    mountDraft({ left: 48, top: 64, sizing: 'hug' }, 4);
    const textarea4 = host.querySelector<HTMLTextAreaElement>(
      '[data-inline-text-frame="draft"] textarea'
    )!;
    act(() => {
      textarea4.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(
      '输入文本',
      { width: 66, height: 22 },
      'Escape'
    );
  });

  it('区域文本锁定拖拽宽度，默认预填全选“输入文本”并随多行内容自动撑高，无滚动条', () => {
    let mirrorH = 22;
    mockMirrorSize(
      () => 120,
      () => mirrorH
    );

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    cleanup = () => {
      act(() => root.unmount());
      host.remove();
    };

    const onCommit = vi.fn();
    const onCancel = vi.fn();
    act(() =>
      root.render(
        <StudioDraftText
          draft={{ left: 20, top: 30, width: 120, height: 40, sizing: 'wrap' }}
          onCommit={onCommit}
          onCancel={onCancel}
        />
      )
    );

    const box = host.querySelector<HTMLElement>('[data-inline-text-frame="draft"]')!;
    const textarea = box.querySelector('textarea')!;
    expect(textarea.value).toBe('输入文本');
    expect(textarea.selectionStart).toBe(0);
    expect(textarea.selectionEnd).toBe(4);
    expect(box.style.width).toBe('120px');
    expect(box.style.height).toBe('40px');
    expect(textarea.getAttribute('wrap')).toBe('soft');
    expect(textarea.style.whiteSpace).toBe('pre-wrap');
    expect(textarea.style.overflow).toBe('hidden');

    mirrorH = 66;
    act(() => setValue(textarea, '一段很长的折行文本内容'));
    expect(box.style.width).toBe('120px');
    expect(box.style.height).toBe('66px');

    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(
      '一段很长的折行文本内容',
      { width: 120, height: 66 },
      'Enter'
    );
  });
});

describe('useStudioCreation + LayerEditor + LayerSurface 文本新建链路', () => {
  it('空画板打开文本草稿时激活 surface 接收点外失焦并保留默认文本，上报 busy 隐藏浮动徽标', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    cleanup = () => {
      act(() => root.unmount());
      host.remove();
    };

    const onBusyChange = vi.fn();
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const studio: StudioLayerHost = {
      left: null,
      right: null,
      onSelection: vi.fn(),
      onAsk: vi.fn(),
      onBusyChange,
    };

    function Harness() {
      const [draft, setDraft] = useState<(TextDraftIntent & { key: number }) | null>({
        left: 60,
        top: 80,
        sizing: 'hug',
        key: 1,
      });
      return (
        <LayerSurface
          frame={frame}
          studio={studio}
          layers={[]}
          locked={new Set()}
          selected={undefined}
          draft={null}
          panActive={false}
          getZoom={() => 1}
          pick={vi.fn()}
          actions={{ preview: vi.fn(), commit: vi.fn() }}
          onClose={vi.fn()}
          textDraft={draft}
          onCommitTextDraft={(text, size) => {
            onCommit(text, size);
            setDraft(null);
          }}
          onCancelTextDraft={() => {
            onCancel();
            setDraft(null);
          }}
        />
      );
    }

    act(() => root.render(<Harness />));
    const surface = host.querySelector<HTMLElement>('[data-layer-surface]')!;
    expect(surface.style.pointerEvents).toBe('auto');
    expect(onBusyChange).toHaveBeenCalledWith(true);

    const textarea = surface.querySelector('textarea')!;
    expect(document.activeElement).toBe(textarea);
    expect(textarea.value).toBe('输入文本');

    // Click outside the draft frame blurs the textarea and commits "输入文本" instead of dropping it.
    act(() => {
      surface.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 300, clientY: 300 })
      );
    });
    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit.mock.calls[0]?.[0]).toBe('输入文本');
    expect(onCancel).not.toHaveBeenCalled();
    expect(surface.querySelector('[data-layer-marquee]')).toBeNull();
    expect(surface.style.pointerEvents).toBe('none');
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it('T 单击展示全选“输入文本”，清空后取消不写盘，失焦/提交写入 fit-content；T 拖拽写入固定宽换行', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    cleanup = () => {
      act(() => root.unmount());
      host.remove();
    };

    const initial = blankFrameSource('白板', 390, 844);
    const saveLayerEdit = vi.fn(async () => true);
    const readFrameSource = vi.fn(async () => initial);
    const readElementLayers = vi.fn(async () => []);
    const locks = new LayerLocks();

    let chooseTool!: (tool: 'text') => void;
    let lastCommand: StudioCommand | undefined;

    function Harness() {
      const containerRef = useRef<HTMLDivElement>(null);
      const worldRef = useRef<HTMLDivElement>(null);
      const viewportRef = useRef({ x: 0, y: 0, zoom: 1 });
      const sizeRef = useRef({ width: 1000, height: 900 });
      const view = {
        containerRef,
        worldRef,
        viewportRef,
        sizeRef,
        toWorld: (clientX: number, clientY: number) => ({ x: clientX, y: clientY }),
        commitViewport: vi.fn(),
        zoomBy: vi.fn(),
      };
      const creation = useStudioCreation({
        enabled: true,
        active: frame.id,
        frames: [frame],
        view: view as never,
        snap: false,
        select: vi.fn(),
      });
      chooseTool = creation.choose;
      lastCommand = creation.command;
      const studioHost: StudioLayerHost = {
        left: null,
        right: null,
        layers: creation.layers,
        command: creation.command,
        onCommandDone: () => creation.cancel(),
        onSelection: vi.fn(),
        onAsk: vi.fn(),
        snap: false,
      };
      const [ready, setReady] = useState(false);
      return (
        <div
          ref={(node) => {
            containerRef.current = node;
            if (node && !ready) setReady(true);
          }}
          tabIndex={-1}
          onPointerDownCapture={(e) => {
            creation.press(e);
          }}
          onPointerMoveCapture={(e) => {
            creation.drag(e);
          }}
          onPointerUpCapture={(e) => {
            creation.drag(e, true);
          }}
        >
          <div ref={worldRef} />
          {creation.overlay}
          {ready && (
            <LayerEditor
              studio={studioHost}
              frame={frame}
              locks={locks}
              session={{
                readFrameSource,
                saveLayerEdit,
                onLayerReplay: () => ({ dispose: () => {} }),
              }}
              bridge={{
                previewLayer: vi.fn(),
                readElementLayers,
                previewElementStyle: vi.fn(),
              }}
              view={view}
              panActive={false}
              handActive={false}
              onHandChange={vi.fn()}
              onEditStart={vi.fn()}
              revision={0}
              onClose={vi.fn()}
            />
          )}
        </div>
      );
    }

    await act(async () => root.render(<Harness />));
    const container = host.firstElementChild as HTMLDivElement;
    container.setPointerCapture = vi.fn();

    // 1) T + click (< 3px): no 160px preview box, opens pre-selected "输入文本"; clearing + Esc does NOT write.
    act(() => chooseTool('text'));
    await act(async () => {
      container.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: 180,
          clientY: 140,
        })
      );
      container.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: 181,
          clientY: 141,
        })
      );
    });
    expect(host.querySelector('[data-layer-creation]')).toBeNull();
    await act(async () => {
      container.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: 181,
          clientY: 141,
        })
      );
    });
    expect(saveLayerEdit).not.toHaveBeenCalled();
    const hugFrame = host.querySelector<HTMLElement>('[data-inline-text-frame="draft"]')!;
    expect(hugFrame).toBeTruthy();
    expect(hugFrame.dataset.textSizing).toBe('hug');
    expect(hugFrame.style.left).toBe('80px');
    expect(hugFrame.style.top).toBe('90px');
    const firstInput = hugFrame.querySelector('textarea')!;
    expect(firstInput.value).toBe('输入文本');

    act(() => {
      setValue(firstInput, '');
      firstInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(host.querySelector('[data-inline-text-frame="draft"]')).toBeNull();
    expect(saveLayerEdit).not.toHaveBeenCalled();

    // 2) T + click -> accidental blur without typing commits "输入文本" with width: "fit-content".
    act(() => chooseTool('text'));
    await act(async () => {
      container.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          button: 0,
          pointerId: 2,
          clientX: 180,
          clientY: 140,
        })
      );
      container.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          button: 0,
          pointerId: 2,
          clientX: 180,
          clientY: 140,
        })
      );
    });
    const hugInput = host.querySelector<HTMLTextAreaElement>(
      '[data-inline-text-frame="draft"] textarea'
    )!;
    await act(async () => {
      hugInput.focus();
      hugInput.blur();
    });
    expect(saveLayerEdit).toHaveBeenCalledOnce();
    const [, , hugAfter] = saveLayerEdit.mock.calls[0] as unknown as [string, string, string];
    expect(hugAfter).toContain('"left":80,"top":90');
    expect(hugAfter).toContain('"width":"fit-content"');
    expect(hugAfter).toContain('"height":"auto"');
    expect(hugAfter).toContain('"lineHeight":"22px"');
    expect(hugAfter).toContain('"whiteSpace":"pre"');
    expect(hugAfter).toContain('"overflowWrap":"normal"');
    expect(hugAfter).toContain('{"输入文本"}');
    expect(hugAfter).not.toContain('"width":160');
    expect(lastCommand).toBeUndefined();

    // 3) T + drag (>= 3px) on a rendered board: shows drag preview, opens wrap draft, commits fixed width.
    saveLayerEdit.mockClear();
    const renderedSource =
      'export default () => <div style={{position:"relative",width:390,height:844}}><div style={{position:"absolute",left:10,top:10,width:60,height:30}} /></div>';
    readFrameSource.mockResolvedValue(renderedSource);
    const rev = elementRevision(renderedSource);
    const rootCol = renderedSource.indexOf('<div');
    const childCol = renderedSource.lastIndexOf('<div');
    readElementLayers.mockResolvedValue([
      {
        key: '1:11111111',
        parentKey: null,
        kind: 'group',
        tag: 'div',
        name: 'root',
        style: { left: 0, top: 0, width: 390, height: 844 },
        source: `frames/home.tsx:1:${rootCol}`,
        instances: 1,
        revision: rev,
      },
      {
        key: '1.1:22222222',
        parentKey: '1:11111111',
        kind: 'shape',
        tag: 'div',
        name: 'box',
        style: { left: 10, top: 10, width: 60, height: 30 },
        source: `frames/home.tsx:1:${childCol}`,
        instances: 1,
        revision: rev,
      },
    ] as never);

    await act(async () => root.unmount());
    const root2 = createRoot(host);
    cleanup = () => {
      act(() => root2.unmount());
      host.remove();
    };
    await act(async () => root2.render(<Harness />));
    const container2 = host.firstElementChild as HTMLDivElement;
    container2.setPointerCapture = vi.fn();

    act(() => chooseTool('text'));
    await act(async () => {
      container2.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          button: 0,
          pointerId: 3,
          clientX: 200,
          clientY: 200,
        })
      );
      container2.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          button: 0,
          pointerId: 3,
          clientX: 320,
          clientY: 244,
        })
      );
    });
    const preview = host.querySelector<HTMLElement>('[data-layer-creation]')!;
    expect(preview).toBeTruthy();
    expect(preview.style.width).toBe('120px');
    expect(preview.style.height).toBe('44px');

    await act(async () => {
      container2.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          button: 0,
          pointerId: 3,
          clientX: 320,
          clientY: 244,
        })
      );
    });
    expect(saveLayerEdit).not.toHaveBeenCalled();
    const wrapFrame = host.querySelector<HTMLElement>('[data-inline-text-frame="draft"]')!;
    expect(wrapFrame.dataset.textSizing).toBe('wrap');
    expect(wrapFrame.style.width).toBe('120px');
    expect(wrapFrame.style.height).toBe('44px');

    const wrapInput = wrapFrame.querySelector('textarea')!;
    await act(async () => {
      setValue(wrapInput, '折行段落');
      wrapInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(saveLayerEdit).toHaveBeenCalledOnce();
    const [, , wrapAfter] = saveLayerEdit.mock.calls[0] as unknown as [string, string, string];
    expect(wrapAfter).toContain('"left":100,"top":150');
    expect(wrapAfter).toContain('"width":120');
    expect(wrapAfter).toContain('"height":"auto"');
    expect(wrapAfter).toContain('"lineHeight":"22px"');
    expect(wrapAfter).toContain('"whiteSpace":"pre-wrap"');
    expect(wrapAfter).toContain('"overflowWrap":"anywhere"');
    expect(wrapAfter).toContain('{"折行段落"}');
  });
});
