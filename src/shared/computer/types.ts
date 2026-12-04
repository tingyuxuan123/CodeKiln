export interface ComputerWindowInfo {
  id: string;
  app: string;
  title: string;
  pid?: number;
  x: number;
  y: number;
  width: number;
  height: number;
  focused?: boolean;
  minimized?: boolean;
}

export interface ComputerDisplayInfo {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor?: number;
}

export type ComputerPermissionState = 'granted' | 'denied' | 'unknown' | 'unsupported';

export interface ComputerCapabilities {
  platform: string;
  capture: boolean;
  input: boolean;
  ax: boolean;
  backgroundInput: boolean;
  clipboard: boolean;
  capturePermission: ComputerPermissionState;
  inputPermission: ComputerPermissionState;
  axPermission: ComputerPermissionState;
  detail?: string;
}

export interface ComputerScreenshot {
  mimeType: 'image/png';
  data: string;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  target: string;
  silent?: boolean;
}

export interface ComputerRunResult {
  text: string;
  returnValue?: unknown;
  screenshots: ComputerScreenshot[];
  capabilities: ComputerCapabilities;
}

export interface ComputerFileOpenReceipt {
  /** Launch Services accepting the request is not proof that the document opened. */
  status: 'submitted' | 'unknown';
  /** Only describes observations made during the bounded open action. */
  focus: 'unchanged' | 'restored' | 'yielded' | 'unconfirmed';
}

/** 被控 app 的规范身份：Main 从 pid 推导，不接受 guest/renderer 传入的路径 */
export interface ComputerAppIdentity {
  bundleId: string;
  name: string;
  path: string;
}

export interface ComputerAllowedApp extends ComputerAppIdentity {
  grantedAt: number;
  lastUsedAt?: number;
}
