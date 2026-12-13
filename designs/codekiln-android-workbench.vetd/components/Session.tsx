import {useRef,useState,useLayoutEffect} from 'react'
import {Head,Body,Bar,Row,Sheet,Confirm,Brand,useCopy} from './ui'
import {canDecide,empty,question,command,options,phases,models,project,type Draft,type Session} from './data'
import {useApp} from './state'
import {Attach,Attachments} from './Compose'
import {ModelSheet} from './Devices'

function Bubble({data}:{data:Draft}){
  return (
    <div className="prose-size ml-auto w-fit max-w-[88%] space-y-2 rounded-[16px] bg-panel px-4 py-3 leading-[26px]">
      {data.source&&<div className="meta">{data.source}</div>}
      <Attachments files={data.files} />
      <p className="whitespace-pre-wrap break-words">{data.text}</p>
    </div>
  )
}
const traces={
  live:[['读取','ImageUpload.kt','相册选择的图片先压缩，再分块上传。'],['对比','上传日志','原图：12.8 MB · 发送中断\n压缩图：2.1 MB · 上传完成'],['运行','检查上传超时','正在比对两次上传的回执时间。']],
  fix:[['读取','reconnect.log','恢复到序号 51 后，收到重复的第 51 条消息。'],['修改','Replay.kt','增加已处理消息的序号检查。'],['运行','重连回归测试','检查重复事件、缺失序号和有序回放。']],
}
function Trace({data}:{data:string[][]}){
  const {prefs,row}=useApp()
  const [expanded,set]=useState(prefs.fold?-1:1)
  const copy=useCopy()
  return (
    <section className="my-4">
      {data.map(([label,name,detail],i)=>{
        const active=i===expanded
        const live=i===data.length-1&&row.phase==='running'
        const glyph=live?'icon-[lucide--loader-circle] text-brand':i===0?'icon-[lucide--file-search] text-muted':i===1?'icon-[lucide--git-compare] text-muted':'icon-[lucide--terminal] text-muted'
        return (
          <div key={name} className="relative">
            {i<data.length-1&&<span className="absolute top-9 bottom-[-10px] left-[10px] w-px bg-border-strong" />}
            <button className="flex min-h-12 w-full items-center gap-3 text-left" aria-expanded={active} onClick={()=>set(active?-1:i)}>
              <span className={`${glyph} size-5 shrink-0`} />
              <span className="text-[15px] font-medium">{label}</span>
              <span className="min-w-0 flex-1 truncate text-[14px] text-muted">{name}</span>
              <span className={`${active?'icon-[lucide--chevron-up]':'icon-[lucide--chevron-down]'} size-4 text-muted`} />
            </button>
            {active&&(
              <div className="ml-8 flex items-center gap-2 rounded-lg bg-shell px-3 py-2">
                <p className="flex-1 whitespace-pre-line text-[14px] leading-6">{detail}</p>
                <button className="touch" aria-label="复制工具输出" onClick={()=>copy(detail)}><span className="icon-[lucide--copy] size-4 text-muted" /></button>
              </div>
            )}
          </div>
        )
      })}
    </section>
  )
}

function Config({close}:{close:()=>void}){
  const {row,patch,toast}=useApp()
  return <ModelSheet model={row.model||models[0]} level={row.level||'中'} close={close} save={(model,level)=>{patch({model,level});toast('已更新当前会话的模型与思考深度')}} />
}
function Stop({close,target}:{close:()=>void,target?:string}){
  const {row,patch,toast}=useApp()
  return <Confirm title={target?'停止此任务？':'停止当前轮？'} action={target?'停止此项':'停止本轮'} danger close={close} description={target?`只停止「${target}」，不影响其他执行项。`:`停止「${row.title}」当前轮，不清除排队消息。`} submit={()=>{
    if(target)patch({stopped:[...(row.stopped||[]),target]})
    else patch({phase:'stopped',detail:'本轮已停止'})
    toast(target?`${target} 已停止`:'本轮已停止')
  }} />
}

