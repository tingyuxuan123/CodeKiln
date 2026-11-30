# 仓库身份迁移：从 fork 到独立仓库

本指南记录把「`tingyuxuan123/EnsoCode`（上游 fork）」迁到独立仓库时，哪些东西真的会断、
按什么顺序切、怎么回滚。发版细节仍以 [releasing.md](releasing.md) 为准。

**执行结果（已完成）**：新仓库 `tingyuxuan123/CodeKiln`，首个个人版本 0.3.1 已按本流程发布成功
（prerelease 公开、`personal-updates` 推进到 0.3.1）。旧仓库降级为本地 remote `frozen`，未推历史 tag。
个人签名只需要 `LOCAL_SIGNING_CERTIFICATE` / `LOCAL_SIGNING_PASSWORD` 两个 secret，Apple 与 Cloudflare
那几组只服务正式包和中继部署；p12 只含私钥，公钥取仓库内 `build/personal-signing.pem`，设 secret 前
先按指纹与公钥摘要确认两者配对，能避免浪费一次带私钥的 CI 构建。

## 为什么要迁移

- 与上游共同祖先停在 `efdd54eb`（0.2.9）；现在领先 513 个提交、落后 627 个，已不存在整仓合并路径，
  上游采纳走的是逐条 cherry-pick（见 [2026-11-15 上游选择性移植](../../project-history/2026-11-15-upstream-selective-port.md)）。
- 产品名、包名、协议、Android `applicationId` 早已是 CodeKiln；仓库名与个人更新源是
  [releasing.md](releasing.md) 里明确记为「没有改变」的最后两项。
- fork 关系只剩 GitHub UI 徽章。取上游提交这种能力用 `git remote add upstream` 就能保住，不依赖 fork。

## 硬边界

迁移只改「代码放在哪个仓库、更新清单从哪个地址拉」，**不改应用身份**。

| 不动 | 原因 |
| --- | --- |
| `appId: com.j3n5en.codekiln` | 换 appId 等于换应用：原地升级断链、`safeStorage` 钥匙串条目按包名建立、已存 API key 失效 |
| `productName: CodeKiln` / 包名 `codekiln` | 已稳定，`userData` 目录与升级链路依赖它 |
| 签名证书与指纹 | 证书变化会让已装包拒绝更新 |
| `upstream` remote | 后续仍要按条 cherry-pick 上游提交 |
| 旧仓库（不删、不改名） | 它继续托管旧版本资产与旧清单，是已装客户端的回退路径 |

## 耦合点清单

真正决定行为的只有 4 处；CI 全部用 `$GITHUB_REPOSITORY`，换仓库后无需改动。

| 文件:行 | 作用 | 加载路径 |
| --- | --- | --- |
| `electron-builder.personal.yml:8` | 个人包 generic 更新源 | 打包时写入包内 `app-update.yml`，运行时由 electron-updater 读取 |
| `electron-builder.yml:163-164` | 正式包 GitHub draft 源 `owner/repo` | 同上（正式通道） |
| `scripts/personal-release.mjs:78` | 个人清单里资产的 Release 下载基址 | CI 生成 `latest-mac.yml` 的 `files[].url` / `path` |
| `packages/relay-go/update.go:25` | 中继二进制自更新默认仓库 | 运行时查 Releases；可用 `RELAY_UPDATE_REPO` 覆盖 |

不承载行为、但会误导使用者的引用（同批清理）：`README.md` / `README.zh-CN.md` 的下载、Issues、badge 链接，
`src/main/services/pushNotifier.ts:143` 的 User-Agent 主体，`src/renderer/features/design/vetta/src/assets/assets-tool.ts:53`
的 UA 字符串，`docs/engineering-reference/guides/releasing.md` 的发布源描述。

**上游引用不要顺手改**：`packages/relay-go/go.mod` 模块路径、`src/main/services/speech/model.ts:216`
（语音模型包托管在上游 Release 资产上，属真实外部依赖）、`docs/project-history/**` 的历史记录，
以及 README 里的上游署名（AGPL-3.0 要求的来源标注）。

锁定这些字面量的测试在 `scripts/release.test.mjs:505` 与 `:584`，改配置必须同步改测试期望。

## 不能只改仓库名的原因

已装包的更新地址是**打包时烘焙**进去的。改 `electron-builder.personal.yml` 只影响此后构建的包，
已装客户端仍会去旧地址；而 `raw.githubusercontent.com` 不保证随仓库改名重定向。所以切换只能靠
「装一个带新地址的新包」完成，不能靠改名或删旧仓库。

