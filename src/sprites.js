// Sprites: the pre-rendered atlas (Kenney "Space Kit", CC0, recoloured by
// tools/build-atlas.py) plus holiday props drawn at run time with Isomer.
//
// Every sprite is { img, x, y, w, h, ax, ay } in device pixels at the current
// tile size; (ax, ay) is the point of the image that sits on the centre of its
// ground tile. Everything is redrawn at the exact size needed whenever the
// tile size changes, so the per-frame blits are 1:1 and stay sharp.

import Isomer from 'isomer';
import ATLAS from '../assets/atlas.json';

const { Point, Shape, Color } = Isomer;
const P = (x, y, z) => new Point(x, y, z);
const ISO_ANGLE = Math.atan(0.5); // 2:1 dimetric, to match the atlas
const ISO_SCALE = 0.559; // Isomer scale per tile width for that angle
const Z_GAIN = 1.095; // stretch heights to the atlas' vertical scale

export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('could not load the sprite sheet'));
    img.src = url;
  });
}

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

// A blank prop canvas with an Isomer scene whose unit tile [0,1]x[0,1] is centred on the anchor.
function scene(px, tilesWide, tilesHigh) {
  const w = px * tilesWide;
  const h = px * tilesHigh;
  const c = canvas(w, h);
  const ax = c.width / 2;
  const ay = c.height - px * 0.42;
  const iso = new Isomer(c, { scale: px * ISO_SCALE, originX: ax, originY: ay + px / 4 });
  iso.angle = ISO_ANGLE;
  iso._calculateTransformation();
  iso.colorDifference = 0.16;
  const at = (x, y, z) => iso._translatePoint(P(x, y, z * Z_GAIN));
  return { c, iso, ctx: c.getContext('2d'), ax, ay, at, px };
}

function sprite(s) {
  return { img: s.c, x: 0, y: 0, w: s.c.width, h: s.c.height, ax: s.ax, ay: s.ay };
}

