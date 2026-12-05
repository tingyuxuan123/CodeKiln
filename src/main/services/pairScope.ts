import type { RemoteScope } from '@shared/types/remote';

/** 只读设备的 RPC 白名单；其余（含未来新增）一律默认拒绝。 */
const READ_SCOPE_COMMANDS: ReadonlySet<string> = new Set([
  'host.info',
  'catalog.get',
  'sessions.open',
  'sessions.close',
  'sessions.history',
  'files.list',
  'files.read',
  'images.get',
]);

export const deviceScope = (device: { scope?: unknown }): RemoteScope =>
  device.scope === 'operate' ? 'operate' : 'read';

export const commandAllowedForScope = (scope: RemoteScope, type: string): boolean =>
  scope === 'operate' || READ_SCOPE_COMMANDS.has(type);

export const isPairScope = (value: unknown): value is RemoteScope =>
  value === 'read' || value === 'operate';
