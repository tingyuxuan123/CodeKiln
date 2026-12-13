export const hosts = ['MacBook Pro', 'Mac mini']
export const projects = [
  { id: 'enso', name: 'EnsoCode', host: hosts[0] },
  { id: 'docs', name: 'kiln-docs', host: hosts[1] },
  { id: 'relay', name: 'relay-server', host: hosts[1] },
]
export const projectOf = (id: string) => projects.find(p => p.id === id) || projects[0]
export const models = ['Claude Sonnet 4.6', 'GPT-5.4', 'Claude Opus 4.6']
export type Attachment = { name: string, content?: string, image?: string, bytes: number }
export type Draft = { text: string, files: Attachment[] }
export const blank: Draft = { text: '', files: [] }
const log = '14:08:02  Wi-Fi disconnected\n14:08:03  5G available\n14:08:15  Reconnected to MacBook Pro\n14:08:16  Session resumed'
export const sample: Draft = {
  text: '看一下这份日志，为什么从 Wi-Fi 切到 5G 后，要等十几秒才能收到新消息？',
  files: [{ name: 'reconnect.log', content: log, bytes: log.length }],
}
export const ask = {
  text: '其他搜索结果怎么排序？',
  options: ['最近活跃的优先', '运行中的优先'],
}
export const steps = [
  { name: '读取', file: 'InboxFilter.kt', detail: '结果按最近活跃时间排列，没有区分标题、项目名和电脑名。' },
  { name: '修改', file: 'InboxFilter.kt', changes: [
    { sign: '−', code: 'return matches.sortedByRecent()' },
    { sign: '+', code: 'return matches.sortedByDescending {' },
    { sign: '+', code: '    it.title.equals(query, true)' },
    { sign: '+', code: '}' },
  ] },
  { name: '测试', file: 'InboxFilterTest', checks: ['标题完全匹配优先', '按项目名搜索', '按电脑名搜索'] },
]
export type Status = 'ask' | 'running' | 'idle'
export type Session = {
  id: string, project: string, title: string, time: string, status: Status,
  goal: string, prompt: string, reply: string, files?: Attachment[], model?: string,
  messages?: Draft[], queue?: Draft[], answer?: string, stopped?: boolean,
}
export const sessions: Session[] = [
  {
    id: 'search', project: 'enso', title: '优化会话搜索排序', time: '14:32', status: 'ask',
    goal: '标题完全匹配的会话排在最前',
    prompt: '搜「断线重连」时，同名会话反而排在下面。把标题完全匹配的放到最前面。',
    reply: '找到了原因：筛选后只按时间排序，没有区分标题是否完全匹配。',
  },
  {
    id: 'upload', project: 'enso', title: '修复大图上传失败', time: '14:26', status: 'running',
    goal: '检查图片压缩与重试逻辑', prompt: '手机发原图时偶尔卡在上传中，帮我查一下。',
    reply: '普通照片可以上传。我在对比原图和压缩图的传输过程，检查失败后能否继续上传。',
  },
  {
    id: 'guide', project: 'docs', title: '更新 Android 配对指南', time: '14:08', status: 'running',
    goal: '补充扫码和粘贴链接两种方式', prompt: '把首次配对的两种方式都写进快速入门。',
    reply: '已补充扫码步骤，正在核对粘贴链接时两端的提示。',
  },
  {
    id: 'history', project: 'enso', title: '长对话滚动位置恢复', time: '11:50', status: 'idle',
    goal: '返回会话时保留阅读位置', prompt: '看历史记录时切出去，再回来不要跳到底部。',
    reply: '已按会话保存阅读位置。切换回来时会定位到离开前的消息，点“回到最新”才会滚到底部。',
  },
  {
    id: 'notes', project: 'docs', title: '整理版本更新说明', time: '昨天', status: 'idle',
    goal: '整理本周发布内容', prompt: '整理这周移动端用得上的更新。',
    reply: '已按配对、远程会话和文件传输三个主题整理了更新说明。',
  },
  {
    id: 'logs', project: 'relay', title: '排查中继连接超时', time: '周一', status: 'idle',
    goal: '核对连接日志的时间线', prompt: '对比直连和中继的握手时间。',
    reply: '整理了两组日志。延迟出现在切换网络之后，建议下一步核对手机重新连接的时间。',
  },
]
