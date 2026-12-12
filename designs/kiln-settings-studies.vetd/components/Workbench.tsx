const icons=['icon-[lucide--square-pen]','icon-[lucide--images]','icon-[lucide--pen-tool]','icon-[lucide--blocks]'];
function Lines({widths}:{widths:number[]}) {
  return <div className="strokes">
    {widths.map((w,i)=><i key={i} style={{width:`${w}%`}}/>)}
  </div>
}
export function Lights(){
  return <div className="lights" aria-hidden="true"><i/><i/><i/></div>
}
export default function Workbench({split,large=false,size=14,term=14,wall=false}:{split:boolean;large?:boolean;size?:number;term?:number;wall?:boolean}){
  return <div className={`mock ${large?'big':''} ${split?'split':''} ${wall?'wall':''}`} aria-label={split?'分栏布局预览':'经典布局预览'}>
    <div className="mock-top">
      <Lights/>
      <span className="icon-[lucide--panel-left]"/>
      {large && <span>EnsoCode</span>}
      <span className="icon-[lucide--panel-right] ml-auto"/>
    </div>
    <div className="mock-body">
      {!split && <div className="mock-rail">
        {icons.map(icon=><span className={icon} key={icon}/>)}
        <span className="icon-[lucide--settings-2] mt-auto"/>
      </div>}
      <div className="mock-nav">
        {split && icons.slice(0,3).map((icon,i)=><div className="mini-link" key={icon}>
          <span className={icon}/>
          {large ? ['新建任务','图片工作台','设计'][i] : <i style={{width:`${[50,72,36][i]}%`}}/>}
        </div>)}
        <div className="mini-seg">
          <div>{large?'项目':null}</div>
          {large&&<span>对话</span>}
        </div>
        <div className="mini-link"><span className="icon-[lucide--folder-open]"/>{large?'EnsoCode':<i style={{width:'64%'}}/>}</div>
        <div className="mini-active">{large?'调整工作台布局':<i/>}</div>
        <Lines widths={large?[80,58,73,56]:[80,58,73]}/>
      </div>
      <div className="mock-chat">
        <div className="mock-heading">
          <span className="icon-[lucide--message-square]"/>
          {large?'调整工作台布局':<i/>}
          <span className="icon-[lucide--plus] ml-auto"/>
        </div>
        <div className="mock-message">{large?'帮我精简一下侧栏':<i/>}</div>
        {large ? <div className="reply" style={{fontSize: Math.min(15,size-2)}}>
          <b>CodeKiln</b>
          <p>已合并项目操作，给会话列表留出更多空间。</p>
          <div className="mini-file"><span className="icon-[lucide--file-code-2]"/> Sidebar.tsx</div>
        </div>:<Lines widths={[59,95,79,45]}/>}
        <div className="mini-input">
          {large && <div>继续对话…</div>}
          <div><span className="icon-[lucide--plus]"/>{large?'计划':<i/>}
            <div className="send"><span className="icon-[lucide--arrow-up]"/></div>
          </div>
        </div>
      </div>
      <div className="mock-term">
        <div className="mock-heading"><span className="icon-[lucide--square-terminal]"/>{large?'终端':<i/>}</div>
        {large?<code style={{fontSize:Math.max(11,term-3),whiteSpace:'normal',overflowWrap:'anywhere'}}>❯ git status<br/>main<br/><br/>❯ ▍</code>:<Lines widths={[80,56,32]}/>}
      </div>
    </div>
  </div>
}