## 迁移顺序

### 阶段 0：建库（不改代码）

1. 新建公开仓库（建议 `tingyuxuan123/CodeKiln`），AGPL-3.0 保留 `LICENSE` 与上游署名。
2. 只推 `main` 与需要保留的长期分支：`git push <new> main`。**不要推 `personal-v*` 历史 tag**，
   否则会按 tag 触发 80+ 次个人发布流水线。
3. 配置 Actions secrets：`APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_ID`、
   `APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`、`LOCAL_SIGNING_CERTIFICATE`、
   `LOCAL_SIGNING_PASSWORD`、`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`（`GITHUB_TOKEN` 自动提供）。
4. 本地把新仓库设为 `origin`，旧仓库降级为 `frozen`，`upstream` 不动。旧仓库设为归档或至少在
   README 标注「已停止更新，仅保留旧版本资产」。

### 阶段 1：改配置（一个提交）

1. 改上表 4 处 + `scripts/release.test.mjs` 的期望字面量，指向新仓库。
2. 本提交**不含**行为或界面改动，便于出问题时归因。

### 阶段 2：新仓首发

本仓库只有作者本人使用，不需要为他人保留平滑升级，已装版本手动覆盖安装一次即可，
因此**不做桥接版本双发**。

1. 在新仓库建 `personal-updates` 分支，内容为旧仓库当前那份 `latest-mac.yml` 的**原样拷贝**
   （资产 URL 仍指旧仓库，稳定可下载；同版本不会触发下载）。该分支必须存在，否则
   `build-personal-mac.yml` 的 `checkout ref: personal-updates` 会失败，
   `assertPersonalFeedAdvance` 也没有比较基准。
2. 推 `main` 与新版本 tag `personal-v<next>`（> 0.2.114），走完「建 draft → 校验资产 →
   公开 prerelease → 校验公开资产 → 推进 personal-updates」全流程。
3. 手动下载新仓库的成品安装一次。已装的旧版本 `app-update.yml` 仍指旧源，它自己不会跳到新仓库；
   覆盖安装后 `~/Library/Application Support/CodeKiln/app-update.yml` 的 `url` 才是新地址。
4. 验收：安装后确认 `app-update.yml` 指向新源；下一个版本能自动发现并安装，且清单 URL 指向新仓库资产。

### 中继自更新须知

`packages/relay-go` 自更新查的是 `/releases/latest`，GitHub 只返回非 prerelease 版本。
新仓库在出现第一个 `v<version>` / `windows-v<version>` 这类非 prerelease 版本之前，
中继自更新拿不到更新（不会误下载）。需要时可用 `RELAY_UPDATE_REPO` 指回旧仓库。

### 阶段 3：品牌收尾（独立提交、独立版本）

只剩文档与 UA 类引用。若将来要改 `appId`，必须单独发版并接受「老用户手动重装一次、
API key 需重新输入」，不得与仓库迁移混在一起。

## 回滚

| 断点 | 处理 |
| --- | --- |
| 新包装不上 | 旧仓库的 0.2.114 资产与旧清单仍可下载，先装回旧版本继续用；不删旧仓库 |
| 装上新包但不拉新清单 | 用新版本号在新仓库补发（版本号只增不减）；tag 不可移动 |
| 新仓库 CI 失败 | 修 CI，不改已发布 tag；版本号继续递增 |

## 验收命令

```bash
git log --oneline -1 && git status --short          # 工作区干净
gh run list --repo tingyuxuan123/CodeKiln --workflow build-personal-mac.yml --limit 3
gh release view personal-v<ver> --repo tingyuxuan123/CodeKiln --json isDraft,isPrerelease,assets
curl -sSL "https://raw.githubusercontent.com/tingyuxuan123/CodeKiln/personal-updates/latest-mac.yml" | head -20
cd packages/relay-go && go test ./...               # 改了 update.go 且本机有 Go 工具链时
pnpm typecheck && pnpm lint && pnpm test
```

## 明确不做

- 不压平历史、不 `git filter-repo`：AGPL 溯源与 `git blame` 都依赖完整历史，`.git` 仅 255M。
- 不把 `out/`、`temp/`、`dist/` 带进新仓库（当前均未被跟踪）。
- 不改 `appId`、不改签名证书、不搬 `appData/enso-code` 数据目录。
- 不改上游依赖项（语音模型资产、relay 模块路径）与历史文档里的上游链接。
