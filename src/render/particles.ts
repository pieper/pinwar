// GPU particle system: CPU emits into two ring buffers (sparks / smoke) that live in one storage
// buffer; a compute pass integrates every particle each frame; two instanced draws render them.
// Emission is the only CPU->GPU traffic (a few KB per frame), so tens of thousands of firework
// stars cost almost nothing on the CPU.
import { PARTICLE_COMPUTE_WGSL, PARTICLE_FLOATS, PARTICLE_RENDER_WGSL, PK } from './fxshaders';
import { TILT, type V3 } from '../world';

export interface ParticleInit {
  p: ArrayLike<number>; v: ArrayLike<number>; life: number;
  color: ArrayLike<number>; size: number;
  drag?: number; grav?: number; kind?: number;
  delay?: number; streak?: number; bright?: number; growth?: number; seed?: number;
}

/** Anything that can accept particles (the GPU system, or a null sink in tests). */
export interface ParticleSink { emit(q: ParticleInit): void }

class Ring {
  head = 0;
  pending: Float32Array;
  count = 0;
  emitted = 0;
  constructor(public base: number, public cap: number) { this.pending = new Float32Array(PARTICLE_FLOATS * 512); }
  push(q: ParticleInit) {
    if (this.count >= this.cap) return;
    if ((this.count + 1) * PARTICLE_FLOATS > this.pending.length) {
      const d = new Float32Array(this.pending.length * 2); d.set(this.pending); this.pending = d;
    }
    const o = this.count++ * PARTICLE_FLOATS, d = this.pending;
    d[o] = q.p[0]; d[o + 1] = q.p[1]; d[o + 2] = q.p[2]; d[o + 3] = q.life;
    d[o + 4] = q.v[0]; d[o + 5] = q.v[1]; d[o + 6] = q.v[2]; d[o + 7] = q.life;
    d[o + 8] = q.color[0]; d[o + 9] = q.color[1]; d[o + 10] = q.color[2]; d[o + 11] = q.size;
    d[o + 12] = q.drag ?? 1.5; d[o + 13] = q.grav ?? 0.3; d[o + 14] = q.kind ?? PK.spark; d[o + 15] = q.seed ?? Math.random();
    d[o + 16] = q.delay ?? 0; d[o + 17] = q.streak ?? 0.03; d[o + 18] = q.bright ?? 1; d[o + 19] = q.growth ?? 0;
    this.emitted++;
  }
  flush(device: GPUDevice, buf: GPUBuffer) {
    let n = this.count, src = 0;
    while (n > 0) {
      const k = Math.min(n, this.cap - this.head);
      device.queue.writeBuffer(buf, (this.base + this.head) * PARTICLE_FLOATS * 4, this.pending.buffer, src * PARTICLE_FLOATS * 4, k * PARTICLE_FLOATS * 4);
      this.head = (this.head + k) % this.cap;
      src += k; n -= k;
    }
    this.count = 0;
  }
}

export class GpuParticles implements ParticleSink {
  buf: GPUBuffer;
  simUBO: GPUBuffer;
  computePipe: GPUComputePipeline;
  computeBG: GPUBindGroup;
  sparkPipe: GPURenderPipeline;
  smokePipe: GPURenderPipeline;
  renderBG: GPUBindGroup;
  sparks: Ring;
  smoke: Ring;
  total: number;
  tuneUBO: GPUBuffer;
  /** Live-tunable look: spark gain, smoke in-scatter gain, smoke opacity, soft cap on smoke radiance. */
  tune = { spark: 1, smokeLight: 0.05, smokeAlpha: 0.4, smokeMax: 0.5 };

