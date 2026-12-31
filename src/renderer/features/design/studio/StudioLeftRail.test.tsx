import { elementRevision } from '@design-engine/src/source-revision';
import { act, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { LayerList } from '../vetta/src/canvas/LayerList';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import type { VetdManifest } from '../vetta/src/vetd/manifest-types';
import { initialWidths } from './layout';
import { StudioLayerTreeProvider } from './StudioLayerTreeProvider';
import { StudioLeftRail } from './StudioLeftRail';
import { StudioContext } from './StudioShell';
import { ThemeTokensProvider } from './ThemeTokensContext';

vi.mock('@vetta-org/plugin-sdk', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const source =
  'export default () => <main><section data-layer-name="Card"><span>Needle</span><div data-layer-name="Else" /></section></main>';
const address = `frames/b.tsx:1:${source.indexOf('<span>')}`;
let dispose: () => void;
afterEach(() => {
  dispose();
  vi.unstubAllGlobals();
});

async function setup(stale = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  dispose = () => {
    act(() => root.unmount());
    host.remove();
  };
  let css = '@theme { --color-one: #123; }';
  const readFrameSource = vi.fn(async (id: string) =>
    id === 'b' ? source : 'export default () => <p>Other</p>'
  );
  const save = vi.fn(async (before: string, after: string) => {
    if (before !== css) return false;
    css = after;
    return true;
  });
  const manifest: VetdManifest = {
    version: 1,
    type: 'vetta-design',
    canvas: { x: 0, y: 0, zoom: 1 },
    frames: ['a', 'b'].map((id, i) => ({
      id,
      file: `frames/${id}.tsx`,
      title: id.toUpperCase(),
      x: i * 400,
      y: 0,
      width: 320,
      height: 640,
      meta: { width: 320, height: 640, title: id },
    })),
  };
  const session = {
    manifest,
    readFrameSource,
    replaceThemeCss: save,
    readThemeCss: async () => css,
    on: () => ({ dispose() {} }),
  } as unknown as DesignSession;
  const locate = vi.fn(),
    pick = vi.fn(),
    fit = vi.fn(),
    preset = vi.fn(),
    command = vi.fn(),
    menu = vi.fn(),
    rename = vi.fn(),
    move = vi.fn();
  const layers = [
    {
      index: 0,
      line: 1,
      column: source.indexOf('<span>'),
      name: 'Needle',
      kind: 'text' as const,
      style: {},
    },
    {
      index: 1,
      line: 1,
      column: source.indexOf('<div'),
      name: 'Active instance',
      kind: 'text' as const,
      style: {},
    },
  ];
  function Body({ revision, request }: { revision: number; request: number }) {
    const [slot, setSlot] = useState<HTMLDivElement | null>(null);
    const [active, setActive] = useState<string | null>(null);
    const [renaming, setRenaming] = useState<number | null>(null);
    return (
      <>
        <StudioLeftRail
          manifest={manifest}
          session={session}
          selected={active ? [active] : []}
          activeFrameId={active}
          activeLayerTargets={active ? [address] : []}
          activity={new Map()}
          editable
          onLocate={locate}
          layerSlot={setSlot}
          sourceRevision={revision}
          onAdd={vi.fn()}
          onFind={vi.fn()}
          onRename={vi.fn()}
          variablesRequest={request}
          onOpenDesignSystem={preset}
          onFitLayer={fit}
          onPickLayer={(id, target, fly) => {
            pick(id, target, fly);
            setActive(id);
          }}
        />
        {slot &&
          active &&
          createPortal(
            <LayerList
              layers={layers}
              selectedIndices={[0]}
              locked={new Set()}
              structural
              sourceVersion={elementRevision(stale ? source.replace('Needle', 'Other') : source)}
              onMove={move}
              canContain={() => true}
              onPick={vi.fn()}
              onCommand={command}
              onMenu={menu}
              renaming={renaming}
              setRenaming={setRenaming}
              onRename={rename}
            />,
            slot
          )}
      </>
    );
  }
  const render = (revision = 1, request = 0) =>
    act(async () =>
      root.render(
        <StudioContext.Provider
          value={{ top: null, left: 260, right: 260, widths: initialWidths, resize: vi.fn() }}
        >
          <ThemeTokensProvider session={session}>
            <StudioLayerTreeProvider>
              <Body revision={revision} request={request} />
            </StudioLayerTreeProvider>
          </ThemeTokensProvider>
        </StudioContext.Provider>
      )
    );
  await render();
  const get = (s: string) => host.querySelector<HTMLElement>(s)!;
  const click = (s: string) => act(async () => get(s).click());
  const change = (s: string, value: string) =>
    act(async () => {
      const node = get(s);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value);
      node.dispatchEvent(new Event('input', { bubbles: true }));
    });
  return {
    get,
    host,
    click,
    change,
    read: () => css,
    readFrameSource,
    save,
    render,
    locate,
    pick,
    fit,
    preset,
    command,
    menu,
    rename,
    move,
  };
}

it('lazily expands inactive frames, filters across frames and hands the selection to one live tree without a second search field', async () => {
  const { get, click, change, host, readFrameSource, pick, fit, render } = await setup();
  expect(readFrameSource).not.toHaveBeenCalled();
  await click('[data-expand-frame="b"]');
  expect(readFrameSource).toHaveBeenCalledExactlyOnceWith('b');
  expect(get(`[data-layer-target="${address}"]`).textContent).toContain('Needle');
  await click('[data-expand-frame="b"]');
  await click('[data-expand-frame="b"]');
  expect(readFrameSource).toHaveBeenCalledOnce();
  await change('input[type=search]', 'needle');
  expect(get('[data-studio-frame="a"]')).toBeNull();
  expect(host.textContent).not.toContain('Else');
  expect(host.textContent).toContain('Card');
  await click(`[data-layer-target="${address}"]`);
  expect(pick).toHaveBeenCalledWith('b', address, false);
  expect(host.querySelectorAll('input[type=search]')).toHaveLength(1);
  expect(get('[data-studio-layer-tree] [data-layer-row="0"]')).toBeTruthy();
  expect(get('[data-layer-row="1"]')).toBeNull();
  await act(async () => {
    get('[data-layer-row="0"] svg').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });
  expect(fit).toHaveBeenCalledOnce();
  await render(2);
  expect(readFrameSource.mock.calls.filter(([id]) => id === 'a')).toHaveLength(2);
});

it('finds names from the running instance, and distinguishes frame selection, fit, rename and collapse', async () => {
  const { click, change, locate, get, host } = await setup();
  await click('[data-studio-frame="a"]');
  expect(locate).toHaveBeenLastCalledWith('a', false, false);
  await act(async () => {
    get('[data-studio-frame="a"] svg').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });
  expect(locate).toHaveBeenLastCalledWith('a', false, true);
  await act(async () => {
    get('[data-studio-frame="a"] span').dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true })
    );
  });
  expect(get('[data-frame-branch="a"] input')).toBeTruthy();
  await click('[data-expand-frame="b"]');
  await click(`[data-layer-target="${address}"]`);
  await change('input[type=search]', 'active instance');
  expect(get('[data-frame-branch="b"]').classList.contains('hidden')).toBe(false);
  expect(host.textContent).not.toContain('layer.noMatches');
  expect(get('[data-layer-row="1"]')).toBeTruthy();
  await click('button[title="全部折叠"]');
  expect(get('[data-expand-frame="b"]').getAttribute('aria-expanded')).toBe('false');
});

