import { type ElementLayer, elementRules, updateElementRule } from '@design-engine/src/element-styles';
import { elementRevision } from '@design-engine/src/source-revision';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { StudioLayerTreeProvider } from '../../studio/StudioLayerTreeProvider';
import { ThemeTokensProvider } from '../../studio/ThemeTokensContext';
import { LayerEditor, type LayerEditorProps } from '../src/canvas/LayerEditor';
import { LayerLocks } from '../src/canvas/layer-locks';
import type { DesignSession } from '../src/vetd/design-session';
import { layerTree } from '../src/vetd/layer-structure';

vi.mock('@vetta-org/plugin-sdk', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../src/plugin-context', () => ({ notify: vi.fn() }));

const dynamic = 'export default () => <Orders />';
const fixed = 'export default () => <main style={{display:"flex"}}><p className="text-sm font-bold" style={{width:80}}>A</p><p className="text-lg" style={{width:160}}>B</p><p>C</p></main>';
const items: ElementLayer[] = ['A', 'B', 'C'].map((text, i) => ({
  key: `1.${i + 1}:ab123456`, kind: 'text', text, name: text, tag: 'p',
  source: 'components/Orders.tsx:1:40', instances: 3, translate: 'none', inline: false,
  style: {
    left: i * 100, top: i * 5, width: 80 + 80 * i, height: 30, borderRadius: i * 2,
    opacity: i ? 0.7 : 1, color: i ? '#123' : '#456', background: i ? '#abc' : '#def',
    fontSize: i ? 18 : 14, border: i ? '2px dashed #123' : '3px dotted #456',
    boxShadow: i ? 'inset 1px 2px 3px 4px #123' : '5px 6px 7px 8px #456',
  },
}));

function measured(source: string) {
  const tree = layerTree(source, 'home')!;
  return items.map((item, i) => ({ ...item, source: tree.location(tree.nodes.get(String(i))!),
    revision: elementRevision(source), instances: 1 }));
}

let dispose: () => void;
afterEach(() => { dispose?.(); vi.unstubAllGlobals(); });

async function mount(initial = dynamic, rows = items) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const body = document.body.appendChild(document.createElement('div'));
  body.dataset.studioBody = '';
  const [left, right, world, host] = Array.from({ length: 4 }, () => body.appendChild(document.createElement('div')));
  const root = createRoot(host);
  dispose = () => { act(() => root.unmount()); body.remove(); };
  let file = initial;
  let replay: Parameters<DesignSession['onLayerReplay']>[0];
  let resize: () => void;
  const preview = vi.fn();
  const read = vi.fn(async () => rows);
  const save = vi.fn<DesignSession['saveLayerEdit']>(async (_, before, next, options) => {
    if (file !== before || !options?.verify || !(await options.verify())) return false;
    file = next;
    return true;
  });
  const session: LayerEditorProps['session'] = {
    readFrameSource: async () => file, saveLayerEdit: save,
    onLayerReplay: (fn) => { replay = fn; return { dispose: vi.fn() }; },
  };
  const theme = { readThemeCss: async () => '', on: () => ({ dispose: vi.fn() }) } as unknown as DesignSession;
  const props: LayerEditorProps = {
    studio: { left, right, onSelection: vi.fn(), onAsk: vi.fn() },
    frame: { id: 'home', file: 'frames/home.tsx', title: 'Test', x: 0, y: 0, width: 720, height: 480, meta: { title: 'Test', width: 720, height: 480 } },
    session, bridge: { previewElementStyle: preview, previewLayer: vi.fn(), readElementLayers: read,
      onLayerResize: (_, fn) => { resize = fn; return vi.fn(); } },
    view: { worldRef: { current: world }, containerRef: { current: host }, viewportRef: { current: { x: 0, y: 0, zoom: 1 } }, sizeRef: { current: { width: 1280, height: 900 } }, commitViewport: vi.fn(), zoomBy: vi.fn() },
    panActive: false, handActive: false, onHandChange: vi.fn(), onEditStart: vi.fn(), revision: 0, onClose: vi.fn(), locks: new LayerLocks(),
  };
  await act(async () => root.render(<ThemeTokensProvider session={theme}><StudioLayerTreeProvider><LayerEditor {...props} /></StudioLayerTreeProvider></ThemeTokensProvider>));
  const row = (index: number) => left.querySelector<HTMLButtonElement>(`[data-layer-row="${index}"]`)!;
  act(() => row(0).click());
  act(() => { row(1).dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true })); });
  expect(left.querySelectorAll('[data-layer-row][aria-pressed=true]')).toHaveLength(2);
  const field = (name: string) => right.querySelector<HTMLInputElement>(`input[aria-label="layer.${name}"]`)!;
  const type = (name: string, value: string) => {
    const input = field(name);
    expect(input, `missing ${name} field`).toBeTruthy();
    act(() => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const press = (name: string, key = 'Enter') => act(async () => {
    field(name).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }));
  });
  return { left, right, row, read, preview, save, field, type, press, file: () => file,
    refresh: (next: ElementLayer[]) => act(async () => { read.mockResolvedValue(next); resize(); }),
    undo: () => act(() => { replay('home', file, initial); file = initial; }),
  };
}

