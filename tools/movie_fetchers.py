#!/usr/bin/env python3
"""多源电影元数据取数模块（全程纯 HTTP API，不走浏览器）。

降级链：
1. ID 解析：中文维基百科 -> Wikidata (P345 IMDb / P4529 豆瓣 / P1258 烂番茄) -> 豆瓣 Suggest
2. 豆瓣详情：直连条目页 -> Wayback Machine CDX 最新 200 快照 -> 人工 --douban-json
3. IMDb 评分：官方 title.ratings.tsv.gz（本地缓存 7 天）
4. 烂番茄：Tomatometer 评分（拿不到即返回 None，绝不编造）
"""
from __future__ import annotations

import gzip
import html
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

IMDB_RATINGS_URL = "https://datasets.imdbws.com/title.ratings.tsv.gz"
IMDB_CACHE_DAYS = 7


def http_get(
    url: str,
    headers: dict[str, str] | None = None,
    timeout: int = 18,
    retries: int = 3,
    backoff_base: float = 1.2,
) -> bytes:
    """带指数退避重试的 HTTP GET，自动解压 gzip。"""
    req_headers = {
        "User-Agent": UA,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Accept-Encoding": "gzip",
    }
    if headers:
        req_headers.update(headers)

    last_err: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=req_headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = resp.read()
                if resp.headers.get("Content-Encoding", "").lower() == "gzip":
                    data = gzip.decompress(data)
                return data
        except urllib.error.HTTPError as e:
            last_err = e
            if e.code in (429, 500, 502, 503, 504) and attempt < retries - 1:
                time.sleep(backoff_base * (2 ** attempt))
                continue
            raise
        except Exception as e:
            last_err = e
            if attempt < retries - 1:
                time.sleep(backoff_base * (2 ** attempt))
                continue
            raise
    assert last_err is not None
    raise last_err


def http_get_json(url: str, headers: dict[str, str] | None = None, timeout: int = 15) -> Any:
    raw = http_get(url, headers=headers, timeout=timeout)
    return json.loads(raw.decode("utf-8", errors="replace"))


def resolve_ids_via_wiki(title: str) -> dict[str, str]:
    """中文维基百科 + Wikidata 联合解析豆瓣 ID / IMDb ID / 烂番茄 slug。"""
    out: dict[str, str] = {}
    q = urllib.parse.quote(title)
    wiki_url = (
        "https://zh.wikipedia.org/w/api.php?action=query&format=json"
        "&generator=search&gsrlimit=5&prop=pageprops&ppprop=wikibase_item"
        f"&gsrsearch={q}"
    )
    try:
        data = http_get_json(wiki_url, headers={"User-Agent": "MovieArchiveBot/1.0 (personal)"})
    except Exception:
        return out

    pages = (data.get("query") or {}).get("pages") or {}
    if not pages:
        return out

    # 优先挑标题含“电影”或与查询最接近的条目
    ranked = sorted(
        pages.values(),
        key=lambda p: (
            0 if p.get("title") == title else 1,
            0 if "电影" in p.get("title", "") or "電影" in p.get("title", "") else 1,
            p.get("index", 99),
        ),
    )
    qids = [
        p["pageprops"]["wikibase_item"]
        for p in ranked
        if (p.get("pageprops") or {}).get("wikibase_item")
    ]
    if not qids:
        return out

    wd_url = (
        "https://www.wikidata.org/w/api.php?action=wbgetentities&format=json"
        f"&props=claims&ids={'|'.join(qids[:3])}"
    )
    try:
        wd = http_get_json(wd_url, headers={"User-Agent": "MovieArchiveBot/1.0 (personal)"})
    except Exception:
        return out

    entities = wd.get("entities") or {}
    for qid in qids[:3]:
        claims = (entities.get(qid) or {}).get("claims") or {}
        # 只认含 IMDb (P345) 或豆瓣 (P4529) 的影视实体
        imdb = _first_claim(claims, "P345")
        douban = _first_claim(claims, "P4529")
        rt = _first_claim(claims, "P1258")
        if imdb or douban:
            if imdb and imdb.startswith("tt"):
                out["imdb_id"] = imdb
            if douban and douban.isdigit():
                out["douban_id"] = douban
            if rt:
                out["rt_slug"] = rt.lstrip("/").removeprefix("m/")
            out["wikidata_qid"] = qid
            break
    return out


def _first_claim(claims: dict[str, Any], prop: str) -> str:
    arr = claims.get(prop) or []
    for item in arr:
        val = ((item.get("mainsnak") or {}).get("datavalue") or {}).get("value")
        if isinstance(val, str) and val.strip():
            return val.strip()
    return ""


