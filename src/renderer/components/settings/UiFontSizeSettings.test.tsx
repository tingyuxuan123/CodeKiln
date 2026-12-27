// @vitest-environment happy-dom
import { UI_FONT_SIZE_DEFAULT, UI_FONT_SIZE_MAX, UI_FONT_SIZE_MIN } from '@shared/uiFontSize';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  value: 14,
  update: vi.fn<(size: number) => void>(),
}));
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (s: unknown) => unknown) =>
    select({ uiFontSize: harness.value, setUiFontSize: harness.update }),
}));

const { UiFontSizeSettings } = await import('./UiFontSizeSettings');
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  harness.value = UI_FONT_SIZE_DEFAULT;
  harness.update.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function slider() {
  const input = container.querySelector<HTMLInputElement>('input[type=range]');
  expect(input).not.toBeNull();
  return input!;
}

describe('界面文字大小设置', () => {
  it('展示滑块、范围与实时预览，拖动/按键提交后写入 store 并支持恢复默认', async () => {
    harness.value = 18;
    await act(async () => root.render(<UiFontSizeSettings />));
    const section = container.querySelector('[data-settings-row="appearance.uiFontSize"]');
    expect(section).not.toBeNull();
    const input = slider();
    expect(input.min).toBe(String(UI_FONT_SIZE_MIN));
    expect(input.max).toBe(String(UI_FONT_SIZE_MAX));
    expect(input.value).toBe('18');
    expect(container.textContent).toContain('18 px');

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(harness.update).toHaveBeenCalledWith(19);

    const reset = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Reset to default'
    );
    expect(reset).toBeDefined();
    await act(async () => reset!.click());
    expect(harness.update).toHaveBeenLastCalledWith(UI_FONT_SIZE_DEFAULT);
  });
});
