// @vitest-environment happy-dom
import type { ChatTypography } from '@shared/chatTypography';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeDesktopChatTypography } from '@/lib/desktopTypography';

const harness = vi.hoisted(() => ({
  value: {} as ChatTypography,
  update: vi.fn<(value: ChatTypography) => void>(),
}));
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (s: unknown) => unknown) =>
    select({ chatTypography: harness.value, setChatTypography: harness.update }),
}));
vi.mock('@/components/chat/Markdown', () => ({
  Markdown: ({ text }: { text: string }) => <span data-preview="">{text}</span>,
}));

const { ChatTypographySettings } = await import('./ChatTypographySettings');
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  harness.value = normalizeDesktopChatTypography(undefined);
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

function button(label: string) {
  const match = [...container.querySelectorAll('button')].find((b) => b.textContent === label);
  expect(match, label).toBeDefined();
  return match!;
}

async function moveSlider(label: string, key: string) {
  const slider = [...container.querySelectorAll<HTMLInputElement>('input[type=range]')].find(
    (input) =>
      document.getElementById(input.getAttribute('aria-labelledby') ?? '')?.textContent === label
  );
  expect(slider, label).toBeDefined();
  await act(async () => {
    slider!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
}

describe('聊天排版设置', () => {
  it('默认只显示两个字号滑块，预览沿用已有排版，展开后可独立微调五组字号与字重', async () => {
    harness.value.body.fontSize = 24;
    await act(async () => root.render(<ChatTypographySettings />));
    expect(container.querySelectorAll('input[type=range]')).toHaveLength(2);
    expect(container.querySelectorAll('input[type=number], [role=combobox]')).toHaveLength(0);
    const preview = container.querySelector<HTMLElement>('[data-chat-typography-preview]')!;
    expect(preview.style.getPropertyValue('--chat-body-scale')).toBe('1.6');
    expect(preview.textContent).toContain('pnpm dev');
    const sample = preview.textContent;
    const advanced = button('Advanced typography');
    expect(advanced.getAttribute('aria-expanded')).toBe('false');
    await act(async () => advanced.click());
    expect(advanced.getAttribute('aria-expanded')).toBe('true');
    expect(preview.textContent).toBe(sample);
    expect(container.textContent).toContain('pnpm build');
    expect(container.querySelectorAll('input[type=number]')).toHaveLength(5);
    expect(container.querySelectorAll('[role=combobox]')).toHaveLength(5);
    expect(harness.update).not.toHaveBeenCalled();
    await act(async () => button('Reset to default').click());
    expect(harness.update).toHaveBeenCalledWith({
      body: { fontSize: 14, fontWeight: 400 },
      headings: { fontSize: 18, fontWeight: 600 },
      table: { fontSize: 14, fontWeight: 400 },
      codeBlock: { fontSize: 12, fontWeight: 400 },
      inlineCode: { fontSize: 12, fontWeight: 400 },
    });
  });

  it('高级字号修改只影响选中的一项，收起后不丢失', async () => {
    await act(async () => root.render(<ChatTypographySettings />));
    const advanced = button('Advanced typography');
    await act(async () => advanced.click());
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Chat tables Font size"]'
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '17');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(harness.update).toHaveBeenCalledExactlyOnceWith({
      ...harness.value,
      table: { fontSize: 17, fontWeight: 400 },
    });
    harness.value = harness.update.mock.lastCall![0];
    await act(async () => root.render(<ChatTypographySettings />));
    await act(async () => advanced.click());
    expect(advanced.getAttribute('aria-expanded')).toBe('false');
    await moveSlider('Text size', 'ArrowRight');
    expect(harness.update.mock.lastCall![0].table.fontSize).toBe(17);
  });

  it('调整文字大小时标题和表格跟随，代码独立；标题在上限处可逆', async () => {
    await act(async () => root.render(<ChatTypographySettings />));
    await moveSlider('Text size', 'ArrowRight');
    expect(harness.update).toHaveBeenLastCalledWith({
      ...harness.value,
      body: { fontSize: 15, fontWeight: 400 },
      headings: { fontSize: 19, fontWeight: 600 },
      table: { fontSize: 15, fontWeight: 400 },
    });
    await moveSlider('Text size', 'End');
    expect(harness.update.mock.lastCall?.[0].headings.fontSize).toBe(32);
    harness.value = harness.update.mock.lastCall![0];
    await act(async () => root.render(<ChatTypographySettings />));
    await moveSlider('Text size', 'Home');
    expect(harness.update.mock.lastCall?.[0].headings.fontSize).toBe(12);
  });

  it('代码字号联动行内代码，保留各自的字重和正文设置', async () => {
    harness.value.inlineCode.fontWeight = 500;
    await act(async () => root.render(<ChatTypographySettings />));
    await moveSlider('Code font size', 'ArrowLeft');
    expect(harness.update).toHaveBeenCalledWith({
      ...harness.value,
      codeBlock: { fontSize: 11, fontWeight: 400 },
      inlineCode: { fontSize: 11, fontWeight: 500 },
    });
  });

  it('滑块不覆盖原先单独设置的标题、表格和行内代码', async () => {
    harness.value.headings = { fontSize: 22, fontWeight: 700 };
    harness.value.table.fontSize = 13;
    harness.value.inlineCode.fontSize = 10;
    await act(async () => root.render(<ChatTypographySettings />));
    await moveSlider('Text size', 'ArrowRight');
    expect(harness.update).toHaveBeenLastCalledWith({
      ...harness.value,
      body: { fontSize: 15, fontWeight: 400 },
    });
    await moveSlider('Code font size', 'ArrowRight');
    expect(harness.update).toHaveBeenLastCalledWith({
      ...harness.value,
      codeBlock: { fontSize: 13, fontWeight: 400 },
    });
  });
});
