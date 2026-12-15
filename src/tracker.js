// Turns raw pitch detections into the pitch the game acts on.
//
// Responsibilities, in order:
//   - noise gate with hysteresis, raised while the game's own guide note may
//     still be ringing in the microphone (speaker echo)
//   - short hold over dropouts, so a "wah" or a re-press does not blank the ship
//   - suppression of brief octave slips from the detector
//   - median of the last few estimates
//   - a sticky octave lock, so the player may use any octave of the instrument
//   - light smoothing for the ship's displayed altitude
//
// Pure module (no Web Audio), covered by tests/tracker.test.mjs.

function median3(a, b, c) {
  return a > b ? (b > c ? b : a > c ? c : a) : a > c ? a : b > c ? c : b;
}

export class PitchTracker {
  constructor(opts = {}) {
    this.gate = opts.gate ?? 0.008; // RMS needed to start sounding
    this.gateClose = opts.gateClose ?? 0.6; // fraction of gate needed to keep sounding
    this.bleedMargin = opts.bleedMargin ?? 3; // signal must beat predicted echo by this factor
    this.holdSec = opts.holdSec ?? 0.1;
    this.glitchSec = opts.glitchSec ?? 0.12;
    this.relockSec = opts.relockSec ?? 0.25;
    this.smoothSec = opts.smoothSec ?? 0.035;
    this.rangeLo = -Infinity;
    this.rangeHi = Infinity;
    this.reset();
  }

  reset() {
    this.octave = 0; // whole octaves added to what the microphone hears
    this.locked = false;
    this.voiced = false;
    this.held = false;
    this.midi = null; // octave-adjusted, median-filtered pitch (used for scoring)
    this.display = null; // smoothed pitch (used for the ship)
    this.raw = null; // what the microphone actually heard, before the octave shift
    this._lastRaw = null;
    this._lastRawT = -1;
    this._hist = [];
    this._glitchT = 0;
    this._evidence = 0;
    this._evidenceFor = 0;
    this._outT = 0;
  }

  // Visible pitch range of the current song (MIDI numbers); used to re-lock the
  // octave if the player ends up far outside it.
  setRange(lo, hi) {
    this.rangeLo = lo;
    this.rangeHi = hi;
  }

  // t: seconds on the audio clock. dt: seconds since the previous call.
  // det: { freq, midi, rms } from the detector (freq 0 = no pitch).
  // target: MIDI number of the note the player should be on now (or the nearest one), or null.
  // bleed: predicted RMS of the game's own guide sound at the microphone right now.
  update(t, dt, det, target, bleed = 0) {
    let raw = det && det.freq > 0 ? det.midi : null;
    const level = det ? det.rms : 0;
    const need = Math.max(this.voiced && !this.held ? this.gate * this.gateClose : this.gate, bleed * this.bleedMargin);
    if (raw !== null && level < need) raw = null;

    if (raw === null) {
      if (this._lastRaw !== null && t - this._lastRawT <= this.holdSec) {
        this.voiced = true;
        this.held = true; // keep the last pitch for a moment
      } else {
        this.voiced = false;
        this.held = false;
        this._hist.length = 0;
        this._glitchT = 0;
      }
      return this;
    }

    // --- brief octave (or twelfth) slips: fold back unless they persist
    if (this._lastRaw !== null && t - this._lastRawT < 0.15) {
      const jump = raw - this._lastRaw;
      const aj = Math.abs(jump);
      const near = (x) => Math.abs(aj - x) < 0.7;
      if (near(12) || near(24) || near(19)) {
        this._glitchT += dt;
        if (this._glitchT < this.glitchSec) raw = this._lastRaw + (jump - Math.sign(jump) * (near(12) ? 12 : near(24) ? 24 : 19));
        else this._glitchT = 0; // it stayed: a real leap
      } else {
        this._glitchT = 0;
      }
    } else {
      this._glitchT = 0;
      this._hist.length = 0;
    }
    this._lastRaw = raw;
    this._lastRawT = t;

    // --- median of the last three
    const h = this._hist;
    h.push(raw);
    if (h.length > 3) h.shift();
    const med = h.length === 3 ? median3(h[0], h[1], h[2]) : raw;
    this.raw = med;

    // --- sticky octave lock
    if (target !== null && target !== undefined) {
      const kBest = Math.round((target - med) / 12);
      if (!this.locked) {
        this.octave = kBest;
        this.locked = true;
        this._evidence = 0;
      } else if (kBest !== this.octave) {
        // In tune with the target but in another octave: follow the player after a moment.
        if (Math.abs(med + 12 * kBest - target) < 1.2) {
          if (this._evidenceFor !== kBest) {
            this._evidenceFor = kBest;
            this._evidence = 0;
          }
          this._evidence += dt;
          if (this._evidence >= this.relockSec) {
            this.octave = kBest;
            this._evidence = 0;
          }
        } else {
          this._evidence = Math.max(0, this._evidence - 2 * dt);
        }
      } else {
        this._evidence = Math.max(0, this._evidence - dt);
      }
    }
    let midi = med + 12 * this.octave;

    // Far outside the song's range for a while: the lock is wrong, pick the nearest octave again.
    if (this.locked && (midi > this.rangeHi + 7 || midi < this.rangeLo - 7)) {
      this._outT += dt;
      if (this._outT > 0.4 && target !== null && target !== undefined) {
        this.octave = Math.round((target - med) / 12);
        midi = med + 12 * this.octave;
        this._outT = 0;
      }
    } else {
      this._outT = 0;
    }

    this.midi = midi;
    this.voiced = true;
    this.held = false;

    // --- display smoothing
    if (this.display === null) {
      this.display = midi;
    } else {
      const gap = Math.abs(midi - this.display);
      const tau = gap > 3 ? this.smoothSec * 0.4 : this.smoothSec;
      this.display += (midi - this.display) * (1 - Math.exp(-dt / tau));
    }
    return this;
  }
}

