# 从 Kettu 借鉴的改造计划（不含多 harness）

对照对象：`KettuAI/Kettu`（Electron 桌面版，AGPL-3.0，本地检出 `/Users/yfdl/Downloads/Kettu-main`）。
范围约定：**不做多 harness**，因此 Kettu 的 agent 解耦层（`AgentConnection` 接口、ACP 驱动、
48 家适配器、`carried-context` 的跨 agent 交接）整层不在本计划内。
保留的只有「同一 harness 内的会话内核、界面做法与工程门禁」。

两个仓库是同量级项目（我们 src 约 51 万行 / 1227 个测试文件；Kettu src 约 85 万行 / 699 个测试文件），
功能面我们基本不缺：fork（`forkFromMessage` / `forkFromEntry`）、rewind、worktree、steer、
plan/ask/approval 卡、消息队列、coworker/subagent、pair 远程、插件沙箱都已存在。
所以下面全部是**做法**层面的差距，不是功能补课。

## 判定标准

选入本计划的，同时满足三条：

1. 解决我们已经记录过的问题（`docs/engineering-reference/big-question/` 里有对应坑），
   或者补上一块明确的空缺（比如会话正文搜索）。
2. 不与现有边界冲突：正文仍是可丢弃投影、权威仍是 worker / JSONL
   （见 `llmdoc/sessions/message-projection.mdx`）。
3. 能拆成可独立提交、可单测的改动，不需要先做大重构。

## 总览

| 批次 | 项 | 收益 | 成本 | 风险 |
|------|----|------|------|------|
| P0-1 | 颜色与对比度门禁 | 样式回归从「靠人眼」变成「靠 CI」 | 0.5–1 天 | 低（会先暴露存量违规） |
| P0-2 | 会话恢复 `settled` 定型 | 重启/断连后不留半截流式气泡与假运行态 | 0.5 天 | 中（要先证明真的没在跑） |
| P0-3 | import 架构守卫 | 层边界从文档变成规则 | 0.5 天 | 低（存量违规需登记） |
| P0-4 | 通知/推送文案统一纯函数 | 通知说清「它要你做什么」 | 0.5 天 | 低 |
| P1-5 | 「待你处理」置顶分组 | 侧栏先给需要我动手的会话 | 1 天 | 低 |
| P1-6 | 审批卡按钮层级 | 危险操作不再和「允许一次」平权 | 0.5 天 | 低 |
| P1-7 | 队列卡片堆 | steer / queue 的选择在输入区说清 | 1 天 | 中（与压缩中发送的老坑相邻） |
| P1-8 | 侧栏 tab 三阶降级 | tab 变多时不挤爆 | 0.5 天 | 低 |
| P1-9 | 插件主题卡片显示对比度提示 | 第三方主题不再静默变瞎 | 0.5 天 | 低 |
| P2-9 | 会话索引库（分页 + 全文搜索） | 补上正文搜索，根治长会话翻页 | 3–5 天 | 中（新增持久化面） |
| P2-10 | 上下文交接预算 | 长会话交接/回流不炸窗口 | 1–2 天 | 低 |
| P2-11 | worktree 保守删除与自愈 | 少丢工作、少卡死 | 1 天 | 低 |
| P2-12 | 假 worker 端到端装置 | 真机才暴露的问题能进单测 | 2–3 天 | 中 |

建议节奏：批次一（P0-1…4）先落地，都是门禁与纯函数，收益立刻可见；
批次二（P1）连续做，都是小 UI 收敛；批次三（P2）逐项独立排期，每一项一个提交。

**当前状态**：批次一（P0-1…4）已全部落地，每项一节末尾都有「落地记录」写明实际口径与偏离原因；
批次二、三尚未开始。P1-9 由 P0-1 的第 4 条下沉而来（`paletteContrastIssues()` 已实现，
缺的是界面消费）。

---

## P0：门禁与纯逻辑

### P0-1 颜色与对比度门禁

**Kettu 做法**

