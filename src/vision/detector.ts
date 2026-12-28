import type { AppConfig } from '../config.js';
import type { BoundingBox, DetectionResult, ViewportInfo } from '../types.js';

export interface DetectOptions {
  manualBox?: BoundingBox | null;
  domFallbackBox?: BoundingBox | null;
  hint?: string;
}

export function expandAndClampBox(
  box: BoundingBox,
  viewport: ViewportInfo,
  paddingRatio = 0.12
): BoundingBox {
  const padX = Math.max(16, Math.round(box.width * paddingRatio));
  const padY = Math.max(16, Math.round(box.height * paddingRatio));
  const x = Math.max(0, Math.round(box.x - padX));
  const y = Math.max(0, Math.round(box.y - padY));
  const width = Math.min(viewport.width - x, Math.round(box.width + padX * 2));
  const height = Math.min(viewport.height - y, Math.round(box.height + padY * 2));
  return {
    x,
    y,
    width: Math.max(80, width),
    height: Math.max(80, height),
  };
}

export async function detectFocusRegion(
  screenshotBase64: string,
  viewport: ViewportInfo,
  config: AppConfig,
  options: DetectOptions = {}
): Promise<DetectionResult> {
  if (options.manualBox) {
    return {
      detected: true,
      reason: options.hint || 'Manual focus region provided',
      box: expandAndClampBox(options.manualBox, viewport, 0.05),
      confidence: 1,
      source: 'manual',
    };
  }

  // Primary: GPT-6.3 Astra multimodal vision detection (when API key is configured)
  if (config.openaiApiKey && screenshotBase64) {
    try {
      const astraResult = await callAstraVision(screenshotBase64, viewport, config, options.hint);
      if (astraResult) {
        return astraResult;
      }
    } catch (err) {
      console.error('[vision] Astra detection failed, falling back:', (err as Error).message);
    }
  }

  // Fallback 1: DOM heuristic modal/iframe bounding box
  if (options.domFallbackBox) {
    return {
      detected: true,
      reason: options.hint || 'Detected interactive dialog via DOM heuristic',
      box: expandAndClampBox(options.domFallbackBox, viewport, 0.1),
      confidence: 0.75,
      source: 'dom-heuristic',
    };
  }

  // Fallback 2: Full viewport
  return {
    detected: false,
    reason: options.hint || 'Showing full browser viewport',
    box: null,
    confidence: 0.5,
    source: 'fullscreen',
  };
}

async function callAstraVision(
  screenshotBase64: string,
  viewport: ViewportInfo,
  config: AppConfig,
  hint?: string
): Promise<DetectionResult | null> {
  const prompt = [
    'You are a UI region locator for a Human-in-the-Loop remote handoff tool.',
    'The human user will manually interact with a verification challenge, login modal, 2FA prompt, or confirmation dialog on their mobile phone.',
    'Inspect the screenshot and locate the tight bounding box of the interactive verification/login/confirmation region so we can zoom into it on a phone screen.',
    hint ? `Context hint from the agent: "${hint}"` : '',
    'Return ONLY valid JSON with this exact schema:',
    '{"detected": boolean, "reason": string, "confidence": number, "box": {"x": number, "y": number, "width": number, "height": number} | null}',
    'All coordinates in "box" MUST be normalized floats between 0 and 1 relative to the full image width and height.',
  ]
    .filter(Boolean)
    .join('\n');

  const response = await fetch(`${config.openaiBaseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.openaiApiKey}`,
    },
    body: JSON.stringify({
      model: config.visionModel,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            {
              type: 'image_url',
              image_url: {
                url: `data:image/jpeg;base64,${screenshotBase64}`,
                detail: 'high',
              },
            },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }

  const payload = (await response.json()) as any;
  const content = payload?.choices?.[0]?.message?.content;
  if (!content || typeof content !== 'string') {
    return null;
  }

  const parsed = JSON.parse(content);
  let pixelBox: BoundingBox | null = null;
  if (
    parsed.box &&
    typeof parsed.box.x === 'number' &&
    typeof parsed.box.y === 'number' &&
    typeof parsed.box.width === 'number' &&
    typeof parsed.box.height === 'number'
  ) {
    const rawBox: BoundingBox = {
      x: parsed.box.x * viewport.width,
      y: parsed.box.y * viewport.height,
      width: parsed.box.width * viewport.width,
      height: parsed.box.height * viewport.height,
    };
    pixelBox = expandAndClampBox(rawBox, viewport, 0.12);
  }

  return {
    detected: Boolean(parsed.detected),
    reason: String(parsed.reason || hint || 'Human action required'),
    box: pixelBox,
    confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.9,
    source: 'astra-6.3',
    model: config.visionModel,
  };
}