it('shows mixed fields, previews every selected instance, discards remeasured drafts and undoes one write', async () => {
  const before = updateElementRule(dynamic, items[0].key, { opacity: 0.9, left: 4 }, 'original')!;
  const { field, type, press, preview, save, file, undo, refresh } = await mount(before);
  for (const name of ['left', 'top', 'width', 'borderRadius', 'opacity', 'fontSize', 'color', 'background', 'strokeColor', 'strokeWidth', 'shadowColor']) {
    expect(field(name)?.placeholder, name).toBe('layer.mixed');
  }
  expect(field('height').value).toBe('30');
  type('width', '222');
  const changes = [{ key: items[0].key, style: { opacity: 0.9, left: 4, width: 222 }, text: 'original' }, { key: items[1].key, style: { width: 222 } }];
  expect(preview).toHaveBeenLastCalledWith('home', changes);
  await refresh(items.map((item, i) => i > 1 ? item : { ...item, style: { ...item.style, width: 222 } }));
  await press('width', 'Escape');
  expect(preview).toHaveBeenLastCalledWith('home', null);
  expect(field('width').placeholder).toBe('layer.mixed');
  expect(save).not.toHaveBeenCalled();
  type('width', '222');
  await press('width');
  expect(save).toHaveBeenCalledOnce();
  expect(elementRules(file())).toEqual(changes);
  expect(field('width').value).toBe('222');
  undo();
  expect(field('width').placeholder).toBe('layer.mixed');
  expect(preview).toHaveBeenLastCalledWith('home', null);
});

it.each([
  ['left', '20', { left: 20 }, { left: -80 }],
  ['top', '30', { top: 30 }, { top: 25 }],
  ['height', '48', { height: 48 }],
  ['borderRadius', '6', { borderRadius: 6 }],
  ['opacity', '50', { opacity: 0.5 }],
  ['fontSize', '28', { fontSize: 28 }],
  ['color', '3388cc', { color: '#3388cc' }],
  ['background', '3388cc', { background: '#3388cc' }],
  ['strokeWidth', '5', { border: '5px dotted #456' }, { border: '5px dashed #123' }],
  ['shadowColor', '3388cc', { boxShadow: '5px 6px 7px 8px #3388cc' }, { boxShadow: 'inset 1px 2px 3px 4px #3388cc' }],
] as const)('batch %s changes only that property and keeps untouched components', async (...[name, value, first, second]) => {
  const { type, press, preview, file, save } = await mount();
  type(name, value);
  const changes = [{ key: items[0].key, style: first }, { key: items[1].key, style: second ?? first }];
  expect(preview).toHaveBeenLastCalledWith('home', changes);
  await press(name);
  expect(elementRules(file())).toEqual(changes);
  expect(save).toHaveBeenCalledOnce();
});

it('does not derive text, image or SVG actions from only the primary layer', async () => {
  const { field, right } = await mount(dynamic, [items[0], { ...items[1], kind: 'image', tag: 'svg', text: undefined }]);
  expect(field('width')).toBeTruthy();
  expect(field('fontSize')).toBeNull();
  expect(field('color')).toBeNull();
  expect(right.querySelector('textarea,[aria-label="layer.objectFit"],[aria-label="layer.replaceImage"]')).toBeNull();
});

