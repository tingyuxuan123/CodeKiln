import {useState,useRef,useEffect} from 'react';
import Workbench,{Lights} from './Workbench';

const sections=[
  ['偏好设置','icon-[lucide--sliders-horizontal]',['通用','对话','外观','快捷键']],
  ['模型与智能体','icon-[lucide--box]',['模型服务','内置工具','智能体类型','指令文件']],
  ['远程与设备','icon-[lucide--monitor-smartphone]',['设备','SSH']],
  ['统计与资源','icon-[lucide--chart-no-axes-combined]',['用量','资源']]
] as const;
const icons=['icon-[lucide--settings-2]','icon-[lucide--message-square]','icon-[lucide--palette]','icon-[lucide--keyboard]','icon-[lucide--server]','icon-[lucide--wrench]','icon-[lucide--bot]','icon-[lucide--file-text]','icon-[lucide--smartphone]','icon-[lucide--square-terminal]','icon-[lucide--chart-column]','icon-[lucide--gauge]'];
const labels=sections.flatMap(g=>g[2]);
const swatches=['#f2581b','#408abf','#7c4ed6','#4f46e5','#0d8a88','#b4740c','#3c4250'];
const colors=['狐狸橙','海洋蓝','紫罗兰','靛蓝','青绿','琥珀','石墨'];
const modeNames=['浅色','深色','跟随系统'];
const modeIcons=['icon-[lucide--sun]','icon-[lucide--moon]','icon-[lucide--monitor]'];
const layoutNames=['经典布局','分栏布局'];
const layoutIcons=['icon-[lucide--panel-left]','icon-[lucide--columns-3]'];
const tabs=['界面与主题','排版与终端','背景'];
const options:Record<string,string[]>={
 '通用':['语言与通知','工作区与环境','终端 Shell','网络代理','自动更新'],
 '外观':['外观模式','工作台布局','强调色','正文字号','终端字体','背景图片'],
 '对话':['时间线与显示','上下文压缩','自动重试','归档闲置会话'],
 '快捷键':['新建任务','搜索工作区','切换侧栏','打开设置'],
 '模型服务':['服务商','默认模型','虚拟模型','标题摘要模型','子智能体模型'],
 '内置工具':['文件读取','编辑文件','网页搜索','代码搜索','终端命令'],
 '智能体类型':['子智能体','协作模式','任务模式'],
 '指令文件':['全局指令','项目指令','AGENTS.md'],
 '设备':['移动设备','设备配对','已连接设备'],
 'SSH':['SSH 主机','连接配置'],
 '用量':['模型调用','Token 用量','会话统计'],
 '资源':['本地资源','工作区','缓存']
};
function Seg({names,value,set,icons=[]}:{names:string[];value:number;set:(v:number)=>void;icons?:string[]}){
  return <div className="seg">
    {names.map((name,i)=><button type="button" key={name} aria-pressed={value===i} onClick={()=>set(i)}>
      {icons[i]&&<span className={icons[i]}/>}{name}
    </button>)}
  </div>
}
function Row({name,detail,children}:{name:string;detail?:string;children:any}){
  return <div className="row">
    <div><strong>{name}</strong>{detail&&<p>{detail}</p>}</div>
    {children}
  </div>
}
function Choice({values,initial=0}:{values:string[];initial?:number}){
  return <label className="pick">
    <select defaultValue={values[initial]}>{values.map(v=><option key={v}>{v}</option>)}</select>
    <span className="icon-[lucide--chevrons-up-down]"/>
  </label>
}
function Toggle({value,set,title}:{value:boolean;set:(b:boolean)=>void;title:string}){
  return <button className="toggle" role="switch" aria-label={title} aria-checked={value} onClick={()=>set(!value)}><i/></button>
}
function Step({v,set,title}:{v:number;set:(n:number)=>void;title:string}){
  return <div className="step">
    <button aria-label={'减小'+title} onClick={()=>set(Math.max(12,v-1))}><span className="icon-[lucide--minus]"/></button>
    <span>{v} px</span>
    <button aria-label={'增大'+title} onClick={()=>set(Math.min(20,v+1))}><span className="icon-[lucide--plus]"/></button>
  </div>
}
export default function Settings({variant}:{variant:string}){
 const live=variant==='live', compact=variant==='index';
 const [page,setPage]=useState('外观');
 const [tab,setTab]=useState(0);
 const [group,setGroup]=useState(0);
 const [query,setQuery]=useState('');
 const [layout,setLayout]=useState(1);
 const [mode,setMode]=useState(live?1:0);
 const [accent,setAccent]=useState(0);
 const [size,setSize]=useState(14);
 const [term,setTerm]=useState(14);
 const [wall,setWall]=useState(false);
 const [prefs,setPrefs]=useState<Record<string,boolean>>({'仅主智能体发送通知':true,'自动更新':true,'精简只读工具调用':true,'固定未完成的待办事项':true,'自动重试':true});
 const search=useRef<HTMLInputElement>(null);
 const dark=mode===1||(mode===2&&window.matchMedia('(prefers-color-scheme:dark)').matches);
 const go=(name:string,t=0)=>{setPage(name);setTab(t);setGroup(sections.findIndex(g=>g[2].some(n=>n===name)));setQuery('')};
 useEffect(()=>{const key=(e:KeyboardEvent)=>{if((e.metaKey||e.ctrlKey)&&e.key==='f'){e.preventDefault();search.current?.focus()}if(e.key==='Escape')setQuery('')};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)},[]);
 const results=labels.flatMap(name=>[name,...options[name]].filter(s=>s.toLowerCase().includes(query.trim().toLowerCase())).map(s=>({name,s})));
 const find=<div className="find">
   <span className="icon-[lucide--search]"/>
   <input ref={search} placeholder="搜索设置" value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&results.length){const {name,s}=results[0];go(name,s.includes('背景')?2:/字号|字体/.test(s)?1:0)}}}/>
   {query?<button aria-label="清除" onClick={()=>setQuery('')}><span className="icon-[lucide--x]"/></button>:<kbd>⌘ F</kbd>}
   {query&&<div className="results">
     {results.length===0&&<p>没有匹配的设置</p>}
     {results.map(({name,s})=><button key={name+s} onClick={()=>go(name,s.includes('背景')?2:/字号|字体/.test(s)?1:0)}>{s}<small>{name}</small></button>)}
   </div>}
 </div>;
 const categories=(i:number)=>sections[i][2].map(name=><button key={name} aria-current={page===name?'page':undefined} onClick={()=>go(name)}>
    <span className={icons[labels.indexOf(name)]}/>{name}
 </button>);
 const groups=sections.map(([label,icon,items],i)=><button key={label} title={label} aria-label={label} aria-pressed={group===i} onClick={()=>go(items[0])}>
   <span className={icon}/>{!compact&&label}
 </button>);
 const tones=<div className="tones">{swatches.map((hex,i)=><button key={hex} title={colors[i]} aria-label={colors[i]} aria-pressed={accent===i} style={{background:hex}} onClick={()=>setAccent(i)}>
   {accent===i&&<span className="icon-[lucide--check]"/>}
 </button>)}</div>;
 const modes=<Seg names={modeNames} icons={modeIcons} value={mode} set={setMode}/>;
 const layouts=<Seg names={layoutNames} icons={layoutIcons} value={layout} set={setLayout}/>;
 const bodySize=<Step v={size} set={setSize} title="正文字号"/>;
 const typeRows=<>
    <Row name="对话正文字号"><Step v={size} set={setSize} title="对话正文字号"/></Row>
    <Row name="终端字体"><Choice values={['JetBrains Mono','SF Mono','Menlo']}/></Row>
    <Row name="终端字号"><Step v={term} set={setTerm} title="终端字号"/></Row>
 </>;
 const background=<Row name="背景图片" detail={compact?'在工作台面板下方显示图片':undefined}><Toggle value={wall} set={setWall} title="背景图片"/></Row>;
 const switchRow=(name:string,detail?:string)=><Row key={name} name={name} detail={detail}>
   <Toggle title={name} value={!!prefs[name]} set={x=>setPrefs({...prefs,[name]:x})}/>
 </Row>;
 const tabbar=<div className="tabs">{tabs.map((name,i)=><button key={name} aria-pressed={tab===i} onClick={()=>setTab(i)}>{name}</button>)}</div>;
 const appearance=compact?<div className="parameters">
    <h2>界面与主题</h2>
    <Row name="外观模式">{modes}</Row>
    <Row name="工作台布局">{layouts}</Row>
    <Row name="强调色">{tones}</Row>
    <h2>排版与终端</h2>
    {typeRows}
    <Row name="终端配色"><Choice values={['Dracula','GitHub Light Default','Nord']}/></Row>
    <h2>背景</h2>
    {background}
 </div>:live?<div className="studio">
    <div className="stage">
      <div className="stage-head"><span className="icon-[lucide--panels-top-left]"/>工作台预览</div>
      <Workbench large split={layout===1} size={size} term={term} wall={wall}/>
      <div className="caption">{layoutNames[layout]}<span>·</span>{modeNames[mode]}<span>·</span>{colors[accent]}</div>
    </div>
    <div className="inspector">
      <h2>外观模式</h2>{modes}
      <h2>工作台布局</h2>{layouts}
      <h2>强调色</h2>{tones}
      <Row name="对话字号">{bodySize}</Row>
      <Row name="终端字号"><Step v={term} set={setTerm} title="终端字号"/></Row>
      {background}
    </div>
 </div>:<>
   {tabbar}
   {tab===0?<div className="native-view">
     <Row name="外观模式">{modes}</Row>
     <h2>工作台布局</h2>
     <div className="previews">
       {layoutNames.map((name,i)=><button key={name} aria-pressed={i===layout} onClick={()=>setLayout(i)}>
         <Workbench split={i===1}/>
         <div className="legend">
           <div><strong>{name}</strong><p>{i===0?'独立活动栏，快速切换工作区':'导航并入侧栏，留出更宽的编辑区'}</p></div>
           <i>{layout===i&&<span className="icon-[lucide--check]"/>}</i>
         </div>
       </button>)}
     </div>
     <Row name="强调色" detail="用于发送、开关和输入焦点">{tones}</Row>
   </div>:tab===1?<div className="parameters">
     <h2>对话与终端</h2>{typeRows}
     <h2>排版预览</h2>
     <div className="type-demo"><p style={{fontSize:size}}>已更新侧栏布局，保留项目和会话的切换方式。</p><code style={{fontSize:term}}>❯ git status --short</code></div>
   </div>:<div className="parameters">{background}<div className="wallbay"><Workbench split={layout===1} large wall={wall}/></div></div>}
 </>;
 const other=page==='通用'?<>
    <h2>语言与通知</h2>
    <Row name="语言"><Choice values={['简体中文','English']}/></Row>
    {switchRow('仅主智能体发送通知','子智能体完成任务时不单独提醒')}
    <h2>工作区与环境</h2>
    <Row name="终端 Shell"><Choice values={['系统默认','zsh','bash']}/></Row>
    <Row name="Worktree 根目录"><Choice values={['默认目录','自定义目录']}/></Row>
    <Row name="网络代理"><Choice values={['跟随系统','直连','自定义']}/></Row>
    <h2>更新</h2>
    {switchRow('自动更新','自动下载并安装新版本')}
    {switchRow('空闲时重启并应用更新')}
 </>:page==='对话'?<>
    <h2>时间线与显示</h2>
    {['编辑文件时打开变更面板','精简只读工具调用','执行时展开文件编辑','流式输出时展开推理','自动折叠早先的轮次','回复后折叠活动','固定未完成的待办事项'].map(x=>switchRow(x))}
    <h2>执行与归档</h2>
    {switchRow('自动重试')}
    <Row name="归档闲置会话"><Choice values={['从不','7 天后','30 天后']}/></Row>
 </>:<>
   <h2>{sections[group][0]}</h2>
   {options[page].map((item,i)=>page==='内置工具'?switchRow(item):<details key={item}>
      <summary>{item}<span className="icon-[lucide--chevron-down]"/></summary>
      {page==='快捷键'?<kbd>{['⌘ N','⌘ K','⌘ B','⌘ ,'][i]}</kbd>:<p>此处仅预览设置分类，未连接本机数据。</p>}
   </details>)}
 </>;
 return <div className={`prefs ${variant} ${dark?'night':''}`} style={{'--hot':swatches[accent]} as any}>
    {live?<header className="horizontal">
       <Lights/>
       <nav>{groups}</nav>
       {find}
    </header>:compact?<header className="compact-head">
       <Lights/><b>设置</b><span className="icon-[lucide--chevron-right]"/>{sections[group][0]}<span className="icon-[lucide--chevron-right]"/>{page}
       {find}
    </header>:null}
    <div className="flex min-h-0 flex-1">
      {compact&&<nav className="rail">{groups}</nav>}
      {!live&&<aside>
        {!compact?<><div className="traffic"><Lights/></div>{find}</>:<div className="dir-name">{sections[group][0]}</div>}
        <nav className="directory">
          {compact?categories(group):sections.map(([name],i)=><div key={name}>
            <h3>{name}</h3>{categories(i)}
          </div>)}
        </nav>
        {compact&&page==='外观'&&<div className="side-preview">
          <Workbench split={layout===1} wall={wall}/>
          <div>{layoutNames[layout]} · {modeNames[mode]}</div>
        </div>}
      </aside>}
      <main key={page}>
        {live&&<nav className="subnav">{categories(group)}</nav>}
        <div className="page-head">
          <h1>{page}</h1>
          {compact&&page==='外观'&&<button className="reset" onClick={()=>{setAccent(0);setLayout(0);setSize(14);setMode(0);setTerm(14);setWall(false)}}><span className="icon-[lucide--rotate-ccw]"/>恢复默认</button>}
        </div>
        {page==='外观'?appearance:<div className="parameters">{other}</div>}
      </main>
    </div>
 </div>
}
