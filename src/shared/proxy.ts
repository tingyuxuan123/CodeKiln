export type ProxyMode = 'system' | 'none' | 'custom';

export const PROXY_MODES = ['system', 'none', 'custom'] as const;

export const DEFAULT_NO_PROXY =
  'localhost, 127.0.0.1, ::1, 192.168.*.*, 10.*.*.*, *.local, host.docker.internal';

export const PROXY_ENV_KEYS = [
  'http_proxy',
  'https_proxy',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'GRPC_PROXY',
  'grpc_proxy',
  'no_proxy',
  'NO_PROXY',
] as const;

export type ProxyEnvKey = (typeof PROXY_ENV_KEYS)[number];
export type ProxyEnvPatch = Record<ProxyEnvKey, string | null>;

export function normalizeProxyMode(value: unknown): ProxyMode {
  return value === 'none' || value === 'custom' || value === 'system' ? value : 'system';
}

export function mergeNoProxy(defaultNoProxy: string, inheritedNoProxy: string): string {
  if (!inheritedNoProxy.trim()) return defaultNoProxy;
  const seen = new Set<string>();
  const items: string[] = [];
  for (const raw of `${defaultNoProxy},${inheritedNoProxy}`.split(',')) {
    const item = raw.trim();
    if (!item || seen.has(item)) continue;
    seen.add(item);
    items.push(item);
  }
  return items.join(', ');
}

export function parseResolveProxy(proxyString: string): string | null {
  const first = proxyString.split(';')[0]?.trim() ?? '';
  if (!first) return null;
  const [protocol, address] = first.split(/\s+/);
  const host = address?.trim();
  if (!host) return null;
  if (protocol === 'PROXY') return `http://${host}`;
  if (protocol === 'HTTPS') return `https://${host}`;
  return null;
}

export function isValidProxyUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

/** 把当前进程 env 里的代理键快照成完整 patch（缺失键为 null，便于接收方删除旧值）。 */
export function proxyEnvPatchFromEnv(env: Record<string, string | undefined>): ProxyEnvPatch {
  return Object.fromEntries(PROXY_ENV_KEYS.map((key) => [key, env[key] ?? null])) as ProxyEnvPatch;
}

export function proxyEnvPatch(proxyUrl: string | null, noProxy: string): ProxyEnvPatch {
  if (!proxyUrl) {
    return Object.fromEntries(PROXY_ENV_KEYS.map((key) => [key, null])) as ProxyEnvPatch;
  }
  return {
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    GRPC_PROXY: proxyUrl,
    grpc_proxy: proxyUrl,
    no_proxy: noProxy,
    NO_PROXY: noProxy,
  };
}

function stripHostBrackets(value: string): string {
  return value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
}

function stripOptionalPort(pattern: string): string {
  if (pattern.startsWith('[')) {
    const end = pattern.indexOf(']');
    return end > 0 ? pattern.slice(1, end) : pattern;
  }
  const colon = pattern.lastIndexOf(':');
  if (colon <= 0 || pattern.indexOf(':') !== colon) return pattern;
  return /^\d+$/.test(pattern.slice(colon + 1)) ? pattern.slice(0, colon) : pattern;
}

function matchesNoProxyPattern(host: string, rawPattern: string): boolean {
  const pattern = stripOptionalPort(rawPattern.trim().toLowerCase());
  if (!pattern) return false;
  if (pattern === '*') return true;
  if (host === pattern) return true;
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(2);
    return suffix.length > 0 && (host === suffix || host.endsWith(`.${suffix}`));
  }
  if (pattern.startsWith('.')) {
    const suffix = pattern.slice(1);
    return suffix.length > 0 && (host === suffix || host.endsWith(`.${suffix}`));
  }
  if (pattern.includes('*')) {
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^.]*');
    return new RegExp(`^${escaped}$`).test(host);
  }
  return false;
}

export function shouldBypassProxy(hostname: string, noProxy?: string): boolean {
  const host = stripHostBrackets(hostname.trim().toLowerCase());
  if (!host || !noProxy?.trim()) return false;
  for (const entry of noProxy.split(',')) {
    if (matchesNoProxyPattern(host, entry)) return true;
  }
  return false;
}
