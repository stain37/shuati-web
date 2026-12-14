/* ============================================================
   刷题站 · 云同步 sync.js
   · 用一个【私有】仓库当云盘（服务商可选：GitHub / 码云 Gitee）：
     电脑和手机各自把记录推到云端、再合并回来
   · 页面：#/sync（顶栏「同步」按钮 / 设置里的「云同步」按钮 / 首页卡片都能进）
   · 存的东西：作答记录、错题、收藏、笔记、自定义解析、修正答案、口诀便签、套卷、
              复习曲线、自建题库、自己导入的知识库、AI 配置（含 Key）——不含站点外观设置
   · 合并规则：跟站点自己的多标签合并完全一致 —— 谁的时间戳新用谁的；
              删除会通过「墓碑表」传播，不会被另一台机器复活
   · 知识库两种：站点自带的 5 个「完整版」库在 知识库.js 里（两边打开网址都有，不用同步）；
              你自己导入的资料库正文在 IndexedDB，走 kbExportAll / kbImportAll 同步，
              删掉的会记进 qbank.kb.drop.v1 跟着走，不会被另一台设备推回来
   · 安全：token 只存在本机浏览器的 localStorage（qbank.sync.v1），
          不会进同步内容、只会发给所选服务商的接口
          （GitHub：api.github.com；码云：gitee.com）。
   ============================================================ */

const SYNC_LS = 'qbank.sync.v1';
/* 自检口：control 台里喂一份云端数据就能验证合并逻辑（不参与正常流程） */
try { window.SYNC_DEBUG = { cards: function (g, m) { return syncMergeCards(g, m); }, lecnotes: function (n) { return syncMergeLecNotes(n); }, keys: async function () { const p = await syncPayload(); return { data: Object.keys(p.data || {}), scope: p.scope }; } }; } catch (e) {}
const SYNC_DEF = {
  provider: 'github', owner: '', repo: '', branch: 'main', path: 'sync/data.json', token: '',
  auto: true, autoMin: 2, device: '',
  scope: { ans: true, note: true, qtn: true, paper: true, var: true, srs: true, banks: true, cat: true, ai: true, kb: true, tag: true, star: true, board: false, lec: true, cards: true, lecnotes: true, kp: true, kptree: true },
  lastPull: 0, lastPush: 0, lastAt: 0, lastErr: '', lastSha: '', lastBytes: 0, blocked: null,
  partSha: {}, partHash: {}, coreHash: ''
};
let SYC = readLS(SYNC_LS, null) || {};
Object.keys(SYNC_DEF).forEach(k => { if (SYC[k] == null) SYC[k] = (SYNC_DEF[k] && typeof SYNC_DEF[k] === 'object') ? JSON.parse(JSON.stringify(SYNC_DEF[k])) : SYNC_DEF[k]; });
SYC.scope = Object.assign({}, SYNC_DEF.scope, SYC.scope || {});
function syncSave() { writeLS(SYNC_LS, SYC); }
function syncReady() { return !!(SYC.owner && SYC.repo && SYC.token); }
function syncSlug() { return SYC.owner + '/' + SYC.repo; }

/* 同步范围（界面上那几行勾选框） */
const SYNC_SCOPES = [
  { k: 'ans', label: '作答记录 · 错题 · 收藏', tip: '对错、次数、复习排期、错题本、收藏' },
  { k: 'note', label: '笔记 · 自定义解析 · 修正答案', tip: '你写过的东西、手动改过的正确答案，以及 AI 解析引用到的参考资料清单（只存出处，正文在资料库 / PDF 里）' },
  { k: 'qtn', label: '口诀 / 思路便签', tip: '答题页右侧那份小便签（几个字的口诀、判别法、易错点）。跟解析分开存，所以单独一项。' },
  { k: 'paper', label: '套卷（组卷）', tip: '临时套卷的定义' },
  { k: 'var', label: '变式题', tip: 'AI 照原题出的变式题（纯练习，不计错题本 / 正确率；删掉的也会跟着走）' },
  { k: 'lec', label: '讲义页绑定', tip: '「📖 讲义」里用 📌 绑死的「这题 → 讲义第几页」，换设备也能直达同一页' },
  { k: 'srs', label: '背诵 / 复习曲线', tip: '间隔重复的档位设置' },
  { k: 'cat', label: '分类目录', tip: '自建题库的分类树' },
  { k: 'star', label: '星标常驻（侧栏）', tip: '侧栏里标了 ★ 的题库 / 文件夹，两边保持一致；搜索词、展开状态这些设备偏好不跟着走' },
  { k: 'banks', label: '自建题库', tip: '你在网页上导入的题库（可能几 MB，同步会慢一点）' },
  { k: 'tag', label: '考点标签', tip: '你导入 / AI 生成的那份考点词表，以及 AI 给每道题贴的标签（统计页「按考点」用的就是它）；删词 / 批量清除也会跟着走' },
  { k: 'cards', label: '考点卡（结论 · 会了/还不会）', tip: '考点卡每张卡那句「可背诵结论」，以及「会了 / 还不会」的进度；结论按时间戳新的为准' },
  { k: 'lecnotes', label: '知识点笔记', tip: '「知识点笔记」里存下来的整篇讲解、以及你自己改过的正文（含 Markdown 表格、图片），按更新时间合并' },
  { k: 'kp', label: '考点总结（脑图里手写的）', tip: '相似题脑图 → 点考点 → 手写的那份总结。合并时只补本机没有的，不会覆盖你后来改过的' },  { k: 'kp', label: '考点总结（脑图里手写的）', tip: '相似题脑图 → 点考点 → 手写的那份总结。合并时只补本机没有的，不会覆盖你后来改过的' },
  { k: 'kptree', label: '知识点树', tip: '#/kp 里的那棵树：知识点、标签、导入批次（合并按 updated_at 新的赢）' },
  { k: 'kb', label: '自己导入的资料库', tip: '在「AI 与知识库」页导入的 txt / pdf / md 等（正文在浏览器数据库里；网站自带的 5 个「完整版」库不用同步，两边打开网址就有）' },
  { k: 'ai', label: 'AI 配置（含 API Key）', tip: '⚠️ Key 会明文存进你的私有仓库' },
  { k: 'board', label: '空白板手稿（30 张上限）', tip: '答题页「白板」画完存下来的手稿，是图片级的笔迹数据，勾上会让同步文件大几 MB；默认不勾' }
];
/* 自建题库没勾上时，分类目录多半也没意义，但由用户自己决定，不做联动 */

/* ---------- 服务商：GitHub / 码云 Gitee ----------
   两边都是「私有仓库当云盘」，接口形状几乎一样，差别只在域名、鉴权方式、
   新仓库的默认分支（GitHub 是 main，码云是 master）和建仓库的能力。 */
const SYNC_PROVIDERS = {
  github: {
    key: 'github', label: 'GitHub', host: 'api.github.com', branch: 'main', speed: '国外，国内偶尔要等一两秒',
    tokenLabel: '访问 token', tokenPh: 'ghp_… 或 github_pat_…',
    tokenTip: 'github.com/settings/tokens（classic，勾 repo）',
    repoHint: '在你账号下建一个同名私有仓库（需要 token 有建仓库权限）',
    api: p => 'https://api.github.com' + p,
    hdrs: function (accept) { return { 'Authorization': 'Bearer ' + SYC.token, 'Accept': accept || 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }; }
  },
  gitee: {
    key: 'gitee', label: '码云 Gitee', host: 'gitee.com', branch: 'master', speed: '国内，快（推荐）',
    tokenLabel: '私人令牌', tokenPh: '码云 → 设置 → 安全设置 → 私人令牌',
    tokenTip: 'gitee.com → 头像 → 设置 → 安全设置 → 私人令牌（勾 projects）',
    repoHint: '码云要在网页上手动新建一个私有仓库',
    api: function (p) { return 'https://gitee.com/api/v5' + p + (p.indexOf('?') >= 0 ? '&' : '?') + 'access_token=' + encodeURIComponent(SYC.token); },
    hdrs: function (accept) { return { 'Accept': accept || 'application/json' }; }
  }
};
function syncP() { return SYNC_PROVIDERS[SYC.provider] || SYNC_PROVIDERS.github; }

/* ---------- 小工具 ---------- */
function syncBytes(s) { try { return new Blob([s]).size; } catch (e) { return s.length * 2; } }
function syncB64Encode(str) {
  const b = new TextEncoder().encode(str);
  let s = ''; const CH = 0x8000;
  for (let i = 0; i < b.length; i += CH) s += String.fromCharCode.apply(null, b.subarray(i, i + CH));
  return btoa(s);
}
function syncB64Decode(b64) {
  const bin = atob(String(b64).replace(/\s+/g, ''));
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(u8);
}

/* ── 压缩：整份 payload 太大时（题库/资料库塞进来能到 7MB+），先 gzip 再 base64，
      云端那份就是 {"__gz":1,"n":..,"b":"..."}，体积缩到约 1/6，不会再被写坏。── */
function syncB64FromBytes(u8) {
  let s = ''; const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  return btoa(s);
}
function syncBytesFromB64(b64) {
  const bin = atob(String(b64).replace(/\s+/g, ''));
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}
function syncGzOk() { return typeof CompressionStream === 'function' && typeof DecompressionStream === 'function'; }
async function syncPack(plain) {
  if (!syncGzOk()) return plain;
  try {
    const st = new Blob([new TextEncoder().encode(plain)]).stream().pipeThrough(new CompressionStream('gzip'));
    const ab = await new Response(st).arrayBuffer();
    return JSON.stringify({ __gz: 1, n: plain.length, b: syncB64FromBytes(new Uint8Array(ab)) });
  } catch (e) { return plain; }
}
async function syncUnpack(raw) {
  const o = JSON.parse(raw);
  if (o && o.__gz) {
    const u8 = syncBytesFromB64(o.b);
    const st = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
    const ab = await new Response(st).arrayBuffer();
    return JSON.parse(new TextDecoder().decode(ab));
  }
  return o;
}
async function syncParseCloud(raw) { return await syncUnpack(raw); }

