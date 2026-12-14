// Raw-WebGPU renderer: shadow pass -> MSAA HDR forward pass -> bloom chain -> composite.
import { mat4, vec3 } from 'wgpu-matrix';
import type { Gpu } from '../gpu/device';
import { cylinder, octahedron, plane, roundedBox, sphere, uploadMesh, VERTEX_LAYOUT, type Mesh } from '../gpu/mesh';
import { FX_WGSL, glyphOverlayWGSL, MAX_LIGHTS, OBJECT_WGSL, PLAYFIELD_WGSL, POST_WGSL, COMMON } from './shaders';
import { hazeWGSL } from './fxshaders';
import { GpuParticles } from './particles';
import { buildGlyphAtlas, ATLAS_COLS } from './glyphs';
import { buildPlayfieldInlay, INLAY_RECT } from './inlay';
import { buildTileMotifs } from './tilemotifs';
import { mipCount, uploadMipmapped } from './texutil';
import type { Camera } from './camera';
import { S, tableMatrix, TABLE_D, localToWorld, type V3 } from '../world';
import { CELL, DANGER_ROW, LAUNCH_Y, TOP_OFFSET } from '../sim/constants';

const HDR = 'rgba16float' as const;
const DEPTH = 'depth24plus' as const;
const SHADOW = 'depth32float' as const;
export const INSTANCE_FLOATS = 32;
export const GLYPH_FLOATS = 12;
export const FX_FLOATS = 11;
export const LIGHT_FLOATS = 12;

/** Growable float array for per-frame instance/vertex data. */
export class FloatList {
  data: Float32Array;
  count = 0; // elements (not floats)
  constructor(public stride: number, cap = 64) { this.data = new Float32Array(stride * cap); }
  reset() { this.count = 0; }
  alloc(): number {
    if ((this.count + 1) * this.stride > this.data.length) {
      const d = new Float32Array(this.data.length * 2);
      d.set(this.data);
      this.data = d;
    }
    return this.count++ * this.stride;
  }
  get floats() { return this.count * this.stride; }
}

export interface FrameScene {
  boxes: FloatList; spheres: FloatList; cylinders: FloatList; octas: FloatList;
  glyphs: FloatList; fx: FloatList; lights: FloatList;
  time: number; dt: number; exposure: number; danger: number; fever: number; phase: number; launchX: number; dynasty: number;
  /** Volumetric haze density multiplier (0 disables the haze pass). */
  haze: number;
  keyIntensity: number; ambient: number; bloom: number;
  backglass: {
    model: Float32Array; intensity: number;
    /** Announce highlight: rect [u0, v0, u1, v1] in texture UV, neon colour, strength 0..1, circle or frame. */
    highlight: { rect: [number, number, number, number]; color: [number, number, number]; amount: number; circle: boolean } | null;
  } | null;
  /** The jackpot-reel LCD (a second lit panel in front of the backglass), when it is up. */
  lcd: { model: Float32Array; intensity: number } | null;
}

export function newScene(): FrameScene {
  return {
    boxes: new FloatList(INSTANCE_FLOATS), spheres: new FloatList(INSTANCE_FLOATS),
    cylinders: new FloatList(INSTANCE_FLOATS), octas: new FloatList(INSTANCE_FLOATS),
    glyphs: new FloatList(GLYPH_FLOATS, 256), fx: new FloatList(FX_FLOATS, 4096), lights: new FloatList(LIGHT_FLOATS, MAX_LIGHTS),
    time: 0, dt: 0, haze: 1, exposure: 1, danger: 0, fever: 0, phase: 0, launchX: 220, dynasty: 0,
    keyIntensity: 1, ambient: 1, bloom: 1, backglass: null, lcd: null,
  };
}

/**
 * Per-dynasty look. grade = [shadow tint r,g,b, contrast, highlight r,g,b, saturation]; lattice picks the
 * carved Chinese window over the venetian blinds for the key light's gobo.
 */
const DYNASTY_LOOK: Array<{ grade: number[]; lattice: boolean }> = [
  { grade: [0.012, -0.003, -0.006, 1.0, 1.06, 0.98, 0.86, 1.0], lattice: true },    // Tang: cinnabar & gold
  { grade: [-0.008, 0.007, 0.002, 1.04, 1.07, 0.99, 0.84, 1.04], lattice: false },  // 1928 Bund: jade shadows, amber lamps
  { grade: [0.016, -0.004, -0.01, 1.1, 1.1, 0.95, 0.8, 1.02], lattice: true },     // Three Kingdoms: inferno
  { grade: [-0.004, -0.002, 0.02, 1.05, 1.04, 0.94, 1.06, 1.0], lattice: false },  // Midnight Jazz: sapphire & rose
  { grade: [-0.01, 0.012, 0.012, 1.06, 1.08, 0.97, 0.82, 0.96], lattice: true },   // Shang Mythos: oracle teal & flame
  { grade: [-0.004, -0.002, 0.006, 1.14, 1.06, 0.96, 1.02, 0.8], lattice: false }, // Nine Heavens Noir: hard, near-monochrome
];