it('does not change the wrong item after a missed source revision', async () => {
  const { click, get, command } = await setup(true);
  await click('[data-expand-frame="b"]');
  await act(async () => {
    get(`[data-layer-target="${address}"]`)
      .parentElement!.querySelector<HTMLButtonElement>('[data-static-action="visibility"]')!
      .click();
  });
  expect(command).not.toHaveBeenCalled();
});

it('forwards an inactive drop to the live tree, after proving both endpoints within the same frame', async () => {
  const { get, click, move } = await setup();
  await click('[data-expand-frame="b"]');
  await click('[data-expand-frame="a"]');
  const from = get(`[data-layer-target="${address}"]`).parentElement!;
  const to = get(`[data-layer-target="frames/b.tsx:1:${source.indexOf('<div')}"]`).parentElement!;
  const other = get('[data-frame-branch="a"] [data-layer-target]').parentElement!;
  const dataTransfer = new DataTransfer();
  const fire = (node: HTMLElement, type: string, clientY = 1) =>
    act(async () => {
      const event = new MouseEvent(type, { clientY, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
      node.dispatchEvent(event);
    });
  to.getBoundingClientRect = () => new DOMRect(0, 0, 120, 28);
  expect(from.getAttribute('draggable')).toBe('true');
  await fire(from, 'dragstart');
  await fire(other, 'drop');
  expect(move).not.toHaveBeenCalled();
  await fire(to, 'dragover', 14);
  expect(get('[data-insertion="inside"]')).toBeTruthy();
  await fire(to, 'drop', 14);
  expect(move).toHaveBeenCalledExactlyOnceWith(0, 1, 'inside');
});

it.each(['lock', 'visibility', 'menu', 'rename'])(
  'hands inactive %s to the uniquely restored live row once',
  async (action) => {
    const { click, get, command, menu, render, change, rename } = await setup();
    await click('[data-expand-frame="b"]');
    const target = `[data-layer-target="${address}"]`;
    if (action === 'menu' || action === 'rename')
      await act(async () => {
        get(`${target} span`).dispatchEvent(
          new MouseEvent(action === 'menu' ? 'contextmenu' : 'dblclick', {
            bubbles: true,
            cancelable: true,
          })
        );
      });
    else
      await act(async () => {
        get(target)
          .parentElement!.querySelector<HTMLButtonElement>(`[data-static-action="${action}"]`)!
          .click();
      });
    await render();
    if (action === 'menu') expect(menu).toHaveBeenCalledOnce();
    else if (action === 'rename') {
      await change('input[aria-label="layer.rename"]', 'New');
      await act(async () => {
        get('input[aria-label="layer.rename"]').dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
        );
      });
      expect(rename).toHaveBeenCalledWith(0, 'New');
    } else expect(command).toHaveBeenCalledExactlyOnceWith(0, action);
  }
);

it('opens variables on request, commits add, rename and removal against the latest snapshot and exposes presets', async () => {
  const { get, host, click, render, read, save, change, preset } = await setup();
  await render(1, 1);
  expect(get('[data-studio-tab="variables"]').getAttribute('aria-selected')).toBe('true');
  expect(get('input[type=color]')).toBeNull();
  expect(host.querySelectorAll('[data-studio-color]')).toHaveLength(1);
  await click('[data-add-token]');
  expect(host.querySelectorAll('[data-studio-color]')).toHaveLength(2);
  const field = '[data-token-name="--color-one"]';
  await change(field, 'primary');
  await act(async () => {
    get(field).focus();
    get(field).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(read()).toContain('--color-primary: #123;');
  await click('[data-theme-token="--color-primary"] [data-remove-color]');
  expect(read()).not.toContain('--color-primary');
  expect(save).toHaveBeenCalledTimes(3);
  await click('[data-open-design-system]');
  expect(preset).toHaveBeenCalledOnce();
});
