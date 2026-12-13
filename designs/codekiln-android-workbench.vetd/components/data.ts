export type Host = { id: string; name: string; access: 'full' | 'read' | 'offline'; link: string }
export const machines: Host[] = [
  {id:'pro',name:'MacBook Pro',access:'full',link:'直连'},
  {id:'mini',name:'Mac mini',access:'read',link:'中继'},
  {id:'desk',name:'Studio PC',access:'offline',link:'中继'},
]
export const projects = [
  {id:'app',name:'EnsoCode',host:'pro'}, {id:'site',name:'kiln-docs',host:'pro'},
  {id:'mirror',name:'EnsoCode',host:'mini'}, {id:'relay',name:'relay-server',host:'desk'},
  {id:'empty',name:'kiln-web',host:'pro'}, {id:'paired',name:'EnsoCode',host:'new'},
]
export const models = ['Claude Sonnet 4.6','GPT-5.4','Claude Opus 4.6']
export const thinking = ['关闭','低','中','高']
export type FileItem = {name:string, bytes:number, body?:string, image?:string}
export type Draft = {text:string, files:FileItem[], source?:string}
export const empty:Draft = {text:'',files:[]}
const log = '14:08:02  Wi-Fi disconnected\n14:08:03  Cellular connected\n14:08:04  Resume: seq 51\n14:08:04  Duplicate: seq 51'
export const first:Draft = {text:'切到 5G 后，最后一条回复出现了两次。请按日志复现，修复后补一个回归测试。',files:[{name:'reconnect.log',bytes:log.length,body:log}]}
export type Phase = 'ask'|'approve'|'running'|'review'|'unknown'|'idle'|'delivered'|'stopped'|'upload'|'uploaded'|'restore'
export type Session = {
  id:string; pid:string; title:string; time:string; phase:Phase; detail:string; prompt:string;
  queue:string[]; goal:string; paused?:boolean; stopped?:string[]; decisions?:string; turn?:number;
  files?:FileItem[]; messages?:Draft[]; model?:string; level?:string; compacted?:boolean; reviewed?:boolean;
  demo?:boolean; request?:'ask'|'approve'; rewound?:boolean; deliveryText?:string;
}
export const question = '切换网络后，未确认的消息怎么处理？'
export const options = ['等待原回执','提示我手动核对']
export const command = './gradlew :kit:test'
export const receipt = 'c4a71d2'
export const taskName = '修复断线后的重复消息'
export const examples:Session[] = [
  {id:'reply',pid:'app',title:'优化弱网重连体验',phase:'ask',time:'14:36',detail:question,prompt:'手机从 Wi-Fi 切到 5G 时，尽量不要打断对话。',goal:'换网时保留已发送消息的状态',queue:[]},
  {id:'allow',pid:'app',title:'验证消息队列',phase:'approve',time:'14:33',detail:'申请运行 Android 模块测试',prompt:'检查队列里编辑过的消息是否只发送一次。',goal:'验证待发消息的顺序',queue:[]},
  {id:'fix',pid:'app',title:taskName,phase:'review',time:'14:28',detail:'重连测试中有 1 项失败',prompt:first.text,goal:'修复重复回复并补回归测试',turn:2,queue:[]},
  {id:'live',pid:'app',title:'大图上传失败排查',phase:'running',time:'14:25',detail:'正在对比原图和压缩图的上传日志',prompt:'从相册上传原图时偶尔会卡住。帮我查一下是不是网络切换导致的。',goal:'定位大图上传中断的原因',queue:['补测一次弱网下的上传。']},
  {id:'docs',pid:'site',title:'更新 Android 配对指南',phase:'running',time:'14:21',detail:'正在核对首次配对的操作步骤',prompt:'把扫码和粘贴链接两种方式都写进快速入门。',goal:'补全首次配对指引',queue:[]},
  {id:'copy',pid:'mirror',title:'核对深色主题对比度',phase:'idle',time:'昨天',detail:'已整理低对比度的文字样式。',prompt:'检查深色主题的文字对比度。',goal:'核对深色主题',queue:[]},
  {id:'pending',pid:'relay',title:'汇总中继连接日志',phase:'unknown',time:'13:50',detail:'连接中断，发送结果待确认',prompt:'请汇总今天的连接日志，按断线原因分组。',goal:'核对中继连接情况',queue:[]},
  {id:'capture',pid:'site',title:'更新故障排查文档',phase:'upload',time:'13:42',detail:'日志上传失败，正文尚未发送',prompt:'参考两份日志，补充网络切换后的排查步骤。',goal:'整理排查步骤',files:[{name:'wifi.log',bytes:35,body:'13:41:20  Network: Wi-Fi connected.'},{name:'cellular.log',bytes:33,body:'13:41:31  Network: LTE connected.'}],queue:[]},
  {id:'snapshot',pid:'site',title:'整理安装常见问题',phase:'restore',time:'13:32',detail:'电脑已接收，但对话内容未加载',prompt:'把安装过程中遇到的常见问题放在一起。',goal:'补充安装说明',queue:[]},
]
export const phases = {
  ask:['待回答','icon-[lucide--message-circle-question-mark] text-warning'],
  approve:['待审批','icon-[lucide--shield-check] text-warning'],
  running:['运行中','icon-[lucide--loader-circle] text-brand'],
  review:['待审阅','icon-[lucide--file-diff] text-muted'],
  unknown:['待确认','icon-[lucide--cloud-off] text-warning'],
  idle:['已完成','icon-[lucide--circle-check] text-success'],
  delivered:['已交付','icon-[lucide--package-check] text-success'],
  stopped:['已停止','icon-[lucide--circle-stop] text-muted'],
  upload:['上传失败','icon-[lucide--file-warning] text-danger'],
  uploaded:['待发送','icon-[lucide--file-check] text-success'],
  restore:['读取失败','icon-[lucide--message-square-warning] text-danger'],
}
export const canDecide = (s:Session) => s.phase==='ask'||s.phase==='approve'
export const needsRecovery = (s:Session) => ['unknown','upload','uploaded','restore'].includes(s.phase)
export const project = (id:string) => projects.find(p=>p.id===id) || projects[0]
export const fallback:Record<string,string> = {'/decision':'allow','/chat':'live','/work':'live','/recovery':'pending','/delivery':'fix','/upload':'capture','/restore':'snapshot'}
export const size = (n:number) => n<1024?`${n} B`:n<1048576?`${Math.ceil(n/1024)} KB`:`${(n/1048576).toFixed(1)} MB`
