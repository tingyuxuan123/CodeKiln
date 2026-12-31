# 换模型后 autonomous-range 从正常占用跳到 100% 并在本地 BudgetBlocked

## 症状

长工具会话换模型后，原本有余量的上下文突然显示超窗。普通请求降级到只带压缩工具的请求后仍被拦截；新模型没有返回有效 usage，重试也无法校准。

同样的本地拦截也可能发生在**不换模型、读回刚生成的图片**之后。一次会话中，`generate_image` 只返回 155 字符的文件引用；随后的 `read` 才返回 PNG。2,800,856 个 base64 字符让单条工具结果被估成 933,730 个本地 token。上一次实发输入为 198,167 token（含缓存），下一次预览的 539,954 是估算值，失败回复的 usage 为零。

## 根因

把完整 `AgentMessage` 序列化当作模型输入，会计入工具 `details`、诊断、嵌套调用等本地记录。Pi 还会在 `provider / api / model` 任一不同时丢弃历史推理和签名。同模型回放的加密推理也不能把密文字节当作等长正文。

旧模型的 `actual / local` 可能暂时掩盖偏差。切模型后按配置隔离样本是正确行为，但此时直接使用未经校准的本地估算，偏差会影响发送门禁。**上个模型的实测值不是新模型的实测值。**

## 修法

- 仅对估算使用 Pi 消息转换后的可回放内容；预览、分区、最大块和受限请求发出前的复查共用同一套计量。不要修改原始历史或移除发包所需签名。
- Responses / Gemini 的同模型签名按单条消息补计推理用量；明细缺失或为零时，用总输出作为下限而非重复累加。请求体的字节上限仍是独立约束。
- 改变 `local` 的口径必须隔离旧校准样本。本次升级配置身份到 v3，保留历史请求记录，不跨模型套用旧比例，不豁免首次请求的门禁。
- v4 将用户或工具结果中 `type: image` 的块按视觉输入估算（每张暂估 1,500 token），不序列化其 `data` 做文本计量。文本中的 data URL 仍是文本，HTTP 整包仍按实际字节检查。不要删图或降低传给模型的画质来修估算。
- v3 的校准分母包含图片编码，不能直接复用。很长的旧会话在新样本建立前仍可能因**其余正文**的保守估算被拦；已落盘的成图可直接沿用，无须重新生成。
- 新会话的首条截图也会触发旧算法的误判：一张 JPEG 所在的用户消息被估为 82,170 token，将首轮降级为仅可压缩；实际受限请求输入只有 10,652 token。由于最新用户消息不能压，后续 11 次目录/压缩调用只在整理自身回执。正常请求本就放得下时使用完整工具；若首条输入和工具确实放不下，且除不计费的失败尝试外没有历史，则本地直接说明原因，不发维护请求。重试不把日志中被保留的失败回复算作可节省空间的历史。
- 模型目录的 `maxTokens`（如 384K）表示单次输出天花板，底层 `pi-ai` 发包时会按 `clampMaxTokensToContext` 动态收缩 `max_tokens`。预算门禁通过 `effectiveOutputReserve` 将输出预留封顶为 `min(maxTokens, 32K, contextWindow * 25%)`（受限压缩轮 `recovery = true` 封顶 8K），防止高输出上限或倒挂配置把输入容量挤空或卡死压缩请求；`BudgetBlocked` 报错直接输出估算值、有效容量、窗口与输出预留并提示 `/compact`。
- 自主引擎下，底栏圆环、`ContextInspector`、`ContextProjectionModal`、侧边栏与配对目录统一以 `autonomous.capacity` 为有效分母并沿用预算引擎百分比/警戒态；切模型后 `setModel` 立即刷新 `session-meta`，`contextEngine.occupancy()` 在模型配置变化时按当前配置重算预览，不复用旧模型缓存。

### 手动压缩完成，底栏却要再问一次才刷新

`compaction_end` 原本就会推送 `session-meta`；问题不是漏通知。压缩条目使上次请求的 `nextPreview` 失效，自主引擎却回退到压缩前的 `measured`。应在 Pi 的 `session_compact` 成功钩子里按摘要、保留尾段和已提交的记忆重建预览，供随后的 `compaction_end` 直接读取。不要伪造 `lastSent`、改累计用量或在每个工具结果结束时重算整个历史。

验收时只点按钮，不再发消息：依次观察 `compaction:start → session-meta（新占用）→ compaction:end`、底栏和时间线摘要。`session.sdk.test.ts` 还覆盖回退到压缩前分支；`memoryPrefix.sdk.test.ts` 验证冻结前缀仍计入、已摘要掉的通知不再占用。若没有开始事件，先查手动压缩的 IPC 拒绝回执，不要仅凭 Windows/macOS 平台差异判断根因。

## 回归防线

- 只读复算用 `buildSessionProjection` 的有效分支，不累加整个 JSONL。对比最近的 `enso.budget-calibration`、`enso.context-request` 和切换后第一轮的发送证据。
- `projector.test.ts` 对照带噪声与无噪声历史，覆盖同代理切模型、签名、分区、最大块与真实超限；`session.sdk.test.ts` 同时验证正常、受限发送、高 `maxTokens` 不误拦、切模型刷新 `occupancy` 与 `BudgetBlocked` 诊断文案；`budgetCalibration.test.ts` 防止旧分母复用并覆盖输出预留封顶与倒挂配置；`usageSegments.test.ts` / `StatsLine.test.tsx` / `ContextInspector.test.tsx` / `supervisor.compact.test.ts` 锁定 UI 与切模同口径。
- 升级 Pi 时复核 `convertToLlm`、`transformMessages`、Responses 和 Gemini 的签名回放与 usage 字段。

## 相关代码

`src/agent/contextEngine/{messageBudget,projector,extension,maintenanceStream}.ts`、`src/shared/contextEngine/budgetCalibration.ts`、`src/agent/supervisor.ts`、`src/renderer/components/chat/{usageSegments,StatsLine,ContextInspector,ContextProjectionModal}.tsx`。
