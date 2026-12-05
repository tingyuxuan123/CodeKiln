import os from 'node:os';

type NetworkInterfaceSnapshot = Record<
  string,
  readonly { address: string; family: string; internal: boolean }[] | undefined
>;
export function networkFingerprint(snapshot: NetworkInterfaceSnapshot): string {
  return JSON.stringify(
    Object.entries(snapshot)
      .flatMap(([name, entries]) =>
        (entries ?? [])
          .filter((entry) => !entry.internal)
          .map((entry) => [name, entry.family, entry.address].join('|'))
      )
      .sort()
  );
}

const DEFAULT_POLL_MS = 3_000;

export function startPairNetworkWatch(opts?: {
  pollMs?: number;
  readNics?: () => NetworkInterfaceSnapshot;
  onChange: () => void;
}): () => void {
  const pollMs = opts?.pollMs ?? DEFAULT_POLL_MS;
  const readNics = opts?.readNics ?? (() => os.networkInterfaces());
  let last = networkFingerprint(readNics());
  const timer = setInterval(() => {
    const next = networkFingerprint(readNics());
    if (next === last) return;
    last = next;
    opts?.onChange();
  }, pollMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
