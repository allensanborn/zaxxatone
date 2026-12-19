// A duet: two players, each on a device of their own in Touch mode, flying the same tune at
// the same moment. The devices have no way to talk to each other but sound, and sound is
// enough, because all that has to be agreed is one moment: when the tune begins.
//
// One device leads and one follows.
//
//   0. Before anything else each device checks itself: it plays a tone of a pitch of its own
//      and listens for it. Until it has heard itself three times, each as late as the others,
//      it neither ticks nor answers: a device that cannot hear itself (the volume is down,
//      headphones are in) cannot line up, and says so.
//   1. The leader ticks: a short tone of one pitch and one exact length, twice a second.
//   2. The follower listens for that tone and nothing else, and finds the beat of it. Then it
//      answers with a tone of another pitch, half-way between the leader's ticks: tick, tock.
//      It hears its own tock too, and so learns how long its own sound takes from being asked
//      for to being heard by its own microphone; it moves its tocks until they fall exactly
//      half-way in the room, not just on its clock.
//   3. The leader hears the tocks between its ticks. Once three in a row fall where they
//      should, it counts down: eight ticks, each of a pitch of its own, so that any one of
//      them says how many beats are left.
//   4. Both start the tune on the beat after the last of them.
//
// What is lined up is the sound in the room. A device does not know how late its speaker is,
// nor how late its microphone, but it can measure the two together (its own tock, heard), and
// that sum is all it needs: it hears the leader's tick `in` late and must ask for its own sound
// `out` early, and `in + out` is what its own tock took.
//
// This file is the listening and the arithmetic, with no browser in it: src/main.js gives it
// the microphone's samples and plays the tones it asks for. Nothing is sent anywhere, and what
// the microphone hears is looked at for these tones only and kept nowhere.

export const PERIOD = 0.5; // s between the leader's ticks
export const TONE_LEN = 0.06; // s: every tone is this long
export const TONE_EDGE = 0.004; // s: its fade in and out
export const BEACON_HZ = 2500; // the leader's tick
export const ANSWER_HZ = 3000; // the follower's tock
export const COUNT_FROM = 8; // the countdown's ticks
export const CHECK_HZ = { lead: 2000, follow: 2250 }; // a device's check of itself, by its part
const CHECK_EVERY = 0.4; // s between the tones of that check
const CHECK_TONES = 3; // of them heard, each as late as the others, and the device is ready
const CHECK_SPREAD = 0.006; // s
const CHECK_SLOW = 2; // s of checking with nothing heard: the volume is too low
// The pitch of the countdown tick with n beats to go, n = 1..COUNT_FROM: it climbs to the start.
export const countHz = (n) => 3500 + 250 * (COUNT_FROM - n);

// Every pitch is a multiple of 125 Hz and they lie 250 Hz or more apart: over the 8 ms the
// listening adds up, each is silent in the others' ears.
const HOP = 0.002; // s: the step of the listening
const HOPS = 4; // steps added up for one reading (8 ms)
const MIN_LEVEL = 0.0012; // a tone quieter than this is not looked at
const OVER_FLOOR = 5; // nor one that is not this many times the noise at its pitch
const PURE = 0.06; // the share of the sound's power that has to be at the pitch (see take())
const SHORTEST = 0.03; // a burst of a pitch is a tone if it lasted between these (s)
const LONGEST = 0.14;
const BRIDGE = 8; // steps of quiet that do not end a burst: echoes cancel each other for a moment
const AFTER = 0.3; // s after a tone began in which its pitch is not listened for: what comes is its echo
const LOCK_TICKS = 4; // ticks on the beat before the follower trusts the beat
const LOCK_SPREAD = 0.008; // s: how far from the beat one of them may be
const GUESS_LOOP = 0.05; // s: a device's own sound, out and in again, before it is measured
const IN_STEP = 0.02; // s: a tock this near the half-way point counts as in step
const IN_STEP_RUN = 3; // tocks in step, one after the other, before the countdown
const STEADY = 0.012; // s: two tocks this near each other are steady
const STEADY_RUN = 10; // steady tocks before the countdown, in step or not
const SILENCE = 3; // s without a tick: the follower has lost the leader
const AHEAD = 0.3; // s: how far ahead tones are asked for

// ---- hearing the tones ----------------------------------------------------------------

