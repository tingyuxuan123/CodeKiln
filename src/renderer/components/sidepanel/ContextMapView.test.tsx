// @vitest-environment happy-dom
import { type Locale, translate } from '@shared/i18n';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextMapView, type ContextMapViewProps } from './ContextMapView';
import type { ContextMapClass } from './contextMapTreemap';

let locale: Locale = 'en';
vi.mock('@/i18n', () => ({ useI18n: () => ({ locale, t: translate.bind(null, locale) }) }));

const classes: ContextMapClass[] = [
  {
    key: 'tools',
    label: 'Tools',
    tokens: 600,
    items: [
      { label: 'Read', count: 1, tokens: 200 },
      { label: 'Search', count: 3, tokens: 400 },
    ],
  },
  {
    key: 'results',
    label: 'Results',
    tokens: 580,
    items: [
      { label: 'Search', count: 1, tokens: 300 },
      ...Array.from({ length: 7 }, (_, i) => ({
        label: `Result ${i}`,
        count: 1,
        tokens: i * 10 + 10,
      })),
    ],
  },
];

let host: HTMLDivElement;
let root: Root;
const render = (props: Partial<ContextMapViewProps> = {}) =>
  act(() =>
    root.render(<ContextMapView estimate={1180} capacity={2000} classes={classes} {...props} />)
  );
const rows = () =>
  Array.from(host.querySelectorAll<HTMLElement>('[data-slot="context-map-items"] li'));
const labels = () => rows().map((row) => row.querySelector('[title]')?.getAttribute('title'));
const tiles = () =>
  Array.from(host.querySelectorAll<HTMLButtonElement>('[data-slot="context-map-treemap"] button'));

