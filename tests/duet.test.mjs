// The duet: two devices that agree on one moment by sound alone (src/duet.js). The room they
// stand in is tests/sim/duet-room.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ToneEars, Heard, Duet, PERIOD, TONE_LEN, TONE_EDGE, BEACON_HZ, ANSWER_HZ, COUNT_FROM, CHECK_HZ, countHz } from '../src/duet.js';
import { duetRoom } from './sim/duet-room.mjs';

const SR = 48000;
const ms = (s) => Math.round(s * 10000) / 10;

function burst(buf, at, hz, len, level, edge = TONE_EDGE) {
  for (let i = Math.floor(at * SR); i < (at + len) * SR && i < buf.length; i++) {
    const x = i / SR - at;
    if (x < 0) continue;
    const e = x < edge ? 0.5 - 0.5 * Math.cos((Math.PI * x) / edge) : x > len - edge ? 0.5 - 0.5 * Math.cos((Math.PI * (len - x)) / edge) : 1;
    buf[i] += level * e * Math.sin(2 * Math.PI * hz * x);
  }
}
function noise(buf, level, seed = 1) {
  let s = seed;
  for (let i = 0; i < buf.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    buf[i] += (s / 2147483648 - 1) * level;
  }
}
// Hand a stream to the ears in pieces, as pictures would.
function listen(buf, pitches, piece = 800) {
  const ears = new ToneEars(SR, pitches);
  for (let from = 0; from < buf.length; from += piece) {
    const to = Math.min(buf.length, from + piece);
    ears.take(buf, from, to, (to - 1) / SR);
  }
  return ears.found;
}

test('duet: the pitches are far enough apart to be told from each other, and the countdown climbs', () => {
  const all = [BEACON_HZ, ANSWER_HZ, CHECK_HZ.lead, CHECK_HZ.follow];
  for (let n = COUNT_FROM; n >= 1; n--) all.push(countHz(n));
  for (const hz of all) assert.equal(hz % 125, 0, `${hz} Hz`);
  const sorted = all.slice().sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i] - sorted[i - 1] >= 250, `${sorted[i - 1]} and ${sorted[i]}`);
  assert.ok(countHz(1) > countHz(COUNT_FROM));
  assert.ok(sorted[sorted.length - 1] < 6000, 'within what a phone speaker and microphone carry');
});

test('duet ears: a tone is found where it began, loud or quiet, to within a millisecond or so', () => {
  for (const [level, at] of [[0.3, 0.2113], [0.02, 0.3377], [0.004, 0.4031]]) {
    const buf = new Float32Array(SR);
    noise(buf, 0.0015);
    burst(buf, at, BEACON_HZ, TONE_LEN, level);
    const found = listen(buf, [BEACON_HZ, ANSWER_HZ]);
    assert.equal(found.length, 1, `level ${level}`);
    assert.equal(found[0].pitch, 0);
    // the half-height point of the rise, which is the same for every tone of this shape
    assert.ok(Math.abs(found[0].t - at - 0.006) < 0.0025, `level ${level}: found ${ms(found[0].t - at)} ms after it began`);
  }
});

test('duet ears: the same tone is timed the same however the stream is cut into pieces', () => {
  const buf = new Float32Array(SR);
  noise(buf, 0.002);
  burst(buf, 0.3, ANSWER_HZ, TONE_LEN, 0.05);
  const times = [128, 800, 1601, 4096].map((piece) => listen(buf, [BEACON_HZ, ANSWER_HZ], piece)[0].t);
  for (const t of times) assert.ok(Math.abs(t - times[0]) < 1e-9);
});

test('duet ears: what is not a tick is not taken for one', () => {
  const cases = {
    'a tone too short': (b) => burst(b, 0.3, BEACON_HZ, 0.015, 0.2, 0.002),
    'a tone too long': (b) => burst(b, 0.3, BEACON_HZ, 0.3, 0.2),
    'a whistle that goes on': (b) => burst(b, 0.1, BEACON_HZ, 0.85, 0.2),
    'another pitch': (b) => burst(b, 0.3, 2750, TONE_LEN, 0.2),
    'a voice': (b) => {
      for (const [hz, a] of [[180, 0.2], [360, 0.15], [540, 0.1], [2520, 0.004]]) burst(b, 0.25, hz, 0.25, a, 0.02);
    },
    'a clap': (b) => {
      const c = new Float32Array(Math.round(0.05 * SR));
      noise(c, 0.5, 9);
      for (let i = 0; i < c.length; i++) b[Math.round(0.3 * SR) + i] += c[i] * Math.exp(-i / (0.01 * SR));
    },
  };
  for (const [name, put] of Object.entries(cases)) {
    const buf = new Float32Array(SR);
    noise(buf, 0.002);
    put(buf);
    assert.equal(listen(buf, [BEACON_HZ, ANSWER_HZ]).length, 0, name);
  }
});

