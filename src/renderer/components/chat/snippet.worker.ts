import type { RenderRequest } from './renderWorker';
import { highlightSnippet } from './snippetGrammar';

self.onmessage = async ({
  data: { id, input },
}: MessageEvent<RenderRequest<{ code: string; language: string }>>) => {
  const result = await highlightSnippet(input).catch(() => null);
  self.postMessage({ id, result });
};
