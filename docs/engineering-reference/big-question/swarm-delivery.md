# 看板里的 working 不等于工蜂已收到用户指令

## 症状

重启恢复或异常退出退避期间，用户直发返回成功，但工蜂历史没有该消息，原任务的答案却作为用户回复展示。结束后立刻开启同名工蜂，旧回合完成副本测量后可能把新任务结算掉。

## 根因

看板保存任务意图；活绑定由 Main 按子会话代次维护。两者不同时建立和释放。发往 Worker 的命令被接纳，也不代表模型输入已经产生：插话可能只排队，输入钩子也可能直接消费请求。

## 修法

- 按父代幂等恢复，等待握手和副本测量后再核对活绑定及当前活动。工蜂名只在一轮蜂群内有效；`turnId` 用于关联终态，不能替代 child generation 授权。
- 停止请求在第一次磁盘等待前冻结派工。只有恢复成功才发布新会话 ID；旧握手迟到要释放。重试走同一恢复路径。
- 直发关联 `deliveryId`，只在匹配的工蜂 `message-upsert` 出现 user 消息后建立工作项。拒收或超时释放占位，重新检查期间到达的看板问题，不用旧回合答案抵账。

## 回归防线

用 `Promise.withResolvers()` 卡住握手或测量，用虚拟时钟推进退避；在直发确认前插入看板问题，分别模拟确认、拒收、超时，检查该问题只派发一次。桌面验收用隔离会话对比重启前后 `swarmId`、`childConversationId`，用 `session-read` 查新工蜂历史中是否包含两侧消息，不能只看 IPC 成功或看板状态。

## 相关代码

`src/main/services/swarmService.ts`、`src/agent/supervisor.ts`、`src/shared/swarm/board.ts`；对应回归在 `swarmService.test.ts`、`supervisor.agentDispatch.test.ts` 和 `kernel.test.ts`。