- 唯一颜色源 `src/renderer/src/styles/tokens.css`，三道闸：
  ESLint 自定义规则 `kettu/no-color-literals`（`tools/lint/color-literals.mjs`，禁 TSX 内 hex 与 Tailwind 调色板）、
  `tools/lint/css-colors.mjs`（扫 css/html/svg，品牌 SVG 白名单，`<meta theme-color>` 只许等于主题令牌）、
  `tools/lint/contrast.mjs`（依 `src/shared/contrast-pairs.json` 断言 WCAG AA 4.5:1、控件填充 3:1）。
- 同一份 pair 表在运行时复用：`src/shared/themes.ts:contrastIssues()` →
  设置里安装第三方主题即报对比度问题。

**我们的现状**

- `package.json` 的 `lint` 只有 `biome check .`，没有任何色值或对比度脚本。
- 覆盖方式是**逐令牌手写断言**：`src/renderer/styles/kettuLight.test.ts`、`mintLight.*`、
  `cloudLight.*`、`typographyScale.*`、`inverseForeground.*`。
  新增一套主题或改一个变量不会被拦，只能靠补一份新的手写测试。
- 第三方主题走 `src/renderer/stores/pluginThemes.ts`，安装时不做对比度校验。

**落地**

1. 新增 `scripts/lint/color-literals.mjs`：扫 `src/renderer/**/*.css`、`*.html`、`*.svg`，
   报不在令牌声明块内的 hex / `rgb()` / `hsl()`；`src/renderer/assets/` 下的品牌 SVG 进白名单。
2. 新增 `src/shared/contrastPairs.ts`（前景/背景 pairs + 最低比值）与
   `scripts/lint/contrast.mjs`：解析 `src/renderer/styles/*.css` 里每个主题块的声明，逐 pair 断言。
3. `package.json`：`"lint": "biome check . && node scripts/lint/color-literals.mjs && node scripts/lint/contrast.mjs"`。
4. 渲染层复用同一份 pairs：`pluginThemes.ts` 应用主题前跑 `contrastIssues()`，问题显示在主题卡片上。

**验收**

- 往任意 css 加 `#ff0000` → lint 失败；把某个 `--text-*` 调到 2:1 → lint 失败。
- 现有 5 套浅色方案与深色方案全部通过；`pnpm test` 结果不变（原有令牌单测保留，作为防护网的第二层）。
- 装一个对比度不合格的第三方主题 → 卡片上出现提示，不静默变瞎。

**注意**：第一次跑一定会报一堆存量违规。先只报 `warning` 出一份清单、按目录逐条修，
再转成 `error`；不要为了过门禁去改语义色。

**落地记录（已完成，提交 `feat(lint): 颜色字面量与对比度门禁`）**

- `scripts/lint/color-literals.mjs`：只放行 `--*` 声明里的颜色；hex、`rgb()/rgba()/hsl()/hsla()`、
  以及「整个值就是具名颜色」都算违规。`color-mix(..., black)` 这类以 token 为主的运算不拦。
  实测存量 17 处，全部是压在生成图上的文字/操作条、浏览器 agent 描边、棋盘格底、
  以及两套浅色方案的禁用态填充，按「文件 + 选择器 + 属性」登记豁免理由，清单只减不增。
- 对比度：`src/shared/contrast.ts`（颜色解析、var 链、alpha 叠加、WCAG 比值）+
  `src/shared/contrastPairs.ts`（pair 表与豁免表）。CSS 侧由 `src/renderer/styles/contrast.test.ts`
  用 postcss 逐作用域解析后断言，新增浅色方案或改语义色会自动进校验。
- 两个设计上的硬结论：
  1. **半透明背景必须声明 `base`**（它压在哪块表面上）。不声明就归入 `unresolved` 报出来，
     不允许默认「叠到黑色上」——那样 `--accent: rgb(0 0 0 / 4%)` 会算成 1.27:1 的假违规。
  2. **豁免要写底线**（`floor`），低于底线照样失败；修好后测试报 `stale` 要求删行，
     偏离不会长期潜伏。
- 存量实测（`floor` 已按现值登记）：`--primary-foreground/--primary` 3.75:1、
  `--warning-foreground/--warning` 4.04:1、`--brand-foreground/--brand` 3.39–4.19:1、
  `--input/--panel` 1.21–1.73:1。前三项是填充上的白字，第四项是细线描边（Kettu 的层次体系），
  都是需要单独定色的视觉决策，不在门禁里顺手改。
