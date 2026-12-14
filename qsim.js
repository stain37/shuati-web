/* qsim.js —— 本地相似度搜索（不调 AI、不扩展词）
   给「主页侧栏 / 错题收藏 / 搜索页 / 题库管理 / 卡片搜索 / 讲义搜索」的 ✨ 按钮用：
   只按「查询与文本本身有多像」打分，越像排越前，不做同义词扩展、不向模型发任何内容。

   window.QSIM.score(q, text) → 0..1
     1        查询原样出现（子串命中）
     0.45*字覆盖 + 0.35*二元组覆盖 + 0.20*按顺序命中率   （再乘 0.99 封顶）
   window.QSIM.hit(q, text, thr) → 是否 ≥ 阈值（默认 0.55）
   window.QSIM.norm(s)           → 归一化（全角转半角、小写、去空白与标点）
*/
(function () {
  function norm(s) {
    var t = String(s == null ? '' : s), out = '';
    for (var i = 0; i < t.length; i++) {
      var c = t.charCodeAt(i);
      if (c >= 0xFF01 && c <= 0xFF5E) c -= 0xFEE0;
      else if (c === 0x3000) c = 32;
      var ch = String.fromCharCode(c).toLowerCase();
      if (/[\s,.;:!?、，。；：！？·\-—_/\\'"()\[\]{}<>《》【】「」『』|*~`^&%#@+]/.test(ch)) continue;
      out += ch;
    }
    return out;
  }
  function score(q, text) {
    var qn = norm(q), tn = norm(text);
    if (!qn || !tn) return 0;
    if (tn.indexOf(qn) >= 0) return 1;
    if (qn.length < 2) return 0;
    /* 字覆盖 */
    var seen = {}, nUni = 0, gotUni = 0;
    for (var i = 0; i < qn.length; i++) {
      var ch = qn.charAt(i);
      if (seen[ch]) continue;
      seen[ch] = 1; nUni++;
      if (tn.indexOf(ch) >= 0) gotUni++;
    }
    var uni = nUni ? gotUni / nUni : 0;
    /* 二元组覆盖（相邻两字都出现，顺序不限） */
    var nBi = qn.length - 1, gotBi = 0;
    for (var j = 0; j < nBi; j++) if (tn.indexOf(qn.substr(j, 2)) >= 0) gotBi++;
    var bi = nBi ? gotBi / nBi : 0;
    /* 按顺序命中率（贪心子序列：心梗 → 心肌梗死 也算像） */
    var k = 0;
    for (var p = 0; p < tn.length && k < qn.length; p++) if (tn.charAt(p) === qn.charAt(k)) k++;
    var seq = qn.length ? k / qn.length : 0;
    var s = 0.45 * uni + 0.35 * bi + 0.20 * seq;
    return Math.min(0.99, s);
  }
  function hit(q, text, thr) {
    var t = (thr == null) ? 0.55 : thr;
    return score(q, text) >= t;
  }
  /* 给一组条目按相似度排序：items → [{it, s}]（s 从高到低，只留 ≥thr） */
  function rank(q, items, textOf, thr, limit) {
    var t = (thr == null) ? 0.55 : thr;
    var out = [];
    (items || []).forEach(function (it) {
      var s = score(q, textOf ? textOf(it) : it);
      if (s >= t) out.push({ it: it, s: s });
    });
    out.sort(function (a, b) { return b.s - a.s; });
    return limit ? out.slice(0, limit) : out;
  }
  window.QSIM = { norm: norm, score: score, hit: hit, rank: rank };
})();
