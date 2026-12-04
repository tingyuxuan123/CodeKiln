/**
 * 聊天 Markdown 的本地链接授权上下文。
 * 独立成模块：Markdown.tsx 与 MediaBlocks.tsx 互相引用，上下文放这里断开循环导入。
 */
import { createContext } from 'react';

export interface MarkdownLinkContextValue {
  conversationId: string;
  projectId: string;
  /**
   * 当前会话实际 worktree；缺失时仍由 Main 校验相对路径。
   *
   * The current worktree for this conversation; Main still validates relative paths when absent.
   */
  cwd?: string;
}

/**
 * 本地聊天链接的权限上下文；Files 预览不提供它，保持原有外链行为。
 *
 * Authorization context for local chat links; Files preview omits it to preserve its existing external-link behavior.
 */
export const MarkdownLinkContext = createContext<MarkdownLinkContextValue | null>(null);