- 未做完的部分：**插件主题卡片上的对比度提示**（原计划第 4 条）暂缓。
  `paletteContrastIssues()` 已实现并有用例（含仓库自带示例主题），但
  `usePluginThemesStore.errors` 目前在界面上根本不渲染，要显示得先加 UI 与文案，
  单独列为 P1 第 9 项。

### P0-2 会话恢复 `settled` 定型

**Kettu 做法**

- 完全不持久化运行态：重启后所有会话都是 `closed`，首次交互才 `revive()`。
- 定型集中在 `src/agent-host/threads/model.ts:settled()`：把悬空条目一次性定性——
  `streaming=false`、open tool → `cancelled`、permission → `withdrawn`、
  compaction → `cancelled`、待答卡片 → `timeout`。所以崩溃不会留下半截流式气泡。
- turn 边界不靠内存布尔，靠 thread 里的 `turn_end` 条目（`stopReason` / `durationMs` / `usage`），
  重启后仍能正确算「新一轮」和「回滚到哪」。

**我们的现状**

- 冷会话补水靠快照，reducer 按事件序号防回退、索引不匹配就丢弃正文并请求快照
  （`src/renderer/stores/sessions/reducer.ts`、`llmdoc/sessions/message-projection.mdx`）。
- 已记录的相邻坑：`big-question/optimistic-echo-blocks-snapshot.md`、
  `agent-end-run-scoped-messages.md`、`pi-auto-retry-willretry.md`。

**落地**

1. 新增纯函数 `settleStaleEntries(state, reason)`（放 `stores/sessions/` 下的独立文件，
   便于单测）：按条目类型把悬空态定型，产出与 reducer 同形的消息数组。
2. 调用点：冷会话首次补水后、`resume` 失败后、worker 进程退出事件后
   （对齐 `src/main/services/agentHost.completion.ts` 的收尾语义，避免两边各写一套）。
3. **前置判据**：定型之前必须有「会话确实不在跑」的证据（worker 存活状态 + 本 generation 无在途 turn）。
   没有证据就不要定型，否则会把正在跑的任务判死——这一步必须在实现里显式写成条件，而不是靠调用顺序。

**验收**

- 单测矩阵：5 种悬空类型 ×（有权威回显 / 只有乐观回显 / 无回显）。
- 真机：跑一个长 turn 中途 `kill` worker，重启后时间线无 `streaming` 遗留、工具卡显示已取消、输入可继续。

**落地记录（已完成）**

盘点后发现真正的问题不是「没有定型函数」，而是**同一次断开有三处各写一份清理清单，已经漂移**：

| 入口 | 位置 | 原清单 |
|------|------|--------|
| worker-exited | `reducer.ts` `applyAgentEvent` | 清审批/提问、任务与子代理 running→failed、`lastSeq=0`；**不清**工具输出、工具计时、压缩状态 |
| targeted 快照回空（worker 已释放） | `index.ts` 的 absentTarget 分支 | 只清 `started`、`status`、`error`、两个 ask 字段、`modelSwitchPending`；审批条、任务胶囊、工具输出、压缩标记全部残留 |
| 落盘 | `persistSnapshot.ts:persistOne` | 最全的一份，但也因此和前两处不同步 |

于是把「不管因为什么断开都不该残留」的字段收成一份 `src/renderer/stores/sessions/settle.ts`：

- `settledRunFields()`：`spawning`、`modelSwitchPending`、`pendingApprovals`、`pendingAsks`、
  `pendingCapabilityAsks`、`activeOauthAsk`、`runStartedAt`、`lastOutputAt`、`toolOutputs`、
  `toolStartedAt`、`toolDeadlineAt`、`designToolActivity`、`compaction`、`abortRequested`、
  `rewinding`、`restoringFiles`。每次返回新对象，调用点改它不会互相污染。
- `failRunningWork()`：后台任务与子代理 `running → failed`，保留在界面上（它们是历史），
  只是不再显示为进行中。
