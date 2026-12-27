package io.github.tingyuxuan123.codekiln.ui.newtask

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.codekiln.kit.CatalogProject
import io.codekiln.kit.CatalogProvider
import io.codekiln.kit.FileUpload
import io.codekiln.kit.ImageUpload
import io.codekiln.kit.ThinkingLevel
import io.github.tingyuxuan123.codekiln.ComputerUi
import io.github.tingyuxuan123.codekiln.RemoteUiState
import io.github.tingyuxuan123.codekiln.NewConversationDraft
import io.github.tingyuxuan123.codekiln.NewConversationTarget
import io.github.tingyuxuan123.codekiln.NewConversationState
import io.github.tingyuxuan123.codekiln.NewConversationPhase
import io.github.tingyuxuan123.codekiln.R
import io.github.tingyuxuan123.codekiln.friendlyRemoteError
import io.github.tingyuxuan123.codekiln.ui.Enso
import io.github.tingyuxuan123.codekiln.ui.EnsoIcon
import io.github.tingyuxuan123.codekiln.ui.Glyph
import io.github.tingyuxuan123.codekiln.ui.common.EnsoChip
import io.github.tingyuxuan123.codekiln.ui.common.GlyphButton
import io.github.tingyuxuan123.codekiln.ui.common.PrimaryButton
import io.github.tingyuxuan123.codekiln.ui.common.SecondaryButton
import io.github.tingyuxuan123.codekiln.ui.common.SectionLabel
import io.github.tingyuxuan123.codekiln.ui.common.ensoCard
import io.github.tingyuxuan123.codekiln.ui.conversation.ComposerBar
import io.github.tingyuxuan123.codekiln.ui.computers.ConfirmDialog
import io.github.tingyuxuan123.codekiln.ui.ensoText

private enum class PickerSheet { NONE, PROJECT, MODEL }

private val quickPrompts = listOf(
    "/review 审查未提交改动" to "/review 请帮我审查当前分支未提交的改动，重点看边界条件",
    "/test 跑测试并修失败" to "/test 运行测试套件并定位修复失败用例",
    "梳理当前模块结构" to "简要梳理这个项目的核心目录和入口调用链",
)

private val thinkingChoices = listOf(
    null to "关闭",
    ThinkingLevel.LOW to "低",
    ThinkingLevel.MEDIUM to "中",
    ThinkingLevel.HIGH to "高",
)

