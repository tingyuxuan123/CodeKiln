# 设计体系「应用」之后整个应用像卡死

## 症状

- 设计画布里打开底部工具栏「设计资源」→ 体系宫格 → 选中一套 → 点「应用 X」。
- 之后**整个窗口不再响应任何鼠标**：宫格的「取消」、确认按钮、左侧项目列表都点不动，
  只有 Esc 还能关掉宫格。用户只能强退，复述成「应用会卡死」。
- **没有任何自旋**：`ps -o time= -p <pid>` 连读两次，主进程与渲染进程 CPU 时间都不涨；
  CDP 正常，定时器 0.1ms，Profiler 里 3 秒只有 idle。
- 磁盘上什么都没发生：设计目录里既没有 `DESIGN.md`，也没有
  `.snapshots/design-system-backup`（`applyDesignSystem()` 的第一笔写盘都没走到）。

## 根因

两套层级尺度叠在一起，中间夹了一层透明壳：

1. 体系宫格（`TemplateGalleryDialog`）是插件私有的全屏模态，自己写的是 `z-1000`。
2. 二次确认（`ConfirmDialog`）用的是宿主 `<Dialog>`，它的 Popup **portal 到 body**，
   层级来自宿主令牌 `Z_INDEX.MODAL_CONTENT`（51）——比宫格低得多，于是框被宫格盖住。
3. `ConfirmLayer` 为了让确认框「浮上来」，只把自己那层壳抬到 `z-1010`。壳是全屏透明的，
   内容却还在 51：**桌面上最上层是一层看不见的 div**，鼠标命中的全是它，宫格和确认框
   都收不到事件。所以既不是死锁也不是卡顿，而是「所有点击都被吃掉」。

`elementsFromPoint` 里确认内容排在宫格下面；`dialog-viewport` 的 computed `zIndex`
是 51，宫格父节点是 1000。

## 排查时最容易走错的三步

1. 按「应用 = 卡死」去猜 CPU 自旋或 Electron 沙箱 iframe 导航自旋
   （见 [plugin-iframe-nav-guard-spin.md](plugin-iframe-nav-guard-spin.md)）。这次
   **没有自旋**：先量 CPU 时间增量、再看 CDP 还答不答得上来，能省掉一整轮。
2. 只看截图判断「确认框没弹出来」。它其实弹了——
   `document.querySelector('[data-slot="dialog-popup"]')` 存在，只是被盖住。
3. 用键盘 Tab+Enter 验证。键盘能走通（确认会执行、DESIGN.md 会落盘），很容易
   因此得出「功能正常」；这个 bug 只出现在鼠标路径上。

复现顺序：真实鼠标点「应用」→ `elementsFromPoint` 看最上层是谁 → 比对
`dialog-viewport` 与宫格的 computed z-index → 再用真实鼠标点确认。

## 修法

- 插件自己的浮层层阶收敛成一处：`src/renderer/features/design/vetta/src/canvas/layers.ts`
  的 `PLUGIN_LAYERS`（`modal` 1000 / `nestedBackdrop` 1010 / `nestedContent` 1011）。
  宫格本体与二次确认都从这里取值。
- 宿主 `DialogPopup` 的 `zIndexLevel` 允许传数字：内容层就是该值、遮罩取前一级。
  压在全屏模态上的插件确认框必须显式传 `PLUGIN_LAYERS.nestedContent`，否则又掉回 51。
- 顺手补上 `ConfirmLayer` 的 `pointerdown/move/up/wheel/contextmenu` 截断：portal 只
  逃出了 DOM，React 事件仍沿组件树冒泡到画布根，那里无条件 `setPointerCapture` 会把
  随后的 click 改派走（同 `HistoryDrawer` / `TemplateGalleryDialog`）。

## 回归防线

- `src/renderer/features/design/vetta/test/design-system-apply-dialog.test.tsx`
  - 确认框的内容层 z-index 必须大于宫格；
  - 确认按钮上的 pointerdown 不得进到画布根，同时画布自己的 pointerdown 仍然生效。
- 真机验收（隔离 userData）：确认框可见、真实鼠标可点、DESIGN.md 落 `system: stripe`、
  备份 10 个文件；宫格「取消」与确认框「取消」都生效；关掉后画布框选/拖动不受影响。

## 规则

- 浮层的**内容**层级必须显式高于它自己的遮罩；只抬高外层壳等于立了一层吃点击的透明墙。
- 插件模态上方再放宿主 `<Dialog>` 时，一律检查它的 portal 拿了哪套 z-index。

## 相关代码

- `src/renderer/features/design/vetta/src/canvas/DesignSystemDialog.tsx`
- `src/renderer/features/design/vetta/src/canvas/ConfirmDialog.tsx`
- `src/renderer/features/design/vetta/src/canvas/layers.ts`
- `src/renderer/features/design/vetta/src/cards/TemplateGalleryDialog.tsx`
- `src/renderer/components/ui/dialog.tsx`
- `src/renderer/lib/z-index.ts`
