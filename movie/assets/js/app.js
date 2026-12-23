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

    // 底部滚动条：全部影片按时间顺序，复制一份实现无缝循环。
    // 缩略图已 WebP 化且低优先级懒加载，全量展示开销可控。
    var strip = $('#stripTrack');
    if (strip) {
      var html = MOVIES.map(function (m) {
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
    db9: false,
    hasRt: false,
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
      if (state.db9 && (m.douban.score || 0) < 9) return false;
      if (state.hasRt && m.rt == null) return false;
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
    if (state.db9) chips.push({ key: 'db9', label: '豆瓣 9 分+' });
    if (state.hasRt) chips.push({ key: 'rt', label: '有烂番茄评分' });
    if (state.person) {
      chips.push({ key: 'person', label: (state.person.type === 'director' ? '导演：' : '演员：') + state.person.name });
    }
    box.innerHTML = chips.map(function (c) {
      return '<span class="chip">' + esc(c.label) +
        '<button type="button" data-clear="' + c.key + '" aria-label="移除筛选 ' + esc(c.label) + '">×</button></span>';
    }).join('');
  }

  function syncQuickPills() {
    $$('[data-quick]').forEach(function (btn) {
      var k = btn.getAttribute('data-quick');
      var on = (k === 'db9' && state.db9) || (k === 'rt' && state.hasRt);
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function refresh() {
    applyFilters();
    syncQuickPills();
    renderChips();
    renderGrid();
  }

  function resetFilters() {
    state.q = '';
    state.decade = 'all';
    state.genre = 'all';
    state.country = 'all';
    state.db9 = false;
    state.hasRt = false;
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

    var onSearchInput = debounce(function () {
      state.q = input.value;
      state.page = 1;
      clear.hidden = !input.value;
      refresh();
    }, 180);
    input.addEventListener('input', onSearchInput);
    input._syncNow = function () {
      if (onSearchInput.cancel) onSearchInput.cancel();
      state.q = input.value;
      state.page = 1;
      clear.hidden = !input.value;
      refresh();
    };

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

    var quickBox = $('#quickFilters');
    if (quickBox) {
      quickBox.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-quick]');
        if (!btn) return;
        var k = btn.getAttribute('data-quick');
        if (k === 'db9') state.db9 = !state.db9;
        if (k === 'rt') state.hasRt = !state.hasRt;
        state.page = 1;
        refresh();
      });
    }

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
      if (card) {
        navList = filtered.map(function (m) { return m._i; });
        openDetail(Number(card.getAttribute('data-idx')));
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
          pictureHTML(m.thumb, 'alt="' + esc(m.title) + ' 海报" loading="lazy" decoding="async" width="' + (m.thumbW || 240) + '" height="' + (m.thumbH || 360) + '"') +
        '</div>' +
        '<div class="tl-f-body">' +
          '<div class="tl-f-kicker">' + esc(m.releaseDateRaw || String(m.year)) + (m.country ? ' · ' + esc(m._countries.join(' / ')) : '') + '</div>' +
          '<div class="tl-f-title">' + esc(m.title) + '</div>' +
          '<div class="tl-f-meta">' + esc(m._directors.join(' / ')) + (m.runtime ? ' · ' + esc(m.runtime.split('/')[0].trim()) : '') + '</div>' +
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

    var groups = groupTimeline(list);

    box.innerHTML = groups.map(function (g) {
      var items = g.items;
      var isRange = g.start !== g.end;
      var label = isRange
        ? '<span>' + g.start + '</span><span class="tl-dash">—</span><span>' + g.end + '</span>'
        : String(g.start);
      var note = items.length > 1
        ? items.length + ' 部 · ' + items.map(function (m) { return m.title; }).slice(0, 3).join('、') + (items.length > 3 ? ' 等' : '')
        : '1 部 · ' + items[0].title;
      var isFeature = timelineView === 'feature' || items.length <= 2;
      var bodyHTML = isFeature
        ? '<div class="tl-features' + (items.length === 1 ? ' is-single' : '') + '">' + items.map(featureCardHTML).join('') + '</div>'
        : '<div class="tl-items">' + items.map(cardHTML).join('') + '</div>';
      return '<div class="tl-year' + (isRange ? ' is-range' : '') + '">' +
        '<div class="tl-year-label">' + label + '</div>' +
        '<p class="tl-year-note">' + esc(note) + '</p>' +
        bodyHTML +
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
    $$('[data-tl-view]').forEach(function (btn) {
      var on = btn.getAttribute('data-tl-view') === timelineView;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $('#timelineList').addEventListener('click', function (e) {
      var card = e.target.closest('.movie-card');
      if (card) {
        navList = $$('.movie-card', $('#timelineList')).map(function (c) {
          return Number(c.getAttribute('data-idx'));
        });
        openDetail(Number(card.getAttribute('data-idx')));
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
    function openFromRanking(item) {
      navList = $$('.rank-item', ranking).map(function (el) { return Number(el.getAttribute('data-idx')); });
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
        var lib = $('#library');
        if (lib) lib.scrollIntoView({ behavior: scrollBehavior() });
        showToast('已筛选：' + (k === 'decade' ? v + ' 年代' : v));
      });
    }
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
    var paras = String(text).split(/\n+/).map(function (p) { return p.trim(); }).filter(Boolean);
    if (!paras.length) return '';
    return '<section class="detail-summary" aria-label="剧情简介">' +
      '<div class="detail-summary-head"><span class="detail-summary-label">剧情简介</span></div>' +
      '<div class="detail-summary-text is-clamped">' +
        paras.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') +
      '</div>' +
      '<button class="detail-summary-toggle" type="button" aria-expanded="false" hidden>展开全文</button>' +
    '</section>';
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
  }

  function openLightbox(m) {
    if (!lightbox || !lightboxStage || !m) return;
    lastLbFocus = document.activeElement;
    lightboxStage.innerHTML =
      pictureHTML(m.poster, 'alt="' + esc(m.title) + ' 原图海报" decoding="async"') +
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
    if (m.runtime) specs.push(['片长', esc(m.runtime), true]);
    if (m.imdbId) specs.push(['IMDb', '<span class="tag">' + esc(m.imdbId) + '</span>', true]);

    var links = '';
    if (m.imdbId) {
      links += '<a class="link-out" href="https://www.imdb.com/title/' + esc(m.imdbId) + '/" target="_blank" rel="noopener noreferrer">' +
        'IMDb 条目<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg></a>';
    }
    if (m.doubanId) {
      links += '<a class="link-out" href="https://movie.douban.com/subject/' + esc(m.doubanId) + '/" target="_blank" rel="noopener noreferrer">' +
        '豆瓣条目<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg></a>';
    } else {
      links += '<a class="link-out" href="https://search.douban.com/movie/subject_search?search_text=' +
        encodeURIComponent(m.title) + '" target="_blank" rel="noopener noreferrer">' +
        '豆瓣搜索<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg></a>';
    }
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
            pictureHTML(rm.thumb, 'alt="' + esc(rm.title) + '" loading="lazy" decoding="async" width="' + (rm.thumbW || 240) + '" height="' + (rm.thumbH || 360) + '"') +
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
        pictureHTML(m.poster, 'alt="' + esc(m.title) + ' 海报" decoding="async" fetchpriority="high" width="' + ((m.thumbW || 240) * 2) + '" height="' + ((m.thumbH || 360) * 2) + '"') +
        '<span class="detail-poster-zoom" aria-hidden="true">' +
          '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5M11 8v6M8 11h6"/></svg>' +
        '</span>' +
      '</button>' +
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
        '<div class="detail-summary-slot" id="detailSummarySlot" data-imdb="' + esc(m.imdbId || '') + '">' + initSummary + '</div>' +
        '<dl class="spec">' + specs.map(function (r) {
          return '<div class="spec-row' + (r[2] ? ' is-meta' : '') + '"><dt>' + r[0] + '</dt><dd>' + r[1] + '</dd></div>';
        }).join('') + '</dl>' +
        '<div class="detail-links">' + links + '</div>' +
        relatedHTML +
      '</div>' +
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
      if (themeColor) themeColor.setAttribute('content', now === 'light' ? '#f3f6fb' : '#05060a');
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

    // 全局按 / 快速聚焦搜索框（延后一帧聚焦，避免 '/' 字符被写入输入框）
    document.addEventListener('keydown', function (e) {
      if (!modal.hidden || e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
      e.preventDefault();
      var inp = $('#searchInput');
      if (inp) {
        var lib = $('#library');
        if (lib) lib.scrollIntoView({ behavior: scrollBehavior() });
        setTimeout(function () {
          inp.focus({ preventScroll: true });
          inp.select();
        }, 0);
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
