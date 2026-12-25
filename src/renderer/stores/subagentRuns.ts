import type { AgentRunProgress } from '@shared/types/agent';
import { create } from 'zustand';

interface SubagentRunsState {
  /** 会话 → 在跑子代理进度；推送与兜底轮询都整体替换，任一路径漏了另一路径能收敛 */
  byConversation: Record<string, AgentRunProgress[]>;
  /** Main 每次重算该会话所有在跑 Run 的 elapsedMs；接收时刻随整份快照一起替换。 */
  receivedAtByConversation: Record<string, number>;
  /** 即便最新推送为空也推进水位，防止旧 initial 查询在删键后复活运行项。 */
  revisionByConversation: Record<string, number>;
  replace: (conversationId: string, runs: AgentRunProgress[]) => void;
}

export const useSubagentRunsStore = create<SubagentRunsState>((set) => ({
  byConversation: {},
  receivedAtByConversation: {},
  revisionByConversation: {},
  replace: (conversationId, runs) =>
    set((state) => {
      const byConversation = { ...state.byConversation };
      const receivedAtByConversation = { ...state.receivedAtByConversation };
      if (runs.length > 0) {
        byConversation[conversationId] = runs;
        receivedAtByConversation[conversationId] = Date.now();
      } else {
        delete byConversation[conversationId];
        delete receivedAtByConversation[conversationId];
      }
      return {
        byConversation,
        receivedAtByConversation,
        revisionByConversation: {
          ...state.revisionByConversation,
          [conversationId]: (state.revisionByConversation[conversationId] ?? 0) + 1,
        },
      };
    }),
}));
