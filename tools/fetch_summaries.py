#!/usr/bin/env python3
"""为 /movie/ 现有片单批量抓取真实豆瓣「剧情简介」，生成 movie/assets/js/summary.js。

特点：
1. 1 次 Wikidata SPARQL 批量反查全部 IMDb ID 对应的豆瓣 ID（缺失再降级豆瓣 Suggest）。
2. 先直连豆瓣条目页，限流或失败自动降级 Wayback CDX 最新 200 快照。
3. 严格不编造：抓不到的条目如实留空并记录到报告中。
4. 断点续跑：进度实时落盘到 .cache/summaries_progress.json，随时可重跑补齐缺失条目。

用法：
  python tools/fetch_summaries.py
  python tools/fetch_summaries.py --retry-missing
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import sys
import time
import urllib.parse
from pathlib import Path
from typing import Any

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from movie_fetchers import (  # noqa: E402
    fetch_douban_mobile_summary,
    fetch_douban_rexxar_summary,
    fetch_douban_subject,
    http_get_json,
    resolve_douban_id_via_suggest_year,
)
from sync_movie_archive import MOVIE_DIR, ROOT, load_existing_data_js  # noqa: E402

CACHE_DIR = ROOT / ".cache"
PROGRESS_FILE = CACHE_DIR / "summaries_progress.json"
ID_MAP_FILE = CACHE_DIR / "douban_id_map.json"
SUMMARY_JS = MOVIE_DIR / "assets" / "js" / "summary.js"


def batch_resolve_douban_ids(imdb_ids: list[str]) -> dict[str, str]:
    """用单次 Wikidata SPARQL 批量查全部 IMDb ID 对应的豆瓣 ID (P4529)。"""
    mapping: dict[str, str] = {}
    # 分两批查询以防 URL 过长
    for i in range(0, len(imdb_ids), 60):
        chunk = [x for x in imdb_ids[i : i + 60] if x]
        if not chunk:
            continue
        vals = " ".join(f'"{x}"' for x in chunk)
        sparql = (
            f"SELECT ?imdb ?douban WHERE {{ VALUES ?imdb {{ {vals} }} "
            "?item wdt:P345 ?imdb. ?item wdt:P4529 ?douban. }"
        )
        url = "https://query.wikidata.org/sparql?format=json&query=" + urllib.parse.quote(sparql)
        try:
            res = http_get_json(url, headers={"User-Agent": "MovieArchiveBot/1.0 (personal)"}, timeout=25)
            for row in (res.get("results") or {}).get("bindings") or []:
                im = (row.get("imdb") or {}).get("value", "")
                db = (row.get("douban") or {}).get("value", "")
                if im and db and db.isdigit() and im not in mapping:
                    mapping[im] = db
        except Exception as e:
            print(f"[WARN] Wikidata batch SPARQL 失败：{e}", file=sys.stderr)
    return mapping


def fetch_one(movie: dict[str, Any], douban_id: str, delay: float = 0.25) -> dict[str, Any]:
    title = movie["title"]
    imdb_id = movie["imdbId"]
    year = movie.get("year")
    did = douban_id
    if not did:
        did = resolve_douban_id_via_suggest_year(title, year=year)
    if not did:
        return {"imdbId": imdb_id, "title": title, "doubanId": "", "summary": "", "source": "no-douban-id"}

    if delay > 0:
        time.sleep(delay)

    # 优先走豆瓣移动版官方页面 <section class="subject-intro">（稳定、无 API 400 限流）
    errs: list[str] = []
    try:
        intro, _ = fetch_douban_mobile_summary(did)
        if intro:
            return {"imdbId": imdb_id, "title": title, "doubanId": did, "summary": intro, "source": "douban-mobile"}
    except Exception as e:
        errs.append(f"mobile({e})")

    # 降级 1：豆瓣移动版 Rexxar API
    try:
        intro, _ = fetch_douban_rexxar_summary(did)
        if intro:
            return {"imdbId": imdb_id, "title": title, "doubanId": did, "summary": intro, "source": "douban-rexxar"}
    except Exception as e:
        errs.append(f"rexxar({e})")

    # 降级 2：豆瓣网页直连 / Wayback 最新快照
    try:
        data, src = fetch_douban_subject(did)
        summary = (data.get("summary") or "").strip()
        if not summary:
            return {"imdbId": imdb_id, "title": title, "doubanId": did, "summary": "", "source": f"{src}:empty-summary"}
        return {"imdbId": imdb_id, "title": title, "doubanId": did, "summary": summary, "source": src}
    except Exception as e:
        errs.append(f"fallback({e})")
        return {"imdbId": imdb_id, "title": title, "doubanId": did, "summary": "", "source": "err:" + ";".join(errs)}


def write_summary_js(progress: dict[str, dict[str, Any]], ordered_movies: list[dict[str, Any]]) -> int:
    out: dict[str, str] = {}
    for m in ordered_movies:
        im = m.get("imdbId", "")
        rec = progress.get(im)
        if rec and rec.get("summary"):
            out[im] = rec["summary"]
    SUMMARY_JS.parent.mkdir(parents=True, exist_ok=True)
    SUMMARY_JS.write_text(
        "// 由 tools/fetch_summaries.py 自动生成（豆瓣条目页剧情简介原文，缺失留空不编造）。\n"
        + "window.MOVIE_SUMMARIES = "
        + json.dumps(out, ensure_ascii=False, separators=(",", ":"))
        + ";\n",
        encoding="utf-8",
    )
    return len(out)


def main() -> int:
    ap = argparse.ArgumentParser(description="批量抓取 /movie/ 真实豆瓣剧情简介")
    ap.add_argument("--workers", type=int, default=4, help="并发数（默认 4，避免触发 Wayback/豆瓣限流）")
    ap.add_argument("--retry-missing", action="store_true", help="重试之前未抓到的影片")
    args = ap.parse_args()

    existing = load_existing_data_js()
    movies = existing["movies"]
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    progress: dict[str, dict[str, Any]] = {}
    if PROGRESS_FILE.exists():
        try:
            progress = json.loads(PROGRESS_FILE.read_text(encoding="utf-8"))
        except Exception:
            progress = {}

    todo = []
    for m in movies:
        im = m["imdbId"]
        rec = progress.get(im)
        if rec and rec.get("summary"):
            continue
        if rec and not args.retry_missing:
            continue
        todo.append(m)

    print(f"片单总数：{len(movies)} 部 | 已有简介：{sum(1 for m in movies if (progress.get(m['imdbId']) or {}).get('summary'))} 部 | 本次待抓：{len(todo)} 部")

    if todo:
        id_map: dict[str, str] = {}
        if ID_MAP_FILE.exists():
            try:
                id_map = json.loads(ID_MAP_FILE.read_text(encoding="utf-8"))
            except Exception:
                id_map = {}

        missing_ids = [m["imdbId"] for m in todo if m["imdbId"] not in id_map]
        if missing_ids:
            t0 = time.time()
            fetched_map = batch_resolve_douban_ids(missing_ids)
            id_map.update(fetched_map)
            ID_MAP_FILE.write_text(json.dumps(id_map, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"Wikidata 批量匹配豆瓣 ID：{len(fetched_map)} / {len(missing_ids)}（累计缓存 {len(id_map)}，耗时 {time.time() - t0:.1f}s）")
        else:
            print(f"复用本地缓存豆瓣 ID 映射：{len(id_map)} 条")

        done_cnt = 0
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
            futs = {pool.submit(fetch_one, m, id_map.get(m["imdbId"], "")): m for m in todo}
            for fut in concurrent.futures.as_completed(futs):
                rec = fut.result()
                progress[rec["imdbId"]] = rec
                if rec.get("doubanId") and rec["imdbId"] not in id_map:
                    id_map[rec["imdbId"]] = rec["doubanId"]
                done_cnt += 1
                mark = "OK" if rec["summary"] else "MISS"
                slen = len(rec["summary"])
                print(f"  [{done_cnt:3d}/{len(todo)}] [{mark:4s}] {rec['title']} ({rec['imdbId']}) | len={slen} | {rec['source']}")
                if done_cnt % 10 == 0 or done_cnt == len(todo):
                    PROGRESS_FILE.write_text(json.dumps(progress, ensure_ascii=False, indent=2), encoding="utf-8")
                    ID_MAP_FILE.write_text(json.dumps(id_map, ensure_ascii=False, indent=2), encoding="utf-8")

    PROGRESS_FILE.write_text(json.dumps(progress, ensure_ascii=False, indent=2), encoding="utf-8")
    written = write_summary_js(progress, movies)
    missing = [m["title"] for m in movies if not (progress.get(m["imdbId"]) or {}).get("summary")]
    print(f"\n生成完成：{SUMMARY_JS} ({SUMMARY_JS.stat().st_size} bytes)")
    print(f"成功抓到简介：{written} / {len(movies)} 部 | 缺失：{len(missing)} 部")
    if missing:
        print("缺失列表：", "、".join(missing))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
