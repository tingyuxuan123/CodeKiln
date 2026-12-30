import type { DesignGitSyncFileChange } from '@shared/types/design';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DesignGitSyncDialog } from './DesignGitSyncDialog';

const frame: DesignGitSyncFileChange = {
  kind: 'frame',
  status: 'modified',
  label: '首页',
  rel: 'frames/home.tsx',
};
const theme: DesignGitSyncFileChange = {
  kind: 'theme',
  status: 'modified',
  label: 'theme.css',
  rel: 'theme.css',
};
const onPublish = vi.fn();
const onApply = vi.fn();
const props = { name: '商城', busy: false, onPublish, onApply, onClose: vi.fn() };
let root: Root;
const host = document.createElement('div');
const buttons = (label: string) =>
  [...document.querySelectorAll('button')].filter((b) => b.textContent === label);
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('发布确认显示画板、公共文件和默认摘要，用户可改写备注', async () => {
  await act(async () =>
    root.render(
      <DesignGitSyncDialog {...props} dialog={{ kind: 'publish', changes: [frame, theme] }} />
    )
  );
  expect(document.body.textContent).toContain('首页');
  expect(document.body.textContent).toContain('theme.css');
  const field = document.querySelector('input')!;
  expect(field.placeholder).toContain('首页');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      field,
      '  首页定稿  '
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => buttons('发布更新')[0].click());
  expect(onPublish).toHaveBeenCalledWith('首页定稿');
  expect(onApply).not.toHaveBeenCalled();
});

it('所有冲突均需逐项选择，忙碌时不能重复应用', async () => {
  const dialog = {
    kind: 'pull' as const,
    preview: {
      mode: 'conflict' as const,
      previewId: 'id',
      incoming: [frame, theme],
      conflicts: [frame, theme],
    },
  };
  await act(async () => root.render(<DesignGitSyncDialog {...props} dialog={dialog} />));
  const submit = () => buttons('应用同步')[0];
  expect(submit().disabled).toBe(true);
  await act(async () => buttons('用远端版本')[0].click());
  expect(submit().disabled).toBe(true);
  await act(async () => buttons('保留我的版本')[1].click());
  expect(submit().disabled).toBe(false);
  await act(async () => submit().click());
  expect(onApply).toHaveBeenCalledWith({ [frame.rel]: 'remote', [theme.rel]: 'local' });
  await act(async () => root.render(<DesignGitSyncDialog {...props} busy dialog={dialog} />));
  expect(buttons('保留我的版本')[0].disabled).toBe(true);
});

it('双边均有修改且自动合并时仍需明确确认同步', async () => {
  const dialog = {
    kind: 'pull' as const,
    preview: { mode: 'auto_merge' as const, previewId: 'id', incoming: [frame], conflicts: [] },
  };
  await act(async () => root.render(<DesignGitSyncDialog {...props} dialog={dialog} />));
  expect(document.body.textContent).toContain('首页');
  expect(onApply).not.toHaveBeenCalled();
  await act(async () => buttons('应用同步')[0].click());
  expect(onApply).toHaveBeenCalledWith({});
});

it('仅有历史待同步时说明当前画布没有远端文件变更', async () => {
  const dialog = {
    kind: 'pull' as const,
    preview: { mode: 'auto_merge' as const, previewId: 'id', incoming: [], conflicts: [] },
  };
  await act(async () => root.render(<DesignGitSyncDialog {...props} dialog={dialog} />));
  expect(document.body.textContent).toContain('当前画布的文件没有变化');
  expect(buttons('应用同步')[0].disabled).toBe(false);
});

it('已有待发送版本且没有新修改时，不给出不会生效的备注输入', async () => {
  await act(async () =>
    root.render(<DesignGitSyncDialog {...props} dialog={{ kind: 'publish', changes: [] }} />)
  );
  expect(document.querySelector('input')).toBeNull();
  expect(document.body.textContent).toContain('待发送的版本');
});
