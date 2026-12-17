// A whole flight without a browser.
//
// The game's own code flies the song: Game, the scheduling in AudioEngine, the analysis
// in MicInput, the tracker and the scorer. What is simulated is everything around it:
//   - the audio clock, stepped a frame at a time
//   - the sound the game makes (the same envelopes as src/audio.js, rendered here)
//   - a room: the speaker's sound arrives at the "microphone" late, coloured by a small
//     speaker, with a tail of reflections, and optionally squashed by a limiter
//   - a synthetic player (tests/e2e/perform.mjs) and the noise of the room
//
// It runs many times faster than real time, so a test can fly a song in every kind of
// room in a second or two. tests/echo.test.mjs is built on it.

import { AudioEngine, PING_SHAPE, HOLD_SHAPE, TICK_SHAPE } from '../../src/audio.js';
import { MicInput } from '../../src/mic.js';
import { Game } from '../../src/game.js';
import { midiToFreq } from '../../src/pitch.js';
import { renderPerformance } from '../e2e/perform.mjs';
import { mulberry32 } from '../../tools/signals.mjs';

function gauss(rand) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

// ---- stand-ins for the Web Audio objects the game touches --------------------------

const param = (v = 1) => ({
  value: v,
  setValueAtTime(x) {
    this.value = x;
    return this;
  },
  setTargetAtTime(x) {
    this.value = x; // at once: close enough for a level that is set once or twice a flight
    return this;
  },
  exponentialRampToValueAtTime(x) {
    this.value = x;
    return this;
  },
  linearRampToValueAtTime(x) {
    this.value = x;
    return this;
  },
  cancelScheduledValues() {
    return this;
  },
});

function node() {
  return {
    gain: param(1),
    frequency: param(0),
    Q: param(1),
    to: null,
    connect(n) {
      this.to = n;
      return n;
    },
    disconnect() {
      this.to = null;
    },
  };
}

// Gain from a node to the speakers: its own gain and that of everything after it.
function chainGain(n) {
  let g = 1;
  for (let k = n; k; k = k.to) g *= k.gain.value;
  return g;
}

// The engine with its voices written down instead of played.
class SimAudio extends AudioEngine {
  constructor(ctx) {
    super();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.85;
    this.voices = [];
  }

  ping(midi, when, vel = 1, dest = this.master, shape = PING_SHAPE) {
    this.voices.push({ kind: 'ping', f: midiToFreq(midi), when, vel, dest, shape, end: when + shape.length });
  }

  hold(midi, when, dur, vel = 1, dest = this.master) {
    const off = when + Math.max(0.08, dur - 0.03);
    this.voices.push({ kind: 'hold', f: midiToFreq(midi), when, vel, dest, off, end: off + 0.25 });
  }

  tick(when, accent = false, vel = 1, dest = this.master) {
    this.voices.push({ kind: 'tick', when, vel, dest, accent, end: when + TICK_SHAPE.length, wave: null });
  }

  startRun(song, opts) {
    const run = super.startRun(song, opts);
    clearInterval(run.timer); // the simulation pumps the scheduler itself
    return run;
  }

  stopRun() {
    if (this.run) clearInterval(this.run.timer);
    this.run = null;
  }

  // the simulated clock is even already
  now() {
    return this.ctx.currentTime;
  }

  touchSet() {}

  touchGate() {}
}

// ---- the sound of each voice, as src/audio.js builds it ------------------------------

function pingAt(v, t, nyq) {
  const s = v.shape;
  const tp = t - v.when;
  if (tp < 0 || tp >= s.length) return 0;
  const top = s.level * v.vel;
  const env = tp < s.attack ? 0.0001 * Math.pow(top / 0.0001, tp / s.attack) : 0.0001 + (top - 0.0001) * Math.exp(-(tp - s.attack) / s.decay);
  const w = 2 * Math.PI * v.f * tp;
  let x = 0;
  for (const [mult, amp] of s.partials) if (v.f * mult <= nyq) x += amp * Math.sin(mult * w);
  return env * x;
}

