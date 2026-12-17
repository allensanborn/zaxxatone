#!/usr/bin/env python3
"""Build the app icons in assets/icons/ from Kenney's Space Kit render of the player's ship.

The same source pack and the same recolouring as tools/build-atlas.py (see there for how to
fetch the pack), so the icon is the ship as it is in the game:
    python3 -m pip install -r tools/requirements.txt
    python3 tools/build-icons.py <path-to>/assets/Isometric

Writes, all PNG:
    icon-512.png, icon-192.png   the ship on the night sky with its green trail and sparks, for
                                 any place an icon is shown
    maskable-512.png             the same with the ship smaller, so that a phone that cuts the
                                 icon to a circle or a squircle cuts only sky
    apple-touch-icon.png (180)   for an iPhone or iPad's Home Screen (which wants no transparency)
    icon-32.png                  the tab icon
Nothing about the picture is random: the same pack gives the same files.
"""
import importlib.util
import random
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('build_atlas', HERE / 'build-atlas.py')
atlas = importlib.util.module_from_spec(spec)
spec.loader.exec_module(atlas)

SKY_EDGE = (6, 10, 28)  # the page's own background, #060a1c
SKY_MID = (24, 36, 84)
BIG = 1024  # drawn at this size, then scaled down


def sky(size):
    """A night sky: dark at the edges, a little lighter behind the ship, a few stars."""
    img = Image.new('RGB', (size, size), SKY_EDGE)
    glow = Image.new('L', (size, size), 0)
    d = ImageDraw.Draw(glow)
    d.ellipse((size * 0.12, size * 0.12, size * 0.88, size * 0.88), fill=255)
    glow = glow.filter(ImageFilter.GaussianBlur(size * 0.16))
    img.paste(Image.new('RGB', (size, size), SKY_MID), (0, 0), glow)
    rng = random.Random(1225)
    d = ImageDraw.Draw(img)
    for _ in range(46):
        x, y = rng.uniform(0.03, 0.97) * size, rng.uniform(0.03, 0.97) * size
        r = rng.choice((1.2, 1.6, 2.2)) * size / BIG
        tint = rng.choice(((255, 255, 255), (255, 214, 102), (255, 120, 120), (130, 255, 190)))
        d.ellipse((x - r, y - r, x + r, y + r), fill=tint)
    return img


GREEN = (53, 232, 138)
SPARKS = ((255, 59, 78), (43, 255, 138), (255, 210, 63))  # red, green and gold, as the engines throw them


def trail(size, stern, reach, rng):
    """The trail the ship leaves, as the game draws it: a line of where the pitch has been,
    green when it is in tune, with the sparks of the engines along it. Returns a picture the
    size of the sky with a transparent ground. `stern` is where it starts; it runs to the left
    for `reach` pixels, rising and falling a little as a played tune does."""
    import math

    sx, sy = stern
    pts = []
    n = 60
    for i in range(n + 1):
        k = i / n
        x = sx - k * reach
        y = sy + math.sin(k * 7.0 + 0.6) * size * 0.022 * (0.35 + k) + k * size * 0.03
        pts.append((x, y))
    layers = []
    # a wide soft glow, a bright line, a white-green core: each fades out towards its far end
    for width, colour, blur, alpha in ((0.110, GREEN, 0.032, 150), (0.056, GREEN, 0.003, 255), (0.020, (200, 255, 225), 0.0, 255)):
        layer = Image.new('RGBA', (size, size), (0, 0, 0, 0))
        d = ImageDraw.Draw(layer)
        for i in range(n):
            fade = 1.0 - (i / n) ** 2.4 * 0.95
            w = max(1, round(size * width * (0.55 + 0.45 * fade)))
            d.line((pts[i], pts[i + 1]), fill=colour + (round(alpha * fade),), width=w)
            r = w / 2
            d.ellipse((pts[i][0] - r, pts[i][1] - r, pts[i][0] + r, pts[i][1] + r), fill=colour + (round(alpha * fade),))
        layers.append(layer.filter(ImageFilter.GaussianBlur(size * blur)) if blur else layer)
    out = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    for layer in layers:
        out.alpha_composite(layer)
    # sparks: many and big near the ship, few and small further along
    glow = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    dots = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    dd = ImageDraw.Draw(dots)
    for _ in range(34):
        k = rng.random() ** 1.7
        x = sx - k * reach * 0.95 + rng.uniform(-0.02, 0.02) * size
        y = sy + math.sin(k * 7.0 + 0.6) * size * 0.022 * (0.35 + k) + k * size * 0.03 + rng.choice((-1, 1)) * rng.uniform(0.03, 0.11) * size * (0.5 + k)
        r = size * rng.uniform(0.009, 0.021) * (1.15 - 0.6 * k)
        c = rng.choice(SPARKS)
        gd.ellipse((x - r * 2.6, y - r * 2.6, x + r * 2.6, y + r * 2.6), fill=c + (120,))
        dd.ellipse((x - r, y - r, x + r, y + r), fill=c + (255,))
        dd.ellipse((x - r * 0.45, y - r * 0.45, x + r * 0.45, y + r * 0.45), fill=(255, 255, 255, 235))
    out.alpha_composite(glow.filter(ImageFilter.GaussianBlur(size * 0.008)))
    out.alpha_composite(dots)
    return out


