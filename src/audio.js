// Sound out: a small Web Audio synth and the song transport.
//
// The AudioContext clock is the master clock for the whole game. A song run is
// a list of timed events (count-in ticks, guide notes) fed to the audio thread
// a little ahead of time by _pump(). Pausing suspends the context, which
// freezes the clock, so everything already scheduled stays in step.

import { midiToFreq } from './pitch.js';
import { SmoothClock } from './clock.js';

const AC = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;

// Safari lets a page say what kind of sound it makes (navigator.audioSession.type). The game
// says one of two things:
//
//   'playback'         while it only plays. On an iPhone this keeps the sound on when the
//                      ring/silent switch is set to silent.
//   'play-and-record'  while it wants the microphone. This has to be said BEFORE the microphone
//                      is asked for: a page whose session says 'playback' is refused the
//                      microphone outright, with "AudioSession category is not compatible with
//                      audio capture" (WebKit, MediaDevices::getUserMedia). src/mic.js does the
//                      switching and puts 'playback' back.
//
// Returns whether the browser has such a session and took the value. In every other browser
// there is nothing to do and the answer is false.
export function setAudioSession(type) {
  try {
    const session = typeof navigator !== 'undefined' ? navigator.audioSession : null;
    if (!session) return false;
    session.type = type;
    return session.type === type;
  } catch {
    return false;
  }
}

// What the session says now, for the diagnostics panel; '' where the browser has none.
export function audioSessionType() {
  try {
    const session = typeof navigator !== 'undefined' ? navigator.audioSession : null;
    return session && typeof session.type === 'string' ? session.type : '';
  } catch {
    return '';
  }
}

// The shape of each voice. They are written down once, here, because the simulated flights
// (tests/sim/flight.mjs) render the same sounds without a browser.
//   level: gain at the top of the attack. attack, decay, length, fall: seconds.
//   partials: [multiple of the note's frequency, relative level].
export const PING_SHAPE = {
  level: 0.42,
  attack: 0.004,
  decay: 0.085,
  length: 0.75,
  partials: [
    [1, 1],
    [2, 0.32],
    [3, 0.1],
  ],
};
// The guide note while the microphone is listening: the same note, gone in a third of the
// time. However loud it arrives at the microphone, it is out of the way before the player
// has had time to answer it, so the game does not have to wait long to trust what it hears.
export const PIP_SHAPE = { ...PING_SHAPE, level: 0.5, decay: 0.03, length: 0.3 };
export const HOLD_SHAPE = { level: 0.2, attack: 0.025, sustain: 0.14 };
export const TICK_SHAPE = { level: 0.32, accentLevel: 0.5, hz: 2300, accentHz: 3400, q: 1.4, fall: 0.05, length: 0.08 };

export function countInBeats(song) {
  const bars = song.pickup > 0 ? 2 : Math.ceil(4 / song.beatsPerBar);
  return bars * song.beatsPerBar - song.pickup;
}

