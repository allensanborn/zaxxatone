// Turns raw pitch detections into the pitch the game acts on.
//
// Responsibilities, in order:
//   - noise gate with hysteresis, set from the noise of the room
//   - the game's own guide note left out while it is still ringing in the
//     microphone (speaker echo)
//   - short hold over dropouts, so a "wah" or a re-press does not blank the ship
//   - suppression of brief octave slips from the detector
//   - median of the last few estimates
//   - a sticky octave lock, so the player may use any octave of the instrument
//   - light smoothing for the ship's displayed altitude
//
// Pure module (no Web Audio), covered by tests/tracker.test.mjs.

// How loud a sound has to be before it counts as playing (RMS, full scale = 1).
// GATE_MIN is also what the sound check goes by: a note it shows is a note a flight hears,
// in a room quiet enough for it. In a noisier room the gate sits at four times the room's
// own noise, and never above GATE_MAX.
export const GATE_MIN = 0.0045;
export const GATE_MAX = 0.008;

export function gateFor(ambient) {
  const g = ambient * 4;
  return g < GATE_MIN ? GATE_MIN : g > GATE_MAX ? GATE_MAX : g;
}

// The level under which the microphone is taken to have heard nothing of a guide note: three
// times the room's noise. Bounded above, because a "noise" figure that large is not the room:
// somebody was playing while it was taken, and then the answer has to be "cannot tell", not
// "no echo".
export function echoFloor(ambient) {
  const f = ambient * 3;
  return f < 0.003 ? 0.003 : f > 0.012 ? 0.012 : f;
}

function median3(a, b, c) {
  return a > b ? (b > c ? b : a > c ? c : a) : a > c ? a : b > c ? c : b;
}

