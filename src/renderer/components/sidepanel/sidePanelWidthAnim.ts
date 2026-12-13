import type { Transition } from 'framer-motion';
import { easeOutLayout } from '@/lib/motion';

export function shouldSkipSidePanelWidthAnim(input: {
  resizing: boolean;
  conversationId?: string;
  previousConversationId?: string;
}): boolean {
  if (input.resizing) return true;
  return (
    input.previousConversationId !== undefined &&
    input.conversationId !== undefined &&
    input.previousConversationId !== input.conversationId
  );
}

/** 两侧收展共用无过冲补间；拖动过阈值时略快，正常调宽立切。 */
export function sidePanelWidthTransition(input: {
  skip: boolean;
  cover?: boolean;
  snap?: boolean;
}): Transition {
  if (input.skip) return { duration: 0 };
  if (input.cover) return easeOutLayout;
  return { type: 'tween', duration: input.snap ? 0.22 : 0.26, ease: [0.32, 0.72, 0, 1] };
}
