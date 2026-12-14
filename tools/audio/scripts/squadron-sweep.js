// pwctl audio 14 captures/x.wav --during "$(cat tools/audio/scripts/squadron-sweep.js)"
// A big formation (splitters) fired hard left, then hard right, music muted: the squadron voice
// should pan with the formation's centroid (squadron_ild_vs_az_spearman in the analyzer report).
const s = pinwar.sim;
const music = pinwar.audio.musicBus.gain.value;
pinwar.audio.musicBus.gain.value = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  for (const deg of [-150, -30]) {
    pinwar.hooks.scenario('split-cascade', 9);
    s.ballCount = 24;
    s.setAim((deg * Math.PI) / 180);
    s.fireVolley();
    await sleep(3200);
    s.recallVolley();
    await pinwar.hooks.waitTurn(5000);
    await sleep(300);
  }
  pinwar.audio.musicBus.gain.value = music;
})();
