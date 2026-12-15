import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pitchGlow, sparkRate, Sparks, SPARK_COLORS, SPARK_RATE, EMBER, STAR } from '../src/fx.js';

// The engines of a ship at (500, 300), pointing down and to the left as on screen.
const ENGINES = { level: 1, nozzles: [470, 310, 490, 330], bx: -0.894, by: 0.447, drift: 120, unit: 150 };

function run(sparks, seconds, e, dt = 1 / 60) {
  for (let t = 0; t < seconds - 1e-9; t += dt) sparks.step(dt, e);
}

test('the engines burn hardest dead on the note and never brighter further away', () => {
  assert.equal(pitchGlow(0, 45), 1);
  assert.equal(pitchGlow(5, 45), 1);
  let last = 2;
  for (let c = 0; c <= 400; c += 1) {
    const g = pitchGlow(c, 45);
    assert.ok(g <= last + 1e-12, `brighter at ${c} cents than at ${c - 1}`);
    assert.ok(g > 0 && g <= 1);
    last = g;
  }
  // no sudden jumps either: a slide into the note brightens steadily
  for (let c = 0; c < 400; c += 1) assert.ok(pitchGlow(c, 45) - pitchGlow(c + 1, 45) < 0.02, `jump at ${c} cents`);
});

test('flat and sharp glow alike', () => {
  for (const c of [3, 20, 45, 60, 90, 200]) assert.equal(pitchGlow(-c, 45), pitchGlow(c, 45));
});

test('the levels line up with what the game calls in tune, close and off', () => {
  const edge = pitchGlow(45, 45); // the edge of "in tune"
  assert.ok(Math.abs(edge - 0.55) < 1e-9);
  assert.ok(pitchGlow(30, 45) > 0.7, 'well inside the band is bright');
  assert.ok(Math.abs(pitchGlow(90, 45) - 0.2) < 1e-9, 'the edge of "close" is dim');
  assert.ok(pitchGlow(300, 45) <= 0.07, 'three semitones off is a glimmer');
  assert.ok(pitchGlow(300, 45) > 0, 'but any sound keeps the engines alight');
});

test('the glow follows the tolerance the player chose', () => {
  assert.ok(pitchGlow(30, 25) < pitchGlow(30, 45), 'the same 30 cents is dimmer at Strict');
  assert.ok(pitchGlow(30, 45) < pitchGlow(30, 70), 'and brighter at Relaxed');
  assert.equal(pitchGlow(25, 25), pitchGlow(70, 70));
  assert.equal(pitchGlow(10, 0), pitchGlow(10, 45), 'a missing tolerance falls back to Standard');
  assert.equal(pitchGlow(NaN, 45), 0);
});

test('more on pitch means more sparks, and silence means none', () => {
  assert.equal(sparkRate(0), 0);
  assert.equal(sparkRate(1), SPARK_RATE);
  let last = -1;
  for (let l = 0; l <= 1.0001; l += 0.05) {
    const r = sparkRate(l);
    assert.ok(r >= last);
    last = r;
  }
  assert.ok(sparkRate(pitchGlow(45, 45)) < SPARK_RATE * 0.4, 'the edge of the band throws well under half');
  assert.ok(sparkRate(pitchGlow(300, 45)) < 1.5, 'far off: about one a second');
});

test('a second of full burn throws about ninety sparks', () => {
  const s = new Sparks(1000);
  run(s, 1, ENGINES);
  assert.ok(Math.abs(s.emitted - SPARK_RATE) <= 2, `${s.emitted} thrown`);
});

test('the number alive settles in step with the level', () => {
  const alive = (level) => {
    const s = new Sparks(1000);
    run(s, 4, { ...ENGINES, level });
    return s.n;
  };
  const on = alive(1);
  const edge = alive(pitchGlow(45, 45));
  const near = alive(pitchGlow(90, 45));
  const off = alive(pitchGlow(300, 45));
  assert.ok(on >= 55 && on <= 110, `${on} alive at full burn`);
  assert.ok(edge < on * 0.5 && edge > near, `${edge} at the edge of the band`);
  assert.ok(near < on * 0.15 && near >= off, `${near} when only close`);
  assert.ok(off <= 3, `${off} when far off`);
  assert.equal(alive(0), 0);
});

