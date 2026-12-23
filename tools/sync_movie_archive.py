#!/usr/bin/env python3
"""Obsidian《电影档案.md》校验、网站 /movie/ 同步与一键回滚工具。

严格遵守《电影档案》卡片模板 v1.2.1 与红线：
- 不编造任何评分、日期、字段；查不到即省略。
- 字段顺序：导演 / 编剧 / 主演 / 类型 / 制片国家/地区 / 语言 / 上映日期 / 片长 / 又名 / IMDb。
- 评价人数：>10万写到万保留一位小数；≤10万写千分位精确数；禁猫眼/Metacritic/超链接。
- 上映日期精确到 YYYY-MM-DD，保留括号标注，按最早日期升序检查。
- 同步前自动在 .backups/ 留快照，支持 --rollback 一键恢复。

用法示例：
  python tools/sync_movie_archive.py --md "path/to/电影档案.md" --check-only
  python tools/sync_movie_archive.py --from-drive --check-only
  python tools/sync_movie_archive.py --md "path/to/电影档案.md" --dry-run
  python tools/sync_movie_archive.py --md "path/to/电影档案.md" --apply
  python tools/sync_movie_archive.py --rollback
"""
from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
MOVIE_DIR = ROOT / "movie"
DATA_JS = MOVIE_DIR / "assets" / "js" / "data.js"
MANIFEST = MOVIE_DIR / "manifest.webmanifest"
MOVIE_INDEX = MOVIE_DIR / "index.html"
SITE_INDEX = ROOT / "index.html"
POSTERS_DIR = MOVIE_DIR / "assets" / "posters"
BACKUPS_DIR = ROOT / ".backups"

DEFAULT_DRIVE_FILE_ID = "1fAplA5EuO4wtofy1cBKd9Mch4vUt5eAu"

FIELD_ORDER = [
    "导演",
    "编剧",
    "主演",
    "类型",
    "制片国家/地区",
    "语言",
    "上映日期",
    "片长",
    "又名",
    "IMDb",
]
FIELD_INDEX = {name: i for i, name in enumerate(FIELD_ORDER)}

FIELD_MAP = {
    "导演": "director",
    "编剧": "writer",
    "主演": "cast",
    "类型": "genre",
    "制片国家/地区": "country",
    "语言": "language",
    "上映日期": "releaseDateRaw",
    "片长": "runtime",
    "又名": "aka",
    "IMDb": "imdbId",
}

CARD_RE = re.compile(
    r'<div style="border:1px solid[^"]*">.*?'
    r'<img\s+src="([^"]+)"[^>]*>.*?'
    r'<span style="background:#A63D40[^>]*>(.*?)</span><br>\s*'
    r'<span style="font-size:0\.9em;">(.*?)</span><br>\s*'
    r'<span style="font-size:0\.8em;[^>]*>(.*?)</span>\s*'
    r'</div>\s*</div>\s*</div>',
    re.S,
)


def md5_file(path: Path) -> str:
    h = hashlib.md5()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_count_text(text: str) -> tuple[float | None, str | None]:
    """解析评价人数并按 v1.2.1 规矩校验格式，返回 (数值, 警告信息)。"""
    s = text.strip()
    m_wan = re.match(r"^(\d+(?:\.\d+)?)万人评价$", s)
    if m_wan:
        raw_num = m_wan.group(1)
        val = float(raw_num) * 10000.0
        warn = None
        if val <= 100000:
            warn = f"人数 ≤10万 应保留千分位精确数，但写成了「{s}」"
        elif "." in raw_num and len(raw_num.split(".")[1]) != 1:
            warn = f"万人格式应保留 1 位小数，但写成了「{s}」"
        return val, warn

    m_exact = re.match(r"^([\d,]+)人评价$", s)
    if m_exact:
        raw_str = m_exact.group(1)
        val = float(raw_str.replace(",", ""))
        warn = None
        if val > 100000:
            warn = f"人数 >10万 应写到万保留一位小数，但写成了「{s}」"
        elif val >= 1000 and f"{int(val):,}" != raw_str:
            warn = f"人数缺少标准千分位逗号：「{s}」"
        return val, warn

    return None, f"无法识别的评价人数格式：「{s}」"


