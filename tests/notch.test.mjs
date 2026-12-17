// Taking the game's own guide notes out of the sound (src/notch.js), and the rule for when
// what is left may be taken for the player.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToneNotch, NotchRule, leftoverShares, firstLook, SHARE_STEP, UPPER_CLEAR, CLICK_LEAD, LOOK_SLACK } from '../src/notch.js';
import { sounding } from '../src/tracker.js';
import { MicInput } from '../src/mic.js';
import { PitchDetector, midiToFreq } from '../src/pitch.js';
import { PIP_SHAPE } from '../src/audio.js';
import { renderTone, mulberry32, rms } from '../tools/signals.mjs';

const SR = 48000;
const N = 2048; // the analysis window at this rate: 43 ms
const WIN = N / SR;
const NOISE = 0.0015;

// A short guide note as it leaves the speaker, beginning `at` seconds in.
function pip(midi, { seconds = 0.6, at = 0.05, gain = 1 } = {}) {
  const s = PIP_SHAPE;
  const f = midiToFreq(midi);
  const top = s.level * gain;
  const out = new Float64Array(Math.round(seconds * SR));
  const i0 = Math.round(at * SR);
  for (let i = i0; i < out.length; i++) {
    const t = (i - i0) / SR;
    if (t >= s.length) break;
    const env = t < s.attack ? 0.0001 * Math.pow(top / 0.0001, t / s.attack) : 0.0001 + (top - 0.0001) * Math.exp(-(t - s.attack) / s.decay);
    let x = 0;
    for (const [mult, amp] of s.partials) x += amp * Math.sin(2 * Math.PI * f * mult * t);
    out[i] = env * x;
  }
  return out;
}

// The same sound with a room ringing after it: a few dozen reflections, dying away.
function ringing(dry, { level = 0.35, t60 = 0.5, seed = 11 } = {}) {
  const rand = mulberry32(seed);
  const out = Float64Array.from(dry);
  for (let j = 0; j < 48; j++) {
    const d = Math.round((0.008 + rand() * t60 * 0.9) * SR);
    const g = level * Math.exp((-6.9 * d) / SR / t60) * (rand() < 0.5 ? -1 : 1) * Math.sqrt(8 / 48);
    for (let i = d; i < out.length; i++) out[i] += g * dry[i - d];
  }
  return out;
}

const noise = (samples, seed = 5) => renderTone({ sampleRate: SR, samples, freq: 0, amp: 0, noise: NOISE, seed });
const player = (midi, samples, { amp = 0.05, cents = 0, kind = 'otama' } = {}) => renderTone({ sampleRate: SR, samples, kind, freq: midiToFreq(midi + cents / 100), amp, seed: 3 });

function mix(...parts) {
  const out = new Float64Array(parts[0].length);
  for (const p of parts) for (let i = 0; i < out.length; i++) out[i] += p[i];
  return out;
}

// The analysis window that ends `end` seconds in.
function windowAt(signal, end) {
  const to = Math.round(end * SR);
  return Float32Array.from(signal.subarray(to - N, to));
}

const A4 = 69;
const AT = 0.05; // when the guide note begins, in the signals below

test('a guide note is taken out down to the noise of the room, once its beginning is out of the window', () => {
  const notch = new ToneNotch(SR, N);
  const heard = mix(pip(A4), noise(Math.round(0.6 * SR)));
  const out = new Float32Array(N);
  for (const after of [0.012, 0.03, 0.06, 0.1]) {
    const x = windowAt(heard, AT + WIN + after);
    const r = notch.remove(x, [midiToFreq(A4)], out);
    assert.ok(r.removed > 5 * NOISE || after > 0.09, `there was a note to take out (${r.removed}) ${after} s on`);
    // (a note that dies away this fast is not followed to the last: under a hundredth of it stays)
    assert.ok(r.left < NOISE * 1.1 + 0.008 * r.removed, `${after} s after the beginning left the window: ${r.left} is left of ${r.removed}, the noise is ${NOISE}`);
    assert.ok(Math.abs(r.left - rms(out)) < 1e-6, 'left is the level of what is handed back');
    assert.ok(Math.abs(Math.hypot(r.left, r.removed) - rms(x)) < 1e-4, 'what was taken out and what is left add up to what was heard');
    assert.ok(r.even > 0.8, `noise is spread evenly: ${r.even}`);
  }
});