const PANEL_WGSL = COMMON + /* wgsl */ `
// params: x intensity, y time, z texture aspect (w/h), w highlight is a circle
struct Panel { model: mat4x4f, params: vec4f, hlRect: vec4f, hlColor: vec4f };
@group(1) @binding(0) var<uniform> PN: Panel;
@group(1) @binding(1) var tex: texture_2d<f32>;
@group(1) @binding(2) var texSampler: sampler;
struct VOut { @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) wpos: vec3f };
@vertex fn vs(@location(0) pos: vec3f, @location(1) nrm: vec3f, @location(2) uv: vec2f) -> VOut {
  let wp = PN.model * vec4f(pos, 1.0);
  var o: VOut; o.clip = F.viewProj * wp; o.uv = vec2f(uv.x, uv.y); o.wpos = wp.xyz; return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let c = textureSample(tex, texSampler, i.uv).rgb;
  // Light-box: emissive art, plus a glossy glass sheen from the environment
  let N = normalize((PN.model * vec4f(0.0, 1.0, 0.0, 0.0)).xyz);
  let V = normalize(F.camPos.xyz - i.wpos);
  let fres = 0.04 + 0.96 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  let lin = pow(c, vec3f(2.2));
  var col = lin * PN.params.x;
  // Announce highlight: the lit frame brightens and a pulsing neon tube runs round its edge.
  let amt = PN.hlColor.w;
  if (amt > 0.0) {
    let asp = PN.params.z;
    let p = vec2f(i.uv.x * asp, i.uv.y);
    let r0 = vec2f(PN.hlRect.x * asp, PN.hlRect.y);
    let r1 = vec2f(PN.hlRect.z * asp, PN.hlRect.w);
    let ctr = (r0 + r1) * 0.5;
    let hs = (r1 - r0) * 0.5;
    let q = abs(p - ctr) - hs;
    let dBox = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
    let d = select(dBox, length(p - ctr) - hs.x, PN.params.w > 0.5) * 496.0; // in backglass pixels
    let pulse = 0.7 + 0.3 * sin(PN.params.y * 10.0);
    let tube = exp(-abs(d + 1.0) * 0.6) * 3.0;
    let halo = exp(-max(d, 0.0) * 0.12) * 0.6 * step(0.0, d);
    col = col * (1.0 + select(0.0, 0.45 * amt * pulse, d < 0.0)) + PN.hlColor.rgb * amt * pulse * (tube + halo);
  }
  return vec4f(col + envColor(reflect(-V, N), 0.03) * fres, 1.0);
}
`;

interface RT { tex: GPUTexture; view: GPUTextureView }

export class Renderer {
  device: GPUDevice;
  frameBGL: GPUBindGroupLayout;
  frameUBO: GPUBuffer;
  lightBuf: GPUBuffer;
  frameBG!: GPUBindGroup;
  frameBGShadow!: GPUBindGroup;
  shadowTex: GPUTexture;
  shadowView: GPUTextureView;
  shadowSize: number;
  dummyDepth: GPUTexture;
  linearSampler: GPUSampler;
  cmpSampler: GPUSampler;

  meshes: { box: Mesh; sphere: Mesh; cyl: Mesh; octa: Mesh; plane: Mesh; panel: Mesh };
  objPipe: GPURenderPipeline;
  objBG: GPUBindGroup;
  /** Anisotropic trilinear sampler for the inlay and tile-face textures. */
  texSampler: GPUSampler;
  shadowPipe: GPURenderPipeline;
  pfPipe: GPURenderPipeline;
  pfBG: GPUBindGroup;
  pfUBO: GPUBuffer;
  /** Inlay texture size and CPU build time (ms), for perf reports. */
  inlayInfo = { width: 0, height: 0, ms: 0 };
  glyphPipe: GPURenderPipeline;
  glyphBG!: GPUBindGroup;
  private glyphBGL: GPUBindGroupLayout;
  private atlasView: GPUTextureView;
  particles: GpuParticles;
  hazePipe: GPURenderPipeline;
  hazeBG!: GPUBindGroup;
  private hazeBGL: GPUBindGroupLayout;
  hazeUBO: GPUBuffer;
  hazeLights: number;
  /** Live-tunable haze: density scale, base (clear-air) scattering, core softening (m). */
  hazeTune = { density: 0.0012, base: 0.06, core: 0.03 };
  /** Key-light window (debug-tunable): strength of the slat/lattice shadows, density of the light shafts. */
  gobo = { strength: 0.9, shafts: 0, lattice: null as number | null };
  private gradeCur = new Float32Array(8);
  private latticeCur = 0;
  private gradeInit = false;
  fxPipe: GPURenderPipeline;
  panelPipe: GPURenderPipeline;
  panelUBO: GPUBuffer;
  panelBG!: GPUBindGroup;
  panelTex: GPUTexture | null = null;
  private panelAspect = 2;
  lcdUBO!: GPUBuffer;
  lcdBG!: GPUBindGroup;
  lcdTex: GPUTexture | null = null;
  private lcdAspect = 2;

