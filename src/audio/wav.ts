// 32-bit float stereo WAV (format 3) — lossless for analysis.
export function encodeWavFloat32(L: Float32Array, R: Float32Array, sampleRate: number): Uint8Array {
  const n = L.length;
  const dataBytes = n * 2 * 4;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 3, true); v.setUint16(22, 2, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 8, true); v.setUint16(32, 8, true); v.setUint16(34, 32, true);
  str(36, 'data'); v.setUint32(40, dataBytes, true);
  const f = new Float32Array(buf, 44, n * 2);
  for (let i = 0; i < n; i++) { f[2 * i] = L[i]; f[2 * i + 1] = R[i]; }
  return new Uint8Array(buf);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(s);
}