- **不进这份清单的**：`status` / `error` / 正文 / 草稿（三个入口语义不同：落盘写回 `idle`、
  正在看的会话要清正文让尾窗重补、无法恢复的会话落 `failed`），以及 `activeMs`
  （reducer 里先由 `settleTiming` 把 `runStartedAt → now` 并入，再铺清单）。
- 顺手修掉一个真 bug：`abortRequested` 原本会被写进 `settings.json`，重启后带着上一轮的
  「用户已中断」标记。

**前置判据**（原计划要求显式化）：快照路径只在「快照里没有这个会话的活绑定」时定型，
有活绑定的一律先 `continue`；reducer 路径以 `worker-exited` 事件本身为证据。

**测试**：`settle.test.ts` 覆盖字段清单与不可变性；`reducer.test.ts` 新增两条
（收口在飞工具/计时/审批、任务与子代理标记失败）；`index.test.ts` 新增一条
（空 partial 快照收回 started 时一并收口）。两条新用例都先确认过：去掉共用清单就会失败。

**未做的相邻项**：时间线对「悬空 toolCall」的判定仍是渲染期启发式
（`timeline.ts` 里按 `lastTurnIndex` + 缺配对结果推算 `running`/`error`），没有回写 store。
它不影响本次定型，但若要「工具卡状态以 store 为准」需要另做。

### P0-3 import 架构守卫

**Kettu 做法**

- 用 `no-restricted-imports` 当架构规则，而不是写文档：业务代码禁止 value-import 有许可风险的 SDK；
  所有 host 除入口文件外禁止 `import electron`（保证 daemon 能在纯 Node 跑）。
- 类型边界拆 5 个 tsconfig，`src/shared` 只允许 `runtime.d.ts` 声明的全局，
  Node-only / page-only 文件在 tsconfig 里 exclude。

**我们的现状**

- Biome 2.5（`@biomejs/biome ^2.5.10`），`style.noRestrictedImports` 可用，但 `biome.json` 里没有配置。
- 根 `tsconfig.json` 只有一个；`packages/phone`、`packages/relay`、`packages/pair` 各自有配置。
  共享组件读了新 settings 键而 PWA 桩没补这类坑，目前靠「测试扫描导入图」兜。

**落地**

在 `biome.json` 用 `overrides` 分目录收紧：

| 作用域 | 禁止 |
|--------|------|
| `src/renderer/**` | `node:*`、`electron`、`src/main/**` |
| `src/main/**` | `src/renderer/**` |
| `src/preload/**` | `node:*`（`electron` 除外）、`src/main/**`、`src/renderer/**` |
| `src/shared/**` | `node:*`、`electron`、`src/main/**`、`src/renderer/**` |

**验收**

- 故意在 renderer 里 `import { app } from 'electron'` → lint 失败。
- 全量 `pnpm lint` 过（存量违规逐条登记为 `// biome-ignore` 并注明原因与清理批次，不静默放宽规则）。

**落地记录（已完成，`biome.json` 的 `overrides`）**

| 作用域 | 禁止 | 说明 |
|--------|------|------|
| `src/renderer/**`（不含 `*.test.ts(x)`） | `node:*`、`electron`、`**/main/**` | 渲染层只走 preload 出口 |
| `src/main/**` | `**/renderer/**`、`@/**`（`@/*` 指向 `src/renderer`） | 主进程不反向依赖界面 |
| `src/shared/**` | `electron`、`**/src/main/**`、`**/src/renderer/**` | 跨端共享层，但**允许** `node:*` |
| `src/preload/**` | `node:*`、`**/src/main/**`、`**/src/renderer/**` | 沙箱 preload 只能 `require('electron')` |

两处偏离原计划，都是实测得出的：

- **`src/shared` 不禁 `node:*`**。这个仓库的共享层并不是纯浏览器安全的：
  `socket-port.ts`、`log/*`、`providers/*`（OAuth 回调服务器、codex 凭据）、`mcpOAuth.ts`、
  `browser/devtools.ts` 都真用 node 模块。原计划的「只允许 runtime 全局」是 Kettu 的口径，
  照搬到我们会一次拦住几十处合法用法。
- **测试文件不受渲染层规则约束**。渲染层的整体违反几乎全在 `*.test.ts(x)`：样式测试用
  postcss 读 CSS、主题测试读 fixture。真正需要守的是产品代码。

