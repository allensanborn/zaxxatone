// Feedback from the ship itself: how hard the engines burn and how many sparks they
// throw, from how close the pitch being played is to the note that is due.
//
// Pure module (no DOM): the renderer draws what this keeps. Covered by tests/fx.test.mjs.

export const SPARK_COLORS = ['#ff2440', '#1fff76', '#ffd21c']; // Christmas red, green, gold
export const SPARK_RATE = 90; // sparks a second with the engines at full burn
export const EMBER = 0; // a round spark
export const STAR = 1; // a four-pointed one that twinkles

// How hard the engines burn (0..1) for a pitch `cents` away from the target, where the
// player's tolerance is `tol` cents. Full burn in the middle of the tolerance band, about
// half at its edge, a glimmer once far off: any sound at all keeps the engines alight.
export function pitchGlow(cents, tol) {
  const x = Math.abs(cents) / (tol > 0 ? tol : 45);
  if (!(x >= 0)) return 0;
  if (x <= 0.2) return 1;
  if (x <= 1) return 1 - 0.45 * ((x - 0.2) / 0.8);
  if (x <= 2) return 0.55 - 0.35 * (x - 1);
  if (x <= 4) return 0.2 - 0.07 * (x - 2);
  return 0.06;
}

// Sparks a second for a burn level. Steeper than the level itself, so "nearly" throws
// visibly fewer than "on it", and a far-off note only the odd one.
export function sparkRate(level) {
  return level > 0.02 ? SPARK_RATE * Math.pow(Math.min(level, 1), 1.7) : 0;
}

export class Sparks {
  constructor(max = 240, seed = 1225) {
    this.max = max;
    this.n = 0; // sparks alive
    this.emitted = 0; // sparks ever thrown
    this.x = new Float32Array(max); // screen px
    this.y = new Float32Array(max);
    this.vx = new Float32Array(max); // px/s, relative to the world sliding past
    this.vy = new Float32Array(max);
    this.age = new Float32Array(max); // seconds
    this.life = new Float32Array(max);
    this.size = new Float32Array(max); // px
    this.phase = new Float32Array(max); // where in its twinkle a spark starts
    this.kind = new Uint8Array(max); // EMBER or STAR
    this.color = new Uint8Array(max); // index into SPARK_COLORS
    this._acc = 0;
    this._turn = 0;
    this._seed = seed >>> 0;
  }

  // Seeded, so a run looks the same every time and the tests can count on it.
  _rand() {
    let t = (this._seed = (this._seed + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  clear() {
    this.n = 0;
    this._acc = 0;
  }

  add(x, y, vx, vy, life, size, kind, color) {
    if (this.n >= this.max) return false;
    const i = this.n++;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.age[i] = 0;
    this.life[i] = life;
    this.size[i] = size;
    this.phase[i] = this._rand() * 6.283;
    this.kind[i] = kind;
    this.color[i] = color;
    this.emitted++;
    return true;
  }

  _drop(i) {
    const j = --this.n;
    if (i === j) return;
    this.x[i] = this.x[j];
    this.y[i] = this.y[j];
    this.vx[i] = this.vx[j];
    this.vy[i] = this.vy[j];
    this.age[i] = this.age[j];
    this.life[i] = this.life[j];
    this.size[i] = this.size[j];
    this.phase[i] = this.phase[j];
    this.kind[i] = this.kind[j];
    this.color[i] = this.color[j];
  }

  // Move every spark on by dt seconds, then let the engines throw new ones.
  //   e.level     0..1, how hard the engines burn
  //   e.nozzles   [x0, y0, x1, y1, …]: where sparks leave the ship, screen px
  //   e.bx, e.by  unit vector pointing behind the ship on screen
  //   e.drift     px/s the world slides past the ship, along that vector
  //   e.unit      px that sizes and speeds scale with
  //   e.reach     px: how long the engine flames are; sparks fly off along them
  //   e.rate      share of the usual number of sparks (1 unless motion is to be kept down)
  step(dt, e) {
    if (!(dt > 0)) return;
    const { bx, by, unit } = e;
    const dvx = bx * (e.drift || 0);
    const dvy = by * (e.drift || 0);
    const keep = Math.exp(-dt / 0.45); // a spark slows down in the air it was thrown into
    let i = 0;
    while (i < this.n) {
      const age = this.age[i] + dt;
      if (age >= this.life[i]) {
        this._drop(i);
        continue;
      }
      this.age[i] = age;
      this.x[i] += (dvx + this.vx[i]) * dt;
      this.y[i] += (dvy + this.vy[i]) * dt;
      this.vx[i] *= keep;
      this.vy[i] *= keep;
      i++;
    }

    const count = e.nozzles.length >> 1;
    if (!count) return;
    this._acc += sparkRate(e.level) * (e.rate ?? 1) * dt;
    while (this._acc >= 1) {
      this._acc -= 1;
      const k = this._turn++ % count;
      const star = this._rand() < 0.22;
      const speed = unit * (0.35 + 0.95 * this._rand());
      const ang = (this._rand() - 0.5) * 0.95; // a cone about 27° either side
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      const vx = (bx * c - by * s) * speed;
      const vy = (bx * s + by * c) * speed;
      const across = (this._rand() - 0.5) * unit * 0.05;
      const along = (e.reach || 0) * (0.3 + 0.6 * this._rand());
      const head = this._rand() * dt; // thrown part-way through the frame, not all at its end
      const x = e.nozzles[k * 2] + bx * along - by * across + (dvx + vx) * head;
      const y = e.nozzles[k * 2 + 1] + by * along + bx * across + (dvy + vy) * head;
      const life = (star ? 0.7 : 0.45) + this._rand() * 0.7;
      const big = this._rand();
      const size = unit * (star ? 0.032 + 0.03 * big : 0.013 + 0.027 * big * big); // mostly small, the odd big one
      // colours take turns, so all three are in the air even when sparks are few
      this.add(x, y, vx, vy, life, size, star ? STAR : EMBER, this._turn % 3);
    }
  }

  // A ring of sparks, for the moment the pitch locks on.
  burst(x, y, count, unit) {
    for (let k = 0; k < count; k++) {
      const a = ((k + this._rand()) / count) * Math.PI * 2;
      const speed = unit * (0.75 + 0.7 * this._rand());
      this.add(x, y, Math.cos(a) * speed, Math.sin(a) * speed, 0.42 + 0.38 * this._rand(), unit * (0.03 + 0.028 * this._rand()), k % 2 ? EMBER : STAR, k % 3);
    }
  }
}
