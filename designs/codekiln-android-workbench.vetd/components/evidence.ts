import {command} from './data'

export function runEvidence(round:number){
  const fixed=round===3
  const version=fixed?'9f21e6b':'b763e2f'
  const tests=[
    {name:'序号缺失时重新同步',method:'resyncOnGap',ms:fixed?48:42,ok:fixed,log:fixed?'收到第 53 帧，已请求补齐第 52 帧。':'ReplayTest.kt:64\n预期：请求同步第 52 帧\n实际：直接接收了第 53 帧'},
    {name:'忽略已收到的重复消息',method:'skipDuplicate',ms:31,ok:true,log:'收到重复的第 51 帧，只保留一次。'},
    {name:'按序接收下一条消息',method:'acceptNext',ms:18,ok:true,log:'第 51、52、53 帧按顺序写入。'},
    {name:'恢复连接后保留草稿',method:'restoreDraft',ms:71,ok:true,log:'草稿仍属于原电脑和原会话。'},
  ]
  const failed=tests.filter(t=>!t.ok)
  const passed=tests.length-failed.length
  const duration=tests.reduce((n,t)=>n+t.ms,0)
  const patches=[
    {file:'Replay.kt',path:'kit/src/main/Replay.kt',line:38,kind:'修改',lines:[
      ' fun receive(frame: Frame) {',
      '     val seq = frame.seq',
      ...(fixed?['     if (seq <= last) return','+    if (seq != last + 1) {','+        requestSync(last + 1)','+        return','+    }']:['-    if (seq < last) return','+    if (seq <= last) return']),
      '     append(frame)','     last = seq',' }',
    ]},
    {file:'ReplayTest.kt',path:'kit/src/test/ReplayTest.kt',line:fixed?62:53,kind:fixed?'修改':'新增',lines:fixed?[
      '+@Test fun resyncOnGap() {','+    replay(51, 53)','+    assertSyncRequested(52)','+}',
    ]:['+@Test fun skipDuplicate() {','+    replay(51, 51)','+    assertCount(1)','+}']},
  ]
  const count=(lines:string[],sign:string)=>lines.filter(l=>l.startsWith(sign)).length
  const all=patches.flatMap(p=>p.lines)
  const summary=fixed?'重复消息会被忽略。序号不连续时会先补齐缺失的消息，再继续接收。':'重复消息已去除，但如果中间缺了一条，后面的消息仍会被直接接收。'
  const artifacts=[
    {name:'replay-report.txt',type:'测试报告',body:`${command}\n版本 ${version} · 第 ${round} 轮\n${passed}/${tests.length} 通过 · 用例合计 ${duration} ms\n\n${tests.map(t=>`${t.ok?'PASS':'FAIL'}  ${t.method}  ${t.ms} ms\n${t.log}`).join('\n\n')}`},
    {name:'reconnect-notes.md',type:'修改说明',body:`# 重连处理 · 第 ${round} 轮\n\n${summary}\n\n## 相关文件\n${patches.map(p=>'- '+p.path).join('\n')}\n\n${failed.length?'未完成：序号缺失时重新同步。':'已覆盖重复消息与序号缺失两类场景。'}`},
  ]
  return {fixed,version,tests,passed,failed,duration,patches,summary,artifacts,count,added:count(all,'+'),removed:count(all,'-')}
}