def parse_ratings(rate_html: str) -> tuple[dict[str, Any], list[str]]:
    text = html.unescape(re.sub(r"<[^>]+>", "", rate_html)).strip()
    warnings: list[str] = []
    if re.search(r"https?://|<a\b", rate_html, re.I):
        warnings.append("评分行包含超链接（违反纯文本红线）")
    if re.search(r"猫眼|Metacritic", text, re.I):
        warnings.append("评分行包含禁止平台（猫眼/Metacritic）")

    douban = {"score": None, "count": None}
    imdb = {"score": None, "count": None}
    rt = None

    for part in [p.strip() for p in text.split("｜") if p.strip()]:
        if part.startswith("豆瓣"):
            m = re.match(r"^豆瓣\s+(\d+(?:\.\d+)?)\s*(?:（旧）|\(旧\))?\s*(?:[·•]\s*(.+))?$", part)
            if m:
                douban["score"] = float(m.group(1))
                if m.group(2):
                    cnt_raw = re.sub(r"（旧）|\(旧\)", "", m.group(2)).strip()
                    cnt, w = parse_count_text(cnt_raw)
                    douban["count"] = cnt
                    if w:
                        warnings.append(f"豆瓣{w}")
            else:
                warnings.append(f"豆瓣评分格式异常：「{part}」")
        elif part.startswith("IMDb"):
            m = re.match(r"^IMDb\s+(\d+(?:\.\d+)?)\s*(?:（旧）|\(旧\))?\s*(?:[（(](.+?)[）)])?$", part)
            if m:
                imdb["score"] = float(m.group(1))
                if m.group(2):
                    cnt_raw = re.sub(r"（旧）|\(旧\)", "", m.group(2)).strip()
                    cnt, w = parse_count_text(cnt_raw)
                    imdb["count"] = cnt
                    if w:
                        warnings.append(f"IMDb {w}")
            else:
                warnings.append(f"IMDb 评分格式异常：「{part}」")
        elif "烂番茄" in part:
            m = re.search(r"烂番茄\s+(\d+)%", part)
            if m:
                rt = int(m.group(1))
            else:
                warnings.append(f"烂番茄评分格式异常：「{part}」")
        else:
            warnings.append(f"未识别评分分段：「{part}」")

    return {"douban": douban, "imdb": imdb, "rt": rt}, warnings


