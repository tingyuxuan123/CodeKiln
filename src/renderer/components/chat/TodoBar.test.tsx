import type { TodoItem } from '@shared/types/agent';
import { parseHTML } from 'linkedom';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TodoList } from './TodoBar';

vi.mock('@/stores/sessions', () => ({ useSessionsStore: vi.fn() }));
vi.mock('@/stores/settings', () => ({ useSettingsStore: vi.fn() }));

function renderList(todos: TodoItem[]) {
  const html = renderToStaticMarkup(createElement(TodoList, { todos }));
  return parseHTML(html).document.querySelectorAll('li > span');
}

describe('TodoList 完成状态的可见性', () => {
  it('完成项使用柔和细删除线，保持回看可读性', () => {
    const [completed] = renderList([
      { content: '核对个人仓库、发布方式和现有展示素材', status: 'completed' },
    ]);

    expect(completed?.textContent).toBe('核对个人仓库、发布方式和现有展示素材');
    expect(completed?.classList.contains('text-muted-foreground/80')).toBe(true);
    expect(completed?.classList.contains('line-through')).toBe(true);
    expect(completed?.classList.contains('decoration-muted-foreground/40')).toBe(true);
    expect(completed?.classList.contains('decoration-1')).toBe(true);
    expect(completed?.classList.contains('decoration-border')).toBe(false);
  });

  it('长路径可折行，进行中图标提示透明度变化并遵循减少动态效果设置', () => {
    const path = `C:\\workspace\\${'long-name'.repeat(40)}.ts`;
    const [active] = renderList([{ content: path, status: 'in_progress' }]);
    expect(active.textContent).toBe(path);
    expect(active.classList.contains('min-w-0')).toBe(true);
    expect(active.classList.contains('[overflow-wrap:anywhere]')).toBe(true);
    const icon = active.parentElement?.querySelector('svg');
    expect(icon?.classList.contains('will-change-[opacity]')).toBe(true);
    expect(icon?.classList.contains('motion-reduce:animate-none')).toBe(true);
  });

  it('进行中和未开始项保留原有文字层级，不带删除线', () => {
    const [active, pending] = renderList([
      { content: '重写中英文 README', status: 'in_progress' },
      { content: '检查文档链接', status: 'pending' },
    ]);

    expect(active?.classList.contains('font-medium')).toBe(true);
    expect(pending?.classList.contains('text-muted-foreground')).toBe(true);
    expect(active?.classList.contains('line-through')).toBe(false);
    expect(pending?.classList.contains('line-through')).toBe(false);
  });
});
