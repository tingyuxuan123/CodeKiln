import { spawn } from 'node:child_process';
import { ComputerError, StaleRefError } from '@shared/computer/errors';

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const MAX_OUTPUT = 48 * 1024 * 1024;
const UNKNOWN_EFFECT = 'Check the current window before continuing; do not repeat the action.';

export function decodeSlipwingReply(text: string): unknown {
  const invalid = () =>
    new ComputerError('slipwing-protocol', `Slipwing returned invalid JSON. ${UNKNOWN_EFFECT}`);
  let reply: Record<string, unknown>;
  try {
    reply = record(JSON.parse(text));
  } catch {
    throw invalid();
  }
  if (typeof reply.ok !== 'boolean') throw invalid();
  const data = record(reply.ok ? reply.data : reply.error);
  const receipt = (error: ComputerError, fallback?: string) => {
    const source = record(data.disposition);
    const delivery = ['not_delivered', 'delivered_verified', 'delivered_unverified'].includes(
      String(source.delivery)
    )
      ? source.delivery
      : undefined;
    const retry = ['safe', 'unsafe'].includes(String(source.retry)) ? source.retry : undefined;
    return Object.assign(error, {
      nativeCode: typeof data.code === 'string' ? data.code.slice(0, 80) : fallback,
      ...(delivery ? { disposition: { delivery, ...(retry ? { retry } : {}) } } : {}),
    });
  };
  const action = record(data.after_action ?? record(data.details).after_action ?? data);
  if (
    data.code === 'FOREGROUND_TAKEN' ||
    record(record(action.details).foreground).outcome === 'taken'
  ) {
    throw receipt(
      new ComputerError(
        'foreground-taken',
        `The target app took the foreground. Ask the user to switch back. ${UNKNOWN_EFFECT}`
      ),
      'FOREGROUND_TAKEN'
    );
  }
  if (reply.ok) {
    if (!Object.hasOwn(reply, 'data')) throw invalid();
    return reply.data;
  }
  if (
    data.code === 'STALE_REF' ||
    data.code === 'STALE_SNAPSHOT' ||
    data.code === 'SNAPSHOT_NOT_FOUND'
  ) {
    throw receipt(new StaleRefError('Slipwing reference'));
  }
  if (data.code === 'INPUT_NOT_ALLOWED' || data.code === 'INPUT_BUSY') {
    throw receipt(new ComputerError('slipwing-input-refused', `${data.code}: No input was sent.`));
  }
  const code = typeof data.code === 'string' ? data.code.slice(0, 80) : 'ACTION_FAILED';
  const message = typeof data.message === 'string' ? `: ${data.message.slice(0, 480)}` : '';
  const refused = record(data.disposition).delivery === 'not_delivered';
  throw receipt(
    new ComputerError(
      'slipwing-action',
      `${code}${message}. ${refused ? 'No input was sent.' : `Input may have been delivered. ${UNKNOWN_EFFECT}`}`
    )
  );
}

/** No shell, no retries. The caller must keep its lease until close, not just until kill(). */
export function runDesktopProcess(
  file: string,
  args: string[],
  options: {
    input?: string;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    timeoutMs?: number;
    allowFailureReply?: boolean;
    onOutput?: (chunk: string) => void;
  } = {}
): Promise<string> {
  const { signal } = options;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      env: options.env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let failure: unknown;
    const stop = (error: unknown) => {
      if (failure) return;
      failure = error;
      child.kill();
    };
    const abort = () => stop(signal?.reason);
    const timer = setTimeout(
      () => stop(new ComputerError('slipwing-timeout', `Slipwing timed out. ${UNKNOWN_EFFECT}`)),
      options.timeoutMs ?? 15_000
    );
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      if (failure) return;
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT) {
        stop(
          new ComputerError('slipwing-protocol', `Slipwing reply is too large. ${UNKNOWN_EFFECT}`)
        );
        return;
      }
      chunks.push(chunk);
      options.onOutput?.(chunk.toString('utf8'));
    });
    child.stdin.on('error', () => {
      // A rejected command can close stdin before consuming its payload. Read its JSON receipt.
    });
    child.on('error', () => {
      failure ??= new ComputerError(
        'slipwing-unavailable',
        'Could not start the bundled Slipwing process.'
      );
    });
    child.once('close', (code, termination) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (failure) return reject(failure);
      if (termination || (code !== 0 && !(options.allowFailureReply && bytes))) {
        return reject(
          new ComputerError('slipwing-exit', `Slipwing exited without a receipt. ${UNKNOWN_EFFECT}`)
        );
      }
      resolve(Buffer.concat(chunks, bytes).toString('utf8'));
    });
    if (signal?.aborted) abort();
    child.stdin.end(options.input, 'utf8');
  });
}