function holdAt(v, t) {
  const s = HOLD_SHAPE;
  const tp = t - v.when;
  if (tp < 0 || t >= v.end) return 0;
  const top = s.level * v.vel;
  let env;
  if (tp < s.attack) env = 0.0001 * Math.pow(top / 0.0001, tp / s.attack);
  else if (tp < 0.03) env = top;
  else env = s.sustain * v.vel + (top - s.sustain * v.vel) * Math.exp(-(tp - 0.03) / 0.2);
  if (t >= v.off) env = 0.0001 + (env - 0.0001) * Math.exp(-(t - v.off) / 0.03);
  const w = 2 * Math.PI * v.f * tp;
  // a triangle wave through the low-pass: the fundamental and a little of the third and fifth
  return env * (Math.sin(w) - 0.111 * Math.sin(3 * w) + 0.016 * Math.sin(5 * w));
}

function tickWave(sr, accent, vel) {
  const s = TICK_SHAPE;
  const len = Math.floor(sr * s.length);
  const out = new Float32Array(len);
  const w0 = (2 * Math.PI * (accent ? s.accentHz : s.hz)) / sr;
  const alpha = Math.sin(w0) / (2 * s.q);
  const b0 = alpha / (1 + alpha);
  const a1 = (-2 * Math.cos(w0)) / (1 + alpha);
  const a2 = (1 - alpha) / (1 + alpha);
  const top = (accent ? s.accentLevel : s.level) * vel;
  let seed = 12345;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < len; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const x = (seed / 2147483648 - 1) * (1 - i / len);
    const y = b0 * x - b0 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    const t = i / sr;
    const env = t < 0.002 ? 0.0001 * Math.pow(top / 0.0001, t / 0.002) : t < s.fall ? top * Math.pow(0.0001 / top, (t - 0.002) / (s.fall - 0.002)) : 0.0001;
    out[i] = y * env;
  }
  return out;
}

// ---- the room ----------------------------------------------------------------------

