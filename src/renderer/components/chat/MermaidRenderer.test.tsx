// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MermaidRenderer } from './MermaidRenderer';

const api = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(async () => ({ svg: '<svg viewBox="0 0 120 80"><text>A</text></svg>' })),
}));
vi.mock('mermaid', () => ({ default: api }));
vi.mock('@/hooks/useOverlayGuard', () => ({ useOverlayGuard: () => {} }));
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/ui/toast', () => ({ addToast: vi.fn() }));

it('按实际主题生成可独立导出的颜色；流式不绘图，同模式换色及深色触发重绘', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const html = document.documentElement;
  const container = document.createElement('div');
  const root = createRoot(container);
  html.style.cssText = `--panel:#ffffff;--muted:#eeeeee;--border:rgb(0 0 0 / 10%);
    --foreground:#222222;--muted-foreground:#666666;--brand:#bc5411`;
  try {
    await act(async () => root.render(<MermaidRenderer code="graph TD; A-->B" streaming />));
    expect(api.render).not.toHaveBeenCalled();
    await act(async () => root.render(<MermaidRenderer code="graph TD; A-->B" />));
    await vi.waitFor(() => expect(api.render).toHaveBeenCalled());
    expect(api.initialize.mock.lastCall?.[0]).toMatchObject({
      theme: 'base',
      themeVariables: {
        darkMode: false,
        background: '#ffffff',
        primaryColor: '#eeeeee',
        primaryTextColor: '#222222',
        primaryBorderColor: '#e6e6e6',
        lineColor: '#666666',
        secondaryBorderColor: '#bc5411',
      },
    });
    await act(async () => {
      html.style.setProperty('--muted', '#d0e0f0');
      await vi.waitFor(() =>
        expect(getComputedStyle(html).getPropertyValue('--muted')).toBe('#d0e0f0')
      );
    });
    await vi.waitFor(() =>
      expect(api.initialize.mock.lastCall?.[0].themeVariables.primaryColor).toBe('#d0e0f0')
    );
    await act(async () => {
      html.classList.add('dark');
      html.style.setProperty('--panel', '#202020');
      html.style.setProperty('--border', 'rgb(255 255 255 / 20%)');
    });
    await vi.waitFor(() =>
      expect(api.initialize.mock.lastCall?.[0].themeVariables).toMatchObject({
        darkMode: true,
        background: '#202020',
        primaryBorderColor: '#4d4d4d',
      })
    );
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[title="View fullscreen"]')!.click()
    );
    const overlay = container.querySelector('[data-enso-float]')!;
    await act(async () =>
      overlay.querySelector<HTMLButtonElement>('button[title="Zoom in"]')!.click()
    );
    expect(container.querySelector('[data-enso-float]')).toBe(overlay);
    expect(overlay.textContent).toContain('110%');
  } finally {
    await act(async () => root.unmount());
    html.removeAttribute('style');
    html.classList.remove('dark');
    vi.unstubAllGlobals();
  }
});