// The level of each of a few pitches, every 2 ms, in a stream of samples; and for each pitch
// the tones found in it: when each began and how loud it was.
export class ToneEars {
  constructor(sampleRate, pitches) {
    this.sr = sampleRate;
    this.hop = Math.max(8, Math.round(sampleRate * HOP));
    this.p = pitches.map((hz) => {
      const w = (2 * Math.PI * hz) / sampleRate;
      return { hz, g: 2 * Math.sin(w / 2), cw: Math.cos(w), sw: Math.sin(w), c: 1, s: 0, i: 0, q: 0, hi: new Float64Array(HOPS), hq: new Float64Array(HOPS), floor: 0, burst: null, before: [], quiet: 0, wait: false, deaf: -Infinity };
    });
    this.pow = 0;
    this.hpow = new Float64Array(HOPS);
    this.prev = 0; // the sample before
    this.n = 0; // samples taken in this hop
    this.h = 0; // hops so far
    this.found = []; // { pitch (index), t, level }, in the order they ended
  }

  // Sound was missed (a picture came too late): what was being followed is dropped.
  gap() {
    for (const p of this.p) {
      p.i = p.q = 0;
      p.hi.fill(0);
      p.hq.fill(0);
      p.burst = null;
      p.before.length = 0;
      p.wait = false;
      p.deaf = -Infinity;
    }
    this.pow = 0;
    this.hpow.fill(0);
    this.n = 0;
    this.prev = 0;
  }

  // Samples buf[from..to), the last of which was heard at time tEnd.
  //
  // A tone is a pitch that stands alone. What it is weighed against is the power of the sound
  // with its low end turned down (each sample less the one before it): a voice or a tune being
  // played, loud as it may be, has little up where the ticks are, and does not hide a faint
  // tick; a clap or a hiss has its power everywhere, and only a sliver of it at the pitch.
  // (Of a hiss, the sound so turned down has twice the power: hence no half below.) The
  // pitches are listened for in that same turned-down sound, so that a loud low note does not
  // spill into them, and their levels are put back to what they were in the sound itself.
  take(buf, from, to, tEnd) {
    const sr = this.sr;
    const hop = this.hop;
    const P = this.p;
    for (let k = from; k < to; k++) {
      const x = buf[k];
      const dx = x - this.prev;
      this.prev = x;
      this.pow += dx * dx;
      for (let j = 0; j < P.length; j++) {
        const p = P[j];
        p.i += dx * p.c;
        p.q += dx * p.s;
        const c = p.c * p.cw - p.s * p.sw;
        p.s = p.s * p.cw + p.c * p.sw;
        p.c = c;
      }
      if (++this.n < hop) continue;
      this.n = 0;
      const slot = this.h++ % HOPS;
      this.hpow[slot] = this.pow;
      this.pow = 0;
      let total = 0;
      for (let m = 0; m < HOPS; m++) total += this.hpow[m];
      const len = hop * HOPS;
      const t = tEnd - (to - 1 - k) / sr;
      for (let j = 0; j < P.length; j++) {
        const p = P[j];
        p.hi[slot] = p.i;
        p.hq[slot] = p.q;
        p.i = p.q = 0;
        // keep the turning pointer from drifting off its circle
        const r = Math.hypot(p.c, p.s);
        p.c /= r;
        p.s /= r;
        let si = 0;
        let sq = 0;
        for (let m = 0; m < HOPS; m++) {
          si += p.hi[m];
          sq += p.hq[m];
        }
        const level = (2 * Math.hypot(si, sq)) / len / p.g;
        const share = total > 0 ? (level * level * len) / total : 0;
        this._step(j, p, t, level, share);
      }
    }
  }