test('while the beginning of a guide note is in the window a good part of it is left, and lopsidedly', () => {
  const notch = new ToneNotch(SR, N);
  const heard = mix(pip(A4), noise(Math.round(0.6 * SR)));
  const out = new Float32Array(N);
  for (const into of [0.008, 0.015, 0.025, 0.035]) {
    const r = notch.remove(windowAt(heard, AT + into), [midiToFreq(A4)], out);
    assert.ok(r.left > 8 * NOISE, `${into} s into the note: ${r.left} is left`);
    assert.ok(r.even < 0.5, `and it is lopsided: ${r.even}`);
  }
});

test('somebody playing is what is left: in tune with the guide note, a little off it, or on another note', () => {
  const notch = new ToneNotch(SR, N);
  const det = new PitchDetector(SR, N, { gate: 0.0008 });
  const n = Math.round(0.6 * SR);
  const out = new Float32Array(N);
  for (const [name, at, cents] of [
    ['in tune', A4, 0],
    ['20 cents sharp', A4, 20],
    ['a minor third up', A4 + 3, 0],
    ['a fifth down', A4 - 7, 0],
  ]) {
    const heard = mix(pip(A4), player(at, n, { cents }), noise(n));
    for (const after of [0.012, 0.04, 0.08]) {
      const end = AT + WIN + after;
      const x = windowAt(heard, end);
      // read as it stands, the loud guide note is what is heard
      const r = notch.remove(x, [midiToFreq(A4)], out);
      const d = det.detect(out);
      assert.ok(d.freq > 0, `${name}, ${after} s on: a pitch is read from what is left`);
      assert.ok(Math.abs(d.midi - (at + cents / 100)) < 0.05, `${name}, ${after} s on: read as ${d.midi}`);
      assert.ok(d.clarity > 0.8, `${name}: clearly (${d.clarity})`);
      assert.ok(r.even > 0.85, `${name}: and it is spread evenly (${r.even})`);
    }
  }
  // without taking the note out, the same window reads as the guide note
  const heard = mix(pip(A4), player(A4 + 3, n), noise(n));
  const raw = det.detect(windowAt(heard, AT + WIN + 0.012));
  assert.ok(Math.abs(raw.midi - A4) < 0.3 || Math.abs(raw.midi - A4) > 5, `as it stands it reads ${raw.midi}`);
});

test('two guide notes at once are both taken out, and each is told how much of it there was', () => {
  const notch = new ToneNotch(SR, N);
  const n = Math.round(0.6 * SR);
  // the note before, 0.2 s old, and a new one a fourth up
  const older = pip(A4, { at: 0.05 });
  const newer = pip(A4 + 5, { at: 0.25 });
  const heard = mix(older, newer, noise(n));
  const out = new Float32Array(N);
  const end = 0.25 + WIN + 0.015;
  const freqs = [midiToFreq(A4 + 5), midiToFreq(A4)];
  const r = notch.remove(windowAt(heard, end), freqs, out);
  assert.ok(r.left < NOISE * 1.3, `left ${r.left}`);
  const lone = (sig) => rms(windowAt(sig, end));
  assert.ok(Math.abs(r.by[0] - lone(newer)) < 0.1 * lone(newer), `the new note: ${r.by[0]} of ${lone(newer)}`);
  assert.ok(r.by[1] < 0.02 * r.by[0] + 2 * NOISE, `the old one has all but died away: ${r.by[1]}`);
  // asked for the other way round, each figure goes with its own note
  const by0 = r.by[0];
  const r2 = notch.remove(windowAt(heard, end), [freqs[1], freqs[0]], out);
  assert.ok(Math.abs(r2.by[1] - by0) < 1e-6);
});