test('sparks never outnumber the pool, and the pool empties when the engines stop', () => {
  const s = new Sparks(40);
  run(s, 3, ENGINES);
  assert.equal(s.n, 40);
  run(s, 2.5, { ...ENGINES, level: 0 });
  assert.equal(s.n, 0);
  s.burst(100, 100, 500, 150);
  assert.equal(s.n, 40);
  s.clear();
  assert.equal(s.n, 0);
});

test('sparks leave from the engines and trail away behind the ship', () => {
  const s = new Sparks(400);
  s.step(1 / 60, ENGINES);
  s.step(1 / 60, ENGINES);
  for (let i = 0; i < s.n; i++) {
    const d0 = Math.hypot(s.x[i] - 470, s.y[i] - 310);
    const d1 = Math.hypot(s.x[i] - 490, s.y[i] - 330);
    assert.ok(Math.min(d0, d1) < 20, 'a new spark is at one of the two engines');
  }
  run(s, 2, ENGINES);
  let behind = 0;
  for (let i = 0; i < s.n; i++) {
    // "behind" is along (bx, by) from the engines
    const along = (s.x[i] - 480) * ENGINES.bx + (s.y[i] - 320) * ENGINES.by;
    if (along > -5) behind++;
    assert.ok(s.age[i] < s.life[i]);
    assert.ok(Number.isFinite(s.x[i]) && Number.isFinite(s.y[i]));
  }
  assert.equal(behind, s.n);
});

test('all three colours and both shapes turn up, in fair shares', () => {
  const s = new Sparks(5000);
  run(s, 0.4, { ...ENGINES, level: 1 }, 1 / 240);
  const byColor = [0, 0, 0];
  let stars = 0;
  for (let i = 0; i < s.n; i++) {
    byColor[s.color[i]]++;
    if (s.kind[i] === STAR) stars++;
    else assert.equal(s.kind[i], EMBER);
  }
  assert.equal(SPARK_COLORS.length, 3);
  assert.ok(Math.max(...byColor) - Math.min(...byColor) <= 1, `colour shares ${byColor.join('/')}`);
  assert.ok(stars > 0 && stars < s.n * 0.45, `${stars} stars of ${s.n}`);
  // even a far-off note, with a spark a second, shows all three within a few seconds
  const few = new Sparks(50);
  const seen = new Set();
  for (let t = 0; t < 5; t += 1 / 60) {
    few.step(1 / 60, { ...ENGINES, level: pitchGlow(300, 45) });
    for (let i = 0; i < few.n; i++) seen.add(few.color[i]);
  }
  assert.equal(seen.size, 3);
});

test('a paused game leaves the sparks where they are', () => {
  const s = new Sparks(400);
  run(s, 1, ENGINES);
  const before = { n: s.n, x: s.x[3], age: s.age[3], emitted: s.emitted };
  for (let k = 0; k < 30; k++) s.step(0, ENGINES);
  assert.deepEqual({ n: s.n, x: s.x[3], age: s.age[3], emitted: s.emitted }, before);
});

test('fewer sparks when motion is to be kept down', () => {
  const full = new Sparks(1000);
  const calm = new Sparks(1000);
  run(full, 2, ENGINES);
  run(calm, 2, { ...ENGINES, rate: 0.35 });
  assert.ok(calm.emitted < full.emitted * 0.4 && calm.emitted > full.emitted * 0.3);
});

test('the same run throws the same sparks', () => {
  const a = new Sparks(400);
  const b = new Sparks(400);
  run(a, 1.5, ENGINES);
  run(b, 1.5, ENGINES);
  assert.equal(a.n, b.n);
  assert.deepEqual(Array.from(a.x.subarray(0, a.n)), Array.from(b.x.subarray(0, b.n)));
});

test('a burst is a ring of sparks flying outwards', () => {
  const s = new Sparks(400);
  s.burst(200, 200, 12, 150);
  assert.equal(s.n, 12);
  const quads = new Set();
  for (let i = 0; i < s.n; i++) quads.add(`${Math.sign(s.vx[i])}/${Math.sign(s.vy[i])}`);
  assert.equal(quads.size, 4, 'in every direction');
  s.step(0.1, { ...ENGINES, level: 0, drift: 0 });
  for (let i = 0; i < s.n; i++) assert.ok(Math.hypot(s.x[i] - 200, s.y[i] - 200) > 5);
});
