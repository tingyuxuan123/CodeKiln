import {useState} from 'react'
import fox from '../assets/fox-at-work.webp'
import {Body,Head,Brand,Bar,Row,Sheet,Confirm,Toggle,useCopy} from './ui'
import {useApp} from './state'
import {models,thinking,project,projects,type Host} from './data'

export function Connect(){
  const {go,back}=useApp()
  const [mode,set]=useState('')
  const [link,write]=useState('')
  const [error,warn]=useState(false)
  const intro=[['打开电脑上的 CodeKiln','在设置中找到移动设备，开启远程连接。'],['在电脑上添加设备','保持配对二维码可见，电脑不要休眠。'],['用手机扫码并核对','两端核验码一致后，在电脑上允许连接。']]
  return (
    <>
      <header className="flex h-16 shrink-0 items-center justify-between px-5">
        <Brand />
        <button className="touch -mr-3" aria-label="关闭" onClick={()=>back('/computers')}><span className="icon-[lucide--x] size-5" /></button>
      </header>
      <Body>
        <img src={fox} alt="趴在电脑前的 CodeKiln 狐狸" className="mx-auto mt-9 w-[88%]" />
        <h1 className="big mt-9">连接你的电脑</h1>
        <p className="copy mt-3 text-muted">电脑上跑的任务，出门后也能用手机跟进。</p>
        <div className="mt-8 space-y-6">
          {intro.map(([title,body],i)=>(
            <div className="flex gap-3" key={title}>
              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-panel text-[14px] font-medium">{i+1}</span>
              <div><strong>{title}</strong><p className="copy mt-1 text-muted">{body}</p></div>
            </div>
          ))}
        </div>
      </Body>
      <Bar>
        <button className="action solid" onClick={()=>set('scan')}><span className="icon-[lucide--scan-line] size-5" />扫描配对码</button>
        <button className="action" onClick={()=>set('paste')}>粘贴配对链接</button>
      </Bar>
      {mode&&(
        <Sheet title={mode==='scan'?'扫描配对码':'使用配对链接'} close={()=>set('')}>
          {mode==='scan'?(
            <>
              <p className="copy">在手机上需允许相机权限。画布只演示核验流程，不会启动相机。</p>
              <button className="action solid mt-6 w-full" onClick={()=>go('/verify')}>用示例配对码继续</button>
              <button className="action mt-2 w-full" onClick={()=>set('paste')}>无法扫码，改用链接</button>
            </>
          ):(
            <>
              <p className="copy mb-4">原型仅接受示例链接，请勿粘贴真实配对密钥。</p>
              <input className="field" aria-label="配对链接" placeholder="codekiln://pair/demo" value={link} onChange={e=>{write(e.target.value);warn(false)}} />
              {error&&<p className="mt-2 text-[14px] text-danger">链接无效或已过期，请重新生成。</p>}
              <button className="jump" onClick={()=>{write('codekiln://pair/demo');warn(false)}}>填入示例链接</button>
              <button className="action solid mt-3 w-full" disabled={!link} onClick={()=>link==='codekiln://pair/demo'?go('/verify'):warn(true)}>继续核验</button>
            </>
          )}
        </Sheet>
      )}
    </>
  )
}

export function Verify(){
  const {setHosts,go,back,toast}=useApp()
  const [mode,set]=useState('check')
  const waiting=mode==='wait'
  const rejected=mode==='deny'
  function finish(){
    setHosts(list=>list.some(h=>h.id==='new')?list:[...list,{id:'new',name:'MacBook Air',access:'full',link:'直连'}])
    toast('MacBook Air 已连接')
    go('/',{},true)
  }
  return (
    <>
      <Head title="配对电脑" onBack={()=>back('/connect')} />
      <Body extra="flex flex-col justify-center">
        <div className="mb-9 flex items-center justify-center gap-5">
          <span className="icon-[lucide--smartphone] size-10" />
          <span className="h-px w-10 bg-border-strong" />
          <span className="icon-[lucide--lock-keyhole] size-6 text-success" />
          <span className="h-px w-10 bg-border-strong" />
          <span className="icon-[lucide--laptop] size-12" />
        </div>
        <h1 className="big text-center">{rejected?'电脑未授权':waiting?'等待电脑确认':'核对两端的数字'}</h1>
        <p className="copy mt-4 text-center text-muted">{rejected?'这次配对已结束，请在电脑上生成新的配对码。':'请查看 MacBook Air 上的配对请求。'}</p>
        {!rejected&&(
          <div className="pane my-8 text-center">
            <span className="meta">本次配对核验码</span>
            <div className="mt-1 text-[42px] font-semibold tracking-[3px]">583 214</div>
          </div>
        )}
        <p className="copy mx-2 mt-4 text-muted">{rejected?'未共享任何会话。':waiting?'在电脑上选择这台手机的访问权限，然后允许配对。':'如果数字不一致，请取消配对。只有你在电脑上确认后，这台手机才能访问会话。'}</p>
      </Body>
      <Bar>
        {rejected?<button className="action solid" onClick={()=>go('/connect',{},true)}>重新连接</button>:waiting?(
          <>
            <button className="action solid" onClick={finish}>模拟电脑已允许</button>
            <button className="action" onClick={()=>set('deny')}>模拟电脑拒绝</button>
          </>
        ):(
          <>
            <button className="action solid" onClick={()=>set('wait')}>数字一致，继续</button>
            <button className="action text-danger" onClick={()=>{toast('配对已取消');back('/connect')}}>不一致，取消配对</button>
          </>
        )}
      </Bar>
    </>
  )
}