  instBufs: Record<string, { buf: GPUBuffer; size: number }> = {};

  // post
  postBGL: GPUBindGroupLayout;
  prefilterPipe: GPURenderPipeline;
  downPipe: GPURenderPipeline;
  upPipe: GPURenderPipeline;
  compositePipe: GPURenderPipeline;
  postUBOs: GPUBuffer[] = [];

  msaaColor!: RT; msaaDepth!: RT; hdr!: RT; bloom: RT[] = [];
  width = 0; height = 0;
  sampleCount: number;
  bloomLevels: number;

  // timing
  querySet: GPUQuerySet | null = null;
  queryBuf: GPUBuffer | null = null;
  queryRead: GPUBuffer | null = null;
  gpuMs: Record<string, number> = {};
  private queryPending = false;

  constructor(public gpu: Gpu) {
    const d = (this.device = gpu.device);
    this.sampleCount = 4;
    this.bloomLevels = gpu.tier === 'high' ? 6 : 5;
    this.shadowSize = gpu.tier === 'high' ? 2048 : 1024;

    this.frameBGL = d.createBindGroupLayout({
      label: 'frame',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
      ],
    });
    this.frameUBO = d.createBuffer({ size: 576, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.lightBuf = d.createBuffer({ size: MAX_LIGHTS * LIGHT_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.shadowTex = d.createTexture({ size: [this.shadowSize, this.shadowSize], format: SHADOW, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    this.shadowView = this.shadowTex.createView();
    this.dummyDepth = d.createTexture({ size: [1, 1], format: SHADOW, usage: GPUTextureUsage.TEXTURE_BINDING });
    this.cmpSampler = d.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' });
    this.linearSampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    const mkFrameBG = (depthView: GPUTextureView) => d.createBindGroup({
      layout: this.frameBGL,
      entries: [
        { binding: 0, resource: { buffer: this.frameUBO } },
        { binding: 1, resource: { buffer: this.lightBuf } },
        { binding: 2, resource: depthView },
        { binding: 3, resource: this.cmpSampler },
      ],
    });
    this.frameBG = mkFrameBG(this.shadowView);
    this.frameBGShadow = mkFrameBG(this.dummyDepth.createView());

    this.meshes = {
      box: uploadMesh(d, roundedBox(0.14, 3), 'box'),
      sphere: uploadMesh(d, sphere(18, 28), 'sphere'),
      cyl: uploadMesh(d, cylinder(40), 'cyl'),
      octa: uploadMesh(d, octahedron(), 'octa'),
      plane: uploadMesh(d, plane(8, 8), 'plane'),
      panel: uploadMesh(d, plane(1, 1), 'panel'),
    };

    const instLayout: GPUVertexBufferLayout = {
      arrayStride: INSTANCE_FLOATS * 4, stepMode: 'instance',
      attributes: [3, 4, 5, 6, 7, 8, 9, 10].map((loc, k) => ({ shaderLocation: loc, offset: k * 16, format: 'float32x4' as GPUVertexFormat })),
    };
    const sceneTargets: GPUColorTargetState[] = [{ format: HDR }];
    const ms: GPUMultisampleState = { count: this.sampleCount };
    const layout0 = d.createPipelineLayout({ bindGroupLayouts: [this.frameBGL] });

    this.texSampler = d.createSampler({
      magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: gpu.tier === 'low' ? 4 : 8,
      addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
    });
    // Mahjong tile faces: one painted motif per array layer, premultiplied, sRGB.
    const motifs = buildTileMotifs(256);
    const motifTex = d.createTexture({
      label: 'tile-motifs', size: [256, 256, motifs.length], format: 'rgba8unorm-srgb', mipLevelCount: mipCount(256, 256),
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    motifs.forEach((c, i) => uploadMipmapped(d, c, motifTex, i, true));
    const objBGL = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.objBG = d.createBindGroup({ layout: objBGL, entries: [{ binding: 0, resource: motifTex.createView({ dimension: '2d-array' }) }, { binding: 1, resource: this.texSampler }] });

    const objMod = d.createShaderModule({ label: 'object', code: OBJECT_WGSL });
    this.objPipe = d.createRenderPipeline({
      label: 'objects', layout: d.createPipelineLayout({ bindGroupLayouts: [this.frameBGL, objBGL] }),
      vertex: { module: objMod, entryPoint: 'vs', buffers: [VERTEX_LAYOUT, instLayout] },
      fragment: { module: objMod, entryPoint: 'fs', targets: sceneTargets },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });
    this.shadowPipe = d.createRenderPipeline({
      label: 'shadow', layout: layout0,
      vertex: { module: objMod, entryPoint: 'vsShadow', buffers: [VERTEX_LAYOUT, instLayout] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: SHADOW, depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.0 },
    });

    // playfield
    // Inlay artwork (pearl / gold / engraving masks), drawn once on the CPU at a resolution set by quality tier.
    const ppu = gpu.tier === 'high' ? 4 : gpu.tier === 'medium' ? 3 : 2;
    const lamps: Array<[number, number]> = [];
    for (let k = 0; k < 7; k++) lamps.push([70 + k * 50, LAUNCH_Y - 26 - Math.abs(k - 3) * 6]);
    const t0 = performance.now();
    const inlay = buildPlayfieldInlay(ppu, lamps);
    const inlayTex = d.createTexture({
      label: 'inlay', size: [inlay.width, inlay.height], format: 'rgba8unorm', mipLevelCount: mipCount(inlay.width, inlay.height),
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    uploadMipmapped(d, inlay, inlayTex);
    this.inlayInfo = { width: inlay.width, height: inlay.height, ms: Math.round(performance.now() - t0) };
    const pfBGL = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.pfUBO = d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.pfBG = d.createBindGroup({
      layout: pfBGL,
      entries: [{ binding: 0, resource: { buffer: this.pfUBO } }, { binding: 1, resource: inlayTex.createView() }, { binding: 2, resource: this.texSampler }],
    });
    const pfMod = d.createShaderModule({ label: 'playfield', code: PLAYFIELD_WGSL });
    this.pfPipe = d.createRenderPipeline({
      label: 'playfield', layout: d.createPipelineLayout({ bindGroupLayouts: [this.frameBGL, pfBGL] }),
      vertex: { module: pfMod, entryPoint: 'vs', buffers: [VERTEX_LAYOUT] },
      fragment: { module: pfMod, entryPoint: 'fs', targets: sceneTargets },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });
    // Playfield extends a margin beyond the field under the rails.
    const R = INLAY_RECT;
    d.queue.writeBuffer(this.pfUBO, 0, new Float32Array([R.x0, R.y0, R.w, R.h, TOP_OFFSET + DANGER_ROW * CELL, LAUNCH_Y, CELL, 0]));

    // glyphs
    const atlas = buildGlyphAtlas();
    const atlasTex = d.createTexture({ size: [atlas.size, atlas.size], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    d.queue.writeTexture({ texture: atlasTex }, atlas.data, { bytesPerRow: atlas.size }, [atlas.size, atlas.size]);
    this.atlasView = atlasTex.createView();
    const msDepth = this.sampleCount > 1;
    this.glyphBGL = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, texture: { sampleType: 'depth', multisampled: msDepth } },
      ],
    });
    const glyphMod = d.createShaderModule({ label: 'glyph-overlay', code: glyphOverlayWGSL(msDepth) });
    this.glyphPipe = d.createRenderPipeline({
      label: 'glyph-overlay', layout: d.createPipelineLayout({ bindGroupLayouts: [this.frameBGL, this.glyphBGL] }),
      vertex: {
        module: glyphMod, entryPoint: 'vs',
        buffers: [{ arrayStride: GLYPH_FLOATS * 4, stepMode: 'instance', attributes: [0, 1, 2].map((loc) => ({ shaderLocation: loc, offset: loc * 16, format: 'float32x4' as GPUVertexFormat })) }],
      },
      fragment: {
        module: glyphMod, entryPoint: 'fs',
        targets: [{ format: gpu.format, blend: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } }],
      },
      primitive: { topology: 'triangle-list' },
    });

    // GPU particles (fireworks) and volumetric haze
    const caps = gpu.tier === 'high' ? [65536, 8192] : gpu.tier === 'medium' ? [24576, 3072] : [12288, 1536];
    this.particles = new GpuParticles(d, this.frameBGL, HDR, DEPTH, this.sampleCount, caps[0], caps[1]);
    this.hazeLights = gpu.tier === 'high' ? 24 : gpu.tier === 'medium' ? 12 : 6;
    this.hazeBGL = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', multisampled: msDepth } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.hazeUBO = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const hazeMod = d.createShaderModule({ label: 'haze', code: hazeWGSL(msDepth) });
    this.hazePipe = d.createRenderPipeline({
      label: 'haze', layout: d.createPipelineLayout({ bindGroupLayouts: [this.frameBGL, this.hazeBGL] }),
      vertex: { module: hazeMod, entryPoint: 'vs' },
      fragment: { module: hazeMod, entryPoint: 'fs', targets: [{ format: HDR, blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } } }] },
      primitive: { topology: 'triangle-list' },
    });

    // fx
    const fxMod = d.createShaderModule({ label: 'fx', code: FX_WGSL });
    this.fxPipe = d.createRenderPipeline({
      label: 'fx', layout: layout0,
      vertex: {
        module: fxMod, entryPoint: 'vs',
        buffers: [{ arrayStride: FX_FLOATS * 4, attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x2' },
          { shaderLocation: 2, offset: 20, format: 'float32x4' }, { shaderLocation: 3, offset: 36, format: 'float32x2' }] }],
      },
      fragment: {
        module: fxMod, entryPoint: 'fs',
        targets: [{ format: HDR, blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } } }],
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: DEPTH, depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: ms,
    });

    // backglass panel
    const panelBGL = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.panelUBO = d.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.lcdUBO = d.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const panelMod = d.createShaderModule({ label: 'panel', code: PANEL_WGSL });
    this.panelPipe = d.createRenderPipeline({
      label: 'panel', layout: d.createPipelineLayout({ bindGroupLayouts: [this.frameBGL, panelBGL] }),
      vertex: { module: panelMod, entryPoint: 'vs', buffers: [VERTEX_LAYOUT] },
      fragment: { module: panelMod, entryPoint: 'fs', targets: sceneTargets },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });
    (this as any)._panelBGL = panelBGL;

    // post
    this.postBGL = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    const postMod = d.createShaderModule({ label: 'post', code: POST_WGSL });
    const postLayout = d.createPipelineLayout({ bindGroupLayouts: [this.postBGL] });
    const mkPost = (entry: string, format: GPUTextureFormat, additive = false) => d.createRenderPipeline({
      label: entry, layout: postLayout,
      vertex: { module: postMod, entryPoint: 'vsFull' },
      fragment: {
        module: postMod, entryPoint: entry,
        targets: [{ format, ...(additive ? { blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } } } : {}) }],
      },
      primitive: { topology: 'triangle-list' },
    });
    this.prefilterPipe = mkPost('fsPrefilter', HDR);
    this.downPipe = mkPost('fsDown', HDR);
    this.upPipe = mkPost('fsUp', HDR, true);
    this.compositePipe = mkPost('fsComposite', gpu.format);
    for (let i = 0; i < 16; i++) this.postUBOs.push(d.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));

