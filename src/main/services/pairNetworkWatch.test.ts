import { afterEach, describe, expect, it, vi } from 'vitest';
import { networkFingerprint, startPairNetworkWatch } from './pairNetworkWatch';

afterEach(() => {
  vi.useRealTimers();
});

describe('startPairNetworkWatch', () => {
  it('地址枚举顺序不影响指纹，地址或接口变化可被识别', () => {
    const a = { address: '192.168.1.8', family: 'IPv4', internal: false };
    const b = { address: '100.64.0.2', family: 'IPv4', internal: false };
    expect(networkFingerprint({ en0: [a, b] })).toBe(networkFingerprint({ en0: [b, a] }));
    expect(networkFingerprint({ en0: [a] })).not.toBe(networkFingerprint({ utun0: [a] }));
  });
  it('网卡指纹变化时立刻通知，相同指纹不重复触发', () => {
    vi.useFakeTimers();
    const snapshots = [
      { en0: [{ address: '192.168.1.8', family: 'IPv4' as const, internal: false }] },
      { en0: [{ address: '192.168.1.8', family: 'IPv4' as const, internal: false }] },
      {
        en0: [{ address: '192.168.1.8', family: 'IPv4' as const, internal: false }],
        utun4: [{ address: '100.64.0.2', family: 'IPv4' as const, internal: false }],
      },
    ];
    let i = 0;
    const onChange = vi.fn();
    const stop = startPairNetworkWatch({
      pollMs: 1_000,
      readNics: () => snapshots[Math.min(i++, snapshots.length - 1)]!,
      onChange,
    });
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(onChange).toHaveBeenCalledTimes(1);
    stop();
  });
});
