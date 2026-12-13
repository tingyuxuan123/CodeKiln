import {useState,type ReactNode} from 'react'
import {Head,Body,Bar,Row,Sheet,Confirm,Segments,useCopy} from './ui'
import {command,receipt,size} from './data'
import {useApp} from './state'
import {runEvidence} from './evidence'

function useRun(){
  const app=useApp()
  const {route,row,go,edit,draft}=app
  const round=route.round||(app.path==='/delivery'&&!route.sid?3:row.turn)||2
  const report=runEvidence(round)
  const sid=row.id
  const stale=(row.turn||2)>round
  function visit(to:string,focus?:string){go(to,{sid,round,focus})}
  function follow(source:string,text:string){
    const current=draft(sid)
    const label=`第 ${round} 轮 · ${source}`
    if(current.source!==label)edit(sid,{text:[current.text,text].filter(Boolean).join('\n'),source:label})
    go('/chat',{sid})
  }
  return {...app,...report,stale,sid,round,visit,follow}
}

function ReviewHead({title,right}:{title:string,right?:ReactNode}){
  const {back,scope,row,round,sid,path}=useRun()
  return <Head title={title} sub={`${scope(row.pid)} · 第 ${round} 轮`} onBack={()=>back(path==='/result'?'/':'/result',{sid,round})} right={right} />
}
function Stats({added,removed}:{added:number,removed:number}){
  return (
    <span className="flex items-center gap-2 text-[14px] font-medium">
      <span className="text-success">+{added}</span>
      <span className="text-danger">−{removed}</span>
    </span>
  )
}
function Action({label,click}:{label:string,click:()=>void}){
  const {writable,go,row,stale}=useRun()
  if(!writable)return <button className="action soft" onClick={()=>go('/computers')}>查看电脑权限</button>
  if(stale)return <button className="action solid" onClick={()=>go('/result',{sid:row.id})}>查看最新一轮</button>
  return <button className="action solid" onClick={click}><span className="icon-[lucide--message-square-plus] size-5" />{label}</button>
}
export function Result(){
  const {go,row,round,sid,version,added,removed,summary,patches,tests,passed,artifacts,stale,fixed,visit,patch}=useRun()
  const [rounds,set]=useState(false)
  return (
    <>
      <ReviewHead title="本轮结果" right={<button className="touch" aria-label="切换轮次" onClick={()=>set(true)}><span className="icon-[lucide--history] size-5" /></button>} />
      <Body pad remember={`result:${sid}:${round}`}>
        <h1 className="mt-1 text-[23px]">{row.title}</h1>
        <div className="meta mt-2 flex items-center gap-2">
          <span className="icon-[lucide--git-commit-horizontal] size-5" />
          <code className="mono">{version}</code>
          <span>·</span><span>{stale?'历史版本':fixed?'验证通过':'需要跟进'}</span>
        </div>
        <p className="prose-size mt-4 leading-7">{summary}</p>
        <button className={`notice mt-5 flex w-full items-center gap-3 text-left ${fixed?'text-success':'text-danger'}`} onClick={()=>visit('/checks')}>
          <span className={`${fixed?'icon-[lucide--circle-check]':'icon-[lucide--circle-x]'} size-5 shrink-0`} />
          <span className="flex-1"><strong className="block text-[15px]">{fixed?'重连测试全部通过':'序号缺失时重新同步'}</strong><span className="block">{passed} / {tests.length} 项通过 · {fixed?'查看执行记录':'查看失败原因'}</span></span>
          <span className="icon-[lucide--chevron-right] size-4" />
        </button>
        <div className="sect">
          <h2>代码改动 · {patches.length}</h2>
          <Stats added={added} removed={removed} />
        </div>
        {patches.map((p,i)=><Row key={p.file} title={p.file} icon="icon-[lucide--file-code-2] text-muted" sub={p.kind+' · '+p.path.split('/').slice(0,-1).join('/')} onClick={()=>visit('/changes',String(i))} />)}
        <div className="line my-3" />
        <Row title="本轮产物" sub={artifacts.map(a=>a.type).join('、')} icon="icon-[lucide--files] text-muted" right={<span className="jump">{artifacts.length} 个文件<span className="icon-[lucide--chevron-right] size-4" /></span>} onClick={()=>visit('/files')} />
        <Row title="查看原会话" icon="icon-[lucide--messages-square] text-muted" onClick={()=>go('/chat',{sid})} />
      </Body>
      <Bar>
        {stale?<button className="action solid" onClick={()=>go('/result',{sid})}>查看最新一轮</button>:fixed?(
          <button className="action solid" onClick={()=>visit('/delivery')}>{row.phase==='delivered'?'查看交付凭据':'准备交付'}</button>
        ):<button className="action solid" onClick={()=>visit('/checks')}>检查失败用例<span className="icon-[lucide--arrow-right] size-5" /></button>}
        {!stale&&<button className="action" disabled={row.reviewed} onClick={()=>patch({reviewed:true})}>{row.reviewed?'已审阅，未触发操作':'仅标记已审阅'}</button>}
      </Bar>
      {rounds&&(
        <Sheet title="按轮查看" close={()=>set(false)}>
          {(row.turn===3?[3,2]:[2]).map(n=><Row key={n} title={`第 ${n} 轮`} sub={n===3?'已修复序号缺失':'1 个失败用例'} onClick={()=>{set(false);go('/result',{sid,round:n},true)}} />)}
          <p className="meta my-3">只列出有执行报告的轮次。</p>
        </Sheet>
      )}
    </>
  )
}