    if (gpu.hasTimestamps) {
      this.querySet = d.createQuerySet({ type: 'timestamp', count: 8 });
      this.queryBuf = d.createBuffer({ size: 64, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
      this.queryRead = d.createBuffer({ size: 64, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    }
  }

  /** Backglass canvas resolution scale for this device (logical 1024 x 496). */
  get backglassScale() { return this.gpu.tier === 'high' ? 2 : 1.5; }

  setBackglass(source: HTMLCanvasElement | OffscreenCanvas) {
    const d = this.device;
    const w = source.width, h = source.height;
    if (!this.panelTex || this.panelTex.width !== w || this.panelTex.height !== h) {
      this.panelTex?.destroy();
      this.panelTex = d.createTexture({
        size: [w, h], format: 'rgba8unorm', mipLevelCount: mipCount(w, h),
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.panelBG = d.createBindGroup({
        layout: (this as any)._panelBGL,
        entries: [{ binding: 0, resource: { buffer: this.panelUBO } }, { binding: 1, resource: this.panelTex.createView() }, { binding: 2, resource: this.texSampler }],
      });
    }
    this.panelAspect = w / h;
    uploadMipmapped(d, source, this.panelTex);
  }

  /** Upload the reel LCD canvas (small, single mip; repainted every frame it is up). */
  setLcd(source: HTMLCanvasElement | OffscreenCanvas) {
    const d = this.device;
    const w = source.width, h = source.height;
    if (!this.lcdTex || this.lcdTex.width !== w || this.lcdTex.height !== h) {
      this.lcdTex?.destroy();
      this.lcdTex = d.createTexture({
        size: [w, h], format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.lcdBG = d.createBindGroup({
        layout: (this as any)._panelBGL,
        entries: [{ binding: 0, resource: { buffer: this.lcdUBO } }, { binding: 1, resource: this.lcdTex.createView() }, { binding: 2, resource: this.linearSampler }],
      });
    }
    this.lcdAspect = w / h;
    d.queue.copyExternalImageToTexture({ source }, { texture: this.lcdTex }, [w, h]);
  }

  private ensureTargets() {
    const { width, height } = this.gpu;
    if (width === this.width && height === this.height) return;
    this.width = width; this.height = height;
    const d = this.device;
    for (const t of [this.msaaColor, this.msaaDepth, this.hdr, ...this.bloom]) t?.tex.destroy();
    const mk = (w: number, h: number, format: GPUTextureFormat, usage: number, sampleCount = 1): RT => {
      const tex = d.createTexture({ size: [Math.max(1, w), Math.max(1, h)], format, usage, sampleCount });
      return { tex, view: tex.createView() };
    };
    this.msaaColor = mk(width, height, HDR, GPUTextureUsage.RENDER_ATTACHMENT, this.sampleCount);
    this.msaaDepth = mk(width, height, DEPTH, GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING, this.sampleCount);
    this.glyphBG = d.createBindGroup({
      layout: this.glyphBGL,
      entries: [{ binding: 0, resource: this.atlasView }, { binding: 1, resource: this.linearSampler }, { binding: 2, resource: this.msaaDepth.view }],
    });
    this.hazeBG = d.createBindGroup({
      layout: this.hazeBGL,
      entries: [{ binding: 0, resource: this.msaaDepth.view }, { binding: 1, resource: { buffer: this.hazeUBO } }],
    });
    this.hdr = mk(width, height, HDR, GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING);
    this.bloom = [];
    let w = width >> 1, h = height >> 1;
    for (let i = 0; i < this.bloomLevels; i++) {
      this.bloom.push(mk(w, h, HDR, GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING));
      w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
    }
  }

  private upload(name: string, list: FloatList, usage: number): GPUBuffer | null {
    if (list.count === 0) return null;
    const bytes = list.floats * 4;
    let e = this.instBufs[name];
    if (!e || e.size < bytes) {
      e?.buf.destroy();
      const size = Math.max(4096, 1 << Math.ceil(Math.log2(bytes)));
      e = this.instBufs[name] = { buf: this.device.createBuffer({ label: name, size, usage: usage | GPUBufferUsage.COPY_DST }), size };
    }
    this.device.queue.writeBuffer(e.buf, 0, list.data.buffer, list.data.byteOffset, bytes);
    return e.buf;
  }

  private keyLight() {
    const dir: V3 = vec3.normalize([-0.55, 0.78, -0.3]) as unknown as V3;
    const center = localToWorld([0, 0, -TABLE_D / 2]);
    const eye = [center[0] + dir[0] * 3, center[1] + dir[1] * 3, center[2] + dir[2] * 3];
    const view = mat4.lookAt(eye, center, [0, 1, 0]);
    const proj = mat4.ortho(-1.05, 1.05, -1.05, 1.05, 0.5, 6.0);
    return { dir, viewProj: mat4.multiply(proj, view) };
  }

  render(scene: FrameScene, cam: Camera, onSubmitted?: () => void) {
    const d = this.device;
    this.ensureTargets();
    const key = this.keyLight();

    // ---- frame uniforms
    // per-dynasty look, eased so a dynasty change dissolves rather than cuts
    const dyn = Math.max(0, Math.min(DYNASTY_LOOK.length - 1, Math.round(scene.dynasty)));
    const look = DYNASTY_LOOK[dyn];
    const ease = 1 - Math.exp(-Math.max(0, scene.dt) * 1.2);
    for (let i = 0; i < 8; i++) this.gradeCur[i] += (look.grade[i] - this.gradeCur[i]) * (this.gradeInit ? ease : 1);
    this.latticeCur += ((this.gobo.lattice ?? (look.lattice ? 1 : 0)) - this.latticeCur) * (this.gradeInit ? ease : 1);
    this.gradeInit = true;
    const u = new Float32Array(132);
    u.set(cam.viewProj, 0);
    u.set(cam.view, 16);
    u.set(cam.invViewProj, 32);
    u.set(key.viewProj, 48);
    u.set(tableMatrix, 64);
    u.set([cam.pos[0], cam.pos[1], cam.pos[2], scene.time], 80);
    u.set([key.dir[0], key.dir[1], key.dir[2], 2.6 * scene.keyIntensity], 84);
    u.set([1.0, 0.82, 0.62, 0.85], 88);
    u.set([0.05, 0.045, 0.07, 1.0 * scene.ambient], 92);
    u.set([0.035, 0.012, 0.012, 1.0], 96);
    u.set([scene.lights.count, scene.exposure, scene.danger, scene.fever], 100);
    u.set([this.width, this.height, 1 / this.width, 1 / this.height], 104);
    u.set([S, scene.dynasty, scene.phase, scene.launchX], 108);
    u.set(cam.proj, 112);
    u.set([this.gobo.strength, this.latticeCur, scene.time, this.gpu.tier === 'high' ? this.gobo.shafts : 0], 128);
    d.queue.writeBuffer(this.frameUBO, 0, u);
    if (scene.lights.count) d.queue.writeBuffer(this.lightBuf, 0, scene.lights.data.buffer, 0, Math.min(scene.lights.count, MAX_LIGHTS) * LIGHT_FLOATS * 4);
    const hz = this.hazeTune;
    d.queue.writeBuffer(this.hazeUBO, 0, new Float32Array([hz.density * scene.haze, hz.base, hz.core, this.hazeLights]));

    const IV = GPUBufferUsage.VERTEX;
    const boxes = this.upload('boxes', scene.boxes, IV);
    const spheres = this.upload('spheres', scene.spheres, IV);
    const cyls = this.upload('cyls', scene.cylinders, IV);
    const octas = this.upload('octas', scene.octas, IV);
    const glyphs = this.upload('glyphs', scene.glyphs, IV);
    const fx = this.upload('fx', scene.fx, IV);
    const draws: Array<[GPUBuffer | null, Mesh, number]> = [
      [boxes, this.meshes.box, scene.boxes.count], [spheres, this.meshes.sphere, scene.spheres.count],
      [cyls, this.meshes.cyl, scene.cylinders.count], [octas, this.meshes.octa, scene.octas.count],
    ];

    const enc = d.createCommandEncoder();
    this.particles.update(enc, scene.dt, scene.time);
    const ts = (i: number): GPURenderPassTimestampWrites | undefined =>
      this.querySet && !this.queryPending ? { querySet: this.querySet, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 } : undefined;

    // ---- shadow pass
    {
      const pass = enc.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: { view: this.shadowView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
        timestampWrites: ts(0),
      });
      pass.setPipeline(this.shadowPipe);
      pass.setBindGroup(0, this.frameBGShadow);
      for (const [buf, mesh, n] of draws) {
        if (!buf || !n) continue;
        pass.setVertexBuffer(0, mesh.vbuf); pass.setVertexBuffer(1, buf); pass.setIndexBuffer(mesh.ibuf, 'uint32');
        pass.drawIndexed(mesh.indexCount, n);
      }
      pass.end();
    }

    // ---- main HDR pass
    {
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view: this.msaaColor.view, resolveTarget: this.hdr.view, clearValue: { r: 0.004, g: 0.002, b: 0.004, a: 1 }, loadOp: 'clear', storeOp: 'discard' }],
        // Depth is stored: the haze pass and the numeral overlay's occlusion test read it afterwards.
        depthStencilAttachment: { view: this.msaaDepth.view, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
        timestampWrites: ts(1),
      });
      pass.setBindGroup(0, this.frameBG);
      pass.setPipeline(this.pfPipe);
      pass.setBindGroup(1, this.pfBG);
      pass.setVertexBuffer(0, this.meshes.plane.vbuf); pass.setIndexBuffer(this.meshes.plane.ibuf, 'uint32');
      pass.drawIndexed(this.meshes.plane.indexCount);

      pass.setPipeline(this.objPipe);
      pass.setBindGroup(1, this.objBG);
      for (const [buf, mesh, n] of draws) {
        if (!buf || !n) continue;
        pass.setVertexBuffer(0, mesh.vbuf); pass.setVertexBuffer(1, buf); pass.setIndexBuffer(mesh.ibuf, 'uint32');
        pass.drawIndexed(mesh.indexCount, n);
      }

      if (scene.backglass && this.panelTex) {
        const pu = new Float32Array(28);
        const bgl = scene.backglass;
        pu.set(bgl.model, 0);
        pu[16] = bgl.intensity; pu[17] = scene.time % 1000; pu[18] = this.panelAspect;
        if (bgl.highlight) {
          const hl = bgl.highlight;
          pu[19] = hl.circle ? 1 : 0;
          pu.set(hl.rect, 20);
          pu.set(hl.color, 24); pu[27] = hl.amount;
        }
        d.queue.writeBuffer(this.panelUBO, 0, pu);
        pass.setPipeline(this.panelPipe);
        pass.setBindGroup(1, this.panelBG);
        pass.setVertexBuffer(0, this.meshes.panel.vbuf); pass.setIndexBuffer(this.meshes.panel.ibuf, 'uint32');
        pass.drawIndexed(this.meshes.panel.indexCount);
      }
      if (scene.lcd && this.lcdTex) {
        const pu = new Float32Array(28);
        pu.set(scene.lcd.model, 0);
        pu[16] = scene.lcd.intensity; pu[17] = scene.time % 1000; pu[18] = this.lcdAspect;
        d.queue.writeBuffer(this.lcdUBO, 0, pu);
        pass.setPipeline(this.panelPipe);
        pass.setBindGroup(1, this.lcdBG);
        pass.setVertexBuffer(0, this.meshes.panel.vbuf); pass.setIndexBuffer(this.meshes.panel.ibuf, 'uint32');
        pass.drawIndexed(this.meshes.panel.indexCount);
      }

      if (fx && scene.fx.count) {
        pass.setPipeline(this.fxPipe);
        pass.setVertexBuffer(0, fx);
        pass.draw(scene.fx.count);
      }
      this.particles.drawSmoke(pass);
      this.particles.drawSparks(pass);
      pass.end();
    }

    // ---- volumetric haze: every light scatters through the smoky air (additive, before bloom)
    if (scene.haze > 0 && scene.lights.count) {
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: this.hdr.view, loadOp: 'load', storeOp: 'store' }] });
      pass.setPipeline(this.hazePipe);
      pass.setBindGroup(0, this.frameBG);
      pass.setBindGroup(1, this.hazeBG);
      pass.draw(3);
      pass.end();
    }

