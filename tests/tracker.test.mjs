import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PitchTracker, BleedModel, PingGuard, EchoTail, calibrateBleed, pingEcho, combineEchoes, gateFor, echoFloor, GATE_MIN, GATE_MAX } from '../src/tracker.js';

const DT = 1 / 60;
const det = (midi, rms = 0.1) => ({ freq: midi === null ? 0 : 440 * Math.pow(2, (midi - 69) / 12), midi: midi ?? 0, rms });

// Feed `frames` frames; heard(i) -> midi|null, target(i) -> midi|null. Returns the trace.
function run(tr, frames, heard, target, t0 = 0, bleed = () => 0, rms = () => 0.1) {
  const trace = [];
  for (let i = 0; i < frames; i++) {
    const t = t0 + i * DT;
    tr.update(t, DT, det(heard(i), rms(i)), target(i), bleed(t));
    trace.push({ t, voiced: tr.voiced, midi: tr.midi, display: tr.display, octave: tr.octave });
  }
  return trace;
}

test('locks to the octave the player is in', () => {
  const tr = new PitchTracker();
  const trace = run(tr, 30, () => 48, () => 72); // player two octaves below the song
  assert.equal(tr.octave, 2);
  assert.ok(Math.abs(trace.at(-1).midi - 72) < 1e-9);
  assert.ok(Math.abs(trace.at(-1).display - 72) < 0.01);
});

test('a big leap in the song does not flip the ship to the wrong side', () => {
  const tr = new PitchTracker();
  run(tr, 30, () => 60, () => 60);
  // target jumps up a major sixth; the player is still on the old note for 200 ms, then slides up
  const trace = run(tr, 40, (i) => (i < 12 ? 60 : Math.min(69, 60 + (i - 12) * 0.75)), () => 69, 0.5);
  for (const f of trace) {
    assert.equal(f.octave, 0, 'octave lock must hold during the leap');
    assert.ok(f.midi <= 69.01, `ship went above the target: ${f.midi}`);
  }
  assert.ok(Math.abs(trace.at(-1).midi - 69) < 0.01);
});

test('follows the player to another octave once they are settled there', () => {
  const tr = new PitchTracker();
  run(tr, 30, () => 60, () => 60);
  const trace = run(tr, 40, () => 72, () => 60, 0.5); // flipped the octave switch
  // the 12-semitone jump is first treated as a detector slip, then accepted, then re-locked
  assert.equal(tr.octave, -1);
  assert.ok(Math.abs(trace.at(-1).midi - 60) < 1e-6);
  const firstRelock = trace.findIndex((f) => f.octave === -1);
  assert.ok(firstRelock * DT > 0.2 && firstRelock * DT < 0.6, `relocked after ${(firstRelock * DT).toFixed(2)} s`);
});

test('a one-frame octave slip from the detector is ignored', () => {
  const tr = new PitchTracker();
  const trace = run(tr, 60, (i) => (i === 30 || i === 31 ? 76 : 64), () => 64);
  for (const f of trace) assert.ok(Math.abs(f.midi - 64) < 0.01, `slip leaked: ${f.midi}`);
});

test('a single wild frame is removed by the median', () => {
  const tr = new PitchTracker();
  const trace = run(tr, 60, (i) => (i === 30 ? 67.3 : 64), () => 64);
  for (const f of trace) assert.ok(Math.abs(f.midi - 64) < 0.01, `outlier leaked: ${f.midi}`);
});

test('a real octave leap is accepted after a moment', () => {
  const tr = new PitchTracker();
  run(tr, 30, () => 60, () => 60);
  const trace = run(tr, 30, () => 72, () => 72, 0.5);
  const arrived = trace.findIndex((f) => Math.abs(f.midi - 72) < 0.01);
  assert.ok(arrived >= 0, 'never arrived');
  assert.ok(arrived * DT <= 0.2, `took ${(arrived * DT).toFixed(2)} s`);
  assert.equal(tr.octave, 0);
});

test('short dropouts are bridged, long ones are silence', () => {
  const tr = new PitchTracker();
  run(tr, 30, () => 64, () => 64);
  let trace = run(tr, 4, () => null, () => 64, 0.5); // 67 ms
  assert.ok(trace.every((f) => f.voiced), 'short gap should stay voiced');
  trace = run(tr, 12, () => null, () => 64, 0.6); // 200 ms
  assert.equal(trace.at(-1).voiced, false);
  assert.ok(Math.abs(tr.display - 64) < 0.01, 'ship holds its altitude while silent');
});

