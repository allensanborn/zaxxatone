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
//
// The game's own sound in the microphone. When the speakers can be heard by the
// microphone, every guide note comes back as an echo at the very pitch the player is
// asked for. Three things keep it from being taken for the player:
//   - the guide notes are short while the microphone listens (see PIP_SHAPE in audio.js),
//     so an echo is over about a tenth of a second after its note;
//   - the echo's shape is measured from the count-in notes, and a sound has to stand clear
//     of it to count;
//   - a sound at a guide note's own pitch, just after that note, also has to stand clear of
//     what is left of the note as it was heard (see EchoTail in tracker.js);
//   - until it has been measured, a sound at a guide note's pitch only counts once it has
//     lasted longer than a guide note does.
// With no echo (headphones) none of this is in the way, and the guide notes ring on.
//
// Holding a sound back costs the player time: while a loud guide note is in the microphone,
// what they play cannot be told from it by its level. So a reading that would be held back is
// looked at once more with the guide notes taken out of it: they are tones the game knows
// exactly (see notch.js). If what is left can only be the player, it is gone by at once; if
// not, the part of it above the guide notes' own tones is asked the same; if there is any
// doubt left, the reading is held back as before.
// How loud a note has to be is a separate matter, and goes by the noise of the room alone.

import { PitchTracker, BleedModel, PingGuard, EchoTail, calibrateBleed, gateFor, echoFloor, sounding, SOUND_GUARD } from './tracker.js';
import { NotchRule, leftoverShares, firstLook, UPPER_CLEAR, CLICK_LEAD, LOOK_SLACK } from './notch.js';
import { midiToFreq } from './pitch.js';
import { PING_SHAPE, PIP_SHAPE } from './audio.js';
import { Scorer, ST_NONE, ST_IN } from './scoring.js';
import { nextNoteIndex, noteIndexAt } from './songs.js';
import { FlightLog, WHY, CLEANED } from './report.js';