// opts: echoGain (how much of the speaker's sound reaches the microphone; 0 = headphones),
//       echoDelay (s, output latency + flight + input latency), speakerHp (Hz: what a small
//       speaker cannot play), reverb ({ level, t60 }: reflections, relative to the direct
//       sound), limit (the speaker's limiter: sound above this is squashed), clip (the
//       microphone's ceiling: what arrives louder is cut off flat), noise (rms),
//       thump ({ at, len, level }: a burst of noise, as when the device is tapped or put down;
//       `at` is in seconds from the start of the flight)
class Room {
  constructor(sampleRate, seconds, audio, opts) {
    this.sr = sampleRate;
    this.audio = audio;
    this.n = Math.ceil(seconds * sampleRate) + 16;
    this.spk = new Float32Array(this.n);
    this.mic = new Float32Array(this.n);
    this.done = 0; // samples rendered so far
    this.player = null;
    this.playerAt = 0;
    this.noise = opts.noise ?? 0.0015;
    this.limit = opts.limit ?? 0;
    this.clip = opts.clip ?? 0;
    const th = opts.thump;
    this.thump = th ? { from: Math.round((0.25 + th.at) * sampleRate), to: Math.round((0.25 + th.at + th.len) * sampleRate), level: th.level } : null;
    const rand = mulberry32(opts.seed ?? 11);
    this.rand = rand;
    this.taps = [];
    const gain = opts.echoGain ?? 0;
    if (gain > 0) {
      const d0 = Math.round((opts.echoDelay ?? 0.06) * sampleRate);
      this.taps.push([d0, gain]);
      const rv = opts.reverb;
      if (rv && rv.level > 0) {
        const count = 48;
        for (let j = 0; j < count; j++) {
          const d = 0.008 + rand() * rv.t60 * 0.9;
          const g = gain * rv.level * Math.exp((-6.9 * d) / rv.t60) * (rand() < 0.5 ? -1 : 1) * Math.sqrt(8 / count);
          this.taps.push([d0 + Math.round(d * sampleRate), g]);
        }
      }
    }
    // a small speaker: second-order high-pass
    this.hp = null;
    if (opts.speakerHp > 0) {
      const w0 = (2 * Math.PI * opts.speakerHp) / sampleRate;
      const alpha = Math.sin(w0) / (2 * 0.707);
      const c = Math.cos(w0);
      const a0 = 1 + alpha;
      this.hp = { b0: (1 + c) / 2 / a0, b1: -(1 + c) / a0, b2: (1 + c) / 2 / a0, a1: (-2 * c) / a0, a2: (1 - alpha) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
    }
  }

  setPlayer(samples, at) {
    this.player = samples;
    this.playerAt = Math.round(at * this.sr);
  }

  // Render everything up to audio-clock time t.
  renderTo(t) {
    const end = Math.min(this.n, Math.floor(t * this.sr));
    if (end <= this.done) return;
    const { sr, spk, mic } = this;
    const nyq = sr * 0.45;
    const from = this.done;
    const live = this.audio.voices.filter((v) => v.end * sr > from);
    this.audio.voices = live;
    for (const v of live) {
      const g = chainGain(v.dest);
      if (g === 0) continue;
      const a = Math.max(from, Math.floor(v.when * sr));
      const b = Math.min(end, Math.ceil(v.end * sr));
      if (v.kind === 'tick') {
        if (!v.wave) v.wave = tickWave(sr, v.accent, v.vel);
        const start = Math.round(v.when * sr);
        for (let i = a; i < b; i++) {
          const k = i - start;
          if (k >= 0 && k < v.wave.length) spk[i] += g * v.wave[k];
        }
      } else if (v.kind === 'ping') {
        for (let i = a; i < b; i++) spk[i] += g * pingAt(v, i / sr, nyq);
      } else {
        for (let i = a; i < b; i++) spk[i] += g * holdAt(v, i / sr);
      }
    }
    const { hp, limit } = this;
    for (let i = from; i < end; i++) {
      let s = spk[i];
      if (limit > 0) s = limit * Math.tanh(s / limit);
      if (hp) {
        const y = hp.b0 * s + hp.b1 * hp.x1 + hp.b2 * hp.x2 - hp.a1 * hp.y1 - hp.a2 * hp.y2;
        hp.x2 = hp.x1;
        hp.x1 = s;
        hp.y2 = hp.y1;
        hp.y1 = y;
        s = y;
      }
      spk[i] = s;
    }
    const { player, playerAt, taps, noise, rand, thump, clip } = this;
    for (let i = from; i < end; i++) {
      let s = noise > 0 ? noise * gauss(rand) : 0;
      if (thump && i >= thump.from && i < thump.to) s += thump.level * gauss(rand);
      if (player) {
        const k = i - playerAt;
        if (k >= 0 && k < player.length) s += player[k];
      }
      for (let j = 0; j < taps.length; j++) {
        const k = i - taps[j][0];
        if (k >= 0) s += taps[j][1] * spk[k];
      }
      mic[i] = clip > 0 ? Math.max(-clip, Math.min(clip, s)) : s;
    }
    this.done = end;
  }

  // The newest buf.length samples at the microphone, as an analyser would hand them over.
  window(buf) {
    const end = this.done;
    const start = end - buf.length;
    for (let i = 0; i < buf.length; i++) {
      const k = start + i;
      buf[i] = k >= 0 ? this.mic[k] : 0;
    }
  }
}

// ---- one flight -----------------------------------------------------------------------

// f: { song, perf (options for renderPerformance; null = a silent player), settings (as the
//      game's own: guide, guideVol, speed, tolCents, metronome, offsetMs), room (see Room),
//      fps (60), sampleRate (48000), playerDelay (0.06: how far behind the clock the player's
//      sound arrives), block (0: the length in seconds of the blocks the device takes sound
//      in; the analyser only has the sound up to the last of them), before(game): called once
//      before the flight starts }
// Returns { results, echo, frames, notes, game, events }.
//   frames: one entry per analysis, { t, voiced, ship, midi, heard, rms, target }
//   notes: for each note the player played, { i, midi, start, end, lag, share }: how long the
//          ship took to reach the pitch being played, and for how much of the note it was there
export function fly(f) {
  const sr = f.sampleRate ?? 48000;
  const song = f.song;
  const ctx = {
    sampleRate: sr,
    currentTime: 0.25,
    state: 'running',
    outputLatency: 0.02,
    baseLatency: 0.005,
    destination: null,
    createGain: node,
    createBiquadFilter: node,
    createAnalyser: () => analyser,
  };
  const audio = new SimAudio(ctx);
  const analyser = { fftSize: 2048, smoothingTimeConstant: 0, getFloatTimeDomainData: (buf) => room.window(buf) };
  const settings = { mode: 'mic', speed: 1, tolCents: 45, guide: 'ping', guideVol: 0.7, metronome: false, offsetMs: 0, ...(f.settings || {}) };
  const spb = 60 / (song.bpm * settings.speed);
  const seconds = ctx.currentTime + 0.8 + (song.totalBeats + 12) * spb + 3;
  const room = new Room(sr, seconds, audio, f.room || {});
  const mic = new MicInput(audio);
  mic.attachNode(node());
  const game = new Game(audio, mic);
  const events = [];
  game.onEvent = (name, data) => events.push([name, data]);
  if (f.before) f.before(game);
  game.start(song, settings);
  const run = game.run;

  let perf = null;
  let perfAt = 0;
  if (f.perf) {
    perf = renderPerformance(song, { sampleRate: sr, speed: settings.speed, noise: 0, ...f.perf });
    perfAt = run.beat0 + (f.playerDelay ?? 0.06) - perf.lead;
    room.setPlayer(perf.samples, perfAt);
  }

  const frames = [];
  const dt = 1 / (f.fps ?? 60);
  const block = f.block ?? 0;
  const limit = seconds - 0.5;
  while (game.state !== 'done' && ctx.currentTime < limit) {
    ctx.currentTime += dt;
    audio._pump();
    // A device hands sound over in blocks: the analyser holds what there was at the last one.
    room.renderTo(block > 0 ? Math.floor(ctx.currentTime / block) * block : ctx.currentTime);
    game.update();
    const r = mic.last;
    if (r.fresh) {
      frames.push({
        t: ctx.currentTime,
        voiced: game.voiced,
        ship: game.shipMidi,
        midi: game.tracker.midi,
        heard: r.freq > 0 ? r.midi : null,
        rms: r.rms,
        target: song.notes[game._hint].midi,
      });
    }
  }
  if (game.state !== 'done') throw new Error('the simulated flight did not finish');

  // how the ship followed what was actually played
  const notes = [];
  if (perf) {
    const off = (f.perf.semis ?? 0) + (f.perf.cents ?? 0) / 100;
    const spans = perf.spans.slice(-song.notes.length);
    let k = 0;
    spans.forEach((s, i) => {
      const start = perfAt + s.start;
      const end = perfAt + s.end;
      const want = s.midi + off;
      while (k < frames.length && frames[k].t < start) k++;
      let lag = Infinity;
      let on = 0;
      let seen = 0;
      for (let j = k; j < frames.length && frames[j].t < end; j++) {
        const fr = frames[j];
        seen++;
        // the ship may show the tune in another octave than the one played
        const d = fr.ship === null ? 99 : Math.abs(((fr.ship - want + 6 + 1200) % 12) - 6);
        if (fr.voiced && d < 0.6) {
          on++;
          if (lag === Infinity) lag = fr.t - start;
        }
      }
      notes.push({ i, midi: want, start, end, lag, share: seen ? on / seen : 0 });
    });
  }
  return { results: game.results, echo: game.echo, frames, notes, game, events, run };
}

// Summary of how the ship followed the player: how many notes it never reached, and the
// typical and the slowest time it took to reach one.
export function following(flight) {
  const lags = flight.notes.map((n) => n.lag).filter((x) => x < Infinity).sort((a, b) => a - b);
  const missed = flight.notes.length - lags.length;
  const q = (p) => (lags.length ? lags[Math.min(lags.length - 1, Math.floor(lags.length * p))] : Infinity);
  const share = flight.notes.reduce((a, n) => a + n.share, 0) / (flight.notes.length || 1);
  return { notes: flight.notes.length, missed, median: q(0.5), p90: q(0.9), worst: lags.length ? lags[lags.length - 1] : Infinity, share };
}

// How much of the time, once the tune is under way, the game took something for the player.
export function voicedShare(flight) {
  const from = flight.run.beat0;
  const fr = flight.frames.filter((x) => x.t >= from);
  return fr.length ? fr.filter((x) => x.voiced).length / fr.length : 0;
}
