// Mapping between the logical board (sim units) and the 3D world (metres).
//
//  Table-local frame: x right, y up out of the playfield, z toward the player.
//    lx = (x - W/2) * S,  lz = (y - H) * S   (so the near edge is lz = 0, the far edge lz = -H*S)
//  World frame: the table rotated about X by TILT (far end higher), front edge at the origin.
import { mat4, vec3 } from 'wgpu-matrix';
import { LOGICAL_H, LOGICAL_W } from './sim/constants';

export type V3 = [number, number, number];

/** Metres per logical unit: a 1.10 m x 1.475 m (~5 ft) table; BALL_R 5.5 -> a real 27 mm pinball. */
export const S = 0.0025;
export const TILT = (6.5 * Math.PI) / 180;
export const TABLE_W = LOGICAL_W * S;
export const TABLE_D = LOGICAL_H * S;

export const tableMatrix = mat4.rotationX(TILT);
export const tableMatrixInv = mat4.inverse(tableMatrix);

export function boardToLocal(x: number, y: number, h = 0): V3 {
  return [(x - LOGICAL_W / 2) * S, h, (y - LOGICAL_H) * S];
}

export function localToWorld(l: V3): V3 {
  const v = vec3.transformMat4(l, tableMatrix);
  return [v[0], v[1], v[2]];
}

export function boardToWorld(x: number, y: number, h = 0): V3 {
  return localToWorld(boardToLocal(x, y, h));
}

/** Intersect a world-space ray with the plane at height h above the table; returns board coords. */
export function rayToBoard(origin: V3, dir: V3, h = 0): { x: number; y: number } | null {
  const o = vec3.transformMat4(origin, tableMatrixInv);
  const d = vec3.transformMat4Upper3x3(dir, tableMatrixInv);
  if (Math.abs(d[1]) < 1e-6) return null;
  const t = (h - o[1]) / d[1];
  if (t <= 0) return null;
  const lx = o[0] + d[0] * t;
  const lz = o[2] + d[2] * t;
  return { x: lx / S + LOGICAL_W / 2, y: lz / S + LOGICAL_H };
}

/** World-space gravity expressed in table-local coordinates. */
export const GRAVITY_LOCAL: V3 = (() => {
  const g = vec3.transformMat4Upper3x3([0, -9.81, 0], tableMatrixInv);
  return [g[0], g[1], g[2]];
})();
