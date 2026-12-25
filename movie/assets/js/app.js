/* ==========================================================================
   电影档案 · 主脚本
   结构：1. 工具  2. 数据预处理  3. Hero  4. 片库渲染与筛选  5. 时间线
        6. 影人  7. 洞察图表  8. 详情弹窗  9. 导航与全局交互  10. 初始化
   ========================================================================== */
(function () {
  'use strict';

  var DATA = window.MOVIE_UNIVERSE;
  if (!DATA || !Array.isArray(DATA.movies)) return;

  var MOVIES = DATA.movies;
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  /* ---------- 1. 工具 ---------- */
  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function splitList(s) {
    return String(s || '').split('/').map(function (x) { return x.trim(); }).filter(Boolean);
  }
  function fmtCount(n) {
    if (n == null) return '';
    // 与 Obsidian 档案规矩对齐：>10万写到万并保留一位小数；≤10万保留千分位精确数
    if (n > 100000) {
      var w = n / 10000;
      return (Math.round(w * 10) / 10).toFixed(1) + '万人';
    }
    return Math.round(n).toLocaleString('en-US') + '人';
  }
  function debounce(fn, wait) {
    var t;
    var wrapped = function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, wait);
    };
    wrapped.cancel = function () { clearTimeout(t); };
    return wrapped;
  }
  function isMobile() { return window.matchMedia('(max-width: 820px)').matches; }
  function isNarrow() { return window.matchMedia('(max-width: 640px)').matches; }
  function scrollBehavior() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  }
  function webpPath(path) { return String(path).replace(/\.jpe?g$/i, '.webp'); }
  function pictureHTML(path, attrs) {
    return '<picture><source srcset="' + esc(webpPath(path)) + '" type="image/webp">' +
      '<img src="' + esc(path) + '" ' + attrs + '></picture>';
  }
  // 统一片长格式：去除数字与「分钟」间不一致的空格（如 "157 分钟" -> "157分钟"）
  function cleanRuntime(str) {
    return String(str || '')
      .replace(/(\d+)\s+分钟/g, '$1分钟')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }
  // 清洗豆瓣简介残留的中文汉字间误插空格（保留英文词间空格与「饰/配音」前分隔空格）
  function cleanSummaryText(str) {
    var s = String(str || '');
    var prev;
    do {
      prev = s;
      s = s.replace(/([\u4e00-\u9fa5])[ \t\u3000]+(?!(?:饰|配音)[）)])([\u4e00-\u9fa5])/g, '$1$2');
    } while (s !== prev);
    s = s.replace(/([\u4e00-\u9fa5])[ \t\u3000]+([，。！？；：、）】》」』“”])/g, '$1$2');
    s = s.replace(/([（【《「『“])[ \t\u3000]+([\u4e00-\u9fa5])/g, '$1$2');
    return s;
  }

  /* ---------- 1.5 零依赖拼音首字母索引器（自动支持现有与未来新增影片） ---------- */
  var PY_BOUNDARIES = [
    ['a', '阿'], ['b', '八'], ['c', '嚓'], ['d', '哒'], ['e', '妸'], ['f', '发'],
    ['g', '旮'], ['h', '哈'], ['j', '讥'], ['k', '咔'], ['l', '垃'], ['m', '妈'],
    ['n', '拿'], ['o', '噢'], ['p', '妑'], ['q', '七'], ['r', '呥'], ['s', '仨'],
    ['t', '它'], ['w', '哇'], ['x', '夕'], ['y', '丫'], ['z', '匝']
  ];
  var PY_POLY = {
    '传': 'zc', '朝': 'cz', '重': 'cz', '长': 'cz', '乐': 'ly', '行': 'xh',
    '藏': 'cz', '弹': 'dt', '阿': 'ae', '还': 'hx', '降': 'jx', '哪': 'n',
    '吒': 'z', '茜': 'xq', '角': 'jq', '色': 's', '血': 'x', '露': 'l',
    '调': 'dt', '差': 'c', '省': 'sx', '率': 'ls', '模': 'm', '给': 'g',
    '秘': 'mb', '奇': 'qj', '厦': 'xs'
  };
  var pyCollator = (typeof Intl !== 'undefined' && Intl.Collator)
    ? new Intl.Collator('zh-Hans-CN-u-co-pinyin')
    : null;

  function charInitials(ch) {
    if (PY_POLY[ch]) return PY_POLY[ch];
    if (!pyCollator) return '';
    for (var i = PY_BOUNDARIES.length - 1; i >= 0; i--) {
      if (pyCollator.compare(ch, PY_BOUNDARIES[i][1]) >= 0) {
        return PY_BOUNDARIES[i][0];
      }
    }
    return '';
  }

  function toPinyinInitials(str) {
    var primary = '';
    var alt = '';
    var hasAlt = false;
    var s = String(str || '');
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (/[A-Za-z0-9]/.test(ch)) {
        var lo = ch.toLowerCase();
        primary += lo;
        alt += lo;
      } else if (/[\u4e00-\u9fa5]/.test(ch)) {
        var init = charInitials(ch);
        if (init) {
          primary += init.charAt(0);
          alt += init.length > 1 ? init.charAt(1) : init.charAt(0);
          if (init.length > 1) hasAlt = true;
        }
      }
    }
    return hasAlt ? (primary + ' ' + alt) : primary;
  }

  /* ---------- 2. 数据预处理 ---------- */
  MOVIES.forEach(function (m, i) {
    m._i = i;
    m._genres = splitList(m.genre);
    m._countries = splitList(m.country);
    m._directors = splitList(m.director);
    m._cast = splitList(m.cast);
    m._decade = Math.floor(m.year / 10) * 10;
    m._pyTitle = toPinyinInitials(m.title);
    m._pyDir = m._directors.map(toPinyinInitials).join(' ');
    m._search = [m.title, m._pyTitle, m.aka, m.director, m._pyDir, m.cast, m.genre, m.country, m.language]
      .join(' ').toLowerCase();
  });

  var DECADES = [];
  MOVIES.forEach(function (m) { if (DECADES.indexOf(m._decade) < 0) DECADES.push(m._decade); });
  DECADES.sort(function (a, b) { return a - b; });

  function countBy(key) {
    var map = {};
    MOVIES.forEach(function (m) {
      m[key].forEach(function (v) { map[v] = (map[v] || 0) + 1; });
    });
    return Object.keys(map).map(function (k) { return { name: k, count: map[k] }; })
      .sort(function (a, b) { return b.count - a.count || a.name.localeCompare(b.name, 'zh'); });
  }
  var GENRES = countBy('_genres');
  var COUNTRIES = countBy('_countries');

  /* ---------- 3. Hero ---------- */
  function renderHero() {
    // 背景海报墙：取豆瓣评分最高的若干部，打散排布
    var pool = MOVIES.slice().sort(function (a, b) {
      return (b.douban.score || 0) - (a.douban.score || 0);
    }).slice(0, 16);
    var backdrop = $('#heroBackdrop');
    if (backdrop) {
      backdrop.innerHTML = pool.map(function (m) {
        return pictureHTML(m.thumb,
          'alt="" loading="lazy" decoding="async" fetchpriority="low" width="' +
          (m.thumbW || 240) + '" height="' + (m.thumbH || 360) + '"');
      }).join('');
    }

    // 底部跑马灯：精选 24 部高分影片按上映年份排布并复制一份循环（48 张图替代 204 张，大幅减负 DOM）
    var strip = $('#stripTrack');
    if (strip) {
      var stripPool = MOVIES.slice().sort(function (a, b) {
        return (b.douban.score || 0) - (a.douban.score || 0) || (b.douban.count || 0) - (a.douban.count || 0);
      }).slice(0, 24).sort(function (a, b) {
        return a.releaseDate.localeCompare(b.releaseDate);
      });
      var html = stripPool.map(function (m) {
        return pictureHTML(m.thumb,
          'alt="" loading="lazy" decoding="async" fetchpriority="low" width="' +
          (m.thumbW || 240) + '" height="' + (m.thumbH || 360) + '"');
      }).join('');
      strip.innerHTML = html + html;
    }

    // 统计数字
    var avg = MOVIES.reduce(function (s, m) { return s + (m.douban.score || 0); }, 0) / MOVIES.length;
    var top9 = MOVIES.filter(function (m) { return (m.douban.score || 0) >= 9; }).length;
    var years = MOVIES.map(function (m) { return m.year; });
    var span = Math.max.apply(null, years) - Math.min.apply(null, years);

    var stats = $('#heroStats');
    if (stats) {
      stats.innerHTML =
        stat('影片', MOVIES.length, '部') +
        stat('时间跨度', span, '年') +
        stat('豆瓣均分', avg.toFixed(2), '/ 10') +
        stat('豆瓣 9 分以上', top9, '部');
    }
  }

  /* ---------- 3.5 全屏影院背景：中间双大海报（错峰轮播）+ 左右双翼胶片慢流 ---------- */
  var ambientMounted = false;
  var ambientTimer = null;
  function renderAmbientPosters() {
    if (ambientMounted || window.innerWidth < 768) return;
    var host = $('#ambientPosters');
    if (!host) return;
    ambientMounted = true;

    // 精选豆瓣高分经典片单：前 24 部供中央双巨幕大海报错峰轮播，左右双翼精简至 24 部（4 列 × 6 部）
    var sorted = MOVIES.slice().sort(function (a, b) {
      return (b.douban.score || 0) - (a.douban.score || 0);
    });
    var heroPool = sorted.slice(0, 24);
    var wingPool = sorted.slice(0, 24);

    var cols = [[], [], [], []];
    for (var i = 0; i < wingPool.length; i++) {
      cols[i % 4].push(wingPool[i]);
    }

    function colHTML(items, reverse, delaySec) {
      var cards = items.map(function (m) {
        return pictureHTML(m.thumb,
          'alt="" loading="lazy" decoding="async" fetchpriority="low" width="' +
          (m.thumbW || 240) + '" height="' + (m.thumbH || 360) + '"');
      }).join('');
      return '<div class="ambient-col' + (reverse ? ' is-reverse' : '') + '">' +
        '<div class="ambient-track" style="animation-delay:' + delaySec + 's">' + cards + cards + '</div>' +
      '</div>';
    }

    host.innerHTML =
      '<div class="ambient-center" id="ambientCenter">' +
        '<div class="ambient-stage is-left-stage" data-stage="0">' +
          '<div class="ambient-hero-slide" data-slide="0"></div>' +
          '<div class="ambient-hero-slide" data-slide="1"></div>' +
        '</div>' +
        '<div class="ambient-stage is-right-stage" data-stage="1">' +
          '<div class="ambient-hero-slide" data-slide="0"></div>' +
          '<div class="ambient-hero-slide" data-slide="1"></div>' +
        '</div>' +
      '</div>' +
      '<div class="ambient-wing is-left">' + colHTML(cols[0], false, -18) + colHTML(cols[1], true, -64) + '</div>' +
      '<div class="ambient-wing is-right">' + colHTML(cols[2], true, -42) + colHTML(cols[3], false, -95) + '</div>';

    // 中央双大海报独立双缓冲槽位，错峰每 7 秒交替切换其中一张（两张绝不同片）
    var stageEls = $$('.ambient-stage', host);
    var stageSlides = stageEls.map(function (st) { return $$('.ambient-hero-slide', st); });
    var activeSlots = [0, 0];
    var shownIdx = [
      Math.floor(Math.random() * Math.min(6, heroPool.length)),
      0
    ];
    shownIdx[1] = (shownIdx[0] + Math.floor(heroPool.length / 2)) % heroPool.length;
    var cursor = (shownIdx[0] + 1) % heroPool.length;
    var turn = 0;

    function pickNextIndex(avoidIdx) {
      for (var tries = 0; tries < heroPool.length; tries++) {
        var cand = cursor;
        cursor = (cursor + 1) % heroPool.length;
        if (cand !== avoidIdx && cand !== shownIdx[0] && cand !== shownIdx[1]) return cand;
      }
      return (avoidIdx + 1) % heroPool.length;
    }

    function showStageSlide(stageIdx, poolIdx) {
      var slides = stageSlides[stageIdx];
      var movie = heroPool[poolIdx];
      if (!slides || !slides.length || !movie) return;
      var prevSlot = activeSlots[stageIdx];
      var nextSlot = 1 - prevSlot;
      var el = slides[nextSlot];
      var prev = slides[prevSlot];
      el.innerHTML = pictureHTML(movie.poster,
        'alt="" decoding="async" fetchpriority="low" width="' +
        ((movie.thumbW || 240) * 2) + '" height="' + ((movie.thumbH || 360) * 2) + '"');
      el.classList.remove('is-active');
      void el.offsetWidth;
      el.classList.add('is-active');
      if (prev) prev.classList.remove('is-active');
      activeSlots[stageIdx] = nextSlot;
      shownIdx[stageIdx] = poolIdx;
    }

    showStageSlide(0, shownIdx[0]);
    showStageSlide(1, shownIdx[1]);

    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduce && heroPool.length > 2) {
      ambientTimer = setInterval(function () {
        if (document.hidden) return;
        var sIdx = turn;
        turn = 1 - turn;
        var other = shownIdx[1 - sIdx];
        showStageSlide(sIdx, pickNextIndex(other));
      }, 7000);
    }
  }
  function stat(label, value, unit) {
    return '<div><dt>' + label + '</dt><dd><b>' + value + '</b><span>' + unit + '</span></dd></div>';
  }

  /* ---------- 4. 片库渲染与筛选 ---------- */
  var state = {
    q: '',
    decade: 'all',
    genre: 'all',
    country: 'all',
    sort: 'date-asc',
    db9: false,
    hasRt: false,
    person: null,
    seen: 'all',
    page: 1
  };
  var lastGridCols = 0;
  var filtered = [];
  var suppressingUrlSync = false;

  /* ---------- 4.1 「我也看过」纯前端打卡与重合度统计 ---------- */
  var SEEN_STORAGE_KEY = 'movie-seen-v1';
  var seenMap = {};
  var clearConfirmTimer = null;

  function movieKey(m) {
    return (m && (m.imdbId || m.title)) || '';
  }

  function loadSeen() {
    seenMap = {};
    try {
      var raw = localStorage.getItem(SEEN_STORAGE_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr)) {
        arr.forEach(function (k) {
          if (typeof k === 'string' && k) seenMap[k] = true;
        });
      }
    } catch (e) {}
  }

  function saveSeen() {
    try {
      localStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(Object.keys(seenMap)));
    } catch (e) {}
  }

  function isSeenMovie(m) {
    return !!seenMap[movieKey(m)];
  }

  function getSeenMovies() {
    return MOVIES.filter(isSeenMovie);
  }

  function syncSeenUI() {
    var total = MOVIES.length;
    var watched = getSeenMovies().length;
    var unwatched = Math.max(0, total - watched);
    var pct = total ? Math.round((watched / total) * 100) : 0;

    var textEl = $('#seenText');
    if (textEl) {
      textEl.innerHTML = '你与站长看过相同影片 <b>' + watched + ' / ' + total + '</b>（' + pct + '%）';
    }
    var fill = $('#seenProgressFill');
    if (fill) fill.style.width = pct + '%';
    var wc = $('#seenWatchedCount');
    if (wc) wc.textContent = String(watched);
    var uc = $('#seenUnwatchedCount');
    if (uc) uc.textContent = String(unwatched);
    var clearBtn = $('#seenClearBtn');
    if (clearBtn) clearBtn.hidden = watched === 0;

    $$('[data-seen-filter]').forEach(function (btn) {
      var on = btn.getAttribute('data-seen-filter') === state.seen;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });

    $$('[data-toggle-seen]').forEach(function (el) {
      var k = el.getAttribute('data-toggle-seen');
      var on = !!seenMap[k];
      el.classList.toggle('is-seen', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
      el.setAttribute('title', on ? '已标记看过（点击取消）' : '标记为我看过');
    });

    var detailSeen = $('[data-detail-seen]');
    if (detailSeen) {
      var dk = detailSeen.getAttribute('data-detail-seen');
      var don = !!seenMap[dk];
      detailSeen.classList.toggle('is-seen', don);
      detailSeen.setAttribute('aria-pressed', don ? 'true' : 'false');
      detailSeen.innerHTML = (don ? '已看过 ✓' : '我也看过') +
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>';
    }
  }

  function toggleSeenByKey(key, movieTitle) {
    if (!key) return;
    if (seenMap[key]) {
      delete seenMap[key];
      showToast('已取消看过：' + (movieTitle || '影片'));
    } else {
      seenMap[key] = true;
      var cnt = getSeenMovies().length;
      showToast('已打卡看过（' + cnt + '/' + MOVIES.length + '）');
    }
    saveSeen();
    syncSeenUI();
    if (state.seen !== 'all') {
      refresh('replace');
    }
  }

  /* ---------- 4.2 URL Query 双向同步（支持分享筛选片单与前进/后退） ---------- */
  var VALID_SORTS = ['date-asc', 'date-desc', 'douban-desc', 'imdb-desc', 'rt-desc', 'runtime-desc', 'title-asc'];

  function hasActiveFilter() {
    return !!(
      state.q.trim() ||
      state.decade !== 'all' ||
      state.genre !== 'all' ||
      state.country !== 'all' ||
      state.sort !== 'date-asc' ||
      state.db9 ||
      state.hasRt ||
      state.person ||
      state.seen !== 'all'
    );
  }

  function buildFilterSearch() {
    if (!window.URLSearchParams) return '';
    var p = new URLSearchParams();
    var q = state.q.trim();
    if (q) p.set('q', q);
    if (state.decade !== 'all') p.set('decade', state.decade + 's');
    if (state.genre !== 'all') p.set('genre', state.genre);
    if (state.country !== 'all') p.set('country', state.country);
    if (state.sort && state.sort !== 'date-asc') p.set('sort', state.sort);
    if (state.db9) p.set('db9', '1');
    if (state.hasRt) p.set('rt', '1');
    if (state.seen !== 'all') p.set('seen', state.seen);
    if (state.person && state.person.name) {
      p.set(state.person.type === 'director' ? 'director' : 'cast', state.person.name);
    }
    var s = p.toString();
    return s ? '?' + s : '';
  }

  function syncUrlQuery(mode) {
    if (suppressingUrlSync || !window.history || !window.URLSearchParams) return;
    var nextSearch = buildFilterSearch();
    if (nextSearch === (location.search || '')) return;
    var nextUrl = location.pathname + nextSearch + (location.hash || '');
    try {
      if (mode === 'push') {
        history.pushState(null, '', nextUrl);
      } else {
        history.replaceState(null, '', nextUrl);
      }
    } catch (e) {}
  }

  function readStateFromUrl() {
    state.q = '';
    state.decade = 'all';
    state.genre = 'all';
    state.country = 'all';
    state.sort = 'date-asc';
    state.db9 = false;
    state.hasRt = false;
    state.person = null;
    state.seen = 'all';
    state.page = 1;

    if (window.URLSearchParams && location.search) {
      var p = new URLSearchParams(location.search);
      var q = p.get('q');
      if (q) state.q = q;

      var dec = p.get('decade');
      if (dec) {
        var decNum = Number(String(dec).replace(/s$/i, ''));
        if (DECADES.indexOf(decNum) >= 0) state.decade = String(decNum);
      }
      var genre = p.get('genre');
      if (genre && GENRES.some(function (g) { return g.name === genre; })) {
        state.genre = genre;
      }
      var country = p.get('country');
      if (country && COUNTRIES.some(function (c) { return c.name === country; })) {
        state.country = country;
      }
      var sort = p.get('sort');
      if (sort === 'rating') sort = 'douban-desc';
      if (sort && VALID_SORTS.indexOf(sort) >= 0) state.sort = sort;

      if (p.get('db9') === '1' || p.get('db9') === 'true') state.db9 = true;
      if (p.get('rt') === '1' || p.get('rt') === 'true') state.hasRt = true;

      var seen = p.get('seen');
      if (seen === 'watched' || seen === 'unwatched') state.seen = seen;

      var dir = p.get('director');
      var cast = p.get('cast');
      if (dir) state.person = { name: dir, type: 'director' };
      else if (cast) state.person = { name: cast, type: 'cast' };
    }

    var inp = $('#searchInput');
    if (inp) inp.value = state.q;
    var clr = $('#searchClear');
    if (clr) clr.hidden = !state.q;
    var ds = $('#decadeSelect');
    if (ds) ds.value = state.decade;
    var gs = $('#genreSelect');
    if (gs) gs.value = state.genre;
    var cs = $('#countrySelect');
    if (cs) cs.value = state.country;
    var ss = $('#sortSelect');
    if (ss) ss.value = state.sort;
  }

  function getGridCols() {
    var grid = $('#grid');
    if (grid && window.getComputedStyle) {
      var tpl = window.getComputedStyle(grid).gridTemplateColumns || '';
      var tracks = tpl.trim().split(/\s+/).filter(function (t) {
        return t && t !== 'none' && !isNaN(parseFloat(t));
      });
      if (tracks.length > 0) return tracks.length;
    }
    if (isNarrow()) return 2;
    var w = grid ? grid.clientWidth : Math.min(window.innerWidth * 0.92, 1720);
    return Math.max(2, Math.floor((w + 18) / 204));
  }
  function getPageSize() {
    var cols = getGridCols();
    lastGridCols = cols;
    // 取 >= 24 的最小整倍数（2/3/4/6/8列→24部，5列→25部，7列→28部），确保末尾行满排无缺口
    return Math.ceil(24 / cols) * cols;
  }

  function fillSelect(sel, items, allLabel) {
    var html = '<option value="all">' + allLabel + '</option>';
    items.forEach(function (it) {
      html += '<option value="' + esc(it.name) + '">' + esc(it.name) + '（' + it.count + '）</option>';
    });
    sel.innerHTML = html;
  }

  function initFilters() {
    fillSelect($('#decadeSelect'), DECADES.map(function (d) {
      return { name: String(d), count: MOVIES.filter(function (m) { return m._decade === d; }).length };
    }), '全部年代');
    fillSelect($('#genreSelect'), GENRES, '全部类型');
    fillSelect($('#countrySelect'), COUNTRIES, '全部地区');
  }

  function applyFilters() {
    var q = state.q.trim().toLowerCase();
    filtered = MOVIES.filter(function (m) {
      if (state.decade !== 'all' && m._decade !== Number(state.decade)) return false;
      if (state.genre !== 'all' && m._genres.indexOf(state.genre) < 0) return false;
      if (state.country !== 'all' && m._countries.indexOf(state.country) < 0) return false;
      if (state.db9 && (m.douban.score || 0) < 9) return false;
      if (state.hasRt && m.rt == null) return false;
      if (state.seen === 'watched' && !isSeenMovie(m)) return false;
      if (state.seen === 'unwatched' && isSeenMovie(m)) return false;
      if (state.person) {
        var pool = state.person.type === 'director' ? m._directors : m._cast;
        if (pool.indexOf(state.person.name) < 0) return false;
      }
      if (q && m._search.indexOf(q) < 0) return false;
      return true;
    });

    var sorters = {
      'date-asc': function (a, b) { return a.releaseDate.localeCompare(b.releaseDate); },
      'date-desc': function (a, b) { return b.releaseDate.localeCompare(a.releaseDate); },
      'douban-desc': function (a, b) { return (b.douban.score || 0) - (a.douban.score || 0); },
      'imdb-desc': function (a, b) { return (b.imdb.score || 0) - (a.imdb.score || 0); },
      'rt-desc': function (a, b) { return (b.rt == null ? -1 : b.rt) - (a.rt == null ? -1 : a.rt); },
      'runtime-desc': function (a, b) { return (b.runtimeMin || 0) - (a.runtimeMin || 0); },
      'title-asc': function (a, b) { return a.title.localeCompare(b.title, 'zh'); }
    };
    filtered.sort(sorters[state.sort] || sorters['date-asc']);
    navList = filtered.map(function (m) { return m._i; });
  }

  function cardHTML(m, isEager) {
    var score = m.douban.score ? '<i>豆</i>' + m.douban.score.toFixed(1) : '';
    var key = movieKey(m);
    var seen = !!seenMap[key];
    var imgLoadAttr = isEager ? 'fetchpriority="high"' : 'loading="lazy"';
    return (
      '<button class="movie-card" type="button" data-idx="' + m._i + '" aria-label="' + esc(m.title) + '，' + m.year + ' 年，豆瓣 ' + (m.douban.score || '暂无') + ' 分">' +
        '<div class="poster">' +
          pictureHTML(m.thumb, 'alt="《' + esc(m.title) + '》电影海报" ' + imgLoadAttr + ' decoding="async" width="' + (m.thumbW || 240) + '" height="' + (m.thumbH || 360) + '"') +
          (score ? '<span class="poster-badge">' + score + '</span>' : '') +
          '<span class="card-seen-btn' + (seen ? ' is-seen' : '') + '" role="button" tabindex="0" data-toggle-seen="' + esc(key) + '" data-seen-title="' + esc(m.title) + '" aria-pressed="' + (seen ? 'true' : 'false') + '" aria-label="' + (seen ? '取消看过' : '标记看过') + '《' + esc(m.title) + '》" title="' + (seen ? '已标记看过（点击取消）' : '标记为我看过') + '">✓</span>' +
          '<span class="poster-year">' + m.year + '</span>' +
        '</div>' +
        '<div class="movie-meta">' +
          '<div class="movie-title">' + esc(m.title) + '</div>' +
          '<div class="movie-sub">' + esc(m._directors.join(' / ')) + '</div>' +
        '</div>' +
      '</button>'
    );
  }

  function renderGrid() {
    var grid = $('#grid');
    var empty = $('#emptyState');
    var more = $('#loadMoreBtn');
    var count = $('#resultCount');

    if (!filtered.length) {
      grid.innerHTML = '';
      empty.hidden = false;
      more.hidden = true;
      count.textContent = '共 0 部';
      return;
    }
    empty.hidden = true;

    var pageSize = getPageSize();
    var shown = Math.min(state.page * pageSize, filtered.length);
    var remaining = filtered.length - shown;
    // 首屏第一行（前 5 张海报）取消 loading="lazy" 并标 fetchpriority="high" 优化 LCP
    grid.innerHTML = filtered.slice(0, shown).map(function (m, idx) {
      return cardHTML(m, idx < 5);
    }).join('');
    more.hidden = remaining <= 0;
    if (remaining > 0) {
      more.textContent = '加载更多（剩余 ' + remaining + ' 部）';
    }

    count.textContent = '共 ' + filtered.length + ' 部' +
      (remaining > 0 ? '，显示前 ' + shown + ' 部' : '');
  }

  function renderChips() {
    var box = $('#activeFilters');
    var chips = [];
    if (state.q) chips.push({ key: 'q', label: '关键词：' + state.q });
    if (state.decade !== 'all') chips.push({ key: 'decade', label: state.decade + ' 年代' });
    if (state.genre !== 'all') chips.push({ key: 'genre', label: '类型：' + state.genre });
    if (state.country !== 'all') chips.push({ key: 'country', label: '地区：' + state.country });
    if (state.db9) chips.push({ key: 'db9', label: '豆瓣 9 分+' });
    if (state.hasRt) chips.push({ key: 'rt', label: '有烂番茄评分' });
    if (state.seen === 'watched') chips.push({ key: 'seen', label: '只看我看过的' });
    if (state.seen === 'unwatched') chips.push({ key: 'seen', label: '待补片单（未看）' });
    if (state.person) {
      chips.push({ key: 'person', label: (state.person.type === 'director' ? '导演：' : '演员：') + state.person.name });
    }
    box.innerHTML = chips.map(function (c) {
      return '<span class="chip">' + esc(c.label) +
        '<button type="button" data-clear="' + c.key + '" aria-label="移除筛选 ' + esc(c.label) + '">×</button></span>';
    }).join('');
    var shareBtn = $('#shareFilterBtn');
    if (shareBtn) shareBtn.hidden = !hasActiveFilter();
  }

  function syncQuickPills() {
    $$('[data-quick]').forEach(function (btn) {
      var k = btn.getAttribute('data-quick');
      var on = (k === 'db9' && state.db9) || (k === 'rt' && state.hasRt);
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function refresh(urlMode) {
    applyFilters();
    syncQuickPills();
    syncSeenUI();
    renderChips();
    renderGrid();
    if (urlMode !== 'none') {
      syncUrlQuery(urlMode || 'push');
    }
  }

  function resetFilters() {
    state.q = '';
    state.decade = 'all';
    state.genre = 'all';
    state.country = 'all';
    state.sort = 'date-asc';
    state.db9 = false;
    state.hasRt = false;
    state.person = null;
    state.seen = 'all';
    state.page = 1;
    $('#searchInput').value = '';
    $('#searchClear').hidden = true;
    $('#decadeSelect').value = 'all';
    $('#genreSelect').value = 'all';
    $('#countrySelect').value = 'all';
    $('#sortSelect').value = 'date-asc';
    refresh('push');
  }

  function bindFilters() {
    var input = $('#searchInput');
    var clear = $('#searchClear');

    var onSearchInput = debounce(function () {
      state.q = input.value;
      state.page = 1;
      clear.hidden = !input.value;
      refresh('replace');
    }, 180);
    input.addEventListener('input', onSearchInput);
    input._syncNow = function () {
      if (onSearchInput.cancel) onSearchInput.cancel();
      state.q = input.value;
      state.page = 1;
      clear.hidden = !input.value;
      refresh('replace');
    };

    clear.addEventListener('click', function () {
      input.value = '';
      state.q = '';
      state.page = 1;
      clear.hidden = true;
      refresh('push');
      input.focus();
    });

    $('#decadeSelect').addEventListener('change', function (e) {
      state.decade = e.target.value; state.page = 1; refresh('push');
    });
    $('#genreSelect').addEventListener('change', function (e) {
      state.genre = e.target.value; state.page = 1; refresh('push');
    });
    $('#countrySelect').addEventListener('change', function (e) {
      state.country = e.target.value; state.page = 1; refresh('push');
    });
    $('#sortSelect').addEventListener('change', function (e) {
      state.sort = e.target.value; state.page = 1; refresh('push');
    });

    var quickBox = $('#quickFilters');
    if (quickBox) {
      quickBox.addEventListener('click', function (e) {
        if (e.target.closest('#shareFilterBtn')) {
          var shareUrl = location.origin + location.pathname + buildFilterSearch();
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(shareUrl).then(function () {
              showToast('已复制当前筛选片单链接');
            }, function () {
              showToast('请直接复制当前地址栏链接');
            });
          } else {
            showToast('请直接复制当前地址栏链接');
          }
          return;
        }
        var btn = e.target.closest('[data-quick]');
        if (!btn) return;
        var k = btn.getAttribute('data-quick');
        if (k === 'db9') state.db9 = !state.db9;
        if (k === 'rt') state.hasRt = !state.hasRt;
        state.page = 1;
        refresh('push');
      });
    }

    var seenBar = $('#seenBar');
    if (seenBar) {
      seenBar.addEventListener('click', function (e) {
        var tab = e.target.closest('[data-seen-filter]');
        if (tab) {
          state.seen = tab.getAttribute('data-seen-filter') || 'all';
          state.page = 1;
          refresh('push');
          return;
        }
        if (e.target.closest('#tonightBtn')) {
          openTonightModal();
          return;
        }
        if (e.target.closest('#seenShareBtn')) {
          openOverlapShareCard();
          return;
        }
        var expToggle = e.target.closest('#exportToggleBtn');
        if (expToggle) {
          var menu = $('#exportMenu');
          if (menu) {
            var opening = menu.hidden;
            menu.hidden = !opening;
            expToggle.setAttribute('aria-expanded', opening ? 'true' : 'false');
          }
          return;
        }
        var expFmt = e.target.closest('[data-export-fmt]');
        if (expFmt) {
          var menu2 = $('#exportMenu');
          var btn2 = $('#exportToggleBtn');
          if (menu2) menu2.hidden = true;
          if (btn2) btn2.setAttribute('aria-expanded', 'false');
          exportWatchlist(expFmt.getAttribute('data-export-fmt'));
          return;
        }
        var clr = e.target.closest('#seenClearBtn');
        if (clr) {
          if (clr.classList.contains('is-confirm')) {
            clearTimeout(clearConfirmTimer);
            clr.classList.remove('is-confirm');
            clr.textContent = '清空';
            seenMap = {};
            saveSeen();
            syncSeenUI();
            if (state.seen !== 'all') refresh('replace');
            showToast('已清空观影打卡记录');
          } else {
            clr.classList.add('is-confirm');
            clr.textContent = '确认清空?';
            clearTimeout(clearConfirmTimer);
            clearConfirmTimer = setTimeout(function () {
              clr.classList.remove('is-confirm');
              clr.textContent = '清空';
            }, 3000);
          }
        }
      });
    }

    document.addEventListener('click', function (e) {
      var wrap = $('#exportWrap');
      var menu = $('#exportMenu');
      var toggle = $('#exportToggleBtn');
      if (wrap && menu && !menu.hidden && !wrap.contains(e.target)) {
        menu.hidden = true;
        if (toggle) toggle.setAttribute('aria-expanded', 'false');
      }
    });

    $('#activeFilters').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-clear]');
      if (!btn) return;
      var key = btn.getAttribute('data-clear');
      if (key === 'q') { state.q = ''; input.value = ''; clear.hidden = true; }
      if (key === 'decade') { state.decade = 'all'; $('#decadeSelect').value = 'all'; }
      if (key === 'genre') { state.genre = 'all'; $('#genreSelect').value = 'all'; }
      if (key === 'country') { state.country = 'all'; $('#countrySelect').value = 'all'; }
      if (key === 'db9') state.db9 = false;
      if (key === 'rt') state.hasRt = false;
      if (key === 'seen') state.seen = 'all';
      if (key === 'person') state.person = null;
      state.page = 1;
      refresh('push');
    });

    $('#resetBtn').addEventListener('click', resetFilters);

    $('#loadMoreBtn').addEventListener('click', function () {
      state.page++;
      renderGrid();
    });

    window.addEventListener('resize', debounce(function () {
      if (!filtered.length) return;
      var cols = getGridCols();
      if (cols !== lastGridCols && state.page * Math.ceil(24 / cols) * cols < filtered.length + cols) {
        renderGrid();
      }
    }, 200), { passive: true });

    window.addEventListener('popstate', function () {
      suppressingUrlSync = true;
      readStateFromUrl();
      refresh('none');
      suppressingUrlSync = false;
    });

    function handleCardInteraction(e, containerSelector) {
      var seenBtn = e.target.closest('[data-toggle-seen]');
      if (seenBtn) {
        e.preventDefault();
        e.stopPropagation();
        toggleSeenByKey(
          seenBtn.getAttribute('data-toggle-seen'),
          seenBtn.getAttribute('data-seen-title')
        );
        return true;
      }
      var card = e.target.closest('.movie-card');
      if (card) {
        if (containerSelector === '#grid') {
          navList = filtered.map(function (m) { return m._i; });
        } else {
          navList = $$('.movie-card', $(containerSelector)).map(function (c) {
            return Number(c.getAttribute('data-idx'));
          });
        }
        openDetail(Number(card.getAttribute('data-idx')));
        return true;
      }
      return false;
    }

    $('#grid').addEventListener('click', function (e) {
      handleCardInteraction(e, '#grid');
    });
    $('#grid').addEventListener('keydown', function (e) {
      var seenBtn = e.target.closest('[data-toggle-seen]');
      if (!seenBtn) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        toggleSeenByKey(
          seenBtn.getAttribute('data-toggle-seen'),
          seenBtn.getAttribute('data-seen-title')
        );
      }
    });
  }

  /* ---------- 5. 时间线 ---------- */
  // 时间线、影人、洞察都在首屏下方，接近视口时再渲染，避免打开页面
  // 就生成数百个卡片和图片节点。导航直达或打印时则立即补齐。
  var deferredRendered = {};
  function renderDeferred(name) {
    if (deferredRendered[name]) return;
    deferredRendered[name] = true;
    if (name === 'timeline') renderTimeline();
    if (name === 'people') renderPeople();
    if (name === 'insight') renderInsight();
  }
  function initDeferred() {
    var targets = [
      ['timeline', $('#timeline')]
    ];
    if (!('IntersectionObserver' in window)) {
      targets.forEach(function (item) { renderDeferred(item[0]); });
      return;
    }
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        renderDeferred(entry.target.id);
        observer.unobserve(entry.target);
      });
    }, { rootMargin: '900px 0px' });
    targets.forEach(function (item) { if (item[1]) observer.observe(item[1]); });
    window.addEventListener('beforeprint', function () {
      ['timeline', 'people', 'insight'].forEach(renderDeferred);
    });
  }

  var timelineDecade = 'all';
  var timelineView = 'poster'; // 默认海报视图（1-2 部孤立年份保留展板卡），可随时切换到全展板视图
  try {
    var savedTlView = localStorage.getItem('movie-tl-view');
    if (savedTlView === 'feature' || savedTlView === 'poster') timelineView = savedTlView;
  } catch (e) {}

  function featureCardHTML(m) {
    var db = m.douban.score ? '<span class="tl-f-score"><b>豆瓣</b> ' + m.douban.score.toFixed(1) + '</span>' : '';
    var im = m.imdb.score ? '<span class="tl-f-score"><b>IMDb</b> ' + m.imdb.score.toFixed(1) + '</span>' : '';
    var rt = m.rt != null ? '<span class="tl-f-score"><b>烂番茄</b> ' + m.rt + '%</span>' : '';
    var tags = m._genres.slice(0, 4).map(function (g) {
      return '<span class="tl-f-tag">' + esc(g) + '</span>';
    }).join('');
    return (
      '<button class="movie-card tl-feature" type="button" data-idx="' + m._i + '" aria-label="' + esc(m.title) + '，' + m.year + ' 年，豆瓣 ' + (m.douban.score || '暂无') + ' 分">' +
        '<div class="poster tl-f-poster">' +
          pictureHTML(m.thumb, 'alt="《' + esc(m.title) + '》电影海报" loading="lazy" decoding="async" width="' + (m.thumbW || 240) + '" height="' + (m.thumbH || 360) + '"') +
        '</div>' +
        '<div class="tl-f-body">' +
          '<div class="tl-f-kicker">' + esc(m.releaseDateRaw || String(m.year)) + (m.country ? ' · ' + esc(m._countries.join(' / ')) : '') + '</div>' +
          '<div class="tl-f-title">' + esc(m.title) + '</div>' +
          '<div class="tl-f-meta">' + esc(m._directors.join(' / ')) + (m.runtime ? ' · ' + esc(cleanRuntime(m.runtime.split('/')[0])) : '') + '</div>' +
          (tags ? '<div class="tl-f-tags">' + tags + '</div>' : '') +
          '<div class="tl-f-scores">' + db + im + rt + '</div>' +
        '</div>' +
      '</button>'
    );
  }

  function groupTimeline(list) {
    var byYear = {};
    list.forEach(function (m) {
      (byYear[m.year] = byYear[m.year] || []).push(m);
    });
    var years = Object.keys(byYear).map(Number).sort(function (a, b) { return a - b; });
    var groups = [];
    var buf = null;

    function eraOf(y) {
      if (y < 2000) return 1990; // 1980s 与 1990s 合并为早期经典区间
      return Math.floor(y / 10) * 10;
    }
    function flush() {
      if (buf) { groups.push(buf); buf = null; }
    }

    years.forEach(function (y) {
      var items = byYear[y];
      var isDense = items.length >= 4;
      if (isDense) {
        flush();
        groups.push({ start: y, end: y, items: items });
        return;
      }
      if (buf && (eraOf(y) !== eraOf(buf.start) || buf.items.length + items.length > 8)) {
        flush();
      }
      if (!buf) {
        buf = { start: y, end: y, items: items.slice() };
      } else {
        buf.end = y;
        buf.items = buf.items.concat(items);
      }
    });
    flush();
    return groups;
  }

  var timelineGroups = [];
  var timelineRenderedCount = 0;
  var timelineIO = null;
  var TIMELINE_BATCH = 2;

  function tlGroupHTML(g) {
    var items = g.items;
    var isRange = g.start !== g.end;
    var label = isRange
      ? '<span>' + g.start + '</span><span class="tl-dash">—</span><span>' + g.end + '</span>'
      : String(g.start);
    var note = items.length + ' 部';
    var isFeature = timelineView === 'feature' || items.length <= 2;
    var bodyHTML = isFeature
      ? '<div class="tl-features' + (items.length === 1 ? ' is-single' : '') + '">' + items.map(featureCardHTML).join('') + '</div>'
      : '<div class="tl-items">' + items.map(function (m) { return cardHTML(m, false); }).join('') + '</div>';
    return '<div class="tl-year' + (isRange ? ' is-range' : '') + '">' +
      '<div class="tl-year-label">' + label + '</div>' +
      '<p class="tl-year-note">' + esc(note) + '</p>' +
      bodyHTML +
    '</div>';
  }

  function disconnectTimelineIO() {
    if (timelineIO) {
      timelineIO.disconnect();
      timelineIO = null;
    }
  }

  function syncTimelineMore() {
    var box = $('#timelineList');
    var oldWrap = $('#timelineMoreWrap');
    if (oldWrap) oldWrap.remove();
    disconnectTimelineIO();

    var remainGroups = timelineGroups.length - timelineRenderedCount;
    if (remainGroups <= 0) return;

    var remainMovies = 0;
    for (var i = timelineRenderedCount; i < timelineGroups.length; i++) {
      remainMovies += timelineGroups[i].items.length;
    }
    var wrap = document.createElement('div');
    wrap.className = 'timeline-more-wrap';
    wrap.id = 'timelineMoreWrap';
    wrap.innerHTML = '<button class="btn btn-ghost" type="button" data-tl-more>继续展开后续年份（剩余 ' +
      remainMovies + ' 部）</button>';
    box.appendChild(wrap);

    if ('IntersectionObserver' in window) {
      timelineIO = new IntersectionObserver(function (entries) {
        if (entries[0] && entries[0].isIntersecting) {
          appendTimelineBatch();
        }
      }, { rootMargin: '260px 0px' });
      timelineIO.observe(wrap);
    }
  }

  function appendTimelineBatch() {
    var box = $('#timelineList');
    if (!box || timelineRenderedCount >= timelineGroups.length) return;
    var oldWrap = $('#timelineMoreWrap');
    if (oldWrap) oldWrap.remove();
    disconnectTimelineIO();

    var nextEnd = Math.min(timelineRenderedCount + TIMELINE_BATCH, timelineGroups.length);
    var chunk = timelineGroups.slice(timelineRenderedCount, nextEnd).map(tlGroupHTML).join('');
    box.insertAdjacentHTML('beforeend', chunk);
    timelineRenderedCount = nextEnd;
    syncTimelineMore();
  }

  function renderTimeline() {
    var rail = $('#timelineRail');
    var box = $('#timelineList');

    var html = '<button class="rail-btn' + (timelineDecade === 'all' ? ' is-active' : '') +
      '" type="button" data-decade="all">全部</button>';
    DECADES.forEach(function (d) {
      var n = MOVIES.filter(function (m) { return m._decade === d; }).length;
      html += '<button class="rail-btn' + (timelineDecade === String(d) ? ' is-active' : '') +
        '" type="button" data-decade="' + d + '">' + d + 's<span> · ' + n + '</span></button>';
    });
    rail.innerHTML = html;

    var list = MOVIES.filter(function (m) {
      return timelineDecade === 'all' || m._decade === Number(timelineDecade);
    }).sort(function (a, b) { return a.releaseDate.localeCompare(b.releaseDate); });

    timelineGroups = groupTimeline(list);
    disconnectTimelineIO();

    // 「全部」模式下按年代分段懒挂载（先挂载前 2 组，后续随滚动或点击无缝展开）；单年代则全量渲染
    var initCount = timelineDecade === 'all'
      ? Math.min(TIMELINE_BATCH, timelineGroups.length)
      : timelineGroups.length;
    box.innerHTML = timelineGroups.slice(0, initCount).map(tlGroupHTML).join('');
    timelineRenderedCount = initCount;
    syncTimelineMore();
  }

  function bindTimeline() {
    $('#timelineRail').addEventListener('click', function (e) {
      var btn = e.target.closest('.rail-btn');
      if (!btn) return;
      timelineDecade = btn.getAttribute('data-decade');
      renderTimeline();
      // 移动端点击后把按钮滚进视野
      if (isMobile() && btn.scrollIntoView) {
        btn.scrollIntoView({ behavior: scrollBehavior(), inline: 'center', block: 'nearest' });
      }
    });
    $$('[data-tl-view]').forEach(function (btn) {
      var on = btn.getAttribute('data-tl-view') === timelineView;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $('#timelineList').addEventListener('click', function (e) {
      if (e.target.closest('[data-tl-more]')) {
        appendTimelineBatch();
        return;
      }
      var seenBtn = e.target.closest('[data-toggle-seen]');
      if (seenBtn) {
        e.preventDefault();
        e.stopPropagation();
        toggleSeenByKey(
          seenBtn.getAttribute('data-toggle-seen'),
          seenBtn.getAttribute('data-seen-title')
        );
        return;
      }
      var card = e.target.closest('.movie-card');
      if (card) {
        navList = $$('.movie-card', $('#timelineList')).map(function (c) {
          return Number(c.getAttribute('data-idx'));
        });
        openDetail(Number(card.getAttribute('data-idx')));
      }
    });
    $('#timelineList').addEventListener('keydown', function (e) {
      var seenBtn = e.target.closest('[data-toggle-seen]');
      if (!seenBtn) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        toggleSeenByKey(
          seenBtn.getAttribute('data-toggle-seen'),
          seenBtn.getAttribute('data-seen-title')
        );
      }
    });
    $$('[data-tl-view]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        timelineView = btn.getAttribute('data-tl-view');
        try { localStorage.setItem('movie-tl-view', timelineView); } catch (e) {}
        $$('[data-tl-view]').forEach(function (b) {
          var on = b === btn;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        renderTimeline();
        showToast(timelineView === 'feature' ? '时间线：展板视图' : '时间线：海报视图');
      });
    });
  }

  /* ---------- 6. 影人 ---------- */
  var peopleTab = 'director';

  function buildPeople(field) {
    var map = {};
    MOVIES.forEach(function (m) {
      m[field].forEach(function (name) {
        (map[name] = map[name] || []).push(m);
      });
    });
    return Object.keys(map)
      .filter(function (n) { return map[n].length > 1; })
      .map(function (n) {
        return { name: n, works: map[n] };
      })
      .sort(function (a, b) { return b.works.length - a.works.length || a.name.localeCompare(b.name, 'zh'); });
  }

  function renderPeople() {
    var list = buildPeople(peopleTab === 'director' ? '_directors' : '_cast');
    var box = $('#peopleGrid');
    box.innerHTML = list.map(function (p) {
      var thumbs = p.works.slice(0, 5).map(function (m) {
        return pictureHTML(m.thumb, 'alt="《' + esc(m.title) + '》电影海报" loading="lazy" decoding="async" fetchpriority="low" width="46" height="69"');
      }).join('');
      return '<button class="person" type="button" data-name="' + esc(p.name) + '" data-type="' + peopleTab + '">' +
        '<div class="person-head">' +
          '<span class="person-name">' + esc(p.name) + '</span>' +
          '<span class="person-count">' + p.works.length + ' 部</span>' +
        '</div>' +
        '<div class="person-thumbs">' + thumbs + '</div>' +
        '<p class="person-works">' + esc(p.works.map(function (m) { return m.title + '（' + m.year + '）'; }).join('、')) + '</p>' +
      '</button>';
    }).join('');
  }

  function bindPeople() {
    $$('[data-people-tab]').forEach(function (tab) {
      tab.addEventListener('click', function () {
        renderDeferred('people');
        peopleTab = tab.getAttribute('data-people-tab');
        $$('[data-people-tab]').forEach(function (t) {
          var on = t === tab;
          t.classList.toggle('is-active', on);
          t.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        renderPeople();
      });
    });

    $('#peopleGrid').addEventListener('click', function (e) {
      var card = e.target.closest('.person');
      if (!card) return;
      state.person = {
        name: card.getAttribute('data-name'),
        type: card.getAttribute('data-type')
      };
      state.page = 1;
      refresh();
      closeDrawer();
      var lib = $('#library');
      if (lib) lib.scrollIntoView({ behavior: scrollBehavior() });
      showToast('已筛选：' + state.person.name + ' 的作品');
    });
  }

  /* ---------- 7. 洞察图表 ---------- */
  function barChart(el, items, opts) {
    opts = opts || {};
    var max = Math.max.apply(null, items.map(function (i) { return i.count; }));
    el.innerHTML = items.map(function (it) {
      var pct = Math.round((it.count / max) * 100);
      var inner =
        '<span class="bar-label" title="' + esc(it.name) + '">' + esc(it.name) + '</span>' +
        '<span class="bar-track"><span class="bar-fill' + (opts.gold ? ' is-gold' : '') + '" style="width:' + pct + '%"></span></span>' +
        '<span class="bar-value">' + it.count + (opts.unit || '') + '</span>';
      if (opts.filterKey && it.value != null) {
        return '<button class="bar-row is-btn" type="button" data-chart-key="' + esc(opts.filterKey) +
          '" data-chart-val="' + esc(it.value) + '" title="点击筛选：' + esc(it.name) + '">' + inner + '</button>';
      }
      return '<div class="bar-row">' + inner + '</div>';
    }).join('');
  }

  function renderInsight() {
    // 年代
    barChart($('#chartDecade'), DECADES.map(function (d) {
      return { name: d + 's', value: String(d), count: MOVIES.filter(function (m) { return m._decade === d; }).length };
    }).sort(function (a, b) { return b.count - a.count; }), { filterKey: 'decade' });

    // 类型
    barChart($('#chartGenre'), GENRES.slice(0, 10).map(function (g) {
      return { name: g.name, value: g.name, count: g.count };
    }), { filterKey: 'genre' });

    // 地区
    barChart($('#chartCountry'), COUNTRIES.slice(0, 10).map(function (c) {
      return { name: c.name, value: c.name, count: c.count };
    }), { filterKey: 'country' });

    // 豆瓣评分分布（0.5 分一档）
    var buckets = {};
    MOVIES.forEach(function (m) {
      var s = m.douban.score || 0;
      var key = (Math.floor(s * 2) / 2).toFixed(1);
      buckets[key] = (buckets[key] || 0) + 1;
    });
    var scoreItems = Object.keys(buckets).sort().map(function (k) {
      return { name: k + ' 分', count: buckets[k] };
    });
    barChart($('#chartScore'), scoreItems, { gold: true });

    renderRanking('douban');
  }

  var rankTab = 'douban';
  function renderRanking(kind) {
    rankTab = kind;
    var get = {
      douban: function (m) { return m.douban.score; },
      imdb: function (m) { return m.imdb.score; },
      rt: function (m) { return m.rt; }
    }[kind];

    var tieBreak = {
      douban: function (m) { return m.douban.count || 0; },
      imdb: function (m) { return m.imdb.count || 0; },
      rt: function (m) { return m.douban.score || 0; }
    }[kind];

    var list = MOVIES.filter(function (m) { return get(m) != null; })
      .sort(function (a, b) { return (get(b) - get(a)) || (tieBreak(b) - tieBreak(a)); })
      .slice(0, 10);

    var fmt = {
      douban: function (m) { return m.douban.score.toFixed(1) + '<small>' + fmtCount(m.douban.count) + '</small>'; },
      imdb: function (m) { return m.imdb.score.toFixed(1) + '<small>' + fmtCount(m.imdb.count) + '</small>'; },
      rt: function (m) { return m.rt + '%<small>烂番茄</small>'; }
    }[kind];

    $('#ranking').innerHTML = list.map(function (m, i) {
      return '<li class="rank-item" data-idx="' + m._i + '" tabindex="0" role="button">' +
        '<span class="rank-num">' + (i + 1) + '</span>' +
        pictureHTML(m.thumb, 'alt="《' + esc(m.title) + '》电影海报" loading="lazy" decoding="async" fetchpriority="low" width="44" height="66"') +
        '<span class="rank-info">' +
          '<span class="rank-title-row">' +
            '<span class="rank-title">' + esc(m.title) + '</span>' +
            '<span class="rank-year">' + m.year + '</span>' +
          '</span>' +
          '<span class="rank-sub">' + esc(m._directors.join(' / ')) + '</span>' +
        '</span>' +
        '<span class="rank-score">' + fmt(m) + '</span>' +
      '</li>';
    }).join('');
  }

  function bindInsight() {
    $$('[data-rank]').forEach(function (tab) {
      tab.addEventListener('click', function () {
        renderDeferred('insight');
        $$('[data-rank]').forEach(function (t) {
          var on = t === tab;
          t.classList.toggle('is-active', on);
          t.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        renderRanking(tab.getAttribute('data-rank'));
      });
    });

    var ranking = $('#ranking');
    function openFromRanking(item) {
      navList = $$('.rank-item', ranking).map(function (el) { return Number(el.getAttribute('data-idx')); });
      closeDrawer(true);
      openDetail(Number(item.getAttribute('data-idx')));
    }
    ranking.addEventListener('click', function (e) {
      var item = e.target.closest('.rank-item');
      if (item) openFromRanking(item);
    });
    ranking.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var item = e.target.closest('.rank-item');
      if (!item) return;
      e.preventDefault();
      openFromRanking(item);
    });

    // 洞察页柱状图点击直达筛选
    var insight = $('#insight');
    if (insight) {
      insight.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-chart-key]');
        if (!btn) return;
        var k = btn.getAttribute('data-chart-key');
        var v = btn.getAttribute('data-chart-val');
        if (k === 'decade') { state.decade = v; $('#decadeSelect').value = v; }
        if (k === 'genre') { state.genre = v; $('#genreSelect').value = v; }
        if (k === 'country') { state.country = v; $('#countrySelect').value = v; }
        state.page = 1;
        refresh();
        closeDrawer();
        var lib = $('#library');
        if (lib) lib.scrollIntoView({ behavior: scrollBehavior() });
        showToast('已筛选：' + (k === 'decade' ? v + ' 年代' : v));
      });
    }
  }

  /* ---------- 7.5 侧边栏抽屉控制（影人 / 洞察 / 三方评分榜） ---------- */
  var drawer = $('#archiveDrawer');
  var drawerBody = $('#drawerBody');
  var lastDrawerFocus = null;
  var activeScrollSection = '';
  var activeDrawerTab = '';

  function syncNavHighlight() {
    var navLinks = $$('#siteNav a');
    navLinks.forEach(function (a) {
      var navId = a.getAttribute('data-nav');
      var drId = a.getAttribute('data-open-drawer');
      if (activeDrawerTab) {
        var matchDrawer = (activeDrawerTab === 'people' && drId === 'people') ||
          ((activeDrawerTab === 'insight' || activeDrawerTab === 'ranking') && drId === 'insight');
        a.classList.toggle('is-active', matchDrawer);
      } else if (navId) {
        a.classList.toggle('is-active', navId === activeScrollSection);
      } else if (drId) {
        a.classList.remove('is-active');
      }
    });
  }

  function switchDrawerTab(tabName) {
    if (!drawer) return;
    activeDrawerTab = tabName;
    if (tabName === 'people') renderDeferred('people');
    if (tabName === 'insight' || tabName === 'ranking') renderDeferred('insight');

    $$('[data-drawer-tab]', drawer).forEach(function (btn) {
      var on = btn.getAttribute('data-drawer-tab') === tabName;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $$('[data-drawer-pane]', drawer).forEach(function (pane) {
      pane.hidden = pane.getAttribute('data-drawer-pane') !== tabName;
    });
    if (drawerBody) drawerBody.scrollTop = 0;
    syncNavHighlight();
  }

  function openDrawer(tabName) {
    if (!drawer) return;
    lastDrawerFocus = document.activeElement;
    switchDrawerTab(tabName || 'people');
    drawer.hidden = false;
    document.body.classList.add('is-locked');
    var closeBtn = $('.drawer-close', drawer);
    if (closeBtn) closeBtn.focus({ preventScroll: true });
  }

  function closeDrawer(keepLocked) {
    if (!drawer || drawer.hidden) return;
    drawer.hidden = true;
    activeDrawerTab = '';
    syncNavHighlight();
    if (!keepLocked && (!modal || modal.hidden)) {
      document.body.classList.remove('is-locked');
    }
    if (!keepLocked && lastDrawerFocus && lastDrawerFocus.focus) {
      lastDrawerFocus.focus({ preventScroll: true });
    }
  }

  function bindDrawer() {
    if (!drawer) return;
    document.addEventListener('click', function (e) {
      var trigger = e.target.closest('[data-open-drawer]');
      if (trigger) {
        e.preventDefault();
        openDrawer(trigger.getAttribute('data-open-drawer') || 'people');
        var nav = $('#siteNav');
        var toggle = $('#navToggle');
        if (nav) nav.classList.remove('is-open');
        if (toggle) toggle.setAttribute('aria-expanded', 'false');
        return;
      }
      if (e.target.closest('[data-drawer-close]')) {
        closeDrawer();
      }
    });

    $$('[data-drawer-tab]', drawer).forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchDrawerTab(btn.getAttribute('data-drawer-tab'));
      });
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !drawer.hidden && (!modal || modal.hidden) && (!shareModal || shareModal.hidden)) {
        e.preventDefault();
        closeDrawer();
      }
    });
  }

  /* ---------- 8. 详情弹窗 ---------- */
  var modal = $('#detailModal');
  var detailBody = $('#detailBody');
  var lightbox = $('#posterLightbox');
  var lightboxStage = $('#lightboxStage');
  var currentIdx = -1;
  var lastFocus = null;
  var lastLbFocus = null;
  var navList = [];

  // 剧情简介按需懒加载：首次打开任意影片详情时才拉取 summary.js，不影响首屏加载速度
  var summaryState = 'idle';
  var summaryQueue = [];
  function ensureSummaries(cb) {
    if (window.MOVIE_SUMMARIES) {
      summaryState = 'loaded';
      if (cb) cb();
      return;
    }
    if (summaryState === 'error') {
      if (cb) cb();
      return;
    }
    if (cb) summaryQueue.push(cb);
    if (summaryState === 'loading') return;
    summaryState = 'loading';
    var s = document.createElement('script');
    s.src = 'assets/js/summary.js?v=102';
    s.async = true;
    s.onload = function () {
      summaryState = 'loaded';
      var q = summaryQueue.slice();
      summaryQueue = [];
      q.forEach(function (fn) { try { fn(); } catch (err) {} });
    };
    s.onerror = function () {
      summaryState = 'error';
      var q = summaryQueue.slice();
      summaryQueue = [];
      q.forEach(function (fn) { try { fn(); } catch (err) {} });
    };
    document.head.appendChild(s);
  }

  function summaryInnerHTML(text) {
    if (!text) return '';
    var cleaned = cleanSummaryText(text);
    var paras = cleaned.split(/\n+/).map(function (p) { return p.trim(); }).filter(Boolean);
    if (!paras.length) return '';
    return '<section class="detail-summary" aria-label="剧情简介">' +
      '<div class="detail-summary-head"><span class="detail-summary-label">剧情简介</span></div>' +
      '<div class="detail-summary-text">' +
        paras.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') +
      '</div>' +
    '</section>';
  }

  function updateModalScrollHint() {
    var panel = modal && $('.modal-panel', modal);
    if (!panel || modal.hidden) return;
    var hasMore = (panel.scrollHeight - panel.scrollTop - panel.clientHeight) > 16;
    panel.classList.toggle('has-more-scroll', hasMore);
  }

  function checkSummaryClamp(slot) {
    if (!slot) return;
    var textEl = $('.detail-summary-text', slot);
    var btn = $('.detail-summary-toggle', slot);
    if (!textEl || !btn) return;
    window.requestAnimationFrame(function () {
      if (!slot.isConnected) return;
      var overflowing = textEl.scrollHeight > textEl.clientHeight + 2;
      if (overflowing) {
        btn.hidden = false;
      } else {
        btn.hidden = true;
        textEl.classList.remove('is-clamped');
      }
    });
  }

  function hydrateSummary(m) {
    if (!m || !m.imdbId) return;
    var slot = $('#detailSummarySlot');
    if (!slot || slot.getAttribute('data-imdb') !== m.imdbId) return;
    var map = window.MOVIE_SUMMARIES;
    var text = map && map[m.imdbId];
    if (text) {
      slot.innerHTML = summaryInnerHTML(text);
      checkSummaryClamp(slot);
    } else {
      slot.innerHTML = '';
    }
    window.requestAnimationFrame(updateModalScrollHint);
  }

  function openLightbox(m) {
    if (!lightbox || !lightboxStage || !m) return;
    lastLbFocus = document.activeElement;
    lightboxStage.innerHTML =
      pictureHTML(m.poster, 'alt="《' + esc(m.title) + '》原图电影海报" decoding="async" width="' + ((m.thumbW || 240) * 2) + '" height="' + ((m.thumbH || 360) * 2) + '"') +
      '<figcaption class="lightbox-cap">' + esc(m.title) + ' · ' + m.year + '</figcaption>';
    lightbox.hidden = false;
    var closeBtn = $('.lightbox-close', lightbox);
    if (closeBtn) closeBtn.focus({ preventScroll: true });
  }

  function closeLightbox() {
    if (!lightbox || lightbox.hidden) return;
    lightbox.hidden = true;
    if (lightboxStage) lightboxStage.innerHTML = '';
    if (lastLbFocus && lastLbFocus.focus && !modal.hidden) {
      lastLbFocus.focus({ preventScroll: true });
    }
    lastLbFocus = null;
  }

  function rateHTML(label, score, countText, emptyText) {
    if (score == null) {
      return '<div class="rate is-empty"><div class="rate-label">' + label + '</div>' +
        '<div class="rate-value"><b>' + (emptyText || '暂无') + '</b></div></div>';
    }
    return '<div class="rate"><div class="rate-label">' + label + '</div>' +
      '<div class="rate-value"><b>' + score + '</b><span>' + (countText || '') + '</span></div></div>';
  }

  function detailHTML(m) {
    var specs = [];
    if (m.director) specs.push(['导演', '<div class="tag-list">' + m._directors.map(function (n) { return tagLink(n, '导演'); }).join('') + '</div>', false]);
    if (m.writer) specs.push(['编剧', esc(m.writer), false]);
    if (m.cast) specs.push(['主演', '<div class="tag-list">' + m._cast.map(function (n) { return tagLink(n, '主演'); }).join('') + '</div>', false]);
    if (m.genre) specs.push(['类型', '<div class="tag-list">' + m._genres.map(function (n) { return tagFilter(n, '类型'); }).join('') + '</div>', false]);
    if (m.country) specs.push(['地区', '<div class="tag-list">' + m._countries.map(function (n) { return tagFilter(n, '地区'); }).join('') + '</div>', false]);
    if (m.language) specs.push(['语言', esc(m.language), true]);
    if (m.releaseDateRaw) specs.push(['上映', esc(m.releaseDateRaw), true]);
    if (m.runtime) specs.push(['片长', esc(cleanRuntime(m.runtime)), true]);
    if (m.imdbId) specs.push(['IMDb', '<span class="tag">' + esc(m.imdbId) + '</span>', true]);

    var key = movieKey(m);
    var seen = !!seenMap[key];
    var links = '';
    links += '<button class="link-out is-seen-btn' + (seen ? ' is-seen' : '') + '" type="button" data-detail-seen="' + esc(key) + '" aria-pressed="' + (seen ? 'true' : 'false') + '">' +
      (seen ? '已看过 ✓' : '我也看过') +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg></button>';
    links += '<button class="link-out is-share-btn" type="button" data-share-movie>' +
      '生成分享图<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg></button>';
    if (m.imdbId) {
      links += '<a class="link-out" href="https://www.imdb.com/title/' + esc(m.imdbId) + '/" target="_blank" rel="noopener noreferrer">' +
        'IMDb<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg></a>';
      links += '<a class="link-out" href="https://letterboxd.com/imdb/' + esc(m.imdbId) + '/" target="_blank" rel="noopener noreferrer">' +
        'Letterboxd<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg></a>';
    }
    if (m.doubanId) {
      links += '<a class="link-out" href="https://movie.douban.com/subject/' + esc(m.doubanId) + '/" target="_blank" rel="noopener noreferrer">' +
        '豆瓣<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg></a>';
    } else {
      links += '<a class="link-out" href="https://search.douban.com/movie/subject_search?search_text=' +
        encodeURIComponent(m.title) + '" target="_blank" rel="noopener noreferrer">' +
        '豆瓣搜索<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg></a>';
    }
    links += '<a class="link-out" href="https://search.bilibili.com/all?keyword=' +
      encodeURIComponent(m.title + ' 预告片') + '" target="_blank" rel="noopener noreferrer">' +
      'B站预告<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3l14 9-14 9V3z"/></svg></a>';
    links += '<a class="link-out" href="https://www.youtube.com/results?search_query=' +
      encodeURIComponent(m.title + ' trailer') + '" target="_blank" rel="noopener noreferrer">' +
      'YouTube 预告<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3l14 9-14 9V3z"/></svg></a>';
    links += '<button class="link-out" type="button" data-copy-link>' +
      '复制链接<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></button>';
    links += '<button class="link-out" type="button" data-random-next title="随机换一部">' +
      '换一部<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 4l3 3-3 3M18 14l3 3-3 3M3 7h4a4 4 0 0 1 3.3 1.8l3.4 5.4A4 4 0 0 0 17 16h4M3 17h4a4 4 0 0 0 3.3-1.8l.5-.8M21 7h-4a4 4 0 0 0-3.3 1.8l-.5.8"/></svg></button>';

    // 计算片单内相似影片（同导演 +4，同类型 +2，同主演 +2，同地区 +1）
    var related = MOVIES.filter(function (o) { return o._i !== m._i; }).map(function (o) {
      var pts = 0;
      o._directors.forEach(function (d) { if (m._directors.indexOf(d) >= 0) pts += 4; });
      o._genres.forEach(function (g) { if (m._genres.indexOf(g) >= 0) pts += 2; });
      o._cast.forEach(function (c) { if (m._cast.indexOf(c) >= 0) pts += 2; });
      o._countries.forEach(function (ct) { if (m._countries.indexOf(ct) >= 0) pts += 1; });
      return { m: o, pts: pts };
    }).filter(function (x) { return x.pts >= 3; })
      .sort(function (a, b) { return b.pts - a.pts || ((b.m.douban.score || 0) - (a.m.douban.score || 0)); })
      .slice(0, 4);

    var relatedHTML = related.length ? (
      '<div class="related">' +
        '<p class="related-title">片单里你可能也喜欢</p>' +
        '<div class="related-grid">' + related.map(function (x) {
          var rm = x.m;
          return '<button class="related-item" type="button" data-open-idx="' + rm._i + '" title="' + esc(rm.title) + '（' + rm.year + '）">' +
            pictureHTML(rm.thumb, 'alt="《' + esc(rm.title) + '》电影海报" loading="lazy" decoding="async" width="' + (rm.thumbW || 240) + '" height="' + (rm.thumbH || 360) + '"') +
            '<span class="related-name">' + esc(rm.title) + '</span>' +
          '</button>';
        }).join('') + '</div>' +
      '</div>'
    ) : '';

    var narrow = isNarrow();
    var dbCount = fmtCount(m.douban.count) + (narrow ? '' : '评价');
    var imCount = fmtCount(m.imdb.count) + (narrow ? '' : '评价');
    var initSummary = (window.MOVIE_SUMMARIES && m.imdbId && window.MOVIE_SUMMARIES[m.imdbId])
      ? summaryInnerHTML(window.MOVIE_SUMMARIES[m.imdbId]) : '';

    return '<div class="detail">' +
      '<button class="detail-poster" type="button" data-zoom-poster aria-label="查看大图海报：' + esc(m.title) + '" title="点击查看原图海报">' +
        pictureHTML(m.poster, 'alt="《' + esc(m.title) + '》电影海报" decoding="async" fetchpriority="high" width="' + ((m.thumbW || 240) * 2) + '" height="' + ((m.thumbH || 360) * 2) + '"') +
        '<span class="detail-poster-zoom" aria-hidden="true">' +
          '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5M11 8v6M8 11h6"/></svg>' +
        '</span>' +
      '</button>' +
      '<div class="detail-right">' +
        '<div class="detail-head">' +
          '<p class="detail-kicker">' + m.year + ' · ' + esc(m._countries.join(' / ')) + '</p>' +
          '<h2 id="detailTitle">' + esc(m.title) + '</h2>' +
          (m.aka ? '<p class="detail-aka">又名：' + esc(m.aka) + '</p>' : '') +
          '<div class="rate-row">' +
            rateHTML('豆瓣', m.douban.score ? m.douban.score.toFixed(1) : null, dbCount) +
            rateHTML('IMDb', m.imdb.score ? m.imdb.score.toFixed(1) : null, imCount) +
            rateHTML('烂番茄', m.rt != null ? m.rt + '%' : null, narrow ? '' : 'Tomatometer', '无评分') +
          '</div>' +
        '</div>' +
        '<div class="detail-extra">' +
          '<dl class="spec">' + specs.map(function (r) {
            return '<div class="spec-row' + (r[2] ? ' is-meta' : '') + '"><dt>' + r[0] + '</dt><dd>' + r[1] + '</dd></div>';
          }).join('') + '</dl>' +
          '<div class="detail-links">' + links + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="detail-summary-slot" id="detailSummarySlot" data-imdb="' + esc(m.imdbId || '') + '">' + initSummary + '</div>' +
      relatedHTML +
    '</div>';
  }

  function tagLink(name, role) {
    var tip = '点击筛选' + (role || '') + '：' + name;
    return '<button class="tag is-link" type="button" data-person="' + esc(name) + '" title="' + esc(tip) + '">' + esc(name) + '</button>';
  }
  function tagFilter(name, kind) {
    var tip = '点击筛选' + (kind || '') + '：' + name;
    return '<button class="tag is-link" type="button" data-filter="' + esc(name) + '" title="' + esc(tip) + '">' + esc(name) + '</button>';
  }

  function openDetail(idx, push) {
    var m = MOVIES[idx];
    if (!m) return;
    closeLightbox();
    currentIdx = idx;
    if (push !== false) {
      try { history.replaceState(null, '', location.pathname + location.search + '#film-' + m.imdbId); } catch (err) {}
    }
    detailBody.innerHTML = detailHTML(m);
    if (modal.hidden) {
      lastFocus = document.activeElement;
      modal.hidden = false;
      document.body.classList.add('is-locked');
    }
    var panel = $('.modal-panel', modal);
    if (panel) panel.scrollTop = 0;
    window.requestAnimationFrame(updateModalScrollHint);
    var closeBtn = $('.modal-close', modal);
    if (closeBtn) closeBtn.focus({ preventScroll: true });

    // 首次打开时懒加载剧情简介；若已加载则直接计算是否需要折叠按钮
    var slot = $('#detailSummarySlot');
    if (window.MOVIE_SUMMARIES) {
      if (slot && slot.firstElementChild) checkSummaryClamp(slot);
    } else {
      ensureSummaries(function () {
        if (currentIdx === idx) hydrateSummary(m);
      });
    }
  }

  function closeDetail() {
    closeLightbox();
    if (modal.hidden) return;
    modal.hidden = true;
    document.body.classList.remove('is-locked');
    try { history.replaceState(null, '', location.pathname + location.search); } catch (err) {}
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
    currentIdx = -1;
  }

  function stepDetail(dir) {
    if (!navList.length) return;
    var pos = navList.indexOf(currentIdx);
    if (pos < 0) return;
    var next = pos + dir;
    if (next < 0) next = navList.length - 1;
    if (next >= navList.length) next = 0;
    openDetail(navList[next]);
  }

  function bindDetail() {
    if (lightbox) {
      lightbox.addEventListener('click', function (e) {
        if (e.target.closest('[data-lb-close]')) closeLightbox();
      });
    }

    modal.addEventListener('click', function (e) {
      if (e.target.closest('[data-close]')) { closeDetail(); return; }

      var zoomBtn = e.target.closest('[data-zoom-poster]');
      if (zoomBtn) {
        var mvZoom = MOVIES[currentIdx];
        if (mvZoom) openLightbox(mvZoom);
        return;
      }

      var sumToggle = e.target.closest('.detail-summary-toggle');
      if (sumToggle) {
        var box = sumToggle.closest('.detail-summary');
        var textEl = box && $('.detail-summary-text', box);
        if (textEl) {
          var expanded = !textEl.classList.toggle('is-clamped');
          sumToggle.textContent = expanded ? '收起' : '展开全文';
          sumToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        }
        return;
      }

      var seenBtn = e.target.closest('[data-detail-seen]');
      if (seenBtn) {
        var mvSeen = MOVIES[currentIdx];
        toggleSeenByKey(seenBtn.getAttribute('data-detail-seen'), mvSeen && mvSeen.title);
        return;
      }

      var shareCardBtn = e.target.closest('[data-share-movie]');
      if (shareCardBtn) {
        var mvShare = MOVIES[currentIdx];
        if (mvShare) openMovieShareCard(mvShare);
        return;
      }

      var copyBtn = e.target.closest('[data-copy-link]');
      if (copyBtn) {
        var mvCopy = MOVIES[currentIdx];
        var shareUrl = location.origin + location.pathname + (mvCopy && mvCopy.imdbId ? '#film-' + mvCopy.imdbId : '');
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(shareUrl).then(function () {
            showToast('已复制影片链接');
          }, function () {
            showToast('复制失败，请手动复制地址栏');
          });
        } else {
          showToast('请直接复制当前地址栏链接');
        }
        return;
      }

      var relBtn = e.target.closest('[data-open-idx]');
      if (relBtn) {
        openDetail(Number(relBtn.getAttribute('data-open-idx')));
        return;
      }

      var randBtn = e.target.closest('[data-random-next]');
      if (randBtn) {
        var pool = filtered.length > 1 ? filtered : MOVIES;
        var candidates = pool.filter(function (o) { return o._i !== currentIdx; });
        var pick = (candidates.length ? candidates : pool)[Math.floor(Math.random() * (candidates.length ? candidates.length : pool.length))];
        navList = pool.map(function (o) { return o._i; });
        openDetail(pick._i);
        return;
      }

      var personTag = e.target.closest('[data-person]');
      if (personTag) {
        var name = personTag.getAttribute('data-person');
        var m = MOVIES[currentIdx];
        var isDir = m && m._directors.indexOf(name) >= 0;
        state.person = { name: name, type: isDir ? 'director' : 'cast' };
        state.page = 1;
        closeDetail();
        refresh();
        $('#library').scrollIntoView({ behavior: scrollBehavior() });
        showToast('已筛选：' + name + ' 的作品');
        return;
      }

      var filterTag = e.target.closest('[data-filter]');
      if (filterTag) {
        var val = filterTag.getAttribute('data-filter');
        var mv = MOVIES[currentIdx];
        if (mv && mv._genres.indexOf(val) >= 0) {
          state.genre = val; $('#genreSelect').value = val;
        } else {
          state.country = val; $('#countrySelect').value = val;
        }
        state.page = 1;
        closeDetail();
        refresh();
        $('#library').scrollIntoView({ behavior: scrollBehavior() });
        showToast('已筛选：' + val);
      }
    });

    $('#detailPrev').addEventListener('click', function () { stepDetail(-1); });
    $('#detailNext').addEventListener('click', function () { stepDetail(1); });

    document.addEventListener('keydown', function (e) {
      if (shareModal && !shareModal.hidden) {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeShareModal();
        }
        return;
      }
      if (lightbox && !lightbox.hidden) {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeLightbox();
        }
        return;
      }
      if (modal.hidden) return;
      if (e.key === 'Escape') closeDetail();
      if (e.key === 'ArrowLeft' && !isNarrow()) stepDetail(-1);
      if (e.key === 'ArrowRight' && !isNarrow()) stepDetail(1);
      if (e.key === 'Tab') {
        var focusable = $$('button:not([disabled]), a[href], input, select, [tabindex]:not([tabindex="-1"])', modal)
          .filter(function (el) { return el.offsetParent !== null; });
        if (!focusable.length) return;
        var first = focusable[0];
        var last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });

    // 移动端：下拉关闭抽屉 + 左右滑动切换上一部/下一部（自动锁定手势轴，不干扰纵向滚动）
    var panel = $('.modal-panel', modal);
    if (panel) {
      panel.addEventListener('scroll', updateModalScrollHint, { passive: true });
    }
    window.addEventListener('resize', debounce(updateModalScrollHint, 150), { passive: true });
    var startX = 0, startY = 0, startScroll = 0, dragging = false, lockAxis = '';

    panel.addEventListener('touchstart', function (e) {
      if (!isMobile() || e.touches.length !== 1 || (lightbox && !lightbox.hidden)) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startScroll = panel.scrollTop;
      dragging = true;
      lockAxis = '';
      panel.style.transition = 'none';
    }, { passive: true });

    panel.addEventListener('touchmove', function (e) {
      if (!dragging) return;
      var dx = e.touches[0].clientX - startX;
      var dy = e.touches[0].clientY - startY;
      if (!lockAxis) {
        if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
        if (Math.abs(dx) > Math.abs(dy) * 1.25 && navList.length > 1) {
          lockAxis = 'x';
        } else if (startScroll <= 0 && dy > 0) {
          lockAxis = 'y';
        } else {
          dragging = false;
          panel.style.transition = '';
          panel.style.transform = '';
          return;
        }
      }
      if (lockAxis === 'x') {
        var damp = Math.max(-48, Math.min(48, dx * 0.28));
        panel.style.transform = 'translateX(' + damp + 'px)';
      } else if (lockAxis === 'y' && dy > 0) {
        panel.style.transform = 'translateY(' + dy + 'px)';
      }
    }, { passive: true });

    function resetSwipe() {
      dragging = false;
      lockAxis = '';
      panel.style.transition = '';
      panel.style.transform = '';
    }

    panel.addEventListener('touchend', function (e) {
      if (!dragging) return;
      var axis = lockAxis;
      var touch = e.changedTouches[0];
      var dx = (touch ? touch.clientX : startX) - startX;
      var dy = (touch ? touch.clientY : startY) - startY;
      resetSwipe();
      if (axis === 'x' && Math.abs(dx) > 60) {
        stepDetail(dx < 0 ? 1 : -1);
      } else if (axis === 'y' && startScroll <= 0 && dy > 110) {
        closeDetail();
      }
    });
    panel.addEventListener('touchcancel', resetSwipe);
  }

  /* ---------- 8.4 待补片单导出（Markdown / CSV）与「今晚看什么」场景抽片器 ---------- */
  function downloadTextFile(filename, content, mime) {
    var blob = new Blob([content], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportWatchlist(fmt) {
    var list = MOVIES.filter(function (m) { return !isSeenMovie(m); });
    if (!list.length) {
      showToast('全部 102 部都已打卡看过，没有待补影片啦');
      return;
    }
    var today = new Date().toISOString().slice(0, 10);
    if (fmt === 'csv') {
      var rows = [['片名', '年份', '导演', '类型', '地区', '片长', '豆瓣评分', 'IMDb评分', '烂番茄', 'IMDb链接']];
      list.forEach(function (m) {
        rows.push([
          m.title,
          m.year,
          m.director,
          m.genre,
          m.country,
          cleanRuntime(m.runtime),
          m.douban.score != null ? m.douban.score.toFixed(1) : '',
          m.imdb.score != null ? m.imdb.score.toFixed(1) : '',
          m.rt != null ? m.rt + '%' : '',
          m.imdbId ? 'https://www.imdb.com/title/' + m.imdbId + '/' : ''
        ]);
      });
      var csv = '\ufeff' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
      downloadTextFile('电影档案-待补片单-' + today + '.csv', csv, 'text/csv;charset=utf-8');
      showToast('已导出待补片单 CSV（' + list.length + ' 部）');
      return;
    }

    var lines = [
      '# 我的待补电影清单（共 ' + list.length + ' 部）',
      '',
      '> 导出自 [电影档案 · guojunchen.com/movie/](https://guojunchen.com/movie/) · 日期：' + today,
      ''
    ];
    list.forEach(function (m) {
      var scores = [];
      if (m.douban.score != null) scores.push('豆瓣 ' + m.douban.score.toFixed(1));
      if (m.imdb.score != null) scores.push('IMDb ' + m.imdb.score.toFixed(1));
      if (m.rt != null) scores.push('烂番茄 ' + m.rt + '%');
      var link = m.imdbId ? ' · [IMDb](https://www.imdb.com/title/' + m.imdbId + '/)' : '';
      var rt = m.runtime ? ' · ' + cleanRuntime(m.runtime.split('/')[0]) : '';
      lines.push('- [ ] **' + m.title + '**（' + m.year + '）｜' + scores.join(' / ') + rt + ' · ' + m._genres.slice(0, 3).join('/') + link);
    });
    downloadTextFile('电影档案-待补片单-' + today + '.md', lines.join('\n') + '\n', 'text/markdown;charset=utf-8');
    showToast('已导出待补片单 Markdown（' + list.length + ' 部）');
  }

  var tonightModal = $('#tonightModal');
  var tonightState = { len: 'any', mood: 'any', excludeSeen: true };
  var lastTonightIds = [];
  var lastTonightFocus = null;

  function matchesTonightMood(m, mood) {
    if (mood === 'any') return true;
    var g = m._genres;
    var hasAny = function (arr) {
      return arr.some(function (x) { return g.indexOf(x) >= 0; });
    };
    if (mood === 'chill') return hasAny(['喜剧', '爱情', '动画', '家庭', '音乐']);
    if (mood === 'twist') return hasAny(['悬疑', '科幻', '犯罪', '惊悚']);
    if (mood === 'touching') return hasAny(['剧情', '战争', '家庭', '传记']) && (m.douban.score || 0) >= 8.3;
    if (mood === 'classic') return (m.douban.score || 0) >= 9.0 || (m.year <= 2009 && (m.douban.score || 0) >= 8.5);
    return true;
  }

  function shuffleCopy(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  }

  function renderTonightPicks() {
    var statusEl = $('#tonightStatus');
    var picksEl = $('#tonightPicks');
    if (!statusEl || !picksEl) return;

    var pool = MOVIES.filter(function (m) {
      if (tonightState.excludeSeen && isSeenMovie(m)) return false;
      if (tonightState.len === 'short' && !(m.runtimeMin > 0 && m.runtimeMin <= 120)) return false;
      if (tonightState.len === 'long' && !(m.runtimeMin > 120)) return false;
      return matchesTonightMood(m, tonightState.mood);
    });

    if (!pool.length) {
      statusEl.textContent = '当前条件没有匹配影片，试试放宽片长、氛围或取消“排除已看”。';
      picksEl.innerHTML = '';
      lastTonightIds = [];
      return;
    }

    // 优先避开上一轮抽出的 3 部，让“换一批”更有新鲜感
    var fresh = pool.filter(function (m) { return lastTonightIds.indexOf(m._i) < 0; });
    var chosen = shuffleCopy(fresh.length >= 3 ? fresh : pool).slice(0, 3);
    lastTonightIds = chosen.map(function (m) { return m._i; });

    statusEl.textContent = '共找到 ' + pool.length + ' 部匹配影片' +
      (tonightState.excludeSeen ? '（已自动排除你看过的）' : '') + '，为你抽出 ' + chosen.length + ' 部备选：';

    picksEl.innerHTML = chosen.map(function (m) {
      var db = m.douban.score ? '豆瓣 ' + m.douban.score.toFixed(1) : '';
      var rt = m.runtime ? cleanRuntime(m.runtime.split('/')[0]) : '';
      var tags = m._genres.slice(0, 3).map(function (g) {
        return '<span class="tonight-card-tag">' + esc(g) + '</span>';
      }).join('');
      return '<button class="tonight-card" type="button" data-tonight-idx="' + m._i + '">' +
        '<div class="tonight-card-poster">' +
          pictureHTML(m.thumb, 'alt="《' + esc(m.title) + '》电影海报" decoding="async" width="' + (m.thumbW || 240) + '" height="' + (m.thumbH || 360) + '"') +
        '</div>' +
        '<div class="tonight-card-info">' +
          '<div class="tonight-card-title">' + esc(m.title) + '</div>' +
          '<div class="tonight-card-meta">' + [m.year, rt, db].filter(Boolean).join(' · ') + '</div>' +
          (tags ? '<div class="tonight-card-tags">' + tags + '</div>' : '') +
        '</div>' +
      '</button>';
    }).join('');
  }

  function openTonightModal() {
    if (!tonightModal) return;
    lastTonightFocus = document.activeElement;
    var chk = $('#tonightExcludeSeen');
    if (chk) chk.checked = tonightState.excludeSeen;
    tonightModal.hidden = false;
    document.body.classList.add('is-locked');
    renderTonightPicks();
    var closeBtn = $('[data-tonight-close]', tonightModal);
    if (closeBtn) closeBtn.focus({ preventScroll: true });
  }

  function closeTonightModal(keepLocked) {
    if (!tonightModal || tonightModal.hidden) return;
    tonightModal.hidden = true;
    if (!keepLocked && (!modal || modal.hidden) && (!drawer || drawer.hidden) && (!shareModal || shareModal.hidden)) {
      document.body.classList.remove('is-locked');
    }
    if (!keepLocked && lastTonightFocus && lastTonightFocus.focus) {
      lastTonightFocus.focus({ preventScroll: true });
    }
    lastTonightFocus = null;
  }

  function bindTonightModal() {
    if (!tonightModal) return;
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && tonightModal && !tonightModal.hidden && (!shareModal || shareModal.hidden)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeTonightModal();
      }
    }, true);

    tonightModal.addEventListener('click', function (e) {
      if (e.target.closest('[data-tonight-close]')) {
        closeTonightModal();
        return;
      }
      var lenBtn = e.target.closest('[data-tp-len]');
      if (lenBtn) {
        tonightState.len = lenBtn.getAttribute('data-tp-len') || 'any';
        $$('[data-tp-len]', tonightModal).forEach(function (b) {
          var on = b === lenBtn;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        renderTonightPicks();
        return;
      }
      var moodBtn = e.target.closest('[data-tp-mood]');
      if (moodBtn) {
        tonightState.mood = moodBtn.getAttribute('data-tp-mood') || 'any';
        $$('[data-tp-mood]', tonightModal).forEach(function (b) {
          var on = b === moodBtn;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        renderTonightPicks();
        return;
      }
      if (e.target.closest('#tonightRollBtn')) {
        renderTonightPicks();
        return;
      }
      var pickBtn = e.target.closest('[data-tonight-idx]');
      if (pickBtn) {
        var idx = Number(pickBtn.getAttribute('data-tonight-idx'));
        navList = lastTonightIds.length ? lastTonightIds.slice() : filtered.map(function (m) { return m._i; });
        closeTonightModal(true);
        openDetail(idx);
      }
    });

    var chk = $('#tonightExcludeSeen');
    if (chk) {
      chk.addEventListener('change', function () {
        tonightState.excludeSeen = !!chk.checked;
        renderTonightPicks();
      });
    }
  }

  /* ---------- 8.5 Canvas 霓虹分享长图生成器（单片卡 + 重合度战报） ---------- */
  var shareModal = $('#shareModal');
  var sharePreview = $('#sharePreview');
  var shareLoading = $('#shareLoading');
  var shareTitle = $('#shareModalTitle');
  var currentShareBlob = null;
  var currentShareFilename = 'movie-share.png';
  var lastShareFocus = null;

  function loadCanvasImage(src) {
    return new Promise(function (resolve) {
      if (!src) { resolve(null); return; }
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = src;
    });
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    var rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function wrapCanvasText(ctx, text, maxW, maxLines) {
    var lines = [];
    var paragraphs = String(text || '').split(/\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
    for (var p = 0; p < paragraphs.length; p++) {
      var chars = Array.from(paragraphs[p]);
      var line = '';
      for (var i = 0; i < chars.length; i++) {
        var test = line + chars[i];
        if (ctx.measureText(test).width > maxW && line) {
          lines.push(line);
          line = chars[i];
          if (lines.length >= maxLines) {
            var last = lines[maxLines - 1];
            while (last.length > 1 && ctx.measureText(last + '…').width > maxW) {
              last = last.slice(0, -1);
            }
            lines[maxLines - 1] = last + '…';
            return lines;
          }
        } else {
          line = test;
        }
      }
      if (line) {
        lines.push(line);
        if (lines.length >= maxLines) {
          if (p < paragraphs.length - 1) {
            var tail = lines[maxLines - 1];
            while (tail.length > 1 && ctx.measureText(tail + '…').width > maxW) {
              tail = tail.slice(0, -1);
            }
            lines[maxLines - 1] = tail + '…';
          }
          return lines;
        }
      }
    }
    return lines;
  }

  function drawCyberFrame(ctx, W, H) {
    ctx.fillStyle = '#05060a';
    ctx.fillRect(0, 0, W, H);

    var g1 = ctx.createRadialGradient(W * 0.14, H * 0.08, 10, W * 0.14, H * 0.08, W * 0.72);
    g1.addColorStop(0, 'rgba(0, 240, 255, 0.22)');
    g1.addColorStop(1, 'rgba(0, 240, 255, 0)');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, W, H);

    var g2 = ctx.createRadialGradient(W * 0.88, H * 0.14, 10, W * 0.88, H * 0.14, W * 0.65);
    g2.addColorStop(0, 'rgba(185, 103, 255, 0.24)');
    g2.addColorStop(1, 'rgba(185, 103, 255, 0)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, W, H);

    var g3 = ctx.createRadialGradient(W * 0.5, H * 0.96, 10, W * 0.5, H * 0.96, W * 0.65);
    g3.addColorStop(0, 'rgba(255, 42, 109, 0.16)');
    g3.addColorStop(1, 'rgba(255, 42, 109, 0)');
    ctx.fillStyle = g3;
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = 'rgba(0, 240, 255, 0.045)';
    ctx.lineWidth = 1;
    for (var x = 48; x < W; x += 48) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (var y = 48; y < H; y += 48) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }

    var pad = 28;
    var cut = 26;
    var borderGrad = ctx.createLinearGradient(0, 0, W, H);
    borderGrad.addColorStop(0, 'rgba(0, 240, 255, 0.65)');
    borderGrad.addColorStop(0.5, 'rgba(185, 103, 255, 0.55)');
    borderGrad.addColorStop(1, 'rgba(255, 42, 109, 0.6)');
    ctx.strokeStyle = borderGrad;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pad, pad);
    ctx.lineTo(W - pad - cut, pad);
    ctx.lineTo(W - pad, pad + cut);
    ctx.lineTo(W - pad, H - pad);
    ctx.lineTo(pad, H - pad);
    ctx.closePath();
    ctx.stroke();
  }

  function openShareModalBase(titleText, filename) {
    if (!shareModal) return;
    lastShareFocus = document.activeElement;
    currentShareBlob = null;
    currentShareFilename = filename;
    if (shareTitle) shareTitle.textContent = titleText;
    if (shareLoading) shareLoading.hidden = false;
    if (sharePreview) {
      sharePreview.hidden = true;
      sharePreview.removeAttribute('src');
    }
    shareModal.hidden = false;
    document.body.classList.add('is-locked');
    var closeBtn = $('[data-share-close]', shareModal);
    if (closeBtn) closeBtn.focus({ preventScroll: true });
  }

  function finishShareCanvas(canvas) {
    if (!shareModal || shareModal.hidden) return;
    try {
      var dataUrl = canvas.toDataURL('image/png');
      if (sharePreview) {
        sharePreview.width = canvas.width;
        sharePreview.height = canvas.height;
        sharePreview.src = dataUrl;
        sharePreview.hidden = false;
      }
      if (shareLoading) shareLoading.hidden = true;
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) { currentShareBlob = blob; }, 'image/png');
      }
    } catch (err) {
      if (shareLoading) shareLoading.textContent = '生成失败，请重试';
    }
  }

  function closeShareModal() {
    if (!shareModal || shareModal.hidden) return;
    shareModal.hidden = true;
    if ((!modal || modal.hidden) && (!drawer || drawer.hidden)) {
      document.body.classList.remove('is-locked');
    }
    if (lastShareFocus && lastShareFocus.focus) {
      lastShareFocus.focus({ preventScroll: true });
    }
    lastShareFocus = null;
  }

  function openMovieShareCard(m) {
    openShareModalBase('单片分享卡 · ' + m.title, '电影档案-' + m.title.replace(/[\\/:*?"<>|]/g, '') + '.png');
    var ready = function () {
      loadCanvasImage(m.poster || m.thumb).then(function (posterImg) {
        var W = 900, H = 1360;
        var canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        var ctx = canvas.getContext('2d');
        var fontSans = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", -apple-system, sans-serif';
        var fontMono = '"Plex Mono", ui-monospace, Consolas, monospace';

        drawCyberFrame(ctx, W, H);

        // 顶部眉标
        ctx.font = '600 18px ' + fontMono;
        ctx.fillStyle = '#ff2a6d';
        ctx.fillText('//', 62, 82);
        ctx.fillStyle = '#00f0ff';
        ctx.fillText('CINEMA UNIVERSE · PRIVATE FILM ARCHIVE', 94, 82);

        // 海报区域（原比例等比缩放）
        var boxW = 420, boxH = 560;
        var drawW = 380, drawH = 550;
        if (posterImg && posterImg.naturalWidth && posterImg.naturalHeight) {
          var ratio = Math.min(boxW / posterImg.naturalWidth, boxH / posterImg.naturalHeight);
          drawW = Math.round(posterImg.naturalWidth * ratio);
          drawH = Math.round(posterImg.naturalHeight * ratio);
        }
        var px = Math.round((W - drawW) / 2);
        var py = 114 + Math.round((boxH - drawH) / 2);

        ctx.save();
        ctx.shadowColor = 'rgba(0, 240, 255, 0.28)';
        ctx.shadowBlur = 32;
        roundRectPath(ctx, px, py, drawW, drawH, 14);
        ctx.fillStyle = '#0d1322';
        ctx.fill();
        ctx.restore();

        if (posterImg) {
          ctx.save();
          roundRectPath(ctx, px, py, drawW, drawH, 14);
          ctx.clip();
          ctx.drawImage(posterImg, px, py, drawW, drawH);
          ctx.restore();
        }
        roundRectPath(ctx, px, py, drawW, drawH, 14);
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.42)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // 若已打卡看过，海报右上角盖霓虹印章
        if (isSeenMovie(m)) {
          var bx = px + drawW - 118, by = py + 16;
          roundRectPath(ctx, bx, by, 102, 34, 17);
          ctx.fillStyle = 'rgba(0, 255, 163, 0.92)';
          ctx.fill();
          ctx.font = '700 17px ' + fontSans;
          ctx.fillStyle = '#04130d';
          ctx.textAlign = 'center';
          ctx.fillText('✓ 已看过', bx + 51, by + 23);
          ctx.textAlign = 'left';
        }

        // 片名与元数据
        var curY = 732;
        ctx.textAlign = 'center';
        var titleSize = m.title.length > 14 ? 36 : 46;
        ctx.font = '700 ' + titleSize + 'px ' + fontSans;
        ctx.fillStyle = '#e8f6ff';
        ctx.fillText(m.title, W / 2, curY);

        curY += 38;
        ctx.font = '500 20px ' + fontSans;
        ctx.fillStyle = '#9db7d0';
        var metaLine = m.year + ' · ' + m._countries.slice(0, 3).join(' / ') +
          (m._directors.length ? ' · ' + m._directors.slice(0, 2).join(' / ') : '') +
          (m.runtime ? ' · ' + cleanRuntime(m.runtime.split('/')[0]) : '');
        var metaLines = wrapCanvasText(ctx, metaLine, W - 140, 1);
        ctx.fillText(metaLines[0] || '', W / 2, curY);
        ctx.textAlign = 'left';

        // 三方评分卡
        curY += 36;
        var cards = [
          { label: '豆瓣评分', val: m.douban.score ? m.douban.score.toFixed(1) : '暂无', sub: m.douban.count ? fmtCount(m.douban.count) : '' },
          { label: 'IMDb', val: m.imdb.score ? m.imdb.score.toFixed(1) : '暂无', sub: m.imdb.count ? fmtCount(m.imdb.count) : '' },
          { label: '烂番茄', val: m.rt != null ? m.rt + '%' : '暂无', sub: m.rt != null ? 'Tomatometer' : '' }
        ];
        var cw = 242, ch = 104, cgap = 24;
        var startX = Math.round((W - (cw * 3 + cgap * 2)) / 2);
        cards.forEach(function (c, idx) {
          var cx = startX + idx * (cw + cgap);
          roundRectPath(ctx, cx, curY, cw, ch, 12);
          ctx.fillStyle = 'rgba(16, 22, 38, 0.9)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
          ctx.lineWidth = 1.5;
          ctx.stroke();

          ctx.font = '500 16px ' + fontSans;
          ctx.fillStyle = '#8ea6c0';
          ctx.fillText(c.label, cx + 20, curY + 32);

          ctx.font = '700 36px ' + fontMono;
          ctx.fillStyle = idx === 0 ? '#ffd678' : '#e8f6ff';
          ctx.fillText(c.val, cx + 20, curY + 78);

          if (c.sub) {
            var vw = ctx.measureText(c.val).width;
            ctx.font = '400 14px ' + fontSans;
            ctx.fillStyle = '#8ea6c0';
            ctx.fillText(c.sub, cx + 28 + vw, curY + 76);
          }
        });

        // 简介引用框
        curY += 136;
        var rawSum = (window.MOVIE_SUMMARIES && m.imdbId && window.MOVIE_SUMMARIES[m.imdbId]) || '';
        var sumText = cleanSummaryText(rawSum) || (m._genres.join(' / ') + ' · 收录于私人电影档案');
        var boxX = 62, boxWidth = W - 124, boxHeight = 200;
        roundRectPath(ctx, boxX, curY, boxWidth, boxHeight, 10);
        ctx.fillStyle = 'rgba(14, 20, 34, 0.85)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.2)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#00f0ff';
        ctx.fillRect(boxX, curY + 12, 4, boxHeight - 24);

        ctx.font = '600 15px ' + fontMono;
        ctx.fillStyle = '#00f0ff';
        ctx.fillText('// 剧情简介', boxX + 24, curY + 36);

        ctx.font = '400 21px ' + fontSans;
        ctx.fillStyle = '#c8d9ea';
        var sumLines = wrapCanvasText(ctx, sumText, boxWidth - 48, 4);
        sumLines.forEach(function (ln, li) {
          ctx.fillText(ln, boxX + 24, curY + 74 + li * 34);
        });

        // 底部网址栏
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.22)';
        ctx.beginPath(); ctx.moveTo(62, H - 104); ctx.lineTo(W - 62, H - 104); ctx.stroke();

        ctx.font = '600 22px ' + fontMono;
        ctx.fillStyle = '#00f0ff';
        ctx.fillText('guojunchen.com/movie/', 62, H - 62);
        ctx.textAlign = 'right';
        ctx.font = '500 18px ' + fontSans;
        ctx.fillStyle = '#8ea6c0';
        ctx.fillText('电影档案 · 102 部私人片单', W - 62, H - 62);
        ctx.textAlign = 'left';

        finishShareCanvas(canvas);
      });
    };
    if (window.MOVIE_SUMMARIES) {
      ready();
    } else {
      ensureSummaries(ready);
    }
  }

  function overlapTitleFor(pct) {
    if (pct === 0) return '新旅人 · 宝藏片单待探索';
    if (pct <= 20) return '初识同好 · 电影雷达初连线';
    if (pct <= 45) return '灵魂共振 · 审美频段高度契合';
    if (pct <= 70) return '资深影迷 · 银幕阅历旗鼓相当';
    if (pct <= 90) return '口味孪生 · 几乎共享同一份书架';
    return '终极知音 · 百里挑一的影迷知己';
  }

  function openOverlapShareCard() {
    var watched = getSeenMovies();
    var total = MOVIES.length;
    var count = watched.length;
    var pct = total ? Math.round((count / total) * 100) : 0;
    openShareModalBase('观影重合度战报 · ' + pct + '%', '电影档案-观影重合度' + pct + '%.png');

    var showcase = (count > 0 ? watched : MOVIES)
      .slice()
      .sort(function (a, b) { return (b.douban.score || 0) - (a.douban.score || 0); })
      .slice(0, 12);

    Promise.all(showcase.map(function (m) { return loadCanvasImage(m.thumb); })).then(function (imgs) {
      var cols = 4, gapX = 20, gapY = 20;
      var W = 960;
      var gridW = W - 124;
      var cellW = Math.floor((gridW - gapX * (cols - 1)) / cols);
      var cellH = Math.round(cellW * 1.18);
      var startGridY = 414;
      var rows = Math.max(1, Math.ceil(showcase.length / cols));
      var H = startGridY + rows * cellH + (rows - 1) * gapY + 148;
      var canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      var ctx = canvas.getContext('2d');
      var fontSans = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", -apple-system, sans-serif';
      var fontMono = '"Plex Mono", ui-monospace, Consolas, monospace';

      drawCyberFrame(ctx, W, H);

      ctx.font = '600 18px ' + fontMono;
      ctx.fillStyle = '#ff2a6d';
      ctx.fillText('//', 62, 82);
      ctx.fillStyle = '#00f0ff';
      ctx.fillText('CINEMA OVERLAP REPORT · 观影重合度战报', 94, 82);

      // 超大百分比
      var pctGrad = ctx.createLinearGradient(62, 120, 420, 260);
      pctGrad.addColorStop(0, '#00f0ff');
      pctGrad.addColorStop(0.55, '#b967ff');
      pctGrad.addColorStop(1, '#ff2a6d');
      ctx.font = '700 128px ' + fontMono;
      ctx.fillStyle = pctGrad;
      ctx.fillText(pct + '%', 62, 232);

      // 右侧称号与统计
      var rx = 430;
      ctx.font = '700 28px ' + fontSans;
      ctx.fillStyle = '#e8f6ff';
      ctx.fillText('看过相同影片 ' + count + ' / ' + total + ' 部', rx, 160);

      // 称号徽章
      var badgeText = overlapTitleFor(pct);
      ctx.font = '600 20px ' + fontSans;
      var bw = Math.min(460, ctx.measureText(badgeText).width + 36);
      roundRectPath(ctx, rx, 180, bw, 42, 21);
      ctx.fillStyle = 'rgba(185, 103, 255, 0.22)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(185, 103, 255, 0.6)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#e8f6ff';
      ctx.fillText(badgeText, rx + 18, 208);

      // 霓虹进度条
      var barX = 62, barY = 266, barW = W - 124, barH = 14;
      roundRectPath(ctx, barX, barY, barW, barH, 7);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fill();
      if (pct > 0) {
        roundRectPath(ctx, barX, barY, Math.max(18, Math.round(barW * pct / 100)), barH, 7);
        ctx.fillStyle = pctGrad;
        ctx.fill();
      }

      // 最爱类型 Top 3
      var gMap = {};
      (count > 0 ? watched : MOVIES).forEach(function (m) {
        m._genres.forEach(function (g) { gMap[g] = (gMap[g] || 0) + 1; });
      });
      var topGenres = Object.keys(gMap).sort(function (a, b) { return gMap[b] - gMap[a]; }).slice(0, 4);
      var tagX = 62, tagY = 308;
      ctx.font = '500 17px ' + fontSans;
      ctx.fillStyle = '#8ea6c0';
      var tagTitle = count > 0 ? '共同偏爱类型：' : '片单高频类型：';
      ctx.fillText(tagTitle, tagX, tagY + 24);
      tagX += ctx.measureText(tagTitle).width + 8;
      topGenres.forEach(function (g) {
        var label = g + ' · ' + gMap[g];
        var tw = ctx.measureText(label).width + 26;
        if (tagX + tw > W - 62) return;
        roundRectPath(ctx, tagX, tagY, tw, 34, 17);
        ctx.fillStyle = 'rgba(0, 240, 255, 0.1)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#00f0ff';
        ctx.fillText(label, tagX + 13, tagY + 23);
        tagX += tw + 10;
      });

      // 代表海报拼图（4 列 × 1~3 行，画布高度已按行数自适应）
      ctx.font = '600 17px ' + fontMono;
      ctx.fillStyle = '#b8cbe0';
      ctx.fillText(count > 0 ? '// 共同看过的高分代表作' : '// 站长高分私藏推荐（点选打卡生成专属战报）', 62, 390);

      showcase.forEach(function (m, idx) {
        var col = idx % cols;
        var row = Math.floor(idx / cols);
        var cx = 62 + col * (cellW + gapX);
        var cy = startGridY + row * (cellH + gapY);
        var im = imgs[idx];

        ctx.save();
        roundRectPath(ctx, cx, cy, cellW, cellH, 10);
        ctx.fillStyle = '#0e1526';
        ctx.fill();
        ctx.clip();
        if (im && im.naturalWidth && im.naturalHeight) {
          var scale = Math.max(cellW / im.naturalWidth, cellH / im.naturalHeight);
          var dw = im.naturalWidth * scale;
          var dh = im.naturalHeight * scale;
          ctx.drawImage(im, cx + (cellW - dw) / 2, cy + (cellH - dh) / 2, dw, dh);
        }
        // 底部标题渐隐条
        var fade = ctx.createLinearGradient(0, cy + cellH - 64, 0, cy + cellH);
        fade.addColorStop(0, 'rgba(5, 6, 10, 0)');
        fade.addColorStop(1, 'rgba(5, 6, 10, 0.92)');
        ctx.fillStyle = fade;
        ctx.fillRect(cx, cy + cellH - 64, cellW, 64);

        ctx.font = '600 16px ' + fontSans;
        ctx.fillStyle = '#e8f6ff';
        var tLine = wrapCanvasText(ctx, m.title, cellW - 18, 1)[0] || m.title;
        ctx.fillText(tLine, cx + 10, cy + cellH - 12);
        ctx.restore();

        roundRectPath(ctx, cx, cy, cellW, cellH, 10);
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.26)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      });

      // 底部网址栏
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.22)';
      ctx.beginPath(); ctx.moveTo(62, H - 102); ctx.lineTo(W - 62, H - 102); ctx.stroke();

      ctx.font = '600 22px ' + fontMono;
      ctx.fillStyle = '#00f0ff';
      ctx.fillText('guojunchen.com/movie/', 62, H - 58);
      ctx.textAlign = 'right';
      ctx.font = '500 18px ' + fontSans;
      ctx.fillStyle = '#8ea6c0';
      ctx.fillText('来测测你与站长看过几部相同的电影', W - 62, H - 58);
      ctx.textAlign = 'left';

      finishShareCanvas(canvas);
    });
  }

  function bindShareModal() {
    if (!shareModal) return;
    // 在捕获阶段最高优先级响应 Escape，保证无论从详情弹窗还是片库打开分享卡都能优先关闭顶层弹层
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && shareModal && !shareModal.hidden) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeShareModal();
      }
    }, true);
    shareModal.addEventListener('click', function (e) {
      if (e.target.closest('[data-share-close]')) {
        closeShareModal();
        return;
      }
      if (e.target.closest('#shareDownloadBtn')) {
        if (!sharePreview || !sharePreview.src) return;
        var a = document.createElement('a');
        a.href = sharePreview.src;
        a.download = currentShareFilename || 'movie-share.png';
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast('已开始下载 PNG 长图');
        return;
      }
      if (e.target.closest('#shareCopyImgBtn')) {
        if (currentShareBlob && navigator.clipboard && navigator.clipboard.write && window.ClipboardItem) {
          navigator.clipboard.write([new ClipboardItem({ 'image/png': currentShareBlob })]).then(function () {
            showToast('已复制图片到剪贴板');
          }, function () {
            showToast('复制图片失败，请点击下载或右键保存');
          });
        } else {
          showToast('当前浏览器不支持复制图片，请点击下载 PNG');
        }
      }
    });
  }

  /* ---------- 9. 导航与全局交互 ---------- */
  function showToast(msg) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.add('is-shown');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(function () { t.classList.remove('is-shown'); }, 2200);
  }

  function bindGlobal() {
    var header = $('.site-header');
    var progress = $('#scrollProgress');
    var backTop = $('#backTop');
    var nav = $('#siteNav');
    var toggle = $('#navToggle');

    var sectionEls = ['library', 'timeline']
      .map(function (id) { return document.getElementById(id); })
      .filter(Boolean);
    var scrollQueued = false;
    function calcScrollSection() {
      // 兜底阈值：视口 32% 处即命中区块（配合下方 IntersectionObserver -25% 0px -65% 0px）
      var triggerY = Math.max(140, window.innerHeight * 0.32);
      var current = '';
      sectionEls.forEach(function (el) {
        if (el.getBoundingClientRect().top <= triggerY) current = el.id;
      });
      return current;
    }
    function updateScroll() {
      scrollQueued = false;
      var y = window.scrollY || document.documentElement.scrollTop;
      header.classList.toggle('is-scrolled', y > 12);
      backTop.classList.toggle('is-shown', y > 520);

      var doc = document.documentElement;
      var max = doc.scrollHeight - doc.clientHeight;
      progress.style.transform = 'scaleX(' + (max > 0 ? Math.min(y / max, 1) : 0) + ')';

      var nextSec = calcScrollSection();
      if (nextSec !== activeScrollSection) {
        activeScrollSection = nextSec;
        syncNavHighlight();
      }
    }
    if ('IntersectionObserver' in window && sectionEls.length) {
      var spy = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            activeScrollSection = entry.target.id;
            syncNavHighlight();
          }
        });
      }, { rootMargin: '-25% 0px -65% 0px', threshold: 0 });
      sectionEls.forEach(function (el) { spy.observe(el); });
    }
    function onScroll() {
      if (scrollQueued) return;
      scrollQueued = true;
      window.requestAnimationFrame(updateScroll);
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    updateScroll();

    // 跑马灯离开视口后暂停，省电也减少持续合成开销。
    var strip = $('#stripTrack');
    if (strip && 'IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        strip.classList.toggle('is-paused', !entries[0].isIntersecting);
      }).observe(strip);
    }

    backTop.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
    });

    toggle.addEventListener('click', function () {
      var open = nav.classList.toggle('is-open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    nav.addEventListener('click', function (e) {
      var link = e.target.closest('a');
      if (link) {
        var target = (link.getAttribute('href') || '').slice(1);
        renderDeferred(target);
        nav.classList.remove('is-open');
        toggle.setAttribute('aria-expanded', 'false');
      }
    });

    // 主题（首屏恢复在 index.html 的内联脚本里完成，切换时临时禁过渡消除导航栏闪烁）
    var themeBtn = $('#themeBtn');
    themeBtn.addEventListener('click', function () {
      var root = document.documentElement;
      root.classList.add('theme-switching');
      var now = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      root.setAttribute('data-theme', now);
      var themeColor = $('#themeColor');
      if (themeColor) themeColor.setAttribute('content', now === 'light' ? '#f3f6fb' : '#05060a');
      void root.offsetHeight;
      window.requestAnimationFrame(function () {
        root.classList.remove('theme-switching');
      });
      try { localStorage.setItem('movie-theme', now); } catch (err) {}
      showToast(now === 'light' ? '已切换到浅色' : '已切换到深色');
    });

    // 页脚等锚点直达屏下区块时，先同步补齐内容再跳转。
    document.addEventListener('click', function (e) {
      var link = e.target.closest('a[href^="#"]');
      if (link) renderDeferred(link.getAttribute('href').slice(1));
    });

    // 随机抽片
    $('#randomBtn').addEventListener('click', function () {
      var pool = filtered.length ? filtered : MOVIES;
      var pick = pool[Math.floor(Math.random() * pool.length)];
      navList = pool.map(function (m) { return m._i; });
      openDetail(pick._i);
    });

    // 搜索框回车立即同步当前关键词并直达第一条（委托到 document 捕获更稳，preventDefault 防聚焦关闭按钮后误关）
    document.addEventListener('keydown', function (e) {
      if (!e.target || e.target.id !== 'searchInput') return;
      if ((e.key === 'Enter' || e.keyCode === 13) && !e.isComposing) {
        e.preventDefault();
        var inp = $('#searchInput');
        if (inp && inp._syncNow) inp._syncNow();
        if (filtered.length) {
          navList = filtered.map(function (m) { return m._i; });
          openDetail(filtered[0]._i);
        }
      }
    });

    // 全局快捷键：/ 或 Ctrl/Cmd+K 聚焦搜索；R 随机抽片
    function focusSearchBox() {
      if (shareModal && !shareModal.hidden) closeShareModal();
      if (tonightModal && !tonightModal.hidden) closeTonightModal();
      if (modal && !modal.hidden) closeDetail();
      if (drawer && !drawer.hidden) closeDrawer();
      var inp = $('#searchInput');
      if (!inp) return;
      var lib = $('#library');
      if (lib) lib.scrollIntoView({ behavior: scrollBehavior() });
      setTimeout(function () {
        inp.focus({ preventScroll: true });
        inp.select();
      }, 0);
    }

    document.addEventListener('keydown', function (e) {
      // Ctrl+K / Cmd+K：全局随时聚焦搜索框
      if ((e.ctrlKey || e.metaKey) && !e.altKey && String(e.key).toLowerCase() === 'k') {
        e.preventDefault();
        focusSearchBox();
        return;
      }

      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;

      // /：聚焦搜索框
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && modal.hidden) {
        e.preventDefault();
        focusSearchBox();
        return;
      }

      // R：随机推荐影片（弹窗开着则直接换下一部）
      if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if ((lightbox && !lightbox.hidden) || (shareModal && !shareModal.hidden) || (tonightModal && !tonightModal.hidden)) return;
        e.preventDefault();
        var pool = filtered.length ? filtered : MOVIES;
        var candidates = !modal.hidden && pool.length > 1
          ? pool.filter(function (o) { return o._i !== currentIdx; })
          : pool;
        var pick = candidates[Math.floor(Math.random() * candidates.length)];
        if (pick) {
          navList = pool.map(function (m) { return m._i; });
          openDetail(pick._i);
          showToast('随机推荐：' + pick.title);
        }
      }
    });
  }

  /* ---------- 10. 初始化 ---------- */
  function init() {
    loadSeen();
    renderHero();
    initFilters();
    suppressingUrlSync = true;
    readStateFromUrl();
    bindFilters();
    refresh('none');
    suppressingUrlSync = false;

    bindTimeline();
    bindPeople();
    bindInsight();
    bindDrawer();
    initDeferred();

    bindDetail();
    bindTonightModal();
    bindShareModal();
    bindGlobal();

    // 空闲时再挂载大屏左右双翼海报氛围墙，不影响首屏加载速度
    if (window.requestIdleCallback) {
      window.requestIdleCallback(renderAmbientPosters, { timeout: 800 });
    } else {
      setTimeout(renderAmbientPosters, 200);
    }
    window.addEventListener('resize', renderAmbientPosters, { passive: true });

    // 深链：#film-tt0111161
    var h = location.hash;
    if (h && h.indexOf('#film-') === 0) {
      var id = h.slice(6);
      var hit = MOVIES.filter(function (m) { return m.imdbId === id; })[0];
      if (hit) {
        navList = filtered.map(function (m) { return m._i; });
        openDetail(hit._i, false);
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