// Predicted level of the game's own guide note at the microphone ("speaker echo").
// Calibrated from the count-in pings; see calibrateBleed below.
export class BleedModel {
  constructor() {
    this.peak = 0; // RMS of a guide ping as heard by the microphone
    this.delay = 0; // seconds from scheduling a ping to hearing it
    this.tau = 0.12; // decay time constant of the echo
    this.onsets = []; // audio-clock times of recent guide pings
    this.valid = false;
  }

  clear() {
    this.peak = 0;
    this.valid = false;
    this.onsets.length = 0;
  }

  addOnset(time) {
    this.onsets.push(time);
    if (this.onsets.length > 64) this.onsets.splice(0, 32);
  }

  // Expected echo RMS at audio-clock time t.
  at(t) {
    if (!this.valid || this.peak <= 0) return 0;
    let best = 0;
    for (let i = this.onsets.length - 1; i >= 0; i--) {
      const since = t - this.onsets[i] - this.delay;
      if (since > 1.2) break;
      if (since < -0.03) continue; // not audible yet
      const v = this.peak * Math.exp(-Math.max(0, since) / this.tau);
      if (v > best) best = v;
    }
    return best;
  }
}

// Work out the echo from microphone level readings taken around the count-in pings.
// samples: [{ t, rms }] on the audio clock; pings: scheduled times of each ping; ambient: RMS floor.
// Returns { peak, delay, tau, valid, reason }.
export function calibrateBleed(samples, pings, ambient) {
  const out = { peak: 0, delay: 0, tau: 0.12, valid: false, reason: '' };
  const floor = Math.max(ambient * 3, 0.003);
  const peaks = [];
  const delays = [];
  const taus = [];
  let sustained = 0;
  for (const p of pings) {
    const win = samples.filter((s) => s.t >= p - 0.02 && s.t < p + 0.45);
    if (win.length < 4) continue;
    let pk = 0;
    let pkT = p;
    for (const s of win) {
      if (s.rms > pk) {
        pk = s.rms;
        pkT = s.t;
      }
    }
    if (pk < floor) {
      peaks.push(0);
      continue;
    }
    const onset = win.find((s) => s.rms > Math.max(floor, pk * 0.35));
    const tail = win.filter((s) => s.t > pkT + 0.25);
    const tailLevel = tail.length ? tail.reduce((a, s) => a + s.rms, 0) / tail.length : 0;
    if (tailLevel > pk * 0.5) sustained++; // does not die away: someone is playing, not an echo
    const fall = win.find((s) => s.t > pkT && s.rms < pk * 0.3);
    peaks.push(pk);
    if (onset) delays.push(onset.t - p);
    if (fall) taus.push((fall.t - pkT) / 1.2);
  }
  if (!peaks.length) {
    out.reason = 'no readings';
    return out;
  }
  if (sustained >= Math.max(1, Math.ceil(peaks.length / 2))) {
    out.reason = 'sound did not die away between pings';
    return out;
  }
  peaks.sort((a, b) => a - b);
  // lower-middle value: one loud accident during the count-in must not raise the gate
  const peak = peaks[Math.floor((peaks.length - 1) / 2)];
  if (peak < floor) {
    out.valid = true; // measured, and there is no echo to speak of
    out.reason = 'no echo';
    return out;
  }
  delays.sort((a, b) => a - b);
  taus.sort((a, b) => a - b);
  out.peak = peak;
  out.delay = delays.length ? Math.min(0.4, Math.max(0, delays[Math.floor(delays.length / 2)])) : 0.08;
  out.tau = taus.length ? Math.min(0.3, Math.max(0.08, taus[Math.floor(taus.length / 2)])) : 0.12;
  out.valid = true;
  out.reason = 'echo';
  return out;
}
