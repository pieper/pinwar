// The musical key the game's own cues play in: the tuning and five-note scale of the piece now playing.
// The music player sets it from each track's measured values (tools/music/build.py), so a chime, a
// treat or the turn-end strings land on notes of the qin piece underneath instead of clashing with it.
// With no recording playing it is C-D-E-G-A at A440, the scale the cues were written in.

export const DEFAULT_SCALE = [0, 2, 4, 7, 9];

export const harmony = {
  /** Offset of the playing piece's tuning from A440, in cents. */
  cents: 0,
  /** Pitch classes (0 = C) of its pentatonic scale, ascending. */
  scale: [...DEFAULT_SCALE],
  listeners: [] as Array<() => void>,

  set(cents: number, scale: number[]) {
    const s = scale.length ? [...scale].sort((a, b) => a - b) : [...DEFAULT_SCALE];
    if (cents === this.cents && s.join() === this.scale.join()) return;
    this.cents = cents;
    this.scale = s;
    for (const cb of this.listeners) cb();
  },

  /**
   * Frequency of a scale degree. Degree 0 is the first scale note at or above C of `octave`
   * (C4 = middle C); degrees run up the scale and wrap into higher (or, if negative, lower) octaves.
   */
  note(degree: number, octave = 4): number {
    const n = this.scale.length;
    const oct = octave + Math.floor(degree / n);
    const pc = this.scale[((degree % n) + n) % n];
    const midi = 12 * (oct + 1) + pc;
    return 440 * Math.pow(2, (midi - 69) / 12 + this.cents / 1200);
  },

  /** Multiplier that moves a concert-pitch frequency into the current tuning. */
  ratio(): number {
    return Math.pow(2, this.cents / 1200);
  },
};