唯一一处存量跨层引用是 `src/main/services/design/windowsDesignPath.test.ts` 直接 import
渲染层的 `DesignPaths`——它验证的正是渲染层与主进程的路径口径一致，属于**必须存在的契约用例**，
用带原因的 `biome-ignore` 保留。校验过：往 renderer 塞 `import { app } from 'electron'`、
`node:fs` 或 `../main/index` 都立刻报错。

### P0-4 通知与推送文案统一成纯函数

**Kettu 做法**

- `src/agent-host/attention.ts:requestText(tool, projectPath)`：按 `toolKind` 生成人话
  （想运行 `cmd` / 想改 `a/b.ts` / 想删除 / 想移动 / 想使用某工具），
  项目内路径转相对、外部路径原样；会话标题下一行显示这条。

**我们的现状**

- `src/main/services/notifications.ts` 内联 `TEXTS`，只有「需要审批 / 等你回答 / 回复完成」这类粗粒度文案；
  文件里已注明 **main 不能 import `@shared/i18n`**（会触发 rollup 多入口 chunk 异常，`index.js` 打成 0 字节）。
- `src/main/services/pushNotifier.ts` 另有一套措辞。

**落地**

1. 新增 `src/shared/attention.ts`：纯函数，输入工具摘要（`kind` / `title` / `rawInput` / 第一个 `location`）
   与项目根，输出 `{ key, params }`（**不产出译文**，保持 main 不 import i18n 的约束）。
2. `notifications.ts` 与 `pushNotifier.ts` 共用；翻译表仍留在各自模块内联。

**验收**

- 单测按 `toolKind` × 有无 `location` 的矩阵断言 `{ key, params }`；
- 真机三类通知（执行命令 / 改文件 / 提问）文案正确、项目内路径为相对路径；桌面通知与手机推送一致。

**落地记录（已完成，但口径缩小了一半）**

动手前先核对了两个调用点，发现原计划的前提有一半不成立：

1. **`pushNotifier` 的正文刻意不含内容**——载荷只放通用文案 + sessionId，
   因为推送途经 Apple/Google 服务器（见该文件顶部注释）。所以「桌面通知与手机推送共用同一文案」
   是错的目标，不该统一。
2. `notifications.ts` 里 `TEXTS` 的内联是**必须**的：main 段 import `@shared/i18n`
   会让 rollup 把 `index.js` 打成 0 字节空产物。所以纯函数只能产出 `{ key, params }`。

于是只做真正有收益的一半：`src/shared/approvalNotice.ts`。

- `approvalNotice({ kind, tool, summary })` → `{ key: 'approval-run' | 'approval-edit' |
  'approval-write' | 'approval-mcp', params: { detail } }`，按 `kind` 说「它想做什么」。
- `detail` 只取首行（多行脚本不撑爆通知）、压平空白、80 字截断补省略号、
  空内容退化到工具名——不留空通知。
- 桌面通知文案从 `bash · git push origin main` 变成 `想运行 git push origin main`；
  MCP 审批点名具体工具，否则用户不知道批的是什么。
- **没做**的：项目内路径转相对路径。`ApprovalRequestInfo` 里只有 worker 提取的写目标，
  没有项目根；要做得在 main 侧再查一次会话 cwd，为一个通知文案加一条跨层查询不值。

---

## P1：界面收敛

### P1-5 「待你处理」置顶分组

- **Kettu**：侧栏 `sidebar/session-indicator.tsx` + `row-status.ts` + `host-groups.tsx:NeedsYouGroup`
  把待你处理的会话置顶；`turn-dots.tsx` 表示正在工作的阶段；托盘按 needsYou / running / finished 分组。
- **我们**：`sidebarDirectory.ts` / `sidebarView.ts` 只按 项目 / 临时对话 / 置顶 / 归档 分组，
  待处理只有 `unread.ts` 的红点与 `ConversationStatusIndicator`。
- **落地**：新增分组「待你处理」，成员为「有未答审批或提问」「失败未读」「已完成未读」三类，
  置顶、可折叠、带数量角标；跨项目聚合但保留项目标签。
