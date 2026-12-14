#!/usr/bin/env python3
# 生成主站图标：黑底切角方块 + 故障风像素 Guo（青品红错位、切片位移、像素化）
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import os, random

S = 1024
CUT = 220
CYAN = (0, 240, 255)
MAGENTA = (255, 45, 149)
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
random.seed(1225)

def gradient(size):
    g = Image.new("RGB", (size, size))
    px = g.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            px[x, y] = tuple(int(CYAN[i] + (MAGENTA[i] - CYAN[i]) * t) for i in range(3))
    return g

def cut_square_mask(size, cut, inset=0):
    m = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(m)
    d.polygon([(inset, inset), (size - cut - inset, inset), (size - inset, cut + inset),
               (size - inset, size - inset), (inset, size - inset)], fill=255)
    return m

grad = gradient(S)
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
black = Image.new("RGBA", (S, S), (5, 5, 12, 255))
img.paste(black, (0, 0), cut_square_mask(S, CUT))

# 渐变描边
border = 34
frame = Image.new("RGBA", (S, S), (0, 0, 0, 0))
frame.paste(grad, (0, 0), cut_square_mask(S, CUT))
inner = Image.new("RGBA", (S, S), (5, 5, 12, 255))
frame.paste(inner, (0, 0), cut_square_mask(S, CUT - border // 2, inset=border))
img = Image.alpha_composite(img, frame)

# Guo 字形蒙版
font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 340)
mask = Image.new("L", (S, S), 0)
md = ImageDraw.Draw(mask)
bbox = md.textbbox((0, 0), "Guo", font=font)
w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
md.text(((S - w) / 2 - bbox[0], (S - h) / 2 - bbox[1]), "Guo", font=font, fill=255)

def colored(mask_img, color):
    layer = Image.new("RGBA", (S, S), color + (255,))
    layer.putalpha(mask_img)
    return layer

def shifted(layer, dx, dy):
    out = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    out.paste(layer, (dx, dy))
    return out

# 故障三层：青左上错位、品红右下错位、主层渐变
letters = Image.new("RGBA", (S, S), (0, 0, 0, 0))
letters = Image.alpha_composite(letters, shifted(colored(mask, CYAN), -26, -10))
letters = Image.alpha_composite(letters, shifted(colored(mask, MAGENTA), 26, 10))
main = Image.new("RGBA", (S, S), (0, 0, 0, 0))
main.paste(grad, (0, 0), mask)
letters = Image.alpha_composite(letters, main)

# 切片位移：随机几条横带左右错位
for _ in range(7):
    y0 = random.randint(280, 720)
    bh = random.randint(14, 46)
    dx = random.choice([-64, -44, 44, 64])
    band = letters.crop((0, y0, S, y0 + bh))
    letters.paste(Image.new("RGBA", (S, bh), (0, 0, 0, 0)), (0, y0))
    letters.paste(band, (dx, y0), band)

# 像素化：缩小再最近邻放大
small = letters.resize((128, 128), Image.BILINEAR)
letters = small.resize((S, S), Image.NEAREST)

# 辉光 + 主体
glow = letters.filter(ImageFilter.GaussianBlur(30))
img = Image.alpha_composite(img, glow)
img = Image.alpha_composite(img, letters)

# 扫描线
scan = Image.new("RGBA", (S, S), (0, 0, 0, 0))
sd = ImageDraw.Draw(scan)
for y in range(0, S, 8):
    sd.line([(0, y), (S, y)], fill=(0, 0, 0, 46), width=3)
scan.putalpha(Image.composite(scan.split()[3], Image.new("L", (S, S), 0), cut_square_mask(S, CUT)))
img = Image.alpha_composite(img, scan)

img.resize((180, 180), Image.LANCZOS).save(os.path.join(ROOT, "apple-touch-icon.png"))
img.resize((512, 512), Image.LANCZOS).save(os.path.join(ROOT, "icon-512.png"))
img.save(os.path.join(ROOT, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48)])
print("done")
