package io.github.tingyuxuan123.codekiln.ui.newtask

import io.codekiln.kit.ThinkingLevel
import io.github.tingyuxuan123.codekiln.ComputerUi

internal data class NewTaskDefaults(
    val hostId: String = "",
    val projectId: String = "",
    val providerId: String = "",
    val modelId: String = "",
    val reasoning: Boolean = true,
    val thinking: ThinkingLevel = ThinkingLevel.MEDIUM,
)

internal data class ResolvedNewTaskSelection(
    val hostId: String,
    val projectId: String,
    val providerId: String,
    val modelId: String,
    val reasoning: Boolean,
    val thinking: ThinkingLevel,
)

/**
 * 解析新建会话时的默认「电脑 + 项目 + 模型」：
 * 1. 优先响应显式传入（如从「项目」页点某项目 `+`）；
 * 2. 其次复用上次记住的偏好；
 * 3. 若原电脑离线、原项目归档/SSH、或原模型已不可用，安全回退到首个可用项。
 */
internal fun resolveNewTaskSelection(
    computers: List<ComputerUi>,
    defaults: NewTaskDefaults,
    preselectHostId: String?,
    preselectProjectId: String?,
): ResolvedNewTaskSelection? {
    val online = computers.filter { it.connection.status == "online" }
    if (online.isEmpty()) return null

    val targetHost = online.find { it.id == preselectHostId }
        ?: online.find { it.id == defaults.hostId && it.catalog.projects.any { p -> !p.archived && p.kind != "ssh" } }
        ?: online.firstOrNull { it.catalog.projects.any { p -> !p.archived && p.kind != "ssh" } }
        ?: online.first()

    val selectableProjects = targetHost.catalog.projects.filter { !it.archived && it.kind != "ssh" }
    val targetProject = selectableProjects.find { it.id == preselectProjectId }
        ?: selectableProjects.find { it.id == defaults.projectId }
        ?: selectableProjects.firstOrNull()

    val providers = targetHost.catalog.providers
    val targetProvider = providers.find { it.id == defaults.providerId && it.models.isNotEmpty() }
        ?: providers.firstOrNull { it.models.isNotEmpty() }
        ?: providers.firstOrNull()

    val targetModel = targetProvider?.models?.find { it.id == defaults.modelId }
        ?: targetProvider?.models?.firstOrNull()

    return ResolvedNewTaskSelection(
        hostId = targetHost.id,
        projectId = targetProject?.id.orEmpty(),
        providerId = targetProvider?.id.orEmpty(),
        modelId = targetModel?.id.orEmpty(),
        reasoning = defaults.reasoning,
        thinking = defaults.thinking,
    )
}
