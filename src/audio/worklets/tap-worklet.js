// Records the exact digital output of the game's master bus (post-compressor,
// post-HRTF) so pwctl/analyze.py can verify spatialization and timbre.
class PwTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.rec = false;
    this.L = [];
    this.R = [];
    this.startFrame = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.cmd === 'start') {
        this.L = [];
        this.R = [];
        this.rec = true;
        this.startFrame = currentFrame;
        this.port.postMessage({ evt: 'started', startFrame: currentFrame, sampleRate });
      } else if (m.cmd === 'stop') {
        this.rec = false;
        const n = this.L.reduce((s, a) => s + a.length, 0);
        const L = new Float32Array(n);
        const R = new Float32Array(n);
        let o = 0;
        for (let i = 0; i < this.L.length; i++) {
          L.set(this.L[i], o);
          R.set(this.R[i], o);
          o += this.L[i].length;
        }
        this.L = [];
        this.R = [];
        this.port.postMessage({ evt: 'data', L, R, startFrame: this.startFrame, sampleRate }, [L.buffer, R.buffer]);
      }
    };
  }
  process(inputs) {
    if (this.rec) {
      const inp = inputs[0];
      if (inp && inp.length > 0) {
        this.L.push(inp[0].slice());
        this.R.push((inp[1] || inp[0]).slice());
      } else {
        this.L.push(new Float32Array(128));
        this.R.push(new Float32Array(128));
      }
    }
    return true;
  }
}
registerProcessor('pw-tap', PwTap);

// Debug only: burns a set share of every render quantum, to imitate a slower device's audio thread
// (pinwar.audio.setBallast(0.7) leaves 30% of each 2.7 ms block for the game's own audio).
class PwBallast extends AudioWorkletProcessor {
  constructor() {
    super();
    this.fraction = 0;
    let x = 0, n = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 60) { for (let i = 0; i < 1000; i++) x += Math.sin(i + x); n += 1000; }
    this.itersPerMs = n / (Date.now() - t0);
    this.sink = x;
    this.port.onmessage = (e) => { this.fraction = Math.max(0, Math.min(0.98, e.data.fraction)); };
  }
  process() {
    const iters = (this.fraction * 128 / sampleRate) * 1000 * this.itersPerMs;
    let x = this.sink;
    for (let i = 0; i < iters; i++) x += Math.sin(i + x);
    this.sink = x;
    return true;
  }
}
registerProcessor('pw-ballast', PwBallast);