test('quiet input is gated, with hysteresis once sounding', () => {
  const tr = new PitchTracker({ gate: 0.01 });
  let trace = run(tr, 10, () => 64, () => 64, 0, () => 0, () => 0.008);
  assert.ok(trace.every((f) => !f.voiced), 'below the gate');
  run(tr, 10, () => 64, () => 64, 1, () => 0, () => 0.02);
  trace = run(tr, 10, () => 64, () => 64, 1.2, () => 0, () => 0.008);
  assert.ok(trace.every((f) => f.voiced), 'stays open above 60 % of the gate');
});

test('sound no louder than the predicted speaker echo is rejected', () => {
  const tr = new PitchTracker();
  // echo predicted at 0.05: a 0.1 signal is not 3x louder, so it is ignored
  let trace = run(tr, 20, () => 64, () => 64, 0, () => 0.05, () => 0.1);
  assert.ok(trace.every((f) => !f.voiced));
  // a 0.2 signal is clearly the player
  trace = run(tr, 20, () => 64, () => 64, 1, () => 0.05, () => 0.2);
  assert.ok(trace.at(-1).voiced);
});

test('far outside the song range for a while: pick the octave again', () => {
  const tr = new PitchTracker();
  tr.setRange(60, 72);
  run(tr, 10, () => 40, () => 64); // first frames lock two octaves up (40 -> 64)
  assert.equal(tr.octave, 2);
  // player now plays around 66 for real: 66 + 24 = 90 is far above the range
  const trace = run(tr, 60, () => 66, () => 67, 1);
  assert.equal(tr.octave, 0);
  assert.ok(Math.abs(trace.at(-1).midi - 66) < 0.01);
});

// ---- speaker echo calibration

function envelope({ pings, peak, delay, tau, ambient = 0.001, extra = () => 0 }) {
  const samples = [];
  for (let t = 0; t < pings.at(-1) + 0.6; t += 1 / 60) {
    let v = ambient;
    for (const p of pings) {
      const since = t - p - delay;
      if (since >= 0) v = Math.max(v, peak * Math.exp(-since / tau));
    }
    samples.push({ t, rms: Math.max(v, extra(t)) });
  }
  return samples;
}

test('calibration measures an echo: level, delay and decay', () => {
  const pings = [1, 1.5, 2, 2.5];
  const c = calibrateBleed(envelope({ pings, peak: 0.06, delay: 0.09, tau: 0.11 }), pings, 0.001);
  assert.equal(c.valid, true);
  assert.equal(c.reason, 'echo');
  assert.ok(c.peak > 0.045 && c.peak <= 0.06, `peak ${c.peak}`);
  assert.ok(Math.abs(c.delay - 0.09) < 0.03, `delay ${c.delay}`);
  assert.ok(c.tau > 0.07 && c.tau < 0.2, `tau ${c.tau}`);
});

test('calibration with headphones finds no echo', () => {
  const pings = [1, 1.5, 2, 2.5];
  const c = calibrateBleed(envelope({ pings, peak: 0, delay: 0, tau: 0.1 }), pings, 0.001);
  assert.equal(c.valid, true);
  assert.equal(c.peak, 0);
});

test('calibration refuses to treat a held note as echo', () => {
  const pings = [1, 1.5, 2, 2.5];
  const c = calibrateBleed(envelope({ pings, peak: 0.03, delay: 0.09, tau: 0.1, extra: () => 0.2 }), pings, 0.001);
  assert.equal(c.valid, false);
});

test('one loud accident during the count-in does not raise the gate', () => {
  const pings = [1, 1.5, 2, 2.5];
  const c = calibrateBleed(
    envelope({ pings, peak: 0.03, delay: 0.09, tau: 0.1, extra: (t) => (t > 2.02 && t < 2.1 ? 0.5 : 0) }),
    pings,
    0.001,
  );
  assert.equal(c.valid, true);
  assert.ok(c.peak < 0.05, `peak ${c.peak}`);
});

