// Run inside the page via `pwctl eval --file`: for every block, project its centre to the screen,
// push that pixel back through pointer -> camera ray -> table plane -> aim, and check the preview's
// first contact is that block. Exercises camera, inverse projection and the inclined-table mapping.
const W = await import('/src/world.ts');
const C = await import('/src/sim/constants.ts');
const g = pinwar.game, sim = g.sim;
const out = [];
for (const scen of ['mass-ladder', 'default']) {
  pinwar.hooks.scenario(scen, 1234);
  const r = g.gpu.canvas.getBoundingClientRect();
  for (const b of sim.blocks.slice()) {
    const cx = b.x + C.CELL / 2, cy = b.y + C.CELL / 2;
    const q = g.cam.project(W.boardToWorld(cx, cy, C.BALL_R * W.S));
    const sx = r.left + (q[0] * 0.5 + 0.5) * r.width, sy = r.top + (0.5 - q[1] * 0.5) * r.height;
    const bp = g.pointerToBoard(sx, sy);
    sim.aimAtPoint(bp.x, bp.y);
    const hit = sim.previewPath[1];
    // Pure-logic expectation: aiming at the block centre in board space.
    sim.aimAtPoint(cx, cy);
    const ref = sim.previewPath[1];
    out.push({ scen, id: b.id, col: b.col, row: b.row, err: +Math.hypot(bp.x - cx, bp.y - cy).toFixed(3), hit: hit?.blockId ?? null, ref: ref?.blockId ?? null });
  }
}
const direct = out.filter((o) => o.ref === o.id);
return {
  total: out.length,
  maxBoardErr: Math.max(...out.map((o) => o.err)),
  directlyVisible: direct.length,
  hitsTarget: direct.filter((o) => o.hit === o.id).length,
  agreesWithLogic: out.filter((o) => o.hit === o.ref).length,
  misses: out.filter((o) => o.hit !== o.ref).slice(0, 5),
};
