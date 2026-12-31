import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { LayerProperties } from '../src/canvas/LayerProperties';
import { ElementProperties } from '../src/canvas/ElementLayers';
import type { EditableLayer } from '../src/vetd/layer-source';
import { parseFills, parseShadows } from '../src/vetd/layer-style';

vi.mock('@vetta-org/plugin-sdk', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let dispose: () => void;
afterEach(() => { dispose(); vi.unstubAllGlobals(); });

function mount(flow: boolean, kind: EditableLayer['kind'] = 'text') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  dispose = () => { act(() => root.unmount()); host.remove(); };
  const layer = { index: 0, line: 1, kind, text: 'demo', style: { display: 'flex', flexDirection: 'column', width: 100, height: 24, left: 0, top: 0, background: '#abc', boxShadow: '0 2px 4px #123', filter: 'blur(2px)' } };
  const actions = { commit: vi.fn(), preview: vi.fn() };
  act(() => root.render(flow ? <ElementProperties layer={layer} item={{...layer, name:'demo', key:'1:12345678', tag: kind === 'image' ? 'img' : 'div'}} actions={actions} waiting={false} /> : <LayerProperties layer={layer} actions={actions} />));
  const find = (label: string) => host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  const click = (label: string) => act(() => find(label).click());
  const change = (label:string, value: string) => act(() => {
    const field = find(label);
    if (field instanceof HTMLSelectElement) {
      field.value = value;
      field.dispatchEvent(new Event('change', { bubbles:true }));
    } else {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', {bubbles:true}));
    }
  });
  const enter = (label:string,value:string) => {
    change(label,value);
    act(() => { find(label).dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter'})); });
  };
  return {find, click, change, enter, ...actions};
}

it.each([true, false])('两种图层选择共用 Flex、尺寸、三态内距与独立描边 (%s)', flow => {
  const {click, change, enter, commit} = mount(flow);
  click('右上对齐');
  expect(commit).toHaveBeenLastCalledWith({style:{justifyContent:'flex-start',alignItems:'flex-end'}});
  change('宽度模式','fit-content');
  expect(commit).toHaveBeenLastCalledWith({style:{width:'fit-content'}});
  enter('最小宽度','88');
  expect(commit).toHaveBeenLastCalledWith({style:{minWidth:88}});
  enter('扩展比例','2');
  expect(commit).toHaveBeenLastCalledWith({style:{flexGrow:2}});
  change('自身对齐','stretch');
  expect(commit).toHaveBeenLastCalledWith({style:{alignSelf:'stretch'}});
  click('内边距按轴');
  enter('水平内边距','16');
  expect(commit).toHaveBeenLastCalledWith({style:{paddingLeft:16,paddingRight:16}});
  click('描边分边');
  enter('下描边','2');
  expect(commit).toHaveBeenLastCalledWith({style:{borderBottom:'2px solid #000000'}});
  change('语义字重','700');
  expect(commit).toHaveBeenLastCalledWith({style:{fontWeight:700}});
  change('文字垂直对齐','center');
  expect(commit).toHaveBeenLastCalledWith({style:{display:'flex',justifyContent:'center'}});
  click('layer.alignRight');
  expect(commit).toHaveBeenLastCalledWith({style:{textAlign:'right',alignItems:'flex-end'}});
});

it.each([true,false])('填充和阴影眼睛开关保留原值 (%s)', flow=>{
  const {click,commit}=mount(flow);
  click('隐藏填充');
  expect(parseFills(commit.mock.calls[0][0].style.background)).toEqual([{kind:'solid',color:'#abc',hidden:true}]);
  click('隐藏阴影');
  expect(parseShadows(commit.mock.calls[1][0].style.boxShadow)).toMatchObject([{color:'#123',hidden:true}]);
});

it.each([true,false])('图片拖动裁切、调色预览和单次提交，重置不抹除模糊 (%s)',flow=>{
  const surface = document.createElement('div');
  surface.setAttribute('data-layer-surface','');
  surface.innerHTML='<div data-layer-selection="0"></div>';
  document.body.append(surface);
  try {
    const {click,find,change,commit,preview}=mount(flow,'image');
    change('亮度','130');
    expect(preview).toHaveBeenLastCalledWith({style:{filter:'blur(2px) brightness(130%)'}});
    expect(commit).not.toHaveBeenCalled();
    act(()=>{find('亮度').dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));});
    expect(commit).toHaveBeenCalledExactlyOnceWith({style:{filter:'blur(2px) brightness(130%)'}});
    click('重置');
    expect(commit).toHaveBeenLastCalledWith({style:{filter:'blur(2px)'}});
    click('裁切图片');
    const crop=surface.querySelector<HTMLElement>('[aria-label="拖动调整图片位置"]')!;
    crop.getBoundingClientRect=()=>new DOMRect(0,0,100,100);
    for (const [type,x] of [['pointerdown',50],['pointermove',30],['pointerup',30]] as const) {
      act(()=>{crop.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:1,clientX:x,clientY:50}));});
    }
    expect(commit).toHaveBeenLastCalledWith({style:{objectFit:'cover',objectPosition:'70% 50%'}});
    act(()=>{window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));});
    expect(crop.isConnected).toBe(false);
  } finally { surface.remove(); }
});