it('rejects a stale secondary target on commit even when its key still matches', async () => {
  const { type, press, preview, file, read } = await mount(fixed, measured(fixed));
  type('width', '190');
  const live = measured(fixed);
  live[0].instances = 2;
  read.mockResolvedValue(live);
  await press('width');
  expect(file()).toBe(fixed);
  expect(preview).toHaveBeenLastCalledWith('home', null);
});

it('rewrites selected same-line JSX only once, retains class-independent identity and keeps structural operations available', async () => {
  const { type, press, file, save, refresh, field } = await mount(fixed, measured(fixed));
  type('fontSize', '22');
  await press('fontSize');
  expect(save).toHaveBeenCalledOnce();
  const next = file();
  expect(elementRules(next)).toEqual([]);
  const tree = layerTree(next, 'home')!;
  expect(tree.nodes.get('0')).toMatchObject({ className: 'font-bold', style: { fontSize: 22, width: 80 } });
  expect(tree.nodes.get('1')?.style).toEqual({ fontSize: 22, width: 160 });
  expect(tree.nodes.get('2')?.style).toEqual({});
  expect(tree.canDelete('0')).toBe(true);
  await refresh(measured(next).map((item, i) => i === 2 ? item : { ...item, key: `1.${i + 1}:ba123456`, style: { ...item.style, fontSize: 22 } }));
  expect(field('fontSize')?.value).toBe('22');
  expect(field('width')?.placeholder).toBe('layer.mixed');
});

it('keeps selection, names and grouping after the Studio color → remove fill → stroke sequence', async () => {
  const source = `export default () => <main>
    <div data-layer-name="顶部导航背景" style={{position:"absolute",left:0,top:0,width:80,height:30,background:"#abc"}}/>
    <div style={{position:"absolute",left:100,top:5,width:160,height:30,borderRadius:"50%",background:"#123"}}/>
    <div style={{position:"absolute",left:200,top:10,width:"fit-content",height:"auto"}}>文字</div>
  </main>`;
  const drawing = (file: string): ElementLayer[] => {
    const ast = layerTree(file, 'home')!;
    return measured(file).map((item, i) => ({
      ...item, tag: 'div', kind: i === 2 ? 'text' : 'shape', text: i === 2 ? '文字' : undefined,
      name: i === 2 ? '文字' : '', style: { ...ast.nodes.get(String(i))!.style, width: 80 + 80 * i, height: 30 },
    }));
  };
  const { type, press, right, row, refresh, file, save, field } = await mount(source, drawing(source));
  type('background', '2B2233');
  await press('background');
  const check = async (step: number) => {
    expect(save).toHaveBeenCalledTimes(step);
    expect(elementRules(file())).toEqual([]);
    expect(file()).not.toContain('backgroundImage');
    await refresh(drawing(file()));
    expect(row(0).textContent).toBe('顶部导航背景');
    expect(row(1).textContent).toBe('layer.ellipse 2');
    expect([0, 1].map(i => row(i).getAttribute('aria-pressed'))).toEqual(['true', 'true']);
  };
  await check(1);
  expect(field('background').value.toLowerCase()).toBe('2b2233');
  await act(async () => right.querySelector<HTMLButtonElement>('[aria-label="layer.removeFill"]')!.click());
  await check(2);
  expect(field('background')).toBeNull();
  await act(async () => right.querySelector<HTMLButtonElement>('[aria-label="layer.stroke"]')!.click());
  await check(3);
  const ast = layerTree(file(), 'home', drawing(file()))!;
  expect(ast.nodes.get('0')?.style).toMatchObject({ background: 'none', border: '1px solid #000000' });
  expect(ast.groupLayers(['0', '1'])).toContain('编组');
  expect(ast.wrapWithAutoLayout(['0', '1'])).toContain('自动布局');
});

it('uses the same static path for alignment without freezing flow sizes', async () => {
  const { right, file } = await mount(fixed, measured(fixed));
  await act(async () => right.querySelector<HTMLButtonElement>('[aria-label="layer.align.left"]')!.click());
  expect(elementRules(file())).toEqual([]);
  const tree = layerTree(file(), 'home')!;
  expect(tree.nodes.get('0')?.style).toEqual({ width: 80 });
  expect(tree.nodes.get('1')?.style).toEqual({ width: 160, translate: '-100px 0px' });
  expect(tree.nodes.get('2')?.style).toEqual({});
});
