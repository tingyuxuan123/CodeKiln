# 测试规范

桌面端用 Vitest（`vitest.config.ts`，通常与被测模块**同目录同名**加 `.test.ts` / `.test.tsx`）和 Node 测试（构建脚本、插件的 `.test.mjs`）。

## 选哪条命令

```bash
pnpm test:affected                    # 开发：默认所有尚未提交的改动
pnpm test:affected src/main/services/design/engine.ts src/main/services/design/engine.test.ts
pnpm check:affected --list            # 只预览，不算验收；related 的最终依赖由 Vitest 运行时展开
pnpm check:affected --staged          # 提交：只验暂存内容，即使同一个文件又有未暂存修改
pnpm check:affected                   # 提交：验全部工作树改动，含 Git 未忽略的新增文件
pnpm test                             # 手动完整回归；不是每个 Agent 的日常命令
pnpm test:watch                       # 人工交互监听，不参与任务调度
```

| 场景 | 验收范围 |
| --- | --- |
| L0 仅普通文档 | 提交前检查知识库链接，不启动桌面测试或类型检查。运行时技能和资源不一概当成文档。 |
| L1 开发 | 先跑改到的测试、同名用例和场景变体；找不到同名用例才查反向依赖。脚本、打包、IPC 和插件另有显式映射。 |
| L2 提交 | 提交者跑一次完整 `pnpm typecheck`、改动文件 Biome、必要的颜色扫描，以及 Node 专项 / Vitest 反向依赖和显式用例。 |
| L3 全量 | 依赖、全局配置、关键共享协议、删除和未知范围自动升级。代码推送和 PR 运行 `Desktop full checks`（类型、全仓 lint、Node 和 Vitest）；发布仍走 `pnpm release:check`。 |

- **范围**：并行开发时，各子任务只做 L1。提交者在 `check:affected` 后传本次的全部仓库相对文件名（源码、测试、新文件、改名两端等），或确认暂存区只含本次改动后用 `--staged`。不要替其他会话暂存或撤销。默认验工作树最终内容，不等于部分暂存的提交；没有改动、只预览、或只提示其他平台命令都不是测试通过的证据。
- **隔离**：增量命令和本地 `pnpm test`（含 `--fresh`）从 HEAD 加所选文件或 Git 索引生成临时源码副本，复用当前已安装依赖，不改真实索引；不复制被忽略的本地配置。需要新的依赖先 `pnpm install --frozen-lockfile`。验证期间输入变化会报错，请以新版本重验。CI 全量、转发 Vitest 参数的全量（如 `pnpm test --coverage`）和无 `.git` 的全量在原目录运行。
- **资源**：同一用户最多两个增量任务，每个最多两个并行测试 worker；全量独占，默认三个 worker。相同输入、命令和环境的增量任务共用成功结果，最多 60 秒；全量仅合并重叠请求。`--fresh`、CI 和发版不复用，失败不缓存。临时锁在 `~/.cache/codekiln/tests-v1/`，异常退出后过期自动回收。直接调用 `vitest`、`node --test` 或监听命令不经过调度。
- **边界**：`related` 不识别所有动态读文件、跨进程和运行时调用。零匹配会失败，补测试或显式跑全量，不用 `--passWithNoTests` 放行。新增非静态边界时同步维护 `scripts/test-plan.mjs` 和对应测试。Android、Go、真机与模型验收仍按各自要求执行。
- **CI**：分支推送、PR 和手动运行由 `.github/workflows/desktop-checks.yml` 负责，同一 ref 取消过时检查，不处理发布 tag。要强制阻止未通过的 PR 合并，仓库管理员需在分支保护或 ruleset 中将 `Desktop full checks` 设为必需状态检查。

## 流程：测试先行（TDD）

在下方「测什么」覆盖的范围内改逻辑时，**先写失败测试再写实现**：

1. RED：写一个最小失败测试，运行确认它**因功能缺失而失败**——直接通过说明
   测的是既有行为，报错（而非断言失败）说明测试本身有问题，都要先修正；
2. GREEN：写最小实现让它通过，不顺手加功能、不夹带重构；
3. `pnpm check:affected` 验收本次提交范围；重构在绿色基础上单独进行、单独提交。

