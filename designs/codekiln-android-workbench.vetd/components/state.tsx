import {createContext, useContext, useState, useRef, useEffect, type ReactNode} from 'react'
import {useLocation, useNavigate} from 'react-router'
import {empty, examples, fallback, first, machines, models, project, projects, type Draft, type Session} from './data'

type Route = {sid?:string; pid?:string; round?:number; focus?:string; via?:boolean}
function useStore(){
  const nav=useNavigate()
  const loc=useLocation()
  const path=loc.pathname
  const route:Route=loc.state||{}
  const [hosts,setHosts]=useState(machines)
  const [items,setItems]=useState(examples)
  const [prefs,setPrefs]=useState({model:models[0],level:'中',dark:false,large:false,fold:true,alerts:true,ask:true,done:true,failed:true,private:true})
  const [drafts,setDrafts]=useState<Record<string,Draft>>({'new:app':first})
  const [seen,setSeen]=useState<string[]>([])
  const [filter,setFilter]=useState('all')
  const [query,setQuery]=useState('')
  const [downloads,setDownloads]=useState<string[]>([])
  const [message,toast]=useState('')
  const [target,setTarget]=useState('app')
  const [draftModel,setDraftModel]=useState<Record<string,[string,string]>>({})
  const scroll=useRef<Record<string,number>>({})
  const [portal,setPortal]=useState<HTMLDivElement|null>(null)
  const host=(pid:string)=>hosts.find(h=>h.id===project(pid).host)
  const sortTime=(time:string)=>time==='刚刚'?'99:99':time==='昨天'?'':time
  const visible=items.filter(s=>host(s.pid)).sort((a,b)=>sortTime(b.time).localeCompare(sortTime(a.time)))
  const row=items.find(r=>r.id===(route.sid||fallback[path]||'fix'))||items[0]
  const pid=route.pid||row.pid
  const scope=(id:string)=>`${project(id).name} · ${host(id)?.name||'已移除'}`
  const writable=host(row.pid)?.access==='full'
  function patch(change:Partial<Session>,id=row.id){
    setItems(prev=>prev.map(r=>r.id===id?{...r,...change}:r))
  }
  function draft(id:string){return drafts[id]||empty}
  function edit(id:string, part:Partial<Draft>){setDrafts(d=>({...d,[id]:{...(d[id]||empty),...part}}))}
  function go(to:string, params:Route={}, replace=false){nav(to,{state:{...params,via:replace?route.via:true},replace})}
  function back(to='/',params:Route={}){if(route.via)nav(-1);else go(to,params,true)}
  function open(s:Session){
    setSeen(old=>[...new Set([...old,s.id])])
    const to=s.phase==='ask'||s.phase==='approve'?'/decision':s.phase==='unknown'?'/recovery':s.phase==='review'?'/result':s.phase==='delivered'?'/delivery':s.phase==='upload'||s.phase==='uploaded'?'/upload':s.phase==='restore'?'/restore':'/chat'
    go(to,{sid:s.id})
  }
  function start(id?:string){
    if(id)setTarget(id)
    else if(!host(target))setTarget(projects.find(p=>host(p.id)?.access==='full')?.id||'app')
    go('/create')
  }
  useEffect(()=>{if(!message)return;const timer=setTimeout(()=>toast(''),2500);return()=>clearTimeout(timer)},[message])
  return {hosts,setHosts,items:visible,setItems,prefs,setPrefs,seen,setSeen,downloads,setDownloads,filter,setFilter,query,setQuery,
    target,setTarget,draftModel,setDraftModel,draft,edit,drafts,setDrafts,message,toast,portal,setPortal,scroll,path,route,row,pid,scope,host,writable,patch,go,back,open,start}
}
const Store=createContext<ReturnType<typeof useStore>|null>(null)
export const useApp=()=>useContext(Store)!
export function Provider({children}:{children:ReactNode}){
  const app=useStore()
  return (
    <Store.Provider value={app}>
      <div data-theme={app.prefs.dark?'dark':'light'} data-large={app.prefs.large} className="kiln relative flex h-full min-w-0 flex-col overflow-hidden font-sans">
        {children}
        <div ref={app.setPortal} />
        {app.message && <button role="status" onClick={()=>app.toast('')} className="solid absolute inset-x-5 bottom-24 z-50 rounded-xl p-3 text-[14px] shadow-float">{app.message}</button>}
      </div>
    </Store.Provider>
  )
}
