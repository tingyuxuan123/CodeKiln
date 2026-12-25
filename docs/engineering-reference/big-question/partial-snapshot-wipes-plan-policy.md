# 局部快照清空 Plan 状态导致生图落盘后仍超时

## 症状

聊天调用 `generate_image` 时，上游接口几十秒就返回成功，工作区 `.codekiln/images/<uuid>.png` 也已按时落盘，但聊天工具卡一直卡到 5 分 05 秒（`IMAGE_REQUEST_TIMEOUT_MS + 5000`）后才失败并报错 `Image generation timed out`。期间若切换过其他会话，该现象可稳定复现；同时原会话的插件写/MCP 策略也会莫名失效。

## 根因

两个缺陷叠加导致：

1. **主进程 `PluginPlanStates` 未区分全量与局部快照**：切到其他会话或会话恢复时，worker 会发送 `{ type: 'snapshot', partial: true, sessions: [...] }`（只包含目标会话，甚至为空数组）。[planPolicy.ts](../../../src/main/services/extensionPlugins/planPolicy.ts) 的 `observePluginPlanEvent` 未检查 `event.partial`，直接执行 `states.clear()`，把正在生图的会话从 `pluginPlanStates` 中清空；且 `supervisor.ts` 的 `emitResumeSnapshot` 未携带 `planState`，局部快照缺少 `planState` 时还会覆盖同代已有状态。
2. **`ImageGenerationBridge` 在权限失效时静默不回包**：`generateImage()` 写盘返回后，[imageGenerationBridge.ts](../../../src/main/services/imageGenerationBridge.ts) 复核 `allowed(identity)`；因 `pluginPlanStates.allows(identity)` 返回 `false`，分支既不 `reply` 也不 `fail`，直接结束并清掉主进程 300 秒定时器，worker 侧 `ImageGenerationInvoker` 只能干等满 305 秒兜底超时。

## 修法

- `observePluginPlanEvent` 仅在 `!event.partial`（全量快照）时 `states.clear()`；局部快照只增量更新其携带的会话，且条目缺少 `planState` 时走 `ready()` 语义，不降级同代已有的 `planning` / `awaiting_review` 限制；`emitResumeSnapshot` 同步携带 `planState`。
- `ImageGenerationBridge.invoke` 只要该 `requestId` 仍挂在 `pending`（未被外部 `cancel()` 撤销），无论是权限失效、主进程内部超时还是异常，都立即向 worker 回包 `ok: false` 失败结果，避免静默挂死。
- `supervisor.ts` 将 `image-generation-result` 纳入按代次直达结算的旁路（与 `plugin-tool-result` 一致），不再排队等待会话串行门 `this.gate`。

## 回归防线

- `src/main/services/extensionPlugins/planPolicy.test.ts`：覆盖 `partial: true`（含空数组）不清空其他活跃会话、缺省 `planState` 不降级同代 `planning` 限制、显式 `planState` 正常更新。
- `src/main/services/imageGenerationBridge.test.ts`：覆盖生图期间权限失效与主进程内部超时均立即回包失败，同时保留外部 `cancel()` 后迟到结果不回流。
- `src/agent/supervisor.agentDispatch.test.ts`：覆盖会话串行门被占用时 `image-generation-result` 仍立即结算。
- `src/main/ipc/agent.test.ts`：覆盖真实接线中其他会话局部快照不破坏原会话策略。

## 相关代码

- [src/main/services/extensionPlugins/planPolicy.ts](../../../src/main/services/extensionPlugins/planPolicy.ts)
- [src/main/services/imageGenerationBridge.ts](../../../src/main/services/imageGenerationBridge.ts)
- [src/main/ipc/agent.ts](../../../src/main/ipc/agent.ts)
- [src/agent/supervisor.ts](../../../src/agent/supervisor.ts)
