package io.github.tingyuxuan123.codekiln.storage

import android.content.Context
import io.codekiln.kit.ThinkingLevel
import io.github.tingyuxuan123.codekiln.ui.newtask.NewTaskDefaults

/** 手机端本地偏好：主题模式、新建会话默认记忆、通知与阅读开关。只影响本机，不改桌面设置。 */
class AppPrefsStore(context: Context) {
    private val prefs = context.getSharedPreferences("codekiln.mobile.prefs", Context.MODE_PRIVATE)

    var theme: String
        get() = prefs.getString(KEY_THEME, THEME_SYSTEM) ?: THEME_SYSTEM
        set(value) {
            prefs.edit().putString(KEY_THEME, value.takeIf { it in THEMES } ?: THEME_SYSTEM).apply()
        }

    var compactReadOnlyTools: Boolean
        get() = prefs.getBoolean(KEY_COMPACT_TOOLS, true)
        set(value) = prefs.edit().putBoolean(KEY_COMPACT_TOOLS, value).apply()

    var expandLiveReasoning: Boolean
        get() = prefs.getBoolean(KEY_LIVE_REASONING, true)
        set(value) = prefs.edit().putBoolean(KEY_LIVE_REASONING, value).apply()

    var notifyEnabled: Boolean
        get() = prefs.getBoolean(KEY_NOTIFY_ENABLED, true)
        set(value) = prefs.edit().putBoolean(KEY_NOTIFY_ENABLED, value).apply()

    var notifyMode: String
        get() = prefs.getString(KEY_NOTIFY_MODE, NOTIFY_ATTENTION) ?: NOTIFY_ATTENTION
        set(value) {
            prefs.edit().putString(KEY_NOTIFY_MODE, value.takeIf { it in NOTIFY_MODES } ?: NOTIFY_ATTENTION).apply()
        }

    internal var newTaskDefaults: NewTaskDefaults
        get() = NewTaskDefaults(
            hostId = prefs.getString(KEY_LAST_HOST, "").orEmpty(),
            projectId = prefs.getString(KEY_LAST_PROJECT, "").orEmpty(),
            providerId = prefs.getString(KEY_LAST_PROVIDER, "").orEmpty(),
            modelId = prefs.getString(KEY_LAST_MODEL, "").orEmpty(),
            reasoning = prefs.getBoolean(KEY_LAST_REASONING, true),
            thinking = ThinkingLevel.entries.find { it.wire == prefs.getString(KEY_LAST_THINKING, "medium") } ?: ThinkingLevel.MEDIUM,
        )
        set(value) {
            prefs.edit()
                .putString(KEY_LAST_HOST, value.hostId)
                .putString(KEY_LAST_PROJECT, value.projectId)
                .putString(KEY_LAST_PROVIDER, value.providerId)
                .putString(KEY_LAST_MODEL, value.modelId)
                .putBoolean(KEY_LAST_REASONING, value.reasoning)
                .putString(KEY_LAST_THINKING, value.thinking.wire)
                .apply()
        }

    companion object {
        const val THEME_SYSTEM = "system"
        const val THEME_DESKTOP = "desktop"
        const val THEME_LIGHT = "light"
        const val THEME_DARK = "dark"
        val THEMES = setOf(THEME_SYSTEM, THEME_DESKTOP, THEME_LIGHT, THEME_DARK)

        const val NOTIFY_ATTENTION = "attention"
        const val NOTIFY_ALL = "all"
        val NOTIFY_MODES = setOf(NOTIFY_ATTENTION, NOTIFY_ALL)

        private const val KEY_THEME = "theme"
        private const val KEY_COMPACT_TOOLS = "compactReadOnlyTools"
        private const val KEY_LIVE_REASONING = "expandLiveReasoning"
        private const val KEY_NOTIFY_ENABLED = "notifyEnabled"
        private const val KEY_NOTIFY_MODE = "notifyMode"
        private const val KEY_LAST_HOST = "lastHostId"
        private const val KEY_LAST_PROJECT = "lastProjectId"
        private const val KEY_LAST_PROVIDER = "lastProviderId"
        private const val KEY_LAST_MODEL = "lastModelId"
        private const val KEY_LAST_REASONING = "lastReasoning"
        private const val KEY_LAST_THINKING = "lastThinking"

        /** 跟随桌面时读 Catalog 上的展平字段（catalog.ts 的 `...appearance`）。 */
        fun resolveDark(mode: String, desktopTheme: String?, systemDark: Boolean): Boolean = when (mode) {
            THEME_LIGHT -> false
            THEME_DARK -> true
            THEME_DESKTOP -> when (desktopTheme) {
                "light" -> false
                "dark" -> true
                else -> systemDark
            }
            else -> systemDark
        }
    }
}