- **验收**：分组与排序的纯函数单测；点击/处理后实时移出分组；CDP 真机截图两套主题。

### P1-6 审批卡按钮层级

- **Kettu**：`entries/permission-card.tsx` 把 agent 给的 options 归成
  deny / allows(once | always) / others；`risk` 由 `toolKind` 决定语气（execute、delete 默认 risky）；
  `previewOf` 列出将被修改的文件与行数；主按钮只有 Deny 与 Allow once，Always 降为次要。
- **我们**：`components/chat/ApprovalBar.tsx`、`ApprovalReviewBar.tsx`。
- **落地**：答案归一纯函数 + 风险分级 + 变更预览 + 主次按钮收敛（「总是允许」不能与「允许一次」平权）。
- **验收**：归一函数单测；真机看 execute / edit / delete 三种；键盘可达。

### P1-7 队列卡片堆

- **Kettu**：`composer/queue-stack.tsx` 把队列画成叠在输入框上的卡片堆（改 / 立即发 / 撤销）；
  `queue-send.ts` 让空输入框回车＝送首条可送项；被 steer 的条目在时间线打 `s` 标注且不新开 turn。
- **我们**：`components/chat/MessageQueue.tsx`，相邻坑 `big-question/queued-prompt-vs-compaction.md`。
- **落地**：卡片堆形态 + 逐条操作 + 空输入回车送首条 + 被 steer 条目的时间线标注。
- **验收**：单测 + 真机（必须覆盖「压缩进行中」与「turn 运行中」两种场景）。

### P1-8 侧栏 tab 三阶降级

- **Kettu**：`features/shell/surface-tabs.tsx` + `tab-row-fit.ts`（`MIN_TAB_PX 72`、
  未选中收成图标、`--stab-cap` 压长名）→ tight 图标模式 → 末尾 `CountMenu` 全量下拉；
  顺序持久化在 `stores/surface-tabs.ts:sideOrder`。
- **我们**：`src/renderer/components/sidepanel/` + `stores/sidePanel`（拥挤时的现行处理需先核对）。
- **落地**：把「能放几个 tab、怎么降级」抽成纯函数 + 三阶渲染 + 顺序持久化。
- **验收**：纯函数按宽度阈值矩阵单测；1280 / 1920 两档真机截图。

### P1-9 插件主题卡片显示对比度提示

- **背景**：`paletteContrastIssues()` 已经在 `src/shared/contrastPairs.ts` 里实现并有用例，
  但 `usePluginThemesStore.errors`（`src/renderer/stores/pluginThemes.ts`）目前在界面上没人读，
  所以第三方主题即使糊成一片也不会提示。
- **落地**：装载主题时把 `paletteContrastIssues(palette).issues` 并入该主题的 errors；
  设置页主题卡片显示「对比度不足：正文/画布 2.1:1」这类一行提示（附文案 key）。
- **验收**：单测覆盖装载时收集；真机装一个不合格主题看到提示，合格主题无提示。

---

## P2：会话内核与装置

### P2-9 会话索引库（按轮分页 + 正文搜索）

**Kettu 做法**（`src/agent-host/threads/`、`src/agent-host/search/`）

- 单一 `node:sqlite` 文件，`PRAGMA user_version` 迁移；
  `threads` / `entries(pos, turn, kind, json)` / `blobs` / `artifacts` / `routine_runs` / `workflow_tasks`。
  `pos` 单调、`turn` 记录「开启该轮的条目位置」，所以按轮分页是一次主键区间扫描。
- **writer + 只读 reader 两个 worker**：同步 sqlite 不碰事件循环；读页不必排在写后面，
  只等本 session 在飞的写；reader 崩了自动重启；库损坏时整文件（含 content 目录）移到
  `.corrupt-<ts>` 后重建。
- 落盘只写 dirty 条目、5s 节流、失败指数退避，期间有新写就退化成整线程重写。
- FTS5 增量索引，并对**没有 FTS5 的 SQLite 提供降级路径**（有专门的测试替身
  `search/index-without-fts.test.ts`）。

**我们的现状**

