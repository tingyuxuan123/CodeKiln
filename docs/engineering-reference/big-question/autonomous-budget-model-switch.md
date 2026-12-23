# 换模型后 autonomous-range 从正常占用跳到 100% 并在本地 BudgetBlocked

## 症状

长工具会话换模型后，原本有余量的上下文突然显示超窗。普通请求降级到只带压缩工具的请求后仍被拦截；新模型没有返回有效 usage，重试也无法校准。

## 根因

把完整 `AgentMessage` 序列化当作模型输入，会计入工具 `details`、诊断、嵌套调用等本地记录。Pi 还会在 `provider / api / model` 任一不同时丢弃历史推理和签名。同模型回放的加密推理也不能把密文字节当作等长正文。

旧模型的 `actual / local` 可能暂时掩盖偏差。切模型后按配置隔离样本是正确行为，但此时直接使用未经校准的本地估算，偏差会影响发送门禁。**上个模型的实测值不是新模型的实测值。**

## 修法

- 仅对估算使用 Pi 消息转换后的可回放内容；预览、分区、最大块和受限请求发出前的复查共用同一套计量。不要修改原始历史或移除发包所需签名。
- Responses / Gemini 的同模型签名按单条消息补计推理用量；明细缺失或为零时，用总输出作为下限而非重复累加。请求体的字节上限仍是独立约束。
- 改变 `local` 的口径必须隔离旧校准样本。本次升级配置身份到 v3，保留历史请求记录，不跨模型套用旧比例，不豁免首次请求的门禁。

## 回归防线

- 只读复算用 `buildSessionProjection` 的有效分支，不累加整个 JSONL。对比最近的 `enso.budget-calibration`、`enso.context-request` 和切换后第一轮的发送证据。
- `projector.test.ts` 对照带噪声与无噪声历史，覆盖同代理切模型、签名、分区、最大块与真实超限；`session.sdk.test.ts` 同时验证正常和受限发送；`budgetCalibration.test.ts` 防止旧分母复用。
- 升级 Pi 时复核 `convertToLlm`、`transformMessages`、Responses 和 Gemini 的签名回放与 usage 字段。

## 相关代码

`src/agent/contextEngine/{messageBudget,projector,extension}.ts`、`src/shared/contextEngine/budgetCalibration.ts`。
