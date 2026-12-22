// @vitest-environment happy-dom
import { translate } from '@shared/i18n';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildTimeline, foldTimeline, type TimelineItem } from '@/stores/sessions/timeline';
import { MessageTimeline } from './MessageTimeline';
import { ReadImagePreview, TimelineRow } from './TimelineRow';

const settings = vi.hoisted(() => ({ compactReadOnlyTools: false, expandLiveEdits: false }));

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: translate.bind(null, 'en') }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: object) => unknown) => select(settings),
}));
vi.mock('@/stores/sessions', () => ({ useSessionsStore: () => null }));
vi.mock('./Markdown', () => ({ Markdown: () => null }));
vi.mock('./EditDiff', () => ({ EditDiff: () => null }));
vi.mock('./ReadFileView', () => ({ ReadFileView: () => null }));

describe('ReadImagePreview', () => {
  it('按原文件渲染图片，并限制在卡片内的最大高度', () => {
    const html = renderToStaticMarkup(
      createElement(ReadImagePreview, {
        path: '/tmp/anim.svg',
        fallback: createElement('pre', null, 'code'),
      })
    );
    expect(html).toContain('data-slot="read-image"');
    expect(html).toContain('src="local-image://posix/tmp/anim.svg"');
    expect(html).toContain('max-h-80');
    expect(html).toContain('max-w-full');
    expect(html).toContain('object-contain');
    expect(html).not.toContain('code');
  });
});

const imageRead = (state: 'running' | 'ok'): Extract<TimelineItem, { kind: 'tool' }> => ({
  kind: 'tool',
  key: 'tool-img',
  name: 'read',
  summary: 'shot.png',
  output: 'Read image file [image/png]',
  state,
  edits: null,
  writeContent: null,
  todos: null,
  agentMeta: null,
  durationMs: null,
  imagePath: '/tmp/shot.png',
});

describe('会话看图', () => {
  const render = (item: TimelineItem) => renderToStaticMarkup(<TimelineRow item={item} />);
  const shot = (id: string) => ({
    ...imageRead('ok'),
    key: id,
    summary: `${id}.png`,
    imagePath: `/tmp/${id}.png`,
    imageToolCallId: `read-${id}`,
  });

  it('运行中不自动展开大图（即使开启自动展开文件改动），成功后默认展开单图缩略图', () => {
    try {
      settings.expandLiveEdits = true;
      const live = renderToStaticMarkup(createElement(TimelineRow, { item: imageRead('running') }));
      expect(live).not.toContain('data-slot="read-image"');
      expect(live).not.toContain('data-slot="tool-details"');
      expect(live).toContain('aria-expanded="false"');
      expect(live).not.toContain('Viewed');

      settings.expandLiveEdits = false;
      const held = renderToStaticMarkup(createElement(TimelineRow, { item: imageRead('running') }));
      expect(held).not.toContain('data-slot="read-image"');
      expect(held).toContain('aria-expanded="false"');
      const finished = render(shot('single'));
      expect(finished).toContain('Viewed 1 image');
      expect(finished).toContain('aria-expanded="true"');
      expect(finished).toContain('src="local-image://posix/tmp/single.png"');
      expect(finished).not.toContain('data-slot="tool-details"');
    } finally {
      settings.expandLiveEdits = false;
    }
  });

  it.each([false, true])(
    'compact=%s：连续看图只显示一个可折叠标题，按调用顺序保留原图',
    (compact) => {
      const reads = [shot('wide'), shot('phone'), shot('table')];
      const folded = foldTimeline(reads, true, new Set(), { compact });
      expect(folded).toHaveLength(1);
      expect(folded[0].key).toBe('wide');
      const html = render(folded[0]);
      expect(html).toContain('Viewed 3 images');
      expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
      const dom = new DOMParser().parseFromString(html, 'text/html');
      expect([...dom.querySelectorAll('button img')].map((img) => img.getAttribute('src'))).toEqual(
        reads.map((row) => `local-image://posix${row.imagePath}`)
      );
      expect(html).toContain('alt="phone.png"');
      expect(html).not.toContain('max-h-80');
      expect(foldTimeline(reads.slice(0, 1), false, new Set())).toEqual([shot('wide')]);
    }
  );

  it('点标题可收起，后续图片加入或替换时保持用户选择，重新展开显示最新图片', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div');
    const root = createRoot(container);
    const show = (rows: TimelineItem[]) =>
      act(async () => root.render(<TimelineRow item={foldTimeline(rows, true, new Set())[0]} />));
    try {
      await show([shot('one')]);
      const header = container.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
      await act(async () => header.click());
      await show([shot('one'), shot('two')]);
      expect(header.textContent).toBe('Viewed 2 images');
      expect(header.getAttribute('aria-expanded')).toBe('false');
      await act(async () => header.click());
      expect(header.getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelectorAll('img')).toHaveLength(2);
      await show([shot('one'), { ...shot('two'), imagePath: '/tmp/revised.png' }]);
      expect(container.querySelectorAll('img')[1].getAttribute('src')).toBe(
        'local-image://posix/tmp/revised.png'
      );
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it('不跨过普通读取、未完成或失败的调用合并，也不把生成图算作看图', () => {
    const rows = [
      shot('before'),
      { ...shot('text'), imagePath: undefined },
      shot('after'),
      { ...shot('busy'), state: 'running' as const },
      shot('third'),
      { ...shot('failed'), state: 'error' as const },
      shot('fourth'),
      { ...shot('generated'), name: 'generate_image' },
      shot('last'),
    ];
    expect(foldTimeline(rows, true, new Set(), { compact: true })).toEqual(rows);
    expect(rows.map(render).filter((html) => html.includes('Viewed 1 image'))).toHaveLength(5);
  });

  it('运行中手动展开显示缩略图，打开的原图在回执合组时不被打断，移除该调用时则关闭', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    settings.expandLiveEdits = true;
    const container = document.createElement('div');
    const root = createRoot(container);
    const show = (items: TimelineItem[]) =>
      act(async () =>
        root.render(
          <MessageTimeline items={items} busy={false} running emptyTitle="" virtualize={false} />
        )
      );
    const preview = () => document.body.querySelector('button[data-enso-float] img');
    const first = shot('one');
    const second = shot('two');
    try {
      await show([first, { ...second, state: 'running' }]);
      expect(container.querySelector('img[src$="two.png"]')).toBeNull();
      const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
      await act(async () => toggle.click());
      const image = container.querySelector<HTMLImageElement>('img[src$="two.png"]')!;
      expect(image).not.toBeNull();
      expect(image.getAttribute('alt')).toBe('two.png');
      expect(image.className).toContain('h-24');
      expect(image.className).not.toContain('max-h-80');
      await act(async () => image.click());
      expect(preview()?.getAttribute('src')).toBe('local-image://posix/tmp/two.png');
      await show([first, second]);
      expect(container.textContent).toContain('Viewed 2 images');
      expect(preview()?.getAttribute('src')).toBe('local-image://posix/tmp/two.png');
      await show([first]);
      expect(preview()).toBeNull();
    } finally {
      await act(async () => root.unmount());
      settings.expandLiveEdits = false;
      vi.unstubAllGlobals();
    }
  });

  it('历史中缺失回执的 read 不能仅靠文件后缀就显示已查看', () => {
    const rows = buildTimeline(
      [
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'a', name: 'read', arguments: { path: '/tmp/a.png' } }],
        },
        { role: 'assistant', content: [{ type: 'text', text: 'next' }] },
      ],
      true
    );
    expect(render(rows[0])).not.toContain('Viewed');
    expect(render(rows[0])).not.toContain('local-image://');
  });

  it('折叠工作日志仍按原始调用计数，展开后再显示缩略图组', () => {
    const rows: TimelineItem[] = [
      { kind: 'user', key: 'u', text: 'check', images: [] },
      shot('one'),
      shot('two'),
      { kind: 'text', key: 't', text: 'done', streaming: false },
    ];
    const options = { compact: true, collapseCompletedActivity: true };
    const closed = foldTimeline(rows, false, new Set(), options);
    expect(closed.map((item) => item.key)).toEqual(['u', 'worklog-u', 't']);
    expect(closed[1]).toMatchObject({ count: 2, stats: { reads: 2 } });
    const open = foldTimeline(rows, false, new Set(['worklog-u']), options);
    expect(open.map((item) => item.key)).toEqual(['u', 'worklog-u', 'one', 't']);
    expect(render(open[2])).toContain('Viewed 2 images');
  });

  it('中文标题与参考图一致', () => {
    expect(translate('zh', 'Viewed 1 image')).toBe('已查看 1 张图像');
    expect(translate('zh', 'Viewed {{count}} images', { count: 3 })).toBe('已查看 3 张图像');
  });
});

