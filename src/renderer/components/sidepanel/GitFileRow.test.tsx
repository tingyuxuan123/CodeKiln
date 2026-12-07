import type { GitFile } from '@shared/types/git';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { GitFileRow } from './GitFileRow';

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const render = (file: GitFile) =>
  renderToStaticMarkup(createElement(GitFileRow, { file, selected: false, onSelect: () => {} }));

describe('GitFileRow', () => {
  it('文件行用 Material Icon Theme 的类型图标，而不是通用文件字形', () => {
    const html = render({ path: 'src/renderer/styles/kettuLight.css', status: 'modified' });
    expect(html).toMatch(/<img[^>]+css\.svg/);
    expect(html).toContain('alt=""');
    expect(html).toContain('aria-hidden="true"');
  });

  it('状态靠字母与颜色表达，不靠给类型图标染色', () => {
    const html = render({ path: 'src/shared/theme/types.ts', status: 'untracked' });
    expect(html).toMatch(/<img[^>]+typescript\.svg/);
    expect(html).toContain('text-success');
    expect(html).not.toMatch(/<img[^>]+text-(success|destructive|info|warning)/);
  });

  it('问号保留 Git 状态符号，悬停时说明是还没有跟踪的新文件', () => {
    const html = render({ path: 'new.ts', status: 'untracked' });
    expect(html).toContain('title="New file (not tracked by Git)"');
    expect(html).toContain('aria-hidden="true">?</span>');
  });

  it('仍然给出文件名、目录与状态字母', () => {
    const html = render({ path: 'src/shared/theme/types.ts', status: 'deleted' });
    expect(html).toContain('types.ts');
    expect(html).toContain('src/shared/theme/');
    expect(html).toContain('>D<');
    expect(html).toContain('deleted');
  });

  it('绝对定位的读屏状态以徽标为基准，不参与 Dock 外层滚动', () => {
    const html = render({ path: 'src/shared/theme/types.ts', status: 'modified' });
    expect(html).toMatch(
      /<span class="[^"]*\brelative\b[^"]*" title="modified"><span aria-hidden="true">M<\/span><span class="sr-only">modified<\/span><\/span>/
    );
  });
});