export class PitchTracker {
  constructor(opts = {}) {
    this.gate = opts.gate ?? GATE_MAX; // RMS needed to start sounding (lowered once the room has been measured)
    this.gateClose = opts.gateClose ?? 0.6; // fraction of gate needed to keep sounding
    this.bleedMargin = opts.bleedMargin ?? 3; // signal must beat predicted echo by this factor
    this.holdSec = opts.holdSec ?? 0.1;
    this.echoHoldSec = opts.echoHoldSec ?? 0.3; // how long the last pitch is kept while an echo is in the way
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
    // why the newest analysis was not taken for playing: 'quiet' (under the gate), 'unclear'
    // (no pitch in it), 'echo' (the measured echo of a guide note is in the way), 'guide'
    // (it may be a guide note, and the echo has not been measured), or '' (it was taken)
    this.why = 'quiet';
    this.need = this.gate;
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

  // How loud a sound has to be just now to count as playing: less to keep sounding than to
  // start.
  get needNow() {
    return this.voiced && !this.held ? this.gate * this.gateClose : this.gate;
  }

  // What update() would make of a reading, without taking it: '' if it would be taken for
  // playing, or why not (see `why`). The arguments are update()'s.
  judge(det, bleed = 0, doubt = false) {
    const level = det ? det.rms : 0;
    if (level < this.needNow) return 'quiet';
    if (!(det && det.freq > 0)) return 'unclear';
    if (level < bleed * this.bleedMargin) return 'echo';
    return doubt ? 'guide' : '';
  }

  // t: seconds on the audio clock. dt: seconds since the previous call.
  // det: { freq, midi, rms } from the detector (freq 0 = no pitch); rms is the level over the
  //      whole analysis window, which is what the pitch was read from.
  // target: MIDI number of the note the player should be on now (or the nearest one), or null.
  // bleed: predicted RMS of the game's own guide sound over that same window.
  // doubt: the sound may be the game's own for another reason (see PingGuard).
  // mixed: a guide note may be sounding along with the player just now.
  update(t, dt, det, target, bleed = 0, doubt = false, mixed = false) {
    let raw = det && det.freq > 0 ? det.midi : null;
    this.need = this.needNow;
    this.why = this.judge(det, bleed, doubt);
    if (this.why) raw = null;

    if (raw === null) {
      // Sound that is there but cannot be trusted yet (the guide note is still ringing) is not
      // silence: the last pitch stays lit a little longer, so the ship does not blink at
      // every guide note.
      const masked = this.why === 'echo' || this.why === 'guide';
      if (this._lastRaw !== null && t - this._lastRawT <= (masked ? this.echoHoldSec : this.holdSec)) {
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
      } else if (mixed && jump < -7) {
        // Two notes at once (the player's and a guide note's) read as one far below both: the
        // pitch whose overtones they would both be. It lasts as long as the guide note does.
        this._glitchT += dt;
        if (this._glitchT < this.glitchSec) raw = this._lastRaw;
        else this._glitchT = 0; // it stayed: the player really went down there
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
        // Settled once three readings agree on it: one stray reading at the start of a note
        // (two sounds at once, say) must not put the player in the wrong octave.
        this.octave = kBest;
        this.locked = h.length === 3;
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
//
// What is kept is the echo's measured shape, not a formula for it: `env[i]` is its level (RMS)
// during step i, where a step is ENV_STEP seconds and step 0 begins ENV_FROM seconds before the
// note was scheduled. The delay (the sound's trip out of the speaker and back into the
// microphone) and the ring of the room are simply part of that shape. Measured from the
// count-in notes, and from those alone: see calibrateBleed below. (A measurement kept going
// through the song would sooner or later take a short played note for an echo, and from then
// on hold the player's own notes back.)
export const ENV_STEP = 0.02;
export const ENV_FROM = -0.04;
const ENV_SPAN = 0.6; // how long after a note its echo is followed

export class BleedModel {
  constructor() {
    this.peak = 0; // RMS of a guide note as heard by the microphone
    this.delay = 0; // seconds from scheduling a note to hearing it
    this.tau = 0.12; // how fast the echo dies away once measuring stops (time constant, seconds)
    this.env = null; // the measured shape; without one, a plain decay from peak, delay and tau
    this.onsets = []; // audio-clock times of recent guide notes
    this.valid = false;
  }

  clear() {
    this.peak = 0;
    this.env = null;
    this.valid = false;
    this.onsets.length = 0;
  }

  // Take over a measurement: { peak, delay, tau, env } as calibrateBleed returns it.
  set(m) {
    this.peak = m.peak;
    this.delay = m.delay;
    this.tau = m.tau;
    this.env = m.env || null;
    this.valid = true;
  }

  addOnset(time) {
    this.onsets.push(time);
    if (this.onsets.length > 64) this.onsets.splice(0, 32);
  }

  // Level of one note's echo, `since` seconds after the note was scheduled.
  after(since) {
    return this.valid && this.peak > 0 ? this._one(since) : 0;
  }

  _one(since) {
    const env = this.env;
    if (!env) {
      const s = since - this.delay;
      return s < -0.03 ? 0 : this.peak * Math.exp(-Math.max(0, s) / this.tau);
    }
    const x = (since - ENV_FROM) / ENV_STEP;
    if (x < 0) return 0;
    const i = Math.floor(x);
    if (i < env.length) return env[i];
    // past what was measured: it goes on dying away
    return env[env.length - 1] * Math.exp(-((x - env.length) * ENV_STEP) / this.tau);
  }

  // Expected echo RMS at audio-clock time t.
  at(t) {
    if (!this.valid || this.peak <= 0) return 0;
    let power = 0;
    for (let i = this.onsets.length - 1; i >= 0; i--) {
      const since = t - this.onsets[i];
      if (since > 1.5) break;
      const v = this._one(since);
      power += v * v;
    }
    return Math.sqrt(power);
  }

  // Expected echo RMS over the analysis window that ends at t. This is what a reading has to
  // be held against: its pitch was read from the whole window, and the window still holds the
  // loud start of a guide note for a while after the note itself has died away.
  over(t, win) {
    if (!this.valid || this.peak <= 0) return 0;
    const n = 8;
    let power = 0;
    for (let k = 0; k < n; k++) {
      const v = this.at(t - (win * (k + 0.5)) / n);
      power += v * v;
    }
    return Math.sqrt(power / n);
  }
}

const STEPS = Math.ceil((ENV_SPAN - ENV_FROM) / ENV_STEP);

// How one guide note came back through the microphone.
//   samples: level readings [{ t, rms }] on the audio clock, in order
//   p: when the note was scheduled; end: where to stop looking (the next note, or the present)
//   floor: the level under which there is nothing to speak of
//   maxFall: the longest the echo of such a note takes to sink to under a third of its loudest
// Returns null if there are too few readings to tell, otherwise
//   { usable, peak, delay, tau, shape }
// usable is false when what was heard cannot be told from somebody playing: something was
// already sounding when the note came, or the sound stayed instead of dying away as the note
// did. A played note is told by its length, from its first moment to its last: where in it
// the loudest moment falls is chance (the mouth of an otamatone opens and closes), so the
// time from the loudest moment to the end says nothing by itself.
// shape is the level in each step (see ENV_STEP); null when nothing was heard (peak 0).
export function pingEcho(samples, p, end, floor, maxFall = 0.36) {
  const shape = new Float32Array(STEPS).fill(-1);
  let n = 0;
  let pk = 0;
  let pkT = p;
  let before = 0;
  let last = -1;
  for (const s of samples) {
    if (s.t < p - 0.08) continue;
    if (s.t >= end) break;
    if (s.t < p && s.rms > before) before = s.rms;
    const i = Math.floor((s.t - p - ENV_FROM) / ENV_STEP);
    if (i >= 0 && i < STEPS) {
      if (s.rms > shape[i]) shape[i] = s.rms;
      if (i > last) last = i;
    }
    if (s.t >= p - 0.02) {
      n++;
      if (s.rms > pk) {
        pk = s.rms;
        pkT = s.t;
      }
    }
  }
  if (n < 4) return null;
  if (pk < floor) return { usable: true, peak: 0, delay: 0, tau: 0, shape: null };
  const out = { usable: false, peak: pk, delay: 0, tau: 0, shape: null };
  if (before >= Math.max(floor, pk * 0.3)) return out; // something was sounding already
  let onsetT = -1;
  let fallT = -1;
  for (const s of samples) {
    if (s.t < p - 0.02) continue;
    if (s.t >= end) break;
    if (onsetT < 0 && s.rms > Math.max(floor, pk * 0.35)) onsetT = s.t;
    if (s.t > pkT && s.rms < pk * 0.3) {
      fallT = s.t;
      break;
    }
  }
  if (fallT < 0 || fallT - pkT > maxFall) return out; // it stayed: somebody is playing
  if (fallT - (onsetT < 0 ? pkT : onsetT) > maxFall + 0.05) return out; // too long for a guide note
  out.delay = Math.max(0, (onsetT < 0 ? pkT : onsetT) - p);
  out.tau = Math.max(0.03, (fallT - pkT) / 1.2);
  // a step that no reading fell into takes the louder of its neighbours
  for (let i = 0; i <= last; i++) {
    if (shape[i] >= 0) continue;
    let b = i + 1;
    while (b <= last && shape[b] < 0) b++;
    shape[i] = Math.max(i > 0 ? shape[i - 1] : 0, b <= last ? shape[b] : 0);
  }
  // After its loudest moment an echo only sinks. Where the level stops sinking altogether,
  // something else has begun to sound (the player, answering the note): the echo is taken to
  // have gone on dying away underneath. A room that rings for a long time still sinks.
  let top = 0;
  for (let i = 1; i <= last; i++) if (shape[i] > shape[top]) top = i;
  let cut = last + 1;
  for (let i = top + 1; i <= last; i++) {
    if (shape[i] > shape[i - 1]) shape[i] = shape[i - 1];
    if (i >= top + 3 && shape[i] > floor && shape[i] > 0.9 * shape[i - 3]) {
      cut = i - 2;
      break;
    }
  }
  const k = Math.exp(-ENV_STEP / out.tau);
  for (let i = Math.max(cut, 1); i < STEPS; i++) shape[i] = shape[i - 1] * k;
  out.shape = shape;
  out.usable = true;
  return out;
}

// From the echoes of several notes to one description of the echo.
// list: what pingEcho made of each note. Returns { valid, reason, peak, delay, tau, env }.
export function combineEchoes(list, ambient, floor) {
  const out = { peak: 0, delay: 0, tau: 0.12, env: null, valid: false, reason: '' };
  const heard = list.filter(Boolean);
  if (!heard.length) {
    out.reason = 'no readings';
    return out;
  }
  const usable = heard.filter((e) => e.usable);
  if (usable.length < Math.min(2, heard.length)) {
    out.reason = 'sound did not die away between pings';
    return out;
  }
  // The middle one: the loudest may be an accident (a cough, a knock, a note played along) and
  // must not be taken for the echo, and the quietest may be a note the speaker swallowed.
  const middle = (vals) => vals.sort((a, b) => a - b)[Math.floor(vals.length / 2)];
  const peak = middle(usable.map((e) => e.peak));
  if (peak < floor) {
    out.valid = true; // measured, and there is no echo to speak of
    out.reason = 'no echo';
    return out;
  }
  const loud = usable.filter((e) => e.shape);
  out.peak = peak;
  out.delay = Math.min(0.4, middle(loud.map((e) => e.delay)));
  out.tau = Math.min(0.3, middle(loud.map((e) => e.tau)));
  const env = new Float32Array(STEPS);
  for (let i = 0; i < STEPS; i++) {
    const v = middle(usable.map((e) => (e.shape ? e.shape[i] : 0)));
    env[i] = Math.sqrt(Math.max(0, v * v - ambient * ambient)); // less the room's own noise
  }
  // Every step allows for its neighbours: the readings are some milliseconds apart, and a note
  // is not played to the millisecond.
  const wide = new Float32Array(STEPS);
  for (let i = 0; i < STEPS; i++) wide[i] = Math.max(env[i], i > 0 ? env[i - 1] : 0, i < STEPS - 1 ? env[i + 1] : 0);
  out.env = wide;
  out.valid = true;
  out.reason = 'echo';
  return out;
}

// The echo, worked out from level readings taken around a run of guide notes (the count-in).
// samples: [{ t, rms }] in order; pings: the time each note was scheduled for; ambient: RMS of
// the room's own noise; until: when the readings stop (a note scheduled for the last fifth of
// a second before that, or later, has not been heard out and is left alone).
export function calibrateBleed(samples, pings, ambient, until = Infinity, maxFall = 0.36) {
  const floor = echoFloor(ambient);
  const times = pings.filter((p) => p <= until - 0.2).sort((a, b) => a - b);
  const list = times.map((p, k) => pingEcho(samples, p, Math.min(p + ENV_SPAN, k + 1 < times.length ? times[k + 1] : until), floor, maxFall));
  return combineEchoes(list, ambient, floor);
}

// What is left of a guide note, told by that note itself.
//
// The measured echo (BleedModel) is the echo of the count-in notes, at their pitch. Another
// pitch can come back louder (a small speaker gives little of the low notes), and the ring of
// a room does not sink as evenly as the measurement takes it to. So a sound at a guide note's
// own pitch, in the moments after that note, is also held against the note as it was heard
// this time: far under its loudest, it is taken for the last of it. How far under shrinks as
// the note recedes.
//
// This never holds back a player who is as loud as the echo or louder: a note that is being
// played does not sink to a fifth of its own loudest and stay in tune. A player much quieter
// than the speakers has to wait a little longer for the ship (see `share` and `half`).
export class EchoTail {
  constructor(opts = {}) {
    this.share = opts.share ?? 0.2; // of the note's loudest: what a sound has to reach at first
    this.flat = opts.flat ?? 0.1; // for this long after the note arrived (seconds)
    this.half = opts.half ?? 0.07; // after that, the share halves every so many seconds
    this.span = opts.span ?? 0.4; // and this long after the note, nothing is left of it
    this.rise = opts.rise ?? 0.12; // a note is at its loudest within this of arriving
    this.notes = []; // { t, midi, top }, in the order they sound
  }

  // A guide note of pitch `midi` has been scheduled for audio-clock time t.
  add(t, midi) {
    this.notes.push({ t, midi, top: 0 });
    if (this.notes.length > 32) this.notes.splice(0, 16);
  }

  // Call once for every analysis. level: RMS over the analysis window; midi: the pitch read
  // from it (null: none); delay: seconds from a note being scheduled to its being heard.
  // Returns the level under which this reading is taken for the tail of a guide note (0 when
  // no guide note of that pitch, in any octave, has just sounded).
  need(t, midi, level, delay = 0) {
    let need = 0;
    for (let i = this.notes.length - 1; i >= 0; i--) {
      const n = this.notes[i];
      const since = t - n.t - delay;
      if (since > this.span) break;
      if (since < -0.03) continue; // not heard yet
      if (since <= this.rise && level > n.top) n.top = level;
      if (midi === null) continue;
      const d = Math.abs(((((midi - n.midi + 6) % 12) + 12) % 12) - 6);
      if (d >= 0.7) continue;
      const v = n.top * this.share * (since <= this.flat ? 1 : Math.pow(0.5, (since - this.flat) / this.half));
      if (v > need) need = v;
    }
    return need;
  }
}

// The guide notes whose sound may still be in the analysis window that ends at t: the ones to
// take out of it before reading the player's pitch (see notch.js).
//   notes: as EchoTail keeps them ({ t, midi, top }, in the order they sound)
//   bleed: the echo as measured (a BleedModel); win: the length of the window (s)
//   cut: the level under which what is left of a note no longer matters
//   out: { midi: [...], since: [...] } with room for as many notes as can be taken out at once
// Fills out.midi (newest first) and out.since (how long ago each was heard), and returns out
// with n: how many; settled: the beginning of every one of them has passed out of the window
// (a beginning is the one thing that cannot be taken out); crowded: there are more of them
// than out.midi holds.
const SOUND_LEAD = 0.03; // a note may be heard this much sooner than it was measured to be
export const SOUND_GUARD = 0.006; // and its beginning takes this long
const SOUND_SURE = 0.1; // for this long after a note has filled a window, it is taken to sound
export function sounding(notes, bleed, t, win, cut, out) {
  out.n = 0;
  out.settled = true;
  out.crowded = false;
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i];
    const since = t - n.t - bleed.delay; // since it was heard
    if (since > 1.5) break;
    if (since < -SOUND_LEAD) continue; // not heard yet
    if (since > win + SOUND_SURE) {
      // How loud it still was when the window began, going by the echo as measured and by
      // how loud this very note came back.
      const scale = bleed.peak > 0 && n.top > bleed.peak ? n.top / bleed.peak : 1;
      if (scale * bleed.after(t - win - n.t) < cut) continue;
    }
    if (since < win + SOUND_GUARD) out.settled = false;
    let known = false;
    for (let k = 0; k < out.n; k++) if (out.midi[k] === n.midi) known = true;
    if (known) continue;
    if (out.n < out.midi.length) {
      out.midi[out.n] = n.midi;
      out.since[out.n++] = since;
    } else {
      out.crowded = true;
    }
  }
  return out;
}

// Until the echo has been measured (the count-in is what measures it), the game cannot tell
// its own guide note from the player by how loud it is. It can tell by how long the sound
// lasts: a guide note is over in a moment, a played note is held. So for a short while after
// each of its own notes, a sound at that note's pitch (in any octave) only counts once it has
// kept going.
export class PingGuard {
  constructor(opts = {}) {
    this.after = opts.after ?? 0.45; // seconds after a guide note in which its pitch is in doubt
    this.span = opts.span ?? 0.18; // how long a sound has to last to be a played note
    this.floor = opts.floor ?? 0.25; // and how far it may sink meanwhile, as a share of its loudest
    this.pings = []; // [time, midi]
    this.levels = []; // [time, rms]
  }

  addPing(t, midi) {
    this.pings.push([t, midi]);
    if (this.pings.length > 16) this.pings.splice(0, 8);
  }

  // Is a guide note sounding at time t, or only just over?
  near(t, within = 0.3) {
    for (let i = this.pings.length - 1; i >= 0; i--) {
      const since = t - this.pings[i][0];
      if (since > within) break;
      if (since > -0.03) return true;
    }
    return false;
  }

  // Call once for every analysis, heard or not. Returns true if a sound of pitch `midi`
  // (null: none) heard now may be the game's own note rather than the player.
  doubt(t, midi, level) {
    const lv = this.levels;
    lv.push([t, level]);
    while (lv.length && lv[0][0] < t - this.span - 0.05) lv.shift();
    if (midi === null) return false;
    let own = false;
    for (let i = this.pings.length - 1; i >= 0; i--) {
      const since = t - this.pings[i][0];
      if (since > this.after) break;
      if (since < -0.03) continue;
      const d = Math.abs(((((midi - this.pings[i][1] + 6) % 12) + 12) % 12) - 6);
      if (d < 0.7) {
        own = true;
        break;
      }
    }
    if (!own) return false;
    // held: sounding for the whole span, and never much quieter than at its loudest
    if (!lv.length || lv[0][0] > t - this.span) return true;
    let lo = Infinity;
    let hi = 0;
    for (const [, v] of lv) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return !(lo >= hi * this.floor);
  }
}
