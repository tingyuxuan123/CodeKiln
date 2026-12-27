# 样式规范

## Tailwind 4 + 语义令牌

`src/renderer/styles/globals.css` 用 `@theme` 把 CSS 变量映射成 Tailwind 工具类，
颜色值用 `oklch`。

**只用语义令牌，不写具体色值**：

```tsx
// 正确
className="bg-background text-muted-foreground border-border"
className="text-destructive"
// 错误：暗色模式和插件主题都会失效
className="bg-white text-gray-500 border-gray-200"
className="text-red-500"
```

可用语义色：`background` / `foreground` / `card` / `popover` / `primary` /
`secondary` / `muted` / `accent` / `destructive` / `success` / `warning` / `info` /
`border` / `input` / `ring`。品牌色是 `brand` / `brand-foreground`；常驻选择使用
`selection` / `selection-foreground` / `selection-border`。

### 颜色职责：主操作、选择与数据不是同一件事

- `primary` 保留主题定义（上游深色是前景白），不是用户强调色的别名；普通主按钮、徽标、
  统计图和状态语义不要为了“统一主题色”全局换色。
- `brand` 是用户选择的强调色。短图标、页签下划线、开关/复选/单选的已开启状态、滑块填充用它，
  实色底必须配 `brand-foreground`。
- `accent` 只做中性 hover/瞬时键盘高亮。上游深色只有 6% alpha，不能拿来表示常驻当前页。
- 持久当前行、分段、筛选项统一 `bg-selection text-selection-foreground`，已有边框的选项可配
  `border-selection-border`。选中块是**中性黑/白叠色**，不跟着强调色染（Kettu 的 bg-selected）：
  `shared.css` 里浅色 `rgb(0 0 0 / 6%)` + 边框 `rgb(0 0 0 / 16%)`，深色 `rgb(255 255 255 / 8%)`
  + 边框 `rgb(255 255 255 / 18%)`，文字取原始 `foreground`；不经过壁纸 alpha 重映射（手机 PWA 早就是
  这种 `--ink` 叠色）。橙色只留给
  发送、开关/复选/单选与焦点环。active 时不要让通用 `hover:bg-accent` 覆盖它（把 hover 放到
  inactive 分支，或 active 显式 `hover:bg-selection`）。
- **数据可视化与配额阈值**：图表、热力图、订阅额度条、上下文分段条统一使用 `globals.css` 中的
  `--usage-*` 数据序列令牌（`--usage-accent` / `--usage-series-1..6` / `--usage-hm-0..5`）与
  三段阈值语义色（常规 `--usage-accent`、≥70% `warning`、≥90% `destructive`），不再用黑白
  `primary` 硬画数据可视化。
- 不按 `[aria-pressed=true]` 全局刷色：侧栏展开、工具开启、当前工作区是不同的状态；在所属组件
  显式选择样式。内置主题的中性表面和状态色不能覆盖用户选择的强调色。

### 三档圆角与控件高度定标

全端新界面与改版组件统一收口到三档圆角与三档控件高度，不再混用 `5px` / `9px` / `10px` 卡片：

| 层级 | 圆角 | 典型场景 |
|---|---|---|
| 容器卡 | `rounded-[12px]` | 设置分组卡（`SETTINGS_CARD_CLASS` / `SETTINGS_PANEL_CARD_CLASS`）、KPI 卡、图表卡、进程/存储分组卡、工作区面板 |
| 内嵌块 / 独立代码区 | `rounded-[8px]` | 内嵌表格外框、独立 Markdown 代码块、列表项 hover 高亮块、错误说明条 |
| 微控件 / 胶囊 | `rounded-[6px]` / `rounded-full` | 常规按钮、输入框、键帽 `<Kbd>` 用 `6px`；分段控制器、筛选胶囊、`SelectTrigger size="pill"`、标签用 `rounded-full` |

控件高度分三档：`24px`（分段控制器内选项）、`28px`（工具栏小按钮、筛选胶囊、表格分页）、`32px`（常规表单输入与页面主操作按钮）。所有指标卡、图表坐标、倒计时、进度百分比与表格数字统一加 `tabular-nums`。

桌面/手机共用 `shared.css` 的 `@custom-variant dark (&:where(.dark, .dark *))`，让所有
`dark:` 工具类与 settings store 的 `html.dark` 一致，不能另跟随系统媒体查询。

