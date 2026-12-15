// Drawing. Canvas 2D, 2:1 dimetric ("isometric") projection.
//
// World axes: x along the runway (flight direction, up and to the right on
// screen), y across it (down and to the right), z straight up in pixels.
// The ship never moves sideways on screen: the world scrolls past it and the
// ship only rises and falls with the pitch being played.
//
// Everything is drawn in device pixels so sprites blit 1:1.

import { RUNWAY_HALF, BACK_EDGE, FRONT_EDGE, World, rand } from './world.js';
import { midiToName } from './pitch.js';
import { ST_NONE, ST_SILENT, ST_IN, ST_NEAR, ST_OFF } from './scoring.js';
import { countInBeats, isDownbeat } from './audio.js';
import { pitchGlow, Sparks, SPARK_COLORS, STAR } from './fx.js';
import { STRIP_MAX_SEMI, stripRange, stripFit, stripMarks, stripSpot, stripPitch } from './strip.js';

export const COLORS = {
  in: '#5cf2a4',
  near: '#ffc857',
  off: '#ff6b6b',
  idle: '#a8c8ff',
};

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// "Behind the ship" on screen: back down the runway.
const BACK_X = -0.894;
const BACK_Y = 0.447;
// The two engine nozzles of the ship sprite, from its centre, in sprite widths.
const NOZZLES = [
  [-0.413, 0.072],
  [-0.172, 0.191],
];
const EMBER_REACH = 2.9; // an ember's picture is this many times its bright core across
const STAR_REACH = 2; // and a star's points reach this far

