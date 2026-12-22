#!/usr/bin/env python3
"""《电影档案》全自动加片工具（v2 · 严格遵守卡片模板 v1.2.1 与红线）。

核心能力：
1. 多源降级取数（维基百科 -> Wikidata -> 豆瓣直连/Wayback -> IMDb 官方 7 天缓存 -> 烂番茄）
2. 人工 JSON 兜底（--douban-json，适合刚上映无快照的新片或网页端 Gemini 整理结果）
3. 批量队列（--batch list.txt，单部失败不中断整批，记录断点状态）
4. 入库前强制跑 sync_movie_archive.parse_cards() 全量 v1.2.1 校验
5. 海报大图下载重试、WebP 转高质量 JPEG、Drive 海报文件夹查重
6. Drive 乐观锁：改前强制重下最新版留本地备份 -> 传前二次核对 modifiedTime -> 原位 update -> 回拉逐字节 MD5 核对
7. 一键联动本地网站 /movie/ 同步（--sync-site）与一键回滚（--rollback）

用法示例：
  python tools/add_movie.py "片名" --dry-run
  python tools/add_movie.py "片名" --douban-id 1292052 --imdb-id tt0111161 --dry-run
  python tools/add_movie.py "片名" --douban-json movie.json --dry-run
  python tools/add_movie.py "片名" --sync-site
  python tools/add_movie.py --batch queue.txt --dry-run
  python tools/add_movie.py --rollback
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
import time
from datetime import datetime
from pathlib import Path
from typing import Any

# 允许直接从任意工作目录运行
TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from movie_fetchers import (  # noqa: E402
    fetch_douban_subject,
    fetch_rotten_tomatoes_score,
    lookup_imdb_rating,
    resolve_douban_id_via_suggest,
    resolve_ids_via_wiki,
)
from poster_utils import (  # noqa: E402
    download_and_convert_poster,
    find_drive_poster,
    generate_site_poster_variants,
)
from sync_movie_archive import (  # noqa: E402
    BACKUPS_DIR,
    DEFAULT_DRIVE_FILE_ID,
    FIELD_ORDER,
    POSTERS_DIR,
    ROOT,
    load_existing_data_js,
    md5_file,
    parse_cards,
)

CACHE_DIR = ROOT / ".cache"
SUMMARY_JS = ROOT / "movie" / "assets" / "js" / "summary.js"
DEFAULT_WATCHLIST_ID = "1OwufTGnE_mkhdtav3a0SnpPLBGltr5Sp"
DEFAULT_POSTER_FOLDER_ID = "1a8Bh_EOk4HEpwwaADEaDGJi_Ipo4ZzDZ"


def upsert_movie_summaries(new_entries: dict[str, str], summary_js_path: Path = SUMMARY_JS) -> int:
    """将新增影片的真实豆瓣剧情简介合并写入 movie/assets/js/summary.js（不动 Obsidian）。"""
    clean = {k.strip(): v.strip() for k, v in new_entries.items() if k and v and v.strip()}
    if not clean:
        return 0
    existing: dict[str, str] = {}
    if summary_js_path.exists():
        raw = summary_js_path.read_text(encoding="utf-8")
        m = re.search(r"window\.MOVIE_SUMMARIES\s*=\s*(\{.*\})\s*;?\s*$", raw, re.S)
        if m:
            existing = json.loads(m.group(1))
    existing.update(clean)
    summary_js_path.parent.mkdir(parents=True, exist_ok=True)
    summary_js_path.write_text(
        "// 由 tools/fetch_summaries.py / tools/add_movie.py 自动生成（真实豆瓣剧情简介，按 imdbId 索引，按需懒加载）。\n"
        + "window.MOVIE_SUMMARIES = "
        + json.dumps(existing, ensure_ascii=False, separators=(",", ":"))
        + ";\n",
        encoding="utf-8",
    )
    return len(clean)

CJK_OR_JP_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
ASCII_LATIN_ONLY_RE = re.compile(r"^[\x20-\x7e\u00c0-\u024f]+$")


def fmt_vote_count(n: int | float | None) -> str:
    """严格遵循红线：>10万写到万保留一位小数；≤10万写千分位精确数。"""
    if n is None:
        return ""
    num = int(round(float(n)))
    if num > 100000:
        return f"{num / 10000:.1f}万人评价"
    return f"{num:,}人评价"


def _series_prefix(title: str) -> str:
    """提取可能的系列前缀（去掉尾部的数字、冒号副标题等）。"""
    base = re.split(r"[：:]", title, maxsplit=1)[0].strip()
    base = re.sub(r"\d+$", "", base).strip()
    return base if len(base) >= 2 else ""


def _series_keeps_english_aka(title: str, existing_cards: list[dict[str, Any]]) -> bool:
    """若同系列旧卡保留了英文又名，新卡也保留（保持系列一致）。"""
    pref = _series_prefix(title)
    if not pref:
        return False
    for c in existing_cards:
        if c["title"].startswith(pref) and c["title"] != title:
            aka = c.get("aka", "")
            for part in [p.strip() for p in aka.split("/") if p.strip()]:
                if ASCII_LATIN_ONLY_RE.match(part):
                    return True
    return False


def trim_aka(raw_aka: str, keep_english: bool) -> str:
    """又名修剪规矩：新卡只留中文和日文原名，修剪英文名；同系列已留英文则保留。"""
    if not raw_aka:
        return ""
    parts = [p.strip() for p in raw_aka.split("/") if p.strip()]
    if keep_english:
        return " / ".join(parts)
    kept = [p for p in parts if CJK_OR_JP_RE.search(p)]
    return " / ".join(kept)


def render_v121_card(movie: dict[str, Any], keep_english_aka: bool = False) -> str:
    """严格按卡片模板 v1.2.1 生成 HTML 卡片。"""
    title = movie["title"].strip()
    poster_rel = f"海报/{title}.jpg"
    fields: dict[str, str] = dict(movie["fields"])

    # 主演最多 5 位
    if fields.get("主演"):
        actors = [a.strip() for a in fields["主演"].split("/") if a.strip()][:5]
        fields["主演"] = " / ".join(actors)

    # 又名按规矩修剪
    if fields.get("又名"):
        trimmed = trim_aka(fields["又名"], keep_english=keep_english_aka)
        if trimmed:
            fields["又名"] = trimmed
        else:
            fields.pop("又名", None)

    info_lines: list[str] = []
    for key in FIELD_ORDER:
        val = (fields.get(key) or "").strip()
        if val:
            info_lines.append(f"{key}：{html.escape(val, quote=False)}")

    # 评分行（豆瓣 + IMDb + 烂番茄，无超链接，无猫眼/Metacritic）
    rate_parts: list[str] = []
    db_s = movie.get("douban_score")
    db_c = movie.get("douban_count")
    if db_s is not None:
        s_str = f"{db_s:g}" if float(db_s).is_integer() else f"{float(db_s):.1f}"
        if db_c:
            rate_parts.append(f"豆瓣 {s_str} · {fmt_vote_count(db_c)}")
        else:
            rate_parts.append(f"豆瓣 {s_str}")

    im_s = movie.get("imdb_score")
    im_c = movie.get("imdb_count")
    if im_s is not None:
        s_str = f"{float(im_s):.1f}"
        if im_c:
            rate_parts.append(f"IMDb {s_str}（{fmt_vote_count(im_c)}）")
        else:
            rate_parts.append(f"IMDb {s_str}")

    rt = movie.get("rt")
    if rt is not None:
        rate_parts.append(f"🍅 烂番茄 {int(rt)}%")

    info_html = "<br>\n".join(info_lines)
    rate_html = "｜".join(rate_parts)
    esc_title = html.escape(title, quote=True)

    return (
        '<div style="border:1px solid rgba(128,128,128,0.35); border-radius:10px; padding:14px; margin:12px 0; background:rgba(128,128,128,0.07);">\n'
        '<div style="display:flex; gap:12px; align-items:flex-start;">\n'
        f'<img src="{poster_rel}" alt="{esc_title}海报" style="width:220px; border-radius:6px;">\n'
        "<div>\n"
        f'<span style="background:#A63D40; color:#fff; padding:2px 8px; border-radius:4px; font-size:1.2em; font-weight:600;">{esc_title}</span><br>\n'
        f'<span style="font-size:0.9em;">{info_html}</span><br>\n'
        f'<span style="font-size:0.8em; color:#888888;">{rate_html}</span>\n'
        "</div>\n"
        "</div>\n"
        "</div>"
    )


def insert_card_into_archive(md_text: str, new_card_html: str, title: str, release_iso: str) -> tuple[str, int]:
    """按最早上映日期升序（兼顾同系列归组）插入卡片，严格保留尾部 --- 备注块。"""
    split_match = re.search(r"\r?\n---\r?\n", md_text)
    if split_match:
        body = md_text[: split_match.start()]
        tail = md_text[split_match.start() :]
    else:
        body = md_text
        tail = ""

    # 提取原文档里所有卡片块的起止 span
    from sync_movie_archive import CARD_RE

    matches = list(CARD_RE.finditer(body))
    cards, _, _ = parse_cards(md_text)
    if len(matches) != len(cards):
        raise RuntimeError(f"卡片解析数量不一致（matches={len(matches)}, cards={len(cards)}），中止插入")

    # 优先检测同系列旧卡，贴紧该系列最后一张之后（系列保护）
    pref = _series_prefix(title)
    insert_idx = len(cards)
    if pref:
        series_positions = [i for i, c in enumerate(cards) if c["title"].startswith(pref)]
        if series_positions:
            insert_idx = series_positions[-1] + 1
        else:
            for i, c in enumerate(cards):
                if c["releaseDate"] and release_iso and release_iso < c["releaseDate"]:
                    insert_idx = i
                    break
    else:
        for i, c in enumerate(cards):
            if c["releaseDate"] and release_iso and release_iso < c["releaseDate"]:
                insert_idx = i
                break

    if insert_idx == 0:
        new_body = new_card_html + "\n\n" + body.lstrip("\r\n")
    elif insert_idx >= len(matches):
        new_body = body.rstrip() + "\n\n" + new_card_html
    else:
        pos = matches[insert_idx].start()
        before = body[:pos].rstrip()
        after = body[pos:].lstrip("\r\n")
        new_body = before + "\n\n" + new_card_html + "\n\n" + after

    return new_body + tail, insert_idx + 1


def remove_from_watchlist(watchlist_text: str, title: str) -> tuple[str, int]:
    """从 待看清单.md 精准移除已看影片，不误删其他条目。"""
    lines = watchlist_text.splitlines(keepends=True)
    kept: list[str] = []
    removed = 0
    esc_t = re.escape(title.strip())
    pat = re.compile(rf"^\s*-\s+{esc_t}(?:\s*$|\s+[\(\（A-Za-z\u3040-\u30ff\uac00-\ud7af].*$)")
    for line in lines:
        if pat.match(line.rstrip("\r\n")):
            removed += 1
            continue
        kept.append(line)
    return "".join(kept), removed


def run_gdrive(args: list[str], retries: int = 4) -> subprocess.CompletedProcess[str]:
    """跨平台调用 gdrive CLI（兼容 Windows .cmd shim），遇到 403 限流自动退避重试。"""
    exe = shutil.which("gdrive") or "gdrive"
    last_err = ""
    for attempt in range(retries):
        res = subprocess.run(
            [exe, *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if res.returncode == 0:
            return res
        last_err = (res.stderr or res.stdout or "").strip()
        if ("RATE_LIMIT_EXCEEDED" in last_err or "rateLimitExceeded" in last_err) and attempt < retries - 1:
            wait = 3.0 * (2 ** attempt)
            print(f"  [gdrive 限流重试] 等待 {wait:.0f}s 后重试...", file=sys.stderr)
            time.sleep(wait)
            continue
        raise RuntimeError(f"gdrive {' '.join(args)} 失败 (code={res.returncode}): {last_err}")
    raise RuntimeError(f"gdrive 重试仍失败: {last_err}")


def gdrive_info(file_id: str) -> dict[str, Any]:
    res = run_gdrive(["readonly", "info", file_id, "--json"])
    return json.loads(res.stdout)


def gdrive_download(file_id: str, out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    run_gdrive(["readonly", "download", file_id, "--out", str(out_path)])


def gdrive_update_with_lock(file_id: str, local_file: Path, expected_mtime: str, verify_dir: Path) -> str:
    """乐观锁原位更新：传前核对 modifiedTime -> mutate update -> 回拉逐字节 MD5 核对。"""
    latest = gdrive_info(file_id)
    now_mtime = latest.get("modifiedTime", "")
    if now_mtime != expected_mtime:
        raise RuntimeError(
            f"检测到云端文件已变更（原 modifiedTime={expected_mtime}，当前={now_mtime}），"
            "为保护手机/其他端的新改动，已立即停手！"
        )

    local_md5 = md5_file(local_file)
    run_gdrive(["mutate", "update", file_id, str(local_file)])

    verify_path = verify_dir / f"verify_{file_id}.tmp"
    gdrive_download(file_id, verify_path)
    remote_md5 = md5_file(verify_path)
    verify_path.unlink(missing_ok=True)
    if remote_md5 != local_md5:
        raise RuntimeError(f"上传后回拉 MD5 核对失败！local={local_md5}, remote={remote_md5}")
    return remote_md5


def fetch_movie_bundle(
    title: str,
    douban_id: str = "",
    imdb_id: str = "",
    rt_slug: str = "",
    douban_json_path: Path | None = None,
) -> dict[str, Any]:
    """执行完整取数降级链并汇总元数据。"""
    sources: list[str] = []

    if douban_json_path:
        raw = json.loads(douban_json_path.read_text(encoding="utf-8"))
        fields = dict(raw.get("fields") or {})
        for k in FIELD_ORDER:
            if k in raw and raw[k]:
                fields[k] = str(raw[k]).strip()
        if not fields.get("_releaseDate") and fields.get("上映日期"):
            m = re.match(r"^(\d{4}-\d{2}-\d{2})", fields["上映日期"])
            if m:
                fields["_releaseDate"] = m.group(1)
        douban_data = {
            "title": raw.get("title") or title,
            "fields": fields,
            "douban_score": raw.get("douban_score"),
            "douban_count": raw.get("douban_count"),
            "poster_url": raw.get("poster_url", ""),
            "summary": str(raw.get("summary") or "").strip(),
        }
        if not imdb_id:
            imdb_id = fields.get("IMDb", "") or raw.get("imdb_id", "")
        if not rt_slug:
            rt_slug = raw.get("rt_slug", "")
        sources.append(f"douban-json:{douban_json_path.name}")
    else:
        if not douban_id or not imdb_id or not rt_slug:
            wiki_ids = resolve_ids_via_wiki(title)
            if wiki_ids:
                sources.append(f"wikidata:{wiki_ids.get('wikidata_qid', '')}")
            douban_id = douban_id or wiki_ids.get("douban_id", "")
            imdb_id = imdb_id or wiki_ids.get("imdb_id", "")
            rt_slug = rt_slug or wiki_ids.get("rt_slug", "")

        if not douban_id:
            douban_id = resolve_douban_id_via_suggest(title)
            if douban_id:
                sources.append("douban-suggest")

        if not douban_id:
            raise RuntimeError(
                f"未能自动解析《{title}》的豆瓣 ID，请使用 --douban-id <id> 或 --douban-json <文件> 指定"
            )

        douban_data, db_src = fetch_douban_subject(douban_id)
        sources.append(db_src)
        imdb_id = imdb_id or douban_data["fields"].get("IMDb", "")
        if imdb_id and not douban_data["fields"].get("IMDb"):
            douban_data["fields"]["IMDb"] = imdb_id

    imdb_score, imdb_count = (None, None)
    if imdb_id:
        try:
            imdb_score, imdb_count = lookup_imdb_rating(imdb_id, CACHE_DIR)
            if imdb_score is not None:
                sources.append("imdb-tsv")
        except Exception as e:
            sources.append(f"imdb-err:{e}")

    rt_score = fetch_rotten_tomatoes_score(rt_slug) if rt_slug else None
    if rt_score is not None:
        sources.append(f"rt:{rt_slug}")

    # 卡片标题以用户输入（中文简明名）优先，避免豆瓣带外文副标题
    final_title = title.strip() or douban_data["title"]
    return {
        "title": final_title,
        "douban_id": douban_id,
        "imdb_id": imdb_id,
        "rt_slug": rt_slug,
        "fields": douban_data["fields"],
        "release_iso": douban_data["fields"].get("_releaseDate", ""),
        "douban_score": douban_data.get("douban_score"),
        "douban_count": douban_data.get("douban_count"),
        "imdb_score": imdb_score,
        "imdb_count": imdb_count,
        "rt": rt_score,
        "poster_url": douban_data.get("poster_url", ""),
        "summary": str(douban_data.get("summary") or "").strip(),
        "sources": sources,
    }


def rollback_drive() -> int:
    if not BACKUPS_DIR.exists():
        print("未找到备份目录 .backups/。", file=sys.stderr)
        return 1
    dirs = sorted([d for d in BACKUPS_DIR.iterdir() if d.is_dir() and d.name.startswith("drive-")])
    if not dirs:
        print("没有可回滚的 Drive 备份。", file=sys.stderr)
        return 1
    latest = dirs[-1]
    meta = json.loads((latest / "_drive_backup.json").read_text(encoding="utf-8"))
    print(f"准备回滚 Drive 备份：{latest.name}")
    for name, item in meta["files"].items():
        fid = item["id"]
        bak = latest / name
        cur = gdrive_info(fid)
        remote_md5 = gdrive_update_with_lock(fid, bak, cur.get("modifiedTime", ""), latest)
        print(f"  [RESTORED] {name} (id={fid}, md5={remote_md5})")
    print("Drive 回滚完成。")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="《电影档案》加片与安全同步工具（模板 v1.2.1）")
    ap.add_argument("title", nargs="?", help="电影中文片名")
    ap.add_argument("--batch", type=Path, help="批量加片清单文件（每行一个片名，# 开头忽略）")
    ap.add_argument("--dry-run", action="store_true", help="只取数、建卡并跑校验，不改动任何 Drive 或本地文件")
    ap.add_argument("--douban-id", default="", help="手动指定豆瓣条目 ID")
    ap.add_argument("--imdb-id", default="", help="手动指定 IMDb 编号（tt...）")
    ap.add_argument("--rt-slug", default="", help="手动指定烂番茄 slug")
    ap.add_argument("--douban-json", type=Path, help="人工/Gemini 整理的豆瓣数据 JSON 文件")
    ap.add_argument("--archive-id", default=DEFAULT_DRIVE_FILE_ID, help="Drive 电影档案.md ID")
    ap.add_argument("--watchlist-id", default=DEFAULT_WATCHLIST_ID, help="Drive 待看清单.md ID")
    ap.add_argument("--poster-folder-id", default=DEFAULT_POSTER_FOLDER_ID, help="Drive 海报文件夹 ID")
    ap.add_argument("--local-archive", type=Path, help="仅限 --dry-run：使用本地 电影档案.md 副本模拟校验")
    ap.add_argument("--local-watchlist", type=Path, help="仅限 --dry-run：使用本地 待看清单.md 副本模拟去重")
    ap.add_argument("--overwrite-poster", action="store_true", help="若 Drive 海报已存在仍强制覆盖")
    ap.add_argument("--sync-site", action="store_true", help="加片后联动更新本地网站 /movie/ 与海报缩略图")
    ap.add_argument("--rollback", action="store_true", help="一键回滚最近一次 Drive 写入备份")
    args = ap.parse_args()

    if args.rollback:
        return rollback_drive()

    titles: list[str] = []
    if args.batch:
        for line in args.batch.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if s and not s.startswith("#"):
                titles.append(s)
    elif args.title:
        titles.append(args.title.strip())
    else:
        ap.error("请提供片名，或使用 --batch <清单> / --rollback")

    if (args.local_archive or args.local_watchlist) and not args.dry_run:
        ap.error("安全红线：--local-archive / --local-watchlist 仅允许配合 --dry-run 使用；正式写入必须从 Drive 重下最新版！")

    # 1. 强制从 Drive 重下最新版作为底本（绝不拿旧缓存覆盖）；仅 --dry-run 允许传本地副本
    stamp = datetime.now().strftime("drive-%Y%m%d-%H%M%S")
    work_dir = BACKUPS_DIR / stamp
    arch_mtime = ""
    watch_mtime = ""

    if args.dry_run and args.local_archive:
        arch_bak = args.local_archive
        watch_bak = args.local_watchlist if args.local_watchlist else None
        print(f"[本地 dry-run 底本] {arch_bak}")
    else:
        arch_info = gdrive_info(args.archive_id)
        watch_info = gdrive_info(args.watchlist_id)
        arch_mtime = arch_info.get("modifiedTime", "")
        watch_mtime = watch_info.get("modifiedTime", "")
        print(f"[Drive 底本] 电影档案.md modifiedTime={arch_mtime}")
        print(f"[Drive 底本] 待看清单.md modifiedTime={watch_mtime}")

        if args.dry_run:
            tmp_dir = CACHE_DIR / "dry_run"
            arch_bak = tmp_dir / "电影档案.md"
            watch_bak = tmp_dir / "待看清单.md"
        else:
            work_dir.mkdir(parents=True, exist_ok=True)
            arch_bak = work_dir / "电影档案.md"
            watch_bak = work_dir / "待看清单.md"

        gdrive_download(args.archive_id, arch_bak)
        gdrive_download(args.watchlist_id, watch_bak)

    arch_text = arch_bak.read_text(encoding="utf-8")
    watch_text = watch_bak.read_text(encoding="utf-8") if (watch_bak and watch_bak.exists()) else ""
    existing_cards, _, _ = parse_cards(arch_text)
    existing_titles = {c["title"] for c in existing_cards}
    existing_imdb = {c["imdbId"] for c in existing_cards if c["imdbId"]}

    if not args.dry_run:
        (work_dir / "_drive_backup.json").write_text(
            json.dumps(
                {
                    "createdAt": stamp,
                    "files": {
                        "电影档案.md": {"id": args.archive_id, "modifiedTime": arch_mtime, "md5": md5_file(arch_bak)},
                        "待看清单.md": {"id": args.watchlist_id, "modifiedTime": watch_mtime, "md5": md5_file(watch_bak)},
                    },
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

    # 2. 逐部取数、去重与建卡（批量模式下单部失败跳过并记录，不炸整批）
    succeeded: list[tuple[dict[str, Any], str]] = []
    failed: list[tuple[str, str]] = []
    batch_state_file = CACHE_DIR / "batch_state.json"

    for t in titles:
        if t in existing_titles:
            print(f"[SKIP] 《{t}》已在电影档案中，跳过重复添加。")
            continue
        try:
            bundle = fetch_movie_bundle(
                t,
                douban_id=args.douban_id if len(titles) == 1 else "",
                imdb_id=args.imdb_id if len(titles) == 1 else "",
                rt_slug=args.rt_slug if len(titles) == 1 else "",
                douban_json_path=args.douban_json if len(titles) == 1 else None,
            )
            if bundle["imdb_id"] and bundle["imdb_id"] in existing_imdb:
                print(f"[SKIP] 《{t}》IMDb {bundle['imdb_id']} 已存在，跳过。")
                continue
            keep_en = _series_keeps_english_aka(bundle["title"], existing_cards)
            card_html = render_v121_card(bundle, keep_english_aka=keep_en)
            succeeded.append((bundle, card_html))
            print(f"\n[OK] 《{bundle['title']}》来源：{' + '.join(bundle['sources'])}")
            print(card_html)
        except Exception as e:
            failed.append((t, str(e)))
            print(f"[FAIL] 《{t}》取数失败：{e}", file=sys.stderr)

    if args.batch:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        batch_state_file.write_text(
            json.dumps(
                {
                    "updatedAt": datetime.now().isoformat(),
                    "succeeded": [b["title"] for b, _ in succeeded],
                    "failed": [{"title": t, "error": err} for t, err in failed],
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

    if not succeeded:
        print("\n没有可插入的新卡片。")
        return 1 if failed else 0

    # 3. 模拟插入 + 全量 v1.2.1 校验拦截
    updated_arch = arch_text
    updated_watch = watch_text
    total_watch_removed = 0
    for bundle, card_html in succeeded:
        updated_arch, pos = insert_card_into_archive(updated_arch, card_html, bundle["title"], bundle["release_iso"])
        updated_watch, rm = remove_from_watchlist(updated_watch, bundle["title"])
        total_watch_removed += rm
        print(f"  -> 预计插入位置：第 {pos} 张 | 待看清单移除：{rm} 条")

    new_cards, errs, warns = parse_cards(updated_arch)
    print(f"\n[入库前校验] 卡片数 {len(existing_cards)} -> {len(new_cards)} | ERROR={len(errs)} | WARN={len(warns)}")
    for e in errs:
        print("  [ERROR]", e)
    if errs:
        print("存在校验 ERROR，已中止上传。", file=sys.stderr)
        return 1

    if args.dry_run:
        print("\n[dry-run] 全部取数与校验完成，未修改任何 Drive 或本地网站文件。")
        return 0

    # 4. 下载海报、Drive 查重并上传
    local_posters: dict[str, Path] = {}
    for bundle, _ in succeeded:
        purl = bundle.get("poster_url")
        if not purl:
            print(f"  [WARN] 《{bundle['title']}》无海报 URL，跳过海报下载。")
            continue
        fname = f"{bundle['title']}.jpg"
        local_jpg = work_dir / fname
        pinfo = download_and_convert_poster(purl, local_jpg)
        local_posters[bundle["title"]] = local_jpg
        print(f"  [海报] {fname} ({pinfo['source_format']}, {pinfo['bytes']} bytes, converted={pinfo['converted']})")

        existed = find_drive_poster(args.poster_folder_id, fname)
        if existed and not args.overwrite_poster:
            print(f"  [海报去重] Drive 海报文件夹已存在 {fname} (id={existed[0]['id']})，跳过重复上传。")
        elif existed and args.overwrite_poster:
            run_gdrive(["mutate", "update", existed[0]["id"], str(local_jpg)])
            print(f"  [海报更新] 已原位覆盖 {fname}。")
        else:
            run_gdrive(["mutate", "upload", str(local_jpg), "--parent", args.poster_folder_id])
            print(f"  [海报上传] 已上传 {fname} 到 Drive 海报文件夹。")

    # 5. 乐观锁原位更新两个 .md + 回拉逐字节 MD5 核对
    arch_new = work_dir / "电影档案.new.md"
    watch_new = work_dir / "待看清单.new.md"
    arch_new.write_text(updated_arch, encoding="utf-8")
    watch_new.write_text(updated_watch, encoding="utf-8")

    arch_md5 = gdrive_update_with_lock(args.archive_id, arch_new, arch_mtime, work_dir)
    print(f"[Drive 同步成功] 电影档案.md 原位更新并 MD5 核对通过 (md5={arch_md5})")

    if total_watch_removed > 0:
        watch_md5 = gdrive_update_with_lock(args.watchlist_id, watch_new, watch_mtime, work_dir)
        print(f"[Drive 同步成功] 待看清单.md 移除 {total_watch_removed} 条并 MD5 核对通过 (md5={watch_md5})")
    else:
        print("[Drive] 待看清单.md 无匹配条目，未修改。")

    # 6. 可选：联动生成网站双尺寸海报并同步 /movie/
    if args.sync_site:
        existing_site = load_existing_data_js()
        max_num = 0
        for m in existing_site["movies"]:
            mm = re.search(r"p(\d+)\.jpg$", m.get("poster", ""))
            if mm:
                max_num = max(max_num, int(mm.group(1)))
        for bundle, _ in succeeded:
            if bundle["title"] in local_posters:
                max_num += 1
                pid = f"p{max_num:03d}"
                generate_site_poster_variants(local_posters[bundle["title"]], POSTERS_DIR, pid)
                print(f"  [网站海报] 已生成 {pid}.jpg / {pid}.webp / {pid}-t.jpg / {pid}-t.webp")
        subprocess.run(
            [sys.executable, str(TOOLS_DIR / "sync_movie_archive.py"), "--md", str(arch_new), "--apply"],
            check=True,
        )
        summary_updates = {
            b["imdb_id"]: b["summary"]
            for b, _ in succeeded
            if b.get("imdb_id") and b.get("summary")
        }
        if summary_updates:
            n_sum = upsert_movie_summaries(summary_updates)
            print(f"  [剧情简介] 已同步 {n_sum} 条到 movie/assets/js/summary.js")

    print(f"\n全部完成！备份保存在：{work_dir}")
    print("如需回滚 Drive，请执行：python tools/add_movie.py --rollback")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