test('echo model: rises after the delay and dies away', () => {
  const b = new BleedModel();
  b.peak = 0.06;
  b.delay = 0.1;
  b.tau = 0.1;
  b.valid = true;
  b.addOnset(1);
  assert.equal(b.at(1.02), 0); // not audible yet
  assert.ok(Math.abs(b.at(1.1) - 0.06) < 1e-9);
  assert.ok(b.at(1.2) < 0.03 && b.at(1.2) > 0.015);
  assert.ok(b.at(1.6) < 0.001);
  b.clear();
  assert.equal(b.at(1.1), 0);
});

// ---- what a reading was held back for, and what happens to the ship meanwhile

// One update with everything spelled out. o: { midi (null: no pitch), rms, target, bleed, doubt, mixed }
function step(tr, t, o) {
  tr.update(t, DT, det(o.midi ?? null, o.rms ?? 0.1), o.target ?? 64, o.bleed ?? 0, o.doubt ?? false, o.mixed ?? false);
  return tr;
}

test('how loud a note has to be goes by the noise of the room, within bounds', () => {
  assert.equal(gateFor(0), GATE_MIN);
  assert.equal(gateFor(0.0005), GATE_MIN);
  assert.ok(Math.abs(gateFor(0.0015) - 0.006) < 1e-12);
  assert.equal(gateFor(0.01), GATE_MAX);
  assert.ok(GATE_MIN < GATE_MAX);
  // the level under which no echo is taken to have been heard: bounded the same way
  assert.equal(echoFloor(0), 0.003);
  assert.ok(Math.abs(echoFloor(0.002) - 0.006) < 1e-12);
  assert.equal(echoFloor(0.05), 0.012);
});

test('the tracker says why a reading was not taken', () => {
  const tr = new PitchTracker({ gate: 0.01 });
  assert.equal(step(tr, 0, { midi: 64, rms: 0.005 }).why, 'quiet');
  assert.equal(tr.need, 0.01);
  assert.equal(step(tr, DT, { midi: null, rms: 0.05 }).why, 'unclear');
  assert.equal(step(tr, 2 * DT, { midi: 64, rms: 0.05, bleed: 0.02 }).why, 'echo');
  assert.equal(step(tr, 3 * DT, { midi: 64, rms: 0.05, doubt: true }).why, 'guide');
  assert.equal(tr.voiced, false, 'nothing has been taken so far');
  assert.equal(step(tr, 4 * DT, { midi: 64, rms: 0.05, bleed: 0.01 }).why, '');
  assert.equal(tr.voiced, true);
  // once sounding, the loudness asked for drops (hysteresis), and the tracker says so
  step(tr, 5 * DT, { midi: 64, rms: 0.007 });
  assert.equal(tr.why, '');
  assert.ok(Math.abs(tr.need - 0.006) < 1e-12);
});

test('a player masked by a guide note stays lit for a moment, silence does not', () => {
  const masked = new PitchTracker();
  const silent = new PitchTracker();
  for (let i = 0; i < 30; i++) {
    step(masked, i * DT, { midi: 64 });
    step(silent, i * DT, { midi: 64 });
  }
  const t0 = 30 * DT;
  // 0.2 s in which the echo of a guide note is louder than the player / the player stops
  for (let i = 0; i < 12; i++) {
    step(masked, t0 + i * DT, { midi: 64, rms: 0.1, bleed: 0.2 });
    step(silent, t0 + i * DT, { midi: null, rms: 0 });
    assert.equal(masked.voiced, true, `masked for ${Math.round(i * DT * 1000)} ms`);
    assert.equal(masked.why, 'echo');
  }
  assert.equal(silent.voiced, false, 'silence is silence after a tenth of a second');
  assert.ok(Math.abs(masked.midi - 64) < 1e-9, 'the pitch shown is the last one taken');
  // but not for ever: after a third of a second the ship goes dark
  for (let i = 12; i < 30; i++) step(masked, t0 + i * DT, { midi: 64, rms: 0.1, bleed: 0.2 });
  assert.equal(masked.voiced, false);
});

