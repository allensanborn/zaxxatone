#!/usr/bin/env python3
"""Build the app icons in assets/icons/ from Kenney's Space Kit render of the player's ship.

The same source pack and the same recolouring as tools/build-atlas.py (see there for how to
fetch the pack), so the icon is the ship as it is in the game:
    python3 -m pip install -r tools/requirements.txt
    python3 tools/build-icons.py <path-to>/assets/Isometric

Writes, all PNG:
    icon-512.png, icon-192.png   the ship on the night sky, for any place an icon is shown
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


def render(ship, width_share, glow_share=0.5):
    """The sky with the ship on it, its engine glow behind it, at BIG pixels."""
    img = sky(BIG).convert('RGBA')
    w = round(BIG * width_share)
    h = round(ship.height * w / ship.width)
    small = ship.resize((w, h), Image.LANCZOS)
    x, y = (BIG - w) // 2, (BIG - h) // 2 + round(BIG * 0.01)
    # the glow of the engines, gold, under the stern (the lower left of the picture)
    halo = Image.new('RGBA', (BIG, BIG), (0, 0, 0, 0))
    d = ImageDraw.Draw(halo)
    cx, cy, r = x + w * 0.30, y + h * 0.78, w * glow_share * 0.5
    d.ellipse((cx - r, cy - r * 0.6, cx + r, cy + r * 0.6), fill=(255, 190, 70, 150))
    halo = halo.filter(ImageFilter.GaussianBlur(BIG * 0.035))
    img.alpha_composite(halo)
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
    plain = render(ship, 0.70)
    safe = render(ship, 0.54)  # inside the circle that is a fifth in from every side
    for name, picture, size in (
        ('icon-512.png', plain, 512),
        ('icon-192.png', plain, 192),
        ('maskable-512.png', safe, 512),
        ('apple-touch-icon.png', plain, 180),
        ('icon-32.png', render(ship, 0.86, 0.3), 32),
    ):
        picture.resize((size, size), Image.LANCZOS).save(out / name, optimize=True)
        print('wrote', out / name, size)


if __name__ == '__main__':
    main()