const generated = (
  name: string,
  state: Extract<TimelineItem, { kind: 'tool' }>['state']
): Extract<TimelineItem, { kind: 'tool' }> => ({
  ...imageRead('running'),
  name,
  state,
  output: null,
  imagePath: undefined,
});
const imageId = '12345678-1234-4123-8123-123456789abc';
const imagePath = `.codekiln/images/${imageId}.png`;
const imageOutput = JSON.stringify({
  ok: true,
  image: { id: imageId, path: imagePath, mimeType: 'image/png' },
});

describe('生图过程卡片', () => {
  it.each(['generate_image', 'edit_image'])(
    '%s 运行中无需结果就显示独立动画，不依赖自动展开开关',
    (name) => {
      settings.expandLiveEdits = false;
      const html = renderToStaticMarkup(
        createElement(TimelineRow, { item: generated(name, 'running') })
      );
      expect(html).toContain('data-slot="image-generation-loading"');
      expect(html).toContain('role="status"');
      expect(html).toContain(name === 'edit_image' ? 'Editing image…' : 'Generating image…');
      expect(html).not.toContain('cursor-zoom-in');
      expect(html).not.toContain('data-slot="generated-image"');
    }
  );
  it.each(['error', 'reviewing', 'ok'] as const)('%s 没有有效产物时不残留无限加载动画', (state) => {
    const html = renderToStaticMarkup(
      createElement(TimelineRow, { item: generated('generate_image', state) })
    );
    expect(html).not.toContain('data-slot="image-generation-loading"');
    expect(html).not.toContain('data-slot="generated-image"');
  });
  it('成功后渲染可缩放图片，不再保留加载动画', () => {
    const item = {
      ...generated('edit_image', 'ok'),
      imagePath: `/workspace/${imagePath}`,
      output: imageOutput,
    };
    const html = renderToStaticMarkup(createElement(TimelineRow, { item }));
    expect(html).toContain('data-slot="generated-image"');
    expect(html).toContain('cursor-zoom-in');
    expect(html).not.toContain('data-slot="image-generation-loading"');
  });
  it('错误即使带有旧图片引用也不能显示成功预览', () => {
    const item = {
      ...generated('generate_image', 'error'),
      imagePath: `/workspace/${imagePath}`,
      output: imageOutput,
    };
    const html = renderToStaticMarkup(createElement(TimelineRow, { item }));
    expect(html).not.toContain('data-slot="generated-image"');
  });
});
