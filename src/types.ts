export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportInfo {
  width: number;
  height: number;
  dpr: number;
  title: string;
  url: string;
}

export interface DetectionResult {
  detected: boolean;
  reason: string;
  box: BoundingBox | null;
  confidence: number;
  source: 'astra-6.3' | 'dom-heuristic' | 'manual' | 'fullscreen';
  model?: string;
}

export interface ScreencastFrame {
  data: string; // base64 jpeg
  width: number;
  height: number;
  timestamp: number;
}

export interface RemotePointerEvent {
  type: 'move' | 'down' | 'up' | 'wheel';
  x: number;
  y: number;
  button?: 'left' | 'right' | 'middle';
  deltaY?: number;
}

export interface RemoteKeyEvent {
  type: 'text' | 'key';
  text?: string;
  key?: string;
}

export type HandoffStatus = 'waiting' | 'connected' | 'resumed' | 'cancelled' | 'timeout';

export interface HandoffSession {
  id: string;
  token: string;
  reason: string;
  status: HandoffStatus;
  createdAt: number;
  expiresAt: number;
  handoffUrl: string;
  viewport: ViewportInfo;
  focusBox: BoundingBox | null;
  detection: DetectionResult | null;
  note?: string;
  durationMs?: number;
}

export interface BrowserBridge {
  getViewport(): Promise<ViewportInfo>;
  captureScreenshot(): Promise<string>;
  detectModalBoxHeuristic(): Promise<BoundingBox | null>;
  startScreencast(onFrame: (frame: ScreencastFrame) => void): Promise<void>;
  stopScreencast(): Promise<void>;
  dispatchPointer(event: RemotePointerEvent): Promise<void>;
  dispatchKey(event: RemoteKeyEvent): Promise<void>;
  close(): Promise<void>;
}
