import { type DiffInput, parseInlineDiff } from './inlineDiff';
import type { RenderRequest } from './renderWorker';

self.onmessage = ({ data: { id, input } }: MessageEvent<RenderRequest<DiffInput>>) => {
  try {
    self.postMessage({ id, result: parseInlineDiff(input) });
  } catch {
    self.postMessage({ id, result: null });
  }
};
