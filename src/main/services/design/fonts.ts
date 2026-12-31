import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

/** Fixed, read-only OS queries. Never interpolate a renderer argument, execute a shell or return paths. */
async function scan(platform: NodeJS.Platform): Promise<string> {
  const options = { timeout: 12000, maxBuffer: 24 * 1024 * 1024, windowsHide: true };
  switch (platform) {
    case 'darwin':
      return (await execute('/usr/sbin/system_profiler', ['SPFontsDataType', '-json'], options))
        .stdout;
    case 'linux':
      return (await execute('/usr/bin/fc-list', ['--format=%{family[0]}\\n'], options)).stdout;
    case 'win32':
      return (
        await execute(
          join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'),
          ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'],
          options
        )
      ).stdout;
    default:
      return '';
  }
}

function families(platform: NodeJS.Platform, data: string): string[] {
  const names = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== 'string') return;
    const family = value.trim();
    if (/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,119}$/u.test(family) && names.size < 5000)
      names.add(family);
  };
  if (platform === 'darwin') {
    const tree = JSON.parse(data);
    for (const file of tree.SPFontsDataType ?? []) {
      if (Array.isArray(file?.typefaces)) for (const face of file.typefaces) add(face?.family);
    }
  } else {
    for (const line of data.split(/\r?\n/)) {
      if (platform === 'linux') add(line);
      if (platform === 'win32') {
        const name = /^\s*(.+?)\s+\((?:TrueType|OpenType)\)\s+REG_\w+\s+/.exec(line)?.[1];
        for (const part of name?.split(' & ') ?? []) add(part);
      }
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

export function createFontLister(platform: NodeJS.Platform, read = scan) {
  let pending: Promise<string[]> | undefined;
  return () => {
    pending ??= read(platform)
      .then((data) => families(platform, data))
      .catch(() => []);
    return pending;
  };
}

export const listDesignFonts = createFontLister(process.platform);
