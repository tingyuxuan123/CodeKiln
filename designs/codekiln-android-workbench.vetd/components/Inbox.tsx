import {useState} from 'react'
import {Body,Head,Brand,Bar,Row,SessionRow,Segments,Sheet} from './ui'
import {useApp} from './state'
import {canDecide,needsRecovery,phases,project,projects,options,type Session} from './data'

function Top(){
  const {hosts,seen,items,go}=useApp()
  const online=hosts.filter(h=>h.access!=='offline').length
  return (
    <header className="flex h-[66px] shrink-0 items-center justify-between gap-3 px-5">
      <Brand />
      <button className="jump ml-auto" onClick={()=>go('/computers')}>
        <span className={`mr-1 size-2 rounded-full ${online?'bg-success':'bg-subtle'}`} />
        {online} 台在线
        <span className="icon-[lucide--chevron-down] size-4" />
      </button>
      <button className="touch relative -mr-3" aria-label="消息" onClick={()=>go('/notices')}>
        <span className="icon-[lucide--bell] size-[22px]" />
        {items.some(s=>!seen.includes(s.id)&&s.phase!=='running')&&<span className="absolute top-3 right-3 size-2 rounded-full bg-danger ring-2 ring-surface" />}
      </button>
    </header>
  )
}

function Attention({item}:{item:Session}){
  const {open,go,scope,edit}=useApp()
  return (
    <section className="mt-4 rounded-2xl border border-border-strong bg-nav p-4">
      <div className="flex items-center gap-2 text-[14px] font-medium text-warning">
        <span className={`${phases[item.phase][1]} size-5`} />
        {phases[item.phase][0]}
        <time className="meta ml-auto">{item.time}</time>
      </div>
      <button className="block w-full py-3 text-left" onClick={()=>open(item)}>
        <h2 className="text-balance">{item.detail}</h2>
        <div className="meta mt-2">{scope(item.pid)} · {item.title}</div>
      </button>
      {item.phase==='ask'?(
        <div className="mt-1 grid grid-cols-2 gap-2">
          {options.map(o=><button key={o} className="action outline-btn" onClick={()=>{edit('ask:'+item.id,{text:o});open(item)}}>{o}</button>)}
        </div>
      ):(
        <div className="grid grid-cols-2 gap-2">
          <button className="action outline-btn" onClick={()=>go('/chat',{sid:item.id})}>看上下文</button>
          <button className="action solid" onClick={()=>open(item)}>查看申请</button>
        </div>
      )}
    </section>
  )
}
export function Home(){
  const {items,open,go,hosts,scope}=useApp()
  const pending=items.filter(canDecide)
  const results=items.filter(s=>s.phase==='review'||s.phase==='delivered')
  const live=items.filter(s=>s.phase==='running')
  const others=items.filter(s=>!pending.includes(s)&&!results.includes(s)&&!live.includes(s))
  const [show,setShow]=useState(false)
  return (
    <>
      <Top />
      <Body remember="home">
        <div className="flex items-center justify-between pt-2">
          <h1 className="big">工作动态</h1>
          <button className="jump" onClick={()=>setShow(true)}>最近会话<span className="icon-[lucide--history] ml-1 size-[18px]" /></button>
        </div>
        {!hosts.length&&<button className="action solid mt-8 w-full" onClick={()=>go('/connect')}>连接第一台电脑</button>}
        {pending[0]&&<Attention item={pending[0]} />}
        {pending.slice(1).map(s=>(
          <button className="row line mt-2" key={s.id} onClick={()=>open(s)}>
            <span className={`${phases[s.phase][1]} size-5`} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{s.detail}</span>
              <span className="meta block">{phases[s.phase][0]} · {scope(s.pid)}</span>
            </span>
            <span className="icon-[lucide--chevron-right] size-4 text-muted" />
          </button>
        ))}
        {results.length>0&&(
          <section>
            <div className="sect"><h2>执行结果</h2></div>
            {results.map(s=>(
              <button key={s.id} className="row" onClick={()=>open(s)}>
                <span className={`${s.turn===2?'icon-[lucide--circle-x] text-danger':'icon-[lucide--circle-check] text-success'} size-5 shrink-0 self-start mt-1`} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{s.title}</span>
                  <span className="meta mt-1 block">第 {s.turn} 轮 · {s.detail}</span>
                </span>
                <span className="flex items-center gap-1 text-[14px] font-medium">{s.phase==='delivered'?'凭据':'审阅'}<span className="icon-[lucide--chevron-right] size-4" /></span>
              </button>
            ))}
          </section>
        )}
        {live.length>0&&(
          <section>
            <div className="sect"><h2>运行中 <span className="text-[15px] font-medium text-subtle">{live.length}</span></h2></div>
            {live.map(s=><SessionRow key={s.id} s={s} context />)}
          </section>
        )}
        {others.length>0&&<div className="sect"><h2>其他会话</h2></div>}
        {others.map(s=><SessionRow key={s.id} s={s} context />)}
        {!items.length&&hosts.length>0&&<p className="meta mt-8">暂无会话。你可以在项目里发起第一个任务。</p>}
      </Body>
      {show&&(
        <Sheet title="最近会话" close={()=>setShow(false)}>
          {items.map(s=><SessionRow key={s.id} s={s} context onClick={()=>needsRecovery(s)?open(s):go('/chat',{sid:s.id})} />)}
          {!items.length&&<p>暂无会话</p>}
        </Sheet>
      )}
    </>
  )
}

