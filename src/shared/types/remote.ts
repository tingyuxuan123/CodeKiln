import type { PairCreatedSession, PairQueueAction, PairSessionConfig } from './pair';

export type RemoteScope = 'read' | 'operate';
export interface RemoteDevice {
  id: string;
  name: string;
  model: string;
  scope: RemoteScope;
  pairedAt: number;
}
export interface RemoteDeviceStatus extends RemoteDevice {
  online: boolean;
  transport?: 'direct' | 'relay';
  standby: boolean;
  rttMs?: number;
}
export interface RemoteStatus {
  name: string;
  secureStorage: boolean;
  error?: string;
  relay: { origin?: string; state: string; rttMs?: number; pinned: boolean };
  direct: { enabled: boolean; port: number; addresses: string[] };
  pairing?: { inviteUri: string; expiresAt: number };
  pending?: { id: string; name: string; model: string; code: string };
  devices: RemoteDeviceStatus[];
}
export interface RemoteActionResult {
  ok: boolean;
  error?: string;
}
export type RemoteRendererAction =
  | { kind: 'created'; session: PairCreatedSession; sessionFile: string }
  | { kind: 'discard-created'; sessionId: string }
  | { kind: 'config'; config: PairSessionConfig }
  | { kind: 'queue'; action: PairQueueAction };
export interface RemoteRendererRequest {
  id: string;
  action: RemoteRendererAction;
}
