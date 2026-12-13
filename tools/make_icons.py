"""Erzeugt die Programmsymbole (braucht Pillow): python3 tools/make_icons.py"""
from pathlib import Path
from PIL import Image, ImageDraw

S = 1024
BLUE, GOLD, SKY, HILL = (23, 64, 90), (242, 184, 75), (205, 228, 238), (44, 138, 87)


def card(angle, photo):
    img = Image.new('RGBA', (S, S))
    d = ImageDraw.Draw(img)
    box = (300, 300, 724, 724)
    d.rounded_rectangle(box, 52, fill=(255, 255, 255))
    inner = (328, 328, 696, 696)
    if photo:
        pic = Image.new('RGBA', (S, S))
        p = ImageDraw.Draw(pic)
        p.rectangle(inner, fill=SKY)
        p.ellipse((560, 370, 645, 455), fill=GOLD)
        p.polygon([(328, 696), (328, 610), (460, 470), (570, 590), (620, 540), (696, 620), (696, 696)], fill=HILL)
        mask = Image.new('L', (S, S))
        ImageDraw.Draw(mask).rounded_rectangle(inner, 30, fill=255)
        img.paste(pic, (0, 0), mask)
    else:
        d.rounded_rectangle(inner, 30, fill=GOLD)
    return img.rotate(angle, Image.BICUBIC)


icon = Image.new('RGBA', (S, S), BLUE)
for angle, photo, pos in ((10, False, (-95, -70)), (-8, True, (85, 75))):
    layer = Image.new('RGBA', (S, S))
    layer.paste(card(angle, photo), pos)
    icon = Image.alpha_composite(icon, layer)
out = Path(__file__).resolve().parent.parent / 'icons'
out.mkdir(exist_ok=True)
for size in (180, 192, 512):
    icon.convert('RGB').resize((size, size), Image.LANCZOS).save(out / f'icon-{size}.png', optimize=True)