export function Notices(){
  const {items,open,seen,setSeen,prefs,go,scope}=useApp()
  const [tab,select]=useState(0)
  const notices=items.filter(s=>s.phase!=='running'||s.decisions)
  const list=notices.filter(s=>tab===0||!seen.includes(s.id))
  return (
    <>
      <Head title="消息" right={<button className="jump px-3" onClick={()=>setSeen(items.map(s=>s.id))}>全部已读</button>} />
      <Body pad remember="notifications">
        <Segments labels={['全部消息',`未读 ${notices.filter(s=>!seen.includes(s.id)).length}`]} value={tab} select={select} />
        <div className="mt-4">
          {list.map(s=>(
            <button className="line flex w-full items-start gap-3 py-5 text-left" key={s.id} onClick={()=>s.decisions?go('/decision',{sid:s.id}):open(s)}>
              <span className={`${phases[s.phase][1]} mt-1 size-5 shrink-0`} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <strong>{s.decisions?'已处理':phases[s.phase][0]}</strong>
                  {!seen.includes(s.id)&&<span className="size-1.5 rounded-full bg-primary" />}
                  <time className="meta ml-auto">{s.time}</time>
                </span>
                <span className="copy mt-1 block">{s.detail}</span>
                <span className="meta mt-1 block">{scope(s.pid)}</span>
              </span>
            </button>
          ))}
          {!list.length&&<p className="py-16 text-center text-muted">{tab?'没有未读消息':'暂时没有消息'}</p>}
        </div>
        <button className="jump mt-5 w-full" onClick={()=>go('/settings',{focus:'alerts'})}>
          <span className="icon-[lucide--bell-ring] mr-1 size-4" />
          {prefs.alerts?'管理通知':'系统提醒已关闭，查看设置'}
        </button>
      </Body>
    </>
  )
}

