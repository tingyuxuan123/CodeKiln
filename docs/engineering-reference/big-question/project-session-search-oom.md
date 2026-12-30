# 并发搜索项目会话耗尽主进程内存

## 症状

2026-12-30 在 macOS arm64 安装版 0.3.62 核验。后台做梦整理并发发出两次
`search_context(scope: "project_sessions")` 后，整窗停止响应。Main 持续占满一个核，
worker 仍能写入会话，记忆请求每隔 30 秒报 `Memory request timed out`。

## 根因

用与 Electron Framework UUID 匹配的调试符号还原 `sample` 栈。主线程在
`JSON.parse` 分配字符串时进入垃圾回收，等待 `MarkCompactCollector::Evacuate` 完成。
V8 回收线程已进入 `FatalProcessOutOfMemory`，反复触发信号。仅看系统剩余内存容易漏诊。

0.3.62 的 `searchProjectSessions` 先用 `loadProjectSnapshots` 保留整个项目的所有快照，再搜索、分页。
`limit` 只限制返回条数。Main 可以同时处理多个请求，每次独立加载一份。
在同版本 Electron 43.4.1 独立进程中只读测量，389 份共 1,654 MiB 的会话文件，
单次加载后强制回收，堆使用量从 25 增至 2,165 MiB。两份快照估算约 4,280 MiB，
超过该环境测得的 4,192 MiB 堆上限。

## 修法

Main 的 `scanProjectSnapshots` 逐个读取会话。同一份权威注册表上的扫描请求轮流读文件，
同时请求同一项目、根目录、会话和文件时共享正在解析的快照。读取结束即移除共享记录。
每次轮到该请求时，直接从注册表查验归属和路径，避免反复复制整张注册表。

`projectPage` 只保留当页结果，并复制短预览，避免字符串切片引用整段原文。
为保持总数和游标语义，仍按原顺序扫描后续会话，累计条数并用全部有效会话的修订号校验游标。
按任务 ID 读取交付结果时优先查当前会话，找到即结束。

同模块还有三处开销需要单独控制。现场直接触发点仍是并发加载项目会话。

- `tasks` 在同一轮读取中从校验过的分支提取任务归属，包括快照中没有的 `task-start`。
  交付优先，同名日志不重复读取。任务按 ID 排序，分页前只保留内容哈希和独立复制的短预览或命中片段，
  内存仍随任务数增长。旧版任务游标使用整段文本计算修订号，升级后应从第一页重新查询。
  批量列举可跳过损坏、过大或不可用的日志，单条读取维持原校验，越权错误不吞掉。
- `prepareContextSearch` 为一次正则查询创建一个 VM。短文本按最多 32 段、合计 65,536 个
  UTF-16 码元分批，长记录逐段匹配。每段单独重置匹配位置和 500 次命中上限。
  VM 每次运行限时 50 毫秒，每份会话保留 1 秒正则预算。关键词无需 VM。
- worker 在 30 秒超时、工具取消或会话释放时，沿 `context-remote-query` 发送
  `cancel: true`，只带原会话、代次和请求 ID。Main 在该 worker 内匹配取消，文件之间停止扫描，
  丢弃迟到结果。已经开始的文件读取或同步解析可以完成，其他共享该读取的请求继续执行。

旧版恢复前核对未提交的整理任务，启动时 `reconcileProjectDream`
会将它重新入队。关闭自动触发只影响新任务，无法清除已排队的重试。

## 回归防线

- `queryBridge.test.ts` 用临时文件模拟 80 份大历史和 80 份任务日志，在 128 MiB 老生代上限的子进程内
  并发搜索和读取两种范围的大纲。另测共享读取、单次授权扫描、坏日志、游标失效、项目隔离和取消。
- 2026-12-30 在隔离的 Electron 43.4.1 进程只读重放原两条搜索，389 份历史耗时约 4.2 秒，
  以 10 毫秒间隔采样的 JS 堆峰值约 142 MiB。数值仅作复测参考，不作为固定门槛。
- 同机并发运行同词正则和关键词查询，单次查询复用 VM 后耗时约 13.5 秒，再分批后约 4.8 秒，
  两种搜索均命中 11 条。另一次任务大纲和搜索并发读取约 4.4 秒，共列出 3,164 个任务。
- 用合成数据经开发网关验证 DeepSeek 和 Kimi 均并发调用 `search_context` 查询项目正则和任务关键词，
  按 `limit: 2` 返回 3 条命中的前 2 条和下一页游标。避免将真实历史发送给模型。

## 相关代码

- `src/main/services/agentHost.ts`、`src/main/services/memory/queryBridge.ts`
- `src/main/services/dreaming/reconcile.ts`、`src/main/services/dreaming/runner.ts`
- `src/agent/contextEngine/queryEngine.ts`、`src/agent/tools/contextQuery.ts`
- `src/agent/tools/memoryWrite.ts`、`src/shared/memory/rpc.ts`、`src/main/services/memory/host.ts`
