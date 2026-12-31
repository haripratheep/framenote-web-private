import type { EngineCapabilities } from '../types.ts';

/** Verified Hugging Face ONNX download sizes including tokenizers (decimal MB). */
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
 * Feature-detects WebGPU, shader-f16, and WebCodecs without user-agent sniffing.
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
