# `computer` 桌面工具真机验收

**先完成 Windows，再用同一矩阵验证 macOS。** Windows x64 的 `computer` 使用 CodeKiln 随包分发的 Slipwing 0.5.0 桌面驱动和窗口恢复辅助程序。内置浏览器、工具审批和会话生命周期仍由 CodeKiln 管理。CI 的 PE 启动冒烟与本地 mock 测试不算真机结果。

## 准备

1. 在有交互桌面的 Windows 10/11 x64 上，用普通用户运行待验收的 CodeKiln 安装版，或在 Windows 工作区启动 `pnpm dev`。开发模式会执行 `pnpm slipwing:prepare`；安装版无需全局 Node 或 Slipwing。
2. 运行仓库的 `scripts/computer-acceptance-windows.ps1`，得到 **CodeKiln Computer Acceptance** 窗口，含 `Acceptance draft` 输入框和一个计数按钮。另开一个空白 Notepad 作为前台观测窗口。不要使用正在编辑的真实文件。
3. 开启 CodeKiln 的 `computer` 工具。针对模型调用流程，用来自两个厂商的模型各走一次，并记录是否出现意外审批、焦点跳转或重试。运行需要用户审批时由用户处理，不让测试代批。

## 共用矩阵

| 用例 | 操作 | 通过条件 |
| --- | --- | --- |
| 只读观察 | `read_only: true` 列出窗口并读取目标 `win.ax()` | 找得到实验窗口；没有输入、窗口移动或鼠标接管。在 Windows 上，对最小化的目标请求只读截图应明确拒绝，不为截屏改变窗口状态。 |
| 后台写入 | 在前台 Notepad 持续输入时，令 `computer` 查找后台目标上的 `Acceptance draft` 并 `el.setValue("后台-A你B")`，再重新 `find()` 读取新元素的 `.value` 属性（不是 `value()`）。另一次在目标输入框已持有其内部焦点时测试 `win.type("你好ABC")`，不要使用换行。 | 前台 Notepad 没少字或混入测试文字，真实鼠标没移动。目标栏显示预期文字；`win.type` 的未确认收据不能当做成功，需实际观察。 |
| 最小化写入 | 手动最小化目标窗口，保持另一应用在前台。在可写 `computer` 轮次中读取该目标的 AX 树，向输入框写入 `minimized-B`。另一次测试可写轮次的窗口截图。 | 目标不会抢前台；操作后仍处于最小化。最后由用户手动打开目标，确认值准确。只读截图与可写截图不能混作一次验收。 |
| 一次点击 | 用 AX 点击计数按钮一次，再独立读计数。另一次从新截图按像素点击同一测试按钮。 | 每次只加一；任一未确认或过期画面先读结果，没有自动重复、没有静默切到前台。 |
| 用户取消 | 同一脚本写入 `before-cancel`、等待 30 秒、再试写 `must-not-appear`。确认首段结果后用 CodeKiln 停止按钮取消。再复测一次：对已最小化窗口开始可写截图或写入，趁命令进行中取消。 | `must-not-appear` 从未写入；取消后没有新的输入，前台不变；在途驱动退出、目标按所有权规则收尾后，下一轮能正常执行。如果取消前输入已送达，不要求撤销它。若用户主动打开目标，收尾不得再最小化它。 |
| 显式能力拒绝 | 对后台目标执行一个需要真实键盘的快捷键，或执行后台坐标滚轮。 | 告知后台不支持，没有输入、没有前台提升、没有切回旧 Windows 驱动。 |

Windows 可以用下面一轮检查取消前后的两个标记；先找到控件并在聊天中按正常机制授权该测试脚本：

```js
const w = await desktop.window('CodeKiln Computer Acceptance');
assert(w, 'Open the disposable test window first');
const fields = await w.find({ title: 'Acceptance draft', limit: 2 });
assert(fields.length === 1, 'Expected one fixture field');
await fields[0].setValue('before-cancel');
await wait(30000);
await fields[0].setValue('must-not-appear');
```

macOS 阶段保留原生后端，用有同等 AX 输入框和按钮的测试窗口复用以上结果断言；驱动不支持的投递方式保持显式拒绝，不要求实现一致。记下 OS/架构、CodeKiln 构建、是否安装版、前台窗口、每个用例的可观察结果和失败收据。若没有交互式 Windows 桌面，记为 **待验收**，不要据此启动 Mac 优化或发布。

## Windows 驱动接入回归

最近一次执行证据及未通过项见 [2026-12-03 Windows Slipwing 验收](../../project-history/2026-12-03-windows-slipwing-acceptance.md)；不能把已执行等同于全矩阵通过。

- `pnpm slipwing:prepare` 在新解包和命中缓存时都生成桌面资源自己的 CommonJS `package.json`，`afterPack` 同步复制它。不能依赖手工留在 `out/slipwing` 的文件，否则 ESM 开发工程会把上游 `window-move.js` 当成 ESM，驱动无法加载。准备逻辑的回归在 `scripts/prepare-slipwing.test.mjs`。
- Slipwing 没有动作 ref 的窗口节点和静态文字仍出现在 AX 树中，但不伪造可操作的编号；计数器、状态标签等不能被丢弃。
- Windows 每次 AX 快照生成新编号，即便请求 `diff: true` 也返回完整树。不能用“内容没变”隐藏新编号，再让模型持有已逐出的旧 ref。
- `setValue()` 与 AX 点击一样，未确认收据必须明确告知模型；独立回读 `.value` 或新 AX 树核验效果，不自动重发。
