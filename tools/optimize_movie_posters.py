#!/usr/bin/env python3
"""Generate WebP companions for movie posters.

The JPG files remain as the universal fallback used by <picture>; browsers
that support WebP download the much smaller .webp companion instead.
Requires Pillow with WebP support.
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
POSTERS = ROOT / "movie" / "assets" / "posters"


def convert(source: Path, quality: int) -> tuple[int, int]:
    target = source.with_suffix(".webp")
    with Image.open(source) as image:
        image.convert("RGB").save(target, "WEBP", quality=quality, method=6)
    return source.stat().st_size, target.stat().st_size


def main() -> None:
    totals = {"thumb": [0, 0, 0], "poster": [0, 0, 0]}
    for source in sorted(POSTERS.glob("*.jpg")):
        kind = "thumb" if source.stem.endswith("-t") else "poster"
        quality = 72 if kind == "thumb" else 78
        original, optimized = convert(source, quality)
        totals[kind][0] += 1
        totals[kind][1] += original
        totals[kind][2] += optimized

    for kind, (count, original, optimized) in totals.items():
        saved = 100 - (optimized / original * 100 if original else 0)
        print(f"{kind}: {count} files, {original} -> {optimized} bytes ({saved:.1f}% smaller)")


if __name__ == "__main__":
    main()