export function isDownbeat(song, beat) {
  const b = Math.round(beat - song.pickup);
  return ((b % song.beatsPerBar) + song.beatsPerBar) % song.beatsPerBar === 0;
}

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.run = null;
    this.clock = new SmoothClock();
    this._lat = 0;
    this._touch = null;
  }

  get ready() {
    return !!this.ctx;
  }

  // Create/resume the context. Call from a tap or key press.
  async unlock() {
    if (!AC) throw new Error('This browser cannot play sound (no Web Audio).');
    if (!this.ctx) {
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.85;
      this.master.connect(this.ctx.destination);
      this._noise = this._makeNoise();
      setAudioSession('playback');
    }
    if (this.ctx.state !== 'running') {
      try {
        await this.ctx.resume();
      } catch {
        /* stays suspended until the next gesture */
      }
    }
    return this.ctx;
  }

  // The song's clock in seconds: the audio clock, made even (see clock.js).
  // wall: the moment to tell the time for, in seconds on the page's clock. The frame loop
  // passes the time of the picture it is drawing; left out, it is the present.
  now(wall = performance.now() / 1000) {
    const ctx = this.ctx;
    if (!ctx) return 0;
    return ctx.state === 'running' ? this.clock.read(ctx.currentTime, wall) : this.clock.hold(ctx.currentTime);
  }

  // Seconds between scheduling a sound and hearing it. Not every browser reports it.
  outputLatency() {
    const c = this.ctx;
    if (!c) return 0.02;
    let v = c.outputLatency;
    if (!(v > 0.001 && v < 1)) v = c.baseLatency;
    if (!(v > 0.001 && v < 1)) v = 0.02;
    // Some browsers report a figure that wanders by a millisecond or two from one reading to
    // the next. The scene is drawn that much earlier or later, so the wandering is evened out;
    // a real change (another output device) is taken at once.
    if (!(Math.abs(v - this._lat) < 0.02)) this._lat = v;
    else this._lat += (v - this._lat) * 0.05;
    return this._lat;
  }

  _makeNoise() {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * TICK_SHAPE.length);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let seed = 12345;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      d[i] = (seed / 2147483648 - 1) * (1 - i / len);
    }
    return buf;
  }

  // ---- voices -------------------------------------------------------------

  // Music-box note: clear pitch at the start, gone within about 0.4 s, so it
  // gives the player the note without ringing on in the microphone.
  ping(midi, when, vel = 1, dest = this.master, shape = PING_SHAPE) {
    const ctx = this.ctx;
    const f = midiToFreq(midi);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, when);
    env.gain.exponentialRampToValueAtTime(shape.level * vel, when + shape.attack);
    env.gain.setTargetAtTime(0.0001, when + shape.attack, shape.decay);
    env.connect(dest);
    for (const [mult, amp] of shape.partials) {
      if (f * mult > ctx.sampleRate * 0.45) continue;
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f * mult;
      const g = ctx.createGain();
      g.gain.value = amp;
      o.connect(g).connect(env);
      o.start(when);
      o.stop(when + shape.length);
    }
  }

  // Sustained guide note (for headphones): a soft flute-like tone for the whole note.
  hold(midi, when, dur, vel = 1, dest = this.master) {
    const ctx = this.ctx;
    const f = midiToFreq(midi);
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = f;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.min(f * 3.2, 6000);
    const env = ctx.createGain();
    const end = when + Math.max(0.08, dur - 0.03);
    env.gain.setValueAtTime(0.0001, when);
    env.gain.exponentialRampToValueAtTime(HOLD_SHAPE.level * vel, when + HOLD_SHAPE.attack);
    env.gain.setTargetAtTime(HOLD_SHAPE.sustain * vel, when + 0.03, 0.2);
    env.gain.setTargetAtTime(0.0001, end, 0.03);
    o.connect(lp).connect(env).connect(dest);
    o.start(when);
    o.stop(end + 0.25);
  }

  // Unpitched tick for the count-in and metronome (noise, so the pitch detector ignores it).
  tick(when, accent = false, vel = 1, dest = this.master) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this._noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = accent ? TICK_SHAPE.accentHz : TICK_SHAPE.hz;
    bp.Q.value = TICK_SHAPE.q;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, when);
    env.gain.exponentialRampToValueAtTime((accent ? TICK_SHAPE.accentLevel : TICK_SHAPE.level) * vel, when + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, when + TICK_SHAPE.fall);
    src.connect(bp).connect(env).connect(dest);
    src.start(when);
    src.stop(when + TICK_SHAPE.length);
  }

  // ---- built-in instrument for touch mode ----------------------------------

  touchSet(midi) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    if (!this._touch) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2400;
      const pk = ctx.createBiquadFilter();
      pk.type = 'peaking';
      pk.frequency.value = 950;
      pk.Q.value = 1.6;
      pk.gain.value = 9;
      const g = ctx.createGain();
      g.gain.value = 0;
      o.connect(lp).connect(pk).connect(g).connect(this.master);
      o.frequency.value = midiToFreq(midi);
      o.start();
      this._touch = { o, g, on: false };
    }
    this._touch.o.frequency.setTargetAtTime(midiToFreq(midi), ctx.currentTime, 0.012);
  }

  touchGate(on) {
    if (!this._touch || this._touch.on === on) return;
    this._touch.on = on;
    this._touch.g.gain.setTargetAtTime(on ? 0.11 : 0, this.ctx.currentTime, on ? 0.012 : 0.03);
  }

  // ---- song transport -------------------------------------------------------

  // opts: speed (0.5..1), guide ('ping' | 'hold' | 'off'), guideVol (0..1),
  //       metronome (bool), startPing (bool: sound the first note on each count-in beat),
  //       clicks (bool, true unless given: click on each count-in beat),
  //       pips (bool: the pings are the short ones, for when the microphone is listening),
  //       onPing(time, isCountIn, midi): called for every pitched guide sound as it is scheduled.
  // A plain tone of an exact length, for the duet's ticks (see duet.js).
  tone(hz, when, len, edge, level = 0.35) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.frequency.value = hz;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, when);
    env.gain.linearRampToValueAtTime(level, when + edge);
    env.gain.setValueAtTime(level, when + len - edge);
    env.gain.linearRampToValueAtTime(0, when + len);
    osc.connect(env).connect(this.master);
    osc.start(when);
    osc.stop(when + len + 0.01);
  }

  // opts.at: the moment (audio clock) of the first sound of the count-in, where it has been
  // agreed with another device (a duet); otherwise it is a little while from now.
  startRun(song, opts) {
    this.stopRun();
    const ctx = this.ctx;
    const spb = 60 / (song.bpm * opts.speed);
    const countIn = countInBeats(song);
    const t0 = opts.at > ctx.currentTime ? opts.at : ctx.currentTime + 0.8; // quiet lead-in: lets the game measure room noise
    const beat0 = t0 + countIn * spb;

    const bus = ctx.createGain();
    bus.connect(this.master);
    const guide = ctx.createGain();
    guide.gain.value = opts.guideVol;
    guide.connect(bus);

    const events = [];
    const first = song.notes[0];
    for (let i = 0; i < countIn; i++) {
      const t = t0 + i * spb;
      if (opts.clicks !== false) events.push({ t, kind: 'tick', accent: isDownbeat(song, i - countIn) });
      if (opts.startPing) events.push({ t, kind: 'ping', midi: first.midi, countIn: true });
    }
    if (opts.guide !== 'off') {
      for (const n of song.notes) events.push({ t: beat0 + n.beat * spb, kind: opts.guide, midi: n.midi, dur: n.dur * spb });
    }
    if (opts.metronome) {
      for (let b = 0; b < song.totalBeats; b++) events.push({ t: beat0 + b * spb, kind: 'tick', accent: isDownbeat(song, b), soft: true });
    }
    events.sort((a, b) => a.t - b.t);

    const shape = opts.pips ? PIP_SHAPE : PING_SHAPE;
    const run = { bus, guide, events, next: 0, t0, beat0, spb, countIn, shape, onPing: opts.onPing, timer: 0, endTime: beat0 + song.totalBeats * spb };
    run.timer = setInterval(() => this._pump(), 40);
    this.run = run;
    this._pump();
    return run;
  }

  _pump() {
    const run = this.run;
    if (!run || !this.ctx) return;
    const now = this.ctx.currentTime;
    const horizon = now + 0.35;
    while (run.next < run.events.length && run.events[run.next].t < horizon) {
      const ev = run.events[run.next++];
      if (ev.t < now - 0.08) continue; // too late to be useful
      const t = Math.max(ev.t, now + 0.005);
      if (ev.kind === 'tick') {
        this.tick(t, ev.accent, ev.soft ? 0.45 : 1, run.bus);
      } else if (ev.kind === 'ping') {
        this.ping(ev.midi, t, 1, run.guide, run.shape);
        if (run.onPing) run.onPing(t, !!ev.countIn, ev.midi);
      } else if (ev.kind === 'hold') {
        this.hold(ev.midi, t, ev.dur, 1, run.guide);
        if (run.onPing) run.onPing(t, false, ev.midi);
      }
    }
  }

  stopRun() {
    const run = this.run;
    if (!run) return;
    clearInterval(run.timer);
    this.run = null;
    try {
      run.bus.gain.setTargetAtTime(0, this.ctx.currentTime, 0.02);
      setTimeout(() => {
        try {
          run.bus.disconnect();
        } catch {
          /* already gone */
        }
      }, 300);
    } catch {
      /* context closed */
    }
  }

  async pause() {
    if (this.ctx && this.ctx.state === 'running') {
      try {
        await this.ctx.suspend();
      } catch {
        /* ignore */
      }
    }
  }

  // The sound stopped although nobody paused it: ask the browser to start it again, and make
  // nothing of the answer (the game pauses the flight if the sound stays away).
  nudge() {
    try {
      const asked = this.ctx && this.ctx.state !== 'running' ? this.ctx.resume() : null;
      if (asked && asked.catch) asked.catch(() => {});
    } catch {
      /* not allowed now */
    }
  }

  async resume() {
    if (this.ctx && this.ctx.state !== 'running') {
      try {
        await this.ctx.resume();
      } catch {
        /* needs a gesture */
      }
    }
    this.clock.reset();
  }

  // A little rising figure for the results screen.
  fanfare(stars) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime + 0.05;
    const notes = [72, 76, 79, 84].slice(0, 1 + stars);
    notes.forEach((m, i) => this.ping(m, t + i * 0.11, 0.7));
  }
}
