// Texture helpers: upload a canvas with a full mip chain built by successive high-quality downscales.

export function mipCount(w: number, h: number) {
  return Math.floor(Math.log2(Math.max(w, h))) + 1;
}

/** Copy `src` into `tex` (array layer `layer`) at every mip level. */
export function uploadMipmapped(device: GPUDevice, src: OffscreenCanvas | HTMLCanvasElement, tex: GPUTexture, layer = 0, premultiplied = false) {
  let w = src.width, h = src.height;
  let level: OffscreenCanvas | HTMLCanvasElement = src;
  for (let mip = 0; mip < tex.mipLevelCount; mip++) {
    device.queue.copyExternalImageToTexture(
      { source: level },
      { texture: tex, mipLevel: mip, origin: [0, 0, layer], premultipliedAlpha: premultiplied },
      [w, h],
    );
    if (w === 1 && h === 1) break;
    const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
    const next = new OffscreenCanvas(nw, nh);
    const g = next.getContext('2d')!;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(level, 0, 0, w, h, 0, 0, nw, nh);
    level = next; w = nw; h = nh;
  }
}
