import { parentPort } from 'node:worker_threads';
import { encodeOpaqueBgraToPng } from './pngEncode';

parentPort?.on('message', ({ id, bitmap, width, height }) => {
  try {
    parentPort?.postMessage({
      id,
      data: encodeOpaqueBgraToPng(bitmap, width, height).toString('base64'),
    });
  } catch {
    parentPort?.postMessage({ id, error: 'PNG encoding failed' });
  }
});
