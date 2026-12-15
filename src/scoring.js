// Scoring for a continuous-pitch instrument.
//
// Each note has a scored window that leaves out a grace period at the start
// (time to slide or re-press, longer after a big leap) and a short one at the
// end. Within the window we add up how long the player was within tolerance.
// Silence is excused up to 40 % of a note, so re-pressing repeated notes or
// taking a breath does not count against you, but staying silent does.
//
// Pure module, covered by tests/scoring.test.mjs.

export const TOLERANCES = [
  { id: 'wide', label: 'Relaxed', cents: 70 },
  { id: 'normal', label: 'Standard', cents: 45 },
  { id: 'tight', label: 'Strict', cents: 25 },
];

export const NEAR_FACTOR = 2; // "close" means within this many tolerances

// Frame states, also used to colour the trail.
export const ST_NONE = 0; // no note to play right now
export const ST_SILENT = 1; // a note is due but nothing is sounding
export const ST_IN = 2; // within tolerance
export const ST_NEAR = 3; // close
export const ST_OFF = 4; // far off

export function noteWindows(song, secPerBeat) {
  const notes = song.notes;
  const out = new Array(notes.length);
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    const durSec = n.dur * secPerBeat;
    const prev = notes[i - 1];
    const adjacent = prev && Math.abs(prev.beat + prev.dur - n.beat) < 1e-6;
    const leap = adjacent ? Math.abs(n.midi - prev.midi) : 0;
    const graceIn = Math.min(Math.min(0.28, 0.15 + 0.012 * leap), 0.35 * durSec);
    const graceOut = Math.min(0.06, 0.15 * durSec);
    out[i] = {
      from: n.beat + graceIn / secPerBeat,
      to: n.beat + n.dur - graceOut / secPerBeat,
      seconds: durSec - graceIn - graceOut,
    };
  }
  return out;
}

export class Scorer {
  constructor(song, opts) {
    this.song = song;
    this.tol = opts.tolCents;
    this.secPerBeat = opts.secPerBeat;
    this.windows = noteWindows(song, this.secPerBeat);
    const n = song.notes.length;
    this.tIn = new Float32Array(n);
    this.tVoiced = new Float32Array(n);
    this.tSeen = new Float32Array(n);
    this.sumCents = new Float32Array(n);
    this.nCents = new Uint16Array(n);
    this.errs = []; // signed cents of every scored, voiced frame within a semitone
    this.cursor = 0;
    this.streak = 0;
    this.bestStreak = 0;
    this.closed = -1; // index of the last note whose result is final
    this.lastState = ST_NONE;
    this.lastCents = 0;
    this.lastNote = -1;
  }

  // beat: song position being judged. dt: seconds of audio this frame stands for.
  // voiced/midi: what the player is doing. Returns the frame state (ST_*).
  frame(beat, dt, voiced, midi) {
    const notes = this.song.notes;
    let i = this.cursor;
    while (i < notes.length - 1 && notes[i].beat + notes[i].dur <= beat) i++;
    while (i > 0 && notes[i].beat > beat) i--;
    this.cursor = i;
    this._closeUpTo(beat);

    const n = notes[i];
    if (!n || beat < n.beat || beat >= n.beat + n.dur) {
      this.lastNote = -1;
      this.lastState = ST_NONE;
      return ST_NONE;
    }
    this.lastNote = i;
    const cents = voiced ? (midi - n.midi) * 100 : 0;
    this.lastCents = cents;
    let state;
    if (!voiced) state = ST_SILENT;
    else if (Math.abs(cents) <= this.tol) state = ST_IN;
    else if (Math.abs(cents) <= this.tol * NEAR_FACTOR) state = ST_NEAR;
    else state = ST_OFF;
    this.lastState = state;

    const w = this.windows[i];
    if (beat >= w.from && beat < w.to && dt > 0) {
      const d = Math.min(dt, 0.1);
      this.tSeen[i] += d;
      if (voiced) {
        this.tVoiced[i] += d;
        if (state === ST_IN) this.tIn[i] += d;
        if (Math.abs(cents) <= 100) {
          this.errs.push(cents);
          this.sumCents[i] += cents;
          this.nCents[i]++;
        }
      }
    }
    return state;
  }

  _closeUpTo(beat) {
    const notes = this.song.notes;
    while (this.closed + 1 < notes.length) {
      const k = this.closed + 1;
      if (notes[k].beat + notes[k].dur > beat) break;
      this.closed = k;
      const r = this.noteRatio(k);
      if (r >= 0.5) {
        this.streak++;
        if (this.streak > this.bestStreak) this.bestStreak = this.streak;
      } else if (r >= 0) {
        this.streak = 0;
      }
    }
  }

  // Scored window length for note i, with excusable silence taken out.
  _denominator(i) {
    const full = Math.max(this.windows[i].seconds, 0);
    const seen = Math.max(this.tSeen[i], full); // frames may be dropped; never score against less than the window
    const silent = Math.max(0, seen - this.tVoiced[i]);
    return seen - Math.min(silent, 0.4 * seen);
  }

  // Fraction of note i played in tune (0..1), or -1 if the note is too short to judge.
  noteRatio(i) {
    if (this.windows[i].seconds < 0.03) return -1;
    const den = this._denominator(i);
    return den > 0 ? Math.min(1, this.tIn[i] / den) : 0;
  }

  // Running accuracy over the notes finished so far (0..1).
  accuracy(upTo = this.closed) {
    let num = 0;
    let den = 0;
    for (let i = 0; i <= upTo; i++) {
      if (this.windows[i].seconds < 0.03) continue;
      num += this.tIn[i];
      den += this._denominator(i);
    }
    return den > 0 ? Math.min(1, num / den) : 0;
  }

  results() {
    const notes = this.song.notes;
    this._closeUpTo(Infinity);
    const perNote = [];
    let hit = 0;
    let judged = 0;
    for (let i = 0; i < notes.length; i++) {
      const ratio = this.noteRatio(i);
      const voicedShare = this.tSeen[i] > 0 ? this.tVoiced[i] / this.tSeen[i] : 0;
      const mean = this.nCents[i] ? this.sumCents[i] / this.nCents[i] : 0;
      perNote.push({ ratio, cents: mean, voicedShare });
      if (ratio >= 0) {
        judged++;
        if (ratio >= 0.5) hit++;
      }
    }
    const sorted = this.errs.slice().sort((a, b) => a - b);
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    const absSorted = this.errs.map(Math.abs).sort((a, b) => a - b);
    const typical = absSorted.length ? absSorted[Math.floor(absSorted.length / 2)] : 0;
    const accuracy = this.accuracy(notes.length - 1);
    const stars = accuracy >= 0.9 ? 3 : accuracy >= 0.75 ? 2 : accuracy >= 0.5 ? 1 : 0;
    let voicedSec = 0;
    for (let i = 0; i < notes.length; i++) voicedSec += this.tVoiced[i];
    return {
      accuracy,
      stars,
      hit,
      judged,
      bestStreak: this.bestStreak,
      medianCents: median, // signed: positive = sharp
      typicalCents: typical, // how far off, typically
      heard: voicedSec > 0.15, // something was sounding while notes were due
      close: this.errs.length > 0, // and at least some of it was within a semitone of the tune
      perNote,
    };
  }
}
