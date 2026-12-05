# CodeKiln — Android

Kotlin / Jetpack Compose 原生客户端，对接 CodeKiln 桌面端新远程协议（`packages/remote` + `packages/relay-go`）。

## 模块结构

- `:kit`：纯 JVM Kotlin 协议核心（无 Android SDK 依赖）
  - 密码学：`Noise_IK_25519_AESGCM_SHA256`（已配对连接）与 `Noise_IKpsk1_25519_AESGCM_SHA256`（扫码配对），使用 BouncyCastle，标准大端 AES-GCM nonce，拒绝低阶全零 DH 公钥；
  - 帧通道：单帧 ≤ 32 KiB 2 的幂零填充、JSON > 1 KiB 自动 `deflate-raw` 压缩、分片重组（≤ 32 MiB）、原生二进制流 `streamId`、高优/普通双队列与自动 Rekey；
  - 传输层：局域网/VPN 裸 TCP（2 字节大端长度头）+ `kettu-relay` 协议 1 WebSocket（支持纯 IP 自签证书 SPKI Pinning）+ Standby 热备切换 + Outbox/Ack/Resume 会话续传；
  - 共享向量测试：`./gradlew :kit:test` 直接校验 `packages/remote/vectors/protocol-v1.json` 与 `packages/relay-go/relay/testdata/relay-vectors.json`。
- `:app`：Jetpack Compose + Material 3 应用
  - 多电脑扫码/深链/粘贴配对（6 位带外核验码，Android Keystore AES-256-GCM 加密持久化）；
  - 多电脑聚合会话收件箱（自动过滤归档会话/项目、待审批与提问置顶、支持搜索）；
  - 实时流式会话、Markdown 渲染、工具/思考折叠、内联审批与提问、发送文字与二进制图片流、插话/停止、切换模型与思考深度、新建任务。

## 构建与验证

需设置 `JAVA_HOME`（JDK 17+）与 `ANDROID_HOME`（Android SDK 36）：

```sh
cd android
./gradlew check :app:assembleDebug
```

跨语言 Node ↔ JVM 互通测试（需通过 `-Dcodekiln.interop.fixture=<path>` 传入临时 Node Host fixture）：

```sh
./gradlew :kit:interopTest -Dcodekiln.interop.fixture=/path/to/fixture.json
```
