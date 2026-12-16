import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SmoothClock } from '../src/clock.js';

// An audio clock as a page sees it: it stands `start` seconds ahead of the wall clock and moves
// on in blocks of `block` seconds (plus whatever `stall` says the sound stood still for).
function stepped(block, start = 5, stall = () => 0) {
  return (wall) => start + Math.floor((wall - stall(wall)) / block) * block;
}

// Read the clock once per picture and return how far each reading moved on.
function steps(clock, audio, { fps = 60, seconds = 3, jitter = () => 0, from = 100 } = {}) {
  const out = [];
  let last = null;
  for (let i = 0; i < seconds * fps; i++) {
    const wall = from + i / fps + jitter(i);
    const t = clock.read(audio(wall), wall);
    if (last !== null) out.push({ wall, t, step: t - last });
    last = t;
  }
  return out;
}

const spread = (list) => Math.max(...list) - Math.min(...list);

test('a clock that moves in blocks is read as an even one', () => {
  for (const block of [0.00267, 0.01, 0.0213, 0.04]) {
    const clock = new SmoothClock();
    const run = steps(clock, stepped(block)).slice(60); // after it has settled
    const sizes = run.map((r) => r.step);
    assert.ok(spread(sizes) < 0.0012, `blocks of ${block * 1000} ms: steps differ by ${(spread(sizes) * 1000).toFixed(2)} ms`);
    // and it tells the right time: never behind the audio clock, never a block ahead of it
    for (const r of run) {
      const truth = 5 + r.wall;
      assert.ok(r.t <= truth + 1e-6 && r.t > truth - block - 0.002, `off by ${((r.t - truth) * 1000).toFixed(2)} ms`);
    }
  }
});

test('the raw readings of the same clock are uneven: that is what is being fixed', () => {
  const audio = stepped(0.01);
  const raw = [];
  for (let i = 1; i < 120; i++) raw.push(audio(100 + i / 60) - audio(100 + (i - 1) / 60));
  assert.ok(spread(raw) > 0.008);
});

test('time never runs backwards', () => {
  const clock = new SmoothClock();
  const run = steps(clock, stepped(0.0213), { jitter: (i) => ((i * 7919) % 13) / 4000 });
  for (const r of run) assert.ok(r.step >= 0, `stepped back by ${r.step}`);
});

test('a short stall of the sound is taken up gently, not in one jump', () => {
  const clock = new SmoothClock();
  // the sound stands still for 50 ms, one second in
  const audio = stepped(0.01, 5, (wall) => (wall > 101 ? 0.05 : 0));
  const run = steps(clock, audio, { seconds: 5 });
  const sizes = run.map((r) => r.step);
  assert.ok(Math.min(...sizes) > 0.012 && Math.max(...sizes) < 0.019, `steps from ${Math.min(...sizes)} to ${Math.max(...sizes)}`);
  const end = run.at(-1);
  assert.ok(Math.abs(end.t - (5 + end.wall - 0.05)) < 0.012, 'and ends up in step with the sound again');
  assert.equal(clock.snaps, 0);
});

test('a long stall stops the clock, and it is set afresh when the sound comes back', () => {
  const clock = new SmoothClock();
  const audio = stepped(0.01, 5, (wall) => (wall > 101.5 ? 0.4 : wall > 101 ? wall - 101 : 0)); // stands still for 0.4 s
  const run = steps(clock, audio, { seconds: 4 });
  for (const r of run) assert.ok(r.step >= 0);
  const during = run.filter((r) => r.wall > 101.1 && r.wall < 101.4);
  assert.ok(during.every((r) => r.step < 1e-9), 'the song stands still with the sound');
  const end = run.at(-1);
  assert.ok(Math.abs(end.t - (5 + end.wall - 0.4)) < 0.012);
  assert.ok(clock.snaps >= 1);
});

test('after a pause the clock starts from the audio clock again', () => {
  const clock = new SmoothClock();
  steps(clock, stepped(0.01), { seconds: 1 });
  const paused = clock.hold(6.0); // suspended: the audio clock stands at 6.0
  assert.ok(paused >= 6.0 && paused < 6.02);
  // thirty seconds later on the wall clock the sound runs again, from where it stood
  const run = steps(clock, stepped(0.01, 6.0 - 131), { from: 131, seconds: 1 });
  assert.ok(run[0].t < 6.1, `went on from ${run[0].t}`);
  for (const r of run) assert.ok(r.step >= 0 && r.step < 0.03);
});

test('two readers in one picture, one a little behind the other, do not upset it', () => {
  const clock = new SmoothClock();
  const audio = stepped(0.01);
  let last = 0;
  for (let i = 0; i < 180; i++) {
    const frame = 100 + i / 60;
    const a = clock.read(audio(frame + 0.004), frame + 0.004); // the present
    const b = clock.read(audio(frame + 0.004), frame); // the time of the picture, a little earlier
    assert.ok(b >= a && a >= last);
    last = b;
  }
  assert.equal(clock.snaps, 0);
});