function syncDevice() {
  const ua = navigator.userAgent || '';
  let os = '设备';
  if (/iPhone/.test(ua)) os = 'iPhone'; else if (/iPad/.test(ua)) os = 'iPad';
  else if (/Android/.test(ua)) os = /Mobile/.test(ua) ? '安卓手机' : '安卓平板';
  else if (/Mac OS X/.test(ua)) os = 'Mac'; else if (/Windows/.test(ua)) os = 'Windows 电脑';
  else if (/Linux/.test(ua)) os = 'Linux';
  let br = '';
  if (/Edg\//.test(ua)) br = 'Edge'; else if (/OPR\//.test(ua)) br = 'Opera';
  else if (/Firefox\//.test(ua)) br = '火狐'; else if (/Chrome\//.test(ua)) br = 'Chrome';
  else if (/Safari\//.test(ua)) br = 'Safari';
  return os + (br ? '·' + br : '');
}
function syncTime(ts) { return ts ? fmtTime(ts) : '从没同步过'; }
function syncAgo(ts) {
  if (!ts) return '从没同步过';
  const d = Date.now() - ts;
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  return Math.floor(d / 86400000) + ' 天前';
}
/* 页面上的小日志：出问题时要能看见到底哪一步失败 */
let SYNC_LOG = [];
function syncLog(msg, bad) {
  SYNC_LOG.unshift((bad ? '✗ ' : '· ') + new Date().toLocaleTimeString('zh-CN') + '  ' + msg);
  if (SYNC_LOG.length > 12) SYNC_LOG.length = 12;
  const el = document.getElementById('syncLogBox');
  if (el) el.innerHTML = SYNC_LOG.map(x => '<div>' + esc(x) + '</div>').join('');
}
function syncState(text, cls) {
  const el = $('syncState');
  if (el) { el.textContent = text || ''; el.className = 'aistate' + (cls ? ' ' + cls : ''); }
}

/* ---------- 云端接口（GitHub / 码云共用这一套） ---------- */
function syncHdrs(accept) { return syncP().hdrs(accept); }
const syncApi = p => syncP().api(p);
const syncRepoUrl = p => syncApi('/repos/' + encodeURIComponent(SYC.owner) + '/' + encodeURIComponent(SYC.repo) + p);
function syncPathEnc(p) { return String(p || SYC.path || 'sync/data.json').split('/').map(encodeURIComponent).join('/'); }
async function syncReq(method, url, body, accept) {
  let res;
  const hdrs = syncHdrs(accept);
  if (body != null) hdrs['Content-Type'] = 'application/json';   /* 码云必须带，不然 406 */
  try {
    res = await fetch(url, { method: method, headers: hdrs, cache: 'no-store', body: body == null ? undefined : JSON.stringify(body) });
  } catch (e) {
    const err = new Error('连不上 ' + syncP().host + '（网络被挡或断网）');
    err.hint = SYC.provider === 'github'
      ? '国内偶尔会连不上 GitHub。换个网络、或开代理后再点一次；也可以把「服务商」换成码云 Gitee（国内快很多）。'
      : '检查网络后再点一次；实在连不上就先「导出全部数据」手动搬。';
    throw err;
  }
  let txt;
  try { txt = await res.text(); }
  catch (e2) {
    const err = new Error('网络中断：数据下载到一半断了');
    err.hint = '网络不稳时再点一次就好；已经下载好的那几块不用重新下。';
    throw err;
  }
  if (!res.ok) {
    let msg = 'HTTP ' + res.status;
    try { const j = JSON.parse(txt); if (j.message) msg += '：' + j.message; else if (j.error) msg += '：' + j.error; } catch (e) {}
    const err = new Error(msg);
    err.status = res.status;
    if (res.status === 401) err.hint = syncP().tokenLabel + '不对或过期了，重新生成一个再填（' + syncP().tokenTip + '）。';
    else if (res.status === 403) {
      if (/屏蔽|已封|blocked|has been blocked|Repository access blocked/i.test(msg)) {
        /* 码云对「仓库被内容审核下架」返回 403 + 这句中文；GitHub 对违规仓库也有 blocked 字样。
           补权限、换 token、换网络都没用，只能换仓库或申诉——所以要单独给一条出路。 */
        err.blocked = true;
        err.hint = '这个仓库被 ' + syncP().label + ' 屏蔽了（平台内容审核），跟 token 权限、网络都无关：换一个私有仓库最快，也可以去申诉解封。';
      } else if (/rate limit|too many requests|频繁|abuse/i.test(msg)) {
        err.hint = '请求太频繁被限流了：等几分钟再点一次，不用改配置。';
      } else {
        err.hint = '权限不够：' + (SYC.provider === 'github' ? 'token 要有 Contents 读写（经典 token 勾 repo）' : '私人令牌要勾上 projects（仓库读写）') + '。也可能是请求太频繁，等一会儿再试。';
      }
    }
    else if (res.status === 404) err.hint = '仓库不存在，或者 token 没有这个仓库的权限' + (SYC.provider === 'gitee' ? '；也看看「分支」对不对（码云新仓库默认是 master）' : '') + '。';
    else if (res.status === 422) err.hint = '请求被拒：仓库名可能已经存在（存在就直接用，不用再建），或者名字不合法。';
    else if (res.status === 409) err.hint = syncP().label + ' 报「状态冲突」（多半是刚提交完、服务端还没同步完）：等两三秒再点一次就好。';
    throw err;
  }
  return txt;
}
async function syncWhoAmI() {
  const me = JSON.parse(await syncReq('GET', syncApi('/user')));
  const login = me.login || me.name;
  if (!login) throw new Error('token 能连上，但读不到账号名');
  return login;
}
function syncSleep(ms) { return new Promise(r => setTimeout(r, ms)); }
/* 云端数据文件：先拿 sha（顺便判断有没有）。GitHub 偶尔在刚提交完时返回 409，等一下重试一次；
   码云对「文件不存在」不给 404，而是返回一个空数组 []，所以这里统一归一化成 null */
/* ---------- 分区：主文件只放小数据，大块各自一个文件 ----------
   以前整份 data.json 一次 4.5 MB（10 MB JSON 压出来），每次同步要读 4.5 + 写 4.5 + 回读 4.5，
   一分多钟。现在拆开：主文件只剩作答记录 / 标签进度等小字段（压缩后 ≤0.5 MB），
   解析笔记按题号哈希分 10 桶，瘦题库（tagBanks）、分类方案、知识点笔记各自一份文件；
   本机没改的分区、云端没变的分区都不再传输。 */
const SYNC_NOTES_BUCKETS = 10;
function syncHashNum(s) {
  let h = 5381 | 0;
  for (let i = 0; i < s.length; i++) h = (((h << 5) + h) ^ s.charCodeAt(i)) | 0;
  return h;
}
function syncHashStr(s) { return (syncHashNum(s) >>> 0).toString(36) + ':' + s.length; }
function syncPartPath(pid) {
  const p = String(SYC.path || 'sync/data.json');
  const i = p.lastIndexOf('/');
  const dir = i >= 0 ? p.slice(0, i + 1) : '';
  const base = i >= 0 ? p.slice(i + 1) : p;
  return dir + base.replace(/\.json$/i, '') + '.p.' + pid + '.json';
}
/* 把 payload 的 data 拆成「主文件里的 core」+「若干分区」 */
/* 把分区文件里的 data 并进主文件的 data：
   同一个键可能是「多个分区的合集」（notes 被拆成 10 桶，每桶各带一份 notes 对象），
   直接 Object.assign 会互相覆盖、只剩最后一桶 —— 所以对象要逐键并、数组直接换。 */
function syncPartKey(x) {
  if (!x || typeof x !== 'object') return String(x);
  if (Array.isArray(x)) return JSON.stringify(x);
  return String(x.id == null ? '' : x.id) + '|'
    + (x.__bpart ? ((x.__bpart.i | 0) + '/' + (x.__bpart.n | 0)) : '')
    + '|' + (Array.isArray(x.questions) ? x.questions.length : '');
}
function syncMergePartInto(dst, src) {
  if (!src || typeof src !== 'object') return;
  Object.keys(src).forEach(function (k) {
    const v = src[k];
    const a = dst[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && a && typeof a === 'object' && !Array.isArray(a)) {
      dst[k] = Object.assign({}, a, v);
    } else if (Array.isArray(v) && Array.isArray(a)) {
      /* 数组（题库会被拆成多块）：按元素去重后拼起来，不能后一块盖掉前一块 */
      const have = {};
      const out = a.slice();
      a.forEach(function (x) { have[syncPartKey(x)] = 1; });
      v.forEach(function (x) { const kk = syncPartKey(x); if (have[kk]) return; have[kk] = 1; out.push(x); });
      dst[k] = out;
    } else {
      dst[k] = v;
    }
  });
}
/* 题库也拆开：单本 5000+ 题的「巨型题库」原来全塞在 banks 一个分区里，压缩后 base64 5.5 MB，
   手机上一下载就断。这里按题量装箱：小题库并成 ≤ 2×900 题一块，大题按 900 题切片并标 __bpart:{i,n}，
   合并时再拼回一本完整题库（见 syncMergeCloud 的题库分支）。 */
const SYNC_BANKS_PER_PART = 900;
function syncSplitBanks(arr) {
  const out = [];
  let cur = [], curQ = 0;
  const flush = function () { if (cur.length) { out.push({ banks: cur }); cur = []; curQ = 0; } };
  (Array.isArray(arr) ? arr : []).forEach(function (b) {
    if (!b || !b.id) return;
    const qs = Array.isArray(b.questions) ? b.questions : [];
    if (qs.length > SYNC_BANKS_PER_PART) {
      flush();
      const n = Math.ceil(qs.length / SYNC_BANKS_PER_PART);
      for (let i = 0; i < n; i++) {
        const sub = Object.assign({}, b, { questions: qs.slice(i * SYNC_BANKS_PER_PART, (i + 1) * SYNC_BANKS_PER_PART) });
        sub.__bpart = { i: i, n: n };
        out.push({ banks: [sub] });
      }
      return;
    }
    cur.push(b); curQ += qs.length;
    if (curQ >= SYNC_BANKS_PER_PART * 2) flush();
  });
  flush();
  return out;
}
function syncSplitData(d) {
  const core = {}, parts = {};
  d = d || {};
  Object.keys(d).forEach(k => {
    if (k === 'notes' || k === 'tagBanks' || k === 'schemes' || k === 'catmap' || k === 'cats' || k === 'lecNotes' || k === 'kb' || k === 'banks' || k === 'boards') return;
    core[k] = d[k];
  });
  if (d.notes && typeof d.notes === 'object' && !Array.isArray(d.notes)) {
    const nb = {};
    Object.keys(d.notes).forEach(k => {
      const i = Math.abs(syncHashNum(k)) % SYNC_NOTES_BUCKETS;
      (nb[i] || (nb[i] = {}))[k] = d.notes[k];
    });
    Object.keys(nb).forEach(i => { parts['notes' + i] = { notes: nb[i] }; });
  }
  if (d.tagBanks !== undefined) parts.tagBanks = { tagBanks: d.tagBanks };
  const cp = {};
  ['schemes', 'catmap', 'cats'].forEach(k => { if (d[k] !== undefined) cp[k] = d[k]; });
  if (Object.keys(cp).length) parts.cat = cp;
  if (d.lecNotes !== undefined) parts.lec = { lecNotes: d.lecNotes };
  if (d.kb !== undefined) parts.kb = { kb: d.kb };
  if (d.banks !== undefined) {
    const bp = syncSplitBanks(d.banks);
    bp.forEach(function (pp, i) { parts['banks' + i] = pp; });
  }
  if (d.boards !== undefined) parts.boards = { boards: d.boards };
  return { core: core, parts: parts };
}
function syncRespSha(txt) {
  try { const j = JSON.parse(txt); return (j && j.content && j.content.sha) || ''; } catch (e) { return ''; }
}
async function syncCloudMetaAt(path, retry) {
  try {
    const txt = await syncReq('GET', syncRepoUrl('/contents/' + syncPathEnc(path) + '?ref=' + encodeURIComponent(SYC.branch)));
    const j = JSON.parse(txt);
    if (!j || Array.isArray(j) || !j.sha) return null;
    return j;
  } catch (e) {
    if (e.status === 409 && !retry) { await syncSleep(1200); return syncCloudMetaAt(path, 1); }
    throw e;
  }
}
function syncCloudMeta(retry) { return syncCloudMetaAt(SYC.path || 'sync/data.json', retry); }
/* 写云端：码云新建必须 POST、改文件用 PUT；409/422/400（已存在却没带 sha）时重拿 sha 再试一次 */
async function syncCloudPutAt(path, body) {
  const url = syncRepoUrl('/contents/' + syncPathEnc(path));
  const way = () => (SYC.provider === 'gitee' && !body.sha) ? 'POST' : 'PUT';
  try { return await syncReq(way(), url, body); }
  catch (e) {
    if (e.status !== 409 && e.status !== 422 && e.status !== 400) throw e;
    await syncSleep(1200);
    let sha = null;
    try { sha = ((await syncCloudMetaAt(path)) || {}).sha; } catch (e2) {}
    if (sha && sha !== body.sha) { body.sha = sha; return await syncReq(way(), url, body); }
    throw e;
  }
}
function syncCloudPut(body) { return syncCloudPutAt(SYC.path || 'sync/data.json', body); }
async function syncCloudRead(meta) {
  if (meta && meta.content && meta.encoding === 'base64') return syncB64Decode(meta.content);
  let last = null;
  for (let t0 = 0; t0 < 3; t0++) {
    try {
      if (SYC.provider === 'gitee') {
        return await syncReq('GET', syncRepoUrl('/raw/' + syncPathEnc(meta && meta.path) + '?ref=' + encodeURIComponent(SYC.branch)));
      }
      return await syncReq('GET', syncRepoUrl('/git/blobs/' + meta.sha), null, 'application/vnd.github.raw');
    } catch (e) {
      last = e;
      if (e && e.status) throw e;            /* HTTP 错（404/403…）重试也没用 */
      if (t0 === 2) break;
      await syncSleep(900 * (t0 + 1));       /* 网络类错误重试两次 */
    }
  }
  throw last;
}

/* ---------- 打包 / 合并 ---------- */
/* 知识库：站点自带的 5 个「精编版（完整版）」库是知识库.js 里的网站文件，不进同步（两边打开网址就有）；
   这里同步的是你自己在「AI 与知识库」页导入的资料库 —— 正文平时躺在 IndexedDB 里，
   所以走 kb.js 自己的 kbExportAll / kbImportAll，而不是读 localStorage。
   删除也要能传播，不然 A 删了、B 一推又被带回来：用一本本机账本 qbank.kb.drop.v1 记时间戳。 */
const SYNC_KB_DROP = 'qbank.kb.drop.v1';
function syncKbDrops() { const m = readLS(SYNC_KB_DROP, null); return (m && typeof m === 'object') ? m : {}; }
function syncKbDropAdd(id) { const m = syncKbDrops(); m[id] = Date.now(); writeLS(SYNC_KB_DROP, m); }
async function syncKbPack() {
  if (typeof kbExportAll !== 'function') return null;
  try {
    const o = await kbExportAll();
    delete o.sel;        /* 勾选了哪些库是各设备自己的偏好，不跟着走 */
    delete o.autoN;
    return o;
  } catch (e) { syncLog('知识库读不出来：' + (e.message || e), true); return null; }
}
/* 把云端的知识库并进本机：先处理「删掉的」，再把本机没有的补进来（同 id 以本机为准） */
function syncKbMerge(o, drops) {
  if (typeof kbImportAll !== 'function' || typeof kbList !== 'function') return 0;
  const mine = syncKbDrops();
  let changed = false;
  Object.keys(drops || {}).forEach(id => {
    if (!mine[id] || drops[id] > mine[id]) {
      mine[id] = drops[id]; changed = true;
      const k = kbList().find(x => x.id === id);
      if (k && !k.auto && typeof kbRemove === 'function') { try { kbRemove(id); } catch (e) {} }
    }
  });
  if (changed) writeLS(SYNC_KB_DROP, mine);
  if (!o || typeof o !== 'object') return 0;
  if (Array.isArray(o.skip) && o.skip.length) kbImportAll({ list: [], data: {}, skip: o.skip });   /* 文件库的删除名单 */
  const have = {};
  kbList().forEach(k => { have[k.id] = 1; });
  const list = (o.list || []).filter(k => k && k.id && !mine[k.id] && !have[k.id] && o.data && o.data[k.id]);
  if (!list.length) return 0;
  const data = {};
  list.forEach(k => { data[k.id] = o.data[k.id]; });
  kbImportAll({ list: list, data: data });
  syncLog('知识库并进来 ' + list.length + ' 个：' + list.map(k => k.name).join('、'));
  return list.length;
}
/* ---------- 新增：考点卡 / 知识点笔记 / 考点总结 的合并 ----------
   都只动 localStorage，谁也不依赖站点里的模块，读挂了也只丢这一项。 */
function syncLS(k, dflt) {
  try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? dflt : v; } catch (e) { return dflt; }
}
function syncLSWrite(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
/* 考点卡：结论按 ts 新的赢；「会了/还不会」本机有就以本机为准（本机可能刚点过） */
function syncMergeCards(theirsGen, theirsMark, theirsSched, theirsCrt) {
  let n = 0;
  if (theirsGen && typeof theirsGen === 'object') {
    const mine = syncLS('qbank.cards.gen.v1', {}) || {};
    Object.keys(theirsGen).forEach(k => {
      const a = theirsGen[k] || {};
      if (!a.t) return;
      const b = mine[k];
      if (!b || !b.t || (+a.ts || 0) > (+b.ts || 0)) { mine[k] = a; n++; }
    });
    if (n) syncLSWrite('qbank.cards.gen.v1', mine);
  }
  if (theirsMark && typeof theirsMark === 'object') {
    const mine = syncLS('qbank.cards.mark.v1', {}) || {};
    let m = 0;
    Object.keys(theirsMark).forEach(k => {
      if (mine[k] == null) { mine[k] = theirsMark[k]; m++; }
    });
    if (m) { syncLSWrite('qbank.cards.mark.v1', mine); n += m; }
  }
  /* 调度状态：同一张卡取 ts 新的（云端/本机谁后答对谁的） */
  if (theirsSched && typeof theirsSched === 'object') {
    const mine = syncLS('qbank.cards.sched.v1', {}) || {};
    let m = 0;
    Object.keys(theirsSched).forEach(k => {
      const a = theirsSched[k] || {};
      const b = mine[k];
      if (!b || (+a.ts || 0) > (+b.ts || 0)) { mine[k] = a; m++; }
    });
    if (m) { syncLSWrite('qbank.cards.sched.v1', mine); n += m; }
  }
  /* collection 创建日：本机没有才补，避免两台把彼此的 due 基准改掉 */
  if (theirsCrt && !localStorage.getItem('qbank.cards.crt.v1')) {
    try { localStorage.setItem('qbank.cards.crt.v1', String(theirsCrt)); } catch (e) {}
  }
  return n;
}
/* 知识点笔记：storage 是 {v:1, list:[{id, ..., ts, editTs}]}，同 id 取 editTs/ts 新的 */
function syncMergeLecNotes(theirs) {
  if (!theirs || !Array.isArray(theirs.list)) return 0;
  let mine = syncLS('qbank.lec.notes.v1', null);
  if (!mine || !Array.isArray(mine.list)) mine = { v: 1, list: [] };
  const idx = {};
  mine.list.forEach(x => { if (x && x.id) idx[x.id] = x; });
  let n = 0;
  theirs.list.forEach(x => {
    if (!x || !x.id) return;
    const b = idx[x.id];
    const ta = +(x.editTs || x.ts || 0);
    if (!b) { mine.list.push(x); idx[x.id] = x; n++; return; }
    const tb = +(b.editTs || b.ts || 0);
    if (ta > tb) { Object.assign(b, x); n++; }
  });
  if (n) {
    syncLSWrite('qbank.lec.notes.v1', mine);
    try { if (window.LECNOTES && LECNOTES.render && String(location.hash || '').indexOf('#/notes') === 0) LECNOTES.render(); } catch (e) {}
  }
  return n;
}
async function syncPayload() {
  const s = SYC.scope, d = {};
  if (s.ans) { d.answers = ANS; d.favs = FAV; }
  if (s.note) { d.notes = NOTES; d.fixes = FIX; }
  /* AI 解析引用到的参考资料清单（qbank.aisrc.v1）：跟着解析走，不单独一项。
     这项只是解析的附注，读挂了也不能把整次同步带走（web178 就曾因为函数重名把它读崩、同步全灭） */
  if (s.note && typeof aiSrcNorm === 'function') {
    try { const m = aiSrcNorm(); if (Object.keys(m).length) d.aisrc = m; }
    catch (e) { syncLog('参考资料清单读不出来，这次不传它：' + (e.message || e), true); }
  }
  if (s.qtn) d.qtn = QTN;
  if (s.paper) d.papers = PAPERS;
  if (s.var) { try { d.var = JSON.parse(localStorage.getItem('qbank.var.v1') || '{}'); } catch (e) { d.var = {}; } }
  if (s.cat) {
    d.cats = catRows();
    /* 多方案：方案清单 + 每个方案的目录树 + 题库归属（默认方案的归属仍在 banks[].cat 上） */
    try {
      if (window.SCM && SCM.raw) {
        const raw = SCM.raw();
        d.schemes = raw.schemes;
        d.catmap = raw.map;
      }
    } catch (e) {}
  }
  if (s.srs) d.srs = SRS;
  if (s.banks) d.banks = LOCAL;
  if (s.ai && typeof AIC !== 'undefined') d.ai = AIC;
  if (s.tag && typeof TAGS !== 'undefined') {
    d.tags = TAGS.data(); d.tagVocab = TAGS.vocab(); d.tagTs = (TAGS.tagTs ? TAGS.tagTs() : {});
    /* 没同步整份题库时，也带一份「瘦题库表」（id/标题/题 id+题干前 40 字）——
       对端靠它把 bankId#qid 映射到自己的题库；不带的话标签键永远对不上。 */
    if (!s.banks) {
      try {
        d.tagBanks = (LOCAL || []).map(b => ({
          id: b.id, title: b.title || '',
          questions: (b.questions || []).map(q => ({ id: q.id, stem: String(q.stem || '').slice(0, 40) }))
        }));
      } catch (e) {}
    }
  }
  /* 讲义页绑定：题 → 讲义文件 + 页码，本地键 qbank.lec.bind.v1 */
  if (s.lec !== false) {
    try {
      const b = JSON.parse(localStorage.getItem('qbank.lec.bind.v1') || '{}');
      if (b && typeof b === 'object' && Object.keys(b).length) d.lecBind = b;
    } catch (e) {}
  }
  /* 考点卡：结论 + 会了/还不会 */
  if (s.cards) {
    const g = syncLS('qbank.cards.gen.v1', {});
    if (g && Object.keys(g).length) d.cardsGen = g;
    const m = syncLS('qbank.cards.mark.v1', {});
    if (m && Object.keys(m).length) d.cardsMark = m;
    const sc = syncLS('qbank.cards.sched.v1', {});
    if (sc && Object.keys(sc).length) d.cardsSched = sc;
    const crt = localStorage.getItem('qbank.cards.crt.v1');
    if (crt) d.cardsCrt = crt;
  }
  /* 知识点笔记（整篇讲解 / 自己改过的正文） */
  if (s.lecnotes) {
    const n = syncLS('qbank.lec.notes.v1', null);
    if (n && Array.isArray(n.list) && n.list.length) d.lecNotes = n;
  }
  /* 脑图里手写的考点总结：摊平成 {考点名: markdown} 单独传，避免整份脑图组（含坐标）来回搬 */
  if (s.kp && window.MAPQ && typeof MAPQ.kpExport === 'function') {
    try { const kp = MAPQ.kpExport(); if (kp && Object.keys(kp).length) d.kpMd = kp; } catch (e) {}
  }
  if (s.kptree && window.KP && typeof KP.dump === 'function') {
    try {
      const t = await KP.dump();
      if (t && ((t.kp || []).length || (t.tags || []).length)) d.kpTree = t;
    } catch (e) {}
  }
  if (s.kb) { const kb = await syncKbPack(); if (kb && (kb.list || []).length) d.kb = kb; }
  /* 侧栏星标：只拿 star 这一项，搜索词 / 展开状态 / 多选状态都是每台设备自己的偏好 */
  if (s.star) {
    try {
      const side = JSON.parse(localStorage.getItem('qbank.side.v1') || '{}');
      d.stars = (side && side.star && typeof side.star === 'object') ? side.star : {};
    } catch (e) { d.stars = {}; }
  }
  /* 题库来源筛选（全局一套）：这是「设置」，不是可以并集的数据 —— 谁改得晚用谁。
     不带它的话，电脑上挑好的「只看某几个题库」到手机就得重挑一遍（用户 2026-11-18 提的）。 */
  try {
    const q = JSON.parse(localStorage.getItem('qbank.qsrc.v1') || '{}') || {};
    const ts = Number(localStorage.getItem('qbank.qsrc.ts.v1')) || 0;
    if (ts) d.qsrc = { has: Object.prototype.hasOwnProperty.call(q, '__all__'), all: q.__all__, ts: ts };
  } catch (e) {}
  /* 空白板手稿：数组，最新的在前 */
  if (s.board) {
    try { const a = JSON.parse(localStorage.getItem('qbank.board.v1') || '[]'); d.boards = Array.isArray(a) ? a : []; }
    catch (e) { d.boards = []; }
  }
  const tomb = {};
  ['ans', 'fav', 'note', 'fix', 'paper'].forEach(k => { if (s.ans || s.note || s.paper) tomb[k] = TOMB[k] || {}; });
  if (s.var) tomb.var = TOMB.var || {};
  if (s.qtn) tomb.qtn = TOMB.qtn || {};              /* 便签的「清空即删除」也靠墓碑传播，不然会在另一台设备上复活 */
  if (s.note) tomb.aisrc = TOMB.aisrc || {};         /* 解析删了，它带的那份参考资料也一起走 */
  if (s.tag) { tomb.tag = TOMB.tag || {}; tomb.vocab = TOMB.vocab || {}; }
  tomb.wipe = TOMB.wipe || {};
  const out = { app: 'shuati-sync', v: 1, updatedAt: Date.now(), device: SYC.device || syncDevice(), scope: s, data: d, tomb: tomb };
  if (s.kb) out.kbDrop = syncKbDrops();
  if (s.banks && typeof window.bankDrops === 'function') out.banksDrop = window.bankDrops();   /* 删掉的题库要跟着走，否则对面一推就复活 */
  if (s.cat && typeof CAT !== 'undefined' && CAT && CAT.drops) out.catsDrop = CAT.drops();    /* 删掉的文件夹同理 */
  return out;
}
/* 讲义页绑定：按题 id 并集，同一条取 ts 较新的 */
function syncMergeLecBind(theirs) {
  if (!theirs || typeof theirs !== 'object') return 0;
  let mine = {};
  try { mine = JSON.parse(localStorage.getItem('qbank.lec.bind.v1') || '{}') || {}; } catch (e) { mine = {}; }
  let ch = 0;
  Object.keys(theirs).forEach(k => {
    const a = theirs[k] || {}, b = mine[k];
    if (!a || !a.src) return;
    if (!b || (a.ts || 0) > (b.ts || 0)) { mine[k] = a; ch++; }
  });
  if (ch) {
    try { localStorage.setItem('qbank.lec.bind.v1', JSON.stringify(mine)); } catch (e) {}
    try { if (window.LECTURE && LECTURE.binds) LECTURE.refresh && LECTURE.refresh(); } catch (e) {}
  }
  return ch;
}
/* 把云端的这份数据并进本机（本机自己那套合并写入负责时间戳和墓碑） */
function syncMergeCloud(cloud) {
  if (!cloud || cloud.app !== 'shuati-sync') throw new Error('云端文件不是刷题站的同步数据');
  const d = cloud.data || {}, ct = cloud.tomb || {}, s = SYC.scope;
  let added = 0;

  if (s.lec !== false && d.lecBind) { try { added += syncMergeLecBind(d.lecBind); } catch (e) {} }
  let cardsAdded = 0, notesAdded = 0;
  if (s.cards && (d.cardsGen || d.cardsMark)) {
    try { cardsAdded = syncMergeCards(d.cardsGen, d.cardsMark, d.cardsSched, d.cardsCrt); added += cardsAdded; }
    catch (e) { syncLog('考点卡合并失败：' + (e.message || e), true); }
  }
  if (s.lecnotes && d.lecNotes) {
    try { notesAdded = syncMergeLecNotes(d.lecNotes); added += notesAdded; }
    catch (e) { syncLog('知识点笔记合并失败：' + (e.message || e), true); }
  }
  if (s.kptree && d.kpTree && window.KP && typeof KP.merge === 'function') {
    try {
      KP.merge(d.kpTree).then(function (r) {
        const n = (r.kp || 0) + (r.tags || 0);
        if (n) syncLog('知识点树补进：' + (r.kp || 0) + ' 个知识点 · ' + (r.tags || 0) + ' 个标签');
        if (location.hash.indexOf('#/kp') === 0 && window.KPUI) { try { KPUI.render(); } catch (e2) {} }
      }).catch(function (e) { syncLog('知识点树合并失败：' + (e.message || e), true); });
    } catch (e) {}
  }
  if (cardsAdded || notesAdded) syncLog('补进：考点卡 ' + cardsAdded + ' 条 · 知识点笔记 ' + notesAdded + ' 篇');
  if (s.kp && d.kpMd && window.MAPQ && typeof MAPQ.kpImport === 'function') { try { added += MAPQ.kpImport(d.kpMd); } catch (e) { syncLog('考点总结合并失败：' + (e.message || e), true); } }
  /* 0-方案) 多方案：方案清单按 id 并集，归属按方案并集；本机已有的不动 */
  if (s.cat && window.SCM && SCM.raw && (d.schemes || d.catmap)) {
    try {
      const raw = SCM.raw();
      const db = raw.schemes, map = raw.map;
      const cs = d.schemes || { list: [], data: {} };
      let ns = 0, nm = 0;
      (cs.list || []).forEach(x => {
        if (!x || !x.id) return;
        if (!db.list.some(y => y.id === x.id)) { db.list.push({ id: x.id, name: x.name || x.id }); ns++; }
        if (!db.data[x.id] && cs.data && cs.data[x.id]) db.data[x.id] = cs.data[x.id];
      });
      const cm = d.catmap || {};
      Object.keys(cm).forEach(sid => {
        if (!map[sid] || typeof map[sid] !== 'object') map[sid] = {};
        Object.keys(cm[sid] || {}).forEach(bid => {
          if (map[sid][bid] == null) { map[sid][bid] = cm[sid][bid]; nm++; }
        });
      });
      if (ns || nm) {
        localStorage.setItem(SCM.KEY_SCH, JSON.stringify(db));
        localStorage.setItem(SCM.KEY_MAP, JSON.stringify(map));
        SCM.load();
        syncLog('方案并进来 ' + ns + ' 个、归属 ' + nm + ' 条');
        if (window.SIDE && SIDE.refresh) { try { SIDE.refresh(); } catch (e) {} }
      }
    } catch (e) {}
  }
  /* 0) 侧栏星标：两边取并集（星标是「收藏」语义，谁标过都算标过） */
  if (s.star && d.stars && typeof d.stars === 'object') {
    try {
      const raw = JSON.parse(localStorage.getItem('qbank.side.v1') || '{}');
      const mine = Object.assign({}, (raw && raw.star) || {});
      let ch = 0;
      Object.keys(d.stars).forEach(k => { if (!mine[k]) { mine[k] = 1; ch++; } });
      if (ch) {
        raw.star = mine;
        localStorage.setItem('qbank.side.v1', JSON.stringify(raw));
        syncLog('星标并进来 ' + ch + ' 个');
        if (window.SIDE && SIDE.refresh) { try { SIDE.refresh(); } catch (e) {} }
        else if (window.CAT && CAT.render) { try { CAT.render(); } catch (e) {} }
      }
    } catch (e) {}
  }
  /* 0a2) 题库来源筛选：设置类，两边比时间戳，新的那套覆盖旧的 */
  if (d.qsrc && typeof d.qsrc === 'object') {
    try {
      const mineTs = Number(localStorage.getItem('qbank.qsrc.ts.v1')) || 0;
      const ts = Number(d.qsrc.ts) || 0;
      if (ts > mineTs) {
        const m = {};
        if (d.qsrc.has) m.__all__ = Array.isArray(d.qsrc.all) ? d.qsrc.all.slice() : [];
        localStorage.setItem('qbank.qsrc.v1', JSON.stringify(m));
        localStorage.setItem('qbank.qsrc.ts.v1', String(ts));
        syncLog('题库来源筛选：改用云端这套（' + (d.qsrc.has ? ((m.__all__ || []).length + ' 个来源') : '全部来源') + '）');
        added++;
        try { if (window.srcRefresh) window.srcRefresh(); } catch (e) {}
      }
    } catch (e) {}
  }
  /* 0b) 空白板手稿：按 id 合并，两边都有的以本机为准（避免把正在改的那张盖掉） */
  if (s.board && Array.isArray(d.boards) && d.boards.length) {
    try {
      const mine = JSON.parse(localStorage.getItem('qbank.board.v1') || '[]');
      const arr = Array.isArray(mine) ? mine.slice() : [];
      const have = {};
      arr.forEach(x => { if (x && x.id) have[x.id] = 1; });
      let add = 0;
      d.boards.forEach(x => { if (x && x.id && !have[x.id]) { arr.push(x); add++; } });
      if (add) {
        arr.sort((a, b) => (+b.ts || 0) - (+a.ts || 0));
        localStorage.setItem('qbank.board.v1', JSON.stringify(arr.slice(0, 30)));
        syncLog('手稿并进来 ' + add + ' 张');
      }
    } catch (e) {}
  }

  /* 1) 先并墓碑：在别的设备上删掉的题，不能在本机复活 */
  ['ans', 'fav', 'note', 'fix', 'paper', 'tag', 'vocab', 'qtn', 'aisrc', 'var'].forEach(k => {
    const mine = TOMB[k] = TOMB[k] || {}, theirs = ct[k] || {};
    Object.keys(theirs).forEach(x => { if (!mine[x] || theirs[x] > mine[x]) mine[x] = theirs[x]; });
  });
  TOMB.wipe = TOMB.wipe || {};
  Object.keys(ct.wipe || {}).forEach(k => { if (!TOMB.wipe[k] || ct.wipe[k] > TOMB.wipe[k]) TOMB.wipe[k] = ct.wipe[k]; });
  writeLS(TOMB_KEY, TOMB);

  /* 2) 记录类：先并进内存，再走站点自己的 mergeWrite（新的赢、墓碑优先）
        注意：这里不能无脑 Object.assign —— 云端那份可能是几分钟前的旧记录，
        直接覆盖会把本机刚做的作答/复习排期冲掉（表现为「刷新后待复习数又回到老数字」）。 */
  const isNewerRec = (a, b) => ((+b.ts || 0) > (+a.ts || 0));
  /* 取一个「时间戳」来比较：数字本来就是时间戳（收藏），对象看 ts/at/updatedAt，
     数组（手动改的答案 FIX 就是 ['C']）没有任何时间信息 → 0。
     以前没有 ts 的记录会被云端那份无脑盖掉，表现就是「我刚改的答案，同步一下又变回原样」。 */
  const recTsLoose = v => {
    if (v == null) return 0;
    if (typeof v === 'number') return v;
    if (Array.isArray(v)) return 0;
    if (typeof v === 'object') return Math.max(+v.ts || 0, +v.at || 0, +v.updatedAt || 0, +v.upd || 0, +v.createdAt || 0);
    return 0;
  };
  const put = (mem, cloudObj) => {
    if (!cloudObj) return;
    Object.keys(cloudObj).forEach(k => {
      const c = cloudObj[k], m = mem[k];
      if (m === undefined || m === null) { mem[k] = c; added++; return; }
      const ct = recTsLoose(c), mt = recTsLoose(m);
      if (ct && mt) { if (ct > mt) mem[k] = c; return; }   /* 两边都有时间：谁新用谁 */
      if (ct && !mt) { mem[k] = c; return; }               /* 云端有时间、本机是老记录：用云端 */
      return;                                              /* 都没时间（或只有本机有）：保留本机，别拿旧值盖掉刚改的 */
    });
  };
  if (s.ans) { put(ANS, d.answers); saveAns(); put(FAV, d.favs); saveFav(); }
  if (s.note) { put(NOTES, d.notes); saveNotes(); put(FIX, d.fixes); saveFix(); }
  /* 参考资料：同一条按 ts 新的为准（mergeWrite 会顺带看墓碑）；并挂了也只丢这一项，不拦整次同步 */
  if (s.note && d.aisrc && typeof aiSrcMergeIn === 'function') {
    try { added += aiSrcMergeIn(d.aisrc); }
    catch (e) { syncLog('参考资料清单合并失败（其它数据照常）：' + (e.message || e), true); }
  }
  if (s.qtn) { put(QTN, d.qtn); if (typeof saveQtn === 'function') saveQtn(); }   /* 便签同一条按时间戳新的为准（mergeWrite 会顺带看墓碑） */

  /* 3) 数组类：同 id 以本机为准（本机的可能更新），云端独有的补进来 */
  if (s.paper && Array.isArray(d.papers)) { d.papers.forEach(p => { if (p && p.id && !PAPERS.some(x => x.id === p.id)) { PAPERS.push(p); added++; } }); savePapers(); }
  if (s.var && d.var) {
    let mem = {};
    try { mem = JSON.parse(localStorage.getItem('qbank.var.v1') || '{}'); } catch (e) { mem = {}; }
    let hit = 0;
    Object.keys(d.var).forEach(k => {
      if (ct.var && ct.var[k]) return;                      /* 云端记了「这题的变式被清空」，不复活 */
      if (!mem[k] || !mem[k].length) { mem[k] = d.var[k]; hit++; }
    });
    if (hit) { writeLS('qbank.var.v1', mem); added += hit; }
    if (typeof varqReload === 'function') varqReload(); else if (window.varqReload) window.varqReload();
  }
  /* 题库：按 id 并集补进来；但「删掉的题库」也要按账本走，否则刷新一次就复活（web217 踩过）。
     账本 qbank.banks.drop.v1 是 { bankId: 删除时间 }；若某本带 at（重建/重导入时间）比删除时间新，
     说明用户又要它了，不删。云端账本先并进本机，再决定删谁、补谁。 */
  if (s.banks) {
    const mine = (typeof window.bankDrops === 'function') ? window.bankDrops() : {};
    let dch = false;
    Object.keys(cloud.banksDrop || {}).forEach(id => {
      if (!mine[id] || cloud.banksDrop[id] > mine[id]) { mine[id] = cloud.banksDrop[id]; dch = true; }
    });
    if (dch) { try { writeLS('qbank.banks.drop.v1', mine); } catch (e) {} }
    if (Array.isArray(d.banks) || dch) {
      const kept = LOCAL.filter(b => !(b && mine[b.id] && !(b.at && b.at > mine[b.id])));
      if (kept.length !== LOCAL.length) LOCAL = kept;
      /* 云端题库可能被拆成多块（大题库按题切片，见 syncSplitBanks）：
         先按 id 分组、按片序排好，再决定「补题 / 组装完整一本 / 还差块先摆着」 */
      const bgrp = {}, bgk = [];
      (Array.isArray(d.banks) ? d.banks : []).forEach(function (b) {
        if (!b || !b.id) return;
        if (!bgrp[b.id]) { bgrp[b.id] = []; bgk.push(b.id); }
        bgrp[b.id].push(b);
      });
      bgk.forEach(function (bid) {
        if (mine[bid]) return;                                      /* 本机（或云端）删掉的，不补回来 */
        const chunks = bgrp[bid].slice().sort(function (x, y) {
          return ((x.__bpart && x.__bpart.i) || 0) - ((y.__bpart && y.__bpart.i) || 0);
        });
        const first = chunks[0] || {};
        const total = (first.__bpart && first.__bpart.n) || 1;
        const got = chunks.length;
        const exist = LOCAL.find(function (x) { return x && x.id === bid; });
        if (exist) {
          /* 同一本（id 相同）：把云端多出来的题补进来（分块上传/中断重试时两边的题会互补） */
          if (!Array.isArray(exist.questions)) exist.questions = [];
          const have = {};
          exist.questions.forEach(function (q) { if (q && q.id != null) have[q.id] = 1; });
          let add = 0;
          chunks.forEach(function (c) {
            (c.questions || []).forEach(function (q) {
              if (!q || q.id == null || have[q.id]) return;
              have[q.id] = 1; exist.questions.push(q); add++;
            });
          });
          if (add) added += add;
          return;
        }
        if (got < total) {
          /* 还没下全：先不建这本，免得建出半本题库（下次同步会把剩下的块补下来） */
          syncLog('题库「' + (first.title || bid) + '」云端还差 ' + (total - got) + ' 块没下来，下次同步会接着补', true);
          return;
        }
        const full = Object.assign({}, first);
        delete full.__bpart;
        if (total > 1) {
          const qs = [], seenQ = {};
          chunks.forEach(function (c) {
            (c.questions || []).forEach(function (q) {
              if (!q || q.id == null || seenQ[q.id]) return;
              seenQ[q.id] = 1; qs.push(q);
            });
          });
          full.questions = qs;
        }
        /* 2026-11-08：两台设备各自导入同一份题库，id 不同但内容是同一本。
           以前只按 id 去重 → 每同步一次就多一本同名题库，标签还会挂在副本上。
           这里按「题库名 + 题量 + 首题题干」认作同一本，跳过。 */
        if (LOCAL.some(x => x && syncBankSig(x) === syncBankSig(full))) { added += 0; return; }
        LOCAL.push(full); added++;
      });
      writeLS(LS.banks, LOCAL); invalidateBanks();
    }
  }
  if (s.cat) {
    try {
      if (typeof CAT !== 'undefined' && CAT && CAT.importCats) {
        const r = CAT.importCats(Array.isArray(d.cats) ? d.cats : [], cloud.catsDrop) || {};
        added += (r.added || 0);
      }
    } catch (e) {}
  }

  /* 4) 整体设置类（复习曲线 / AI 配置）：只有云端比本机上次上传更新时才采纳 */
  const newer = (+cloud.updatedAt || 0) > (+SYC.lastPush || 0);
  if (s.srs && d.srs && newer) { Object.assign(SRS, d.srs); writeLS(LS.srs, SRS); }
  if (s.ai && d.ai && newer && typeof AIC !== 'undefined') { Object.assign(AIC, d.ai); aiSave(); }

  /* 5) 知识库：自己导入的资料库按 id 补进来；云端删掉的按时间戳在本机也删掉 */
  if (s.kb) added += syncKbMerge(d.kb, cloud.kbDrop);

  /* 6) 考点标签：同一道题以本机为准，本机没有的补进来；词表取并集。
     标签键是 bankId#qid，两台设备各自导入同一份题库时 id 不一样，先按题库名+题号建映射再合并。 */
  if (s.tag && typeof TAGS !== 'undefined' && TAGS.mergeIn) {
    try {
      const bmap = syncTagBankMap(Array.isArray(d.banks) ? d.banks : (Array.isArray(d.tagBanks) ? d.tagBanks : null));
      added += (TAGS.mergeIn(d.tags, d.tagVocab, +cloud.updatedAt || 0, d.tagTs, { map: bmap, validBank: syncValidBank }) || 0);
      /* 清掉历史遗留的孤儿标签（键里的题库本机根本没有） */
      if (TAGS.pruneOrphans) { const k = TAGS.pruneOrphans(syncValidBank); if (k) added += 0; }
    } catch (e) {}
  }

  migrate(); invalidateBanks();
  return { added: added, cardsAdded: cardsAdded, notesAdded: notesAdded, updatedAt: +cloud.updatedAt || 0, device: cloud.device || '另一台设备' };
}

/* ---------- 同步动作 ---------- */
let SYNC_BUSY = false, SYNC_DIRTY = false, SYNC_TIMER = 0;
function syncBusy(on, msg) {
  SYNC_BUSY = !!on;
  document.querySelectorAll('.syncSpin').forEach(el => { el.style.display = on ? 'inline' : 'none'; });
  if (on) syncState(msg || '同步中…');
  else if ($('syncState') && !SYC.lastErr) syncState('');
  if (document.getElementById('btnGoSync')) syncTopBtn();
}
/* 有 AI 正在生成时别重画整页：render() 会把正在写的「AI 解析」一起冲掉 */
function syncSafeRender() {
  try {
    if (typeof AI_LAST === 'object' && AI_LAST
      && Object.keys(AI_LAST).some(k => AI_LAST[k] && AI_LAST[k].running)) { syncAfterRender(); return; }
  } catch (e) {}
  if (syncBlocked()) { SYNC_RENDER_PENDING = true; syncAfterRender(); return; }   /* 别把正在看的参考资料 / PDF 冲掉 */
  render();
}
/* 上传后回读一次做确认：有些服务商对「写」的响应不带跨域头，浏览器读不到回包，
   fetch 会直接抛错，但文件其实已经写进去了 —— 回读（GET 是能读的）来判定真伪 */
async function syncWrittenOk(text, path) {
  try {
    const meta = path ? await syncCloudMetaAt(path) : await syncCloudMeta();
    if (!meta) return false;
    const got = await syncCloudRead(path ? { sha: meta.sha, path: path } : meta);
    if (String(got).trim() === String(text).trim()) return true;
    try {
      const a = await syncParseCloud(got), b = await syncParseCloud(text);
      return JSON.stringify(a).length === JSON.stringify(b).length;
    } catch (e2) { return false; }
  } catch (e) { return false; }
}
async function syncPush(silent, force) {
  if (!syncReady()) throw new Error('还没配置仓库和 token');
  const payload = await syncPayload();
  const split = syncSplitData(payload.data || {});
  const mainPath = SYC.path || 'sync/data.json';
  let meta = null;
  try { meta = await syncCloudMeta(); } catch (e) { if (e.status !== 404 && e.status !== 409) throw e; }
  const cloudParts = (meta && meta.parts && typeof meta.parts === 'object') ? Object.assign({}, meta.parts) : {};
  const shaMap = Object.assign({}, SYC.partSha || {});
  const hashMap = Object.assign({}, SYC.partHash || {});

  /* —— 1) 分区：只传变了的 —— */
  const partsMeta = {};
  let partBytes = 0, partChanged = false;
  const pids = Object.keys(split.parts);
  for (let i0 = 0; i0 < pids.length; i0++) {
    const pid = pids[i0];
    const pObj = { app: 'shuati-sync', v: 2, part: pid, data: split.parts[pid] };
    const ptext = await syncPack(JSON.stringify(pObj));
    const ph = syncHashStr(ptext);
    const pbytes = syncBytes(ptext);
    const curSha = shaMap[pid] || (cloudParts[pid] && cloudParts[pid].sha) || '';
    if (!force && curSha && hashMap[pid] === ph) { partsMeta[pid] = { sha: curSha, bytes: pbytes }; continue; }
    const body = {
      message: 'sync part ' + pid + ' ' + new Date().toLocaleString('zh-CN') + ' ← ' + (SYC.device || syncDevice()),
      content: syncB64Encode(ptext), branch: SYC.branch
    };
    if (curSha) body.sha = curSha;
    const rt = await syncCloudPutAt(syncPartPath(pid), body);
    let nsha = syncRespSha(rt);
    if (!nsha) { try { nsha = ((await syncCloudMetaAt(syncPartPath(pid))) || {}).sha || ''; } catch (e2) {} }
    if (!nsha) throw new Error('分区 ' + pid + ' 上传后拿不到 sha');
    shaMap[pid] = nsha; hashMap[pid] = ph;
    partsMeta[pid] = { sha: nsha, bytes: pbytes };
    partBytes += pbytes; partChanged = true;
  }
  SYC.partSha = shaMap; SYC.partHash = hashMap;

  /* —— 2) 主文件：小数据 + 分区表 —— */
  const core = {
    app: 'shuati-sync', v: 2, updatedAt: payload.updatedAt, device: payload.device, scope: payload.scope,
    data: split.core, tomb: payload.tomb || {}, parts: partsMeta
  };
  if (payload.kbDrop !== undefined) core.kbDrop = payload.kbDrop;
  if (payload.banksDrop !== undefined) core.banksDrop = payload.banksDrop;
  if (payload.catsDrop !== undefined) core.catsDrop = payload.catsDrop;
  const ctext = await syncPack(JSON.stringify(core));
  const cbytes = syncBytes(ctext);
  const ch = syncHashStr(JSON.stringify(Object.assign({}, core, { updatedAt: 0 })));
  const cloudSame = !!(meta && meta.sha && SYC.lastSha && meta.sha === SYC.lastSha);
  if (!force && !partChanged && cloudSame && SYC.coreHash === ch) {
    SYC.lastPush = Date.now(); SYC.lastErr = ''; syncSave();
    if (!silent) syncLog('没有变化，不用传（' + syncDevice() + '）');
    return { bytes: 0, skipped: true, sha: SYC.lastSha };
  }
  if (cbytes + partBytes > 25 * 1024 * 1024) throw new Error('数据太大（' + ((cbytes + partBytes) / 1048576).toFixed(1) + ' MB）：先别勾「自己导入的资料库」和「自建题库」，或者把它们做成 知识库.js');
  const body = {
    message: 'sync ' + new Date().toLocaleString('zh-CN') + ' ← ' + (SYC.device || syncDevice()),
    content: syncB64Encode(ctext), branch: SYC.branch
  };
  if (meta && meta.sha) body.sha = meta.sha;
  let rtm = '';
  try { rtm = await syncCloudPutAt(mainPath, body); }
  catch (e) {
    if (await syncWrittenOk(ctext, mainPath)) { syncLog('（服务商没回执，但回读确认已经写进去了，按成功算）'); }
    else {
      /* 写不进去最常见的原因就是 token / 权限，用一次 GET 把真正的原因问出来 */
      try { await syncWhoAmI(); } catch (e2) { throw e2; }
      if (!e.status) e.hint = (e.hint ? e.hint + '　' : '') + '写请求没能确认：'
        + (SYC.provider === 'gitee' ? '码云可能不允许网页直接写（跨域），或者私人令牌没勾 projects。' : '检查 token 权限（Contents 读写）。');
      throw e;
    }
  }
  let nsha = syncRespSha(rtm);
  if (!nsha) { try { nsha = ((await syncCloudMeta()) || {}).sha || ''; } catch (e3) {} }
  SYC.lastSha = nsha || (meta && meta.sha) || SYC.lastSha || '';
  SYC.coreHash = ch;
  SYC.lastPush = Date.now(); SYC.lastBytes = cbytes + partBytes; SYC.lastErr = '';
  syncSave();
  if (!silent) syncLog('已上传 ' + (cbytes / 1024).toFixed(0) + ' KB' + (partBytes ? ' + 分区 ' + (partBytes / 1024).toFixed(0) + ' KB' : '') + '（' + syncDevice() + '）');
  return { bytes: cbytes + partBytes, skipped: false, sha: SYC.lastSha };
}
/* 401 = 平台不认这个令牌了（过期 / 被撤销 / 粘错）。记下来，同步页会弹一张专门的说明卡。 */
function syncNoteAuthErr(e) {
  if (e && e.status === 401) {
    SYC.authFail = { label: syncP().label, owner: SYC.owner, repo: SYC.repo, at: Date.now() };
  }
}
async function syncNow(silent) {
  if (!syncReady()) { if (!silent) toast('先填仓库和 token'); return { ok: false }; }
  if (SYNC_BUSY) { if (!silent) toast('正在同步，稍等'); return { ok: false }; }
  SYNC_BUSY = true; syncBusy(true, '正在同步…');
  try {
    let meta = null;
    try { meta = await syncCloudMeta(); } catch (e) { if (e.status !== 404 && e.status !== 409) throw e; }
    let merged = null;
    const sameAsLast = !!(meta && meta.sha && SYC.lastSha && meta.sha === SYC.lastSha);
    if (meta && !sameAsLast) {
      let cloud = null;
      const mainTxt = await syncCloudRead(meta);        /* 网络/HTTP 失败直接抛，别当成「云端坏了」去覆盖 */
      try {
        const mainObj = await syncParseCloud(mainTxt);
        if (mainObj && mainObj.app === 'shuati-sync') {
          cloud = mainObj;
          const pm = (mainObj.parts && typeof mainObj.parts === 'object') ? mainObj.parts : {};
          const seen = Object.assign({}, SYC.partSha || {});
          const seen0 = Object.assign({}, SYC.partSha || {});
          cloud.data = Object.assign({}, mainObj.data || {});
          const ppids = Object.keys(pm);
          let failed = '';
          for (let i1 = 0; i1 < ppids.length; i1++) {
            const pid = ppids[i1], info = pm[pid] || {};
            if (!info.sha || seen[pid] === info.sha) continue;
            try {
              const ptxt = await syncCloudRead({ sha: info.sha, path: syncPartPath(pid) });
              const po = await syncParseCloud(ptxt);
              if (po && po.data && typeof po.data === 'object') syncMergePartInto(cloud.data, po.data);
              if (!SYC.partHash || typeof SYC.partHash !== 'object') SYC.partHash = {};
              if (ptxt) SYC.partHash[pid] = syncHashStr(ptxt);
              seen[pid] = info.sha;
            } catch (eP) {
              syncLog('分区 ' + pid + ' 读不到（' + (eP.message || eP) + '）', true);
              failed = eP.message || String(eP);
              break;                                      /* 断一块就停：别拿不完整的云端数据去推 */
            }
          }
          SYC.partSha = seen;
          if (failed) {
            /* 已下好的先合并进本机（幂等），然后中止、不推送。
               partSha 恢复成这次开始前的样子：下次重试会把所有分区重新拉一遍 ——
               被拆开的大题库必须“整份一起拼”，不能靠“上次下了一半、这次只下另一半”。 */
            try { if (cloud && cloud.data) merged = syncMergeCloud(cloud); } catch (eM) {}
            SYC.partSha = seen0;
            SYC.lastPull = Date.now(); syncSave();
            const errM = new Error('云端有几块没下完（' + failed + '），已下的先并进本机了，再点一次同步会接着下');
            errM.__pullAbort = 1;
            throw errM;
          }
        }
      } catch (eC) {
        if (eC && eC.__pullAbort) throw eC;
        /* 云端那份 JSON 本身坏了（常见于文件太大、上一次上传被截断）：
           先别让整次同步失败，改成“只上传本机这份”，把坏文件覆盖掉。 */
        syncLog('云端数据解析失败（' + (eC.message || eC) + '）——这次改为用本机数据覆盖云端。', true);
        cloud = null;
      }
      if (cloud && cloud.data) merged = syncMergeCloud(cloud);
      SYC.lastPull = Date.now();
    }
    const up = await syncPush(true);
    const bytes = (up && up.bytes) || 0;
    SYC.lastAt = Date.now();
    SYC.blocked = null;                       /* 能读能写说明通道已经好了 */
    SYC.authFail = null;
    syncSave();
    let detail = '';
    if (merged) {
      const bits = [];
      if (merged.cardsAdded) bits.push('考点卡 ' + merged.cardsAdded + ' 条');
      if (merged.notesAdded) bits.push('知识点笔记 ' + merged.notesAdded + ' 篇');
      if (bits.length) detail = '（补进 ' + bits.join(' · ') + '）';
    }
    const tip = (up && up.skipped)
      ? '已同步：本机和云端都没有新改动'
      : (meta
        ? '已同步：' + (merged && merged.added ? '云端补进 ' + merged.added + ' 条' + detail + '，' : '云端没有新内容，') + '本机上传 ' + (bytes / 1024).toFixed(0) + ' KB'
        : '云端还是空的，已把本机数据上传（' + (bytes / 1024).toFixed(0) + ' KB）');
    syncLog(tip + '　' + (merged ? '云端来自 ' + merged.device : ''));
    syncBusy(false); syncState('已同步 · ' + syncAgo(SYC.lastAt), 'ok');
    if (!silent) toast(tip, 4200);
    /* 数据已经落云端了，重画页面只是收尾：这里万一抛错也不能算「同步失败」（web178 的假警报就是这么来的） */
    try { syncSafeRender(); } catch (e) { syncLog('同步已完成，只是重画页面出错：' + (e.message || e), true); }
    return { ok: true, added: merged ? merged.added : 0 };
  } catch (e) {
    SYC.lastErr = e.message || String(e);
    if (e.blocked) SYC.blocked = { label: syncP().label, owner: SYC.owner, repo: SYC.repo, at: Date.now() };
    syncNoteAuthErr(e);
    syncSave();
    syncLog('同步失败：' + SYC.lastErr + (e.hint ? '　' + e.hint : ''), true);
    syncBusy(false); syncState('同步失败：' + SYC.lastErr, 'bad');
    if (!silent) toast('同步失败：' + SYC.lastErr, 5200);
    return { ok: false, err: e };
  } finally { SYNC_BUSY = false; if (route().name === 'sync') syncPaintStatus(); }
}
/* 标签合并是按「逐题时间戳，谁新用谁」。手机上如果曾经写过一份缩水的标签
   （每题只剩「生理」），它的时间戳就比云端新，之后永远拉不下云端那份。
   这个入口不管时间戳：先把本机标签表删掉，再从云端整份合并下来。 */
async function syncHardPullTags() {
  if (!syncReady()) return toast('先填仓库和 token');
  if (!confirm('用云端的标签覆盖这台设备的标签？\n\n只影响「题目 ↔ 考点标签」这一项，作答记录、笔记、题库本身都不动。')) return;
  try {
    localStorage.removeItem('qbank.tags.v1');
    localStorage.removeItem('qbank.tagts.v1');
  } catch (e) {}
  toast('本机标签表已清空，正在从云端拉取…');
  await syncPullOnly();
  setTimeout(function () { location.reload(); }, 800);
}
async function syncPullOnly() {
  if (!syncReady()) return toast('先填仓库和 token');
  if (SYNC_BUSY) return toast('正在同步，稍等');
  SYNC_BUSY = true; syncBusy(true, '正在下载…');
  try {
    const meta = await syncCloudMeta();
    if (!meta) throw new Error('云端还没有数据');
    const mainObj = await syncParseCloud(await syncCloudRead(meta));
    const pm = (mainObj && mainObj.parts && typeof mainObj.parts === 'object') ? mainObj.parts : {};
    mainObj.data = Object.assign({}, mainObj.data || {});
    const seen = Object.assign({}, SYC.partSha || {});
    const seenP0 = Object.assign({}, SYC.partSha || {});
    const ppids = Object.keys(pm);
    let failedP = '';
    for (let i2 = 0; i2 < ppids.length; i2++) {
      const pid = ppids[i2], info = pm[pid] || {};
      if (!info.sha) continue;
      if (seen[pid] === info.sha) continue;
      try {
        const ptxt = await syncCloudRead({ sha: info.sha, path: syncPartPath(pid) });
        const po = await syncParseCloud(ptxt);
        if (po && po.data && typeof po.data === 'object') syncMergePartInto(mainObj.data, po.data);
        if (!SYC.partHash || typeof SYC.partHash !== 'object') SYC.partHash = {};
        if (ptxt) SYC.partHash[pid] = syncHashStr(ptxt);
        seen[pid] = info.sha;
      } catch (eP) { failedP = eP.message || String(eP); syncLog('分区 ' + pid + ' 没读到：' + failedP, true); break; }
    }
    const r = syncMergeCloud(mainObj);          /* 下到的先合并（幂等） */
    if (failedP) {
      SYC.partSha = seenP0;
      SYC.lastPull = Date.now(); syncSave();
      throw new Error('云端有几块没下全（' + failedP + '），已下的先合并了，再点一次下载会接着下');
    }
    SYC.partSha = seen;
    SYC.lastSha = meta.sha || '';
    SYC.lastPull = Date.now(); SYC.lastErr = ''; syncSave();
    syncLog('已从云端合并：新进 ' + r.added + ' 条（云端来自 ' + r.device + '）');
    toast('已合并云端的 ' + r.added + ' 条新记录', 3600);
    syncSafeRender();
  } catch (e) {
    syncNoteAuthErr(e); syncSave();
    syncLog('下载失败：' + (e.message || e), true);
    toast('下载失败：' + (e.message || e), 4600);
  } finally { SYNC_BUSY = false; syncBusy(false); if (route().name === 'sync') syncPaintStatus(); }
}
async function syncForcePush() {
  if (!syncReady()) return toast('先填仓库和 token');
  if (!confirm('把本机这份数据整个覆盖到云端？\n\n其它设备下次打开时会以云端为准（本机没有的记录会补上，本机多的记录不会丢）。')) return;
  try { const up = await syncPush(false, 1); toast('已上传 ' + (((up && up.bytes) || 0) / 1024).toFixed(0) + ' KB'); render(); }
  catch (e) { syncNoteAuthErr(e); syncSave(); syncLog('上传失败：' + (e.message || e), true); toast('上传失败：' + (e.message || e), 4600); }
}
async function syncTest() {
  syncState('正在测试…');
  try {
    const login = await syncWhoAmI();
    let repo = '（还没有这个仓库）';
    try { const r = JSON.parse(await syncReq('GET', syncRepoUrl(''))); repo = r.full_name + (r.private ? '（私有）' : '（⚠️ 公开！）'); }
    catch (e) {
      /* 仓库探测失败原本被吞掉，导致「token 有效 · 仓库：还没有这个仓库」这种看不出病根的提示 */
      if (e.blocked) {
        SYC.blocked = { label: syncP().label, owner: SYC.owner, repo: SYC.repo, at: Date.now() };
        syncSave();
        syncState('token 是好的，但仓库被' + syncP().label + '屏蔽了（下面有说明）', 'bad');
        syncLog('仓库 ' + syncSlug() + ' 被屏蔽：' + (e.message || ''), true);
        renderSync();
        return;
      }
    }
    if (SYC.blocked || SYC.authFail) { SYC.blocked = null; SYC.authFail = null; syncSave(); }
    syncState('token 有效：' + login + '　仓库：' + repo, 'ok');
    syncLog('测试通过：' + login + '　' + repo);
  } catch (e) {
    if (e.blocked) SYC.blocked = { label: syncP().label, owner: SYC.owner, repo: SYC.repo, at: Date.now() };
    syncNoteAuthErr(e);
    syncSave();
    syncState('测试失败：' + e.message, 'bad');
    syncLog('测试失败：' + e.message + (e.hint ? '　' + e.hint : ''), true);
    syncPaintStatus();
  }
}
async function syncCreateRepo() {
  if (!SYC.token) return toast('先填 ' + syncP().tokenLabel);
  if (!SYC.repo) return toast('先填仓库名');
  if (SYC.provider === 'gitee') {
    /* 码云 API 建的仓库默认是公开的，私有可能要付费——不替用户冒这个险，让他自己在网页上建 */
    toast('码云请自己在网页上新建一个私有仓库（已帮你打开页面），建好回来填仓库名即可', 7000);
    try { window.open('https://gitee.com/projects/new', '_blank'); } catch (e) {}
    syncLog('码云：点「创建私有仓库」不会代建（怕建成了公开仓库）。请在 gitee.com/projects/new 手动新建，'
      + '仓库名填 ' + (SYC.repo || 'shuati-sync') + '，选「私有」，不要勾「初始化仓库」。');
    return;
  }
  try {
    await syncReq('POST', syncApi('/user/repos'), {
      name: SYC.repo, private: true, auto_init: true,
      description: '刷题站 跨设备云同步数据（私有仓库，浏览器端读写）'
    });
    syncLog('已创建私有仓库 ' + syncSlug());
    toast('已创建私有仓库 ' + syncSlug(), 3600);
    syncTest();
  } catch (e) { syncLog('创建仓库失败：' + e.message, true); toast('创建失败：' + e.message, 4600); }
}

/* ---------- 自动同步 ---------- */
/* 指纹统一走 __fpRaw：笔记/题库已经搬进 IndexedDB，localStorage 里读不到它们了 */
function syncRaw(k) {
  try { if (typeof window.__fpRaw === 'function') { const v = window.__fpRaw(k); return v == null ? '' : v; } } catch (e) {}
  try { return localStorage.getItem(k) || ''; } catch (e) { return ''; }
}
function syncFp() {
  let s = '';
  [LS.ans, LS.fav, LS.note, LS.qtn, LS.fix, LS.paper, LS.cat, LS.srs, TOMB_KEY, 'qbank.aisrc.v1'].forEach(k => { s += k + '=' + syncRaw(k) + '|'; });
  try { if (typeof AI_LS === 'string') s += AI_LS + '=' + syncRaw(AI_LS) + '|'; } catch (e) {}
  const b = syncRaw(LS.banks);            // 自建题库可能几 MB，只看长度
  s += LS.banks + '=' + (b ? b.length : 0);
  /* 知识库：正文在 IndexedDB 里，指纹看不进去；目录 + 删除名单 + 删除账本变了就够触发了 */
  try {
    ['qbank.kb.list.v1', 'qbank.kb.skip.v1', SYNC_KB_DROP].forEach(k => { s += '|' + k + '=' + (localStorage.getItem(k) || ''); });
  } catch (e) {}
  /* 考点标签：贴标签会写墓碑（TOMB_KEY 变），但**只改词表不贴题**时不会 —— 词表也要算进指纹，
     否则「加/删一个考点词」不会触发自动同步，得等别的数据变了才顺带过去。 */
  try {
    ['qbank.tags.v1', 'qbank.tagvocab.v1', 'qbank.tagts.v1'].forEach(k => { s += '|' + k + '=' + (localStorage.getItem(k) || ''); });
  } catch (e) {}
  return s;
}
let SYNC_FP = '';
/* 用「正在看东西」的几处守卫：参考资料展开着 / PDF 整屏阅读器开着 / AI 面板开着，
   就别整页重画（否则看着看着就被收起来、PDF 还得重下）。没画成的话记一笔，等空了再补。 */
let SYNC_RENDER_PENDING = false;
function syncBlocked() {
  try {
    if (typeof aiPanelOpen === 'function' && aiPanelOpen()) return true;
    if (document.getElementById('pdfFs')) return true;
    if (document.querySelector('.aisrc-full')) return true;
    if (typeof variantPanelOpen === 'function' && variantPanelOpen()) return true;
  } catch (e) {}
  return false;
}
function syncTick() {
  if (SYNC_RENDER_PENDING && !syncBlocked()) { SYNC_RENDER_PENDING = false; try { render(); } catch (e) {} }
  if (!syncReady() || !SYC.auto) return;
  const fp = syncFp();
  if (!SYNC_FP) { SYNC_FP = fp; return; }
  if (fp === SYNC_FP) return;
  SYNC_FP = fp; SYNC_DIRTY = true;
  const min = Math.max(0, Math.min(120, (+SYC.autoMin != null) ? +SYC.autoMin : 2));
  if (min <= 0) return;                                   /* 0 = 不自动传，只手点 */
  /* 攒够「每隔 N 分钟」（默认 2 分钟）再一起传：省得一边看解析一边被同步打断 */
  const wait = Math.max(2000, min * 60000 - (Date.now() - (+SYC.lastAt || 0)));
  clearTimeout(SYNC_TIMER);
  SYNC_TIMER = setTimeout(() => { if (SYNC_DIRTY) { SYNC_DIRTY = false; syncNow(true); } }, wait);
}
function syncStart() {
  SYNC_FP = syncFp();
  setInterval(syncTick, 10000);
  window.addEventListener('storage', e => {
    if (!e || !e.key || String(e.key).indexOf('qbank.') !== 0 || e.key === SYNC_LS) return;
    SYNC_DIRTY = true;
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (SYNC_DIRTY && syncReady() && SYC.auto) { SYNC_DIRTY = false; syncNow(true); } }
  });
  if (syncReady() && SYC.auto) setTimeout(() => syncNow(true), 2500);   // 打开页面先对一次
}

/* ---------- 界面 ---------- */
function syncStatusHtml() {
  if (!syncReady()) return '<span class="aistate">还没配置</span>';
  if (SYC.lastErr) return '<span class="aistate bad">上次失败：' + esc(SYC.lastErr) + '</span>';
  if (!SYC.lastAt) return '<span class="aistate">已配置，还没同步过</span>';
  return '<span class="aistate ok">上次同步 ' + esc(syncAgo(SYC.lastAt)) + '（' + esc(syncTime(SYC.lastAt)) + '）</span>';
}
/* 第 2 条：标签同步诊断。显示本机标签题数 / 上一次合并看到的云端题数 / 两边键重叠数。
   重叠为 0 而两边都有标签 = 两台的题库 id 不一样（各自导入的同一份题库），标签键对不上，
   这种才是真「同步不了」；重叠不为 0 就是时间戳判新旧的问题。 */
/* 标签键是 bankId#qid：两台设备各自导入同一份题库时 id 不同，直接合并一条都合不上。
   这里按「题库名 + 题号顺序 / 题干前 40 字」把云端题库 id、题 id 映射到本机。 */
function syncTagBankMap(cloudBanks) {
  const map = {};
  const norm = s => String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase();
  (cloudBanks || []).forEach(cb => {
    if (!cb || !cb.id) return;
    if (LOCAL.some(x => x && x.id === cb.id)) { map[cb.id] = { id: cb.id }; return; }
    const t = norm(cb.title);
    if (!t) return;
    const hit = LOCAL.find(x => x && norm(x.title) === t);
    if (!hit) return;
    const qmap = {};
    const cq = cb.questions || [], lq = hit.questions || [];
    if (cq.length === lq.length) {
      cq.forEach((q, i) => { if (q && q.id && lq[i] && lq[i].id) qmap[q.id] = lq[i].id; });
    } else {
      cq.forEach(q => {
        if (!q || !q.id) return;
        const s2 = norm(q.stem).slice(0, 40);
        if (!s2) return;
        const j = lq.findIndex(x => x && norm(x.stem).slice(0, 40) === s2);
        if (j >= 0 && lq[j].id) qmap[q.id] = lq[j].id;
      });
    }
    map[cb.id] = { id: hit.id, qmap: qmap };
  });
  return map;
}
/* 「这本是不是同一本」的签名：题库名 + 题量 + 首题题干前 40 字 */
function syncBankSig(b) {
  const n = s => String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase();
  if (!b) return '';
  const qs = b.questions || [];
  return n(b.title) + '|' + qs.length + '|' + n((qs[0] || {}).stem).slice(0, 40);
}
/* 这本题库在本机到底存不存在：自建题库看 LOCAL，知识库自带的用 bankById 兜底 */
function syncValidBank(id) {
  if (!id) return false;
  try { if (LOCAL.some(x => x && x.id === id)) return true; } catch (e) {}
  try { if (typeof bankById === 'function' && bankById(id)) return true; } catch (e) {}
  try { if (window.bankById && window.bankById(id)) return true; } catch (e) {}
  return false;
}
/* 本机这几项有多少（同步页上一行小字：同步没带上时，一眼能看出是「本机为空」还是「上传没生效」） */
function syncExtraDiagHtml() {
  try {
    const cg = syncLS('qbank.cards.gen.v1', {}) || {};
    const cm = syncLS('qbank.cards.mark.v1', {}) || {};
    const ln = syncLS('qbank.lec.notes.v1', null);
    const n = (ln && Array.isArray(ln.list)) ? ln.list.length : 0;
    let kp = 0;
    try { kp = Object.keys((window.MAPQ && MAPQ.kpExport && MAPQ.kpExport()) || {}).length; } catch (e) { kp = 0; }
    return '本机：考点卡结论 ' + Object.keys(cg).length + ' 条 · 已背标记 ' + Object.keys(cm).length
      + ' 条 · 知识点笔记 ' + n + ' 篇 · 考点总结 ' + kp + ' 篇';
  } catch (e) { return ''; }
}
function syncTagDiagHtml() {
  try {
    if (typeof TAGS === 'undefined') return '';
    var lm = (TAGS.lastMerge && TAGS.lastMerge()) || null;
    var mine = 0;
    try { mine = Object.keys(TAGS.data() || {}).length; } catch (e) { mine = 0; }
    var s = '本机 ' + mine + ' 道题有标签';
    if (!lm) return '<span class="muted">' + s + '；还没同步过，同步一次后这里会显示云端情况</span>';
    s += '；云端 ' + lm.cloudN + ' 道题（重叠 ' + lm.overlap + '）· 上次补进 ' + lm.added + ' 条';
    if (lm.mapped) s += '，按题库名重映射 ' + lm.mapped + ' 条';
    if (lm.missed) s += '，' + lm.missed + ' 条本机找不到对应题';
    if (lm.tombBlocked) s += '，' + lm.tombBlocked + ' 条被本机更早的删除记录挡住（云端那份比删除新就会自动恢复；示例 ' + String((lm.tombSample || []).join('、')).replace(/</g, '') + '）';
    if (lm.stale) s += '，' + lm.stale + ' 条云端比本机旧（保持本机版本）';
    if (lm.orphanPruned) s += '，顺手清掉 ' + lm.orphanPruned + ' 条「孤儿标签」（键里的题库本机早就没有了）';
    if (lm.cloudN && mine && !lm.overlap) {
      if (lm.mapped) s += '（两边题库 id 不同，已按题库名+题号对上，下次同步会补进来）';
      else if (lm.missed) s += ' ⚠️ ' + lm.missed + ' 条云端标签的题库/题本机没有，且题库名也没匹配上（改名过？），这部分合并不了';
      else s += ' · 键能对上（题库 id 一致），只是之前没有重叠标签，已按云端补进 ' + lm.added + ' 条';
    } else if (lm.cloudN && mine && lm.cloudHasTs) s += ' · 逐题时间戳：谁新用谁';
    else if (lm.cloudN && mine) s += ' · 云端没有时间戳，按并集合并';
    return s;
  } catch (e) { return ''; }
}
/* 本次打开一共下载了多少（含被缓存命中的会显示 0）：手机上流量掉得快时先看这一行，
   大头通常是「资料库（知识库.js）」或 PDF。 */
function syncNetHtml() {
  try {
    if (!window.performance || !performance.getEntriesByType) return '<span class="muted">这台浏览器不提供流量统计</span>';
    const rs = performance.getEntriesByType('resource') || [];
    let all = 0, kb = 0, n = 0;
    rs.forEach(r => {
      const b = +r.transferSize || 0;
      if (!b) return;
      all += b; n++;
      if (/知识库\.js|\.pdf($|\?)/i.test(r.name)) kb += b;
    });
    const mb = x => (x / 1048576).toFixed(2) + ' MB';
    const conn = (() => { try { return (navigator.connection || {}); } catch (e) { return {}; } })();
    const nt = (conn.saveData ? '省流量模式已开 · ' : '') + (conn.effectiveType ? ('网络 ' + conn.effectiveType) : '');
    if (!all) return '<span class="muted">这次打开还没下载什么（都是缓存）</span>' + (nt ? ' · ' + nt : '');
    return '本次打开已下载 ' + mb(all) + '（' + n + ' 个文件）' + (kb ? '，其中资料库/PDF ' + mb(kb) : '') + (nt ? ' · ' + nt : '');
  } catch (e) { return ''; }
}
/* 仓库被平台屏蔽时的专用提示：把「哪条通道断了、现在该点哪儿」直接画在面板上，
   不再让人对着一个 403 去猜是 token 还是网络。 */
function syncBlockedHtml() {
  const b = SYC.blocked;
  if (!b) return '';
  const p = syncP();
  const isGit = SYC.provider === 'github';
  const other = isGit ? '码云' : 'GitHub';
  const me = isGit ? 'GitHub' : '码云';
  const wasGit = /github/i.test(String(b.label || ''));
  return '<div id="syncBlockCard" style="margin:10px 0;padding:10px 12px;border-radius:12px;'
    + 'border:1px solid color-mix(in srgb,var(--bad,#df4040) 45%,transparent);'
    + 'background:color-mix(in srgb,var(--bad,#df4040) 8%,transparent)">'
    + '<div style="font-weight:700;margin-bottom:6px">⚠️ 这个仓库被' + (wasGit ? 'GitHub ' : '码云') + '屏蔽了</div>'
    + '<div class="small">平台内容审核把 <b>' + esc(b.owner || '?') + '/' + esc(b.repo || '?') + '</b> 下架了，所以读写都被拒绝（HTTP 403）。'
    + '这跟 token 权限、网络都没关系，改配置也修不好。</div>'
    + '<div class="small" style="margin-top:6px">最快的办法：<b>新建一个私有仓库</b>专门放同步文件'
    + '（里面只有 <code>' + esc(SYC.path) + '</code> 这一份 JSON，不要放 PDF、题库原件），或者改用 ' + other + '。</div>'
    + '<div class="actions" style="margin-top:8px">'
    + '<button class="btn primary" id="syncBlockNew">去新建私有仓库</button>'
    + '<button class="btn" id="syncBlockSwap">改用' + other + '</button>'
    + '<button class="btn" id="syncBlockExp">先导出全部数据备份</button>'
    + '</div>'
    + '<div class="small muted" style="margin-top:6px">建好后回到这里，把「仓库」改成新名字 → 点「测试连接」→ 通了再点「立即同步」。</div>'
    + '</div>';
}
/* 401（令牌失效）专用说明卡：告诉用户去哪生成新令牌、贴回哪一格，而不是只弹一句英文。 */
function syncAuthHtml() {
  const a = SYC.authFail;
  if (!a) return '';
  const p = syncP();
  const isGit = SYC.provider === 'github';
  const gen = isGit ? 'https://github.com/settings/tokens/new?scopes=repo&amp;description=shuati-sync' : 'https://gitee.com/profile/personal_access_tokens';
  return '<div id="syncAuthCard" style="margin:10px 0;padding:10px 12px;border-radius:12px;'
    + 'border:1px solid color-mix(in srgb,var(--bad,#df4040) 45%,transparent);'
    + 'background:color-mix(in srgb,var(--bad,#df4040) 8%,transparent)">'
    + '<div style="font-weight:700;margin-bottom:6px">🔑 ' + p.tokenLabel + '失效了（HTTP 401：Bad credentials）</div>'
    + '<div class="small">' + p.label + ' 不认这个 ' + p.tokenLabel + ' 了：可能过期、被撤销，或者粘错了。'
    + '这跟网络、仓库、数据都没关系——本机记录都还在，换一个新令牌就能接着同步。</div>'
    + '<div class="small" style="margin-top:6px">' + (isGit
      ? '去 <b>github.com/settings/tokens</b> 点 <b>Generate new token (classic)</b>，勾 <code>repo</code>（或 fine-grained：只选 <b>' + esc(SYC.owner || 'stain37') + '/' + esc(SYC.repo || 'shuati-sync') + '</b>，权限 <b>Contents: Read and write</b>），生成后复制 <code>ghp_…</code>。'
      : '去 <b>gitee.com → 设置 → 安全设置 → 私人令牌</b> 重新生成一个，勾 <code>projects</code>。')
    + '</div>'
    + '<div class="actions" style="margin-top:8px">'
    + '<button class="btn primary" id="syncAuthNew">去生成新令牌</button>'
    + '<button class="btn" id="syncAuthPaste">我把新令牌贴进来</button>'
    + '</div>'
    + '<div class="small muted" style="margin-top:6px">把新令牌粘到下面「' + p.tokenLabel + '」框里 → 点「测试连接」→ 好了再点「立即同步」。</div>'
    + '<div class="small muted" style="display:none">' + gen + '</div>'
    + '</div>';
}
function syncAuthBind() {
  if (!document.getElementById('syncAuthNew')) return;
  on('syncAuthNew', () => {
    const isGit = SYC.provider === 'github';
    try { window.open(isGit ? 'https://github.com/settings/tokens/new?scopes=repo&description=shuati-sync' : 'https://gitee.com/profile/personal_access_tokens', '_blank'); } catch (e) {}
    toast('生成后复制那串令牌，回到这里粘进「' + syncP().tokenLabel + '」框，再点「测试连接」', 8000);
  });
  on('syncAuthPaste', () => {
    const el = document.getElementById('syncToken');
    if (el) { try { el.scrollIntoView({ block: 'center' }); el.focus(); el.select(); } catch (e) {} }
    toast('把新令牌粘到「' + syncP().tokenLabel + '」框里，然后点它右边的「测试连接」', 6000);
  });
}
function syncBlockBind() {
  if (!document.getElementById('syncBlockNew')) return;
  on('syncBlockNew', () => {
    const u = SYC.provider === 'github' ? 'https://github.com/new' : 'https://gitee.com/projects/new';
    try { window.open(u, '_blank'); } catch (e) {}
    const name = (SYC.repo || 'shuati-sync');
    toast('新建时：仓库名随便起（比如 ' + name + '），选「私有」，不用勾初始化 README；建好回来把仓库名填这里', 9000);
  });
  on('syncBlockSwap', () => {
    const to = SYC.provider === 'github' ? 'gitee' : 'github';
    SYC.provider = to;
    const oldDef = (SYNC_PROVIDERS[to === 'gitee' ? 'github' : 'gitee'] || {}).branch;
    if (!SYC.branch || SYC.branch === oldDef) SYC.branch = syncP().branch;
    SYC.repo = '';
    SYC.blocked = null;
    syncSave();
    toast('已切到 ' + syncP().label + '：填新的仓库名 + 对应平台的 token，再点「测试连接」', 7000);
    renderSync();
  });
  on('syncBlockExp', async () => {
    try {
      if (typeof exportAllData === 'function') await exportAllData();
      else { const b = $('expAll'); if (b) b.click(); else toast('导出入口在首页「数据备份」里'); }
    } catch (e) { toast('导出失败：' + (e.message || e), 5000); }
  });
}
function syncCardHtml() {
  const L = [];
  L.push('<div class="card kbcard">');
  L.push('<div class="kbhead">云同步 <span class="small muted">用一个私有仓库当云盘（GitHub / 码云）：电脑 ↔ 手机都能读同一份记录</span></div>');
  L.push('<div class="tools"><span id="syncStatusLine">' + syncStatusHtml() + '</span><span class="syncSpin small muted" style="display:none">同步中…</span><span class="aistate" id="syncState"></span></div>');
  L.push('<div id="syncBlockWrap">' + syncBlockedHtml() + syncAuthHtml() + '</div>');
  L.push('<div class="tools"><span class="tl">云盘</span><select class="num" id="syncProvider">'
    + Object.keys(SYNC_PROVIDERS).map(k => '<option value="' + k + '"' + (SYC.provider === k ? ' selected' : '') + '>'
      + esc(SYNC_PROVIDERS[k].label) + '　' + esc(SYNC_PROVIDERS[k].speed) + '</option>').join('')
    + '</select><span class="small muted">码云在国内快得多（实测 0.2–0.4 秒 vs 1.2–1.7 秒）</span></div>');
  L.push('<div class="tools"><span class="tl">仓库</span>'
    + '<input class="num" id="syncOwner" placeholder="用户名" style="width:130px" value="' + esc(SYC.owner) + '">'
    + '<span class="tl">/</span><input class="num grow" id="syncRepo" placeholder="仓库名，例如 shuati-sync" value="' + esc(SYC.repo) + '">'
    + '<button class="btn" id="syncCreateRepo" title="' + esc(syncP().repoHint) + '">' + (SYC.provider === 'gitee' ? '去码云建私有仓库' : '创建私有仓库') + '</button></div>');
  L.push('<div class="tools"><span class="tl">分支</span><input class="num" id="syncBranch" style="width:90px" value="' + esc(SYC.branch) + '">'
    + '<span class="tl">数据文件</span><input class="num grow" id="syncPath" value="' + esc(SYC.path) + '"></div>');
  L.push('<div class="tools"><span class="tl">' + esc(syncP().tokenLabel) + '</span><input class="num grow" id="syncToken" type="password" placeholder="' + esc(syncP().tokenPh) + '" value="' + esc(SYC.token) + '">'
    + '<button class="btn" id="syncTokShow">显示</button><button class="btn" id="syncTest">测试连接</button></div>');
  L.push('<div class="tools"><span class="tl">这台设备叫</span><input class="num" id="syncDevice" style="width:170px" placeholder="' + esc(syncDevice()) + '" value="' + esc(SYC.device) + '">'
    + '<label class="chk"><input type="checkbox" id="syncAuto"' + (SYC.auto ? ' checked' : '') + '> 自动同步</label>'
    + '<span class="tl">每隔</span><input class="num" id="syncAutoMin" style="width:60px" value="' + esc(String(SYC.autoMin)) + '"><span class="tl">分钟传一次</span>'
    + '<span class="small muted">0–120；填 0 = 只手动点。改动仍然随时会记，只是攒够这个间隔再一起传。</span></div>');
  L.push('<div class="tools">' + SYNC_SCOPES.map(x => '<label class="chk" title="' + esc(x.tip) + '"><input type="checkbox" class="syncScope" data-k="' + x.k + '"' + (SYC.scope[x.k] ? ' checked' : '') + '> ' + esc(x.label) + '</label>').join('') + '</div>');
  L.push('<div class="tools"><span class="tl">标签</span><span class="small">' + syncTagDiagHtml() + '</span></div>');
  L.push('<div class="tools"><span class="tl">本机</span><span class="small">' + syncExtraDiagHtml() + '</span></div>');
  L.push('<div class="tools"><span class="tl">流量</span><span class="small">' + syncNetHtml() + '</span></div>');
  L.push('<div class="actions"><button class="btn primary" id="syncNow">立即同步（先拉后推）</button>'
    + '<button class="btn" id="syncPull">只从云端合并下来</button>'
    + '<button class="btn" id="syncHardPullTags" title="标签按逐题时间戳合并；手机上写过旧标签后，云端那份会被当成更旧而拉不下来。这个不管时间戳。">标签：强制用云端覆盖本机</button>'
    + '<button class="btn" id="syncPushOnly">把本机覆盖上传</button>'
    + '<button class="btn danger" id="syncWipe">断开（清掉本机 token）</button></div>');
  L.push('<div class="actions"><button class="btn" id="syncCopyCfg">复制「一键配置」链接（发给手机，点开自动填好）</button></div>');
  L.push('<div class="small muted" style="margin-top:8px">同步内容里 <b>不含</b>：站点外观设置（换主题、字号只跟这台设备）。「自己导入的资料库」「考点标签」各有一个勾选，勾上就一起同步；资料库要传正文（几 MB），考点词表和标签很小。token 只存在这台设备的浏览器里，不会进同步内容。</div>');
  L.push('<div class="hint" id="syncLogBox" style="margin-top:10px;font-family:ui-monospace,Consolas,monospace;white-space:pre-wrap"></div>');
  L.push('</div>');
  return L.join('');
}
function syncHelpHtml() {
  const url = location.origin + location.pathname;
  const p = syncP();
  const isGit = SYC.provider === 'github';
  const L = [];
  L.push('<div class="card kbcard">');
  L.push('<div class="kbhead">怎么让手机和电脑通上（当前：' + esc(p.label) + '）</div>');
  L.push('<div class="small">1）先准备一个<b>私有仓库</b>和一枚 <b>' + esc(p.tokenLabel) + '</b>：'
    + (isGit
      ? '<b>token</b> 去 github.com/settings/tokens 生成（classic 勾 <code>repo</code>；或 fine-grained 只勾这个仓库的 <b>Contents: Read and write</b>）。'
        + '仓库点上面的「创建私有仓库」就能建。'
      : '<b>私人令牌</b>去 gitee.com → 头像 → 设置 → 安全设置 → 私人令牌（勾 <code>projects</code>）。'
        + '仓库去 gitee.com/projects/new 新建，<b>一定要选「私有」</b>。')
    + '</div>');
  L.push('<div class="small" style="margin-top:6px">2）在这里填好<b>仓库</b>和 <b>' + esc(p.tokenLabel) + '</b>，点「测试连接」→「立即同步」。云端就有第一份数据了。</div>');
  L.push('<div class="small" style="margin-top:6px">3）手机浏览器打开同一个网址 <code>' + esc(url) + '</code>（可以「添加到主屏幕」，像 App 一样用）：'
    + '<button class="btn tiny" id="syncCopyUrl">复制网址</button></div>');
  L.push('<div class="small" style="margin-top:6px">4）手机上进<b>设置 → 云同步</b>，把<b>同样的仓库、同一枚 token</b> 填进去，「立即同步」。之后就自动互传了：手机做的题回电脑能看见，电脑写的解析回手机也能看见。'
    + '　（懒人办法：电脑这边配好后点上面的「复制一键配置链接」，把链接发到手机点开，它会自己填好并同步，不用手打。）</div>');
  L.push('<div class="small muted" style="margin-top:6px">换云盘服务商：把上面的「云盘」换成码云（国内快很多），分支会自动从 <code>main</code> 换成 <code>master</code>，其余照填即可；两边用的是各自独立的仓库，互不影响。</div>');
  L.push('<div class="note" style="margin-top:10px"><b>关于 token（重要）</b>：它相当于这个仓库的钥匙，只存在你的浏览器里。'
    + (isGit
      ? '更安全的做法是用 <b>fine-grained token</b>：GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → 只勾 <b>Only select repositories: ' + esc(SYC.repo || 'shuati-sync') + '</b>，权限只给 <b>Contents: Read and write</b>。'
        + '这样即使 token 泄露，别人也只能碰这一个私有仓库，动不了你别的代码。用经典 token（ghp_…）的话要带 <code>repo</code> 权限，权限偏大，别在公共电脑上填。'
      : '码云的私人令牌在「设置 → 安全设置 → 私人令牌」里生成（勾 <code>projects</code> 就够了），可以随时删除作废。'
        + '注意：码云新建仓库默认是<b>公开</b>的，务必自己确认仓库是「私有」，别把刷题记录公开出去。')
    + '</div>');
  L.push('<div class="small muted" style="margin-top:8px">合并规则：<b>谁的时间戳新用谁的</b>；删掉的记录会在 7 天内带着「墓碑」传播，不会被另一台机器复活。'
    + '每次同步在仓库里留一个提交，历史都能翻：改坏了就在 ' + esc(p.label) + ' 上回退到上一个提交，然后再同步一次。</div>');
  L.push('<div class="small muted" style="margin-top:4px">冲突了怎么办：两台设备同时改同一条，会以后同步那台的时间戳为准（不会丢整份数据，只是这一条以新为准）。</div>');
  L.push('</div>');
  return L.join('');
}
/* ---------- 一键识别：粘贴框 / 剪贴板 ----------
   能认出：① 带 ?cfg= 的一键配置链接；② 裸 base64 / 裸 JSON；③ 仓库网址或 owner/repo + 一行 token；
   ④ key=value 列表；⑤ provider|owner|repo|branch|path|token 竖线格式。 */
function syncB64Json(t) {
  try {
    let b = String(t || '').trim().replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
    b += '==='.slice((b.length + 3) % 4);
    const o = JSON.parse(decodeURIComponent(escape(atob(b))));
    return (o && typeof o === 'object') ? o : null;
  } catch (e) { return null; }
}
function syncGuess(txt) {
  const raw = String(txt || '').trim();
  if (!raw) return null;
  const m = raw.match(/[?&]cfg=([^&#\s]+)/);
  if (m) { const o = syncB64Json(decodeURIComponent(m[1])); if (o && (o.owner || o.token)) return o; }
  if (raw.charAt(0) === '{') { try { const o = JSON.parse(raw); if (o && (o.owner || o.token)) return o; } catch (e) {} }
  if (!/[\s]/.test(raw) && raw.length >= 32 && raw.indexOf('http') !== 0) {
    const o = syncB64Json(raw);
    if (o && (o.owner || o.token)) return o;
  }
  const lines = raw.split(/[\r\n]+/).map(x => x.trim()).filter(Boolean);
  const out = {};
  const kv = {};
  lines.forEach(l => { const g = l.match(/^([a-zA-Z_]+)\s*[:=：]\s*(.+)$/); if (g) kv[g[1].toLowerCase()] = g[2].trim(); });
  if (kv.owner) out.owner = kv.owner;
  if (kv.repo) out.repo = kv.repo;
  if (kv.token) out.token = kv.token;
  if (kv.branch) out.branch = kv.branch;
  if (kv.path) out.path = kv.path;
  if (kv.provider) out.provider = /gitee|码云/i.test(kv.provider) ? 'gitee' : 'github';
  if (!out.token) {
    const tk = lines.map(x => x.replace(/^(token|令牌)\s*[:=：]\s*/i, '')).find(x => /^[A-Za-z0-9_\-]{20,}$/.test(x) && !/[\/]/.test(x));
    if (tk) out.token = tk;
  }
  const repoLine = lines.find(x => /^(https?:\/\/)?(github\.com|gitee\.com)\//i.test(x)) || lines.find(x => /^[\w.\-]+\/[\w.\-]+$/.test(x));
  if (repoLine) {
    if (/github\.com/i.test(repoLine)) out.provider = 'github';
    if (/gitee\.com/i.test(repoLine)) out.provider = 'gitee';
    const seg = repoLine.replace(/^https?:\/\//i, '').replace(/^(github\.com|gitee\.com)\//i, '').split(/[?#]/)[0].split('/').filter(Boolean);
    if (seg.length >= 2) { out.owner = seg[0]; out.repo = seg[1].replace(/\.git$/i, ''); }
  }
  if (raw.indexOf('|') > 0 && raw.indexOf('\n') < 0) {
    const p = raw.split('|').map(x => x.trim());
    if (p.length >= 4) {
      out.provider = /^github$/i.test(p[0]) ? 'github' : 'gitee';
      out.owner = p[1]; out.repo = p[2]; out.branch = p[3] || '';
      if (p.length >= 6) { out.path = p[4] || ''; out.token = p[5] || ''; }
      else { out.token = p[4] || ''; }
    }
  }
  return (out.owner || out.token) ? out : null;
}
function syncApplyGuess(o) {
  if (!o) return false;
  if (o.provider && SYNC_PROVIDERS[o.provider]) SYC.provider = o.provider;
  if (o.owner) SYC.owner = String(o.owner).trim();
  if (o.repo) SYC.repo = String(o.repo).trim();
  if (o.branch) SYC.branch = String(o.branch).trim();
  if (o.path) SYC.path = String(o.path).trim();
  if (o.token) SYC.token = String(o.token).trim();
  if (!SYC.branch) SYC.branch = syncP().branch;
  if (!SYC.path) SYC.path = 'sync/data.json';
  SYC.lastErr = ''; SYC.lastSha = ''; SYC.lastAt = 0; SYC.partSha = {}; SYC.partHash = {}; SYC.coreHash = '';
  syncSave();
  /* 不能整页重渲染：重渲染后按钮还在，但 on(...) 的事件绑定是对着旧节点做的，再点就没反应了 */
  syncFillForm();
  try { syncPaintStatus(); } catch (e) {}
  return true;
}
function syncFillForm() {
  const setv = (id, v) => { const el = $(id); if (el && v != null) el.value = v; };
  setv('syncProvider', SYC.provider);
  setv('syncOwner', SYC.owner);
  setv('syncRepo', SYC.repo);
  setv('syncBranch', SYC.branch);
  setv('syncPath', SYC.path);
  setv('syncToken', SYC.token);
}
function syncQuickCfgHtml() {
  return '<div class="card kbcard" id="syncQuick">'
    + '<div class="kbhead">一键识别（粘贴就行，不用手打）</div>'
    + '<div class="small muted" style="margin-bottom:6px">把「一键配置」链接、别人发你的那段配置、或者 <code>owner/repo</code> + 一行 token 粘进来，自动认服务商 / 属主 / 仓库 / 分支 / token。手机上可以直接读剪贴板。</div>'
    + '<textarea id="syncPasteBox" rows="3" placeholder="粘贴链接或配置…（也可以只粘仓库地址和 token）" style="width:100%;box-sizing:border-box;height:96px;max-height:240px;resize:vertical;font-family:ui-monospace,Consolas,monospace;font-size:12.5px"></textarea>'
    + '<div class="actions" style="margin-top:8px;flex-wrap:wrap">'
    + '<button class="btn primary" id="syncGuessGo">识别并填入</button>'
    + '<button class="btn" id="syncClip">从剪贴板读取</button>'
    + '<button class="btn" id="syncGuessTest">识别 + 测试连接</button>'
    + '</div><div class="small" id="syncGuessHint" style="margin-top:6px"></div></div>';
}
function renderSync() {
  $('view').innerHTML = '<h2 class="sec">云同步</h2>' + syncQuickCfgHtml() + syncCardHtml() + syncHelpHtml();
  syncPaintStatus();
  syncAuthBind();
  syncBind();
}
function syncPaintStatus() {
  const el = document.getElementById('syncStatusLine');
  if (el) el.innerHTML = syncStatusHtml();
  const box = document.getElementById('syncLogBox');
  if (box) box.innerHTML = SYNC_LOG.map(x => '<div>' + esc(x) + '</div>').join('');
  /* 「仓库被屏蔽」那张卡：同步/测试失败后要当场出现，不能等下次进这个页面才画 */
  const wrap = document.getElementById('syncBlockWrap');
  if (wrap) {
    const html = syncBlockedHtml() + syncAuthHtml();
    if (wrap.innerHTML !== html) { wrap.innerHTML = html; syncBlockBind(); syncAuthBind(); }
  }
}
function syncReadForm() {
  const v = id => { const el = $(id); return el ? el.value : null; };
  const pv = v('syncProvider'); if (pv) SYC.provider = pv;
  [['syncOwner', 'owner'], ['syncRepo', 'repo'], ['syncBranch', 'branch'], ['syncPath', 'path'], ['syncToken', 'token'], ['syncDevice', 'device']].forEach(p => {
    const x = v(p[0]); if (x != null) SYC[p[0] === 'syncToken' ? 'token' : p[1]] = x.trim();
  });
  if ($('syncAuto')) SYC.auto = !!$('syncAuto').checked;
  if ($('syncAutoMin')) {
    let m = parseFloat(String($('syncAutoMin').value).replace(/[^0-9.]/g, ''));
    if (!isFinite(m) || m < 0) m = 0;
    if (m > 120) m = 120;
    SYC.autoMin = Math.round(m * 10) / 10;
  }
  document.querySelectorAll('.syncScope').forEach(el => { SYC.scope[el.getAttribute('data-k')] = !!el.checked; });
  SYC.scope.ans = !!SYC.scope.ans;
  if (!SYC.branch) SYC.branch = syncP().branch;
  if (!SYC.path) SYC.path = 'sync/data.json';
  syncSave();
  if (window.SYNC) SYNC.cfg = SYC;
}
function syncBind() {
  ['syncOwner', 'syncRepo', 'syncBranch', 'syncPath', 'syncToken', 'syncDevice', 'syncAuto', 'syncAutoMin'].forEach(id => on(id, syncReadForm, 'change'));
  /* 换了仓库/账号，旧的「被屏蔽」提示就跟新配置无关了，先撤掉 */
  ['syncOwner', 'syncRepo'].forEach(id => on(id, () => {
    if (!SYC.blocked) return;
    if (SYC.blocked.owner !== SYC.owner || SYC.blocked.repo !== SYC.repo) { SYC.blocked = null; syncSave(); renderSync(); }
  }, 'change'));
  on('syncProvider', () => {
    const before = SYC.provider;
    syncReadForm();
    if (before !== SYC.provider) {
      const oldDef = (SYNC_PROVIDERS[before] || {}).branch;      /* 换服务商时顺手把「默认分支」也换掉 */
      if (!SYC.branch || SYC.branch === oldDef) SYC.branch = syncP().branch;
      syncSave();
      toast('已切到 ' + syncP().label + '　分支默认是 ' + syncP().branch + '，别忘了换 token');
      renderSync();
    }
  }, 'change');
  document.querySelectorAll('.syncScope').forEach(el => el.addEventListener('change', syncReadForm));
  syncBlockBind();
  on('syncTokShow', () => { const el = $('syncToken'); if (el) el.type = el.type === 'password' ? 'text' : 'password'; });
  const guessAndFill = (quiet) => {
    const box = $('syncPasteBox');
    const o = syncGuess(box ? box.value : '');
    if (!o) { toast('没认出来：贴「一键配置」链接、或 owner/repo + token 再试', 5000); return null; }
    syncApplyGuess(o);
    if (!quiet) toast('已填好：' + (SYC.owner || '?') + '/' + (SYC.repo || '?') + (SYC.token ? '　（token 也认到了）' : '　（还差 token，补一下）'), 4500);
    const hint = $('syncGuessHint');
    if (hint) hint.innerHTML = '已填入 <b>' + esc(syncSlug()) + '</b>' + (SYC.token ? '，token 已识别' : '，<b>token 还没认到</b>');
    return o;
  };
  on('syncGuessGo', () => { guessAndFill(false); });
  on('syncGuessTest', () => {
    const o = guessAndFill(true);
    if (!o) return;
    syncReadForm();
    toast('测试连接中…');
    setTimeout(() => syncTest(), 200);
  });
  on('syncClip', async () => {
    try {
      if (!navigator.clipboard || !navigator.clipboard.readText) throw new Error('这个浏览器不给读剪贴板');
      const t = await navigator.clipboard.readText();
      if (!t) { toast('剪贴板是空的'); return; }
      const box = $('syncPasteBox'); if (box) box.value = t;
      const o = syncGuess(t);
      if (!o) { toast('剪贴板里的内容不像是配置，已放在框里，你可以改一下', 4500); return; }
      syncApplyGuess(o);
      toast('已从剪贴板填好：' + (SYC.owner || '?') + '/' + (SYC.repo || '?'), 4500);
    } catch (e) {
      toast('读不了剪贴板（' + (e.message || '浏览器限制') + '）：长按上面的框，手动粘贴进来', 6000);
    }
  });
  try {
    if (navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText().then(t => {
        if (!t) return;
        const o = syncGuess(t);
        const box = $('syncPasteBox'), hint = $('syncGuessHint');
        if (!o || !box) return;
        if (!String(box.value || '').trim()) box.value = t;
        if (hint) hint.innerHTML = '剪贴板里有一份配置：<b>' + esc((o.owner || '?') + '/' + (o.repo || '?')) + '</b>，点「识别并填入」就行';
      }).catch(() => {});
    }
  } catch (e) {}
  on('syncTest', () => { syncReadForm(); syncTest(); });
  on('syncNow', () => { syncReadForm(); syncNow(false); });
  on('syncPull', () => { syncReadForm(); syncPullOnly(); });
  on('syncHardPullTags', () => { syncReadForm(); syncHardPullTags(); });
  on('syncPushOnly', () => { syncReadForm(); syncForcePush(); });
  on('syncCreateRepo', () => { syncReadForm(); syncCreateRepo(); });
  on('syncCopyUrl', () => {
    const t = document.createElement('textarea');
    t.value = location.origin + location.pathname; document.body.appendChild(t); t.select();
    try { document.execCommand('copy'); toast('网址已复制，发给手机就能打开'); } catch (e) { toast('复制失败，请手动选中'); }
    t.remove();
  });
  on('syncCopyCfg', () => {
    syncReadForm();
    if (!syncReady()) { toast('先把属主、仓库名、token 填完'); return; }
    const link = syncCfgLink();
    const t = document.createElement('textarea');
    t.value = link; document.body.appendChild(t); t.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    t.remove();
    toast(ok ? '配置链接已复制：发到手机点开，它会自己填好并同步' : '复制失败，链接是：' + link, ok ? 5000 : 8000);
  });
  on('syncWipe', () => {
    if (!confirm('断开云同步？\n\n会清掉这台设备上保存的 token（记录本身不动）。下次要用得重新填。')) return;
    try { localStorage.removeItem(SYNC_LS); } catch (e) {}
    SYC = readLS(SYNC_LS, null) || {};
    Object.keys(SYNC_DEF).forEach(k => { if (SYC[k] == null) SYC[k] = (SYNC_DEF[k] && typeof SYNC_DEF[k] === 'object') ? JSON.parse(JSON.stringify(SYNC_DEF[k])) : SYNC_DEF[k]; });
    SYC.scope = Object.assign({}, SYNC_DEF.scope, SYC.scope || {});
    syncLog('已断开，token 已从这台设备清除');
    toast('已断开云同步');
    syncSafeRender();
  });
}

/* ---------- 顶栏按钮 / 首页卡片 ---------- */
function syncTopBtn() {
  let btn = document.getElementById('btnGoSync');
  if (!btn) {
    btn = document.createElement('button');
    btn.className = 'btn tg'; btn.id = 'btnGoSync';
    const kb = document.getElementById('btnGoKb');
    if (kb && kb.parentNode) kb.parentNode.insertBefore(btn, kb.nextSibling);
    else document.querySelector('.top .row').appendChild(btn);
    btn.addEventListener('click', ev => {
      if (ev.shiftKey || ev.altKey) { go('#/sync'); return; }        /* Shift / Alt + 点 = 打开设置页 */
      if (!syncReady()) { go('#/sync'); toast('云同步还没配置：填一下服务商 / 属主 / 仓库 / 令牌'); return; }
      syncNow(false);                                                /* 点一下 = 立即同步（先拉后推） */
    });
    btn.addEventListener('contextmenu', ev => { ev.preventDefault(); go('#/sync'); });
  }
  /* 底栏其它入口都是「图标 + 文字」；同步也保持同样的结构（busy / 失败时换个字） */
  const syncLabel = SYNC_BUSY ? '同步中' : (SYC.lastErr ? '同步!' : '同步');
  btn.innerHTML = '<i class="bn-ic">⟳</i><span>' + syncLabel + '</span>';
  btn.title = (syncReady() ? ('云同步：' + syncSlug() + '（点一下 = 立即同步；Shift+点 或 右键 = 打开设置）　' + syncAgo(SYC.lastAt)) : '云同步：还没配置（点一下去填）')
    + (SYC.lastErr ? ('　上次失败：' + (SYC.lastErr.message || SYC.lastErr.status || '')) : '');
  btn.style.color = SYC.lastErr ? 'var(--bad)' : '';
  return btn;
}
function syncHomeCard() {
  const v = $('view');
  if (!v) return;
  let card = document.getElementById('syncHomeCard');
  if (card) card.remove();
  card = document.createElement('div');
  card.id = 'syncHomeCard';
  card.className = 'card';
  card.style.marginBottom = '12px';
  if (!syncReady()) {
    card.innerHTML = '<b>云同步</b> <span class="small muted">让手机和电脑共用一份刷题记录（可选，用 GitHub / 码云 私有仓库）</span>'
      + '<div class="actions" style="margin-top:8px"><button class="btn small" id="syncHomeGo">去配置</button></div>';
  } else {
    card.innerHTML = '<b>云同步</b> <span class="small muted">' + esc(syncSlug()) + '　' + esc(SYC.lastErr ? '上次失败：' + SYC.lastErr : '上次同步：' + syncAgo(SYC.lastAt)) + '</span>'
      + '<div class="actions" style="margin-top:8px"><button class="btn small" id="syncHomeNow">立即同步</button>'
      + '<button class="btn small" id="syncHomeGo">设置</button></div>';
  }
  v.insertBefore(card, v.firstChild);
  on('syncHomeGo', () => go('#/sync'));
  on('syncHomeNow', () => syncNow(false));
}
function syncAfterRender() {
  const name = (typeof route === 'function' ? route().name : 'home');
  const btn = syncTopBtn();
  /* 以前「同步」按钮在顶栏，答题时会被收起来（免得答题时手滑点到）。
     第二批 2.1 之后它搬进了底部统一导航，是那一条上的第七个常驻入口：
     再按页面显隐会让底部导航一会儿 6 个一会儿 7 个（宽度还会跳），所以一律常显。 */
  btn.style.display = '';
  if (name === 'home') { try { syncHomeCard(); } catch (e) {} }
}
/* ---------- 一键配置链接 ----------
   ?cfg=<base64url(JSON)> —— 手机上懒得手打时，把电脑这边生成好的链接发过去点开即可：
   自动填好服务商 / 属主 / 仓库 / 分支 / token，然后立刻「测试连接 + 立即同步」，并把地址栏里的
   参数清掉（免得留在历史记录里）。JSON 形如 {provider,owner,repo,branch,path,token} */
function syncCfgFromLink() {
  let raw = '';
  try { raw = new URLSearchParams(location.search).get('cfg') || ''; } catch (e) { return false; }
  if (!raw) return false;
  try {
    const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(escape(atob(b64 + '==='.slice((b64.length + 3) % 4))));
    const c = JSON.parse(json);
    if (!c || !c.owner || !c.repo || !c.token) { toast('链接里的云同步配置不完整'); return false; }
    SYC.provider = String(c.provider || 'gitee');
    SYC.owner = String(c.owner).trim();
    SYC.repo = String(c.repo).trim();
    SYC.branch = String(c.branch || syncP().branch).trim();
    SYC.path = String(c.path || SYC.path || 'sync/data.json');
    SYC.token = String(c.token).trim();
    SYC.lastErr = ''; SYC.lastSha = ''; SYC.lastAt = 0; SYC.partSha = {}; SYC.partHash = {}; SYC.coreHash = '';
    writeLS(SYNC_LS, SYC);
    try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) {}
    toast('已按链接填好云同步配置，正在测试连接…', 4000);
    setTimeout(async () => {
      const r = await syncTest();
      if (r && r.ok) { toast('连接成功，开始同步…', 3000); await syncNow(false); }
      else toast('配置已填好，但连接失败：' + ((r && r.err && r.err.message) || '看页面上的提示'), 6000);
    }, 600);
    return true;
  } catch (e) {
    toast('链接里的配置读不出来（' + (e.message || '格式不对') + '）');
    return false;
  }
}
/* 站点自己那套「导出配置 / 复制给手机」用的编码 */
function syncCfgLink() {
  const c = { provider: SYC.provider, owner: SYC.owner, repo: SYC.repo, branch: SYC.branch, path: SYC.path, token: SYC.token };
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(c)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return location.origin + location.pathname + '?cfg=' + b64 + '#/sync';
}
window.addEventListener('hashchange', syncAfterRender);
window.addEventListener('load', () => { try { syncAfterRender(); } catch (e) {} });
/* 每次 render() 之后都要补一次（render 会整个换掉 #view，首页卡片会被清掉） */
try {
  const _render = window.render;
  if (typeof _render === 'function' && !_render.__syncWrapped) {
    const wrapped = function () { const out = _render.apply(this, arguments); try { syncAfterRender(); } catch (e) {} return out; };
    wrapped.__syncWrapped = true;
    window.render = wrapped;
  }
} catch (e) {}
/* 设置面板里的「云同步（电脑 ↔ 手机）」按钮 */
try { on('goSync2', () => { if (typeof closeAll === 'function') closeAll(); go('#/sync'); }); } catch (e) {}
/* 删掉一个「自己导入的资料库」时记一笔账，别的设备同步时也跟着删（不然会被推回来） */
try {
  const _kbRemove = window.kbRemove;
  if (typeof _kbRemove === 'function' && !_kbRemove.__syncWrapped) {
    const wrapped = function (id) {
      const out = _kbRemove.apply(this, arguments);
      try { if (String(id).indexOf('file:') !== 0) syncKbDropAdd(id); } catch (e) {}
      return out;
    };
    wrapped.__syncWrapped = true;
    window.kbRemove = wrapped;
  }
} catch (e) {}
setTimeout(() => {
  let fromLink = false;
  try { fromLink = syncCfgFromLink(); } catch (e) {}
  if (fromLink) { try { go('#/sync'); renderSync(); } catch (e) {} }
  try { syncStart(); syncAfterRender(); } catch (e) {}
}, 800);

window.SYNC = {
  now: syncNow, pull: syncPullOnly, hardPullTags: syncHardPullTags, push: syncForcePush, test: syncTest,
  cfg: SYC, payload: syncPayload, fp: syncFp, device: syncDevice, render: renderSync,
  /* 诊断用：标签合并是按 bankId#qid 合，两台设备各自导入同一题库时 id 不同，
     这里把它俩的映射与合并单独暴露出来，方便在控制台里对着一份云端数据复现「为什么没合上」 */
  tagMap: syncTagBankMap, mergeCloud: syncMergeCloud,
  /* 调试/自测用 */ split: syncSplitData, splitBanks: syncSplitBanks, mergeParts: syncMergePartInto, pushRaw: syncPush, parse: syncParseCloud, readRaw: syncCloudRead
};