- 元数据在 `settings.json`，正文走 JSONL 扫描（`src/main/services/agentSessionIndex.ts`、
  `sessionHistoryTail.ts`）；`better-sqlite3` 已在依赖里（`recentProjects.ts`、`providerScan` 用）。
- **完全没有会话正文搜索**：`WorkspaceSearchDialog` 只搜工作区文件；侧栏只按标题过滤。
- 已记录坑：`big-question/history-paging-stuck-at-top.md`（长会话翻一两页就停 / 跳回底部）。

**落地（分三小步，每步可独立提交）**

1. 在主进程起一个**只读索引库**：`sessions` + `entries(session_id, pos, turn, kind, text)`，
   从既有 JSONL 增量灌入（沿用 `agentSessionIndex` 的定位逻辑），索引可删可重建。
2. 加 FTS5 表 + 无 FTS5 时降级（LIKE 或内存索引），对外一个 `searchSessionText(query, opts)`；
   命中返回会话 id、轮次与上下文片段。
3. 历史读取改按 `pos` 区间分页（替代定长数组切片），翻页锚点在压缩点两侧都成立。

**边界（必须写进实现注释）**

- 索引**不是权威**，权威仍是 worker / JSONL；索引丢失只影响搜索与分页速度，不影响历史正确性。
- 不持久化「正文副本」到 settings.json，不放宽 `message-projection` 的既有约定。
- 新增持久化面就要有：清理路径、损坏重建路径、迁移版本号与对账脚本。

**验收**

- 对账脚本：索引条目数与 JSONL 解析结果一致；删库后重建结果一致。
- 分页单测：跨压缩点、跨 turn、首页/末页/空页。
- 搜索：中文、代码片段、超长行截断、命中高亮片段边界。
- 损坏重建：手工截断索引文件后启动不崩、自动重建。

### P2-10 上下文交接预算

**Kettu 做法**（`src/agent-host/carried-context.ts`）

- 交接给下一段上下文的历史**永不摘要**，按 UTF-8 字节计预算：
  默认 16k；预留 `max(16k, 窗口 25%)`；窗口未知按 128k；单条消息上限 6KB；
  工具结果只留头尾各 300B；超出预算的部分不丢，而是由 `read_session_history` 工具让新上下文**自己回读**；
  同一 agent 回到旧会话用 `fromTurn` 只补没看过的部分。
- 独立函数 `trimTurnAssistant`：把「本轮最终回复」优先保住，长工具日志先被裁。

**我们的现状**：`src/agent/ensoCompact`（自研压缩）+ pi 原生 compaction；coworker/subagent 结果回流；
`sessionImport/` 已能读七家历史。

**落地（只借两件，不引入跨 harness 交接）**

1. **纪律**：交给下一段上下文的记录必须「可回读、不摘要丢信息」——
   用在 subagent/coworker 结果回流、导入会话后的首轮上下文。
2. **参数化预算**：窗口未知按 128k、预留 `max(16k, 25%)`、单条上限、工具结果头尾截断，
   抽成纯函数，超预算项产出「可回读」标记而不是丢弃。

**验收**：预算与裁剪矩阵单测（含 CJK 多字节、超长单条、全为工具结果）；真机长会话交接不超窗口、不报 400。

### P2-11 worktree 保守删除与自愈

**Kettu 做法**（`src/agent-host/worktrees/manager.ts` + `git.ts`）

- `prepare()`：复制项目本地文件 + 跑 setup，**每个 worktree 只跑一次**（10 分钟超时、日志环形保留 256KB），
  失败不抛异常而是返回状态；首条消息是否等 setup 可配置。
- `remove()`：逐仓库检查 `uncommitted > 0`，有改动就进 `kept` 并在 UI 报告，只删干净的。
- `cwdOf()`：目录没了自动 `recreate()`；分支被删打 `removed='branch'` 并拒绝进入。

**我们的现状**：`src/main/services/worktree/{service,registry}.ts`（无 setup/prepare 流程）；
坑：`big-question/worktree-move-races.md`。

**落地**：删除保守化（有未提交改动只标记不删，并在 UI 列出）、目录消失自动重建、
分支被删给出明确状态而不是静默失败。（setup 流程我们暂不需要，不引入。）

