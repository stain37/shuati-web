/* ============================================================
   刷题站 · 题库目录（大目录 / 子目录）cat.js
   ————————————————————————————————————————————————
   解决的问题：原来首页只有一个平铺的题库列表，题一多就没法看；
   而且自建题库只存在浏览器里（localStorage），换地址、清缓存就没了。

   这里做的事：
     1) 分类树：分类可以无限层级嵌套（大目录 → 子目录 → …），
        分类可以新建 / 改名 / 移动 / 删除，题库可以放进分类、在分类间移动；
     2) 目录导航：首页变成「文件夹 + 题库」的目录视图，带面包屑、
        搜索框（只搜当前目录）、返回上一级；
     3) 题库文件：把「自建题库 + 分类」存成本机文件（见 bf.js），
        下次打开一键读回来，不再受浏览器存储限制。

   存储：
     qbank.cats.v1   分类树 [{ id, title, parent, order }]（parent 为 null 即顶层）
     题库对象上的 b.cat 字段 = 所属分类 id（null / 不存在 = 根目录）
   兼容：没有 CAT 数据时不会自动改任何东西；导入 / 导出会带上分类。
   ============================================================ */
(function () {
  'use strict';

  /* ---------- 常量与状态 ---------- */
  var CAT_KEY = 'qbank.cats.v1';
  var CUR_KEY = 'qbank.curcat.v1';       // 上次停留的目录，刷新后回到原处
  var CONFIRM_KEY = 'qbank.catconfirm.v1'; // 「移动题库会改哪些东西」是否已提示过

  var CAT = null;                        // [{ id, title, parent, order }]
  /* 删过的目录记账：{ 目录id: 删除时间戳 }。同步时跟着上传，
     对面就不会把旧目录再补回来（不然删完刷新又出现）。 */
  var CATDROP_KEY = 'qbank.cats.drop.v1';
  var CATDROP_TTL = 90 * 86400000;
  function catDropsRead() {
    try { return JSON.parse(localStorage.getItem(CATDROP_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function catDrops() {
    var all = catDropsRead(), now = Date.now(), out = {};
    Object.keys(all).forEach(function (k) { if (now - (+all[k] || 0) < CATDROP_TTL) out[k] = all[k]; });
    return out;
  }
  function catDrop(id) {
    if (!id) return;
    var all = catDropsRead(), now = Date.now();
    Object.keys(all).forEach(function (k) { if (now - (+all[k] || 0) >= CATDROP_TTL) delete all[k]; });
    all[String(id)] = now;
    try { localStorage.setItem(CATDROP_KEY, JSON.stringify(all)); } catch (e) {}
  }
  function catDropClear(id) {
    if (!id) return;
    var all = catDropsRead();
    if (!all[String(id)]) return;
    delete all[String(id)];
    try { localStorage.setItem(CATDROP_KEY, JSON.stringify(all)); } catch (e) {}
  }
  var CUR = null;                        // 当前目录 id（null = 根）
  var CUR_SET = false;                   // 本次打开页面是否已确定过目录（避免被存档顶回去）
  var TREE_OPEN = false;                  // 目录树是否展开（从树里点目录后保持展开，不再自动收起）
  var QUERY = '';                        // 当前目录内的搜索词
  var DRAG = null;                       // { type:'cat'|'bank', id, banks:[], cats:[], batch } —— 批量模式下带的是一批
  var LOCK = false;                      // 正在写数据，避免重复触发
  var BATCH = null;                      // 批量管理：null = 关闭；开启时 { sel: { 题库id: 1 } }
  var TOOLS_OPEN = true;                 // 「全部题库」下面的工具折叠面板：默认打开
  var HOME_PER = 10, HOME_PAGE = 1;      // 主界面「全部题库」：10 项一页
  var PAPER_PAGE = 1, PAPER_Q = '';      // 「临时套卷」：10 条一页 + 简单搜索
  var PAPER_MANAGE = false, PAPER_SEL = {};   // 临时套卷批量管理：选中集合
  var CHAT_SEL = null;                   // 普通模式框选用：{ banks:{id:1}, cats:{id:1} }，用来拖 / 一键加进 AI 对话
  var SEARCH_FOCUS = null;               // 输入后整页重画时把搜索框焦点 / 光标接回去
  var BANK_AI_KEY = 'qbank.banksearch.ai.v1';
  var AI_STATE = { on: false };          // 默认关；用户自己开
  var AI_TIMER = 0, AI_ABORT = null, AI_RUN_Q = '', AI_SEQ = 0;
  var AI_CACHE = {}, AI_SIG = '';
  try {
    var aiSt = (typeof readLS === 'function') ? readLS(BANK_AI_KEY, {}) : null;
    AI_STATE.on = !!(aiSt && aiSt.on);
  } catch (e) { AI_STATE.on = false; }

  /* ---------- 小工具（都在 app.js 里，但这里做一次安全取值） ---------- */
  function T(msg, ms) {
    if (typeof toast === 'function') { try { toast(msg, ms); return; } catch (e) {} }
    if (window.console) console.log('[刷题站]', msg);
  }
  function E(s) {
    if (typeof esc === 'function') return esc(s);
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function TITLE(c) { return (c && c.title) ? String(c.title) : '未命名分类'; }
  /* 考点方案（按小考点分）只是「标签视图」，不是题库目录树：
     · 首页 / 题库管理器 → 永远显示真实题库树（默认方案的目录 + 真题库）
     · 考点树只有从考点方案里点「考点文件夹视图」才显示（window.__CAT_TAGVIEW）
     这样考点文件夹既不会被当成题库，也不会污染管理器 / 搜索 / 批量管理。 */
  function tagModeNow() { try { return !!(window.SCM && SCM.tagMode && SCM.tagMode()); } catch (e) { return false; } }
  function tagViewOn() { return tagModeNow() && !!window.__CAT_TAGVIEW; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function uid(prefix) {
    var s = Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
    var id = (prefix || 'cat') + '-' + s;
    var n = 0;
    while (CAT && CAT.some(function (c) { return c.id === id; })) { id = (prefix || 'cat') + '-' + s + '-' + (++n); }
    return id;
  }
  /* 同一个渲染周期里 dirBanks() 会按文件夹数调用很多次；
     以前每次都重建「标签虚拟题集」列表（352 个标签 = 352 次全库扫描），直接把页面卡死。
     这里按「方案 + 目录数 + 标签集签名」缓存一次。 */
  var _BL = { key: '', list: null };
  function bankList() {
    var base = (typeof baseBanks === 'function') ? baseBanks() : [];
    /* 考点树视图里没有题库这一层：文件夹里直接装题目 */
    if (tagViewOn()) base = [];
    /* 「按小标签分」的方案里不列题库：里面装的是题目，题库本身不参与分类 */
    /* 考点方案也不改这里：题库列表永远是真实题库（考点只是分类，不是题库） */
    /* 考点只是分类视图，不是题库：这里绝不把虚拟题集混进题库列表
       （否则会被搜索、批量管理、题库计数当成真题库，还特别慢） */
    var tags = [];
    var key = '';
    try {
      key = [base.length, base.reduce(function (a, b) { return a + ((b && b.questions) ? (b.questions.length || 0) : 0); }, 0),
        (window.SCM && SCM.current ? SCM.current() : ''), tags.length,
        (window.SCM && SCM.tagsSig ? SCM.tagsSig() : ''), tagViewOn() ? 'tv' : ''].join('|');
    } catch (e) { key = ''; }
    if (key && _BL.key === key && _BL.list) return _BL.list;
    var list = base;
    _BL = { key: key, list: list };
    return list;
  }
  function bankOf(id) { return (typeof bankById === 'function') ? bankById(id) : null; }
  function catsAll() { ensure(); return CAT; }
  function notifyFile() { try { if (window.BF && BF.autoSync) BF.autoSync(); } catch (e) {} }

  /* ---------- 读取 / 整理 / 保存 ---------- */
  function readRaw() {
    var v = null;
    try {
      /* 只有「真的在浏览考点树」（从侧栏点进考点文件夹）才用考点树；
         首页 / 管理器默认永远读真实题库树 */
      if (tagModeNow() && !tagViewOn() && window.SCM && SCM.plainCats) v = SCM.plainCats();
      else v = (window.SCM && SCM.cats) ? SCM.cats() : JSON.parse(localStorage.getItem(CAT_KEY));
    } catch (e) { v = null; }
    if (!Array.isArray(v)) return [];
    return v.filter(function (c) { return c && typeof c === 'object'; }).map(function (c, i) {
      return {
        id: String(c.id || ('cat-' + (i + 1))),
        title: String(c.title == null ? '未命名分类' : c.title),
        parent: (c.parent == null || c.parent === '' || c.parent === 'root') ? null : String(c.parent),
        order: (c.order == null ? i : +c.order || 0),
        /* 第 13 条：目录也要记建目录时间，「最近添加」才能跟题库一起排（以前这里一读就把它丢了） */
        createdAt: +c.createdAt || +c.ts || +c.upd || 0
      };
    });
  }

  /* 整理：去重 id、父节点必须存在、断开环形引用（父指向自己的后代） */
  function normalize() {
    var seen = {}, i, c, changed = false;
    for (i = 0; i < CAT.length; i++) {
      c = CAT[i];
      if (seen[c.id]) { c.id = uid(); changed = true; }
      seen[c.id] = 1;
    }
    var byId = {};
    CAT.forEach(function (x) { byId[x.id] = x; });
    CAT.forEach(function (x) {
      if (x.parent && !byId[x.parent]) { x.parent = null; changed = true; }
      if (x.parent === x.id) { x.parent = null; changed = true; }
    });
    /* 从每个节点往上走，走超过 CAT.length 步说明成环，断在最上面那个节点 */
    CAT.forEach(function (x) {
      var p = x.parent, steps = 0;
      while (p && steps++ <= CAT.length) {
        if (p === x.id) { x.parent = null; changed = true; break; }
        p = byId[p] ? byId[p].parent : null;
      }
    });
    /* 没有父节点的兄弟顺序重排成 0,1,2…（留着大间隔也不影响） */
    return changed;
  }

  function compact() {
    var groups = {};
    CAT.forEach(function (c) { var k = c.parent || '__root__'; (groups[k] = groups[k] || []).push(c); });
    Object.keys(groups).forEach(function (k) {
      groups[k].sort(function (a, b) { return (a.order || 0) - (b.order || 0) || String(a.title).localeCompare(String(b.title), 'zh'); });
      groups[k].forEach(function (c, i) { c.order = i; });
    });
  }

  function ensure() {
    if (CAT) return CAT;
    CAT = readRaw();
    normalize();
    compact();
    return CAT;
  }

  function saveCats(opts) {
    opts = opts || {};
    /* 考点方案下这里是「真实题库树」的只读投影：改目录要切回普通方案，
       否则会把默认方案的树写进考点方案（以前就是这么互相污染的） */
    if (tagModeNow()) {
      T('当前是考点方案：这里只显示真实题库。要改目录，先在左上角切回普通方案。', 2600);
      return;
    }
    if (LOCK && !opts.force) return;
    LOCK = true;
    try {
      normalize(); compact();
      try {
        if (window.SCM && SCM.setCats) SCM.setCats(CAT);
        else localStorage.setItem(CAT_KEY, JSON.stringify(CAT));
      } catch (e) { T('分类没存下（浏览器存储满了）'); }
      writeBanksIfNeeded();
      if (typeof invalidateBanks === 'function') { /* 分类不参与题库缓存，这里不用清 */ }
      notifyFile();
    } finally { LOCK = false; }
    if (!opts.quiet) repaint();
  }

  /* 写回题库文件/本机文件时用：永远给「默认方案」的归属，免得在 B 方案里保存把默认方案污染掉 */
  function storedCat(b) {
    try {
      if (window.SCM && SCM.catForStore) {
        if (SCM.current && SCM.current() === SCM.DEF) return (b.cat == null ? null : b.cat);
        var c = SCM.catForStore(b.id);
        return c ? c : null;
      }
    } catch (e) {}
    return b.cat == null ? null : b.cat;
  }
  function writeBanksIfNeeded() {
    try {
      if (typeof LOCAL === 'undefined' || typeof writeLS !== 'function') return;
      var multi = false;
      try { multi = !!(window.SCM && SCM.current && SCM.current() !== SCM.DEF); } catch (e) {}
      if (multi) {
        var copy = LOCAL.map(function (x) {
          var o = {}, k;
          for (k in x) { if (Object.prototype.hasOwnProperty.call(x, k)) o[k] = x[k]; }
          o.cat = storedCat(x);
          return o;
        });
        writeLS('qbank.local.v2', copy);
      } else writeLS('qbank.local.v2', LOCAL);
    } catch (e) {}
  }

  /* ---------- 树查询 ---------- */
  function byId(id) { ensure(); return CAT.find(function (c) { return c.id === id; }) || null; }
  function kids(pid) {
    ensure();
    var p = pid == null ? null : pid;
    return CAT.filter(function (c) { return (c.parent || null) === p; })
      .sort(function (a, b) { return (a.order || 0) - (b.order || 0) || String(a.title).localeCompare(String(b.title), 'zh'); });
  }
  function pathOf(id) {
    ensure();
    var out = [], seen = {}, cur = id, steps = 0;
    while (cur && steps++ < 200) {
      var c = byId(cur);
      if (!c || seen[c.id]) break;
      seen[c.id] = 1;
      out.unshift(c);
      cur = c.parent || null;
    }
    return out;
  }
  function descIds(id) {
    ensure();
    if (!id) return CAT.map(function (c) { return c.id; });
    var out = [], stack = [id];
    while (stack.length) {
      var cur = stack.pop();
      kids(cur).forEach(function (k) { out.push(k.id); stack.push(k.id); });
    }
    return out;
  }
  /* bank 是否在目录 id 下（id 为 null = 根目录：只算直接放在根目录的） */
  function inDir(b, id) { return (b.cat || null) === (id || null); }
  function isTagDir(id) { return String(id || '').indexOf('tgcat:') === 0; }
  function dirBanks(id) {
    /* 「按小标签分」的方案：文件夹里直接是题目（web653），不再是一个个题集 */
    if (String(id || '').indexOf('tgcat:') === 0 && window.SCM && SCM.tagQList) {
      try { return SCM.tagQList(id) || []; } catch (e) { return []; }
    }
    return bankList().filter(function (b) { return inDir(b, id); });
  }

  /* 搜索：词里含分隔符就按「目录/子目录/题库名」逐段匹配 */
  function matchSegs(str, segs) {
    var s = String(str).toLowerCase(), i = 0;
    for (var k = 0; k < segs.length; k++) {
      var p = s.indexOf(segs[k], i);
      if (p < 0) return false;
      i = p + segs[k].length;
    }
    return true;
  }
  function catMatches(c, segs, deep) {
    if (matchSegs(TITLE(c), segs)) return true;
    if (!deep) return false;
    function any(list) {
      for (var i = 0; i < list.length; i++) {
        if (matchSegs(TITLE(list[i]), segs)) return true;
        if (any(kids(list[i].id))) return true;
      }
      return false;
    }
    return any(kids(c.id));
  }
  function searchAll(segs) {
    ensure();
    var out = { cats: [], banks: [] };
    CAT.forEach(function (c) { if (catMatches(c, segs, false)) out.cats.push(c); });
    bankList().forEach(function (b) {
      var node = b.cat ? byId(b.cat) : null;
      var crumb = pathOf(node ? node.id : null).map(TITLE).join(' ');
      if (matchSegs(b.title, segs) || matchSegs(crumb + ' ' + b.title, segs)) out.banks.push(b);
    });
    out.cats.sort(function (a, b) { return TITLE(a).localeCompare(TITLE(b), 'zh'); });
    out.banks.sort(function (a, b) { return String(a.title).localeCompare(String(b.title), 'zh'); });
    return out;
  }

  /* ---------- 目录里的题库统计（含子目录汇总） ---------- */
  function statAcc(a) {
    /* m32044：正确率按累计作答算 =（累计作答 − 累计答错）÷ 累计作答，与错题本「总正确率」同一口径 */
    a.acc = a.tries ? Math.round((a.tries - a.wrong) * 100 / a.tries) : (a.done ? Math.round(a.ok / a.done * 100) : 0);
    return a;
  }
  function bankStat(b) {
    var n = b.questions.length, done = 0, ok = 0, wr = 0, tries = 0, wrong = 0;
    b.questions.forEach(function (q) {
      var k = kOf(b, q), a = ANS[k];
      if (a && !a.redo) { done++; if (a.ok) ok++; tries += (+a.tries || 0); wrong += (+a.wrong || 0); }
      if (a && (a.wrong || 0) > 0 && !a.fixed) wr++;
    });
    return { n: n, done: done, ok: ok, wr: wr, pct: n ? done / n * 100 : 0,
      tries: tries, wrong: wrong, acc: tries ? Math.round((tries - wrong) / tries * 100) : 0 };
  }
  /* 考点目录：题数 / 已答走索引，不造题目行（web656 性能） */
  function tagSubStat(cid) {
    var acc = { banks: 0, q: 0, done: 0, ok: 0, wr: 0, cats: 0, tries: 0, wrong: 0 };
    function walk(id) {
      kids(id).forEach(function (k) {
        acc.cats++;
        if (isTagDir(k.id)) {
          var s0 = tagStat(k.id);
          acc.q += s0.n; acc.done += s0.done;
        } else {
          dirBanks(k.id).forEach(function (b) {
            var s1 = bankStat(b);
            acc.banks++; acc.q += s1.n; acc.done += s1.done; acc.ok += s1.ok; acc.wr += s1.wr;
            acc.tries += s1.tries; acc.wrong += s1.wrong;
          });
        }
        walk(k.id);
      });
    }
    try {
      var s = tagStat(cid);
      acc.q += s.n; acc.done += s.done;
      walk(cid);
      acc.banks = 0;
      return statAcc(acc);
    } catch (e) { return statAcc(acc); }
  }
  function tagStat(cid) {
    try { if (window.SCM && SCM.tagStatOf) return SCM.tagStatOf(cid) || { n: 0, done: 0 }; } catch (e) {}
    return { n: 0, done: 0 };
  }

  function subStat(cid) {
    if (isTagDir(cid)) { var t0 = tagSubStat(cid); return t0; }
    var acc = { banks: 0, q: 0, done: 0, ok: 0, wr: 0, cats: 0, tries: 0, wrong: 0 };
    function walk(id) {
      kids(id).forEach(function (k) {
        acc.cats++;
        dirBanks(k.id).forEach(function (b) {
          var s = bankStat(b);
          acc.banks++; acc.q += s.n; acc.done += s.done; acc.ok += s.ok; acc.wr += s.wr;
          acc.tries += s.tries; acc.wrong += s.wrong;
        });
        walk(k.id);
      });
    }
    walk(cid);
    /* 直属题库也一起算进来，卡片上显示的是「这个目录里的全部题」 */
    dirBanks(cid).forEach(function (b) {
      var s = bankStat(b);
      acc.banks++; acc.q += s.n; acc.done += s.done; acc.ok += s.ok; acc.wr += s.wr;
      acc.tries += s.tries; acc.wrong += s.wrong;
    });
    if (isTagDir(cid)) acc.banks = 0;   /* 标签目录里装的是题目，不是题库 */
    return statAcc(acc);
  }

  /* ---------- 改数据 ---------- */
  function createCat(parent, title, order) {
    ensure();
    var id = uid('cat');
    CAT.push({ id: id, title: (title || '新分类').trim() || '新分类', parent: parent || null, order: (order == null ? 1e6 : order), createdAt: Date.now() });
    return id;
  }
  function renameCat(id, title) {
    var c = byId(id); if (!c) return;
    c.title = String(title || '').trim() || c.title;
  }
  /* 从题库文件 / 全部数据备份里带入分类：同 id 就地更新，新 id 追加。
     不能简单地「已存在就跳过」——那样同一个分类会在树里出现两次。
     drops：云端记下的「这个目录被删过」的时间戳表。删目录必须留墓碑，
     否则同步一拉、云端那份还在，删掉的文件夹下次刷新就复活了（题库同款问题）。 */
  function importCats(rows, drops) {
    ensure();
    var seen = {}, added = 0, upd = 0, removed = 0;
    /* 本地导入（题库文件 / 备份）：用户主动带进来的目录，先清旧墓碑，允许它回来
       —— 必须在读 catDrops() 之前清，否则下面 drop 里还留着它，反而被挡住 */
    if (!drops && rows && rows.length) {
      rows.forEach(function (c) { if (c && c.id) catDropClear(c.id); });
    }
    /* 本机删过的也认（云端可能还没带上 catsDrop，比如另一台设备还是旧版） */
    var drop = Object.assign({}, catDrops(), drops || {});
    /* 云端删掉的目录，本机也删（子目录交给下面的孤儿处理） */
    if (Object.keys(drop).length) {
      var before = CAT.length;
      CAT = CAT.filter(function (c) { return !drop[c.id]; });
      removed = before - CAT.length;
      if (CUR && drop[CUR]) CUR = null;
    }
    CAT.forEach(function (c) { seen[c.id] = 1; });
    (rows || []).forEach(function (c) {
      if (!c || !c.id) return;
      c = { id: String(c.id), title: String(c.title || '未命名分类'), parent: (c.parent == null ? null : String(c.parent)), order: (c.order == null ? 999 : (+c.order || 0)) };
      if (drop[c.id]) { delete seen[c.id]; return; }        /* 删过的别再补回来 */
      if (!seen[c.id]) { CAT.push(c); seen[c.id] = 1; added++; return; }
      var t = CAT.filter(function (x) { return x.id === c.id; })[0];
      if (t) { t.title = c.title; t.parent = c.parent; t.order = c.order; upd++; }
    });
    /* 父目录不存在（文件里少带了）就挂到顶层，别让分类变成看不见的孤儿 */
    CAT.forEach(function (c) { if (c.parent && !CAT.some(function (x) { return x.id === c.parent; })) c.parent = null; });
    if (added || upd || removed) { saveCats(); }
    return { added: added, updated: upd, removed: removed };
  }
  function isDesc(rootId, id) { return rootId === id || descIds(rootId).indexOf(id) >= 0; }
  function moveCat(id, newParent, beforeId) {
    var c = byId(id); if (!c) return false;
    if (newParent && !byId(newParent)) return false;
    if (isDesc(id, newParent)) return false;      // 不能把目录塞进自己的子目录
    c.parent = newParent || null;
    placeNear(c, beforeId);
    return true;
  }
  /* 把 node 排到 beforeId 前面（beforeId 为空 = 排到最后） */
  function placeNear(node, beforeId) {
    var sibs = kids(node.parent).filter(function (x) { return x.id !== node.id; });
    if (!beforeId) {
      var last = sibs[sibs.length - 1];
      node.order = last ? (last.order || 0) + 1 : 0;
      return;
    }
    var idx = sibs.findIndex(function (x) { return x.id === beforeId; });
    if (idx < 0) { node.order = (sibs.length ? (sibs[sibs.length - 1].order || 0) + 1 : 0); return; }
    var after = sibs[idx], prev = idx > 0 ? sibs[idx - 1] : null;
    if (!prev) node.order = (after.order || 0) - 1;
    else node.order = ((prev.order || 0) + (after.order || 0)) / 2;
  }
  /* 原始对象 vs 规范化副本：allBanks()/bankById() 返回的是 normalizeBank() 造的
     新对象（缓存 _bankCache 里），改它不会写回 localStorage。
     分类和排序必须改 LOCAL 里的那一份，否则刷新就「重置」了。 */
  function toLocal(id) {
    if (typeof LOCAL === 'undefined' || !Array.isArray(LOCAL)) return null;
    return LOCAL.filter(function (x) { return x.id === id; })[0] || null;
  }
  /* 内置题库的原始对象在 window.__BANKS__ 里，改副本同样不会生效 */
  function toRaw(id) {
    var raw = toLocal(id);
    if (raw) return raw;
    try {
      var BI = window.__BANKS__;
      if (Array.isArray(BI)) return BI.filter(function (x) { return x && x.id === id; })[0] || null;
    } catch (e) {}
    return null;
  }
  function syncBankToLocal(id) {
    var raw = toLocal(id);
    if (!raw) return false;
    var b = bankOf(id);
    if (b) {
      raw.cat = storedCat(b);
      if (b.ord == null) delete raw.ord; else raw.ord = b.ord;
    }
    try { if (typeof writeLS === 'function') writeLS('qbank.local.v2', LOCAL); } catch (e) {}
    notifyFile();
    return true;
  }
  function moveBank(id, dir, beforeId) {
    var b = bankOf(id); if (!b || b.paper) return false;
    try { if (window.SCM && SCM.setCatOf) SCM.setCatOf(id, dir || ''); } catch (e) {}
    b.cat = dir || null;
    var sibs = dirBanks(dir).filter(function (x) { return x.id !== id; });
    if (!beforeId) {
      var last = sibs[sibs.length - 1];
      b.ord = last ? (+last.ord || 0) + 1 : 0;
    } else {
      var idx = sibs.findIndex(function (x) { return x.id === beforeId; });
      var after = idx >= 0 ? sibs[idx] : null;
      b.ord = after ? ((idx > 0 ? (+sibs[idx - 1].ord || 0) : (after.ord || 0) - 1) + (after.ord || 0)) / 2 : (sibs.length ? (+sibs[sibs.length - 1].ord || 0) + 1 : 0);
    }
    syncBankToLocal(id);          // 立刻写回原始题库对象，刷新后位置还在
    var raw = toRaw(id);          // 内置题库不在 LOCAL 里，得改 __BANKS__ 里的那一份
    if (raw) {
      raw.cat = storedCat(b);
      if (b.ord == null) delete raw.ord; else raw.ord = b.ord;
    }
    return true;
  }

  /* ---------- 批量管理：一次处理多个题库（移动 / 删除 / 导出） ----------
     打开后首页的题库卡片变成可多选，底部出现一条固定的操作条；
     目录卡片照常点进去，多一个「选中本目录题库」的按钮，可以整目录勾选。 */
  function batOn() { return !!BATCH; }
  function batSel(id) { return !!(BATCH && BATCH.sel[id]); }
  function chatSelOn() { return !!CHAT_SEL; }
  function chatSelB(id) { return !!(CHAT_SEL && CHAT_SEL.banks[id]); }
  function chatSelC(id) { return !!(CHAT_SEL && CHAT_SEL.cats[id]); }
  function chatSelCount() { return CHAT_SEL ? (Object.keys(CHAT_SEL.banks).length + Object.keys(CHAT_SEL.cats).length) : 0; }
  function batCount() { return BATCH ? Object.keys(BATCH.sel).length : 0; }
  function batBanks() {
    if (!BATCH) return [];
    return Object.keys(BATCH.sel).map(function (id) { return bankOf(id); })
      .filter(function (b) { return b && !b.paper; });
  }
  function batToggle(id) {
    if (!BATCH || !id) return;
    if (BATCH.sel[id]) delete BATCH.sel[id]; else BATCH.sel[id] = 1;
  }
  /* 7.5 目录也进批量：框选 / 全选 / 反选都能选到目录。
     批量模式下【单击目录 = 选中，双击 = 进去】（跟资源管理器一个规矩）——
     这样既能有单个目录的选中入口，又不会把「进目录接着选」这条路由堵死。 */
  function batSelC(id) { return !!(BATCH && BATCH.cat && BATCH.cat[id]); }
  function batToggleC(id) {
    if (!BATCH || !id) return;
    if (!BATCH.cat) BATCH.cat = {};
    if (BATCH.cat[id]) delete BATCH.cat[id]; else BATCH.cat[id] = 1;
  }
  function batCatCount() { return (BATCH && BATCH.cat) ? Object.keys(BATCH.cat).length : 0; }
  function batCatList() {
    if (!BATCH || !BATCH.cat) return [];
    return Object.keys(BATCH.cat).map(function (id) { return byId(id); }).filter(function (c) { return !!c; });
  }
  function visibleCats() {
    if (QUERY.trim()) {
      var segs = QUERY.toLowerCase().split(/[\/\s>›→]+/).filter(function (s) { return s; });
      var r = searchAll(segs.length ? segs : [QUERY.toLowerCase()]);
      return r.cats || [];
    }
    return kids(CUR);
  }
  function batStat() {
    var bs = batBanks(), q = 0, builtin = 0, local = 0;
    bs.forEach(function (b) { q += b.questions.length; if (b.source === 'local') local++; else builtin++; });
    return { n: bs.length, q: q, local: local, builtin: builtin };
  }
  /* 当前页面上「看得见」的题库：搜索时是搜索结果，否则是当前目录里的 */
  function visibleBanks() {
    if (QUERY.trim()) {
      var segs = QUERY.toLowerCase().split(/[\/\s>›→]+/).filter(function (s) { return s; });
      var r = searchAll(segs.length ? segs : [QUERY.toLowerCase()]);
      return r.banks.filter(function (b) { return !b.paper; });
    }
    return dirBanks(CUR).filter(function (b) { return !b.paper; });
  }
  function batchBarHtml() {
    if (!BATCH) return '';
    var s = batStat(), vis = visibleBanks().length;
    return '<div class="nb-bspace"></div>'
      + '<div class="nb-bbatch" id="nbBatchBar">'
      + '<div class="bb-txt">已选 <b>' + s.n + '</b> 个题库' + (batCatCount() ? ' · <b>' + batCatCount() + '</b> 个目录' : '') + ' · 共 ' + s.q + ' 题'
      + '<span class="small muted">点条目勾选；双击目录进入' + (s.builtin ? '；内置题库 ' + s.builtin + ' 个不能删除' : '') + '</span></div>'
      + '<div class="bb-btns">'
      + '<button class="btn small" data-act="bAll">全选本页（' + vis + '）</button>'
      + '<button class="btn small" data-act="bInv">反选</button>'
      + '<button class="btn small" data-act="bMove">移动到…</button>'
      + '<button class="btn small danger" data-act="bDel">删除</button>'
      + '<button class="btn small" data-act="bExport">导出</button>'
      + '<button class="btn small primary" data-act="batchExit">退出批量</button>'
      + '</div></div>';
  }
  /* 批量勾选：原地切类 + 只刷新底部计数，不整页重绘（点一下不会闪） */
  function batchRowPaint(row, kind, id) {
    var on = kind === 'cat' ? batSelC(id) : batSel(id);
    if (row) {
      row.classList.toggle('nb-on', on);
      var box = row.querySelector('.nb-box');
      if (box) box.classList.toggle('on', on);
    }
    var bar = document.getElementById('nbBatchBar');
    if (!bar) return;
    var s = batStat();
    var tx = bar.querySelector('.bb-txt');
    if (tx) tx.innerHTML = '已选 <b>' + s.n + '</b> 个题库' + (batCatCount() ? ' · <b>' + batCatCount() + '</b> 个目录' : '') + ' · 共 ' + s.q + ' 题'
      + '<span class="small muted">点条目勾选；双击目录进入' + (s.builtin ? '；内置题库 ' + s.builtin + ' 个不能删除' : '') + '</span>';
    var all = bar.querySelector('[data-act="bAll"]');
    if (all) all.textContent = '全选本页（' + visibleBanks().length + '）';
  }

  /* ---------- 面包屑 / 返回上一级 ---------- */
  function crumbHtml() {
    var p = pathOf(CUR);
    var parts = ['<a class="nb-crumb" data-crumb="" href="#/">🏠 全部题库</a>'];
    p.forEach(function (c, i) {
      var last = i === p.length - 1;
      parts.push('<span class="nb-sep">›</span>');
      parts.push('<a class="nb-crumb' + (last ? ' on' : '') + '" data-crumb="' + E(c.id) + '" href="#/">' + E(TITLE(c)) + '</a>');
    });
    return parts.join('');
  }

  /* ---------- 渲染 ---------- */
  var ICON_FOLDER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z"/></svg>';
  var ICON_BANK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 2h9l5 5v15H6z" opacity=".35"/><path d="M14 2v6h6"/></svg>';

  function catCardHtml(c, inSearch) {
    var s = subStat(c.id);
    var sub = kids(c.id);
    var crumb = inSearch ? pathOf(c.id).slice(0, -1).map(TITLE).join(' › ') : '';
    return '<div class="nb-card nb-dir" data-cat="' + E(c.id) + '" draggable="true" title="双击或点名称进入：' + E(TITLE(c)) + '">'
      + '<span class="nb-ic">' + ICON_FOLDER + '</span>'
      + '<div class="nb-info">'
      + '<div class="nb-name">' + E(TITLE(c))
      + (sub.length ? '<span class="pill">' + sub.length + ' 个子目录</span>' : '')
      + '</div>'
      + '<div class="nb-meta">'
      + (crumb ? '在 ' + E(crumb) + '　·　' : '')
      + s.banks + ' 个题库　' + s.q + ' 题　已答 ' + s.done
      + (s.wr ? '　<span class="warn">错题 ' + s.wr + '</span>' : '')
      + (s.done ? '　正确率 ' + s.acc + '%' : '')
      + '</div>'
      + '<div class="prog"><i style="width:' + (s.q ? (s.done / s.q * 100).toFixed(1) : 0) + '%"></i></div>'
      + '</div>'
      + '<div class="nb-acts">'
      + '<button class="btn tiny" data-act="open" data-id="' + E(c.id) + '">打开</button>'
      + (batOn() ? '<button class="btn tiny" data-act="batchDir" data-id="' + E(c.id) + '">选中本目录题库</button>' : '')
      + '<button class="btn tiny" data-act="menu" data-id="' + E(c.id) + '">⋯</button>'
      + '</div></div>';
  }

  function bankCardHtml(b, inSearch) {
    var s = bankStat(b);
    var crumb = inSearch ? pathOf(b.cat || null).map(TITLE).join(' › ') : '';
    var pick = batOn(), on = (pick && batSel(b.id)) || chatSelB(b.id);
    return '<div class="nb-card nb-bank' + (on ? ' nb-on' : '') + '" data-bank="' + E(b.id) + '" draggable="true">'
      + ((pick || chatSelOn()) ? '<span class="nb-box' + (on ? ' on' : '') + '" aria-hidden="true"></span>' : '')
      + '<span class="nb-ic">' + ICON_BANK + '</span>'
      + '<div class="nb-info">'
      + '<div class="nb-name">' + E(b.title)
      + (b.source === 'local' ? '<span class="pill local">自建</span>' : '<span class="pill">内置</span>')
      + '</div>'
      + '<div class="nb-meta">'
      + (crumb ? '在 ' + E(crumb) + '　·　' : '')
      + (b.subtitle ? E(b.subtitle) + '　' : '')
      + doneRingHtml(b, s) + '已做 <b class="nb-dn">' + s.done + '/' + b.questions.length + '</b>'
      + (b.questions.length - s.done > 0 ? ' <i class="nb-left">差 ' + (b.questions.length - s.done) + '</i>' : '')
      + (s.wr ? '　<span class="warn">错题 ' + s.wr + '</span>' : '')
      + '　正确率 ' + s.acc + '%'
      + '</div>'
      + '<div class="prog"><i style="width:' + s.pct.toFixed(1) + '%"></i></div>'
      + '</div>'
      + '<div class="nb-acts">'
      + (pick
        ? '<span class="small muted">' + (on ? '✔ 已选中，再点一下取消' : '点这张卡片选中它') + '</span>'
        : ('<button class="btn tiny primary" data-act="start" data-id="' + E(b.id) + '">' + (s.done ? '继续' : '开始') + '</button>'
          + '<button class="btn tiny" data-act="wrong" data-id="' + E(b.id) + '">错题 ' + s.wr + '</button>'
          + '<button class="btn tiny" data-act="rand" data-id="' + E(b.id) + '">随机 30</button>'
          + '<button class="btn tiny" data-act="move" data-id="' + E(b.id) + '">移动</button>'
          + '<button class="btn tiny" data-act="more" data-id="' + E(b.id) + '">⋯</button>'))
      + '</div></div>';
  }

  /* ---------- 相似度找题库（默认关） ----------
     只把题库名称 / 副标题 / 目录 / 题数发给当前 AI 服务，不发题干。
     返回最多 6 个 id，校验 id 必须真的存在，防止模型编造。 */
  function aiActive() { return AI_STATE.on && String(QUERY || '').trim().length >= 2; }
  function aiBoxHtml() { return aiActive() ? '<div id="aiFuzzyBox" class="ai-fuzzy"></div>' : ''; }
  function aiSaveState() {
    try { if (typeof writeLS === 'function') writeLS(BANK_AI_KEY, { on: !!AI_STATE.on }); } catch (e) {}
  }
  function aiAbort() {
    AI_SEQ++;
    if (AI_ABORT) { try { AI_ABORT.abort(); } catch (e) {} AI_ABORT = null; }
    AI_RUN_Q = '';
  }
  function aiSignature() {
    return bankList().map(function (b) { return (b.id || '') + '\u0001' + (b.title || '') + '\u0001' + (b.cat || ''); }).join('\u0002');
  }
  function aiSchedule(q, delay) {
    clearTimeout(AI_TIMER); AI_TIMER = 0;
    q = String(q || '').trim();
    if (!aiActive() || q.length < 2) { aiAbort(); return; }
    if (AI_RUN_Q && AI_RUN_Q !== q) aiAbort();
    AI_TIMER = setTimeout(function () { AI_TIMER = 0; aiRun(q); }, delay == null ? 900 : delay);
  }
  function aiCatalog() {
    var all = bankList().filter(function (b) { return b && b.id && !b.paper; });
    var byId = {}, lines = [], chars = 0, truncated = false;
    all.forEach(function (b) { byId[String(b.id)] = b; });
    for (var i = 0; i < all.length; i++) {
      var b = all[i];
      var path = pathOf(b.cat || null).map(TITLE).join(' / ');
      var line = (i + 1) + '. id=' + b.id + ' | ' + b.title
        + (b.subtitle ? '（' + b.subtitle + '）' : '')
        + ' | ' + (path || '根目录') + ' | ' + ((b.questions && b.questions.length) || 0) + ' 题';
      if (chars + line.length > 14000) { truncated = true; break; }
      lines.push(line); chars += line.length + 1;
    }
    return { total: all.length, text: lines.join('\n'), truncated: truncated, byId: byId };
  }
  function aiParse(text) {
    var s = String(text || '').trim();
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    var a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a >= 0 && b > a) s = s.slice(a, b + 1);
    var j = null;
    try { j = JSON.parse(s); } catch (e) { return []; }
    var arr = (j && Array.isArray(j.matches)) ? j.matches : (Array.isArray(j) ? j : []);
    var out = [], seen = {};
    arr.forEach(function (x) {
      var id = (typeof x === 'string') ? x : (x && (x.id != null ? x.id : (x.bankId != null ? x.bankId : '')));
      id = String(id || '').trim();
      if (!id || seen[id]) return;
      seen[id] = 1;
      out.push({ id: id, reason: String((x && (x.reason || x.why)) || '').slice(0, 80) });
    });
    return out;
  }
  function aiPaintLoading(q) {
    var box = document.getElementById('aiFuzzyBox');
    if (!box) return;
    box.classList.remove('idle');
    box.innerHTML = '<div class="ai-fuzzy-head"><span class="ai-fuzzy-title">✨ 相似度匹配</span>'
      + '<span class="small muted">正在按「' + E(q) + '」算相似度…</span></div>'
      + '<div class="card ai-fuzzy-card"><span class="ai-spin" aria-hidden="true">✦</span> 问 AI 中，通常几秒；不想等可以继续改关键词。</div>';
  }
  function aiBindRows(box) {
    box.querySelectorAll('[data-ai-bank]').forEach(function (row) {
      var go = function (e) {
        if (e) { e.preventDefault(); e.stopPropagation(); }
        var id = row.getAttribute('data-ai-bank');
        if (!id) return;
        QUERY = '';
        startBankWrapped(id);
      };
      row.onclick = go;
      row.onkeydown = function (e) { if (e.target !== row) return; if (e.key === 'Enter' || e.key === ' ') go(e); };
      row.querySelectorAll('button').forEach(function (btn) {
        btn.onclick = function (e) { e.preventDefault(); e.stopPropagation(); go(); };
      });
    });
  }
  function aiPaintMatches(q, data) {
    var box = document.getElementById('aiFuzzyBox');
    if (!box) return;
    box.classList.remove('idle');
    var ms = (data && data.matches) || [];
    var head = '<div class="ai-fuzzy-head"><span class="ai-fuzzy-title">✨ 相似度匹配</span>'
      + '<span class="small muted">' + (ms.length ? ms.length + ' 个可能 · 点一下开始' : '没找到相近的题库') + '</span></div>';
    if (!ms.length) {
      box.innerHTML = head
        + '<div class="card ai-fuzzy-card small muted">没有相似度够高的题库。试试写科目 / 考点 / 题库名的一部分，比如「呼吸系统」。</div>';
      return;
    }
    var rows = ms.map(function (m) {
      var b = m.bank;
      if (!b) return '';
      var path = pathOf(b.cat || null).map(TITLE).join(' › ');
      var st = bankStat(b);
      return '<div class="ai-hit" data-ai-bank="' + E(b.id) + '" role="button" tabindex="0">'
        + '<span class="nb-lic">' + ICON_BANK + '</span>'
        + '<div class="ai-hit-main">'
        + '<div class="ai-hit-name">' + E(b.title)
        + ' <span class="pill ' + (b.source === 'local' ? 'local' : '') + '">' + (b.source === 'local' ? '自建' : '内置') + '</span></div>'
        + '<div class="ai-hit-meta">' + (path ? E(path) + ' · ' : '') + b.questions.length + ' 题 · 已答 ' + st.done + ' · 正确率 ' + st.acc + '%</div>'
        + (m.reason ? '<div class="ai-hit-why">相似度：' + E(m.reason) + '</div>' : '')
        + '</div>'
        + '<button type="button" class="btn tiny primary ai-hit-go">开始</button>'
        + '</div>';
    }).join('');
    box.innerHTML = head + '<div class="ai-fuzzy-list">' + rows + '</div>';
    aiBindRows(box);
  }
  function aiPaintError(q, info) {
    var box = document.getElementById('aiFuzzyBox');
    if (!box) return;
    box.classList.remove('idle');
    if (typeof info === 'string') info = { msg: info, hint: '' };
    info = info || { msg: '出错', hint: '' };
    var msg = String(info.msg || '出错').slice(0, 180);
    var hint = String(info.hint || '').slice(0, 300);
    box.innerHTML = '<div class="ai-fuzzy-head"><span class="ai-fuzzy-title">✨ 相似度匹配</span>'
      + '<span class="small muted">没成功</span></div>'
      + '<div class="card ai-fuzzy-card"><div><b>相似度查找失败：</b>' + E(msg) + '</div>'
      + (hint ? '<div class="small muted" style="margin-top:4px">' + E(hint) + '</div>' : '')
      + '<div class="tools" style="margin-top:8px"><button type="button" class="btn tiny" id="aiRetry">重试</button>'
      + '<span class="small muted">相似度是本地算的，跟 AI 设置无关</span></div></div>';
    var retry = box.querySelector('#aiRetry');
    if (retry) retry.onclick = function () { delete AI_CACHE[q]; aiSchedule(q, 0); };
  }
  /* 相似度找题库：只按题库名 / 副标题 / 目录路径与查询的字面相似度排（不调用 AI、不扩展词） */
  async function aiRun(q) {
    q = String(q || '').trim();
    if (!aiActive() || q.length < 2) return;
    var cat = aiCatalog();
    if (!cat.total) { aiPaintError(q, { msg: '还没有题库', hint: '先新建 / 导入一个题库，再来找。' }); return; }
    if (!window.QSIM) { aiPaintError(q, { msg: '相似度模块没加载', hint: '刷新一下页面再试。' }); return; }
    var scored = [];
    bankList().forEach(function (b) {
      if (!b || !b.id || b.paper) return;
      var path = pathOf(b.cat || null).map(TITLE).join(' / ');
      var hay = String(b.title || '') + ' ' + String(b.subtitle || '') + ' ' + path;
      var sc = QSIM.score(q, hay);
      if (sc >= 0.45) scored.push({ bank: b, sc: sc, reason: '' });
    });
    scored.sort(function (a, b) { return b.sc - a.sc; });
    var matches = scored.slice(0, 12).map(function (x) { return { bank: x.bank, reason: '' }; });
    AI_CACHE[q] = { matches: matches, ts: Date.now() };
    aiPaintMatches(q, AI_CACHE[q]);
  }
  function aiAfterRender() {
    if (!aiActive()) return;
    var box = document.getElementById('aiFuzzyBox');
    if (!box) return;
    var q = String(QUERY || '').trim();
    var sig = aiSignature();
    if (sig !== AI_SIG) { AI_SIG = sig; AI_CACHE = {}; }
    var c = AI_CACHE[q];
    if (c) { if (c.error) aiPaintError(q, c.error); else aiPaintMatches(q, c); return; }
    if (AI_RUN_Q === q) { aiPaintLoading(q); return; }
    /* 不自动发请求：省 token。只在用户按回车 / 点重试时才真的问 AI。 */
    box.classList.add('idle');
    box.innerHTML = '<div class="ai-fuzzy-head"><span class="ai-fuzzy-title">✨ 相似度</span>'
      + '<span class="small muted">输入关键词后按回车：按题库名 / 目录的字面相似度找</span></div>';
  }
  function aiToggle() {
    AI_STATE.on = !AI_STATE.on;
    aiSaveState();
    clearTimeout(AI_TIMER); AI_TIMER = 0;
    aiAbort();
    if (!AI_STATE.on) AI_CACHE = {};
    var q = String(QUERY || '').trim();
    repaint();
    if (AI_STATE.on) {
      T('相似度搜索已开：按题库名 / 目录的字面相似度找，不扩展词、不调用 AI', 2400);
      setTimeout(function () {
        var s = document.getElementById('nbSearch');
        if (s) { try { s.focus(); s.setSelectionRange(s.value.length, s.value.length); } catch (e) {} }
      }, 30);
    } else {
      T('相似度搜索已关', 1600);
    }
  }

  function toolbarHtml() {
    return '<div class="nb-bar">'
      + '<input id="nbSearch" class="nb-search" type="search" placeholder="搜索题库" value="' + E(QUERY) + '">'
      + '<button type="button" class="btn nb-ai-btn' + (AI_STATE.on ? ' primary on' : '') + '" id="nbAi" aria-pressed="' + (AI_STATE.on ? 'true' : 'false') + '" title="'
      + (AI_STATE.on ? '相似度搜索已开 · 点一下关' : '相似度搜索：按题库名 / 目录的字面相似度匹配（不扩展词、不调用 AI）') + '">'
      + '<span aria-hidden="true">✨</span> 相似度</button>'
      + '</div>';
  }

  function emptyHint() {
    return '<div class="card"><div class="empty">'
      + '这个目录还是空的。<br>点「＋ 新建分类」建一个大目录 / 子目录，'
      + '或点「＋ 新建 / 导入题库」把题目放进来。<br>'
      + '<span class="small muted">也可以把题库 JSON 文件直接拖到网页上导入。</span>'
      + '</div></div>';
  }

  function toolsFoldHtml() {
    return '<details class="nb-toolsfold" id="nbToolsFold"' + (TOOLS_OPEN ? ' open' : '') + '>'
      + '<summary>题库工具</summary>'
      + '<div class="nb-tools-body">'
      + toolbarHtml()
      + '<div class="nb-tools-actions">'
      + '<button class="btn" data-act="newcat">＋ 新建分类</button>'
      + (BATCH
        ? '<button class="btn primary" data-act="batchExit">退出批量（已选 ' + batCount() + '）</button>'
        : '<button class="btn" data-act="batch">批量管理题库</button>')
      + '</div></div></details>';
  }

  function homeHtml() {
    ensure();
    var bk = typeof baseBanks === 'function' ? baseBanks() : [];
    var papers = (typeof allBanks === 'function' ? allBanks() : bk).filter(function (b) { return b.paper; });
    var totalQ = 0, totalDone = 0, totalOk = 0, wrongN = 0, dueN = 0;
    bk.forEach(function (b) { b.questions.forEach(function (q) {
      totalQ++;
      var k = kOf(b, q), a = ANS[k];
      if (a && !a.redo) { totalDone++; if (a.ok) totalOk++; }
      if (a && (a.wrong || 0) > 0 && !a.fixed) wrongN++;
      if (typeof isDue === 'function' && isDue(k)) dueN++;
    }); });
    /* 口径对齐：角标（app.js 的 uiDueCount）与「今日复习」实际组出的题都用 isDueToday，
       这里必须用同一个数字，否则会出现「显示 45 题、点进去只有 33 题」。 */
    if (typeof window.__dueCount === 'function') dueN = window.__dueCount();
    var favN = Object.keys(FAV).filter(function (k) { return FAV[k]; }).length;
    var TODAY = typeof todayStats === 'function' ? todayStats() : { dNum: 0, dOk: 0, streak: 0, weekN: 0 };
    var srsCap = (typeof srsCfg === 'function') ? (+srsCfg().daily || 0) : 0;

    var last = typeof lastPos === 'function' ? lastPos() : null;
    var resumeHtml = '';
    if (last) {
      var lp = pathOf(last.bank.cat || null).map(TITLE).join(' › ');
      resumeHtml = '<div class="resume">'
        + '<div class="rinfo">'
        + '<div class="rtitle">' + E(last.bank.title) + (lp ? ' <span class="small muted">' + E(lp) + '</span>' : '') + '</div>'
        + '<div class="rmeta">已答 ' + last.done
        + ' · 正确率 ' + (last.done ? Math.round(last.ok / last.done * 100) : 0) + '%'
        + (last.ts ? ' · ' + fmtTime(last.ts) : '') + '</div>'
        + '<div class="prog"><i style="width:' + (last.n ? Math.round(last.done / last.n * 100) : 0) + '%"></i></div>'
        + '</div><button class="btn primary" id="toResume" data-act="resume">继续刷题</button></div>';
    }

    /* §8 视觉 v2 铺开：首页 Bento（继续刷题大卡 + 今日复习圆环 + 今天 + 热力图 + 快捷入口）。
       数字全来自已有数据（ANS / FAV / todayStats / heatStats），不新增存储；动作全用现有 data-act。 */
    var bentoHtml = '';
    (function () {
      var hmWeeks = Math.max(12, Math.min(53, Math.floor((document.documentElement.clientWidth - 80) / 17)));   /* 桌面铺满一整年（53 周），窄屏按宽度少一些 */
      var hm = (typeof heatStats === 'function') ? heatStats(hmWeeks) : { cells: [], total: 0, weeks: hmWeeks };
      var hmLabel = hmWeeks >= 50 ? '近一年' : (hmWeeks >= 24 ? '近半年' : '近 ' + hmWeeks + ' 周');
      var cap = (srsCap && dueN > srsCap) ? srsCap : dueN;
      var p = (TODAY.dNum + dueN) ? Math.round(TODAY.dNum / (TODAY.dNum + dueN) * 100) : 0;
      var dOf = function (ts) { var d = new Date(ts); return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日'; };
      var cells = hm.cells.map(function (c) {
        return '<i class="hm-c" data-l="' + c.l + '" title="' + dOf(c.ts) + ' · ' + c.n + ' 题"></i>';
      }).join('');
      var res = resumeHtml || ('<div class="resume"><div class="rinfo"><div class="rtitle">还没有题库</div>'
        + '<div class="rmeta">建一个自建题库，或者从文件 / 文件夹导入现有的</div></div>'
        + '<button class="btn primary" data-act="newbank">＋ 新建 / 导入题库</button></div>');
      bentoHtml = '<div class="vbento" id="secBento">'
        + '<div class="vb-card span2 vb-resume">' + res + '</div>'
        + (function () {
          /* m24643：每日复习卡——旁边加 ⋯ 更多操作（延后 7 天 / 停止 / 恢复），暂停或延后时给状态文案 */
          var muted = (typeof window.srsMuted === 'function') && window.srsMuted();
          var pausedOn = (typeof window.srsPauseOn === 'function') && window.srsPauseOn();
          var muteTx = (muted && typeof window.srsMutedText === 'function') ? window.srsMutedText() : '';
          var deferOn = (typeof window.srsDeferOn === 'function') && window.srsDeferOn();
          return '<div class="vb-card vb-ring' + (muted ? ' muted' : '') + '">'
            + '<div class="vb-ring-t">每日复习</div>'
            + '<div class="ring-wrap">'
            + '<svg class="ring" viewBox="0 0 44 44" aria-hidden="true">'
            + '<circle class="rg-bg" cx="22" cy="22" r="18"></circle>'
            + '<circle class="rg-fg" cx="22" cy="22" r="18" style="--p:' + p + '"></circle>'
            + '</svg>'
            + '<div class="vb-ring-n"><b>' + dueN + '</b><span>' + (muted ? '已暂停' : '待复习') + '</span></div>'
            + '</div>'
            + '<div class="ring-acts">'
            + '<button class="btn small' + (dueN ? ' primary' : '') + '" data-act="review"' + (dueN ? ' data-n="' + cap + '"' : ' data-n="0"') + '>开始复习</button>'
            + '<button class="btn small ring-more" data-act="srsmenu" title="每日复习：更多操作" aria-label="每日复习更多操作" aria-haspopup="true">⋯</button>'
            + '</div>'
            + '<div class="ring-menu" id="srsMenu" hidden>'
            + '<div class="ring-pane" id="srsMenuMain">'
            + '<button class="btn small" data-act="srsdefer-open">延后复习…</button>'
            + '<button class="btn small" data-act="srspause">' + (pausedOn ? '恢复每日复习' : '停止每日复习') + '</button>'
            + '</div>'
            + '<div class="ring-pane" id="srsMenuDays" hidden>'
            + '<div class="ring-menu-t">延后几天再复习？</div>'
            + (deferOn ? '<div class="ring-menu-cur">' + E(muteTx) + '</div>' : '')
            + '<div class="ring-days">'
            + [1, 3, 7, 14, 30].map(function (d) { return '<button class="btn tiny" data-act="srsdefer" data-d="' + d + '">' + d + ' 天</button>'; }).join('')
            + '</div>'
            + (deferOn ? '<button class="btn small ring-cancel" data-act="srsdefer-cancel" title="取消延后，恢复原来的复习排期">取消延后</button>' : '')
            + '<button class="btn tiny ring-back" data-act="srsdefer-back">‹ 返回</button>'
            + '</div>'
            + '</div>'
            + (muteTx ? '<div class="vb-ring-s small muted">' + E(muteTx) + '</div>' : '')
            + '</div>';
        })()
        + '<div class="vb-card vb-today">'
        + '<div class="vb-today-l">'
        + '<div class="vb-cap">今天</div>'
        + '<div class="vb-big"><b>' + TODAY.dNum + '</b><span>已答</span></div>'
        + '</div>'
        + '</div>'
        + (function () {
          /* 三种正确率口径：直接从作答记录算，跟「学习统计」页(#/stats)完全同一套，避免首页和统计页对不上 */
var A3 = (function () {
  var o = { done: 0, ok: 0, tries: 0, wrong: 0, first: 0 };
  try {
    Object.keys(ANS).forEach(function (k) {
      var a = ANS[k];
      if (!a || a.redo) return;
      o.done++;
      if (a.ok) o.ok++;
      o.tries += (+a.tries || 0);
      o.wrong += (+a.wrong || 0);
      if (a.ok && (+a.wrong || 0) === 0 && (+a.tries || 0) <= 1) o.first++;
    });
  } catch (e0) {}
  return o;
})();
var pct = A3.done ? Math.round(A3.ok / A3.done * 100) : 0;
var pctTry = A3.tries ? Math.round((A3.tries - A3.wrong) / A3.tries * 100) : 0;
var pctFirst = A3.done ? Math.round(A3.first / A3.done * 100) : 0;
          var last7 = hm.cells.slice(-7);
          var maxN = 1;
          last7.forEach(function (c) { if (c.n > maxN) maxN = c.n; });
          var bars7 = last7.map(function (c, i) {
            return '<i style="--h:' + Math.max(6, Math.round(c.n / maxN * 100)) + ';--i:' + i + '"></i>';
          }).join('');
          return '<div class="vb-card span2 vb-dash" data-act="go" data-hash="#/stats" role="link" tabindex="0" title="打开学习统计（数据中心）">'
            + '<div class="vd-hd"><b>学习统计</b><button type="button" class="btn tiny vd-new" data-act="newbank" title="新建一个自建题库，或从文件 / 文件夹导入题库">＋ 新建 / 导入题库</button><span>数据中心 <i>›</i></span></div>'
            + '<div class="vd-grid">'
            + '<div class="vd-t vd-a"><span class="vd-k">正确率</span>'
            + '<div class="vd-ring" style="--p:' + pct + '"><b>' + pct + '<i>%</i></b></div></div>'
            + '<div class="vd-t vd-b"><span class="vd-k">近 7 天</span>'
            + '<div class="vd-bars">' + bars7 + '</div>'
            + '<span class="vd-sub">' + TODAY.weekN + ' 题</span></div>'
            + '<div class="vd-t vd-c"><span class="vd-k">待复习</span>'
            + '<b class="vd-n">' + dueN + '</b><span class="vd-sub">张到期</span></div>'
            + '<div class="vd-t vd-d"><span class="vd-k">连续</span>'
            + '<b class="vd-n">' + TODAY.streak + '</b><span class="vd-sub">天</span></div>'
            + '<div class="vd-t vd-e vd-split" id="vdE">'
            + '<button type="button" class="vd-half" id="toCards" data-act="go" data-hash="#/cards" title="按考点把题库过一遍，再逐张背；可筛选、搜索、打乱"><span class="vd-k">考点卡</span><span class="vcc-ico">🧠</span></button>'
            + '<button type="button" class="vd-half" data-act="notes" title="知识点笔记：按学科看 markdown 笔记"><span class="vd-k">笔记</span><span class="vcc-ico">📚</span></button>'
            + '</div>'
            + '</div>'
          + '<div class="vd-accn" title="最近一次：每道题只算最后一次作答（二刷答对会盖掉之前的错）　按次数：错一次扣一次　首答：第一次做就答对的比例">最近一次 <b>' + pct + '%</b> · 按次数 <b>' + pctTry + '%</b> · 首答 <b>' + pctFirst + '%</b></div>'
          + '</div>';
        })()
        + '<div class="vb-card span2 vb-heat">'
        + '<div class="vb-cap"><span class="vb-cap-n">'
        + '<button class="btn tiny" data-act="go" data-hash="#/cal" title="按月翻页看每天的复习卡片（复习日历）">按月看 ›</button></span></div>'
        + '<div class="hm">' + (cells || '<i class="hm-c" data-l="0"></i>') + '</div>'
        + '<div class="hm-legend"><span class="small muted">少</span>'
        + '<i class="hm-c" data-l="0"></i><i class="hm-c" data-l="1"></i><i class="hm-c" data-l="2"></i>'
        + '<i class="hm-c" data-l="3"></i><i class="hm-c" data-l="4"></i>'
        + '<span class="small muted">多</span></div>'
        + '</div>'
        + '<div class="vb-card span2" id="homeExtra"></div>'
        + '</div>';
    })();

    /* 临时套卷：简单搜索 + 10 条一页 */
    var pq = PAPER_Q.trim().toLowerCase();
    var paperShown = pq ? papers.filter(function (b) { return String(b.title || '').toLowerCase().indexOf(pq) >= 0; }) : papers;
    var paperPages = Math.max(1, Math.ceil(paperShown.length / HOME_PER));
    var paperPage = Math.min(Math.max(1, PAPER_PAGE), paperPages);
    PAPER_PAGE = paperPage;
    var paperList = paperShown.slice((paperPage - 1) * HOME_PER, paperPage * HOME_PER).map(function (b) {
      var done = 0, ok = 0;
      b.questions.forEach(function (q) { var a = ANS[kOf(b, q)]; if (a && !a.redo) { done++; if (a.ok) ok++; } });
      var pick = PAPER_MANAGE ? (PAPER_SEL[b.id] ? ' picked' : '') : '';
      return '<div class="card bank paper-card' + pick + '"><div class="info">'
        + '<div class="name">' + (PAPER_MANAGE ? '<button class="pm-chk' + (PAPER_SEL[b.id] ? ' on' : '') + '" data-act="psel" data-id="' + E(b.id) + '" title="选中 / 取消">' + (PAPER_SEL[b.id] ? '✓' : '') + '</button>' : '')
        + E(b.title) + '<span class="pill paper">' + (b.exam ? '模拟考试' : '临时套卷') + '</span></div>'
        + '<div class="meta">' + b.questions.length + ' 题　已做 ' + done + '　正确率 ' + (done ? Math.round(ok / done * 100) : 0) + '%</div>'
        + '<div class="prog"><i style="width:' + (b.questions.length ? done / b.questions.length * 100 : 0) + '%"></i></div>'
        + '</div><div class="acts">'
        + (PAPER_MANAGE
          ? '<button class="btn" data-act="prem" data-id="' + E(b.id) + '">改名</button>'
          : '<button class="btn primary" data-act="start" data-id="' + E(b.id) + '">' + (done ? '继续' : '开始') + (b.exam ? '考试' : '做题') + '</button>'
            + '<button class="btn" data-act="prem" data-id="' + E(b.id) + '">改名</button>'
            + '<button class="btn danger" data-act="delpaper" data-id="' + E(b.id) + '">删除' + (b.exam ? '试卷' : '套卷') + '</button>')
        + '</div></div>';
    }).join('');
    var paperSec = (papers.length || pq)
      ? '<div id="secPapers">'
        + '<div class="nb-paperhead"><h2 class="sec">临时套卷</h2>'
        + '<span class="nb-papersearch"><input id="nbPaperSearch" class="inp" type="search" placeholder="🔍 搜套卷 / 试卷名" value="' + E(PAPER_Q) + '"></span>'
        + (PAPER_MANAGE
          ? '<span class="pm-bar">'
            + '<button class="btn tiny" data-act="pall">全选本页</button>'
            + '<button class="btn tiny" data-act="pinv">反选</button>'
            + '<button class="btn tiny danger" data-act="pdel">删除选中 ' + Object.keys(PAPER_SEL).length + '</button>'
            + '<button class="btn tiny" data-act="pexp">导出选中</button>'
            + '<button class="btn tiny" data-act="pexit">退出管理</button>'
            + '</span>'
          : '<button class="btn tiny" data-act="pman">批量管理</button>')
        + '</div>'
        + (paperList || '<div class="card"><div class="empty">没有匹配的套卷 / 试卷。</div></div>')
        + pagerHtml('ppage', paperPage, paperPages, paperShown.length, '个套卷')
        + '</div>'
      : '';

    var body;
    if (QUERY.trim()) {
      var segs = QUERY.toLowerCase().split(/[\/\s>›→]+/).filter(function (s) { return s; });
      var r = searchAll(segs.length ? segs : [QUERY.toLowerCase()]);
      var sic = r.cats.map(function (c) { return catIconHtml(c); }).join('')
        + r.banks.map(function (b) { return bankIconHtml(b); }).join('');
      var scr = r.cats.map(function (c) { return catRowHtml(c, true); }).join('');
      var sbr = r.banks.map(function (b) { return bankRowHtml(b, true); }).join('');
      var sdet = detailsHtml(r.cats, r.banks, true);
      var hasLocal = !!(sic || sdet);
      var aiOn = aiActive();
      body = '<div id="nbBody">' + toolsFoldHtml()
        + (aiOn ? aiBoxHtml() : '')
        + (hasLocal ? sechead('搜索「' + E(QUERY) + '」的结果') + viewWrap(sic, scr + sbr, sdet)
          : (aiOn ? '' : '<div class="card"><div class="empty">没找到。可以试试目录名、题库名的一部分，或者用「目录名/题库名」的写法。</div></div>'))
        + '</div>';
    } else {
      var TAGDIR = isTagDir(CUR);                 /* 考点文件夹：里面直接是题目 */
      var dirs = kids(CUR), bs = dirBanks(CUR);
      var curTitle = CUR ? TITLE(byId(CUR)) : '';   /* m24643：根目录不显示「全部题库」标题 */
      var smode = bankSortMode();
      var bsorted = bs;
      var per = homePer();
      var entries = dirs.map(function (c) { return { cat: c }; }).concat(TAGDIR
        ? bsorted.map(function (r) { return { q: r }; })
        : bsorted.map(function (b) { return { bank: b }; }));
      /* 最近添加 / 按名称 / 题目数：目录与题库混排（第 12、13 条）；自定义顺序保持「目录在前」的老手感 */
      if (!TAGDIR) entries = sortMixedEntries(entries);
      var dateCounts = {};
      if (!TAGDIR) entries.forEach(function (e) { var dk = dayKey(entryBornAt(e)); dateCounts[dk] = (dateCounts[dk] || 0) + 1; });
      if (DATE_FILTER) entries = entries.filter(function (e) { return dayKey(entryBornAt(e)) === DATE_FILTER; });
      var pages = Math.max(1, Math.ceil(entries.length / per));
      var page = Math.min(Math.max(1, HOME_PAGE), pages);
      HOME_PAGE = page;
      /* 分组模式：不分页，整份一次画完（组头拼进同一份字符串，不另起容器） */
      var grouped = !TAGDIR && dateGroupOn();   /* 考点文件夹里是题目：日期分组在 qDetailsHtml 里做 */
      var pageEntries = grouped ? entries : entries.slice((page - 1) * per, page * per);
      var pdirs = [], pbanks = [];
      pageEntries.forEach(function (e) { if (e.cat) pdirs.push(e.cat); else if (e.bank) pbanks.push(e.bank); });
      /* 混排时按 pageEntries 的真实顺序出卡片，别再「目录全排前面」（第 13 条）。
         分组时：图标视图的组头用 grid-column:1/-1 跨整行，列表视图是普通块，
         所以还是只调一次 viewWrap（每组分一个 .nb-icons 会让网格各排各的、列数对不齐）。 */
      var icons, rows;
      if (grouped) {
        var gs = groupEntries(entries);
        icons = gs.map(function (g) {
          return grpHeadHtml(g.label, g.list.length, g.key)
            + g.list.map(function (e) { return e.cat ? catIconHtml(e.cat) : (e.q ? qIconHtml(e.q) : bankIconHtml(e.bank)); }).join('');
        }).join('');
        rows = gs.map(function (g) {
          return grpHeadHtml(g.label, g.list.length, g.key)
            + g.list.map(function (e) { return e.cat ? catRowHtml(e.cat, false) : (e.q ? qRowHtml(e.q) : bankRowHtml(e.bank, false)); }).join('');
        }).join('');
      } else {
        icons = pageEntries.map(function (e) { return e.cat ? catIconHtml(e.cat) : (e.q ? qIconHtml(e.q) : bankIconHtml(e.bank)); }).join('');
        rows = pageEntries.map(function (e) { return e.cat ? catRowHtml(e.cat, false) : (e.q ? qRowHtml(e.q) : bankRowHtml(e.bank, false)); }).join('');
      }
      var det = TAGDIR ? qDetailsHtml(bsorted) : detailsHtml(pdirs, pbanks, false, grouped);
      var agg = CUR ? subStat(CUR) : null;
      body = '<div class="nb-treetoggle"><button class="btn small" data-act="expandAll">🗂 目录</button>'
        + '<div id="nbTree" class="nb-tree"' + (TREE_OPEN ? '' : ' style="display:none"') + '>'
        + (TREE_OPEN ? treeHtml() : '')
        + '</div></div>'
        + '<div id="nbBody">'
        + sechead(E(curTitle), true)
        + (TAGDIR ? '' : toolsFoldHtml())
        + ((icons || det) ? viewWrap(icons, rows, det)
          + (grouped
            ? '<div class="nb-pager nb-pager-one"><span>共 ' + entries.length + ' 项</span></div>'
            : (pages > 1
              ? pagerHtml('page', page, pages, entries.length, '项')
              : '<div class="nb-pager nb-pager-one"><span>共 ' + entries.length + ' 项</span></div>'))
          : (DATE_FILTER ? '<div class="card"><div class="empty">这一天没有内容</div></div>' : emptyHint()))
        + '</div>';
    }

    return ''
      + bentoHtml
      + ((typeof firstGuideHtml === 'function') ? firstGuideHtml() : '')
      + ((BATCH || DRAG)
        ? '<div class="nb-nav" id="nbNav">'
        + '<div class="nb-crumbs">' + crumbHtml() + '</div>'
        + '<div class="nb-navbtns">'
        + (DRAG ? '<button class="btn small primary" data-act="dropshow">放到这里</button><button class="btn small" data-act="dropcancel">取消移动</button>' : '')
        + '</div>'
        + '</div>'
        : '')   /* 平时不显示面包屑卡片；只有拖动 / 移动模式才出现（那时需要「放到这里」） */
      + chatHomeHtml()   /* AI 对话（chat.js 往这里画）：默认折叠，点开才展开 */
      + body
      + paperSec
      + '<div id="bfBoot"></div>'
      + '<div class="card" id="secBackup" style="margin-top:16px">'
      + '<div class="name" style="font-weight:700;margin-bottom:6px">数据备份</div>'
      + (typeof backupHint === 'function' ? backupHint() : '')
      + '<div class="row-inline">'
      + '<button class="btn" id="expAll">导出全部数据</button>'
      + '<button class="btn" id="impAll">导入数据（恢复）</button>'
      + '<input type="file" id="impAllFile" accept=".json" style="display:none">'
      + '</div></div>'
      + batchBarHtml();
  }

  /* 主界面分页条：上一页 / 第 X / Y 页 / 跳到 __ 页 / 下一页 */
  function pagerHtml(kind, page, pages, total, unit) {
    if (!(pages > 1)) return '';
    var nums = [];
    function add(n) { if (n >= 1 && n <= pages && nums.indexOf(n) < 0) nums.push(n); }
    add(1); add(pages);
    for (var q = page - 2; q <= page + 2; q++) add(q);
    nums.sort(function (a, b) { return a - b; });
    var seq = [], prev = 0;
    nums.forEach(function (n) {
      if (prev && n - prev > 1) seq.push('<span class="nb-pgdots">…</span>');
      seq.push('<button class="btn tiny nb-pgno' + (n === page ? ' on' : '') + '" data-act="' + kind + '" data-n="' + n + '">' + n + '</button>');
      prev = n;
    });
    return '<div class="nb-pager">'
      + '<button class="btn tiny" data-act="' + kind + '" data-n="prev"' + (page <= 1 ? ' disabled' : '') + '>‹</button>'
      + seq.join('')
      + '<button class="btn tiny" data-act="' + kind + '" data-n="next"' + (page >= pages ? ' disabled' : '') + '>›</button>'
      + '<span class="nb-pgsum">' + page + ' / ' + pages + ' 页 · 共 ' + total + ' ' + unit + '</span>'
      + '</div>';
  }

  /* ---------- 题库排序：自定义顺序 / 按名称 / 最近添加 ----------
     记在 qbank.banksort.v1，刷新和换目录都保持。
     「最近添加」优先用建库时间 createdAt；老题库没这字段就按它在 LOCAL 里越靠后越新兜底
     （LOCAL 是入库顺序追加的，所以倒着数就是最近添加）。 */
  var BSORT_KEY = 'qbank.banksort.v1';
  /* web311：排序从「一个字符串」升级成 { by, dir }（多了升降序和「题目数」）。
     老值 custom / name / recent 读到就映射，老用户不用重设。 */
  var BSORT_BY = ['name', 'added', 'count'];
  var BSORT_DEF_DIR = { name: 1, added: -1, count: -1 };
  function bankSortMode() {
    var raw = '';
    try { raw = localStorage.getItem(BSORT_KEY) || ''; } catch (e) {}
    if (raw && raw.charAt(0) === '{') {
      try {
        var o = JSON.parse(raw);
        if (o && BSORT_BY.indexOf(o.by) >= 0) return { by: o.by, dir: (+o.dir < 0 ? -1 : 1) };
      } catch (e2) {}
    }
    if (raw === 'name') return { by: 'name', dir: 1 };
    if (raw === 'recent') return { by: 'added', dir: -1 };
    return { by: 'name', dir: 1 };
  }
  function setBankSortMode(by, dir) {
    if (BSORT_BY.indexOf(by) < 0) by = 'name';
    if (+dir !== 1 && +dir !== -1) dir = BSORT_DEF_DIR[by];
    try { localStorage.setItem(BSORT_KEY, JSON.stringify({ by: by, dir: dir })); } catch (e) {}
  }
  function bumpBankSortDir() {
    var m = bankSortMode();
    setBankSortMode(m.by, -m.dir);
  }
  function bankPlainIndex(b) {
    var i = -1;
    try {
      var arr = (typeof LOCAL !== 'undefined' && LOCAL) || [];
      for (var j = 0; j < arr.length; j++) if (arr[j] && arr[j].id === b.id) i = j;
    } catch (e) {}
    return i;
  }
  /* 只负责「自定义顺序」：其它排序统一由 sortMixedEntries 处理（目录 + 题库混排）。
     以前这里还留着 name / recent 两支，但上层会再排一遍，等于死代码，已删。 */
  function sortBank(a, b) {
    return (+a.ord || 0) - (+b.ord || 0) || String(a.title || '').localeCompare(String(b.title || ''), 'zh');
  }
  /* 第 12/13 条：老题库 / 老目录没有 createdAt → 「最近添加」排序会乱、目录还永远置顶。
     这里给「有效建库时间」：有 createdAt 用它；没有就按它在 LOCAL 里的位置（越靠后越新）
     折算成一个稳定时间戳（基数 1.7e12 往前排，不会跟真 createdAt 打架），只算不改存储。 */
  function bankBornAt(b) {
    var t = +b.createdAt || 0;
    if (t) return t;
    /* 老题库没记时间：按它在 LOCAL 里的位置折算一个「合成时间」（越靠后越新）。
       基数 1.7e12 比真实时间戳（约 1.79e12）小，不会跟真 createdAt 打架。 */
    var i = bankPlainIndex(b);
    var n = 0;
    try { n = ((typeof LOCAL !== 'undefined' && LOCAL) || []).length; } catch (e) {}
    return 1700000000000 - Math.max(0, n - i);
  }
  function catBornAt(c) {
    var t = +c.createdAt || +c.ts || +c.upd || 0;
    if (t) return t;
    /* 老目录没记时间：用里面最新的题库顶上（至少不会永远沉底） */
    var mx = 0;
    try { dirBanks(c.id).forEach(function (b) { var t2 = bankBornAt(b); if (t2 > mx) mx = t2; }); } catch (e) {}
    if (mx) return mx;
    /* 还不行：跟题库一样按它在 CATS 里的位置折算合成时间，保证「最近添加」总有稳定顺序 */
    var i = -1, arr = [];
    try { arr = (typeof CATS !== 'undefined' && CATS) || []; } catch (e) {}
    for (var j = 0; j < arr.length; j++) if (arr[j] && arr[j].id === c.id) i = j;
    return 1700000000000 - Math.max(0, arr.length - i);
  }
  function entryBornAt(e) { return e.cat ? catBornAt(e.cat) : bankBornAt(e.bank); }
  function entryTitle(e) { return String((e.cat ? e.cat.name || e.cat.title : e.bank.title) || ''); }
  /* 没时间戳的（老数据）排在最后；同为老数据时按入库顺序倒着排（后进来的算新） */
  function entryIdx(e) {
    if (e.bank) return bankPlainIndex(e.bank);
    var i = -1;
    try {
      var arr = (typeof CATS !== 'undefined' && CATS) || [];
      for (var j = 0; j < arr.length; j++) if (arr[j] && arr[j].id === e.cat.id) i = j;
    } catch (err) {}
    return i;
  }
  /* 非「自定义顺序」时：目录和题库**一起排**（第 13 条：文件夹不再固定置顶）。
     by=added 用有效建库时间；count 用题目数（目录取它下面所有题库的题目数）；name 按名字。
     dir=-1 为倒序；同值时按入库顺序、再按名字兜底，保证每次排出来一样。 */
  function entryQ(e) {
    if (e.cat) { try { return subStat(e.cat.id).q || 0; } catch (err) { return 0; } }
    return (e.bank.questions || []).length;
  }
  function sortMixedEntries(list) {
    var m = bankSortMode();
    var arr = list.slice();
    var qm = {}, qk = function (e) { return (e.cat ? 'c:' : 'b:') + (e.cat ? e.cat.id : e.bank.id); };
    if (m.by === 'count') arr.forEach(function (e) { qm[qk(e)] = entryQ(e); });
    arr.sort(function (a, b) {
      var r = 0;
      if (m.by === 'name') r = entryTitle(a).localeCompare(entryTitle(b), 'zh');
      else if (m.by === 'count') r = qm[qk(a)] - qm[qk(b)];
      else r = entryBornAt(a) - entryBornAt(b);
      if (r) return r * m.dir;
      return (entryIdx(a) - entryIdx(b)) || entryTitle(a).localeCompare(entryTitle(b), 'zh');
    });
    return arr;
  }
  function bankSortHtml() {
    var m = bankSortMode();
    var L = [['name', '按名称'], ['added', '最近添加'], ['count', '题目数']];
    return '<span class="nb-bsortwrap" title="排序方式">'
      + '<span class="nb-bsortlab">排序</span>'
      + L.map(function (x) {
        return '<button type="button" class="nb-sortchip' + (m.by === x[0] ? ' on' : '') + '" data-act="bsort" data-v="' + x[0] + '">' + x[1] + '</button>';
      }).join('')
      + '<button class="btn tiny nb-bsortdir" data-act="bsortdir" title="'
      + (m.dir < 0 ? '现在是倒序，点一下改成升序' : '现在是升序，点一下改成倒序') + '">'
      + (m.dir < 0 ? '↓' : '↑') + '</button>'
      + '</span>';
  }

  /* ---------- 7.1b 添加日期（web311） ----------
     存 qbank.showdate.v1（各设备自己的偏好，不进云同步），默认显示。
     合成时间（bankBornAt 给老数据折算出来的 1.7e12 一档）一律不显示，
     否则老题库会全变成「2023-11-15」，看着像 bug。 */
  var DATE_KEY = 'qbank.showdate.v1';
  function showDate() {
    var v = '';
    try { v = localStorage.getItem(DATE_KEY) || ''; } catch (e) {}
    return v !== '0';
  }
  function setShowDate(on) { try { localStorage.setItem(DATE_KEY, on ? '1' : '0'); } catch (e) {} }
  function fmtDay(ts) {
    ts = +ts || 0;
    if (!ts || ts < 1720000000000) return '';          /* 2024-07-03 以前 = 没有真实时间（合成时间） */
    var d = new Date(ts), n = new Date();
    var p = function (x) { return ('0' + x).slice(-2); };
    var md = p(d.getMonth() + 1) + '-' + p(d.getDate());
    return d.getFullYear() === n.getFullYear() ? md : (d.getFullYear() + '-' + md);
  }
  function dayOf(b) { return showDate() ? fmtDay(bankBornAt(b)) : ''; }
  function dateTogHtml() {
    var on = !!DATE_FILTER;
    return '<button class="btn tiny nb-datetog' + (on ? ' on' : '') + '" data-act="datepick" aria-pressed="' + on + '" title="选择日期">'
      + (on ? dayKeyLabel(DATE_FILTER) : '📅 日期') + '</button>';
  }

  /* ---------- 7.1c 按添加日期分组（web315） ----------
     存 qbank.dategroup.v1（各设备自己的偏好，不进云同步），默认关。
     分组时**不分页**：先按 homePer() 切页再分组，「今天 / 昨天 / 本周 / 更早」会被页边切碎、
     页码也对不上，所以分组模式下整份一次画完（首页条目一般几十个，画得动）。 */
  var GRP_KEY = 'qbank.dategroup.v1';
  function dateGroupOn() {
    var v = '';
    try { v = localStorage.getItem(GRP_KEY) || ''; } catch (e) {}
    return v === '1';
  }
  function setDateGroup(on) { try { localStorage.setItem(GRP_KEY, on ? '1' : '0'); } catch (e) {} }
  var DATE_FILTER = '';
  var DATE_PICK = false;
  function p2(x) { return ('0' + x).slice(-2); }
  /* 合成时间（< 2024-07-03，bankBornAt 给老数据折算的那一档）不认识，一律归「更早」 */
  function dayKey(ts) {
    ts = +ts || 0;
    if (!ts || ts < 1720000000000) return 'old';
    var d = new Date(ts);
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  }
  function dayKeyLabel(k) {
    if (k === 'old') return '更早';
    var a = String(k).split('-'), y = +a[0], m = +a[1], dd = +a[2], ny = new Date().getFullYear();
    return (y === ny ? '' : y + '年') + m + '月' + dd + '日';
  }
  function datePickHtml(counts) {
    counts = counts || {};
    var keys = Object.keys(counts).filter(function (k) { return counts[k] > 0; });
    keys.sort(function (a, b) { if (a === 'old') return 1; if (b === 'old') return -1; return a < b ? 1 : (a > b ? -1 : 0); });
    var rows = keys.map(function (k) {
      return '<tr><td><button type="button" class="btn tiny nbd-pick' + (DATE_FILTER === k ? ' on' : '') + '" data-act="dateset" data-v="' + E(k) + '">' + dayKeyLabel(k) + '</button></td><td class="num">' + counts[k] + '</td></tr>';
    }).join('');
    return '<div class="nb-datepick"><table class="nb-dtable"><thead><tr><th>日期</th><th>数量</th></tr></thead><tbody>'
      + (rows || '<tr><td colspan="2" class="small muted">没有日期</td></tr>')
      + '</tbody></table>'
      + '<button type="button" class="btn tiny nbd-all' + (DATE_FILTER ? '' : ' on') + '" data-act="dateset" data-v="">全部</button></div>';
  }
  function dayBucket(ts, t0) { return dayKey(ts); }
  function todayZero() { var d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function groupEntries(entries) {
    var m = {}, ks = [];
    entries.forEach(function (e) {
      var k = dayKey(entryBornAt(e));
      if (!m[k]) { m[k] = []; ks.push(k); }
      m[k].push(e);
    });
    ks.sort(function (a, b) { if (a === 'old') return 1; if (b === 'old') return -1; return a < b ? 1 : (a > b ? -1 : 0); });
    return ks.map(function (k) { return { key: k, label: dayKeyLabel(k), list: m[k] }; });
  }
  /* 日期小方块：仿「复习日历」的格子（上面月份、下面日） */
  function dayCalHtml(k) {
    if (k === 'old') return '<span class="nb-gcal nb-gcal-old"><i class="ngc-m">更早</i><i class="ngc-d">…</i></span>';
    var a = String(k).split('-'), y = +a[0], m = +a[1], dd = +a[2], ny = (new Date()).getFullYear();
    return '<span class="nb-gcal" title="' + E(dayKeyLabel(k)) + '"><i class="ngc-m">' + (y === ny ? '' : y + '年') + m + '月</i><i class="ngc-d">' + dd + '</i></span>';
  }
  /* 组头：图标视图是跨整行的格子（grid-column:1/-1），列表视图是普通块 */
  function grpHeadHtml(label, n, key) {
    return '<div class="nb-ghead">' + (key ? dayCalHtml(key) : '') + '<span class="ngc-l">' + label + '</span><em>' + n + ' 项</em></div>';
  }
  function grpTogHtml() {
    var on = dateGroupOn();
    return '<button class="btn tiny nb-grptog' + (on ? ' on' : '') + '" data-act="dategroup" aria-pressed="' + on + '" title="'
      + (on ? '现在是日期模式：点一下退出' : '按日期分组看（像复习日历那样一天一天）')
      + '">📅 日期</button>';
  }

  /* 目录树（侧边/顶部折叠）：整个分类结构一次看全 */
  /* ---------- 7.2 视图（照 Windows 资源管理器 / macOS 访达 的两个轴来） ----------
     ① 视图类型：icon 图标 / list 列表 / details 详细信息（表格，表头可点排序）
     ② 图标大小：xl 超大 / lg 大 / md 中 / sm 小（只在「图标」视图下出现）
     分别存 qbank.view.v1 / qbank.iconsize.v1，刷新记住。 */
  var VIEW_KEY = 'qbank.view.v1';
  var SIZE_KEY = 'qbank.iconsize.v1';
  var VIEW_TYPES = ['icon', 'list', 'details'];
  var ICON_SIZES = ['xl', 'lg', 'md', 'sm'];
  function viewMode() {
    return 'details';
  }
  function setViewMode(m) {
    try { localStorage.setItem(VIEW_KEY, VIEW_TYPES.indexOf(m) >= 0 ? m : 'icon'); } catch (e) {}
  }
  function iconSize() {
    var v = '';
    try { v = localStorage.getItem(SIZE_KEY) || ''; } catch (e) {}
    return ICON_SIZES.indexOf(v) >= 0 ? v : 'md';
  }
  function setIconSize(m) {
    try { localStorage.setItem(SIZE_KEY, ICON_SIZES.indexOf(m) >= 0 ? m : 'md'); } catch (e) {}
  }
  /* 每页条目数 */
  function homePer() {
    return 50;
  }
  /* 详细信息表格的排序：点表头切列 / 升降序（顶部排序胶囊与表头共用这一份状态，刷新也记住） */
  var DETAIL_SORT = { key: 'name', dir: 1 };
  (function () {
    var m = bankSortMode();
    if (m.by === 'added') { DETAIL_SORT.key = 'at'; DETAIL_SORT.dir = m.dir; }
    else if (m.by === 'count') { DETAIL_SORT.key = 'q'; DETAIL_SORT.dir = m.dir; }
    else { DETAIL_SORT.key = 'name'; DETAIL_SORT.dir = m.dir; }
  })();
  function sortDetail(key) {
    if (DETAIL_SORT.key === key) DETAIL_SORT.dir = -DETAIL_SORT.dir;
    else { DETAIL_SORT.key = key; DETAIL_SORT.dir = 1; }
    if (key === 'name' || key === 'at' || key === 'q') {
      setBankSortMode(key === 'at' ? 'added' : (key === 'q' ? 'count' : 'name'), DETAIL_SORT.dir);
    }
  }
  function viewToggleHtml() {
    return '';
  }
  function sechead(title, withChat) {
    return '<div class="sechead">' + (title ? '<h2 class="sec">' + title + '</h2>' : '')
      + (withChat ? grpTogHtml() : '')
      + bankSortHtml() + viewToggleHtml() + '</div>';
  }
  /* 完成率小圆圈：≥90% 绿、60–90% 红橙、<60% 红（列表/图标视图共用） */
  function doneRingHtml(b, s) {
    var n = (s && typeof s.n === 'number') ? s.n : ((b && b.questions) ? b.questions.length : 0);
    var d = (s && s.done) || 0;
    var pct = n ? Math.max(0, Math.min(100, d / n * 100)) : 0;
    var qc = pct >= 90 ? 'var(--ok)' : (pct >= 60 ? 'var(--qmid)' : 'var(--bad)');
    return '<i class="nb-ring" style="--p:' + pct.toFixed(1) + '%;--qc:' + qc + '"'
      + ' title="已做 ' + d + ' / 共 ' + n + ' 题' + (n > d ? '（还差 ' + (n - d) + ' 题）' : '（全部做完了）') + '"></i>';
  }
  function doneTier(pct) {
    return pct >= 90 ? 'var(--ok)' : (pct >= 60 ? 'var(--qmid)' : 'var(--bad)');
  }
  function catRowHtml(c, inSearch) {
    var s = subStat(c.id);
    var crumb = inSearch ? pathOf(c.parent || null).map(TITLE).join(' › ') : '';
    return '<div class="nb-lrow nb-ldir' + (((batOn() && batSelC(c.id)) || chatSelC(c.id)) ? ' nb-on' : '') + '" data-trow="' + E(c.id) + '" draggable="true">'
      + '<span class="nb-lic">' + ICON_FOLDER + '</span>'
      + '<div class="nb-linfo"><div class="nb-lname">' + E(TITLE(c)) + '</div>'
      + '<div class="nb-lmeta">' + (crumb ? '在 ' + E(crumb) + '　·　' : '')
      + (isTagDir(c.id) ? (s.q + ' 题 · 已答 ' + s.done + (s.wr ? '　<span class="warn">错题 ' + s.wr + '</span>' : ''))
        : ((isTagDir(c.id) ? (s.q + ' 题 · 已答 ' + s.done) : (s.banks + ' 个题库 · ' + s.q + ' 题 · 已答 ' + s.done)))) + '</div></div>'
      + '<div class="nb-lacts">'
      + '<button class="btn tiny" data-act="open" data-id="' + E(c.id) + '">打开</button>'
      + '<button class="btn tiny" data-act="menu" data-id="' + E(c.id) + '">⋯</button>'
      + '</div></div>';
  }
  function bankRowHtml(b, inSearch) {
    var s = bankStat(b);
    var crumb = inSearch ? pathOf(b.cat || null).map(TITLE).join(' › ') : '';
    var pick = batOn(), on = (pick && batSel(b.id)) || chatSelB(b.id);
    return '<div class="nb-lrow nb-lbank' + (on ? ' nb-on' : '') + '" data-bank="' + E(b.id) + '" draggable="true">'
      + '<span class="nb-lic">' + ICON_BANK + '</span>'
      + '<div class="nb-linfo"><div class="nb-lname">' + E(b.title)
      + (b.source === 'tagq' ? '<span class="pill tagq">题</span>'
        : (b.source === 'local' ? '<span class="pill local">自建</span>' : '<span class="pill">内置</span>'))
      + '</div>'
      + '<div class="nb-lmeta">' + (crumb ? '在 ' + E(crumb) + '　·　' : '')
      + (b.source === 'tagq'
        ? (E(b.bankName || '题库') + (s.done ? '　·　已答' : '　·　未做')
          + (s.wr ? '　<span class="warn">错过</span>' : ''))
        : (doneRingHtml(b, s)
          + '已做 <b class="nb-dn">' + s.done + '/' + b.questions.length + '</b>'
          + (b.questions.length - s.done > 0 ? ' <i class="nb-left">差 ' + (b.questions.length - s.done) + '</i>' : '')
          + (s.wr ? '　<span class="warn">错题 ' + s.wr + '</span>' : '')
          + '　正确率 ' + s.acc + '%'
          + (dayOf(b) ? '　·　' + dayOf(b) : '')))
      + '</div>'
      + '<div class="prog"><i style="width:' + s.pct.toFixed(1) + '%;background:' + doneTier(s.pct) + '"></i></div>'
      + '</div>'
      + '<div class="nb-lacts">'
      + (pick
        ? '<span class="small muted">' + (on ? '✔ 已选中' : '点这行选中') + '</span>'
        : ('<button class="btn tiny primary" data-act="start" data-id="' + E(b.id) + '">' + (s.done ? '继续' : '开始') + '</button>'
          + '<button class="btn tiny" data-act="wrong" data-id="' + E(b.id) + '">错题 ' + s.wr + '</button>'
          + '<button class="btn tiny" data-act="move" data-id="' + E(b.id) + '">移动</button>'
          + '<button class="btn tiny" data-act="more" data-id="' + E(b.id) + '">⋯</button>'))
      + '</div></div>';
  }
  /* 「按考点分」方案里，考点文件夹直接装题目：一行 = 一道题（web655） */
  function qRowHtml(r) {
    var k = r.id, a = (typeof ANS === 'object' && ANS && ANS[SQM(tagQKey(r))]) ? ANS[SQM(tagQKey(r))] : null;
    var done = !!(a && !a.redo);
    return '<div class="nb-lrow nb-lq' + (done ? ' nb-qdone' : '') + '" data-tgq="' + E(k) + '" data-tag="' + E(r.virtualTag) + '">'
      + '<span class="nb-lic">' + (done ? (a.ok ? '✔' : '✘') : '·') + '</span>'
      + '<div class="nb-linfo"><div class="nb-lname">' + E(r.title)
      + '<span class="pill tagq">题</span></div>'
      + '<div class="nb-lmeta">' + E(r.bankName || '') + '　·　'
      + (done ? (a.ok ? '已答对' : '答错过') : '未做') + '</div>'
      + '</div>'
      + '<div class="nb-lacts"><button class="btn tiny primary" data-act="doq" data-tgq="' + E(k) + '">'
      + (done ? '再做' : '做这题') + '</button></div></div>';
  }
  function qIconHtml(r) {
    var k = r.id, a = (typeof ANS === 'object' && ANS && ANS[SQM(tagQKey(r))]) ? ANS[SQM(tagQKey(r))] : null;
    var done = !!(a && !a.redo);
    return '<div class="nb-icon nb-q" data-tgq="' + E(k) + '" data-tag="' + E(r.virtualTag) + '" title="' + E(r.title) + '">'
      + '<span class="nb-iic">' + (done ? (a.ok ? '✔' : '✘') : '📄') + '</span>'
      + '<span class="nb-iname">' + E(r.title) + '</span>'
      + '<span class="nb-imeta">' + (done ? (a.ok ? '已答对' : '答错过') : '未做') + '</span>'
      + '</div>';
  }
  function tagQKey(r) { return String(r.virtualQ.bankId) + '#' + r.virtualQ.qid; }
  function SQM(k) { return k; }
  /* 打开考点里的某一道题：进这个考点的题集，并把当前题指到它 */
  function openTagQ(id) {
    try {
      var r = SCM.tagQById(id);
      if (!r) return;
      var bid = SCM.tgBankId(r.virtualTag);
      QUERY = '';
      if (typeof QZ === 'object' && QZ) {
        QZ.bankId = bid; QZ.filter = 'all'; QZ.subject = ''; QZ.order = null; QZ.rw = null;
        QZ.cur = r.virtualQ.qid;
      }
      if (typeof go === 'function') go('#/bank/' + encodeURIComponent(bid));
      else location.hash = '#/bank/' + encodeURIComponent(bid);
    } catch (e) {}
  }

  /* 图标视图：图标在上、名字在下（像访达的图标视图）。
     用 .nb-dir / .nb-bank 两个类，bind() 里现成的点击/双击就能用，不用额外绑。 */
  function catIconHtml(c) {
    var s = subStat(c.id), on = (batOn() && batSelC(c.id)) || chatSelC(c.id);
    return '<div class="nb-icon nb-dir' + (on ? ' nb-on' : '') + '" data-cat="' + E(c.id) + '" draggable="true" title="' + E(TITLE(c)) + (batOn() ? '（单击选中 / 双击进入）' : '（双击或点名字进入）') + '">'
      + '<span class="nb-iic">' + ICON_FOLDER + '</span>'
      + '<span class="nb-iname">' + E(TITLE(c)) + '</span>'
      + '<span class="nb-imeta">' + (isTagDir(c.id) ? (s.q + ' 题 · 已答 ' + s.done) : (s.banks + ' 个库 · ' + s.q + ' 题')) + '</span>'
      + '<span class="nb-ibar"><i style="width:' + (s.q ? (s.done / s.q * 100).toFixed(1) : 0) + '%"></i></span>'
      + (batOn() ? '' : '<button class="nb-more" data-act="menu" data-id="' + E(c.id) + '" title="更多：重命名 / 移动 / 删除…">⋯</button>')
      + '</div>';
  }
  function bankIconHtml(b) {
    var s = bankStat(b), pick = batOn(), on = (pick && batSel(b.id)) || chatSelB(b.id);
    return '<div class="nb-icon nb-bank' + (on ? ' nb-on' : '') + '" data-bank="' + E(b.id) + '" draggable="true" title="' + E(b.title) + '（' + b.questions.length + ' 题' + ((typeof bankScore === 'function') ? ' · 满分 ' + bankScore(b) : '') + '）">'
      + '<span class="nb-iic">' + ICON_BANK + '</span>'
      + '<span class="nb-iname">' + E(b.title) + '</span>'
      + (dayOf(b) ? '<span class="nb-idate">' + dayOf(b) + '</span>' : '')
      + '<span class="nb-imeta">' + b.questions.length + ' 题 · ' + s.acc + '%' + ((typeof bankScore === 'function') ? ' · ' + bankScore(b) + ' 分' : '') + '</span>'
      + '<span class="nb-ibar"><i style="width:' + s.pct.toFixed(1) + '%"></i></span>'
      /* 图标视图也得有个「⋯」：速刷 / 背题 / 模拟考试三个入口都在这个菜单里。
         平时淡出，鼠标停上去（或键盘 Tab 到）才实，免得图标视图看着太闹。 */
      + (pick ? '' : '<button class="nb-more" data-act="more" data-id="' + E(b.id) + '" title="更多：速刷 / 背题 / 模拟考试 / 移动 / 导出…">⋯</button>')
      + '</div>';
  }

  /* 详细信息：表格 + 表头可点排序（像资源管理器的「详细信息」） */
  function detailItems(dirs, banks, inSearch) {
    var items = [];
    (dirs || []).forEach(function (c) {
      var s = subStat(c.id);
      items.push({ kind: 'dir', id: c.id, name: TITLE(c), type: '目录', at: catBornAt(c),
        q: s.q, done: s.done, acc: s.acc || 0, wr: s.wr,
        crumb: inSearch ? pathOf(c.parent || null).map(TITLE).join(' › ') : '' });
    });
    (banks || []).forEach(function (b) {
      var s = bankStat(b);
      items.push({ kind: 'bank', id: b.id, name: b.title, type: b.source === 'local' ? '自建' : '内置', at: bankBornAt(b),
        q: b.questions.length, done: s.done, acc: s.acc, wr: s.wr,
        crumb: inSearch ? pathOf(b.cat || null).map(TITLE).join(' › ') : '' });
    });
    var K = DETAIL_SORT.key, D = DETAIL_SORT.dir;
    items.sort(function (a, b2) {
      if (K === 'name') return String(a.name).localeCompare(String(b2.name), 'zh') * D;
      if (K === 'type') return String(a.type).localeCompare(String(b2.type), 'zh') * D;
      return ((a[K] || 0) - (b2[K] || 0)) * D;
    });
    return items;
  }
  function detailsHtml(dirs, banks, inSearch, grouped) {
    var items = detailItems(dirs, banks, inSearch);
    if (!items.length) return '';
    var S = DETAIL_SORT;
    var showAt = !!grouped;
    function th(key, label) {
      var on = S.key === key;
      return '<th class="c-' + key + (on ? ' on' : '') + '" data-act="sort" data-v="' + key + '" title="点一下按「' + label + '」排序（再点一下倒过来）">'
        + label + (on ? (S.dir > 0 ? ' ▲' : ' ▼') : '') + '</th>';
    }
    function rowOf(it) {
      var attr = it.kind === 'dir' ? ('data-cat="' + E(it.id) + '"') : ('data-bank="' + E(it.id) + '"');
      var acts = it.kind === 'dir'
        ? '<button class="btn tiny" data-act="open" data-id="' + E(it.id) + '">打开</button><button class="btn tiny" data-act="menu" data-id="' + E(it.id) + '">⋯</button>'
        : '<button class="btn tiny primary" data-act="start" data-id="' + E(it.id) + '">' + (it.done ? '继续' : '开始') + '</button><button class="btn tiny" data-act="more" data-id="' + E(it.id) + '">⋯</button>';
      var on = it.kind === 'dir' ? ((batOn() && batSelC(it.id)) || chatSelC(it.id)) : ((batOn() && batSel(it.id)) || chatSelB(it.id));
      /* 完成率：圆圈 + 已做/共 N，≥90% 绿、60–90% 红橙、<60% 红（表格视图，web1188） */
      var _n = it.q || 0, _d = it.done || 0;
      var _pct = _n ? Math.max(0, Math.min(100, _d / _n * 100)) : 0;
      var _qc = doneTier(_pct);
      var _ring = (it.kind === 'bank' || it.kind === 'dir')
        ? ('<i class="nb-ring" style="--p:' + _pct.toFixed(1) + '%;--qc:' + _qc + '"'
          + ' title="已做 ' + _d + ' / 共 ' + _n + ' 题' + (_n > _d ? '（还差 ' + (_n - _d) + ' 题）' : '（全部做完了）') + '"></i>')
        : '';
      var chk = (batOn() || chatSelOn()) ? ('<span class="nb-box' + (on ? ' on' : '') + '" aria-hidden="true"></span>') : '';
      return '<tr class="nb-drow nb-' + it.kind + (on ? ' nb-on' : '') + '" ' + attr + ' draggable="true">'
        + '<td class="nb-dname">' + chk + '<span class="nb-dic">' + (it.kind === 'dir' ? ICON_FOLDER : ICON_BANK) + '</span>'
        + '<span class="nb-dtext">' + _ring + E(it.name) + (it.crumb ? '<span class="small muted">　在 ' + E(it.crumb) + '</span>' : '') + '</span></td>'
        + (showAt ? '<td class="c-at nb-ddate small muted">' + (fmtDay(it.at) || '—') + '</td>' : '')
        + '<td class="c-q num">' + it.q + '</td>'
        + '<td class="c-done num">' + (_n ? ('<b class="nb-dn">' + _d + '/' + _n + '</b>' + (_n > _d ? ' <i class="nb-left">差 ' + (_n - _d) + '</i>' : '')) : it.done) + '</td>'
        + '<td class="c-acc num">' + (it.done ? it.acc + '%' : '—') + '</td>'
        + '<td class="c-wr num' + (it.wr ? ' warn' : '') + '">' + (it.wr || '—') + '</td>'
        + '<td class="nb-dacts c-acts">' + acts + '</td>'
        + '</tr>';
    }
    var rows;
    if (grouped) {
      /* 分组行用合并单元格，不额外加容器；组内顺序沿用当前 DETAIL_SORT */
      var gm = {}, gkeys = [];
      items.forEach(function (it) {
        var k = dayKey(it.at);
        if (!gm[k]) { gm[k] = []; gkeys.push(k); }
        gm[k].push(it);
      });
      gkeys.sort(function (a, b) { if (a === 'old') return 1; if (b === 'old') return -1; return a < b ? 1 : (a > b ? -1 : 0); });
      rows = gkeys.map(function (k) {
        return '<tr class="nb-grow"><td colspan="' + (showAt ? 7 : 6) + '"><span class="nb-growin">' + dayCalHtml(k) + '<span class="ngc-l">' + dayKeyLabel(k) + '</span><em>' + gm[k].length + ' 项</em></span></td></tr>'
          + gm[k].map(rowOf).join('');
      }).join('');
    } else {
      rows = items.map(rowOf).join('');
    }
    return '<table class="nb-table"><thead><tr>'
      + th('name', '名称') + (showAt ? th('at', '添加时间') : '') + th('q', '题目数') + th('done', '已答') + th('acc', '正确率') + th('wr', '错题')
      + '<th class="c-acts">操作</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }

  /* 考点文件夹的「详细信息」视图：这里是题目，不是题库（否则 ▤ 模式下会一片空白） */
  function qDetailsHtml(rows) {
    if (!rows || !rows.length) return '';
    var S = DETAIL_SORT || { key: 'at', dir: -1 };
    var grouped = dateGroupOn();
    function th(key, label) {
      var on = S.key === key;
      return '<th class="' + (on ? 'on' : '') + '" data-act="sort" data-v="' + key + '" title="点一下按「' + label + '」排序（再点一下倒过来）">'
        + label + (on ? (S.dir > 0 ? ' ▲' : ' ▼') : '') + '</th>';
    }
    var items = rows.map(function (r) {
      var k = SQM(tagQKey(r));
      var a = (typeof ANS === 'object' && ANS && ANS[k]) ? ANS[k] : null;
      var done = !!(a && !a.redo);
      var q = (r.virtualQ && r.virtualQ.qid) || '';
      return {
        id: r.id, key: k, at: +r.at || 0, q: q, name: (r.title || '').replace(/\s+/g, ' ').trim() || ('题目 ' + q),
        bank: r.bankName || '', done: done ? 1 : 0,
        ok: done && a.ok ? 1 : 0, wrong: (a && a.wrong) || 0
      };
    });
    var dir = S.dir > 0 ? 1 : -1;
    items.sort(function (x, y) {
      var v = 0;
      if (S.key === 'name') v = String(x.name).localeCompare(String(y.name), 'zh');
      else if (S.key === 'at') v = (x.at || 0) - (y.at || 0);
      else if (S.key === 'done') v = x.done - y.done;
      else if (S.key === 'wr') v = x.wrong - y.wrong;
      else if (S.key === 'acc') {
        var ax = x.done ? x.ok / Math.max(1, x.ok + x.wrong) : -1;
        var ay = y.done ? y.ok / Math.max(1, y.ok + y.wrong) : -1;
        v = ax - ay;
      }
      return (v * dir) || String(x.name).localeCompare(String(y.name), 'zh');
    });
    function row(it) {
      var mark = !it.done ? '·' : (it.ok ? '✔' : '✘');
      return '<tr class="nb-drow nb-q' + (it.wrong ? ' nb-on' : '') + '" data-tgq="' + E(it.id) + '" draggable="false">'
        + '<td class="nb-dname"><span class="nb-dic nb-dmark">' + mark + '</span>'
        + '<span class="nb-dtext">' + E(it.name) + '</span></td>'
        + '<td class="c-bank small muted">' + E(it.bank) + '</td>'
        + '<td class="c-state small muted">' + (it.done ? (it.ok ? '已答对' : '答错过') : '未做') + '</td>'
        + '<td class="c-wr num">' + (it.wrong || '—') + '</td>'
        + '<td class="nb-dacts c-acts"><button class="btn tiny primary" data-tgq="' + E(it.id) + '">' + (it.done ? '再做' : '做这题') + '</button></td>'
        + '</tr>';
    }
    var list;
    if (grouped) {
      var gs = [], byK = {};
      items.forEach(function (it) {
        var k = dayKey(it.at);
        if (!byK[k]) { byK[k] = { key: k, list: [] }; gs.push(byK[k]); }
        byK[k].list.push(it);
      });
      gs.sort(function (a, b) { if (a.key === 'old') return 1; if (b.key === 'old') return -1; return a.key < b.key ? 1 : (a.key > b.key ? -1 : 0); });
      list = gs.map(function (g) {
        return '<tr class="nb-grow"><td colspan="6"><span class="nb-growin">'
          + dayCalHtml(g.key) + '<span class="ngc-l">' + dayKeyLabel(g.key) + '</span><em>' + g.list.length + ' 项</em></span></td></tr>'
          + g.list.map(row).join('');
      }).join('');
    } else {
      list = items.map(row).join('');
    }
    return '<table class="nb-table nb-qtable"><thead><tr>'
      + th('name', '题目') + '<th class="c-bank">来源题库</th><th class="c-state">状态</th><th class="num">错</th><th class="c-acts">操作</th>'
      + '</tr></thead><tbody>' + list + '</tbody></table>';
  }

  /* 按当前视图包一层：图标 / 列表 / 详细信息（三套都从同一份数据来） */
  function viewWrap(iconHtml, listHtml, detHtml) {
    var v = viewMode();
    if (v === 'details') return '<div class="nb-details">' + detHtml + '</div>';
    if (v === 'list') return '<div class="nb-list">' + listHtml + '</div>';
    return '<div class="nb-icons nb-icons-' + iconSize() + '">' + iconHtml + '</div>';
  }

  /* ---------- 主页 AI 对话：默认折叠，点标题展开（状态存在本机） ---------- */
  var CHATOPEN_KEY = 'qbank.chatopen.v1';
  function chatOpen() {
    try { return localStorage.getItem(CHATOPEN_KEY) === '1'; } catch (e) { return false; }
  }
  function setChatOpen(v) {
    try { localStorage.setItem(CHATOPEN_KEY, v ? '1' : '0'); } catch (e) {}
  }
  function chatHomeHtml() {
    /* m26462：主页隐藏 AI 对话（chat.js 与其它入口保留，window.__CHAT_HOME_SHOW=true 可恢复） */
    if (!window.__CHAT_HOME_SHOW) return '';
    var on = chatOpen();
    return '<div class="chat-home' + (on ? ' on' : '') + '" id="chatHomeWrap">'
      + '<button class="chat-home-head" data-act="chatToggle" aria-expanded="' + (on ? 'true' : 'false') + '">'
      + '<span class="chh-ic">\ud83d\udcac</span>'
      + '<b>AI 对话</b>'
      + '<span class="chh-sub">问知识点 / 出题 / 分析题库</span>'
      + '<span class="chh-chev">' + (on ? '\u25be' : '\u25b8') + '</span>'
      + '</button>'
      + '<div class="chat-home-body"><div id="chatHome"></div></div>'
      + '</div>';
  }
  /* 进到文件夹里以后常驻在顶部的返回条：不用再滚回上面点「↑ 上一级」 */
  function hEscape(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function backBarHtml() {
    var p = [], c = byId(CUR), guard = 0;
    while (c && guard++ < 40) { p.unshift(TITLE(c)); c = byId(c.parent); }
    var full = p.join(' \u203a ');
    return '<div class="nb-backbar">'
      + '<button class="btn small" data-act="up" title="回到上一层">\u2039 返回</button>'
      + '<button class="btn small" data-act="homeup" title="回到最外层（根目录）">\u2302 根目录</button>'
      + '<button class="btn small" data-act="expandAll" title="展开 / 收起目录">\ud83d\uddc2 目录</button>'
      + '<span class="nb-backpath" title="' + hEscape(full) + '">' + hEscape(full) + '</span>'
      + '</div>';
  }
  var TREE_CLOSED_KEY = 'qbank.tree.closed.v1';
  function treeClosed() { try { return JSON.parse(localStorage.getItem(TREE_CLOSED_KEY) || '[]') || []; } catch (e) { return []; } }
  /* m24643：目录默认全部收起——只记「已经手动点开」的目录；老 key 保留不动 */
  var TREE_OPEN_KEY = 'qbank.tree.open.v1';
  function treeOpened() { try { var a = JSON.parse(localStorage.getItem(TREE_OPEN_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  function treeCount(id) {
    var n = dirBanks(id).length, sub = kids(id).length;
    return (sub ? sub + ' 子目录 · ' : '') + n + ' 题库';
  }
  function treeHtml() {
    ensure();
    var opened = treeOpened();
    function node(c) {
      var kk = kids(c.id);
      var open = opened.indexOf(c.id) >= 0;
      var h = '<div class="nt2-n' + (CUR === c.id ? ' on' : '') + '" data-tn="' + E(c.id) + '">'
        + '<div class="nt2-r">'
        + (kk.length
          ? '<button class="nt2-c' + (open ? ' open' : '') + '" data-trc="' + E(c.id) + '" aria-expanded="' + open + '" aria-label="展开或收起"></button>'
          : '<i class="nt2-dot"></i>')
        + '<button class="nt2-t" data-act="open" data-id="' + E(c.id) + '">' + E(TITLE(c)) + '</button>'
        + '<span class="nt2-m">' + treeCount(c.id) + '</span>'
        + '</div>';
      if (kk.length) {
        h += '<div class="nt2-k"' + (open ? '' : ' hidden') + '>'
          + kk.map(function (x) { return node(x); }).join('') + '</div>';
      }
      return h + '</div>';
    }
    var top = kids(null).map(function (c) { return node(c); }).join('');
    return '<input id="nbTreeQ" class="nt2-q" placeholder="筛选目录名…">'
      + '<div class="nt2" data-tree>'
      + '<div class="nt2-n nt2-root' + (CUR ? '' : ' on') + '" data-tn="">'
      + '<div class="nt2-r"><i class="nt2-dot"></i>'
      + '<button class="nt2-t' + (CUR ? '' : ' on') + '" data-act="open" data-id="">全部题库（根目录）</button>'
      + '<span class="nt2-m">' + dirBanks(null).length + ' 题库</span></div></div>'
      + (top ? '<div class="nt2-k nt2-top">' + top + '</div>' : '')
      + '</div>';
  }

  /* 折叠 / 展开：只改 DOM + 存偏好，不触发路由 */
  if (!window.__nt2Bound) {
    window.__nt2Bound = 1;
    document.addEventListener('click', function (e) {
      var b = e.target && e.target.closest && e.target.closest('[data-trc]');
      if (!b) return;
      e.preventDefault(); e.stopPropagation();
      var id = b.getAttribute('data-trc');
      var arr = treeOpened(), i = arr.indexOf(id);
      var willOpen = i < 0;
      if (willOpen) arr.push(id); else arr.splice(i, 1);
      try { localStorage.setItem(TREE_OPEN_KEY, JSON.stringify(arr)); } catch (er) {}
      var host = b.closest('.nt2-n');
      var k = host && host.querySelector(':scope > .nt2-k');
      if (k) { k.hidden = !willOpen; }
      b.classList.toggle('open', willOpen);
      b.setAttribute('aria-expanded', String(willOpen));
    }, true);
    document.addEventListener('input', function (e) {
      if (!e.target || e.target.id !== 'nbTreeQ') return;
      var box = document.getElementById('nbTree'); if (!box) return;
      var root = box.querySelector('.nt2'); if (!root) return;
      var Q = e.target.value.trim().toLowerCase();
      (function walk(el) {
        var r = el.querySelector(':scope > .nt2-r');
        var t = r && r.querySelector('.nt2-t');
        var name = t ? t.textContent.toLowerCase() : '';
        var hit = !!(Q && name.indexOf(Q) >= 0);
        var sub = false;
        Array.prototype.forEach.call(el.querySelectorAll(':scope > .nt2-k > .nt2-n'), function (ch) {
          if (walk(ch)) sub = true;
        });
        var show = !Q || hit || sub;
        el.hidden = !show;
        if (Q && show && sub) {
          var k = el.querySelector(':scope > .nt2-k');
          if (k) k.hidden = false;
        }
        return show;
      })(root);
    }, true);
  }

  /* ---------- 渲染入口：替换首页 ============
     由 app.js 的 renderHome() 在最后调用（见 catRenderHook）。
     策略：先让原首页正常渲染（它的统计 / 数据备份按钮都还在），
     然后把 .hero 到「数据备份」卡片之间的内容整段换成目录视图。 */
  function catRenderHook() {
    ensure();
    var view = document.getElementById('view');
    if (!view) return;
    var hero = view.querySelector('.hero');
    if (!hero) return;                       // 不是首页结构：不动
    var old = document.getElementById('nbHome');
    if (old) old.remove();                   // 重画时先把上一次的目录视图撤掉
    /* 记住停留的目录：只有本次打开页面还没定过位置时才读存档，
       否则会把 openDir() 刚设好的目录又顶回旧的 */
    if (!CUR_SET) {
      try {
        var stored = JSON.parse(localStorage.getItem(CUR_KEY));
        CUR = (stored && typeof stored.id === 'string') ? stored.id : null;
      } catch (e) { CUR = null; }
      CUR_SET = true;
      /* m24643：考点方案固定用考点树（进来先显示考点目录，点考点才显示题目）；
         上次停在某个考点文件夹里的存档会一进来就直接摊开题目，这里把它退回到上一层。 */
      try {
        if (tagModeNow()) {
          if (!window.__CAT_TAGVIEW) { window.__CAT_TAGVIEW = true; CAT = null; }
          ensure();
          if (CUR && /^(tgcat:|tgb:)/.test(CUR)) {
            CUR = null;
            try { localStorage.removeItem(CUR_KEY); } catch (eRM) {}
          }
        } else if (window.__CAT_TAGVIEW) {
          window.__CAT_TAGVIEW = false; CAT = null; ensure();
        }
      } catch (eTV2) {}
    }
    if (CUR && !byId(CUR)) CUR = null;

    var holder = document.createElement('div');
    holder.id = 'nbHome';
    holder.innerHTML = homeHtml();
    /* 刷新后直接停在考点文件夹（tgcat:）时：首屏题库/标签索引可能还没到位
       （banksSig 有 300ms 记忆），会误判成「这个目录还是空的」；
       等一拍索引就绪再重画一次（只补这一下，画出来就停）。 */
    try {
      if (CUR && isTagDir(CUR) && !((dirBanks(CUR) || []).length)) {
        var _tg0 = String(CUR), _tgtry = 0;
        var _tgtimer = setInterval(function () {
          _tgtry++;
          var still = false, ok = false;
          try { still = (CUR === _tg0 && isTagDir(_tg0)); ok = still && ((dirBanks(_tg0) || []).length > 0); } catch (eTG) {}
          if (!still || ok || _tgtry >= 13) {
            clearInterval(_tgtimer);
            if (ok) { try { repaintKeepY(); } catch (eTG2) {} }
          }
        }, 300);
      }
    } catch (eTG0) {}
    hero.parentNode.insertBefore(holder, hero);
    hookHome();
    /* 旧的平铺列表 / 常用按钮行 / 我的题库标题 / 空状态，全部撤掉 */
    var nodes = Array.prototype.slice.call(view.children);
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n === holder) continue;
      /* 首页里属于 app.js 的旧统计卡 / 列表 / 按钮行 / 空状态：一律撤掉。
         新的 hero、按钮行、目录视图都在 holder 里，不会误删。 */
      n.remove();
    }
    /* 兜底：只留 holder 和我们自己那块「数据备份」（含导出/导入按钮）。
       app.js 原首页的同名卡片是「会生成、但没人寻址」的，留着就会重复，所以这里显式清掉。 */
    var spare = [];
    Array.prototype.slice.call(document.querySelectorAll('#view .card')).forEach(function (c) {
      if (holder.contains(c)) return;                  // 我们自己的备份卡在 holder 里
      if (c.querySelector('#expAll') || c.querySelector('#impAll')) spare.push(c);
    });
    spare.forEach(function (c) { c.remove(); });
    bind(holder);
    if (SEARCH_FOCUS) {
      var sf = holder.querySelector('#nbSearch');
      var ae = document.activeElement;
      if (sf && Date.now() - (SEARCH_FOCUS.t || 0) < 1500 && (!ae || ae === document.body)) {
        try { sf.focus(); sf.setSelectionRange(SEARCH_FOCUS.s, SEARCH_FOCUS.e); } catch (e) {}
      }
      SEARCH_FOCUS = null;
    }
    aiAfterRender();
    if (typeof BF !== 'undefined' && BF.boot) BF.boot();
    /* AI 对话（chat.js）：主页每次重画后把对话卡片挂回来（对话记录 / 附件在 chat.js 里自己记着） */
    try { if (window.CHAT && CHAT.mountHome) CHAT.mountHome(holder); } catch (e) {}
    /* m27006：主页顶部不显示「已答 / 总题数」数字（进答题页时 app.js 会恢复显示） */
    try { var statEl = document.getElementById('stat'); if (statEl) { statEl.textContent = ''; statEl.style.display = 'none'; } } catch (eS) {}
  }

  /* ---------- 事件绑定（都在 holder 内，重渲染后重新绑一次） ---------- */
  function bind(host) {
    /* 「我的题库」右边的排序下拉：换一种排序就从头重画（页码回第 1 页） */
    var bsortSel = host.querySelector('#bankSortSel');
    if (bsortSel) bsortSel.onchange = function () { setBankSortMode(bsortSel.value, 0); HOME_PAGE = 1; repaint(); };
    var search = host.querySelector('#nbSearch');
    if (search) {
      var nbComposing = false;
      search.addEventListener('compositionstart', function () {
        nbComposing = true;
        clearTimeout(bind._t);                  /* 拼音候选阶段绝不能重画，否则选字会退回拼音 */
        clearTimeout(AI_TIMER); AI_TIMER = 0;
        aiAbort();
      });
      search.addEventListener('compositionend', function () {
        nbComposing = false;
        QUERY = search.value; HOME_PAGE = 1;
        if (document.activeElement === search) SEARCH_FOCUS = { s: search.selectionStart, e: search.selectionEnd, t: Date.now() };
        clearTimeout(bind._t);
        bind._t = setTimeout(function () { repaint(); }, 220);
      });
      search.addEventListener('input', function (e) {
        if (nbComposing || e.isComposing || e.keyCode === 229) return;
        QUERY = search.value; HOME_PAGE = 1;
        if (document.activeElement === search) SEARCH_FOCUS = { s: search.selectionStart, e: search.selectionEnd, t: Date.now() };
        clearTimeout(bind._t);
        bind._t = setTimeout(function () { repaint(); }, 220);
        clearTimeout(AI_TIMER); AI_TIMER = 0; aiAbort();   /* 打字不发 AI；回车才发 */
      });
      search.addEventListener('keydown', function (e) {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          QUERY = search.value; HOME_PAGE = 1;
          if (document.activeElement === search) SEARCH_FOCUS = { s: search.selectionStart, e: search.selectionEnd, t: Date.now() };
          repaint();
          if (AI_STATE.on) aiSchedule(QUERY, 0);
        }
      });
    }
    /* 临时套卷的简单搜索：输入防抖，重画后把焦点和滚动位置接回来 */
    var pSearch = host.querySelector('#nbPaperSearch');
    if (pSearch) {
      var pComposing = false;
      var applyPaper = function () {
        PAPER_Q = pSearch.value;
        PAPER_PAGE = 1;
        var y = window.scrollY || 0;
        repaint();
        setTimeout(function () {
          var el = document.getElementById('nbPaperSearch');
          if (el) {
            try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
            try { el.setSelectionRange(el.value.length, el.value.length); } catch (e3) {}
          }
          try { window.scrollTo(0, y); } catch (e4) {}
        }, 40);
      };
      pSearch.addEventListener('compositionstart', function () { pComposing = true; clearTimeout(bind._pt); });
      pSearch.addEventListener('compositionend', function () {
        pComposing = false; clearTimeout(bind._pt);
        bind._pt = setTimeout(applyPaper, 60);
      });
      pSearch.addEventListener('input', function (e) {
        if (pComposing || (e && (e.isComposing || e.keyCode === 229))) return;
        clearTimeout(bind._pt);
        bind._pt = setTimeout(applyPaper, 300);
      });
      pSearch.addEventListener('keydown', function (e) {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') { e.preventDefault(); clearTimeout(bind._pt); applyPaper(); }
      });
    }
    /* 翻页输入框按回车 = 点「跳」 */
    [['nbPageGo', '[data-act="pagego"]'], ['nbPaperPageGo', '[data-act="ppagego"]']].forEach(function (pair) {
      var inp = host.querySelector('#' + pair[0]);
      if (!inp) return;
      inp.addEventListener('keydown', function (e) {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key !== 'Enter') return;
        e.preventDefault();
        var b = host.querySelector(pair[1]);
        if (b) b.click();
      });
    });
    var aiBtn = host.querySelector('#nbAi');
    if (aiBtn) aiBtn.onclick = function (e) { e.preventDefault(); e.stopPropagation(); aiToggle(); };
    var toolsFold = host.querySelector('#nbToolsFold');
    if (toolsFold) toolsFold.addEventListener('toggle', function () { TOOLS_OPEN = toolsFold.open; });
    host.querySelectorAll('[data-crumb]').forEach(function (a) {
      a.onclick = function (e) { e.preventDefault(); openDir(a.dataset.crumb || null); };
    });
    host.querySelectorAll('[data-trow]').forEach(function (row) {
      row.onclick = function () {
        var inTree = !!(row.closest && row.closest('#nbTree'));
        /* 移动模式：点目录行 = 放进这个目录（目录树里的行除外，那是导航） */
        if (DRAG && !inTree) { dropInto(row.dataset.trow); return; }
        /* 批量模式：列表里的目录行也是「单击选中」（目录树 #nbTree 里的行除外，那是导航） */
        if (BATCH && row.dataset.trow && !inTree) { batToggleC(row.dataset.trow); batchRowPaint(row, 'cat', row.dataset.trow); return; }
        openDir(row.dataset.trow, inTree ? 'tree' : undefined);
      };
    });
    /* 7.1 目录树点不动：`#nbTree` 初始是空的，树节点是点「展开 / 收起目录树」
       （doAct('expandAll') → treeHtml()）之后才注入的，那些节点赶不上上面那轮绑定。
       这里给容器挂**一次**委托（用 __trowBound 防重复），以后注入多少节点都能点。 */
    var tree = host.querySelector('#nbTree');
    if (tree && !tree.__trowBound) {
      tree.__trowBound = true;
      tree.addEventListener('click', function (e) {
        var row = e.target.closest ? e.target.closest('[data-trow]') : null;
        if (row && tree.contains(row)) {
          if (!row.onclick) openDir(row.dataset.trow, 'tree');   /* 已经绑过 onclick 的行会自己带 tree 参数，别重复跳 */
          return;
        }
        var act = e.target.closest ? e.target.closest('[data-act="open"]') : null;
        if (act && tree.contains(act) && act.dataset.id !== undefined && !act.onclick) {
          var tid = act.dataset.id;
          if (tid && /^(tgcat:|tbs:|tbc:)/.test(String(tid)) && window.SIDE && typeof window.SIDE.openTagFolder === 'function' && window.SIDE.openTagFolder(tid)) return;
          openDir(tid, 'tree');
        }
      });
    }
    /* 兜底：万一还有别处（例如 app.js 自己那版首页）渲染出 data-start / data-delpaper 的按钮，
       也补上事件 —— 这两个属性以前没人读，套卷卡片上的「开始做题 / 删除套卷」点不动就是这么来的 */
    host.querySelectorAll('[data-delpaper]').forEach(function (el) {
      if (el.onclick) return;
      el.onclick = function (e) {
        e.preventDefault(); e.stopPropagation();
        if (typeof deletePaper === 'function') deletePaper(el.dataset.delpaper);
      };
    });
    host.querySelectorAll('[data-start]').forEach(function (el) {
      if (el.onclick) return;
      el.onclick = function (e) { e.preventDefault(); e.stopPropagation(); startBankWrapped(el.dataset.start); };
    });
    host.querySelectorAll('[data-act]').forEach(function (el) {
      el.onclick = function (e) {
        e.preventDefault(); e.stopPropagation();
        doAct(el.dataset.act, el.dataset.id, el, host);
      };
    });
    /* 再按 id 绑一遍：这一排按钮不管谁先渲染都能点 */
    var BY_ID = { toWrong: '#/wrong', toFav: '#/fav', toSearch: '#/search', toStats: '#/stats' };
    Object.keys(BY_ID).forEach(function (id) {
      var el = host.querySelector('#' + id);
      if (el && !el.onclick) el.onclick = function () { if (typeof go === 'function') go(BY_ID[id]); };
    });
    /* 数据备份卡里的「导出全部数据 / 导入数据（恢复）」：这张卡是我们自己重画的，
       app.js 原来绑好的那份节点已经被上面撤掉了，所以必须在这里补绑，否则点了没反应 */
    var exA = host.querySelector('#expAll');
    if (exA && !exA.onclick) exA.onclick = function () { if (typeof exportAllData === 'function') exportAllData(); };
    var imA = host.querySelector('#impAll');
    var imF = host.querySelector('#impAllFile');
    if (imA && imF && !imA.onclick) imA.onclick = function () { imF.click(); };
    if (imF && !imF.onchange && typeof importAllData === 'function') imF.onchange = function (e) { importAllData(e); };
    /* 双击 / 单击卡片：进入目录、开始刷题 */
    host.querySelectorAll('.nb-dir:not(.nb-drow)').forEach(function (row) {
      row.addEventListener('dblclick', function () { if (!DRAG) openDir(row.dataset.cat); });
      row.addEventListener('click', function (e) {
        if (e.target.closest('[data-act]')) return;
        if (e.detail > 1) return;
        if (dragSticky()) return;              // 长按选中后，这一下点击不算「打开」
        /* 移动模式：点目录 = 放进这个目录（长按选中之后，「拖进分类」在触屏上就靠这一下） */
        if (DRAG) { e.preventDefault(); dropInto(row.dataset.cat); return; }
        /* 批量模式：单击 = 选中这个目录，双击才是进去（跟资源管理器一样） */
        if (BATCH) { batToggleC(row.dataset.cat); batchRowPaint(row, 'cat', row.dataset.cat); return; }
        openDir(row.dataset.cat);
      });
    });
    host.querySelectorAll('.nb-bank:not(.nb-drow)').forEach(function (row) {
      row.addEventListener('dblclick', function () {
        if (DRAG) return;
        if (BATCH) { batToggle(row.dataset.bank); batchRowPaint(row, 'bank', row.dataset.bank); return; }
        startBankWrapped(row.dataset.bank);
      });
      row.addEventListener('click', function (e) {
        if (e.target.closest('[data-act]')) return;
        if (e.detail > 1) return;
        if (DRAG) { T('移动模式：点目录卡片放进它，或点上面的「放到这里」选目标'); return; }
        if (BATCH) { batToggle(row.dataset.bank); batchRowPaint(row, 'bank', row.dataset.bank); return; }   // 批量模式下点卡片 = 选中 / 取消
        if (dragSticky()) return;
        startBankWrapped(row.dataset.bank);
      });
    });
    /* 列表视图的题库行 / 详细信息表格的行：跟图标视图同一套点击规矩
       （以前这些行本体没绑点击，只有角落那几个按钮能点） */
    host.querySelectorAll('.nb-lbank, .nb-drow').forEach(function (row) {
      if (row.__nbRowBound) return;
      row.__nbRowBound = true;
      row.addEventListener('click', function (e) {
        if (e.target.closest('[data-act]')) return;
        var ref = cardRefOf(row);
        if (!ref) return;
        if (DRAG) {
          if (ref.kind === 'cat') dropInto(ref.id);
          else T('移动模式：点目录行放进它，或点上面的「放到这里」选目标目录');
          return;
        }
        if (BATCH) {
          if (e.detail > 1) return;
          if (ref.kind === 'cat') batToggleC(ref.id); else batToggle(ref.id);
          batchRowPaint(row, ref.kind, ref.id);
          return;
        }
        if (ref.kind === 'cat') openDir(ref.id); else startBankWrapped(ref.id);
      });
    });
    /* 考点目录里的题目行 / 题目卡：点一下直接开始做这道题 */
    host.querySelectorAll('.nb-lq, .nb-q').forEach(function (row) {
      if (row.__nbQBound) return;
      row.__nbQBound = true;
      row.addEventListener('click', function (e) {
        if (e.target.closest('[data-act="del"], [data-act="menu"]')) return;
        var id = row.dataset.tgq; if (id) { e.preventDefault(); openTagQ(id); }
      });
    });
    attachDrag(host);
    attachMarquee(host);
  }

  function startBankWrapped(id) {
    QUERY = '';
    /* 标签方案里的「题目行」：打开整个标签的题集，但直接停在这道题上 */
    try {
      if (String(id || '').indexOf('tgq:') === 0 && window.SCM && SCM.tagQById) {
        var vq = SCM.tagQById(id);
        if (vq && vq.virtualQ) {
          QZ.cur = vq.virtualQ.qid;
          if (QZ.filter && QZ.filter !== 'all') QZ.filter = 'all';
          id = SCM.tgBankId(vq.virtualTag);
        }
      }
    } catch (eTq) {}
    if (typeof startBank === 'function') startBank(id);
  }

  /* 方案九：⏱ 模拟考试 —— 只给题库卡片加一个入口，`exam.js` 一行不改。
     题数 × 60 秒（西综 180 题 / 180 分钟那个口径），打乱顺序后交给 makePaper，
     它会自己跳 #/exam/。 */
  function startExam(id) {
    var b = bankOf(id); if (!b || !b.questions.length) return;
    var keys = b.questions.map(function (q) { return kOf(b, q); });
    for (var i = keys.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = keys[i]; keys[i] = keys[j]; keys[j] = t;
    }
    /* 自己填时长：默认按「1 题 1 分钟」，填 0 就是不限时 */
    var def = keys.length;
    var v = window.prompt('这场模拟考试限时多少分钟？（默认 ' + def + ' 分钟，填 0 = 不限时）', String(def));
    if (v == null) return;
    var mins = Math.max(0, Math.min(600, Math.round(+v || 0)));
    if (typeof makePaper === 'function') makePaper(b.title + ' · 模拟考试', keys, { exam: true, duration: mins * 60 });
  }

  function openDir(id, from) {
    /* 考点方案里：点进 tgcat:/tgb: 文件夹 → 临时用考点树；回根目录 → 换回真实题库树。
       否则考点目录不在「真实题库树」里，点开只剩一个空壳（用户报的「只有文件夹和数量，里面打不开」）。 */
    try {
      if (tagModeNow()) {
        /* m24643：考点 / 系统方案固定用考点树——点考点文件夹要能点开看到里面的题目，
           不能退回「真实题库树」变成只有文件夹数量的空壳 */
        if (!window.__CAT_TAGVIEW) { window.__CAT_TAGVIEW = true; CAT = null; }
      }
    } catch (eTV) {}
    ensure();
    if (id && !byId(id)) id = null;
    CUR = id || null;
    CUR_SET = true;
    QUERY = '';
    HOME_PAGE = 1;
    try { localStorage.setItem(CUR_KEY, JSON.stringify({ id: CUR, ts: Date.now() })); } catch (e) {}
    /* 记下滚动位置：重画后原样还原。以前这里会 scrollTo/scrollIntoView，
       手机上就是「点一下就瞬移」的元凶 —— 现在一律不动。 */
    var y0 = 0;
    try { y0 = window.scrollY || window.pageYOffset || 0; } catch (eY) {}
    if (from === 'tree') TREE_OPEN = true;    /* 点进文件夹后目录树保持展开：页面一点不动 */
    var view = document.getElementById('view');
    var h0 = view ? (view.offsetHeight || 0) : 0;
    if (view && h0) view.style.minHeight = h0 + 'px';   /* 先撑住容器高度，避免重画瞬间滚动位置被夹回、闪一下 */
    repaint();
    try { syncBackFab(); } catch (eF2) {}
    /* 点完树里那一行，按钮节点已经没了；不 blur 的话焦点掉到 body 上，
       手机上一按空格 / 一滑就整页乱跑 */
    try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (eB) {}
    try { window.scrollTo(0, y0); } catch (eS) {}
    try {
      requestAnimationFrame(function () {
        if (view) view.style.minHeight = '';
        var max = Math.max(0, (document.documentElement.scrollHeight || 0) - (window.innerHeight || 0));
        window.scrollTo(0, Math.min(y0, max));
      });
    } catch (eS2) {}
  }

  /* 内部重画：调 app.js 的全局 render 重画首页（不能叫 render，否则同名自我递归） */
  function repaint() {
    try { if (typeof window.render === 'function') window.render(); } catch (e) {}
    try { syncBackFab(); } catch (eF) {}
  }

  /* 左下角悬浮「‹ 返回」：在文件夹里一直看得见（sticky 在这个站里会被祖先的 transform 打断），
     点一下回上一层，不滚动页面。 */
  function syncBackFab() {
    /* m23601：去掉左下角悬浮「‹ 返回」（首页尤其不该出现；layer 返回走上方面包屑 / 侧栏） */
    var el = document.getElementById('nbBackFab');
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  /* ---------- 菜单与动作 ---------- */
  /* 主界面翻页：重画后把滚动位置放回去，别翻一页就被甩到顶部 */
  function paperShownRefresh(page) {
    var all = (typeof allBanks === 'function' ? allBanks() : []).filter(function (b) { return b.paper; });
    var q = PAPER_Q.trim().toLowerCase();
    var shown = q ? all.filter(function (b) { return String(b.title || '').toLowerCase().indexOf(q) >= 0; }) : all;
    var per = HOME_PER || 10;
    return shown.slice((page - 1) * per, page * per);
  }
  function repaintKeepY() {
    var y = window.scrollY || window.pageYOffset || 0;
    var view = document.getElementById('view');
    var h0 = view ? (view.offsetHeight || 0) : 0;
    /* 重画前先撑住容器高度：不然列表瞬间变矮 → 浏览器把滚动位置夹回去 → 画面闪一下再被 setTimeout 拉回原处 */
    if (view && h0) view.style.minHeight = h0 + 'px';
    repaint();
    try { window.scrollTo(0, y); } catch (e) {}
    try {
      requestAnimationFrame(function () {
        if (view) view.style.minHeight = '';
        try { window.scrollTo(0, y); } catch (e2) {}
      });
    } catch (e3) {}
  }

  /* m26462：排序 / 日期分组 / 翻页只重画列表区（#nbBody），不再整页重建 —— 点一下不再「刷新」闪一下 */
  function refreshHomeBody() {
    var holder = document.getElementById('nbHome');
    var cur = holder && holder.querySelector('#nbBody');
    if (!cur) { repaintKeepY(); return; }
    var y = window.scrollY || window.pageYOffset || 0;
    try {
      var tmp = document.createElement('div');
      tmp.innerHTML = homeHtml();
      var next = tmp.querySelector('#nbBody');
      if (!next) { repaintKeepY(); return; }
      cur.innerHTML = next.innerHTML;
      bind(cur);
      try { syncBackFab(); } catch (eA) {}
      try {
        var maxY = Math.max(0, (document.documentElement.scrollHeight || 0) - (window.innerHeight || 0));
        var ty = Math.min(y, maxY);
        if (Math.abs((window.scrollY || window.pageYOffset || 0) - ty) > 2) window.scrollTo(0, ty);
      } catch (eB) {}
    } catch (e) { try { repaintKeepY(); } catch (e2) {} }
  }

  /* m26462：每日复习 ⋯ 菜单的开关动画 + 延后天数二级面板 */
  function srsMenuShow(on) {
    var m = document.getElementById('srsMenu');
    if (!m) return;
    try { clearTimeout(m.__hideT); } catch (e0) {}
    if (on) {
      m.hidden = false;
      m.classList.remove('open');
      try { void m.offsetWidth; } catch (e1) {}
      requestAnimationFrame(function () { m.classList.add('open'); });
    } else {
      m.classList.remove('open');
      m.__hideT = setTimeout(function () { if (!m.classList.contains('open')) m.hidden = true; }, 150);
    }
  }
  function srsMenuPane(days) {
    var a = document.getElementById('srsMenuMain');
    var b = document.getElementById('srsMenuDays');
    if (a) a.hidden = !!days;
    if (b) b.hidden = !days;
  }

  function doAct(act, id, el, host) {
    switch (act) {
      case 'open': {
        var inTree = !!(el && el.closest && el.closest('#nbTree'));
        if (inTree && id && /^(tgcat:|tbs:|tbc:)/.test(String(id)) && window.SIDE && typeof window.SIDE.openTagFolder === 'function' && window.SIDE.openTagFolder(id)) break;
        openDir(id || null, inTree ? 'tree' : undefined);
        break;
      }
      case 'page': {
        var pn = (el && el.dataset && el.dataset.n) || 'next';
        if (pn === 'next') HOME_PAGE = (HOME_PAGE || 1) + 1;
        else if (pn === 'prev') HOME_PAGE = (HOME_PAGE || 1) - 1;
        else HOME_PAGE = parseInt(pn, 10) || 1;
        HOME_PAGE = Math.max(1, HOME_PAGE);
        refreshHomeBody();
        break;
      }
      case 'pagego': {
        var pi = document.getElementById('nbPageGo');
        HOME_PAGE = Math.max(1, parseInt(pi && pi.value, 10) || 1);
        refreshHomeBody();
        break;
      }
      case 'ppage': {
        var ppn = (el && el.dataset && el.dataset.n) || 'next';
        if (ppn === 'next') PAPER_PAGE = (PAPER_PAGE || 1) + 1;
        else if (ppn === 'prev') PAPER_PAGE = (PAPER_PAGE || 1) - 1;
        else PAPER_PAGE = parseInt(ppn, 10) || 1;
        PAPER_PAGE = Math.max(1, PAPER_PAGE);
        repaintKeepY();
        break;
      }
      case 'ppagego': {
        var pp = document.getElementById('nbPaperPageGo');
        PAPER_PAGE = Math.max(1, parseInt(pp && pp.value, 10) || 1);
        repaintKeepY();
        break;
      }
      case 'chatAll': {
        var chatIds = CUR ? [CUR].concat(descIds(CUR)) : null;
        var chatList = bankList().filter(function (b) { return !b.paper && (!chatIds || chatIds.indexOf(b.cat) >= 0); });
        var chatN = (window.CHAT && CHAT.addRef) ? CHAT.addRef({ banks: chatList.map(function (b) { return b.id; }), cats: [] }) : 0;
        if (chatN) T('已加进 AI 对话：' + chatN + ' 个题库');
        else if (!window.CHAT) T('对话模块没加载');
        else T('这些题库已经在对话里了');
        break;
      }
      /* 7.2 视图切换：卡片 ▦ / 列表 ☰（存 qbank.view.v1，刷新记住） */
      case 'view': setViewMode(el && el.dataset ? el.dataset.v : 'icon'); HOME_PAGE = 1; repaint(); break;
      case 'isize': setIconSize(el && el.dataset ? el.dataset.v : 'md'); HOME_PAGE = 1; repaint(); break;
      case 'sort': sortDetail(el && el.dataset ? el.dataset.v : 'name'); refreshHomeBody(); break;
      case 'bsort': {
        var sb = (el && el.dataset && el.dataset.v) || 'name';
        var sd = BSORT_DEF_DIR[sb] || 1;
        setBankSortMode(sb, sd);
        DETAIL_SORT.key = sb === 'added' ? 'at' : (sb === 'count' ? 'q' : 'name');
        DETAIL_SORT.dir = sd;
        HOME_PAGE = 1; refreshHomeBody();
        break;
      }
      case 'bsortdir': {
        if (DETAIL_SORT.key === 'name' || DETAIL_SORT.key === 'at' || DETAIL_SORT.key === 'q') {
          DETAIL_SORT.dir = -DETAIL_SORT.dir;
          setBankSortMode(DETAIL_SORT.key === 'at' ? 'added' : (DETAIL_SORT.key === 'q' ? 'count' : 'name'), DETAIL_SORT.dir);
        } else {
          bumpBankSortDir();
        }
        HOME_PAGE = 1; refreshHomeBody();
        break;
      }
      case 'showdate': setShowDate(!showDate()); refreshHomeBody(); break;
      case 'dategroup': setDateGroup(!dateGroupOn()); HOME_PAGE = 1; refreshHomeBody(); break;
      case 'datepick': DATE_PICK = !DATE_PICK; refreshHomeBody(); break;
      case 'dateset': DATE_FILTER = (el && el.dataset && el.dataset.v) || ''; DATE_PICK = false; HOME_PAGE = 1; refreshHomeBody(); break;
      case 'up': openDir(byId(CUR) ? byId(CUR).parent : null); break;
      case 'homeup': openDir(null); break;
      case 'chatToggle':
        var onNow = !chatOpen();
        setChatOpen(onNow);
        var wr = document.getElementById('chatHomeWrap');
        if (wr) {
          wr.classList.toggle('on', onNow);
          var hd = wr.querySelector('.chat-home-head');
          if (hd) {
            hd.setAttribute('aria-expanded', onNow ? 'true' : 'false');
            var ch = hd.querySelector('.chh-chev'); if (ch) ch.textContent = onNow ? '\u25be' : '\u25b8';
          }
          if (onNow) {
            try { if (window.CHAT && CHAT.mountHome) CHAT.mountHome(wr); } catch (eC) {}
            var lg = document.getElementById('chatLog');
            if (lg) setTimeout(function () { lg.scrollTop = lg.scrollHeight; }, 60);
          }
        }
        break;
      case 'newcat': askNewCat(); break;
      case 'newbank': if (typeof go === 'function') go('#/import'); break;
      case 'start': startBankWrapped(id); break;
      /* 临时套卷 / 模拟试卷的删除（app.js 的 deletePaper，会清掉套卷作答并记墓碑） */
      case 'delpaper': if (typeof deletePaper === 'function') deletePaper(id); break;
      /* 临时套卷批量管理 */
      case 'pman': PAPER_MANAGE = true; PAPER_SEL = {}; repaint(); break;
      case 'pexit': PAPER_MANAGE = false; PAPER_SEL = {}; repaint(); break;
      case 'psel':
        if (PAPER_SEL[id]) delete PAPER_SEL[id]; else PAPER_SEL[id] = 1;
        repaint(); break;
      case 'pall': {
        var pg = parseInt(PAPER_PAGE, 10) || 1;
        paperShownRefresh(pg).forEach(function (b) { PAPER_SEL[b.id] = 1; });
        repaint(); break;
      }
      case 'pinv': {
        var ipg = parseInt(PAPER_PAGE, 10) || 1;
        paperShownRefresh(ipg).forEach(function (b) { if (PAPER_SEL[b.id]) delete PAPER_SEL[b.id]; else PAPER_SEL[b.id] = 1; });
        repaint(); break;
      }
      case 'pdel':
        if (typeof deletePapers === 'function' && deletePapers(Object.keys(PAPER_SEL))) { PAPER_SEL = {}; PAPER_MANAGE = false; repaint(); }
        break;
      case 'pexp':
        if (typeof exportPapers === 'function') exportPapers(Object.keys(PAPER_SEL));
        break;
      case 'prem': {
        var pb = null;
        (typeof allBanks === 'function' ? allBanks() : []).forEach(function (x) { if (x.id === id) pb = x; });
        var cur = pb ? pb.title : '';
        var nt = prompt('给这个' + (pb && pb.exam ? '试卷' : '套卷') + '改个名字：', cur);
        if (nt != null && String(nt).trim() && String(nt).trim() !== cur) {
          if (typeof renamePaper === 'function' && renamePaper(id, nt)) { T('已改名'); repaint(); }
        }
        break;
      }
      case 'wrong': if (typeof QZ !== 'undefined') QZ.filter = 'wrong'; startBankWrapped(id); break;
      case 'rand': if (typeof randomPaper === 'function') randomPaper([bankOf(id)], 30); break;
      case 'move': askMoveBank(id); break;
      /* 批量管理 */
      case 'batch': BATCH = { sel: {}, cat: {} }; DRAG = null; LOCK = false; hideChatSlot(); CHAT_SEL = null; hideChatSelBar(); T('批量管理：单击题库 / 目录选中，双击目录进去接着选'); repaint(); break;
      case 'batchExit': BATCH = null; repaint(); break;
      case 'batchDir': batPickDir(id); break;
      case 'bAll': if (!BATCH) break; visibleBanks().forEach(function (b) { BATCH.sel[b.id] = 1; }); visibleCats().forEach(function (c) { BATCH.cat[c.id] = 1; }); repaintKeepY(); break;
      case 'bInv': if (!BATCH) break; visibleBanks().forEach(function (b) { if (BATCH.sel[b.id]) delete BATCH.sel[b.id]; else BATCH.sel[b.id] = 1; }); visibleCats().forEach(function (c) { if (BATCH.cat[c.id]) delete BATCH.cat[c.id]; else BATCH.cat[c.id] = 1; }); repaintKeepY(); break;
      case 'bMove': askBatchMove(); break;
      case 'bDel': askBatchDel(); break;
      case 'bExport': batchExport(); break;
      case 'more': bankMenu(id); break;
      case 'menu': catMenu(id); break;
      case 'mergebanks': mergeBanksFlow(); break;
      case 'dropshow': askMoveByPick(); break;
      case 'dropcancel': DRAG = null; LOCK = false; hideChatSlot(); repaint(); break;
      /* 首页那排按钮：走这里跳转，不靠 app.js 在 renderHome 里的 id 绑定
         （它绑的是被我们替换掉的那一排，绑完那些节点就被撤了，所以以前点不动） */
      case 'go': if (typeof go === 'function' && el && el.dataset.hash) go(el.dataset.hash); break;
      case 'resume': var lp2 = (typeof lastPos === 'function') ? lastPos() : null; if (lp2) startBankWrapped(lp2.bank.id); break;
      case 'srsmenu': {
        var mS = document.getElementById('srsMenu');
        if (mS) {
          var willOpen = mS.hidden;
          if (willOpen) srsMenuPane(false);
          srsMenuShow(willOpen);
          if (!window.__srsMenuAway) {
            window.__srsMenuAway = 1;
            document.addEventListener('click', function (ev) {
              var mm = document.getElementById('srsMenu'); if (!mm || mm.hidden) return;
              if (ev.target && ev.target.closest && (ev.target.closest('#srsMenu') || ev.target.closest('[data-act="srsmenu"]'))) return;
              srsMenuShow(false);
            }, true);
          }
        }
        break;
      }
      case 'srsdefer-open': srsMenuPane(true); break;
      case 'srsdefer-back': srsMenuPane(false); break;
      case 'srsdefer': {
        var dD = +(el && el.dataset && el.dataset.d) || 7;
        srsMenuShow(false);
        if (typeof window.srsDeferAll === 'function') window.srsDeferAll(dD);
        break;
      }
      case 'srsdefer-cancel': {
        srsMenuShow(false);
        if (typeof window.srsDeferCancel === 'function') window.srsDeferCancel();
        break;
      }
      case 'srspause': {
        srsMenuShow(false);
        if (typeof window.srsPauseSet === 'function') window.srsPauseSet(!(typeof window.srsPauseOn === 'function' && window.srsPauseOn()));
        break;
      }
      case 'review': if (typeof startReview === 'function') startReview(+(el && el.dataset.n) || 60); break;
      case 'randall': if (typeof randomPaper === 'function') randomPaper(bankList(), 30); break;
      case 'help': if (typeof showHelp === 'function') showHelp(); break;
      case 'notes': if (typeof go === 'function') go('#/notes'); break;
      case 'expandAll':
        var t = host.querySelector('#nbTree');
        if (t) {
          var open = t.style.display === 'none';
          TREE_OPEN = open;
          t.style.display = open ? 'block' : 'none';
          if (open) {
            if (!t.innerHTML) t.innerHTML = treeHtml();
            /* 打开目录树也不滚页面（原来 scrollIntoView 会自己滑一段） */
          }
          try { if (host && host.blur) host.blur(); } catch (e3) {}
        }
        break;
      default: break;
    }
  }

  function askNewCat() {
    var parent = CUR;
    var pTxt = parent ? pathOf(parent).map(TITLE).join(' › ') : '根目录（顶层）';
    BFUI.prompt({
      title: '新建分类',
      label: '分类名称（可以随时改名）',
      placeholder: '例如：药理 / 第一章 总论',
      hint: '将创建在：' + pTxt + '。想要子目录，先进到那个目录里再点「＋ 新建分类」。',
      choices: parent ? [{ label: '建在根目录（顶层）', value: '__ROOT__' }] : [],
      test: function (v) { return v ? '' : '名称不能为空'; }
    }).then(function (v) {
      if (v == null) return;
      if (v === '__ROOT__') { CUR = null; askNewCatRoot(); return; }
      var nid = createCat(parent, v);
      saveCats({ quiet: false });
      T('已新建分类「' + v + '」');
      /* 新建后进到新目录，但不要弹回页面最上面；滚到「全部题库」这一块 */
      if (nid) openDir(nid, 'newcat');
    });
  }
  function askNewCatRoot() {
    BFUI.prompt({
      title: '新建分类（建在根目录）',
      label: '分类名称',
      placeholder: '例如：西医综合',
      test: function (v) { return v ? '' : '名称不能为空'; }
    }).then(function (v) {
      if (v == null) return;
      createCat(null, v);
      saveCats();
      T('已新建分类「' + v + '」');
    });
  }

  /* ---------- 导出目录下所有题目（单文件 ZIP，store 模式，不压缩） ---------- */
  function crc32(buf) {
    var table = crc32.t;
    if (!table) {
      table = crc32.t = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        table[n] = c >>> 0;
      }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xFF];
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function zipStore(files) {
    var enc = new TextEncoder();
    var parts = [], central = [], offset = 0;
    function u16(n) { return [n & 255, (n >>> 8) & 255]; }
    function u32(n) { n = n >>> 0; return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]; }
    files.forEach(function (f) {
      var nameB = enc.encode(f.name), data = enc.encode(f.text), crc = crc32(data);
      var local = u32(0x04034b50).concat(u16(20), u16(0x0800), u16(0), u16(0), u16(0),
        u32(crc), u32(data.length), u32(data.length), u16(nameB.length), u16(0));
      parts.push(new Uint8Array(local), nameB, data);
      var cd = u32(0x02014b50).concat(u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0),
        u32(crc), u32(data.length), u32(data.length), u16(nameB.length), u16(0), u16(0),
        u16(0), u16(0), u32(0), u32(offset));
      central.push(new Uint8Array(cd), nameB);
      offset += local.length + nameB.length + data.length;
    });
    var cdSize = central.reduce(function (s, a) { return s + a.length; }, 0);
    var end = u32(0x06054b50).concat(u16(0), u16(0), u16(files.length), u16(files.length),
      u32(cdSize), u32(offset), u16(0));
    return new Blob(parts.concat(central, [new Uint8Array(end)]), { type: 'application/zip' });
  }

  /* 导出统计行：作答次数 / 错误次数 / 正确率。
     只在用户选了「带上统计」时才有；没做过的题写「还没做过」，不要写 0%。 */
  function qsStatLine(bank, q) {
    var a = null;
    try { a = ANS[kOf(bank, q)]; } catch (e) { a = null; }
    if (!a || !a.tries) return '统计：还没做过';
    var tries = +a.tries || 0, wrong = +a.wrong || 0;
    var line = '统计：作答 ' + tries + ' 次 · 错 ' + wrong + ' 次 · 正确率 ' + rateOf(a) + '%';
    if (a.fixed) line += ' · 已订正';
    if (a.grade) line += ' · 自评' + a.grade;
    if (a.ts) {
      var d = new Date(a.ts);
      line += ' · 最近 ' + d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
    }
    return line;
  }

  /* 是不是「做错过」的题（与答题卡里的「做错」同一口径：错 1 次以上就算） */
  function qsIsWrong(bank, q) {
    try { var a = ANS[kOf(bank, q)]; return !!(a && (+a.wrong) > 0); } catch (e) { return false; }
  }

  function qsMarkdown(bank, opt) {
    var stat = !!(opt && opt.stat);
    var only = (opt && typeof opt.only === 'function') ? opt.only : null;
    var out = ['# ' + (bank.title || '题库'), ''];
    if (stat) out.push('> 含作答统计（作答次数 / 错误次数 / 正确率，取本机答题记录）', '');
    (bank.questions || []).filter(function (q) { return !only || only(q); }).forEach(function (q, i) {
      var stem = String(q.stem || q.title || q.q || q.name || '').replace(/\s+/g, ' ').trim();
      out.push('## ' + (i + 1) + '. ' + stem);
      (q.options || []).forEach(function (o, k) { out.push('ABCDEFGHIJKL'[k] + '. ' + String(o).replace(/\s+/g, ' ').trim()); });
      var ans = q.answer || q.ans || q.correct || '';
      if (Array.isArray(ans)) ans = ans.join('');
      if (ans) out.push('答案：' + ans);
      if (stat) out.push(qsStatLine(bank, q));
      var ex = q.explain || q.exp || q.analysis || '';
      if (ex) out.push('解析：' + String(ex).replace(/\s+/g, ' ').trim());
      out.push('');
    });
    return out.join('\n');
  }

  /* 侧边栏（side.js）与答题卡（app.js）的导出也要能带统计：把这两个helper暴露到全局 */
  try {
    window.__qsStatLine = qsStatLine;
    window.__qsMarkdown = qsMarkdown;
    window.__qsIsWrong = qsIsWrong;
    window.__qsSafeName = safeName;
  } catch (e) {}

  function safeName(s) { return String(s || '').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 80) || '未命名'; }

  function exportCatQs(id, opt) {
    var c = byId(id); if (!c) return;
    var ids = [id].concat(descIds(id));
    var inTree = {}; ids.forEach(function (x) { inTree[x] = 1; });
    var banks = bankList().filter(function (b) { return b.cat != null && inTree[b.cat] && (b.questions || []).length; });
    if (!banks.length) { T('这个目录下还没有题目'); return; }
    if (!opt) {
      /* 先问一句要不要带统计——用户在系统分类下导出时明确要这个开关 */
      var nQ = banks.reduce(function (s2, b) { return s2 + (b.questions || []).length; }, 0);
      var nDone = 0, nWrong = 0;
      banks.forEach(function (b) {
        (b.questions || []).forEach(function (q) {
          try { var a = ANS[kOf(b, q)]; if (a && a.tries) nDone++; } catch (e) {}
          if (qsIsWrong(b, q)) nWrong++;
        });
      });
      BFUI.pick({
        desc: '这个目录共 ' + banks.length + ' 个题库、' + nQ + ' 题' + (nDone ? ('，其中 ' + nDone + ' 题有作答记录') : '，还没有作答记录')
          + (nWrong ? ('；做错过的题 ' + nWrong + ' 道（含已订正的）') : '；还没有做错过的题'),
        items: [
          { value: 'plain', label: '📄 导出全部题目', note: '全部 ' + banks.length + ' 个题库 · ' + nQ + ' 题 · 题干 / 选项 / 答案 / 解析' },
          { value: 'stat', label: '📊 导出全部题目 + 作答统计', note: '全部 ' + nQ + ' 题 · 每题多一行「作答 N 次 · 错 M 次 · 正确率 P%」' },
          { value: 'wrong', label: '🔥 只导出错题', note: nWrong ? ('做错过 ≥1 次的 ' + nWrong + ' 题（含已订正的，订正过也算错题）· 每个题库一个 .md，打包成 ZIP') : '还没有做错过的题（做错过的题才会导出来）' }
        ]
      }).then(function (v) {
        if (!v) return;
        if (v === 'wrong') exportCatQs(id, { wrong: true, stat: true });
        else exportCatQs(id, { stat: v === 'stat' });
      });
      return;
    }
    var stat = !!opt.stat;
    var wrongOnly = !!opt.wrong;
    var top = safeName(c.title);
    var files = [];
    var nOut = 0;
    banks.forEach(function (b) {
      var sub = safeName(b.title || '题库');
      var only = wrongOnly ? function (q) { return qsIsWrong(b, q); } : null;
      var md = qsMarkdown(b, { stat: stat, only: only });
      var cnt = (b.questions || []).filter(function (q) { return !only || only(q); }).length;
      if (wrongOnly && !cnt) return;
      nOut += cnt;
      files.push({ name: top + '/' + sub + (wrongOnly ? '（错题）' : '') + '.md', text: md });
    });
    if (!files.length) { T('这个目录里还没有做错的题'); return; }
    var blob = zipStore(files);
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = top + (wrongOnly ? '-错题.zip' : (stat ? '-题目（含统计）.zip' : '-题目.zip'));
    document.body.appendChild(a); a.click(); a.remove();
    T(wrongOnly ? ('已导出 ' + nOut + ' 道错题') : ('已导出 ' + banks.length + ' 个题库' + (stat ? '（含作答统计）' : '')));
  }

  /* 题库卡片 ⋯ 菜单里的「导出这个题库」：与侧边栏「导出该考点题目」同一套 Markdown / 作答统计 / 只导出错题 口径 */
  function exportBankQs(id, opt) {
    var b = bankOf(id); if (!b) return;
    var qs = (b.questions || []).slice();
    if (!qs.length) { T('这个题库里还没有题目'); return; }
    if (!opt) {
      var nDone = 0, nWrong = 0;
      qs.forEach(function (q) {
        try { var a = ANS[kOf(b, q)]; if (a && a.tries) nDone++; } catch (e) {}
        if (qsIsWrong(b, q)) nWrong++;
      });
      BFUI.pick({
        desc: '这个题库共 ' + qs.length + ' 题' + (nDone ? ('，其中 ' + nDone + ' 题有作答记录') : '，还没有作答记录')
          + (nWrong ? ('；做错过的题 ' + nWrong + ' 道（含已订正的）') : '；还没有做错过的题'),
        items: [
          { value: 'plain', label: '📄 导出全部题目', note: '全部 ' + qs.length + ' 题 · 题干 / 选项 / 答案 / 解析' },
          { value: 'stat', label: '📊 导出全部题目 + 作答统计', note: '全部 ' + qs.length + ' 题 · 每题多一行「作答 N 次 · 错 M 次 · 正确率 P%」' },
          { value: 'wrong', label: '🔥 只导出错题', note: nWrong ? ('做错过 ≥1 次的 ' + nWrong + ' 题（含已订正的，订正过也算错题）') : '还没有做错过的题（做错过的题才会导出来）' }
        ]
      }).then(function (v) {
        if (!v) return;
        if (v === 'wrong') exportBankQs(id, { wrong: true, stat: true });
        else exportBankQs(id, { stat: v === 'stat' });
      });
      return;
    }
    var stat = !!opt.stat, wrongOnly = !!opt.wrong;
    var only = wrongOnly ? function (q) { return qsIsWrong(b, q); } : null;
    var cnt = qs.filter(function (q) { return !only || only(q); }).length;
    if (!cnt) { T('这个题库里还没有做错的题'); return; }
    var md = qsMarkdown(b, { stat: stat, only: only });
    var blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = safeName(b.title || '题库') + (wrongOnly ? '-错题' : (stat ? '-题目（含统计）' : '-题目')) + '.md';
    document.body.appendChild(a); a.click(); a.remove();
    T(wrongOnly ? ('已导出 ' + cnt + ' 道错题') : ('已导出 ' + cnt + ' 题' + (stat ? '（含作答统计）' : '')));
  }

  function catMenu(id) {
    var c = byId(id); if (!c) return;
    var treeIds = [id].concat(descIds(id));
    var inTree = {}; treeIds.forEach(function (x) { inTree[x] = 1; });
    var treeBanks = bankList().filter(function (b) { return b.cat != null && inTree[b.cat]; });
    BFUI.pick({
      items: [
        { value: 'exportqs', label: '⬇ 导出该目录的题目', note: treeBanks.length + ' 个题库 · ' + treeBanks.reduce(function (s, b) { return s + (b.questions || []).length; }, 0) + ' 题' },
        { value: 'rename', label: '重命名' },
        { value: 'newsub', label: '在这里新建子目录' },
        { value: 'move', label: '移动到其它目录…' },
        { value: 'deldeep', label: '删除目录' }
      ]
    }).then(function (v) {
      if (v === 'exportqs') exportCatQs(id);
      else if (v === 'rename') {
        BFUI.prompt({ title: '重命名目录', label: '新名称', value: c.title, test: function (x) { return x ? '' : '名称不能为空'; } })
          .then(function (nv) { if (nv == null) return; renameCat(id, nv); saveCats(); T('已改名为「' + nv + '」'); });
      } else if (v === 'newsub') {
        BFUI.prompt({ title: '新建子目录', label: '子目录名称', test: function (x) { return x ? '' : '名称不能为空'; } })
          .then(function (nv) { if (nv == null) return; createCat(id, nv); saveCats(); T('已新建子目录「' + nv + '」'); });
      } else if (v === 'move') askMoveCat(id);
      else if (v === 'deldeep') askDelCatDeep(id);
    });
  }

  function askMoveCat(id) {
    var bad = descIds(id);
    var items = [{ value: '__ROOT__', label: '🏠 顶层（移出所有目录）' }];
    catsAll().forEach(function (c) {
      if (bad.indexOf(c.id) >= 0) return;
      items.push({ value: c.id, label: pathOf(c.id).map(TITLE).join(' › '), note: dirBanks(c.id).length + ' 个题库' });
    });
    BFUI.pick({ title: '把「' + TITLE(byId(id)) + '」移动到…', desc: '不能移动到自己或自己的子目录里。', items: items })
      .then(function (v) {
        if (v == null) return;
        var ok = moveCat(id, v === '__ROOT__' ? null : v);
        if (!ok) { T('不能移动到自己的子目录里'); return; }
        saveCats();
        T('已移动');
      });
  }

  function askDelCat(id) {
    var c = byId(id); if (!c) return;
    var subs = kids(id), bs = dirBanks(id);
    var parent = c.parent || null;
    BFUI.confirm({
      title: '删除分类「' + c.title + '」？',
      html: '删除后：<br>'
        + '· ' + subs.length + ' 个子目录会移到' + (parent ? '上一级目录' : '顶层') + '<br>'
        + '· ' + bs.length + ' 个题库会移到' + (parent ? '上一级目录' : '顶层') + '<br>'
        + '<span class="muted">题目本身和作答记录不会丢，只是换个位置放。</span>',
      okText: '删除分类',
      danger: true
    }).then(function (ok) {
      if (!ok) return;
      /* 先把内容挪走，再删节点，保证没有孤儿 */
      subs.forEach(function (k) { k.parent = parent; });
      bs.forEach(function (b) {
        b.cat = parent;
        var raw = toRaw(b.id);
        if (raw) raw.cat = parent;
        syncBankToLocal(b.id);
      });
      CAT = CAT.filter(function (x) { return x.id !== id; });
      catDrop(id);                                   /* 留墓碑：不记的话同步一拉就复活 */
      if (CUR === id) CUR = parent;
      if (typeof invalidateBanks === 'function') invalidateBanks();
      saveCats();
      T('已删除分类，内容已移到' + (parent ? '上一级' : '顶层'));
    });
  }

  /* 真删题库（只删自建）：作答记录 / 收藏 / 自定义解析 + 墓碑一起清，返回删掉的题数 */
  function purgeBanks(list) {
    var qn = 0;
    (list || []).forEach(function (b) {
      if (!b || b.source !== 'local') return;
      b.questions.forEach(function (q) {
        var k = kOf(b, q);
        delete ANS[k]; delete FAV[k]; delete NOTES[k];
        tombAdd('ans', k); tombAdd('fav', k); tombAdd('note', k);
        qn++;
      });
      if (typeof LOCAL !== 'undefined' && Array.isArray(LOCAL)) {
        LOCAL = LOCAL.filter(function (x) { return x.id !== b.id; });
      }
      try { if (window.bankDrop) window.bankDrop(b.id); } catch (e) {}
      try { if (window.TAGS && TAGS.dropBank) TAGS.dropBank(b.id); } catch (e) {}
      try { localStorage.removeItem('qbank.last.' + b.id); } catch (e) {}
    });
    if (qn) {
      if (typeof invalidateBanks === 'function') invalidateBanks();
      try { if (typeof writeLS === 'function') writeLS('qbank.local.v2', LOCAL); } catch (e) {}
      if (typeof saveAns === 'function') saveAns();
      if (typeof saveFav === 'function') saveFav();
      if (typeof saveNotes === 'function') saveNotes();
      notifyFile();
    }
    return qn;
  }

  /* 给 AI 对话用的删题库入口：只删自建题库，返回删了什么（撤销由 chat.js 快照负责） */
  /* 一键合并题库：选一个「主题库」，其余题库的题并进去；每道题的作答 / 收藏 /
     自定义解析 / 口诀都按新键搬过去（bankId#qid 变了，不搬就等于丢），同题干的去重。 */
  /* 题库菜单里的「合并题库」：先问跟谁合并，再走原来的合并流程 */
  function mergeFromBank(id) {
    if (typeof LOCAL === 'undefined' || !Array.isArray(LOCAL) || LOCAL.length < 2) { T('至少要有两个题库才能合并'); return; }
    var b = bankOf(id); if (!b) return;
    var others = LOCAL.filter(function (x) { return x.id !== id; });
    BFUI.pick({
      title: '合并题库：跟谁合并？',
      desc: '选一个题库并进「' + TITLE(b) + '」（同一道题只留一份；作答 / 收藏 / 解析 / 口诀跟着题一起搬）',
      items: others.map(function (x) { return { label: TITLE(x), note: ((x.questions || []).length) + ' 题', value: x.id }; })
    }).then(function (srcId) { if (srcId) doMergeBanks(id, [srcId]); });
  }

  function mergeBanksFlow() {
    if (typeof LOCAL === 'undefined' || !Array.isArray(LOCAL) || LOCAL.length < 2) { T('至少要有两个题库才能合并'); return; }
    BFUI.pick({
      title: '合并题库：先选「主题库」',
      desc: '其它被选中的题库会并进它，然后整体消失。题目上的作答记录、收藏、解析、口诀会跟着题一起搬过去。',
      items: LOCAL.map(function (b) {
        return { label: TITLE(b), note: ((b.questions || []).length) + ' 题', value: b.id };
      })
    }).then(function (id) { if (id) mergePickSources(id); });
  }
  function mergePickSources(targetId) {
    var t = bankOf(targetId); if (!t) return;
    var others = (LOCAL || []).filter(function (b) { return b.id !== targetId; });
    if (!others.length) { T('没有别的题库可以并进来'); return; }
    var mask = document.createElement('div');
    mask.className = 'mask bfMask';
    var sheet = document.createElement('div');
    sheet.className = 'sheet bfSheet';
    sheet.setAttribute('role', 'dialog');
    sheet.innerHTML = '<h3 class="bfTitle">并进「' + E(TITLE(t)) + '」的题库</h3>'
      + '<div class="hint bfDesc">勾选的题库会把题目交给「' + E(TITLE(t)) + '」，然后整个题库消失（不可撤销，建议先导出备份）。</div>'
      + '<div class="mkList">' + others.map(function (b, i) {
        return '<label class="mkRow"><input type="checkbox" data-mksrc="' + E(b.id) + '"><span class="mkT">' + E(TITLE(b)) + '</span>'
          + '<span class="mkN">' + ((b.questions || []).length) + ' 题</span></label>';
      }).join('') + '</div>'
      + '<div class="actions"><button class="btn primary" data-mkok="1">合并</button><button class="btn" data-mkno="1">取消</button></div>';
    mask.appendChild(sheet);
    document.body.appendChild(mask);
    void mask.offsetWidth;
    mask.classList.add('show');
    function close() { mask.classList.remove('show'); setTimeout(function () { mask.remove(); }, 180); }
    sheet.querySelector('[data-mkno]').onclick = close;
    mask.addEventListener('click', function (ev) { if (ev.target === mask) close(); });
    sheet.querySelector('[data-mkok]').onclick = function () {
      var ids = Array.prototype.slice.call(sheet.querySelectorAll('[data-mksrc]:checked')).map(function (x) { return x.dataset.mksrc; });
      if (!ids.length) { T('先勾一个题库'); return; }
      close();
      doMergeBanks(targetId, ids);
    };
  }
  function doMergeBanks(targetId, srcIds) {
    /* 注意：bankOf() 走 allBanks()，那里 normalizeBank 出来的是副本，改它不会落盘。
       合并必须直接改 LOCAL 里的原始对象，改完再 writeLS。 */
    function rawBank(id) {
      var arr = (typeof LOCAL !== 'undefined' && Array.isArray(LOCAL)) ? LOCAL : [];
      for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i];
      return null;
    }
    var t = rawBank(targetId); if (!t) return;
    if (!Array.isArray(t.questions)) t.questions = [];
    var moved = 0, dedupe = 0, total = 0;
    srcIds.forEach(function (sid) {
      var s = rawBank(sid); if (!s || s === t) return;
      (s.questions || []).forEach(function (q) {
        total++;
        var stemN = String(q.stem || '').trim();
        var dup = t.questions.some(function (x) { return String(x.stem || '').trim() === stemN; });
        if (dup) { dedupe++; return; }
        var qq = JSON.parse(JSON.stringify(q));
        var oldK = s.id + '#' + q.id;
        if (t.questions.some(function (x) { return String(x.id) === String(qq.id); })) {
          qq.id = String(qq.id) + '-m' + Math.random().toString(36).slice(2, 5);   /* 题号撞了换一个 */
        }
        var newK = t.id + '#' + qq.id;
        [['ans', ANS], ['fav', FAV], ['note', NOTES], ['qtn', (typeof QTN !== 'undefined' ? QTN : null)]].forEach(function (pair) {
          var name = pair[0], box = pair[1];
          if (!box || box[oldK] == null) return;
          box[newK] = box[oldK];
          delete box[oldK];
          /* 旧键记为「已删」：mergeWrite 是并集写入，不记墓碑会把旧键从存档里又捞回来；
             新键若以前被删过，得把墓碑撤掉，否则并集写入时会被当成「已删」。 */
          if (typeof tombAdd === 'function') tombAdd(name, oldK);
          if (typeof tombDel === 'function') tombDel(name, newK);
        });
        /* 标签走 TAGS 的门面：它自己管落盘和墓碑 */
        try {
          if (typeof TAGS !== 'undefined' && TAGS && TAGS.of && TAGS.set) {
            var tl = TAGS.of(oldK);
            if (tl && tl.length) { TAGS.set(newK, tl); TAGS.set(oldK, []); }
          }
        } catch (e) {}
        if (t.paper == null && s.paper != null) t.paper = s.paper;
        t.questions.push(qq);
        moved++;
      });
    });
    LOCAL = (LOCAL || []).filter(function (b) { return srcIds.indexOf(b.id) < 0; });
    srcIds.forEach(function (id) { try { if (window.bankDrop) window.bankDrop(id); } catch (e) {} });   /* 合并掉的原题库也算删除 */
    try { if (typeof writeLS === 'function') writeLS('qbank.local.v2', LOCAL); } catch (e) {}
    if (typeof invalidateBanks === 'function') invalidateBanks();
    try { if (typeof saveAns === 'function') saveAns(); } catch (e) {}
    try { if (typeof saveFav === 'function') saveFav(); } catch (e) {}
    try { if (typeof saveNotes === 'function') saveNotes(); } catch (e) {}
    try { if (typeof saveQtn === 'function') saveQtn(); } catch (e) {}
    notifyFile();
    T('合并完成：搬进 ' + moved + ' 题' + (dedupe ? '，跳过重复 ' + dedupe + ' 题' : '') + (total !== moved + dedupe ? '，异常 ' + (total - moved - dedupe) + ' 题' : ''), 3200, 'ok');
    repaint();
  }
  function deleteBanksPublic(ids) {
    var list = (ids || []).map(function (id) { return bankOf(id); })
      .filter(function (b) { return b && b.source === 'local' && !b.paper; });
    if (!list.length) return { n: 0, q: 0, titles: [] };
    var qn = purgeBanks(list);
    try { if (typeof writeLS === 'function') writeLS('qbank.local.v2', LOCAL); } catch (e) {}
    return { n: list.length, q: qn, titles: list.map(function (b) { return b.title; }) };
  }

  /* 删除目录（连内容一起删）：自己 + 所有子孙目录 + 子树里所有题库，一次清干净 */
  function askDelCatDeep(id) {
    var c = byId(id); if (!c) return;
    var ids = [id].concat(descIds(id));
    var set = {}; ids.forEach(function (x) { set[x] = 1; });
    var all = bankList().filter(function (b) { return b.cat != null && set[b.cat]; });
    var dels = all.filter(function (b) { return b.source === 'local'; });
    var keep = all.filter(function (b) { return b.source !== 'local'; });
    var qn = 0; dels.forEach(function (b) { qn += b.questions.length; });
    var upTxt = c.parent ? '上一级目录' : '顶层';
    var names = dels.slice(0, 8).map(function (b) { return E(b.title); }).join('、') + (dels.length > 8 ? ' 等 ' + dels.length + ' 个' : '');
    BFUI.confirm({
      title: '删除这个目录？',
      html: (dels.length
          ? '会一起删除 <b>' + dels.length + ' 个题库 / ' + qn + ' 题</b>。'
          : '目录里没有自建题库。')
        + '不可恢复。'
        + (keep.length ? '<div class="small muted" style="margin-top:6px">另有 ' + keep.length + ' 个内置题库会移到' + upTxt + '。</div>' : ''),
      okText: '删除',
      danger: true
    }).then(function (ok) {
      if (!ok) return;
      var n = purgeBanks(dels);
      /* 内置题库不能删：挪到上一级免得成孤儿（必须改原始对象，副本改了不生效） */
      keep.forEach(function (b) {
        b.cat = c.parent || null;
        var raw = toRaw(b.id);
        if (raw) raw.cat = c.parent || null;
        syncBankToLocal(b.id);
      });
      CAT = CAT.filter(function (x) { return !set[x.id]; });                            // 整棵子树一起删
      ids.forEach(catDrop);                                                            // 留墓碑，别让同步把目录补回来
      if (CUR && set[CUR]) CUR = c.parent || null;
      if (typeof invalidateBanks === 'function') invalidateBanks();
      saveCats();
      try { if (typeof writeLS === 'function') writeLS('qbank.local.v2', LOCAL); } catch (e) {}
      notifyFile();
      T('已删除 ' + ids.length + ' 个目录、' + dels.length + ' 个题库（' + n + ' 题）'
        + (keep.length ? '，' + keep.length + ' 个内置题库已移到' + upTxt : ''));
      repaint();
    });
  }

  /* 移动题库：先选目标目录（含搜索），再决定是否连带作答记录 */
  function askMoveBank(id) {
    var b = bankOf(id); if (!b) return;
    if (b.paper) { T('临时套卷不能移动'); return; }
    var items = [{ value: '__ROOT__', label: '🏠 顶层（根目录）' }];
    catsAll().forEach(function (c) {
      items.push({ value: c.id, label: pathOf(c.id).map(TITLE).join(' › '), note: dirBanks(c.id).length + ' 个题库' });
    });
    /* 允许顺手新建一个目录 */
    items.unshift({ value: '__NEW__', label: '＋ 新建一个分类再放进去…' });
    BFUI.pick({ title: '把「' + b.title + '」移动到…', desc: '选题库要放进的目录。', items: items })
      .then(function (v) {
        if (v == null) return;
        if (v === '__NEW__') {
          BFUI.prompt({ title: '新建分类', label: '分类名称', placeholder: '例如：药理 / 抗菌药' })
            .then(function (name) {
              if (name == null) return;
              var nid = createCat(CUR, name);
              applyMoveBank(id, nid);
            });
          return;
        }
        applyMoveBank(id, v === '__ROOT__' ? null : v);
      });
  }
  function applyMoveBank(id, dir) {
    var b = bankOf(id);
    if (!moveBank(id, dir)) { T('移动失败'); return; }
    saveBankOrder();
    var where = dir ? pathOf(dir).map(TITLE).join(' › ') : '顶层';
    T('已把「' + b.title + '」移到 ' + where);
    repaint();
  }
  function saveBankOrder() {
    try {
      if (typeof LOCAL !== 'undefined' && Array.isArray(LOCAL)) {
        LOCAL.forEach(function (raw) {                 // 把缓存里的 cat/ord 全部同步回原始对象
          if (!raw || !raw.id) return;
          var b = null;
          try { b = bankOf(raw.id); } catch (e) { b = null; }
          if (!b) return;
          raw.cat = b.cat == null ? null : b.cat;
          if (b.ord == null) delete raw.ord; else raw.ord = b.ord;
          /* 改名 / 改副标题也要写回原始对象：旧版只同步 cat/ord，
             名字改了只留在缓存副本里，刷新后重新读 localStorage 又变回旧名 —— 这就是「改不了题库名字」 */
          if (b.title) raw.title = b.title;
          if (b.subtitle == null) delete raw.subtitle; else raw.subtitle = b.subtitle;
        });
      }
      if (typeof writeLS === 'function') writeLS('qbank.local.v2', LOCAL);
    } catch (e) {}
    if (typeof invalidateBanks === 'function') invalidateBanks();
    notifyFile();
  }

  /* 拖拽移动（用「先选中、再点目标」的两步法，手机上比长按拖好按）；
     批量模式下带的是一批（选中的题库 + 目录）。 */
  function askMoveByPick() {
    if (!DRAG) return;
    var banks = (DRAG.banks || []).slice(), cats = (DRAG.cats || []).slice();
    if (!banks.length && !cats.length && DRAG.id) {
      if (DRAG.type === 'cat') cats = [DRAG.id]; else banks = [DRAG.id];
    }
    var banned = {};
    cats.forEach(function (cid) { banned[cid] = 1; descIds(cid).forEach(function (d) { banned[d] = 1; }); });
    var items = [{ value: '__ROOT__', label: '🏠 顶层（根目录）' }];
    catsAll().forEach(function (c) {
      if (banned[c.id]) return;
      items.push({ value: c.id, label: pathOf(c.id).map(TITLE).join(' › '), note: dirBanks(c.id).length + ' 个题库' });
    });
    var n = banks.length + cats.length;
    BFUI.pick({ title: n > 1 ? ('把选中的 ' + n + ' 项移动到…') : '移动到…', items: items }).then(function (v) {
      if (v == null) return;
      dropInto(v === '__ROOT__' ? null : v);
    });
  }

  function bankMenu(id) {
    var b = bankOf(id); if (!b) return;
    var isLocal = b.source === 'local';
    var items = [
      { value: 'start', label: '开始 / 继续刷题' },
      { value: 'aichat', label: '💬 让 AI 分析这个题库', note: '带上你的作答记录，总结易错点 / 知识点' },
      { value: 'qlist', label: '🗂 题目管理：看题 / 删题', note: isLocal ? '一张张读题，勾选后批量删掉不要的题' : '内置题库只能看，不能删' },
      { value: 'modeSpeed', label: '⚡ 速刷模式', note: '判完自动跳下一题' },
      { value: 'modeRecite', label: '📖 背题模式', note: '直接看答案 + 解析，不记作答' },
      { value: 'modeExam', label: '⏱ 模拟考试', note: b.questions.length + ' 题 · 限时 ' + b.questions.length + ' 分钟' },
      { value: 'move', label: '移动到其它目录…' },
      { value: 'mergebank', label: '合并题库（并进这个题库）', note: '选一个题库并进来；同一道题只留一份' },
      { value: 'export', label: '📄 导出这个题库（Markdown；可选带统计 / 只导出错题）' }
    ];
    if (isLocal) {
      items.push({ value: 'rename', label: '改名 / 改说明' });
      items.push({ value: 'edit', label: '编辑题目内容' });
      items.push({ value: 'del', label: '删除题库', note: '不可恢复' });
    }
    BFUI.pick({ title: b.title, desc: b.questions.length + ' 题', items: items })
      .then(function (v) {
        if (v === 'start') startBankWrapped(id);
        else if (v === 'aichat') { if (window.CHAT) CHAT.openBank(id); else T('对话模块没加载'); }
        else if (v === 'qlist') { if (typeof go === 'function') go('#/qlist/' + id); }
        else if (v === 'modeSpeed') { if (typeof setLook === 'function') setLook('quizMode', 'speed'); startBankWrapped(id); }
        else if (v === 'modeRecite') { if (typeof setLook === 'function') setLook('quizMode', 'recite'); startBankWrapped(id); }
        else if (v === 'modeExam') startExam(id);
        else if (v === 'move') askMoveBank(id);
        else if (v === 'export') exportBankQs(id);
        else if (v === 'rename') askRenameBank(id);
        else if (v === 'edit') editBank(id);
        else if (v === 'del') askDelBank(id);
        else if (v === 'mergebanks') mergeBanksFlow();
        else if (v === 'mergebank') mergeFromBank(id);
      });
  }

  function askRenameBank(id) {
    var b = bankOf(id); if (!b) return;
    BFUI.prompt({ title: '改名', label: '题库名称', value: b.title, test: function (v) { return v ? '' : '名称不能为空'; } })
      .then(function (v) {
        if (v == null) return;
        b.title = v;
        saveBankOrder();
        T('已改名');
        repaint();
      });
  }
  function editBank(id) {
    var b = bankOf(id); if (!b) return;
    if (typeof SS !== 'undefined') {
      SS.set('editing', b.id);
      SS.set('importText', JSON.stringify({ id: b.id, title: b.title, subtitle: b.subtitle, questions: b.questions }, null, 2));
    }
    if (typeof go === 'function') go('#/import');
  }
  function askDelBank(id) {
    var b = bankOf(id); if (!b) return;
    BFUI.confirm({
      title: '删除题库「' + b.title + '」？',
      html: '该题库的作答记录、收藏、自定义解析也会一起清掉，<b>不可恢复</b>。',
      okText: '删除', danger: true
    }).then(function (ok) {
      if (!ok) return;
      b.questions.forEach(function (q) {
        var k = kOf(b, q);
        delete ANS[k]; delete FAV[k]; delete NOTES[k];
        tombAdd('ans', k); tombAdd('fav', k); tombAdd('note', k);
      });
      if (typeof LOCAL !== 'undefined') LOCAL = LOCAL.filter(function (x) { return x.id !== b.id; });
      try { if (window.bankDrop) window.bankDrop(b.id); } catch (e) {}
      try { localStorage.removeItem('qbank.last.' + b.id); } catch (e) {}
      if (typeof invalidateBanks === 'function') invalidateBanks();
      try { if (typeof writeLS === 'function') writeLS('qbank.local.v2', LOCAL); } catch (e) {}
      if (typeof saveAns === 'function') saveAns();
      if (typeof saveFav === 'function') saveFav();
      if (typeof saveNotes === 'function') saveNotes();
      notifyFile();
      T('已删除');
      repaint();
    });
  }

  /* ---------- 批量动作 ---------- */
  function batPickDir(cid) {
    if (!BATCH) return;
    var ids = [cid].concat(descIds(cid));
    var n = 0;
    ids.forEach(function (d) {
      dirBanks(d).forEach(function (b) {
        if (b.paper || BATCH.sel[b.id]) return;
        BATCH.sel[b.id] = 1; n++;
      });
    });
    T(n ? ('已选中 ' + n + ' 个题库') : '这个目录里没有还没选的题库');
    repaint();
  }
  function askBatchMove() {
    if (!BATCH) return;
    var bs = batBanks(), cs = batCatList();
    if (!bs.length && !cs.length) { T('先选中要移动的题库 / 目录'); return; }
    /* 目标里排掉「选中的目录自己 + 它的子目录」，否则会把目录塞进自己里面 */
    var banned = {};
    cs.forEach(function (c) { banned[c.id] = 1; descIds(c.id).forEach(function (d) { banned[d] = 1; }); });
    var items = [{ value: '__ROOT__', label: '🏠 顶层（根目录）' }];
    catsAll().forEach(function (c) {
      if (banned[c.id]) return;
      items.push({ value: c.id, label: pathOf(c.id).map(TITLE).join(' › '), note: dirBanks(c.id).length + ' 个题库' });
    });
    var desc = bs.slice(0, 4).map(function (b) { return b.title; }).join('、')
      + (bs.length > 4 ? ' 等 ' + bs.length + ' 个题库' : '')
      + (cs.length ? (bs.length ? '、' : '') + cs.slice(0, 4).map(TITLE).join('、') + (cs.length > 4 ? ' 等 ' + cs.length + ' 个目录' : '') : '');
    BFUI.pick({ title: '把这些移动到…', desc: desc, items: items }).then(function (v) {
      if (v == null) return;
      var dir = v === '__ROOT__' ? null : v;
      var n = 0;
      bs.forEach(function (b) { if (moveBank(b.id, dir)) n++; });
      cs.forEach(function (c) { if (moveCat(c.id, dir)) n++; });
      saveBankOrder();
      try { saveCats(); } catch (e) {}
      BATCH = null;
      T('已移动 ' + n + ' 项到 ' + (dir ? pathOf(dir).map(TITLE).join(' › ') : '顶层'));
      repaint();
    });
  }
  function askBatchDel() {
    if (!BATCH) return;
    var bs = batBanks(), cs = batCatList();
    if (!bs.length && !cs.length) { T('先选中要删除的题库 / 目录'); return; }
    var dels = bs.filter(function (b) { return b.source === 'local'; });
    var skip = bs.length - dels.length;
    /* 目录只删【空目录】（没有子目录、也没直接挂题库）—— 避免“删个目录连题库一起没了”这种不可逆事故 */
    var cdels = cs.filter(function (c) { return !kids(c.id).length && !dirBanks(c.id).length; });
    var cskip = cs.length - cdels.length;
    if (!dels.length && !cdels.length) { T(skip ? '内置题库不能删除' : '选中的目录都不是空的（先清空里面再删）'); return; }
    var names = dels.slice(0, 8).map(function (b) { return E(b.title); }).join('、') + (dels.length > 8 ? ' 等 ' + dels.length + ' 个' : '');
    var cnames = cdels.slice(0, 8).map(function (c) { return E(TITLE(c)); }).join('、') + (cdels.length > 8 ? ' 等 ' + cdels.length + ' 个' : '');
    BFUI.confirm({
      title: '删除选中的 ' + dels.length + ' 个题库' + (cdels.length ? ' + ' + cdels.length + ' 个空目录' : '') + '？',
      html: (dels.length ? names + '<br>它们下面所有题目的作答记录、收藏、自定义解析也会一起清掉，' : '')
        + (cdels.length ? '目录：' + cnames + '<br>' : '')
        + '<b>不可恢复</b>。'
        + (skip || cskip ? '<div class="small muted" style="margin-top:6px">'
          + (skip ? '另有 ' + skip + ' 个内置题库会跳过（不能删）。' : '')
          + (cskip ? (skip ? ' ' : '') + '另有 ' + cskip + ' 个非空目录会跳过（先清空里面再删）。' : '')
          + '</div>' : ''),
      okText: '全部删除', danger: true
    }).then(function (ok) {
      if (!ok) return;
      var qn = 0;
      dels.forEach(function (b) {
        b.questions.forEach(function (q) {
          var k = kOf(b, q);
          delete ANS[k]; delete FAV[k]; delete NOTES[k];
          tombAdd('ans', k); tombAdd('fav', k); tombAdd('note', k);
          qn++;
        });
        if (typeof LOCAL !== 'undefined') LOCAL = LOCAL.filter(function (x) { return x.id !== b.id; });
        try { if (window.bankDrop) window.bankDrop(b.id); } catch (e) {}
        try { localStorage.removeItem('qbank.last.' + b.id); } catch (e) {}
      });
      /* 空目录删掉（只从分类表里摘掉；里面本来就是空的，没有子目录也没题库） */
      cdels.forEach(function (c) {
        for (var i = CAT.length - 1; i >= 0; i--) { if (CAT[i].id === c.id) CAT.splice(i, 1); }
      });
      try { saveCats(); } catch (e) {}
      if (typeof invalidateBanks === 'function') invalidateBanks();
      try { if (typeof writeLS === 'function') writeLS('qbank.local.v2', LOCAL); } catch (e) {}
      if (typeof saveAns === 'function') saveAns();
      if (typeof saveFav === 'function') saveFav();
      if (typeof saveNotes === 'function') saveNotes();
      notifyFile();
      BATCH = null;
      T('已删除 ' + dels.length + ' 个题库（' + qn + ' 题）' + (cdels.length ? ' + ' + cdels.length + ' 个空目录' : '') + (skip ? '，跳过 ' + skip + ' 个内置题库' : '') + (cskip ? '，跳过 ' + cskip + ' 个非空目录' : ''));
      repaint();
    });
  }
  function batchExport() {
    if (!BATCH) return;
    var bs = batBanks();
    if (!bs.length) { T('先点题库卡片选中要导出的题库'); return; }
    var raw = [], catIds = {}, qn = 0;
    bs.forEach(function (b) {
      qn += b.questions.length;
      raw.push({ id: b.id, title: b.title, subtitle: b.subtitle, source: b.source, cat: b.cat == null ? null : b.cat, ord: b.ord, questions: b.questions });
      pathOf(b.cat || null).forEach(function (c) { catIds[c.id] = 1; });
    });
    var catsOut = [];
    catsAll().forEach(function (c) { if (catIds[c.id]) catsOut.push({ id: c.id, title: c.title, parent: c.parent == null ? null : c.parent, order: +c.order || 0 }); });
    var tsTag = '';
    try { tsTag = (typeof stamp === 'function') ? stamp() : String(Date.now()); } catch (e) { tsTag = String(Date.now()); }
    if (typeof download !== 'function') { T('这个浏览器不支持直接保存文件'); return; }
    download('刷题站-题库-' + raw.length + '个-' + tsTag + '.json',
      JSON.stringify({ app: 'shuati', version: 2, exported: new Date().toISOString(), note: '刷题站·批量导出 ' + raw.length + ' 个题库', banks: raw, cats: catsOut, answers: {}, favs: {}, notes: {}, fixes: {}, papers: [] }),
      'application/json');
    T('已导出 ' + raw.length + ' 个题库（' + qn + ' 题）');
  }

  /* ---------- 拖拽 ---------- */
  /* 长按选中的那一刻会立刻重画，紧接着手指抬起产生的 click 会落在新节点上：
     用这个时间戳把「刚选中」的 600ms 内的点击忽略掉，免得一长按就跳进题库。 */
  var DRAG_AT = 0;
  var LP_MENU_AT = 0;               /* 长按弹菜单后，抑制手指抬起产生的 click */
  document.addEventListener('click', function (e) {
    if (Date.now() < LP_MENU_AT) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  function dragSticky() { return !!DRAG && (Date.now() - DRAG_AT) < 600; }
  function setDrag(d) { DRAG = d; DRAG_AT = Date.now(); }
  /* 卡片 → { kind:'bank'|'cat', id }。图标 / 列表 / 详细信息三种视图的字段名不一样，这里统一 */
  function cardRefOf(el) {
    if (!el || !el.dataset) return null;
    if (el.dataset.bank) return { kind: 'bank', id: el.dataset.bank };
    if (el.dataset.cat) return { kind: 'cat', id: el.dataset.cat };
    if (el.dataset.trow && el.classList && el.classList.contains('nb-ldir')) return { kind: 'cat', id: el.dataset.trow };
    return null;
  }
  /* 开始拖时带上「一批」：批量模式下拖一个已选中的条目 = 把选中的一起搬走 */
  function dragSet(ref) {
    var banks = [], cats = [];
    if (ref.kind === 'bank') banks = [ref.id]; else cats = [ref.id];
    var batch = false, chat = false;
    if (!BATCH && CHAT_SEL && ((ref.kind === 'bank' && CHAT_SEL.banks[ref.id]) || (ref.kind === 'cat' && CHAT_SEL.cats[ref.id]))) {
      banks = Object.keys(CHAT_SEL.banks);
      cats = Object.keys(CHAT_SEL.cats);
      chat = true;
    }
    if (BATCH) {
      var isSel = (ref.kind === 'bank' && batSel(ref.id)) || (ref.kind === 'cat' && batSelC(ref.id));
      if (isSel) {
        banks = Object.keys(BATCH.sel || {}).filter(function (x) { var b = bankOf(x); return !!(b && !b.paper); });
        cats = Object.keys(BATCH.cat || {}).filter(function (x) { return !!byId(x); });
        batch = true;
      }
    }
    return { type: ref.kind, id: ref.id, banks: banks, cats: cats, batch: batch, chat: chat };
  }
  function dragCount() { return DRAG ? ((DRAG.banks || []).length + (DRAG.cats || []).length) : 0; }
  /* 点空白处就取消选中，避免一直卡在移动模式（弹窗里点目标不算「点空白」，否则「放到这里」选完就失效） */
  document.addEventListener('click', function (e) {
    if (!DRAG) return;
    if (e.target.closest && (e.target.closest('.nb-card') || e.target.closest('[data-act]') || e.target.closest('.mask') || e.target.closest('#chatDropSlot'))) return;
    DRAG = null;
    hideChatSlot();
    repaint();
  });
  /* ---------- 7.4 框选（拉方框批量选）：批量模式下，在空白处拖着拉出一个方框，
     框住哪个题库就选哪个（像 Windows 资源管理器 / 访达）。
     · 只在鼠标下生效（触屏还是滚动 / 长按，不抢手势）
     · 点在题/目录/按钮上不拉框，交给原来的点击选中
     · 默认【替换】当前选择；按住 Ctrl / ⌘ / Shift 是【追加】
     · 拉框过程中框到的先高亮预览（.nb-hit），松手才真的写进 BATCH.sel */
  /* 普通模式的框选：拉一个方框选中多个题库 / 目录，然后拖任意一个到 AI 对话，
     或点下方「加进 AI 对话」。和批量管理的选中互不影响。 */
  function chatSelBar() {
    var b = document.getElementById('chatSelBar');
    if (b) return b;
    b = document.createElement('div');
    b.id = 'chatSelBar';
    b.className = 'chat-sel-bar';
    b.innerHTML = '<span class="csb-t">已选 <b id="csbN">0</b> 项</span>'
      + '<button class="btn tiny primary" data-sel="add">💬 加进 AI 对话</button>'
      + '<button class="btn tiny" data-sel="clear">取消</button>';
    b.querySelector('[data-sel="add"]').onclick = function () {
      if (!CHAT_SEL) return;
      var ref = { banks: Object.keys(CHAT_SEL.banks), cats: Object.keys(CHAT_SEL.cats) };
      var n = (window.CHAT && CHAT.addRef) ? CHAT.addRef(ref) : 0;
      if (n) T('已加进 AI 对话：' + n + ' 项');
      else if (!window.CHAT) T('对话模块没加载');
      else T('这些内容已经在对话里了');
      chatSelClear();
    };
    b.querySelector('[data-sel="clear"]').onclick = chatSelClear;
    document.body.appendChild(b);
    return b;
  }
  function showChatSelBar() {
    var b = chatSelBar();
    b.querySelector('#csbN').textContent = chatSelCount();
    b.classList.toggle('show', chatSelCount() > 0);
  }
  function hideChatSelBar() {
    var b = document.getElementById('chatSelBar');
    if (b) b.classList.remove('show');
  }
  function chatSelPaint(box) {
    (box || document).querySelectorAll('.nb-bank, .nb-dir, .nb-lbank, .nb-ldir, .nb-drow').forEach(function (el) {
      var ref = cardRefOf(el);
      if (!ref) return;
      var on = ref.kind === 'bank' ? chatSelB(ref.id) : chatSelC(ref.id);
      el.classList.toggle('nb-on', !!on);
    });
  }
  function chatSelClear() {
    CHAT_SEL = null;
    document.querySelectorAll('.nb-on').forEach(function (el) { el.classList.remove('nb-on'); });
    hideChatSelBar();
  }

  function attachMarquee(host) {
    var box = host.querySelector('.nb-icons, .nb-list, .nb-details');
    if (!box || box.dataset.marq) return;
    box.dataset.marq = '1';
    var marq = null, sx = 0, sy = 0, additive = false, moved = false;

    function paint(clientX, clientY) {
      var x = Math.min(sx, clientX), y = Math.min(sy, clientY);
      var w = Math.abs(clientX - sx), h = Math.abs(clientY - sy);
      if (!moved && (w > 4 || h > 4)) { moved = true; document.body.classList.add('nbm'); }
      if (!moved) return;
      marq.style.left = x + 'px';
      marq.style.top = y + 'px';
      marq.style.width = w + 'px';
      marq.style.height = h + 'px';
      var r = { l: x, t: y, r: x + w, b: y + h };
      box.querySelectorAll('.nb-bank, .nb-dir, .nb-lbank, .nb-ldir, .nb-drow').forEach(function (el) {
        var b = el.getBoundingClientRect();
        el.classList.toggle('nb-hit', !(b.right < r.l || b.left > r.r || b.bottom < r.t || b.top > r.b));
      });
    }

    function finish() {
      if (!marq) return;
      if (marq.parentNode) marq.parentNode.removeChild(marq);
      marq = null;
      document.body.classList.remove('nbm');
      if (!moved) return;
      var hb = [], hc = [];
      box.querySelectorAll('.nb-hit').forEach(function (el) {
        el.classList.remove('nb-hit');
        var ref = cardRefOf(el);
        if (!ref) return;
        if (ref.kind === 'bank') hb.push(ref.id); else hc.push(ref.id);
      });
      if (!BATCH) {
        /* 普通模式：框选结果放在 CHAT_SEL，用来拖 / 加进 AI 对话；不重画页面，保留滚动位置 */
        if (!CHAT_SEL) CHAT_SEL = { banks: {}, cats: {} };
        if (!additive) { CHAT_SEL.banks = {}; CHAT_SEL.cats = {}; }
        hb.forEach(function (id) { CHAT_SEL.banks[id] = 1; });
        hc.forEach(function (id) { CHAT_SEL.cats[id] = 1; });
        if (!chatSelCount()) { CHAT_SEL = null; hideChatSelBar(); T('没框到东西'); return; }
        chatSelPaint(box);
        showChatSelBar();
        T('已框选 ' + hb.length + ' 个题库' + (hc.length ? ' · ' + hc.length + ' 个目录' : '') + '：拖其中一个到上方 AI 对话，或点下方「加进 AI 对话」');
        return;
      }
      if (!BATCH.cat) BATCH.cat = {};
      if (!additive) {
        Object.keys(BATCH.sel).forEach(function (k) { delete BATCH.sel[k]; });
        Object.keys(BATCH.cat).forEach(function (k) { delete BATCH.cat[k]; });
      }
      hb.forEach(function (id) { BATCH.sel[id] = 1; });
      hc.forEach(function (id) { BATCH.cat[id] = 1; });
      if (!hb.length && !hc.length) T('没框到东西');
      else T('框选了 ' + hb.length + ' 个题库' + (hc.length ? ' · ' + hc.length + ' 个目录' : '') + '（共 ' + batCount() + ' 个题库）');
      repaint();
    }

    box.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      var t = e.target;
      if (t.closest('[data-act]')) return;
      if (t.closest('.nb-bank, .nb-dir, .nb-lbank, .nb-ldir, .nb-drow')) return;
      sx = e.clientX; sy = e.clientY; moved = false;
      additive = !!(e.ctrlKey || e.metaKey || e.shiftKey);
      marq = document.createElement('div');
      marq.className = 'nb-marquee';
      document.body.appendChild(marq);
      try { box.setPointerCapture(e.pointerId); } catch (err) {}
    });
    box.addEventListener('pointermove', function (e) { if (marq) paint(e.clientX, e.clientY); });
    box.addEventListener('pointerup', finish);
    box.addEventListener('pointercancel', finish);
  }

  /* 拖题库 / 目录时，固定在页面顶部出现「加进 AI 对话」的投放条。
     这样不管列表滚到多下面、对话框在不在视野里，都能直接松手放进去。 */
  function chatSlotEl() {
    var s = document.getElementById('chatDropSlot');
    if (s) return s;
    s = document.createElement('div');
    s.id = 'chatDropSlot';
    s.className = 'chat-drop-slot';
    s.innerHTML = '<span>💬</span><span>松手 / 点一下：加进 AI 对话</span>';
    function accept(e) {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      var ref = DRAG;
      s.classList.remove('show', 'hot');
      if (!ref) return;
      var n = (window.CHAT && CHAT.addRef) ? CHAT.addRef(ref) : 0;
      DRAG = null; LOCK = false;
      if (chatSelCount()) chatSelClear();
      document.querySelectorAll('.dragging').forEach(function (x) { x.classList.remove('dragging'); });
      if (n) T('已加进 AI 对话：' + n + ' 项');
      else if (!window.CHAT) T('对话模块没加载');
      else T('这些内容已经在对话里了');
    }
    s.addEventListener('dragover', function (e) {
      if (!DRAG) return;
      e.preventDefault(); e.stopPropagation();
      try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {}
      s.classList.add('hot');
    });
    s.addEventListener('dragleave', function () { s.classList.remove('hot'); });
    s.addEventListener('drop', accept);
    s.addEventListener('click', accept);
    document.body.appendChild(s);
    return s;
  }
  function showChatSlot() { try { chatSlotEl().classList.add('show'); } catch (e) {} }
  function hideChatSlot() {
    var s = document.getElementById('chatDropSlot');
    if (s) s.classList.remove('show', 'hot');
  }
  document.addEventListener('drop', function () { setTimeout(hideChatSlot, 30); }, true);

  function attachDrag(host) {
    var cards = host.querySelectorAll('.nb-card[draggable="true"], .nb-icon[draggable="true"], .nb-lrow[draggable="true"], .nb-drow[draggable="true"]');
    cards.forEach(function (card) {
      var ref = cardRefOf(card);
      if (!ref) return;
      /* 桌面：HTML5 拖放 */
      card.addEventListener('dragstart', function (e) {
        setDrag(dragSet(ref));
        try { e.dataTransfer.setData('text/plain', ref.id); e.dataTransfer.effectAllowed = 'move'; } catch (err) {}
        card.classList.add('dragging');
        showChatSlot();
      });
      card.addEventListener('dragend', function () { card.classList.remove('dragging'); hideChatSlot(); });
      /* 触摸手势时间窗：
         0–300ms 内移动 = 滚动，取消长按；
         300–650ms 内移动 = 长按拖拽 / 进入移动模式；
         650ms 不动 = 打开「⋯」菜单（跟点右上角角标一样）。
         菜单优先，一旦弹出就不再开始拖拽，两者不会撞。 */
      var lpMenu = 0, lpArm = 0, sx = 0, sy = 0, armed = false, started = false;
      function lpClear() { clearTimeout(lpMenu); clearTimeout(lpArm); lpMenu = 0; lpArm = 0; }
      function lpDrag() {
        if (started) return;
        started = true;
        lpClear();
        setDrag(dragSet(ref));
        card.classList.add('dragging');
        if (navigator.vibrate) { try { navigator.vibrate(15); } catch (err) {} }
        T('已选中 ' + dragCount() + ' 项，可以直接点上面的「💬 加进 AI 对话」，或点「放到这里」选目标目录');
        repaint();
        showChatSlot();
      }
      function lpMenuOpen() {
        lpMenu = 0;
        clearTimeout(lpArm); lpArm = 0; armed = false;
        if (started) return;
        LP_MENU_AT = Date.now() + 700;
        if (navigator.vibrate) { try { navigator.vibrate(20); } catch (err) {} }
        if (ref.kind === 'bank') bankMenu(ref.id); else catMenu(ref.id);
      }
      card.addEventListener('pointerdown', function (e) {
        if (e.target.closest('[data-act]') || e.target.closest('input')) return;
        if (e.pointerType === 'mouse') return;
        sx = e.clientX; sy = e.clientY;
        armed = false; started = false;
        if (BATCH) {
          /* 批量模式保留原来的长按移动；移动超过阈值就取消，交给滚动 */
          if (!((ref.kind === 'bank' && batSel(ref.id)) || (ref.kind === 'cat' && batSelC(ref.id)))) return;
          lpMenu = setTimeout(lpDrag, 350);
          return;
        }
        lpArm = setTimeout(function () { lpArm = 0; armed = true; }, 300);
        lpMenu = setTimeout(lpMenuOpen, 650);
      });
      card.addEventListener('pointermove', function (e) {
        if (!lpMenu && !lpArm && !armed && !started) return;
        var dx = Math.abs(e.clientX - sx), dy = Math.abs(e.clientY - sy);
        if (Math.max(dx, dy) <= 8) return;
        if (started) return;
        if (BATCH) { lpClear(); return; }       /* 批量模式：移动 = 滚动 */
        if (!armed) { lpClear(); return; }      /* 300ms 内移动 = 滚动 */
        lpDrag();                               /* 300–650ms 内移动 = 长按拖拽 */
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
        card.addEventListener(ev, function () { lpClear(); });
      });
    });
    /* 拖动时的高亮与放下：题库 / 目录 / 面包屑都算「目标」——
       拖到目录上 = 放进那个目录，拖到题库上 = 放进它所在的目录，拖到面包屑 = 放进那一层 */
    host.querySelectorAll('.nb-card, .nb-icon, .nb-lrow, .nb-drow, .nb-crumb').forEach(function (el) {
      if (el.__nbDropBound) return;
      el.__nbDropBound = true;
      el.addEventListener('dragover', function (e) {
        if (!DRAG || DRAG.chat || targetDirOf(el) === undefined) return;
        e.preventDefault();
        el.classList.add('drop-tgt');
      });
      el.addEventListener('dragleave', function () { el.classList.remove('drop-tgt'); });
      el.addEventListener('drop', function (e) {
        el.classList.remove('drop-tgt');
        if (!DRAG || DRAG.chat) return;
        var dir = targetDirOf(el);
        if (dir === undefined) return;
        e.preventDefault();
        e.stopPropagation();
        dropInto(dir);
      });
    });
    /* 空白处放下 = 移到当前目录 */
    if (!host._nbDropBound) {
      host._nbDropBound = true;
      host.addEventListener('dragover', function (e) { if (DRAG && !DRAG.chat) e.preventDefault(); });
      host.addEventListener('drop', function (e) {
        if (!DRAG || DRAG.chat) return;
        e.preventDefault();
        dropInto(CUR);
      });
    }
  }
  /* 这个元素能当放置目标吗：返回目录 id（null = 顶层），undefined = 不是目标 */
  function targetDirOf(el) {
    if (!el || !el.dataset) return undefined;
    if (el.classList && el.classList.contains('nb-crumb')) return el.dataset.crumb || null;
    var ref = cardRefOf(el);
    if (!ref) return undefined;
    if (ref.kind === 'cat') return ref.id;
    var b = bankOf(ref.id);
    return (b && b.cat) || null;
  }
  function curDir() { return CUR; }

  function dropInto(dir) {
    if (!DRAG) return;
    var banks = (DRAG.banks || []).slice(), cats = (DRAG.cats || []).slice();
    if (!banks.length && !cats.length && DRAG.id) {
      if (DRAG.type === 'cat') cats = [DRAG.id]; else banks = [DRAG.id];
    }
    var n = 0, blocked = 0;
    banks.forEach(function (bid) { try { if (moveBank(bid, dir)) n++; } catch (e) {} });
    cats.forEach(function (cid) { try { if (moveCat(cid, dir)) n++; else blocked++; } catch (e) { blocked++; } });
    var batch = !!DRAG.batch;
    DRAG = null;
    LOCK = false;
    if (!n) { T(blocked ? '不能把目录移动到它自己的子目录里' : '没有可移动的项目'); repaint(); return; }
    saveBankOrder();
    if (batch && BATCH) { BATCH.sel = {}; if (BATCH.cat) BATCH.cat = {}; }
    T('已移动 ' + n + ' 项到 ' + (dir ? pathOf(dir).map(TITLE).join(' › ') : '顶层'));
    saveCats();
  }

  /* ---------- 点击顶栏「刷题站」回根目录 ---------- */
  function hookHome() {
    if (hookHome._done) return;
    hookHome._done = true;
    var t = document.getElementById('appTitle');
    if (t && !t._nbHome) {
      t._nbHome = true;
      t.addEventListener('click', function () { CUR = null; QUERY = ''; DRAG = null; });
    }
    var btn = document.getElementById('btnHome');
    if (btn && !btn._nbHome) {
      btn._nbHome = true;
      btn.addEventListener('click', function () { CUR = null; QUERY = ''; DRAG = null; });
    }
  }

  /* ---------- 空目录清理（批量导入后顺手用） ---------- */
  /* 空目录 = 自己以及所有子目录里，一个题库都没有 */
  function emptyDirIds() {
    ensure();
    var all = bankList();
    return CAT.filter(function (c) {
      var ids = [c.id].concat(descIds(c.id));
      return !all.some(function (b) { return ids.indexOf(b.cat) >= 0; });
    }).map(function (c) { return c.id; });
  }
  /* 真正删掉这些目录节点（里面的题库本来就没有），返回删掉的目录数 */
  function deleteDirs(ids) {
    ensure();
    if (!ids || !ids.length) return 0;
    var set = {};
    ids.forEach(function (x) { set[x] = 1; });
    var n = CAT.filter(function (c) { return set[c.id]; }).length;
    CAT = CAT.filter(function (c) { return !set[c.id]; });
    ids.forEach(catDrop);                          /* 空目录也留墓碑，不然同步会给补回来 */
    if (CUR && set[CUR]) CUR = null;
    saveCats();
    try { invalidateBanks(); } catch (e) {}
    notifyFile();
    try { if (typeof window.render === 'function') window.render(); } catch (e) {}
    return n;
  }
  function askDelEmpty(silentWhenNone) {
    var ids = emptyDirIds();
    if (!ids.length) { if (!silentWhenNone) T('没有空目录，每个目录里都有题库。'); return Promise.resolve(0); }
    return BFUI.confirm({
      title: '清掉 ' + ids.length + ' 个空目录？',
      html: '这些目录（含它们下面的空子目录）里一个题库都没有，删掉不会动到任何题目、作答记录和收藏。',
      okText: '清掉空目录',
      danger: true
    }).then(function (ok) {
      if (!ok) return 0;
      var n = deleteDirs(ids);
      T('已清掉 ' + n + ' 个空目录');
      return n;
    });
  }

  /* ---------- 题目管理页（#/qlist/<题库id>）：一张张读题、勾选批量删题 ----------
     入口：题库卡片「⋯」菜单 →「🗂 题目管理：看题 / 删题」。
     只对自建题库开放删除（内置题库是只读文件）；删除走 app.js 的 delBankQuestion()，
     作答 / 收藏 / 解析 / 标签会一起清干净。 */
  var QL = null;                          // { bankId, sel:{题号:1}, q:'' }
  function qlIsLocal(bankId) {
    try { return !!(typeof LOCAL !== 'undefined' && Array.isArray(LOCAL) && LOCAL.some(function (x) { return x && x.id === bankId; })); }
    catch (e) { return false; }
  }
  function qlistRender(bankId) {
    var view = document.getElementById('view');
    if (!view) return;
    var bank = bankOf(bankId);
    var appT = document.getElementById('appTitle');
    if (appT) appT.textContent = bank ? ('题目管理 · ' + bank.title) : '题目管理';
    if (!QL || QL.bankId !== bankId) {
      var qlAiOn = false;
      try { qlAiOn = readLS('qbank.ql.ai.v1', false) === true; } catch (e) {}
      QL = { bankId: bankId, sel: {}, q: '', ai: qlAiOn };
    }
    if (!bank) {
      view.innerHTML = '<div class="card"><div class="empty">找不到这个题库（可能已经被删掉了）。</div>'
        + '<div class="actions" style="margin-top:10px"><button class="btn" id="qlBack">‹ 回题库列表</button></div></div>';
      var bb0 = document.getElementById('qlBack');
      if (bb0) bb0.onclick = function () { if (typeof go === 'function') go('#/'); };
      return;
    }
    var local = qlIsLocal(bankId);
    view.innerHTML = ''
      + '<div class="card ql-head">'
      +   '<div class="ql-top">'
      +     '<button class="btn small" id="qlBack" title="回题库列表">‹ 返回</button>'
      +     '<button class="btn small" id="qlStart" title="直接开始刷这个题库">开始刷题</button>'
      +     '<span class="spacer-grow"></span>'
      +     '<span class="small muted">' + (local ? '自建题库' : '内置题库（只读，不能删题）') + '</span>'
      +   '</div>'
      +   '<h2 class="ql-title">' + E(bank.title) + '</h2>'
      +   '<div class="small muted ql-sub" id="qlSub"></div>'
      +   (local ? '<div class="ql-hint small muted">一张张读：<b>点卡片左上角的方框（或卡片顶行）选中</b>不要的题，再点「删除选中」；也可以点每张卡片右上角的「删除」单独删。删除会连这道题的作答记录、收藏、解析一起清掉，不可恢复。</div>' : '')
      + '</div>'
      + '<div class="card ql-bar">'
      +   '<input id="qlSearch" class="nb-search" type="search" placeholder="在题干 / 共用题干 / 选项 / 解析里搜（比如某个关键词）" value="' + E(QL.q) + '">'
      +   '<button class="chip' + (QL.ai ? ' on' : '') + '" id="qlAi" title="相似度：按字面相似度在本题库内匹配（不扩展词）">✨ 相似度</button>'
      +   (local
            ? '<button class="btn small" data-ql="selAll">全选（筛出来的）</button>'
              + '<button class="btn small" data-ql="selInv">反选</button>'
              + '<button class="btn small" data-ql="selNone">清空选择</button>'
              + '<button class="btn small danger" data-ql="delSel">删除选中</button>'
            : '')
      +   '<span class="spacer-grow"></span>'
      +   '<span class="small muted" id="qlCnt"></span>'
      + '</div>'
      + '<div id="qlBody"></div>';
    var back = document.getElementById('qlBack');
    if (back) back.onclick = function () { if (typeof go === 'function') go('#/'); };
    var st = document.getElementById('qlStart');
    if (st) st.onclick = function () { startBankWrapped(bankId); };
    var search = document.getElementById('qlSearch');
    if (search) {
      search.addEventListener('input', function () {
        QL.q = search.value;
        clearTimeout(qlistRender._t);
        qlistRender._t = setTimeout(function () { qlPaint(); }, 200);
      });
      search.addEventListener('keydown', function (e) { if (e.key === 'Enter') { QL.q = search.value; qlPaint(); } });
    }
    var qlAiBtn = document.getElementById('qlAi');
    if (qlAiBtn) qlAiBtn.onclick = function () {
      QL.ai = !QL.ai;
      qlAiBtn.classList.toggle('on', QL.ai);
      try { writeLS('qbank.ql.ai.v1', QL.ai); } catch (e) {}
      qlPaint();
    };
    view.querySelectorAll('[data-ql]').forEach(function (el) {
      el.onclick = function () {
        var act = el.dataset.ql;
        if (act === 'selAll') { qlListed().forEach(function (it) { QL.sel[it.q.id] = 1; }); qlPaint(); }
        else if (act === 'selNone') { QL.sel = {}; qlPaint(); }
        else if (act === 'selInv') { qlListed().forEach(function (it) { if (QL.sel[it.q.id]) delete QL.sel[it.q.id]; else QL.sel[it.q.id] = 1; }); qlPaint(); }
        else if (act === 'delSel') qlDelSelection();
      };
    });
    qlPaint();
  }
  /* 列表：按搜索词过滤后的 [{ q, i }]（i = 在题库里的原下标） */
  function qlListed() {
    var bank = bankOf(QL.bankId);
    if (!bank) return [];
    var needle = (QL.q || '').trim().toLowerCase();
    var sim = !!(QL.ai && needle.length >= 2 && window.QSIM);
    function qhay(q) {
      return (String(q.stem || '') + ' ' + String(q.group || '') + ' ' + (q.options || []).join(' ') + ' ' + String(q.explain || '')).toLowerCase();
    }
    var out = [];
    bank.questions.forEach(function (q, i) {
      if (needle) {
        var hay = qhay(q);
        if (sim) { if (!QSIM.hit(needle, hay)) return; }
        else if (hay.indexOf(needle) < 0) return;
      }
      out.push({ q: q, i: i });
    });
    if (sim) {
      /* 越像的排越前；i 仍是题库里的原下标，改题 / 删题不受影响 */
      out.sort(function (a, b) { return QSIM.score(needle, qhay(b.q)) - QSIM.score(needle, qhay(a.q)); });
    }
    return out;
  }
  function qlPaint() {
    var bank = bankOf(QL.bankId);
    var box = document.getElementById('qlBody');
    if (!bank || !box) return;
    var local = qlIsLocal(QL.bankId);
    var listed = qlListed();
    var sub = document.getElementById('qlSub');
    if (sub) {
      var s = bankStat(bank);
      var crumb = pathOf(bank.cat || null).map(TITLE).join(' › ');
      sub.innerHTML = (crumb ? '位置：' + E(crumb) + '　·　' : '')
        + '共 <b>' + bank.questions.length + '</b> 题　' + ((typeof bankScoreText === 'function') ? bankScoreText(bank) : '满分 —') + '　已答 ' + s.done + (s.wr ? '　<span class="warn">错题 ' + s.wr + '</span>' : '')
        + (listed.length !== bank.questions.length ? '　·　筛出 ' + listed.length + ' 题' : '');
    }
    var cnt = document.getElementById('qlCnt');
    var selN = Object.keys(QL.sel).length;
    if (cnt) cnt.innerHTML = selN ? ('已选 <b>' + selN + '</b> 题') : (local ? '勾选题目后可批量删除' : '只读浏览');
    box.innerHTML = listed.length
      ? listed.map(function (it) { return qlCardHtml(bank, it.q, it.i, local); }).join('')
      : '<div class="card"><div class="empty">' + (bank.questions.length ? '没有匹配的题目，换个关键词试试。' : '这个题库已经空了。') + '</div></div>';
    /* 每张卡片的交互：顶行 / 方框 = 选中；「删除」= 单独删 */
    box.querySelectorAll('.ql-card').forEach(function (card) {
      var i = +card.dataset.qi;
      card.querySelectorAll('[data-ql="pick"]').forEach(function (el) {
        el.onclick = function (e) {
          e.stopPropagation();
          var q = bank.questions[i];
          if (!q) return;
          if (QL.sel[q.id]) delete QL.sel[q.id]; else QL.sel[q.id] = 1;
          qlPaint();
        };
      });
      card.querySelectorAll('[data-ql="del1"]').forEach(function (el) {
        el.onclick = function (e) {
          e.stopPropagation();
          var q = bank.questions[i];
          if (!q) return;
          qlAskDel([q.id]);
        };
      });
    });
  }
  function qlCardHtml(bank, q, i, local) {
    var k = kOf(bank, q);
    var rec = (typeof ANS !== 'undefined' && ANS) ? ANS[k] : null;
    var ans = [];
    try { ans = ansOf(k, q) || []; } catch (e) { ans = q.answer || []; }
    var on = !!QL.sel[q.id];
    var picked = (rec && !rec.redo && rec.sel) ? rec.sel : [];
    var opts = (q.options || []).map(function (t, j) {
      var K = 'ABCDEFGHIJKL'[j];
      var right = ans.indexOf(K) >= 0;
      var wrong = !right && picked.indexOf(K) >= 0;
      var txt = (typeof optText === 'function') ? optText(t, K) : t;
      return '<div class="ql-opt' + (right ? ' right' : '') + (wrong ? ' wrong' : '') + '"><b>' + K + '</b><span>' + E(txt) + '</span></div>';
    }).join('');
    var expText = '';
    try { expText = (typeof explainOf === 'function') ? explainOf(k, q) : String(q.explain || ''); } catch (e) { expText = String(q.explain || ''); }
    return '<div class="ql-card' + (on ? ' on' : '') + '" data-qi="' + i + '">'
      + '<div class="ql-ctop" data-ql="pick" title="' + (local ? '点这里选中 / 取消' : '') + '">'
      + (local ? '<span class="ql-box' + (on ? ' on' : '') + '" aria-hidden="true"></span>' : '')
      + '<span class="ql-no">第 ' + ((typeof qNo === 'function') ? qNo(q, bank.questions) : (i + 1)) + ' 题</span>'
      + '<span class="tag">' + ((typeof typeLabel === 'function') ? typeLabel(q, ans) : '') + '</span>'
      + (rec && !rec.redo ? '<span class="tag g">已答 ' + (rec.tries || 1) + ' 次 · 错 ' + (rec.wrong || 0) + ' 次</span>' : '')
      + (rec && !rec.redo ? '<span class="tag ' + (rec.ok ? 'g' : 'r') + '">你选 ' + (((rec.sel || []).join('')) || '—') + '</span>' : '')
      + '<span class="spacer-grow"></span>'
      + '<span class="ql-ans">答案 <b>' + (ans.join('') || '—') + '</b></span>'
      + (local ? '<button class="btn tiny danger" data-ql="del1" title="只删这一题">删除</button>' : '')
      + '</div>'
      + (q.groupTitle ? '<div class="ql-group"><b>' + E(q.groupTitle) + '：</b>' : '')
      + (q.group ? ((q.groupTitle ? '' : '<div class="ql-group"><b>共用题干：</b>') + E(q.group) + '</div>') : (q.groupTitle ? '</div>' : ''))
      + '<div class="ql-stem">' + E(q.stem) + '</div>'
      + (opts ? '<div class="ql-opts">' + opts + '</div>' : '')
      + (expText ? '<details class="ql-exp"><summary>看解析</summary><div class="ql-exp-body">'
          + ((typeof renderRich === 'function') ? renderRich(k, expText) : E(expText)) + '</div></details>' : '')
      + '</div>';
  }
  function qlAskDel(qids) {
    var bank = bankOf(QL.bankId);
    if (!bank || !qids.length) return;
    if (typeof delBankQuestion !== 'function') { T('删除功能没加载（app.js）'); return; }
    BFUI.confirm({
      title: qids.length > 1 ? ('删除选中的 ' + qids.length + ' 道题？') : '删除这道题？',
      html: '从题库「' + E(bank.title) + '」里移除 ' + qids.length + ' 道题。<br>它们的作答记录、收藏、解析（含 AI 解析、参考资料）、标签会一起清掉，<b>不可恢复</b>。',
      okText: '删除', danger: true
    }).then(function (ok) {
      if (!ok) return;
      var n = 0;
      qids.forEach(function (qid) {
        var r = delBankQuestion(QL.bankId, qid);
        if (r && r.ok) { delete QL.sel[qid]; n++; }
      });
      T(n ? ('已删除 ' + n + ' 道题' + (n < qids.length ? '（有 ' + (qids.length - n) + ' 道已经不在了）' : '')) : '没有删掉任何题');
      qlPaint();
    });
  }
  function qlDelSelection() {
    var ids = Object.keys(QL.sel);
    if (!ids.length) { T('先点题目卡片选中要删的题'); return; }
    qlAskDel(ids);
  }

  /* ---------- 对外接口 ---------- */
  window.CAT = {
    KEY: CAT_KEY,
    all: catsAll,
    kids: kids,
    get: byId,
    path: pathOf,
    descIds: descIds,
    dirBanks: dirBanks,
    cur: function () { return CUR; },
    setCur: function (id) { CUR = id || null; CUR_SET = true; },
    create: createCat,
    importCats: importCats,
    drops: catDrops,
    drop: catDrop,
    dropClear: catDropClear,
    rename: renameCat,
    move: moveCat,
    moveBank: moveBank,
    save: saveCats,
    bankStat: bankStat,
    subStat: subStat,
    renderHook: catRenderHook,
    qlistRender: qlistRender,
    qlist: function () { return QL; },
    treeHtml: treeHtml,
    render: repaint,
    reload: function () { try { CAT = null; ensure(); hookHome(); } catch (e) {} },
    batch: function () { return BATCH ? { n: batCount(), ids: Object.keys(BATCH.sel) } : null; },
    chatSel: function () { return CHAT_SEL ? { banks: Object.keys(CHAT_SEL.banks), cats: Object.keys(CHAT_SEL.cats) } : null; },
    clearChatSel: function () { chatSelClear(); },
    deleteBanks: deleteBanksPublic,
    visibleBanks: visibleBanks,
    openDir: openDir,
    menu: catMenu,              // 目录「⋯」菜单（测试/自动化用）
    delDeep: askDelCatDeep,     // 删除目录并连里面的题库一起删
    emptyDirs: emptyDirIds,     // 空目录 id 列表
    delEmpty: deleteDirs,       // 直接删掉这些空目录（返回删掉数）
    cleanEmpty: askDelEmpty     // 带确认框的空目录清理
  };
})();

/* ===== 可搜索 + 相似度的题库选择器（第 2 条）=====
   用法：
     host.innerHTML 里放 bankPickerHtml('某个id', 当前值, {all:true, allLabel:'全部题库'})
     渲染完调 bankPickerBind(host, '某个id', function (value, bank) { ... })
   值：'all' 或题库 id；bank 为选中对象（'all' 时为 null）。
   搜索：题库名 / 副标题 / 分类；打开「相似度」后把关键词交给 AI 扩词（window.qaiExpandAny），命中任一扩展词也算。 */
var BPICK = {};
/* 这个文件末尾的选择器在 IIFE 之外，拿不到内部的 bE()，这里自带一个转义 */
function bE(s) {
  if (typeof esc === 'function') return esc(s);
  return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}
function bankPickerBanks(opt) {
  opt = opt || {};
  var list = (typeof allBanks === 'function' ? allBanks() : []).filter(function (b) { return opt.papers ? true : !b.paper; });
  return list;
}
function bankPickerLabel(value, opt) {
  opt = opt || {};
  if (Array.isArray(value)) {
    if (!value.length) return opt.allLabel || '全部题库';
    var bs = bankPickerBanks(opt).filter(function (b) { return value.indexOf(b.id) >= 0; });
    if (!bs.length) return opt.allLabel || '全部题库';
    return bs.length === 1 ? bs[0].title : bs[0].title + ' 等 ' + bs.length + ' 个';
  }
  if (!value || value === 'all') return opt.allLabel || '全部题库';
  var hit = bankPickerBanks(opt).filter(function (b) { return b.id === value; })[0];
  return hit ? hit.title : (opt.allLabel || '全部题库');
}
function bankPickerHtml(id, value, opt) {
  opt = opt || {};
  var cur = Array.isArray(value) ? value.slice() : (value || (opt.all ? 'all' : ''));
  var curAttr = Array.isArray(cur) ? JSON.stringify(cur) : cur;
  return '<div class="bpick" data-bpick="' + bE(id) + '"'
    + ' data-bp-val="' + bE(curAttr) + '"'
    + ' data-bp-all="' + (opt.all ? '1' : '0') + '"'
    + ' data-bp-label="' + bE(opt.allLabel || '全部题库') + '"'
    + ' data-bp-papers="' + (opt.papers ? '1' : '0') + '"'
    + ' data-bp-multi="' + (opt.multi ? '1' : '0') + '">'
    + '<button type="button" class="bpick-btn" data-bp-toggle="1" title="点开可以搜题库名、也可以开相似度匹配">'
    + '<span class="bpick-cur">' + bE(bankPickerLabel(cur, opt)) + '</span><i class="bpick-ar">▾</i></button>'
    + '<div class="bpick-pop" hidden>'
    + '<div class="bpick-cap"><span>' + (opt.multi ? '选择题库（可多选）' : '选一个题库') + '</span><button type="button" class="bpick-x" title="关闭">✕</button></div>'
    + '<div class="bpick-top"><input class="inp bpick-q" type="search" placeholder="输入题库名 / 分类搜…" autocomplete="off">'
    + '<button type="button" class="chip bpick-ai" data-bp-ai="1" title="开了之后按字面相似度匹配题库名 / 分类（不扩展词、不调用 AI）">✨ 相似度</button></div>'
    + '<div class="bpick-list"></div>'
    + (opt.multi ? '<button type="button" class="btn tiny primary bpick-done">选好了</button>' : '')
    + '</div></div>';
}
function bankPickerBind(root, id, onChange) {
  root = root || document;
  var box = root.querySelector('.bpick[data-bpick="' + id + '"]');
  if (!box || box.dataset.bound) return;
  /* 弹层会被搬到 body 上；页面重画后旧弹层没人收，先清掉 */
  Array.prototype.forEach.call(document.querySelectorAll('body > .bpick-pop'), function (el) {
    if (!el.__home || !el.__home.isConnected) el.remove();
  });
  box.dataset.bound = '1';
  var opt = { all: box.getAttribute('data-bp-all') === '1', allLabel: box.getAttribute('data-bp-label') || '全部题库', papers: box.getAttribute('data-bp-papers') === '1', multi: box.getAttribute('data-bp-multi') === '1' };
  var btn = box.querySelector('.bpick-btn');
  var pop = box.querySelector('.bpick-pop');
  var q = box.querySelector('.bpick-q');
  var ai = box.querySelector('.bpick-ai');
  var list = box.querySelector('.bpick-list');
  var initVal = box.getAttribute('data-bp-val') || (opt.all ? 'all' : '');
  if (opt.multi) {
    if (!initVal || initVal === 'all') initVal = [];
    else { try { initVal = JSON.parse(initVal); } catch (e0) { initVal = [String(initVal)]; } if (!Array.isArray(initVal)) initVal = []; }
  }
  var st = BPICK[id] = { value: initVal, ai: false, kw: '', dirty: false };
  function curArr() { return opt.multi && Array.isArray(st.value) ? st.value.slice() : []; }

  function paintList() {
    var banks = bankPickerBanks(opt);
    var kw = (st.kw || '').trim().toLowerCase();
    var rows = banks.filter(function (b) {
      if (!kw) return true;
      var hay = (b.title + ' ' + (b.subtitle || '') + ' ' + (b.cat || '')).toLowerCase();
      if (st.ai && window.QSIM && kw.length >= 2) return QSIM.hit(kw, hay);
      return hay.indexOf(kw) >= 0;
    });
    if (kw && st.ai && window.QSIM && kw.length >= 2 && rows.length > 1) {
      rows = rows.slice().sort(function (a, b) {
        return QSIM.score(kw, (b.title + ' ' + (b.subtitle || '') + ' ' + (b.cat || '')).toLowerCase())
             - QSIM.score(kw, (a.title + ' ' + (a.subtitle || '') + ' ' + (a.cat || '')).toLowerCase());
      });
    }
    var html = '';
    var onIds = opt.multi ? curArr() : [];
    var allOn = opt.multi ? !onIds.length : (st.value === 'all');
    if (opt.all || !opt.none) html += '<div class="bpick-i' + (allOn ? ' on' : '') + '" data-bp-v="all">' + bE(opt.allLabel || '全部题库') + '</div>';
    rows.forEach(function (b) {
      html += '<div class="bpick-i' + ((opt.multi ? onIds.indexOf(b.id) >= 0 : st.value === b.id) ? ' on' : '') + '" data-bp-v="' + bE(b.id) + '">'
        + '<b>' + bE(b.title) + '</b><span>' + (b.questions ? b.questions.length + ' 题' : '') + (b.cat ? ' · ' + bE(b.cat) : '') + '</span></div>';
    });
    if (!rows.length) html += '<div class="bpick-none">没找到题库' + (st.ai ? '（试试关掉相似度，或换个写法）' : '') + '</div>';
    list.innerHTML = html;
  }
  /* 弹层贴着自己的按钮展开（宽度随窗口），并且搬到 body 上、层级拉到最高：
     列表页最底部那个「选择题库」以前被下面的卡片/浮层压住，点不到。 */
  function place() {
    var br = btn.getBoundingClientRect();
    var vw = window.innerWidth, vh = window.innerHeight;
    var w = Math.min(420, vw - 16);
    var h = Math.min(420, Math.round(vh * .62));
    var left = Math.min(Math.max(8, br.left), vw - w - 8);
    var below = vh - br.bottom - 12;
    var above = br.top - 12;
    /* 优先往下展开；下面放不下、上面更宽裕就往上翻。高度按放得下多少缩（不硬顶出屏幕） */
    var side = (below >= Math.min(h, 260) || below >= above) ? 'below' : 'above';
    var avail = side === 'below' ? below : above;
    h = Math.min(h, Math.max(180, avail));
    var top = side === 'below' ? br.bottom + 6 : Math.max(8, br.top - h - 6);
    pop.style.position = 'fixed';
    pop.style.zIndex = '2147483000';
    pop.style.width = w + 'px';
    pop.style.maxHeight = h + 'px';
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  }
  function open() {
    st.dirty = false;
    if (pop.parentNode !== document.body) { pop.__home = box; document.body.appendChild(pop); }
    pop.hidden = false;
    box.classList.add('open');
    paintList();
    place();
    try { q.focus({ preventScroll: true }); } catch (e) {}
  }
  function close() {
    pop.hidden = true;
    box.classList.remove('open');
    if (pop.__home && pop.__home.isConnected && pop.parentNode === document.body) pop.__home.appendChild(pop);
    /* m24643：多选题在弹层里点几项都不重画；关掉弹层（选好了 / 点外面 / 再点按钮）时才通知一次，
       否则调用方一 paintSearch 就整页重绘、弹层被拆掉，只能选一个 */
    if (opt.multi && st.dirty) {
      st.dirty = false;
      if (typeof onChange === 'function') onChange(curArr().length ? curArr() : [], null);
    }
  }
  function apply(v, b) {
    st.value = v;
    btn.querySelector('.bpick-cur').textContent = v === 'all' ? (opt.allLabel || '全部题库') : (b ? b.title : v);
    close();
    if (typeof onChange === 'function') onChange(v, b || null);
  }
  btn.addEventListener('click', function (ev) { ev.stopPropagation(); if (pop.hidden) open(); else close(); });
  q.addEventListener('input', function () { st.kw = q.value; paintList(); });
  q.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') { close(); return; }
    if (ev.key === 'Enter') {
      /* 回车别让浏览器把它当成「提交表单 / 选第一条」：
         相似度下扩展词是异步回来的，回车时列表还是空的，选中第一条会把用户的词吞掉、弹层也关了。 */
      ev.preventDefault();
      ev.stopPropagation();
      if (st.ai) { paintList(); return; }
      /* 有关键词时列表最上面是「全部题库」，回车别把它选掉；选第一条真题库 */
      var kwNow = (q.value || '').trim();
      var first = kwNow ? list.querySelector('.bpick-i:not([data-bp-v="all"])') : list.querySelector('.bpick-i');
      if (first) { first.click(); return; }
      paintList();
    }
  });
  ai.addEventListener('click', function (ev) {
    ev.stopPropagation();
    st.ai = !st.ai;
    ai.classList.toggle('on', st.ai);
    ai.textContent = st.ai ? '✨ 相似度（开）' : '✨ 相似度';
    paintList();
  });
  var xBtn = box.querySelector('.bpick-x');
  if (xBtn) xBtn.addEventListener('click', function (ev) { ev.stopPropagation(); close(); });
  var doneBtn = pop.querySelector('.bpick-done');
  if (doneBtn) doneBtn.addEventListener('click', function (ev) { ev.stopPropagation(); close(); });
  window.addEventListener('resize', function () { if (!pop.hidden) place(); });
  list.addEventListener('click', function (ev) {
    ev.stopPropagation(); /* 重绘会把被点节点摘下 DOM，冒泡到 document 会被误判成「点了外面」而关掉弹层 */
    var it = ev.target.closest('.bpick-i');
    if (!it) return;
    var v = it.getAttribute('data-bp-v');
    if (opt.multi) {
      var cur = curArr();
      if (v === 'all') cur = [];
      else { var at = cur.indexOf(v); if (at >= 0) cur.splice(at, 1); else cur.push(v); }
      st.value = cur;
      st.dirty = true;
      btn.querySelector('.bpick-cur').textContent = bankPickerLabel(cur, opt);
      paintList();
      return;
    }
    var b = bankPickerBanks(opt).filter(function (x) { return x.id === v; })[0] || null;
    apply(v, b);
  });
  document.addEventListener('click', function (ev) { if (!ev.target || !ev.target.isConnected) return; if (!box.contains(ev.target) && !pop.contains(ev.target)) close(); });
}
window.bankPickerHtml = bankPickerHtml;
window.bankPickerBind = bankPickerBind;
window.bankPickerLabel = bankPickerLabel;