例外：确实需要固定色相的状态提示（如测试成功的绿色）写
`text-emerald-600 dark:text-emerald-500`，两种模式都要给。

## cn() 合并类名

一律用 `src/renderer/lib/utils.ts` 的 `cn()`（clsx + tailwind-merge），
它能正确处理冲突类的覆盖：

```tsx
className={cn('text-sm font-medium', !enabled && 'text-muted-foreground line-through', className)}
```

不要手写模板字符串拼接 —— `` `text-sm ${cond ? 'text-lg' : ''}` `` 会两个类都留下。

## 字号是 14px，注意 rem

`:root` 的 `--font-size-base` 是 14px，**Tailwind 的 rem 类会按 14 换算**：
`h-11` = 2.75rem = 38.5px，不是 44px。

与主进程写死的像素值对齐时（如 `trafficLightPosition`），用固定像素类：

```tsx
<div className="h-[44px] pl-[84px]">   // 而不是 h-11 pl-20
```

设计稿的文字尺寸按默认 14px 根字号换算：13px 正文用
`text-[calc(13rem/14)]`，24px 行高用 `leading-[calc(24rem/14)]`。
不要用固定像素字号取消外观设置的字号缩放。随文字放大的控件，其高度、图标列、
开关轨道/拇指/位移也要同比例缩放，避免大字号裁切和重叠；窗口标题栏等原生几何除外。
回归见 `src/renderer/styles/typographyScale.test.ts`。

按内容溢出显隐的「更多」按钮，应比较内容自然宽度和不受按钮显隐影响的容器宽度。
不要用滚动视口加回固定像素：`rem` 按钮和间距随字号变化，临界宽度会让按钮反复显隐或无法收起。
侧栏分组标签的回归见 `src/renderer/components/chat/GroupChips.test.tsx`。

桌面默认字体与 Kettu 对齐：Inter Variable 的 `opsz` 正体/斜体，中文用 `Platform Chinese`
匹配系统 Regular / Medium / Semibold，等宽字体随包提供 JetBrains Mono Variable。界面正文
13px（`13rem/14`）、输入框 15px（桌面 `--composer-font-size`）；根字号仍为 14px，不把控件和
原生窗口几何一起缩小。仅启用 Inter 的 `cv11`，不全局强制等宽数字或其它字形变体。
桌面聊天默认值集中在 `lib/desktopTypography.ts`：正文/表格 14、标题基准 18、代码 13px；
与共享宿主缩放基线分离，手机和文件预览保持原默认。v20 仅升级完整旧默认排版与旧默认等宽字体，
自定义字号、字重、字体和全局缩放不变。回归：`kettuTypography.test.ts`、settings 的
`chatTypography.test.ts` / `migrate.test.ts`。

界面文字大小由独立的 `uiFontSize`（`shared/uiFontSize.ts`，10–24px，默认 14px）控制
`:root` 的 `--font-size-base` 与 `--chat-font-compensation`（`14 / uiFontSize`），与
`terminalFontSize` 解耦：终端字号只影响交互终端，不再改写全局根字号；v27 迁移把旧版自定义
`terminalFontSize` 夹回界面范围继承到 `uiFontSize` 以保持升级后视觉一致。

聊天排版由 `shared/chatTypography.ts` 集中定义正文、标题、表格、代码块与行内代码的字号/字重。
`--chat-*` 变量按原宿主基线并乘以 `--chat-font-compensation` 应用，既不修改根字号，也不被
`uiFontSize` 二次叠乘放大；用户正文单独包文本，避免芯片、元信息或嵌套 Markdown 二次放大。
文件预览显式重置默认变量并把 `--chat-font-compensation` 设为 `1`，因此跟随界面字号缩放、
不受聊天设置影响。偏好本机容错、导入严格校验，回归：`uiFontSize.test.ts`、
`chatTypography.test.ts`、`UiFontSizeSettings.test.tsx`、`CodeBlock.test.tsx`、
`TimelineRow.actions.test.tsx`。

## 设置页的数据布局

`src/renderer/settings.tsx` 单独加载 `styles/settings.css`。设置菜单可能通过 Portal 挂到 `body`，
不要要求它们必须位于 `[data-slot='settings-window']` 内，也不要把设置页特有的菜单样式移入全局入口。
常规选项复用 `SettingsLayout.tsx` 的标题、分组和可换行设置行，按 `settings` 内容容器宽度调整排列。
`WorkspacePreview.tsx` 只呈现示例工作台：布局来自 `workspaceLayout`，色彩继承窗口语义令牌，
不挂载真实会话、终端或工作区 store。新增可搜索项时，搜索目录的 ID 要对应页面的 `data-settings-row`，
子页签还需核对 `resolveSettingsSubTab` 的定位规则。