    // ---- bloom
    const postPass = (pipe: GPURenderPipeline, src: GPUTextureView, srcW: number, srcH: number, dst: GPUTextureView, ubo: GPUBuffer, load: boolean, bloomView?: GPUTextureView, tsi?: number, after?: (pass: GPURenderPassEncoder) => void) => {
      const G = this.gradeCur;
      d.queue.writeBuffer(ubo, 0, new Float32Array([1 / srcW, 1 / srcH, 0, 0, 1.15, 0.6, 0.55 * scene.bloom, scene.time % 100, scene.exposure, 0.55, 0.035, 0.92 * G[7],
        G[0], G[1], G[2], G[3], G[4], G[5], G[6], 0]));
      const bg = d.createBindGroup({
        layout: this.postBGL,
        entries: [{ binding: 0, resource: src }, { binding: 1, resource: this.linearSampler }, { binding: 2, resource: { buffer: ubo } }, { binding: 3, resource: bloomView ?? this.bloom[0].view }],
      });
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: dst, loadOp: load ? 'load' : 'clear', clearValue: { r: 0, g: 0, b: 0, a: 1 }, storeOp: 'store' }], timestampWrites: tsi !== undefined ? ts(tsi) : undefined });
      pass.setPipeline(pipe);
      pass.setBindGroup(0, bg);
      pass.draw(3);
      after?.(pass);
      pass.end();
    };
    let k = 0;
    postPass(this.prefilterPipe, this.hdr.view, this.width, this.height, this.bloom[0].view, this.postUBOs[k++], false, this.dummyBloomView(), 2);
    for (let i = 0; i + 1 < this.bloom.length; i++) {
      const s = this.bloom[i].tex;
      postPass(this.downPipe, this.bloom[i].view, s.width, s.height, this.bloom[i + 1].view, this.postUBOs[k++], false, this.dummyBloomView());
    }
    for (let i = this.bloom.length - 1; i > 0; i--) {
      const s = this.bloom[i].tex;
      postPass(this.upPipe, this.bloom[i].view, s.width, s.height, this.bloom[i - 1].view, this.postUBOs[k++], true, this.dummyBloomView());
    }
    // ---- composite to swapchain
    const swap = this.gpu.context.getCurrentTexture().createView();
    postPass(this.compositePipe, this.hdr.view, this.width, this.height, swap, this.postUBOs[k++], false, this.bloom[0].view, 3, (pass) => {
      // Numerals on top of the finished image: crisp, never bloomed.
      if (glyphs && scene.glyphs.count) {
        pass.setPipeline(this.glyphPipe);
        pass.setBindGroup(0, this.frameBG);
        pass.setBindGroup(1, this.glyphBG);
        pass.setVertexBuffer(0, glyphs);
        pass.draw(6, scene.glyphs.count);
      }
    });

    let resolving = false;
    if (this.querySet && !this.queryPending && this.queryBuf && this.queryRead) {
      enc.resolveQuerySet(this.querySet, 0, 8, this.queryBuf, 0);
      enc.copyBufferToBuffer(this.queryBuf, 0, this.queryRead, 0, 64);
      resolving = true;
    }
    d.queue.submit([enc.finish()]);
    onSubmitted?.();
    if (resolving && this.queryRead) {
      this.queryPending = true;
      const rb = this.queryRead;
      rb.mapAsync(GPUMapMode.READ).then(() => {
        const t = new BigInt64Array(rb.getMappedRange().slice(0));
        rb.unmap();
        const ms = (a: number) => Number(t[a * 2 + 1] - t[a * 2]) / 1e6;
        this.gpuMs = { shadow: ms(0), main: ms(1), bloomPrefilter: ms(2), composite: ms(3) };
        this.queryPending = false;
      }).catch(() => { this.queryPending = false; });
    }
  }

  private _dummyBloom: GPUTextureView | null = null;
  private dummyBloomView() {
    if (!this._dummyBloom) {
      const t = this.device.createTexture({ size: [1, 1], format: HDR, usage: GPUTextureUsage.TEXTURE_BINDING });
      this._dummyBloom = t.createView();
    }
    return this._dummyBloom;
  }
}