def parse_cards(md_text: str) -> tuple[list[dict[str, Any]], list[str], list[str]]:
    """解析全部卡片并返回 (cards, errors, warnings)。"""
    # 备注区（第一个独立 --- 行之后）不参与卡片解析
    body = re.split(r"\r?\n---\r?\n", md_text, maxsplit=1)[0]
    cards: list[dict[str, Any]] = []
    errors: list[str] = []
    warnings: list[str] = []

    seen_titles: set[str] = set()
    seen_imdb: set[str] = set()

    for idx, match in enumerate(CARD_RE.finditer(body), start=1):
        img_src = html.unescape(match.group(1).strip())
        title = html.unescape(match.group(2).strip())
        info_raw = match.group(3).strip()
        rate_raw = match.group(4).strip()

        if title in seen_titles:
            errors.append(f"[#{idx} {title}] 重复片名")
        seen_titles.add(title)

        if re.search(r"<a\b|https?://", info_raw, re.I):
            errors.append(f"[#{idx} {title}] 信息行包含超链接（违反纯文本红线）")

        fields: dict[str, str] = {}
        last_order = -1
        for line in re.split(r"<br\s*/?>\s*\r?\n?", info_raw):
            clean = html.unescape(line.strip())
            if not clean:
                continue
            if "：" not in clean:
                warnings.append(f"[#{idx} {title}] 信息行缺少中文冒号：「{clean}」")
                continue
            k, v = clean.split("：", 1)
            k, v = k.strip(), v.strip()
            if k not in FIELD_INDEX:
                warnings.append(f"[#{idx} {title}] 非标准字段「{k}」")
                continue
            pos = FIELD_INDEX[k]
            if pos < last_order:
                errors.append(f"[#{idx} {title}] 字段顺序错误：「{k}」出现在顺序之后")
            last_order = pos
            if not v:
                errors.append(f"[#{idx} {title}] 字段「{k}」留空占位（应整行省略）")
                continue
            fields[k] = v

        # 校验上映日期与括号标注
        raw_date = fields.get("上映日期", "")
        date_iso = ""
        year = 0
        m_date = re.match(r"^(\d{4}-\d{2}-\d{2})(.*)$", raw_date)
        if m_date:
            date_iso = m_date.group(1)
            year = int(date_iso[:4])
            suffix = m_date.group(2).strip()
            if not re.search(r"[（(].+[）)]", suffix):
                warnings.append(f"[#{idx} {title}] 上映日期缺少括号标注：「{raw_date}」")
        else:
            errors.append(f"[#{idx} {title}] 上映日期未精确到 YYYY-MM-DD：「{raw_date}」")

        imdb_id = fields.get("IMDb", "")
        if imdb_id:
            if not re.match(r"^tt\d+$", imdb_id):
                warnings.append(f"[#{idx} {title}] IMDb 编号格式异常：「{imdb_id}」")
            if imdb_id in seen_imdb:
                errors.append(f"[#{idx} {title}] 重复 IMDb 编号：{imdb_id}")
            seen_imdb.add(imdb_id)

        # 解析片长分钟数
        runtime_str = fields.get("片长", "")
        m_rt = re.search(r"(\d+)\s*分钟", runtime_str)
        runtime_min = int(m_rt.group(1)) if m_rt else 0

        # 解析评分
        ratings, r_warns = parse_ratings(rate_raw)
        for rw in r_warns:
            warnings.append(f"[#{idx} {title}] {rw}")
        if ratings["douban"]["score"] is None:
            warnings.append(f"[#{idx} {title}] 缺少豆瓣评分（确认是否为已看影片）")

        card: dict[str, Any] = {
            "title": title,
            "obsidianPoster": img_src,
            "director": fields.get("导演", ""),
            "writer": fields.get("编剧", ""),
            "cast": fields.get("主演", ""),
            "genre": fields.get("类型", ""),
            "country": fields.get("制片国家/地区", ""),
            "language": fields.get("语言", ""),
            "releaseDate": date_iso,
            "releaseDateRaw": raw_date,
            "dateNote": "",
            "year": year,
            "runtime": runtime_str,
            "runtimeMin": runtime_min,
            "aka": fields.get("又名", ""),
            "imdbId": imdb_id,
            "douban": ratings["douban"],
            "imdb": ratings["imdb"],
            "rt": ratings["rt"],
        }
        cards.append(card)

    # 校验上映日期整体升序（同系列聚在一起的情况给出提示而非阻断）
    out_of_order = []
    for i in range(1, len(cards)):
        prev_d, curr_d = cards[i - 1]["releaseDate"], cards[i]["releaseDate"]
        if prev_d and curr_d and curr_d < prev_d:
            out_of_order.append(
                f"#{i + 1}《{cards[i]['title']}》({curr_d}) 早于上一张 #{i}《{cards[i - 1]['title']}》({prev_d})"
            )
    if out_of_order:
        for item in out_of_order:
            warnings.append(f"[日期排序/系列归组提示] {item}")

    return cards, errors, warnings


def load_existing_data_js() -> dict[str, Any]:
    raw = DATA_JS.read_text(encoding="utf-8")
    prefix = "window.MOVIE_UNIVERSE = "
    idx = raw.index(prefix) + len(prefix)
    payload = raw[idx:].strip().rstrip(";")
    return json.loads(payload)