**验收**：脏树 / 分支被删 / 目录被删 三个单测场景 + 真机。

### P2-12 假 worker 端到端装置

**Kettu 做法**

- `tools/fake-agent/`：脚本化 ACP agent（`scenarios.ts`），开发与测试共用。
- `src/agent-host/testing/harness.ts`：在临时目录起完整 host（fake agent in-process、renderer port、
  fake SDK、plugin-host、thread/usage worker），`testing/` 目录只放装置不放测试。
- **真协议字节 fixture**：`acp/fixtures/replay-claude.json`、`opencode/fixtures/*.jsonl`、
  `pi/fixtures/*.json`，断言映射结果而不是 mock 内部调用。

**我们的现状**：1227 个测试文件以单元与 DOM 为主；有 `scripts/pair-fake-host.test.mjs` 这种假对端，
但**没有假 worker 端到端装置**。`big-question/tool-prepare-arguments-schema-drift.md`（单测全绿、
真机每次调用被判参数非法）与 `plugin-inject-idle-session-silent-drop.md`（假成功、缺接收回执）
本质都是缺这一层。

**落地**：一个按我们 worker 协议、读脚本化事件序列的 fake worker（`test/fake-worker/`），
至少支撑两条端到端用例：冷会话补水/分页、工具调用参数与回执。

**验收**：挑一个历史上的真机问题（建议 `tool-prepare-arguments-schema-drift`）写成端到端用例，
先红后绿；装置本身在临时目录跑，不依赖本机配置。

---

## 明确不做

| 不做 | 理由 |
|------|------|
| ACP / 多 harness 驱动、48 家 agent 适配器 | 已确定不做多 harness；`AgentConnection` 单接口 + 能力位降级那一层用不上 |
| 跨 agent hand-off（`switchAgent` / `takeover` 条目 / 注入历史） | 同上；`carried-context` 只借预算与「可回读」纪律 |
| relay 多 region 竞速、daemon 的 systemd / LaunchAgent | 与我们 `pair` + PWA 路线重复，投入远超收益 |
| 插件代码签名基建 | Kettu 自己也没做；它靠「权限声明 + QuickJS 限额 + 发布前静态检查」。我们 `pluginHost` 已在做沙箱，需要补的是「权限按已安装版本授权、升级新增权限重新同意」「hook 只能附加 / 只能拒绝」「1 分钟崩 3 次停用」这几条最小语义，另行立项 |
| Noise IK 端到端加密 | 我们 pair 已有自己的方案，不换 |
| 分屏 9 pane（二叉 split 树 + 拖拽切分） | 产品决策级改动，与本次计划无关，需要单独讨论 |
| Kettu 的 affectUI Pro 组件 | 收费代码，不在其项目许可下，不能借鉴实现 |

## 排期与提交纪律

- 批次一（P0-1…4）互相独立，各自一个提交；P0-1 的存量违规修复可以单独成批。
- 批次二（P1-5…8）每项一个提交，UI 改动附两套主题的真机截图证据。
- 批次三（P2-9…12）每项独立排期，P2-9 内部再分三步提交。
- 可单测逻辑一律走 TDD：先写失败测试并确认它因缺功能而失败，再写最小实现（见 `AGENTS.md`「测试先行」）。
- 每项落地后按 `project-knowledge` 口径沉淀：真踩到的坑进 `big-question/`，
  具有长期约束力的边界进 llmdoc 或 `engineering-guidelines.md`。

## 回归与验收

```bash
pnpm typecheck && pnpm lint && pnpm test
```

- 涉及 UI 的项另用 `enso-cdp` 技能在真机渲染进程里验证（浅色/深色、1280/1920）。
- 涉及 `android/` 的项在该目录另跑 `./gradlew check`。
- 每个 P2 项完成时补一次「按真实使用路径走一遍」的验收记录，而不是只看测试绿。

## 许可证与来源标注

两个仓库都是 **AGPL-3.0**（Kettu 额外带 affectUI 例外，其 Pro 组件不适用其项目许可）。
本计划的原则是**借机制与参数、重写实现**：不复制 Kettu 源码；某处实现思路来自其具体文件时，
在文件头留一行来源路径注释。affectUI 相关文件一律不参考。
