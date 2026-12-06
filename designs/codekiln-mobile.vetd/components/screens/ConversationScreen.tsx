import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { Composer } from "../Composer";
import {
	ApprovalCard,
	AskCard,
	AssistantText,
	DeliverableFileCard,
	DiffCard,
	GeneratedImageCard,
	ReadOnlyTool,
	TerminalCard,
	Thinking,
	UserBubble,
} from "../ConversationParts";
import { IconAction, TopBar } from "../TopBar";
import {
	backgroundTasks,
	contextPercent,
	hostById,
	sessions,
	shortModelLabel,
	tokens,
	withThemeRoute,
	workspaceChanges,
} from "../data";

export type ConversationMode = "approval" | "ask" | "media" | "sheet";
type SheetTab = "queue" | "files" | "tasks";

/**
 * 会话详情（大幅释放正文可视空间 + 完整覆盖生图与文件收发闭环）：
 * - approval：审批高风险命令态；
 * - ask：AI 提问 + 运行中输入文字显式展开「立即插话 / 加入队列」；
 * - media：手机传文件给 AI 改 → 直接拿回改完的文件（下载/转发） + AI 生图预览卡 + 挂载新附件；
 * - sheet：会话工作台（变更与产出文件下载 / 待发队列 / 后台任务 / 维护）。
 */