  _step(j, p, t, level, share) {
    const loud = level > Math.max(MIN_LEVEL, OVER_FLOOR * p.floor) && share > PURE;
    if (p.wait) {
      // something too long to be a tone: wait for it to end. If it does not, it is the room.
      p.floor += (level - p.floor) * 0.02;
      if (!loud) p.wait = false;
      return;
    }
    if (!p.burst) {
      if (loud && t >= p.deaf) {
        p.burst = { t: p.before.map((b) => b[0]).concat(t), v: p.before.map((b) => b[1]).concat(level), from: t };
        p.quiet = 0;
      } else {
        p.floor += (level - p.floor) * 0.02;
        p.before.push([t, level]);
        if (p.before.length > 8) p.before.shift();
      }
      return;
    }
    const b = p.burst;
    b.t.push(t);
    b.v.push(level);
    if (loud) {
      p.quiet = 0;
      if (t - b.from > 0.4) {
        p.burst = null;
        p.before.length = 0;
        p.wait = true;
      }
      return;
    }
    if (++p.quiet < BRIDGE) return;
    p.burst = null;
    p.before.length = 0;
    // The tone, as its level rose and fell: it began where the level first came to half of
    // its height, and ended where it last was there.
    const sorted = Float64Array.from(b.v).sort();
    const top = sorted[Math.floor(sorted.length * 0.9)];
    const half = top * 0.5;
    let a = -1;
    for (let i = 0; i < b.v.length; i++) {
      if (b.v[i] >= half) {
        a = i;
        break;
      }
    }
    let z = -1;
    for (let i = b.v.length - 1; i >= 0; i--) {
      if (b.v[i] >= half) {
        z = i;
        break;
      }
    }
    if (a < 1 || z < 0 || z >= b.v.length - 1) return; // no rise or no fall was seen
    const cross = (i0, i1) => b.t[i0] + ((half - b.v[i0]) / (b.v[i1] - b.v[i0] || 1)) * (b.t[i1] - b.t[i0]);
    const began = cross(a - 1, a);
    const ended = cross(z, z + 1);
    if (ended - began < SHORTEST || ended - began > LONGEST) return;
    p.deaf = began + AFTER;
    this.found.push({ pitch: j, t: began, level: top });
  }
}

// ---- which of the sound is new -----------------------------------------------------------

// The page looks at the microphone's newest window at every picture. How much of it is sound
// the look before had not seen, and when its last sample was heard: found by looking for the
// end of the window before in this one, nearest to where the clock says it should be. The
// time is counted in samples from the first look, so it does not wander with the clock's
// steps; what it is off by is the same for every tone, and falls out of the arithmetic.
export class Heard {
  constructor(sampleRate) {
    this.sr = sampleRate;
    this.t = 0; // when the last sample of the newest window was heard
    this._keep = new Float32Array(64);
    this._has = false;
    this._now = 0;
  }

  // The newest window, looked at at `now`. Returns how many of its last samples are new;
  // -1 if sound went by unseen between this look and the one before (or this is the first).
  next(buf, now) {
    const keep = this._keep;
    const m = keep.length;
    const far = buf.length - m;
    let moved = -1;
    if (this._has) {
      const expect = Math.max(0, Math.min(far, Math.round((now - this._now) * this.sr)));
      let flat = true;
      for (let i = 1; i < m && flat; i++) if (keep[i] !== keep[0]) flat = false;
      if (flat) {
        moved = now - this._now < far / this.sr ? expect : -1; // silence is the same everywhere: go by the clock
      } else {
        for (let k = 0; k <= far && moved < 0; k++) {
          if (expect - k >= 0 && this._at(buf, expect - k)) moved = expect - k;
          else if (k > 0 && expect + k <= far && this._at(buf, expect + k)) moved = expect + k;
        }
      }
    }
    for (let i = 0; i < m; i++) keep[i] = buf[far + i];
    this._has = true;
    this._now = now;
    if (moved >= 0) this.t += moved / this.sr;
    if (moved < 0 || Math.abs(this.t - now) > 0.25) {
      this.t = now;
      return -1;
    }
    return moved;
  }

  _at(buf, d) {
    const keep = this._keep;
    const from = buf.length - keep.length - d;
    for (let i = 0; i < keep.length; i++) if (buf[from + i] !== keep[i]) return false;
    return true;
  }
}

// ---- the two parts --------------------------------------------------------------------