test('notes that share a tone, or whose tones all but meet, do not upset the sums', () => {
  const notch = new ToneNotch(SR, N);
  const n = Math.round(0.6 * SR);
  const out = new Float32Array(N);
  for (const [lo, hi] of [
    [A4 - 12, A4], // an octave: the second tone of one is the first of the other
    [A4 - 19, A4], // a twelfth: the third tone of one is the first of the other
    [A4, A4 + 0.02], // two cents apart
  ]) {
    const heard = mix(pip(lo, { at: 0.05 }), pip(hi, { at: 0.07 }), noise(n));
    const r = notch.remove(windowAt(heard, 0.07 + WIN + 0.015), [midiToFreq(hi), midiToFreq(lo)], out);
    assert.ok(Number.isFinite(r.left) && Number.isFinite(r.removed) && Number.isFinite(r.even));
    assert.ok(r.left < NOISE * 1.5, `${lo} with ${hi}: left ${r.left}`);
    assert.ok(out.every(Number.isFinite));
  }
});

test('the sums for a note are kept, can be done ahead of time, and the oldest are let go', () => {
  const notch = new ToneNotch(SR, N, { notes: 4 });
  const n = Math.round(0.6 * SR);
  const heard = mix(pip(A4), player(A4 + 2, n), noise(n));
  const x = windowAt(heard, AT + WIN + 0.02);
  const out = new Float32Array(N);
  const first = { ...notch.remove(x, [midiToFreq(A4)], out) };
  const kept = Float32Array.from(out);
  // ahead of time, as when a note is scheduled: the answer is the same
  const other = new ToneNotch(SR, N);
  other.prepare([midiToFreq(A4)]);
  const again = other.remove(x, [midiToFreq(A4)], new Float32Array(N));
  assert.equal(again.left, first.left);
  // more notes than are kept: the first one is worked out afresh, with the same answer
  for (let m = 50; m < 60; m++) notch.remove(x, [midiToFreq(m)], out);
  assert.ok(notch._notes.size <= 4, `${notch._notes.size} notes kept`);
  assert.ok(notch._cross.size <= 6, `${notch._cross.size} pairs kept`);
  const back = notch.remove(x, [midiToFreq(A4)], out);
  assert.equal(back.left, first.left);
  assert.deepEqual(Array.from(out), Array.from(kept));
  // no more notes at once than there is room for
  const many = notch.remove(x, [midiToFreq(60), midiToFreq(62), midiToFreq(64), midiToFreq(65)], out);
  assert.ok(Number.isFinite(many.left));
  assert.equal(notch._set.notes.length, 3);
});

test('the ring of a room stays at the guide note\'s own tones: above them only the player is left', () => {
  const notch = new ToneNotch(SR, N);
  const det = new PitchDetector(SR, N, { gate: 0.0008 });
  const n = Math.round(0.8 * SR);
  const room = ringing(pip(A4, { seconds: 0.8 }));
  const out = new Float32Array(N);
  const up = new Float32Array(N);
  const f = midiToFreq(A4);
  let most = 0;
  for (const after of [0.015, 0.03, 0.05, 0.08, 0.12]) {
    const end = AT + WIN + after;
    // nobody playing: what is left as a whole is a good part of the note, above its tones next to nothing
    const quiet = notch.remove(windowAt(mix(room, noise(n)), end), [f], out);
    const share = quiet.left / quiet.removed;
    if (share > most) most = share;
    const a = notch.above(out, [f], up);
    assert.equal(a.cut, 3.5 * f);
    assert.ok(a.rms < NOISE * 1.5, `${after} s on, nobody playing: ${a.rms} above the tones (noise ${NOISE})`);
    // somebody playing the same note: their upper partials are there, evenly, and give the pitch
    notch.remove(windowAt(mix(room, player(A4, n), noise(n)), end), [f], out);
    const b = notch.above(out, [f], up);
    assert.ok(b.rms > 4 * NOISE, `${after} s on, playing: ${b.rms} above the tones`);
    assert.ok(b.even > 0.85, `evenly: ${b.even}`);
    const d = det.detect(up);
    assert.ok(Math.abs(d.midi - A4) < 0.05 && d.clarity > 0.8, `read as ${d.midi} (${d.clarity})`);
    assert.ok(d.freq < b.cut, 'a pitch under where the part begins: the spacing of several partials');
  }
  assert.ok(most > 0.1, `as a whole, up to ${most} of the note is left in such a room`);
});

