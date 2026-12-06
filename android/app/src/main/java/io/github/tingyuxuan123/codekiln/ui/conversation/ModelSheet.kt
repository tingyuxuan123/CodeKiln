package io.github.tingyuxuan123.codekiln.ui.conversation

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import io.codekiln.kit.Catalog
import io.codekiln.kit.ThinkingLevel
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.common.EnsoChip
import io.github.tingyuxuan123.codekiln.ui.common.PrimaryButton
import io.github.tingyuxuan123.codekiln.ui.common.SectionLabel
import io.github.tingyuxuan123.codekiln.ui.ensoText

private val levels = listOf(
    ThinkingLevel.LOW,
    ThinkingLevel.MEDIUM,
    ThinkingLevel.HIGH,
    ThinkingLevel.XHIGH,
)

/** 模型服务 / 模型 / 思考开关与深度；提交后由调用方发 sessions.setConfig。 */
@Composable
internal fun ModelSheetContent(
    catalog: Catalog,
    initialProvider: String?,
    initialModel: String?,
    initialReasoning: Boolean,
    initialThinking: String,
    onSave: (providerId: String, modelId: String, reasoning: Boolean, thinking: ThinkingLevel) -> Unit,
) {
    var providerId by remember {
        mutableStateOf(initialProvider?.takeIf { id -> catalog.providers.any { it.id == id } } ?: catalog.providers.firstOrNull()?.id.orEmpty())
    }
    var modelId by remember(providerId) {
        mutableStateOf(
            initialModel?.takeIf { id -> catalog.providers.find { it.id == providerId }?.models?.any { it.id == id } == true }
                ?: catalog.providers.find { it.id == providerId }?.models?.firstOrNull()?.id.orEmpty(),
        )
    }
    var reasoning by remember { mutableStateOf(initialReasoning) }
    var thinking by remember { mutableStateOf(ThinkingLevel.entries.find { it.wire == initialThinking } ?: ThinkingLevel.MEDIUM) }
    val models = catalog.providers.find { it.id == providerId }?.models.orEmpty()

    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).verticalScroll(rememberScrollState())) {
        SectionLabel("模型服务")
        Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            catalog.providers.forEach { provider ->
                EnsoChip(provider.name, provider.id == providerId, { providerId = provider.id })
            }
        }
        SectionLabel("模型", Modifier.padding(top = 14.dp))
        Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            models.forEach { model ->
                EnsoChip(model.label, model.id == modelId, { modelId = model.id })
            }
        }
        Row(Modifier.padding(top = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("启用思考", style = ensoText(15, 21), color = Enso.colors.ink, modifier = Modifier.weight(1f))
            Box(
                Modifier
                    .size(width = 46.dp, height = 26.dp)
                    .clip(Enso.pillShape)
                    .background(if (reasoning) Enso.colors.pill else Enso.colors.card2)
                    .clickable { reasoning = !reasoning },
            ) {
                Box(
                    Modifier
                        .padding(3.dp)
                        .align(if (reasoning) Alignment.CenterEnd else Alignment.CenterStart)
                        .size(20.dp)
                        .clip(Enso.pillShape)
                        .background(if (reasoning) Enso.colors.pillInk else Enso.colors.faint),
                )
            }
        }
        if (reasoning) {
            SectionLabel("思考深度", Modifier.padding(top = 14.dp))
            Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                levels.forEach { level -> EnsoChip(level.wire, thinking == level, { thinking = level }) }
            }
        }
        PrimaryButton(
            "确认",
            enabled = providerId.isNotEmpty() && modelId.isNotEmpty(),
            onClick = { onSave(providerId, modelId, reasoning, thinking) },
            modifier = Modifier.fillMaxWidth().padding(top = 20.dp, bottom = 12.dp),
        )
    }
}