def fetch_from_drive(file_id: str, out_path: Path) -> dict[str, Any]:
    exe = shutil.which("gdrive") or "gdrive"
    info_res = subprocess.run(
        [exe, "readonly", "info", file_id, "--json"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    info = json.loads(info_res.stdout)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [exe, "readonly", "download", file_id, "--out", str(out_path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    return info


def make_backup(files: list[Path]) -> Path:
    stamp = datetime.now().strftime("movie-sync-%Y%m%d-%H%M%S")
    bdir = BACKUPS_DIR / stamp
    bdir.mkdir(parents=True, exist_ok=True)
    manifest: dict[str, str] = {}
    for f in files:
        if not f.exists():
            continue
        rel = f.relative_to(ROOT)
        dst = bdir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(f, dst)
        manifest[str(rel).replace("\\", "/")] = md5_file(f)
    (bdir / "_backup_meta.json").write_text(
        json.dumps({"createdAt": stamp, "files": manifest}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return bdir


def rollback_latest() -> int:
    if not BACKUPS_DIR.exists():
        print("没有找到任何备份目录 (.backups/)。", file=sys.stderr)
        return 1
    dirs = sorted([d for d in BACKUPS_DIR.iterdir() if d.is_dir() and d.name.startswith("movie-sync-")])
    if not dirs:
        print("没有可回滚的 movie-sync 备份。", file=sys.stderr)
        return 1
    latest = dirs[-1]
    meta = json.loads((latest / "_backup_meta.json").read_text(encoding="utf-8"))
    for rel_str, expect_md5 in meta["files"].items():
        src = latest / Path(rel_str)
        dst = ROOT / Path(rel_str)
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
        actual = md5_file(dst)
        if actual != expect_md5:
            print(f"[FAIL] MD5 不一致：{rel_str} (expected {expect_md5}, got {actual})", file=sys.stderr)
            return 2
        print(f"[RESTORED] {rel_str} (md5={actual})")
    print(f"已从 {latest.name} 一键回滚完成。")
    return 0


def build_synced_movies(
    cards: list[dict[str, Any]], existing: dict[str, Any]
) -> tuple[list[dict[str, Any]], list[str], list[str]]:
    by_imdb = {m["imdbId"]: m for m in existing["movies"] if m.get("imdbId")}
    by_title = {m["title"]: m for m in existing["movies"]}

    max_num = 0
    for m in existing["movies"]:
        mm = re.search(r"p(\d+)\.jpg$", m.get("poster", ""))
        if mm:
            max_num = max(max_num, int(mm.group(1)))

    out_movies: list[dict[str, Any]] = []
    added: list[str] = []
    missing_posters: list[str] = []

    for c in cards:
        old = (by_imdb.get(c["imdbId"]) if c["imdbId"] else None) or by_title.get(c["title"])
        if old:
            poster = old["poster"]
            thumb = old["thumb"]
            thumb_w = old.get("thumbW", 240)
            thumb_h = old.get("thumbH", 360)
        else:
            max_num += 1
            pid = f"p{max_num:03d}"
            poster = f"assets/posters/{pid}.jpg"
            thumb = f"assets/posters/{pid}-t.jpg"
            thumb_w, thumb_h = 240, 360
            added.append(f"{c['title']} -> {pid} (Obsidian: {c['obsidianPoster']})")
            if not (MOVIE_DIR / poster).exists():
                missing_posters.append(f"{c['title']} 缺少网站海报 {poster}")

        entry = {
            "title": c["title"],
            "poster": poster,
            "director": c["director"],
            "writer": c["writer"],
            "cast": c["cast"],
            "genre": c["genre"],
            "country": c["country"],
            "language": c["language"],
            "releaseDate": c["releaseDate"],
            "releaseDateRaw": c["releaseDateRaw"],
            "dateNote": c["dateNote"],
            "year": c["year"],
            "runtime": c["runtime"],
            "runtimeMin": c["runtimeMin"],
            "aka": c["aka"],
            "imdbId": c["imdbId"],
            "doubanId": old.get("doubanId", "") if old else "",
            "douban": c["douban"],
            "imdb": c["imdb"],
            "rt": c["rt"],
            "thumb": thumb,
            "thumbW": thumb_w,
            "thumbH": thumb_h,
        }
        out_movies.append(entry)

    return out_movies, added, missing_posters


def update_count_in_file(path: Path, old_count: int, new_count: int, min_y: int, max_y: int) -> bool:
    if not path.exists():
        return False
    txt = path.read_text(encoding="utf-8")
    new_txt = txt
    if old_count != new_count:
        new_txt = new_txt.replace(f"{old_count} 部", f"{new_count} 部")
        new_txt = new_txt.replace(f'data-count="{old_count}">{old_count}<', f'data-count="{new_count}">{new_count}<')
    new_txt = re.sub(r"1988[—–-]\d{4}", f"{min_y}–{max_y}", new_txt)
    if new_txt != txt:
        path.write_text(new_txt, encoding="utf-8")
        return True
    return False


def main() -> int:
    ap = argparse.ArgumentParser(description="电影档案 v1.2.1 校验、同步到网站与一键回滚")
    ap.add_argument("--md", type=Path, help="本地 电影档案.md 路径")
    ap.add_argument("--from-drive", action="store_true", help="通过 gdrive readonly 拉取云端最新版 电影档案.md")
    ap.add_argument("--drive-id", default=DEFAULT_DRIVE_FILE_ID, help="Google Drive 上 电影档案.md 的文件 ID")
    ap.add_argument("--check-only", action="store_true", help="仅做 v1.2.1 校验，不对比或写入网站")
    ap.add_argument("--dry-run", action="store_true", help="校验并预览同步差异，不写入文件")
    ap.add_argument("--apply", action="store_true", help="校验通过后留备份并写入网站文件")
    ap.add_argument("--rollback", action="store_true", help="从最近一次 .backups/ 快照一键回滚")
    args = ap.parse_args()

    if args.rollback:
        return rollback_latest()

    if args.from_drive:
        tmp_md = BACKUPS_DIR / "_drive_latest_movie_archive.md"
        info = fetch_from_drive(args.drive_id, tmp_md)
        print(f"[Drive] 已拉取最新版：{info.get('name')} | modifiedTime={info.get('modifiedTime')} | md5={md5_file(tmp_md)}")
        md_path = tmp_md
    elif args.md:
        md_path = args.md
    else:
        ap.error("请指定 --md <路径>、--from-drive 或 --rollback")

    if not md_path.exists():
        print(f"文件不存在：{md_path}", file=sys.stderr)
        return 1

    md_text = md_path.read_text(encoding="utf-8")
    cards, errors, warnings = parse_cards(md_text)

    print(f"解析卡片总数：{len(cards)} 张")
    print(f"校验错误：{len(errors)} 条 | 提示/警告：{len(warnings)} 条")
    for e in errors:
        print("  [ERROR]", e)
    for w in warnings:
        print("  [WARN] ", w)

    if args.check_only:
        return 1 if errors else 0

    existing = load_existing_data_js()
    out_movies, added, missing_posters = build_synced_movies(cards, existing)

    old_titles = {m["title"] for m in existing["movies"]}
    new_titles = {m["title"] for m in out_movies}
    removed = sorted(old_titles - new_titles)

    print(f"\n网站同步差异预览：现有 {len(existing['movies'])} 部 -> 目标 {len(out_movies)} 部")
    print(f"  新增：{len(added)} 部 | 移除：{len(removed)} 部 | 缺海报：{len(missing_posters)} 部")
    for a in added:
        print("  [+]", a)
    for r in removed:
        print("  [-]", r)
    for mp in missing_posters:
        print("  [POSTER]", mp)

    if errors:
        print("\n存在校验 ERROR，已阻止写入。请先修正卡片。", file=sys.stderr)
        return 1

    if not args.apply or args.dry_run:
        print("\n[dry-run] 未写入任何文件。加 --apply 执行正式同步（会自动留备份）。")
        return 0

    if missing_posters:
        print("\n存在缺失网站海报的新增影片，请先补齐海报文件后再 --apply。", file=sys.stderr)
        return 1

    backup_dir = make_backup([DATA_JS, MANIFEST, MOVIE_INDEX, SITE_INDEX])
    print(f"\n已创建同步前备份：{backup_dir}")

    payload = {
        "count": len(out_movies),
        "generatedAt": datetime.now().strftime("%Y-%m-%d"),
        "movies": out_movies,
    }
    DATA_JS.write_text(
        "// 由 tools/sync_movie_archive.py 自动生成，请勿手改。\n"
        + "window.MOVIE_UNIVERSE = "
        + json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        + ";\n",
        encoding="utf-8",
    )

    years = [m["year"] for m in out_movies if m["year"]]
    min_y, max_y = min(years), max(years)
    old_count = len(existing["movies"])
    for p in (MANIFEST, MOVIE_INDEX, SITE_INDEX):
        update_count_in_file(p, old_count, len(out_movies), min_y, max_y)

    print(f"同步完成：{DATA_JS} (md5={md5_file(DATA_JS)})")
    print("如需撤销，执行：python tools/sync_movie_archive.py --rollback")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
