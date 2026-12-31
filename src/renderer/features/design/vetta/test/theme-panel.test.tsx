import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ThemeTokensPanel, ThemeTokensProvider } from '../../studio/ThemeTokensPanel';
import { FontPicker } from '../../studio/FontPicker';
import { ColorField } from '../src/canvas/LayerFields';
import { DesignSession } from '../src/vetd/design-session';

vi.mock('@vetta-org/plugin-sdk', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../src/history/history-bootstrap', () => ({ bootstrapHistory: async () => {} }));
let dispose: () => void;
afterEach(() => { dispose(); vi.unstubAllGlobals(); });

async function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', { design: { listFonts: async () => ({ ok:true, families:['System Font', 'Other Font'] }) } });
  const host=document.createElement('div');
  document.body.append(host);
  const root=createRoot(host);
  dispose=()=>{act(()=>root.unmount());host.remove();};
  let css='@theme { --color-primary: #123456; --font-body: "Project Font"; }';
  const replaceThemeCss = vi.fn(async (path:string,before:string,after:string)=>{
    if (path!=='/project/demo.vetd/theme.css'||css!==before) return false;
    css=after;
    return true;
  });
  const session=new DesignSession({fs:{ replaceThemeCss, readFile:async()=>({content:css}) }} as never,'/project/demo.vetd');
  const actions={preview:vi.fn(),commit:vi.fn()};
  const select=(value:string)=>act(async()=>{root.render(<ThemeTokensProvider session={session}>
    <ThemeTokensPanel session={session}/>
    <ColorField name="color" value={value} actions={actions} patch={color=>({style:{color}})} />
    <FontPicker value="Arial" actions={actions} />
  </ThemeTokensProvider>);});
  await select('#fff');
  const click=(label:string)=>act(async()=>{document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click();});
  return {host,click,select,commit:actions.commit,read:()=>css,replaceThemeCss};
}

it('面板仅改当前主题的目标值，拾色器绑定变量、解绑取最新字面值',async()=>{
  const {host,click,select,commit,read,replaceThemeCss}=await mount();
  const field=host.querySelector<HTMLInputElement>('input[aria-label="--color-primary"]')!;
  await act(async()=>{field.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'#ffeedd'); field.dispatchEvent(new Event('input',{bubbles:true}));});
  await act(async()=>field.blur());
  expect(read()).toBe('@theme { --color-primary: #ffeedd; --font-body: "Project Font"; }');
  expect(replaceThemeCss).toHaveBeenCalledOnce();
  await act(async()=>host.querySelectorAll<HTMLButtonElement>('[aria-haspopup="dialog"]')[1].click());
  await click('--color-primary');
  expect(commit).toHaveBeenLastCalledWith({style:{color:'var(--color-primary)'}});
  await select('var(--color-primary, #abc)');
  await click('解绑主题色');
  expect(commit).toHaveBeenLastCalledWith({style:{color:'#ffeedd'}});
});

it('字体搜索按文档与系统分组，选择多词族名后写回安全字体字面量',async()=>{
  const {host,click,commit}=await mount();
  await click('搜索字体');
  const popup=document.querySelector<HTMLElement>('[data-studio-popup]')!;
  expect(host.contains(popup)).toBe(false);
  expect(popup.textContent).toContain('Project Font');
  expect(popup.textContent).toContain('System Font');
  const field=popup.querySelector<HTMLInputElement>('input[aria-label="搜索字体"]')!;
  act(()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'system font');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  expect(popup.textContent).not.toContain('Project Font');
  act(()=>Array.from(popup.querySelectorAll('button')).find(b=>b.textContent==='System Font')!.click());
  expect(popup.isConnected).toBe(false);
  expect(commit).toHaveBeenCalledExactlyOnceWith({style:{ fontFamily:'"System Font"' }});
});