test('two notes at once read as one far below: held back while a guide note sounds', () => {
  const low = (i) => (i >= 30 && i < 35 ? 36 : 64); // 83 ms of a false low reading
  const plain = new PitchTracker();
  const guarded = new PitchTracker();
  let dipped = false;
  for (let i = 0; i < 60; i++) {
    step(plain, i * DT, { midi: low(i) });
    step(guarded, i * DT, { midi: low(i), mixed: i >= 28 && i < 46 });
    if (plain.midi < 60) dipped = true;
    assert.ok(Math.abs(guarded.midi - 64) < 0.01, `the false reading leaked: ${guarded.midi}`);
  }
  assert.ok(dipped, 'without the guard the ship dives');
});

test('a player who really goes far down while a guide note sounds is followed after a moment', () => {
  const tr = new PitchTracker();
  let arrived = -1;
  for (let i = 0; i < 60; i++) {
    step(tr, i * DT, { midi: i < 30 ? 72 : 60, target: i < 30 ? 72 : 60, mixed: true });
    if (arrived < 0 && i >= 30 && Math.abs(tr.midi - 60) < 0.01) arrived = i - 30;
  }
  assert.ok(arrived > 0, 'never arrived');
  assert.ok(arrived * DT <= 0.2, `took ${(arrived * DT).toFixed(2)} s`);
});

test('one stray reading at the start does not settle the octave', () => {
  const tr = new PitchTracker();
  step(tr, 0, { midi: 47, target: 64 }); // two sounds at once, read as something far below
  for (let i = 1; i < 12; i++) {
    step(tr, i * DT, { midi: 64, target: 64 });
    assert.equal(tr.octave, 0, `frame ${i}`);
    assert.ok(Math.abs(tr.midi - 64) < 0.01, `frame ${i}: ${tr.midi}`);
  }
  assert.equal(tr.locked, true);
});

// ---- the echo as a measured shape

// Level readings sixty times a second. level(t) -> RMS.
function readings(level, from, to) {
  const out = [];
  for (let t = from; t < to; t += DT) out.push({ t, rms: level(t) });
  return out;
}

// A short guide note as the microphone hears it: there `delay` after it was sounded, at its
// loudest at once, down to a third within about 40 ms.
const pip = (t, p, { peak = 0.08, delay = 0.06, tau = 0.03 } = {}) => (t < p + delay ? 0 : peak * Math.exp(-(t - p - delay) / tau));

test('echo model: a measured shape is followed step by step', () => {
  const b = new BleedModel();
  const env = new Float32Array(32); // steps of 20 ms, the first beginning 40 ms before the note
  env[5] = 0.05;
  env[6] = 0.1;
  env[7] = 0.04;
  b.set({ peak: 0.1, delay: 0.06, tau: 0.05, env });
  assert.equal(b.valid, true);
  b.addOnset(1);
  assert.equal(b.at(1.03), 0);
  assert.ok(Math.abs(b.at(1.07) - 0.05) < 1e-6);
  assert.ok(Math.abs(b.at(1.09) - 0.1) < 1e-6);
  assert.ok(Math.abs(b.at(1.11) - 0.04) < 1e-6);
  assert.equal(b.at(1.3), 0);
  // over an analysis window: the level of the whole window, which still holds the loud part
  // after the echo itself has gone
  assert.ok(Math.abs(b.over(1.1, 0.04) - Math.sqrt((4 * 0.1 * 0.1 + 4 * 0.05 * 0.05) / 8)) < 1e-6);
  assert.ok(b.over(1.13, 0.04) > b.at(1.13));
  assert.equal(b.over(1.3, 0.04), 0);
  // two notes close together add up (as power)
  b.addOnset(1.02);
  assert.ok(Math.abs(b.at(1.11) - Math.hypot(0.04, 0.1)) < 1e-6);
});

test('echo model: past the measured shape it goes on dying away', () => {
  const b = new BleedModel();
  const env = new Float32Array(32).fill(0.02);
  b.set({ peak: 0.02, delay: 0, tau: 0.1, env });
  b.addOnset(1);
  const end = 1 + 32 * 0.02 - 0.04;
  assert.ok(Math.abs(b.at(end - 0.01) - 0.02) < 1e-6);
  assert.ok(b.at(end + 0.1) < 0.02 * 0.5 && b.at(end + 0.1) > 0.02 * 0.3);
});

