// pwctl audio 30 captures/x.wav --during "$(cat tools/audio/scripts/mass-ladder.js)"
// Isolated single-ball impacts on every rung of the HP ladder (1..64), music muted. Pass 1 has HP
// rising left->right, pass 2 reversed, so mass is decorrelated from azimuth. The analyzer then
// tests pitch-vs-mass and ILD-vs-azimuth on real gameplay hits.
const s = pinwar.sim;
const HPS = [1, 2, 4, 8, 12, 16, 24, 32, 48, 64];
const music = pinwar.audio.musicBus.gain.value;
pinwar.audio.musicBus.gain.value = 0;
pinwar.sfx.squadronLevel = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  for (const reversed of [false, true]) {
    for (let c = 0; c < 10; c++) {
      pinwar.hooks.scenario('mass-ladder', 3);
      s.speedMult = 2;
      for (const b of s.blocks) { b.hp = b.maxHp = reversed ? HPS[9 - b.col] : HPS[b.col]; }
      const b = s.blocks.find((b) => b.col === c);
      s.ballCount = 1;
      s.aimAtPoint(b.x + 22, b.y + 22);
      s.fireVolley();
      await sleep(520);
      s.recallVolley();
      await pinwar.hooks.waitTurn(4000);
      await sleep(380);
    }
  }
  pinwar.audio.musicBus.gain.value = music;
  pinwar.sfx.squadronLevel = 1;
})();