function stateColor(st) {
  return st === ST_IN ? COLORS.in : st === ST_NEAR ? COLORS.near : st === ST_OFF ? COLORS.off : COLORS.idle;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export class Renderer {
  constructor(canvas, sprites) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.sprites = sprites;
    this.world = new World(7);
    this.anchorLeft = false;
    this.insets = { top: 0, bottom: 0, left: 0, right: 0 }; // CSS pixels kept clear: the HUD's, and the screen's own edges
    this.stripSide = 'left'; // the edge of the screen the pitch strip stands at
    this.song = undefined;
    this.tol = 45;
    this.minMidi = 60;
    this.maxMidi = 72;
    this.pitches = [];
    this.flakes = [];
    this.needle = 0;
    this.shipZ = null;
    this.tilt = 0;
    // feedback from the ship itself (see fx.js)
    this.sparks = new Sparks();
    this.glow = 0; // 0..1, how hard the engines burn right now
    this.bursts = 0; // lock-on bursts so far
    this.nozzles = [0, 0, 0, 0];
    this._fxT = -1;
    this._fxClock = 0; // seconds of flame, standing still while the game is paused
    this._armed = true;
    this._burstT = -10;
    const calm = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    this.calm = !!(calm && calm.matches); // fewer sparks, no flicker
    if (calm && calm.addEventListener) calm.addEventListener('change', (ev) => (this.calm = ev.matches));
    this.backList = [];
    this.frontList = [];
    this.W = 0;
    this.H = 0;
    this.resize();
  }

  // Call when the canvas' CSS size (or the device pixel ratio) may have changed.
  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(200, this.canvas.clientWidth || window.innerWidth);
    const cssH = Math.max(200, this.canvas.clientHeight || window.innerHeight);
    const W = Math.round(cssW * dpr);
    const H = Math.round(cssH * dpr);
    const layout = [this.anchorLeft, this.stripSide, this.insets.top, this.insets.bottom, this.insets.left || 0, this.insets.right || 0].join('/');
    if (W === this.W && H === this.H && dpr === this.dpr && this._layout === layout) return false;
    this.W = W;
    this.H = H;
    this.dpr = dpr;
    this._layout = layout;
    this.canvas.width = W;
    this.canvas.height = H;

    const portrait = cssH > cssW * 1.1;
    const twCss = clamp(Math.min(cssW, cssH * 1.5) / 10.5, 52, 112);
    this.tw = Math.round((twCss * dpr) / 4) * 4; // multiple of 4: half and quarter tiles land on whole pixels
    this.hw = this.tw / 2;
    this.qh = this.tw / 4;
    this.cx = Math.round(W * (this.anchorLeft ? 0.32 : 0.5));
    this.cy = Math.round(H * (portrait ? 0.66 : 0.72));
    this.top = Math.round((this.insets.top + 58) * dpr);
    this.bottom = Math.round((this.insets.bottom + 8) * dpr);
    // the ship is the hero: never smaller than a comfortable thumb-width on a phone
    this.shipW = clamp(this.tw * 1.25, 84 * this.dpr, this.tw * 1.9);
    this.su = this.shipW / 0.752; // "ship unit": sizes of the things drawn around the ship
    this.sprites.resize(this.tw, this.shipW);
    this._makeSky();
    this._makeSnow();
    if (!this.fx) this._makeFx();
    this.sparks.clear();
    this._scale();
    return true;
  }

  setSong(song, tolCents) {
    this.song = song;
    this.tol = tolCents || 45;
    if (song) {
      this.minMidi = song.minMidi;
      this.maxMidi = song.maxMidi;
      this.pitches = [...new Set(song.notes.map((n) => n.midi))].sort((a, b) => a - b);
    } else {
      this.minMidi = 60;
      this.maxMidi = 72;
      this.pitches = [];
    }
    this.shipZ = null;
    this.sparks.clear();
    this.glow = 0;
    this._armed = true;
    this._scale();
  }

  // Vertical scale: pixels per semitone, and how far ahead the player can see.
  _scale() {
    const { tw, hw, qh, W, cx, cy, top, dpr } = this;
    const range = Math.max(5, this.maxMidi - this.minMidi);
    this.zLow = Math.round(0.62 * tw);
    const avail = cy - top;
    this.semi = clamp((avail * 0.66 - this.zLow) / (range + 1), 6.5 * dpr, 26 * dpr);
    this.zTop = cy - top - 0.15 * tw;
    const zMid = this.zLow + (range / 2) * this.semi;
    const ahead = Math.min((W - cx) / hw, (cy - zMid - top) / qh);
    this.tpb = clamp(ahead / 4.2, 1.2, 2); // tiles per beat
    this.dxMax = Math.min((W - cx) / hw, cy / qh) + 2;
    this.dxMin = Math.max(-cx / hw, -(this.H - cy + this.zTop) / qh) - 2;
    this._stripLayout();
  }

  zOf(midi) {
    return this.zLow + (midi - this.minMidi) * this.semi;
  }

  // The pitch a pointer at CSS y-coordinate `clientY` (relative to the canvas) stands for.
  midiAt(clientY) {
    const z = this.cy - clientY * this.dpr;
    return this.minMidi + (z - this.zLow) / this.semi;
  }

  X(x, y) {
    return this.cx + (x - this.camX + y) * this.hw;
  }

  Y(x, y, z) {
    return this.cy + (y - (x - this.camX)) * this.qh - z;
  }

  // ---- one-off layers -------------------------------------------------------

  _makeSky() {
    const { W, H, dpr } = this;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#050818');
    grad.addColorStop(0.45, '#0a1634');
    grad.addColorStop(1, '#10304a');
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
    // stars: denser towards the top
    const n = Math.round((W * H) / (dpr * dpr * 2400));
    for (let i = 0; i < n; i++) {
      const u = rand(i, 1, 99);
      const v = rand(i, 2, 99);
      const x = u * W;
      const y = v * v * H * 1.05;
      const r = (0.5 + rand(i, 3, 99) * 0.9) * dpr;
      const a = 0.25 + rand(i, 4, 99) * 0.65;
      const tint = rand(i, 5, 99);
      g.fillStyle = tint < 0.15 ? `rgba(255,214,170,${a})` : tint < 0.35 ? `rgba(170,205,255,${a})` : `rgba(255,255,255,${a})`;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
    // aurora: curtains of light, brightest along their lower edge
    g.save();
    g.globalCompositeOperation = 'lighter';
    const step = Math.max(2, Math.round(2 * dpr));
    const bands = [
      { y: 0.3, amp: 0.045, h: 0.26, k: 1.15, ph: 0.6, a: 0.2, lo: '70,245,170', hi: '120,110,255' },
      { y: 0.2, amp: 0.035, h: 0.2, k: 1.9, ph: 2.4, a: 0.15, lo: '70,215,255', hi: '150,110,255' },
      { y: 0.38, amp: 0.03, h: 0.16, k: 2.6, ph: 4.1, a: 0.1, lo: '110,255,190', hi: '90,150,255' },
    ];
    bands.forEach((b, bi) => {
      for (let x = 0, col = 0; x < W; x += step, col++) {
        const u = x / W;
        const yb = (b.y + Math.sin(u * 6.283 * b.k + b.ph) * b.amp + Math.sin(u * 6.283 * b.k * 2.7 + b.ph * 1.7) * b.amp * 0.3) * H;
        const ray = 0.5 + 0.5 * Math.sin(u * 6.283 * (7 + bi * 3) + b.ph * 3) * Math.sin(u * 6.283 * 2.3 + bi);
        const hgt = b.h * H * (0.5 + 0.5 * ray) * (0.85 + 0.3 * rand(col, bi, 77));
        const a = b.a * (0.45 + 0.55 * ray) * (0.8 + 0.2 * rand(col, bi, 78));
        const gr = g.createLinearGradient(0, yb - hgt, 0, yb + hgt * 0.1);
        gr.addColorStop(0, `rgba(${b.hi},0)`);
        gr.addColorStop(0.5, `rgba(${b.hi},${(a * 0.35).toFixed(3)})`);
        gr.addColorStop(0.9, `rgba(${b.lo},${a.toFixed(3)})`);
        gr.addColorStop(1, `rgba(${b.lo},0)`);
        g.fillStyle = gr;
        g.fillRect(x, yb - hgt, step, hgt * 1.1);
      }
    });
    g.restore();
    this.sky = c;

    // The moon is kept apart so the song list can leave it out (it sat under the text).
    const mr = Math.min(W, H) * 0.045;
    const R = Math.ceil(mr * 4.5);
    const m = document.createElement('canvas');
    m.width = m.height = R * 2;
    const mg = m.getContext('2d');
    const halo = mg.createRadialGradient(R, R, mr * 0.6, R, R, R);
    halo.addColorStop(0, 'rgba(190,215,255,0.28)');
    halo.addColorStop(1, 'rgba(190,215,255,0)');
    mg.fillStyle = halo;
    mg.beginPath();
    mg.arc(R, R, R, 0, Math.PI * 2);
    mg.fill();
    mg.fillStyle = '#eef4ff';
    mg.beginPath();
    mg.arc(R, R, mr, 0, Math.PI * 2);
    mg.fill();
    mg.fillStyle = 'rgba(150,175,215,0.5)';
    for (const [dx, dy, rr] of [
      [-0.3, -0.2, 0.22],
      [0.25, 0.3, 0.16],
      [0.1, -0.45, 0.1],
    ]) {
      mg.beginPath();
      mg.arc(R + dx * mr, R + dy * mr, rr * mr, 0, Math.PI * 2);
      mg.fill();
    }
    this.moon = m;
    this.moonAt = [Math.round(W * 0.16 - R), Math.round(this.top + mr * 2.2 - R)];
  }

  _makeSnow() {
    const { W, H, dpr } = this;
    const n = clamp(Math.round((W * H) / (dpr * dpr * 9000)), 40, 150);
    this.flakes = [];
    for (let i = 0; i < n; i++) {
      this.flakes.push({
        x: rand(i, 1, 5) * W,
        y: rand(i, 2, 5) * H,
        r: (0.7 + rand(i, 3, 5) * 1.6) * dpr,
        v: 14 + rand(i, 4, 5) * 34,
        ph: rand(i, 5, 5) * 6.28,
        depth: 0.35 + rand(i, 6, 5) * 0.65,
      });
    }
    this._snowT = -1;
  }

  // Pictures for the engine flames and the sparks, drawn once. Any size will do: they
  // are soft, and scaled as they are drawn.
  _makeFx() {
    const make = (size, paint) => {
      const c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      paint(c.getContext('2d'), size / 2);
      return c;
    };
    const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const pale = (c, w) => c.map((v) => Math.round(v + (255 - v) * w));
    const css = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
    const radial = (g, r, reach, stops) => {
      const grad = g.createRadialGradient(r, r, 0, r, r, r * reach);
      for (const [at, col] of stops) grad.addColorStop(at, col);
      return grad;
    };
    const blob = (c) =>
      make(64, (g, r) => {
        g.fillStyle = radial(g, r, 1, [
          [0, css(c, 1)],
          [0.3, css(c, 0.72)],
          [0.62, css(c, 0.22)],
          [1, css(c, 0)],
        ]);
        g.fillRect(0, 0, r * 2, r * 2);
      });
    const ember = (c) =>
      make(96, (g, r) => {
        g.fillStyle = radial(g, r, 1, [
          [0, css(pale(c, 0.92), 1)],
          [0.13, css(pale(c, 0.5), 1)],
          [1 / EMBER_REACH, css(c, 1)],
          [0.5, css(c, 0.5)],
          [0.75, css(c, 0.14)],
          [1, css(c, 0)],
        ]);
        g.fillRect(0, 0, r * 2, r * 2);
      });
    const star = (c) =>
      make(128, (g, r) => {
        g.fillStyle = radial(g, r, 0.8, [
          [0, css(c, 0.8)],
          [0.4, css(c, 0.34)],
          [1, css(c, 0)],
        ]);
        g.fillRect(0, 0, r * 2, r * 2);
        g.beginPath();
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI) / 4;
          const d = k % 2 ? r * 0.14 : r * 0.97;
          g.lineTo(r + Math.cos(a) * d, r + Math.sin(a) * d);
        }
        g.closePath();
        g.fillStyle = radial(g, r, 1, [
          [0, '#ffffff'],
          [0.16, css(pale(c, 0.7), 1)],
          [0.5, css(c, 1)],
          [1, css(c, 0.9)],
        ]);
        g.fill();
      });
    this.fx = {
      red: blob([255, 40, 44]),
      gold: blob([255, 206, 62]),
      white: blob([255, 252, 232]),
      warm: blob([255, 188, 84]),
      ember: SPARK_COLORS.map((h) => ember(rgb(h))),
      star: SPARK_COLORS.map((h) => star(rgb(h))),
    };
  }

  // ---- frame ----------------------------------------------------------------

  // f: { time, song, beat, shipMidi, voiced, unsure, cents, frameState, targetIdx, trail,
  //      pops, noteDone(i), state, mode, tolCents, showMeter, tilesPerSec }
  draw(f) {
    const ctx = this.ctx;
    if (f.song !== this.song || (f.tolCents && f.tolCents !== this.tol)) this.setSong(f.song, f.tolCents);
    this.camX = f.beat * this.tpb;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(this.sky, 0, 0);
    if (f.mode !== 'attract') ctx.drawImage(this.moon, this.moonAt[0], this.moonAt[1]);
    this._ground(f);
    this._collect();
    this._scenery(this.backList, f.time);
    this._lamps(-1);
    this._flight(f);
    this._lamps(1);
    this._scenery(this.frontList, f.time);
    this._snow(f);
    if (f.showMeter) {
      this._strip(f);
      this._meter(f);
    }
  }

  _ground(f) {
    const { ctx, tw, hw, qh, dpr } = this;
    const cam = this.camX;
    const xa = cam + this.dxMin - 12;
    const xb = cam + this.dxMax + 12;
    const quad = (x0, y0, x1, y1) => {
      ctx.beginPath();
      ctx.moveTo(this.X(x0, y0), this.Y(x0, y0, 0));
      ctx.lineTo(this.X(x1, y0), this.Y(x1, y0, 0));
      ctx.lineTo(this.X(x1, y1), this.Y(x1, y1, 0));
      ctx.lineTo(this.X(x0, y1), this.Y(x0, y1, 0));
      ctx.closePath();
    };

    // ice cliff under the front edge, fading into the night
    const drop = tw * 1.1;
    const ex = this.X(cam, FRONT_EDGE);
    const ey = this.Y(cam, FRONT_EDGE, 0);
    const cliff = ctx.createLinearGradient(ex, ey, ex + drop * 0.4, ey + drop * 0.8);
    cliff.addColorStop(0, 'rgba(84,110,170,0.96)');
    cliff.addColorStop(0.35, 'rgba(48,72,134,0.7)');
    cliff.addColorStop(1, 'rgba(22,40,92,0)');
    ctx.fillStyle = cliff;
    ctx.beginPath();
    ctx.moveTo(this.X(xa, FRONT_EDGE), this.Y(xa, FRONT_EDGE, 0));
    ctx.lineTo(this.X(xb, FRONT_EDGE), this.Y(xb, FRONT_EDGE, 0));
    ctx.lineTo(this.X(xb, FRONT_EDGE), this.Y(xb, FRONT_EDGE, 0) + drop);
    ctx.lineTo(this.X(xa, FRONT_EDGE), this.Y(xa, FRONT_EDGE, 0) + drop);
    ctx.closePath();
    ctx.fill();

    // snowfield
    const bx = this.X(cam, BACK_EDGE);
    const by = this.Y(cam, BACK_EDGE, 0);
    const span = (FRONT_EDGE - BACK_EDGE) * hw;
    const snow = ctx.createLinearGradient(bx, by, bx + span * 0.4, by + span * 0.8);
    snow.addColorStop(0, '#3d5286');
    snow.addColorStop(0.5, '#51699f');
    snow.addColorStop(1, '#6880b4');
    ctx.fillStyle = snow;
    quad(xa, BACK_EDGE, xb, FRONT_EDGE);
    ctx.fill();

    // drifts: lighter and darker tiles, fixed to the world
    const i0 = Math.floor(cam + this.dxMin - 8);
    const i1 = Math.ceil(cam + this.dxMax + 8);
    for (let pass = 0; pass < 2; pass++) {
      ctx.fillStyle = pass ? 'rgba(10,20,62,0.14)' : 'rgba(255,255,255,0.09)';
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) {
        for (let j = BACK_EDGE; j < FRONT_EDGE; j++) {
          if (j >= -RUNWAY_HALF && j < RUNWAY_HALF) continue;
          const r = rand(i, j, 31);
          if (pass ? r > 0.1 : r < 0.9) continue;
          const x = this.X(i, j);
          const y = this.Y(i, j, 0);
          if (x < -tw * 2 || x > this.W + tw || y < -tw || y > this.H + tw) continue;
          ctx.moveTo(x, y);
          ctx.lineTo(x + hw, y - qh);
          ctx.lineTo(x + tw, y);
          ctx.lineTo(x + hw, y + qh);
          ctx.closePath();
        }
      }
      ctx.fill();
    }

    // tile grid
    ctx.strokeStyle = 'rgba(14,24,66,0.22)';
    ctx.lineWidth = dpr;
    ctx.beginPath();
    for (let j = BACK_EDGE; j <= FRONT_EDGE; j++) {
      ctx.moveTo(this.X(xa, j), this.Y(xa, j, 0));
      ctx.lineTo(this.X(xb, j), this.Y(xb, j, 0));
    }
    for (let i = i0; i <= i1; i++) {
      ctx.moveTo(this.X(i, BACK_EDGE), this.Y(i, BACK_EDGE, 0));
      ctx.lineTo(this.X(i, FRONT_EDGE), this.Y(i, FRONT_EDGE, 0));
    }
    ctx.stroke();

    // bright lip along both edges
    ctx.strokeStyle = 'rgba(190,212,250,0.75)';
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    ctx.moveTo(this.X(xa, FRONT_EDGE), this.Y(xa, FRONT_EDGE, 0));
    ctx.lineTo(this.X(xb, FRONT_EDGE), this.Y(xb, FRONT_EDGE, 0));
    ctx.stroke();

    // runway
    ctx.fillStyle = '#121a35';
    quad(xa, -RUNWAY_HALF, xb, RUNWAY_HALF);
    ctx.fill();
    ctx.strokeStyle = 'rgba(196,216,255,0.5)';
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    for (const y of [-RUNWAY_HALF, RUNWAY_HALF]) {
      ctx.moveTo(this.X(xa, y), this.Y(xa, y, 0));
      ctx.lineTo(this.X(xb, y), this.Y(xb, y, 0));
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(214,228,255,0.16)';
    ctx.lineWidth = dpr;
    ctx.setLineDash([hw * 0.5, hw * 0.5]);
    ctx.lineDashOffset = (cam * hw * 1.118) % hw;
    ctx.beginPath();
    ctx.moveTo(this.X(xa, 0), this.Y(xa, 0, 0));
    ctx.lineTo(this.X(xb, 0), this.Y(xb, 0, 0));
    ctx.stroke();
    ctx.setLineDash([]);

    const song = this.song;
    const tpb = this.tpb;
    if (!song) return;
    const countIn = countInBeats(song);
    const bFrom = Math.max(-countIn, Math.floor((cam + this.dxMin) / tpb));
    const bTo = Math.min(song.totalBeats, Math.ceil((cam + this.dxMax) / tpb));

    // beat marks across the runway; bar lines are stronger
    for (let pass = 0; pass < 2; pass++) {
      ctx.strokeStyle = pass ? 'rgba(232,240,255,0.5)' : 'rgba(232,240,255,0.15)';
      ctx.lineWidth = (pass ? 2 : 1) * dpr;
      ctx.beginPath();
      for (let b = bFrom; b <= bTo; b++) {
        if ((isDownbeat(song, b) ? 1 : 0) !== pass) continue;
        const x = b * tpb;
        ctx.moveTo(this.X(x, -RUNWAY_HALF), this.Y(x, -RUNWAY_HALF, 0));
        ctx.lineTo(this.X(x, RUNWAY_HALF), this.Y(x, RUNWAY_HALF, 0));
      }
      ctx.stroke();
    }

    // start and finish lines (chequered), painted on the ground
    for (const [beat, c1, c2] of [
      [0, 'rgba(240,246,255,0.85)', 'rgba(20,28,52,0.85)'],
      [song.totalBeats, 'rgba(255,215,106,0.9)', 'rgba(20,28,52,0.85)'],
    ]) {
      const x = beat * tpb;
      if (x < cam + this.dxMin - 1 || x > cam + this.dxMax + 1) continue;
      ctx.save();
      ctx.setTransform(hw, -qh, hw, qh, this.cx - cam * hw, this.cy + cam * qh);
      const s = 0.25;
      for (let r = 0; r < 2; r++) {
        for (let k = 0; k < 8; k++) {
          ctx.fillStyle = (r + k) % 2 ? c1 : c2;
          ctx.fillRect(x - s + r * s, -1 + k * s, s, s);
        }
      }
      ctx.restore();
    }

    // count-in numbers lying on the runway
    if (f.beat < 1) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `800 ${Math.round(tw * 1.1)}px ui-rounded, system-ui, sans-serif`;
      for (let k = 1; k <= countIn; k++) {
        const x = -k * tpb;
        const sx = this.X(x, 0);
        const sy = this.Y(x, 0, 0);
        if (sx < -tw || sx > this.W + tw) continue;
        const beatsLeft = k + f.beat; // > 0 while this number is still ahead
        ctx.fillStyle = beatsLeft > 0 && beatsLeft <= 1 ? 'rgba(255,215,106,0.95)' : 'rgba(232,240,255,0.4)';
        ctx.setTransform(1, 0, 0, 0.5, sx, sy);
        ctx.fillText(String(k), 0, 0);
      }
      ctx.restore();
    }

    // shadows of the note bars on the centre line
    const notes = song.notes;
    ctx.fillStyle = 'rgba(4,8,24,0.34)';
    ctx.beginPath();
    const b0 = (cam + this.dxMin) / tpb;
    const b1 = (cam + this.dxMax) / tpb;
    let i = clamp(f.targetIdx || 0, 0, notes.length - 1);
    while (i > 0 && notes[i - 1].beat + notes[i - 1].dur > b0) i--;
    const w = 0.09;
    for (; i < notes.length && notes[i].beat < b1; i++) {
      const n = notes[i];
      const xs = n.beat * tpb;
      const xe = this._noteEnd(n);
      ctx.moveTo(this.X(xs, -w), this.Y(xs, -w, 0));
      ctx.lineTo(this.X(xe, -w), this.Y(xe, -w, 0));
      ctx.lineTo(this.X(xe, w), this.Y(xe, w, 0));
      ctx.lineTo(this.X(xs, w), this.Y(xs, w, 0));
      ctx.closePath();
    }
    ctx.fill();
  }

  _noteEnd(n) {
    const len = n.dur * this.tpb;
    return n.beat * this.tpb + len - Math.min(0.1, len * 0.16);
  }

  _collect() {
    const back = this.backList;
    const front = this.frontList;
    back.length = 0;
    front.length = 0;
    const cam = this.camX;
    const { tw, W, H } = this;
    const lo = Math.max(-this.cx / this.hw - FRONT_EDGE, BACK_EDGE - (H - this.cy + tw * 2.6) / this.qh) - 3;
    const hi = Math.min((W - this.cx) / this.hw - BACK_EDGE, FRONT_EDGE + this.cy / this.qh) + 3;
    const i0 = Math.floor(cam + lo);
    const i1 = Math.ceil(cam + hi);
    for (let i = i0; i <= i1; i++) {
      const col = this.world.column(i);
      for (let k = 0; k < col.length; k++) {
        const o = col[k];
        const sx = this.X(o.x, o.y);
        const sy = this.Y(o.x, o.y, 0);
        if (sx < -tw * 2 || sx > W + tw * 2 || sy < -tw * 0.6 || sy > H + tw * 2.6) continue;
        (o.y < 0 ? back : front).push(o);
      }
    }
    const byDepth = (a, b) => a.depth - b.depth;
    back.sort(byDepth);
    front.sort(byDepth);
  }

  _scenery(list, t) {
    const ctx = this.ctx;
    const sp = this.sprites;
    const half = Math.floor(t * 1.6);
    for (let k = 0; k < list.length; k++) {
      const o = list[k];
      const name = o.alt && (half + o.phase) % 2 ? o.alt : o.name;
      sp.draw(ctx, name, this.X(o.x, o.y), this.Y(o.x, o.y, 0));
    }
  }

  // Red, green and white lamps along one runway edge (side -1 = back, +1 = front).
  _lamps(side) {
    const ctx = this.ctx;
    const sp = this.sprites;
    const y = side * (RUNWAY_HALF + 0.24);
    const i0 = Math.floor(this.camX + this.dxMin);
    const i1 = Math.ceil(this.camX + this.dxMax);
    const names = ['lamp_r', 'lamp_w', 'lamp_g', 'lamp_w'];
    for (let i = i1; i >= i0; i--) {
      const sx = this.X(i, y);
      if (sx < -this.tw || sx > this.W + this.tw) continue;
      sp.draw(ctx, names[((i % 4) + 4) % 4], sx, this.Y(i, y, 0));
    }
  }

  _flight(f) {
    const { ctx, tw, hw, qh, dpr, cx, cy } = this;
    const song = this.song;
    const cam = this.camX;
    const tpb = this.tpb;
    const hb = Math.max((this.tol / 100) * this.semi, 2.5 * dpr);

    // pitch lanes: one faint line for every pitch the song uses
    if (this.pitches.length) {
      ctx.strokeStyle = 'rgba(170,205,255,0.13)';
      ctx.lineWidth = dpr;
      ctx.beginPath();
      const xa = cam + this.dxMin;
      const xb = cam + this.dxMax;
      for (const m of this.pitches) {
        const z = this.zOf(m);
        ctx.moveTo(this.X(xa, 0), this.Y(xa, 0, z));
        ctx.lineTo(this.X(xb, 0), this.Y(xb, 0, z));
      }
      ctx.stroke();
    }

    // "now" beam at the ship's column
    const beam = ctx.createLinearGradient(0, cy - this.zTop, 0, cy);
    beam.addColorStop(0, 'rgba(200,225,255,0)');
    beam.addColorStop(0.5, 'rgba(200,225,255,0.10)');
    beam.addColorStop(1, 'rgba(200,225,255,0.02)');
    ctx.fillStyle = beam;
    ctx.fillRect(cx - dpr, cy - this.zTop, 2 * dpr, this.zTop);

    let target = null;
    if (song) {
      const notes = song.notes;
      const beat = f.beat;
      const b0 = (cam + this.dxMin) / tpb;
      const b1 = (cam + this.dxMax) / tpb;
      let i = clamp(f.targetIdx || 0, 0, notes.length - 1);
      target = notes[i];
      while (i > 0 && notes[i - 1].beat + notes[i - 1].dur > b0) i--;
      const fs = Math.round(clamp(tw * 0.22, 12 * dpr, 18 * dpr));
      ctx.font = `700 ${fs}px ui-rounded, system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.textBaseline = 'bottom';
      ctx.textAlign = 'left';
      ctx.lineJoin = 'round';
      let prev = i > 0 ? notes[i - 1] : null;
      for (; i < notes.length && notes[i].beat < b1; i++) {
        const n = notes[i];
        const xs = n.beat * tpb;
        const xe = this._noteEnd(n);
        const z = this.zOf(n.midi);
        const x0 = this.X(xs, 0);
        const x1 = this.X(xe, 0);
        const y0 = this.Y(xs, 0, z);
        const y1 = this.Y(xe, 0, z);
        if (y1 > this.H + hb || y0 < -hb * 2 - fs) {
          prev = n;
          continue;
        }
        const done = f.noteDone ? f.noteDone(i) : -1;
        const current = beat >= n.beat && beat < n.beat + n.dur;

        // pole down to the runway
        ctx.strokeStyle = 'rgba(214,232,255,0.3)';
        ctx.lineWidth = dpr;
        ctx.beginPath();
        ctx.moveTo(x0, y0 + hb);
        ctx.lineTo(x0, this.Y(xs, 0, 0));
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x0, y0 + hb);
        ctx.lineTo(x1, y1 + hb);
        ctx.lineTo(x1, y1 - hb);
        ctx.lineTo(x0, y0 - hb);
        ctx.closePath();
        // dark keyline first so the bar reads against snow as well as against the night
        ctx.strokeStyle = 'rgba(4,9,30,0.55)';
        ctx.lineWidth = 4.5 * dpr;
        ctx.stroke();
        if (done >= 0.5) {
          ctx.fillStyle = 'rgba(56,224,140,0.5)';
          ctx.strokeStyle = '#b6ffd8';
          ctx.lineWidth = 1.5 * dpr;
          ctx.fill();
          ctx.stroke();
        } else if (done >= 0) {
          ctx.fillStyle = 'rgba(255,96,96,0.14)';
          ctx.strokeStyle = '#ff9a9a';
          ctx.lineWidth = 1.25 * dpr;
          ctx.setLineDash([4 * dpr, 3 * dpr]);
          ctx.fill();
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          if (current) {
            ctx.strokeStyle = 'rgba(120,225,255,0.35)';
            ctx.lineWidth = 8 * dpr;
            ctx.stroke();
          }
          ctx.fillStyle = current ? 'rgba(96,214,255,0.72)' : 'rgba(48,170,255,0.5)';
          ctx.strokeStyle = current ? '#ffffff' : '#c4ecff';
          ctx.lineWidth = (current ? 2.25 : 1.5) * dpr;
          ctx.fill();
          ctx.stroke();
          ctx.strokeStyle = 'rgba(255,255,255,0.9)';
          ctx.lineWidth = dpr;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        }

        // note name, unless it simply repeats the note before
        const repeat = prev && prev.midi === n.midi && Math.abs(prev.beat + prev.dur - n.beat) < 1e-6;
        if (done < 0 && (!repeat || current) && xs > cam - 0.6) {
          const label = midiToName(n.midi, false);
          ctx.lineWidth = 3 * dpr;
          ctx.strokeStyle = 'rgba(5,10,28,0.75)';
          ctx.strokeText(label, x0 + 2 * dpr, y0 - hb - 2 * dpr);
          ctx.fillStyle = current ? '#ffffff' : 'rgba(225,240,255,0.92)';
          ctx.fillText(label, x0 + 2 * dpr, y0 - hb - 2 * dpr);
        }
        prev = n;
      }

      // sparkles where a note was completed in tune
      if (f.pops && f.pops.length) {
        const now = performance.now();
        ctx.strokeStyle = '#ffe48a';
        ctx.lineCap = 'round';
        for (const p of f.pops) {
          const age = (now - p.t) / 550;
          if (age < 0 || age > 1) continue;
          const n = notes[p.idx];
          const xe = this._noteEnd(n);
          const px = this.X(xe, 0);
          const py = this.Y(xe, 0, this.zOf(n.midi));
          const r0 = (6 + age * 16) * dpr;
          const r1 = r0 + (7 - age * 5) * dpr;
          ctx.globalAlpha = 1 - age;
          ctx.lineWidth = 2 * dpr;
          ctx.beginPath();
          for (let k = 0; k < 6; k++) {
            const a = (k * Math.PI) / 3 + 0.3;
            ctx.moveTo(px + Math.cos(a) * r0, py + Math.sin(a) * r0);
            ctx.lineTo(px + Math.cos(a) * r1, py + Math.sin(a) * r1);
          }
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        ctx.lineCap = 'butt';
      }
    }

    // --- ship altitude
    const want = clamp(this.zOf(f.shipMidi ?? this.minMidi), tw * 0.3, this.zTop);
    const prevZ = this.shipZ === null ? want : this.shipZ;
    this.shipZ = want;
    const climb = clamp((want - prevZ) / (tw * 0.35), -1, 1);
    this.tilt += (climb * 0.5 - this.tilt) * 0.25;
    const shipY = cy - want;
    const st = f.frameState;
    const col = f.voiced ? stateColor(st) : COLORS.idle;

    this._trail(f, shipY);

    // shadow and altitude line
    const k = clamp(1 - want / (this.zTop * 1.3), 0.35, 1);
    ctx.fillStyle = `rgba(3,6,20,${0.42 * k})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, tw * 0.3 * k, tw * 0.15 * k, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(220,235,255,0.22)';
    ctx.lineWidth = dpr;
    ctx.setLineDash([3 * dpr, 4 * dpr]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx, shipY);
    ctx.stroke();
    ctx.setLineDash([]);

    // --- target hoop: fly through it
    let hoopZ = null;
    if (target && f.state !== 'done') {
      hoopZ = this.zOf(target.midi);
      this._hoop(hoopZ, hb, st === ST_IN && f.voiced, -1);
    }

    // the ship answers for itself: the closer the pitch, the harder its engines burn
    // and the more sparks they throw
    const sp = this.sprites.get('ship');
    const su = this.su;
    this._burn(f, shipY);
    this._engineLight(shipY);
    // soft halo so the ship is always the brightest thing on screen
    const hr = su * 0.62;
    const halo = ctx.createRadialGradient(cx, shipY, 0, cx, shipY, hr);
    halo.addColorStop(0, f.voiced ? 'rgba(210,235,255,0.34)' : 'rgba(210,235,255,0.18)');
    halo.addColorStop(1, 'rgba(210,235,255,0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, shipY, hr, 0, Math.PI * 2);
    ctx.fill();
    if (sp) {
      ctx.save();
      ctx.translate(cx, shipY);
      ctx.rotate(-this.tilt * 0.35);
      if (!f.voiced && f.mode !== 'attract') ctx.globalAlpha = 0.78;
      ctx.drawImage(sp.img, sp.x, sp.y, sp.w, sp.h, -sp.ax, -sp.ay, sp.w, sp.h);
      ctx.restore();
    }
    this._flames();
    this._sparks();

    if (hoopZ !== null) this._hoop(hoopZ, hb, st === ST_IN && f.voiced, 1);

    // pitch line through the ship, parallel to the note bars: line it up with a bar's centre line
    if (f.mode !== 'attract') {
      const ll = (0.55 * su) / tw;
      for (let pass = 0; pass < 2; pass++) {
        ctx.strokeStyle = pass ? col : 'rgba(4,9,30,0.7)';
        ctx.lineWidth = (pass ? 2 : 4.5) * dpr;
        ctx.beginPath();
        ctx.moveTo(cx - ll * hw, shipY + ll * qh);
        ctx.lineTo(cx + ll * hw, shipY - ll * qh);
        ctx.stroke();
      }
    }

    // chevrons: which way to move (shape, not just colour)
    if (f.voiced && (st === ST_NEAR || st === ST_OFF)) {
      const up = f.cents < 0;
      const n = st === ST_NEAR ? 1 : Math.abs(f.cents) > 250 ? 3 : 2;
      const s = su * 0.11;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let pass = 0; pass < 2; pass++) {
        ctx.strokeStyle = pass ? (st === ST_NEAR ? COLORS.near : COLORS.off) : 'rgba(5,10,28,0.8)';
        ctx.lineWidth = (pass ? 3 : 6) * dpr;
        ctx.beginPath();
        for (let q = 0; q < n; q++) {
          const off = su * 0.34 + q * s * 1.15;
          const y = shipY + (up ? -off : off);
          const d = up ? s * 0.6 : -s * 0.6;
          ctx.moveTo(cx - s, y + d);
          ctx.lineTo(cx, y);
          ctx.lineTo(cx + s, y + d);
        }
        ctx.stroke();
      }
      ctx.lineCap = 'butt';
    }
  }

  // How hard the engines should burn for this frame (0..1).
  _burnFor(f) {
    if (f.mode === 'attract') return 0.5; // idling past the menu
    // nothing sounding, or sound that may be the game's own echo: the engines stay out
    if (!f.voiced || f.unsure || f.state === 'done') return 0;
    return pitchGlow(f.cents, this.tol);
  }

  // Move the engine level and the sparks on by one frame.
  _burn(f, shipY) {
    const { cx, su } = this;
    const t = f.time;
    let dt = this._fxT < 0 ? 0 : clamp(t - this._fxT, 0, 0.1);
    this._fxT = t;
    if (f.state === 'paused') dt = 0; // hold everything where it is
    this._fxClock += dt;
    const want = this._burnFor(f);
    if (dt > 0) {
      // quick to light, a little slower to die down, so a wobble does not flicker
      this.glow += (want - this.glow) * (1 - Math.exp(-dt / (want > this.glow ? 0.07 : 0.16)));
      if (want === 0 && this.glow < 0.004) this.glow = 0;
    }
    // where the nozzles are, leaning with the ship
    const lean = -this.tilt * 0.35;
    const c = Math.cos(lean);
    const s = Math.sin(lean);
    const noz = this.nozzles;
    for (let k = 0; k < NOZZLES.length; k++) {
      const ox = NOZZLES[k][0] * this.shipW;
      const oy = NOZZLES[k][1] * this.shipW;
      noz[k * 2] = cx + ox * c - oy * s;
      noz[k * 2 + 1] = shipY + ox * s + oy * c;
    }
    this.backX = BACK_X * c - BACK_Y * s;
    this.backY = BACK_X * s + BACK_Y * c;
    this.sparks.step(dt, {
      level: this.glow,
      nozzles: noz,
      bx: BACK_X,
      by: BACK_Y,
      drift: (f.tilesPerSec || 0) * this.hw * 1.118,
      unit: su,
      reach: this._flameLength(),
      rate: this.calm ? 0.35 : 1,
    });
    // a ring of sparks the moment the pitch locks on
    if (this.glow < 0.45) this._armed = true;
    if (this._armed && this.glow > 0.8 && dt > 0 && !this.calm && f.mode !== 'attract' && t - this._burstT > 0.6) {
      this._armed = false;
      this._burstT = t;
      this.bursts++;
      this.sparks.burst((noz[0] + noz[2]) / 2, (noz[1] + noz[3]) / 2, 10, su);
    }
  }

  _flameLength() {
    return this.su * (0.07 + 0.36 * this.glow);
  }

  // Warm light around the engines, behind the ship.
  _engineLight(shipY) {
    const p = this.glow;
    if (p < 0.01) return;
    const { ctx, cx, su } = this;
    const r = su * (0.36 + 0.26 * p);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.45 * p;
    ctx.drawImage(this.fx.warm, cx - su * 0.24 - r, shipY + su * 0.11 - r, r * 2, r * 2);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  // A flame from each nozzle: longer, wider and whiter the harder the engines burn.
  _flames() {
    const { ctx, su, fx } = this;
    const p = this.glow;
    const t = this._fxClock;
    const noz = this.nozzles;
    const bx = this.backX;
    const by = this.backY;
    for (let k = 0; k < NOZZLES.length; k++) {
      const nx = noz[k * 2];
      const ny = noz[k * 2 + 1];
      const flick = this.calm ? 1 : 1 + 0.1 * Math.sin(t * 31 + k * 2.1) + 0.06 * Math.sin(t * 53.7 + k);
      const len = this._flameLength() * flick;
      const wid = su * (0.06 + 0.05 * p);
      ctx.setTransform(bx, by, -by, bx, nx, ny); // x now runs back out of the nozzle
      ctx.globalAlpha = 0.5 + 0.45 * p;
      ctx.drawImage(fx.red, -len * 0.12, -wid / 2, len * 1.12, wid);
      ctx.globalAlpha = 0.55 + 0.45 * p;
      ctx.drawImage(fx.gold, -len * 0.1, -wid * 0.36, len * 0.72, wid * 0.72);
      ctx.globalAlpha = 0.35 + 0.65 * p;
      ctx.drawImage(fx.white, -len * 0.08, -wid * 0.22, len * 0.4, wid * 0.44);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      // and the glare at the nozzle itself
      const r = su * (0.05 + 0.08 * p);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.3 + 0.5 * p;
      ctx.drawImage(fx.warm, nx - r, ny - r, r * 2, r * 2);
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.globalAlpha = 1;
  }

  // The sparks: red, green and gold, fading and shrinking as they fall behind.
  _sparks() {
    const s = this.sparks;
    if (!s.n) return;
    const { ctx, fx, calm } = this;
    for (let i = 0; i < s.n; i++) {
      const age = s.age[i];
      const u = age / s.life[i];
      const fade = Math.min(1, 1.8 * (1 - u));
      let img;
      let r;
      if (s.kind[i] === STAR) {
        const pulse = calm ? 0.8 : 0.6 + 0.4 * Math.sin(s.phase[i] + age * 17);
        ctx.globalAlpha = fade * (0.7 + 0.3 * pulse);
        r = s.size[i] * (0.75 + 0.5 * pulse) * STAR_REACH;
        img = fx.star[s.color[i]];
      } else {
        ctx.globalAlpha = fade * (calm ? 0.95 : 0.86 + 0.14 * Math.sin(s.phase[i] + age * 27));
        r = s.size[i] * (1 - 0.45 * u) * EMBER_REACH;
        img = fx.ember[s.color[i]];
      }
      ctx.drawImage(img, s.x[i] - r, s.y[i] - r, r * 2, r * 2);
    }
    ctx.globalAlpha = 1;
  }

  // Half of the target hoop: side -1 is the half behind the flight plane, +1 the half in front.
  _hoop(z, hb, lit, side) {
    const { ctx, cx, cy, dpr, tw } = this;
    const ry = hb + 7 * dpr;
    const rw = Math.max(0.42, (0.26 * this.su) / tw); // half-width across the runway, in tiles
    const yc = cy - z;
    const steps = 14;
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const a = (side > 0 ? -Math.PI / 2 : Math.PI / 2) + (i / steps) * Math.PI;
      const u = Math.cos(a) * rw; // across the runway
      const v = Math.sin(a) * ry; // up
      const x = cx + u * this.hw;
      const y = yc + u * this.qh - v;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(4,9,30,0.6)';
    ctx.lineWidth = (lit ? 6 : 5) * dpr;
    ctx.stroke();
    ctx.strokeStyle = lit ? COLORS.in : '#ffffff';
    ctx.lineWidth = (lit ? 3.5 : 2.5) * dpr;
    ctx.stroke();
    if (lit && side > 0) {
      ctx.globalAlpha = 0.25;
      ctx.lineWidth = 8 * dpr;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    void tw;
  }

  // The ribbon behind the ship: where the pitch has been, coloured by how close it was.
  _trail(f, shipY) {
    const tr = f.trail;
    if (!tr || tr.length < 2) return;
    const { ctx, dpr, cx } = this;
    const tpb = this.tpb;
    const cam = this.camX;
    const wHalf = 0.13;
    const ox = wHalf * this.hw;
    const oy = wHalf * this.qh;
    const xMin = cam + this.dxMin;
    const zmin = this.tw * 0.3;
    // start at the first sample still on screen
    let s = tr.length - 1;
    while (s > 0 && tr[s - 1].beat * tpb > xMin) s--;
    const states = [ST_NONE, ST_SILENT, ST_IN, ST_NEAR, ST_OFF];
    for (const st of states) {
      ctx.fillStyle = stateColor(st);
      ctx.globalAlpha = st === ST_IN ? 0.78 : 0.62;
      ctx.beginPath();
      let any = false;
      for (let i = s + 1; i < tr.length; i++) {
        const a = tr[i - 1];
        const b = tr[i];
        if (b.st !== st || a.midi === null || b.midi === null || b.beat - a.beat > 0.3) continue;
        const ax = this.X(a.beat * tpb, 0);
        const bx = this.X(b.beat * tpb, 0);
        const ay = this.Y(a.beat * tpb, 0, clamp(this.zOf(a.midi), zmin, this.zTop));
        const by = this.Y(b.beat * tpb, 0, clamp(this.zOf(b.midi), zmin, this.zTop));
        ctx.moveTo(ax - ox, ay - oy);
        ctx.lineTo(bx - ox, by - oy);
        ctx.lineTo(bx + ox, by + oy);
        ctx.lineTo(ax + ox, ay + oy);
        ctx.closePath();
        any = true;
      }
      if (any) ctx.fill();
    }
    ctx.globalAlpha = 1;
    // bright spine, and a link from the newest sample to the ship itself
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 1.25 * dpr;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let pen = false;
    for (let i = s; i < tr.length; i++) {
      const p = tr[i];
      if (p.midi === null || (i > s && p.beat - tr[i - 1].beat > 0.3)) {
        pen = false;
        continue;
      }
      const x = this.X(p.beat * tpb, 0);
      const y = this.Y(p.beat * tpb, 0, clamp(this.zOf(p.midi), zmin, this.zTop));
      if (pen) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      pen = true;
    }
    const last = tr[tr.length - 1];
    if (pen && f.voiced && last.midi !== null && f.beat - last.beat < 0.6) ctx.lineTo(cx, shipY);
    ctx.stroke();
  }

  _snow(f) {
    const { ctx, W, H, dpr } = this;
    const t = f.time;
    const dt = this._snowT < 0 ? 0 : clamp(t - this._snowT, 0, 0.1);
    this._snowT = t;
    // the world slides down-left under the ship; flakes share some of that drift
    const speed = (f.tilesPerSec || 0) * this.hw;
    ctx.fillStyle = 'rgba(240,247,255,0.85)';
    ctx.beginPath();
    for (const p of this.flakes) {
      p.x += (-speed * p.depth * 0.9 - 8 * dpr + Math.sin(t * 0.8 + p.ph) * 10 * dpr) * dt;
      p.y += (speed * 0.5 * p.depth * 0.9 + p.v * dpr) * dt;
      if (p.y > H + 4) {
        p.y = -4;
        p.x = Math.random() * (W + H * 0.5);
      }
      if (p.x < -4) p.x += W + 8;
      ctx.moveTo(p.x + p.r, p.y);
      ctx.arc(p.x, p.y, p.r * p.depth, 0, Math.PI * 2);
    }
    ctx.fill();
  }

  // ---- the pitch strip (see strip.js) ------------------------------------------------------

  // Where the strip stands, what is marked on it, and the part of its picture that does not
  // change from frame to frame: the keys, the marks and the names. Worked out again whenever
  // the song or the size of the screen changes.
  _stripLayout() {
    const { W, H, dpr } = this;
    const range = stripRange(this.minMidi, this.maxMidi);
    const w = Math.round(46 * dpr);
    const gap = Math.round(8 * dpr);
    const right = this.stripSide === 'right';
    const x = right ? W - Math.round((this.insets.right || 0) * dpr) - gap - w : Math.round((this.insets.left || 0) * dpr) + gap;
    // As long as the screen allows, like the ribbon it stands in for: from under the bar at
    // the top to the bottom of the screen, or to the tuning meter where that is in the way.
    // It has a scale of its own for that reason: the ship's altitude has to share the height
    // of the screen with the ground and the view ahead, and the strip does not.
    const meter = this._meterBox();
    const beside = x + w + gap <= meter.x || x >= meter.x + meter.w + gap;
    const top = this.top + gap;
    const bottom = beside ? H - this.bottom : meter.y - gap;
    const fit = stripFit(bottom - top, range.hi - range.lo + 1, STRIP_MAX_SEMI * dpr);
    const semi = fit.semi;
    const h = Math.round(fit.length);
    const y0 = Math.round(top + (bottom - top - h) / 2);
    // names grow a little with the keys, so a long strip on a big screen is not all small print
    const nameSize = clamp(semi * 0.26, 10 * dpr, 13 * dpr);
    const marks = stripMarks({ lo: range.lo, hi: range.hi, pitches: this.pitches, semiPx: semi, labelPx: nameSize + 3 * dpr });
    this.strip = { x, y: y0, w, h, semi, lo: range.lo, hi: range.hi, marks };
    this.stripArt = null;
    this.stripAt = null;
    if (h < 40 * dpr) return; // no room for a strip worth having

    const art = document.createElement('canvas');
    art.width = w;
    art.height = h;
    const c = art.getContext('2d');
    const yOf = (midi) => (range.hi + 0.5 - midi) * semi;
    c.fillStyle = 'rgba(8,13,32,0.82)';
    c.fillRect(0, 0, w, h);
    // the keys: a band to a semitone, the piano's black keys darker, the song's notes lit
    for (const m of marks) {
      const my = yOf(m.midi);
      if (m.sharp) {
        c.fillStyle = 'rgba(0,0,0,0.36)';
        c.fillRect(0, my - semi / 2, w, semi);
      }
      if (m.used) {
        c.fillStyle = 'rgba(150,190,255,0.22)';
        c.fillRect(0, my - semi / 2, w, semi);
      }
      c.fillStyle = 'rgba(150,185,255,0.13)';
      c.fillRect(0, Math.round(my + semi / 2), w, dpr);
    }
    // the marks, on the edge that faces the play field, and the names beside them
    const font = 'ui-rounded, system-ui, -apple-system, "Segoe UI", sans-serif';
    const long = 9 * dpr;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (const m of marks) {
      const my = yOf(m.midi);
      const len = m.used ? long : 5 * dpr;
      const thick = m.used ? 2 * dpr : dpr;
      c.fillStyle = m.used ? 'rgba(255,255,255,0.92)' : 'rgba(170,190,225,0.5)';
      c.fillRect(right ? 0 : w - len, Math.round(my - thick / 2), len, thick);
      if (m.name) {
        c.font = `${m.used ? 700 : 600} ${nameSize}px ${font}`;
        c.fillStyle = m.used ? '#ffffff' : 'rgba(170,190,225,0.85)';
        c.fillText(m.name, right ? (w + long) / 2 : (w - long) / 2, my + dpr / 2);
      }
    }
    this.stripArt = art;
  }

  // The strip's place on the canvas in CSS pixels, or null when there is no room for one.
  stripRect() {
    const s = this.strip;
    if (!s || !this.stripArt) return null;
    const d = this.dpr;
    return { x: s.x / d, y: s.y / d, w: s.w / d, h: s.h / d };
  }

  // The pitch that a press at CSS y-coordinate `clientY` (relative to the canvas) plays: the
  // one at that height on the strip, wherever across the screen the press is. The strip has
  // no frets, so the pitch is exactly where the finger is; a press past an end of the strip
  // plays that end. With no room for a strip, the height stands for the ship's altitude.
  pitchAt(clientY) {
    const s = this.strip;
    if (!s || !this.stripArt) return this.midiAt(clientY);
    return stripPitch(s.hi + 0.5 - (clientY * this.dpr - s.y) / s.semi, s);
  }

  // Where the tuning meter stands, in device pixels.
  _meterBox() {
    const { W, H, dpr } = this;
    const w = Math.min(W - 24 * dpr, 380 * dpr);
    const h = 62 * dpr;
    return { x: Math.round((W - w) / 2), y: H - h - this.bottom, w, h };
  }

  // The strip itself: every pitch within reach, the note that is due, and where you are.
  _strip(f) {
    const s = this.strip;
    const art = this.stripArt;
    this.stripAt = null;
    if (!art) return;
    const { ctx, dpr } = this;
    const { x, y, w, h } = s;
    const right = this.stripSide === 'right';
    const r = Math.min(13 * dpr, w / 2);
    const yOf = (midi) => y + (s.hi + 0.5 - midi) * s.semi;
    const song = this.song;
    const target = song ? song.notes[clamp(f.targetIdx || 0, 0, song.notes.length - 1)] : null;

    ctx.save();
    roundRect(ctx, x, y, w, h, r);
    ctx.clip();
    ctx.drawImage(art, x, y);
    if (target) {
      // the note that is due, as wide as "in tune" is
      const ty = yOf(target.midi);
      const tp = Math.max(2.5 * dpr, (s.semi * this.tol) / 100);
      ctx.fillStyle = 'rgba(92,242,164,0.36)';
      ctx.fillRect(x, ty - tp, w, tp * 2);
      ctx.fillStyle = 'rgba(92,242,164,0.95)';
      ctx.fillRect(x, Math.round(ty - tp), w, dpr);
      ctx.fillRect(x, Math.round(ty + tp) - dpr, w, dpr);
    }
    ctx.restore();
    // in Touch mode the strip is the instrument: a brighter rim says "press here"
    ctx.strokeStyle = f.mode === 'touch' ? 'rgba(168,200,255,0.62)' : 'rgba(150,185,255,0.28)';
    ctx.lineWidth = f.mode === 'touch' ? 1.5 * dpr : dpr;
    roundRect(ctx, x + dpr / 2, y + dpr / 2, w - dpr, h - dpr, r);
    ctx.stroke();

    // where you are: a bar across the strip, with a pointer on the side of the play field
    const spot = stripSpot(f.shipMidi, s);
    if (!spot) return;
    const live = !!f.voiced;
    const st = f.frameState;
    const off = Math.abs(f.cents);
    const judged = st === ST_NONE || st === ST_SILENT ? (target && Number.isFinite(off) ? (off <= this.tol ? ST_IN : off <= this.tol * 2 ? ST_NEAR : ST_OFF) : ST_NONE) : st;
    const colr = live ? stateColor(judged) : COLORS.idle;
    const my = clamp(yOf(spot.midi), y + 4 * dpr, y + h - 4 * dpr);
    if (live) {
      ctx.globalAlpha = 0.28;
      ctx.fillStyle = colr;
      roundRect(ctx, x - 4 * dpr, my - 8 * dpr, w + 8 * dpr, 16 * dpr, 8 * dpr);
      ctx.fill();
    }
    ctx.globalAlpha = live ? 1 : 0.5;
    ctx.fillStyle = colr;
    ctx.strokeStyle = 'rgba(5,10,28,0.9)';
    ctx.lineWidth = 1.5 * dpr;
    roundRect(ctx, x - 2 * dpr, my - 3.5 * dpr, w + 4 * dpr, 7 * dpr, 3.5 * dpr);
    ctx.fill();
    ctx.stroke();
    const ax = right ? x - 3 * dpr : x + w + 3 * dpr;
    const dir = right ? -1 : 1;
    ctx.beginPath();
    ctx.moveTo(ax + dir * 9 * dpr, my);
    ctx.lineTo(ax, my - 6 * dpr);
    ctx.lineTo(ax, my + 6 * dpr);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    if (spot.over) {
      // past the end of the strip: an arrowhead beyond the end says which way you have gone
      const ey = spot.over > 0 ? y - 4 * dpr : y + h + 4 * dpr;
      const up = spot.over > 0 ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(x + w / 2, ey + up * 8 * dpr);
      ctx.lineTo(x + w / 2 - 7 * dpr, ey);
      ctx.lineTo(x + w / 2 + 7 * dpr, ey);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    let name = '';
    if (live) {
      // the name of the note you are on, beside the pointer (the bar hides the one under it)
      name = midiToName(spot.over ? f.shipMidi : spot.midi);
      ctx.font = `800 ${11 * dpr}px ui-rounded, system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const tw = ctx.measureText(name).width + 12 * dpr;
      const th = 19 * dpr;
      const tx = right ? ax - 13 * dpr - tw : ax + 13 * dpr;
      roundRect(ctx, tx, my - th / 2, tw, th, 6 * dpr);
      ctx.fillStyle = 'rgba(8,13,32,0.88)';
      ctx.fill();
      ctx.strokeStyle = colr;
      ctx.lineWidth = 1.5 * dpr;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(name, tx + tw / 2, my + dpr / 2);
    }
    this.stripAt = { midi: spot.midi, over: spot.over, y: my / dpr, live, color: colr, name };
  }

  // Tuning meter at the bottom: how many cents off, and which way to move.
  _meter(f) {
    const { ctx, dpr } = this;
    const { x, y, w, h } = this._meterBox();
    ctx.fillStyle = 'rgba(8,13,32,0.78)';
    roundRect(ctx, x, y, w, h, 14 * dpr);
    ctx.fill();
    ctx.strokeStyle = 'rgba(150,185,255,0.22)';
    ctx.lineWidth = dpr;
    ctx.stroke();

    const song = this.song;
    const st = f.frameState;
    const target = song ? song.notes[clamp(f.targetIdx || 0, 0, song.notes.length - 1)] : null;
    const font = 'ui-rounded, system-ui, -apple-system, "Segoe UI", sans-serif';

    // target note
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'center';
    const lx = x + 34 * dpr;
    ctx.fillStyle = 'rgba(170,190,225,0.9)';
    ctx.font = `600 ${10 * dpr}px ${font}`;
    ctx.fillText('NOTE', lx, y + 17 * dpr);
    ctx.fillStyle = '#ffffff';
    ctx.font = `800 ${24 * dpr}px ${font}`;
    ctx.fillText(target ? midiToName(target.midi, false) : '–', lx, y + 45 * dpr);

    // scale
    const sx0 = x + 70 * dpr;
    const sx1 = x + w - 92 * dpr;
    const mid = (sx0 + sx1) / 2;
    const half = (sx1 - sx0) / 2;
    const span = 60; // cents shown each side
    const ty = y + 36 * dpr;
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    roundRect(ctx, sx0, ty - 4 * dpr, sx1 - sx0, 8 * dpr, 4 * dpr);
    ctx.fill();
    const tolPx = (this.tol / span) * half;
    ctx.fillStyle = 'rgba(92,242,164,0.42)';
    roundRect(ctx, mid - tolPx, ty - 4 * dpr, tolPx * 2, 8 * dpr, 4 * dpr);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.fillRect(mid - dpr * 0.75, ty - 8 * dpr, 1.5 * dpr, 16 * dpr);
    ctx.fillStyle = 'rgba(170,190,225,0.9)';
    ctx.font = `600 ${10 * dpr}px ${font}`;
    ctx.textAlign = 'left';
    ctx.fillText('♭ low', sx0, y + 17 * dpr);
    ctx.textAlign = 'right';
    ctx.fillText('high ♯', sx1, y + 17 * dpr);

    // needle
    const live = f.voiced && target;
    const c = live ? clamp(f.cents, -span * 1.12, span * 1.12) : 0;
    this.needle += (c - this.needle) * 0.35;
    if (live) {
      const nx = mid + (this.needle / span) * half;
      const colr = stateColor(st === ST_NONE || st === ST_SILENT ? (Math.abs(f.cents) <= this.tol ? ST_IN : Math.abs(f.cents) <= this.tol * 2 ? ST_NEAR : ST_OFF) : st);
      ctx.fillStyle = colr;
      ctx.beginPath();
      ctx.moveTo(nx, ty - 3 * dpr);
      ctx.lineTo(nx - 7 * dpr, ty + 13 * dpr);
      ctx.lineTo(nx + 7 * dpr, ty + 13 * dpr);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(5,10,28,0.9)';
      ctx.lineWidth = 1.5 * dpr;
      ctx.stroke();
    }

    // verdict in words and a symbol
    const rx = x + w - 44 * dpr;
    ctx.textAlign = 'center';
    let word = '';
    let sym = '';
    let colr = 'rgba(170,190,225,0.9)';
    if (!live) {
      word = st === ST_SILENT ? 'play!' : f.mode === 'touch' ? 'press' : 'listening';
      sym = '·';
    } else {
      const a = Math.abs(f.cents);
      if (a <= this.tol) {
        word = 'in tune';
        sym = '✓';
        colr = COLORS.in;
      } else {
        word = f.cents < 0 ? 'go up' : 'go down';
        sym = f.cents < 0 ? '▲' : '▼';
        colr = a <= this.tol * 2 ? COLORS.near : COLORS.off;
      }
    }
    ctx.fillStyle = colr;
    ctx.font = `800 ${20 * dpr}px ${font}`;
    ctx.fillText(sym, rx, y + 30 * dpr);
    ctx.font = `700 ${11 * dpr}px ${font}`;
    ctx.fillText(word, rx, y + 48 * dpr);
    if (live) {
      ctx.fillStyle = 'rgba(200,215,240,0.85)';
      ctx.font = `600 ${9.5 * dpr}px ${font}`;
      const cents = Math.round(f.cents);
      ctx.fillText(`${cents > 0 ? '+' : ''}${Math.abs(cents) > 999 ? '…' : cents}¢`, mid, y + 57 * dpr);
    }
  }
}