修 bug 同理：先写复现失败的测试，修好后它就是回归防线。没有失败过的
测试不能证明任何东西。

逻辑面大的改动（跨模块、协议 / 解析器类）**强烈推荐** coworker 角色分离：
测试先行者用 `agent_type: tester`（只能写测试文件），实现者在红灯到手前不动手、
不许改测试文件。`spawn` 只派一刀切片，后续用 `send`；`wait` 带本刀测试的 `gate`，
以退出码验收（红=非 0，绿=另跑同一命令为 0）。
小纯函数（测试 < 50 行或用例 < 10）inline 即可。详见
[动手前检查清单 §1.5](guides/pre-implementation-checklist.md) 与 `AGENTS.md`。

## 测什么

当前覆盖的是**主进程的纯逻辑与解析器** —— 这些地方逻辑稳定、真出过 bug、
且不依赖 Electron 运行时：

| 测试文件 | 覆盖 |
|----------|------|
| `src/main/services/assetScan/dedupe.test.ts` | 技能与 MCP 的去重指纹 |
| `src/main/services/assetScan/mcp.test.ts` | 三家 MCP 配置格式的解析 |
| `src/main/services/assetScan/skills.test.ts` | SKILL.md frontmatter、插件包技能 |
| `src/main/services/assetScan/instructions.test.ts` | 指令文件的内容哈希去重 |
| `src/main/services/providerApi.test.ts` | URL 拼接、模型列表解析、错误文案 |
| `src/main/services/instructionStore.test.ts` | 路径穿越防护 |
| `src/shared/i18n.test.ts` | locale 归一化、插值 |
| `src/shared/types/agent.test.ts` | agent 命令/事件的收窄（脏输入不崩） |
| `src/agent/projection.test.ts` | 消息投影白名单（脱敏即白名单克隆） |
| `src/agent/gate.test.ts` | 操作门：同 key 串行、异 key 并行、抛错不断链 |
| `src/agent/sessionShell.test.ts` | 本地 win32 用官方 `powershell`，SSH/非 Windows 用 `bash` |
| `src/renderer/stores/sessions/reducer.test.ts` | 事件归并：seq 守卫、index upsert、截断 |

**暂未覆盖**（有意为之）：React 组件、zustand store、真实网络请求、Electron 窗口行为。
这些需要 jsdom 或真机环境，成本高且 UI 仍在快速迭代。
界面行为目前靠 CDP 真机验证，见 [shared/conventions.md](shared/conventions.md)。

## 优先测这几类

1. **身份判定**（什么算同一个）—— 去重指纹错了会静默地放过重复项
2. **字符串拼接与解析** —— URL 版本段、frontmatter、TOML/JSON 结构
3. **安全边界** —— 路径校验、输入收窄
4. **脏输入不崩** —— 外部应用的配置文件随时可能是缺字段、错类型、坏格式的

第 4 类尤其重要：本项目大量读取**别人写的**配置文件，容错是功能而不是防御性编程。
写用例时刻意传 `null`、非对象、类型不符的值。

## 私有函数怎么测

关键纯函数**加 `export`** 直接测，不要用 `// @ts-expect-error` 或访问内部字段绕。
已这样导出的：`resolveBase`、`withVersionSegment`、`extractModelIds`、`toMessage`、
`skillNameKey`、`mcpKey`、`parseServerMap`、`isValidId`。

判断标准：这个函数有独立的、值得写下来的契约吗？有就导出；
只是为了拆行的局部辅助函数不必。

## electron 依赖

主进程模块顶层会 `import { app } from 'electron'`，node 环境下无法解析。
`vitest.config.ts` 把 `electron` 别名到 `test/stubs/electron.ts` 的最小桩。
被测模块用到桩里没有的 API 时，往桩里补，不要改源码。

## 文件读取类怎么测

用临时目录做 fixture，**不要依赖本机实际配置**（`~/.claude/skills` 等）——
那样的测试在别人机器上会挂：

```ts
let tmp: string;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'enso-xxx-')); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });
```

## 跨平台夹具与完整门禁

- 仓库文本由 `.gitattributes` 固定为 LF。源码副本或文档字节预算比较先规范化 CRLF，
  不因 Windows checkout 调高预算；不要关闭 formatter 来获得绿色门禁。