export function Changes(){
  const {patches,count,route,follow,stale,version}=useRun()
  const [index,set]=useState(Number(route.focus)||0)
  const [hideContext,toggle]=useState(false)
  const copy=useCopy()
  const file=patches[index]
  const lines=file.lines.filter(l=>!hideContext||!l.startsWith(' '))
  const loc=`${file.file}:${file.line}`
  let n=file.line
  return (
    <>
      <ReviewHead title="代码差异" />
      <Body pad>
        <Segments labels={patches.map(p=>p.file)} value={index} select={set} />
        <div className="sect">
          <span className="flex min-w-0 items-center gap-2"><span className="icon-[lucide--file-code-2] size-5" /><strong>{file.file}</strong></span>
          <Stats added={count(file.lines,'+')} removed={count(file.lines,'-')} />
        </div>
        <button className="jump -mt-2" onClick={()=>copy(file.path)}>{file.path}<span className="icon-[lucide--copy] ml-1 size-4" /></button>
        <div className="file mt-3">
          <div className="meta line flex items-center justify-between bg-shell px-3">
            <span>{file.kind} · 第 {file.line} 行起</span>
            <button aria-label="复制改动片段" className="touch -mr-2" onClick={()=>copy(file.lines.join('\n'))}><span className="icon-[lucide--copy] size-4" /></button>
          </div>
          <pre className="scroll mono overflow-x-auto py-2">
            {lines.map((line,i)=>{
              const sign=line[0]
              const num=sign==='-'?'':n++
              return (
                <code key={i} className={`flex min-w-max py-1 pr-2 ${sign==='+'?'bg-success/10 text-success':sign==='-'?'bg-danger/10 text-danger':''}`}>
                  <span className="w-9 shrink-0 pr-2 text-right text-subtle">{hideContext?'':num}</span>
                  <span className="w-4 shrink-0">{sign}</span>{line.slice(1)}
                </code>
              )
            })}
          </pre>
        </div>
        <div className="flex items-center justify-between">
          <span className="meta">{stale?'历史版本':'当前版本'} · {version}</span>
          <button className="jump" onClick={()=>toggle(!hideContext)}>{hideContext?'显示上下文':'只看改动'}</button>
        </div>
        <div className="sect"><h2>未计入本轮</h2></div>
        <p className="copy text-muted">README.md 有其他工作区改动，来源未确认。不会作为本轮 Agent 的修改交付。</p>
      </Body>
      <Bar>
        <Action label="针对这段修改提问" click={()=>follow(loc,`请检查 ${file.path} 第 ${file.line} 行附近的改动，补齐缺失场景并重跑相关测试。`)} />
      </Bar>
    </>
  )
}

