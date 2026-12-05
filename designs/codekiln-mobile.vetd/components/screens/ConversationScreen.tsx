import { useState } from "react";
import { useParams } from "react-router";
import {
	ApprovalCard,
	AskCard,
	AssistantText,
	DiffCard,
	ReadOnlyTool,
	TerminalCard,
	Thinking,
	UserBubble,
} from "../ConversationParts";
import { Composer } from "../Composer";
import { IconAction, TopBar } from "../TopBar";
import { TransportLabel } from "../TransportLabel";
import { contextPercent, hostById, modelLabel, sessions, tokens } from "../data";

export function ConversationScreen() {
	const { hostId = "mbp", sessionId = "s1" } = useParams();
	const session = sessions.find((s) => s.id === sessionId) ?? sessions[0];
	const host = hostById(hostId);
	const [draft, setDraft] = useState("");
	const [answer, setAnswer] = useState("");
	const [pendingIndex, setPendingIndex] = useState(0);
	const [pendingOpen, setPendingOpen] = useState(true);
	const percent = contextPercent(session);
	const running = session.status === "running";
	const pendingTotal = session.pendingApprovalCount + session.pendingAskCount;

	return (
		<div className="flex h-full flex-col bg-page">
			<TopBar
				title={session.title}
				subtitle={`${host.name} · ${session.projectName}`}
				backTo="/"
				actions={
					<IconAction icon="icon-[lucide--ellipsis]" label="会话维护（重试 / 压缩 / 回退）" />
				}
			/>

			<div className="flex shrink-0 items-center gap-2 overflow-x-auto px-4 pb-2.5">
				<span className="shrink-0 rounded-full bg-card px-3 py-1.5">
					<TransportLabel
						status={host.status}
						transport={host.transport}
						standby={host.standby}
						rtt={host.rtt}
					/>
				</span>
				<span className="shrink-0 rounded-full bg-card px-3 py-1.5 text-[12px] text-ink2">
					{modelLabel(session)}
					{session.reasoningEnabled ? ` · 思考 ${session.thinkingLevel ?? "medium"}` : ""}
				</span>
				{percent != null ? (
					<span className="shrink-0 rounded-full bg-card px-3 py-1.5 font-mono text-[12px] tabular-nums text-ink2">
						{tokens(session.context!.used)} / {tokens(session.context!.window!)} · {percent}%
					</span>
				) : null}
				{session.queued && session.queued.length > 0 ? (
					<span className="shrink-0 rounded-full bg-card px-3 py-1.5 text-[12px] text-ink2">
						待发 {session.queued.length}
					</span>
				) : null}
				<span className="shrink-0 rounded-full bg-card px-3 py-1.5 text-[12px] text-ink2">任务 1</span>
				<span className="shrink-0 rounded-full bg-card px-3 py-1.5 text-[12px] text-ink2">文件</span>
			</div>

			{session.goal ? (
				<div className="mx-4 mb-2 flex shrink-0 items-center gap-2 rounded-card bg-card px-3.5 py-2">
					<span className="size-1.5 shrink-0 rounded-full bg-yellow" />
					<span className="min-w-0 flex-1 truncate text-[13px] text-ink2">{session.goal.text}</span>
					<span className="shrink-0 font-mono text-[12px] tabular-nums text-dim">
						第 {session.goal.autoTurns} 轮
					</span>
				</div>
			) : null}

			<div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
				<div className="flex flex-col gap-3">
					<UserBubble text="把 kit 的 Noise 握手换成 IKpsk1，nonce 改标准大端。" />
					<AssistantText model="Claude Sonnet 4.5">
						先确认黄金向量测试仍通过，再改 Channel.kt 的 nonce 编码。
					</AssistantText>
					<Thinking
						live
						defaultOpen
						text="IKpsk1 需要低阶公钥拒绝逻辑，黄金向量要一起更新，否则 Node ↔ Kotlin 联调会在第三次握手失败。"
					/>
					<ReadOnlyTool name="read" target="kit/src/main/kotlin/io/codekiln/kit/Channel.kt" />
					<DiffCard
						tool="edit"
						file="kit/.../Channel.kt"
						added={3}
						removed={2}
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
			</div>

			{/* 待处理面板：固定在输入框上方；可折叠成一条吸顶条回看上方上下文 */}
			<div className="shrink-0 px-4 pb-2">
				<div className="mb-1.5 flex items-center gap-2 px-1">
					<span className="size-1.5 rounded-full bg-red" />
					<span className="text-[12px] text-ink2">
						审批 {session.pendingApprovalCount} · 提问 {session.pendingAskCount}
					</span>
					{pendingOpen && pendingTotal > 1 ? (
						<span className="font-mono text-[12px] tabular-nums text-dim">
							{pendingIndex + 1} / {pendingTotal}
						</span>
					) : null}
					{pendingOpen && pendingTotal > 1 ? (
						<button type="button" onClick={() => setPendingIndex((pendingIndex + 1) % pendingTotal)} className="text-[12px] text-ink2">
							下一条
						</button>
					) : null}
					<button
						type="button"
						onClick={() => setPendingOpen(!pendingOpen)}
						className="ml-auto text-[12px] text-dim"
					>
						{pendingOpen ? "收起" : "展开"}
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
							options={["不兼容，全部重新配对", "保留兼容，握手时协商"]}
							answer={answer}
							onAnswer={setAnswer}
						/>
					)
				) : null}
			</div>

			<Composer running={running} draft={draft} onDraft={setDraft} />
		</div>
	);
}
