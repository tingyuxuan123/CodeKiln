// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from './select';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(680);
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(960);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    return new DOMRect(280, this.getAttribute('role') === 'combobox' ? 300 : 340, 240, 94);
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderSelect(popupProps: Parameters<typeof SelectPopup>[0] = {}) {
  await act(async () => {
    root.render(
      <Select
        items={{ system: '跟随系统代理', none: '不使用代理', custom: '自定义代理' }}
        defaultValue="none"
        defaultOpen
      >
        <SelectTrigger aria-label="代理模式">
          <SelectValue />
        </SelectTrigger>
        <SelectPopup {...popupProps}>
          <SelectItem value="system">跟随系统代理</SelectItem>
          <SelectItem value="none">不使用代理</SelectItem>
          <SelectItem value="custom">自定义代理</SelectItem>
        </SelectPopup>
      </Select>
    );
  });
}

describe('Select 公共定位策略', () => {
  it('默认贴着按钮展开，允许碰撞检测翻转，避免选中项对齐压缩短列表', async () => {
    await renderSelect();
    // macOS 大字号、按钮靠下时，选中项重叠模式会裁掉短列表末项并盖上滚动箭头。
    // happy-dom 验证默认定位契约；真实尺寸、窗口边缘与长列表另用 CDP 验证。
    expect(
      document.querySelector('[data-slot="select-positioner"]')?.getAttribute('data-side')
    ).toBe('bottom');
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(3);
    await act(async () => {
      document.querySelectorAll<HTMLElement>('[role="option"]')[2].click();
    });
    expect(container.querySelector('[data-slot="select-value"]')?.textContent).toBe('自定义代理');
  });

  it('显式请求时仍支持选中项对齐，并保留弹窗的层级', async () => {
    await renderSelect({ alignItemWithTrigger: true, zIndex: 60 });
    const positioner = document.querySelector<HTMLElement>('[data-slot="select-positioner"]');
    expect(positioner?.getAttribute('data-side')).toBe('none');
    expect(positioner?.style.zIndex).toBe('60');
  });

  it('pill 尺寸触发器使用胶囊圆角与紧凑高度', async () => {
    await act(async () => {
      root.render(
        <Select defaultValue="all">
          <SelectTrigger size="pill" aria-label="Scope">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="all">全部</SelectItem>
            <SelectItem value="codex">Codex</SelectItem>
          </SelectPopup>
        </Select>
      );
    });
    const trigger = container.querySelector('[data-slot="select-trigger"]');
    expect(trigger?.className).toContain('rounded-full');
    expect(trigger?.className).toContain('min-w-0');
    expect(trigger?.className).toContain('w-auto');
  });
});