beforeEach(() => {
  locale = 'en';
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('ContextMapView', () => {
  it('shows reported last-request cache counts, distinguishing zero from missing data', () => {
    render({ cacheHitPercent: 50, lastCachedRead: 17200, lastCacheWrite: 0 });
    expect(host.textContent).toContain('Last cache read');
    expect(host.textContent).toContain('50%');
    expect(host.textContent).toContain('Cache read: 17,200 · Cache created: 0');
    render({ lastCacheWrite: 1200 });
    expect(host.textContent).toContain('Unknown');
    expect(host.textContent).toContain('Cache created: 1,200');
    expect(host.textContent).not.toContain('Cache read:');
    render({ lastCachedRead: 0 });
    expect(host.textContent).toContain('Cache read: 0');
    expect(host.textContent).not.toContain('Cache created:');
    render();
    expect(host.textContent).not.toMatch(/Cache (read|created):/);
  });

  it('localizes compact counts on used and unused tiles without shortening full counts', () => {
    const props: ContextMapViewProps = {
      estimate: 17200,
      capacity: 34400,
      classes: [{ key: 'tools', label: 'Tools', tokens: 17200 }],
    };
    render(props);
    expect(tiles()[0].textContent).toContain('17.2K');
    locale = 'zh';
    render(props);
    expect(tiles()[0].textContent).toContain('1.7万');
    expect(tiles()[1].textContent).toContain('1.7万');
    expect(tiles()[0].title).toContain('17,200');
  });

  it('keeps the supplied legend order while tiles and rows start with the largest', () => {
    render({ classes: [classes[1], classes[0]] });
    const legend = host.querySelectorAll<HTMLButtonElement>('button[title^="Show only "]');
    expect(Array.from(legend, (button) => button.title)).toEqual([
      'Show only Results',
      'Show only Tools',
    ]);
    expect(tiles()[0].title).toContain('Tools');
    expect(rows()[0].textContent).toContain('400');
    expect(rows()[1].textContent).toContain('300');
  });

  it('lists eight rows in token order, keeps names across categories and expands and collapses', () => {
    render();
    expect(labels()).toEqual([
      'Search',
      'Search',
      'Read',
      'Result 6',
      'Result 5',
      'Result 4',
      'Result 3',
      'Result 2',
    ]);
    expect(host.textContent).toContain('Item count: 10');
    expect(rows()[0].textContent).toContain('×3');
    expect(rows()[1].textContent).not.toContain('×1');
    expect(rows()[1].querySelector<HTMLElement>('[role="meter"] > i')?.style.width).toBe('75%');
    const toggle = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toBe('Show all items (10)');
    act(() => toggle.click());
    expect(rows()).toHaveLength(10);
    expect(toggle.textContent).toBe('Collapse');
    act(() => toggle.click());
    expect(rows()).toHaveLength(8);
  });

  it('uses the same reversible category filter for tiles and the legend, rescaling meters', () => {
    render();
    const category = host.querySelector<HTMLButtonElement>('button[title="Show only Results"]');
    expect(category).not.toBeNull();
    act(() => category!.click());
    expect(category?.getAttribute('aria-pressed')).toBe('true');
    expect(host.textContent).toContain('Items · Results');
    expect(host.textContent).toContain('Item count: 8');
    expect(labels()).not.toContain('Read');
    expect(rows()[0].querySelector<HTMLElement>('[role="meter"] > i')?.style.width).toBe('100%');
    expect(host.querySelector('button[aria-expanded]')).toBeNull();
    const resultTile = tiles().find(
      (tile) => tile.title.includes('Results') && tile.title.includes('Search')
    )!;
    act(() => resultTile.click());
    expect(host.textContent).toContain('Item count: 10');
    expect(category?.getAttribute('aria-pressed')).toBe('false');
    const toolTile = tiles().find((tile) => tile.title.includes('Read'))!;
    act(() => toolTile.click());
    expect(labels()).toEqual(['Search', 'Read']);
    act(() => toolTile.click());
    expect(rows()).toHaveLength(8);
  });

  it('highlights only the matching tile on row hover and the whole category on keyboard focus', () => {
    render();
    expect(rows()).toHaveLength(8);
    const [search, other] = rows();
    const tool = tiles().find(
      (tile) => tile.title.includes('Search') && tile.title.includes('Tools')
    )!;
    const read = tiles().find((tile) => tile.title.includes('Read'))!;
    const result = tiles().find(
      (tile) => tile.title.includes('Search') && tile.title.includes('Results')
    )!;
    act(() => {
      search.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    });
    expect(tool.style.opacity).toBe('1');
    expect(Number(read.style.opacity)).toBeLessThan(1);
    expect(Number(result.style.opacity)).toBeLessThan(1);
    act(() => {
      search.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
    });
    expect(result.style.opacity).toBe('1');
    act(() => other.focus());
    expect(document.activeElement).toBe(other);
    expect(Number(tool.style.opacity)).toBeLessThan(1);
    const category = host.querySelector<HTMLButtonElement>('button[title="Show only Tools"]')!;
    act(() => category.focus());
    expect(tool.style.opacity).toBe('1');
    expect(read.style.opacity).toBe('1');
    expect(Number(result.style.opacity)).toBeLessThan(1);
    act(() => read.focus());
    expect(Number(tool.style.opacity)).toBeLessThan(1);
    act(() => read.blur());
    expect(tool.style.opacity).toBe('1');
  });

  it('keeps the focused row linked when resizing turns an aggregate into individual tiles', () => {
    let resize!: () => void;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    const items = [
      { label: 'Large', count: 1, tokens: 900 },
      ...Array.from({ length: 10 }, (_, i) => ({ label: `Small ${i}`, count: 1, tokens: 10 })),
    ];
    render({
      estimate: 1000,
      capacity: 1000,
      classes: [{ key: 'tools', label: 'Tools', tokens: 1000, items }],
    });
    act(() => rows()[1].focus());
    expect(tiles().find((tile) => tile.title.includes('Other items (10)'))?.style.opacity).toBe(
      '1'
    );
    const map = host.querySelector('[data-slot="context-map-treemap"]')!;
    Object.defineProperty(map, 'clientWidth', { value: 900 });
    act(() => resize());
    expect(tiles().find((tile) => tile.title.includes('Small 0'))?.style.opacity).toBe('1');
    expect(tiles().filter((tile) => tile.style.opacity === '1')).toHaveLength(1);
  });

  it('shows a chronological input trend only for two or more real samples', () => {
    render({ series: [100] });
    expect(host.querySelector('svg')).toBeNull();
    render({ series: [100, 200, 150] });
    const chart = host.querySelector('svg[role="img"]');
    expect(chart?.getAttribute('aria-label')).toBe('Input predictions for the last 3 requests');
    expect(chart?.querySelector('polyline')?.getAttribute('points')?.split(' ')).toHaveLength(3);
    expect(Array.from(chart!.querySelectorAll('circle title'), (el) => el.textContent)).toEqual([
      'Request 1: 100 predicted input tokens',
      'Request 2: 200 predicted input tokens',
      'Request 3: 150 predicted input tokens',
    ]);
    render({ series: [0, 0] });
    expect(host.querySelector('polyline')?.getAttribute('points')).not.toMatch(/NaN|Infinity/);
  });

  it('identifies reconstructed estimates and skips invalid samples', () => {
    render({ series: [100, Number.NaN, -1], reconstructed: true });
    expect(host.querySelector('svg')).toBeNull();
    render({ series: [100, 250], reconstructed: true });
    expect(host.textContent).toContain('Reconstructed input estimates for 2 requests');
    expect(host.querySelector('svg')?.getAttribute('aria-label')).toBe(
      'Reconstructed input estimates for 2 requests'
    );
  });

  it('does not treat missing capacity as full or invent data for a legacy class', () => {
    render({ capacity: 0, classes: [{ key: 'tools', label: 'Tools', tokens: 1180 }] });
    expect(host.querySelector('.text-destructive, .text-warning')).toBeNull();
    expect(host.textContent).not.toContain('Unused');
    expect(host.querySelector('[data-slot="context-map-items"]')).toBeNull();
    expect(host.querySelector('svg')).toBeNull();
    render({ capacity: 2000, warningPercent: 50, compressionPercent: 60 });
    expect(host.querySelector('.text-warning')?.textContent).toBe('1,180');
  });
});