- 本机路径用 `node:path` 构造；Git/协议里约定的 `/` 与远端 POSIX 路径不能套用本机盘符。
  隔离 Git 仓库显式设置 `core.autocrlf=false`，不读取用户级换行偏好。
- Windows 真实目录链接使用 junction，无须管理员权限。文件链接专属的拒绝行为可在
  没有创建权限的宿主上精确模拟该叶的元数据，其余文件读写、目标不被修改和边界断言保持真实。
  不全局跳过符号链接测试，也不把文件链接换成目录就声称覆盖了同一场景。
- POSIX shell 集成测试在 Windows 使用 Git for Windows，按 `git --exec-path` 推导
  自带 shell；Vitest 共用 `test/helpers/shell.ts`。不依赖 Bash 在用户 PATH 上，也不误用 WSL launcher。
- 模拟 macOS/Linux 后端时只替换对应 OS 探测/路径语义，本机临时文件仍走真实文件系统。
  Windows 的 `mode` 不等价于 POSIX 权限或 ACL；不要断言 Windows chmod 能设置 `0600`。
- 定时器语义用 fake timers；真实子进程集成只按实际负载设局部预算，不修改产品 deadline。
  清理前等待子进程完成并关闭 SQLite/fd，Windows 文件占用不能靠 `force` 掩盖。

`O_NOFOLLOW` 在 Windows Node 上可能不存在，相关文件读取必须同时验证链接元数据和
打开前后文件身份，见 [Windows 测试夹具与文件身份](big-question/windows-test-fixtures.md)。

## 用例风格

- 用中文描述行为，说清**场景**而不是复述实现：
  `it('同一技能被多个工具各装一份时视为同一个')` 而不是 `it('returns lowercase')`。
- 来自真实排查的用例，用注释写明背景：
  `// 真实场景：同一个服务器在 Claude 里叫 cunzhi，在 Cursor 里叫寸止`
- 一个 `it` 验一件事，避免一个用例里堆十个断言。

## 参与模型的功能，真机验证至少跨两个厂商

凡是靠 LLM 调工具的链路（Enso 能力、subagent 派发等），**只用一个模型验证会漏掉整类 bug**。

实例：`enso_app` 的 `params` 没声明 `type`，Grok 传对象（恰好能用）、Claude 传
字符串化 JSON（被 inputSchema 判 `$ must be an object`，建类型三次全败）。
只测 Grok 时这个 bug 完全隐形。同一轮还暴露了第二个：`agent-types.list` 只给
`typeKey`、`delete` 只认裸 id，模型根本拿不到合法参数。

因此：

- 真机验收这类功能时，至少跑两个不同厂商的模型（如 xAI + Anthropic）
- 工具参数 schema **必须写 `type`**，不能只给 description 让模型自己猜
- 形态归一放 `prepareArguments`（schema 校验**之前**），放 `execute` 里就晚了
- 归一产物必须能通过工具自己的 schema：不得追加未声明的键（见 [big-question/tool-prepare-arguments-schema-drift.md](big-question/tool-prepare-arguments-schema-drift.md)）
- 有的模型会把每个可选字段都填上零值（`""`、`0`、`[]`）。第三方 MCP 把这些值当真实参数时，schema 能过，服务端却报错。归一只删可选占位键、不改值（见 [big-question/kimi-cu-mcp-placeholder-args.md](big-question/kimi-cu-mcp-placeholder-args.md)）
- 面向模型的 list 类能力开出什么标识，写入类能力就要能收什么标识

## 修 bug 时

先写一个能复现的失败用例，再改代码。
`extractModelIds` 在响应含 `null` 条目时抛异常就是这么发现的 ——
写"脏输入不崩"用例时暴露的。

来不及先写用例时（比如真机排查完才定位），**补完测试必须反向验一次**：
临时把修复改回去，确认新用例真的 fail，再恢复。
否则很容易写出“怎么改都绿”的假用例 —— 这类用例在真出问题时恰恰不报。

同样的道理：**断言可观测行为，不断言实现细节**。
验“文件落盘了”而不是“调用了 `_rewriteFile`”；
验“同一投影重复到达不再落盘”而不是“值是对的”（死循环里值一直是对的）。