  constructor(private device: GPUDevice, frameBGL: GPUBindGroupLayout, hdrFormat: GPUTextureFormat, depthFormat: GPUTextureFormat,
    sampleCount: number, sparkCap: number, smokeCap: number) {
    const d = device;
    this.sparks = new Ring(0, sparkCap);
    this.smoke = new Ring(sparkCap, smokeCap);
    this.total = sparkCap + smokeCap;
    // Zero-initialised => every slot starts dead (life 0).
    this.buf = d.createBuffer({ label: 'particles', size: this.total * PARTICLE_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.simUBO = d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    const cbgl = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    this.computePipe = d.createComputePipeline({
      label: 'particles-update', layout: d.createPipelineLayout({ bindGroupLayouts: [cbgl] }),
      compute: { module: d.createShaderModule({ label: 'particles-compute', code: PARTICLE_COMPUTE_WGSL }), entryPoint: 'update' },
    });
    this.computeBG = d.createBindGroup({ layout: cbgl, entries: [{ binding: 0, resource: { buffer: this.buf } }, { binding: 1, resource: { buffer: this.simUBO } }] });

    const rbgl = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.tuneUBO = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.renderBG = d.createBindGroup({ layout: rbgl, entries: [{ binding: 0, resource: { buffer: this.buf } }, { binding: 1, resource: { buffer: this.tuneUBO } }] });
    const mod = d.createShaderModule({ label: 'particles-render', code: PARTICLE_RENDER_WGSL });
    const layout = d.createPipelineLayout({ bindGroupLayouts: [frameBGL, rbgl] });
    const common = {
      layout, primitive: { topology: 'triangle-list' as GPUPrimitiveTopology },
      depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: 'less-equal' as GPUCompareFunction },
      multisample: { count: sampleCount },
    };
    this.sparkPipe = d.createRenderPipeline({
      label: 'sparks', ...common,
      vertex: { module: mod, entryPoint: 'vsSpark' },
      fragment: { module: mod, entryPoint: 'fsSpark', targets: [{ format: hdrFormat, blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } } }] },
    });
    this.smokePipe = d.createRenderPipeline({
      label: 'smoke', ...common,
      vertex: { module: mod, entryPoint: 'vsSmoke' },
      fragment: { module: mod, entryPoint: 'fsSmoke', targets: [{ format: hdrFormat, blend: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } } }] },
    });
  }

  emit(q: ParticleInit) {
    if ((q.kind ?? 0) === PK.smoke) this.smoke.push(q); else this.sparks.push(q);
  }

  /** Upload this frame's emissions and integrate everything. */
  update(enc: GPUCommandEncoder, dt: number, time: number) {
    this.sparks.flush(this.device, this.buf);
    this.smoke.flush(this.device, this.buf);
    const u = new ArrayBuffer(32);
    const f = new Float32Array(u), i = new Uint32Array(u);
    f[0] = dt; f[1] = time; i[2] = this.total; i[3] = 0;
    f[4] = 0; f[5] = Math.cos(TILT); f[6] = Math.sin(TILT); f[7] = 0;
    this.device.queue.writeBuffer(this.simUBO, 0, u);
    const t = this.tune;
    this.device.queue.writeBuffer(this.tuneUBO, 0, new Float32Array([t.spark, t.smokeLight, t.smokeAlpha, t.smokeMax]));
    if (dt <= 0) return;
    const pass = enc.beginComputePass({ label: 'particles' });
    pass.setPipeline(this.computePipe);
    pass.setBindGroup(0, this.computeBG);
    pass.dispatchWorkgroups(Math.ceil(this.total / 64));
    pass.end();
  }

  drawSmoke(pass: GPURenderPassEncoder) {
    pass.setPipeline(this.smokePipe);
    pass.setBindGroup(1, this.renderBG);
    pass.draw(6, this.smoke.cap, 0, this.smoke.base);
  }

  drawSparks(pass: GPURenderPassEncoder) {
    pass.setPipeline(this.sparkPipe);
    pass.setBindGroup(1, this.renderBG);
    pass.draw(6, this.sparks.cap, 0, 0);
  }

  stats() { return { sparkCap: this.sparks.cap, smokeCap: this.smoke.cap, sparksEmitted: this.sparks.emitted, smokeEmitted: this.smoke.emitted }; }
}

export const NULL_SINK: ParticleSink = { emit() {} };
export type { V3 };