「图片生成」(`images`) 和「电脑控制」(`computer`) 是工具自身开关的唯一设置入口，不能随工具禁用而隐藏。
内置工具只保留带状态的跳转行；旧 `tools.imageGeneration`、`tools.computer` 和 `tools.computerApps`
链接由 `resolveSettingsDestination` 兼容。电脑控制关闭时不查询系统权限；macOS 的已授权应用仍可撤销，
设置页本身不能新增授权。

设置窗口包含固定侧栏，多列统计和排行按内容区的 `@container` 宽度切换，不能只按整个窗口的 `sm`/`md` 断点。长模型名、项目名不能参与表格的最小内容宽度计算：表格使用固定列布局、名称省略并保留完整提示；字号放大后确需更宽时，仅在表格内部滚动，不撑宽页面或覆盖相邻排行。至少验收 720px 窗口、默认 960px 窗口、长名称和大字号。回归见 `usage/RankingTable.test.tsx` 与 `usage/UsageCharts.test.tsx`（相对 `src/renderer/components/settings/`）。

## 主题系统

桌面只有 **Kiln** 一套内置主题。持久化的 `theme` 是 `light`（新安装默认）、`dark` 或 `system`，
不是色板 ID。`stores/settings/index.ts` 的 `applyAppTheme` 根据系统明暗解析偏好，统一更新
`html.dark` 和 `data-builtin-theme`（`kiln-light` / `kiln-dark`）。`useColorScheme` 用同一解析函数。

- 浅色：`styles/globals.css` 的 `:root` 直接提供纸白工作区 `#ffffff`、图标轨 `#f4f4f4`、墨色主操作
  `#1f1f1f`，首帧不等设置加载。`styles/kilnLight.css` 限定浅色的导航面、圆角和投影，非壁纸导航面
  为 `#f8f8f8`，壁纸模式使用面板透明度。回归见 `kilnLight.test.ts`。
- 深色：`styles/globals.css` 的 `.dark` 让侧栏 `#121214` 比页面 `#1b1b1d` 暗一档，浮层/卡片
  `#242426` 比页面亮一档。描边用白色 12% / 18%，亮色状态填充上的文字用深墨。回归见 `kilnDark.test.ts`。
- 强调色独立于模式，默认 `fox`（狐狸橙 `#f2581b`）。只由 `shared.css` 的 `html[data-accent]` 系列
  规则设置，常驻选择仍用中性叠色。回归见 `lightAccent.test.ts`、`AppearanceSettings.accent.test.tsx`。
- v25 迁移和多窗口水合都丢弃旧 `lightPalette`，把 `sync-terminal` 转为 `system`；配置包导入仅为兼容
  校验旧字段，规范化后不再同步它。终端预设、收藏、强调色及本机 `pluginTheme` 不因迁移改变。

设置 → 外观默认只显示浅色、深色、跟随系统三个模式，不展示多余的内置主题卡。有可用插件主题或
已选插件不可用时才展示主题区。选择「默认」清空 `pluginTheme`，选择插件只改插件 ID，不改明暗模式；
已选插件被停用或卸载时保留不可选占位卡，允许用户切回默认。卡片预览随当前明暗变化，改色同步更新
`components/settings/appearanceThemes.ts`，回归见 `appearanceThemes.test.ts` 与 `AppearanceThemeCards.test.tsx`。

插件调色板的 `sunken` 同时映射中性控件底色 `secondary` / hover 色 `accent`（不是品牌强调色），
对应文字取 `text`；导航 `--color-nav` 引用 `--color-shell`，覆盖内置浅色方案的固定导航色并保留
背景图 alpha。插件 `tokens.light/dark` 可显式覆盖这些默认映射；全部随插件样式标签一起撤销，
不改已保存的内置方案。不要让插件作者为宿主分段、页签或设置导航逐个写 CSS 补色。
回归见 `stores/pluginThemes.test.ts`。

