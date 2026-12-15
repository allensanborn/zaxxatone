// Scenery layout: which sprite stands on which ground tile.
//
// Purely a function of the tile coordinates, so the world is endless, needs no
// level data, and looks the same every time a song is replayed.
//
// Axes: x runs along the runway (the direction of flight), y across it.
// The runway is the strip -1 <= y <= 1; the flight plane is y = 0.
// "Back" (y < 0) is drawn behind the notes, "front" (y > 0) in front of them,
// so nothing tall is placed on the front rows nearest the runway.

export const RUNWAY_HALF = 1; // tiles from the centre line to the runway edge
export const BACK_ROWS = 7; // tiles of ground behind the runway
export const FRONT_ROWS = 5; // tiles of ground in front of it
export const BACK_EDGE = -(RUNWAY_HALF + BACK_ROWS);
export const FRONT_EDGE = RUNWAY_HALF + FRONT_ROWS;

export function hash2(i, j, seed = 0) {
  let h = (Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263) + Math.imul(seed | 0, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return h >>> 0;
}

export function rand(i, j, seed = 0) {
  return hash2(i, j, seed) / 4294967296;
}

const pick = (list, r) => list[Math.min(list.length - 1, Math.floor(r * list.length))];

// What the back side of each stretch of runway is about.
const BACK_ZONES = [
  { name: 'forest', big: [], bigChance: 0, small: ['tree_l', 'tree_m', 'tree_m', 'tree_s', 'tree_l', 'rock_a', 'xmas'], density: 0.5 },
  { name: 'hangars', big: ['hangar', 'hangar_b', 'hangar_wide', 'hangar_long'], bigChance: 0.55, small: ['barrels', 'barrels_b', 'rover', 'astro_a', 'astro_c', 'generator', 'tree_s'], density: 0.22 },
  { name: 'launch', big: ['rocket', 'pad_high', 'scaffold', 'tower', 'cargo'], bigChance: 0.42, small: ['barrels', 'astro_b', 'generator', 'pad', 'antenna', 'gift_r'], density: 0.2 },
  { name: 'comms', big: ['dish', 'dish_b', 'tower', 'dome', 'dome_b'], bigChance: 0.45, small: ['antenna', 'generator', 'rock_b', 'astro_d', 'tree_s', 'crystal_a'], density: 0.22 },
  { name: 'village', big: ['dome', 'dome_b', 'hangar_b', 'xmas'], bigChance: 0.4, small: ['gift_r', 'gift_g', 'gift_b', 'gift_w', 'cane', 'snowman', 'tree_m', 'xmas', 'astro_a'], density: 0.34 },
  { name: 'ice', big: ['racer', 'cargo'], bigChance: 0.1, small: ['crystal_a', 'crystal_b', 'rock_a', 'rock_b', 'rock_c', 'pebbles', 'crater', 'crater_b', 'tree_s'], density: 0.3 },
];

// The front side only ever gets low things.
const FRONT_ZONES = [
  { small: ['tree_s', 'tree_m', 'rock_a', 'pebbles', 'tree_s'], density: 0.3 },
  { small: ['gift_r', 'gift_g', 'gift_b', 'gift_w', 'cane', 'snowman', 'tree_s'], density: 0.3 },
  { small: ['crystal_a', 'crystal_b', 'rock_b', 'rock_c', 'pebbles', 'crater'], density: 0.26 },
  { small: ['barrels', 'barrels_b', 'rover', 'astro_a', 'astro_b', 'astro_c', 'astro_d', 'pad'], density: 0.2 },
];
const FRONT_TALL = ['tree_m', 'tree_l', 'dome_b', 'antenna', 'xmas', 'generator'];

const ZONE_LEN = 8;
const FLAT = new Set(['crater', 'crater_b', 'pebbles', 'pad']);

// Everything standing on column i (one tile of runway length), as a list of
// { x, y, name, tw } with x/y in tile units. `tw` marks sprites that twinkle.
function column(i, seed) {
  const out = [];
  const zi = Math.floor(i / ZONE_LEN);
  const back = BACK_ZONES[hash2(zi, 11, seed) % BACK_ZONES.length];
  const front = FRONT_ZONES[hash2(zi, 23, seed) % FRONT_ZONES.length];

  // --- back side: rows from the runway outwards. Row 0 is the shoulder and stays clear.
  for (let r = 1; r < BACK_ROWS; r++) {
    const j = -(RUNWAY_HALF + r) - 1; // tile index across; tile spans y in [j, j + 1]
    // big things sit on the shared corner of a 2x2 block, one per block at most
    const bi = Math.floor(i / 2);
    const bj = Math.floor(j / 2);
    const blockBig = back.bigChance > 0 && rand(bi, bj, seed + 5) < back.bigChance;
    if (blockBig) {
      if (i === bi * 2 && j === bj * 2) {
        const name = pick(back.big, rand(bi, bj, seed + 6));
        out.push({ x: i + 1, y: j + 1, name });
      }
      continue;
    }
    const p = rand(i, j, seed + 1);
    // thin the scenery out towards the far edge so the notes read against open sky
    const density = back.density * (r >= BACK_ROWS - 2 ? 0.55 : 1);
    if (p < density) {
      const name = pick(back.small, rand(i, j, seed + 2));
      out.push({
        x: i + 0.5 + (rand(i, j, seed + 3) - 0.5) * 0.36,
        y: j + 0.5 + (rand(i, j, seed + 4) - 0.5) * 0.36,
        name,
      });
    }
  }

  // --- front side
  for (let r = 1; r < FRONT_ROWS; r++) {
    const j = RUNWAY_HALF + r;
    const p = rand(i, j, seed + 1);
    if (p < front.density) {
      let name = pick(front.small, rand(i, j, seed + 2));
      if (r >= 3 && rand(i, j, seed + 7) < 0.28) name = pick(FRONT_TALL, rand(i, j, seed + 8));
      out.push({
        x: i + 0.5 + (rand(i, j, seed + 3) - 0.5) * 0.36,
        y: j + 0.5 + (rand(i, j, seed + 4) - 0.5) * 0.36,
        name,
      });
    }
  }

  for (const o of out) {
    if (o.name === 'xmas') {
      o.name = 'xmas_a';
      o.alt = 'xmas_b';
      o.phase = hash2(Math.round(o.x * 4), Math.round(o.y * 4), seed + 9) % 2;
    }
    o.flat = FLAT.has(o.name);
    o.depth = o.y - o.x;
  }
  return out;
}

export class World {
  constructor(seed = 1) {
    this.seed = seed;
    this.cache = new Map();
  }

  column(i) {
    let c = this.cache.get(i);
    if (!c) {
      c = column(i, this.seed);
      this.cache.set(i, c);
      if (this.cache.size > 600) {
        // forget the oldest half; columns are cheap to rebuild
        let n = 0;
        for (const k of this.cache.keys()) {
          this.cache.delete(k);
          if (++n > 300) break;
        }
      }
    }
    return c;
  }
}
