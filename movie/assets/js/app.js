/* ==========================================================================
   电影宇宙 · 主脚本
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
    if (n >= 10000) {
      var w = n / 10000;
      return (Math.round(w * 10) / 10) + '万人';
    }
    return n.toLocaleString('en-US') + '人';
  }
  function debounce(fn, wait) {
    var t;
    return function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, wait);
    };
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

  /* ---------- 2. 数据预处理 ---------- */
  MOVIES.forEach(function (m, i) {
    m._i = i;
    m._genres = splitList(m.genre);
    m._countries = splitList(m.country);
    m._directors = splitList(m.director);
    m._cast = splitList(m.cast);
    m._decade = Math.floor(m.year / 10) * 10;
    m._search = [m.title, m.aka, m.director, m.cast, m.genre, m.country, m.language]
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

    // 底部滚动条：均匀抽取 35 部再复制一份，既保留海报墙氛围，
    // 又避免首屏为装饰区域准备全部 105 张缩略图。
    var strip = $('#stripTrack');
    if (strip) {
      var sampled = MOVIES.filter(function (_, i) { return i % 3 === 0; });
      var html = sampled.map(function (m) {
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
    person: null,
    page: 1
  };
  var PAGE_SIZE = 24;
  var filtered = [];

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
  }

  function cardHTML(m) {
    var score = m.douban.score ? '<i>豆</i>' + m.douban.score.toFixed(1) : '';
    return (
      '<button class="movie-card" type="button" data-idx="' + m._i + '" aria-label="' + esc(m.title) + '，' + m.year + ' 年，豆瓣 ' + (m.douban.score || '暂无') + ' 分">' +
        '<div class="poster">' +
          pictureHTML(m.thumb, 'alt="' + esc(m.title) + ' 海报" loading="lazy" decoding="async" width="' + (m.thumbW || 240) + '" height="' + (m.thumbH || 360) + '"') +
          (score ? '<span class="poster-badge">' + score + '</span>' : '') +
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

    var shown = Math.min(state.page * PAGE_SIZE, filtered.length);
    grid.innerHTML = filtered.slice(0, shown).map(cardHTML).join('');
    more.hidden = shown >= filtered.length;

    count.textContent = '共 ' + filtered.length + ' 部' +
      (shown < filtered.length ? '，显示前 ' + shown + ' 部' : '');
  }

  function renderChips() {
    var box = $('#activeFilters');
    var chips = [];
    if (state.q) chips.push({ key: 'q', label: '关键词：' + state.q });
    if (state.decade !== 'all') chips.push({ key: 'decade', label: state.decade + ' 年代' });
    if (state.genre !== 'all') chips.push({ key: 'genre', label: '类型：' + state.genre });
    if (state.country !== 'all') chips.push({ key: 'country', label: '地区：' + state.country });
    if (state.person) {
      chips.push({ key: 'person', label: (state.person.type === 'director' ? '导演：' : '演员：') + state.person.name });
    }
    box.innerHTML = chips.map(function (c) {
      return '<span class="chip">' + esc(c.label) +
        '<button type="button" data-clear="' + c.key + '" aria-label="移除筛选 ' + esc(c.label) + '">×</button></span>';
    }).join('');
  }

  function refresh() {
    applyFilters();
    renderChips();
    renderGrid();
  }

  function resetFilters() {
    state.q = '';
    state.decade = 'all';
    state.genre = 'all';
    state.country = 'all';
    state.person = null;
    state.page = 1;
    $('#searchInput').value = '';
    $('#searchClear').hidden = true;
    $('#decadeSelect').value = 'all';
    $('#genreSelect').value = 'all';
    $('#countrySelect').value = 'all';
    refresh();
  }

  function bindFilters() {
    var input = $('#searchInput');
    var clear = $('#searchClear');

    input.addEventListener('input', debounce(function () {
      state.q = input.value;
      state.page = 1;
      clear.hidden = !input.value;
      refresh();
    }, 180));

    clear.addEventListener('click', function () {
      input.value = '';
      state.q = '';
      state.page = 1;
      clear.hidden = true;
      refresh();
      input.focus();
    });

    $('#decadeSelect').addEventListener('change', function (e) {
      state.decade = e.target.value; state.page = 1; refresh();
    });
    $('#genreSelect').addEventListener('change', function (e) {
      state.genre = e.target.value; state.page = 1; refresh();
    });
    $('#countrySelect').addEventListener('change', function (e) {
      state.country = e.target.value; state.page = 1; refresh();
    });
    $('#sortSelect').addEventListener('change', function (e) {
      state.sort = e.target.value; state.page = 1; refresh();
    });

    $('#activeFilters').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-clear]');
      if (!btn) return;
      var key = btn.getAttribute('data-clear');
      if (key === 'q') { state.q = ''; input.value = ''; clear.hidden = true; }
      if (key === 'decade') { state.decade = 'all'; $('#decadeSelect').value = 'all'; }
      if (key === 'genre') { state.genre = 'all'; $('#genreSelect').value = 'all'; }
      if (key === 'country') { state.country = 'all'; $('#countrySelect').value = 'all'; }
      if (key === 'person') state.person = null;
      state.page = 1;
      refresh();
    });

    $('#resetBtn').addEventListener('click', resetFilters);

    $('#loadMoreBtn').addEventListener('click', function () {
      state.page++;
      renderGrid();
    });

    $('#grid').addEventListener('click', function (e) {
      var card = e.target.closest('.movie-card');
      if (card) openDetail(Number(card.getAttribute('data-idx')));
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
      ['timeline', $('#timeline')],
      ['people', $('#people')],
      ['insight', $('#insight')]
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
      targets.forEach(function (item) { renderDeferred(item[0]); });
    });
  }

  var timelineDecade = 'all';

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

    var byYear = {};
    list.forEach(function (m) {
      (byYear[m.year] = byYear[m.year] || []).push(m);
    });
    var years = Object.keys(byYear).map(Number).sort(function (a, b) { return a - b; });

    box.innerHTML = years.map(function (y) {
      var items = byYear[y];
      var note = items.length > 1
        ? items.length + ' 部 · ' + items.map(function (m) { return m.title; }).slice(0, 3).join('、') + (items.length > 3 ? ' 等' : '')
        : items[0].title;
      return '<div class="tl-year">' +
        '<div class="tl-year-label">' + y + '</div>' +
        '<p class="tl-year-note">' + esc(note) + '</p>' +
        '<div class="tl-items">' + items.map(cardHTML).join('') + '</div>' +
      '</div>';
    }).join('');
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
    $('#timelineList').addEventListener('click', function (e) {
      var card = e.target.closest('.movie-card');
      if (card) openDetail(Number(card.getAttribute('data-idx')));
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
        return pictureHTML(m.thumb, 'alt="" loading="lazy" decoding="async" fetchpriority="low" width="46" height="69"');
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
      return '<div class="bar-row">' +
        '<span class="bar-label" title="' + esc(it.name) + '">' + esc(it.name) + '</span>' +
        '<span class="bar-track"><span class="bar-fill' + (opts.gold ? ' is-gold' : '') + '" style="width:' + pct + '%"></span></span>' +
        '<span class="bar-value">' + it.count + (opts.unit || '') + '</span>' +
      '</div>';
    }).join('');
  }

  function renderInsight() {
    // 年代
    barChart($('#chartDecade'), DECADES.map(function (d) {
      return { name: d + 's', count: MOVIES.filter(function (m) { return m._decade === d; }).length };
    }).sort(function (a, b) { return b.count - a.count; }));

    // 类型
    barChart($('#chartGenre'), GENRES.slice(0, 10).map(function (g) {
      return { name: g.name, count: g.count };
    }));

    // 地区
    barChart($('#chartCountry'), COUNTRIES.slice(0, 10).map(function (c) {
      return { name: c.name, count: c.count };
    }));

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

    var list = MOVIES.filter(function (m) { return get(m) != null; })
      .sort(function (a, b) { return get(b) - get(a); })
      .slice(0, 10);

    var fmt = {
      douban: function (m) { return m.douban.score.toFixed(1) + '<small>' + fmtCount(m.douban.count) + '</small>'; },
      imdb: function (m) { return m.imdb.score.toFixed(1) + '<small>' + fmtCount(m.imdb.count) + '</small>'; },
      rt: function (m) { return m.rt + '%<small>烂番茄</small>'; }
    }[kind];

    $('#ranking').innerHTML = list.map(function (m, i) {
      return '<li class="rank-item" data-idx="' + m._i + '" tabindex="0" role="button">' +
        '<span class="rank-num">' + (i + 1) + '</span>' +
        pictureHTML(m.thumb, 'alt="" loading="lazy" decoding="async" fetchpriority="low" width="44" height="66"') +
        '<span class="rank-info">' +
          '<span class="rank-title">' + esc(m.title) + '</span>' +
          '<span class="rank-sub">' + m.year + ' · ' + esc(m._directors.join(' / ')) + '</span>' +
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
    ranking.addEventListener('click', function (e) {
      var item = e.target.closest('.rank-item');
      if (item) openDetail(Number(item.getAttribute('data-idx')));
    });
    ranking.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var item = e.target.closest('.rank-item');
      if (!item) return;
      e.preventDefault();
      openDetail(Number(item.getAttribute('data-idx')));
    });
  }

  /* ---------- 8. 详情弹窗 ---------- */
  var modal = $('#detailModal');
  var detailBody = $('#detailBody');
  var currentIdx = -1;
  var lastFocus = null;
  var navList = [];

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
    if (m.director) specs.push(['导演', m._directors.map(tagLink).join('')]);
    if (m.writer) specs.push(['编剧', esc(m.writer)]);
    if (m.cast) specs.push(['主演', m._cast.map(tagLink).join('')]);
    if (m.genre) specs.push(['类型', m._genres.map(tagFilter).join('')]);
    if (m.country) specs.push(['地区', m._countries.map(tagFilter).join('')]);
    if (m.language) specs.push(['语言', esc(m.language)]);
    if (m.releaseDateRaw) specs.push(['上映', esc(m.releaseDateRaw)]);
    if (m.runtime) specs.push(['片长', esc(m.runtime)]);
    if (m.imdbId) specs.push(['IMDb', '<span class="tag">' + esc(m.imdbId) + '</span>']);

    var links = '';
    if (m.imdbId) {
      links += '<a class="link-out" href="https://www.imdb.com/title/' + esc(m.imdbId) + '/" target="_blank" rel="noopener noreferrer">' +
        'IMDb 条目<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg></a>';
    }
    links += '<a class="link-out" href="https://search.douban.com/movie/subject_search?search_text=' +
      encodeURIComponent(m.title) + '" target="_blank" rel="noopener noreferrer">' +
      '豆瓣搜索<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg></a>';

    var narrow = isNarrow();
    var dbCount = fmtCount(m.douban.count) + (narrow ? '' : '评价');
    var imCount = fmtCount(m.imdb.count) + (narrow ? '' : '评价');

    return '<div class="detail">' +
      '<div class="detail-poster">' +
        pictureHTML(m.poster, 'alt="' + esc(m.title) + ' 海报" decoding="async" fetchpriority="high" width="' + ((m.thumbW || 240) * 2) + '" height="' + ((m.thumbH || 360) * 2) + '"') +
      '</div>' +
      '<div class="detail-main">' +
        '<p class="detail-kicker">' + m.year + ' · ' + esc(m._countries.join(' / ')) + '</p>' +
        '<h2 id="detailTitle">' + esc(m.title) + '</h2>' +
        (m.aka ? '<p class="detail-aka">又名：' + esc(m.aka) + '</p>' : '') +
        '<div class="rate-row">' +
          rateHTML('豆瓣', m.douban.score ? m.douban.score.toFixed(1) : null, dbCount) +
          rateHTML('IMDb', m.imdb.score ? m.imdb.score.toFixed(1) : null, imCount) +
          rateHTML('烂番茄', m.rt != null ? m.rt + '%' : null, narrow ? '' : 'Tomatometer', '无评分') +
        '</div>' +
        '<dl class="spec">' + specs.map(function (r) {
          return '<div class="spec-row"><dt>' + r[0] + '</dt><dd>' + r[1] + '</dd></div>';
        }).join('') + '</dl>' +
        '<div class="detail-links">' + links + '</div>' +
      '</div>' +
    '</div>';
  }

  function tagLink(name) {
    return '<button class="tag is-link" type="button" data-person="' + esc(name) + '">' + esc(name) + '</button>';
  }
  function tagFilter(name) {
    return '<button class="tag is-link" type="button" data-filter="' + esc(name) + '">' + esc(name) + '</button>';
  }

  function openDetail(idx, push) {
    var m = MOVIES[idx];
    if (!m) return;
    currentIdx = idx;
    if (push !== false) {
      try { history.replaceState(null, '', '#film-' + m.imdbId); } catch (err) {}
    }
    detailBody.innerHTML = detailHTML(m);
    if (modal.hidden) {
      lastFocus = document.activeElement;
      modal.hidden = false;
      document.body.classList.add('is-locked');
    }
    var panel = $('.modal-panel', modal);
    if (panel) panel.scrollTop = 0;
    var closeBtn = $('.modal-close', modal);
    if (closeBtn) closeBtn.focus({ preventScroll: true });
  }

  function closeDetail() {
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
    modal.addEventListener('click', function (e) {
      if (e.target.closest('[data-close]')) { closeDetail(); return; }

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

    // 移动端：下滑关闭抽屉（仅在内容已滚到顶部时触发）
    var panel = $('.modal-panel', modal);
    var startY = 0, startScroll = 0, dragging = false;

    panel.addEventListener('touchstart', function (e) {
      if (!isMobile() || e.touches.length !== 1) return;
      startY = e.touches[0].clientY;
      startScroll = panel.scrollTop;
      dragging = true;
      panel.style.transition = 'none';
    }, { passive: true });

    panel.addEventListener('touchmove', function (e) {
      if (!dragging) return;
      var dy = e.touches[0].clientY - startY;
      if (startScroll <= 0 && dy > 0) {
        panel.style.transform = 'translateY(' + dy + 'px)';
      } else {
        panel.style.transform = '';
      }
    }, { passive: true });

    panel.addEventListener('touchend', function (e) {
      if (!dragging) return;
      dragging = false;
      panel.style.transition = '';
      var dy = (e.changedTouches[0] ? e.changedTouches[0].clientY : startY) - startY;
      if (startScroll <= 0 && dy > 110) {
        panel.style.transform = '';
        closeDetail();
      } else {
        panel.style.transform = '';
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

    var sectionEls = ['library', 'timeline', 'people', 'insight', 'about']
      .map(function (id) { return document.getElementById(id); })
      .filter(Boolean);
    var navLinks = $$('[data-nav]');
    var scrollQueued = false;
    function updateScroll() {
      scrollQueued = false;
      var y = window.scrollY || document.documentElement.scrollTop;
      header.classList.toggle('is-scrolled', y > 12);
      backTop.classList.toggle('is-shown', y > 520);

      var doc = document.documentElement;
      var max = doc.scrollHeight - doc.clientHeight;
      progress.style.transform = 'scaleX(' + (max > 0 ? Math.min(y / max, 1) : 0) + ')';

      // 当前区块高亮
      var current = '';
      sectionEls.forEach(function (el) {
        if (el.getBoundingClientRect().top <= 140) current = el.id;
      });
      navLinks.forEach(function (a) {
        a.classList.toggle('is-active', a.getAttribute('data-nav') === current);
      });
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

    // 主题（首屏恢复在 index.html 的内联脚本里完成，这里只负责切换）
    var themeBtn = $('#themeBtn');
    themeBtn.addEventListener('click', function () {
      var now = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', now);
      var themeColor = $('#themeColor');
      if (themeColor) themeColor.setAttribute('content', now === 'light' ? '#f7f5f1' : '#0b0b0d');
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

    // 搜索框回车直达第一条
    $('#searchInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && filtered.length) {
        navList = filtered.map(function (m) { return m._i; });
        openDetail(filtered[0]._i);
      }
    });
  }

  /* ---------- 10. 初始化 ---------- */
  function init() {
    renderHero();
    initFilters();
    bindFilters();
    refresh();

    bindTimeline();
    bindPeople();
    bindInsight();
    initDeferred();

    bindDetail();
    bindGlobal();

    // 记录当前列表，供弹窗左右翻页
    var origRefresh = refresh;
    refresh = function () {
      origRefresh();
      navList = filtered.map(function (m) { return m._i; });
    };
    refresh();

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
