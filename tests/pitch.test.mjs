import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PitchDetector, windowSizeFor, freqToMidi, midiToFreq, midiToName } from '../src/pitch.js';
import { renderTone, mulberry32, cents } from '../tools/signals.mjs';

function logSweep(lo, hi, count) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(lo * Math.pow(hi / lo, i / (count - 1)));
  return out;
}

function detectOnce(sr, opts) {
  const n = windowSizeFor(sr);
  const det = new PitchDetector(sr, n);
  const buf = renderTone({ sampleRate: sr, samples: n, ...opts });
  const r = det.detect(buf);
  return { freq: r.freq, clarity: r.clarity, rms: r.rms };
}

test('note helpers', () => {
  assert.equal(Math.round(freqToMidi(440)), 69);
  assert.ok(Math.abs(midiToFreq(60) - 261.6256) < 0.001);
  assert.equal(midiToName(60), 'C4');
  assert.equal(midiToName(69), 'A4');
  assert.equal(midiToName(70), 'B♭4');
});

test('window sizes are sensible powers of two', () => {
  assert.equal(windowSizeFor(48000), 2048);
  assert.equal(windowSizeFor(44100), 2048);
  assert.equal(windowSizeFor(96000), 4096);
  assert.equal(windowSizeFor(16000), 1024);
  assert.equal(windowSizeFor(22050), 1024);
});

for (const sr of [48000, 44100]) {
  for (const kind of ['sine', 'saw', 'square', 'pulse', 'otama']) {
    test(`clean ${kind} @ ${sr} Hz: within 2 cents from 70 to 2500 Hz`, () => {
      let worst = 0;
      let worstAt = 0;
      const freqs = logSweep(70, 2500, 70);
      freqs.forEach((f, i) => {
        const r = detectOnce(sr, { kind, freq: f, amp: 0.3, seed: 100 + i });
        assert.ok(r.freq > 0, `${kind} ${f.toFixed(1)} Hz not detected`);
        const err = Math.abs(cents(r.freq, f));
        if (err > worst) {
          worst = err;
          worstAt = f;
        }
      });
      assert.ok(worst < 2, `worst error ${worst.toFixed(2)} cents at ${worstAt.toFixed(1)} Hz`);
    });
  }
}

test('other sample rates stay accurate', () => {
  for (const sr of [16000, 22050, 32000, 96000]) {
    const hi = Math.min(2000, sr * 0.2);
    for (const f of logSweep(80, hi, 25)) {
      const r = detectOnce(sr, { kind: 'otama', freq: f, amp: 0.3, seed: 7 });
      assert.ok(r.freq > 0, `sr ${sr}: ${f.toFixed(1)} Hz not detected`);
      const err = Math.abs(cents(r.freq, f));
      assert.ok(err < 3, `sr ${sr}: ${f.toFixed(1)} Hz off by ${err.toFixed(2)} cents`);
    }
  }
});

test('missing fundamental still reports the fundamental', () => {
  for (const f of logSweep(100, 700, 20)) {
    const r = detectOnce(48000, { kind: 'saw', freq: f, amp: 0.3, dropFundamental: true, seed: 3 });
    assert.ok(r.freq > 0, `${f.toFixed(1)} Hz not detected`);
    const err = Math.abs(cents(r.freq, f));
    assert.ok(err < 3, `${f.toFixed(1)} Hz off by ${err.toFixed(2)} cents`);
  }
});

test('quiet and loud inputs give the same answer', () => {
  for (const amp of [0.01, 0.05, 0.3, 0.9]) {
    const r = detectOnce(48000, { kind: 'otama', freq: 311.13, amp, seed: 5 });
    assert.ok(Math.abs(cents(r.freq, 311.13)) < 2, `amp ${amp}: ${r.freq}`);
  }
});

test('noise at 20 dB SNR: within 8 cents, no octave errors', () => {
  let n = 0;
  for (const f of logSweep(90, 1800, 40)) {
    const r = detectOnce(48000, { kind: 'otama', freq: f, amp: 0.3, noise: 0.03, seed: 200 + n++ });
    assert.ok(r.freq > 0, `${f.toFixed(1)} Hz not detected in noise`);
    const err = Math.abs(cents(r.freq, f));
    assert.ok(err < 8, `${f.toFixed(1)} Hz off by ${err.toFixed(1)} cents in noise`);
  }
});

