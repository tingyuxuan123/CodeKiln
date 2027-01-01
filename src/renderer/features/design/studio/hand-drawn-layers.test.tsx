import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { StudioInlineText } from '../vetta/src/canvas/LayerFields';
import { type ElementTree, LayerList } from '../vetta/src/canvas/LayerList';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import type { EditableLayer } from '../vetta/src/vetd/layer-source';
import { FrameTreeRows } from './FrameTreeRows';
import { frameTreeCache } from './frame-tree-cache';
import { StudioElementProperties } from './StudioElementProperties';
import { StudioLayerTreeProvider } from './StudioLayerTreeProvider';
import { ThemeTokensProvider } from './ThemeTokensContext';

vi.mock('@vetta-org/plugin-sdk', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const session = {
  readThemeCss: async () => '',
  on: () => ({ dispose() {} }),
} as unknown as DesignSession;
let dispose: () => void;
afterEach(() => {
  dispose?.();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(children: ReactNode, themed = true) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  dispose = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(
      themed ? <ThemeTokensProvider session={session}>{children}</ThemeTokensProvider> : children
    )
  );
  return host;
}

const box = { left: 10, top: 20, width: 73.25, height: 22 };
const text: EditableLayer = {
  index: 2,
  line: 1,
  kind: 'text',
  handDrawn: true,
  text: 'Hello',
  style: box,
};
const layers: EditableLayer[] = [
  { index: 0, line: 1, kind: 'group', style: {} },
  { index: 1, line: 1, kind: 'shape', handDrawn: true, style: { ...box, zIndex: 3 } },
  text,
  { index: 3, line: 1, kind: 'group', handDrawn: true, style: box, name: 'Card' },
  { index: 4, line: 1, kind: 'shape', handDrawn: true, style: { ...box, borderRadius: '50%' } },
  { index: 5, line: 1, kind: 'shape', handDrawn: true, style: box, name: 'Star' },
  { index: 6, line: 1, kind: 'image', handDrawn: true, style: box, tag: 'svg' },
];
const tree: ElementTree = ['1', '1.1', '1.2', '1.3', '1.3.1', '1.3.2', '1.4'].map((path, i) => ({
  path: i === 0 ? [] : i === 4 || i === 5 ? [0, 3] : [0],
  key: `${path}:abcdef12`,
  branch: i === 0 || i === 3,
}));
const list = (items = layers, move = vi.fn()) => (
  <LayerList
    layers={items}
    tree={tree}
    artboardRoot={0}
    structural={false}
    selectedIndices={[]}
    locked={new Set()}
    onMove={move}
    canMove={() => true}
    onPick={vi.fn()}
    renaming={null}
    setRenaming={vi.fn()}
  />
);
const names = (host: Element, selector: string) =>
  [...host.querySelectorAll(selector)].map((el) => el.textContent);

it('keeps the static and measured drawing stacks top-first per sibling set, never reversing a subtree', async () => {
  const css = 'position:"absolute",left:10,top:20,width:73.25,height:22';
  const file = `export default () => <div style={{position:"relative"}}>
    <div style={{${css},zIndex:3}}/>
    <div style={{position:"absolute",left:10,top:20,width:"fit-content",height:"auto"}}>Hello</div>
    <div data-layer-name="Card" style={{${css}}}>
      <div style={{${css},borderRadius:"50%"}}/><div style={{${css}}} data-layer-name="Star"/>
    </div>
    <svg style={{${css}}}><path d="M0 0"/></svg>
  </div>`;
  const frame = await frameTreeCache({ readFrameSource: async () => file }, 0).read('home');
  const host = await mount(
    <StudioLayerTreeProvider>
      <FrameTreeRows frame={frame} editable query="" simple onPick={vi.fn()} />
      {list()}
    </StudioLayerTreeProvider>
  );
  const expected = ['layer.shape 1', '图标', 'Card', 'Star', 'layer.ellipse 1', 'Hello'];
  expect(names(host, '[data-layer-row]')).toEqual(expected);
  expect(names(host, '[data-layer-target]')).toEqual(expected);
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="layer.collapseBranch"]')!.click());
  expect(names(host, '[data-layer-target]')).toEqual(['layer.shape 1', '图标', 'Card', 'Hello']);
});

it('keeps mixed document siblings and Code Dock in DOM order; a drawn branch can still stack independently', async () => {
  const mixed = layers.map((layer) => (layer.index === 2 ? { ...layer, handDrawn: false } : layer));
  const host = await mount(
    <>
      <StudioLayerTreeProvider>{list(mixed)}</StudioLayerTreeProvider>
      {list()}
    </>
  );
  expect(
    [...host.querySelectorAll<HTMLElement>('[data-layer-row]')].map((el) => el.dataset.layerRow)
  ).toEqual(['1', '2', '3', '5', '4', '6', '1', '2', '3', '4', '5', '6']);
});