export function Computers(){
  const {hosts,setHosts,setFilter,setQuery,setDrafts,items,go,toast}=useApp()
  const [remove,set]=useState<Host>()
  const copy=useCopy()
  const online=hosts.filter(h=>h.access!=='offline')
  return (
    <>
      <Head title="我的电脑" sub={`${online.length} 台在线 · ${hosts.length} 台已配对`} />
      <Body>
        {hosts.map(h=>{
          const lost=h.access==='offline'
          const count=projects.filter(p=>p.host===h.id).length
          return (
            <section key={h.id} className="line py-5">
              <div className="flex items-center gap-3">
                <span className={`${h.id==='pro'||h.id==='new'?'icon-[lucide--laptop]':'icon-[lucide--monitor]'} size-6`} />
                <h2 className="flex-1">{h.name}</h2>
                <span className={`flex items-center gap-1.5 text-[14px] ${lost?'text-subtle':'text-success'}`}>
                  <span className="size-2 rounded-full bg-current" />{lost?'离线':h.link+'在线'}
                </span>
              </div>
              <p className="copy mt-3 text-muted">{lost?'上次同步 13:50 · 仅显示缓存':`${h.access==='full'?'可操作':'仅查看'} · ${count} 个项目 · 刚刚同步`}</p>
              {h.access==='read'&&<p className="meta mt-2">如需发消息或审批，请在这台电脑上调整授权。</p>}
              {lost&&<p className="meta mt-2">请确认电脑没有休眠，且 CodeKiln 仍在运行。</p>}
              <div className="mt-3 flex items-center gap-5 text-[14px]">
                <button className="action soft" onClick={()=>{
                  if(lost){setHosts(list=>list.map(x=>x.id===h.id?{...x,access:'full'}:x));toast('已重新连接，待确认操作不会重发')}
                  else{setFilter(h.id);setQuery('');go('/projects')}
                }}>{lost?'重新连接':'查看项目'}</button>
                <button className="jump" onClick={()=>copy(`连接：${h.link}，状态：${h.access}，项目数：${count}`)}>复制诊断</button>
                <button className="jump ml-auto" onClick={()=>set(h)}>移除</button>
              </div>
            </section>
          )
        })}
        {!hosts.length&&<p className="mt-8">还没有已配对的电脑。</p>}
        <p className="meta mt-5">手机移除只会清除本地配对与草稿。要撤销授权，请到电脑端的设备设置中操作。</p>
      </Body>
      <Bar><button className="action solid" onClick={()=>go('/connect')}><span className="icon-[lucide--plus] size-5" />添加电脑</button></Bar>
      {remove&&<Confirm danger title={`移除 ${remove.name}？`} description="该电脑在手机上的草稿和连接记录会被清除。电脑上的任务不会停止。" action="移除电脑" close={()=>set(undefined)} submit={()=>{
        const ids=items.filter(s=>project(s.pid).host===remove.id).flatMap(s=>[s.id,'ask:'+s.id])
        setDrafts(d=>Object.fromEntries(Object.entries(d).filter(([k])=>!ids.includes(k)&&!(k.startsWith('new:')&&project(k.slice(4)).host===remove.id))))
        setHosts(list=>list.filter(h=>h.id!==remove.id));setFilter('all');toast('已从手机移除')
      }} />}
    </>
  )
}