export function Projects(){
  const {hosts,host,items,query,setQuery,filter,setFilter,go,start}=useApp()
  const [pick,setPick]=useState(false)
  const key=query.trim().toLowerCase()
  const match=(name:string)=>name.toLowerCase().includes(key)
  const selected=hosts.find(h=>h.id===filter)
  const list=projects.filter(p=>host(p.id)&&(!selected||selected.id===p.host))
  const found=list.filter(p=>match(p.name)||match(host(p.id)!.name))
  const sessions=items.filter(s=>list.some(p=>p.id===s.pid)&&match(s.title))
  return (
    <>
      <Top />
      <Body remember={`projects:${query}:${filter}`}>
        <div className="mb-4 flex items-center justify-between pt-2">
          <h1 className="big">项目</h1>
          <button className="jump" onClick={()=>setPick(true)}>{selected?.name||'全部电脑'}<span className="icon-[lucide--chevron-down] size-4" /></button>
        </div>
        <div className="flex h-12 items-center gap-3 rounded-xl bg-panel pl-4 pr-1 focus-within:ring-1 focus-within:ring-brand">
          <span className="icon-[lucide--search] size-5 shrink-0 text-muted" />
          <input className="min-w-0 flex-1" aria-label="搜索" placeholder="搜项目、会话或电脑" value={query} onChange={e=>setQuery(e.target.value)} />
          {query&&<button aria-label="清空搜索" onClick={()=>setQuery('')} className="touch"><span className="icon-[lucide--circle-x] size-4" /></button>}
        </div>
        {hosts.map(h=>{
          const rows=found.filter(p=>p.host===h.id)
          if(!rows.length)return null
          return (
            <section key={h.id}>
              <div className="sect">
                <h2>{h.name}</h2>
                <span className="meta">{h.access==='full'?'可操作':h.access==='read'?'仅查看':'离线'}</span>
              </div>
              {rows.map(p=>{
                const rows=items.filter(s=>s.pid===p.id)
                const waiting=rows.filter(canDecide).length
                return (
                  <div key={p.id} className="line flex items-center gap-2 last:border-none">
                    <Row title={p.name} icon="icon-[lucide--folder] text-muted" sub={`${rows.length} 个会话${waiting?' · '+waiting+' 条待处理':''}`} onClick={()=>go('/sessions',{pid:p.id})} />
                    {h.access==='full'&&<button aria-label={`在 ${p.name} 新建`} className="touch" onClick={()=>start(p.id)}><span className="icon-[lucide--plus] size-5" /></button>}
                  </div>
                )
              })}
            </section>
          )
        })}
        {key&&sessions.length>0&&<div className="sect"><h2>匹配的会话</h2></div>}
        {key&&sessions.map(s=><SessionRow key={s.id} s={s} context />)}
        {!found.length&&!sessions.length&&(
          <div className="mt-14 text-center">
            <p>没有匹配的项目或会话</p>
            <button className="jump" onClick={()=>{setQuery('');setFilter('all')}}>清除筛选</button>
          </div>
        )}
      </Body>
      {pick&&(
        <Sheet title="筛选电脑" close={()=>setPick(false)}>
          {[{id:'all',name:'全部电脑'},...hosts].map(h=><Row key={h.id} title={h.name} right={filter===h.id?<span className="icon-[lucide--check] size-5" />:undefined} onClick={()=>{setFilter(h.id);setPick(false)}} />)}
        </Sheet>
      )}
    </>
  )
}

export function Sessions(){
  const {pid,host,items,go,start,back,open}=useApp()
  const current=host(pid)
  const all=items.filter(s=>s.pid===pid)
  const [tab,select]=useState(0)
  const filtered=all.filter(s=>tab===0||(tab===1?canDecide(s):s.phase==='running'))
  return (
    <>
      <Head title={project(pid).name} sub={current?.name} onBack={()=>back('/projects')} />
      <Body pad remember={`list:${pid}`}>
        {current?.access!=='full'&&<p className="notice mb-4 text-warning">{current?.access==='read'?'这台电脑只允许查看。如需操作，请在电脑端更改授权。':'电脑离线，只能浏览已加载的记录。'}</p>}
        {all.length>0&&(
          <>
            <div className="pane">
              <div className="meta mb-2">最近的会话</div>
              <h2>{all[0].title}</h2>
              <p className="copy mt-2 text-muted">{all[0].detail}</p>
              <button className="jump mt-2 font-medium" onClick={()=>needsRecovery(all[0])?open(all[0]):go('/chat',{sid:all[0].id})}>继续会话<span className="icon-[lucide--arrow-right] size-4" /></button>
            </div>
            <div className="my-5"><Segments labels={['全部 '+all.length,'待处理','运行中']} value={tab} select={select} /></div>
            {filtered.map(s=><SessionRow key={s.id} s={s} onClick={()=>needsRecovery(s)?open(s):go('/chat',{sid:s.id})} />)}
          </>
        )}
        {!filtered.length&&<p className="py-16 text-center text-muted">{all.length?'没有符合条件的会话':'这个项目还没有会话'}</p>}
      </Body>
      <Bar>
        {current?.access==='full'?<button className="action solid" onClick={()=>start(pid)}>在 {project(pid).name} 新建会话</button>:<button className="action soft" onClick={()=>go('/computers')}>查看电脑与权限</button>}
      </Bar>
    </>
  )
}
