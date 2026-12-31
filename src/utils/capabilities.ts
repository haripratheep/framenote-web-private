import type { EngineCapabilities, ModelDtype } from '../types.ts';

/** Verified internal download sizes (not displayed in UI). */
export const MODEL_DOWNLOAD_MB = {
  q4f16: 376,
  q4: 547,
} as const;

export const MODEL_ID = 'onnx-community/cohere-transcribe-2.0-nano-ONNX';

interface GpuAdapterLike {
  features?: { has(name: string): boolean };
  info?: { vendor?: string; architecture?: string; description?: string };
}

interface NavigatorGpuLike {
  gpu?: {
    requestAdapter(): Promise<GpuAdapterLike | null>;
  };
}

/**
 * Feature-detects hardware acceleration without user-agent sniffing.
 */
export async function detectCapabilities(): Promise<EngineCapabilities> {
  const webCodecsAvailable = typeof globalThis.AudioDecoder === 'function';
  let webgpuAvailable = false;
  let shaderF16 = false;
  let adapterLabel: string | undefined;

  const nav = navigator as unknown as NavigatorGpuLike;
  if (nav.gpu && typeof nav.gpu.requestAdapter === 'function') {
    try {
      const adapter = await nav.gpu.requestAdapter();
      if (adapter) {
        webgpuAvailable = true;
        shaderF16 = Boolean(adapter.features?.has('shader-f16'));
        const info = adapter.info;
        const label = [info?.vendor, info?.description || info?.architecture]
          .filter(Boolean)
          .join(' ')
          .trim();
        adapterLabel = label || undefined;
      }
    } catch {
      webgpuAvailable = false;
      shaderF16 = false;
    }
  }

  const recommendedDevice = webgpuAvailable ? 'webgpu' : 'wasm';
  const recommendedDtype = webgpuAvailable && shaderF16 ? 'q4f16' : 'q4';

  return {
    webgpuAvailable,
    shaderF16,
    webCodecsAvailable,
    adapterLabel,
    recommendedDevice,
    recommendedDtype,
    estimatedDownloadMb: MODEL_DOWNLOAD_MB[recommendedDtype],
  };
}

/**
 * Returns true only when both encoder and decoder weights for the chosen
 * precision are already stored in the browser Cache API.
 */
export async function isModelCached(dtype: ModelDtype): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    const encData = dtype === 'q4f16' ? 'encoder_model_q4f16.onnx_data' : 'encoder_model_q4.onnx_data';
    const decData = dtype === 'q4f16' ? 'decoder_model_merged_q4f16.onnx_data' : 'decoder_model_merged_q4.onnx_data';
    const hasEnc = keys.some((req) => req.url.includes(encData));
    const hasDec = keys.some((req) => req.url.includes(decData));
    return hasEnc && hasDec;
  } catch {
    return false;
  }
}
