#!/usr/bin/env python3
"""Generate WinPad icons (app icon 512px and tray icon 32px)."""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ASSETS = Path(__file__).resolve().parent.parent / "assets"
BG = (13, 17, 23, 255)
CARD = (23, 27, 35, 255)
ACCENT = (85, 255, 136, 255)
ACCENT_DIM = (85, 255, 136, 90)


def rounded_rect_mask(size, radius):
    mask = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(mask)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return mask


def make(size, path, bars=(0.34, 0.62, 1.0, 0.74, 0.46)):
    scale = 4  # supersampling
    S = size * scale
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    radius = int(S * 0.225)
    d.rounded_rectangle([0, 0, S - 1, S - 1], radius=radius, fill=BG)
    # subtle inner border
    d.rounded_rectangle([S * 0.018, S * 0.018, S * 0.982, S * 0.982],
                        radius=radius - int(S * 0.012),
                        outline=(85, 255, 136, 38), width=int(S * 0.008))
    # glow behind bars
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.rounded_rectangle([S * 0.16, S * 0.56, S * 0.84, S * 0.68], radius=int(S * 0.06), fill=ACCENT_DIM)
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.055))
    img.alpha_composite(glow)
    # equalizer bars (a "pad" you tap)
    d = ImageDraw.Draw(img)
    n = len(bars)
    bw = int(S * 0.088)
    gap = int(S * 0.052)
    total = n * bw + (n - 1) * gap
    x = (S - total) // 2
    cy = S * 0.5
    max_h = S * 0.52
    for frac in bars:
        h = int(max_h * frac)
        top = int(cy - h / 2)
        bot = int(cy + h / 2)
        d.rounded_rectangle([x, top, x + bw, bot], radius=bw // 2, fill=ACCENT)
        x += bw + gap
    mask = rounded_rect_mask(S, radius)
    img.putalpha(Image.composite(img.getchannel("A"), Image.new("L", (S, S), 0), mask))
    img = img.resize((size, size), Image.LANCZOS)
    img.save(path)
    print(path)


make(512, ASSETS / "icon.png")
make(256, ASSETS / "icon-256.png", bars=(0.34, 0.62, 1.0, 0.74, 0.46))
make(32, ASSETS / "tray.png", bars=(0.4, 0.75, 1.0, 0.6, 0.8))
