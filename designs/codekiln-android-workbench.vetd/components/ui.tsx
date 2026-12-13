import {useLayoutEffect,useRef,type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {Link, Outlet} from 'react-router'
import mark from '../assets/codekiln.svg'
import {phases,type Session} from './data'
import {useApp} from './state'

export function Brand(){
  return (
    <div className="flex items-center gap-2">
      <img alt="" src={mark} className="wordmark size-6" />
      <strong className="text-[19px] tracking-[-0.6px]">CodeKiln</strong>
    </div>
  )
}
const tabs=[['/','动态','icon-[lucide--inbox]'],['/projects','项目','icon-[lucide--folders]'],['/settings','设置','icon-[lucide--settings-2]']]
function Dock(){
  const {path,start}=useApp()
  return (
    <nav className="rail flex items-center justify-between gap-2" aria-label="主导航">
      {tabs.map(([url,label,icon])=>(
        <Link key={url} to={url} replace aria-label={label} aria-current={path===url?'page':undefined} className={`touch gap-2 ${path===url?'bg-selection px-3 font-semibold':'text-muted'}`}>
          <span className={`${icon} size-[21px]`} />
          {path===url&&<span className="text-[15px]">{label}</span>}
        </Link>
      ))}
      <button className="action solid ml-1" onClick={()=>start()}>
        <span className="icon-[lucide--plus] size-5" />新会话
      </button>
    </nav>
  )
}
export function Shell(){
  const {path,host,row,back}=useApp()
  const revoked=['/work','/chat','/decision','/recovery','/upload','/restore','/changes','/checks','/files','/result','/delivery'].includes(path)&&!host(row.pid)
  return (
    <>
      {revoked?(
        <main className="body flex flex-col justify-center gap-5">
          <h1 className="big">已移除这台电脑</h1>
          <p>如需查看会话，请重新配对并获得授权。</p>
          <button onClick={()=>back()} className="action solid">返回</button>
        </main>
      ):<Outlet />}
      {tabs.some(([url])=>url===path)&&<Dock />}
    </>
  )
}
export function Head({title,sub,right,onBack}:{title:string,sub?:string,right?:ReactNode,onBack?:()=>void}){
  const {back}=useApp()
  return (
    <header className="line flex min-h-[72px] shrink-0 items-center gap-2 bg-nav px-2 py-2">
      <button className="touch" aria-label="返回" onClick={onBack||(()=>back())}>
        <span className="icon-[lucide--arrow-left] size-[23px]" />
      </button>
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[18px]">{title}</h1>
        {sub&&<div className="meta truncate">{sub}</div>}
      </div>
      {right}
    </header>
  )
}
export function Body({children,pad=false,remember,extra=''}:{children:ReactNode,pad?:boolean,remember?:string,extra?:string}){
  const {scroll}=useApp()
  const ref=useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    const el=ref.current
    if(!el||!remember)return
    el.scrollTop=scroll.current[remember]||0
    return ()=>{scroll.current[remember]=el.scrollTop}
  },[remember])
  return <main ref={ref} className={`body ${pad?'pad':''} ${extra}`}>{children}</main>
}
export function Bar({children}:{children:ReactNode}){return <footer className="rail flex flex-col gap-2">{children}</footer>}
export function Sheet({title,close,children}:{title:string,close:()=>void,children:ReactNode}){
  const {portal}=useApp()
  const ref=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    const parent=document.activeElement as HTMLElement
    ref.current?.focus({preventScroll:true})
    return ()=>parent?.focus?.({preventScroll:true})
  },[portal])
  if(!portal)return null
  return createPortal(
    <div className="absolute inset-0 z-30 flex items-end bg-black/30" onClick={close} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();close()}}}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-label={title} aria-modal="true" onClick={e=>e.stopPropagation()} className="scroll foot max-h-[86%] w-full overflow-y-auto rounded-t-[20px] bg-surface px-5 shadow-dialog outline-none">
        <div className="sticky top-0 z-10 flex min-h-[70px] items-center justify-between gap-3 bg-surface">
          <h2>{title}</h2>
          <button className="touch -mr-2" aria-label="关闭" onClick={close}><span className="icon-[lucide--x] size-5" /></button>
        </div>
        {children}
      </div>
    </div>,portal)
}
export function Confirm({title,description,action,close,submit,danger=false}:{title:string,description:string,action:string,close:()=>void,submit:()=>void,danger?:boolean}){
  return (
    <Sheet title={title} close={close}>
      <p className="copy mb-6">{description}</p>
      <div className="grid grid-cols-2 gap-3">
        <button className="action soft" onClick={close}>取消</button>
        <button className={`action ${danger?'danger':'solid'}`} onClick={()=>{close();submit()}}>{action}</button>
      </div>
    </Sheet>
  )
}
export function Row({title,sub,icon,right,onClick,disabled=false}:{title:ReactNode,sub?:ReactNode,icon?:string,right?:ReactNode,onClick?:()=>void,disabled?:boolean}){
  const contents=(
    <>
      {icon&&<span className={`${icon} size-[21px] shrink-0`} />}
      <span className="min-w-0 flex-1">
        <span className="block break-words font-medium">{title}</span>
        {sub&&<span className="meta mt-0.5 block break-words">{sub}</span>}
      </span>
      {right||onClick&&<span className="icon-[lucide--chevron-right] size-4 shrink-0 text-subtle" />}
    </>
  )
  return onClick?<button className="row" disabled={disabled} onClick={onClick}>{contents}</button>:<div className="row">{contents}</div>
}
export function SessionRow({s,context=false,onClick}:{s:Session,context?:boolean,onClick?:()=>void}){
  const {open,scope}=useApp()
  return (
    <button className="row" onClick={onClick||(()=>open(s))}>
      <span className={`${phases[s.phase][1]} mt-1 size-5 shrink-0 self-start`} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="flex-1 truncate font-medium">{s.title}</span>
          <time className="meta">{s.time}</time>
        </span>
        <span className="meta mt-1 block truncate">{phases[s.phase][0]} · {context?scope(s.pid):s.detail}</span>
      </span>
    </button>
  )
}
export function Toggle({label,sub,on,change}:{label:string,sub?:string,on:boolean,change:()=>void}){
  return (
    <button className="row" role="switch" aria-checked={on} onClick={change}>
      <span className="min-w-0 flex-1">{label}{sub&&<span className="meta block">{sub}</span>}</span>
      <span className="switch"><span className="size-[18px] rounded-full bg-brand-foreground" /></span>
    </button>
  )
}
export function Segments({labels,value,select}:{labels:string[],value:number,select:(n:number)=>void}){
  return (
    <div className="flex rounded-xl bg-panel p-1 text-[14px]">
      {labels.map((label,i)=><button key={label} aria-pressed={value===i} className={`min-h-12 flex-1 whitespace-nowrap rounded-lg ${value===i?'bg-surface font-semibold shadow-card':'text-muted'}`} onClick={()=>select(i)}>{label}</button>)}
    </div>
  )
}
export function useCopy(){
  const {toast}=useApp()
  return async (content:string)=>{
    try {await navigator.clipboard.writeText(content);toast('已复制')}catch{toast('请长按内容手动复制')}
  }
}