def render(ship, width_share, reach_share):
    """The sky with the ship on it, the trail behind it and the engines' glow, at BIG pixels.
    The whole group (ship and trail) is centred, so that it can be sized to fit a safe zone."""
    img = sky(BIG).convert('RGBA')
    w = round(BIG * width_share)
    h = round(ship.height * w / ship.width)
    small = ship.resize((w, h), Image.LANCZOS)
    reach = BIG * reach_share
    # the group runs from the end of the trail to the bow of the ship
    # (the trail starts at 0.08 of the ship's width in from its stern)
    x = round((BIG - (0.92 * w + reach)) / 2 + reach - 0.08 * w)
    y = (BIG - h) // 2 - round(BIG * 0.03)
    stern = (x + w * 0.08, y + h * 0.80)
    # the glow of the engines, gold, under the stern (the lower left of the picture)
    halo = Image.new('RGBA', (BIG, BIG), (0, 0, 0, 0))
    d = ImageDraw.Draw(halo)
    cx, cy, r = x + w * 0.26, y + h * 0.80, w * 0.30
    d.ellipse((cx - r, cy - r * 0.6, cx + r, cy + r * 0.6), fill=(255, 190, 70, 170))
    img.alpha_composite(halo.filter(ImageFilter.GaussianBlur(BIG * 0.035)))
    img.alpha_composite(trail(BIG, stern, reach, random.Random(1224)))
    # a soft shadow, so the ship stands off the sky
    shadow = Image.new('RGBA', (BIG, BIG), (0, 0, 0, 0))
    shadow.paste((0, 0, 0, 120), (x, y + round(BIG * 0.015)), small.split()[3])
    img.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(BIG * 0.012)))
    img.alpha_composite(small, (x, y))
    return img.convert('RGB')


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    src = Path(sys.argv[1])
    out = HERE.parent / 'assets' / 'icons'
    out.mkdir(parents=True, exist_ok=True)
    full = atlas.recolour(Image.open(src / 'craft_speederA_NE.png').convert('RGBA'), 'red', False, False)
    ship = full.crop(full.getchannel('A').getbbox())
    plain = render(ship, 0.50, 0.44)
    safe = render(ship, 0.38, 0.34)  # ship and trail inside the circle that is a fifth in from every side
    for name, picture, size in (
        ('icon-512.png', plain, 512),
        ('icon-192.png', plain, 192),
        ('maskable-512.png', safe, 512),
        ('apple-touch-icon.png', plain, 180),
        ('icon-32.png', render(ship, 0.50, 0.40), 32),
    ):
        picture.resize((size, size), Image.LANCZOS).save(out / name, optimize=True)
        print('wrote', out / name, size)


if __name__ == '__main__':
    main()
