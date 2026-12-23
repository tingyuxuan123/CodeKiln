import type { CompanionMessage } from '@shared/chromeCompanion/protocol';
import type { ApprovalRequestInfo, AskRequestInfo, ProjectedMessage } from '@shared/types/agent';

function coordinateError({ toolName, content }: ProjectedMessage): string | undefined {
  if (toolName !== 'browser_drag' && toolName !== 'browser_mouse_click_xy') return;
  const [part] = content;
  if (content.length !== 1 || part?.type !== 'text') return;
  // Rebuild from bounded numbers only; never relay arbitrary tool errors into the extension.
  const bounds =
    /^Outside Chrome CSS viewport: 0 <= x < ([1-9]\d{0,4}), 0 <= y < ([1-9]\d{0,4})\.$/.exec(
      part.text
    );
  if (bounds)
    return `坐标超出当前网页可视区域（${bounds[1]} × ${bounds[2]} CSS 像素），请重新定位目标。`;
}

/** Separate egress DTO: never serialize desktop tool arguments, results, thinking or attachments. */
export function projectMessage(message: ProjectedMessage): CompanionMessage {
  const { role, toolCallId, toolName, isError, stopReason } = message;
  const out: CompanionMessage = { role, content: [] };
  if (role === 'user' || role === 'assistant') {
    let remaining = 200000;
    for (const part of message.content.slice(0, 512)) {
      if (part.type === 'text' && remaining > 0) {
        const text = part.text.slice(0, remaining);
        remaining -= text.length;
        out.content.push({ type: 'text', text });
      } else if (role === 'assistant' && part.type === 'toolCall' && part.name && part.id) {
        out.content.push({
          type: 'toolCall',
          name: part.name.slice(0, 512),
          id: part.id.slice(0, 1024),
        });
      }
    }
    if (stopReason) out.stopReason = stopReason.slice(0, 64);
    if (message.errorMessage || stopReason === 'error')
      out.errorMessage = '模型未能完成回复，请检查模型与连接设置。';
  } else if (role === 'toolResult') {
    if (toolCallId) out.toolCallId = toolCallId.slice(0, 1024);
    if (toolName) out.toolName = toolName.slice(0, 512);
    if (isError) {
      out.isError = true;
      out.errorMessage = coordinateError(message) ?? '工具执行失败，请检查操作目标或页面状态。';
      out.content = [{ type: 'text', text: out.errorMessage }];
    }
  }
  return out;
}

export function projectApproval({
  requestId,
  tool,
  kind,
  summary,
  phase,
  protected: category,
  expiresAt,
}: ApprovalRequestInfo): ApprovalRequestInfo {
  // Only the reviewed navigation wrapper emits a host-only approval prompt. Search queries,
  // command arguments and paths must not be reflected into the extension.
  const safe =
    /^Open [a-z0-9.:, [\]-]+ in the browser(?: \(browser_act\))?$/i.test(summary) &&
    tool.startsWith('browser_');
  return {
    requestId,
    tool,
    kind,
    summary: safe ? summary.slice(0, 4096) : '请确认是否允许此操作。',
    phase,
    protected: category,
    expiresAt,
  };
}
export function projectAsk({
  requestId,
  question,
  options,
  selectionOnly,
  expiresAt,
}: AskRequestInfo): AskRequestInfo {
  return {
    requestId,
    question: question.slice(0, 50000),
    options: options?.slice(0, 100).map((s) => s.slice(0, 4096)),
    selectionOnly,
    expiresAt,
  };
}
