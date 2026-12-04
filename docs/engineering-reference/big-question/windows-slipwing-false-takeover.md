# Windows Slipwing 把自己的输入误报成人手接管

核验：2026-12-04，Windows x64。代码/自动回归已修；锁屏期间不能宣称真实前台输入验收通过。

## 症状

真人模式立即返回 `The user took over the desktop (Esc or physical input)`，但用户确认没有动键鼠；稍微移动鼠标会结束整次脚本，而不是暂停。

## 根因

`GetLastInputInfo` 包含 `SendInput` 注入事件，不是仅物理输入。旧 `ComputerOccupancy.tick()` 将空闲值低于阈值直接映射到 Host 的整轮 `AbortController`。合成期/150ms 宽限只能遮蔽一部分时间，不能证明事件来源。把它当作物理接管依据既会误判，也把“让路”和“用户取消”混成一个动作。

另一个关键边界是安全续写：`after === before` 不能证明没有输入——用户可能刚删掉已送达的部分。键盘活动也可能在异步回读期间发生，不能只在回读前检查一次。

## 修法

- Slipwing 后端声明 `handlesPhysicalInput`，Host 对它关闭旧 HID 整轮取消源；macOS/其它旧后端行为不改。
- 加载 hash 固定的官方 `watch-helper.ps1`，使用低级 hooks 排除 `0x41444B54` agent 标记。只消费 `mouse` / `key` 分类，不保存键码、坐标、窗口文字。
- 受信脚本的窄适配补充双 hook 句柄就绪回执、未标记的 Esc 单独取消。锚点或任一 hook 失败则拒绝前台输入，不能静默退回空闲计时。
- 外来鼠标活动只暂停当前键入子命令，不中止脚本；等待 3 秒安静，若用户切换窗口则等原窗重新在前台，不自动抢回。
- 键入被打断后必须独立回读两次且一致。仅当原前缀与已送达前缀均可证明时续写缺失后缀；无变化、用户编辑、目标变化、未知插入位置、读取不到值均不得清空或重发。
- 自动续写的“不得已有键盘活动”约束一直传到原生命令最后等待之后再检查；键盘活动期间拒绝自动补字，避免恢复用户主动删除的文字。
- Esc 明确取消；native 物理 Esc 不受 synthetic Escape 热键临时注销影响，agent 标记的 Escape 仍能送到目标程序。
- 监控在第一次投递前即可创建，guest finally 必须对这类后端无条件调用 `endRun`；取消、超时、首次输入前失败都要释放 hooks。

## 回归防线

`slipwingInput.test.ts` 覆盖鼠标暂停延长、外层不取消、当前键入停止、键盘分类、Esc、关闭、hooks 就绪、删字和最后空闲后的竞争；`slipwingWorkflow.test.ts` 验证只续写缺失后缀、全部送达不再键入、用户编辑不恢复；`occupancy.test.ts` / `computerHost.test.ts` 验证原生检测不受旧注入计时取消；`guest.test.ts` 验证首次投递前失败的收尾。

真实机器至少验证不动键鼠不误退、轻微鼠标活动只暂停、键盘编辑不覆盖、Esc 立即停；锁屏不是可绕过的测试条件。原生 `focus-window` 报 `not_delivered/safe` 或字段回读为空都不能记为通过，也不能借机无条件重试。

本轮证据：相关 computer/browser 回归 653 通过、1 跳过；资源测试 5 通过；类型检查、修改文件 Biome、diff whitespace 检查通过；双 hook 原生启动/关闭验证通过。全量 Vitest 28 项失败均落在此前验证的 HEAD 失败集合内。真实 watch 首次仍出现字段回读为空，未重复发送；之后桌面进入 `LockApp` 锁屏，原生前台获取明确拒绝。用户选择先完成修复、稍后真机验收，因此本轮不将 watch/record/direct 或鼠标暂停/Esc 端到端测试记为通过。隔离应用、一次性测试窗及含复制凭据的 userData 已关闭清理。

## 相关代码

- `src/main/services/computer/slipwingInput.ts`
- `src/main/services/computer/slipwingDesktop.ts`
- `src/main/services/computer/slipwingWorkflow.ts`
- `src/main/services/computer/occupancy.ts`
- `src/main/services/computerHost.ts`
- `src/main/services/computer/guest.ts`
- `scripts/prepare-slipwing.mjs`