test('silence and white noise are reported as no pitch', () => {
  const sr = 48000;
  const n = windowSizeFor(sr);
  const det = new PitchDetector(sr, n);
  assert.equal(det.detect(new Float32Array(n)).freq, 0);
  let falsePositives = 0;
  const trials = 300;
  for (let i = 0; i < trials; i++) {
    const buf = renderTone({ sampleRate: sr, samples: n, freq: 0, amp: 0, noise: 0.1, seed: 1000 + i });
    if (det.detect(buf).freq > 0) falsePositives++;
  }
  assert.ok(falsePositives / trials < 0.03, `${falsePositives} false positives in ${trials} noise frames`);
});

test('vibrato tracks the moving pitch', () => {
  const sr = 48000;
  const n = windowSizeFor(sr);
  const det = new PitchDetector(sr, n);
  const f0 = 440;
  const depth = 30; // cents
  const rate = 6; // Hz
  const freqAt = (t) => f0 * Math.pow(2, (depth * Math.sin(2 * Math.PI * rate * t)) / 1200);
  const sig = renderTone({ sampleRate: sr, seconds: 1.2, kind: 'otama', freqAt, amp: 0.3, seed: 9 });
  const errs = [];
  for (let start = 0; start + n <= sig.length; start += 256) {
    const r = det.detect(sig.subarray(start, start + n));
    assert.ok(r.freq > 0, 'lost pitch during vibrato');
    // the estimate should match the pitch near the middle of the window
    const tMid = (start + n / 2) / sr;
    errs.push(cents(r.freq, freqAt(tMid)));
    assert.ok(Math.abs(cents(r.freq, f0)) < depth + 6, 'estimate left the vibrato range');
  }
  const worst = Math.max(...errs.map(Math.abs));
  assert.ok(worst < 12, `worst tracking error ${worst.toFixed(1)} cents`);
});

test('a slide between two notes is followed without octave jumps', () => {
  const sr = 48000;
  const n = windowSizeFor(sr);
  const det = new PitchDetector(sr, n);
  const fA = 261.63;
  const fB = 392.0;
  const freqAt = (t) => (t < 0.3 ? fA : t > 0.5 ? fB : fA * Math.pow(fB / fA, (t - 0.3) / 0.2));
  const sig = renderTone({ sampleRate: sr, seconds: 0.8, kind: 'otama', freqAt, amp: 0.3, seed: 11 });
  let prev = 0;
  for (let start = 0; start + n <= sig.length; start += 256) {
    const r = det.detect(sig.subarray(start, start + n));
    if (r.freq === 0) continue; // dropping a frame mid-slide is acceptable
    assert.ok(r.freq > fA * 0.97 && r.freq < fB * 1.03, `out of range: ${r.freq.toFixed(1)}`);
    if (prev) assert.ok(Math.abs(cents(r.freq, prev)) < 250, 'jumped during slide');
    prev = r.freq;
  }
  assert.ok(Math.abs(cents(prev, fB)) < 3, 'did not settle on the target note');
});

test('random notes, random phases: no octave errors', () => {
  const rand = mulberry32(42);
  const sr = 44100;
  const n = windowSizeFor(sr);
  const det = new PitchDetector(sr, n);
  for (let i = 0; i < 400; i++) {
    const midi = 36 + rand() * 63; // C2..D#7
    const f = midiToFreq(midi);
    const kind = ['saw', 'square', 'pulse', 'otama'][i % 4];
    const buf = renderTone({ sampleRate: sr, samples: n, kind, freq: f, amp: 0.05 + rand() * 0.5, seed: i });
    const r = det.detect(buf);
    assert.ok(r.freq > 0, `${kind} midi ${midi.toFixed(2)} not detected`);
    assert.ok(Math.abs(cents(r.freq, f)) < 3, `${kind} midi ${midi.toFixed(2)}: ${cents(r.freq, f).toFixed(1)} cents`);
  }
});
