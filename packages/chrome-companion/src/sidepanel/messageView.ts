import type { CompanionMessage } from '@shared/chromeCompanion/protocol';
import type { ProjectedMessage } from '@shared/types/agent';

export type DisplaySegment =
  | { type: 'text'; text: string }
  | { type: 'toolCall'; id?: string; name: string; detail?: string };

export interface ParsedDisplayMessage {
  role: 'user' | 'assistant' | 'toolResult';
  text: string;
  pageContextUrl?: string;
  thinking?: string;
  segments: DisplaySegment[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  errorMessage?: string;
}

export interface MuseWorkStep {
  id: string;
  toolName: string;
  label: string;
  detail?: string;
  status: 'running' | 'done' | 'error' | 'aborted' | 'incomplete';
  error?: string;
}

export type MuseTimelineItem =
  | { kind: 'user'; key: string; text: string; pageContextUrl?: string }
  | {
      kind: 'workCard';
      key: string;
      browser: boolean;
      turnId?: string;
      tabId?: number;
      latestLabel: string;
      active: boolean;
      steps: MuseWorkStep[];
      hasError: boolean;
    }
  | { kind: 'assistant'; key: string; text: string; errorMessage?: string; aborted?: boolean };

const CONTEXT_PREFIX = '[当前 Chrome 标签页上下文]\n';

function stripInjectedPageContext(raw: string): { text: string; pageContextUrl?: string } {
  if (!raw.startsWith(CONTEXT_PREFIX)) return { text: raw };
  const sep = raw.indexOf('\n\n');
  if (sep < 0) return { text: raw };
  const header = raw.slice(0, sep);
  const urlLine = header.split('\n').find((line) => line.startsWith('url: '));
  return {
    text: raw.slice(sep + 2),
    ...(urlLine ? { pageContextUrl: urlLine.slice(5).trim() } : {}),
  };
}

function toolDescription(name: string, args: unknown): string | undefined {
  // No argument fallback: even short queries, URLs, refs and typed values can contain secrets.
  if (name !== 'browser_snapshot' && name !== 'browser_read' && name !== 'browser_cdp') return;
  if (!args || typeof args !== 'object' || !('description' in args)) return;
  if (typeof args.description === 'string')
    return args.description.trim().slice(0, 72) || undefined;
}

export function parseDisplayMessage(message: ProjectedMessage): ParsedDisplayMessage | null {
  if (!message || !Array.isArray(message.content)) return null;
  if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'toolResult') {
    return null;
  }

  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  const segments: DisplaySegment[] = [];

  for (const part of message.content ?? []) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text' && typeof part.text === 'string') {
      textParts.push(part.text);
      const trimmed = part.text.trim();
      if (trimmed) {
        const prev = segments.at(-1);
        if (prev?.type === 'text') {
          prev.text = `${prev.text}\n${trimmed}`;
        } else {
          segments.push({ type: 'text', text: trimmed });
        }
      }
    } else if (part.type === 'thinking' && typeof part.text === 'string') {
      thinkingParts.push(part.text);
    } else if (part.type === 'toolCall' && typeof part.name === 'string') {
      segments.push({
        type: 'toolCall',
        ...(typeof part.id === 'string' ? { id: part.id } : {}),
        name: part.name,
        detail: toolDescription(part.name, part.arguments),
      });
    }
  }

  const joinedText = textParts.join('').trim();
  if (message.role === 'user') {
    const stripped = stripInjectedPageContext(joinedText);
    return {
      role: 'user',
      text: stripped.text,
      ...(stripped.pageContextUrl ? { pageContextUrl: stripped.pageContextUrl } : {}),
      segments: stripped.text ? [{ type: 'text', text: stripped.text }] : [],
    };
  }

  if (message.role === 'toolResult') {
    return {
      role: 'toolResult',
      text: joinedText.slice(0, 260),
      segments: [],
      ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}),
      toolName: message.toolName,
      isError: message.isError,
    };
  }

  return {
    role: 'assistant',
    text: joinedText,
    ...(thinkingParts.length ? { thinking: thinkingParts.join('\n').trim() } : {}),
    segments,
    ...(message.errorMessage ? { errorMessage: message.errorMessage } : {}),
  };
}

interface Turn {
  index: number;
  turnId?: string;
  tabId?: number;
  user?: Extract<MuseTimelineItem, { kind: 'user' }>;
  steps: MuseWorkStep[];
  pending: Map<string, MuseWorkStep>;
  reply?: { text: string; final: boolean };
  aborted?: boolean;
  error?: string;
}

