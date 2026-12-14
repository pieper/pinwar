// WebGPU device/context acquisition, canvas sizing, quality tier detection and frame capture.

export type QualityTier = 'high' | 'medium' | 'low';

export interface Gpu {
  adapter: GPUAdapter;
  device: GPUDevice;
  context: GPUCanvasContext;
  canvas: HTMLCanvasElement;
  format: GPUTextureFormat;
  hasTimestamps: boolean;
  tier: QualityTier;
  adapterInfo: Record<string, string>;
  /** Device pixels. */
  width: number;
  height: number;
  dpr: number;
}

export function isMobileUA(): boolean {
  return /iPhone|iPad|iPod|Android/.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent)); // iPadOS
}

export async function initGpu(canvas: HTMLCanvasElement): Promise<Gpu> {
  if (!('gpu' in navigator) || !navigator.gpu) {
    throw new Error('WebGPU is not available in this browser (need Chrome 113+, Safari 26+ / iOS 26+).');
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter found.');

  const requiredFeatures: GPUFeatureName[] = [];
  const hasTimestamps = adapter.features.has('timestamp-query');
  if (hasTimestamps) requiredFeatures.push('timestamp-query');
  if (adapter.features.has('rg11b10ufloat-renderable')) requiredFeatures.push('rg11b10ufloat-renderable');

  const lim = adapter.limits;
  const device = await adapter.requestDevice({
    requiredFeatures,
    requiredLimits: {
      maxStorageBuffersPerShaderStage: Math.min(lim.maxStorageBuffersPerShaderStage, 10),
      maxComputeWorkgroupStorageSize: lim.maxComputeWorkgroupStorageSize,
      maxBufferSize: lim.maxBufferSize,
      maxStorageBufferBindingSize: lim.maxStorageBufferBindingSize,
    },
  });
  device.lost.then((info) => console.error(`WebGPU device lost (${info.reason}): ${info.message}`));
  device.addEventListener('uncapturederror', (e: any) => console.error('WebGPU error:', e.error?.message ?? e));

  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('Could not get a webgpu canvas context.');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({
    device,
    format,
    alphaMode: 'opaque',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });

  const info: any = (adapter as any).info ?? {};
  const adapterInfo: Record<string, string> = {
    vendor: String(info.vendor ?? ''), architecture: String(info.architecture ?? ''),
    device: String(info.device ?? ''), description: String(info.description ?? ''),
  };

  const mobile = isMobileUA();
  const forced = new URLSearchParams(location.search).get('quality') as QualityTier | null;
  const tier: QualityTier = forced ?? (mobile ? 'medium' : 'high');

  const gpu: Gpu = { adapter, device, context, canvas, format, hasTimestamps, tier, adapterInfo, width: 1, height: 1, dpr: 1 };
  resizeGpu(gpu);
  return gpu;
}

/** Sizes the canvas backing store to its CSS box × capped DPR. Returns true if it changed. */
export function resizeGpu(gpu: Gpu): boolean {
  const cap = gpu.tier === 'high' ? 2 : gpu.tier === 'medium' ? 2 : 1.5;
  const dpr = Math.min(window.devicePixelRatio || 1, cap);
  const rect = gpu.canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (w === gpu.width && h === gpu.height && dpr === gpu.dpr) return false;
  gpu.canvas.width = w;
  gpu.canvas.height = h;
  gpu.width = w;
  gpu.height = h;
  gpu.dpr = dpr;
  return true;
}
