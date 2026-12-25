# CodeKiln Vetta Exporter — Adobe Photoshop UXP 插件

适用于 **Windows / macOS Adobe Photoshop 2022（v23.3.0）及以上版本**。

用于将设计师的 PSD 画板导出为标准化 `.psvet` 移交包（包含 PS 原生渲染原图、隐藏文字后隔离导出的干净透明切图素材、结构化文本/容器标注与高频色板令牌），支持：

1. **一键直传 CodeKiln**（支持本机或局域网跨电脑推送，带一次性配对码）
2. **导出 `.psvet` 移交包**（发给开发直接拖入 CodeKiln 设计画廊）

## 构建插件

在仓库根目录执行：

```bash
pnpm ps-plugin:build
```

构建产物：

- `packages/ps-uxp-plugin/dist/codekiln-ps-vetta-windows-installer.zip` — **Windows 一键安装包**（解压后双击 `Install-PS-Plugin.bat`，自动调用 Adobe 官方安装服务，推荐发给设计师）
- `packages/ps-uxp-plugin/dist/codekiln-ps-vetta.ccx` — 可直接双击安装的 Adobe `.ccx` 插件包（需已装 Creative Cloud）
- `packages/ps-uxp-plugin/dist/unpacked/` — 未打包 UXP 插件目录（供 Adobe UXP Developer Tool 加载调试）

## Windows 安装方式

### 方式一：一键安装包（最省事，推荐发给设计师）

1. 把 `packages/ps-uxp-plugin/dist/codekiln-ps-vetta-windows-installer.zip` 发给设计师。
2. 设计师解压后，**双击 `Install-PS-Plugin.bat`**（自动优先调用 Adobe 官方 UPIA 服务静默安装，无需手动找目录）。
3. 重启 Photoshop，在顶部菜单 **增效工具（Plugins） → CodeKiln Vetta 导出** 中打开面板。
4. 如需卸载，双击同目录的 **`Uninstall-PS-Plugin.bat`** 即可。

### 方式二：直接双击 `.ccx`

1. 将 `packages/ps-uxp-plugin/dist/codekiln-ps-vetta.ccx` 发给设计师。
2. 在已安装 Adobe Creative Cloud Desktop 的 Windows 电脑上**双击 `.ccx` 文件**，点击「本地安装」。
3. 重启 Photoshop，在 **增效工具 → CodeKiln Vetta 导出** 中打开。

### 方式三：精简版/无 Creative Cloud 的开发加载（UXP Developer Tool）

Photoshop 2022+ 的 UXP 插件依赖 Adobe 官方注册机制，不支持只把文件夹丢进 `Plug-ins` 目录。若电脑没有安装 Creative Cloud Desktop：

1. 安装免费的 Adobe **UXP Developer Tool (UDT)**，并在 Photoshop「编辑 → 首选项 → 增效工具」中勾选「启用开发者模式」后重启 PS。
2. 在 UDT 中点击 **Add Plugin**，选择解压包中的 `plugin/manifest.json`（或仓库 `packages/ps-uxp-plugin/dist/unpacked/manifest.json`）。
3. 点击 **Load**，Photoshop 侧边栏即刻出现「CodeKiln Vetta 导出」面板。

## 使用流程

1. 在 CodeKiln 中打开左侧 **设计画廊 → 从 PS 导入**：
   - 本机使用时直接复制 `http://127.0.0.1:<port>#<token>`；
   - 设计师在另一台 Windows 电脑时，勾选「允许局域网设备推送」，复制 `http://192.168.x.x:<port>#<token>` 发给设计师。
2. 设计师在 Photoshop 中打开 PSD，点击插件面板的 **刷新画板**，勾选要导出的画板（建议按业务流每批 3–6 页）和设计稿倍率（小程序 `750` 稿默认 `@2x`）。
3. 粘贴连接信息到面板中，点击 **发送到 CodeKiln**（或点击 **导出 .psvet 文件** 发给开发拖入画廊）。
4. 回到 CodeKiln 确认画板清单，点击 **导入并启动重构**，系统自动落盘到 `design-resources/ps-handoff/` 并预置 `@skill:vetta-ui-design` 重构指令，交给 Vetta Agent 生成可改版、可点交互、可落小程序代码的 `.vetd` 设计稿。

## 切图约定（零额外学习成本）

- 插件**不会修改设计师正在编辑的原始 PSD**（所有裁切与隐藏操作都在临时副本中进行并自动关闭）。
- 导出切图前会自动隐藏全部文字层，压在文字背后的圆形徽章、渐变卡片底图都能干净导出，不会带文字重影或丢失。
- 命名包含 `icon_` / `ic_` / `img_` / `banner` / `avatar` / `logo` / `-e-` / `插画` / `图标` / `切图` 的图层或图层组会优先作为独立透明 PNG 资产导出。