function Editor({bottom}:{bottom:()=>void}){
  const {row,edit,draft,patch,go,writable,toast,host}=useApp()
  const [sheet,set]=useState('')
  const close=()=>set('')
  const id=row.id
  const data=draft(id)
  const running=row.phase==='running'
  const ready=!!(data.text.trim()||data.files.length)
  const send=(queued=false)=>{
    if(!writable||!ready)return
    if(queued){
      patch({queue:[...row.queue,data.text]});toast('已加入待发队列')
    }else{
      const redo=!!data.source&&row.turn===2
      patch({messages:[...(row.messages||[]),data],time:'刚刚',phase:redo?'review':'running',turn:redo?3:row.turn,
        detail:redo?'修复后，重连测试全部通过':'正在处理补充要求',reviewed:false})
      if(redo)toast('示例执行完成，查看第 3 轮结果')
    }
    edit(id,empty);bottom()
  }
  if(row.phase==='unknown')return <Bar><button className="action solid" onClick={()=>go('/recovery',{sid:id})}>核对发送结果</button></Bar>
  if(!writable)return <Bar><button className="action soft" onClick={()=>go('/computers')}>{host(row.pid)?.access==='read'?'仅查看 · 了解授权':'电脑离线 · 查看连接'}</button></Bar>
  if(canDecide(row))return <Bar><button className="action solid" onClick={()=>go('/decision',{sid:id})}>{row.phase==='approve'?'查看审批申请':'回答问题'}</button></Bar>
  return (
    <footer className="foot shrink-0 px-4 pt-1">
      {row.queue.length>0&&(
        <button className="flex h-12 w-full items-center gap-2 px-1 text-[14px] text-muted" onClick={()=>go('/work',{sid:id})}>
          <span className="icon-[lucide--list-ordered] size-5" />待发 {row.queue.length}
          <span className="ml-auto max-w-[63%] truncate">{row.queue[0]}</span>
          <span className="icon-[lucide--chevron-right] size-4" />
        </button>
      )}
      <div className="composer p-3 pb-2">
        {data.source&&<div className="meta mb-2 flex items-center justify-between gap-2"><span className="truncate">{data.source}</span><button className="shrink-0 underline" onClick={()=>edit(id,{source:undefined})}>移除引用</button></div>}
        <Attachments files={data.files} remove={i=>edit(id,{files:data.files.filter((_,n)=>n!==i)})} />
        <textarea className="prose-size mt-1 block w-full resize-none px-1" rows={data.source?3:2} aria-label="追问" placeholder={running?'补充要求，或留到下一轮…':'继续对话…'} value={data.text} onChange={e=>edit(id,{text:e.target.value})} />
        <div className="mt-2 flex items-center justify-between gap-1">
          <Attach id={id} />
          {running&&ready?(
            <>
              <button className="action soft ml-auto" disabled={!!data.files.length} onClick={()=>send(true)}>加入队列</button>
              <button className="action solid" onClick={()=>send()}>立即插话</button>
            </>
          ):(
            <>
              <button onClick={()=>set('model')} className="jump min-w-0"><span className="truncate">{row.model||models[0]}</span><span className="icon-[lucide--chevron-down] size-4 shrink-0" /></button>
              {running?<button className="touch solid rounded-full!" aria-label="停止本轮" onClick={()=>set('stop')}><span className="size-3.5 rounded-xs bg-primary-foreground" /></button>:
                <button disabled={!ready} aria-label="发送消息" onClick={()=>send()} className="touch rounded-full! bg-brand text-brand-foreground disabled:bg-panel disabled:text-subtle"><span className="icon-[lucide--arrow-up] size-6" /></button>}
            </>
          )}
        </div>
        {running&&!!data.files.length&&<p className="meta">本示例中附件请用立即插话发送。</p>}
      </div>
      {sheet==='model'&&<Config close={close} />}
      {sheet==='stop'&&<Stop close={close} />}
    </footer>
  )
}

