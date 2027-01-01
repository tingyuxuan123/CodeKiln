// @vitest-environment happy-dom
import { act, type ComponentProps, type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { StudioInlineText } from '../vetta/src/canvas/LayerFields';
import { LayerProperties } from '../vetta/src/canvas/LayerProperties';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import type { EditableLayer } from '../vetta/src/vetd/layer-source';
import { QuickExportSection } from './QuickExportSection';
import { StudioElementProperties } from './StudioElementProperties';
import { defaultOptions, StudioInspector } from './StudioInspector';
import { StudioContext, StudioInspectorActionContext } from './StudioShell';
import { ThemeTokensProvider } from './ThemeTokensContext';

vi.mock('@vetta-org/plugin-sdk', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const source = 'export default () => <main style={{background:"#123",display:"flex"}}>Hi</main>';
const frames = [0, 13, 80].map((x, i) => ({
  id: String(i),
  file: `frames/${i}.tsx`,
  meta: { title: `item-${i}`, width: 20, height: 100 },
  x,
  y: 5 * i,
  width: 20,
  height: 100,
  title: `item-${i}`,
}));
const session = {
  manifest: { frames },
  readThemeCss: async () => '',
  readFrameSource: async () => source,
  on: () => ({ dispose: vi.fn() }),
  updateFramePlacements: vi.fn(),
  saveLayerEdit: vi.fn(async () => true),
} as unknown as DesignSession;
const base: ComponentProps<typeof StudioInspector> = {
  session,
  options: defaultOptions,
  onOptions: vi.fn(),
  editable: true,
  selection: [],
  layer: false,
  layerSlot: vi.fn(),
  onRename: vi.fn(),
  onPreviewFrame: vi.fn(),
  onResize: vi.fn(),
  onToggleExpanded: vi.fn(),
  sourceRevision: 0,
  onRootEdit: vi.fn(),
  expandable: true,
};
let dispose: () => void;
afterEach(() => {
  dispose?.();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
async function mount(children: ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  dispose = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(
      <ThemeTokensProvider session={session}>
        <StudioContext.Provider value={{ right: 260 } as never}>{children}</StudioContext.Provider>
      </ThemeTokensProvider>
    )
  );
  return host;
}
const click = (el: Element | null) =>
  act(async () => {
    (el as HTMLButtonElement).click();
  });
const noNative = (host: Element) =>
  expect(host.querySelector('select,input[type=color],input[type=checkbox]')).toBeNull();
it('canvas starts clean and exposes a document color shortcut and accessible toggles', async () => {
  const shortcut = vi.fn();
  const host = await mount(<StudioInspector {...base} onShowVariables={shortcut} />);
  expect(defaultOptions.grid).toBe('none');
  noNative(host);
  await click(host.querySelector('[data-open-variables]'));
  expect(shortcut).toHaveBeenCalledOnce();
  await click(host.querySelector('[role=switch]'));
  expect(base.onOptions).toHaveBeenCalledWith({ ...defaultOptions, snap: false });
});
it('frame has 8 alignment controls, clipping, segmented layout, fills and a pinned export strip with no native controls', async () => {
  const frame = frames[0];
  const host = await mount(
    <StudioInspector
      {...base}
      selection={[frame]}
      footer={<QuickExportSection frame={frame} session={session} capture={vi.fn()} />}
    />
  );
  noNative(host);
  expect(host.querySelectorAll('[data-studio-alignment] button')).toHaveLength(8);
  expect(host.querySelector('[data-quick-export]')).toBeTruthy();
  await click(host.querySelector('[data-frame-root] [role=switch]'));
  expect(session.saveLayerEdit).toHaveBeenCalledExactlyOnceWith(
    frame.id,
    source,
    expect.stringContaining('overflow: "hidden"')
  );
});
it('multi-frame equal spacing changes only middle coordinates in one transaction', async () => {
  const host = await mount(<StudioInspector {...base} selection={frames} />);
  await click(host.querySelector('[aria-label="layer.align.distributeX"]'));
  expect(session.updateFramePlacements).toHaveBeenCalledExactlyOnceWith(
    new Map([['1', { x: 40 }]])
  );
});
const layer: EditableLayer = {
  index: 0,
  line: 1,
  kind: 'text',
  text: 'hi',
  style: {
    width: 80,
    height: 40,
    left: 10,
    top: 5,
    display: 'flex',
    background: '#abc',
    boxShadow: '0 1px 4px #456',
  },
};

it('inline text and caret resolve the design theme rather than a host variable or its fallback', async () => {
  const themed = { ...session, readThemeCss: async () => '@theme { --color-on-dark: #fefefe; }' };
  const host = await mount(
    <ThemeTokensProvider session={themed as DesignSession}>
      <StudioInlineText
        layer={{ ...layer, style: { ...layer.style, color: 'var(--color-on-dark, #000)' } }}
        box={{ left: 10, top: 5, width: 80, height: 40 }}
        actions={{ preview: vi.fn(), commit: vi.fn() }}
        flow={false}
        onFinish={vi.fn()}
      />
    </ThemeTokensProvider>
  );
  const input = host.querySelector('textarea')!;
  expect(input.style.color).toBe('#fefefe');
  expect(input.style.caretColor).toBe('#fefefe');
});
it.each(['text', 'image', 'shape'] as const)(
  'Studio %s inspector uses custom controls for all paints and sections',
  async (kind) => {
    const host = await mount(
      <LayerProperties layer={{ ...layer, kind }} actions={{ preview: vi.fn(), commit: vi.fn() }} />
    );
    noNative(host);
    expect(host.querySelectorAll('[data-studio-alignment] button')).toHaveLength(8);
    expect(host.querySelectorAll('[data-studio-section]').length).toBeGreaterThanOrEqual(4);
    expect(host.querySelector('[data-studio-color] [data-toggle-color]')).toBeTruthy();
  }
);
it('mixed paint has an explicit replacement instead of silently adopting the first layer', async () => {
  const commit = vi.fn();
  const host = await mount(
    <LayerProperties
      layer={layer}
      layers={[layer, { ...layer, index: 1, style: { ...layer.style, background: '#def' } }]}
      actions={{ preview: vi.fn(), commit }}
    />
  );
  expect(commit).not.toHaveBeenCalled();
  await click(host.querySelector('[data-replace-fills]'));
  expect(commit).toHaveBeenCalledExactlyOnceWith({ style: { background: '#abc' } });
});

it('uses authored height mode to distinguish wrapped and fixed text after DOM measurement', async () => {
  const selected = {
    ...layer,
    style: { ...layer.style, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  };
  const host = await mount(
    <StudioElementProperties
      layer={selected}
      item={{ key: '1:12345678', name: 'Test', style: selected.style, kind: 'text', tag: 'p' }}
      actions={{ commit: vi.fn(), preview: vi.fn() }}
      waiting={false}
    />
  );
  noNative(host);
  expect(host.querySelector('[aria-label="固定文本框"]')?.getAttribute('aria-pressed')).toBe(
    'true'
  );
});

it('multi-instance selection keeps alignment and edits styles only through the batch channel', async () => {
  const commit = vi.fn(),
    align = vi.fn();
  const batch = { preview: vi.fn(), commit: vi.fn() };
  const host = await mount(
    <StudioElementProperties
      layer={layer}
      layers={[layer, { ...layer, index: 1 }]}
      batch={batch}
      onAlign={align}
      item={{ kind: 'text', key: '1:12345678', name: 'row', style: layer.style, instances: 2 }}
      waiting={false}
      actions={{ commit, preview: vi.fn() }}
    />
  );
  noNative(host);
  expect(host.querySelector('textarea')).toBeNull();
  expect(host.querySelectorAll('[data-studio-alignment] button')).toHaveLength(8);
  expect(host.querySelector('input[aria-label="layer.width"]')).toBeTruthy();
  await click(host.querySelector('[aria-label="layer.align.left"]'));
  expect(align).toHaveBeenCalledExactlyOnceWith('left');
  await click(host.querySelector('[aria-label="layer.italic"]'));
  expect(batch.commit).toHaveBeenCalledExactlyOnceWith([
    { index: 0, patch: { style: { fontStyle: 'italic' } } },
    { index: 1, patch: { style: { fontStyle: 'italic' } } },
  ]);
  expect(commit).not.toHaveBeenCalled();
});

function RequestProbe({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState(11);
  return (
    <StudioInspectorActionContext.Provider value={{ layoutRequest: request, cropRequest: request }}>
      <button data-request="" type="button" onClick={() => setRequest((n) => n + 1)}>
        Action
      </button>
      {children}
    </StudioInspectorActionContext.Provider>
  );
}

it('a top-bar request is consumed once and never replayed on mount or in a read-only inspector', async () => {
  const host = await mount(
    <RequestProbe>
      <StudioInspector {...base} selection={[frames[0]]} />
      <StudioInspector {...base} editable={false} selection={[frames[1]]} />
    </RequestProbe>
  );
  expect(session.saveLayerEdit).not.toHaveBeenCalled();
  await click(host.querySelector('[data-request]'));
  expect(session.saveLayerEdit).toHaveBeenCalledExactlyOnceWith(
    '0',
    source,
    expect.stringContaining('"block"')
  );
});

it('crop action targets the current image only and Escape retires its overlay', async () => {
  const host = await mount(
    <RequestProbe>
      <div data-layer-surface="">
        <div data-layer-selection="0" />
      </div>
      <LayerProperties
        layer={{ ...layer, kind: 'image' }}
        actions={{ preview: vi.fn(), commit: vi.fn() }}
      />
    </RequestProbe>
  );
  const overlay = () => host.querySelector('[data-layer-selection] button');
  expect(overlay()).toBeNull();
  await click(host.querySelector('[data-request]'));
  expect(overlay()).toBeTruthy();
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });
  expect(overlay()).toBeNull();
});

it('solid fills stay single-row and switch to gradient from the color popover, while empty effects stay collapsed', async () => {
  const commit = vi.fn();
  const host = await mount(
    <LayerProperties
      layer={{ ...layer, kind: 'shape', style: { ...layer.style, boxShadow: 'none' } }}
      actions={{ preview: vi.fn(), commit }}
    />
  );
  // Solid fill renders directly as one color row without a separate fillType dropdown above it.
  expect(host.querySelector('[aria-label="layer.fillType"]')).toBeNull();
  expect(host.querySelector('[aria-label="宽度模式"]')?.getAttribute('aria-haspopup')).toBe(
    'listbox'
  );
  // Open the fill color swatch popover and switch solid -> linear gradient.
  const fillSwatch = host.querySelector<HTMLButtonElement>(
    '[data-studio-color] button[aria-haspopup="dialog"]'
  );
  await click(fillSwatch);
  const linear = document.querySelector<HTMLButtonElement>(
    '[role="dialog"] [aria-label="layer.fill.linear"]'
  );
  expect(linear).toBeTruthy();
  await click(linear);
  expect(commit).toHaveBeenCalledWith(
    expect.objectContaining({ style: { background: expect.stringMatching(/^linear-gradient\(/) } })
  );
  // Empty effects collapse to a single + trigger; clicking it adds blur and reveals the inputs + clear button.
  expect(host.querySelector('[data-clear-effect]')).toBeNull();
  await click(host.querySelector('[data-add-effect]'));
  expect(commit).toHaveBeenLastCalledWith({ style: { filter: 'blur(4px)' } });
  expect(host.querySelector('[data-clear-effect]')).toBeTruthy();
  await click(host.querySelector('[data-clear-effect]'));
  expect(commit).toHaveBeenLastCalledWith({
    style: { filter: 'none', backdropFilter: 'none' },
  });
});