test('the part above the tones is settled from its first sample, and there is none for too high a note', () => {
  const notch = new ToneNotch(SR, N);
  const up = new Float32Array(N);
  // a loud low tone, well under the cut, that begins in mid-swing: it must not ring the filter
  const low = new Float32Array(N);
  for (let i = 0; i < N; i++) low[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / SR + 1);
  const a = notch.above(low, [440], up);
  assert.ok(a.rms < 0.3 * 0.012, `a tone at 440 Hz comes to ${a.rms} above 1540 Hz`);
  assert.ok(a.even > 0.8, `with no burst where the window begins: ${a.even}`);
  // a tone above the cut comes through whole
  const high = new Float32Array(N);
  for (let i = 0; i < N; i++) high[i] = 0.1 * Math.sin((2 * Math.PI * 3080 * i) / SR);
  const b = notch.above(high, [440], up);
  assert.ok(Math.abs(b.rms - 0.1 / Math.SQRT2) < 0.004, `a tone at 3080 Hz comes to ${b.rms}`);
  // the highest of the notes sets where the part begins
  assert.equal(notch.above(high, [440, 660, 330], up).cut, 3.5 * 660);
  // nothing above a note this high at this rate
  assert.equal(new ToneNotch(8000, 512).above(new Float32Array(512), [700], new Float32Array(512)), null);
  assert.equal(notch.above(high, [], up), null);
});

// ---- through the microphone ------------------------------------------------------------

// A microphone that hands over a given window.
function micWith(samples) {
  const part = () => ({ frequency: { value: 0 }, connect: (n) => n });
  const analyser = { fftSize: 0, smoothingTimeConstant: 0, connect: (n) => n, getFloatTimeDomainData: (buf) => buf.set(samples) };
  const mic = new MicInput({ ctx: { sampleRate: SR, createBiquadFilter: part, createAnalyser: () => analyser } });
  mic.attachNode(part());
  mic.read(1);
  return mic;
}

test('the microphone gives what is left, and the part above the tones, as readings of their own', () => {
  const n = Math.round(0.8 * SR);
  const f = midiToFreq(A4);
  const heard = mix(ringing(pip(A4, { seconds: 0.8 })), player(A4 + 3, n), noise(n));
  const mic = micWith(windowAt(heard, AT + WIN + 0.02));
  assert.equal(mic.notch.multiples.length, PIP_SHAPE.partials.length, 'the notch knows the tones of a guide note');
  const raw = mic.last.rms;
  const rest = mic.without([f]);
  assert.ok(Math.abs(rest.midi - (A4 + 3)) < 0.1, `what is left reads ${rest.midi}`);
  assert.ok(rest.rms < raw && rest.removed > rest.rms, 'most of what was heard was the guide note');
  assert.ok(rest.by[0] > 0 && rest.crest > 1.3 && rest.even > 0 && rest.even <= 1);
  const kept = { midi: rest.midi, rms: rest.rms };
  const up = mic.above([f]);
  assert.ok(Math.abs(up.midi - (A4 + 3)) < 0.1, `the part above the tones reads ${up.midi}`);
  assert.equal(up.cut, 3.5 * f);
  assert.ok(up.rms < rest.rms && up.rms > 2 * NOISE);
  assert.equal(up.removed, rest.removed);
  assert.equal(up.crest, rest.crest);
  assert.deepEqual({ midi: mic.rest.midi, rms: mic.rest.rms }, kept, 'what is left as a whole stays as it was read');
});

