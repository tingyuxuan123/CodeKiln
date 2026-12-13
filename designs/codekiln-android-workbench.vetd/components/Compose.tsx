import {useState,useRef} from 'react'
import {Head,Bar,Body,Sheet,Row,Confirm} from './ui'
import {ModelSheet} from './Devices'
import {useApp} from './state'
import {empty,first,project,projects,size,taskName,type FileItem,type Session} from './data'

export function Attachments({files,remove}:{files:FileItem[],remove?:(i:number)=>void}){
  const [focused,set]=useState<FileItem>()
  if(!files.length)return null
  return (
    <>
      <div className="scroll max-h-[154px] space-y-2 overflow-y-auto">
        {files.map((file,i)=>(
          <div key={i} className="flex min-h-[60px] items-center rounded-lg bg-panel pl-3">
            <button className="flex min-w-0 flex-1 items-center gap-3 py-2 pr-2 text-left" onClick={()=>set(file)}>
              {file.image?<img alt="" src={file.image} className="size-10 rounded-md object-cover" />:<span className="icon-[lucide--file-text] size-6 shrink-0 text-muted" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-medium">{file.name}</span>
                <span className="meta block">{size(file.bytes)}</span>
              </span>
            </button>
            {remove&&<button className="touch" aria-label="移除附件" onClick={()=>remove(i)}><span className="icon-[lucide--x] size-[18px]" /></button>}
          </div>
        ))}
      </div>
      {focused&&(
        <Sheet title="附件预览" close={()=>set(undefined)}>
          <p className="copy mb-4 break-all">{focused.name} · {size(focused.bytes)}</p>
          {focused.image?<img className="max-h-[500px] w-full object-contain" src={focused.image} alt={focused.name} />:
            <pre className="mono evidence">{focused.body||'仅显示文件信息。'}</pre>}
        </Sheet>
      )}
    </>
  )
}
export function Attach({id,labels=false}:{id:string,labels?:boolean}){
  const {draft,edit,toast}=useApp()
  const [busy,set]=useState(false)
  async function add(input:HTMLInputElement){
    const selected=Array.from(input.files||[])
    input.value=''
    const prior=draft(id).files
    const pictures=selected.filter(file=>file.type.startsWith('image/'))
    const images=prior.filter(f=>f.image)
    const limit=20*1024*1024
    if(pictures.length+images.length>10||pictures.reduce((n,f)=>n+f.size,0)+images.reduce((n,f)=>n+f.bytes,0)>limit){toast('图片最多 10 张，合计不超过 20 MiB');return}
    if(selected.length-pictures.length+prior.length-images.length>5||selected.some(file=>file.size>limit||!file.size)){toast('最多 5 个普通文件，每个不超过 20 MiB，不能是空文件');return}
    set(true)
    try{
      const more=await Promise.all(selected.map(async file=>({name:file.name,bytes:file.size,
        image:file.type.startsWith('image/')?URL.createObjectURL(file):undefined,
        body:/\.(txt|md|log|json|csv)$/i.test(file.name)?await file.slice(0,16384).text():undefined})))
      edit(id,{files:[...prior,...more]})
    }catch{toast('读取失败，请重新选择附件')}finally{set(false)}
  }
  return (
    <div className={`flex items-center gap-1 ${labels?'gap-4':'-ml-2'}`}>
      {['图片','文件'].map((label,index)=>(
        <label key={label} className="touch cursor-pointer gap-2 text-[14px] font-medium text-muted focus-within:ring-1 focus-within:ring-brand">
          <span className={`${index?'icon-[lucide--paperclip]':'icon-[lucide--image]'} size-5`} />
          {labels&&label}
          <input className="sr-only" type="file" accept={index?undefined:'image/*'} multiple aria-label={'添加'+label} disabled={busy} onChange={e=>add(e.currentTarget)} />
        </label>
      ))}
    </div>
  )
}

export function Create(){
  const {target,setTarget,host,draft,edit,draftModel,setDraftModel,prefs,setItems,go,toast}=useApp()
  const id='new:'+target
  const data=draft(id)
  const machine=host(target)
  const [model,level]=draftModel[id]||[prefs.model,prefs.level]
  const [sheet,set]=useState('')
  const close=()=>set('')
  const sent=useRef(false)
  const ready=!!(data.text.trim()||data.files.length)
  function send(){
    if(!ready||machine?.access!=='full'||sent.current)return
    sent.current=true
    const sample=data.text===first.text&&target==='app'
    const sid='local-'+Date.now()
    const newRow:Session={id:sid,pid:target,title:sample?taskName:data.text.trim().slice(0,18)||data.files[0]?.name||'新会话',time:'刚刚',model,level,
      prompt:data.text,files:data.files,goal:data.text.trim()||'检查附件',queue:[],phase:'running',demo:sample,detail:'电脑已接收，正在处理需求'}
    setItems(old=>[newRow,...old]);edit(id,empty)
    go('/chat',{sid},true);toast('示例电脑已接收任务')
  }
  return (
    <>
      <Head title="新会话" right={<button className="jump px-3" disabled={!ready} onClick={()=>set('clear')}>清空草稿</button>} />
      <Body pad>
        <div className="meta">发送到</div>
        <button className="row line mb-5 pb-4" onClick={()=>set('pick')}>
          <span className="icon-[lucide--folder-open] size-6" />
          <span className="min-w-0 flex-1">
            <span className="block text-[19px] font-semibold">{project(target).name}</span>
            <span className="meta flex items-center gap-2"><span className={`size-2 rounded-full ${machine?.access==='full'?'bg-success':'bg-subtle'}`} />{machine?.name||'已移除'} · {machine?.access==='full'?'可操作':'不可操作'}</span>
          </span>
          <span className="jump">切换<span className="icon-[lucide--chevron-down] size-4" /></span>
        </button>
        <label className="block font-medium" htmlFor="task">任务内容</label>
        <div className="composer mt-3 px-4 pt-4 pb-2">
          <textarea id="task" className="prose-size mb-3 block h-[130px] w-full resize-none leading-7" placeholder="描述需求，或输入 / 查看命令" value={data.text} onChange={e=>edit(id,{text:e.target.value})} />
          <Attachments files={data.files} remove={n=>edit(id,{files:data.files.filter((_,i)=>i!==n)})} />
          <div className="mt-3 flex items-center justify-between border-t border-border pt-1">
            <Attach id={id} labels />
            <button className="touch" aria-label="快捷命令" onClick={()=>set('command')}><span className="icon-[lucide--square-slash] size-5 text-muted" /></button>
          </div>
        </div>
        <div className="meta mt-3">每次最多 10 张图片和 5 个文件</div>
        <div className="mt-6">
          <Row title={model} icon="icon-[lucide--cpu]" sub={level==='关闭'?'已关闭思考':`思考深度：${level}`} onClick={()=>set('model')} />
        </div>
        {machine?.access!=='full'&&<p className="notice mt-4 text-warning">请切换到在线且能操作的电脑。</p>}
      </Body>
      <Bar>
        <div className="meta text-center">{ready?'已保留在当前项目的草稿中':'输入内容或添加附件后即可发送'}</div>
        <button className="action bg-brand text-brand-foreground" disabled={!ready||machine?.access!=='full'} onClick={send}><span className="icon-[lucide--arrow-up] size-5" />创建并发送</button>
      </Bar>
      {sheet==='pick'&&(
        <Sheet title="选择项目和电脑" close={close}>
          <p className="meta mb-3">切换后，文字和附件仍保留在原项目。</p>
          {projects.filter(p=>host(p.id)).map(p=>{
            const h=host(p.id)!
            const d=draft('new:'+p.id)
            return <Row key={p.id} title={p.name} sub={`${h.name} · ${h.access==='read'?'仅查看':h.access==='offline'?'离线':d.text||d.files.length?'有草稿':'可操作'}`} disabled={h.access!=='full'} icon="icon-[lucide--folder]" onClick={()=>{setTarget(p.id);close()}} right={target===p.id?<span className="icon-[lucide--check] size-5" />:undefined} />
          })}
        </Sheet>
      )}
      {sheet==='model'&&<ModelSheet model={model} level={level} close={close} save={(m,l)=>setDraftModel(prev=>({...prev,[id]:[m,l]}))} />}
      {sheet==='clear'&&<Confirm title="清空这份草稿？" description="不会删除手机上的源文件。" close={close} action="清空草稿" submit={()=>edit(id,empty)} danger />}
      {sheet==='command'&&(
        <Sheet title="快捷命令" close={close}>
          {['/plan','/review'].map((c,i)=><Row key={c} title={c} sub={i?'审阅当前改动':'先规划再执行'} onClick={()=>{edit(id,{text:c+' '+data.text.replace(/^\/(plan|review)\s*/,'')});close()}} />)}
        </Sheet>
      )}
    </>
  )
}

export function UploadFailure(){
  const {row,scope,go,patch,writable}=useApp()
  const ready=row.phase==='uploaded'
  const resolved=row.phase!=='upload'&&!ready
  const sent=useRef(false)
  return (
    <>
      <Head title="发送记录" sub={scope(row.pid)} />
      <Body pad>
        <h1 className="mt-3 text-[24px]">{resolved?'已确认送达':ready?'附件已就绪':'有一个文件没传成功'}</h1>
        <p className="copy mt-3 text-muted">{resolved?'请回原会话跟进。':ready?'正文尚未发送。确认后将使用同一会话中的两份附件。':'会话已创建，正文还没发送。请补传失败的日志。'}</p>
        <div className="pane my-7"><strong>{row.title}</strong><p className="copy mt-2">{row.prompt}</p></div>
        <h2>本次附件</h2>
        {row.files?.map((file,i)=>{
          const ok=i===0||ready||resolved
          return (
            <div key={file.name} className="line py-2">
              <Row title={file.name} icon="icon-[lucide--file-text] text-muted" sub={`${size(file.bytes)} · ${ok?'已上传':'未写入电脑'}`} right={<span className={`${ok?'icon-[lucide--circle-check] text-success':'icon-[lucide--circle-x] text-danger'} size-5`} />} />
            </div>
          )
        })}
        {!resolved&&<p className="meta mt-5">已经上传的文件将直接复用，不会重新创建会话。</p>}
      </Body>
      <Bar>
        <button className="action solid" disabled={!writable} onClick={()=>{
          if(resolved){go('/chat',{sid:row.id},true);return}
          if(!ready){patch({phase:'uploaded',detail:'附件已就绪，等待你发送正文'});return}
          if(sent.current)return
          sent.current=true
          patch({phase:'running',detail:'电脑已接收，正在整理排查步骤'})
          go('/chat',{sid:row.id},true)
        }}>{resolved?'查看原会话':ready?'继续发送正文':'只重试 cellular.log'}</button>
      </Bar>
    </>
  )
}

export function Restore(){
  const {row,scope,go,patch}=useApp()
  return (
    <>
      <Head title={row.title} sub={scope(row.pid)} />
      <Body pad extra="flex flex-col">
        <div className="ml-auto max-w-[88%] rounded-[16px] bg-panel px-4 py-3">{row.prompt}</div>
        <div className="meta mt-2 flex items-center justify-end gap-1"><span className="icon-[lucide--check-check] size-4 text-success" />电脑已接收 · {row.time}</div>
        <div className="my-auto py-6 text-center">
          <span className="icon-[lucide--messages-square] size-10 text-muted" />
          <h1 className="mt-3 text-[22px]">对话内容没能加载</h1>
          <p className="copy mx-5 mt-3 text-muted">电脑已收到上面的指令。重新读取只会同步这条会话，不会重复发送。</p>
        </div>
      </Body>
      <Bar>
        <button className="action solid" onClick={()=>{
          patch({phase:'running',detail:'我正在按系统版本整理常见安装问题。'})
          go('/chat',{sid:row.id},true)
        }}><span className="icon-[lucide--refresh-cw] size-5" />重新读取会话</button>
        <button className="action" onClick={()=>go('/computers')}>检查电脑连接</button>
      </Bar>
    </>
  )
}

export function Recovery(){
  const {row,scope,go,patch,setHosts,host}=useApp()
  const resolved=row.phase!=='unknown'
  const lost=host(row.pid)?.access==='offline'
  const steps=[['会话已创建','已在原项目中找到会话。'],['上传阶段已完成','本次没有需要上传的附件。'],[resolved?'已收到原回执':'等待接收回执',resolved?'电脑已接收这条消息，不需要重发。':'消息可能已送达，需连接电脑核对。']]
  return (
    <>
      <Head title="发送记录" sub={scope(row.pid)} />
      <Body pad>
        <div className={`mt-4 flex items-center gap-3 ${resolved?'text-success':'text-warning'}`}>
          <span className={`${resolved?'icon-[lucide--circle-check]':'icon-[lucide--cloud-off]'} size-7`} />
          <h1 className="text-[24px]">{resolved?'已确认送达':lost?'发送结果待确认':'连接已恢复'}</h1>
        </div>
        <p className="copy mt-3 text-muted">{resolved?'这次只核对了原操作，没有发出第二条消息。':lost?'发送时电脑断开了连接。消息和目标已保留，不会自动重发。':'可以核对原消息的接收记录。'}</p>
        <div className="pane my-7">
          <div className="meta mb-2 flex justify-between"><span>{row.title}</span><time>{row.time}</time></div>
          <p>{row.prompt}</p>
        </div>
        {steps.map(([name,desc],i)=>(
          <div className="relative flex gap-4 pb-7" key={i}>
            {i<2&&<span className="absolute top-7 bottom-1 left-2.5 w-px bg-border-strong" />}
            <span className={`${i<2||resolved?'icon-[lucide--circle-check] text-success':'icon-[lucide--clock-3] text-warning'} mt-0.5 size-5`} />
            <div><strong>{name}</strong><p className="copy mt-1 text-muted">{desc}</p></div>
          </div>
        ))}
      </Body>
      <Bar>
        <button className="action solid" onClick={()=>{
          if(resolved)go('/chat',{sid:row.id},true)
          else if(lost)setHosts(all=>all.map(h=>h.id===project(row.pid).host?{...h,access:'full'}:h))
          else patch({phase:'running',detail:'电脑已接收，正在汇总日志'})
        }}>{resolved?'打开原会话':lost?'重新连接电脑':'核对原回执'}</button>
        {!resolved&&<button className="action" onClick={()=>go('/computers')}>查看电脑状态</button>}
      </Bar>
    </>
  )
}