/**
 * 06/07 · 新建会话（零前置表单，打开直接开聊）：
 * - 自动带入上次记住（或从项目页传入）的「电脑 + 项目 + 模型 + 思考」；
 * - 顶栏与输入区上方挂轻量切换胶囊，需要换项目/电脑或模型时点开统一 BottomSheet；
 * - 直接复用统一 ComposerBar，支持发送文字与图片。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NewTaskScreen(
    state: RemoteUiState,
    defaults: NewTaskDefaults,
    preselectHostId: String?,
    preselectProjectId: String?,
    onBack: () -> Unit,
    onSaveDefaults: (NewTaskDefaults) -> Unit,
    onFatal: (String) -> Unit,
    onDraft: (String, NewConversationDraft) -> Unit,
    onHostChanged: (String) -> Unit,
    onEditRejected: (String) -> Unit,
    onStartDifferent: (String) -> Boolean,
    onRemoveArchive: (String, String) -> Unit,
    onCopyDraft: (String) -> Unit,
    onInspect: (String, NewConversationState) -> Unit,
    onCreate: (String) -> Unit,
) {
    val onlineHosts = state.computers.filter { it.connection.status == "online" }
    val resolved = remember(onlineHosts, defaults, preselectHostId, preselectProjectId) {
        resolveNewTaskSelection(state.computers, defaults, preselectHostId, preselectProjectId)
    }

    var hostId by remember { mutableStateOf(preselectHostId ?: defaults.hostId.takeIf { state.newConversations.containsKey(it) } ?: resolved?.hostId.orEmpty()) }
    val operation = state.newConversations[hostId]
    val saved = operation?.draft
    val locked = operation?.locked == true
    val keepProject = locked || (saved != null &&
        (saved.text.isNotBlank() || saved.images.isNotEmpty() || saved.files.isNotEmpty()))
    var projectId by remember(hostId) {
        // Opening the screen alone creates a blank draft; it must not override another project's +.
        val explicit = preselectProjectId?.takeIf { hostId == preselectHostId && !keepProject }
        mutableStateOf(explicit ?: saved?.target?.projectId ?: resolved?.projectId.orEmpty())
    }
    var providerId by remember(hostId) { mutableStateOf(saved?.target?.providerId ?: resolved?.providerId.orEmpty()) }
    var modelId by remember(hostId) { mutableStateOf(saved?.target?.modelId ?: resolved?.modelId.orEmpty()) }
    var reasoning by remember(hostId) { mutableStateOf(saved?.target?.reasoning ?: resolved?.reasoning ?: true) }
    var thinking by remember(hostId) { mutableStateOf(saved?.target?.thinking ?: resolved?.thinking ?: ThinkingLevel.MEDIUM) }

    val draft = saved?.text.orEmpty()
    val images = saved?.images.orEmpty()
    val files = saved?.files.orEmpty()
    var sheet by remember { mutableStateOf(PickerSheet.NONE) }
    var projectQuery by remember { mutableStateOf("") }
    var confirmDifferent by remember(hostId) { mutableStateOf(false) }
    var removeArchiveToken by remember(hostId) { mutableStateOf<String?>(null) }
    var showArchives by remember(hostId) { mutableStateOf(false) }
    BackHandler(enabled = confirmDifferent || removeArchiveToken != null) { confirmDifferent = false; removeArchiveToken = null }

    val activeHost: ComputerUi? = state.computers.find { it.id == hostId }
    val selectableProjects = activeHost?.catalog?.projects?.filter { !it.archived && it.kind != "ssh" }.orEmpty()
    val activeProject: CatalogProject? = selectableProjects.find { it.id == projectId } ?: if (keepProject) null else selectableProjects.firstOrNull()
    val missingDraftProject = keepProject && !locked && activeProject == null
    val providers = activeHost?.catalog?.providers.orEmpty()
    val activeProvider: CatalogProvider? = providers.find { it.id == providerId } ?: if (locked) null else providers.firstOrNull()
    val activeModel = activeProvider?.models?.find { it.id == modelId } ?: if (locked) null else activeProvider?.models?.firstOrNull()
    val displayProject = activeProject?.name ?: activeHost?.catalog?.projects?.find { it.id == projectId }?.name ?: saved?.target?.projectId
    val displayModel = activeModel?.label ?: saved?.target?.modelId

    val target = if (locked) saved?.target else if (activeHost != null && activeProject != null && activeProvider != null && activeModel != null)
        NewConversationTarget(activeHost.id, activeProject.id, activeProvider.id, activeModel.id, reasoning, thinking) else saved?.target
    fun edit(text: String = draft, nextImages: List<ImageUpload> = images, nextFiles: List<FileUpload> = files) {
        if (!locked && target != null) onDraft(hostId, NewConversationDraft(target, text, nextImages, nextFiles))
    }
    LaunchedEffect(hostId, resolved) {
        if (hostId.isEmpty() && resolved != null) hostId = resolved.hostId
        onHostChanged(hostId)
    }
    LaunchedEffect(target) { if (!locked && target != null) onDraft(hostId, NewConversationDraft(target, draft, images, files)) }

    fun persistCurrent() {
        if (activeHost != null && activeProject != null && activeProvider != null && activeModel != null) {
            onSaveDefaults(
                NewTaskDefaults(
                    hostId = activeHost.id,
                    projectId = activeProject.id,
                    providerId = activeProvider.id,
                    modelId = activeModel.id,
                    reasoning = reasoning,
                    thinking = thinking,
                ),
            )
        }
    }

    val canCreate = !locked && activeHost?.connection?.status == "online" && activeProject != null && target != null

    Column(Modifier.fillMaxSize().background(Enso.colors.page).navigationBarsPadding().imePadding()) {
        // 顶栏：可点击的项目/电脑切换器
        Row(
            Modifier.fillMaxWidth().padding(start = 4.dp, end = 12.dp, top = 8.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            GlyphButton(EnsoIcon.Back, "返回", onBack)
            if (activeHost != null && displayProject != null) {
                Column(
                    Modifier
                        .weight(1f)
                        .clip(Enso.controlRadius)
                        .clickable { sheet = PickerSheet.PROJECT }
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            displayProject,
                            style = ensoText(17, 22, FontWeight.SemiBold),
                            color = Enso.colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        Glyph(EnsoIcon.Down, Modifier.size(16.dp).padding(start = 4.dp), Enso.colors.dim)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 2.dp)) {
                        Box(Modifier.size(6.dp).clip(CircleShape).background(Enso.colors.green))
                        Text(
                            if (onlineHosts.size > 1) "${activeHost.name} · 自动记住上次" else "自动记住上次项目",
                            style = ensoText(12, 16),
                            color = Enso.colors.dim,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(start = 6.dp),
                        )
                    }
                }
            } else {
                Text(
                    "新建会话",
                    style = ensoText(18, 22, FontWeight.SemiBold),
                    color = Enso.colors.ink,
                    modifier = Modifier.weight(1f).padding(start = 4.dp),
                )
            }
        }

        // 中部空白对话引导区
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.Center,
        ) {
            val archives = state.newConversationArchives[hostId].orEmpty()
            if (archives.isNotEmpty()) {
                SecondaryButton(stringResource(R.string.new_conversation_saved_attempts, archives.size), { showArchives = !showArchives }, Modifier.padding(bottom = 12.dp))
                if (showArchives) archives.asReversed().forEach { archived ->
                    Column(Modifier.fillMaxWidth().padding(bottom = 16.dp)) {
                        Text(archived.draft.target.projectId + " · " + archived.draft.target.modelId, style = ensoText(12, 18, FontWeight.Medium), color = Enso.colors.ink)
                        Text(stringResource(when (archived.phase) {
                            NewConversationPhase.UNKNOWN -> R.string.new_conversation_unknown
                            NewConversationPhase.ACCEPTED -> R.string.new_conversation_accepted
                            NewConversationPhase.STOPPED -> R.string.new_conversation_stopped
                            else -> R.string.new_conversation_rejected
                        }), style = ensoText(12, 18), color = Enso.colors.dim)
                        Text(archived.draft.text, style = ensoText(13, 20), color = Enso.colors.ink2, maxLines = 5, overflow = TextOverflow.Ellipsis)
                        Text(stringResource(R.string.new_conversation_saved_attachments, archived.draft.images.size, archived.draft.files.joinToString { it.name }), style = ensoText(12, 18), color = Enso.colors.dim)
                        Column(Modifier.padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            SecondaryButton(stringResource(R.string.new_conversation_copy), { onCopyDraft(archived.draft.text) })
                            SecondaryButton(stringResource(R.string.new_conversation_inspect), { onInspect(hostId, archived) }, enabled = activeHost?.connection?.status == "online")
                            SecondaryButton(stringResource(R.string.new_conversation_remove), { removeArchiveToken = archived.token })
                        }
                    }
                }
            }
            if (onlineHosts.isEmpty() || activeProject == null) {
                Column(Modifier.fillMaxWidth().ensoCard().padding(20.dp)) {
                    Text(
                        when {
                            onlineHosts.isEmpty() -> "没有在线的电脑"
                            missingDraftProject -> "草稿所在的项目已不可用"
                            else -> "暂无可新建会话的本地项目"
                        },
                        style = ensoText(16, 22, FontWeight.SemiBold),
                        color = Enso.colors.ink,
                    )
                    Text(
                        when {
                            onlineHosts.isEmpty() -> "请先在「设置 → 我的电脑」把一台电脑重新连上，或配对新电脑。"
                            missingDraftProject -> "草稿和附件已保留。请恢复原项目，或点「切换项目 / 电脑」选择其他项目后再发送。"
                            else -> "当前在线电脑仅含归档或 SSH 项目，请在桌面端打开本地项目后再试。"
                        },
                        style = ensoText(13, 20),
                        color = Enso.colors.dim,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                }
            } else {
                Text(
                    "现在想在 ${activeProject.name} 做什么？",
                    style = ensoText(23, 30, FontWeight.SemiBold),
                    color = Enso.colors.ink,
                )
                Text(
                    "直接输入指令即可在 ${activeHost?.name.orEmpty()} 启动会话；无需每次重选电脑与模型。",
                    style = ensoText(14, 21),
                    color = Enso.colors.dim,
                    modifier = Modifier.padding(top = 6.dp),
                )

                Spacer(Modifier.height(22.dp))
                SectionLabel("快捷指令")
                Spacer(Modifier.height(8.dp))
                quickPrompts.forEach { (label, prompt) ->
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .padding(bottom = 8.dp)
                            .ensoCard()
                            .clickable(enabled = !locked) { edit(text = prompt) }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Glyph(EnsoIcon.Sparkles, Modifier.size(16.dp), Enso.colors.dim)
                        Text(
                            label,
                            style = ensoText(14, 20),
                            color = Enso.colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f).padding(horizontal = 10.dp),
                        )
                        Glyph(EnsoIcon.Right, Modifier.size(15.dp), Enso.colors.faint)
                    }
                }
            }
        }

        // 输入区上方：轻量模型与项目切换胶囊
        if (activeHost != null && displayProject != null && displayModel != null) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 12.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val thinkText = if (!reasoning) "不思考" else "思考 ${thinkingChoices.find { it.first == thinking }?.second ?: thinking.wire}"
                Row(
                    Modifier
                        .height(32.dp)
                        .clip(Enso.pillShape)
                        .background(Enso.colors.card)
                        .border(1.dp, Enso.colors.line, Enso.pillShape)
                        .clickable(enabled = !locked) { sheet = PickerSheet.MODEL }
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Glyph(EnsoIcon.Cpu, Modifier.size(14.dp), Enso.colors.dim)
                    Text(
                        "$displayModel · $thinkText",
                        style = ensoText(12, 16, FontWeight.Medium),
                        color = Enso.colors.ink,
                        maxLines = 1,
                        modifier = Modifier.padding(start = 6.dp),
                    )
                    Glyph(EnsoIcon.Down, Modifier.size(13.dp).padding(start = 4.dp), Enso.colors.faint)
                }

                Row(
                    Modifier
                        .height(32.dp)
                        .clip(Enso.pillShape)
                        .background(Enso.colors.card)
                        .border(1.dp, Enso.colors.line, Enso.pillShape)
                        .clickable { sheet = PickerSheet.PROJECT }
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Glyph(EnsoIcon.Laptop, Modifier.size(14.dp), Enso.colors.dim)
                    Text(
                        "切换项目 / 电脑",
                        style = ensoText(12, 16),
                        color = Enso.colors.ink2,
                        maxLines = 1,
                        modifier = Modifier.padding(start = 6.dp),
                    )
                }
            }
        }

        if (operation != null && operation.phase != NewConversationPhase.DRAFT) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp)) {
                Text(
                    stringResource(when (operation.phase) {
                        NewConversationPhase.CREATING -> R.string.new_conversation_creating
                        NewConversationPhase.UPLOADING -> R.string.new_conversation_uploading
                        NewConversationPhase.SENDING -> R.string.new_conversation_sending
                        NewConversationPhase.REJECTED -> R.string.new_conversation_rejected
                        NewConversationPhase.UNKNOWN -> R.string.new_conversation_unknown
                        else -> R.string.new_conversation_accepted
                    }),
                    style = ensoText(14, 21, FontWeight.Medium), color = Enso.colors.ink,
                )
                if (operation.phase == NewConversationPhase.UNKNOWN || operation.phase == NewConversationPhase.REJECTED) {
                    Text(
                        stringResource(if (operation.phase == NewConversationPhase.UNKNOWN) R.string.new_conversation_unknown_help else R.string.new_conversation_retry_help),
                        style = ensoText(12, 18), color = Enso.colors.dim, modifier = Modifier.padding(top = 4.dp),
                    )
                }
                if (operation.phase == NewConversationPhase.REJECTED && operation.error != null) {
                    Text(
                        if (LocalConfiguration.current.locales[0].language == "zh") friendlyRemoteError(operation.error) else operation.error,
                        style = ensoText(12, 18), color = Enso.colors.dim, modifier = Modifier.padding(top = 4.dp),
                    )
                }
                if (operation.phase == NewConversationPhase.REJECTED) {
                    PrimaryButton(stringResource(R.string.new_conversation_retry), { onCreate(hostId) }, Modifier.padding(top = 10.dp), enabled = activeHost?.connection?.status == "online")
                    if (operation.sessionId == null) SecondaryButton(stringResource(R.string.new_conversation_edit), { onEditRejected(hostId) }, Modifier.padding(top = 8.dp))
                } else if (operation.phase in setOf(NewConversationPhase.UNKNOWN, NewConversationPhase.ACCEPTED)) {
                    PrimaryButton(stringResource(R.string.new_conversation_inspect), { onInspect(hostId, operation) }, Modifier.padding(top = 10.dp), enabled = activeHost?.connection?.status == "online")
                }
                if (operation.phase in setOf(NewConversationPhase.UNKNOWN, NewConversationPhase.REJECTED)) {
                    SecondaryButton(stringResource(R.string.new_conversation_different), { confirmDifferent = true }, Modifier.padding(top = 8.dp))
                }
            }
        }

        ComposerBar(
            running = false,
            commands = emptyList(),
            draft = draft,
            onDraft = { edit(text = it) },
            images = images,
            onImages = { edit(nextImages = it) },
            files = files,
            onFiles = { edit(nextFiles = it) },
            enabled = canCreate,
            placeholder = activeProject?.let { "给 ${it.name} 下达首条指令…" } ?: "请先连接在线电脑",
            onSend = {
                if (canCreate) {
                    persistCurrent()
                    edit()
                    onCreate(hostId)
                }
            },
            onSteer = {},
            onEnqueue = {},
            onAbort = {},
            onFail = onFatal,
        )
    }

    // 统一 BottomSheet：切换项目与电脑 / 模型与思考
    if (sheet != PickerSheet.NONE && onlineHosts.isNotEmpty()) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { sheet = PickerSheet.NONE },
            sheetState = sheetState,
            containerColor = Enso.colors.card,
        ) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .heightIn(max = 560.dp)
                    .padding(horizontal = 16.dp)
                    .padding(bottom = 24.dp),
            ) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clip(Enso.pillShape)
                        .background(Enso.colors.card2)
                        .padding(4.dp),
                ) {
                    SheetTab("项目与电脑", sheet == PickerSheet.PROJECT, Modifier.weight(1f)) { sheet = PickerSheet.PROJECT }
                    SheetTab("模型与思考", sheet == PickerSheet.MODEL, Modifier.weight(1f)) { sheet = PickerSheet.MODEL }
                }
                Spacer(Modifier.height(14.dp))

                if (sheet == PickerSheet.PROJECT) {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .height(40.dp)
                            .clip(Enso.controlRadius)
                            .background(Enso.colors.page)
                            .border(1.dp, Enso.colors.line, Enso.controlRadius)
                            .padding(horizontal = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Glyph(EnsoIcon.Search, Modifier.size(16.dp), Enso.colors.faint)
                        Box(Modifier.weight(1f).padding(start = 8.dp)) {
                            if (projectQuery.isEmpty()) Text("搜索项目名或电脑", style = ensoText(14, 19), color = Enso.colors.faint)
                            BasicTextField(
                                value = projectQuery,
                                onValueChange = { projectQuery = it },
                                singleLine = true,
                                textStyle = ensoText(14, 19).copy(color = Enso.colors.ink),
                                cursorBrush = SolidColor(Enso.colors.ink),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }

                    Column(Modifier.weight(1f, fill = false).padding(top = 12.dp).verticalScroll(rememberScrollState())) {
                        onlineHosts.forEach { host ->
                            val items = host.catalog.projects.filter { p ->
                                !p.archived && p.kind != "ssh" &&
                                    (projectQuery.isBlank() ||
                                        p.name.contains(projectQuery.trim(), true) ||
                                        host.name.contains(projectQuery.trim(), true))
                            }
                            if (items.isNotEmpty()) {
                                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = 6.dp, top = 4.dp)) {
                                    Box(Modifier.size(6.dp).clip(CircleShape).background(Enso.colors.green))
                                    Text(host.name, style = ensoText(12, 16, FontWeight.Medium), color = Enso.colors.dim, modifier = Modifier.padding(start = 6.dp))
                                }
                                Column(
                                    Modifier
                                        .fillMaxWidth()
                                        .padding(bottom = 12.dp)
                                        .clip(Enso.cardRadius)
                                        .background(Enso.colors.page)
                                        .border(1.dp, Enso.colors.line, Enso.cardRadius)
                                        .padding(horizontal = 12.dp),
                                ) {
                                    items.forEachIndexed { idx, p ->
                                        val selected = host.id == activeHost?.id && p.id == activeProject?.id
                                        Row(
                                            Modifier
                                                .fillMaxWidth()
                                                .clickable {
                                                    if (host.id == hostId && locked) { sheet = PickerSheet.NONE; return@clickable }
                                                    onHostChanged(host.id)
                                                    hostId = host.id
                                                    projectId = p.id
                                                    if (host.catalog.providers.none { it.id == providerId }) {
                                                        val firstP = host.catalog.providers.firstOrNull()
                                                        providerId = firstP?.id.orEmpty()
                                                        modelId = firstP?.models?.firstOrNull()?.id.orEmpty()
                                                    }
                                                    onSaveDefaults(
                                                        NewTaskDefaults(
                                                            hostId = host.id,
                                                            projectId = p.id,
                                                            providerId = providerId,
                                                            modelId = modelId,
                                                            reasoning = reasoning,
                                                            thinking = thinking,
                                                        ),
                                                    )
                                                    sheet = PickerSheet.NONE
                                                }
                                                .padding(vertical = 11.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(p.name, style = ensoText(14, 20, FontWeight.Medium), color = Enso.colors.ink, modifier = Modifier.weight(1f))
                                            if (selected) Glyph(EnsoIcon.Check, Modifier.size(18.dp), Enso.colors.ink)
                                        }
                                        if (idx < items.size - 1) Box(Modifier.fillMaxWidth().height(1.dp).background(Enso.colors.line))
                                    }
                                }
                            }
                        }
                        Text("切换后自动设为下次默认项目，无需重复选择。", style = ensoText(12, 17), color = Enso.colors.dim)
                    }
                } else {
                    Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                        SectionLabel("模型供应商")
                        Row(Modifier.padding(top = 8.dp).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            providers.forEach { p ->
                                EnsoChip(p.name, p.id == activeProvider?.id, {
                                    providerId = p.id
                                    modelId = p.models.firstOrNull()?.id.orEmpty()
                                })
                            }
                        }
                        SectionLabel("模型", Modifier.padding(top = 14.dp))
                        Column(
                            Modifier
                                .padding(top = 8.dp)
                                .fillMaxWidth()
                                .clip(Enso.cardRadius)
                                .background(Enso.colors.page)
                                .border(1.dp, Enso.colors.line, Enso.cardRadius)
                                .padding(horizontal = 12.dp),
                        ) {
                            val models = activeProvider?.models.orEmpty()
                            models.forEachIndexed { idx, m ->
                                val selected = m.id == activeModel?.id
                                Row(
                                    Modifier.fillMaxWidth().clickable { modelId = m.id }.padding(vertical = 11.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(m.label, style = ensoText(14, 20, FontWeight.Medium), color = Enso.colors.ink, modifier = Modifier.weight(1f))
                                    if (selected) Glyph(EnsoIcon.Check, Modifier.size(18.dp), Enso.colors.ink)
                                }
                                if (idx < models.size - 1) Box(Modifier.fillMaxWidth().height(1.dp).background(Enso.colors.line))
                            }
                        }
                        Row(Modifier.padding(top = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text("深度思考", style = ensoText(14, 20, FontWeight.Medium), color = Enso.colors.ink, modifier = Modifier.weight(1f))
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                thinkingChoices.forEach { (level, label) ->
                                    val active = if (level == null) !reasoning else (reasoning && thinking == level)
                                    Box(
                                        Modifier
                                            .height(32.dp)
                                            .clip(Enso.pillShape)
                                            .background(if (active) Enso.colors.pill else Enso.colors.card2)
                                            .clickable {
                                                if (level == null) {
                                                    reasoning = false
                                                } else {
                                                    reasoning = true
                                                    thinking = level
                                                }
                                            }
                                            .padding(horizontal = 12.dp),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Text(label, style = ensoText(12, 16, FontWeight.Medium), color = if (active) Enso.colors.pillInk else Enso.colors.ink2)
                                    }
                                }
                            }
                        }
                        PrimaryButton(
                            "应用并记住默认模型",
                            onClick = {
                                persistCurrent()
                                sheet = PickerSheet.NONE
                            },
                            modifier = Modifier.fillMaxWidth().padding(top = 18.dp),
                        )
                    }
                }
            }
        }
    }

    if (confirmDifferent) ConfirmDialog(
        title = stringResource(R.string.new_conversation_different),
        body = stringResource(R.string.new_conversation_different_warning),
        confirm = stringResource(R.string.new_conversation_confirm_different),
        cancel = stringResource(R.string.new_conversation_cancel),
        onDismiss = { confirmDifferent = false },
        onConfirm = {
            onStartDifferent(hostId)
            confirmDifferent = false
            showArchives = true
        },
    )
    removeArchiveToken?.let { token -> ConfirmDialog(
        title = stringResource(R.string.new_conversation_remove),
        body = stringResource(R.string.new_conversation_remove_warning),
        confirm = stringResource(R.string.new_conversation_remove),
        cancel = stringResource(R.string.new_conversation_cancel),
        onDismiss = { removeArchiveToken = null },
        onConfirm = { onRemoveArchive(hostId, token); removeArchiveToken = null },
    ) }
}

@Composable
private fun SheetTab(label: String, active: Boolean, modifier: Modifier, onClick: () -> Unit) {
    Box(
        modifier
            .height(34.dp)
            .clip(Enso.pillShape)
            .background(if (active) Enso.colors.pill else androidx.compose.ui.graphics.Color.Transparent)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            label,
            style = ensoText(13, 18, FontWeight.Medium),
            color = if (active) Enso.colors.pillInk else Enso.colors.ink2,
        )
    }
}
