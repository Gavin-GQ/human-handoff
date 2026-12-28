import type {
  BoundingBox,
  BrowserBridge,
  RemoteKeyEvent,
  RemotePointerEvent,
  ScreencastFrame,
  ViewportInfo,
} from '../types.js';

// Minimal 1x1 JPEG base64 used for unit tests and lightweight mock streaming
const SAMPLE_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

export class MockBrowserBridge implements BrowserBridge {
  public pointerEvents: RemotePointerEvent[] = [];
  public keyEvents: RemoteKeyEvent[] = [];
  private timer: NodeJS.Timeout | null = null;
  private viewport: ViewportInfo;
  private mockFocusBox: BoundingBox | null;

  constructor(
    viewport: Partial<ViewportInfo> = {},
    mockFocusBox: BoundingBox | null = { x: 420, y: 200, width: 440, height: 300 }
  ) {
    this.viewport = {
      width: viewport.width ?? 1280,
      height: viewport.height ?? 720,
      dpr: viewport.dpr ?? 1,
      title: viewport.title ?? 'Demo Verification Page',
      url: viewport.url ?? 'https://example.local/verify-demo',
    };
    this.mockFocusBox = mockFocusBox;
  }

  async getViewport(): Promise<ViewportInfo> {
    return { ...this.viewport };
  }

  async captureScreenshot(): Promise<string> {
    return SAMPLE_JPEG_BASE64;
  }

  async detectModalBoxHeuristic(): Promise<BoundingBox | null> {
    return this.mockFocusBox ? { ...this.mockFocusBox } : null;
  }

  async startScreencast(onFrame: (frame: ScreencastFrame) => void): Promise<void> {
    const push = () => {
      onFrame({
        data: SAMPLE_JPEG_BASE64,
        width: this.viewport.width,
        height: this.viewport.height,
        timestamp: Date.now(),
      });
    };
    push();
    this.timer = setInterval(push, 500);
  }

  async stopScreencast(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async dispatchPointer(event: RemotePointerEvent): Promise<void> {
    this.pointerEvents.push(event);
  }

  async dispatchKey(event: RemoteKeyEvent): Promise<void> {
    this.keyEvents.push(event);
  }

  async close(): Promise<void> {
    await this.stopScreencast();
  }
}