function glowDot(ctx, x, y, r, color, bright) {
  ctx.save();
  ctx.globalAlpha = bright ? 0.55 : 0.18;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * 3.2);
  g.addColorStop(0, color);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r * 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = bright ? 1 : 0.55;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  if (bright) {
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath();
    ctx.arc(x - r * 0.25, y - r * 0.25, r * 0.4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function star(ctx, x, y, r, color) {
  ctx.save();
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * 2.6);
  g.addColorStop(0, 'rgba(255,230,140,0.7)');
  g.addColorStop(1, 'rgba(255,230,140,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r * 2.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.45 : r;
    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

const LIGHTS = ['#ff5a4f', '#ffd35a', '#6fd0ff', '#7dffa0', '#ff9be2'];

// A pine in three tiers with snow on each. lights: 0 = none, 1 / 2 = the two twinkle frames.
function tree(px, size, lights) {
  const s = scene(px, 1.5, 0.9 + size * 1.25);
  const { iso } = s;
  const k = size;
  const tiers = [
    [0.5 - 0.4 * k, 0.2 * k, 0.8 * k, 0.72 * k, [22, 78, 70]],
    [0.5 - 0.31 * k, 0.6 * k, 0.62 * k, 0.62 * k, [26, 90, 78]],
    [0.5 - 0.21 * k, 0.98 * k, 0.42 * k, 0.56 * k, [32, 102, 86]],
  ];
  iso.add(Shape.Prism(P(0.5 - 0.06 * k, 0.5 - 0.06 * k, 0), 0.12 * k, 0.12 * k, 0.3 * k * Z_GAIN), new Color(86, 62, 52));
  for (const [o, z, d, h, rgb] of tiers) {
    iso.add(Shape.Pyramid(P(o, o, z * Z_GAIN), d, d, h * Z_GAIN), new Color(rgb[0], rgb[1], rgb[2]));
    const f = 0.56; // snow cap shares the apex
    const so = o + (d * (1 - f)) / 2;
    iso.add(Shape.Pyramid(P(so, so, (z + h * (1 - f)) * Z_GAIN), d * f, d * f, h * f * Z_GAIN), new Color(150, 174, 222));
  }
  if (lights) {
    const r = Math.max(1.2, px * 0.017 * (0.7 + 0.3 * k));
    let n = 0;
    for (const [o, z, d, h] of tiers) {
      for (const face of [0, 1]) {
        for (const [u, v] of [
          [0.2, 0.12],
          [0.5, 0.3],
          [0.78, 0.1],
          [0.38, 0.52],
        ]) {
          const bx = face === 0 ? o + u * d : o;
          const by = face === 0 ? o : o + u * d;
          const x = bx + (o + d / 2 - bx) * v;
          const y = by + (o + d / 2 - by) * v;
          const pt = s.at(x, y, z + h * v);
          const lit = (n + lights) % 2 === 0;
          glowDot(s.ctx, pt.x, pt.y, r, LIGHTS[n % LIGHTS.length], lit);
          n++;
        }
      }
    }
    const top = tiers[2];
    const apex = s.at(0.5, 0.5, top[1] + top[3]);
    star(s.ctx, apex.x, apex.y - px * 0.02, px * 0.075 * (0.7 + 0.3 * k), '#ffe48a');
  }
  return sprite(s);
}

function gift(px, main, ribbon, w = 0.5, h = 0.36) {
  const s = scene(px, 1.3, 1.25);
  const { iso } = s;
  const o = 0.5 - w / 2;
  const e = 0.018;
  const bw = w * 0.2;
  const col = new Color(main[0], main[1], main[2]);
  const rib = new Color(ribbon[0], ribbon[1], ribbon[2]);
  iso.add(Shape.Prism(P(o, o, 0), w, w, h * Z_GAIN), col);
  iso.add(Shape.Prism(P(o - e, 0.5 - bw / 2, 0), w + 2 * e, bw, (h + e) * Z_GAIN), rib);
  iso.add(Shape.Prism(P(0.5 - bw / 2, o - e, 0), bw, w + 2 * e, (h + e) * Z_GAIN), rib);
  // bow
  iso.add(Shape.Pyramid(P(0.5 - bw * 0.2, 0.5 - bw * 0.9, (h + e) * Z_GAIN), bw * 0.9, bw * 0.9, 0.13 * Z_GAIN), rib);
  iso.add(Shape.Pyramid(P(0.5 - bw * 0.9, 0.5 - bw * 0.2, (h + e) * Z_GAIN), bw * 0.9, bw * 0.9, 0.13 * Z_GAIN), rib);
  return sprite(s);
}

function cane(px) {
  const s = scene(px, 1.3, 2.0);
  const { iso } = s;
  const red = new Color(190, 50, 60);
  const white = new Color(176, 194, 232);
  const t = 0.1;
  const seg = 0.125;
  let n = 0;
  for (let i = 0; i < 8; i++) iso.add(Shape.Prism(P(0.5 - t / 2, 0.5 - t / 2, i * seg * Z_GAIN), t, t, seg * Z_GAIN), n++ % 2 ? white : red);
  // the crook leans toward the viewer (decreasing y), far pieces first
  const hook = [
    [0.5 - t / 2, 0.98],
    [0.5 - t / 2 - 0.09, 1.04],
    [0.5 - t / 2 - 0.19, 1.02],
    [0.5 - t / 2 - 0.27, 0.93],
  ];
  for (const [y, z] of hook) iso.add(Shape.Prism(P(0.5 - t / 2, y, z * Z_GAIN), t, t, seg * 0.9 * Z_GAIN), n++ % 2 ? white : red);
  return sprite(s);
}

function snowman(px) {
  const s = scene(px, 1.3, 1.7);
  const { ctx, ax, ay } = s;
  const ball = (cy, r) => {
    const g = ctx.createRadialGradient(ax - r * 0.35, cy - r * 0.4, r * 0.1, ax, cy, r);
    g.addColorStop(0, '#d6e2fa');
    g.addColorStop(0.7, '#9db2dc');
    g.addColorStop(1, '#6a80b4');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(ax, cy, r, 0, Math.PI * 2);
    ctx.fill();
  };
  // contact shadow
  ctx.fillStyle = 'rgba(10,20,50,0.28)';
  ctx.beginPath();
  ctx.ellipse(ax, ay, px * 0.3, px * 0.13, 0, 0, Math.PI * 2);
  ctx.fill();
  const r1 = px * 0.25;
  const r2 = px * 0.18;
  const r3 = px * 0.13;
  const y1 = ay - r1 * 0.85;
  const y2 = y1 - r1 * 0.75 - r2 * 0.6;
  const y3 = y2 - r2 * 0.7 - r3 * 0.6;
  ball(y1, r1);
  ball(y2, r2);
  // scarf
  ctx.fillStyle = '#d43a3e';
  ctx.beginPath();
  ctx.ellipse(ax, y2 - r2 * 0.78, r2 * 0.8, r2 * 0.3, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(ax + r2 * 0.25, y2 - r2 * 0.8, r2 * 0.32, r2 * 0.95);
  ball(y3, r3);
  // face
  ctx.fillStyle = '#1b2233';
  for (const dx of [-0.38, 0.3]) {
    ctx.beginPath();
    ctx.arc(ax + r3 * dx + r3 * 0.12, y3 - r3 * 0.15, Math.max(1, r3 * 0.11), 0, Math.PI * 2);
    ctx.fill();
  }
  for (const dy of [-0.35, 0.15]) {
    ctx.beginPath();
    ctx.arc(ax + r2 * 0.1, y2 + r2 * dy, Math.max(1, r2 * 0.09), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#ff9a3c';
  ctx.beginPath();
  ctx.moveTo(ax + r3 * 0.1, y3 + r3 * 0.05);
  ctx.lineTo(ax + r3 * 0.95, y3 + r3 * 0.25);
  ctx.lineTo(ax + r3 * 0.1, y3 + r3 * 0.32);
  ctx.closePath();
  ctx.fill();
  // hat: red cap, white brim and bobble
  ctx.fillStyle = '#cf3438';
  ctx.beginPath();
  ctx.moveTo(ax - r3 * 0.95, y3 - r3 * 0.55);
  ctx.quadraticCurveTo(ax - r3 * 0.2, y3 - r3 * 2.3, ax + r3 * 1.25, y3 - r3 * 1.15);
  ctx.quadraticCurveTo(ax + r3 * 0.6, y3 - r3 * 1.0, ax + r3 * 0.95, y3 - r3 * 0.55);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#f2f6ff';
  ctx.beginPath();
  ctx.ellipse(ax, y3 - r3 * 0.58, r3 * 1.05, r3 * 0.3, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(ax + r3 * 1.3, y3 - r3 * 1.12, r3 * 0.27, 0, Math.PI * 2);
  ctx.fill();
  return sprite(s);
}

// A runway-edge lamp: short post with a glowing bulb. Drawn once per colour.
function lamp(px, color) {
  const s = scene(px, 0.8, 0.9);
  const { ctx, ax, ay } = s;
  ctx.fillStyle = '#2a3550';
  ctx.fillRect(ax - px * 0.012, ay - px * 0.12, px * 0.024, px * 0.12);
  glowDot(ctx, ax, ay - px * 0.13, Math.max(1.3, px * 0.03), color, true);
  return sprite(s);
}

export class SpriteSet {
  constructor(atlasImg) {
    this.atlasImg = atlasImg;
    this.px = 0;
    this.map = {};
  }

  has(name) {
    return !!this.map[name];
  }

  get(name) {
    return this.map[name];
  }

  // Redraw everything for a tile `px` device pixels wide; the player's ship is drawn
  // `shipPx` wide (it does not shrink with the scenery on a small screen).
  resize(px, shipPx) {
    px = Math.round(px);
    shipPx = Math.round(shipPx || px * 1.25);
    if (px === this.px && shipPx === this.shipPx) return;
    this.px = px;
    this.shipPx = shipPx;
    const map = {};
    if (this.atlasImg) {
      const k = px / ATLAS.tile;
      const sheet = canvas(this.atlasImg.width * k, this.atlasImg.height * k);
      const ctx = sheet.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.atlasImg, 0, 0, sheet.width, sheet.height);
      const kx = sheet.width / this.atlasImg.width;
      const ky = sheet.height / this.atlasImg.height;
      for (const [name, s] of Object.entries(ATLAS.sprites)) {
        map[name] = { img: sheet, x: s.x * kx, y: s.y * ky, w: s.w * kx, h: s.h * ky, ax: s.ax * kx, ay: s.ay * ky };
      }
      // The player's ship, from the full-size art.
      const sh = ATLAS.sprites.ship;
      const ks = shipPx / sh.w;
      const sc = canvas(sh.w * ks, sh.h * ks);
      const sx = sc.getContext('2d');
      sx.imageSmoothingEnabled = true;
      sx.imageSmoothingQuality = 'high';
      sx.drawImage(this.atlasImg, sh.x, sh.y, sh.w, sh.h, 0, 0, sc.width, sc.height);
      map.ship = { img: sc, x: 0, y: 0, w: sc.width, h: sc.height, ax: sc.width / 2, ay: sc.height / 2 };
    }
    map.tree_s = tree(px, 0.72, 0);
    map.tree_m = tree(px, 0.95, 0);
    map.tree_l = tree(px, 1.2, 0);
    map.xmas_a = tree(px, 1.1, 1);
    map.xmas_b = tree(px, 1.1, 2);
    map.gift_r = gift(px, [170, 44, 56], [226, 190, 104]);
    map.gift_g = gift(px, [30, 112, 90], [200, 56, 66], 0.42, 0.44);
    map.gift_b = gift(px, [48, 92, 176], [176, 196, 236], 0.38, 0.28);
    map.gift_w = gift(px, [160, 180, 224], [186, 48, 60], 0.46, 0.3);
    map.cane = cane(px);
    map.snowman = snowman(px);
    map.lamp_r = lamp(px, '#ff5a4f');
    map.lamp_g = lamp(px, '#63f09a');
    map.lamp_w = lamp(px, '#fff0b8');
    this.map = map;
  }

  // Draw sprite `name` with its anchor at device-pixel position (x, y).
  draw(ctx, name, x, y, alpha = 1) {
    const s = this.map[name];
    if (!s) return;
    if (alpha !== 1) {
      const old = ctx.globalAlpha;
      ctx.globalAlpha = old * alpha;
      ctx.drawImage(s.img, s.x, s.y, s.w, s.h, Math.round(x - s.ax), Math.round(y - s.ay), s.w, s.h);
      ctx.globalAlpha = old;
    } else {
      ctx.drawImage(s.img, s.x, s.y, s.w, s.h, Math.round(x - s.ax), Math.round(y - s.ay), s.w, s.h);
    }
  }
}