test('one guide note: a short echo is measured', () => {
  const e = pingEcho(readings((t) => 0.001 + pip(t, 1), 0.5, 1.6), 1, 1.5, 0.003, 0.15);
  assert.equal(e.usable, true);
  assert.ok(e.peak > 0.06 && e.peak <= 0.081, `peak ${e.peak}`);
  assert.ok(Math.abs(e.delay - 0.06) < 0.03, `delay ${e.delay}`);
  assert.ok(e.shape[0] < 0.003, 'nothing before the note');
  assert.ok(Math.max(...e.shape) > 0.06);
  assert.ok(e.shape[e.shape.length - 1] < 0.001, 'and nothing long after it');
});

test('one guide note: nothing heard is a measurement too, too few readings are none', () => {
  const e = pingEcho(readings(() => 0.001, 0.5, 1.6), 1, 1.5, 0.003, 0.15);
  assert.deepEqual({ usable: e.usable, peak: e.peak, shape: e.shape }, { usable: true, peak: 0, shape: null });
  assert.equal(pingEcho(readings(() => 0.001, 0.5, 1.03), 1, 1.5, 0.003, 0.15), null);
});

test('one guide note: a sound that was there before the note cannot be measured', () => {
  const e = pingEcho(readings((t) => 0.05 + pip(t, 1), 0.5, 1.6), 1, 1.5, 0.003, 0.15);
  assert.equal(e.usable, false);
});

test('one guide note: a played note is not an echo, wherever in it the loudest moment falls', () => {
  // a note of 0.3 s answering the guide note; it swells, so that it is loudest at its end
  const note = (t) => (t >= 1.05 && t < 1.35 ? 0.03 + 0.07 * ((t - 1.05) / 0.3) : 0);
  const e = pingEcho(readings((t) => 0.001 + note(t), 0.5, 1.6), 1, 1.5, 0.003, 0.15);
  assert.equal(e.usable, false, 'the fall after the loudest moment is quick, and still it is no echo');
  // the same sound, short enough for a guide note: that is taken
  const tap = (t) => (t >= 1.05 && t < 1.15 ? 0.05 : 0);
  assert.equal(pingEcho(readings((t) => 0.001 + tap(t), 0.5, 1.6), 1, 1.5, 0.003, 0.15).usable, true);
});

test('one guide note: a player coming in after the echo does not become part of it', () => {
  const player = (t) => (t >= 1.2 ? 0.03 : 0);
  const e = pingEcho(readings((t) => 0.001 + pip(t, 1) + player(t), 0.5, 1.6), 1, 1.5, 0.003, 0.15);
  assert.equal(e.usable, true);
  // 0.3 s after the note the player is sounding at 0.03; the echo's shape has died away there
  const at = Math.floor((0.3 + 0.04) / 0.02);
  assert.ok(e.shape[at] < 0.01, `shape there: ${e.shape[at]}`);
});

test('several guide notes: the middle one counts, not the loudest', () => {
  const list = [0.08, 0.5, 0.08, 0.09].map((peak) => pingEcho(readings((t) => 0.001 + pip(t, 1, { peak }), 0.5, 1.6), 1, 1.5, 0.003, 0.15));
  const c = combineEchoes(list, 0.001, 0.003);
  assert.equal(c.valid, true);
  assert.equal(c.reason, 'echo');
  assert.ok(c.peak > 0.06 && c.peak < 0.1, `peak ${c.peak}`);
  assert.ok(Math.max(...c.env) < 0.1, 'the shape leaves the accident out as well');
  assert.ok(Math.abs(c.delay - 0.06) < 0.03);
});

test('several guide notes: no verdict when only one of them could be measured', () => {
  const clean = pingEcho(readings((t) => 0.001 + pip(t, 1), 0.5, 1.6), 1, 1.5, 0.003, 0.15);
  const held = pingEcho(readings((t) => 0.05 + pip(t, 1), 0.5, 1.6), 1, 1.5, 0.003, 0.15);
  const c = combineEchoes([held, clean, held, held], 0.001, 0.003);
  assert.equal(c.valid, false);
  assert.match(c.reason, /did not die away/);
  // with nothing heard at any of them the verdict is "no echo"
  const none = pingEcho(readings(() => 0.001, 0.5, 1.6), 1, 1.5, 0.003, 0.15);
  const q = combineEchoes([none, none, none, none], 0.001, 0.003);
  assert.deepEqual({ valid: q.valid, reason: q.reason, peak: q.peak, env: q.env }, { valid: true, reason: 'no echo', peak: 0, env: null });
  assert.equal(combineEchoes([null, null], 0.001, 0.003).valid, false);
});

