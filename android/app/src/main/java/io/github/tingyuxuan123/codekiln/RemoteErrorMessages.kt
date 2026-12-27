package io.github.tingyuxuan123.codekiln

/**
 * 将桌面端协议与底层连接返回的英文错误码/报错翻译成普通用户能看懂、知道怎么处理的中文提示。
 */
internal fun friendlyRemoteError(raw: String?, fallback: String = "操作失败，请稍后重试"): String {
    val msg = raw?.trim().orEmpty()
    if (msg.isEmpty()) return fallback
    return when {
        msg == "Invalid or expired pairing link" ->
            "配对链接无效或已过期，请在电脑端重新生成后再试。"

        msg.contains("Operate scope required", ignoreCase = true) ||
            msg.contains("Upload forbidden", ignoreCase = true) ->
            "当前手机是「仅查看」权限，无法发消息或操作。请在电脑 CodeKiln「设置 → 设备」把本手机切为「可操作」。"

        msg.contains("Unknown RPC method", ignoreCase = true) ||
            msg.contains("File upload unavailable", ignoreCase = true) ->
            "当前电脑端版本暂不支持此操作，请先更新电脑端 CodeKiln。"

        msg.contains("Project not enabled", ignoreCase = true) ->
            "该项目已不可用或未开放给手机端，请切换其他项目。"

        msg.contains("Model not enabled", ignoreCase = true) ->
            "该模型当前不可用，请在下方切换其他模型后再试。"

        msg.contains("Session not found", ignoreCase = true) ->
            "该会话已不存在或已在电脑端删除。"

        msg.contains("Session snapshot unavailable", ignoreCase = true) ->
            "暂时读取不到会话内容，请确认电脑端 CodeKiln 正在运行。"

        msg.contains("File access unavailable", ignoreCase = true) ||
            msg.contains("Image access unavailable", ignoreCase = true) ->
            "暂时无法访问该文件，请确认电脑端项目目录仍可访问。"

        msg.contains("conversation authority changed", ignoreCase = true) ->
            "电脑端会话状态刚发生变化。草稿已保留，请在同一会话中重试。"

        msg.contains("authorization changed", ignoreCase = true) ->
            "电脑端目录或权限刚发生变化，请重新刷新后再试。"

        msg.contains("too large", ignoreCase = true) ||
            msg.contains("Upload limit", ignoreCase = true) ->
            "文件体积超出传输上限（单文件最大 20 MiB）。"

        msg.contains("Empty message", ignoreCase = true) ->
            "消息内容不能为空。"

        msg.contains("Queued message not found", ignoreCase = true) ->
            "这条排队消息已发送或被移除了。"

        msg.contains("Desktop did not accept command", ignoreCase = true) ->
            "电脑端未接受此次操作，请稍后再试。"

        msg.contains("Service unavailable", ignoreCase = true) ->
            "电脑端服务暂未就绪，请稍后再试。"

        msg.contains("Timed out", ignoreCase = true) ||
            msg.contains("timeout", ignoreCase = true) ->
            "连接电脑超时，请检查网络或电脑是否休眠。"

        msg.contains("Not connected", ignoreCase = true) ||
            msg.contains("Connection closed", ignoreCase = true) ->
            "与电脑的连接已断开，正在尝试重连。"

        else -> msg
    }
}
