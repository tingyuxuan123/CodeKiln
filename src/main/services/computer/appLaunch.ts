import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { ComputerError } from '@shared/computer/errors';
import type { ComputerAppIdentity } from '@shared/computer/types';
import { fileOpenExtension } from '@shared/fileOpening';

/** open(1) 认的是 .app 文件名或 bundle id，不是「系统设置」这种本地化显示名。 */
const GROUPS: Array<{ names: readonly string[]; bundle?: string; launch?: string }> = [
  {
    names: ['系统设置', '系统偏好设置', 'system settings', 'system preferences'],
    bundle: 'com.apple.systempreferences',
  },
  { names: ['访达', 'finder'], bundle: 'com.apple.finder' },
  { names: ['活动监视器', 'activity monitor'], bundle: 'com.apple.ActivityMonitor' },
  { names: ['文本编辑', 'textedit', 'text edit'], bundle: 'com.apple.TextEdit' },
  { names: ['微信', 'wechat', 'weixin'], launch: 'WeChat' },
];

export function resolveOpenArgs(name: string, opts?: { pane?: string }): string[] {
  if (opts?.pane !== undefined) {
    const url = resolveSettingsPaneUrl(opts.pane);
    if (!url) throw new Error(`Unsupported System Settings pane: ${opts.pane}`);
    return [url];
  }
  const key = name.trim().toLocaleLowerCase();
  if (!key) return ['-a', name];
  for (const group of GROUPS) {
    if (!group.names.some((item) => item.toLocaleLowerCase() === key)) continue;
    if (group.bundle) return ['-b', group.bundle];
    if (group.launch) return ['-a', group.launch];
  }
  return ['-a', name.trim()];
}

/** 向系统请求不激活；不能阻止目标应用自己切到前台。 */
export function backgroundOpenArgs(name: string, opts?: { pane?: string }): string[] {
  return ['-g', ...resolveOpenArgs(name, opts)];
}

export interface FileOpenRequest {
  path: string;
  bundleId: string;
}

/** Main-only snapshot of the document and its installed receiver, before prompting. */
export interface FileOpenTarget {
  file: string;
  app: ComputerAppIdentity;
  revision: string;
}

const DOCUMENT_EXTENSIONS = new Set(['.docx', '.xlsx', '.pptx', '.pdf', '.txt']);
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)+$/u;

function record(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw && typeof raw === 'object' && !Array.isArray(raw));
}

export function parseFileOpenRequest(raw: unknown): FileOpenRequest {
  if (!record(raw) || Object.keys(raw).some((key) => key !== 'path' && key !== 'options')) {
    throw new ComputerError('invalid-file-open', 'Pass one file path and {bundleId}.');
  }
  const { path: file, options } = raw;
  if (
    typeof file !== 'string' ||
    !file.startsWith('/') ||
    file.startsWith('//') ||
    file.length > 4096 ||
    /\p{Cc}/u.test(file)
  ) {
    throw new ComputerError('invalid-file-open', 'Pass an absolute local file path, not a URL.');
  }
  if (
    !record(options) ||
    Object.keys(options).some((key) => key !== 'bundleId') ||
    typeof options.bundleId !== 'string' ||
    options.bundleId.length > 255 ||
    !BUNDLE_ID.test(options.bundleId)
  ) {
    throw new ComputerError('invalid-file-open', 'Pass the exact installed application bundle ID.');
  }
  return { path: file, bundleId: options.bundleId };
}

function fileRevision(stat: ReturnType<typeof revisionStat>): string {
  return `${stat.dev}:${stat.ino}:${stat.ctimeNs}:${stat.mtimeNs}:${stat.size}`;
}

function revisionStat(file: string) {
  return statSync(file, { bigint: true });
}

/** Resolve only existing benign document types; never let Launch Services choose an executable. */
export function resolveFileOpenTarget(
  request: FileOpenRequest,
  registeredApps: (canonicalFile: string) => readonly ComputerAppIdentity[]
): FileOpenTarget {
  let document: { file: string; revision: string };
  try {
    const file = realpathSync(request.path);
    const stat = revisionStat(file);
    if (
      !DOCUMENT_EXTENSIONS.has(fileOpenExtension(path.basename(request.path))) ||
      !DOCUMENT_EXTENSIONS.has(fileOpenExtension(path.basename(file))) ||
      /\p{Cc}/u.test(file) ||
      !stat.isFile() ||
      (stat.mode & 0o111n) !== 0n
    )
      throw new Error('Unsupported document');
    document = { file, revision: fileRevision(stat) };
  } catch {
    throw new ComputerError(
      'invalid-file-open',
      'Only existing, non-executable local .docx, .xlsx, .pptx, .pdf, and .txt documents can be opened.'
    );
  }

  const matches = new Map<string, FileOpenTarget>();
  for (const app of registeredApps(document.file)) {
    if (app.bundleId !== request.bundleId || !path.isAbsolute(app.path)) continue;
    try {
      const canonical = realpathSync(app.path);
      const stat = revisionStat(canonical);
      if (!/\.app$/iu.test(canonical) || !stat.isDirectory()) continue;
      matches.set(canonical, {
        file: document.file,
        app: { ...app, path: canonical },
        revision: `${document.revision}/${fileRevision(stat)}`,
      });
    } catch {
      // Launch Services can retain registrations for bundles that have been removed.
    }
  }
  if (matches.size > 1) {
    throw new ComputerError(
      'app-unknown',
      'Multiple registered installations match that bundle ID.'
    );
  }
  const target = matches.values().next().value;
  if (!target) {
    throw new ComputerError(
      'app-unknown',
      'No installed app with that bundle ID is registered for this document.'
    );
  }
  return target;
}

export function backgroundFileOpenArgs(target: FileOpenTarget): string[] {
  return ['-g', '-a', target.app.path, '--', target.file];
}

export function appLaunchAliases(): Record<string, readonly string[]> {
  const map: Record<string, string[]> = {};
  for (const group of GROUPS) {
    for (const name of group.names) {
      map[name.toLocaleLowerCase()] = group.names.filter(
        (item) => item.toLocaleLowerCase() !== name.toLocaleLowerCase()
      );
    }
  }
  return map;
}

const SETTINGS_PANES: Record<string, string> = {
  外观: 'x-apple.systempreferences:com.apple.Appearance-Settings.extension',
  appearance: 'x-apple.systempreferences:com.apple.Appearance-Settings.extension',
  锁屏: 'x-apple.systempreferences:com.apple.Lock-Screen-Settings.extension',
  'lock screen': 'x-apple.systempreferences:com.apple.Lock-Screen-Settings.extension',
  lockscreen: 'x-apple.systempreferences:com.apple.Lock-Screen-Settings.extension',
  电池: 'x-apple.systempreferences:com.apple.Battery-Settings.extension',
  battery: 'x-apple.systempreferences:com.apple.Battery-Settings.extension',
  显示: 'x-apple.systempreferences:com.apple.Displays-Settings.extension',
  显示器: 'x-apple.systempreferences:com.apple.Displays-Settings.extension',
  displays: 'x-apple.systempreferences:com.apple.Displays-Settings.extension',
  通用: 'x-apple.systempreferences:com.apple.LocalSettings.extension',
  general: 'x-apple.systempreferences:com.apple.LocalSettings.extension',
};

export function resolveSettingsPaneUrl(pane: string): string | undefined {
  const key = pane.trim().toLocaleLowerCase();
  return key ? (SETTINGS_PANES[key] ?? SETTINGS_PANES[pane.trim()]) : undefined;
}