it('maps a visual drop above a drawing to the DOM position after it', async () => {
  const move = vi.fn();
  const host = await mount(<StudioLayerTreeProvider>{list(layers, move)}</StudioLayerTreeProvider>);
  const drag = (index: number, type: string) =>
    act(() => {
      const event = new MouseEvent(type, { clientY: -1, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: new DataTransfer() });
      host.querySelector(`[data-layer-row="${index}"]`)!.parentElement!.dispatchEvent(event);
    });
  drag(4, 'dragstart');
  drag(5, 'dragover');
  expect(host.querySelector('[data-insertion="before"]')).toBeTruthy();
  drag(5, 'drop');
  expect(move).toHaveBeenCalledExactlyOnceWith(4, 5, 'after');
});

const item = {
  key: '1.2:abcdef12',
  kind: text.kind,
  name: 'Hello',
  style: box,
  tag: 'div',
  widthMode: 'fit-content',
  heightMode: 'auto',
};
it('keeps measured Hug geometry and patches only the changed transform component', async () => {
  const layer = { ...text, style: { ...box, transform: 'rotate(25deg) scaleX(-1)' } };
  const actions = { preview: vi.fn(), commit: vi.fn() };
  const host = await mount(
    <StudioElementProperties layer={layer} actions={actions} item={item} waiting={false} />
  );
  const field = (name: string) =>
    host.querySelector<HTMLInputElement>(`[aria-label="layer.${name}"]`);
  expect(field('width')?.value).toBe('73.25');
  expect(field('rotation')?.value).toBe('25');
  expect(field('flipX')?.getAttribute('aria-pressed')).toBe('true');
  expect(field('background')).toBeNull();
  act(() => field('flipY')!.click());
  expect(actions.commit).toHaveBeenCalledExactlyOnceWith({
    style: { transform: 'rotate(25deg) scaleX(-1) scaleY(-1)' },
  });
});

it('keeps an explicitly authored transparent fill editable', async () => {
  const layer = { ...text, style: { ...box, background: 'rgba(0, 0, 0, 0)' } };
  const host = await mount(
    <StudioElementProperties
      layer={layer}
      actions={{ preview: vi.fn(), commit: vi.fn() }}
      item={item}
      waiting={false}
    />
  );
  expect(host.querySelector('input[aria-label="layer.background"]')).toBeTruthy();
});

it('does not grant transform controls to measured flow nodes without a theme provider', async () => {
  const layer = { ...text, handDrawn: false };
  const host = await mount(
    <StudioElementProperties
      layer={layer}
      actions={{ preview: vi.fn(), commit: vi.fn() }}
      item={item}
      waiting={false}
    />,
    false
  );
  expect(host.querySelector('[aria-label="layer.rotation"]')).toBeNull();
  expect(host.querySelector('[aria-label="layer.flipX"]')).toBeNull();
});

it.each([true, false])(
  'offers batch transforms only for an entirely safe drawing selection (safe=%s)',
  async (safe) => {
    const actions = { preview: vi.fn(), commit: vi.fn() };
    const batch = { preview: vi.fn(), commit: vi.fn() };
    const selection = [
      { ...layers[1], handDrawn: safe, style: { ...box, transform: 'rotate(12deg)' } },
      text,
    ];
    const host = await mount(
      <StudioElementProperties
        layer={text}
        layers={selection}
        actions={actions}
        batch={batch}
        item={item}
        waiting={false}
      />
    );
    const flip = host.querySelector<HTMLButtonElement>('[aria-label="layer.flipX"]');
    expect(!!flip).toBe(safe);
    if (flip) {
      act(() => flip.click());
      expect(batch.commit).toHaveBeenCalledExactlyOnceWith([
        { index: 1, patch: { style: { transform: 'rotate(12deg) scaleX(-1)' } } },
        { index: 2, patch: { style: { transform: 'scaleX(-1)' } } },
      ]);
      expect(actions.commit).not.toHaveBeenCalled();
    }
  }
);

it('enabling canvas detail handles does not turn measured Hug text edits into fixed width writes', async () => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200);
  const actions = { preview: vi.fn(), commit: vi.fn() };
  const host = await mount(
    <StudioInlineText
      layer={text}
      actions={actions}
      flow={false}
      box={box}
      widthMode="fit-content"
      heightMode="auto"
      onFinish={vi.fn()}
    />
  );
  const input = host.querySelector('textarea')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      input,
      'Longer text'
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(actions.commit).toHaveBeenCalledExactlyOnceWith({ text: 'Longer text' });
});