test('calibration leaves out a note that has not been heard out yet', () => {
  // an echo that takes a quarter of a second to come back; the last note was sounded a tenth
  // of a second before the readings stop, so nothing of it has arrived
  const pings = [1, 1.5, 2, 2.9];
  const level = (t) => 0.001 + pings.reduce((a, p) => a + pip(t, p, { peak: 0.06, delay: 0.25 }), 0);
  const c = calibrateBleed(readings(level, 0.5, 3), pings, 0.001, 3, 0.15);
  assert.equal(c.valid, true);
  assert.equal(c.reason, 'echo');
  assert.ok(c.peak > 0.02 && c.peak <= 0.061, `peak ${c.peak}`); // read sixty times a second, the very top is missed
  assert.ok(Math.abs(c.delay - 0.25) < 0.03, `delay ${c.delay}`);
});

test('calibration: somebody playing all through the count-in is "cannot tell", never "no echo"', () => {
  const pings = [1, 1.5, 2, 2.5];
  const samples = readings((t) => 0.04 + pings.reduce((a, p) => a + pip(t, p), 0), 0.5, 3.1);
  // the "noise of the room" taken from such a count-in is the player's own level
  const c = calibrateBleed(samples, pings, 0.04, 3.1, 0.15);
  assert.equal(c.valid, false);
});

// ---- the count-in, before the echo has been measured

test('guide notes are told from playing by how short they are, until the echo is known', () => {
  const g = new PingGuard();
  g.addPing(1, 64);
  assert.equal(g.near(0.9), false);
  assert.equal(g.near(1.0), true);
  assert.equal(g.near(1.29), true);
  assert.equal(g.near(1.31), false);

  // the note's own echo: there for a tenth of a second, at its pitch or an octave off
  const echo = (t) => (t >= 1.06 && t < 1.16 ? 0.05 : 0.001);
  for (const heard of [64, 76, 52]) {
    const guard = new PingGuard();
    guard.addPing(1, 64);
    for (let t = 0.5; t < 1.5; t += DT) {
      const on = echo(t) > 0.01;
      const d = guard.doubt(t, on ? heard : null, echo(t));
      if (on) assert.equal(d, true, `a short sound at ${heard} is in doubt`);
    }
  }

  // a player on that very note: in doubt at first, taken once the note has lasted
  const held = new PingGuard();
  held.addPing(1, 64);
  const seen = [];
  for (let t = 0.5; t < 1.5; t += DT) {
    const on = t >= 1.06;
    const d = held.doubt(t, on ? 64 : null, on ? 0.05 : 0.001);
    if (on) seen.push([t, d]);
  }
  assert.equal(seen[0][1], true);
  assert.equal(seen.find(([t]) => t > 1.2)[1], true);
  const taken = seen.find(([, d]) => !d);
  assert.ok(taken && taken[0] < 1.06 + 0.26, `taken at ${taken && taken[0].toFixed(2)}`);

  // a player on another note is taken at once, and so is anything well after the guide note
  const other = new PingGuard();
  other.addPing(1, 64);
  for (let t = 0.5; t < 1.05; t += DT) other.doubt(t, null, 0.001);
  assert.equal(other.doubt(1.06, 67, 0.05), false);
  const late = new PingGuard();
  late.addPing(1, 64);
  for (let t = 0.5; t < 1.5; t += DT) late.doubt(t, null, 0.001);
  assert.equal(late.doubt(1.5, 64, 0.05), false);
});

// ---- what is left of a guide note, during the song

// A guide note of pitch 67 scheduled for t = 1, heard 0.06 s later: loud for a moment, then
// the room rings on, sinking by half every 60 ms.
const ringing = (t) => {
  const s = t - 1.06;
  return s < 0 ? 0.001 : s < 0.05 ? 0.2 : 0.2 * 0.08 * Math.pow(0.5, (s - 0.05) / 0.06);
};

