# FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
# SPDX-License-Identifier: Apache-2.0
"""Draws the pictures of the installer: the fennec of the program's icon over the hills of its graph. Run here again after changing the icon."""
from math import exp
from PIL import Image, ImageDraw

BACK, HILLS = "#1d1c20", ["#4e2d1c", "#8a4824", "#c37433"]
SMOOTH = 8  # drawn this many times larger


def hill(t, at, width):
    return exp(-(((t - at) / width) ** 2))


def picture(name, width, height, fennec, left, top, hills):
    w, h = width * SMOOTH, height * SMOOTH
    image = Image.new("RGB", (w, h), BACK)
    draw = ImageDraw.Draw(image)
    for i, colour in enumerate(HILLS):
        base = height - hills * (0.95 - 0.33 * i)
        line = [(x, (base - hills * (0.34 * hill(x / w, 0.2 + 0.3 * i, 0.2) + 0.2 * hill(x / w, 0.95 - 0.35 * i, 0.16))) * SMOOTH) for x in range(0, w + SMOOTH, SMOOTH)]
        draw.polygon([(0, h), *line, (w, h)], fill=colour)
    # The installer understands nothing newer than this format, and it knows nothing about transparency.
    image = image.resize((width, height), Image.LANCZOS)
    icon = Image.open("../icons/icon.png").convert("RGBA").resize((fennec, fennec), Image.LANCZOS)
    image.paste(icon, (left, top), icon)
    image.save(name)


picture("sidebar.bmp", 164, 314, fennec=116, left=24, top=62, hills=88)
picture("header.bmp", 150, 57, fennec=44, left=98, top=6, hills=15)
