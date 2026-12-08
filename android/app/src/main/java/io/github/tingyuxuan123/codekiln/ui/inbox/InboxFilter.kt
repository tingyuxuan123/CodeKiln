package io.github.tingyuxuan123.codekiln.ui.inbox

import io.codekiln.kit.CatalogSession
import io.github.tingyuxuan123.codekiln.ComputerUi

/** 收件箱筛选芯片；与设计稿一致：全部 / 需要关注 / 运行中 / 按项目 */
enum class InboxFilter { ALL, ATTENTION, RUNNING, PROJECT }

/** 分组标题：待你处理 / 运行中 / 空闲；按项目时是 PROJECT。 */
enum class InboxSection { ATTENTION, RUNNING, RESTING, PROJECT }

data class SessionGroup(val kind: InboxSection, val host: ComputerUi, val sessions: List<CatalogSession>, val projectName: String = "")

data class InboxCounts(val attention: Int, val running: Int)

private val ComputerUi.archivedProjects get() = catalog.projects.filter { it.archived }.map { it.id }.toSet()

private fun ComputerUi.visible(): List<CatalogSession> {
    val archived = archivedProjects
    return catalog.sessions.filter { !it.archived && it.projectId !in archived }
}

private fun CatalogSession.matches(search: String, hostName: String): Boolean {
    if (search.isBlank()) return true
    return "$hostName $title $projectName".contains(search.trim(), ignoreCase = true)
}

private fun CatalogSession.isAttention() = pendingApprovals + pendingAsks > 0

private fun List<CatalogSession>.sortedForInbox() =
    sortedWith(compareByDescending<CatalogSession> { it.pinned }.thenByDescending { it.updatedAt })

/**
 * 分诊顺序：待你处理 → 运行中 → 空闲。按项目视图里每个项目一组。
 * 归档会话与归档项目下的会话一律不出现。
 */
fun inboxSections(computers: List<ComputerUi>, filter: InboxFilter, search: String): List<SessionGroup> {
    val pairs = computers.flatMap { host ->
        host.visible().filter { it.matches(search, host.name) }.map { host to it }
    }
    val attention = pairs.filter { (_, s) -> s.isAttention() }
    val running = pairs.filter { (_, s) -> !s.isAttention() && s.status == "running" }
    val resting = pairs.filter { (_, s) -> !s.isAttention() && s.status != "running" }

    fun grouped(items: List<Pair<ComputerUi, CatalogSession>>, kind: InboxSection) =
        // Hashing the ComputerUi itself traverses its entire catalog for every session.
        items.groupBy { it.first.id }.values.map { rows ->
            SessionGroup(kind, rows.first().first, rows.map { it.second }.sortedForInbox())
        }

    return when (filter) {
        InboxFilter.ALL -> grouped(attention, InboxSection.ATTENTION) +
            grouped(running, InboxSection.RUNNING) + grouped(resting, InboxSection.RESTING)
        InboxFilter.ATTENTION -> grouped(attention, InboxSection.ATTENTION)
        InboxFilter.RUNNING -> grouped(running, InboxSection.RUNNING)
        InboxFilter.PROJECT -> pairs
            .groupBy { it.second.projectName }
            .toSortedMap()
            .map { (project, rows) ->
                SessionGroup(InboxSection.PROJECT, rows.first().first, rows.map { it.second }.sortedForInbox(), project)
            }
    }
}

fun inboxCounts(computers: List<ComputerUi>): InboxCounts {
    val sessions = computers.flatMap { it.visible() }
    return InboxCounts(
        attention = sessions.count { it.isAttention() },
        running = sessions.count { !it.isAttention() && it.status == "running" },
    )
}

/** 「84k / 200k · 42%」；桌面没给 window 时只显示已用量。 */
fun contextLabel(session: CatalogSession): String? {
    val context = session.context ?: return null
    val used = tokens(context.used)
    val window = context.window ?: return used
    if (window <= 0) return used
    // 手机胶囊放不下三段：用量 + 占用比例就够，总量留给上下文面板。
    return "$used / ${tokens(window)} · ${(context.used * 100 / window).toInt()}%"
}

fun tokens(value: Long): String = when {
    value >= 1_000_000 -> trimZero(value / 1_000_000.0) + "M"
    // 手机上一枚胶囊只留三位有效数字：84k 比 84.2k 好读，1.2k 仍保留一位小数。
    value >= 10_000 -> "${value / 1_000}k"
    value >= 1_000 -> trimZero(value / 1_000.0) + "k"
    else -> value.toString()
}

private fun trimZero(value: Double): String {
    val tenths = Math.round(value * 10) / 10.0
    return if (tenths % 1.0 == 0.0) tenths.toInt().toString() else tenths.toString()
}

/** 相对活跃时间；0 表示桌面没给时间，返回空串让调用方省略。 */
fun relativeTime(updatedAt: Long, now: Long): String {
    if (updatedAt <= 0) return ""
    val minutes = (now - updatedAt).coerceAtLeast(0) / 60_000
    return when {
        minutes < 1 -> "刚刚"
        minutes < 60 -> "$minutes 分钟前"
        minutes < 24 * 60 -> "${minutes / 60} 小时前"
        minutes < 48 * 60 -> "昨天"
        else -> "${minutes / (24 * 60)} 天前"
    }
}
