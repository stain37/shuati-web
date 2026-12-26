/* ============================================================
   scheme.js —— 多方案（同一批题库，换一套文件夹方案）
   ------------------------------------------------------------
   存的东西：
     qbank.schemes.v1      = { list:[{id,name}], data:{ sid:{ cats:[…] } } }
     qbank.scheme.cur.v1   = 'default' | 'sc…'
     qbank.schemes.map.v1  = { sid: { bankId: catId | '' } }
     qbank.cats.v1         —— 默认方案的树继续镜像写这里（旧备份、旧代码、探针都还能读）

   规矩：
     · 默认方案 id 恒为 'default'，它的树就是 qbank.cats.v1
     · 每个方案的「题库 → 目录」归属存在 map 里；b.cat 只是**当前方案的运行时视图**
     · 每次 cat.js 保存分类（saveCats）都会调 setCats()，顺手把当前方案整张 map 对齐一遍，
       所以像「拖进目录」「删目录后上移」这些直接改 b.cat 的路径也不会漏
     · 写回题库文件/本机文件时要用 catForStore()（永远取默认方案的值），
       否则在 B 方案里保存会把默认方案的位置污染掉
   ============================================================ */
(function () {
  'use strict';

  var K_SCH = 'qbank.schemes.v1';
  var K_CUR = 'qbank.scheme.cur.v1';
  var K_MAP = 'qbank.schemes.map.v1';
  var K_CATS = 'qbank.cats.v1';
  var DEF = 'default';
  var K_PREF = 'qbank.scheme.def.v1';   /* 用户选的「默认方案」id；打开时优先用它 */
  function prefGet() { try { return localStorage.getItem(K_PREF) || ''; } catch (e) { return ''; } }
  function prefSet(id) { try { if (id) localStorage.setItem(K_PREF, id); else localStorage.removeItem(K_PREF); } catch (e) {} }

  var DB = null, MAP = {}, CUR = DEF, LOADED = false;

  function lsRaw(k, d) {
    try { var s = localStorage.getItem(k); return s == null ? d : JSON.parse(s); } catch (e) { return d; }
  }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  function uid() { return 'sc' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
  function banks() { try { return (typeof baseBanks === 'function') ? (baseBanks() || []) : []; } catch (e) { return []; } }
  function trim(s) { return String(s == null ? '' : s).trim().slice(0, 24); }

  function normDb() {
    if (!DB || typeof DB !== 'object') DB = {};
    if (!Array.isArray(DB.list)) DB.list = [];
    if (!DB.data || typeof DB.data !== 'object') DB.data = {};
    if (!DB.list.some(function (s) { return s && s.id === DEF; })) DB.list.unshift({ id: DEF, name: '默认方案' });
    DB.list.forEach(function (s) {
      if (!s || !s.id) return;
      if (!DB.data[s.id] || typeof DB.data[s.id] !== 'object') DB.data[s.id] = { cats: [] };
      if (!Array.isArray(DB.data[s.id].cats)) DB.data[s.id].cats = [];
    });
    Object.keys(DB.data).forEach(function (sid) {
      if (!DB.data[sid] || typeof DB.data[sid] !== 'object') DB.data[sid] = { cats: [] };
      if (!Array.isArray(DB.data[sid].cats)) DB.data[sid].cats = [];
    });
  }

  function load() {
    DB = lsRaw(K_SCH, null);
    MAP = lsRaw(K_MAP, null);
    if (!MAP || typeof MAP !== 'object' || Array.isArray(MAP)) MAP = {};
    normDb();
    /* 默认方案的树：DB 里没有就从老 key 捞一次 */
    if (!DB.data[DEF].cats.length) {
      var old = lsRaw(K_CATS, null);
      if (Array.isArray(old) && old.length) DB.data[DEF].cats = old;
    }
    /* 默认方案的归属：没有就按现有 b.cat 拍一张快照 */
    if (!MAP[DEF] || typeof MAP[DEF] !== 'object') {
      MAP[DEF] = {};
      banks().forEach(function (b) { if (b && b.id) MAP[DEF][b.id] = b.cat || ''; });
    }
    var c = null;
    try { c = localStorage.getItem(K_CUR); } catch (e) {}
    CUR = (c && DB.data[c]) ? c : DEF;
    var pf = prefGet();
    if (pf && DB.data[pf]) CUR = pf;     /* 设了默认方案就每次都用它 */
    LOADED = true;
    migrateTaxOnly();                    /* 老考点方案清干净，只留三级索引这一套 */
    save();
  }
  var _healed = false;
  /* 自愈：方案数据里的 parent 被旧版本/同步逻辑清空过时，用内置权威表补回来（只补空，不改已有） */
  function healParents() {
    if (_healed) return 0;
    try {
      var SYS = window.__SYSPATHS;
      if (!SYS) return 0;   /* 权威表还没加载：下次再试，别把「已修」标记打上 */
      _healed = true;
      var id = CUR, d = DB.data[id];
      if (!d || !d.cats || !d.cats.length) return 0;
      var fix = 0;
      d.cats.forEach(function (c) {
        if (!c || !c.id || c.parent) return;
        var pp = SYS[c.id];
        if (pp) { c.parent = pp; fix++; }
      });
      if (fix) { try { save(); } catch (e) {} }
      return fix;
    } catch (e) { return 0; }
  }
  /* 内置「系统分类」方案加载后，本机那一份可能被改坏/是旧版（电脑上就是：cats=167、tgcat=0，
     点开的还是老 id 的节点，聚合自然 0 命中）。发现树上没有考点节点，就直接用内置那份覆盖回来。 */
  function ensureBuiltinCats() {
    try {
      var SYS = window.__SYS_CATS;
      if (!SYS || !SYS.length) return 0;
      var e = (DB.list || []).filter(function (x) { return x && x.id === CUR; })[0];
      if (!e || String(e.name || '').indexOf('系统分类') !== 0) return 0;
      var d = DB.data[CUR];
      if (!d) return 0;
      var cs = d.cats || [], tg = 0;
      for (var i = 0; i < cs.length; i++) if (cs[i] && String(cs[i].id).indexOf('tgcat:') === 0) tg++;
      if (cs.length === SYS.length && tg > 0) return 0;
      d.cats = JSON.parse(JSON.stringify(SYS));
      _healed = false;
      try { TG_IDX = { sig: '', byTag: null, list: null, banks: null }; } catch (e3) {}
      try { save(); } catch (e2) {}
      var n = healParents();
      return (d.cats.length || 0) + (n ? 0 : 0);
    } catch (e) { return 0; }
  }
  var _ENSURE_T = 0;
  /* m278：考点分类树按「tax.js 三级索引」全量重建（科 › 章 › 考点）。
     旧做法只按题库里打过的小标签建节点：旧词表的考点（不在 TAX 里的）会一直留在树上、
     新词表的考点则各缺一部分（生理少 10、外科少 18…）。这里改为只信 TAX：
     7 科固定、章按 TAX.chapters 顺序（章名=科名的不建章层）、325 个考点全部进树。
     每个方案记一个 stamp（TAX.version/count）；权威表没换就不重建。 */
  function rebuildTaxTree(sid, force) {
    try {
      var T = taxy();
      if (!T || !T.subs || !T.subs.length || !T.list || !T.list.length) return 0;
      var id = sid || CUR;
      var e = (DB.list || []).filter(function (x) { return x && x.id === id; })[0];
      if (!e || e.tax !== true) return 0;
      if (!DB.data[id]) DB.data[id] = { cats: [] };
      var d = DB.data[id];
      var stamp = 'm278:' + String(T.version || '') + ':' + String(T.count || 0) + ':' + String(T.chapters_count || 0);
      if (!force && d.taxTree === stamp) return 0;
      var subs = T.subs.slice ? T.subs.slice() : [];
      var cats = [], have = {};
      var map = MAP[id] || (MAP[id] = {});
      function push(o) { if (!o || !o.id || have[o.id]) return; have[o.id] = 1; cats.push(o); }
      subs.forEach(function (s, i) {
        push({ id: tbSubId(s), title: s, parent: null, order: 900 + i, bigDir: 1 });
      });
      subs.forEach(function (s, i) {
        var chs0 = (T.chapters ? T.chapters(s) : []) || [];
        chs0.forEach(function (ch, j) {
          if (!ch || ch === s) return;
          push({ id: tbChapId(s, ch), title: ch, parent: tbSubId(s), order: 900 + i * 100 + j, bigDir: 1 });
        });
      });
      var ord = 2000;
      Object.keys(map).forEach(function (k) { if (String(k).indexOf('tg:') === 0) delete map[k]; });
      T.list.forEach(function (x) {
        if (!x || !x.n) return;
        var sub = x.s || (T.subOf ? T.subOf(x.n) : '') || '';
        if (!sub) return;
        var ch = x.c || (T.chOf ? T.chOf(x.n) : '') || '';
        var sid2 = tbSubId(sub);
        if (!have[sid2]) push({ id: sid2, title: sub, parent: null, order: 900, bigDir: 1 });
        var pid = sid2;
        if (ch && ch !== sub) {
          var cid2 = tbChapId(sub, ch);
          if (!have[cid2]) {
            var chs3 = (T.chapters ? T.chapters(sub) : []) || [];
            var j3 = chs3.indexOf(ch);
            var i3 = subs.indexOf(sub);
            push({ id: cid2, title: ch, parent: sid2, order: 900 + (i3 < 0 ? 0 : i3) * 100 + (j3 < 0 ? 0 : j3), bigDir: 1 });
          }
          if (have[cid2]) pid = cid2;
        }
        var tg = tgCatId(x.n);
        push({ id: tg, title: x.n, parent: pid, order: ord++ });
        map[tgBankId(x.n)] = tg;
      });
      d.cats = cats;
      d.taxTree = stamp;
      try { TG_IDX = { sig: '', byTag: null, list: null, banks: null }; } catch (e2) {}
      try { save(); } catch (e3) {}
      return cats.length;
    } catch (e4) { return 0; }
  }
  function ensureTaxChapters() { return rebuildTaxTree(CUR, false); }
  function ensure() {
    if (!LOADED) load();
    var _now = Date.now();
    if (_now - _ENSURE_T >= 1200) {
      _ENSURE_T = _now;
      try { ensureBuiltinCats(); } catch (e) {} try { healParents(); } catch (e) {}
    }
    /* m278: 每次 ensure 都检查（stamp 相同立刻返回）。scheme.js 早于 tax.js 加载，
       启动时第一次 ensure 还没有 TAX，不能因为 1.2s 节流让侧栏/首页先画旧树。 */
    try { ensureTaxChapters(); } catch (e) {}
  }
  /* 方案被 importData / 切方案 / 云同步改过之后，下一次 ensure 必须立刻重算 */
  function ensureReset() { _ENSURE_T = 0; }

  /* ---------- 迁移：三级索引是唯一的考点方案 ----------
     旧版的「考点分类 / 考点分类 3 / 方案 2 …」全部删掉（连同它们的树和归属），
     只保留「默认方案（题库目录树）」+ 唯一一个 tax 方案，并把它设成默认，
     这样侧边栏一进来就是「学科 › 一级章 › 考点」。
     以后云同步又把旧方案拉回来，这里下次加载也会再清一次。 */
  var MIGRATING = false;
  function isLegacyTagScheme(s) {
    if (!s || !s.id || s.id === DEF) return false;
    if (s.tax === true) return false;
    if (s.mode === 'tag') return true;
    var nm = String(s.name || '');
    return /考点分类|知识点分类|三级索引/.test(nm) || /^方案\s*\d+$/.test(nm);
  }
  function migrateTaxOnly() {
    if (MIGRATING) return;
    MIGRATING = true;
    try {
      var changed = false;
      DB.list = DB.list.filter(function (s) {
        if (!s || !s.id) return false;
        if (!isLegacyTagScheme(s)) return true;
        delete DB.data[s.id]; delete MAP[s.id];
        changed = true;
        return false;
      });
      /* 万一有多个 tax 方案，只留第一个 */
      var seen = false;
      DB.list = DB.list.filter(function (s) {
        if (!s || s.tax !== true) return true;
        if (!seen) { seen = true; return true; }
        delete DB.data[s.id]; delete MAP[s.id];
        changed = true;
        return false;
      });
      /* 方案只留两种：系统分类 + 考点分类（tax） */
      var seenSys = false;
      DB.list = DB.list.filter(function (s) {
        if (!s || !s.id) return false;
        if (s.id === DEF) return true;
        if (s.tax === true) return true;
        if (String(s.name || '').indexOf('系统分类') === 0) {
          if (!seenSys) { seenSys = true; return true; }
        }
        delete DB.data[s.id]; delete MAP[s.id];
        changed = true;
        return false;
      });
      var canon = null;
      DB.list.forEach(function (s) { if (s && s.id !== DEF && s.tax === true && !canon) canon = s; });
      /* 一个 tax 方案都没有（比如刚清过数据）就自动建一个，侧边栏默认就是三级索引 */
      if (!canon) {
        canon = { id: 'scmtaxv2', name: '三级索引（学科 › 一级章 › 二级考点）', mode: 'tag', big: false, tax: true };
        DB.list.push(canon);
        DB.data[canon.id] = { cats: [] };
        MAP[canon.id] = {};
        changed = true;
      }
      /* 三级索引换过版本（书签/考点名变了）就把旧树清掉重画 */
      var TAXV = (typeof window !== 'undefined' && window.TAX && window.TAX.version) || '';
      if (canon && TAXV) {
        var built = '';
        try { built = localStorage.getItem('qbank.taxscheme.ver') || ''; } catch (e) {}
        if (built !== TAXV) {
          DB.data[canon.id] = { cats: [] };
          try { localStorage.setItem('qbank.taxscheme.ver', TAXV); } catch (e) {}
          changed = true;
        }
      }
      if (canon) {
        if (!DB.data[CUR]) CUR = canon.id;
      } else if (CUR !== DEF && !DB.data[CUR]) {
        CUR = DEF;
      }
      if (changed) { lsSet(K_SCH, DB); lsSet(K_MAP, MAP); }
      try { localStorage.setItem(K_CUR, CUR); } catch (e) {}
      /* 刚同步下来/刚建好的方案树是空的：等题库和标签就位后自动补一遍 */
      if (canon && !treeHasTax(canon.id)) autoFillTaxTree(canon.id);
    } catch (e) {
    } finally {
      MIGRATING = false;
    }
  }
  function treeHasTax(cid) {
    var c = (DB.data[cid] && DB.data[cid].cats) || [];
    for (var i = 0; i < c.length; i++) {
      var s = String((c[i] && c[i].id) || '');
      if (s.indexOf('tbs:') === 0 || s.indexOf('tbc:') === 0) return true;
    }
    return false;
  }
  function autoFillTaxTree(cid) {
    [400, 1200, 3000, 7000].forEach(function (ms) {
      setTimeout(function () {
        try {
          if (!DB.data[cid] || !DB.data[cid].cats) return;
          if (treeHasTax(cid)) return;
          var n = syncTagTree(cid);
          if (n) { apply(); }
        } catch (e) {}
      }, ms);
    });
  }
  function save() {
    lsSet(K_SCH, DB);
    lsSet(K_MAP, MAP);
    try { localStorage.setItem(K_CUR, CUR); } catch (e) {}
    if (CUR === DEF) lsSet(K_CATS, DB.data[DEF].cats);
  }

  /* ---------- 树 ---------- */
  function cats() {
    ensure();
    if (CUR === DEF) {
      /* 默认方案直接读老 key 的最新值，万一有别的脚本/旧代码写它 */
      var v = lsRaw(K_CATS, null);
      if (Array.isArray(v)) { DB.data[DEF].cats = v; }
    }
    /* 内置「系统分类」：树直接取方案文件里那份权威数据，
       不再读本机可能被同步清空过的副本（否则考点会全平铺到根上）。 */
    try {
      var ent0 = DB.list.filter(function (x) { return x && x.id === CUR; })[0];
      if (ent0 && String(ent0.name || '').indexOf('系统分类') === 0 && window.__SYS_CATS) {
        return window.__SYS_CATS;
      }
    } catch (e0) {}
    return (DB.data[CUR] && DB.data[CUR].cats) || [];
  }
  /* 「真实题库树」= 默认方案（DEF）的目录树。
     考点方案只是标签视图，不是题库目录树：首页 / 题库管理器永远按这棵树显示，
     免得考点文件夹被当成题库分类混进管理器。 */
  function plainCats() {
    ensure();
    if (!DB.data[DEF]) DB.data[DEF] = { cats: [] };
    var v = lsRaw(K_CATS, null);
    if (Array.isArray(v)) DB.data[DEF].cats = v;
    return (DB.data[DEF] && DB.data[DEF].cats) || [];
  }
  /* cat.js 的 saveCats() 会调这里：落树 + 对齐当前方案的归属 */
  function setCats(list) {
    ensure();
    if (!DB.data[CUR]) DB.data[CUR] = { cats: [] };
    DB.data[CUR].cats = Array.isArray(list) ? list : [];
    snapshot(CUR);
    save();
  }
  /* 把当前内存里的 b.cat 记进某个方案的 map（保存分类 / 切走之前各调一次） */
  function snapshot(sid) {
    if (!MAP[sid] || typeof MAP[sid] !== 'object') MAP[sid] = {};
    var m = MAP[sid];
    banks().forEach(function (b) {
      if (!b || !b.id) return;
      if (b.cat) m[b.id] = b.cat; else delete m[b.id];
    });
  }

  /* ---------- 归属 ---------- */
  function catOf(bankId) {
    ensure();
    var m = MAP[CUR] || {};
    return m[bankId] || '';
  }
  /* 写回磁盘用：永远给默认方案的归属 */
  function catForStore(bankId) {
    ensure();
    var m = MAP[DEF] || {};
    return m[bankId] || '';
  }
  function setCatOf(bankId, catId, sid) {
    ensure();
    var id = sid || CUR;
    if (!MAP[id] || typeof MAP[id] !== 'object') MAP[id] = {};
    if (catId) MAP[id][bankId] = catId; else delete MAP[id][bankId];
    save();
  }
  /* 把当前方案铺到每个 bank 对象上 */
  function apply() {
    ensure();
    var m = MAP[CUR] || {};
    var changed = 0;
    banks().forEach(function (b) {
      if (!b || !b.id) return;
      var want = m[b.id] || '';
      if (CUR === DEF && !want && b.cat) { m[b.id] = b.cat; want = b.cat; }  /* 新题库还没进表 */
      if ((b.cat || '') !== want) { b.cat = want || null; changed++; }
    });
    try { if (typeof invalidateBanks === 'function') invalidateBanks(); } catch (e) {}
    return changed;
  }

  /* ---------- 方案清单 ---------- */
  function list() { ensure(); return DB.list.map(function (s) { return { id: s.id, name: s.name }; }); }
  function current() { ensure(); return CUR; }
  function curName() {
    ensure();
    var s = DB.list.filter(function (x) { return x.id === CUR; })[0];
    return s ? s.name : CUR;
  }
  function has(id) { ensure(); return !!DB.data[id]; }

  function create(name, fromId) {
    ensure();
    var nm = trim(name) || ('方案 ' + (DB.list.length + 1));
    var id = uid();
    DB.list.push({ id: id, name: nm });
    /* 复制来源方案的文件夹树：默认方案的实时树在 qbank.cats.v1 里，
       DB.data['default'].cats 可能还是空的（只有 catsOf() 被调用过才同步） */
    var srcTree = null;
    if (fromId) {
      if (fromId === DEF) {
        var live = lsRaw(K_CATS, null);
        srcTree = Array.isArray(live) ? live : (DB.data[DEF] ? DB.data[DEF].cats : null);
      } else if (DB.data[fromId]) {
        srcTree = DB.data[fromId].cats;
      }
    }
    DB.data[id] = { cats: srcTree ? JSON.parse(JSON.stringify(srcTree)) : [] };
    /* 归属：来源方案还没拍过快照时，先按当前 b.cat 现拍一张 */
    if (fromId) {
      if (!MAP[fromId] || typeof MAP[fromId] !== 'object') {
        MAP[fromId] = {};
        if (fromId === CUR) banks().forEach(function (b) { if (b && b.id) MAP[fromId][b.id] = b.cat || ''; });
      }
      MAP[id] = JSON.parse(JSON.stringify(MAP[fromId] || {}));
    } else {
      MAP[id] = {};
    }
    save();
    return id;
  }
  function rename(id, name) {
    ensure();
    var nm = trim(name);
    if (!nm) return false;
    DB.list.forEach(function (s) { if (s.id === id) s.name = nm; });
    save();
    return true;
  }
  function remove(id) {
    ensure();
    if (!id || id === DEF) return false;
    DB.list = DB.list.filter(function (s) { return s && s.id !== id; });
    delete DB.data[id]; delete MAP[id];
    if (prefGet() === id) prefSet('');
    if (CUR === id) CUR = DEF;
    save();
    /* 有的旧版本会把方案列表另存一份，这里顺手也清掉，避免「删了又回来」 */
    try {
      ['qbank.scheme.list.v1', 'qbank.schemes.v1'].forEach(function (k) {
        var v = JSON.parse(localStorage.getItem(k) || 'null');
        if (v && Array.isArray(v)) localStorage.setItem(k, JSON.stringify(v.filter(function (x) { return (x && x.id) !== id; })));
      });
    } catch (e) {}
    LOADED = false; load();          /* 重新读一遍，确保内存与存储一致 */
    if (!DB.data[CUR]) CUR = DEF;
    apply();
    try { if (typeof window.dropTagBankCache === 'function') window.dropTagBankCache(); } catch (e) {}
    return !DB.list.some(function (x) { return x && x.id === id; });
  }
  function switchTo(id) {
    try { ensureReset(); } catch (e) {}
    ensure();
    if (!DB.data[id] || id === CUR) return false;
    snapshot(CUR);                       /* 先把当前视图记进当前方案 */
    CUR = id;
    save();
    var _curEnt = DB.list.filter(function (x) { return x && x.id === CUR; })[0];
    if (tagMode(CUR) && !(_curEnt && _curEnt.custom)) syncTagTree(CUR);  /* 新打的小标签：方案里自动补文件夹 */
    apply();
    try { if (typeof window.dropTagBankCache === 'function') window.dropTagBankCache(); } catch (e) {}
    return true;
  }

  /* ---------- 导出 / 导入（文件夹群组方案） ----------
     文件格式（.scheme.json）：
       {
         "app": "shuati-web", "kind": "scheme", "v": 1,
         "exportedAt": "2026-11-08T12:00:00.000Z",
         "name": "方案名",
         "cats":  [{ "id": "c...", "title": "内科", "parent": null, "order": 1 }],
         "banks": { "pth2": "c...", "pth": "" },
         "bankTitles": { "pth2": "阑尾炎长链题" }
       }
     banks 里是「题库 id → 文件夹 id（空串＝顶层）」；bankTitles 只是给人看 + 导入时按标题兜底。 */
  function exportCur() {
    ensure();
    var m = MAP[CUR] || {};
    var banks0 = banks();
    var mine = {}, titles = {};
    banks0.forEach(function (b) {
      if (!b || !b.id) return;
      var c = m[b.id] || '';
      if (CUR === DEF && !c && b.cat) c = b.cat;
      mine[b.id] = c || '';
      titles[b.id] = String(b.title || b.name || '').slice(0, 60);
    });
    return {
      app: 'shuati-web', kind: 'scheme', v: 1,
      exportedAt: new Date().toISOString(),
      name: curName(),
      cats: JSON.parse(JSON.stringify(cats() || [])),
      banks: mine,
      bankTitles: titles
    };
  }

  /* 导入：返回 { id, name, cats, banks, matched, dropped } 或 { error } */
  function importData(obj, asName) {
    try { ensureReset(); } catch (e) {}
    ensure();
    if (!obj || typeof obj !== 'object') return { error: '文件内容不是方案 JSON' };
    var catsIn = Array.isArray(obj.cats) ? obj.cats : (Array.isArray((obj.scheme || {}).cats) ? obj.scheme.cats : null);
    var banksIn = (obj.banks && typeof obj.banks === 'object') ? obj.banks
      : (obj.scheme && obj.scheme.banks && typeof obj.scheme.banks === 'object') ? obj.scheme.banks : null;
    if (!catsIn && !banksIn) return { error: '文件里没有 cats / banks 字段，不是方案文件' };

    var nm = trim(asName || obj.name || '导入的方案') || '导入的方案';
    var names = DB.list.map(function (s) { return s.name; });
    var nm2 = nm, k = 2;
    while (names.indexOf(nm2) >= 0) { nm2 = nm + '（导入 ' + k + '）'; k++; }

    var id = uid();
    /* 文件夹树：保留 id，父节点缺失就改成顶层 */
    var tree = (catsIn || []).map(function (c, i) {
      return { id: String(c && c.id || ('c' + i)), title: String((c && (c.title || c.name)) || '未命名'),
               parent: c && c.parent != null ? String(c.parent) : null,
               order: c && c.order != null ? (+c.order || 0) : i };
    }).filter(function (c) { return c.id && c.title; });
    var has = {};
    tree.forEach(function (c) { has[c.id] = 1; });
    tree.forEach(function (c) { if (c.parent && !has[c.parent]) c.parent = null; });

    /* 题库归属：先按 id，再按标题兜底 */
    var map = {}, matched = 0, dropped = 0;
    var banks0 = banks();
    var byId = {}, byTitle = {};
    banks0.forEach(function (b) {
      if (!b || !b.id) return;
      byId[b.id] = b;
      var t = String(b.title || b.name || '').trim();
      if (t && !byTitle[t]) byTitle[t] = b;
    });
    var titles = obj.bankTitles || {};
    Object.keys(banksIn || {}).forEach(function (bid) {
      var cat = String(banksIn[bid] == null ? '' : banksIn[bid]);
      var b = byId[bid] || (titles[bid] ? byTitle[String(titles[bid])] : null) || byTitle[String(bid)];
      if (!b) { dropped++; return; }
      if (cat && !has[cat]) cat = '';
      if (cat) map[b.id] = cat;
      matched++;
    });

    var modeIn = (obj && (obj.mode === 'tag' || obj.kind === 'tag' || obj.kind === 'tax')) ? 'tag' : '';
    var ent = { id: id, name: nm2 };
    if (modeIn) ent.mode = modeIn;
    if (obj && obj.custom) ent.custom = 1;   /* 自带层级的外来方案：别再按科目/章自动重排它 */
    DB.list.push(ent);
    DB.data[id] = { cats: tree };
    MAP[id] = map;
    save();
    return { id: id, name: nm2, cats: tree.length, banks: matched, dropped: dropped };
  }

  /* 这个题库还出现在哪些方案里（侧栏角标用） */
  function schemesOfBank(bankId) {
    ensure();
    var out = [];
    DB.list.forEach(function (s) {
      var m = MAP[s.id] || {};
      var cat = m[bankId] || '';
      if (!cat && s.id === DEF) {
        var b = banks().filter(function (x) { return x && x.id === bankId; })[0];
        if (b && b.cat) cat = b.cat;
      }
      if (cat) out.push({ id: s.id, name: s.name, cat: cat });
    });
    return out;
  }

  function raw() { ensure(); return { schemes: DB, map: MAP, cur: CUR }; }
  function adopt() { ensure(); snapshot(CUR); apply(); save(); }

  /* ============================================================
     按小知识点标签自动建方案（不靠 AI）
     ------------------------------------------------------------
     · 方案带 mode:'tag'，它的文件夹＝题目身上现有的**小标签**（不含七大基本标签）
     · 每个文件夹里放一个「虚拟题集」，id = 'tg:' + 标签；题目引用原题库的原题，
       作答 / 收藏 / 复习都记在原题上（app.js 的 kOf 用 q._bank 还原键）
     · 没有小标签的题不进任何文件夹（用户要求：不分类）
     · 一道题多个标签 → 出现在多个文件夹里（引用，不是复制）
     · 标签是现读现算的：以后打了新标签，切回方案时会自动补文件夹
     ============================================================ */
  function tagMode(sid) {
    ensure();
    var id = sid || CUR;
    var s = DB.list.filter(function (x) { return x && x.id === id; })[0];
    if (s && s.mode === 'tag') return true;
    /* 兜底：导入/老版本可能没把 mode 存下来；树里有考点节点就按考点方案处理 */
    try {
      /* 注意：不能用 DB.data[id].cats —— 内置「系统分类」的树是 cats() 交出来的
         （window.__SYS_CATS），DB 里那份可能是空的，pad 上就是这么判成 no 的。 */
      var cs = (id === CUR) ? cats() : ((DB.data[id] && DB.data[id].cats) || []);
      for (var i = 0; i < cs.length; i++) {
        if (cs[i] && String(cs[i].id).indexOf('tgcat:') === 0) return true;
      }
      /* 再兜一层：内置方案在，就按考点方案处理 */
      if (window.__SYS_CATS && window.__SYS_CATS.length) return true;
    } catch (e) {}
    return false;
  }

  function debugScheme() {
    try {
      ensure();
      var e = (DB.list || []).filter(function (x) { return x && x.id === CUR; })[0] || {};
      var cs = (DB.data[CUR] && DB.data[CUR].cats) || [];
      var tg = 0;
      for (var i = 0; i < cs.length; i++) if (cs[i] && String(cs[i].id).indexOf('tgcat:') === 0) tg++;
      return { id: CUR, name: e.name || '(未命名)', mode: e.mode || '-', custom: e.custom ? 1 : 0,
        cats: cs.length, tg: tg, builtin: (window.__SYS_CATS && window.__SYS_CATS.length) || 0,
        modeOfNow: (function(){ try { return tagMode() ? 'yes' : 'no'; } catch (e2) { return '?'; } })() };
    } catch (e) { return { err: String(e && e.message || e) }; }
  }
  function debugTag(id) {
    try {
      var s = String(id || '');
      if (s.indexOf('tg:') !== 0) return -1;
      var tag = decodeURIComponent(s.slice(3));
      var ix = tagIndex();
      return (ix.byTag[tag] || []).length;
    } catch (e) { return -2; }
  }
  function tgBankId(tag) { return 'tg:' + encodeURIComponent(String(tag)); }

  /* 系统 / 科目 / 主题 这些中间层本身没有题：把它们下面所有考点的题合成一个虚拟题集。
     约定：这种「聚合节点」的 tag 字符串是 '#' + 节点 id（例如 #tbs:sys01）。 */
  function isAggCat(catId) { return /^(tbs:|tbc:)/.test(String(catId || '')); }
  /* 换方案后按名字找回节点（旧 hash 里的 tbs:病理 → 新树里的同名列） */
  /* 换方案后按名字找回节点（旧 hash 里的 tbs:病理 → 新树里的「病理学」科目）。
     旧方案里科目叫「病理」，新方案叫「病理学」，所以不能只做全等：
     先全等，再「以它开头」，最后「包含」，取最短的那个（越短越像父节点）。 */
  function findCatByName(name) {
    try {
      var want = String(name == null ? '' : name).replace(/\s+/g, '');
      if (!want) return '';
      var cs = cats(), best = '', bestScore = 99;
      function score(t) {
        if (t === want) return 0;
        if (t.indexOf(want) === 0) return 10 + (t.length - want.length);
        if (t.indexOf(want) >= 0) return 50 + t.length;
        if (want.indexOf(t) === 0 && t.length >= 2) return 30 + (want.length - t.length);
        return 99;
      }
      for (var i = 0; i < cs.length; i++) {
        var c = cs[i];
        if (!c || !c.id) continue;
        var t = String(c.title || '').replace(/\s+/g, '');
        if (!t) continue;
        var sc = score(t);
        if (sc < bestScore) { bestScore = sc; best = String(c.id); }
      }
      return bestScore < 99 ? best : '';
    } catch (e) { return ''; }
  }
  function hasCat(catId) {
    try {
      var want = String(catId == null ? '' : catId);
      var cs = cats();
      for (var i = 0; i < cs.length; i++) {
        var c = cs[i];
        if (!c || !c.id) continue;
        if (String(c.id) === want) return true;
        try { if (decodeURIComponent(String(c.id)) === decodeURIComponent(want)) return true; } catch (e) {}
      }
    } catch (e) {}
    return false;
  }
  function catDescIds(catId) {
    var all = cats(), kidsMap = Object.create(null), out = [], seen = Object.create(null);
    /* 节点 id 里的 \x01 分隔符有两种写法：字面 %01 和真实控制字符（URL 解码后）。
       统一成 %01 再比父子关系，否则从 URL 进来的 id 永远对不上方案里的 parent。 */
    function nk(v) {
      /* 规范成「解码后的原始字符串 + \x01 统一写成 |」：
         id 可能带 %E7%94%9F 这种百分号编码，也可能已经被 URL 解码成汉字，
         父节点同理，先解码再比，才不会两套写法互相认不出。 */
      var t = String(v == null ? '' : v);
      for (var gi = 0; gi < 3; gi++) {
        try {
          var d = decodeURIComponent(t);
          if (d === t) break;
          t = d;
        } catch (e) { break; }
      }
      return t.replace(/\u0001/g, '|');
    }
    var stack = [nk(catId)], guard = 0;
    all.forEach(function (c) {
      if (!c || !c.id) return;
      var p0 = String(c.parent || '');
      if (!p0) return;
      (kidsMap[nk(p0)] = kidsMap[nk(p0)] || []).push(nk(c.id));
    });
    /* 兜底：方案数据里的 parent 被旧版本清空过时，用内置的权威父子表补上 */
    try {
      var SYS = window.__SYSPATHS;
      if (SYS) {
        Object.keys(SYS).forEach(function (cid) {
          var pid = nk(SYS[cid]);
          if (!pid) return;
          var arr = kidsMap[pid] || (kidsMap[pid] = []);
          if (arr.indexOf(nk(cid)) < 0) arr.push(nk(cid));
        });
      }
    } catch (eS) {}
    while (stack.length && guard++ < 8000) {
      var cur = stack.pop();
      if (seen[cur]) continue;
      seen[cur] = 1; out.push(cur);
      (kidsMap[cur] || []).forEach(function (k) { if (!seen[k]) stack.push(k); });
    }
    return out;
  }
  function aggTagsOf(catId) {
    var tags = [];
    catDescIds(catId).forEach(function (id) {
      if (String(id).indexOf('tgcat:') !== 0) return;
      var t = String(id).slice(6);
      try { t = decodeURIComponent(t); } catch (e) {}
      if (t) tags.push(t);
    });
    return tags;
  }
  function aggRowsOf(catId) {
    var ix = tagIndex(), seen = Object.create(null), rows = [];
    aggTagsOf(catId).forEach(function (tag) {
      (ix.byTag[tag] || []).forEach(function (it) {
        var k = it.b.id + '#' + it.q.id;
        if (seen[k]) return;
        seen[k] = 1; rows.push({ tag: tag, it: it });
      });
    });
    return rows;
  }
  function tgCatId(tag) { return 'tgcat:' + encodeURIComponent(String(tag)); }
  /* 三级索引的两个上层文件夹：科目（tbs:）、讲义一级章（tbc:）。章 id 里带科目，避免同名章撞车 */
  function tbSubId(sub) { return 'tbs:' + encodeURIComponent(String(sub)); }
  function tbChapId(sub, ch) { return 'tbc:' + encodeURIComponent(String(sub) + '\u0001' + String(ch)); }
  function taxy() { return (typeof window !== 'undefined' && window.TAX) || null; }
  /* 科目/章：tax.js 的索引优先；索引里没有的（用户新加的考点、老标签）退回 tags.js 学到的科目归属，
     这样至少能挂进科目文件夹，不会孤零零平铺在根上。 */
  function taxSubOf(t) {
    var T = taxy();
    var s = (T && T.subOf(t)) || '';
    if (!s) { try { if (typeof window.subOf === 'function') s = window.subOf(t) || ''; } catch (e) {} }
    if (!s) { try { if (window.TAGS && typeof TAGS.subOf === 'function') s = TAGS.subOf(t) || ''; } catch (e) {} }
    return s;
  }
  function taxChOf(t) { var T = taxy(); return (T && T.chOf(t)) || ''; }
  function basicSet() {
    var out = {};
    try {
      var b = (window.TAGS && TAGS.basic) ? TAGS.basic() : [];
      (b || []).forEach(function (t) { out[String(t)] = 1; });
    } catch (e) {}
    return out;
  }
  function tagsOfQ(bank, q) {
    var k = bank.id + '#' + q.id;
    var ts = [];
    try { if (window.TAGS && TAGS.of) ts = TAGS.of(k) || []; } catch (e) { ts = []; }
    if (!ts.length && q && q.tags && q.tags.length) ts = q.tags;
    return ts.map(function (t) { return String(t || '').trim(); }).filter(Boolean);
  }
  /* 垃圾标签：日期（2026-11-09 / 2026年11月9日）、纯数字/标点、太长的一段话 */
  var JUNK_TAG = /^[\d\s\-\/.:：年月日号]+$|^\d{4}\s*[-\/.年]\s*\d{1,2}/;
  function isJunkTag(t) {
    var s = String(t || '').trim();
    if (!s) return true;
    if (s.length > 14) return true;
    if (JUNK_TAG.test(s)) return true;
    return false;
  }
  /* 这道题属于哪个大标签（取标签里第一个基本标签） */
  function bigOfQ(bank, q) {
    var basic = basicSet();
    var ts = tagsOfQ(bank, q);
    for (var i = 0; i < ts.length; i++) if (basic[ts[i]]) return ts[i];
    return '';
  }
  /* ---- 标签倒排索引：一次扫描，全部标签共用；标签改了 / 题库变了才重建 ----
     以前 smallTags() 全库扫一遍、tagBankOf() 每个标签再全库扫一遍，
     标签一多就是 O(标签数 x 题数)，第一次进方案会直接卡死。 ---- */
  var TG_IDX = { sig: '', byTag: null, list: null, banks: null };
  var TGP_KEY = 'scm.tgidx.v2';
  function tgpSave(ix) {
    try {
      /* 暂停写缓存：序列化几万条 + 写 sessionStorage 在 iPad 上会顶到内存上限，
         标签页直接被系统回收（看起来就是「卡出去」）。先只保留内存索引。 */
      if (1) return;
      if (!ix || !ix.list) return;
      var tags = {}, total = 0;
      ix.list.forEach(function (t) {
        var arr = [];
        (ix.byTag[t] || []).forEach(function (it) {
          if (!it || !it.b || !it.q) return;
          arr.push([String(it.b.id), String(it.q.id)]);
          total++;
        });
        if (arr.length) tags[t] = arr;
      });
      if (total > 60000) return;
      sessionStorage.setItem(TGP_KEY, JSON.stringify({ sig: ix.sig, tags: tags }));
    } catch (e) {}
  }
  function tgpLoad(sig) {
    try {
      var raw = null;
      try { sessionStorage.removeItem(TGP_KEY); } catch (eR) {}
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || o.sig !== sig || !o.tags) return null;
      var bmap = Object.create(null), qmap = Object.create(null);
      banks().forEach(function (b) {
        if (!b || !b.id) return;
        bmap[b.id] = b;
        var m = Object.create(null);
        (b.questions || []).forEach(function (q) { if (q && q.id != null) m[String(q.id)] = q; });
        qmap[b.id] = m;
      });
      var byTag = Object.create(null), hit = 0;
      var list = Object.keys(o.tags).sort(function (a, b2) { return a.localeCompare(b2, 'zh'); });
      list.forEach(function (t) {
        var arr = [];
        (o.tags[t] || []).forEach(function (pr) {
          var b = bmap[pr[0]], q = qmap[pr[0]] && qmap[pr[0]][pr[1]];
          if (b && q) { arr.push({ b: b, q: q, big: '' }); hit++; }
        });
        byTag[t] = arr;
      });
      if (!hit) return null;
      return { sig: sig, byTag: byTag, list: list, banks: Object.create(null) };
    } catch (e) { return null; }
  }
  var SIG_MEMO = { t: 0, v: '' };
  /* 虚拟题集的 bank.questions 是 getter（第一次访问会把整批题复制一遍）。
     banksSig 只需要一个「变没变」的指纹，不能真去复制题目，否则上万题的考点一开就卡。 */
  function bankQN(b) {
    if (!b) return 0;
    if (b.virtualTag) {
      if (Array.isArray(b.__qs)) return b.__qs.length;
      if (String(b.virtualTag).charAt(0) === '#') return 0;   /* 聚合节点：数量由子标签决定，不进指纹 */
      var ix = TG_IDX;
      if (ix && ix.byTag) {
        var rows = ix.byTag[b.virtualTag];
        return rows ? rows.length : 0;
      }
      return 0;
    }
    return (b.questions || []).length;
  }
  function banksSig() {
    var now = Date.now();
    if (SIG_MEMO.v && (now - SIG_MEMO.t) < 300) return SIG_MEMO.v;
    var n = 0, q = 0;
    banks().forEach(function (b) { if (b && b.id) { n++; q += bankQN(b); } });
    SIG_MEMO = { t: now, v: n + ':' + q + ':' + (window.__TAGS_REV || 0) };
    return SIG_MEMO.v;
  }
  function prewarmTagIndex() {
    try {
      if (prewarmTagIndex._d) return;
      prewarmTagIndex._d = 1;
      var go = function () { try { tagIndex(); } catch (e) {} };
      if (window.requestIdleCallback) requestIdleCallback(go, { timeout: 4000 });
      else setTimeout(go, 1200);
    } catch (e) {}
  }
  try {
    /* 预热暂时关闭：同步建 4 秒会冻住主线程，先分段化再说 */
    /* prewarm disabled */
  } catch (eL) {}
  function tagIndex() {
    ensure();
    var _pt = (window.performance && performance.now) ? performance.now() : Date.now();
    var _pp = (window.__P = window.__P || {});
    var sig = banksSig();
    /* 索引一旦建成会按 banksSig 复用，但 iPad / 手机上题库常分几批到位：
       「题库数+题数」没变、题目的 tags 却还在补，这时 sig 相同而索引是残的
       （表现：tagList=1、点考点 n=0）。所以索引过小时不认缓存，重扫一次（3 秒内不重复扫）。 */
    var thin = !TG_IDX.list || TG_IDX.list.length < 5;
    var recently = TG_IDX.builtAt && (Date.now() - TG_IDX.builtAt < 3000);
    if (TG_IDX.byTag && TG_IDX.sig === sig && !(thin && !recently)) return TG_IDX;
    _pp.t_sig = Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - _pt);
    var _t0 = _pt;
    var cached = tgpLoad(sig);
    _pp.t_cache = Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - _t0);
    if (cached) {
      TG_IDX = cached;
      try { (window.__P = window.__P || {}).idx = Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - _t0); window.__P.idxsrc = 'cache'; } catch (e0) {}
      return TG_IDX;
    }
    var basic = basicSet(), byTag = Object.create(null);
    banks().forEach(function (b) {
      if (!b || !b.id || !Array.isArray(b.questions)) return;
      b.questions.forEach(function (qq) {
        if (!qq) return;
        var ts = tagsOfQ(b, qq);
        if (!ts.length) return;
        /* big 只取「第一个基本标签」，原来在循环里调 bigOfQ 会把 tagsOfQ 再跑一遍 */
        var bigq = '';
        for (var i0 = 0; i0 < ts.length; i0++) { if (basic[ts[i0]]) { bigq = ts[i0]; break; } }
        for (var i1 = 0; i1 < ts.length; i1++) {
          var t = ts[i1];
          if (basic[t] || isJunkTag(t)) continue;
          var arr = byTag[t] || (byTag[t] = []);
          arr.push({ b: b, q: qq, big: bigq });
        }
      });
    });
    _pp.t_loop = Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - _t0);
    var list = Object.keys(byTag).sort(function (a, b2) { return a.localeCompare(b2, 'zh'); });
    _pp.t_sort = Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - _t0);
    TG_IDX = { sig: sig, byTag: byTag, list: list, banks: Object.create(null), builtAt: Date.now() };
    var _tS = ((window.performance && performance.now) ? performance.now() : Date.now());
    tgpSave(TG_IDX);
    _pp.t_save = Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - _tS);
    try {
      window.__P = window.__P || {};
      window.__P.idx = Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - _t0);
      window.__P.idxsrc = 'build';
    } catch (e1) {}
    return TG_IDX;
  }
  /* 某个考点文件夹的题数 / 已答（只查索引，不造题目行 —— 列目录时用这个，快得多） */
  function tagStatOf(catId) {
    if (isAggCat(catId)) {
      /* 只统计、不造行：原来 aggRowsOf 会把每个考点的题都实例化一遍，
         列目录时 441 个节点就是几百万次对象分配。这里直接数索引里的条数。 */
      var ixA0 = tagIndex(), A0 = (typeof ANS === 'object' && ANS) ? ANS : {};
      var tags0 = aggTagsOf(catId), n0 = 0, done0 = 0, seen0 = Object.create(null);
      tags0.forEach(function (t0) {
        (ixA0.byTag[t0] || []).forEach(function (it0) {
          var k0 = it0.b.id + '#' + it0.q.id;
          if (seen0[k0]) return;
          seen0[k0] = 1; n0++;
          var a0 = A0[k0]; if (a0 && !a0.redo) done0++;
        });
      });
      return { n: n0, done: done0, tag: String(catId) };
    }
    var tag = String(catId || '').replace(/^tgcat:/, '');
    try { tag = decodeURIComponent(tag); } catch (e0) {}
    var ix = tagIndex();
    var arr = ix.byTag[tag] || [];
    var done = 0;
    try {
      var A = (typeof ANS === 'object' && ANS) ? ANS : {};
      arr.forEach(function (it) {
        var a = A[it.b.id + '#' + it.q.id];
        if (a && !a.redo) done++;
      });
    } catch (e1) {}
    return { n: arr.length, done: done, tag: tag };
  }

  /* 考点方案的总题数 / 已答（按「题」去重，不是按标签累加） */
  function tagTotal() {
    var ix = tagIndex();
    var seen = Object.create(null), q = 0, done = 0;
    var A = (typeof ANS === 'object' && ANS) ? ANS : {};
    ix.list.forEach(function (t) {
      (ix.byTag[t] || []).forEach(function (it) {
        var k = it.b.id + '#' + it.q.id;
        if (seen[k]) return;
        seen[k] = 1; q++;
        var a = A[k];
        if (a && !a.redo) done++;
      });
    });
    return { q: q, done: done, tags: ix.list.length };
  }

  /* 一次性把「每个节点的题数」算出来：把每个考点的题沿 parent 链往上滚，
     列目录时直接查表，不再对 441 个节点各算一次（那是 O(节点 x 题)）。 */
  var STAT_MEMO = { sig: '', map: null };
  function statMap() {
    var ix = tagIndex();
    if (STAT_MEMO.map && STAT_MEMO.sig === ix.sig) return STAT_MEMO.map;
    var par = Object.create(null), idOfTag = Object.create(null);
    cats().forEach(function (c) {
      if (!c || !c.id) return;
      par[c.id] = c.parent || '';
      if (String(c.id).indexOf('tgcat:') === 0) {
        var t = String(c.id).slice(6);
        try { t = decodeURIComponent(t); } catch (e0) {}
        idOfTag[t] = c.id;
      }
    });
    var sets = Object.create(null);
    ix.list.forEach(function (t) {
      var nid = idOfTag[t];
      if (!nid) return;
      var arr = ix.byTag[t] || [];
      if (!arr.length) return;
      var seen = Object.create(null), keys = [];
      arr.forEach(function (it) {
        var k = it.b.id + '#' + it.q.id;
        if (seen[k]) return;
        seen[k] = 1; keys.push(k);
      });
      var cur = nid, guard = 0;
      while (cur && guard++ < 12) {
        var st = sets[cur] || (sets[cur] = Object.create(null));
        keys.forEach(function (k) { st[k] = 1; });
        cur = par[cur];
      }
    });
    var map = Object.create(null);
    Object.keys(sets).forEach(function (nid) { map[nid] = Object.keys(sets[nid]).length; });
    STAT_MEMO = { sig: ix.sig, map: map };
    return map;
  }

  /* 每个节点的「已答」数：和 statMap 同一套祖先滚动，只数做过的题
     （作答记录里 !redo 才算做过）。侧栏画完成率圆环时与题数一起用。 */
  var STAT_DONE = { sig: '', map: null };
  function statDoneMap() {
    var ix = tagIndex();
    /* 「已答」跟着作答记录变，不跟标签变，所以缓存键除了索引签名还要带作答版本号 */
    var dk = ix.sig + '|' + String(window.__ANS_REV || 0);
    if (STAT_DONE.map && STAT_DONE.sig === dk) return STAT_DONE.map;
    var par = Object.create(null), idOfTag = Object.create(null);
    cats().forEach(function (c) {
      if (!c || !c.id) return;
      par[c.id] = c.parent || '';
      if (String(c.id).indexOf('tgcat:') === 0) {
        var t = String(c.id).slice(6);
        try { t = decodeURIComponent(t); } catch (e0) {}
        idOfTag[t] = c.id;
      }
    });
    var A = (typeof ANS === 'object' && ANS) ? ANS : {};
    var sets = Object.create(null);
    ix.list.forEach(function (t) {
      var nid = idOfTag[t];
      if (!nid) return;
      var arr = ix.byTag[t] || [];
      if (!arr.length) return;
      var seen = Object.create(null), keys = [];
      arr.forEach(function (it) {
        var k = it.b.id + '#' + it.q.id;
        if (seen[k]) return;
        seen[k] = 1;
        var a = A[k];
        if (a && !a.redo) keys.push(k);
      });
      if (!keys.length) return;
      var cur = nid, guard = 0;
      while (cur && guard++ < 12) {
        var st = sets[cur] || (sets[cur] = Object.create(null));
        keys.forEach(function (k) { st[k] = 1; });
        cur = par[cur];
      }
    });
    var map = Object.create(null);
    Object.keys(sets).forEach(function (nid) { map[nid] = Object.keys(sets[nid]).length; });
    STAT_DONE = { sig: dk, map: map };
    return map;
  }

  /* 一次算两层：每个节点的「题数」与「已答数」，并且只统计 keep 里那些题库
     （keep = 当前勾选的题库来源名 / id；空 = 不筛，算全部）。
     侧栏完成率的分母就用这里的 n —— 勾了来源之后，分母跟着变小。 */
  var STAT_PAIR = { sig: '', n: null, done: null };
  function statPair(keep) {
    var ix = tagIndex();
    var A = (typeof ANS === 'object' && ANS) ? ANS : {};
    var ks = '';
    try { ks = (keep && keep.length) ? keep.slice().sort().join('\u0001') : ''; } catch (eK) { ks = ''; }
    var pk = ix.sig + '|' + String(window.__ANS_REV || 0) + '|' + ks;
    if (STAT_PAIR.n && STAT_PAIR.sig === pk) return { n: STAT_PAIR.n, done: STAT_PAIR.done };
    var useKeep = !!(keep && keep.length);
    function pass(it) {
      if (!useKeep) return true;
      var t = String(it.b.title || it.b.name || ''), id = String(it.b.id || '');
      return keep.indexOf(t) >= 0 || keep.indexOf(id) >= 0;
    }
    var par = Object.create(null), idOfTag = Object.create(null);
    cats().forEach(function (c) {
      if (!c || !c.id) return;
      par[c.id] = c.parent || '';
      if (String(c.id).indexOf('tgcat:') === 0) {
        var t = String(c.id).slice(6);
        try { t = decodeURIComponent(t); } catch (e0) {}
        idOfTag[t] = c.id;
      }
    });
    var sAll = Object.create(null), sDone = Object.create(null);
    ix.list.forEach(function (t) {
      var nid = idOfTag[t];
      if (!nid) return;
      var arr = ix.byTag[t] || [];
      if (!arr.length) return;
      var seen = Object.create(null), keys = [], keysD = [];
      arr.forEach(function (it) {
        if (!pass(it)) return;
        var k = it.b.id + '#' + it.q.id;
        if (seen[k]) return;
        seen[k] = 1;
        keys.push(k);
        var a = A[k];
        if (a && !a.redo) keysD.push(k);
      });
      if (!keys.length) return;
      var cur = nid, guard = 0;
      while (cur && guard++ < 12) {
        var sa = sAll[cur] || (sAll[cur] = Object.create(null));
        keys.forEach(function (k) { sa[k] = 1; });
        if (keysD.length) {
          var sd = sDone[cur] || (sDone[cur] = Object.create(null));
          keysD.forEach(function (k) { sd[k] = 1; });
        }
        cur = par[cur];
      }
    });
    var nMap = Object.create(null), dMap = Object.create(null);
    Object.keys(sAll).forEach(function (id) { nMap[id] = Object.keys(sAll[id]).length; });
    Object.keys(sDone).forEach(function (id) { dMap[id] = Object.keys(sDone[id]).length; });
    STAT_PAIR = { sig: pk, n: nMap, done: dMap };
    return { n: nMap, done: dMap };
  }
  function smallTags() {
    ensure();
    return tagIndex().list.slice(0);
  }
  function tagBankOf(tag) {
    ensure();
    if (String(tag).charAt(0) === '#') {
      var nid = String(tag).slice(1);
      var cn = null;
      try {
        var _cs = cats(), _nd = nid;
        try { _nd = decodeURIComponent(nid); } catch (e0) {}
        for (var ci = 0; ci < _cs.length; ci++) {
          var cc = _cs[ci];
          if (!cc || !cc.id) continue;
          var _cd = String(cc.id);
          if (_cd === nid) { cn = cc; break; }
          try { if (decodeURIComponent(_cd) === _nd) { cn = cc; break; } } catch (e1) {}
          try { if (decodeURIComponent(_cd) === nid) { cn = cc; break; } } catch (e2) {}
        }
      } catch (eC) {}
      var ab = {
        id: tgBankId(tag), title: (cn && cn.title) || nid, name: (cn && cn.title) || nid,
        virtualTag: tag, questions: [], source: 'tagagg', createdAt: 0, cat: null
      };
      Object.defineProperty(ab, 'questions', {
        enumerable: true, configurable: true,
        get: function () {
          var ixA = tagIndex();
          if (ab.__qs && ab.__sig === ixA.sig) return ab.__qs;
          var qs = aggRowsOf(nid).map(function (r) {
            var o = {};
            Object.keys(r.it.q).forEach(function (k) { o[k] = r.it.q[k]; });
            o._bank = r.it.b.id; o._bname = String(r.it.b.title || r.it.b.name || '');
            o._srcKey = r.it.b.id + '#' + r.it.q.id;
            o.__oid = r.it.q.id;
            o.id = r.it.b.id + '#' + r.it.q.id;
            return o;
          });
          ab.__qs = qs; ab.__sig = ixA.sig;
          return qs;
        }
      });
      return ab;
    }
    var ix = tagIndex();
    var hit = ix.banks[tag];
    if (hit) return hit;
    var b = {
      id: tgBankId(tag), title: tag, name: tag, virtualTag: tag,
      questions: [], source: 'tag', createdAt: 0, cat: null
    };
    /* 惰性：真正要题（打开题集 / 显示题数）时才复制，列目录时不做任何复制 */
    Object.defineProperty(b, 'questions', {
      enumerable: true,
      configurable: true,
      get: function () {
        /* 题库是异步从 IndexedDB 回来的：闭包里的 ix 可能是旧索引（当时还没有题库），
           所以每次都向 tagIndex() 要当下的索引，sig 变了就重算 */
        var ix2 = tagIndex();
        if (b.__qs && b.__sig === ix2.sig) return b.__qs;
        var qs = (ix2.byTag[tag] || []).map(function (it) {
          var o = {};
          Object.keys(it.q).forEach(function (kk) { o[kk] = it.q[kk]; });
          o._bank = it.b.id; o._bname = String(it.b.title || it.b.name || '');
          o._srcKey = it.b.id + '#' + it.q.id;   /* 标签/科目按原题查，虚拟题集才有六科计数 */
          /* 不同题库的题号会重（都从 1 起），虚拟题集里必须用唯一 id；
             否则 step() 按 id 找当前题永远命中第一道 → 下一题在 1-2-3 里打转 */
          o.__oid = it.q.id;
          o.id = it.b.id + '#' + it.q.id;
          return o;
        });
        b.__qs = qs;
        b.__sig = ix2.sig;
        return qs;
      },
      set: function (v) { b.__qs = v; }
    });
    ix.banks[tag] = b;
    return b;
  }
  var TB_CACHE = { key: '', list: null };
  function tagBanks() {
    ensure();
    if (!tagMode()) return [];
    var ix = tagIndex();
    var m = MAP[CUR] || {};
    var ck = ix.sig + '|' + CUR + '|' + Object.keys(m).length;
    if (TB_CACHE.key === ck && TB_CACHE.list) return TB_CACHE.list;
    var out = [], seen = {};
    Object.keys(m).forEach(function (bid) {
      if (String(bid).indexOf('tg:') !== 0 || seen[bid]) return;
      seen[bid] = 1;
      var tag = '';
      try { tag = decodeURIComponent(String(bid).slice(3)); } catch (e) { tag = String(bid).slice(3); }
      if (!tag) return;
      var b = tagBankOf(tag);
      if (b.cat !== (m[bid] || null)) { b.cat = m[bid] || null; }
      out.push(b);
    });
    out.sort(function (a, b) { return String(a.title).localeCompare(String(b.title), 'zh'); });
    TB_CACHE = { key: ck, list: out };
    return out;
  }
  function tagBankById(id) {
    ensure();
    if (String(id || '').indexOf('tg:') !== 0) return null;
    /* 不再要求 tagMode()：刚打开页面时方案还在异步加载，tagMode() 还是 false，
       会让“点考点”被当成找不到题集而跳回首页；tg: 前缀本身已说明是标签题集。 */
    var tag = '';
    try { tag = decodeURIComponent(String(id).slice(3)); } catch (e) { tag = String(id).slice(3); }
    if (!tag) return null;
    var b = tagBankOf(tag);
    b.cat = (MAP[CUR] || {})[id] || null;
    return b;
  }
  /* 某个标签文件夹里的「题目行」：一道题一行（虚拟单题集，点开＝打开这个标签的题集并定位到该题） */
  var TQ_CACHE = { key: '', map: null };
  function tagQList(catId) {
    ensure();
    if (!tagMode()) return [];
    if (isAggCat(catId)) {
      var nodeId = String(catId);
      var ckA = 'agg|' + CUR + '|' + nodeId;
      if (TQ_CACHE.key !== ckA) TQ_CACHE = { key: ckA, map: Object.create(null) };
      if (TQ_CACHE.map[nodeId]) return TQ_CACHE.map[nodeId];
      var rowsA = aggRowsOf(nodeId).map(function (r) {
        var q = r.it.q;
        var stem = String(q.stem || q.title || q.q || q.name || '').replace(/\s+/g, ' ').trim();
        var title = stem.slice(0, 34) || ('第 ' + q.id + ' 题');
        var one = {};
        Object.keys(q).forEach(function (k) { one[k] = q[k]; });
        one._bank = r.it.b.id; one._bname = String(r.it.b.title || r.it.b.name || '');
        return {
          id: 'tgq:' + encodeURIComponent(r.tag) + '|' + r.it.b.id + '#' + q.id,
          title: title, name: title, virtualTag: r.tag,
          virtualQ: { bankId: r.it.b.id, qid: q.id }, source: 'tagq',
          cat: catId, at: +((r.it.b && r.it.b.createdAt) || 0), bankName: String(r.it.b.title || r.it.b.name || ''),
          questions: [one], createdAt: 0
        };
      });
      TQ_CACHE.map[nodeId] = rowsA;
      return rowsA;
    }
    var tag = '';
    try { tag = decodeURIComponent(String(catId).slice(6)); } catch (e) { tag = String(catId).slice(6); }
    if (!tag) return [];
    var ix = tagIndex();
    var ck = ix.sig + '|' + CUR + '|' + tag;
    if (TQ_CACHE.key !== ck) TQ_CACHE = { key: ck, map: Object.create(null) };
    if (TQ_CACHE.map[tag]) return TQ_CACHE.map[tag];
    var rows = (ix.byTag[tag] || []).map(function (it) {
      var q = it.q;
      var stem = String(q.stem || q.title || q.q || q.name || '').replace(/\s+/g, ' ').trim();
      var title = stem.slice(0, 34) || ('第 ' + q.id + ' 题');
      var one = {};
      Object.keys(q).forEach(function (k) { one[k] = q[k]; });
      one._bank = it.b.id; one._bname = String(it.b.title || it.b.name || '');
      return {
        id: 'tgq:' + encodeURIComponent(tag) + '|' + it.b.id + '#' + q.id,
        title: title, name: title, virtualTag: tag,
        virtualQ: { bankId: it.b.id, qid: q.id }, source: 'tagq',
        cat: catId, at: +((it.b && it.b.createdAt) || 0), bankName: String(it.b.title || it.b.name || ''),
        questions: [one], createdAt: 0
      };
    });
    TQ_CACHE.map[tag] = rows;
    return rows;
  }
  /* 自检用：某个中间层下面到底挂了多少考点、这些考点名在题库标签里能命中多少题 */
  function aggDebug(catId) {
    ensure();
    try {
      var ids = catDescIds(catId);
      var tags = aggTagsOf(catId);
      var ix = tagIndex(), hit = 0, miss = [];
      tags.forEach(function (t) {
        var arr = ix.byTag[t] || [];
        hit += arr.length;
        if (!arr.length && miss.length < 4) miss.push(t);
      });
      var all = cats();
      var noParent = 0, tbc0 = null, tg0 = null, kidsOfNode = 0;
      all.forEach(function (c) {
        if (!c || !c.id) return;
        if (!c.parent) noParent++;
        var sid2 = String(c.id);
        if (!tbc0 && sid2.indexOf('tbc:') === 0) tbc0 = { id: sid2.slice(0, 34), parent: String(c.parent || '').slice(0, 34) };
        if (!tg0 && sid2.indexOf('tgcat:') === 0) tg0 = { id: sid2.slice(0, 40), parent: String(c.parent || '').slice(0, 40) };
        if (String(c.parent || '') === String(catId)) kidsOfNode++;
      });
      return {
        nodes: ids.length, tags: tags.length, hit: hit,
        sample: tags.slice(0, 3), miss: miss,
        idSample: ids.slice(0, 3), pooled: ix.list.length,
        cats: all.length, noParent: noParent, kidsOfNode: kidsOfNode,
        tbc0: tbc0, tg0: tg0
      };
    } catch (e) { return { err: e && e.message }; }
  }
  /* 由 id 还原一条题目行（深链接 / 刷新时用） */
  function tagQById(id) {
    ensure();
    var s = String(id || '');
    if (s.indexOf('tgq:') !== 0) return null;
    var rest = s.slice(4);
    var bar = rest.indexOf('|');
    if (bar < 0) return null;
    var tag = '';
    try { tag = decodeURIComponent(rest.slice(0, bar)); } catch (e) { tag = rest.slice(0, bar); }
    var inner = rest.slice(bar + 1);
    var hash = inner.lastIndexOf('#');
    if (hash < 0) return null;
    var bid = inner.slice(0, hash), qid = inner.slice(hash + 1);
    var rb = banks().filter(function (b) { return b && b.id === bid; })[0];
    if (!rb) return null;
    var q = (rb.questions || []).filter(function (x) { return x && String(x.id) === qid; })[0];
    if (!q) return null;
    var stem = String(q.stem || q.title || q.q || q.name || '').replace(/\s+/g, ' ').trim();
    var one = {};
    Object.keys(q).forEach(function (k) { one[k] = q[k]; });
    one._bank = rb.id; one._bname = String(rb.title || rb.name || '');
    return {
      id: s, title: stem.slice(0, 34), name: stem.slice(0, 34), virtualTag: tag,
      virtualQ: { bankId: rb.id, qid: q.id }, source: 'tagq', cat: null,
      bankName: String(rb.title || rb.name || ''), questions: [one], createdAt: 0
    };
  }
  /* 这个标签下的题，多数属于哪个大标签 */
  function bigTitleOf(tag) {
    var ix = tagIndex();
    var c = {}, best = '', n = 0;
    (ix.byTag[tag] || []).forEach(function (it) { var g = it.big || ''; if (g) c[g] = (c[g] || 0) + 1; });
    Object.keys(c).forEach(function (k) { if (c[k] > n) { n = c[k]; best = k; } });
    return best;
  }
  /* 把现在的小标签同步成这个方案的文件夹（幂等；新标签会补进来） */
  function syncTagTree(sid) {
    ensure();
    var id = sid || CUR;
    if (!tagMode(id)) return 0;
    if (!DB.data[id]) DB.data[id] = { cats: [] };
    var cats = DB.data[id].cats;
    var sch = DB.list.filter(function (x) { return x && x.id === id; })[0] || {};
    var big = !!sch.big;
    var TAX = taxy();
    var tax = !!sch.tax && !!TAX;      /* 三级索引：科目 › 讲义一级章 › 考点（优先于大标签分层） */
    if (tax) { rebuildTaxTree(id, true); return 0; }   /* m278：考点方案整棵树按 TAX 全量重建（科 › 章 › 考点） */
    var ix = tagIndex();
    if (!MAP[id] || typeof MAP[id] !== 'object') MAP[id] = {};
    var added = 0, have = {};
    cats.forEach(function (c) { if (c && c.id) have[c.id] = 1; });
    /* 大标签这一层 */
    var bigCat = {};
    if (big) {
      var used = {};
      ix.list.forEach(function (t) { var g = bigTitleOf(t); if (g) used[g] = 1; });
      Object.keys(used).sort(function (a, b) { return a.localeCompare(b, 'zh'); }).forEach(function (g, i) {
        var cid = 'tgb:' + encodeURIComponent(g);
        bigCat[g] = cid;
        if (!have[cid]) { cats.push({ id: cid, title: g, parent: null, order: i + 1, bigDir: 1 }); have[cid] = 1; added++; }
      });
    }
    /* 三级索引这一层：科目 › 讲义一级章 › 考点（章层于 m274 恢复） */
    var subCat = {}, chapCat = {};
    if (tax) {
      var needSub = {}, needCh = {};
      ix.list.forEach(function (t) {
        var s0 = taxSubOf(t);
        var c0 = taxChOf(t);
        if (s0) needSub[s0] = 1;
        if (s0 && c0) needCh[s0 + '\u0001' + c0] = 1;
      });
      TAX.subs.forEach(function (s0, i0) {
        if (!needSub[s0]) return;
        var sid2 = tbSubId(s0);
        subCat[s0] = sid2;
        if (!have[sid2]) { cats.push({ id: sid2, title: s0, parent: null, order: 900 + i0, bigDir: 1 }); have[sid2] = 1; added++; }
        TAX.chapters(s0).forEach(function (ch0, j0) {
          if (!needCh[s0 + '\u0001' + ch0]) return;
          if (ch0 === s0) return;
          var cid2 = tbChapId(s0, ch0);
          chapCat[s0 + '\u0001' + ch0] = cid2;
          if (!have[cid2]) { cats.push({ id: cid2, title: ch0, parent: sid2, order: 900 + i0 * 100 + j0, bigDir: 1 }); have[cid2] = 1; added++; }
        });
      });
    }
    /* 小标签文件夹（parent ＝ 章 / 大标签；都没开就平铺） */
    ix.list.forEach(function (t, i) {
      var cid = tgCatId(t);
      var parent = null;
      if (tax) {
        var s1 = taxSubOf(t);
        var c1 = taxChOf(t);
        parent = (s1 && c1 && chapCat[s1 + '\u0001' + c1]) || (s1 && subCat[s1]) || null;
      } else if (big) {
        var g = bigTitleOf(t);
        parent = (g && bigCat[g]) || null;
      }
      var c = cats.filter(function (x) { return x && x.id === cid; })[0];
      if (!c) { cats.push({ id: cid, title: t, parent: parent, order: i + 1 }); added++; }
      else if (c.parent !== parent) { c.parent = parent; added++; }
      MAP[id][tgBankId(t)] = cid;
    });
    /* 大标签层只留「真的有子文件夹」的父级：没人挂进去的（投票没选它）就别建空壳 */
    if (big) {
      var need = {};
      cats.forEach(function (c) {
        if (c && c.parent) need[String(c.parent)] = 1;
      });
      var badd = 0;
      Object.keys(bigCat).forEach(function (g) {
        var cid2 = bigCat[g];
        if (!need[cid2]) { delete bigCat[g]; badd++; }
      });
      if (badd) {
        cats = cats.filter(function (c) { return !(c && /^tgb:/.test(String(c.id)) && !need[String(c.id)]); });
        DB.data[id].cats = cats;
      }
      /* 反过来：某个小标签要挂的父级还没建，就补一个 */
      var ordMax = 0;
      cats.forEach(function (c) { if (c && c.order > ordMax) ordMax = c.order; });
      var seen = {};
      cats.forEach(function (c) { if (c && c.id) seen[String(c.id)] = 1; });
      cats.forEach(function (c) {
        if (!c || !c.parent || seen[String(c.parent)]) return;
        var g2 = String(c.parent).replace(/^tgb:/, '');
        cats.push({ id: c.parent, title: decodeURIComponent(g2), parent: null, order: ++ordMax, bigDir: 1 });
        seen[String(c.parent)] = 1; added++;
      });
    }
    /* 三级索引：科目层 / 章层只留真有子文件夹的（考点删了、题删光了就把空壳收掉） */
    if (tax) {
      var need2 = {};
      cats.forEach(function (c) { if (c && c.parent) need2[String(c.parent)] = 1; });
      var before2 = cats.length;
      DB.data[id].cats = cats = cats.filter(function (c) {
        if (!c || !c.id) return false;
        var s2 = String(c.id);
        if (s2.indexOf('tbs:') === 0 || s2.indexOf('tbc:') === 0) return !!need2[s2];
        return true;
      });
      if (cats.length !== before2) added++;
    }
    /* 清掉已经不存在的标签文件夹（以前标签删了/题删了，文件夹还留着，就成了空文件夹） */
    var live = {};
    ix.list.forEach(function (t) { live[tgCatId(t)] = 1; });
    Object.keys(bigCat).forEach(function (g) { live[bigCat[g]] = 1; });
    var before = cats.length;
    DB.data[id].cats = cats = cats.filter(function (c) {
      if (!c || !c.id) return false;
      var s = String(c.id);
      if (s.indexOf('tgcat:') === 0 || s.indexOf('tgb:') === 0) return !!live[s];
      return true;
    });
    /* 顺手把失效的「标签 → 文件夹」映射删掉 */
    var keepBank = {};
    ix.list.forEach(function (t) { keepBank[tgBankId(t)] = 1; });
    Object.keys(MAP[id]).forEach(function (bid) { if (String(bid).indexOf('tg:') === 0 && !keepBank[bid]) delete MAP[id][bid]; });
    if (cats.length !== before) added++;
    if (added) save();
    return added;
  }
  /* 新建「按小标签分」方案 */
  /* 一键恢复默认状态：删掉所有非默认方案，按现有考点标签重建一套「考点分类」并设为默认。
     题库、题目、作答记录、错题本都不动（那些不在 scheme 里）。 */
  function resetToTags(name, tax) {
    ensure();
    var keepDef = DB.data[DEF] || { cats: [] };
    var keepSys = [], keepSysData = {}, keepSysMap = {};
    DB.list.forEach(function (s) {
      if (!s || s.id === DEF) return;
      if (String(s.name || '').indexOf('系统分类') !== 0) return;
      keepSys.push(s);
      keepSysData[s.id] = DB.data[s.id] || { cats: [] };
      keepSysMap[s.id] = MAP[s.id] || {};
    });
    DB.list = [{ id: DEF, name: '默认方案' }].concat(keepSys);
    DB.data = {}; DB.data[DEF] = keepDef;
    MAP = {}; MAP[DEF] = MAP[DEF] || {};
    keepSys.forEach(function (s) { DB.data[s.id] = keepSysData[s.id]; MAP[s.id] = keepSysMap[s.id]; });
    CUR = DEF; prefSet('');
    LOADED = true;
    save();
    var id = makeTagScheme(name || '考点分类', false, !!tax);
    if (id) { prefSet(id); CUR = id; save(); apply(); }
    if (id && tax) { try { window.SCM.setDefault(id); } catch (e2) {} }
    try { if (typeof window.dropTagBankCache === 'function') window.dropTagBankCache(); } catch (e) {}
    return id;
  }
  function makeTagScheme(name, big, tax) {
    ensure();
    var nm = trim(name) || ('知识点分类 ' + (DB.list.length + 1));
    var id = uid();
    DB.list.push({ id: id, name: nm, mode: 'tag', big: !!big, tax: !!tax });
    DB.data[id] = { cats: [] };
    MAP[id] = {};
    CUR = id;                       /* 先切过去，syncTagTree 按当前方案写 */
    save();
    syncTagTree(id);
    apply();
    return id;
  }

  try {
    window.addEventListener('qbank:tags-changed', function () {
      window.__TAGS_REV = (window.__TAGS_REV || 0) + 1;
      /* 三级索引方案如果还是空的（刚拉完同步 / 刚导入题库），标签一变就把它补上 */
      try {
        ensure();
        var s = DB.list.filter(function (x) { return x && x.id === CUR; })[0];
        if (s && s.tax && !treeHasTax(CUR)) { autoFillTaxTree(CUR); }
      } catch (e1) {}
    });
  } catch (e0) {}

  function modeOf(sid) {
    ensure();
    var id = sid || CUR;
    var s = DB.list.filter(function (x) { return x && x.id === id; })[0];
    return (s && s.mode) || 'cat';
  }

  window.SCM = {
    KEY_SCH: K_SCH, KEY_CUR: K_CUR, KEY_MAP: K_MAP, KEY_CATS: K_CATS, DEF: DEF,
    load: load, reload: function () { LOADED = false; load(); },
    cats: cats, plainCats: plainCats, setCats: setCats, snapshot: snapshot, apply: apply, adopt: adopt,
    catOf: catOf, catForStore: catForStore, setCatOf: setCatOf,
    list: list, current: current, curName: curName, has: has,
    create: create, rename: rename, remove: remove, switchTo: switchTo,
    setDefault: function (id) { ensure(); var x = id || CUR; if (!DB.data[x]) return false; prefSet(x === DEF ? '' : x); return true; },
    defaultId: function () { ensure(); var p = prefGet(); return (p && DB.data[p]) ? p : ''; },
    schemesOfBank: schemesOfBank, raw: raw,
    exportCur: exportCur, importData: importData,
    tagMode: tagMode, modeOf: modeOf, debugScheme: debugScheme, tagBanks: tagBanks, tagBankById: tagBankById,
    tagIndexRebuild: function () {
      /* 手机上题库/标签分批到位时，索引可能是残的：丢掉内存索引重扫一次 */
      TG_IDX = { sig: '', byTag: null, list: null, banks: null };
      try { return tagIndex(); } catch (e) { return TG_IDX; }
    },
    tagListAll: function () { return tagIndex().list.slice(0); }, aggDebug: aggDebug, tagQList: tagQList, statMap: statMap, statDoneMap: statDoneMap, statPair: statPair, tagStatOf: tagStatOf, tagTotal: tagTotal, tagQById: tagQById, bigTitleOf: bigTitleOf, isJunkTag: isJunkTag,
    schemeOf: function (sid) { ensure(); var id = sid || CUR; return DB.list.filter(function (x) { return x && x.id === id; })[0] || null; },
    setBig: function (sid, v) {
      ensure();
      var id = sid || CUR;
      var s = DB.list.filter(function (x) { return x && x.id === id; })[0];
      if (!s) return false;
      s.big = !!v; save();
      syncTagTree(id); apply();
      return true;
    },
    /* 三级索引分层：科目 › 讲义一级章 › 考点（和「大标签分一层」二选一，开了这个就按科目/章走） */
    setTax: function (sid, v) {
      ensure();
      var id = sid || CUR;
      var s = DB.list.filter(function (x) { return x && x.id === id; })[0];
      if (!s) return false;
      s.tax = !!v; if (v) s.big = false; save();
      syncTagTree(id); apply();
      return true;
    },
    makeTagScheme: makeTagScheme, resetToTags: resetToTags, syncTagTree: syncTagTree, smallTags: smallTags,
    tagBankOf: tagBankOf, tgBankId: tgBankId, findCatByName: findCatByName, hasCat: hasCat, debugTag: debugTag, tgCatId: tgCatId,
    tbSubId: tbSubId, tbChapId: tbChapId, hasTax: function () { return !!taxy(); }
  };

  load();
})();