export function Chat(){
  const {row,scope,go,patch,scroll,writable}=useApp()
  const [history,show]=useState(false)
  const [above,jump]=useState(false)
  const ref=useRef<HTMLElement>(null)
  const key='chat:'+row.id
  const bottom=()=>{if(ref.current)ref.current.scrollTop=ref.current.scrollHeight}
  useLayoutEffect(()=>{
    const el=ref.current
    if(!el)return
    el.scrollTop=scroll.current[key]??el.scrollHeight
    return ()=>{scroll.current[key]=el.scrollTop}
  },[key])
  const action=()=>go('/work',{sid:row.id})
  const update=()=>{
    if(!row.decisions){patch({phase:'ask',detail:question});go('/decision',{sid:row.id})}
    else{patch({phase:'review',turn:2,detail:'重连测试中有 1 项失败'});go('/result',{sid:row.id})}
  }
  const analysis=row.id==='live'?'对比了两次上传，原图在切换网络后中断，压缩图正常。我正在检查上传超时的处理。':row.id==='fix'?'回放时，客户端把刚收到的最后一条消息又追加了一遍。我调整了序号判断，并补了重连测试。':row.detail
  return (
    <>
      <Head title={row.title} sub={scope(row.pid)} right={<button onClick={action} className="touch" aria-label="执行控制"><span className="icon-[lucide--sliders-horizontal] size-5" /></button>} />
      <main ref={ref} className="body" onScroll={e=>{const el=e.currentTarget;jump(el.scrollHeight-el.scrollTop-el.clientHeight>80)}}>
        {!row.id.startsWith('local-')&&(
          <div className="my-3 text-center">
            {!history?<button className="jump" onClick={()=>show(true)}><span className="icon-[lucide--history] size-4" />加载更早消息</button>:
              <div className="mb-5 space-y-3 text-left"><Bubble data={{text:'先确认问题出现在哪个环境。',files:[]}} /><p className="copy">我会先参考 Android 端记录，并在执行前核对当前项目。</p></div>}
          </div>
        )}
        <div className={row.id.startsWith('local-')?'pt-6':''}><Bubble data={{text:row.prompt,files:row.files||[]}} /></div>
        <div className="mt-6 mb-3 flex items-center gap-3"><Brand /><time className="meta">{row.time}</time></div>
        <p className="prose-size leading-7">{analysis}</p>
        {(row.id==='live'||row.id==='fix')&&<Trace data={row.id==='live'?traces.live:traces.fix} />}
        {row.decisions&&<div className="my-4"><Bubble data={{text:row.decisions,files:[]}} /></div>}
        {row.messages?.map((entry,i)=><div key={i} className="my-4"><Bubble data={entry} /></div>)}
        {row.phase==='running'&&<Row title="执行控制" icon="icon-[lucide--list-checks] text-muted" sub={row.goal||row.detail} onClick={action} />}
        {row.demo&&!row.turn&&row.phase==='running'&&writable&&<button className="action outline-btn mt-4 w-full" onClick={update}>同步最新进展</button>}
        {row.turn&&(
          <button className="pane mt-4 flex w-full items-center gap-3 text-left" onClick={()=>go('/result',{sid:row.id})}>
            <span className={`${row.turn===2?'icon-[lucide--circle-x] text-danger':'icon-[lucide--circle-check] text-success'} size-5 shrink-0`} />
            <span className="min-w-0 flex-1"><strong className="block">查看第 {row.turn} 轮结果</strong><span className="meta">{row.turn===2?'重连测试有 1 项失败':'重连测试全部通过'}</span></span>
            <span className="icon-[lucide--chevron-right] size-5" />
          </button>
        )}
        {row.phase==='stopped'&&<p className="meta">已停止当前轮</p>}
        {row.compacted&&<p className="meta mt-4">会话上下文已压缩，原始记录仍可查阅。</p>}
      </main>
      {above&&<button className="jump" onClick={bottom}>回到最新<span className="icon-[lucide--arrow-down] size-4" /></button>}
      <Editor key={row.id} bottom={()=>requestAnimationFrame(bottom)} />
    </>
  )
}

