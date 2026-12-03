# Windows Slipwing 接入验收（2026-12-03）

## 环境与范围

- Windows x64，CodeKiln 开发构建；源码基线 `1b7e2275`，本轮修改未发布安装包。
- 参考 `C:\Users\19402\Downloads\slipwing-main\slipwing-main` 的 Slipwing 0.5.0。与固定 npm 桌面资源比较，两个辅助脚本只存在换行差异。
- Windows 后端入口已经直连 Slipwing，本轮修复其资源加载、AX 投影、ref 生命周期和未确认回执；不引入旧 Windows 驱动回退，不接入 Slipwing 浏览器。
- 使用独立 userData、CDP 9444、一次性 WinForms 测试窗口；未修改用户真实配置和会话。

## 修复与回归

1. 资源准备在缓存命中和新解包时生成 CommonJS 包作用域，复制分发资源时保留它，避免开发项目的 ESM 设置破坏上游辅助模块。
2. 保留没有动作 ref 的静态文字与窗口标题；不打印或注册空动作编号。这类节点可读取快照 bounds，点击仍被拒绝。
3. Slipwing 每次 AX 快照生成新编号；对该后端禁用内容 diff，避免新编号被隐藏而旧编号过期。
4. 未确认的 AX 写值不报告成功、不自动重发；工具提示明确 `.value` 是观察属性、Windows `el.focus` 不支持。

## 真实模型与桌面结果

模型经正常聊天、worker、Main、Slipwing 链路执行，而非直接模拟工具回执：

- `auto/deepseek-v4.1-flash`：中文字段写入后独立回读一致；AX 按钮一次点击后计数 `0 → 1`；窗口截图成功；后台 Enter 明确拒绝，没有自动前台回退。
- `auto/gpt-6.1-sol`：最小化目标的只读截图明确拒绝恢复；可写轮次中文写入后独立回读一致、截图成功；AX 点击后计数 `1 → 2`；独立检查目标仍为最小化。
- 两次 `ax({diff:true})` 返回完整新编号（例如 `e71–e77`、`e78–e84`），不再隐藏为 unchanged。
- 正常停止链路：写入 `before-cancel` 后，在等待期间通过会话 store 的 `abort()` 停止；后续独立观察始终未出现 `must-not-appear`。
- **最终代码重启复测**：无动作 ref 的静态标签成功返回 `{x:1599,y:416,width:425,height:28}`；取消标记仍正确；一次 AX 点击使计数 `2 → 3`。
- 内置浏览器仍通过原有 preload/IPC 打开 `https://example.com/`，返回 `Example Domain`；浏览器实现文件无 diff。

部分早期模型调用错误使用了 `value()` 或 `console`；这些调用不算通过。模型先独立回读已有效果，没有重发可能已经送达的输入。Main/guest 更新后必须完整重启 dev；只重读 renderer 不会更新已加载的 guest 实现。

## 未通过与未覆盖

- **后台像素点击未通过 WinForms 用例**：按新截图的按钮中心只投递一次 `--post`，回执为 delivered_unverified，独立 AX 计数没有增加。随后另一次明确的 AX 按钮测试增加一次计数。不能把像素回执中的 `ok:true` 或 `pixelsChanged` 当成点击效果。该模式依赖目标应用接受后台窗口消息；没有重试或自动切前台。
- 未验证用户持续前台打字时的逐字不丢失，也未验证真实前台键盘/拖拽；不宣称共用验收矩阵全通过。
- 未进行安装包安装或 macOS 真机验收。资源复制后的 PE 启动及 CommonJS 加载冒烟通过；额外的空目录在线下载测试触发 60 秒网络超时，不能算新下载成功。

## 自动检查

- `pnpm typecheck`：通过。
- 本次修改文件 Biome 与 `git diff --check`：通过。
- computer、guest、共享 computer 和 browser 相关回归：66 个文件，615 通过、1 跳过；资源准备测试另有 3 项通过。
- 最终全量 Vitest：12661 通过、27 失败、26 跳过。对未修改的 HEAD 副本重跑相同失败文件得到 28 项失败；最终失败集合是基线集合的子集，无新增失败。
- `pnpm test` 还会被 Windows 颜色扫描路径用例阻断；插件独立测试有 11 项已有失败。HEAD 副本同样复现。
- 全仓 `pnpm lint` 的设置迁移格式问题、`knowledge:check` 的两个 macOS 记忆绝对路径断链，在当前 Windows 基线上已存在；未为本任务扩大修复范围。

结论：Windows `computer` 已使用 Slipwing 桌面驱动，内置浏览器保持原实现；已补齐并实测核心接入缺口，但不能宣称后台像素点击或整个仓库门禁全部通过。