export function ModelSheet({model,level,close,save}:{model:string,level:string,close:()=>void,save:(name:string,depth:string)=>void}){
  const [name,pick]=useState(model)
  const [depth,choose]=useState(level)
  return (
    <Sheet title="模型与思考" close={close}>
      {models.map(m=>(
        <Row key={m} title={m} sub={m.startsWith('Claude')?'Anthropic':'OpenAI'} onClick={()=>pick(m)} right={<span className={`${m===name?'icon-[lucide--circle-check] text-brand':'icon-[lucide--circle] text-subtle'} size-5`} />} />
      ))}
      <div className="sect"><h2>思考深度</h2></div>
      <div className="grid grid-cols-4 gap-2">
        {thinking.map(x=><button className={`action ${x===depth?'soft font-semibold':'outline-btn'}`} key={x} aria-pressed={depth===x} onClick={()=>choose(x)}>{x}</button>)}
      </div>
      <button className="action solid mt-7 w-full" onClick={()=>{save(name,depth);close()}}>保存选择</button>
    </Sheet>
  )
}

export function Settings(){
  const {hosts,prefs,setPrefs,route,go,drafts,setDrafts,downloads,setDownloads,toast}=useApp()
  const [sheet,set]=useState(route.focus||'')
  const close=()=>set('')
  const draftsCount=Object.values(drafts).filter(d=>d.text||d.files.length).length
  const toggle=(key:'dark'|'large'|'fold'|'alerts'|'ask'|'done'|'failed'|'private',label:string,sub?:string)=>(
    <Toggle label={label} sub={sub} on={prefs[key]} change={()=>setPrefs(old=>({...old,[key]:!old[key]}))} />
  )
  return (
    <Body pad remember="settings">
      <h1 className="big mt-2">设置</h1>
      <section className="line pb-3 pt-5">
        <Row title="我的电脑" icon="icon-[lucide--monitor]" sub={`${hosts.length} 台已配对 · ${hosts.filter(h=>h.access!=='offline').length} 台在线`} onClick={()=>go('/computers')} />
        <Row title="新会话默认值" icon="icon-[lucide--sliders-horizontal]" sub={`${prefs.model} · 思考${prefs.level==='关闭'?'已关闭':'深度：'+prefs.level}`} onClick={()=>set('model')} />
        <Row title="通知与锁屏" icon="icon-[lucide--bell]" sub={prefs.alerts?(prefs.private?'已开启 · 锁屏隐藏正文':'已开启 · 锁屏显示摘要'):'仅应用内查看'} onClick={()=>set('alerts')} />
      </section>
      <section className="line py-3">
        {toggle('dark','深色模式')}
        {toggle('large','放大对话文字')}
        {toggle('fold','默认收起工具输出','仍可在会话中展开查看命令和结果。')}
      </section>
      <Row title="草稿与下载" icon="icon-[lucide--hard-drive]" sub={`${draftsCount} 份草稿 · ${downloads.length} 项下载记录`} onClick={()=>set('cache')} />
      <div className="mt-7 flex items-center justify-between"><Brand /><span className="meta">Android 远程工作端</span></div>
      {sheet==='model'&&<ModelSheet model={prefs.model} level={prefs.level} close={close} save={(model,level)=>{setPrefs({...prefs,model,level});toast('新会话默认值已更新')}} />}
      {sheet==='alerts'&&(
        <Sheet title="通知与锁屏" close={close}>
          {toggle('alerts','接收通知')}
          {prefs.alerts&&(
            <section className="line border-t border-border py-2">
              {toggle('ask','提问与审批')}
              {toggle('failed','执行失败')}
              {toggle('done','任务完成')}
              {toggle('private','锁屏隐藏内容')}
            </section>
          )}
          <div className="pane mt-5"><div className="meta">{prefs.alerts?'锁屏预览':'仅应用内查看'}</div><p className="mt-1">{!prefs.alerts?'仍可在消息中补看动态。':!prefs.ask&&!prefs.failed&&!prefs.done?'尚未选择提醒类型。':prefs.private?'CodeKiln 有一条新动态':'EnsoCode · '+(prefs.ask?'需要你确认一项操作':prefs.failed?'测试失败':'任务已完成')}</p></div>
          <p className="meta mt-4">系统限制后台活动时，提醒可能延迟。重新打开应用后会同步遗漏的消息。</p>
        </Sheet>
      )}
      {sheet==='cache'&&(
        <Sheet title="草稿与下载" close={close}>
          <Row title={`清空 ${draftsCount} 份本地草稿`} disabled={!draftsCount} sub="不影响已发送的内容和队列" onClick={()=>set('clear')} />
          <Row title="清除下载记录" sub="已另存到手机的文件不会被删除" disabled={!downloads.length} onClick={()=>{setDownloads([]);toast('已清除下载记录')}} />
        </Sheet>
      )}
      {sheet==='clear'&&<Confirm danger title="清空本地草稿？" description="所有未发送的文本和附件都会移除，无法恢复。" close={close} action="清空草稿" submit={()=>setDrafts({})} />}
    </Body>
  )
}