// Match calls and results in projection order, scoped to one user turn. An upsert may leave holes.
export function buildMuseTimeline(
  messages: readonly CompanionMessage[],
  running: boolean,
  activeTurnId?: string
): MuseTimelineItem[] {
  const turns: Turn[] = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (!message) continue;
    const parsed = parseDisplayMessage(message);
    if (!parsed) continue;
    let turn = turns.at(-1);
    const { companionTurnId: turnId, companionTabId: tabId } = message;
    if (!turn || parsed.role === 'user' || (turnId && turn.turnId && turnId !== turn.turnId)) {
      turn = { index: i, steps: [], pending: new Map() };
      turns.push(turn);
    }
    turn.turnId ??= turnId;
    turn.tabId = tabId ?? turn.tabId;
    if (message.companionAborted || message.stopReason === 'aborted') turn.aborted = true;
    if (message.companionError) turn.error = message.companionError;

    if (parsed.role === 'user') {
      turn.user = {
        kind: 'user',
        key: `u-${i}`,
        text: parsed.text,
        pageContextUrl: parsed.pageContextUrl,
      };
      continue;
    }

    if (parsed.role === 'toolResult') {
      if (!parsed.toolCallId) continue;
      const step = turn.pending.get(parsed.toolCallId);
      if (!step || (parsed.toolName && parsed.toolName !== step.toolName)) continue;
      turn.pending.delete(parsed.toolCallId);
      if (parsed.isError || message.errorMessage) {
        step.status = 'error';
        step.error = parsed.text || message.errorMessage?.slice(0, 260);
      } else {
        step.status = 'done';
      }
      continue;
    }

    if (parsed.errorMessage || message.stopReason === 'error') {
      turn.error ??= parsed.errorMessage || '本轮执行失败';
    }
    let hasCalls = false;
    for (const call of parsed.segments) {
      if (call.type !== 'toolCall') continue;
      hasCalls = true;
      const step: MuseWorkStep = {
        id: call.id || `step-${i}-${turn.steps.length}`,
        toolName: call.name,
        label: friendlyToolLabel(call.name),
        detail: call.detail,
        status: 'incomplete',
      };
      turn.steps.push(step);
      if (call.id) turn.pending.set(call.id, step);
    }
    // A later call invalidates streaming narration, not an explicit final reply. Empty terminal
    // records can finish the previous reply but must never replace its text.
    const final = message.stopReason === 'stop' || message.stopReason === 'length';
    const tail = parsed.segments.at(-1);
    const text = !hasCalls
      ? parsed.text
      : tail?.type === 'text'
        ? tail.text
        : final
          ? parsed.text
          : '';
    if (text) turn.reply = { text, final };
    else if (hasCalls && !turn.reply?.final) turn.reply = undefined;
    else if (turn.reply && final) turn.reply.final = true;
  }

  const out: MuseTimelineItem[] = [];
  for (const turn of turns) {
    const active =
      running &&
      turn === turns.at(-1) &&
      !turn.aborted &&
      !turn.error &&
      (!activeTurnId || turn.turnId === activeTurnId);
    if (turn.user) out.push(turn.user);

    const groups = new Map<boolean, MuseWorkStep[]>();
    for (const step of turn.steps) {
      if (step.status === 'incomplete') {
        if (turn.aborted) step.status = 'aborted';
        else if (turn.error) step.status = 'error';
        else if (active) step.status = 'running';
      }
      const browser = step.toolName.startsWith('browser_');
      const group = groups.get(browser);
      if (group) group.push(step);
      else groups.set(browser, [step]);
    }
    for (const [browser, steps] of groups) {
      const latest = steps.at(-1)!;
      out.push({
        kind: 'workCard',
        key: `work-${turn.turnId ?? ''}-${turn.index}-${browser ? 'browser' : 'tools'}`,
        browser,
        turnId: turn.turnId,
        tabId: browser ? turn.tabId : undefined,
        latestLabel: latest.detail || latest.label,
        active:
          active && (latest === turn.steps.at(-1) || steps.some((s) => s.status === 'running')),
        steps,
        hasError: steps.some((s) => s.status === 'error'),
      });
    }

    const showText = !active || !turn.steps.length || turn.reply?.final;
    if ((showText && turn.reply) || turn.error || turn.aborted) {
      out.push({
        kind: 'assistant',
        key: `a-${turn.index}`,
        text: turn.reply?.text ?? '',
        ...(turn.aborted ? { aborted: true } : turn.error ? { errorMessage: turn.error } : {}),
      });
    }
  }

  return out;
}

export function shortHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

export function friendlyToolLabel(name: string): string {
  switch (name) {
    case 'browser_navigate':
      return '打开网页';
    case 'browser_snapshot':
      return '查看页面结构';
    case 'browser_read':
      return '阅读页面内容';
    case 'browser_click':
    case 'browser_mouse_click_xy':
      return '点击页面元素';
    case 'browser_type':
    case 'browser_fill':
      return '填写输入内容';
    case 'browser_act':
      return '批量操作页面';
    case 'browser_screenshot':
      return '查看页面画面';
    case 'browser_tabs':
      return '管理标签页';
    case 'browser_scroll':
      return '滚动页面';
    case 'browser_wait':
      return '等待页面加载';
    case 'browser_cdp':
      return '读取页面 DOM';
    case 'browser_navigation':
      return '页面导航';
    case 'browser_interact':
      return '页面交互';
    case 'browser_press_key':
      return '按键操作';
    case 'browser_select_option':
      return '选择下拉项';
    case 'browser_drag':
      return '拖拽操作';
    case 'browser_highlight':
      return '高亮页面元素';
    case 'browser_get_bounding_box':
      return '定位页面元素';
    case 'browser_lock':
      return '锁定标签页';
    case 'web_search':
      return '搜索网页';
    case 'web_fetch':
      return '抓取网页';
    default:
      return name;
  }
}