export function Decision(){
  const {row,go,back,scope,writable,patch,items,edit,draft,toast,setSeen}=useApp()
  const [allow,set]=useState('')
  const ask=row.phase==='ask'
  const pending=canDecide(row)
  const key='ask:'+row.id
  const answer=draft(key).text
  const next=items.find(r=>r.id!==row.id&&canDecide(r))
  const done=useRef('')
  const decide=(decision:string)=>{
    if(!writable||!pending||done.current===row.id||!decision.trim())return
    done.current=row.id
    const rejected=decision==='拒绝'
    patch({phase:rejected?'stopped':'running',request:ask?'ask':'approve',decisions:decision,detail:rejected?'已拒绝此次申请':ask?'已回答，正在继续处理':'已授权，正在执行测试'})
    edit(key,empty);setSeen(old=>[...new Set([...old,row.id])]);toast('已收到处理结果')
  }
  return (
    <>
      <Head title={pending?ask?'回答问题':'审批申请':'处理记录'} sub={scope(row.pid)} />
      <Body pad>
        <Row title={row.title} sub={`查看会话上下文 · ${row.time}`} icon="icon-[lucide--messages-square] text-muted" onClick={()=>go('/chat',{sid:row.id})} />
        {!pending?(
          <section className="mt-8">
            <span className="icon-[lucide--circle-check] size-9 text-success" />
            <h1 className="big my-4">请求已处理</h1>
            <p className="copy">{row.request==='ask'?question:'运行 Android 模块测试'}</p>
            <div className="pane mt-4">{row.decisions||'其他设备已处理，本次无需再次提交。'}</div>
            <p className="meta mt-4">{row.detail}</p>
          </section>
        ):ask?(
          <>
            <h1 className="mt-7 text-[23px] leading-9">{question}</h1>
            <p className="copy mt-3 text-muted">连接断开时，电脑可能已经收到了消息。为避免重复执行，不会直接再发一条。</p>
            <div className="mt-6 space-y-3">
              {options.map((option,i)=>(
                <button className={`flex w-full items-start gap-3 rounded-xl border p-4 text-left ${option===answer?'border-border-strong bg-selection':'border-border'}`} aria-pressed={option===answer} key={option} onClick={()=>edit(key,{text:option})}>
                  <span className={`${option===answer?'icon-[lucide--circle-check] text-brand':'icon-[lucide--circle] text-subtle'} mt-0.5 size-5 shrink-0`} />
                  <span><strong>{option}</strong><span className="meta mt-1 block">{i?'恢复网络后，由我决定如何继续。':'只等待本次操作的接收记录。'}</span></span>
                </button>
              ))}
            </div>
            <label className="mt-6 block text-[15px] font-medium">你的回答<textarea className="field mt-2" rows={3} placeholder="选择一项或输入自己的回答" value={answer} onChange={e=>edit(key,{text:e.target.value})} /></label>
          </>
        ):(
          <>
            <h1 className="mt-7 text-[24px] leading-9">允许运行模块测试吗？</h1>
            <p className="copy mt-3 text-muted">Agent 需要检查编辑队列消息后，是否还会重复发送。测试将在电脑上运行。</p>
            <div className="file mt-6">
              <div className="meta line flex items-center gap-2 bg-shell px-4 py-3"><span className="icon-[lucide--terminal] size-4" />{project(row.pid).name} / android</div>
              <pre className="mono scroll overflow-auto px-4 py-5">{command}</pre>
            </div>
            <div className="sect"><h2>影响范围</h2></div>
            <p className="copy">执行 Gradle 测试脚本，可能下载依赖、写入构建缓存和测试报告。</p>
            <div className="notice mt-6 flex gap-3 text-warning"><span className="icon-[lucide--shield-check] mt-0.5 size-5 shrink-0" />此请求受保护，只能为本次运行授权。</div>
          </>
        )}
      </Body>
      <Bar>
        {!pending?(
          <>
            <button className="action solid" onClick={()=>go('/chat',{sid:row.id},true)}>回到会话</button>
            {next&&<button className="action" onClick={()=>go('/decision',{sid:next.id},true)}>下一条待处理</button>}
          </>
        ):writable?(
          <>
            {ask?<button className="action solid" disabled={!answer.trim()} onClick={()=>decide(answer)}>提交回答</button>:(
              <div className="grid grid-cols-2 gap-3">
                <button className="action outline-btn text-danger" onClick={()=>set('拒绝')}>拒绝</button>
                <button className="action solid" onClick={()=>decide('允许一次')}>允许一次</button>
              </div>
            )}
            <button className="action" onClick={()=>back()}>稍后处理</button>
          </>
        ):<button className="action soft" onClick={()=>go('/computers')}>无法操作，查看电脑权限</button>}
      </Bar>
      {allow&&<Confirm danger title="拒绝此次申请？" description="不会执行这条命令。可以在会话中补充下一步要求。" action="拒绝" close={()=>set('')} submit={()=>decide(allow)} />}
    </>
  )
}