test('duet ears: a tick is heard through talk and through a ringing room', () => {
  const buf = new Float32Array(SR);
  noise(buf, 0.004);
  for (const [hz, a] of [[150, 0.2], [300, 0.12], [450, 0.08], [900, 0.03]]) burst(buf, 0.05, hz, 0.9, a, 0.03);
  burst(buf, 0.4, BEACON_HZ, TONE_LEN, 0.06);
  for (let k = 1; k <= 8; k++) burst(buf, 0.4 + 0.013 * k, BEACON_HZ, TONE_LEN, 0.06 * 0.35 * Math.pow(0.7, k));
  const found = listen(buf, [BEACON_HZ, ANSWER_HZ]);
  assert.equal(found.length, 1);
  assert.ok(Math.abs(found[0].t - 0.4 - 0.006) < 0.004, `${ms(found[0].t - 0.4)} ms after it began`);
});

test('duet stream: the new part of each window is counted, and sound that went by unseen is owned up to', () => {
  const N = 8192;
  const all = new Float32Array(SR * 2);
  noise(all, 0.01, 5);
  const heard = new Heard(SR);
  const win = (end) => all.subarray(end - N, end);
  assert.equal(heard.next(win(10000), 10000 / SR), -1, 'the first look has nothing before it');
  // the clock steps in blocks, and says a little more or less than what really came
  assert.equal(heard.next(win(10800), 10768 / SR), 800);
  assert.equal(heard.next(win(10800), 10900 / SR), 0, 'the same sound twice');
  assert.equal(heard.next(win(11440), 11500 / SR), 640);
  assert.ok(Math.abs(heard.t - 11440 / SR) < 1e-9, 'time is counted in samples');
  assert.equal(heard.next(win(30000), 30000 / SR), -1, 'more than a window later');
  assert.ok(Math.abs(heard.t - 30000 / SR) < 1e-9);
  assert.equal(heard.next(win(30512), 30512 / SR), 512);
  // silence looks the same everywhere: the clock is believed
  const still = new Float32Array(N);
  const quiet = new Heard(SR);
  quiet.next(still, 1);
  assert.equal(quiet.next(still, 1.01), 480);
});

test('duet: two devices start the tune together in the room, each late in its own way', () => {
  const r = duetRoom({});
  assert.equal(r.lead.state, 'go');
  assert.equal(r.follow.state, 'go');
  assert.ok(r.lead.loopKnown && r.follow.loopKnown);
  assert.ok(Math.abs(r.lead.loop - 0.05) < 0.008, `leader measured ${ms(r.lead.loop)} ms for 50`);
  assert.ok(Math.abs(r.follow.loop - 0.08) < 0.008, `follower measured ${ms(r.follow.loop)} ms for 80`);
  assert.ok(Math.abs(r.apart) < 0.008, `${ms(r.apart)} ms apart`);
  assert.ok(r.startAir[0] < 12, `started ${r.startAir[0].toFixed(1)} s in`);
});

test('duet: in step whatever the devices: slow speakers, slow pictures, noise, echo, a loud microphone', () => {
  const rooms = {
    'pictures at 30 a second': { fps: [30, 30] },
    'one device drawing 12 a second': { fps: [60, 12] },
    'a follower 240 ms late in all': { out: [0.02, 0.18], in: [0.01, 0.06] },
    'a leader 200 ms late in all': { out: [0.12, 0.02], in: [0.08, 0.01] },
    'the other device faint': { other: 0.012, noise: 0.001 },
    'a noisy room': { noise: 0.02 },
    'a microphone that clips on its own speaker': { self: 3, clip: 0.5 },
    'a room that rings': { ring: { level: 0.5, t60: 0.4 }, seconds: 24 },
    'clocks that drift apart': { drift: 80 },
    'people talking': { stray: (t) => 0.05 * Math.sin(2 * Math.PI * 220 * t) + 0.03 * Math.sin(2 * Math.PI * 660 * t) },
    'a picture held up for a quarter of a second now and then': { stall: (i, w) => (Math.floor(w * 60) % 97 === 0 ? 0.25 : 0), seconds: 24 },
  };
  for (const [name, o] of Object.entries(rooms)) {
    for (const seed of [3, 11]) {
      const r = duetRoom({ ...o, seed, skew: 40 + seed * 0.0171 });
      assert.equal(`${r.lead.state} ${r.follow.state}`, 'go go', name);
      assert.ok(Math.abs(r.apart) < 0.012, `${name}: ${ms(r.apart)} ms apart`);
    }
  }
});

