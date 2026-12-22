#!/usr/bin/env python3
"""海报处理工具：豆瓣大图重试下载、WebP 转高质量 JPEG、网站双尺寸 WebP 生成、Drive 去重。"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

from movie_fetchers import http_get


def _detect_format(data: bytes) -> str:
    if data[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return "unknown"


def download_and_convert_poster(poster_url: str, out_jpg: Path) -> dict[str, Any]:
    """下载豆瓣主海报大图（不裁切、不加水印）；若是 WebP/PNG 自动转为高质量 JPEG。"""
    data = http_get(
        poster_url,
        headers={"Referer": "https://movie.douban.com/", "Accept": "image/jpeg,image/webp,image/*,*/*;q=0.8"},
        timeout=25,
        retries=3,
    )
    fmt = _detect_format(data)
    if fmt == "unknown":
        raise ValueError(f"下载内容不是有效图片（前 16 字节：{data[:16]!r}）")

    out_jpg.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "jpeg":
        out_jpg.write_bytes(data)
        return {"source_format": "jpeg", "converted": False, "bytes": len(data)}

    try:
        from io import BytesIO
        from PIL import Image
    except ImportError as e:
        raise RuntimeError("收到 WebP/PNG 海报，需要 Pillow 转换为 JPEG，请先安装：pip install Pillow") from e

    with Image.open(BytesIO(data)) as im:
        rgb = im.convert("RGB")
        rgb.save(out_jpg, "JPEG", quality=92, subsampling=0, optimize=True)
        w, h = rgb.size
    return {"source_format": fmt, "converted": True, "bytes": out_jpg.stat().st_size, "width": w, "height": h}


def generate_site_poster_variants(src_jpg: Path, posters_dir: Path, pid: str) -> dict[str, Any]:
    """生成网站所需的 pNNN.jpg / pNNN.webp / pNNN-t.jpg / pNNN-t.webp（保持原图比例不裁切）。"""
    try:
        from PIL import Image
    except ImportError as e:
        raise RuntimeError("生成网站海报与 WebP 需要 Pillow，请先安装：pip install Pillow") from e

    posters_dir.mkdir(parents=True, exist_ok=True)
    full_jpg = posters_dir / f"{pid}.jpg"
    full_webp = posters_dir / f"{pid}.webp"
    thumb_jpg = posters_dir / f"{pid}-t.jpg"
    thumb_webp = posters_dir / f"{pid}-t.webp"

    with Image.open(src_jpg) as im:
        rgb = im.convert("RGB")
        w, h = rgb.size
        # 详情页海报：最大高 720（与现有 p001..p105 一致），不裁切
        if h > 720:
            new_w = max(1, round(w * (720 / h)))
            full_im = rgb.resize((new_w, 720), Image.Resampling.LANCZOS)
        else:
            full_im = rgb
        full_im.save(full_jpg, "JPEG", quality=86, optimize=True)
        full_im.save(full_webp, "WEBP", quality=78, method=6)

        # 列表缩略图：高 360 等比缩放，不裁切
        tw = max(1, round(w * (360 / h))) if h > 0 else 240
        th = 360
        thumb_im = rgb.resize((tw, th), Image.Resampling.LANCZOS)
        thumb_im.save(thumb_jpg, "JPEG", quality=82, optimize=True)
        thumb_im.save(thumb_webp, "WEBP", quality=72, method=6)

    return {
        "poster": f"assets/posters/{pid}.jpg",
        "thumb": f"assets/posters/{pid}-t.jpg",
        "thumbW": tw,
        "thumbH": th,
    }


def find_drive_poster(folder_id: str, filename: str) -> list[dict[str, Any]]:
    """通过 gdrive readonly 在 Drive 海报文件夹中查重，返回所有同名文件列表。"""
    exe = shutil.which("gdrive") or "gdrive"
    res = subprocess.run(
        [exe, "readonly", "search", "--parent-id", folder_id, "--name-exact", filename, "--json"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    items = json.loads(res.stdout or "[]")
    return items if isinstance(items, list) else []
