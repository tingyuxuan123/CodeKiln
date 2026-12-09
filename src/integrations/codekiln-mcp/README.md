# 用 Antigravity 调度 CodeKiln：本机试用

Antigravity 通过 stdio 启动适配器，适配器只连接本机 CodeKiln 的现有配对 Host。不启动网页桥、不新增监听端口，也不要求安装 `agy-cli-bridge`。运行中的 CodeKiln 必须包含本次 Remote Host 更新；试用时可运行当前代码的 `pnpm dev`。

## 已配对：更新一次即可

用当前版本重启 CodeKiln，确认「允许子代理指定模型」已打开且有已启用的可用条目。已有配对和项目授权可继续使用，旧配对文件里的固定模型不再用于派发。

```sh
pnpm codekiln:mcp:build
node temp/codekiln-mcp/bridge.mjs config
```

把输出合入 Antigravity 的 `mcpServers.codekiln`，保留原有其他服务，再重启该 MCP 服务。配置把派发工具设为前台等待，允许最长 600 秒；如果你原来使用 `enabledTools` 或 `disabledTools`，请确保没有屏蔽 `codekiln_list_models`、`codekiln_run_tests`、`codekiln_task_status` 和 `codekiln_cancel_task`。无需重新配对。

## 配对一次

1. 在运行中的 CodeKiln 打开要试的**本机项目**，确认至少一个模型可用。建议先用一份临时项目。
2. 在 CodeKiln 的手机配对面板启用**直连**，生成并复制新的配对码。使用原有配对服务，不需要中继；已有直连服务本身可能接受局域网配对，适配器只走本机回环。
3. 仓库根目录运行：

   ```sh
   pnpm codekiln:mcp:build
   node temp/codekiln-mcp/bridge.mjs pair
   ```

4. 将配对码粘贴到终端，核对两边显示的核验码后，在 CodeKiln 确认名为 `CodeKiln MCP` 的设备。终端会让你选择**可派发任务的项目**（输入 `all` 允许全部本机项目，或逗号分隔的编号如 `1,2`）；选完后在 CodeKiln 将该设备设为「可操作」，并开启「允许子代理指定模型」。适配器不会替你配对确认或提升权限。
5. 在 Antigravity 的 **Customizations → Installed → MCP Servers** 找到配置文件位置。把终端打印的 `mcpServers.codekiln` 条目合入原有 `mcp_config.json`，保留其他服务，然后启用或重启这个服务。打印的配置不含配对密钥。

## 试一个任务

在 Antigravity 说：「用 CodeKiln 跑当前项目的测试。按子代理模型预设的用途选一个，等它跑完再告诉我结果。」Antigravity 先用 `codekiln_list_models` 取得候选，选择 `presetId` 并传为 `modelPresetId`。候选由 CodeKiln 当前设置决定；同一个模型的不同描述和推理档位是不同预设。关闭开关、禁用条目或模型失效之后，下一次派发不能再选它。

- `codekiln_run_tests` 默认在**同一次 MCP 调用**中回传结果。支持进度通知的客户端还能看到任务 ID 和等待状态。`finished` 只表示会话给出了报告，不代表测试通过。
- `waiting-for-user` 请回 CodeKiln 处理审批或问题。等待超过桥的 8 分钟预算会返回 `waitTimedOut: true` 和已有任务 ID，**不重发任务**。只有明确传 `wait: false` 才在接收后立即返回。
- `codekiln_task_status` 和 `codekiln_cancel_task` 是备用工具；`cancel-requested` 需要继续查询来确认是否停止。取消 MCP 调用只停止等待；要停止执行，使用 CodeKiln 的停止按钮或取消工具。
- 只能查询或取消当前适配器进程创建的测试任务。退出/重启 MCP 不会停止 CodeKiln 中的任务；若丢失任务 ID，请在 CodeKiln 会话里查看或停止，不要直接重发。
- 不接受磁盘路径、命令、任意模型 ID 或推理参数。多项目时仍按 MCP 工作区目录名匹配，也可传 `project`（项目名、别名或已授权的 `projectId`）；找不到或重名时直接拒绝。固定测试指令由 CodeKiln 按现有工具审批和权限执行，不是沙箱。最终摘要会交给 Antigravity，先不要拿有敏感数据的项目试。

这是一次工具调用中的任务和结果往返，不是允许 CodeKiln 在 Antigravity 已结束的对话里主动开启新一轮。CodeKiln 需要保持运行。只有直连端口或项目授权范围变化时才需要重新配对：先撤销旧设备，移开本机的 `~/.config/codekiln-mcp/connection.json`，再运行 `pair`。改模型预设不用重新配对。
