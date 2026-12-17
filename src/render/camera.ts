// Camera with aspect-aware auto-framing. Presets describe how steeply we look down the table.
import { mat4, vec3, type Mat4 } from 'wgpu-matrix';
import { localToWorld, TABLE_D, TABLE_W, type V3 } from '../world';

export interface Insets { top: number; bottom: number; left: number; right: number }
export interface CameraPreset { name: string; elevDeg: number; fovY: number; lookAt: number; margin: number }

export const PRESETS: Record<string, CameraPreset> = {
  // A standing player at the lockdown bar, looking ~5 ft down a steep perspective.
  player: { name: 'player', elevDeg: 34, fovY: 46, lookAt: 0.52, margin: 0.97 },
  // Higher, steadier view for precise aiming (phones in portrait default to this).
  tactical: { name: 'tactical', elevDeg: 60, fovY: 40, lookAt: 0.5, margin: 0.97 },
};

export class Camera {
  pos: V3 = [0, 0.8, 0.6];
  target: V3 = [0, 0, -0.7];
  up: V3 = [0, 1, 0];
  fovY = 45;
  near = 0.03;
  far = 30;
  aspect = 1;
  preset: CameraPreset = PRESETS.player;
  view: Mat4 = mat4.identity();
  proj: Mat4 = mat4.identity();
  viewProj: Mat4 = mat4.identity();
  invViewProj: Mat4 = mat4.identity();
  /** Extra points (world) that must stay in frame, e.g. the backbox. */
  framePoints: V3[] = [];
  /** HUD bands to keep clear, NDC units (the screen is 2 wide and 2 tall). */
  inset: Insets = { top: 0, bottom: 0, left: 0, right: 0 };

  update() {
    mat4.lookAt(this.pos, this.target, this.up, this.view);
    mat4.perspective((this.fovY * Math.PI) / 180, this.aspect, this.near, this.far, this.proj);
    mat4.multiply(this.proj, this.view, this.viewProj);
    mat4.inverse(this.viewProj, this.invViewProj);
  }

  get forward(): V3 { const f = vec3.normalize(vec3.sub(this.target, this.pos)); return [f[0], f[1], f[2]]; }
  get trueUp(): V3 { return [this.view[1], this.view[5], this.view[9]]; }

  project(p: V3): [number, number, number] {
    const v = vec3.transformMat4(p, this.viewProj);
    return [v[0], v[1], v[2]];
  }

  /** Ray through a pixel (CSS pixels within a w x h viewport). */
  ray(px: number, py: number, w: number, h: number): { origin: V3; dir: V3 } {
    const nx = (px / w) * 2 - 1, ny = 1 - (py / h) * 2;
    const a = vec3.transformMat4([nx, ny, 0], this.invViewProj);
    const b = vec3.transformMat4([nx, ny, 1], this.invViewProj);
    const d = vec3.normalize(vec3.sub(b, a));
    return { origin: [a[0], a[1], a[2]], dir: [d[0], d[1], d[2]] };
  }

  /**
   * Fit the table (+ framePoints) into view for the given aspect and preset.
   * `inset` keeps the fit clear of HUD bands on each side, in NDC units (the screen is 2 wide, 2 tall):
   * top/bottom bars on tall screens, side rails on wide ones.
   */
  fit(aspect: number, preset: CameraPreset = this.preset, inset: Insets = this.inset) {
    this.inset = inset;
    const yHi = preset.margin - inset.top, yLo = -preset.margin + inset.bottom;
    const xHi = preset.margin - inset.right, xLo = -preset.margin + inset.left;
    this.preset = preset;
    this.aspect = aspect;
    this.fovY = preset.fovY;
    const corners: V3[] = [];
    const hw = TABLE_W / 2 + 0.07;
    for (const lz of [0.06, -TABLE_D - 0.06]) for (const lx of [-hw, hw]) for (const ly of [0, 0.09]) corners.push(localToWorld([lx, ly, lz]));
    const pts = corners.concat(this.framePoints);
    let target = localToWorld([0, 0, -TABLE_D * preset.lookAt]);
    const el = (preset.elevDeg * Math.PI) / 180;
    const dir: V3 = [0, Math.sin(el), Math.cos(el)];
    let dist = 1.5;
    for (let iter = 0; iter < 4; iter++) {
      // Binary search the distance that just fits all points.
      let lo = 0.2, hi = 12;
      for (let k = 0; k < 28; k++) {
        const mid = (lo + hi) / 2;
        this.placeAt(target, dir, mid);
        const ok = pts.every((p) => { const q = this.project(p); return q[0] <= xHi && q[0] >= xLo && q[1] <= yHi && q[1] >= yLo && q[2] > 0 && q[2] < 1; });
        if (ok) hi = mid; else lo = mid;
      }
      dist = hi;
      this.placeAt(target, dir, dist);
      // Re-centre the target on the projected bounds.
      let minX = 9, maxX = -9, minY = 9, maxY = -9;
      for (const p of pts) { const q = this.project(p); minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]); }
      const cx = (minX + maxX) / 2 - (xHi + xLo) / 2, cy = (minY + maxY) / 2 - (yHi + yLo) / 2;
      const right = [this.view[0], this.view[4], this.view[8]];
      const up = this.trueUp;
      const k = dist * Math.tan((this.fovY * Math.PI) / 360);
      target = [0, 1, 2].map((i) => target[i] + right[i] * cx * k * aspect + up[i] * cy * k) as V3;
    }
    this.placeAt(target, dir, dist);
  }

  private placeAt(target: V3, dir: V3, dist: number) {
    this.target = target;
    this.pos = [target[0] + dir[0] * dist, target[1] + dir[1] * dist, target[2] + dir[2] * dist];
    this.update();
  }
}