def resolve_douban_id_via_suggest(title: str) -> str:
    """降级：通过豆瓣 Suggest 接口查豆瓣条目 ID。"""
    url = f"https://movie.douban.com/j/subject_suggest?q={urllib.parse.quote(title)}"
    try:
        items = http_get_json(url, headers={"Referer": "https://movie.douban.com/"})
    except Exception:
        return ""
    if not isinstance(items, list):
        return ""
    for it in items:
        if it.get("type") == "movie" and str(it.get("id", "")).isdigit():
            if it.get("title") == title:
                return str(it["id"])
    for it in items:
        if it.get("type") == "movie" and str(it.get("id", "")).isdigit():
            return str(it["id"])
    return ""


def _strip_tags(raw: str) -> str:
    txt = re.sub(r"<[^>]+>", "", raw)
    txt = html.unescape(txt)
    return re.sub(r"\s+", " ", txt).strip()


def _pick_earliest_date(raw_dates: str) -> tuple[str, str]:
    """从豆瓣上映日期字符串中提取最早日期，完整保留原始括号标注。"""
    parts = [p.strip() for p in raw_dates.split("/") if p.strip()]
    best_iso = ""
    best_raw = ""
    for p in parts:
        m = re.match(r"^(\d{4}-\d{2}-\d{2})(.*)$", p)
        if not m:
            continue
        iso = m.group(1)
        if not best_iso or iso < best_iso:
            best_iso = iso
            best_raw = p
    if not best_raw and parts:
        best_raw = parts[0]
        m = re.match(r"^(\d{4}-\d{2}-\d{2})", best_raw)
        best_iso = m.group(1) if m else ""
    return best_iso, best_raw


def parse_douban_html(page_html: str) -> dict[str, Any]:
    """解析豆瓣电影条目页 HTML 的 #info、评分、评价人数、主海报大图 URL。"""
    m_info = re.search(r'<div\s+id="info"[^>]*>(.*?)</div>', page_html, re.S | re.I)
    if not m_info:
        raise ValueError("页面未找到豆瓣 #info 区块（可能触发了反爬或快照不完整）")

    info_html = m_info.group(1)
    # 标题
    title = ""
    m_h1 = re.search(r'<span\s+property="v:itemreviewed"[^>]*>(.*?)</span>', page_html, re.S)
    if m_h1:
        title = _strip_tags(m_h1.group(1))

    # 按 <br> 拆解 #info 每一行
    fields: dict[str, str] = {}
    for seg in re.split(r"<br\s*/?>", info_html, flags=re.I):
        line = _strip_tags(seg)
        if ":" not in line and "：" not in line:
            continue
        sep = ":" if ":" in line else "："
        k, v = line.split(sep, 1)
        k, v = k.strip(), v.strip()
        if not v:
            continue
        if k == "导演":
            fields["导演"] = v
        elif k == "编剧":
            fields["编剧"] = v
        elif k == "主演":
            # 主演最多保留 5 位（按豆瓣顺序）
            actors = [a.strip() for a in v.split("/") if a.strip()][:5]
            fields["主演"] = " / ".join(actors)
        elif k == "类型":
            fields["类型"] = v
        elif k in ("制片国家/地区", "制片国家 / 地区"):
            fields["制片国家/地区"] = v
        elif k == "语言":
            fields["语言"] = v
        elif k == "上映日期":
            iso, earliest_raw = _pick_earliest_date(v)
            if earliest_raw:
                fields["上映日期"] = earliest_raw
                fields["_releaseDate"] = iso
        elif k == "片长":
            fields["片长"] = v
        elif k == "又名":
            fields["又名"] = v
        elif k == "IMDb":
            m_tt = re.search(r"(tt\d+)", v)
            if m_tt:
                fields["IMDb"] = m_tt.group(1)

    # 豆瓣评分与评价人数
    score = None
    m_sc = re.search(r'property="v:average"[^>]*>\s*(\d+(?:\.\d+)?)\s*<', page_html)
    if m_sc:
        score = float(m_sc.group(1))
    votes = None
    m_vt = re.search(r'property="v:votes"[^>]*>\s*(\d+)\s*<', page_html)
    if m_vt:
        votes = int(m_vt.group(1))

    # 主海报大图 URL（/s_ratio_poster/ 换 /l/）
    poster_url = ""
    m_img = re.search(r'<div\s+id="mainpic"[^>]*>.*?<img[^>]+src="([^"]+)"', page_html, re.S | re.I)
    if m_img:
        poster_url = m_img.group(1).strip()
        poster_url = poster_url.replace("/s_ratio_poster/", "/l/").replace("/m_ratio_poster/", "/l/")
        poster_url = poster_url.replace(".webp", ".jpg")

    # 剧情简介（优先取完整版 .all.hidden，没有再取 property="v:summary"；绝不编造）
    summary = parse_douban_summary(page_html)

    return {
        "title": title,
        "fields": fields,
        "douban_score": score,
        "douban_count": votes,
        "poster_url": poster_url,
        "summary": summary,
    }


