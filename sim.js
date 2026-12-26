/* sim.js —— 作答界面的「🔍 相似题」（阅读模式）
   1) 本地：中文 2-gram TF-IDF 余弦 + 标签/题型/科目加成，秒出候选
   2) AI 精排（可选，要有模型）：把当前题和候选交给 aiChat，让它挑并说明为什么像
   3) 界面：左边直接是选中那道相似题的完整题目（题干 / 选项 / 答案 / 解析），
      右边是原题与知识点，底部一排「相似题 1 2 3」直接切换；相似度低于 60% 的不显示。
   依赖（都是经典脚本的全局函数/常量）：bankById / allBanks / QZ / render / esc / $ /
   tagListOf / basicTags / aiChat / aiErrInfo / mdToHtml / optText
   自己挂在 window.SIMQ。 */
(function () {
  'use strict';

  var MAXC = 14;          /* 最多留多少条候选 */
  var AI_TOPN = 8;        /* 交给 AI 精排的候选数 */
  var AI_TIMEOUT = 20000;
  var MIN_PCT = 60;       /* 相似度低于这个百分比的不显示 */

  /* ---------- 结果缓存（同一道题只算一次） ---------- */
  var CACHE_KEY = 'qbank.sim.cache.v1';
  var CACHE_MAX = 400;
  var CACHE_TTL = 30 * 86400000;

  function cacheAll() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function cacheWrite(m) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(m)); } catch (e) {}
  }
  function qkeyOf() {
    if (S.mode === 'text') return '';
    return String(S.bankId || '') + '#' + String((S.curQ && S.curQ.id) || '');
  }
  function cacheGet(k) {
    if (!k) return null;
    var e = cacheAll()[k];
    if (!e || !e.ts || (Date.now() - e.ts) > CACHE_TTL) return null;
    if (!e.it || !e.it.length) return null;
    return e;
  }
  function cachePut(k, items, aiDone) {
    if (!k) return;
    var m = cacheAll();
    m[k] = {
      ts: Date.now(), ai: aiDone ? 1 : 0, scope: S.scope, n: S.all.length,
      it: items.map(function (it) {
        return { b: it.bank && it.bank.id, q: it.q && it.q.id, r: it.rel || 0, s: it.score || 0, ai: it.ai ? 1 : 0, w: it.why || '' };
      })
    };
    var keys = Object.keys(m);
    if (keys.length > CACHE_MAX) {
      keys.sort(function (a, b) { return (m[a].ts || 0) - (m[b].ts || 0); });
      for (var i = 0; i < keys.length - CACHE_MAX; i++) delete m[keys[i]];
    }
    cacheWrite(m);
  }
  function cacheDel(k) {
    if (!k) return;
    var m = cacheAll();
    if (m[k]) { delete m[k]; cacheWrite(m); }
  }
  /* 把缓存里的 id 还原成题目对象；有题找不到就别用缓存 */
  function cacheRestore(e) {
    var out = [];
    for (var i = 0; i < e.it.length; i++) {
      var c = e.it[i], b = null;
      try { b = bankById(c.b); } catch (x) {}
      if (!b) return null;
      var q = (b.questions || []).filter(function (x) { return String(x.id) === String(c.q); })[0];
      if (!q) return null;
      out.push({ bank: b, q: q, rel: c.r, score: c.s, ai: !!c.ai, why: c.w || '' });
    }
    return out.length ? out : null;
  }

  var S = {
    open: false, scope: 'bank', mode: 'q', text: '',
    abort: null, seq: 0, note: '',
    items: [], all: [], idx: 0, total: 0, aiBusy: false,
    filter: true,         /* 只显示相似度 ≥ MIN_PCT 的（可关掉看全部候选） */
    dedupe: true,         /* 自动清重（默认开）：同一道题只留最像的那一条，清完再交给 AI 挑 */
    raw: [], removed: 0
  };

  /* ---------- 文本与相似度 ---------- */

  /* 只用题干 + 解析做字面比较：选项里大量共同套话（「下列哪项」「最常见」）会把
     不相干的题也顶到十几点相似度，实测把选项算进去排序明显更糊。 */
  function normText(q) {
    var parts = [q.stem || ''];
    if (q.explain) parts.push(q.explain);
    return parts.join('\n');
  }

  /* 2-gram：去掉空白和标点，中文按下标切；英文/数字串保留整词 */
  function grams(s) {
    s = String(s || '');
    var out = [];
    var re = /[A-Za-z0-9]+/g, m;
    while ((m = re.exec(s))) out.push(m[0].toLowerCase());
    var cn = s.replace(/[^\u4e00-\u9fa5]+/g, '');
    for (var i = 0; i < cn.length - 1; i++) out.push(cn.slice(i, i + 2));
    if (cn.length === 1) out.push(cn);
    return out;
  }

  function vec(g) {
    var t = Object.create(null);
    for (var i = 0; i < g.length; i++) t[g[i]] = (t[g[i]] || 0) + 1;
    return t;
  }

  function cosine(a, b, idf) {
    var dot = 0, na = 0, nb = 0, k;
    for (k in a) {
      var w = idf[k] || 1;
      var av = a[k] * w;
      na += av * av;
      if (b[k]) dot += av * (b[k] * w);
    }
    for (k in b) {
      var w2 = idf[k] || 1;
      var bv = b[k] * w2;
      nb += bv * bv;
    }
    if (!na || !nb) return 0;
    return dot / Math.sqrt(na * nb);
  }

  function tagSetOf(q, bankId) {
    var set = Object.create(null);
    try {
      var k = bankId + '#' + q.id;
      var list = tagListOf(k) || [];
      for (var i = 0; i < list.length; i++) set[list[i]] = 1;
    } catch (e) {}
    return set;
  }

  function jaccard(a, b) {
    var ka = Object.keys(a), kb = Object.keys(b);
    if (!ka.length || !kb.length) return 0;
    var inter = 0;
    for (var i = 0; i < ka.length; i++) if (b[ka[i]]) inter++;
    return inter / (ka.length + kb.length - inter);
  }

  /* 在当前题库（或全部题库）里给 cur 找相似题 */
  function rank(cur, bankId, scope) {
    var banks = [];
    if (scope === 'all') {
      try { banks = (allBanks() || []).slice(); } catch (e) { banks = []; }
    } else {
      var b = null;
      try { b = bankById(bankId); } catch (e) {}
      if (b) banks = [b];
    }
    var pool = [];
    banks.forEach(function (bk) {
      (bk.questions || []).forEach(function (q) { pool.push({ bank: bk, q: q }); });
    });
    if (pool.length < 2) return [];

    var curG = grams(normText(cur));
    var curV = vec(curG);
    var curTags = tagSetOf(cur, bankId);
    var curSig = dedupSig(cur);

    /* 全局 IDF：越稀有的 2-gram 越值钱 */
    var df = Object.create(null), total = pool.length;
    var vecs = pool.map(function (it) {
      var v = vec(grams(normText(it.q)));
      for (var k in v) df[k] = (df[k] || 0) + 1;
      return v;
    });
    var idf = Object.create(null);
    for (var k in df) idf[k] = Math.log(1 + total / df[k]);

    var out = [];
    for (var i = 0; i < pool.length; i++) {
      var it = pool[i];
      if (String(it.q.id) === String(cur.id) && it.bank.id === bankId) continue;
      if (sameAsCur(it.q, curSig)) continue;
      var sim = cosine(curV, vecs[i], idf);
      var tj = jaccard(curTags, tagSetOf(it.q, it.bank.id));
      var bonus = 0;
      if (tj) bonus += 0.35 * tj;
      if (it.q.group && cur.group && it.q.group === cur.group) bonus += 0.06;
      if (it.q.type && cur.type && it.q.type === cur.type) bonus += 0.02;
      var score = sim + bonus;
      if (score > 0.02) out.push({ bank: it.bank, q: it.q, sim: sim, score: score, tshare: tj });
    }
    out.sort(function (a, b) { return b.score - a.score; });
    out = out.slice(0, MAXC);
    /* 显示用相对相似度：第一名约 100%，其余按比例，比绝对值好读（绝对值受题库大小影响很大） */
    var mx = out.length ? out[0].score : 1;
    out.forEach(function (it) { it.rel = mx > 0 ? it.score / mx : 0; });
    return out;
  }

  /* 拿一段「任意文字」（右键选中的解析 / 笔记 / 题干片段）去题库里找相关题 */
  function rankText(text, scope) {
    var banks = [];
    try {
      if (scope === 'bank') { var b0 = bankById(S.bankId || (typeof QZ !== 'undefined' ? QZ.bankId : '')); if (b0) banks = [b0]; }
    } catch (e) { banks = []; }
    if (!banks.length) {
      try { banks = (allBanks() || []).slice(); } catch (e) { banks = []; }
    }
    var pool = [];
    banks.forEach(function (bk) {
      (bk.questions || []).forEach(function (q) { pool.push({ bank: bk, q: q }); });
    });
    if (!pool.length) return [];

    var qv = vec(grams(normText({ stem: text, options: [], explain: '' })));
    var df = Object.create(null), total = pool.length;
    var vecs = pool.map(function (it) {
      var v = vec(grams(normText(it.q)));
      for (var k in v) df[k] = (df[k] || 0) + 1;
      return v;
    });
    var idf = Object.create(null);
    for (var k2 in df) idf[k2] = Math.log(1 + total / df[k2]);

    /* 文字里出现的标签名也算一点分（「急腹症」这种关键词常常就是考点名） */
    var lowText = String(text || '').toLowerCase();
    var out = [];
    for (var i = 0; i < pool.length; i++) {
      var it = pool[i];
      var sim = cosine(qv, vecs[i], idf);
      var bonus = 0;
      try {
        var tags = tagListOf(it.bank.id + '#' + it.q.id) || [];
        for (var t = 0; t < tags.length; t++) {
          var nm = String(tags[t] || '').toLowerCase();
          if (nm && nm.length >= 2 && lowText.indexOf(nm) >= 0) { bonus += 0.12; break; }
        }
      } catch (e) {}
      var score = sim + bonus;
      if (score > 0.02) out.push({ bank: it.bank, q: it.q, sim: sim, score: score, tshare: 0 });
    }
    out.sort(function (a, b) { return b.score - a.score; });
    out = out.slice(0, MAXC);
    var mx = out.length ? out[0].score : 1;
    out.forEach(function (it) { it.rel = mx > 0 ? it.score / mx : 0; });
    return out;
  }

  /* ---------- 小工具 ---------- */

  /* 显示用的百分比：把第一名折算成 100%，再做平方根平滑——
     原始余弦值普遍偏小（0.1~0.5），直接线性显示会把「其实还挺像」的题压到 20% 以下；
     平方根之后 36% 的相似度显示成 60%，更接近人的直觉。 */
  function pct(x) {
    x = Math.max(0, Math.min(1, x || 0));
    return Math.max(1, Math.min(99, Math.round(Math.sqrt(x) * 100)));
  }

  function cut(s, n) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  function mdToHtmlSafe(s) {
    try { if (typeof mdToHtml === 'function') return mdToHtml(String(s || '')); } catch (e) {}
    return esc(String(s || '')).replace(/\n/g, '<br>');
  }

  function stemHtml(s) {
    return mdToHtmlSafe(String(s || '')).replace(/^<p>/, '').replace(/<\/p>$/, '');
  }

  function optLetter(i) { return 'ABCDEFGHIJKL'[i] || ''; }

  function tagsOf(bankId, q) {
    var out = [];
    try { out = (tagListOf(bankId + '#' + q.id) || []).slice(0, 8); } catch (e) {}
    return out;
  }

  function tagsHtml(list) {
    if (!list || !list.length) return '<span class="simr-muted">还没打考点标签</span>';
    return list.map(function (t) { return '<span class="simr-tag">' + esc(t) + '</span>'; }).join('');
  }

  /* ---------- 面板 ---------- */

  function panelHtml() {
    return '<div class="sim-mask" id="simMask" hidden>'
      + '<div class="simr" role="dialog" aria-label="相似题">'
      + '<div class="simr-bar">'
      + '<button type="button" class="btn simr-go" id="simrGo" title="搜索相似题" aria-label="搜索相似题">🔍</button>'
      + '<input class="simr-q" id="simrQ" placeholder="输入题干或关键词，找相似题…" autocomplete="off">'
      + '<span class="simr-count" id="simrCount"></span>'
      + '<span class="simr-grow"></span>'
      + '<label class="simr-scope" title="同一道题（题干 + 答案相同）只留最像的一条；清完再交给 AI 挑"><input type="checkbox" id="simDedupe" checked> 自动清重</label>'
      + '<label class="simr-scope"><input type="checkbox" id="simFilter" checked> 只显示 ≥' + MIN_PCT + '%</label>'
      + '<label class="simr-scope"><input type="checkbox" id="simAll"> 也找别的题库</label>'
      + '<button type="button" class="btn tiny" id="simRefresh" title="丢掉这道题上次的缓存，重新算一遍（会重新问一次 AI）">↻ 重新算一次</button>'
      + '<button type="button" class="btn tiny" id="simAi">✨ AI 精排</button>'
      + '<button type="button" class="btn tiny simr-x" id="simX" aria-label="关闭">✕</button>'
      + '</div>'
      + '<div class="simr-body">'
      + '<div class="simr-main" id="simrMain"></div>'
      + '<aside class="simr-side" id="simrSide"></aside>'
      + '</div>'
      + '<div class="simr-foot">'
      + '<div class="simr-tabs" id="simrTabs"></div>'
      + '<div class="simr-note small muted" id="simNote"></div>'
      + '</div>'
      + '</div></div>';
  }

  var el = {};

  function ensurePanel() {
    var m = document.getElementById('simMask');
    if (m) return m;
    var d = document.createElement('div');
    d.innerHTML = panelHtml();
    m = d.firstChild;
    document.body.appendChild(m);
    m.classList.add('simr-mask');
    el.mask = m;
    el.main = m.querySelector('#simrMain');
    el.side = m.querySelector('#simrSide');
    el.tabs = m.querySelector('#simrTabs');
    el.tabBox = m.querySelector('#simrTabs');
    el.count = m.querySelector('#simrCount');
    el.note = m.querySelector('#simNote');
    el.ai = m.querySelector('#simAi');

    m.addEventListener('click', function (e) {
      if (e.target === m) close();
      var tab = e.target.closest ? e.target.closest('[data-simtab]') : null;
      if (tab) { go(+tab.getAttribute('data-simtab')); return; }
      var jumpBtn = e.target.closest ? e.target.closest('[data-simjump]') : null;
      if (jumpBtn) { jump(S.items[+jumpBtn.getAttribute('data-simjump')]); return; }
      var navBtn = e.target.closest ? e.target.closest('[data-simnav]') : null;
      if (navBtn) { go(S.idx + (+navBtn.getAttribute('data-simnav'))); }
    });
    m.querySelector('#simX').addEventListener('click', close);
    (function bindSimSearch() {
      var goB = m.querySelector('#simrGo'), qI = m.querySelector('#simrQ');
      function runSimSearch() {
        var t = String((qI && qI.value) || '').trim();
        if (!t) { if (qI) qI.focus(); return; }
        openText(t);
      }
      if (goB) goB.addEventListener('click', function (e) { e.preventDefault(); runSimSearch(); });
      if (qI) qI.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); runSimSearch(); } });
    })();
    m.querySelector('#simAi').addEventListener('click', function () { aiRank({ auto: false }); });
    m.querySelector('#simRefresh').addEventListener('click', function () {
      cacheDel(qkeyOf());
      S.cached = false;
      paint();
      if (aiReady()) aiRank({ auto: false });
      else el.note.textContent = '已经重算（没配模型，只有本地相似度）';
    });
    m.querySelector('#simAll').addEventListener('change', function (e) {
      S.scope = e.target.checked ? 'all' : 'bank';
      paint();
    });
    var fb = m.querySelector('#simFilter');
    if (fb) fb.addEventListener('change', function (e) {
      S.filter = !!e.target.checked;
      applyFilter();
      renderAll();
      paintCount();
    });
    var db = m.querySelector('#simDedupe');
    if (db) db.addEventListener('change', function (e) {
      S.dedupe = !!e.target.checked;
      var amap = aiMapOf();
      buildAll();
      applyAiMap(amap);
      S.idx = 0;
      applyFilter();
      paintCount();
      renderAll();
      cachePut(qkeyOf(), S.all, S.all.some(function (it) { return !!it.ai; }));
      el.note.textContent = (S.dedupe ? '自动清重：已经去掉 ' + S.removed + ' 道重复题（题干 + 答案相同）' : '已关闭自动清重，重复题会一起显示');
    });
    document.addEventListener('keydown', onKey, true);
    return m;
  }

  function onKey(e) {
    if (!S.open) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); go(S.idx - 1); return; }
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); go(S.idx + 1); return; }
    if (e.key === 'j' || e.key === 'k') { e.preventDefault(); e.stopPropagation(); go(S.idx + (e.key === 'j' ? 1 : -1)); return; }
    /* 面板开着的时候别让答题页的 A–H / Enter 快捷键生效 */
    var tag = (e.target && e.target.tagName) || '';
    if ((tag === 'INPUT' || tag === 'TEXTAREA') && e.key !== 'Escape') return;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !e.metaKey && !e.ctrlKey) e.stopPropagation();
  }

  /* ---------- 自动清重（默认开）：先清重，再显示 / 再交给 AI 挑 ---------- */
  function dedupSig(q) {
    var s = String((q && q.stem) || '');
    s = s.replace(/[\s\u3000]+/g, '').replace(/[，。、；：？！,.;:!?“”\"'‘’（）()【】\[\]《》<>~…—-]/g, '').toLowerCase();
    if (!s) s = 'id:' + ((q && q.id) != null ? q.id : '');
    /* m22184：选项也算进去——题干一样但选项不同的，不算同一道题 */
    var op = (q && q.options) ? q.options.map(function (o) {
      return String(o || '').replace(/[\s\u3000]+/g, '').replace(/[，。、；：？！,.;:!?“”\"'‘’（）()【】\[\]《》<>~…—-]/g, '').toLowerCase();
    }).join('|') : '';
    return op ? (s + '#' + op) : s;
  }
  function dedupeList(list) {
    var seen = Object.create(null), out = [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      var sig = dedupSig(it.q) + '|' + String((it.q && it.q.answer) || '').replace(/,/g, '');
      if (seen[sig]) continue;
      seen[sig] = 1;
      out.push(it);
    }
    return out;
  }
  /* 和当前题「基本一样」的候选（题干归一化后相同，或一句包含另一句且长度接近）不作为相似题 */
  function sameAsCur(q, curSig) {
    if (!curSig) return false;
    var s = dedupSig(q);
    if (s === curSig) return true;
    if (s.length < 8 || curSig.length < 8) return false;
    var lo, hi;
    if (s.indexOf(curSig) >= 0) { lo = curSig.length; hi = s.length; }
    else if (curSig.indexOf(s) >= 0) { lo = s.length; hi = curSig.length; }
    else return false;
    return (lo / hi) >= 0.8;
  }
  function aiMapOf() {
    var m = Object.create(null);
    (S.all || []).forEach(function (it) {
      if (it && it.ai) m[it.bank.id + '#' + it.q.id] = { why: it.why || '' };
    });
    return m;
  }
  function applyAiMap(map) {
    if (!map) return;
    var head = [], rest = [];
    S.all.forEach(function (it) {
      var w = map[it.bank.id + '#' + it.q.id];
      if (w) { it.ai = true; it.why = w.why; head.push(it); } else rest.push(it);
    });
    if (head.length) S.all = head.concat(rest);
  }
  /* 本地算一遍全部候选（未过滤），按开关决定是否清重 */
  function buildAll() {
    var isText = S.mode === 'text';
    var raw = (isText ? rankText(S.text, S.scope) : rank(S.curQ, S.bankId, S.scope)) || [];
    S.raw = raw;
    S.all = S.dedupe ? dedupeList(raw) : raw.slice();
    S.removed = raw.length - S.all.length;
    S.total = S.all.length;
  }

  /* 过滤只影响「显示」，候选池始终是全部；AI 精排挑中的那几条永远保留 */
  function applyFilter() {
    var all = S.all || [];
    if (!S.filter) { S.items = all.slice(); }
    else {
      S.items = all.filter(function (it) { return it.ai || pct(it.rel || it.score) >= MIN_PCT; });
      if (!S.items.length && all.length) S.items = all.slice(0, 1);
    }
    if (S.idx >= S.items.length) S.idx = 0;
  }

  function paintCount() {
    if (!el.count) return;
    var n = S.items.length, t = (S.all || []).length;
    var aiN = S.items.filter(function (it) { return !!it.ai; }).length;
    var dz = (S.dedupe && S.removed > 0) ? (' · 自动清重 ' + S.removed + ' 道重复') : '';
    if (!n) { el.count.textContent = t ? '这一批候选都低于 ' + MIN_PCT + '%（可取消勾选看全部）' : ''; return; }
    if (!S.filter) { el.count.textContent = '共 ' + n + ' 道候选（未过滤）' + dz; return; }
    el.count.textContent = '显示 ' + n + ' 道'
      + (aiN ? '（含 AI 推荐 ' + aiN + ' 道）' : '（相似度 ≥ ' + MIN_PCT + '%）')
      + (t > n + aiN ? '，另有 ' + (t - n) + ' 道更远已隐藏' : '')
      + dz;
  }

  function paint() {
    var m = ensurePanel();
    var bank = null;
    try { bank = bankById(S.bankId); } catch (e) {}
    var isText = S.mode === 'text';

    buildAll();
    S.idx = 0;
    applyFilter();
    paintCount();
    el.note.textContent = '范围：' + (isText ? '关键词「' + cut(S.text, 18) + '」 · ' : '')
      + (S.scope === 'all' ? '全部题库' : ((bank && bank.title) || '本题库'))
      + (S.items.length > 1 ? ' · 点下面的数字或按 ←/→ 切换' : '')
      + ' · Esc 关闭';

    renderAll();
    cachePut(qkeyOf(), S.all, S.all.some(function (it) { return !!it.ai; }));
    return m;
  }

  function renderAll() {
    renderMain();
    renderSide();
    renderTabs();
  }

  function renderTabs() {
    if (!el.tabs) return;
    if (S.items.length <= 1) {
      el.tabs.innerHTML = S.items.length === 1
        ? '<button type="button" class="simr-tab on" data-simtab="0">相似题 1</button>'
        : '';
      return;
    }
    el.tabs.innerHTML = '<button type="button" class="simr-nav" data-simnav="-1"' + (S.idx === 0 ? ' disabled' : '') + '>‹</button>'
      + S.items.map(function (it, i) {
        return '<button type="button" class="simr-tab' + (i === S.idx ? ' on' : '') + '" data-simtab="' + i + '" title="' + esc(cut(it.q.stem, 40)) + '">'
          + '相似题 ' + (i + 1) + '<span class="simr-tabp">' + (it.ai ? 'AI' : pct(it.rel || it.score) + '%') + '</span></button>';
      }).join('')
      + '<button type="button" class="simr-nav" data-simnav="1"' + (S.idx === S.items.length - 1 ? ' disabled' : '') + '>›</button>';
  }

  function renderMain() {
    if (!el.main) return;
    if (!S.items.length) {
      el.main.innerHTML = '<div class="simr-empty">'
        + (S.mode === 'text' ? '这段文字在题库里没找到 60% 以上的相关题。' : '这个范围里没有相似度 60% 以上的题。')
        + '<br>换「也找别的题库」试试，或者先给题目打上考点标签。</div>';
      return;
    }
    var it = S.items[S.idx];
    var q = it.q;
    var bankTitle = (it.bank && it.bank.title) || '题库';
    var isCurBank = it.bank && it.bank.id === S.bankId;
    var ans = [];
    try { ans = q.answer || []; } catch (e) {}
    if (!ans.length && q.answer) ans = [].concat(q.answer);

    var opts = (q.options || []).map(function (o, i) {
      var L = optLetter(i);
      var right = ans.indexOf(L) >= 0;
      return '<div class="simr-opt' + (right ? ' right' : '') + '">'
        + '<span class="simr-k">' + L + '</span>'
        + '<span class="simr-otext">' + stemHtml(o) + '</span>'
        + (right ? '<span class="simr-mark">✓</span>' : '')
        + '</div>';
    }).join('');

    var exp = q.explain ? '<details class="simr-exp" open><summary>解析</summary><div class="simr-md">' + mdToHtmlSafe(q.explain) + '</div></details>' : '';

    el.main.innerHTML = ''
      + '<div class="simr-head">'
      + (it.ai
        ? '<span class="simr-pct simr-pct-ai"><b>AI</b> 推荐</span><span class="simr-muted small">本地相似度 ' + pct(it.rel || it.score) + '%</span>'
        : '<span class="simr-pct"><b>' + pct(it.rel || it.score) + '</b>%</span>')
      + '<span class="simr-meta">' + esc(bankTitle) + (isCurBank ? '' : ' · 别的题库') + '</span>'
      + '<span class="simr-grow"></span>'
      + (S.items.length > 1 ? '<span class="simr-muted small">第 ' + (S.idx + 1) + ' / ' + S.items.length + ' 道</span>' : '')
      + '</div>'
      + (it.why ? '<div class="simr-why">AI：' + esc(it.why) + '</div>' : '')
      + '<div class="simr-stem">' + stemHtml(q.stem) + '</div>'
      + (opts ? '<div class="simr-opts">' + opts + '</div>' : '')
      + '<div class="simr-ansline">正确答案：<b>' + (ans.join('') || '—') + '</b></div>'
      + exp
      + '<div class="simr-act">'
      + '<button type="button" class="btn small primary" data-simjump="' + S.idx + '">去刷这道题 →</button>'
      + '<span class="simr-muted">' + (S.items.length > 1 ? '（用下面的「相似题 1 / 2 / 3」或 ←/→ 直接换）' : '') + '</span>'
      + '</div>';
  }

  function renderSide() {
    if (!el.side) return;
    var html = '';
    if (S.mode === 'text') {
      html += '<section class="simr-card"><h4>选中的文字</h4><div class="simr-src">' + esc(cut(S.text, 320)) + '</div></section>';
    } else if (S.curQ) {
      html += '<section class="simr-card"><h4>原题</h4>'
        + '<div class="simr-src">' + stemHtml(cut(S.curQ.stem, 220)) + '</div>'
        + '<div class="simr-ans-mini">答案：' + esc((S.curQ.answer || []).join('') || '—') + '</div>'
        + '</section>'
        + '<section class="simr-card"><h4>原题的知识点</h4><div class="simr-tags">' + tagsHtml(tagsOf(S.bankId, S.curQ)) + '</div>'
        + '<div class="simr-muted small">相似题的知识点：</div><div class="simr-tags">'
        + tagsHtml(S.items.length ? tagsOf(S.items[S.idx].bank.id, S.items[S.idx].q) : [])
        + '</div></section>';
    }
    el.side.innerHTML = html;
  }

  function go(i) {
    if (!S.items.length) return;
    if (i < 0) i = 0;
    if (i > S.items.length - 1) i = S.items.length - 1;
    if (i === S.idx) return;
    S.idx = i;
    renderMain();
    renderSide();
    renderTabs();
    try { el.main.scrollTop = 0; } catch (e) {}
    try { window.scrollTo(0, 0); } catch (e) {}
  }

  function jump(it) {
    if (!it || !it.bank) return;
    var onQuiz = false;
    try { var r0 = (typeof route === 'function') ? route() : null; onQuiz = !!(r0 && (r0.name === 'quiz' || r0.name === 'exam')); } catch (e0) {}
    var sameBank = it.bank.id === S.bankId;
    close();
    if (!onQuiz) {
      /* 面板是在搜索 / 错题 / 收藏页打开的：正常路由进答题页，并把光标落到这道题 */
      try {
        QZ.bankId = it.bank.id; QZ.filter = 'all'; QZ.order = null; QZ.subject = '';
        QZ.cur = it.q.id; QZ.focusCur = true;
      } catch (e1) {}
      try { location.hash = '#/bank/' + it.bank.id; } catch (e2) {}
      return;
    }
    if (sameBank) {
      /* 记下跳转前那道题：这样点「返回」会先回到它，而不是一路退回主页 */
      try { if (QZ.cur && QZ.cur !== it.q.id) QZ.__jumpPrev = QZ.cur; } catch (e) {}
      try { QZ.cur = it.q.id; } catch (e) {}
      try { render(); } catch (e) {}
      try { window.scrollTo(0, 0); } catch (e) {}
    } else {
      try { location.hash = '#/bank/' + it.bank.id; } catch (e) {}
      setTimeout(function () {
        try { QZ.bankId = it.bank.id; QZ.cur = it.q.id; render(); window.scrollTo(0, 0); } catch (e) {}
      }, 260);
    }
  }

  /* ---------- AI 精排 ---------- */

  function aiReady() {
    try {
      if (typeof aiChat !== 'function') return false;
      var c = (typeof aiCfg === 'function') ? aiCfg() : null;
      return !!(c && c.model);
    } catch (e) { return false; }
  }

  function candidatesForAi() {
    return S.all.slice(0, AI_TOPN).map(function (it, i) {
      return (i + 1) + '. [' + tagsOf(it.bank.id, it.q).join('/') + '] ' + cut(it.q.stem, 160);
    }).join('\n');
  }

  function parseAi(txt, n) {
    var s = String(txt || '');
    var a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    var obj;
    try { obj = JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
    var picks = obj && obj.picks;
    if (!picks || !picks.length) return null;
    var out = [];
    picks.forEach(function (p) {
      var i = (typeof p.i === 'number' ? p.i : (typeof p.index === 'number' ? p.index : parseInt(p.id || p.n, 10))) - 1;
      if (i >= 0 && i < n) out.push({ i: i, why: String(p.why || p.reason || '').slice(0, 60) });
    });
    return out.length ? out : null;
  }

  function aiRank(opts) {
    var auto = !!(opts && opts.auto);
    ensurePanel();
    /* m22184：AI 只从「去重之后」的候选里挑；这里再兜底去重一次 */
    if (S.all && S.all.length) {
      var dd = dedupeList(S.all);
      if (dd.length !== S.all.length) {
        S.all = dd; S.total = dd.length;
        try { applyFilter(); paintCount(); renderAll(); } catch (e) {}
      }
    }
    if (!S.all || !S.all.length) { el.note.textContent = '还没有候选，先看一眼列表'; return; }
    if (!aiReady()) {
      el.note.textContent = '还没配模型：去「设置 → AI 服务」填好模型再来';
      return;
    }
    var seq = ++S.seq;
    if (S.abort) { try { S.abort.abort(); } catch (e) {} }
    var ctl = ('AbortController' in window) ? new AbortController() : null;
    S.abort = ctl;
    var timedOut = false;
    var timer = setTimeout(function () { timedOut = true; if (ctl) { try { ctl.abort(); } catch (e) {} } }, AI_TIMEOUT);
    el.ai.disabled = true;
    el.note.textContent = 'AI 正在挑…';

    var isText = S.mode === 'text';
    var curStem = isText ? cut(S.text, 400) : cut(S.curQ && S.curQ.stem, 220);
    var sys = (isText
      ? '你是医学题库的助教。用户给了「一段原文 / 笔记」和若干「候选题」，请挑出考查这段文字里知识点的候选，最多 5 个，按相关度从高到低。'
      : '你是医学题库的助教。用户给了 1 道「当前题」和若干「候选题」，请挑出与当前题考查同一知识点、或容易混淆的候选，最多 5 个，按相关度从高到低。')
      + '只输出一行 JSON：{"picks":[{"i":候选序号,"why":"不超过 18 个字说明为什么像"}]}。'
      + '不要输出别的任何文字；一条都不像就输出 {"picks":[]}。';
    var user = (isText ? '原文：\n' + curStem : '当前题：\n' + curStem
      + '\n选项：' + (S.curQ.options || []).map(function (o, i) { return optLetter(i) + '.' + cut(o, 24); }).join(' '))
      + '\n\n候选题：\n' + candidatesForAi();

    var p;
    try {
      p = aiChat(
        [{ role: 'system', content: sys }, { role: 'user', content: user }],
        null, ctl ? ctl.signal : null, { stream: false, temp: 0.2, maxTokens: 600 }
      );
    } catch (e) {
      p = Promise.reject(e);
    }
    Promise.resolve(p).then(function (txt) {
      if (seq !== S.seq) return;
      var picks = parseAi(txt, Math.min(AI_TOPN, S.all.length));
      if (!picks || !picks.length) { el.note.textContent = 'AI 说没有特别像的，看本地结果就行'; return; }
      var head = [], seen = Object.create(null);
      picks.forEach(function (pk) {
        var it = S.all[pk.i];
        if (!it || seen[pk.i]) return;
        seen[pk.i] = 1;
        var cp = {};
        for (var k in it) cp[k] = it[k];
        cp.why = pk.why; cp.ai = true;
        head.push(cp);
      });
      var rest = S.all.filter(function (_, i) { return !seen[i]; });
      S.all = dedupeList(head.concat(rest));
      S.idx = 0;
      applyFilter();
      paintCount();
      renderAll();
      cachePut(qkeyOf(), S.all, true);
      el.note.textContent = (auto ? '已自动用 AI 精排：' : '')
        + 'AI 挑了 ' + head.length + ' 条（带理由的排在最前，不受 ' + MIN_PCT + '% 限制）· 结果已存，下次打开直接看';
    }).catch(function (e) {
      if (seq !== S.seq) return;
      if (e && e.name === 'AbortError' && !timedOut) return;
      var info = (timedOut)
        ? { msg: 'AI 20 秒没返回', hint: '模型可能太慢，换个小的试试' }
        : ((typeof aiErrInfo === 'function') ? aiErrInfo(e) : { msg: (e && e.message) || '出错', hint: '' });
      cachePut(qkeyOf(), S.all, false);
      el.note.textContent = info.msg + (info.hint ? ' · ' + info.hint : '')
        + '（这次先按本地相似度排；点「↻ 重新算一次」再问一次）';
    }).then(function () {
      clearTimeout(timer);
      if (S.abort === ctl) S.abort = null;
      if (el.ai) el.ai.disabled = false;
    });
  }

  /* ---------- 开关 ---------- */

  /* 打开面板：默认「也找别的题库」；这道题算过就直接用缓存，没算过就本地算 + 自动 AI 精排并缓存 */
  function open() {
    var bank = null, q = null;
    try { bank = bankById(QZ.bankId); } catch (e) {}
    if (!bank) return;
    try {
      q = (bank.questions || []).filter(function (x) { return String(x.id) === String(QZ.cur); })[0];
    } catch (e) {}
    if (!q) return;
    showFor(bank, q);
  }

  /* 从「错题 / 收藏 / 搜索」列表里某一题直接打开（不在答题页也能用） */
  function openFor(bankId, qid, qObj) {
    var bank = null;
    try { bank = bankById(bankId); } catch (e) {}
    if (!bank) {
      try { bank = (allBanks() || []).filter(function (b) { return b && b.id === bankId; })[0] || null; } catch (e2) {}
    }
    if (!bank) { if (typeof toast === 'function') toast('这道题所在的题库不在了'); return; }
    var q = qObj || null;
    if (!q) {
      try { q = (bank.questions || []).filter(function (x) { return String(x.id) === String(qid); })[0] || null; } catch (e3) {}
    }
    if (!q) { if (typeof toast === 'function') toast('找不到这道题（可能被删过）'); return; }
    showFor(bank, q);
  }

  function showFor(bank, q) {
    if (!bank || !q) return;
    S.bankId = bank.id;
    S.curQ = q;
    S.mode = 'q';
    S.text = '';
    S.scope = 'all';
    S.idx = 0;
    S.cached = false;
    S.open = true;
    var m = ensurePanel();
    m.hidden = false;
    m.classList.add('show');
    document.body.classList.add('simr-open');
    var simQEl = m.querySelector('#simrQ'); if (simQEl) simQEl.value = '';
    var cbAll = m.querySelector('#simAll');
    if (cbAll) cbAll.checked = true;
    var cbF = m.querySelector('#simFilter');
    if (cbF) cbF.checked = !!S.filter;
    var cbD = m.querySelector('#simDedupe');
    if (cbD) cbD.checked = !!S.dedupe;

    var key = qkeyOf();
    var hit = cacheGet(key);
    var restored = hit ? cacheRestore(hit) : null;
    if (restored && S.mode !== 'text' && S.curQ) {
      var cs0 = dedupSig(S.curQ);
      restored = restored.filter(function (it) { return !sameAsCur(it.q, cs0); });
      if (!restored.length) restored = null;
    }
    if (restored) {
      S.raw = restored.slice();
      if (S.dedupe) {
        var d0 = dedupeList(restored);
        S.removed = restored.length - d0.length;
        S.all = d0;
      } else {
        S.removed = 0;
        S.all = restored;
      }
      S.total = S.all.length;
      S.cached = true;
      applyFilter();
      paintCount();
      renderAll();
      el.note.textContent = '这道题上次算过，直接用上次的结果（' + new Date(hit.ts).toLocaleString()
        + (hit.ai ? ' · 含 AI 精排' : '') + '）· 要更新点「↻ 重新算一次」';
      return;
    }
    paint();
    /* 第一次打开：本地算完自动跑一次 AI 精排（结果会存下来，下次不再问模型） */
    if (aiReady()) setTimeout(function () { if (S.open) aiRank({ auto: true }); }, 80);
  }

  function close() {
    var m = document.getElementById('simMask');
    if (m) { m.classList.remove('show'); m.hidden = true; }
    document.body.classList.remove('simr-open');
    S.open = false;
    S.seq++;
    if (S.abort) { try { S.abort.abort(); } catch (e) {} S.abort = null; }
  }

  /* 从右键菜单进来：拿选中的一段文字去题库里找相关题 */
  function openText(text) {
    var t = String(text || '').replace(/\s+/g, ' ').trim();
    if (t.length < 4) {
      if (typeof toast === 'function') toast('先选中一段文字（至少 4 个字）再找', 1800, 'warn');
      return;
    }
    S.mode = 'text';
    S.text = t;
    S.scope = 'all';
    S.curQ = null;
    S.bankId = null;
    S.idx = 0;
    S.open = true;
    var m = ensurePanel();
    m.hidden = false;
    m.classList.add('show');
    document.body.classList.add('simr-open');
    var all = m.querySelector('#simAll');
    if (all) all.checked = true;
    var dd = m.querySelector('#simDedupe');
    if (dd) dd.checked = !!S.dedupe;
    paint();
  }

  function toggle() { if (S.open) close(); else open(); }

  /* 换页/跳转时把面板收掉，别让它挡住新页面 */
  window.addEventListener('hashchange', function () { if (S.open) close(); });

  window.SIMQ = {
    open: open, openFor: openFor, openText: openText, close: close, toggle: toggle,
    rank: function (scope) { S.scope = scope || 'bank'; if (S.curQ || S.mode === 'text') paint(); },
    next: function () { go(S.idx + 1); },
    prev: function () { go(S.idx - 1); },
    state: function () {
      return { open: S.open, scope: S.scope, n: S.items.length, total: S.total, idx: S.idx, aiReady: aiReady(), dedupe: S.dedupe, removed: S.removed };
    }
  };
})();
