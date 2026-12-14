// Exact port of the legacy 8-bounce swept-circle trajectory preview.
import { BALL_R, BLOCK_PAD, CELL, LAUNCH_Y, LOGICAL_W, MAX_PREVIEW_BOUNCES } from './constants';
import type { Block, PreviewPoint } from './types';

interface Hit { t: number; x: number; y: number; nx: number; ny: number; isFloor?: boolean }

/** Swept circle vs AABB (Minkowski sum with rounded-corner normal refinement). */
export function raycastCircleVsBox(
  ox: number, oy: number, dx: number, dy: number,
  minX: number, minY: number, maxX: number, maxY: number, r: number,
): Hit | null {
  const exMinX = minX - r;
  const exMaxX = maxX + r;
  const exMinY = minY - r;
  const exMaxY = maxY + r;

  let tmin = 0.0001;
  let tmax = 1e6;
  let hitNx = 0, hitNy = 0;

  if (Math.abs(dx) < 1e-8) {
    if (ox < exMinX || ox > exMaxX) return null;
  } else {
    const tx1 = (exMinX - ox) / dx;
    const tx2 = (exMaxX - ox) / dx;
    const tEnter = Math.min(tx1, tx2);
    const tExit = Math.max(tx1, tx2);
    if (tEnter > tmin) {
      tmin = tEnter;
      hitNx = dx > 0 ? -1 : 1;
      hitNy = 0;
    }
    tmax = Math.min(tmax, tExit);
  }

  if (Math.abs(dy) < 1e-8) {
    if (oy < exMinY || oy > exMaxY) return null;
  } else {
    const ty1 = (exMinY - oy) / dy;
    const ty2 = (exMaxY - oy) / dy;
    const tEnter = Math.min(ty1, ty2);
    const tExit = Math.max(ty1, ty2);
    if (tEnter > tmin) {
      tmin = tEnter;
      hitNx = 0;
      hitNy = dy > 0 ? -1 : 1;
    }
    tmax = Math.min(tmax, tExit);
  }

  if (tmax < tmin || tmin <= 0.0001) return null;

  const hx = ox + dx * tmin;
  const hy = oy + dy * tmin;

  const cx = Math.max(minX, Math.min(maxX, hx));
  const cy = Math.max(minY, Math.min(maxY, hy));
  const rx = hx - cx;
  const ry = hy - cy;
  const dist = Math.hypot(rx, ry);
  if (dist > 1e-4 && (hx < minX || hx > maxX) && (hy < minY || hy > maxY)) {
    hitNx = rx / dist;
    hitNy = ry / dist;
  }

  return { t: tmin, x: hx, y: hy, nx: hitNx, ny: hitNy };
}

/** `damage`: HP a hit removes (2 during a Tiger Talisman volley). */
export function computeTrajectoryPreview(launchX: number, aimAngle: number, blocks: readonly Block[], maxBounces = MAX_PREVIEW_BOUNCES, originY = LAUNCH_Y, damage = 1): PreviewPoint[] {
  const pts: PreviewPoint[] = [{ x: launchX, y: originY, bounce: 0 }];
  let ox = launchX;
  let oy = originY;
  let dx = Math.cos(aimAngle);
  let dy = Math.sin(aimAngle);

  // Simulated HP so 1-HP blocks vanish for subsequent bounces.
  const simHp = new Map<number, number>();
  for (const b of blocks) simHp.set(b.id, b.hp);

  for (let bounce = 1; bounce <= maxBounces; bounce++) {
    let best = null as Hit | null;
    let hitBlockId: number | null = null;

    if (dx < -1e-6) {
      const t = (BALL_R - ox) / dx;
      if (t > 0.001 && (!best || t < best.t)) best = { t, x: BALL_R, y: oy + dy * t, nx: 1, ny: 0 };
    } else if (dx > 1e-6) {
      const t = (LOGICAL_W - BALL_R - ox) / dx;
      if (t > 0.001 && (!best || t < best.t)) best = { t, x: LOGICAL_W - BALL_R, y: oy + dy * t, nx: -1, ny: 0 };
    }
    if (dy < -1e-6) {
      const t = (BALL_R - oy) / dy;
      if (t > 0.001 && (!best || t < best.t)) best = { t, x: ox + dx * t, y: BALL_R, nx: 0, ny: 1 };
    }
    if (dy > 1e-6) {
      const t = (LAUNCH_Y - oy) / dy;
      if (t > 0.001 && (!best || t < best.t)) best = { t, x: ox + dx * t, y: LAUNCH_Y, nx: 0, ny: -1, isFloor: true };
    }

    const pad = BLOCK_PAD;
    for (const b of blocks) {
      if ((simHp.get(b.id) || 0) <= 0) continue;
      const hit = raycastCircleVsBox(ox, oy, dx, dy, b.x + pad, b.y + pad, b.x + CELL - pad, b.y + CELL - pad, BALL_R);
      if (hit && (!best || hit.t < best.t)) {
        best = hit;
        hitBlockId = b.id;
      }
    }

    if (!best) break;
    pts.push({ x: best.x, y: best.y, bounce, isFloor: !!best.isFloor, blockId: hitBlockId });
    if (best.isFloor) break;

    if (hitBlockId !== null) simHp.set(hitBlockId, (simHp.get(hitBlockId) || 1) - damage);

    const dot = dx * best.nx + dy * best.ny;
    dx = dx - 2 * dot * best.nx;
    dy = dy - 2 * dot * best.ny;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;

    ox = best.x + best.nx * 0.4;
    oy = best.y + best.ny * 0.4;
  }
  return pts;
}
