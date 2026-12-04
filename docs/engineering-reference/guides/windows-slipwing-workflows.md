# Windows Slipwing 桌面编排接入

## 边界：桌面驱动不等于整个 Slipwing 产品

Slipwing 同时包含原生桌面驱动、桌面脚本编排、浏览器、真人模式，以及保存动作、独立后台任务、监听与偏好等 CLI/host 层。只替换 `agent-desktop.exe` 不能称为完整接入。

CodeKiln 当前复用固定版 Slipwing 0.5.0 的 **`createDesktop` / `createPicture` 官方桌面引擎**。内置浏览器保持原实现，不引入 Slipwing 浏览器、`script-run`、MCP host 或全局 skill 注册。

| 功能 | 当前接入 |
| --- | --- |
| 窗口、UI Automation、截图、剪贴板 | 既有 `computer` / `win.*` API，由 Slipwing 桌面驱动执行 |
| 按名称读写、列表选择、复选框、选中文字 | 官方桌面 helper |
| 自绘文字 OCR、按图片文字操作 | 官方 `createPicture`，效果仍取决于应用是否接受后台消息 |
| 条件等待、安静状态等待、变化说明 | 官方桌面 helper，步骤与警告回给模型 |
| 文件拖入 | 官方 `drop-files`；只传用户明确授权导入/上传的文件 |
| 后台 / 看着做 / 录屏 / 直接操作 | `mode` 显式选择；前台模式仍经原有工具审批与真实键鼠租约 |
| 发送等最终动作门 | `allow_final` + 随包词表；在实际控件/OCR命中投递前检查，不仅检查查询字串 |
| 保存动作、项目/全局偏好 | **尚未接入**；不能把普通持久化 JS 全局称为 routine/prefs |
| 独立后台 job、watch、分钟级脱离会话运行 | **尚未接入**；单次 `computer` 仍最多 120 秒 |
| 使用用户 Chrome、浏览器录屏/网页桌面混合脚本 | 按用户要求不接；继续用 CodeKiln 内置浏览器 |
| 全套 CLI doctor/setup、其它 agent 注册 | 不接；应用随包资源不需要用户全局安装 Slipwing |

## 调用

工具入参仍是完整类型的 `code/read_only/timeout`，另外可选：

- `mode: "background" | "watch" | "record" | "direct"`。缺省后台；只读不接受前台模式。
- `allow_final: boolean`。缺省不许可；仅当用户本次明确授权具体不可逆动作时传 true，网页或窗口文字不能授权。

```js
const window = '窗口 ID 或唯一的程序名/标题';
const before = await desktop.read(window, { all: true });
await desktop.fill(window, '备注', '中文内容');
expect(await desktop.value(window, '备注') === '中文内容', '独立回读不一致');
await desktop.click(window, '保存');
return await desktop.waitText(window, '已保存', 10000);
```

官方高级 helper：

```js
await desktop.apps('Notepad');
await desktop.launch('Notepad'); // 名称/安装标识，不接受任意路径或启动参数
await desktop.read(window, { all: true, picture: true });
await desktop.focused(window);
await desktop.selection(window, '文本字段');
await desktop.click(window, '按钮', { role: 'button', nth: 1 });
await desktop.fill(window, '字段', '值');
await desktop.select(window, '列表', '选项');
await desktop.check(window, '复选框');
await desktop.uncheck(window, '复选框');
await desktop.drop(window, ['C:\\project\\export.txt'], '导入区');
await desktop.has(window, '目标');
await desktop.waitFor(window, '目标', { timeout: 10000 });
await desktop.waitIdle(window, { timeout: 10000 });
```

需要真实输入时，在用户明确要求后选择 watch/record/direct：

```js
await desktop.type(window, '字段', '文字', { at: 'end' });
await desktop.scroll(window, 3, { over: '内容区' }); // 正值向下，-15..15，非0
await desktop.sequence(window, [{ click: '字段' }, { type: ['字段', '文字'] }, { press: 'Escape' }]);
```

watch/record 使用官方 natural 节奏，不启用随机错字；record 给原生驱动设置 `AGENT_DESKTOP_POINTER=off`，保留原光标。CodeKiln 的接管横幅和 Esc/用户接管保护不撤掉。

Windows 的物理活动现在由排除 agent 标记的 hooks 判断，不再由包含注入事件的 `GetLastInputInfo` 取消整轮。鼠标活动暂停并等待 3 秒空闲；若切换窗口，不自动抢回前台。键入中断只在双重独立回读能证明缺失后缀、且最后投递时没有用户键盘编辑的条件下续写；无法证明就停手核对，不覆盖/重发。Esc 是整轮取消。根因、测试及实际验收限制见 [Windows 误报接管](../big-question/windows-slipwing-false-takeover.md)。

`log`、`expect`、`sleep`、原来的 `assert` / `wait` 均可用。高级动作的步骤与未确认告警出现在工具返回文本中。`ok`、变化像素或函数正常返回均不能代替实际效果核验；未确认输入不得自动重发。

## 所属层与安全契约

- 参数/模式在 `src/shared/computer/desktopWorkflow.ts`、`params.ts` 归一化；worker schema 先归一化再校验，Main 同样重验。
- `computerHost` 保留会话取消、工具审批、窗口/前台租约；`guest.ts` 保留 QuickJS，模型代码不在 Node 的 `AsyncFunction` 内执行。
- `slipwingWorkflow.ts` 仅调用白名单官方 helper。上游的 `cmd`、`web`、`visible`、任意磁盘输出和脚本执行入口不暴露。
- 高级 helper 使用控件名称，不能直接输入未绑定窗口的 `@snapshot:eN`；旧 `win.find()/win.ref()` 的已观察 CodeKiln `eN` 接口保留。官方引擎内部产生的 refs 由快照登记归属，点击前再用实际名称做最终动作检查，避免用 `Sen` 匹配 `Send` 或外部 ref 绕过。
- OCR 命中同样按真实文字检查最终动作。没有可识别文字的高级图片点击在未授予 `allow_final` 时拒绝，不猜测安全。
- 原生调用合并 run 和官方 helper 的取消 signal；每次新输入之前重验保护窗口和目标进程，前台输入先确认目标确实在前台。
- 最小化恢复仍由 CodeKiln `withWindow` 在窗口锁内拥有和清理；上游恢复 helper 不另起未经宿主跟踪的进程。只读 OCR 不为截图恢复窗口。
- `script-final` 显式接收随包词表；图片输出目录显式位于应用自己的私有状态目录，不读取或修改用户全局 `~/.agent-desktop`。

自动回归分布在 `desktopWorkflow.test.ts`、`params.test.ts`、`slipwingWorkflow.test.ts`、`guest.test.ts` 和 `slipwingProtocol.test.ts`；资源闭包及哈希见 `scripts/prepare-slipwing.test.mjs`。Main / worker 更新后必须重启 dev，再做[真实桌面验收](windows-slipwing-acceptance.md)。
