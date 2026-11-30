/* Glossika 三语学习站：hash 路由 + 数据懒加载 + 显示模式 + 搜索。
   发音仅来自上传的教材原声 mp3；未上传原声则静默，不使用浏览器合成音。 */
(function () {
  var VIEWS = document.getElementById('view');
  var NAV = document.getElementById('nav-links');
  var DATA = {};
  var player = null;                  // 全页共用一个 Audio，避免 1000 句时对象池膨胀
  var currentSrc = null;
  var blobUrls = Object.create(null);
  var pending = Object.create(null);
  var cacheOrder = [];
  var queue = [];
  var MAX_CACHE = 18;                 // 三语连播一句 3 条，缓存覆盖约 6 句
  var MAX_PARALLEL = 3;               // 小文件并发预取，避免串行排队
  var activeFetches = 0;
  var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  var canFetch = typeof fetch === 'function' &&
                 typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
  // 连播队列：每句按显示模式展开为多条语言音频；mode 在切换按钮时同步
  var playAll = { active: false, loop: false, shuffle: false, q: [], qi: 0, mode: 'zh-it' };
  var ipaOn = false;   // IPA 音标默认关闭，切课保持
  var playGen = 0;     // 连播代次：切 src/停止后旧的 onended/onerror 全部失效，防止连锁跳句

  function ensurePlayer() {
    if (!player) {
      player = new Audio();
      player.preload = 'none';   // ima/WebView 下 auto/metadata 常被当成整文件预取
      player.setAttribute('playsinline', '');
    }
    return player;
  }

  function revoke(src) {
    var u = blobUrls[src];
    if (!u) return;
    try { URL.revokeObjectURL(u); } catch (e) {}
    delete blobUrls[src];
  }

  function remember(src, url) {
    if (blobUrls[src]) return;
    blobUrls[src] = url;
    cacheOrder.push(src);
    // 连播期间：正在播的 + 队列里还没播的全部保护，绝不回收，避免播到中途 blob 失效
    var keep = Object.create(null);
    keep[currentSrc] = true;
    if (playAll.active) {
      for (var i = playAll.qi; i < playAll.q.length; i++) {
        if (playAll.q[i] && playAll.q[i].src) keep[playAll.q[i].src] = true;
      }
    }
    var kept = [];
    var dropped = [];
    for (var k = 0; k < cacheOrder.length; k++) {
      var s = cacheOrder[k];
      if (keep[s] || s === currentSrc) kept.push(s); else dropped.push(s);
    }
    // 只回收最旧的非保护项，直到回到上限；保护项不受上限限制
    while (dropped.length > MAX_CACHE - kept.length) revoke(dropped.shift());
    cacheOrder = kept.concat(dropped);
  }

  // 有限并发、低优先级预取。每个 mp3 只有 10~20KB，并发 3 不会抢播放带宽
  function pump() {
    while (activeFetches < MAX_PARALLEL && queue.length && canFetch) {
      var src = queue.shift();
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 8000);
      var opt = { credentials: 'omit', cache: 'force-cache' };
      if (ctrl) opt.signal = ctrl.signal;
      try { opt.priority = 'low'; } catch (e) {}
      activeFetches++;
      fetch(src, opt)
        .then(function (r) { if (!r.ok) throw new Error(r.status); return r.blob(); })
        .then(function (b) { remember(src, URL.createObjectURL(b)); })
        .catch(function () {})
        .then(function () {
          clearTimeout(timer);
          delete pending[src];
          activeFetches--;
          pump();
        });
    }
  }

  function enqueue(src, urgent) {
    if (!src || !canFetch || blobUrls[src] || pending[src]) return;
    if (conn && conn.saveData) return;
    pending[src] = true;
    if (urgent) queue.unshift(src); else queue.push(src);
    pump();
  }

  function langOf(src) {
    var m = /(?:^|\/)audio\/([a-z]{2})\//.exec(src || '');
    return m ? m[1] : '';
  }

  // 点击后立即预热前后各 2 句的同语种原声（不再等 idle 回调）
  function prewarm(el) {
    var row = el.closest ? el.closest('.sent') : null;
    if (!row || !row.parentNode) return;
    var rows = [].slice.call(row.parentNode.children);
    var i = rows.indexOf(row);
    if (i < 0) return;
    var near = [];
    for (var k = Math.max(0, i - 2); k <= Math.min(rows.length - 1, i + 2); k++) {
      if (k !== i) near.push(rows[k]);
    }
    var lang = langOf(el.getAttribute('data-audio'));
    setTimeout(function () {
      if (document.hidden) return;
      near.forEach(function (r) {
        [].slice.call(r.querySelectorAll('[data-audio]')).forEach(function (n) {
          var src = n.getAttribute('data-audio');
          if (src && (!lang || langOf(src) === lang)) enqueue(src);
        });
      });
    }, 0);
  }

  // 首屏预取：可见句（含 180px 缓冲）在点击前就进 Blob 缓存，消除冷启动等待
  var visObserver = null;
  function observeVisible() {
    if (visObserver) { visObserver.disconnect(); visObserver = null; }
    if (!('IntersectionObserver' in window)) return;
    var budget = 15;
    var primed = false;
    visObserver = new IntersectionObserver(function (entries) {
      if (primed) budget = Math.min(budget + 3, 9);  // 滚动时少量补充，避免无限预取
      primed = true;
      var vis = entries.filter(function (e) { return e.isIntersecting; })
        .sort(function (a, b) { return a.boundingClientRect.top - b.boundingClientRect.top; });
      vis.forEach(function (e) {
        [].slice.call(e.target.querySelectorAll('[data-audio]')).forEach(function (n) {
          if (budget <= 0) return;
          var src = n.getAttribute('data-audio');
          if (src && !blobUrls[src] && !pending[src]) { enqueue(src); budget--; }
        });
      });
    }, { rootMargin: '180px 0px' });
    [].slice.call(document.querySelectorAll('#list .sent')).forEach(function (row) {
      visObserver.observe(row);
    });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c];
    });
  }
  function shellNav(active) {
    NAV.innerHTML =
      '<a href="#/"' + (active === 'home' ? ' class="active"' : '') + '>总览</a>' +
      '<a href="#/book/1"' + (active === 'b1' ? ' class="active"' : '') + '>Fluency 1</a>' +
      '<a href="#/book/2"' + (active === 'b2' ? ' class="active"' : '') + '>Fluency 2</a>' +
      '<a href="#/book/3"' + (active === 'b3' ? ' class="active"' : '') + '>Fluency 3</a>' +
      '<a href="../index.html">← 书架</a>';
  }
  function loadData(book, cb) {
    if (DATA[book]) return cb(DATA[book]);
    var s = document.createElement('script');
    s.src = 'data/book' + book + '.js?v29';
    s.onload = function () { DATA[book] = window['GLOSSIKA_B' + book]; cb(DATA[book]); };
    s.onerror = function () { VIEWS.innerHTML = '<div class="wrap"><p>数据加载失败</p></div>'; };
    document.head.appendChild(s);
  }

  function home() {
    shellNav('home');
    VIEWS.innerHTML =
      '<header class="hero"><div class="hero-inner">' +
      '<span class="eyebrow">GLOSSIKA · ITALIAN FLUENCY</span>' +
      '<h1>Glossika 意大利语流利度</h1>' +
      '<p>三册共 3000 个高频句型，中 / 英 / 意三语逐句对照，附意大利语 IPA 发音。中文置顶，点击任意一行即可听对应原声发音；发音仅来自已上传的教材 mp3。</p>' +
      '<div class="hero-stats"><div class="hero-stat"><b>3</b><span>册</span></div>' +
      '<div class="hero-stat"><b>30</b><span>课</span></div>' +
      '<div class="hero-stat"><b>3000</b><span>句型</span></div></div>' +
      '</div></header>' +
      '<div class="wrap"><section class="section"><div class="section-head"><h2>选择分册</h2>' +
      '<span class="sub">每册 1000 句 · 分 10 课 · 每课 100 句</span></div><div class="card-grid">' +
      [1, 2, 3].map(function (b) {
        return '<a class="book-card" href="#/book/' + b + '"><h3>意大利语流利说 ' + b + '</h3>' +
          '<p>1000 个递进句型，覆盖日常、旅行、情感与抽象表达，按科学间隔重复编排。</p>' +
          '<span class="cta">进入分册 →</span></a>';
      }).join('') + '</div></section></div>' +
      footer();
  }

  function bookView(b) {
    shellNav('b' + b);
    loadData(b, function (d) {
      var cards = d.lessons.map(function (L) {
        return '<a class="day-card" href="#/lesson/G' + b + '-L' + String(L.lesson).padStart(2, '0') + '">' +
          '<div class="day-num">L' + String(L.lesson).padStart(2, '0') + '</div>' +
          '<div><h4>第 ' + L.lesson + ' 课</h4><span class="orig">句 ' + L.range[0] + '–' + L.range[1] + '</span>' +
          '<p>100 句中英意对照</p></div></a>';
      }).join('');
      VIEWS.innerHTML =
        '<header class="hero"><div class="hero-inner"><span class="eyebrow">BOOK 0' + b + '</span>' +
        '<h1>Italian Fluency ' + b + '</h1><p>Glossika Italian Fluency ' + b + ' · 1000 句 · 10 课</p></div></header>' +
        '<div class="wrap"><section class="section"><div class="section-head"><h2>课程列表</h2>' +
        '<span class="sub">按顺序学习，或任选一课</span></div><div class="day-grid">' + cards + '</div>' +
        '<div class="nav-buttons"><a class="btn" href="#/">← 返回总览</a></div></section></div>' + footer();
    });
  }

  function lessonView(id) {
    var m = /^G(\d)-L(\d+)$/.exec(id || '');
    if (!m) return home();
    var b = +m[1], li = +m[2];
    shellNav('b' + b);
    loadData(b, function (d) {
      var L = d.lessons[li - 1];
      if (!L) return home();
      function line(cls, txt, audio) {
        return '<div class="line ' + cls + '"' +
          (audio ? ' data-audio="' + esc(audio) + '" onclick="speakEl(this)"' : '') +
          '>' + esc(txt) + '</div>';
      }
      var rows = L.items.map(function (it) {
        return '<div class="sent hide-en" data-n="' + it.n + '"><div class="n">' + it.n + '</div><div class="body">' +
          line('zh', it.zh || '', it.zhAudio) +
          line('en', it.en, it.enAudio) +
          line('it', it.it, it.itAudio) +
          '<div class="ipa">' + esc(it.ipa) + '</div></div></div>';
      }).join('');
      VIEWS.innerHTML =
        '<div class="wrap"><div class="lesson-head"><span class="chip">FLUENCY ' + b + ' · 第 ' + li + ' 课</span>' +
        '<h2>第 ' + li + ' 课 · 句 ' + L.range[0] + '–' + L.range[1] + '</h2>' +
        '<a class="btn" style="margin-left:auto" href="#/book/' + b + '">返回分册</a></div>' +
        '<div class="toolbar"><input id="search" class="search" placeholder="搜索中文 / 英文 / 意大利语…">' +
        '<div class="play-ctrl"><button id="play-all" class="btn">▶ 全部播放</button>' +
        '<button id="loop-toggle" class="btn' + (playAll.loop ? ' active' : '') + '" aria-pressed="' + (playAll.loop ? 'true' : 'false') + '">↻ 循环</button>' +
        '<button id="shuffle-toggle" class="btn' + (playAll.shuffle ? ' active' : '') + '" aria-pressed="' + (playAll.shuffle ? 'true' : 'false') + '">🔀 随机</button></div>' +
        '<div class="modes"><button data-m="all">三语</button>' +
        '<button data-m="zh-it" class="active">中意</button><button data-m="it">仅意语</button></div>' +
        '<button id="ipa-toggle" class="btn' + (ipaOn ? ' active' : '') +
        '" aria-pressed="' + (ipaOn ? 'true' : 'false') + '">IPA 音标</button></div>' +
        '<div id="list"' + (ipaOn ? '' : ' class="hide-ipa"') + '>' + rows + '</div>' +
        '<div class="nav-buttons">' +
        (li > 1 ? '<a class="btn" href="#/lesson/G' + b + '-L' + String(li - 1).padStart(2, '0') + '">← 上一课</a>' : '') +
        (li < d.lessons.length ? '<a class="btn primary" href="#/lesson/G' + b + '-L' + String(li + 1).padStart(2, '0') + '">下一课 →</a>' : '') +
        '</div></div>' + footer();
      bindLesson();
    });
  }

  function bindLesson() {
    stopPlayAll();   // 切课/重进时停掉上一课的连播
    observeVisible();  // 首屏音频提前预取
    var search = document.getElementById('search');
    search.addEventListener('input', function () {
      var q = search.value.trim().toLowerCase();
      document.querySelectorAll('#list .sent').forEach(function (el) {
        el.style.display = !q || el.textContent.toLowerCase().indexOf(q) >= 0 ? '' : 'none';
      });
    });
    var playBtn = document.getElementById('play-all');
    if (playBtn) playBtn.addEventListener('click', function () {
      if (playAll.active) stopPlayAll(); else startPlayAll();
    });
    var loopBtn = document.getElementById('loop-toggle');
    if (loopBtn) loopBtn.addEventListener('click', function () {
      playAll.loop = !playAll.loop;
      loopBtn.classList.toggle('active', playAll.loop);
      loopBtn.setAttribute('aria-pressed', playAll.loop ? 'true' : 'false');
    });
    var shuffleBtn = document.getElementById('shuffle-toggle');
    if (shuffleBtn) shuffleBtn.addEventListener('click', function () {
      playAll.shuffle = !playAll.shuffle;
      shuffleBtn.classList.toggle('active', playAll.shuffle);
      shuffleBtn.setAttribute('aria-pressed', playAll.shuffle ? 'true' : 'false');
    });
    var ipaBtn = document.getElementById('ipa-toggle');
    if (ipaBtn) ipaBtn.addEventListener('click', function () {
      ipaOn = !ipaOn;
      ipaBtn.classList.toggle('active', ipaOn);
      ipaBtn.setAttribute('aria-pressed', ipaOn ? 'true' : 'false');
      var list = document.getElementById('list');
      if (list) list.classList.toggle('hide-ipa', !ipaOn);
    });
    document.querySelectorAll('.modes button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        // 连播中切模式：记住当前句，按新模式重建队列并从该句继续
        var wasActive = playAll.active;
        var curN = (wasActive && playAll.qi > 0) ? playAll.q[playAll.qi - 1].n : null;
        document.querySelectorAll('.modes button').forEach(function (x) { x.classList.remove('active'); });
        btn.classList.add('active');
        var m = btn.getAttribute('data-m');
        playAll.mode = m;
        document.querySelectorAll('#list .sent').forEach(function (el) {
          el.classList.toggle('hide-en', m !== 'all');
          el.classList.toggle('hide-zh', m === 'it');
          /* IPA 由独立按钮控制，与显示模式无关 */
        });
        if (wasActive) {
          stopPlayAll();
          var nq = buildQueue();
          var idx = 0;
          if (curN != null) {
            for (var i = 0; i < nq.length; i++) {
              if (nq[i].n === curN) { idx = i; break; }
            }
          }
          startPlayAll(idx);
        }
      });
    });
  }

  // ---- 每课 100 句连播：按显示模式依次播放中文 / 英文 / 意语，循环默认关闭 ----
  function clearPlaying() {
    document.querySelectorAll('#list .line.playing').forEach(function (x) { x.classList.remove('playing'); });
    document.querySelectorAll('#list .sent.speaking').forEach(function (x) { x.classList.remove('speaking'); });
  }

  function setPlaying(el) {
    clearPlaying();
    var row = el.closest ? el.closest('.sent') : null;
    if (row) row.classList.add('speaking');
    el.classList.add('playing');
    if (row && row.scrollIntoView) {
      try { row.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
    }
  }

  function currentMode() {
    var b = document.querySelector('.modes button.active');
    return b ? b.getAttribute('data-m') : 'all';
  }

  // 三语 → 中/英/意；中意 → 中/意；仅意语 → 意
  function langsFor(mode) {
    if (mode === 'it') return ['it'];
    if (mode === 'zh-it') return ['zh', 'it'];
    return ['zh', 'en', 'it'];
  }

  // 按当前显示模式 + 当前可见句构建队列：一句可展开为多条语言音频
  function buildQueue() {
    var langs = langsFor(currentMode());
    var q = [];
    var rows = [].slice.call(document.querySelectorAll('#list .sent')).filter(function (row) {
      return row.style.display !== 'none';
    });
    // 随机按「句」洗牌，保证同一句的 zh/en/it 仍连续播放
    if (playAll.shuffle) {
      for (var i = rows.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var t = rows[i]; rows[i] = rows[j]; rows[j] = t;
      }
    }
    rows.forEach(function (row) {
      langs.forEach(function (lang) {
        var el = row.querySelector('.' + lang + '[data-audio]');
        if (el) q.push({ el: el, src: el.getAttribute('data-audio'), n: row.getAttribute('data-n') });
      });
    });
    return q;
  }

  function playSeq() {
    if (!playAll.active) return;
    // 连播前瞻：播放当前条时就把后续 5 条塞进预取队列，保持流水线不断流
    for (var k = playAll.qi; k < Math.min(playAll.qi + 5, playAll.q.length); k++) {
      if (playAll.q[k] && playAll.q[k].src) enqueue(playAll.q[k].src);
    }
    while (playAll.qi < playAll.q.length) {
      var item = playAll.q[playAll.qi++];
      var row = item.el.closest ? item.el.closest('.sent') : null;
      if (row && row.style.display === 'none') continue;   // 搜索过滤后跳到可见句
      setPlaying(item.el);
      var src = item.src;
      var url = blobUrls[src] || src;
      enqueue(src, true);
      var gen = ++playGen;                       // 本次播放唯一代次
      var a = ensurePlayer();
      // 关键：先解绑旧回调再换 src。换 src 会异步触发上一条的 error/emptied，
      // 若旧 onended/onerror 还挂着，会被误当成"播完"而连锁推进，队列迅速耗尽 → 连播提前断
      a.onended = null;
      a.onerror = null;
      try { a.pause(); } catch (e) {}
      // 转成绝对 URL 再比较：相对路径与 a.src 的绝对值永不相等，旧代码会反复重设 src
      var absUrl = url.indexOf('blob:') === 0 ? url : new URL(url, location.href).href;
      if (a.src !== absUrl) a.src = absUrl;
      currentSrc = src;
      try { a.currentTime = 0; } catch (e) {}
      var advance = function () {
        if (!playAll.active || gen !== playGen) return;   // 过期回调一律忽略
        playSeq();
      };
      // 看门狗：任一音频卡在加载（play() 不 resolve 且无 ended/error）时强制前进，
      // 否则整条连播会永久停在这一句。20 秒上限按最长句子留足余量。
      var wdTimer = setTimeout(advance, 20000);
      var advanceOnce = function () { clearTimeout(wdTimer); advance(); };
      a.onended = advanceOnce;
      a.onerror = advanceOnce;
      var p = a.play();
      if (p && p.catch) p.catch(advanceOnce);
      return;
    }
    // 队列走完：只有开启循环才重建队列（反映搜索/模式变化）回到开头
    if (playAll.loop) {
      playAll.q = buildQueue();
      playAll.qi = 0;
      if (playAll.q.length) { playSeq(); return; }
    }
    stopPlayAll();
  }

  function startPlayAll(startIdx) {
    playAll.q = buildQueue();
    playAll.qi = (startIdx && startIdx > 0) ? startIdx : 0;
    if (playAll.qi >= playAll.q.length) playAll.qi = 0;
    playAll.active = true;
    var btn = document.getElementById('play-all');
    if (btn) { btn.textContent = '⏹ 停止播放'; btn.classList.add('primary'); }
    if (!playAll.q.length) { stopPlayAll(); return; }
    playSeq();
  }

  function stopPlayAll() {
    if (!playAll.active && !playAll.q.length) return;
    playGen++;                       // 作废所有在途回调，避免停止后异步 error 复活连播
    playAll.active = false;
    playAll.qi = 0;
    playAll.q = [];
    var a = player;
    if (a) { try { a.pause(); } catch (e) {} a.onended = null; a.onerror = null; }
    clearPlaying();
    var btn = document.getElementById('play-all');
    if (btn) { btn.textContent = '▶ 全部播放'; btn.classList.remove('primary'); }
  }

  // 只播放上传的教材原声 mp3；无 data-audio 则静默，绝不回退浏览器合成音
  window.speakEl = function (el) {
    stopPlayAll();   // 手动点句时停止连播，避免两条音轨打架
    var src = el.getAttribute('data-audio');
    if (!src) return;
    document.querySelectorAll('#list .line.playing').forEach(function (x) { x.classList.remove('playing'); });
    document.querySelectorAll('#list .sent.speaking').forEach(function (x) { x.classList.remove('speaking'); });
    var row = el.closest ? el.closest('.sent') : null;
    if (row) row.classList.add('speaking');
    el.classList.add('playing');
    var clear = function () { el.classList.remove('playing'); if (row) row.classList.remove('speaking'); };
    try {
      var a = ensurePlayer();
      a.onended = null;
      a.onerror = null;
      try { a.pause(); } catch (e) {}
      var url = blobUrls[src] || src;
      var absUrl = url.indexOf('blob:') === 0 ? url : new URL(url, location.href).href;
      if (a.src !== absUrl) a.src = absUrl;
      currentSrc = src;
      enqueue(src, true);
      try { a.currentTime = 0; } catch (e) {}
      a.onended = clear;
      a.onerror = clear;
      var p = a.play();
      if (p && p.catch) p.catch(clear);
      prewarm(el);
    } catch (e) {
      clear();
    }
  };

  function footer() {
    return '<footer class="site-footer">中英意三语对照学习站</footer>';
  }

  function route() {
    stopPlayAll();   // 离开课程页（含切到总览/分册）时统一停止连播
    if (visObserver) { visObserver.disconnect(); visObserver = null; }
    var hash = location.hash.replace(/^#\/?/, '');
    if (!hash) return home();
    if (hash.indexOf('book/') === 0) return bookView(+hash.split('/')[1]);
    if (hash.indexOf('lesson/') === 0) return lessonView(hash.split('/')[1]);
    home();
  }
  window.addEventListener('hashchange', route);
  route();
})();