跟随应用外观的入口（主窗口、设置、独立设计窗口）都在自己的组件树里挂
`plugins/PluginThemeHost`：窗口之间不共享 `html` 主题类，漏挂的窗口只显示内置配色。宿主只加载
light/dark 调色板与插件 CSS，样式标签清空即恢复内置配色；插件素材槽与背景图规则只认主窗口的
`data-enso` 挂点，所以设置和设计窗口不会跟着铺壁纸或装饰。会话活动属性
（`data-enso-session` / `data-enso-activity`，素材槽的 running/waiting/error 状态）依赖 sessions
store，只在主窗口由 `plugins/SessionActivityAttributes` 订阅，不能跟着主题宿主扩散到第二个入口。
回归见 `plugins/pluginThemeWindows.test.ts`，`designWindowBoundary.test.ts` 同时守住宿主不得把
sessions 依赖带进设计窗口。插件主题数据经 `extensionPlugins.list` / `asset` 读取，这两条只读
通道额外放行 Main 权威登记的设计窗口，写与管理通道仍限主窗口与设置窗口（见
`main/windows.md`）。

终端配色选择器、搜索与收藏独立于桌面外观。右侧交互终端从当前应用的 `--panel` 和 `--foreground`
读取底色与默认文字，并匹配光标和选区。终端预设提供 ANSI 色；xterm 对应用底色上对比不足的文字做补偿。
切换只更新已有 xterm 的选项，不重建 PTY。
`TerminalView` 用 `themeBridge` 观察实际根令牌及异步插件样式；不要只订阅 `settings.theme`，
也不要把必须送达的通知绑到动画帧，设置窗口遮住主窗口时 Chromium 可以暂停这些帧。

工作区、侧栏与右侧面板统一采用浮在外壳上的**圆角卡片**（对齐 ChatGPT/Codex 的 app shell：
所有主表面共用 `12px` 圆角、左右与底部 `6px` 留缝（顶部直接衔接 44px 标题栏内部留白，保持标题栏上下对称）和细线描边，避免侧栏直角与工作区圆角并排割裂）。
实现集中在 `globals.css`：`[data-enso='canvas']` 定义 `--workbench-card-gap`（`6px`）、
`--workbench-card-radius`（缝 + `6px`）、`--workbench-card-border` 与 `--workbench-header-height`
（`calc(40rem / 14)`）；`[data-workbench-card]` 负责外框留缝与圆角，单栏工作区自动带细线描边，
分栏工作区（`data-workbench-split`）由内部各个 `[data-workbench-pane]` 各自圆角描边，侧栏用
`[data-workbench-sidebar]` 共享同一上下留缝、圆角与描边。图标轨、标题栏、壁纸层留在外壳上
保持直角；卡片裁切由各内容区自己的 `overflow-hidden` 完成。聊天页签条与右侧面板页签条共用
`--workbench-header-height` 与 `bg-background` 胶囊样式，确保横向底线对齐。**新加工作区模式
（Code / 图片工作台之外的入口）时必须同时挂 `data-workbench-card` 与
`overflow-hidden`**，否则那块内容区四角会退回直角。回归见 `styles/workbenchCard.test.ts`。

`html.dark` 只切换语义色变量，不会自动把 Chromium 原生控件（滚动条）切到深色。
`:root` 必须设 `color-scheme: light`，`.dark` 必须设 `color-scheme: dark`。
所有下拉选择统一使用 `components/ui/select`（筛选胶囊与分页器使用 `SelectTrigger size="pill"`），不要写裸 `<select>`。

终端主题数据在 `src/renderer/data/terminal-themes.json`（438 个），
由 `pnpm generate:themes` 生成，**不要手改**。

## 背景图透明化：新界面默认自动跟随，别绕过它

用户可开「背景图」（设置 → 外观）。实现不是透明窗口，而是
`hooks/useBackgroundImage.ts` 给 `<html>` 挂 `bg-image-enabled` 类并写入几个 alpha 变量，
`globals.css` 里用相对颜色把 **`--color-*` 令牌**（Tailwind 引用层）重映射成半透明：

上游深色的 `--accent`、`--border`、`--input` 自带 alpha，背景图透明化必须与原始
`alpha` 相乘，不能直接替换，否则淡 hover 与边框会变成大片亮灰/白线；不透明主题色行为不变。