def _clean_summary_text(text: str) -> str:
    """清理剧情简介中的 ©豆瓣 版权尾巴与多余缩进，保留段落换行。"""
    text = re.sub(r"©\s*豆瓣\s*$", "", text.strip())
    paras = []
    for line in text.splitlines():
        s = re.sub(r"^[\s\u3000]+|[\s\u3000]+$", "", line)
        s = re.sub(r"[ \t]{2,}", " ", s)
        if s:
            paras.append(s)
    return "\n".join(paras)


def parse_douban_summary(page_html: str) -> str:
    """从豆瓣条目页提取真实「剧情简介」原文，清理 ©豆瓣 与多余缩进。"""
    m_block = re.search(r'<div[^>]+id="link-report-intra"[^>]*>(.*?)</div>', page_html, re.S | re.I)
    scope = m_block.group(1) if m_block else page_html

    raw = ""
    m_all = re.search(r'<span[^>]+class="all\s+hidden"[^>]*>(.*?)</span>', scope, re.S | re.I)
    if m_all:
        raw = m_all.group(1)
    else:
        m_sum = re.search(r'<span[^>]+property="v:summary"[^>]*>(.*?)</span>', scope, re.S | re.I)
        if m_sum:
            raw = m_sum.group(1)
    if not raw:
        return ""

    # 保留分段换行
    raw = re.sub(r"<br\s*/?>", "\n", raw, flags=re.I)
    raw = re.sub(r"</p\s*>", "\n", raw, flags=re.I)
    text = html.unescape(re.sub(r"<[^>]+>", "", raw))
    return _clean_summary_text(text)


def fetch_douban_mobile_summary(douban_id: str) -> tuple[str, str]:
    """抓取豆瓣移动版条目页 HTML 的 <section class="subject-intro"> 完整剧情简介。"""
    url = f"https://m.douban.com/movie/subject/{douban_id}/"
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
            "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
        ),
        "Accept-Language": "zh-CN,zh;q=0.9",
    }
    page_html = http_get(url, headers=headers, timeout=15, retries=2).decode("utf-8", errors="replace")
    m_title = re.search(r"<title[^>]*>(.*?)</title>", page_html, re.S | re.I)
    page_title = _strip_tags(m_title.group(1)) if m_title else ""
    m_sec = re.search(r'<section[^>]*class="subject-intro"[^>]*>(.*?)</section>', page_html, re.S | re.I)
    if not m_sec:
        return "", page_title
    m_p = re.search(r"<p[^>]*>(.*?)</p>", m_sec.group(1), re.S | re.I)
    if not m_p:
        return "", page_title
    raw = re.sub(r"<br\s*/?>", "\n", m_p.group(1), flags=re.I)
    text = html.unescape(re.sub(r"<[^>]+>", "", raw))
    return _clean_summary_text(text), page_title


def fetch_douban_rexxar_summary(douban_id: str) -> tuple[str, str]:
    """调用豆瓣移动版官方 Rexxar API 获取完整剧情简介 intro（毫秒级、结构化）。"""
    url = f"https://m.douban.com/rexxar/api/v2/movie/{douban_id}"
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
            "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
        ),
        "Referer": f"https://m.douban.com/movie/subject/{douban_id}/",
        "Accept": "application/json, text/plain, */*",
    }
    obj = http_get_json(url, headers=headers, timeout=15)
    intro = _clean_summary_text(str(obj.get("intro") or ""))
    return intro, str(obj.get("title") or "")


def resolve_douban_id_via_suggest_year(title: str, year: int | None = None) -> str:
    """带年份精确匹配的豆瓣 Suggest 查 ID（避免同名影片误配）。"""
    url = f"https://movie.douban.com/j/subject_suggest?q={urllib.parse.quote(title)}"
    try:
        items = http_get_json(url, headers={"Referer": "https://movie.douban.com/"})
    except Exception:
        return ""
    if not isinstance(items, list):
        return ""
    movies = [it for it in items if it.get("type") == "movie" and str(it.get("id", "")).isdigit()]
    if year:
        for it in movies:
            if it.get("title") == title and str(it.get("year", "")) == str(year):
                return str(it["id"])
        for it in movies:
            if str(it.get("year", "")) == str(year):
                return str(it["id"])
    for it in movies:
        if it.get("title") == title:
            return str(it["id"])
    return ""


