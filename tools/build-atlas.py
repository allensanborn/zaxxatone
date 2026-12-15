#!/usr/bin/env python3
"""Build assets/atlas.png + assets/atlas.json from Kenney's Space Kit isometric renders.

The source pack (CC0, https://kenney.nl/assets/space-kit) is not committed. Fetch it with
    npm pack @anabis/kenney-space-kit-mirror@2.0.0
unpack it somewhere, and pass the path of its assets/Isometric folder:
    python3 -m pip install -r tools/requirements.txt
    python3 tools/build-atlas.py <path-to>/assets/Isometric

Every source image is a 512x512 render from the same camera, so the tile the model stands on
is always the 130x65 diamond centred at (256, 315.5). That point becomes each sprite's anchor.
Sprites are recoloured (orange trim -> holiday red/green, Mars rock -> snow) and scenery gets a
cool moonlight tint so the bright gameplay elements stand out against it.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ANCHOR = (256.0, 315.5)
TILE_W = 130
ATLAS_W = 1024
PAD = 2

# name, source (or list of (source, dy) layers stacked bottom-up), trim colour, rock->snow, moonlight tint
SPRITES = [
    ('ship', 'craft_speederA_NE', 'red', False, False),
    ('cargo', 'craft_cargoA_SE', 'green', False, True),
    ('racer', 'craft_racer_SW', 'red', False, True),
    ('hangar', 'hangar_smallA_SE', 'red', False, True),
    ('hangar_b', 'hangar_smallB_SE', 'green', False, True),
    ('hangar_wide', 'hangar_largeA_SE', 'red', False, True),
    ('hangar_long', 'hangar_largeB_SE', 'green', False, True),
    ('dome', 'hangar_roundGlass_SE', 'red', False, True),
    ('dome_b', 'hangar_roundB_SE', 'green', False, True),
    ('dish', 'satelliteDish_large_SE', 'red', False, True),
    ('dish_b', 'satelliteDish_detailed_SW', 'green', False, True),
    ('generator', 'machine_generatorLarge_SE', 'red', False, True),
    ('antenna', 'machine_wirelessCable_SE', 'green', False, True),
    ('tower', 'chimney_detailed_SE', 'red', False, True),
    ('scaffold', 'structure_detailed_SE', 'red', False, True),
    ('pad', 'platform_large_NE', 'red', False, True),
    ('pad_high', 'platform_high_NE', 'green', False, True),
    ('barrels', 'barrels_SE', 'red', False, True),
    ('barrels_b', 'barrels_rail_SW', 'green', False, True),
    ('rover', 'rover_SE', 'red', False, True),
    ('gate', 'gate_complex_NE', 'red', False, True),
    ('ring_post', 'pipe_ringHigh_NW', 'green', False, True),
    ('rock_a', 'rock_largeA_NE', None, True, True),
    ('rock_b', 'rock_largeB_SE', None, True, True),
    ('rock_c', 'rock_NE', None, True, True),
    ('crystal_a', 'rock_crystalsLargeA_NE', None, True, True),
    ('crystal_b', 'rock_crystals_SE', None, True, True),
    ('pebbles', 'rocks_smallA_NE', None, True, True),
    ('crater', 'crater_NE', None, True, True),
    ('crater_b', 'craterLarge_NE', None, True, True),
    ('astro_a', 'astronautA_SE', 'red', False, True),
    ('astro_b', 'astronautB_SW', 'green', False, True),
    ('astro_c', 'astronautA_S', 'green', False, True),
    ('astro_d', 'astronautB_E', 'red', False, True),
    ('rocket', [('rocket_baseA_SE', 0), ('rocket_fuelA_SE', 80), ('rocket_topA_SE', 120)], 'red', False, True),
]

TRIM = {
    # hue (0..1), saturation scale, value scale
    'red': (356 / 360, 1.0, 0.93),
    'green': (152 / 360, 0.9, 0.74),
}
MOON = np.array([0.66, 0.76, 1.0], dtype=np.float32) * 0.86


def rgb_to_hsv(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx = rgb.max(-1)
    mn = rgb.min(-1)
    d = mx - mn
    h = np.zeros_like(mx)
    m = d > 1e-6
    rc = np.where(m, (mx - r) / np.where(m, d, 1), 0)
    gc = np.where(m, (mx - g) / np.where(m, d, 1), 0)
    bc = np.where(m, (mx - b) / np.where(m, d, 1), 0)
    h = np.where(mx == r, bc - gc, np.where(mx == g, 2.0 + rc - bc, 4.0 + gc - rc))
    h = (h / 6.0) % 1.0
    h = np.where(m, h, 0)
    s = np.where(mx > 1e-6, d / np.where(mx > 1e-6, mx, 1), 0)
    return h, s, mx


def hsv_to_rgb(h, s, v):
    i = np.floor(h * 6.0).astype(int) % 6
    f = h * 6.0 - np.floor(h * 6.0)
    p = v * (1 - s)
    q = v * (1 - s * f)
    t = v * (1 - s * (1 - f))
    r = np.choose(i, [v, q, p, p, t, v])
    g = np.choose(i, [t, v, v, q, p, p])
    b = np.choose(i, [p, p, t, v, v, q])
    return np.stack([r, g, b], -1)


def recolour(img, trim, snow, moon):
    arr = np.asarray(img).astype(np.float32) / 255.0
    rgb = arr[..., :3]
    h, s, v = rgb_to_hsv(rgb)
    deg = h * 360
    accent = (deg >= 24) & (deg <= 52) & (s > 0.45)
    rock = (deg >= 6) & (deg < 24) & (s > 0.38)
    if trim:
        th, ts, tv = TRIM[trim]
        h = np.where(accent, th, h)
        s = np.where(accent, np.clip(s * ts, 0, 1), s)
        v = np.where(accent, v * tv, v)
    if snow:
        h = np.where(rock, 214 / 360, h)
        s = np.where(rock, 0.07 + 0.16 * (1 - v), s)
        v = np.where(rock, 0.60 + 0.40 * v, v)
    out = hsv_to_rgb(h, s, v)
    if moon:
        out = out * MOON
    res = np.concatenate([np.clip(out, 0, 1), arr[..., 3:4]], -1)
    return Image.fromarray((res * 255 + 0.5).astype(np.uint8), 'RGBA')


def load(src_dir, spec):
    if isinstance(spec, str):
        return Image.open(src_dir / f'{spec}.png').convert('RGBA'), 0
    lift = max(dy for _, dy in spec)
    canvas = Image.new('RGBA', (512, 512 + lift), (0, 0, 0, 0))
    for name, dy in spec:
        canvas.alpha_composite(Image.open(src_dir / f'{name}.png').convert('RGBA'), (0, lift - dy))
    return canvas, lift


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    src_dir = Path(sys.argv[1])
    out_dir = Path(__file__).resolve().parent.parent / 'assets'
    out_dir.mkdir(exist_ok=True)

    items = []
    for name, spec, trim, snow, moon in SPRITES:
        img, lift = load(src_dir, spec)
        img = recolour(img, trim, snow, moon)
        box = img.getbbox()
        crop = img.crop(box)
        items.append({
            'name': name,
            'img': crop,
            'ax': round(ANCHOR[0] - box[0], 2),
            'ay': round(ANCHOR[1] + lift - box[1], 2),
        })

    # shelf packing, tallest first
    order = sorted(items, key=lambda it: -it['img'].height)
    x = y = PAD
    shelf = 0
    for it in order:
        w, h = it['img'].size
        if x + w + PAD > ATLAS_W:
            x = PAD
            y += shelf + PAD
            shelf = 0
        it['x'], it['y'] = x, y
        x += w + PAD
        shelf = max(shelf, h)
    height = y + shelf + PAD
    atlas = Image.new('RGBA', (ATLAS_W, height), (0, 0, 0, 0))
    meta = {'tile': TILE_W, 'sprites': {}}
    for it in items:
        atlas.alpha_composite(it['img'], (it['x'], it['y']))
        w, h = it['img'].size
        meta['sprites'][it['name']] = {'x': it['x'], 'y': it['y'], 'w': w, 'h': h, 'ax': it['ax'], 'ay': it['ay']}
    atlas.save(out_dir / 'atlas.png', optimize=True)
    (out_dir / 'atlas.json').write_text(json.dumps(meta, separators=(',', ':')) + '\n')
    print(f'atlas {ATLAS_W}x{height}, {len(items)} sprites, {(out_dir / "atlas.png").stat().st_size / 1024:.0f} KB')


if __name__ == '__main__':
    main()
