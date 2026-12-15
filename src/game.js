// One play-through of a song: clock, pitch tracking, scoring, trail.
//
// Timing model. The audio clock (AudioContext.currentTime) is the master.
//   - What you HEAR now was scheduled `outputLatency` ago, so the picture is
//     drawn for that earlier song position: sight and sound stay together.
//   - What the microphone analysis reports now was PLAYED a little earlier
//     still (input latency plus half the analysis window), so it is judged
//     against the song position that was on screen at that moment.
// The round trip is measured from the count-in pings when the microphone can
// hear the speakers; otherwise a typical figure is assumed. A manual offset
// in the settings covers what cannot be measured (Bluetooth, mostly).

import { PitchTracker, BleedModel, calibrateBleed } from './tracker.js';
import { Scorer, ST_NONE, ST_IN } from './scoring.js';
import { nextNoteIndex, noteIndexAt } from './songs.js';

const TRAIL_MAX = 900;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export class Game {
  constructor(audio, mic) {
    this.audio = audio;
    this.mic = mic;
    this.state = 'idle'; // idle | countin | playing | paused | done
    this.song = null;
    this.mode = 'mic';
    this.tracker = new PitchTracker();
    this.bleed = new BleedModel();
    this.lastGoodBleed = null;
    this.scorer = null;
    this.trail = [];
    this.pops = [];
    this.onEvent = () => {};
    this.inject = null; // test seam, see _attachInjected
    this.touch = { on: false, midi: 60 };
    this.results = null;
    this._reset();
  }

  _reset() {
    this.beat = 0; // song position shown on screen, in beats (negative during the count-in)
    this.shipMidi = null; // pitch the ship is drawn at
    this.voiced = false;
    this.cents = 0;
    this.frameState = ST_NONE;
    this.targetIdx = 0;
    this.accuracy = 0;
    this.streak = 0;
    this.countLeft = 0;
    this.trail.length = 0;
    this.pops.length = 0;
    this._lastT = -1;
    this._lastWall = 0;
    this._closedSeen = -1;
    this._calib = null;
    this._stalled = 0;
    this._hint = 0;
    this.echo = { state: 'unknown', peak: 0, delay: 0 };
  }

  get active() {
    return this.state === 'countin' || this.state === 'playing' || this.state === 'paused';
  }

  // opts: { mode, speed, tolCents, guide, guideVol, metronome, offsetMs }
  start(song, opts) {
    this.stop();
    this._reset();
    this.song = song;
    this.opts = opts;
    this.mode = opts.mode;
    const audio = this.audio;
    const listen = this.mode === 'listen';
    const usesMic = this.mode === 'mic';

    this.tracker = new PitchTracker();
    this.tracker.setRange(song.minMidi, song.maxMidi);
    this.bleed.clear();

    this._calib = usesMic ? { samples: [], pings: [], done: false, ambient: [] } : null;
    const guide = listen && opts.guide === 'off' ? 'ping' : opts.guide;
    const run = audio.startRun(song, {
      speed: opts.speed,
      guide,
      guideVol: listen ? Math.max(opts.guideVol, 0.6) : opts.guideVol,
      metronome: opts.metronome,
      startPing: true,
      onPing: (t, isCountIn) => {
        if (isCountIn && this._calib) this._calib.pings.push(t);
        this.bleed.addOnset(t);
      },
    });
    this.run = run;
    this.spb = run.spb;
    this.scorer = new Scorer(song, { tolCents: opts.tolCents, secPerBeat: run.spb });
    this.offsetSec = (opts.offsetMs || 0) / 1000;
    this.shipMidi = song.notes[0].midi;

    if (usesMic && this.inject) this._attachInjected(run);
    this.state = 'countin';
    this.results = null;
    this._lastWall = performance.now();
    this.onEvent('start');
  }

  // Test seam: play a prepared recording as if it were the microphone, optionally
  // mixed with a delayed copy of the game's own sound (a simulated speaker echo).
  _attachInjected(run) {
    const ctx = this.audio.ctx;
    const inj = this.inject;
    const mix = ctx.createGain();
    if (inj.buffer) {
      const src = ctx.createBufferSource();
      src.buffer = inj.buffer;
      src.connect(mix);
      const when = run.beat0 + (inj.delay ?? 0.05);
      const now = ctx.currentTime;
      if (when >= now) src.start(when);
      else src.start(now, now - when); // the recording begins before the count-in does
      this._injSrc = src;
    }
    if (inj.echoGain > 0) {
      const d = ctx.createDelay(1);
      d.delayTime.value = inj.echoDelay ?? 0.06;
      const g = ctx.createGain();
      g.gain.value = inj.echoGain;
      this.audio.master.connect(d).connect(g).connect(mix);
      this._injEcho = [d, g];
    }
    this.mic.attachNode(mix);
  }

  stop() {
    if (this.state === 'idle') return;
    this.audio.stopRun();
    this.audio.touchGate(false);
    if (this._injSrc) {
      try {
        this._injSrc.stop();
      } catch {
        /* never started */
      }
      this._injSrc = null;
    }
    if (this._injEcho) {
      try {
        this.audio.master.disconnect(this._injEcho[0]);
      } catch {
        /* gone */
      }
      this._injEcho = null;
    }
    if (this.state === 'paused') this.audio.resume();
    this.state = 'idle';
  }

  async pause(reason = 'user') {
    if (this.state !== 'countin' && this.state !== 'playing') return;
    this._resumeTo = this.state;
    this.state = 'paused';
    this.audio.touchGate(false);
    await this.audio.pause();
    this.onEvent('pause', reason);
  }

  async resume() {
    if (this.state !== 'paused') return;
    await this.audio.resume();
    this.tracker.reset();
    this.tracker.setRange(this.song.minMidi, this.song.maxMidi);
    this._lastT = -1;
    this._stalled = 0;
    this._lastWall = performance.now();
    this.state = this._resumeTo || 'playing';
    this.onEvent('resume');
  }

  // True while the microphone is still being checked for echo (during the count-in): until
  // then the game cannot tell the player's sound from its own.
  get checking() {
    return !!(this._calib && !this._calib.done);
  }

  // Touch / keyboard instrument. midi may be fractional.
  setTouch(on, midi) {
    this.touch.on = on;
    if (midi !== undefined && midi !== null) this.touch.midi = midi;
    if (this.mode === 'touch' && (this.state === 'countin' || this.state === 'playing')) {
      this.audio.touchSet(this.touch.midi);
      this.audio.touchGate(on);
    }
  }

  // Seconds between a sound being scheduled and the analysis of the player's answer to it.
  judgeLag() {
    const half = (this.mic.windowSec || 0.043) / 2;
    const b = this.bleed;
    const roundTrip = b.valid && b.peak > 0 ? b.delay : this.audio.outputLatency() + 0.04;
    return clamp(roundTrip, 0.02, 0.45) + half + this.offsetSec;
  }

  // Fraction of note i played in tune once it is over; -1 while it is still to come.
  noteDone(i) {
    return this.scorer && i <= this.scorer.closed ? Math.max(0, this.scorer.noteRatio(i)) : -1;
  }

  update() {
    if (this.state !== 'countin' && this.state !== 'playing') return;
    const audio = this.audio;
    const run = this.run;
    const song = this.song;
    const wall = performance.now();
    const wallDt = clamp((wall - this._lastWall) / 1000, 0, 0.1);
    this._lastWall = wall;

    // The audio clock stopped under us (phone call, another app took the audio): pause.
    if (audio.ctx.state !== 'running') {
      this._stalled += wallDt;
      if (this._stalled > 0.4) this.pause('interrupted');
      return;
    }
    this._stalled = 0;
    if (this.mode === 'mic' && this.mic.lost) {
      this.pause('miclost');
      return;
    }

    const now = audio.now();
    const beat = (now - audio.outputLatency() - run.beat0) / run.spb;
    this.beat = beat;
    if (this.state === 'countin') {
      this.countLeft = Math.max(0, Math.ceil(-beat - 1e-3));
      if (beat >= 0) {
        this.state = 'playing';
        this.onEvent('go');
      }
    }
    this.targetIdx = nextNoteIndex(song, Math.max(beat, 0), this.targetIdx);

    if (this.mode === 'mic') this._updateMic(now);
    else if (this.mode === 'touch') this._updateTouch(beat, wallDt);
    else this._updateListen(beat, wallDt);

    // notes that have just finished
    const sc = this.scorer;
    while (this._closedSeen < sc.closed) {
      const i = ++this._closedSeen;
      const r = sc.noteRatio(i);
      if (r >= 0.5) this.pops.push({ idx: i, t: wall });
    }
    if (this.pops.length > 24) this.pops.splice(0, this.pops.length - 24);
    this.accuracy = sc.accuracy();
    this.streak = sc.streak;

    if (beat >= song.totalBeats + 0.75) this._finish();
  }

  _pushTrail(beat, midi, st) {
    const tr = this.trail;
    tr.push({ beat, midi, st });
    if (tr.length > TRAIL_MAX) tr.splice(0, tr.length - TRAIL_MAX + 100);
  }

  _updateMic(now) {
    const r = this.mic.read(now);
    if (!r.fresh) return;
    const run = this.run;
    const song = this.song;
    const dt = this._lastT < 0 ? 0.016 : clamp(now - this._lastT, 0, 0.1);
    this._lastT = now;

    const cal = this._calib;
    if (cal && !cal.done) {
      if (now < run.t0 - 0.05) cal.ambient.push(r.fast);
      cal.samples.push({ t: now, rms: r.fast });
      const lastPing = run.beat0 - run.spb;
      if (now >= Math.min(lastPing + 0.5, run.beat0 + 0.02)) this._finishCalibration();
    }

    const beatJ = (now - this.judgeLag() - run.beat0) / run.spb;
    this._hint = nextNoteIndex(song, Math.max(beatJ, 0), this._hint);
    const target = song.notes[this._hint].midi;
    const tk = this.tracker;
    tk.update(now, dt, r, target, this.bleed.at(now));
    this.voiced = tk.voiced;
    if (tk.display !== null) this.shipMidi = tk.display;

    let st = ST_NONE;
    if (this.state === 'playing' && beatJ >= 0) st = this.scorer.frame(beatJ, dt, tk.voiced, tk.midi);
    this.frameState = st;
    // With no note due (the count-in, a rest) the reading is against the note coming up.
    this.cents = st !== ST_NONE ? this.scorer.lastCents : tk.voiced ? (tk.midi - target) * 100 : 0;
    this._pushTrail(beatJ, tk.voiced ? tk.display : null, st);
  }

  _finishCalibration() {
    const cal = this._calib;
    cal.done = true;
    const amb = cal.ambient.slice().sort((a, b) => a - b);
    const ambient = amb.length ? amb[Math.floor(amb.length / 2)] : 0;
    const res = calibrateBleed(cal.samples, cal.pings, ambient);
    const b = this.bleed;
    // A quiet room with no echo: let a quiet microphone through. The gate stays above
    // anything the echo measurement could have missed (it ignores peaks under 0.003).
    if (res.valid && res.peak === 0 && amb.length >= 8) {
      this.tracker.gate = clamp(ambient * 4, 0.0045, this.tracker.gate);
    }
    if (res.valid) {
      b.peak = res.peak;
      b.delay = res.delay;
      b.tau = res.tau;
      b.valid = true;
      this.lastGoodBleed = { peak: res.peak, delay: res.delay, tau: res.tau };
      this.echo = { state: res.peak > 0 ? 'echo' : 'clean', peak: res.peak, delay: res.delay };
    } else if (this.lastGoodBleed) {
      // The player was already playing during the count-in: reuse the last measurement.
      Object.assign(b, this.lastGoodBleed, { valid: true });
      this.echo = { state: 'reused', peak: b.peak, delay: b.delay };
    } else {
      this.echo = { state: 'unmeasured', peak: 0, delay: 0, reason: res.reason };
    }
    // A sustained guide tone cannot be told apart from the player once it reaches
    // the microphone, so fall back to short pings for the rest of this run.
    if (b.valid && b.peak > 0 && this.opts.guide === 'hold') {
      for (const ev of this.run.events) if (ev.kind === 'hold') ev.kind = 'ping';
      this.echo.switchedGuide = true;
    }
    this.onEvent('echo', this.echo);
  }

  _updateTouch(beat, dt) {
    const t = this.touch;
    this.voiced = t.on;
    const cur = this.shipMidi ?? t.midi;
    this.shipMidi = cur + (t.midi - cur) * (1 - Math.exp(-dt / 0.02));
    let st = ST_NONE;
    if (this.state === 'playing') st = this.scorer.frame(beat, dt, t.on, t.midi);
    this.frameState = st;
    // With no note due (the count-in, a rest) the reading is against the note coming up.
    this.cents = st !== ST_NONE ? this.scorer.lastCents : t.on ? (t.midi - this.song.notes[this.targetIdx].midi) * 100 : 0;
    this._pushTrail(beat, t.on ? this.shipMidi : null, st);
  }

  _updateListen(beat, dt) {
    const song = this.song;
    const i = beat >= 0 ? noteIndexAt(song, beat, this.targetIdx) : -1;
    const want = i >= 0 ? song.notes[i].midi : beat < 0 ? song.notes[0].midi : this.shipMidi;
    const cur = this.shipMidi ?? want;
    this.shipMidi = cur + (want - cur) * (1 - Math.exp(-dt / 0.045));
    this.voiced = i >= 0;
    this.cents = 0;
    let st = ST_NONE;
    if (this.state === 'playing') {
      st = this.scorer.frame(beat, dt, this.voiced, want);
      this.frameState = i >= 0 ? ST_IN : st;
    }
    this._pushTrail(beat, this.voiced ? this.shipMidi : null, i >= 0 ? ST_IN : ST_NONE);
  }

  _finish() {
    this.results = this.scorer.results();
    this.results.mode = this.mode;
    this.results.echo = this.echo;
    this.audio.stopRun();
    this.audio.touchGate(false);
    this.state = 'done';
    this.onEvent('done', this.results);
  }
}
