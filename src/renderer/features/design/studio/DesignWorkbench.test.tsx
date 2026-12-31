import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { DesignWorkbench } from './DesignWorkbench';

vi.mock('@/components/app/TitleBar', () => ({
  TitleBar: ({ heading, actions }: { heading: React.ReactNode; actions: React.ReactNode }) => (
    <header data-slot="title-bar">
      {heading}
      {actions}
    </header>
  ),
}));
vi.mock('../mounts/CanvasMount', () => ({
  useCanvasContribution: () => ({}),
  CanvasMount: () => (
    <>
      <div className="vetd-canvas-bg" tabIndex={-1} />
      <input aria-label="W" type="number" />
      <input aria-label="X" type="number" />
    </>
  ),
}));

it('does not reclaim canvas focus between a committed field and the next input', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <DesignWorkbench
          cwd="/test"
          sessionId={null}
          aiOpen={false}
          aiDrawer={<div>chat</div>}
          onToggleAi={vi.fn()}
        />
      )
    );
    expect(host.querySelectorAll('[data-slot="title-bar"]')).toHaveLength(1);
    const bar = host.querySelector('[data-slot="title-bar"]');
    expect(bar?.querySelector('[data-studio-top]')).not.toBeNull();
    expect(bar?.querySelector('[data-studio-toggle-ai]')).not.toBeNull();
    const [width, x] = host.querySelectorAll('input');
    const canvas = host.querySelector('.vetd-canvas-bg');
    // Chromium can deliver the commit mutation between focusout and focusin.
    // Wait for the same mutation batch, not a wall-clock delay.
    const remove = (input: HTMLInputElement) =>
      new Promise<void>((resolve) => {
        const watcher = new MutationObserver(() => {
          watcher.disconnect();
          resolve();
        });
        watcher.observe(host, { childList: true, subtree: true });
        input.remove();
      });
    width.focus();
    width.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: x }));
    await remove(width);
    expect(document.activeElement).not.toBe(canvas);
    x.focus();
    expect(document.activeElement).toBe(x);
    // Removing a control without a destination should still restore keyboard shortcuts.
    await remove(x);
    expect(document.activeElement).toBe(canvas);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