const median = (list) => {
  const s = list.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
// x brought to within half a period of `near`, by whole periods
const beside = (x, near) => x - Math.round((x - near) / PERIOD) * PERIOD;

const PITCHES = [BEACON_HZ, ANSWER_HZ];
for (let n = COUNT_FROM; n >= 1; n--) PITCHES.push(countHz(n));
const COUNT_AT = 2; // PITCHES[COUNT_AT + (COUNT_FROM - n)] is the countdown tick with n to go
PITCHES.push(CHECK_HZ.lead, CHECK_HZ.follow);

// One device's part in the duet. role: 'lead' or 'follow'. Times are the device's own audio
// clock, in seconds.
//
//   hear(buf, fresh, now)  the microphone's newest window: its last `fresh` samples are new,
//                          the last of them heard at `now`. fresh < 0: sound was missed.
//   tones(now)             the tones to play now: [{ hz, at }], each asked for once.
//   state                  'checking' | 'ticking' | 'listening' | 'answering' | 'counting' |
//                          'go' | 'lost'
//   unheard                while checking: this device has not heard itself for a while
//   startAt                once counting (the leader) or go (the follower): the moment to ask
//                          for the first sound of the tune.
export class Duet {
  constructor(role, sampleRate, now) {
    this.role = role;
    this.ears = new ToneEars(sampleRate, PITCHES);
    this.state = 'checking';
    this.unheard = false;
    this.level = 0; // how loud this device last heard itself (full scale = 1)
    this._since = now;
    this.startAt = 0;
    this.left = 0; // beats to go, while counting
    this.loop = GUESS_LOOP; // this device's own sound, out and in again (s)
    this.loopKnown = false;
    this.offBy = NaN; // the leader: how far the last tock was from half-way (s)
    this.heard = 0; // tones of the other device heard so far
    this._mine = []; // { hz, at }: tones asked for, for telling this device's own from the other's
    this._loops = [];
    this._next = now + 0.25; // the leader: its next tick. the follower: its next tock
    this._beats = []; // the follower: when the leader's ticks were heard
    this._lastTick = -Infinity; // and when the last of them was
    this._beat = null; // the follower: one tick of the leader's beat, as heard
    this._run = 0; // the leader: tocks in step, one after the other
    this._steady = 0; // and tocks that fell where the one before did
    this._lastTock = -Infinity;
    this._count = null; // the leader: { first: the time of the tick with COUNT_FROM to go }
    this._votes = []; // the follower: when the tune begins as heard, by each countdown tick
    this._seen = 0;
  }

  hear(buf, fresh, now) {
    const ears = this.ears;
    if (fresh < 0 || fresh > buf.length) {
      ears.gap();
      return;
    }
    ears.take(buf, buf.length - fresh, buf.length, now);
    for (; this._seen < ears.found.length; this._seen++) this._tone(ears.found[this._seen], now);
    if (ears.found.length > 64) {
      ears.found.splice(0, this._seen);
      this._seen = 0;
    }
  }

  // The tone of this device's own that was heard at t, if there was one: the last one of that
  // pitch asked for before t, and not long before.
  _own(hz, t) {
    let best = null;
    for (const m of this._mine) if (m.hz === hz && m.at <= t + 0.005 && t - m.at < 0.35 && (!best || m.at > best.at)) best = m;
    return best;
  }

  _measure(took, level) {
    this.level = level;
    this._loops.push(took);
    if (this._loops.length > 5) this._loops.shift();
    this.loop = median(this._loops);
    this.loopKnown = this._loops.length >= 2;
    if (this.state !== 'checking' || this._loops.length < CHECK_TONES) return;
    const last = this._loops.slice(-CHECK_TONES);
    if (Math.max(...last) - Math.min(...last) > CHECK_SPREAD) return;
    // this device hears itself, steadily: it is ready
    this.unheard = false;
    this.state = this.role === 'lead' ? 'ticking' : 'listening';
    this._next = this.role === 'lead' ? -Infinity : this._next;
    if (this.role === 'follow') this._lock(this._lastTick);
  }

  _tone(f, now) {
    const hz = PITCHES[f.pitch];
    const own = this._own(hz, f.t);
    if (this.role === 'lead') {
      if (own) {
        this._since = now;
        this._measure(f.t - own.at, f.level);
        return;
      }
      if (hz !== ANSWER_HZ || this.state !== 'ticking') return; // (a device still checking itself hears nobody)
      this.heard++;
      // Where the tock fell between this device's own ticks, as both were heard by the same
      // microphone: half-way is right.
      const tick = this._next + this.loop; // one of the ticks, as heard
      const off = beside(f.t - PERIOD / 2, tick) - tick;
      // In step: on the half-way point, and where the tock before it was. Tocks that stay
      // steadily off the half-way point are taken too, after a while: the follower has done
      // what it can.
      const steady = f.t - this._lastTock < PERIOD * 1.6 && Math.abs(off - this.offBy) <= STEADY;
      this._steady = steady ? this._steady + 1 : 0;
      const on = this.loopKnown ? Math.abs(off) <= IN_STEP : steady;
      this._run = on && steady ? this._run + 1 : on ? 1 : 0;
      this.offBy = off;
      this._lastTock = f.t;
      if (this._run >= IN_STEP_RUN || this._steady >= STEADY_RUN) {
        // count down from the first tick that has not been asked for yet
        this._count = { first: this._next };
        this.startAt = this._next + COUNT_FROM * PERIOD;
        this.left = COUNT_FROM;
        this.state = 'counting';
      }
      return;
    }
    // the follower
    if (own) {
      this._since = now;
      if (hz === ANSWER_HZ || hz === CHECK_HZ.follow) this._measure(f.t - own.at, f.level);
      return;
    }
    if (hz === ANSWER_HZ || f.pitch >= COUNT_AT + COUNT_FROM) return; // somebody else's tock, or a check
    if (this.state === 'go' || this.state === 'lost') return;
    this.heard++;
    this._lastTick = f.t;
    this._beats.push(f.t);
    if (this._beats.length > 8) this._beats.shift();
    this._lock(now);
    if (hz === BEACON_HZ || !this._beat) return;
    // a tick of the countdown: the tune begins this many beats after it
    const n = COUNT_FROM - (f.pitch - COUNT_AT);
    this._votes.push(beside(f.t, this._beat) + n * PERIOD);
    this.left = n;
    if (this.state === 'answering' || this.state === 'listening') this.state = 'counting';
  }

  // The leader's beat, from the ticks heard lately: found once enough of them agree.
  _lock(now) {
    const recent = this._beats.filter((t) => now - t < 6);
    if (recent.length < LOCK_TICKS) return;
    const last = recent[recent.length - 1];
    const on = recent.map((t) => beside(t, last));
    const mid = median(on);
    const agree = on.filter((t) => Math.abs(t - mid) <= LOCK_SPREAD);
    if (agree.length < LOCK_TICKS) return;
    this._beat = agree.reduce((a, b) => a + b, 0) / agree.length;
    if (this.state === 'listening') {
      this.state = 'answering';
      this._next = -Infinity;
    }
  }

  tones(now) {
    const out = [];
    const ask = (hz, at) => {
      const tone = { hz, at };
      this._mine.push(tone);
      if (this._mine.length > 12) this._mine.shift();
      out.push(tone);
    };
    if (this.state === 'checking') {
      this.unheard = now - this._since > CHECK_SLOW;
      if (this._next < now + AHEAD) {
        const at = Math.max(this._next, now + 0.02);
        this._next = at + CHECK_EVERY;
        ask(CHECK_HZ[this.role], at);
      }
      return out;
    }
    if (this.role === 'lead') {
      if (this.state === 'go') return out;
      if (this._next === -Infinity) this._next = now + 0.25; // the first tick after the check
      while (this._next < now + AHEAD) {
        const at = this._next;
        this._next += PERIOD;
        if (at < now + 0.01) continue; // the page was held up: a tick that late is left out
        if (this.state === 'counting') {
          const n = COUNT_FROM - Math.round((at - this._count.first) / PERIOD);
          if (n >= 1) ask(countHz(n), at);
        } else {
          ask(BEACON_HZ, at);
        }
      }
      if (this.state === 'counting') {
        this.left = Math.max(0, Math.ceil((this.startAt - now) / PERIOD - 1e-6));
        if (now >= this.startAt - 0.45) this.state = 'go';
      }
      return out;
    }
    // the follower
    if (this.state === 'answering' && now - this._lastTick > SILENCE) {
      // the ticks have stopped: the beat is lost, and is looked for again
      this.state = 'listening';
      this._beat = null;
      this._beats.length = 0;
    }
    if (this.state === 'answering') {
      // a tock half-way between two ticks in the room: asked for early by what this device's
      // own sound takes, out and in again
      const want = this._beat + PERIOD / 2 - this.loop;
      let at = beside(want, now + AHEAD);
      if (at < now + 0.05) at += PERIOD;
      if (at < now + AHEAD && at - this._next > PERIOD * 0.6) {
        this._next = at;
        ask(ANSWER_HZ, at);
      }
    } else if (this.state === 'counting' && this._votes.length) {
      const z = median(this._votes) - this.loop;
      this.left = Math.max(0, Math.ceil((z - now) / PERIOD - 1e-6));
      if (now >= z - 0.45) {
        // Two ticks of the countdown that agree are enough; one alone could be a stray sound.
        const mid = median(this._votes);
        const agree = this._votes.filter((v) => Math.abs(v - mid) < 0.03).length;
        if (agree >= 2) {
          this.startAt = z;
          this.state = 'go';
        } else {
          this.state = 'lost';
        }
      }
    }
    return out;
  }
}