export function Checks(){
  const {tests,version,fixed,duration,passed,follow,stale,visit}=useRun()
  const [selected,set]=useState(0)
  const copy=useCopy()
  const test=tests[selected]
  return (
    <>
      <ReviewHead title="测试结果" />
      <Body pad>
        <h1 className="text-[23px]">{fixed?'全部通过':`${tests.length-passed} 项测试失败`}</h1>
        <p className="copy mt-2 text-muted">{passed} / {tests.length} 项通过 · 用例合计 {duration} ms · {version}</p>
        <button className="mt-4 flex min-h-12 w-full items-center justify-between gap-3 rounded-lg bg-shell px-3 text-left" onClick={()=>copy(command)}>
          <code className="mono">{command}</code><span className="icon-[lucide--copy] size-4 text-muted" />
        </button>
        {stale&&<p className="notice mt-4 text-warning">此报告只对应旧版本，不能证明最新版的测试结果。</p>}
        <div className="sect"><h2>重连与消息回放</h2></div>
        {tests.map((t,i)=>(
          <section key={t.name} className="line">
            <button aria-expanded={i===selected} className="row" onClick={()=>set(i)}>
              <span className={`${t.ok?'icon-[lucide--circle-check] text-success':'icon-[lucide--circle-x] text-danger'} size-5 shrink-0`} />
              <span className="flex-1 text-[15px] font-medium">{t.name}</span>
              <span className="meta">{t.ms} ms</span>
              <span className={`${selected===i?'icon-[lucide--chevron-up]':'icon-[lucide--chevron-down]'} size-4 text-muted`} />
            </button>
            {selected===i&&(
              <div className={`notice mb-4 ${t.ok?'text-success':'text-danger'}`}>
                <div className="flex items-center justify-between"><code className="mono">{t.method}()</code><button aria-label="复制测试输出" onClick={()=>copy(t.log)} className="touch -my-2 -mr-2"><span className="icon-[lucide--copy] size-4" /></button></div>
                <pre className="mt-1 whitespace-pre-wrap font-sans text-[14px] leading-6">{t.log}</pre>
              </div>
            )}
          </section>
        ))}
        <p className="meta mt-5">仅覆盖本轮重连用例，未运行 Android 真机测试。</p>
      </Body>
      <Bar>
        <Action label={test.ok?'就此用例追问':'让 Agent 修复'} click={()=>follow(test.method,`${test.ok?'请复核':'请修复'} ${test.method}：${test.name}。完成后重跑 ${command}，报告结果。`)} />
        <button onClick={()=>visit('/changes','1')} className="action">查看测试代码</button>
      </Bar>
    </>
  )
}

export function Files(){
  const {artifacts,version,downloads,setDownloads,follow,toast,stale,round}=useRun()
  const [selected,choose]=useState(0)
  const [full,expand]=useState(false)
  const file=artifacts[selected]
  const key=version+':'+file.name
  const copy=useCopy()
  function save(){
    const url=URL.createObjectURL(new Blob([file.body],{type:'text/plain;charset=utf-8'}))
    const a=document.createElement('a');a.href=url;a.download=file.name;a.click()
    setTimeout(()=>URL.revokeObjectURL(url),30000)
    setDownloads(old=>[...new Set([...old,key])]);toast('已请求保存示例文件，请查看下载记录')
  }
  return (
    <>
      <ReviewHead title="本轮产物" />
      <Body pad>
        <h1 className="text-[22px]">{artifacts.length} 个文件</h1>
        <p className="meta mt-1 mb-5">第 {round} 轮 · {stale?'历史版本':'版本'} {version}</p>
        {artifacts.map((f,i)=>(
          <button key={f.name} className={`mb-2 flex min-h-[74px] w-full items-center gap-3 rounded-xl px-3 text-left ${selected===i?'bg-selection':'bg-surface'}`} aria-pressed={selected===i} onClick={()=>choose(i)}>
            <span className="icon-[lucide--file-text] size-6 shrink-0 text-muted" />
            <span className="min-w-0 flex-1"><strong className="block truncate text-[15px]">{f.name}</strong><span className="meta block">{f.type} · {size(new TextEncoder().encode(f.body).length)}</span></span>
            {selected===i&&<span className="icon-[lucide--check] size-5" />}
          </button>
        ))}
        <div className="sect"><h2>预览</h2><button className="jump" onClick={()=>expand(true)}><span className="icon-[lucide--expand] size-4" />查看全文</button></div>
        <pre className="evidence mono">{file.body.split('\n').slice(0,7).join('\n')}{file.body.split('\n').length>7?'\n…':''}</pre>
        <button className="jump w-full" onClick={async()=>{
          if(!navigator.share){await copy(file.body);return}
          try{await navigator.share({title:file.name,text:file.body})}catch{toast('未分享此文件')}
        }}><span className="icon-[lucide--share-2] size-4" />{typeof navigator.share==='function'?'分享内容':'复制以分享'}</button>
      </Body>
      <Bar>
        <button className="action solid" onClick={save}><span className="icon-[lucide--download] size-5" />{downloads.includes(key)?'重新保存文件':'保存到手机'}</button>
        <button className="action" onClick={()=>follow(file.name,`请检查第 ${round} 轮的 ${file.name}，`)}>引用到会话</button>
      </Bar>
      {full&&(
        <Sheet title={file.name} close={()=>expand(false)}>
          <pre className="evidence mono">{file.body}</pre>
          <button className="jump w-full" onClick={()=>copy(file.body)}>复制全文</button>
        </Sheet>
      )}
    </>
  )
}

