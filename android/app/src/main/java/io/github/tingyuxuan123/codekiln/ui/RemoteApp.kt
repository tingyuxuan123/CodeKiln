package io.github.tingyuxuan123.codekiln.ui

import android.content.ClipData
import android.content.ClipboardManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.tingyuxuan123.codekiln.RemoteController
import io.github.tingyuxuan123.codekiln.RemoteUiState
import io.github.tingyuxuan123.codekiln.Selection
import io.github.tingyuxuan123.codekiln.NewConversationFocus
import io.github.tingyuxuan123.codekiln.R
import io.github.tingyuxuan123.codekiln.storage.AppPrefsStore
import io.github.tingyuxuan123.codekiln.storage.RemoteFileStore
import io.github.tingyuxuan123.codekiln.ui.common.BottomTabs
import io.github.tingyuxuan123.codekiln.ui.common.Tab
import io.github.tingyuxuan123.codekiln.ui.computers.ComputersScreen
import io.github.tingyuxuan123.codekiln.ui.computers.OnboardingScreen
import io.github.tingyuxuan123.codekiln.ui.computers.PairScreen
import io.github.tingyuxuan123.codekiln.ui.conversation.ConversationScreen
import io.github.tingyuxuan123.codekiln.ui.conversation.ImagePreviewScreen
import io.github.tingyuxuan123.codekiln.ui.conversation.ModelSheetContent
import io.github.tingyuxuan123.codekiln.ui.conversation.PreviewImagePayload
import io.github.tingyuxuan123.codekiln.ui.conversation.SessionWorkspaceSheetContent
import io.github.tingyuxuan123.codekiln.ui.conversation.TimelineOptions
import io.github.tingyuxuan123.codekiln.ui.conversation.WorkspaceSheetTab
import io.github.tingyuxuan123.codekiln.ui.inbox.InboxScreen
import io.github.tingyuxuan123.codekiln.ui.inbox.inboxCounts
import io.github.tingyuxuan123.codekiln.ui.newtask.NewTaskScreen
import io.github.tingyuxuan123.codekiln.ui.projects.ProjectsScreen
import io.github.tingyuxuan123.codekiln.ui.settings.SettingsScreen
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/** 栈式推入的二级页面：配对 / 新建会话 / 会话详情 / 我的电脑。 */
private enum class Push { NONE, PAIR, NEW, CONVERSATION, COMPUTERS }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RemoteApp(controller: RemoteController, link: String?, consumeLink: () -> Unit) {
    val state by controller.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val prefs = remember(context) { AppPrefsStore(context) }
    var themeMode by remember { mutableStateOf(prefs.theme) }
    val desktopTheme = state.computers.firstOrNull { it.connection.status == "online" }?.catalog?.appearance?.theme
    val dark = AppPrefsStore.resolveDark(themeMode, desktopTheme, isSystemInDarkTheme())
    val view = LocalView.current
    SideEffect {
        val window = (view.context as? android.app.Activity)?.window ?: return@SideEffect
        WindowCompat.getInsetsController(window, view).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }
    EnsoTheme(dark = dark) {
        RemoteShell(
            controller = controller,
            state = state,
            prefs = prefs,
            themeMode = themeMode,
            onThemeMode = {
                themeMode = it
                prefs.theme = it
            },
            link = link,
            consumeLink = consumeLink,
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RemoteShell(
    controller: RemoteController,
    state: RemoteUiState,
    prefs: AppPrefsStore,
    themeMode: String,
    onThemeMode: (String) -> Unit,
    link: String?,
    consumeLink: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val draftCopiedMessage = stringResource(R.string.new_conversation_copied)
    val archiveLimitMessage = stringResource(R.string.new_conversation_archive_limit)
    val snackbar = remember { SnackbarHostState() }
    var tab by rememberSaveable { mutableStateOf(Tab.INBOX) }
    var push by rememberSaveable { mutableStateOf(Push.NONE) }
    var pairInitialPaste by remember { mutableStateOf(false) }
    var preselectHostId by remember { mutableStateOf<String?>(null) }
    var preselectProjectId by remember { mutableStateOf<String?>(null) }
    val newFocus = remember { NewConversationFocus() }
    DisposableEffect(newFocus) { onDispose { newFocus.leave() } }
    DisposableEffect(push) {
        if (push == Push.NEW) newFocus.enter()
        onDispose { newFocus.leave() }
    }
    var modelsOpen by remember { mutableStateOf(false) }
    var workspaceTab by remember { mutableStateOf<WorkspaceSheetTab?>(null) }
    var previewImage by remember { mutableStateOf<PreviewImagePayload?>(null) }
    var defaults by remember { mutableStateOf(prefs.newTaskDefaults) }
    var compactTools by remember { mutableStateOf(prefs.compactReadOnlyTools) }
    var liveReasoning by remember { mutableStateOf(prefs.expandLiveReasoning) }
    var cacheBytes by remember { mutableStateOf(0L) }
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    fun beginNewTask(hostId: String? = null, projectId: String? = null) {
        preselectHostId = hostId
        preselectProjectId = projectId
        push = Push.NEW
    }

    fun savePreviewImage(payload: PreviewImagePayload) {
        scope.launch {
            val ok = withContext(Dispatchers.IO) {
                RemoteFileStore.saveImageToGallery(context, payload.title, payload.mimeType, payload.bytes)
            }
            if (ok) controller.notify("已保存到相册") else controller.fail("保存相册失败")
        }
    }

    fun sharePreviewImage(payload: PreviewImagePayload) {
        scope.launch {
            try {
                val file = withContext(Dispatchers.IO) {
                    RemoteFileStore.writeArtifact(context, payload.relPath ?: payload.title, payload.title, payload.bytes)
                }
                RemoteFileStore.shareFile(context, file, payload.mimeType)
            } catch (e: Exception) {
                controller.fail(e.message ?: "转发图片失败")
            }
        }
    }

    LaunchedEffect(link) {
        if (link != null) {
            pairInitialPaste = false
            push = Push.PAIR
            controller.pair(link)
            consumeLink()
        }
    }
    LaunchedEffect(state.error, state.notice) {
        val error = state.error
        val notice = state.notice
        val message = error ?: notice
        if (message != null) {
            snackbar.showSnackbar(
                message = message,
                duration = if (error != null) SnackbarDuration.Long else SnackbarDuration.Short,
            )
            controller.clearMessage()
        }
    }
    LaunchedEffect(state.pairing) {
        if (!state.pairing && push == Push.PAIR && state.notice?.startsWith("已配对") == true) push = Push.NONE
    }
    LaunchedEffect(state.computers.size) {
        cacheBytes = withContext(Dispatchers.IO) { context.cacheDir.size() }
    }

    val showOnboarding = state.loaded && state.computers.isEmpty() && push == Push.NONE

    BackHandler(enabled = previewImage != null || push != Push.NONE || tab != Tab.INBOX) {
        when {
            previewImage != null -> previewImage = null
            push == Push.CONVERSATION -> {
                controller.back()
                push = Push.NONE
            }
            push == Push.PAIR -> {
                controller.cancelPairing()
                push = Push.NONE
            }
            push == Push.NEW -> push = Push.NONE
            push == Push.COMPUTERS -> push = Push.NONE
            else -> tab = Tab.INBOX
        }
    }

    Box(Modifier.fillMaxSize().background(Enso.colors.page)) {
        Column(Modifier.fillMaxSize().statusBarsPadding()) {
            Box(Modifier.weight(1f)) {
                when {
                    previewImage != null -> {
                        val active = previewImage!!
                        ImagePreviewScreen(
                            payload = active,
                            onBack = { previewImage = null },
                            onSave = { savePreviewImage(active) },
                            onShare = { sharePreviewImage(active) },
                        )
                    }
                    push == Push.CONVERSATION -> {
                        val selection: Selection? = state.selection
                        if (selection == null) {
                            LaunchedEffect(Unit) { push = Push.NONE }
                        } else {
                            ConversationScreen(
                                state = state,
                                selection = selection,
                                onBack = {
                                    controller.back()
                                    push = Push.NONE
                                },
                                onApprove = controller::approve,
                                onAnswer = controller::answer,
                                onAbort = controller::abort,
                                onSend = { text, images, steer, accepted -> controller.send(text, images, steer, emptyList(), accepted) },
                                onEnqueue = { text, images -> controller.enqueue(text, images) },
                                onSendWithFiles = { text, images, files, steer, accepted -> controller.send(text, images, steer, files, accepted) },
                                onEnqueueWithFiles = { text, images, files, accepted -> controller.enqueue(text, images, files, accepted) },
                                onHistory = controller::history,
                                onModels = { modelsOpen = true },
                                onFatal = controller::fail,
                                options = TimelineOptions(compactTools, liveReasoning),
                                onOpenWorkspace = { workspaceTab = it },
                                onFetchImage = { rel -> controller.fetchSessionImage(selection.hostId, selection.sessionId, rel) },
                                onPreviewImage = { previewImage = it },
                                onSaveImage = ::savePreviewImage,
                                onShareImage = ::sharePreviewImage,
                            )
                        }
                    }
                    push == Push.PAIR -> PairScreen(
                        pairing = state.pairing,
                        verification = state.verification,
                        initialPaste = pairInitialPaste,
                        onBack = {
                            controller.cancelPairing()
                            push = Push.NONE
                        },
                        onPair = controller::pair,
                        onCancel = controller::cancelPairing,
                    )
                    push == Push.NEW -> NewTaskScreen(
                        state = state,
                        defaults = defaults,
                        preselectHostId = preselectHostId,
                        preselectProjectId = preselectProjectId,
                        onBack = { push = Push.NONE },
                        onSaveDefaults = {
                            defaults = it
                            prefs.newTaskDefaults = it
                        },
                        onFatal = controller::fail,
                        onDraft = controller::editNewConversation,
                        onHostChanged = newFocus::host,
                        onEditRejected = controller::editRejectedNewConversation,
                        onStartDifferent = { hostId ->
                            val started = controller.startDifferentNewConversation(hostId)
                            if (started) { newFocus.enter(); newFocus.host(hostId) }
                            else controller.fail(archiveLimitMessage)
                            started
                        },
                        onRemoveArchive = controller::removeNewConversationArchive,
                        onCopyDraft = { text ->
                            context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("CodeKiln", text))
                            controller.notify(draftCopiedMessage)
                        },
                        onInspect = { hostId, operation ->
                            val sessionId = operation.sessionId
                            if (sessionId != null) {
                                controller.open(hostId, sessionId)
                                push = Push.CONVERSATION
                                controller.finishNewConversation(hostId, operation.token)
                            } else {
                                controller.refreshAll()
                                tab = Tab.INBOX
                                push = Push.NONE
                            }
                        },
                        onCreate = { hostId ->
                            newFocus.host(hostId)
                            val pageAtSend = newFocus.token
                            controller.submitNewConversation(hostId) { accepted ->
                                if (push == Push.NEW && newFocus.accepts(pageAtSend, hostId) &&
                                    controller.state.value.newConversations[hostId]?.token == accepted.token) {
                                    // Acceptance never depends on catalog refresh or snapshot hydration.
                                    controller.open(hostId, requireNotNull(accepted.sessionId))
                                    push = Push.CONVERSATION
                                    controller.finishNewConversation(hostId, accepted.token)
                                }
                            }
                        },
                    )
                    push == Push.COMPUTERS -> ComputersScreen(
                        state = state,
                        onBack = { push = Push.NONE },
                        onPair = {
                            pairInitialPaste = false
                            push = Push.PAIR
                        },
                        onOpenProjects = {
                            push = Push.NONE
                            tab = Tab.PROJECTS
                        },
                        onReconnect = controller::reconnectHost,
                        onForget = controller::forget,
                        onCopyDiagnostics = { text ->
                            context.getSystemService(ClipboardManager::class.java)
                                ?.setPrimaryClip(ClipData.newPlainText("CodeKiln 诊断", text))
                            controller.notify("已复制诊断信息")
                        },
                    )
                    showOnboarding -> OnboardingScreen(
                        onScanPair = {
                            pairInitialPaste = false
                            push = Push.PAIR
                        },
                        onPastePair = {
                            pairInitialPaste = true
                            push = Push.PAIR
                        },
                    )
                    else -> when (tab) {
                        Tab.INBOX -> InboxScreen(
                            state = state,
                            onOpen = { host, session ->
                                controller.open(host.id, session.id)
                                push = Push.CONVERSATION
                            },
                            onNewTask = {
                                beginNewTask()
                            },
                            onOpenComputers = { push = Push.COMPUTERS },
                            onRefresh = controller::refreshAll,
                            onReconnect = controller::reconnectHost,
                        )
                        Tab.PROJECTS -> ProjectsScreen(
                            state = state,
                            onOpenSession = { host, session ->
                                controller.open(host.id, session.id)
                                push = Push.CONVERSATION
                            },
                            onNewInProject = { hId, pId ->
                                beginNewTask(hId, pId)
                            },
                        )
                        Tab.SETTINGS -> SettingsScreen(
                            state = state,
                            defaults = defaults,
                            themeMode = themeMode,
                            onThemeMode = onThemeMode,
                            cacheBytes = cacheBytes,
                            compactTools = compactTools,
                            onCompactTools = {
                                compactTools = it
                                prefs.compactReadOnlyTools = it
                            },
                            liveReasoning = liveReasoning,
                            onLiveReasoning = {
                                liveReasoning = it
                                prefs.expandLiveReasoning = it
                            },
                            onClearCache = {
                                scope.launch {
                                    withContext(Dispatchers.IO) {
                                        context.cacheDir.listFiles()?.forEach { it.deleteRecursively() }
                                    }
                                    cacheBytes = withContext(Dispatchers.IO) { context.cacheDir.size() }
                                    controller.notify("已清理缓存")
                                }
                            },
                            onOpenComputers = { push = Push.COMPUTERS },
                            onOpenNewDefaults = {
                                beginNewTask()
                            },
                        )
                    }
                }
            }
            if (push == Push.NONE && !showOnboarding && previewImage == null) {
                val counts = inboxCounts(state.computers)
                BottomTabs(selected = tab, attention = counts.attention) { tab = it }
            }
        }
        SnackbarHost(
            snackbar,
            Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .imePadding()
                .padding(bottom = 72.dp),
        )
    }

    // 会话工作台 Sheet：文件与产出下载、待发队列、后台任务与维护
    workspaceTab?.let { initialTab ->
        val selection = state.selection
        val host = state.computers.find { it.id == selection?.hostId }
        val session = host?.catalog?.sessions?.find { it.id == selection?.sessionId }
        if (selection != null) {
            ModalBottomSheet(
                onDismissRequest = { workspaceTab = null },
                sheetState = sheetState,
                containerColor = Enso.colors.card,
            ) {
                SessionWorkspaceSheetContent(
                    session = session,
                    view = state.session,
                    initialTab = initialTab,
                    onListFiles = { controller.listSessionFiles(selection.hostId, selection.sessionId) },
                    onDownloadFile = { entry -> controller.downloadSessionFile(selection.hostId, selection.sessionId, entry) },
                    onRemoveQueue = controller::removeQueue,
                    onInterruptQueue = controller::interruptSendQueue,
                    onStopTask = controller::stopTask,
                    onStopSubagent = controller::stopSubagent,
                    onCompact = {
                        workspaceTab = null
                        controller.compact()
                    },
                    onRetry = {
                        workspaceTab = null
                        controller.retry()
                    },
                    onRewind = {
                        workspaceTab = null
                        controller.rewind(0, false)
                    },
                    onOpenModels = {
                        workspaceTab = null
                        modelsOpen = true
                    },
                    onNotify = controller::notify,
                    onFail = controller::fail,
                )
            }
        } else {
            workspaceTab = null
        }
    }

    // 模型与思考切换 Sheet
    if (modelsOpen) {
        val selection = state.selection
        val host = state.computers.find { it.id == selection?.hostId }
        val session = host?.catalog?.sessions?.find { it.id == selection?.sessionId }
        if (host != null) {
            ModalBottomSheet(
                onDismissRequest = { modelsOpen = false },
                sheetState = sheetState,
                containerColor = Enso.colors.card,
            ) {
                ModelSheetContent(
                    catalog = host.catalog,
                    initialProvider = session?.providerId,
                    initialModel = session?.modelId,
                    initialReasoning = session?.reasoningEnabled ?: false,
                    initialThinking = session?.thinkingLevel ?: "medium",
                    onSave = { provider, model, reasoning, thinking ->
                        controller.config(provider, model, reasoning, thinking)
                        modelsOpen = false
                    },
                )
            }
        } else {
            modelsOpen = false
        }
    }
}

private fun File.size(): Long = walkTopDown().filter { it.isFile }.sumOf { it.length() }