| 变量 | 作用范围 | 来源 |
|------|---------|------|
| `--bg-panel-alpha` | 普通面板（`bg-background` / `bg-card` / `bg-muted` / `bg-sidebar`…） | 1 − 背景可见度 |
| `--bg-popover-alpha` | 弹出层（`bg-popover`），保底 0.92 | 派生 |
| `--bg-border-alpha` | 边框 | 面板 + 0.25 |
| `--bg-code-alpha` | 代码块 / diff / 终端 | 「代码块不透明度」滑块 |
| `--bg-composer-alpha` | 输入框 `[data-slot="composer"]` | 「输入框不透明度」滑块 |

**新页面只要用语义令牌类（`bg-background` 等）就自动跟随，什么都不用做。**
真正会绕过机制的是内联色值、固定色值或第三方组件自带的主题底色：

```tsx
// 错误：固定/内联色值不经过 --color-* 令牌重映射
className="bg-zinc-950"
style={{ backgroundColor: theme.background }}
```

深色填充按钮、停止图标或反色标签的文字使用 `text-inverse-foreground`，不要使用
`text-background`：后者也会经过背景 alpha 重映射，可见度 100% 时文字会完全透明。
inverse 令牌取原始 `--background`，仍跟随 light/dark，但不随面板透明。
回归见 `src/renderer/styles/inverseForeground.test.ts`。

处理办法按情况选：

- **只是想要「稍暗一层」的层次感** → 优先换语义令牌（`bg-muted` / `bg-card`）。
  Tailwind 4 的 `/N`（如 `bg-muted/50`）用 `color-mix` 乘在重映射后的令牌上，仍会跟随透明度；
  但承载内容的大面板应慎用，避免父子多层半透明叠色后比周围更实。hover/选中等瞬态可正常使用。
- **承载内容的卡片叠在已半透明的面板上**（`bg-card` / `bg-muted` 卡片放在 `bg-background` 面板里）→
  两层 `--bg-panel-alpha` 叠成近乎不透明。给卡片挂 `data-slot`，加进 `globals.css` 的置透明列表
  （如 `tool-details`、`welcome-suggestion`），背景图模式下只留边框；常驻的选中高亮
  不要用实色 `bg-muted` 或弱 hover 色，统一用 `bg-selection`。
- **第三方组件自己刷底色**（终端、代码高亮、diff）→ 给宿主元素挂 `data-slot`，在
  `globals.css` 的 `html.bg-image-enabled` 区块加一条覆写：内部置透，宿主只刷**一层**。
  若要求与主体完全一致，底色和 alpha 都取 `var(--background)` + `var(--bg-panel-alpha)`；
  聊天流的命令输出仍保留独立配色。两种终端都由宿主使用 `--terminal-bg` 加 `--bg-code-alpha`
  刷底，半透明覆写还要叠 `.bg-image-media`（`BackgroundLayer` 真的铺出壁纸时才加）。
  右侧交互终端只置透 xterm 的 `.xterm-scrollable-element` 绘制层；不要把 xterm 主题背景本身
  置透，否则其 ANSI 对比度计算与选区混色会失去真实底色。
  多层元素各刷一遍半透明会叠成不透明（diffs 踩过）。
- **新的独立区域确实需要自己的档位**（如输入框、代码块）→ 走 settings store 加字段完整流程
  （`state.md`），新增一个滑块 + 一个 `--bg-*-alpha` 变量，并在上表登记。不要私自派生
  「面板 alpha + 常数」的公式——低可见度下会封顶到 1，用户感知为功能失效。

改完在背景图开启状态下截图对比一次；`--bg-code-alpha` 默认 0.65，`useBackgroundImage`
只在主窗口 `App.tsx` 调用，设置窗口不挂背景。

主题或持久选中态变更后，在确认 PID/`ENSO_USER_DATA_DIR` 属于隔离 dev 的前提下运行：

```bash
ENSO_CDP_PORT=9333 node scripts/verify-theme-selection.mjs
```

该脚本拒绝默认 9222，通过真实 Chromium 与共享 React 控件校验系统/应用明暗交叉组合、
深浅终端同步与开关开启/关闭状态、
通过图标轨真实点击切换 Code/画图/设计时的选中态、青绿/紫色及背景图 85%/100% 可见度；
检查颜色而非只看 aria/class，结束卸载临时控件并还原隔离设置。完整矩阵见脚本。

## 尺寸惯例

设置页容器与密集列表的常用值，保持一致：