def fetch_douban_subject(douban_id: str) -> tuple[dict[str, Any], str]:
    """先直连豆瓣条目页，失败自动降级到 Wayback Machine 最新 200 快照。"""
    target_url = f"https://movie.douban.com/subject/{douban_id}/"
    try:
        raw = http_get(target_url, headers={"Referer": "https://movie.douban.com/"}, retries=2)
        parsed = parse_douban_html(raw.decode("utf-8", errors="replace"))
        if not parsed.get("summary"):
            try:
                intro, _ = fetch_douban_rexxar_summary(douban_id)
                if intro:
                    parsed["summary"] = intro
            except Exception:
                pass
        return parsed, "douban-direct"
    except Exception as direct_err:
        # 降级：Wayback CDX API 查找最新 200 快照
        cdx = (
            "https://web.archive.org/cdx/search/cdx?"
            f"url={urllib.parse.quote(target_url)}&output=json"
            "&filter=statuscode:200&limit=-3&fl=timestamp,original"
        )
        try:
            rows = http_get_json(cdx, timeout=20)
            if isinstance(rows, list) and len(rows) > 1:
                for ts, orig in reversed(rows[1:]):
                    wb_url = f"https://web.archive.org/web/{ts}id_/{orig}"
                    try:
                        wb_html = http_get(wb_url, timeout=25, retries=2).decode("utf-8", errors="replace")
                        parsed = parse_douban_html(wb_html)
                        if not parsed.get("summary"):
                            try:
                                intro, _ = fetch_douban_rexxar_summary(douban_id)
                                if intro:
                                    parsed["summary"] = intro
                            except Exception:
                                pass
                        return parsed, f"wayback:{ts}"
                    except Exception:
                        continue
        except Exception as wb_err:
            raise RuntimeError(f"豆瓣直连失败({direct_err})且 Wayback 降级失败({wb_err})") from wb_err
        raise RuntimeError(f"豆瓣直连失败({direct_err})，Wayback 未找到可用快照") from direct_err


def ensure_imdb_ratings_cache(cache_dir: Path) -> Path:
    """下载或复用 7 天有效期的 IMDb 官方 title.ratings.tsv.gz。"""
    cache_dir.mkdir(parents=True, exist_ok=True)
    gz_path = cache_dir / "title.ratings.tsv.gz"
    need = True
    if gz_path.exists():
        age_days = (time.time() - gz_path.stat().st_mtime) / 86400.0
        if age_days < IMDB_CACHE_DAYS and gz_path.stat().st_size > 1_000_000:
            need = False
    if need:
        data = http_get(IMDB_RATINGS_URL, timeout=60, retries=3)
        tmp = gz_path.with_suffix(".gz.tmp")
        tmp.write_bytes(data)
        tmp.replace(gz_path)
    return gz_path


def lookup_imdb_rating(imdb_id: str, cache_dir: Path) -> tuple[float | None, int | None]:
    """从官方 title.ratings.tsv.gz 查询精确评分与评价人数。"""
    if not imdb_id or not re.match(r"^tt\d+$", imdb_id):
        return None, None
    gz_path = ensure_imdb_ratings_cache(cache_dir)
    prefix = (imdb_id + "\t").encode("ascii")
    with gzip.open(gz_path, "rb") as f:
        for line in f:
            if line.startswith(prefix):
                parts = line.decode("ascii", errors="ignore").strip().split("\t")
                if len(parts) >= 3:
                    return float(parts[1]), int(parts[2])
                break
    return None, None


def fetch_rotten_tomatoes_score(slug: str) -> int | None:
    """直连烂番茄页面提取 Tomatometer 百分比整数；无评分或失败返回 None。"""
    if not slug:
        return None
    slug_clean = slug.strip().lstrip("/").removeprefix("m/")
    url = f"https://www.rottentomatoes.com/m/{slug_clean}"
    try:
        page = http_get(url, timeout=15, retries=2).decode("utf-8", errors="replace")
    except Exception:
        return None

    # 优先匹配新版 JSON 中的 criticsScore / tomatometerScore
    for pat in (
        r'"criticsScore"\s*:\s*\{[^}]*"score"\s*:\s*"?(\d{1,3})"?',
        r'"tomatometerScore"\s*:\s*\{[^}]*"score"\s*:\s*"?(\d{1,3})"?',
        r'tomatometerscore="(\d{1,3})"',
    ):
        m = re.search(pat, page, re.S | re.I)
        if m:
            val = int(m.group(1))
            if 0 <= val <= 100:
                return val
    return None
