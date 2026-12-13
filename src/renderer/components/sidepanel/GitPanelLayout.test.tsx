// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitPanelLayout } from './GitPanelLayout';

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

let host: HTMLDivElement;
let root: Root;
let containerWidth: number;
let notifyResize: (() => void) | undefined;

beforeEach(() => {
  containerWidth = 1280;
  notifyResize = undefined;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => containerWidth);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        notifyResize = callback;
      }
      observe() {}
      disconnect() {}
    }
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<TestLayout />));
});

afterEach(() => {
  act(() => document.dispatchEvent(new MouseEvent('mouseup')));
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function TestLayout() {
  const [listWidth, setListWidth] = useState(320);
  return (
    <GitPanelLayout
      title="Changed files"
      preview={{ label: 'Changes · example.ts', title: 'example.ts', onClose: () => {} }}
      listWidth={listWidth}
      setListWidth={setListWidth}
      navigation={<p>File list</p>}
    >
      <p>Diff preview</p>
    </GitPanelLayout>
  );
}

function separator() {
  const element = host.querySelector<HTMLElement>('[role="separator"]');
  if (!element) throw new Error('Expected a list resize handle');
  return element;
}

function expectListWidth(width: number) {
  const handle = separator();
  expect(handle.getAttribute('aria-valuenow')).toBe(String(width));
  const navigation = document.getElementById(handle.getAttribute('aria-controls') ?? '');
  expect(navigation?.parentElement?.style.getPropertyValue('--git-list-width')).toBe(`${width}px`);
}

describe('GitPanelLayout', () => {
  it('uses the full dock width until quick preview is opened', () => {
    act(() =>
      root.render(
        <GitPanelLayout title="Changes" navigation="List" listWidth={320} setListWidth={() => {}}>
          Placeholder
        </GitPanelLayout>
      )
    );
    expect(host.querySelector('[role="separator"]')).toBeNull();
    expect(host.textContent).not.toContain('Placeholder');
  });
  it('widens the file list when dragging its right edge and supports keyboard adjustment', () => {
    expectListWidth(320);
    act(() => {
      separator()
        .querySelector('[data-slot="resize-hit"]')
        ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 320 }));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 460, buttons: 1 }));
      document.dispatchEvent(new MouseEvent('mouseup'));
    });
    expectListWidth(460);
    act(() =>
      separator().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    );
    expectListWidth(444);
  });

  it('reserves room for the diff without losing the chosen width when the panel narrows', () => {
    act(() =>
      separator().dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    );
    expectListWidth(768);
    containerWidth = 760;
    act(() => notifyResize?.());
    expectListWidth(439);
    containerWidth = 1280;
    act(() => notifyResize?.());
    expectListWidth(768);

    act(() => host.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click());
    expect(host.querySelector('[role="separator"]')).toBeNull();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click());
    expectListWidth(768);
  });
});
