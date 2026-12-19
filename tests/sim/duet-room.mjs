// Two devices in a room, for the duet's tests: each has a speaker and a microphone that are
// late by amounts of their own, a clock of its own, and hears itself loudly and the other
// faintly, through noise. The devices run src/duet.js exactly as the page does: a window of
// the microphone at every picture, and tones asked for on their own clocks.
import { Duet, TONE_LEN, TONE_EDGE } from '../../src/duet.js';

const SR = 48000;
const WINDOW = 8192; // what the page gives the duet: 170 ms, so a late picture loses nothing

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// opts: seconds (how long to run), fps [lead, follow], out / in (each device's lateness, s),
// skew (the follower's clock ahead of the leader's, s), drift (ppm), apart (s of air between
// them), self / other (how loud a device hears itself and the other), noise, clip (the
// microphone's ceiling), ring (a room's echo: { level, t60 }), stray (a function of world time
// giving extra sound in both microphones), deaf: [bool, bool] (a device that cannot hear itself)
// selfAt(i, w): how loud device i hears itself at world time w (the volume being turned up).
// mute(i, w): device i's speaker is off at world time w. stall(i, w): extra seconds before
// device i's next picture. watch(lead, w): called at every picture, with the leader's duet. until: 'go' (both started, the default) or 'end' (run all the seconds)
export function duetRoom(opts = {}) {
  const o = { seconds: 16, fps: [60, 60], out: [0.03, 0.045], in: [0.02, 0.035], skew: 123.456, drift: 0, apart: 0.003, self: 0.6, other: 0.08, noise: 0.003, clip: 1, ring: null, deaf: [false, false], seed: 7, ...opts };
  const rand = rng(o.seed);
  // world time w <-> a device's clock
  const dev = [0, 1].map((i) => ({
    i,
    toWorld: (t) => (i ? (t - o.skew) / (1 + o.drift * 1e-6) : t),
    toClock: (w) => (i ? w * (1 + o.drift * 1e-6) + o.skew : w),
    tones: [], // { hz, air: the moment the tone is in the room (world) }
    duet: null,
    buf: new Float32Array(WINDOW),
    lastW: 0,
    startAir: null,
  }));
  dev[0].duet = new Duet('lead', SR, dev[0].toClock(0));
  dev[1].duet = new Duet('follow', SR, dev[1].toClock(0));
  const echoes = [];
  if (o.ring) {
    for (let k = 1; k <= 14; k++) echoes.push({ d: 0.011 * k + 0.004 * rand(), g: o.ring.level * Math.pow(10, (-3 * 0.011 * k) / o.ring.t60) * (rand() < 0.5 ? -1 : 1) });
  }
  const toneAt = (tone, w) => {
    const x = w - tone.air;
    if (x < 0 || x > TONE_LEN) return 0;
    const edge = x < TONE_EDGE ? 0.5 - 0.5 * Math.cos((Math.PI * x) / TONE_EDGE) : x > TONE_LEN - TONE_EDGE ? 0.5 - 0.5 * Math.cos((Math.PI * (TONE_LEN - x)) / TONE_EDGE) : 1;
    return 0.3 * edge * Math.sin(2 * Math.PI * tone.hz * x);
  };
  // what device d's microphone holds at world time w (the sound that was in the room in[d] ago)
  const micAt = (d, w) => {
    const air = w - o.in[d.i];
    let x = (rand() * 2 - 1) * o.noise * 1.7;
    for (const src of dev) {
      const gain = src === d ? (o.deaf[d.i] ? 0 : o.selfAt ? o.selfAt(d.i, w) : o.self) : o.other;
      const lag = src === d ? 0 : o.apart;
      if (!gain) continue;
      for (const tone of src.tones) {
        if (air - lag < tone.air - 0.001 || air - lag > tone.air + TONE_LEN + 0.4) continue;
        x += gain * toneAt(tone, air - lag);
        for (const e of echoes) x += gain * e.g * toneAt(tone, air - lag - e.d);
      }
    }
    if (o.stray) x += o.stray(air);
    return Math.max(-o.clip, Math.min(o.clip, x));
  };
  const next = [0.01, 0.017];
  const log = [];
  for (;;) {
    const i = next[0] <= next[1] ? 0 : 1;
    const w = next[i];
    if (w > o.seconds) break;
    const d = dev[i];
    next[i] += (1 / o.fps[i]) * (0.9 + 0.2 * rand()) + (o.stall && o.stall(i, w) ? o.stall(i, w) : 0);
    // the window: the samples up to now, on this device's own sample clock
    const now = d.toClock(w);
    const rate = SR * (i ? 1 + o.drift * 1e-6 : 1);
    const end = Math.floor(now * SR); // the device's own count of samples
    const fresh = d.lastEnd === undefined ? WINDOW + 1 : end - d.lastEnd;
    d.lastEnd = end;
    for (let k = 0; k < WINDOW; k++) {
      const clock = (end - (WINDOW - 1 - k)) / SR;
      d.buf[k] = micAt(d, d.toWorld(clock));
    }
    void rate;
    d.duet.hear(d.buf, fresh > WINDOW ? -1 : fresh, end / SR);
    for (const tone of d.duet.tones(now)) if (!(o.mute && o.mute(i, w))) d.tones.push({ hz: tone.hz, air: d.toWorld(tone.at) + o.out[i], at: tone.at });
    if (d.tones.length > 40) d.tones.splice(0, d.tones.length - 40);
    if (d.duet.state === 'go' && d.startAir === null) d.startAir = d.toWorld(d.duet.startAt) + o.out[i];
    if (o.watch) o.watch(dev[0].duet, w);
    log.push([w, i, d.duet.state]);
    if (o.until !== 'end' && dev[0].startAir !== null && dev[1].startAir !== null) break;
  }
  return {
    lead: dev[0].duet,
    follow: dev[1].duet,
    // when each device's tune would begin in the room, and how far apart those are (s)
    startAir: [dev[0].startAir, dev[1].startAir],
    apart: dev[0].startAir !== null && dev[1].startAir !== null ? dev[1].startAir - dev[0].startAir : NaN,
    log,
  };
}
