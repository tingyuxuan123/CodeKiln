const remote =
  /^(?:https:\/\/|ssh:\/\/git@)(\[[a-fA-F0-9:.]+\]|[a-zA-Z0-9.-]+)(?::([1-9]\d{0,4}))?\/(.+)$/;
const scp = /^git@(\[[a-fA-F0-9:.]+\]|[a-zA-Z0-9.-]+):(.+)$/;
const hostLabel = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const pathPart = /^[\p{L}\p{Nd}_][\p{L}\p{M}\p{Nd}_.-]*$/u;
const windowsDevice = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function validHost(host: string): boolean {
  const ipv6 = host.startsWith('[');
  if (host.length > 253 || (!ipv6 && !host.split('.').every((part) => hostLabel.test(part))))
    return false;
  try {
    // 只用 URL 校验 IP，拒绝可被改写为别的主机名的缩写或非十进制 IPv4。
    const parsed = new URL(`https://${host}/`);
    return ipv6 || parsed.hostname === host.toLowerCase();
  } catch {
    return false;
  }
}

/** 直接校验 Git 会收到的原文，不能先用 URL 自动补斜杠、去掉路径段或解码转义。 */
export function parseDesignGitUrl(value: unknown): { url: string; name: string } | null {
  if (typeof value !== 'string' || value.length > 4096) return null;
  const url = value.trim();
  if (!url.isWellFormed() || /[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(url)) return null;
  const uri = remote.exec(url);
  const short = uri ? null : scp.exec(url);
  const host = uri?.[1] ?? short?.[1];
  const path = uri?.[3] ?? short?.[2];
  if (!host || !path || !validHost(host) || (uri?.[2] && Number(uri[2]) > 65535)) return null;

  const parts = path.replace(/\/$/, '').split('/');
  if (parts.some((part) => !pathPart.test(part) || part.includes('..') || part.endsWith('.')))
    return null;
  const name = parts[parts.length - 1].replace(/\.git$/i, '');
  if (name.length > 120 || new TextEncoder().encode(name).length > 255 || windowsDevice.test(name))
    return null;
  return { url, name };
}