const TRAIL_MAX = 900;
// After a count-in note is scheduled, how long its echo is looked at for what taking it out
// leaves behind (which of that falls before the note was heard is sorted out afterwards).
const LEFT_FROM = 0.03;
const LEFT_TO = 0.5;
// What is left of a count-in note is too much to pass over from this share of what a sound
// needs to count as playing (see leftoverShares). A quarter, and not just under the whole of
// it: a note of the song is another note than the count-in's, and it can leave a few times as
// much (a higher note comes back louder through a small speaker, and is cut off flat for
// longer by a microphone driven too hard). Three times a quarter, on top of the noise of any
// room that is quieter than two thirds of what a sound needs, is still less than a sound needs.
const LOUD_LEFT = 0.25;
// From this guide volume up, the count-in's notes are loud enough to count in by.
const COUNT_BY_NOTES = 0.2;
// For this long after two readings in a row saw the same sound, the sound is taken to come in
// blocks longer than the pictures are apart.
const BLOCKS_FOR = 1;
// The longest the echo of a short guide note takes to sink to under a third of its loudest.
const PIP_FALL = 0.15;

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
    this.log = null; // the last flight in numbers: see report.js
    this.room = null; // { ambient, floor, gate }: the room's noise, once a flight has measured it
    this._sound = { n: 0, midi: [0, 0, 0], since: [0, 0, 0], settled: true, crowded: false }; // see sounding()
    this._freqs = [];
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
    this._guard = null;
    this._tail = null;
    this._rule = null;
    // readings looked at with the guide notes taken out; those taken that way as a whole, and
    // those taken by the part above the guide notes' tones
    this.cleaned = { tried: 0, used: 0, upper: 0 };
    // How the sound came in. reads: analyses that followed on from another; same: those that
    // saw the same sound as the one before; sum, most: how much new sound the others saw (s);
    // time: how long the analyses spanned (s); window: how much an analysis looks at (s).
    this.sound = { reads: 0, same: 0, sum: 0, most: 0, time: 0, window: 0, at: -Infinity };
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
    this.log = new FlightLog();
    this.room = null;

    // What the count-in is listened to for: the level at every analysis, and when each of its
    // guide notes was sounded.
    this._calib = usesMic ? { done: false, samples: [], pings: [], left: [], seen: Infinity, blocks: -Infinity, clicked: true } : null;
    this._guard = usesMic ? new PingGuard() : null;
    this._tail = usesMic ? new EchoTail() : null;
    this._rule = usesMic ? new NotchRule() : null;
    const guide = listen && opts.guide === 'off' ? 'ping' : opts.guide;
    // The count-in is the measurement of how the guide notes come back, so while the microphone
    // listens it sounds what the song will sound and no more: its notes, and its clicks only
    // if the metronome is on. A click is noise, which cannot be taken out of what is heard,
    // and in a room that rings its echo would be measured as a part of every guide note.
    const clicks = !(usesMic && guide !== 'off' && !opts.metronome && opts.guideVol >= COUNT_BY_NOTES);
    if (this._calib) this._calib.clicked = clicks;
    const run = audio.startRun(song, {
      speed: opts.speed,
      at: opts.at,
      guide,
      guideVol: listen ? Math.max(opts.guideVol, 0.6) : opts.guideVol,
      metronome: opts.metronome,
      startPing: true,
      clicks,
      pips: usesMic, // short guide notes until the count-in has shown that there is no echo
      onPing: (t, isCountIn, midi) => {
        this.bleed.addOnset(t);
        if (this._calib && !this._calib.done) this._calib.pings.push(t);
        if (this._guard) this._guard.addPing(t, midi);
        if (this._tail) {
          this._tail.add(t, midi);
          this._readyFor(midi);
        }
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
    if (this.log) this.log.gap();
    this.state = this._resumeTo || 'playing';
    this.onEvent('resume');
  }

  // True while the microphone is still being checked for echo (during the count-in): until
  // then the game cannot tell the player's sound from its own.
  get checking() {
    return !!(this._calib && !this._calib.done);
  }

  // Are the guide notes of this flight the short ones (see _setEcho)?
  get shortGuide() {
    return !!(this.run && this.run.shape === PIP_SHAPE);
  }

  // A guide note has been scheduled: do the sums for taking it out of the sound now, with the
  // notes just before it, and not while its first picture is being drawn (see ToneNotch).
  _readyFor(midi) {
    const notch = this.mic.notch;
    if (!notch) return;
    const notes = this._tail.notes;
    const freqs = this._freqs;
    freqs.length = 0;
    freqs.push(midiToFreq(midi));
    for (let i = notes.length - 2; i >= 0 && freqs.length < this._sound.midi.length; i--) freqs.push(midiToFreq(notes[i].midi));
    notch.prepare(freqs);
  }

  // The window just analysed with the guide notes that may be sounding in it taken out, if
  // what is left can be trusted to be the player (see NotchRule); null if not.
  _withoutGuide(now) {
    const mic = this.mic;
    const tk = this.tracker;
    const s = sounding(this._tail.notes, this.bleed, now, mic.windowSec || 0.043, tk.gate * 0.25, this._sound);
    if (!s.n || !s.settled || s.crowded) return null;
    const freqs = this._freqs;
    freqs.length = 0;
    for (let i = 0; i < s.n; i++) freqs.push(midiToFreq(s.midi[i]));
    const rule = this._rule;
    const need = tk.needNow;
    const rest = mic.without(freqs);
    this.cleaned.tried++;
    if (rule.ok(rest, need, s.since, s.n)) {
      this.cleaned.used++;
      return rest;
    }
    const up = mic.above(freqs);
    if (up && rule.ok(up, need, s.since, s.n, true)) {
      this.cleaned.upper++;
      return up;
    }
    return null;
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

  // wall: the time of the picture being drawn, in milliseconds on the page's clock (what
  // requestAnimationFrame hands over); the present if left out.
  update(wall = performance.now()) {
    if (this.state !== 'countin' && this.state !== 'playing') return;
    const audio = this.audio;
    const run = this.run;
    const song = this.song;
    const wallDt = clamp((wall - this._lastWall) / 1000, 0, 0.1);
    this._lastWall = wall;

    // The audio clock stopped under us (phone call, another app took the audio): pause.
    if (audio.ctx.state !== 'running') {
      // Once, first, ask for it back: a phone can stop the sound for a moment of its own
      // accord (when the microphone is let go, say) and not start it again by itself.
      if (this._stalled === 0) audio.nudge();
      this._stalled += wallDt;
      if (this._stalled > 0.4) this.pause('interrupted');
      return;
    }
    this._stalled = 0;
    if (this.mode === 'mic' && this.mic.lost) {
      this.pause('miclost');
      return;
    }

    const now = audio.now(wall / 1000);
    this.log.frame(wall, now);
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
    else if (this.mode === 'touch') this._updateTouch(now, beat, wallDt);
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
    const snd = this.sound;
    if (r.moved !== undefined) {
      const gap = now - snd.at;
      snd.at = now;
      // not the first analysis, and not the one after a pause
      if (gap > 0 && gap < 0.25) {
        snd.reads++;
        snd.time += gap;
        snd.window = this.mic.windowSec || 0;
        if (r.moved <= 0) snd.same++;
        else {
          snd.sum += r.moved;
          if (r.moved > snd.most) snd.most = r.moved;
        }
      }
    }

    // The count-in is listened to for the noise of the room and the echo of the guide notes.
    const cal = this._calib;
    if (!cal.done) {
      // The level of the newest 10 ms, as every reading in the song will see it. That alone
      // would miss the loudest moment of a guide note that fell between two pictures, and the
      // echo would be taken for less than it is: so the 10 ms stretches between this reading
      // and the last are taken from the window too. (Not where the sound comes in blocks
      // longer than the pictures are apart, which shows as the same sound seen twice: what a
      // reading in between would have seen is then not known, and is not made up.)
      if (r.moved === 0) cal.blocks = now;
      const lv = this.mic.levels;
      const step = this.mic.levelStep;
      if (lv && step > 0 && r.moved > 0 && now - cal.blocks > BLOCKS_FOR) {
        for (let k = lv.length - 1; k >= 1; k--) {
          const t = now - k * step;
          if (t > cal.seen + 1e-4) cal.samples.push({ t, rms: lv[k] });
        }
      }
      cal.samples.push({ t: now, rms: r.fast });
      cal.seen = now;
      // and for what taking a guide note out of the sound leaves behind
      let p = -1;
      for (let i = cal.pings.length - 1; i >= 0 && p < 0; i--) if (cal.pings[i] <= now) p = cal.pings[i];
      if (p >= 0 && now - p >= LEFT_FROM && now - p <= LEFT_TO && this.mic.notch) {
        this._freqs.length = 0;
        this._freqs.push(midiToFreq(song.notes[0].midi));
        const rest = this.mic.without(this._freqs);
        const left = rest.rms;
        const up = this.mic.above(this._freqs);
        cal.left.push({ since: now - p, left, removed: rest.removed, up: up ? up.rms : 0 });
      }
      const lastPing = run.beat0 - run.spb;
      if (now >= Math.min(lastPing + 0.5, run.beat0 + 0.02)) this._finishCalibration(now);
    }

    const beatJ = (now - this.judgeLag() - run.beat0) / run.spb;
    this._hint = nextNoteIndex(song, Math.max(beatJ, 0), this._hint);
    const target = song.notes[this._hint].midi;
    const tk = this.tracker;
    const b = this.bleed;
    const heard = r.freq > 0 ? r.midi : null;
    // The game's own sound, as a level this reading has to stand clear of: the echo as the
    // count-in showed it, and what is left of the guide note just sounded, if the reading is
    // at that note's pitch.
    let echo = 0;
    if (b.valid && b.peak > 0) {
      echo = Math.max(b.over(now, this.mic.windowSec || 0.043), this._tail.need(now, heard, r.rms, b.delay) / tk.bleedMargin);
    }
    // Until the count-in has shown how the guide notes come back, they are told by their
    // pitch and by how short they are.
    const doubt = !cal.done && this._guard.doubt(now, heard, r.rms);
    // A reading the echo is in the way of is looked at again with the guide notes taken out.
    let rest = null;
    if (cal.done && b.valid && b.peak > 0) {
      const why = tk.judge(r, echo, doubt);
      if (why === 'echo' || why === 'unclear') rest = this._withoutGuide(now);
    }
    if (rest) tk.update(now, dt, rest, target, 0, false, this._guard.near(now));
    else tk.update(now, dt, r, target, echo, doubt, this._guard.near(now));
    this.voiced = tk.voiced;
    if (tk.display !== null) this.shipMidi = tk.display;

    let st = ST_NONE;
    if (this.state === 'playing' && beatJ >= 0) st = this.scorer.frame(beatJ, dt, tk.voiced, tk.midi);
    this.frameState = st;
    // With no note due (the count-in, a rest) the reading is against the note coming up.
    this.cents = st !== ST_NONE ? this.scorer.lastCents : tk.voiced ? (tk.midi - target) * 100 : 0;
    this._pushTrail(beatJ, tk.voiced ? tk.display : null, st);
    const why = rest && !tk.why ? CLEANED : WHY.indexOf(tk.why);
    this.log.add(now, beatJ, r.rms, rest ? rest.midi : heard === null ? NaN : heard, tk.need, echo, why, tk.why ? NaN : tk.midi, this.shipMidi ?? NaN);
  }

  // The count-in is over: how noisy is the room, and do the guide notes reach the microphone?
  _finishCalibration(now) {
    const cal = this._calib;
    cal.done = true;
    // The room's own noise is the level of the quiet moments: the low end of everything heard
    // since the flight began, guide notes and all. (Not the moment before the count-in alone:
    // that is when the player has just tapped "start", and a tap is loud in a phone's
    // microphone.)
    const levels = cal.samples.map((x) => x.rms).sort((a, b) => a - b);
    const ambient = levels.length ? levels[Math.floor(levels.length * 0.15)] : 0;
    // How loud a note has to be goes by that noise alone, whatever the speakers do: a quiet
    // instrument in a quiet room is heard. (The echo is kept out by its own measure.)
    if (levels.length >= 8) this.tracker.gate = gateFor(ambient);
    this.room = { ambient, floor: echoFloor(ambient), gate: this.tracker.gate };
    const res = calibrateBleed(cal.samples, cal.pings, ambient, now, PIP_FALL);
    // What taking a guide note out leaves behind, now that it is known when the notes arrived.
    if (res.valid && res.peak > 0) {
      for (const x of cal.left) x.since -= res.delay;
      const win = this.mic.windowSec || 0.043;
      // A count-in without clicks is looked at from the first moment after a note at which a
      // reading may be taken in the song; a clicked one only once the click has died away.
      // No reading is taken sooner after a note than the count-in did look at one, which is
      // later than that by up to the time between two pictures (see NotchRule).
      const lead = cal.clicked ? CLICK_LEAD : SOUND_GUARD;
      const loud = LOUD_LEFT * this.tracker.gate;
      res.left = leftoverShares(cal.left, win, ambient, { lead, loud });
      res.leftUpper = leftoverShares(cal.left, win, ambient, { key: 'up', clear: UPPER_CLEAR, lead, loud });
      res.leftFrom = Math.max(win + lead, firstLook(cal.left, win + lead) - LOOK_SLACK);
    }
    cal.samples = cal.pings = cal.left = null;
    this._setEcho(res);
  }

  // Go by what the count-in showed of the echo.
  _setEcho(res) {
    const b = this.bleed;
    const run = this.run;
    if (res.valid) {
      b.set(res);
      this._rule.set(res.left, res.leftUpper, res.leftFrom);
      this.lastGoodBleed = { peak: res.peak, delay: res.delay, tau: res.tau, env: res.env, left: res.left, leftUpper: res.leftUpper, leftFrom: res.leftFrom };
      this.echo = { state: res.peak > 0 ? 'echo' : 'clean', peak: res.peak, delay: res.delay, env: res.env };
    } else if (this.lastGoodBleed) {
      // Somebody was already playing during the count-in: go by the last measurement.
      b.set(this.lastGoodBleed);
      this._rule.set(this.lastGoodBleed.left, this.lastGoodBleed.leftUpper, this.lastGoodBleed.leftFrom);
      this.echo = { state: 'reused', peak: b.peak, delay: b.delay, env: b.env };
    } else {
      this.echo = { state: 'unmeasured', peak: 0, delay: 0, reason: res.reason };
    }
    const heard = b.valid && b.peak > 0;
    // what a guide note leaves of itself when it is taken out of the sound (see NotchRule)
    if (heard) {
      const rule = this._rule;
      this.echo.left = { fresh: rule.shareAt(0), late: rule.shareAt(9), upper: rule.shareAt(9, true), measured: !!rule.shares };
    }
    // Guide notes stay short unless it is known that the microphone cannot hear them: with
    // headphones they ring on as a music box does.
    run.shape = b.valid && !heard ? PING_SHAPE : PIP_SHAPE;
    // A sustained guide tone cannot be told apart from the player once it reaches the
    // microphone, so it gives way to short notes for the rest of this run.
    if (heard && this.opts.guide === 'hold') {
      for (const ev of run.events) if (ev.kind === 'hold') ev.kind = 'ping';
      this.echo.switchedGuide = true;
    }
    this.onEvent('echo', this.echo);
  }

  _updateTouch(now, beat, dt) {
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
    // For the flight report: was a finger down, at what pitch, and where was the ship.
    this.log.add(now, beat, t.on ? 1 : 0, t.on ? t.midi : NaN, 0, 0, t.on ? 0 : 1, t.on ? t.midi : NaN, this.shipMidi);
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
