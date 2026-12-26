# CodeKiln 直传 · 月维二开版（本地试用）

这是对指定 Moonvy Photoshop 1.2.30 CCX 的本地补丁，不是以前的 `ps-uxp-plugin`。不需要登录月维。原包和构建出的第三方代码不入库；仅在有相应使用、修改权限的环境中使用，非官方发行版。

## 设计师和接收方

1. **设计师**：安装 `moonvy-codekiln-1.2.31.ccx`，在 Photoshop 的「插件」里打开「CodeKiln 直传 · 月维二开版」。它有独立 ID，不需要卸载月维。若 Creative Cloud 拒绝本地包，可用 Adobe UXP Developer Tool 的 Add Plugin 选择 `dist/unpacked/manifest.json`，再点 Load。也可以把 CCX 的副本改成 `.zip`，解压后选择其中的 `manifest.json`。
2. **接收方**：CodeKiln → 设计画廊 → 从 PS 导入。两台电脑时开启「允许局域网设备推送」，复制接收电脑的局域网地址那一行，私下发给设计师；同一台电脑才用 `127.0.0.1`。保持窗口打开，不要中途切换接收模式。使用 HTTP 明文直传，仅限可信网络。
3. **设计师**：打开 PSD，显示并选中目标画板；没有画板的文档会发整稿。已有 `-h-`、`-m-`、`-e-`、`-s-` / `-slice-` 标记无需重做；新增或取消标记用原版「切图」页，这会像原版一样修改图层。选「上传标注」，粘贴完整的 `http://地址:端口#配对码`，设置倍率（750 像素宽的 375 逻辑宽设计选 @2x），测试连接后点「发送到 CodeKiln」。测试连接只检查接收服务在线，上传时才验证配对码。导出期间不要切换文档或操作图层。
4. **接收方**：看到「已接收」只是暂存。核对画板、倍率、文字和切图数量，点「导入并查看原稿」。确认后资源位于新项目 `design-resources/ps-handoff/`；导入前关窗需重新传输。
5. **查看和开发**：在设计画廊打开「PS 原稿」，选中画板，点击原图或左侧图层查看标注，悬停另一层测距。右侧「切图」可定位、复制、逐张保存或下载本页全部素材（ZIP 限 32 MiB）。「根据原稿开发」和「转为可编辑稿」分别在原稿项目中打开当前画板的独立草稿，核对后手动发送才调用模型。生成的 `.vetd` 和原稿在画廊分开显示，无需先转稿再开发。

## 构建和验证

在仓库根目录安装好项目依赖后执行（Node 24）：

```sh
node packages/moonvy-direct/build.mjs /path/to/moonvy.ps.plugin_PS.ccx
pnpm exec tsc -p packages/moonvy-direct
MOONVY_DIRECT_CCX="$PWD/packages/moonvy-direct/dist/moonvy-codekiln-1.2.31.ccx" pnpm exec vitest run packages/moonvy-direct
```

补丁只匹配已核验指纹，版本变化时应重新检查锚点和导出结果，不能只替换指纹。保留原版 PageUp、PageSlice、`genPackage → genGenome` 和切图显隐恢复，移除登录、云项目、上传、统计和诊断持久化。仅传原尺寸画板、静态标注和基础 PNG 切图，不传 PSD、云缩略图或额外 4x 副本；同图复用文件，每处位置单独记录。原版普通切图走 ExportManager，固定尺寸仍会开临时文档。大切图沿用原版尺寸保护。多段富文本按首段样式转为现有 PS 协议，不能当成完整可编辑 PSD。

动态局域网地址需要 UXP 网络域权限；传输代码仅接受本机或私网 IPv4，不保存配对码。沿用接收端单文件 16 MiB、整包 96 MiB、最多 50 张画板的限制；超限请拆批。模拟宿主用替代像素，不能证明 Photoshop 真机的渲染、安装兼容性或 CPU 表现。真机应先测单张画板，核对原图、切图位置、透明留白和原稿显隐，再测跨电脑多画板。