test('what is left of a guide note is told by the note itself: far under its loudest, at its pitch', () => {
  const tail = new EchoTail();
  tail.add(1, 67);
  let flagged = 0;
  let heard = 0;
  for (let t = 0.9; t < 1.6; t += DT) {
    const level = ringing(t);
    const on = level > 0.0045;
    const need = tail.need(t, on ? 67 : null, level, 0.06);
    if (!on || t < 1.06 + 0.06) continue; // the note itself is the measured echo's business
    heard++;
    if (level < need) flagged++;
  }
  assert.ok(heard >= 5, `${heard} readings of the ring were loud enough to count`);
  assert.equal(flagged, heard, 'and every one of them is taken for the note');
  assert.ok(Math.abs(tail.notes[0].top - 0.2) < 1e-9, 'the note is measured by its loudest moment');
});

test('what is left of a guide note: its share shrinks with time, and is gone after 0.4 s', () => {
  const tail = new EchoTail();
  tail.add(1, 67);
  tail.need(1.02, 67, 0.2); // heard at once, at 0.2
  const close = (a, b) => Math.abs(a - b) < 1e-6;
  assert.ok(close(tail.need(1.05, 67, 0.01), 0.04), 'a fifth of its loudest at first');
  assert.ok(close(tail.need(1.1, 67, 0.01), 0.04));
  assert.ok(close(tail.need(1.17, 67, 0.01), 0.02), 'halved 70 ms on');
  assert.ok(close(tail.need(1.24, 67, 0.01), 0.01), 'and again');
  assert.ok(tail.need(1.39, 67, 0.01) > 0);
  assert.equal(tail.need(1.41, 67, 0.01), 0, 'nothing is left of it');
});

test('what is left of a guide note: any octave of its pitch, and no other pitch', () => {
  const tail = new EchoTail();
  tail.add(1, 67);
  tail.need(1.02, 67, 0.2);
  for (const midi of [67, 79, 55, 67.5, 66.4]) assert.ok(tail.need(1.15, midi, 0.01) > 0.01, `${midi} is the note`);
  for (const midi of [66, 68, 72, 60]) assert.equal(tail.need(1.15, midi, 0.01), 0, `${midi} is not`);
  assert.equal(tail.need(1.15, null, 0.01), 0, 'nor is a sound without a pitch');
});

test('what is left of a guide note: a player on the note is never held back by their own sound', () => {
  // as loud as the echo, and far louder: the note is held, so it never sinks under a fifth of itself
  for (const [player, echo] of [
    [0.05, 0.05],
    [0.3, 0.05],
  ]) {
    const tail = new EchoTail();
    tail.add(1, 67);
    for (let t = 1; t < 1.6; t += DT) {
      const level = t < 1.12 ? Math.hypot(player, echo) : player;
      assert.ok(level >= tail.need(t, 67, level, 0.06), `held back at ${t}`);
    }
  }
  // a wrong note is shown at once, however quiet
  const tail = new EchoTail();
  tail.add(1, 67);
  tail.need(1.08, 67, 0.2, 0.06);
  assert.equal(tail.need(1.2, 64, 0.006, 0.06), 0);
});

test('what is left of a guide note: a much quieter player has to wait for the note to die away', () => {
  const tail = new EchoTail();
  tail.add(1, 67);
  let from = -1;
  for (let t = 1; t < 1.6; t += DT) {
    const level = t < 1.11 ? 0.2 : 0.012; // the echo, then a player at 6 % of it
    const need = tail.need(t, 67, level, 0.06);
    if (from < 0 && t >= 1.11 && level >= need) from = t;
  }
  assert.ok(from > 1.2 && from < 1.32, `taken from ${from}`);
});

test('what is left of a guide note: it is measured when it arrives, not by what is played after', () => {
  const tail = new EchoTail();
  tail.add(1, 67);
  assert.equal(tail.need(1.0, 67, 0.3, 0.06), 0, 'not heard yet: a sound now is not the note');
  assert.equal(tail.notes[0].top, 0);
  tail.need(1.08, 67, 0.05, 0.06);
  tail.need(1.3, 67, 0.4, 0.06); // somebody plays, loudly, a quarter of a second later
  assert.ok(Math.abs(tail.notes[0].top - 0.05) < 1e-9, 'the note is not taken to have been that loud');
  // each note has its own measure; the newer, louder one decides
  tail.add(1.2, 67);
  tail.need(1.3, 67, 0.2, 0.06);
  assert.ok(Math.abs(tail.need(1.31, 67, 0.01, 0.06) - 0.04) < 1e-6);
});
