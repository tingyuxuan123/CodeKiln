# CodeKiln 直传 · 月维二开版（本地试用）

这是对指定 Moonvy Photoshop 1.2.30 CCX 的本地补丁，不是以前的 `ps-uxp-plugin`。不需要登录月维。原包和构建出的第三方代码不入库；仅在有相应使用、修改权限的环境中使用，非官方发行版。

## 设计师和接收方

1. **设计师**：安装 `moonvy-codekiln-1.2.31.ccx`，在 Photoshop 的「插件」里打开「CodeKiln 直传 · 月维二开版」。它有独立 ID，不需要卸载月维。若 Creative Cloud 拒绝本地包，可用 Adobe UXP Developer Tool 的 Add Plugin 选择 `dist/unpacked/manifest.json`，再点 Load。也可以把 CCX 的副本改成 `.zip`，解压后选择其中的 `manifest.json`。
2. **接收方**：CodeKiln → 设计画廊 → 从 PS 导入。两台电脑时开启「允许局域网设备推送」，复制接收电脑的局域网地址那一行，私下发给设计师；同一台电脑才用 `127.0.0.1`。保持窗口打开，不要中途切换接收模式。使用 HTTP 明文直传，仅限可信网络。
3. **设计师**：打开 PSD，显示并选中目标画板；没有画板的文档会发整稿。已有 `-h-`、`-m-`、`-e-`、`-s-` / `-slice-` 标记无需重做；新增或取消标记用原版「切图」页，这会像原版一样修改图层。选「上传标注」，粘贴完整的 `http://地址:端口#配对码`，设置倍率（750 像素宽的 375 逻辑宽设计选 @2x），测试连接后点「发送到 CodeKiln」。测试连接只检查接收服务在线，上传时才验证配对码。导出期间不要切换文档或操作图层。
4. **接收方**：看到「已接收」只是暂存。先核对画板、文字和切图数量，再点「导入并启动重构」。确认后资源位于新项目 `design-resources/ps-handoff/`，草稿不会自行发送；需要 AI 重构或写代码时，请核对、修改并发送草稿。导入前关窗需重新传输。

## 构建和验证

在仓库根目录安装好项目依赖后执行（Node 24）：

```sh
node packages/moonvy-direct/build.mjs /path/to/moonvy.ps.plugin_PS.ccx
pnpm exec tsc -p packages/moonvy-direct
MOONVY_DIRECT_CCX="$PWD/packages/moonvy-direct/dist/moonvy-codekiln-1.2.31.ccx" pnpm exec vitest run packages/moonvy-direct
```

补丁只匹配已核验指纹，版本变化时应重新检查锚点和导出结果，不能只替换指纹。保留原版 PageUp、PageSlice、`genPackage → genGenome` 和切图显隐恢复，移除登录、云项目、上传、统计和诊断持久化。仅传原尺寸画板、静态标注和基础 PNG 切图，不传 PSD、云缩略图或额外 4x 副本；同图复用文件，每处位置单独记录。原版普通切图走 ExportManager，固定尺寸仍会开临时文档。大切图沿用原版尺寸保护。多段富文本按首段样式转为现有 PS 协议，不能当成完整可编辑 PSD。

动态局域网地址需要 UXP 网络域权限；传输代码仅接受本机或私网 IPv4，不保存配对码。沿用接收端单文件 16 MiB、整包 96 MiB、最多 50 张画板的限制；超限请拆批。模拟宿主用替代像素，不能证明 Photoshop 真机的渲染、安装兼容性或 CPU 表现。真机应先测单张画板，核对原图、切图位置、透明留白和原稿显隐，再测跨电脑多画板。