export function Delivery(){
  const {sid,round,fixed,stale,row,version,patches,go,patch,visit,artifacts,passed,writable}=useRun()
  const [confirm,set]=useState(false)
  const [text,edit]=useState('请只提交这两个文件，附上本轮测试报告，返回提交标识。不要推送或发布。')
  const sent=!!row.deliveryText
  const delivered=row.phase==='delivered'
  const copy=useCopy()
  return (
    <>
      <ReviewHead title={delivered?'交付凭据':sent?'交付进度':'交付确认'} />
      <Body pad>
        <h1 className="mt-1 text-[23px]">{delivered?'已收到交付凭据':sent?'已发送交付要求':'确认交付范围'}</h1>
        <p className="copy mt-2 text-muted">{row.title} · {version}</p>
        <div className="sect"><h2>本轮文件</h2><button className="jump" onClick={()=>visit('/changes')}>查看差异<span className="icon-[lucide--chevron-right] size-4" /></button></div>
        {patches.map(p=><div key={p.file} className="flex items-center gap-3 py-2"><span className="icon-[lucide--file-code-2] size-5 text-muted" /><code className="mono">{p.path}</code></div>)}
        <div className="line mt-4" />
        <Row title={fixed?`${passed} 项重连用例通过`:'仍有测试失败'} icon={fixed?'icon-[lucide--circle-check] text-success':'icon-[lucide--circle-x] text-danger'} onClick={()=>visit('/checks')} />
        <Row title={artifacts[0].name} icon="icon-[lucide--file-text] text-muted" onClick={()=>visit('/files')} />
        {delivered?(
          <div className="pane mt-5">
            <p className="font-medium text-success">示例电脑已返回本地提交</p>
            <button className="jump" onClick={()=>copy(receipt)}><code>{receipt}</code><span className="icon-[lucide--copy] ml-1 size-4" /></button>
            <p className="copy">仅包含上方文件，未推送、未发布。其他工作区改动不在本次交付中。</p>
          </div>
        ):sent?(
          <section className="mt-5">
            <p className="pane">{row.deliveryText}</p>
            <p className="notice mt-4 text-warning">接收指令不代表已交付，尚未收到结果凭据。</p>
          </section>
        ):(
          <>
            <label className="mt-6 block font-medium">交付要求<textarea className="field copy mt-3 font-normal" value={text} rows={4} onChange={e=>edit(e.target.value)} /></label>
            <p className="meta mt-4">操作仍受电脑端审批规则约束。未确认来源的改动不包含在本次范围内。</p>
          </>
        )}
      </Body>
      <Bar>
        {delivered?<button className="action solid" onClick={()=>go('/',{},true)}>回到工作动态</button>:sent?<button className="action solid" onClick={()=>patch({phase:'delivered',detail:`已提交 ${receipt} · 未推送`})}>查看示例交付回执</button>:
          <button className="action solid" disabled={!fixed||stale||!text.trim()||!writable} onClick={()=>set(true)}>发送交付要求</button>}
        <button className="action" onClick={()=>go('/chat',{sid})}>回到会话</button>
      </Bar>
      {confirm&&<Confirm title="让 Agent 执行交付？" description={`只会向当前会话发送这条指令：${text}`} action="确认发送" close={()=>set(false)} submit={()=>patch({turn:round,deliveryText:text,phase:'running',detail:'等待交付凭据',messages:[...(row.messages||[]),{text,files:[]}]})} />}
    </>
  )
}
