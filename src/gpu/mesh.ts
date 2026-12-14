// Procedural meshes. Vertex layout: position.xyz, normal.xyz, uv.xy  (32 bytes).
export interface MeshData { vertices: Float32Array; indices: Uint32Array }
export interface Mesh { vbuf: GPUBuffer; ibuf: GPUBuffer; indexCount: number }

export const VERTEX_STRIDE = 32;
export const VERTEX_LAYOUT: GPUVertexBufferLayout = {
  arrayStride: VERTEX_STRIDE,
  attributes: [
    { shaderLocation: 0, offset: 0, format: 'float32x3' },
    { shaderLocation: 1, offset: 12, format: 'float32x3' },
    { shaderLocation: 2, offset: 24, format: 'float32x2' },
  ],
};

export function uploadMesh(device: GPUDevice, m: MeshData, label = 'mesh'): Mesh {
  const vbuf = device.createBuffer({ label: `${label}.v`, size: m.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(vbuf, 0, m.vertices);
  const ibuf = device.createBuffer({ label: `${label}.i`, size: m.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(ibuf, 0, m.indices);
  return { vbuf, ibuf, indexCount: m.indices.length };
}

class Builder {
  v: number[] = [];
  i: number[] = [];
  vert(p: number[], n: number[], uv: number[]) { this.v.push(p[0], p[1], p[2], n[0], n[1], n[2], uv[0], uv[1]); return this.v.length / 8 - 1; }
  tri(a: number, b: number, c: number) { this.i.push(a, b, c); }
  done(): MeshData { return { vertices: new Float32Array(this.v), indices: new Uint32Array(this.i) }; }
}

/**
 * Unit rounded box (-0.5..0.5) built as a sphere-projected cube: each face grid vertex is pushed
 * out from an inner box by a radius r, giving smooth bevels with correct normals.
 */
export function roundedBox(r = 0.12, seg = 4): MeshData {
  const b = new Builder();
  const inner = 0.5 - r;
  const faces: Array<{ n: number[]; u: number[]; v: number[] }> = [
    { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] }, { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
    { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] }, { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
    { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] }, { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
  ];
  const N = seg * 2 + 2; // grid resolution per face
  for (const f of faces) {
    const base = b.v.length / 8;
    for (let j = 0; j <= N; j++) {
      for (let i = 0; i <= N; i++) {
        const s = (i / N) * 2 - 1, t = (j / N) * 2 - 1;
        // point on the unit cube face
        const c = [0, 1, 2].map((k) => f.n[k] + f.u[k] * s + f.v[k] * t);
        // map to rounded box: clamp to inner box, then push out along the normalized offset
        const q = c.map((x) => Math.max(-inner, Math.min(inner, x * 0.5)));
        const d = [c[0] * 0.5 - q[0], c[1] * 0.5 - q[1], c[2] * 0.5 - q[2]];
        const len = Math.hypot(d[0], d[1], d[2]) || 1;
        const n = [d[0] / len, d[1] / len, d[2] / len];
        const p = [q[0] + n[0] * r, q[1] + n[1] * r, q[2] + n[2] * r];
        b.vert(p, n, [i / N, j / N]);
      }
    }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const a = base + j * (N + 1) + i;
      b.tri(a, a + 1, a + N + 2);
      b.tri(a, a + N + 2, a + N + 1);
    }
  }
  return b.done();
}

export function sphere(rings = 16, segs = 24): MeshData {
  const b = new Builder();
  for (let r = 0; r <= rings; r++) {
    const th = (r / rings) * Math.PI;
    for (let s = 0; s <= segs; s++) {
      const ph = (s / segs) * Math.PI * 2;
      const n = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
      b.vert(n, n, [s / segs, r / rings]);
    }
  }
  for (let r = 0; r < rings; r++) for (let s = 0; s < segs; s++) {
    const a = r * (segs + 1) + s;
    b.tri(a, a + 1, a + segs + 1);
    b.tri(a + 1, a + segs + 2, a + segs + 1);
  }
  return b.done();
}

/** Unit cylinder along Y (radius 0.5, height 1, centred) with caps. */
export function cylinder(segs = 32): MeshData {
  const b = new Builder();
  for (let k = 0; k <= 1; k++) {
    for (let s = 0; s <= segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const n = [Math.cos(a), 0, Math.sin(a)];
      b.vert([n[0] * 0.5, k - 0.5, n[2] * 0.5], n, [s / segs, k]);
    }
  }
  for (let s = 0; s < segs; s++) { const a = s, c = s + segs + 1; b.tri(a, c, a + 1); b.tri(a + 1, c, c + 1); }
  for (const y of [0.5, -0.5]) {
    const n = [0, Math.sign(y), 0];
    const c = b.vert([0, y, 0], n, [0.5, 0.5]);
    const start = b.v.length / 8;
    for (let s = 0; s <= segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      b.vert([Math.cos(a) * 0.5, y, Math.sin(a) * 0.5], n, [0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5]);
    }
    for (let s = 0; s < segs; s++) y > 0 ? b.tri(c, start + s + 1, start + s) : b.tri(c, start + s, start + s + 1);
  }
  return b.done();
}

/** Faceted octahedron (unit radius) — the mystic splitter crystal. */
export function octahedron(): MeshData {
  const b = new Builder();
  const P = [[1, 0, 0], [-1, 0, 0], [0, 1.35, 0], [0, -1.35, 0], [0, 0, 1], [0, 0, -1]];
  const F = [[2, 4, 0], [2, 0, 5], [2, 5, 1], [2, 1, 4], [3, 0, 4], [3, 5, 0], [3, 1, 5], [3, 4, 1]];
  for (const [a, c, d] of F) {
    const pa = P[a], pb = P[c], pc = P[d];
    const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(n[0], n[1], n[2]);
    const nn = [n[0] / l, n[1] / l, n[2] / l];
    const i0 = b.vert(pa, nn, [0.5, 0]), i1 = b.vert(pb, nn, [0, 1]), i2 = b.vert(pc, nn, [1, 1]);
    b.tri(i0, i1, i2);
  }
  return b.done();
}

/** Unit quad in XZ (-0.5..0.5), normal +Y. */
export function plane(nx = 1, nz = 1): MeshData {
  const b = new Builder();
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) b.vert([i / nx - 0.5, 0, j / nz - 0.5], [0, 1, 0], [i / nx, j / nz]);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i;
    b.tri(a, a + nx + 1, a + 1);
    b.tri(a + 1, a + nx + 1, a + nx + 2);
  }
  return b.done();
}