test('duet: across a room the two are apart by the time sound takes to cross it, and no more', () => {
  const r = duetRoom({ apart: 0.009 }); // three metres
  assert.equal(`${r.lead.state} ${r.follow.state}`, 'go go');
  assert.ok(r.apart > 0 && r.apart < 0.015, `${ms(r.apart)} ms`);
});

test('duet: a device that cannot hear itself does not begin: it asks for more volume, and nothing starts', () => {
  const a = duetRoom({ deaf: [true, false], seconds: 12, until: 'end' });
  assert.equal(a.lead.state, 'checking');
  assert.equal(a.lead.unheard, true);
  assert.equal(a.follow.state, 'listening', 'the other one is ready, and waits');
  assert.equal(a.follow.heard, 0, 'a device that is checking itself is not taken for one that ticks');
  const b = duetRoom({ deaf: [false, true], seconds: 12, until: 'end' });
  assert.equal(b.follow.state, 'checking');
  assert.equal(b.follow.unheard, true);
  assert.equal(b.lead.state, 'ticking');
  assert.equal(b.lead.heard, 0);
});

test('duet: the volume turned up part-way through, the device finds itself and the two go on', () => {
  const r = duetRoom({ selfAt: (i, w) => (i === 1 && w < 5 ? 0 : 0.6), seconds: 24 });
  assert.equal(`${r.lead.state} ${r.follow.state}`, 'go go');
  assert.ok(r.startAir[0] > 9, 'not before the joiner could hear itself');
  assert.ok(Math.abs(r.apart) < 0.008, `${ms(r.apart)} ms apart`);
});

test('duet: each device is ready within two seconds, having heard itself three times alike', () => {
  for (const role of ['lead', 'follow']) {
    const r = duetRoom({ other: 0, seconds: 2, until: 'end' });
    const d = r[role];
    assert.notEqual(d.state, 'checking', role);
    assert.ok(d.loopKnown);
    assert.equal(d.unheard, false);
  }
});

test('duet: a leader that hears no answer never counts down', () => {
  const r = duetRoom({ other: 0, seconds: 12, until: 'end' });
  assert.equal(r.lead.state, 'ticking');
  assert.equal(r.lead.heard, 0);
  assert.equal(r.follow.state, 'listening');
});

test('duet: a follower is not set off by a whistle, a beep that is not on the beat, or its own tocks', () => {
  // no leader at all: the room only holds sounds near the tick's pitch
  const stray = (t) => {
    const x = t % 0.83; // a beep every 0.83 s, 60 ms long, at the tick's pitch
    return (x < 0.06 ? 0.05 * Math.sin(2 * Math.PI * BEACON_HZ * x) : 0) + 0.02 * Math.sin(2 * Math.PI * 2440 * t);
  };
  const r = duetRoom({ mute: (i) => i === 0, stray, seconds: 12, until: 'end' });
  assert.equal(r.follow.state, 'listening');
});

test('duet: a follower that loses the countdown stops instead of starting at a guess', () => {
  // the leader's speaker goes quiet just as it starts to count
  let countingSince = Infinity;
  const r = duetRoom({
    seconds: 16,
    until: 'end',
    mute: (i, w) => {
      if (i !== 0) return false;
      return w > countingSince;
    },
    seed: 5,
    watch: (lead, w) => {
      if (lead.state === 'counting' && countingSince === Infinity) countingSince = w;
    },
  });
  assert.equal(r.lead.state, 'go');
  assert.equal(r.follow.state, 'listening', 'the beat is lost, and looked for again');
});

test('duet: one countdown tick heard twice is enough to start on, and each says how many beats are left', () => {
  // the leader's speaker cuts out for all of the countdown but two ticks in the middle
  let since = Infinity;
  const r = duetRoom({
    seconds: 16,
    seed: 9,
    watch: (lead, w) => {
      if (lead.state === 'counting' && since === Infinity) since = w;
    },
    mute: (i, w) => i === 0 && w > since && !(w > since + 1.2 && w < since + 2.2),
  });
  assert.equal(`${r.lead.state} ${r.follow.state}`, 'go go');
  assert.ok(Math.abs(r.apart) < 0.012, `${ms(r.apart)} ms apart`);
});

test('duet: a device that has not heard itself plays its check tone and nothing else', () => {
  for (const role of ['lead', 'follow']) {
    const d = new Duet(role, SR, 10);
    const asked = [];
    for (let now = 10; now < 13; now += 1 / 60) asked.push(...d.tones(now));
    assert.ok(asked.length >= 5);
    assert.ok(asked.every((t) => t.hz === CHECK_HZ[role]), role);
    assert.equal(d.state, 'checking');
    assert.equal(d.unheard, true);
  }
  assert.notEqual(CHECK_HZ.lead, CHECK_HZ.follow, 'two devices checking at once do not take each other for themselves');
  void PERIOD;
});