export function ConversationScreen(props: { mode?: ConversationMode }) {
	const mode = props.mode ?? "approval";
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const session = sessions[0];
	const host = hostById(session.hostId);

	const [draft, setDraft] = useState(
		mode === "ask" ? "改完记得跑一下 Android 端的单测" : "",
	);
	const [answer, setAnswer] = useState("");
	const [pendingIndex, setPendingIndex] = useState(mode === "ask" ? 1 : 0);
	const [pendingOpen, setPendingOpen] = useState(mode === "approval" || mode === "ask");
	const [sheetOpen, setSheetOpen] = useState(mode === "sheet");
	const [sheetTab, setSheetTab] = useState<SheetTab>(mode === "sheet" ? "files" : "queue");

	const percent = contextPercent(session);
	const running = mode === "media" ? false : session.status === "running";
	const pendingTotal =
		mode === "media" ? 0 : session.pendingApprovalCount + session.pendingAskCount;

	return (
		<div className="relative flex h-full flex-col bg-page">
			<TopBar
				title={mode === "media" ? "修订复盘文档并配封面图" : session.title}
				subtitle={
					<span className="inline-flex items-center gap-1.5">
						<span className="size-1.5 rounded-full bg-green" />
						<span>
							{mode === "media" ? "EnsoCode/docs" : session.projectName} · {host.name}
						</span>
					</span>
				}
				backTo="/"
				actions={
					<>
						<IconAction
							onClick={() => {
								setSheetTab("files");
								setSheetOpen(true);
							}}
							icon="icon-[lucide--folder-git-2]"
							label="变更与产出文件"
						/>
						<IconAction
							onClick={() => {
								setSheetTab("queue");
								setSheetOpen(true);
							}}
							icon="icon-[lucide--ellipsis]"
							label="会话工作台与维护"
						/>
					</>
				}
			/>

			{/* 单行清爽上下文条 */}
			<div className="flex shrink-0 items-center gap-1.5 px-4 pb-2">
				<button
					type="button"
					onClick={() => {
						setSheetTab("files");
						setSheetOpen(true);
					}}
					className="flex h-7 shrink-0 items-center gap-1 rounded-full bg-card px-2.5 text-[12px] font-medium text-ink"
				>
					<span>{shortModelLabel(session.providerId, session.modelId)}</span>
					<span className="text-dim">· 高</span>
					<span className="icon-[lucide--chevron-down] size-3 text-faint" />
				</button>
				{percent != null ? (
					<button
						type="button"
						onClick={() => {
							setSheetTab("files");
							setSheetOpen(true);
						}}
						className="h-7 shrink-0 rounded-full bg-card px-2.5 font-mono text-[11px] tabular-nums text-ink2"
					>
						上下文 {mode === "media" ? "26%" : `${percent}%`}
					</button>
				) : null}
				{mode === "media" ? (
					<button
						type="button"
						onClick={() => {
							setSheetTab("files");
							setSheetOpen(true);
						}}
						className="h-7 shrink-0 rounded-full bg-card px-2.5 text-[11px] text-blue"
					>
						产出文件 2
					</button>
				) : (
					<>
						{session.queued && session.queued.length > 0 ? (
							<button
								type="button"
								onClick={() => {
									setSheetTab("queue");
									setSheetOpen(true);
								}}
								className="h-7 shrink-0 rounded-full bg-card px-2.5 text-[11px] text-ink2"
							>
								待发 {session.queued.length}
							</button>
						) : null}
						<button
							type="button"
							onClick={() => {
								setSheetTab("tasks");
								setSheetOpen(true);
							}}
							className="h-7 shrink-0 rounded-full bg-card px-2.5 text-[11px] text-blue"
						>
							任务 1
						</button>
					</>
				)}
			</div>

			{/* 极紧凑目标条 */}
			{session.goal && mode !== "ask" && mode !== "media" ? (
				<div className="mx-4 mb-2 flex shrink-0 items-center gap-2 rounded-control bg-card px-3 py-1.5">
					<span className="size-1.5 shrink-0 rounded-full bg-yellow" />
					<span className="min-w-0 flex-1 truncate text-[12px] text-ink2">
						{session.goal.text}
					</span>
					<span className="shrink-0 font-mono text-[11px] tabular-nums text-dim">
						第 {session.goal.autoTurns} 轮
					</span>
				</div>
			) : null}

			{/* 对话正文区 */}
			<div className="min-h-0 flex-1 overflow-auto px-4 pb-3 pt-1">
				{mode === "media" ? (
					<div className="flex flex-col gap-3">
						<UserBubble
							file={{ name: "季度复盘报告_初稿.docx", sizeLabel: "1.3 MiB" }}
							text="帮我精简这份复盘文档的结论部分，顺便配一张适合发群里的版本发布封面图。"
						/>
						<AssistantText model="Claude Sonnet 4.5">
							已修订完成，精简了 12 处冗长表述并补齐了关键指标对比；同时生成了一张深色极简风格的封面图，可以直接保存或转发：
						</AssistantText>
						<DeliverableFileCard
							name="季度复盘报告_已修订.docx"
							sizeLabel="1.4 MiB"
							detail="已修订 12 处 · 可直接下载"
							state="ready"
						/>
						<GeneratedImageCard
							title="极简深色科技风 · 适配移动端预览"
							relPath=".xiaoman/images/launch-banner.png"
							meta="PNG · 1024×1024 · 2.1 MiB"
							onPreview={() => navigate(withThemeRoute("/image-preview", pathname))}
						/>
					</div>
				) : (
					<div className="flex flex-col gap-3">
						<UserBubble text="把 kit 的 Noise 握手换成 IKpsk1，nonce 改标准大端。" />
						<AssistantText model="Claude Sonnet 4.5">
							先确认黄金向量测试仍通过，再改 Channel.kt 的 nonce 编码并移除旧版握手测试。
						</AssistantText>
						<Thinking
							live={mode === "approval"}
							defaultOpen={mode === "approval"}
							text="IKpsk1 需要低阶公钥拒绝逻辑，黄金向量要一起更新，否则 Node ↔ Kotlin 联调会在第三次握手失败。"
						/>
						<ReadOnlyTool
							name="已读取"
							target="kit/src/main/kotlin/io/codekiln/kit/Channel.kt"
							count={3}
						/>
						<DiffCard
							tool="edit"
							file="kit/.../Channel.kt"
							added={3}
							removed={2}
							defaultOpen={mode === "sheet"}
							lines={[
								{ kind: "ctx", text: "fun frameNonce(counter: Long): ByteArray {" },
								{ kind: "del", text: "    return counter.toString().toByteArray()" },
								{ kind: "add", text: "    return ByteBuffer.allocate(8).putLong(counter).array()" },
								{ kind: "add", text: "        .also { require(it.size == 8) }" },
								{ kind: "ctx", text: "}" },
							]}
						/>
						<TerminalCard
							command="./gradlew :kit:test"
							output={"BUILD SUCCESSFUL in 42s\n18 tests, 0 failed"}
							durationMs={42_000}
						/>
					</div>
				)}
			</div>

			{/* 吸底待处理面板 */}
			{pendingTotal > 0 ? (
				<div className="shrink-0 px-4 pb-2">
					<div className="mb-1.5 flex items-center gap-2 px-0.5">
						<span className="size-1.5 rounded-full bg-red" />
						<span className="text-[12px] font-medium text-ink2">
							待处理（{pendingIndex + 1}/{pendingTotal}）
						</span>
						{pendingOpen && pendingTotal > 1 ? (
							<div className="flex items-center gap-1">
								<button
									type="button"
									onClick={() =>
										setPendingIndex((pendingIndex - 1 + pendingTotal) % pendingTotal)
									}
									aria-label="上一条"
									className="flex size-6 items-center justify-center rounded-full bg-card text-ink2"
								>
									<span className="icon-[lucide--chevron-left] size-3.5" />
								</button>
								<button
									type="button"
									onClick={() => setPendingIndex((pendingIndex + 1) % pendingTotal)}
									aria-label="下一条"
									className="flex size-6 items-center justify-center rounded-full bg-card text-ink2"
								>
									<span className="icon-[lucide--chevron-right] size-3.5" />
								</button>
							</div>
						) : null}
						<button
							type="button"
							onClick={() => setPendingOpen(!pendingOpen)}
							className="ml-auto text-[12px] text-dim"
						>
							{pendingOpen ? "收起看上下文" : "展开处理"}
						</button>
					</div>

					{pendingOpen ? (
						pendingIndex === 0 ? (
							<ApprovalCard
								tool="rm"
								kind="command"
								summary="rm kit/src/test/legacy/HandshakeV1Test.kt"
								protectedCategory="delete"
							/>
						) : (
							<AskCard
								question="新握手要兼容已配对的 v1 设备吗？"
								options={["不兼容，全部重新配对", "保留兼容，握手时自动协商"]}
								selectedOption="保留兼容，握手时自动协商"
								answer={answer}
								onAnswer={setAnswer}
							/>
						)
					) : null}
				</div>
			) : null}

			<Composer
				running={running}
				draft={draft}
				onDraft={setDraft}
				attachments={
					mode === "media"
						? [{ id: "a1", name: "补充数据表.xlsx", sizeLabel: "320 KiB", kind: "doc" }]
						: undefined
				}
			/>

			{/* 会话工作台 BottomSheet：收口变更与产出文件下载、队列管理、后台任务与维护 */}
			{sheetOpen ? (
				<div className="absolute inset-0 flex flex-col justify-end bg-black/55">
					<div className="flex max-h-[84%] flex-col rounded-t-sheet bg-card px-4 pb-7 pt-3">
						<div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line" />

						<div className="flex items-center justify-between pb-3">
							<div>
								<h2 className="text-[16px] font-semibold text-ink">会话工作台</h2>
								<p className="font-mono text-[11px] tabular-nums text-dim">
									上下文 {tokens(session.context!.used)} / {tokens(session.context!.window!)} ·{" "}
									{percent}% · 缓存命中 87%
								</p>
							</div>
							<button
								type="button"
								onClick={() => setSheetOpen(false)}
								aria-label="关闭"
								className="flex size-8 items-center justify-center rounded-full bg-card2 text-dim"
							>
								<span className="icon-[lucide--x] size-4" />
							</button>
						</div>

						{/* 三分段 Tab */}
						<div className="flex rounded-full bg-card2 p-1">
							{(
								[
									{ id: "files", label: `文件与产出 (${workspaceChanges.length})` },
									{ id: "queue", label: `待发队列 (${session.queued?.length ?? 0})` },
									{ id: "tasks", label: `后台任务 (${backgroundTasks.length})` },
								] as const
							).map((t) => (
								<button
									key={t.id}
									type="button"
									onClick={() => setSheetTab(t.id)}
									className={`h-8 flex-1 rounded-full text-[12px] font-medium ${
										sheetTab === t.id ? "bg-pill text-pill-ink" : "text-ink2"
									}`}
								>
									{t.label}
								</button>
							))}
						</div>

						<div className="mt-3 min-h-0 flex-1 overflow-auto">
							{sheetTab === "files" ? (
								<>
									<div className="rounded-control border border-line bg-page px-3">
										{workspaceChanges.map((f) => {
											const name = f.path.split("/").pop() ?? f.path;
											const icon =
												f.kind === "image"
													? "icon-[lucide--image] text-blue"
													: f.kind === "doc"
														? "icon-[lucide--file-text] text-yellow"
														: "icon-[lucide--file-code] text-dim";
											return (
												<div
													key={f.path}
													className="flex items-center gap-2.5 border-b border-line py-2.5 last:border-b-0"
												>
													<span className={`${icon} size-4 shrink-0`} />
													<div className="min-w-0 flex-1">
														<div className="truncate text-[13px] font-medium text-ink">
															{name}
														</div>
														<div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-dim">
															<span>{f.sizeLabel}</span>
															{f.added > 0 ? (
																<span className="text-green">+{f.added}</span>
															) : null}
															{f.removed > 0 ? (
																<span className="text-red">-{f.removed}</span>
															) : null}
														</div>
													</div>
													{f.downloaded ? (
														<button
															type="button"
															className="h-7 shrink-0 rounded-full bg-green/12 px-2.5 text-[11px] font-medium text-green"
														>
															打开
														</button>
													) : (
														<button
															type="button"
															className="flex h-7 shrink-0 items-center gap-1 rounded-full bg-card px-2.5 text-[11px] font-medium text-ink"
														>
															<span className="icon-[lucide--download] size-3" />
															下载
														</button>
													)}
													<button
														type="button"
														aria-label="转发文件"
														className="flex size-7 shrink-0 items-center justify-center rounded-full bg-card text-dim"
													>
														<span className="icon-[lucide--share-2] size-3.5" />
													</button>
												</div>
											);
										})}
									</div>
									<p className="mt-2 px-1 text-[11px] text-dim">
										本次会话改过或产出的工作区文件可直接拉取到手机（单文件上限 32 MiB）。
									</p>
								</>
							) : sheetTab === "queue" ? (
								<div className="flex flex-col gap-2">
									{session.queued?.map((q, idx) => (
										<div
											key={q.id}
											className="flex items-start gap-2.5 rounded-control border border-line bg-page p-3"
										>
											<span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-card2 font-mono text-[11px] text-dim">
												{idx + 1}
											</span>
											<div className="min-w-0 flex-1">
												<p className="text-[13px] leading-snug text-ink">{q.text}</p>
												{q.hasImages ? (
													<span className="mt-1 inline-flex items-center gap-1 text-[11px] text-dim">
														<span className="icon-[lucide--image] size-3" />
														附带图片
													</span>
												) : null}
											</div>
											<button
												type="button"
												className="shrink-0 rounded-full bg-card px-2.5 py-1 text-[11px] font-medium text-ink"
											>
												插话发
											</button>
											<button
												type="button"
												aria-label="删除"
												className="flex size-7 shrink-0 items-center justify-center rounded-full text-dim"
											>
												<span className="icon-[lucide--trash-2] size-3.5" />
											</button>
										</div>
									))}
								</div>
							) : (
								<div className="flex flex-col gap-2">
									{backgroundTasks.map((t) => (
										<div
											key={t.id}
											className="flex items-start gap-2.5 rounded-control border border-line bg-page p-3"
										>
											<span
												className={`mt-1 size-2 shrink-0 rounded-full ${
													t.status === "running" ? "bg-blue" : "bg-green"
												}`}
											/>
											<div className="min-w-0 flex-1">
												<div className="text-[13px] font-medium text-ink">{t.title}</div>
												<div className="mt-0.5 text-[12px] text-dim">{t.detail}</div>
											</div>
										</div>
									))}
								</div>
							)}

							{/* 会话维护快捷动作 */}
							<div className="mt-4 border-t border-line pt-3">
								<div className="mb-2 text-[12px] font-medium text-dim">会话维护</div>
								<div className="grid grid-cols-4 gap-2">
									{[
										{ icon: "icon-[lucide--minimize-2]", label: "压缩上下文" },
										{ icon: "icon-[lucide--rotate-ccw]", label: "重试本轮" },
										{ icon: "icon-[lucide--history]", label: "回退节点" },
										{ icon: "icon-[lucide--bell-off]", label: "静音通知" },
									].map((act) => (
										<button
											key={act.label}
											type="button"
											className="flex flex-col items-center gap-1.5 rounded-control bg-page py-2.5 text-ink"
										>
											<span className={`${act.icon} size-4 text-ink2`} />
											<span className="text-[11px] text-ink2">{act.label}</span>
										</button>
									))}
								</div>
							</div>
						</div>
					</div>
				</div>
			) : null}
		</div>
	);
}