| 场景 | 类 |
|------|-----|
| 设置分组卡片 | `rounded-[12px] border border-border/80 bg-card divide-y divide-line` |
| 卡片表头栏 | `border-b border-line bg-muted/35 px-[14px] py-[8px]` |
| 列表行 | `px-[14px] py-[10px] transition-colors hover:bg-accent/50` |
| 紧凑子行（弹窗内） | `px-2 py-1.5 rounded-[8px]` |
| 行内图标按钮 | `h-7 w-7`，图标 `h-3.5 w-3.5` |
| 徽章 | `text-[11px]` |
| 次要说明文字 | `text-muted-foreground text-xs` |
| 分组标题 | `font-semibold text-[calc(14rem/14)]`（卡片内部子标题用 `13px`） |

## 布局防溢出

弹性布局里，可伸缩的一侧要 `min-w-0`（否则 `truncate` 不生效），
固定的一侧要 `shrink-0`：

```tsx
<div className="flex items-center gap-2">
  <span className="shrink-0 font-medium">{name}</span>
  <span className="min-w-0 truncate text-xs">{longPath}</span>
</div>
```

窗口可拖拽区域用 `drag` / `no-drag`（见 `TitleBar.tsx` 与 dialog 的 `no-drag`），
交互元素必须在 `no-drag` 内，否则点不动。

## 尺寸收到 0 不用欠阻尼 spring

framer-motion 的 `height` / `width` 不做 clamp。欠阻尼 spring（如 `springStandard`）收到 0 时会冲到负值，
浏览器会丢弃非法的 `-Npx`，元素停在最后一个正值，等 spring 回稳后才卸载，看起来就是“最后卡住再突然收起”。
展开/收起统一用 `lib/motion.ts` 的 `heightVariants`（已内置无过冲 tween），调用处不要再传 spring `transition`。
宽度收起同理（如右侧面板 `sidePanelWidthTransition`：目标为 0 时用 `easeOutLayout`）。

## PWA 设计还原

手机端 `packages/phone/src/styles.css` 独立使用 **16px 根字号**与 Roboto / JetBrains Mono，
对齐 `collabra-pwa.vetd` 的 rem 几何；不要照搬桌面的 14px 或改为 15px，否则所有间距、控件一起缩小。
状态栏和 Home 指示条由系统提供，实际页面只使用 safe-area，不在产品里画假的系统栏。
共享聊天控件通过可选 `appearance="phone"` 和 `data-composer-*` / `data-approval-decision`
挂点适配；不要依赖 `first-child`、按钮序号或图标类名猜结构（附件、受保护审批会改变子节点）。
`packages/phone/test-ui/` 仅用于 Vite dev 的真实组件隔离核验，不是生产路由；构建只输出默认 index 入口。
手机提问的选项先选后确认，草稿按 requestId 清空；`selectionOnly` 不得提交上一条问题的自由输入。

全屏列表必须有可见的「返回会话」入口（常驻侧栏除外）。PWA 内部子页/面板用
`packages/phone/src/usePhoneBack.ts` 统一注册返回层，不各自监听 `popstate`，否则一次系统返回会同时关闭多层。
`usePhoneScreenBack` 给聊天页本身注册 rank 0 返回层（含通知冷启动），
不能只保护列表/弹层：聊天页 Back 必须先到根列表，而不是直接离开 PWA。
通过工具栏打开的列表 Back 回当前聊天；通过 Back 或冷启动打开的根列表不注册此返回层，
再次 Back 可以离开，避免聊天与列表无限循环。可见的「返回会话」按钮仍可显式重开聊天。
内部导航只保留一个同文档 history guard；显式关闭和 StrictMode 清理须合并处理，
失效 guard 的 Forward 要跳过而非改成空历史项。`queueMicrotask` 等浏览器原生函数通过箭头包装调用，
不要直接挂到 port 对象后当方法调用（Chromium 会抛 `Illegal invocation`）。

PWA 气泡/抬头使用共享组件的稳定 `data-user-bubble`、`data-user-meta`、
`data-reply-header` / `data-reply-*` 与 `data-worklog-head` 标识；共享层只提供语义挂点，
视觉规则留在 phone CSS。不用 `first-child` 推测气泡（图片先于正文），不把工作日志绝对定位到
回复身份头里（长模型名、时间、失败计数会重叠）。手机页头后台入口使用 `PhoneTaskBar`
的底部 Sheet，不能沿用桌面 `TaskBar` 向上展开的浮层。验收至少跑
`packages/phone/test-ui/README.md` 的附件/长模型/运行中场景。
