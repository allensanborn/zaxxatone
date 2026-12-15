import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PitchTracker, BleedModel, calibrateBleed } from '../src/tracker.js';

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