export function Work(){
  const {row,patch,go,back,writable,scope,toast}=useApp()
  const [sheet,set]=useState('')
  const [idx,select]=useState(0)
  const [value,write]=useState('')
  const close=()=>set('')
  const queue=row.queue
  const running=row.phase==='running'
  const tasks=row.id==='live'?[['后台任务','对比上传日志','已读取原图和压缩图的传输记录'],['子代理','检查上传超时','核对切换网络后的重试条件']]:[]
  const actions:Record<string,[string,string,Partial<Session>]>={
    compact:['压缩上下文','保留原始记录，用摘要继续对话。',{compacted:true}],
    retry:['重试本轮','再次执行上一条指令，可能重复产生操作。',{phase:'running',detail:'正在重试当前轮'}],
    rewind:['回退上轮','只回退最后一轮对话，不恢复电脑上的文件。',{messages:row.messages?.slice(0,-1),phase:'idle',rewound:true,detail:'上轮对话已回退，文件未变更'}],
    clear:['清除目标','停止自动跟进，已经运行的任务不会被删除。',{goal:'',paused:false}],
  }
  return (
    <>
      <Head title="执行控制" sub={scope(row.pid)} onBack={()=>back('/chat',{sid:row.id})} />
      <Body pad>
        <section className="pane">
          <div className="flex items-center justify-between gap-2"><h2>会话目标</h2><span className="meta">{row.paused?'已暂停':phases[row.phase][0]}</span></div>
          <p className="copy mt-2">{row.goal||'未设置目标'}</p>
          {writable&&(
            <div className="mt-2 flex items-center gap-5">
              {row.goal&&<button className="jump" onClick={()=>patch({paused:!row.paused})}>{row.paused?'恢复目标':'暂停目标'}</button>}
              <button className="jump" onClick={()=>{write(row.goal);set('goal')}}>{row.goal?'编辑':'设置目标'}</button>
              {row.goal&&<button className="jump ml-auto" onClick={()=>set('clear')}>清除</button>}
            </div>
          )}
        </section>
        <div className="sect"><h2>待发队列 · {queue.length}</h2></div>
        {queue.map((msg,i)=><Row key={i} title={msg} sub="本轮结束后发送" icon="icon-[lucide--list-ordered] text-muted" onClick={writable?()=>{select(i);write(msg);set('queue')}:undefined} />)}
        {!queue.length&&<p className="meta">没有排队的消息</p>}
        <div className="sect"><h2>后台任务与子代理</h2></div>
        {tasks.map(([kind,name,detail],i)=>{
          const stopped=row.stopped?.includes(name)
          return (
            <div key={name} className="line flex items-center gap-3 py-3">
              <span className={`${i?'icon-[lucide--bot]':'icon-[lucide--terminal]'} size-5 shrink-0 text-muted`} />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{name}</p>
                <p className="meta">{kind} · {stopped?'已停止':detail}</p>
              </div>
              {writable&&!stopped&&<button className="touch text-[14px] text-danger" aria-label={'停止'+name} onClick={()=>{select(i);set('task')}}>停止</button>}
            </div>
          )
        })}
        {!tasks.length&&<p className="meta">当前会话没有额外的执行项。</p>}
        <div className="sect"><h2>会话维护</h2></div>
        <Row title={row.model||models[0]} sub={`思考深度：${row.level||'中'}`} onClick={writable?()=>set('model'):undefined} icon="icon-[lucide--cpu] text-muted" />
        {writable&&['compact','retry','rewind'].map((key,i)=>(
          <Row key={key} title={actions[key][0]} icon={['icon-[lucide--minimize-2]','icon-[lucide--rotate-cw]','icon-[lucide--undo-2]'][i]} onClick={()=>set(key)} disabled={canDecide(row)||row.phase==='unknown'||(running&&i>0)||(key==='rewind'&&row.rewound)} />
        ))}
        {running&&<p className="meta">本轮结束后可重试或回退。回退对话不会还原文件。</p>}
      </Body>
      {running&&writable&&<Bar><button className="action outline-btn text-danger" onClick={()=>set('stop')}>停止当前轮</button></Bar>}
      {sheet==='model'&&<Config close={close} />}
      {(sheet==='stop'||sheet==='task')&&<Stop target={sheet==='task'?tasks[idx][1]:undefined} close={close} />}
      {actions[sheet]&&<Confirm title={`${actions[sheet][0]}？`} description={actions[sheet][1]} action={actions[sheet][0]} close={close} danger={sheet==='rewind'} submit={()=>{patch(actions[sheet][2]);toast(actions[sheet][0]+'已完成')}} />}
      {(sheet==='queue'||sheet==='goal')&&(
        <Sheet title={sheet==='goal'?'编辑目标':'编辑待发消息'} close={close}>
          <textarea className="field" rows={4} aria-label="编辑内容" value={value} onChange={e=>write(e.target.value)} />
          <button className="action solid mt-5 w-full" disabled={!value.trim()} onClick={()=>{
            if(sheet==='goal')patch({goal:value.trim()})
            else patch({queue:queue.map((s,i)=>i===idx?value:s)})
            close()
          }}>保存</button>
          {sheet==='queue'&&(
            <div className="mt-3 grid grid-cols-2 gap-3">
              <button className="action soft" disabled={!value.trim()} onClick={()=>{patch({queue:queue.filter((_,i)=>i!==idx),messages:[...(row.messages||[]),{text:value,files:[]}],phase:'running',detail:'正在处理补充要求'});close();go('/chat',{sid:row.id},true)}}>{running?'立即插话':'立即发送'}</button>
              <button className="action text-danger" onClick={()=>{patch({queue:queue.filter((_,i)=>i!==idx)});close()}}>移出队列</button>
            </div>
          )}
        </Sheet>
      )}
    </>
  )
}