test('one partial by itself above the tones is not given as a pitch', () => {
  const f = midiToFreq(A4);
  const tone = (hz, amp) => {
    const out = new Float64Array(N);
    for (let i = 0; i < N; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
    return out;
  };
  // one partial, the fifth of some note: it would read as a note of its own
  const one = micWith(Float32Array.from(mix(tone(5 * 392, 0.02), noise(N))));
  one.without([f]);
  const a = one.above([f]);
  assert.equal(a.freq, 0, 'no pitch');
  assert.ok(a.rms > 0.012, 'though the sound is there');
  // two partials of the same note next to each other: their spacing is the note
  const two = micWith(Float32Array.from(mix(tone(5 * 392, 0.02), tone(6 * 392, 0.02), noise(N))));
  two.without([f]);
  const b = two.above([f]);
  assert.ok(Math.abs(b.freq - 392) < 2, `read as ${b.freq} Hz`);
});

test('a clipped window is known by its flat top', () => {
  const n = Math.round(0.6 * SR);
  const loud = mix(pip(A4, { gain: 6 }), noise(n));
  const clipped = Float32Array.from(windowAt(loud, AT + WIN + 0.005), (v) => Math.max(-0.5, Math.min(0.5, v)));
  const mic = micWith(clipped);
  const rest = mic.without([midiToFreq(A4)]);
  assert.ok(rest.crest < 1.3, `loudest moment over level: ${rest.crest}`);
  const fine = micWith(windowAt(mix(pip(A4), noise(n)), AT + WIN + 0.005));
  assert.ok(fine.without([midiToFreq(A4)]).crest > 1.3);
});

// ---- the rule --------------------------------------------------------------------------

const reading = (more = {}) => ({ freq: 440, midi: 69, rms: 0.03, clarity: 0.95, even: 0.95, crest: 1.6, removed: 0.2, by: Float32Array.of(0.2, 0, 0), ...more });

test('the rule: what is left counts only if it is clear, even, unclipped, loud enough and well clear of the guide notes', () => {
  const rule = new NotchRule();
  const since = [0.06];
  // unmeasured: a guide note is taken to leave 4 % of itself, and a sound must reach three times that
  assert.equal(rule.shareAt(0.06), 0.04);
  assert.equal(rule.ok(reading(), 0.0045, since, 1), true);
  assert.equal(rule.ok(reading({ rms: 0.023 }), 0.0045, since, 1), false, 'not clear of 3 × 4 % of 0.2');
  assert.equal(rule.ok(reading({ rms: 0.025 }), 0.0045, since, 1), true);
  assert.equal(rule.ok(reading({ freq: 0 }), 0.0045, since, 1), false, 'no pitch');
  assert.equal(rule.ok(reading({ clarity: 0.79 }), 0.0045, since, 1), false, 'not a clear one');
  assert.equal(rule.ok(reading({ even: 0.69 }), 0.0045, since, 1), false, 'lopsided');
  assert.equal(rule.ok(reading({ crest: 1.29 }), 0.0045, since, 1), false, 'clipped');
  assert.equal(rule.ok(reading({ rms: 0.03 }), 0.031, since, 1), false, 'quieter than a sound has to be');
  // two guide notes: what each may have left adds up as powers
  const two = reading({ by: Float32Array.of(0.2, 0.2, 0) });
  assert.equal(rule.ok({ ...two, rms: 0.033 }, 0.0045, [0.06, 0.2], 2), false);
  assert.equal(rule.ok({ ...two, rms: 0.035 }, 0.0045, [0.06, 0.2], 2), true);
});

test('the rule goes by what the count-in showed a guide note to leave, by how long ago the note was heard', () => {
  const rule = new NotchRule();
  rule.set({ from: 0.078, step: 0.02, list: [0.05, 0.1, 0.2] }, { from: 0.078, step: 0.02, list: [0.01, 0.03] });
  assert.equal(rule.shareAt(0), 0.05, 'before the first figure, the first');
  assert.equal(rule.shareAt(0.08), 0.05);
  assert.equal(rule.shareAt(0.1), 0.1);
  assert.equal(rule.shareAt(0.125), 0.2);
  assert.equal(rule.shareAt(5), 0.2, 'after the last, the last');
  // above the tones: its own figures, and never under its own floor
  assert.equal(rule.shareAt(0.08, true), 0.02);
  assert.equal(rule.shareAt(0.1, true), 0.03);
  // a sound of 0.03 beside a note of which 0.2 was taken out
  assert.equal(rule.ok(reading({ rms: 0.031 }), 0.0045, [0.08], 1), true, 'fresh: 3 × 5 % of 0.2 is 0.03');
  assert.equal(rule.ok(reading({ rms: 0.031 }), 0.0045, [0.1], 1), false, 'later the ring of the room is what is left of it');
  assert.equal(rule.ok(reading({ rms: 0.019 }), 0.0045, [0.1], 1, true), true, 'above the tones there is less of it');
  assert.equal(rule.ok(reading({ rms: 0.017 }), 0.0045, [0.1], 1, true), false);
  // not measured again: back to the floors
  rule.set(null, null);
  assert.equal(rule.shareAt(0.1), 0.04);
  assert.equal(rule.shareAt(0.1, true), 0.02);
});

test('what a guide note leaves is measured from the count-in: the most seen, never less later than earlier', () => {
  const win = 0.043;
  const from = win + 0.035;
  const at = (k, left, removed, up = 0) => ({ since: from + (k + 0.5) * SHARE_STEP, left, removed, up });
  const ambient = 0.001;
  const got = leftoverShares(
    [
      { since: 0.05, left: 0.5, removed: 0.2 }, // the click is still in this one: not looked at
      at(0, 0.01, 0.2),
      at(0, 0.006, 0.2),
      at(1, 0.004, 0.1),
      at(3, 0.02, 0.05),
      at(4, 0.0011, 0.004), // too little of the note left to measure against
      at(5, 0.002, 0.02),
    ],
    win,
    ambient,
  );
  assert.equal(got.from, from);
  assert.equal(got.step, SHARE_STEP);
  assert.equal(got.list.length, 6);
  const near = (a, b) => Math.abs(a - b) < 1e-3;
  assert.ok(near(got.list[0], Math.sqrt(0.01 ** 2 - ambient ** 2) / 0.2), 'the most that was seen in a step, less the noise');
  assert.ok(near(got.list[1], got.list[0]), 'never less than it was earlier');
  assert.ok(near(got.list[2], got.list[3]), 'a step that no analysis fell into takes the more of what was seen on either side of it');
  assert.ok(near(got.list[4], got.list[3]), 'one that was looked at with too little of the note left to measure against: what came before');
  assert.ok(near(got.list[3], Math.sqrt(0.02 ** 2 - ambient ** 2) / 0.05));
  assert.ok(near(got.list[5], got.list[3]));
  // the part above the tones is measured the same way from its own figure
  const up = leftoverShares([at(0, 0.01, 0.2, 0.003), at(1, 0.01, 0.1, 0.0005)], win, ambient, { key: 'up' });
  assert.ok(near(up.list[0], Math.sqrt(0.003 ** 2 - ambient ** 2) / 0.2));
  assert.ok(near(up.list[1], up.list[0]), 'under the noise counts as nothing');
  // nothing to go by
  assert.equal(leftoverShares([], win, ambient), null);
  assert.equal(leftoverShares([{ since: 0.05, left: 0.1, removed: 0.2 }], win, ambient), null);
  // a step at the very start that nothing fell into takes the first figure there is
  const late = leftoverShares([at(2, 0.01, 0.1)], win, ambient);
  assert.ok(near(late.list[0], late.list[2]) && late.list[2] > 0.09);
});

test('a note too faint to measure against is measured against all the same where what it left would count as playing', () => {
  const win = 0.043;
  const from = win + CLICK_LEAD;
  const at = (removed, left) => [{ since: from + 0.5 * SHARE_STEP, left, removed, up: left }];
  const ambient = 0.0015;
  const loud = 0.0036; // six tenths of what a sound needs in such a room
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  for (const key of ['left', 'up']) {
    const clear = key === 'up' ? UPPER_CLEAR : undefined;
    const enough = (key === 'up' ? UPPER_CLEAR : 8) * ambient;
    const got = (removed, left, opts = { loud }) => leftoverShares(at(removed, left), win, ambient, { key, clear, ...opts });
    const faint = enough * 0.8;
    // nothing left of it but the noise of the room: the noise is not taken for what the note left
    assert.equal(got(faint, 0.002), null, key);
    // half of it left (a microphone that cut it off flat, say), and that would pass for playing
    assert.ok(near(got(faint, faint / 2).list[0], Math.sqrt((faint / 2) ** 2 - ambient ** 2) / faint), key);
    // (not unless it is asked for)
    assert.equal(got(faint, faint / 2, {}), null, key);
    // a little left, more than the noise but too little to pass for playing: not measured against
    assert.equal(got(faint, 0.003), null, key);
    // more left than there was of the note: that is not the note's, and is not measured against
    assert.equal(got(0.004, 0.02), null, key);
    // a note that is loud by its own measure is measured against whatever it left
    assert.ok(near(got(enough * 2, 0.002).list[0], Math.sqrt(0.002 ** 2 - ambient ** 2) / (enough * 2)), key);
  }
});

test('the count-in is looked at from where it is told to: sooner where it is not clicked', () => {
  const win = 0.043;
  const ambient = 0.001;
  const samples = [
    { since: win + 0.01, left: 0.06, removed: 0.2 },
    { since: win + 0.05, left: 0.01, removed: 0.1 },
  ];
  const clicked = leftoverShares(samples, win, ambient);
  assert.equal(clicked.from, win + CLICK_LEAD);
  assert.equal(clicked.list.length, 1);
  assert.ok(Math.abs(clicked.list[0] - 0.0995) < 1e-3, 'what a click may be part of is not looked at');
  const plain = leftoverShares(samples, win, ambient, { lead: 0.006 });
  assert.equal(plain.from, win + 0.006);
  assert.equal(plain.list.length, 3);
  assert.ok(Math.abs(plain.list[0] - 0.3) < 1e-3, 'the first moments of a note are');
  assert.ok(Math.abs(plain.list[2] - 0.0995) < 1e-3, 'what the loud beginning leaves is not held against the rest of the note, where that was seen');
  assert.ok(Math.abs(plain.list[1] - plain.list[0]) < 1e-9, 'a step that no analysis fell into takes the more of what was seen on either side of it: here the beginning');
  // the same step, looked at, with too little of the note in it to measure against: that is
  // not a step nobody saw, and the beginning is not held against it
  const faint = leftoverShares([samples[0], { since: win + 0.03, left: 0.0012, removed: 0.004 }, samples[1]], win, ambient, { lead: 0.006 });
  assert.deepEqual(Array.from(faint.list, (v) => Math.round(v * 1e4) / 1e4), [0.3, 0.0995, 0.0995]);
  // seen in its beginning only: nothing was seen of the rest of the note, which is taken to
  // be no better
  const only = leftoverShares(samples.slice(0, 1), win, ambient, { lead: 0.006 });
  assert.deepEqual(Array.from(only.list, (v) => Math.round(v * 1e4) / 1e4), [0.3, 0.3]);
  // nothing fell into the beginning: it takes what the step after it holds
  const later = leftoverShares(samples.slice(1), win, ambient, { lead: 0.006 });
  assert.deepEqual(Array.from(later.list, (v) => Math.round(v * 1e4) / 1e4), [0.0995, 0.0995, 0.0995]);
  // past the beginning a step is never less than the one before, as with a clicked count-in
  const more = leftoverShares([...samples, { since: win + 0.07, left: 0.002, removed: 0.1 }, { since: win + 0.09, left: 0.03, removed: 0.1 }], win, ambient, { lead: 0.006 });
  assert.equal(more.list.length, 5);
  assert.ok(Math.abs(more.list[3] - more.list[2]) < 1e-9 && more.list[4] > 0.29, `${Array.from(more.list)}`);
});

test('the count-in\'s first look at a guide note: the soonest after the note that an analysis fell', () => {
  const win = 0.043;
  const samples = [
    { since: 0.02, left: 0.3, removed: 0.2 }, // the note has not filled the window yet
    { since: win + 0.024, left: 0.01, removed: 0.2 },
    { since: win + 0.057, left: 0.01, removed: 0.1 },
    { since: win + 0.0245, left: 0.01, removed: 0.2 }, // another count-in note, looked at at nearly the same moment
  ];
  assert.equal(firstLook(samples, win + 0.006), win + 0.024);
  assert.equal(firstLook(samples, win + 0.035), win + 0.057, 'a clicked count-in is not looked at until the click has died away');
  assert.equal(firstLook(samples.slice(0, 1), win + 0.006), Infinity, 'never looked');
  assert.equal(firstLook([], win), Infinity);
  // and a rule that was never given a look lets nothing through
  const rule = new NotchRule();
  rule.set(null, null, firstLook([], win));
  const reading = { freq: 440, rms: 0.05, clarity: 0.95, even: 0.9, crest: 1.6, by: new Float32Array([0.1, 0, 0]) };
  assert.equal(rule.ok(reading, 0.0045, [0.5], 1), false);
  assert.equal(rule.ok(reading, 0.0045, [0.5], 1, true), false);
  assert.ok(LOOK_SLACK > 0 && LOOK_SLACK <= 0.002, 'the slack is far less than the time between two pictures');
});

test('no reading is taken sooner after a guide note than the count-in looked at one', () => {
  const rule = new NotchRule();
  const reading = { freq: 440, rms: 0.05, clarity: 0.95, even: 0.9, crest: 1.6, by: new Float32Array([0.1, 0, 0]) };
  rule.set(null, null, 0.078);
  assert.equal(rule.ok(reading, 0.0045, [0.06], 1), false, 'the whole sound');
  assert.equal(rule.ok(reading, 0.0045, [0.06], 1, true), false, 'the part above the tones');
  assert.equal(rule.ok(reading, 0.0045, [0.078], 1), true);
  assert.equal(rule.ok(reading, 0.0045, [0.3, 0.06], 2), false, 'any one note too fresh is enough');
  rule.set(null, null);
  assert.equal(rule.ok(reading, 0.0045, [0.06], 1), true, 'a count-in looked at from the start holds nothing back');
});

// ---- which guide notes are in the window ----------------------------------------------

// The echo as measured: heard `delay` after a note is scheduled, dying away by half every 30 ms.
const echo = { delay: 0.06, peak: 0.2, after: (since) => (since < 0.06 ? 0 : 0.2 * Math.pow(0.5, (since - 0.06) / 0.03)) };
const room3 = () => ({ n: 0, midi: [0, 0, 0], since: [0, 0, 0], settled: true, crowded: false });

test('the guide notes in the window: none before it is heard, unsettled while its beginning is in the window', () => {
  const notes = [{ t: 10, midi: 64, top: 0.2 }];
  const out = room3();
  // not heard yet (scheduled, but still on its way round)
  sounding(notes, echo, 10.02, WIN, 0.001, out);
  assert.equal(out.n, 0);
  assert.equal(out.settled, true);
  // it may be heard a little sooner than it was measured to be
  sounding(notes, echo, 10.04, WIN, 0.001, out);
  assert.equal(out.n, 1);
  assert.equal(out.settled, false);
  // its beginning is in the window
  sounding(notes, echo, 10.06 + WIN, WIN, 0.001, out);
  assert.equal(out.settled, false, 'the beginning itself takes a moment');
  // and out of it
  sounding(notes, echo, 10.06 + WIN + 0.007, WIN, 0.001, out);
  assert.equal(out.n, 1);
  assert.equal(out.settled, true);
  assert.equal(out.midi[0], 64);
  assert.ok(Math.abs(out.since[0] - (WIN + 0.007)) < 1e-9, 'how long ago it was heard');
});

test('the guide notes in the window: old ones go once they have died away, a louder one later', () => {
  const out = room3();
  const cut = 0.001;
  // 0.2 → 0.001 takes 7.6 halvings: 0.23 s after it was heard; the window began 43 ms before now
  const quiet = [{ t: 10, midi: 64, top: 0.2 }];
  sounding(quiet, echo, 10.06 + 0.2 + WIN, WIN, cut, out);
  assert.equal(out.n, 1, 'still in the window');
  sounding(quiet, echo, 10.06 + 0.26 + WIN, WIN, cut, out);
  assert.equal(out.n, 0, 'died away');
  // the same note come back four times as loud is kept two halvings longer
  const loud = [{ t: 10, midi: 64, top: 0.8 }];
  sounding(loud, echo, 10.06 + 0.26 + WIN, WIN, cut, out);
  assert.equal(out.n, 1);
  sounding(loud, echo, 10.06 + 0.32 + WIN, WIN, cut, out);
  assert.equal(out.n, 0);
});

test('the guide notes in the window: newest first, each pitch once, and it says when there are too many', () => {
  const out = room3();
  const notes = [
    { t: 9.7, midi: 60, top: 0.2 },
    { t: 9.8, midi: 62, top: 0.2 },
    { t: 9.9, midi: 60, top: 0.2 },
    { t: 10, midi: 64, top: 0.2 },
  ];
  sounding(notes, echo, 10.06 + WIN + 0.01, WIN, 1e-9, out);
  assert.equal(out.n, 3);
  assert.deepEqual(out.midi, [64, 60, 62]);
  assert.equal(out.crowded, false, 'the same pitch twice is one note to take out');
  assert.ok(Math.abs(out.since[1] - (0.1 + WIN + 0.01)) < 1e-9, 'the time since it was last heard');
  notes.unshift({ t: 9.6, midi: 67, top: 0.2 });
  sounding(notes, echo, 10.06 + WIN + 0.01, WIN, 1e-9, out);
  assert.equal(out.n, 3);
  assert.equal(out.crowded, true);
});
