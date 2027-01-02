'use strict';
/* =====================================================================
 * 视奏练习 —— 从入门到十级的自动生成钢琴谱
 * 结构：工具 → 乐理 → 节奏/和声素材 → 级别配置 → 生成器 → 渲染 → 音频 → 播放/跟随 → UI
 * ===================================================================== */
// 出错时把错误写在屏幕上（手机上看不到控制台），方便照着说给我听
const ERRSEEN = new Set();
function showErr(m) { m = String(m || '').slice(0, 160); if (!m || ERRSEEN.has(m)) return; ERRSEEN.add(m); try { toast('程序出错：' + m, true); } catch (e) { } }
window.addEventListener('error', (e) => showErr(e.message + (e.lineno ? ' @' + e.lineno : '')));
window.addEventListener('unhandledrejection', (e) => showErr(e.reason && (e.reason.message || e.reason)));
const VF = Vex.Flow;
const LETTERS = 'cdefgab';
const STEP = [0, 2, 4, 5, 7, 9, 11];
const mod = (n, m) => ((n % m) + m) % m;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const lerp = (a, b, t) => a + (b - a) * t;
const midiOf = (d, a) => 12 * (Math.floor(d / 7) + 1) + STEP[mod(d, 7)] + a;
const clone = (o) => JSON.parse(JSON.stringify(o));

/* ---------------- 随机数（可复现） ---------------- */
let _r = Math.random;
function seedRng(s) {
  let a = s >>> 0;
  _r = function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash(...xs) {
  let h = 2166136261 >>> 0;
  for (const x of xs) { h ^= x >>> 0; h = Math.imul(h, 16777619) >>> 0; h ^= h >>> 13; }
  return h >>> 0;
}
const rnd = () => _r();
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const chance = (p) => rnd() < p;
function wpick(items, ws) {
  let s = 0; for (const w of ws) s += w;
  if (s <= 0) return items[Math.floor(rnd() * items.length)];
  let x = rnd() * s;
  for (let i = 0; i < items.length; i++) { x -= ws[i]; if (x <= 0) return items[i]; }
  return items[items.length - 1];
}
function wpickObj(obj) { const ks = Object.keys(obj); return wpick(ks, ks.map((k) => obj[k])); }

/* ======================= 调性 ======================= */
const KEY_DEFS = {
  'C': [0, 0, 'M', 0], 'G': [4, 0, 'M', 1], 'D': [1, 0, 'M', 2], 'A': [5, 0, 'M', 3], 'E': [2, 0, 'M', 4],
  'B': [6, 0, 'M', 5], 'F#': [3, 1, 'M', 6], 'C#': [0, 1, 'M', 7], 'F': [3, 0, 'M', -1], 'Bb': [6, -1, 'M', -2],
  'Eb': [2, -1, 'M', -3], 'Ab': [5, -1, 'M', -4], 'Db': [1, -1, 'M', -5], 'Gb': [4, -1, 'M', -6], 'Cb': [0, -1, 'M', -7],
  'Am': [5, 0, 'm', 0], 'Em': [2, 0, 'm', 1], 'Bm': [6, 0, 'm', 2], 'F#m': [3, 1, 'm', 3], 'C#m': [0, 1, 'm', 4],
  'G#m': [4, 1, 'm', 5], 'D#m': [1, 1, 'm', 6], 'Dm': [1, 0, 'm', -1], 'Gm': [4, 0, 'm', -2], 'Cm': [0, 0, 'm', -3],
  'Fm': [3, 0, 'm', -4], 'Bbm': [6, -1, 'm', -5], 'Ebm': [2, -1, 'm', -6],
};
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6], FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3];
function keyCn(name) {
  const minor = name.endsWith('m');
  const body = minor ? name.slice(0, -1) : name;
  const acc = body.slice(1).replace('#', '♯').replace('b', '♭');
  return minor ? body[0].toLowerCase() + acc + ' 小调' : body[0] + acc + ' 大调';
}
function makeKey(name) {
  const [l, a, mode, f] = KEY_DEFS[name];
  const sig = [0, 0, 0, 0, 0, 0, 0];
  if (f > 0) for (let i = 0; i < f; i++) sig[SHARP_ORDER[i]] = 1;
  else for (let i = 0; i < -f; i++) sig[FLAT_ORDER[i]] = -1;
  return { name, l, a, mode, f, sig, t4: l + 28, cn: keyCn(name) };
}
const semiPc = (key, pc, chrom) => { const d = key.t4 + pc; return midiOf(d, key.sig[mod(d, 7)] + chrom); };

/* ======================= 和弦 ======================= */
const ROMAN_M = { I: [0, 'M'], ii: [1, 'm'], iii: [2, 'm'], IV: [3, 'M'], V: [4, 'M'], V7: [4, '7'], vi: [5, 'm'], viio: [6, 'd'], iv: [3, 'm'], bVII: [6, 'M', -1], III: [2, 'M'] };
const ROMAN_m = { i: [0, 'm'], iio: [1, 'd'], III: [2, 'M'], iv: [3, 'm'], V: [4, 'M'], V7: [4, '7'], VI: [5, 'M'], VII: [6, 'M'], viio: [6, 'd', 1] };
function makeChord(key, rootPc, q, rootChrom, sym) {
  const pcs = [rootPc, rootPc + 2, rootPc + 4];
  if (q === '7') pcs.push(rootPc + 6);
  const want = { M: [0, 4, 7], m: [0, 3, 7], d: [0, 3, 6], '7': [0, 4, 7, 10] }[q];
  const rootS = semiPc(key, rootPc, rootChrom);
  const tones = pcs.map((pc, i) => {
    let chrom = i === 0 ? rootChrom : 0;
    if (i > 0) {
      const cur = mod(semiPc(key, pc, 0) - rootS, 12);
      chrom = want[i] - cur; if (chrom > 6) chrom -= 12; if (chrom < -6) chrom += 12;
    }
    return { pc: mod(pc, 7), chrom };
  });
  return { key, root: mod(rootPc, 7), q, tones, sym };
}
function chordFromSym(key, sym) {
  if (sym.startsWith('V/')) { const t = chordFromSym(key, sym.slice(2)); return makeChord(key, t.root + 4, '7', 0, sym); }
  const tbl = key.mode === 'M' ? ROMAN_M : ROMAN_m;
  const [r, q, rc] = tbl[sym];
  return makeChord(key, r, q, rc || 0, sym);
}
const isCT = (ch, pc) => ch.tones.some((t) => t.pc === pc);
// 给音级找升降：和弦音用和弦里的变化；非和弦音避免增二度
function resolveChrom(pc, ch) {
  pc = mod(pc, 7);
  for (const t of ch.tones) if (t.pc === pc) return t.chrom;
  const key = ch.key; let c = 0;
  const up = ch.tones.find((t) => t.pc === mod(pc + 1, 7));
  if (up && mod(semiPc(key, pc + 1, up.chrom) - semiPc(key, pc, 0), 12) === 3) c = 1;
  const dn = ch.tones.find((t) => t.pc === mod(pc - 1, 7));
  if (c === 0 && dn && mod(semiPc(key, pc, 0) - semiPc(key, pc - 1, dn.chrom), 12) === 3) c = -1;
  return c;
}

/* ======================= 拍号与节奏素材 ======================= */
const TS = {
  '4/4': { name: '4/4', n: 4, d: 4, len: 96, beat: 24, strong: [0, 48], comp: false, split: [48, 48] },
  '3/4': { name: '3/4', n: 3, d: 4, len: 72, beat: 24, strong: [0], comp: false, split: [48, 24] },
  '2/4': { name: '2/4', n: 2, d: 4, len: 48, beat: 24, strong: [0], comp: false, split: [24, 24] },
  '6/8': { name: '6/8', n: 6, d: 8, len: 72, beat: 36, strong: [0, 36], comp: true, split: [36, 36] },
  '12/8': { name: '12/8', n: 12, d: 8, len: 144, beat: 36, strong: [0, 72], comp: true, split: [72, 72] },
};
const TOK = { w: 96, hd: 72, h: 48, qd: 36, q: 24, '8d': 18, '8': 12, '16': 6, t: 8 };
const rep = (t, n) => Array(n).fill(t).join(' ');
const S16 = (n) => rep('16', n);
// 每个拍号 8 个难度层（0 最简单）
const RHY = {
  '4/4': [
    ['w', 'h h', 'q q h', 'h q q', 'q q q q'],
    ['hd q', 'q hd', 'q h q', 'q q q q', 'h h', 'q q h'],
    ['8 8 q h', 'q 8 8 q q', '8 8 8 8 h', 'q q 8 8 q', '8 8 q 8 8 q', 'q q q 8 8', 'rq q q q', 'q q h'],
    ['qd 8 h', 'qd 8 q q', 'q qd 8 q', 'qd 8 qd 8', 'h qd 8', 'q rq q q', '8 8 qd 8 q', 'q q qd 8'],
    ['16 16 16 16 q h', 'q 16 16 16 16 h', '8 16 16 q q q', '8 q 8 h', 'q 8 q 8 q', '8d 16 q h', '8d 16 8d 16 h', '16 16 8 q q q', 'q 8 8 16 16 16 16 q'],
    ['t t t q h', 'q t t t h', 't t t t t t h', 't t t q t t t q', 'q t t t q q', '8 8 t t t q q'],
    [S16(8) + ' h', S16(4) + ' q ' + S16(4) + ' q', '8d 16 8d 16 q q', '8 16 16 8 16 16 q q', '16 16 16 16 8 8 16 16 16 16 q', '8 8 16 16 16 16 8 8 q', 'r8 8 16 16 16 16 q q'],
    [S16(16), rep('t', 12), '16 16 16 16 t t t 16 16 16 16 q', '8 16 16 16 16 8 16 16 16 16 8 8', '16 16 8 16 16 8 16 16 16 16 q', 't t t 16 16 16 16 t t t q', S16(12) + ' q'],
  ],
  '3/4': [
    ['hd', 'h q', 'q q q', 'q h'],
    ['q q q', 'h q', 'hd', 'q h'],
    ['8 8 q q', 'q 8 8 q', 'q q 8 8', '8 8 8 8 q', 'rq q q'],
    ['qd 8 q', 'h 8 8', 'q qd 8', 'qd 8 8 8'],
    ['16 16 16 16 q q', 'q 16 16 16 16 q', '8d 16 q q', '8 q 8 q', '8 16 16 q q', 'q 8 16 16 q'],
    ['t t t q q', 'q t t t q', 't t t t t t q', 'q q t t t'],
    [S16(8) + ' q', '8d 16 8d 16 q', '16 16 16 16 8 8 q', '8 16 16 8 16 16 q'],
    [S16(12), rep('t', 9), '16 16 16 16 t t t 16 16 16 16', 'q ' + S16(8)],
  ],
  '2/4': [
    ['h', 'q q'],
    ['q q', 'h'],
    ['8 8 q', 'q 8 8', '8 8 8 8'],
    ['qd 8', 'q rq', '8 q 8'],
    ['16 16 16 16 q', 'q 16 16 16 16', '8 16 16 8 8', '8d 16 q', '8 16 16 q'],
    ['t t t q', 'q t t t', 't t t t t t', 't t t 8 8'],
    [S16(8), '8 16 16 16 16 8', '8d 16 8d 16', '16 16 8 16 16 8'],
    ['16 16 16 16 t t t', 't t t 16 16 16 16', '8 16 16 t t t', S16(8)],
  ],
  '6/8': [
    ['hd', 'qd qd'],
    ['q 8 qd', 'qd q 8', 'qd qd', 'q 8 q 8'],
    ['8 8 8 qd', 'qd 8 8 8', '8 8 8 8 8 8', 'q 8 8 8 8'],
    ['8 8 8 q 8', 'qd r8 8 8', 'q 8 8 q', '8 q qd'],
    ['8d 16 8 qd', '16 16 16 16 8 qd', 'qd 16 16 16 16 8', '8 16 16 8 qd', '8d 16 8 8d 16 8'],
    ['16 16 8 8 16 16 8 8', '8d 16 8 16 16 16 16 8', '8 8 8 16 16 16 16 8'],
    [S16(6) + ' qd', 'qd ' + S16(6), '8 16 16 16 16 8 8 8', '16 16 16 16 8 16 16 16 16 8'],
    [S16(12), '8d 16 8 ' + S16(6), S16(4) + ' 8 ' + S16(6)],
  ],
};
// 乐句结尾（半终止/中间终止）用：最后一个音较长
const CAD = {
  '4/4': [['w', 0], ['h h', 0], ['q q h', 0], ['8 8 q h', 2], ['qd 8 h', 3], ['16 16 16 16 q h', 4], ['t t t q h', 5], ['16 16 16 16 8 8 h', 6]],
  '3/4': [['hd', 0], ['q h', 0], ['8 8 h', 2], ['16 16 16 16 h', 4], ['t t t h', 5]],
  '2/4': [['h', 0], ['q q', 0], ['8 8 q', 2], ['16 16 16 16 q', 4], ['t t t q', 5]],
  '6/8': [['hd', 0], ['qd qd', 0], ['q 8 qd', 1], ['8 8 8 qd', 2], ['16 16 16 16 8 qd', 4]],
};
const FINAL = { '4/4': ['w', 'h h', 'q q h'], '3/4': ['hd', 'q h'], '2/4': ['h', '8 8 q'], '6/8': ['hd', 'qd qd', '8 8 8 qd'] };

function parseRhythm(str) {
  let pos = 0, tcount = 0, tid = 0; const out = [];
  for (let tok of str.trim().split(/\s+/)) {
    let rest = false;
    if (tok[0] === 'r') { rest = true; tok = tok.slice(1); }
    const dur = TOK[tok];
    if (!dur) throw new Error('bad token ' + tok);
    const e = { pos, dur, rest, notes: [] };
    if (tok === 't') { if (tcount % 3 === 0) tid++; e.tup = tid; tcount++; }
    out.push(e); pos += dur;
  }
  return { evs: out, len: pos };
}
function tierWeights(maxTier, p) {
  const ws = [];
  for (let t = 0; t <= maxTier; t++) {
    if (t < maxTier - 4) ws.push(0);
    else if (t === maxTier) ws.push(0.7 + 2.6 * p);
    else if (t === maxTier - 1) ws.push(1.6);
    else ws.push(0.7 / (maxTier - t));
  }
  return ws;
}
function pickRhythm(tsName, maxTier, p) {
  if (tsName === '12/8') return pickRhythm('6/8', maxTier, p) + ' ' + pickRhythm('6/8', maxTier, p);
  const tiers = RHY[tsName]; maxTier = Math.min(maxTier, tiers.length - 1);
  const t = wpick([...Array(maxTier + 1).keys()], tierWeights(maxTier, p));
  return pick(tiers[t]);
}
function pickCad(tsName, maxTier, p) {
  if (tsName === '12/8') return pickRhythm('6/8', maxTier, p) + ' ' + pickCad('6/8', maxTier, p);
  const pool = CAD[tsName].filter((c) => c[1] <= maxTier);
  return wpick(pool.map((c) => c[0]), pool.map((c) => 1 + (c[1] === maxTier ? 2 * p : 0) + c[1] * 0.3));
}
function pickFinal(tsName, maxTier, p) {
  if (tsName === '12/8') return pickRhythm('6/8', Math.min(maxTier, 3), p) + ' hd';
  return pick(FINAL[tsName]);
}

/* ======================= 和声进行素材 ======================= */
const ANT = {
  M: [['I I V V', 'I V I V', 'I I I V', 'I V7 I V'],
      ['I IV I V', 'I I IV V', 'I IV V V', 'I IV IV V'],
      ['I vi IV V', 'I vi ii V', 'I iii IV V', 'I ii V V', 'I IV ii V', 'I V vi V']],
  m: [['i i V V', 'i V i V', 'i i i V'],
      ['i iv i V', 'i i iv V', 'i iv V V'],
      ['i VI iv V', 'i iio V V', 'i VII VI V', 'i III iv V', 'i iv VI V']],
};
const CONTRAST = {
  M: [['V7 I V7 V', 'V7 V7 I V'], ['IV I IV V', 'IV IV I V', 'V I IV V', 'IV V I V'],
      ['vi IV ii V', 'vi iii IV V', 'IV I ii V', 'ii V I V', 'vi ii V V']],
  m: [['V i V V', 'V7 i i V'], ['iv i iv V', 'iv iv i V', 'V i iv V'],
      ['VI iv iio V', 'III VI iv V', 'VI VII III V', 'iv VII III V']],
};
const NEXT = {
  M: { I: ['vi', 'IV', 'V'], ii: ['V'], iii: ['vi', 'IV'], IV: ['V', 'ii', 'I'], V: ['V7'], V7: ['V7'], vi: ['ii', 'IV'], iv: ['V'] },
  m: { i: ['iv', 'VI', 'V'], iio: ['V'], III: ['VI', 'iv'], iv: ['V', 'iio', 'i'], V: ['V7'], V7: ['V7'], VI: ['iv', 'iio', 'VII'], VII: ['III'] },
};
const SEC_TARGET = { M: ['V', 'ii', 'vi', 'IV'], m: ['V', 'iv', 'VI'] };
function pickTier(arrs, tier) {
  const t = Math.min(tier, arrs.length - 1);
  const ws = [], items = [];
  for (let i = 0; i <= t; i++) for (const s of arrs[i]) { items.push(s); ws.push(i === t ? 3 : 1); }
  return wpick(items, ws).split(' ');
}

/* ======================= 级别配置 ======================= */
// 音域用绝对音级 d：C4 = 28（每升一个白键 +1）
const LEVELS = [
  { name: '入门', en: 'Beginner', desc: '中央C五指位置 · 全音符、二分音符、四分音符 · 先右手，再左手，再双手',
    keys: ['C'], newKeys: [], times: ['4/4'], tier: 0, chordTier: 0, tempo: [60, 72], rh: [28, 32], lh: [21, 25], maxLeap: 2,
    lhPat: { whole: 1 }, bars: 8, finger: true,
    exercises: [
      { tex: 'rh', rhythms: ['w', 'h h', 'h h'], maxLeap: 1, title: '右手 · 一步一步' },
      { tex: 'rh', rhythms: ['h h', 'q q h', 'h q q', 'q q q q'], title: '右手 · 四分音符' },
      { tex: 'lh', rhythms: ['w', 'h h', 'q q h', 'h q q'], maxLeap: 1, title: '左手 · 低音谱号' },
      { tex: 'alt', title: '双手轮流 · 一问一答' },
      { tex: 'both', title: '双手合奏 · 左手长音' },
      { tex: 'both', time: '3/4', title: '三拍子 · 圆舞曲的感觉' },
    ] },
  { name: '一级', en: 'Grade 1', desc: 'G、F 大调 · 3/4 拍 · 附点二分音符 · 三度跳进 · 左手根音与五度',
    keys: ['C', 'G', 'F'], newKeys: ['G', 'F'], times: ['4/4', '3/4'], tier: 1, chordTier: 1, tempo: [63, 80], rh: [28, 35], lh: [18, 25], maxLeap: 2,
    lhPat: { whole: 2, halfRoot: 2, block2: 1 }, bars: 8, finger: true },
  { name: '二级', en: 'Grade 2', desc: 'D 大调、a 小调 · 2/4 拍 · 八分音符 · 五度以内跳进 · 力度记号 · 左手四分音符伴奏',
    keys: ['C', 'G', 'F', 'D', 'Am'], newKeys: ['D', 'Am'], times: ['4/4', '3/4', '2/4'], tier: 2, chordTier: 1, tempo: [66, 84], rh: [28, 36], lh: [17, 25], maxLeap: 4,
    lhPat: { halfRoot: 2, block2: 2, quarters: 2, whole: 1 }, bars: 8, dyn: true, stacc: 0.15, finger: true },
  { name: '三级', en: 'Grade 3', desc: '降B 大调、e/d 小调 · 附点四分音符 · 休止符 · 跳音 · 分解和弦与圆舞曲伴奏 · 加线',
    keys: ['C', 'G', 'F', 'D', 'Bb', 'Am', 'Em', 'Dm'], newKeys: ['Bb', 'Em', 'Dm'], times: ['4/4', '3/4', '2/4'], tier: 3, chordTier: 2, tempo: [69, 92], rh: [27, 38], lh: [16, 26], maxLeap: 5,
    lhPat: { broken: 3, block3: 2, waltz: 2, quarters: 1, halfRoot: 1 }, bars: 8, dyn: true, stacc: 0.25 },
  { name: '四级', en: 'Grade 4', desc: 'A/降E 大调、b/g 小调 · 6/8 拍 · 十六分音符 · 切分音 · 阿尔贝蒂低音 · 右手双音 · 临时变音记号',
    keys: ['C', 'G', 'F', 'D', 'Bb', 'A', 'Eb', 'Am', 'Em', 'Dm', 'Bm', 'Gm'], newKeys: ['A', 'Eb', 'Bm', 'Gm'], times: ['4/4', '3/4', '2/4', '6/8'], newTimes: ['6/8'], tier: 4, chordTier: 2, tempo: [72, 96], rh: [27, 39], lh: [15, 27], maxLeap: 7,
    lhPat: { alberti: 3, broken: 2, waltz: 2, block3: 1, quarters: 1 }, bars: 8, dyn: true, stacc: 0.25, chrom: 0.06, tex: { thirds: 0.15 } },
  { name: '五级', en: 'Grade 5', desc: 'E/降A 大调、升f/c 小调 · 三连音 · 八度跳进 · 八度低音 · 一小节两个和弦 · 旋律在左手',
    keys: ['G', 'F', 'D', 'Bb', 'A', 'Eb', 'E', 'Ab', 'Em', 'Dm', 'Bm', 'Gm', 'F#m', 'Cm'], newKeys: ['E', 'Ab', 'F#m', 'Cm'], times: ['4/4', '3/4', '2/4', '6/8'], tier: 5, chordTier: 2, tempo: [72, 100], rh: [26, 40], lh: [14, 27], maxLeap: 7,
    lhPat: { alberti: 3, broken: 2, waltz: 2, octaves: 2, block3: 1 }, bars: 8, dyn: true, stacc: 0.25, chrom: 0.1, split: 0.15, swap: 0.15, tex: { thirds: 0.2 } },
  { name: '六级', en: 'Grade 6', desc: 'B/降D 大调、升c/f 小调 · 连续十六分音符 · 右手和弦 · 大跨度琶音 · 跨步低音 · 重音',
    keys: ['D', 'Bb', 'A', 'Eb', 'E', 'Ab', 'B', 'Db', 'Bm', 'Gm', 'F#m', 'Cm', 'C#m', 'Fm'], newKeys: ['B', 'Db', 'C#m', 'Fm'], times: ['4/4', '3/4', '2/4', '6/8'], tier: 6, chordTier: 2, tempo: [76, 104], rh: [26, 42], lh: [13, 28], maxLeap: 7,
    lhPat: { arp8: 3, alberti: 2, stride: 2, waltz: 1, octaves: 2, triplet: 1 }, bars: 8, dyn: true, stacc: 0.2, accent: true, chrom: 0.14, split: 0.25, swap: 0.2, tex: { thirds: 0.22, chordal: 0.12 }, chordNotes: 2 },
  { name: '七级', en: 'Grade 7', desc: '升F/降G 大调、升g/降b 小调 · 副属和弦 · 十六分音符琶音伴奏 · 复调式低音线条',
    keys: ['A', 'Eb', 'E', 'Ab', 'B', 'Db', 'F#', 'Gb', 'F#m', 'Cm', 'C#m', 'Fm', 'G#m', 'Bbm'], newKeys: ['F#', 'Gb', 'G#m', 'Bbm'], times: ['4/4', '3/4', '2/4', '6/8'], tier: 6, chordTier: 2, tempo: [76, 108], rh: [26, 43], lh: [12, 28], maxLeap: 7,
    lhPat: { arp16: 1.5, arp8: 2, alberti: 2, bassLine: 2, stride: 1.5, brokenOct: 1, triplet: 1, waltz: 1 }, bars: 8, dyn: true, stacc: 0.2, accent: true, chrom: 0.18, split: 0.35, sec: 0.2, swap: 0.25, tex: { thirds: 0.2, chordal: 0.2 }, chordNotes: 2 },
  { name: '八级', en: 'Grade 8', desc: '全部调号（升C、降C 大调、升d/降e 小调）· 12/8 拍 · 八度旋律 · 十六分阿尔贝蒂 · 密集变化音',
    keys: Object.keys(KEY_DEFS), newKeys: ['C#', 'Cb', 'D#m', 'Ebm'], times: ['4/4', '3/4', '2/4', '6/8', '12/8'], newTimes: ['12/8'], tier: 7, chordTier: 2, tempo: [72, 126], rh: [25, 44], lh: [11, 28], maxLeap: 7,
    lhPat: { arp16: 1.5, alberti16: 1.2, bassLine: 2, stride: 1.5, brokenOct: 1, arp8: 1.5, triplet: 1, octaves: 1, alberti: 1 }, bars: 8, dyn: true, stacc: 0.2, accent: true, chrom: 0.22, split: 0.45, sec: 0.35, swap: 0.3, tex: { thirds: 0.2, chordal: 0.25, octaves: 0.12 }, chordNotes: 2 },
  { name: '九级', en: 'Grade 9', desc: '多升降号调为主 · 借用和弦 · 四音和弦 · 三对二节奏 · 极宽音域',
    keys: Object.keys(KEY_DEFS), newKeys: [], heavyKeys: true, times: ['4/4', '3/4', '2/4', '6/8', '12/8'], tier: 7, chordTier: 2, tempo: [76, 132], rh: [25, 45], lh: [10, 29], maxLeap: 7,
    lhPat: { arp16: 1.5, alberti16: 1.2, bassLine: 2, stride: 1.5, brokenOct: 1.2, triplet: 1.5, arp8: 1, octaves: 1 }, bars: 8, dyn: true, stacc: 0.2, accent: true, chrom: 0.27, split: 0.5, sec: 0.45, borrow: 0.3, swap: 0.3, tex: { thirds: 0.2, chordal: 0.28, octaves: 0.18 }, chordNotes: 3 },
  { name: '十级', en: 'Grade 10', desc: '综合：全部调号 · 复杂节奏 · 双手快速经过句 · 厚重和弦与八度 · 高密度变化音',
    keys: Object.keys(KEY_DEFS), newKeys: [], heavyKeys: true, times: ['4/4', '3/4', '2/4', '6/8', '12/8'], tier: 7, chordTier: 2, tempo: [80, 138], rh: [24, 46], lh: [9, 29], maxLeap: 7,
    lhPat: { arp16: 1.8, alberti16: 1.2, bassLine: 2, stride: 1.5, brokenOct: 1.5, triplet: 1.5, octaves: 1.2, arp8: 1 }, bars: 8, dyn: true, stacc: 0.2, accent: true, chrom: 0.3, split: 0.55, sec: 0.55, borrow: 0.35, swap: 0.35, tex: { thirds: 0.2, chordal: 0.3, octaves: 0.22 }, chordNotes: 3 },
];
const EX_PER_LEVEL = 198;
function exCount(li) { const L = LEVELS[li]; return L && L.segs ? L.segs.length : EX_PER_LEVEL; }   // 曲子视奏级的首数由曲子长度定
const PASS_PCT = 100;   // “自动接下一首”：这一首的正确率要达到它（每个音都弹对）、并且没有错键才进下一首，否则重弹这一首
const ONSET_RATE = [0.9, 1.2, 1.5, 1.9, 2.3, 2.7, 3.1, 3.5, 4.0, 4.5, 5.1];   // 各级目标：每秒起音数
const BUSY = { arp16: 2, alberti16: 2, brokenOct: 1, alberti: 1, broken: 1, arp8: 1, triplet: 1, bassLine: 1 };
const COMPAT = { triplet: ['4/4', '3/4', '2/4'], arp16: ['4/4', '3/4', '2/4', '6/8'], alberti16: ['4/4', '3/4', '2/4', '6/8'] };

/* ======================= 伴奏音型 ======================= */
function tonesIn(ch, lo, hi, triad) {
  const pcs = (triad ? ch.tones.slice(0, 3) : ch.tones).map((t) => t.pc);
  const out = [];
  for (let d = lo; d <= hi; d++) if (pcs.includes(mod(d, 7))) out.push(d);
  return out;
}
function rootNear(ch, target, lo, hi) {
  let best = null;
  for (let d = lo; d <= hi; d++) if (mod(d, 7) === ch.root && (best === null || Math.abs(d - target) < Math.abs(best - target))) best = d;
  return best === null ? lo + mod(ch.root - lo, 7) : best;
}
function closeTriad(ch, lo, hi, prev, center) {
  const ts = tonesIn(ch, lo - 4, hi + 3, true);
  let best = null, bs = 1e9;
  for (let i = 0; i + 2 < ts.length; i++) {
    const v = [ts[i], ts[i + 1], ts[i + 2]];
    if (v[2] - v[0] > 5) continue;
    const out = Math.max(0, lo - v[0]) + Math.max(0, v[2] - hi);   // 超出音域的惩罚
    const s = prev ? Math.abs(v[0] - prev[0]) + Math.abs(v[1] - prev[1]) + Math.abs(v[2] - prev[2]) : Math.abs((v[0] + v[2]) / 2 - center);
    const sc = s + out * 4 + rnd() * 0.6;
    if (sc < bs) { bs = sc; best = v; }
  }
  if (!best) { const r = rootNear(ch, center, lo - 4, hi); best = [r, r + 2, r + 4]; }
  return best;
}
// 和弦的三个音怎么排：离“本位”（主和弦原位）最近的那个转位；属七和弦省掉五音（根音、三音、七音）
function chordVoice(ch, home) {
  const pcs = (ch.q === '7' ? [ch.tones[0], ch.tones[1], ch.tones[3]] : ch.tones.slice(0, 3)).map((t) => t.pc);
  const ts = []; for (let d = home[0] - 5; d <= home[2] + 5; d++) if (pcs.includes(mod(d, 7))) ts.push(d);
  let best = null, bs = 1e9;
  for (let i = 0; i + 2 < ts.length; i++) {
    const v = [ts[i], ts[i + 1], ts[i + 2]];
    if (v[2] - v[0] > 5) continue;
    const s = Math.abs(v[0] - home[0]) + Math.abs(v[1] - home[1]) + Math.abs(v[2] - home[2]);
    if (s < bs) { bs = s; best = v; }
  }
  return best || home.slice();
}
function chordName(ch) {
  const key = ch.key, d = key.t4 + ch.root, a = key.sig[mod(d, 7)] + ch.tones[0].chrom;
  return 'CDEFGAB'[mod(d, 7)] + (a > 0 ? '♯' : a < 0 ? '♭' : '') + ({ M: '', m: 'm', '7': '7', d: 'dim' }[ch.q] || '');
}
const mkNotes = (degs, ch) => [...new Set(degs)].sort((a, b) => a - b).map((d) => ({ deg: d, chrom: resolveChrom(d, ch) }));
const NOTATABLE = new Set([96, 72, 48, 36, 24, 18, 12, 6]);
function splitDur(len) { if (NOTATABLE.has(len)) return [len]; return [...splitDur(len / 2), ...splitDur(len / 2)]; }
function bounce(i, m) { if (m <= 1) return 0; const per = 2 * (m - 1); const k = i % per; return k < m ? k : per - k; }

// 一个和弦片段（span）里的伴奏
function accSpan(pat, span, ts, reg, st) {
  const ch = span.ch, out = [], L = span.len, P = span.start;
  const lo = reg[0], hi = reg[1];
  const pushE = (pos, dur, degs, extra) => out.push(Object.assign({ pos: P + pos, dur, rest: false, notes: mkNotes(degs.filter((d) => d >= lo - 4 && d <= hi + 3), ch) }, extra || {}));
  const floor = Math.max(lo - 1, 12 - st.t4);           // 低于 A1 的八度不用
  const bassRoot = (need) => {
    const top = Math.max(lo, hi - need);
    const pref = clamp((need >= 7 ? 17 : 19) - st.t4, lo, top);   // F2 / A2 附近
    const tgt = st.prevBass == null ? pref : st.prevBass * 0.6 + pref * 0.4;
    const r = rootNear(ch, tgt, lo, top);
    st.prevBass = r; return r;
  };
  const lowOct = (r) => (r - 7 >= floor ? [r - 7, r] : [r, r + 7]);
  const halves = () => {
    if (ts.comp) return L === 144 ? [36, 36, 36, 36] : L === 72 ? [36, 36] : [L];
    return L === 96 ? [48, 48] : L === 72 ? [48, 24] : L === 48 ? [24, 24] : [L];
  };
  const fifthOf = (r) => (r + 4 <= hi ? r + 4 : r - 3);
  const sub = (n) => { const a = []; for (let p = 0; p < L; p += n) a.push(p); return a; };
  const beats = sub(ts.beat);
  switch (pat) {
    case 'whole': { const r = bassRoot(0); let p = 0; for (const d of splitDur(L)) { pushE(p, d, [r]); p += d; } break; }
    case 'final': {
      const r = bassRoot(7); const lvl = st.level;
      const degs = lvl <= 1 ? [r] : lvl <= 4 ? [r, r + 4] : lowOct(r);
      let p = 0; for (const d of splitDur(L)) { pushE(p, d, degs); p += d; } break;
    }
    case 'halfRoot': case 'block2': case 'block3': {
      const r = bassRoot(pat === 'block3' ? 0 : 4);
      let p = 0; const hs = halves();
      hs.forEach((d, i) => {
        if (pat === 'halfRoot') pushE(p, d, [i % 2 === 0 ? r : fifthOf(r)]);
        else if (pat === 'block2') pushE(p, d, [r, r + 4]);
        else { const v = closeTriad(ch, lo + 2, hi, st.prevTri, hi - 3); st.prevTri = v; pushE(p, d, v); }
        p += d;
      });
      break;
    }
    case 'quarters': {
      const r = bassRoot(7); const seq = [r, r + 4, r + 7, r + 4].filter((d) => d <= hi);
      beats.forEach((b, i) => pushE(b, ts.beat, [seq[i % seq.length]]));
      break;
    }
    case 'broken': case 'arp8': case 'arp16': case 'triplet': case 'brokenOct': {
      const s = pat === 'arp16' ? 6 : pat === 'triplet' ? 8 : 12;
      const need = pat === 'arp16' ? 11 : pat === 'broken' ? 7 : 9;
      const r = bassRoot(need);
      let tones;
      if (pat === 'brokenOct') tones = [r, r + 7];
      else if (pat === 'broken') tones = ts.comp ? [r, r + 4, r + 7, r + 9] : [r, r + 4, r + 7];
      else if (pat === 'arp16') tones = [r, r + 4, r + 7, r + 9, r + 11, r + 14];
      else tones = [r, r + 4, r + 7, r + 9];
      tones = tones.filter((d) => d <= hi + 1);
      const pos = sub(s);
      pos.forEach((q, i) => {
        let idx;
        if (pat === 'brokenOct') idx = i % 2;
        else if (pat === 'broken' && !ts.comp) idx = [0, 1, 2, 1][i % 4];
        else idx = bounce(i, tones.length);
        const e = { tup: undefined };
        if (pat === 'triplet') e.tup = (st.tup = (st.tup || 0) + (i % 3 === 0 ? 1 : 0));
        pushE(q, s, [tones[Math.min(idx, tones.length - 1)]], pat === 'triplet' ? { tup: st.tup } : null);
      });
      break;
    }
    case 'alberti': case 'alberti16': {
      const aLo = clamp(17 - st.t4, lo, hi - 5), aHi = clamp(27 - st.t4, aLo + 5, hi);   // F2–B3 之间
      const v = closeTriad(ch, aLo, aHi, st.prevTri, 22 - st.t4); st.prevTri = v;
      const s = pat === 'alberti16' ? 6 : 12;
      const seq = ts.comp ? [0, 2, 1] : [0, 2, 1, 2];
      sub(s).forEach((q, i) => pushE(q, s, [v[seq[i % seq.length]]]));
      break;
    }
    case 'waltz': case 'stride': {
      const r = bassRoot(pat === 'stride' ? 7 : 4);
      const v = closeTriad(ch, r + 2, hi, st.prevTri, hi - 2); st.prevTri = v;
      const up = st.level >= 5 ? v : v.slice(1);
      const bass = pat === 'stride' ? lowOct(r) : [r];
      if (ts.comp) {
        beats.forEach((b) => { pushE(b, 12, bass); pushE(b + 12, 12, up); pushE(b + 24, 12, up); });
      } else {
        beats.forEach((b, i) => {
          const gi = (P + b) / ts.beat;
          if (ts.n === 3) pushE(b, 24, gi % 3 === 0 ? bass : up);
          else pushE(b, 24, gi % 2 === 0 ? (gi % 4 === 2 && pat === 'waltz' ? [fifthOf(r)] : bass) : up);
        });
      }
      break;
    }
    case 'octaves': {
      const r = bassRoot(7); const f = r - 3 >= lo ? r - 3 : r + 4;
      beats.forEach((b, i) => { const x = i % 2 === 0 ? r : f; pushE(b, ts.beat, x + 7 <= hi + 1 ? [x, x + 7] : [x - 7, x]); });
      break;
    }
    // 基础和弦级：三个音的柱式和弦，手基本不挪位置（I 原位，IV、V7 用最近的转位）
    case 'chord': case 'chord2': case 'chordBeat': case 'chordBroken': case 'chordWaltz': {
      const v = chordVoice(ch, st.home);
      const n0 = out.length;
      if (pat === 'chord') { let p = 0; for (const d of splitDur(L)) { pushE(p, d, v); p += d; } }
      else if (pat === 'chord2') { let p = 0; for (const d of halves()) { pushE(p, d, v); p += d; } }
      else if (pat === 'chordBeat') beats.forEach((b) => pushE(b, ts.beat, v));
      else if (pat === 'chordBroken') beats.forEach((b, i) => pushE(b, ts.beat, [v[ts.n === 3 ? i % 3 : [0, 1, 2, 1][i % 4]]]));
      else beats.forEach((b) => { const gi = (P + b) / ts.beat; pushE(b, ts.beat, (ts.n === 3 ? gi % 3 === 0 : gi % 2 === 0) ? [v[0]] : [v[1], v[2]]); });
      if (out[n0]) out[n0].chordName = chordName(ch);
      break;
    }
    default: { const r = bassRoot(0); let p = 0; for (const d of splitDur(L)) { pushE(p, d, [r]); p += d; } }
  }
  return out;
}

/* ======================= 旋律线条生成 ======================= */
function chordAt(bar, pos) { let c = bar.spans[0]; for (const s of bar.spans) if (s.start <= pos) c = s; return c.ch; }
function noteSemi(key, deg, chrom) { const d = key.t4 + deg; return midiOf(d, key.sig[mod(d, 7)] + chrom); }

// 在 bars 中的 hand 声部（节奏已就绪）填入音高
function fillLine(piece, barIdxs, hand, range, opt) {
  const key = piece.key, ts = piece.ts;
  const [lo, hi] = range;
  const total = barIdxs.length * ts.len;
  const s0 = 0.25 + 0.3 * rnd(), pk = 0.75 + 0.25 * rnd(), xp = 0.35 + 0.4 * rnd();
  const e1 = opt.cad === 'PAC' ? 0.15 + 0.3 * rnd() : 0.35 + 0.3 * rnd();
  const shape = (x) => (x < xp ? s0 + (pk - s0) * (x / xp) : pk + (e1 - pk) * ((x - xp) / (1 - xp)));
  const sig = opt.bass ? 3.5 : Math.max(2.2, (hi - lo) / 3.2);
  let prev = opt.prev ?? null, prevChrom = 0, lastInt = 0, prevNCT = false;
  // 末音位置
  let lastBi = -1, lastEi = -1;
  barIdxs.forEach((b, bi) => { const evs = piece.bars[b][hand] || []; evs.forEach((e, ei) => { if (!e.rest) { lastBi = bi; lastEi = ei; } }); });
  barIdxs.forEach((b, bi) => {
    const bar = piece.bars[b];
    if (bar.copyOf != null && !opt.bass) {
      bar[hand] = clone(piece.bars[bar.copyOf][hand]);
      const ns = bar[hand].filter((e) => !e.rest);
      if (ns.length) { const l = ns[ns.length - 1].notes[0]; prev = l.deg; prevChrom = l.chrom; lastInt = 0; prevNCT = false; }
      return;
    }
    const evs = bar[hand];
    evs.forEach((ev, ei) => {
      if (ev.rest) return;
      const ch = chordAt(bar, ev.pos);
      const x = (bi * ts.len + ev.pos) / total;
      const target = opt.bass ? (lo + hi) / 2 - 1 : lo + (hi - lo) * shape(x);
      const strong = ts.strong.includes(ev.pos);
      const onBeat = ev.pos % ts.beat === 0;
      const isLast = bi === lastBi && ei === lastEi && !opt.bass;
      const isPen = !opt.bass && opt.cad === 'PAC' && bi === lastBi && (() => { const r = evs.slice(ei + 1).filter((e) => !e.rest); return r.length === 1; })();
      const fast = ev.dur <= 8;
      let allowPcs = null;
      if (isLast) allowPcs = opt.cad === 'PAC' ? [0] : [4, 6, 1];
      if (opt.bass && ev.pos === 0) allowPcs = [ch.root];
      const cands = [], ws = [];
      const maxLeap = opt.maxLeap;
      for (let d = lo; d <= hi; d++) {
        const pc = mod(d, 7);
        if (allowPcs && !allowPcs.includes(pc)) continue;
        const ct = isCT(ch, pc);
        const chrom = resolveChrom(pc, ch);
        let w;
        if (prev === null) {
          w = ct ? 3 : 0.05;
          if (opt.startTonic && pc === 0) w *= 3;
          w *= Math.exp(-((d - target) ** 2) / (2 * 2.5 * 2.5));
        } else {
          const iv = d - prev, ai = Math.abs(iv), dir = Math.sign(iv);
          if (ai > maxLeap && !allowPcs) continue;
          w = ai === 0 ? (ev.dur >= 24 ? 0.55 : 0.18) : ai === 1 ? 4 : ai === 2 ? 2.2 : ai === 3 ? 0.9 : ai === 4 ? 0.6 : ai === 5 ? 0.3 : ai === 7 ? 0.35 : 0.15;
          if (ai > maxLeap) w *= 0.02;
          if (fast || ev.dur <= 6) { if (ai === 1) w *= 1.8; if (ai >= 3) w *= 0.3; if (ai === 0) w *= 0.3; }
          if (strong) w *= ct ? 2.6 : 0.05;
          else if (onBeat) w *= ct ? 1.8 : 0.3;
          else if (!ct && ai !== 1) w *= 0.12;
          if (prevNCT && ai !== 1) w *= 0.12;
          if (lastInt && dir === Math.sign(lastInt) && ai === 1) w *= (ev.dur <= 6 ? 2.4 : 1.25);
          if (Math.abs(lastInt) >= 3) { if (dir === Math.sign(lastInt)) w *= 0.25; else if (ai <= 2) w *= 2; }
          const semi = Math.abs(noteSemi(key, d, chrom) - noteSemi(key, prev, prevChrom));
          if ((ai > 1 && semi === 6) || (ai === 1 && semi === 3) || (ai === 2 && semi === 5) || (ai === 3 && semi === 4)) w *= 0.04;
          w *= Math.exp(-((d - target) ** 2) / (2 * sig * sig));
          if (isPen && (pc === 1 || pc === 6)) w *= 3;
          if (isLast && ai <= 2) w *= 3;
        }
        cands.push({ d, chrom, ct }); ws.push(w);
      }
      let c;
      if (!cands.length) {
        // 退路：取范围内离前音最近的合法音
        let best = null;
        for (let d = lo; d <= hi; d++) { const pc = mod(d, 7); if (allowPcs && !allowPcs.includes(pc)) continue; if (best === null || Math.abs(d - (prev ?? target)) < Math.abs(best - (prev ?? target))) best = d; }
        if (best === null) best = Math.round(target);
        c = { d: best, chrom: resolveChrom(best, ch), ct: isCT(ch, mod(best, 7)) };
      } else c = wpick(cands, ws);
      ev.notes = [{ deg: c.d, chrom: c.chrom }];
      ev.nct = !c.ct;
      if (prev !== null) lastInt = c.d - prev;
      prev = c.d; prevChrom = c.chrom; prevNCT = !c.ct && !strong;
    });
  });
  return prev;
}

/* ======================= 乐曲生成 ======================= */
// 超过重升/重降时改用等音拼写
function respell(d, a) {
  const midi = midiOf(d, a);
  if (Math.abs(a) <= 2) return { d, a, midi };
  const d2 = d + Math.sign(a);
  return { d: d2, a: midi - midiOf(d2, 0), midi };
}
function levelOf(li) { return LEVELS[li + 3]; }   // 谱曲用的级别编号从“入门”= 0 算起；LEVELS[0] 是节奏级、LEVELS[1] 是基础和弦级、LEVELS[2] 是感受和弦进行
function pickKeyFor(L, p, li) {
  const ws = L.keys.map((k) => {
    const f = Math.abs(KEY_DEFS[k][3]);
    let w = L.newKeys.includes(k) ? 1 + 4 * p : 1;
    if (L.heavyKeys) w = 0.3 + Math.pow(f, li >= 10 ? 1.8 : 1.4) * (0.6 + p);
    return w;
  });
  return wpick(L.keys, ws);
}
function pickTimeFor(L, p, ei) {
  const base = { '4/4': 3, '3/4': 2, '2/4': 1.1, '6/8': 2, '12/8': 1.2 };
  const ws = L.times.map((t) => base[t] * ((L.newTimes || []).includes(t) ? 1 + 2 * p : 1));
  return wpick(L.times, ws);
}
function compatPattern(pat, ts) { return !COMPAT[pat] || COMPAT[pat].includes(ts); }
function pickPattern(L, tsName, avoid) {
  const o = {};
  for (const [k, w] of Object.entries(L.lhPat)) if (compatPattern(k, tsName) && k !== avoid) o[k] = w;
  if (!Object.keys(o).length) return 'halfRoot';
  return wpickObj(o);
}

function genExercise(li, ei, seed, forceBars, CL) {   // CL：基础和弦级传进来的配置（见 genChords）
  seedRng(CL ? hash(seed, 9002, ei * 37 + 3) : hash(seed, li * 101 + 7, ei * 37 + 3));
  const L = CL || levelOf(li);
  const ov = CL ? CL.ov : (L.exercises && L.exercises[Math.floor(ei * L.exercises.length / EX_PER_LEVEL)]) || {};
  const p = CL ? CL.p : ei / (EX_PER_LEVEL - 1);
  const keyName = ov.key || pickKeyFor(L, p, li);
  const key = makeKey(keyName);
  const tsName = ov.time || (ei === 0 && li > 0 ? L.times[0] : pickTimeFor(L, p, ei));
  const ts = TS[tsName];
  const nBars = forceBars || L.bars;
  const PL = nBars <= 8 ? nBars / 2 : 4;   // 乐句长度（小节）
  const tex = ov.tex || 'both';
  const maxLeap = ov.maxLeap ?? L.maxLeap;
  const piece = { li, ei, key, ts, tex, bars: [], level: L, p };

  /* ---- 1. 和声计划 ---- */
  const mode = key.mode;
  const ant = pickTier(ANT[mode], L.chordTier);
  const contrast = pickTier(CONTRAST[mode], L.chordTier);
  const types = nBars <= 8 ? ['ant', 'cons'] : nBars === 12 ? ['ant', 'contrast', 'cons'] : ['ant', 'cons', 'contrast', 'cons'];
  const tonic = mode === 'M' ? 'I' : 'i';
  // 后半句把旋律交给左手（同样的和声，换一只手唱）
  const swapCons = !!L.swap && tex === 'both' && chance(L.swap);
  const dom = chance(0.5) ? 'V7' : 'V';
  const prog = L.progs ? pick(L.progs).split(' ') : null;   // 基础和弦级：8 小节的和弦进行直接给定
  types.forEach((type, k) => {
    let syms, copy = [null, null, null, null];
    if (prog) {
      const a = prog.slice(0, 4), c = prog.slice(4);
      if (type === 'ant') syms = PL === 4 ? a : PL === 3 ? [a[0], a[1], a[3]] : [a[0], a[3]];
      else { syms = PL === 4 ? c : PL === 3 ? [c[0], c[2], c[3]] : [c[2], c[3]]; if (PL === 4) copy = [a[0] === c[0] ? 0 : null, a[1] === c[1] ? 1 : null, null, null]; }
    } else if (type === 'ant') syms = PL === 4 ? ant.slice() : PL === 3 ? [ant[0], pick([ant[1], ant[2]]), ant[3]] : [ant[0], ant[3]];
    else if (type === 'cons') {
      syms = PL === 4 ? [ant[0], ant[1], dom, tonic] : PL === 3 ? [ant[0], dom, tonic] : [dom, tonic];
      if (!swapCons) copy = PL === 4 ? [0, 1, null, null] : PL === 3 ? [0, null, null] : copy;
    } else syms = contrast.slice();
    for (let i = 0; i < PL; i++) {
      piece.bars.push({ len: ts.len, phrase: k, type, idx: i, copyOf: copy[i], cad: i === PL - 1 ? (type === 'cons' ? 'PAC' : 'HC') : null,
        spans: [{ start: 0, len: ts.len, sym: syms[i] }] });
    }
  });
  const split = L.split || 0, sec = L.sec || 0, borrow = L.borrow || 0;
  piece.bars.forEach((bar) => {
    if (bar.copyOf != null) return;
    const s = bar.spans[0];
    if (borrow && mode === 'M' && s.sym === 'IV' && chance(borrow)) s.sym = 'iv';
    if (!split) return;
    if (bar.type === 'cons' && bar.idx === PL - 2 && bar.idx > 0 && chance(split + 0.15)) {
      bar.spans = [{ start: 0, len: ts.split[0], sym: pick(mode === 'M' ? ['IV', 'ii'] : ['iv', 'iio']) }, { start: ts.split[0], len: ts.split[1], sym: s.sym }];
    } else if (bar.idx > 0 && bar.idx < PL - 1 && chance(split)) {
      const nx = NEXT[mode][s.sym];
      if (nx) bar.spans = [{ start: 0, len: ts.split[0], sym: s.sym }, { start: ts.split[0], len: ts.split[1], sym: pick(nx) }];
    }
  });
  if (sec) {
    for (let k = 0; k < types.length; k++) {
      const spans = [];
      piece.bars.forEach((b) => { if (b.phrase === k) b.spans.forEach((s) => spans.push({ s, b })); });
      for (let i = spans.length - 1; i >= 1; i--) {
        const tgt = spans[i].s.sym, prv = spans[i - 1];
        if (!SEC_TARGET[mode].includes(tgt) || prv.b.copyOf != null || prv.s.sym === tgt) continue;
        if (!chance(sec)) continue;
        if (prv.b.idx === 0 && prv.s.start === 0 && prv.b.spans.length === 1) {
          prv.b.spans = [{ start: 0, len: ts.split[0], sym: prv.s.sym }, { start: ts.split[0], len: ts.split[1], sym: 'V/' + tgt }];
        } else if (!(prv.b.idx === 0 && prv.s.start === 0)) prv.s.sym = 'V/' + tgt;
        else continue;
        break;
      }
    }
  }
  piece.bars.forEach((bar) => { if (bar.copyOf != null) bar.spans = clone(piece.bars[bar.copyOf].spans); });
  piece.bars.forEach((bar) => bar.spans.forEach((s) => { s.ch = chordFromSym(key, s.sym); }));

  /* ---- 2. 织体与伴奏音型 ---- */
  let pattern = pickPattern(L, tsName);
  const phraseInfo = types.map((type, k) => ({ type, melHand: 'rh', pattern, rhTex: 'single', rhPat: null }));
  phraseInfo.forEach((ph) => {
    const swapHere = ph.type === 'contrast' ? (L.swap && chance(L.swap)) : (ph.type === 'cons' && swapCons);
    if (ph.type === 'contrast' && li >= 4 && chance(0.4)) ph.pattern = pickPattern(L, tsName, pattern);
    if (swapHere) { ph.melHand = 'lh'; ph.rhPat = pick(ts.comp ? ['block3', 'alberti', 'waltz'] : ['block3', 'alberti', 'waltz', 'broken']); }
    if (L.tex && ph.melHand === 'rh') {
      const o = { single: 1 };
      for (const [k, v] of Object.entries(L.tex)) o[k] = v * 3;
      ph.rhTex = wpickObj(o);
    }
  });

  /* ---- 3. 节奏 ---- */
  const rhR = L.rh.map((d) => d - key.t4), lhR = L.lh.map((d) => d - key.t4);
  const fullRest = () => [{ pos: 0, dur: ts.len, rest: true, full: true, notes: [] }];
  types.forEach((type, k) => {
    const ph = phraseInfo[k];
    const busy = ph.melHand === 'rh' ? (BUSY[ph.pattern] || 0) : 1;
    const maxT = clamp(L.tier - (li >= 8 ? Math.max(0, busy - 1) : busy), 0, 7);
    const mA = ov.rhythms ? pick(ov.rhythms) : pickRhythm(tsName, maxT, p);
    const mB = ov.rhythms ? pick(ov.rhythms) : pickRhythm(tsName, maxT, p);
    piece.bars.forEach((bar, bi) => {
      if (bar.phrase !== k) return;
      let r;
      if (bar.copyOf != null) r = null;
      else if (bar.idx === PL - 1) r = bi === piece.bars.length - 1 ? (ov.rhythms ? pick(ov.rhythms.filter((x) => !/^q q q q$/.test(x))) || 'w' : pickFinal(tsName, maxT, p))
        : (ov.rhythms ? pick(ov.rhythms) : pickCad(tsName, maxT, p));
      else if (bar.idx === 0) r = mA;
      else if (bar.idx === 1) r = mB;
      else r = chance(0.5) ? mA : (ov.rhythms ? pick(ov.rhythms) : pickRhythm(tsName, maxT, p));
      bar.mel = r ? parseRhythm(r).evs : null;
    });
  });

  /* ---- 4. 旋律 ---- */
  let prevRH = null;
  types.forEach((type, k) => {
    const ph = phraseInfo[k];
    const idxs = piece.bars.map((b, i) => i).filter((i) => piece.bars[i].phrase === k);
    let range = ph.melHand === 'rh' ? rhR : [lhR[0] + 3, Math.min(lhR[1] + 1, 28 - key.t4 + 1)];
    if (tex === 'lh') range = lhR;
    idxs.forEach((i) => { const b = piece.bars[i]; b.melHand = (tex === 'lh') ? 'lh' : ph.melHand; b.m = b.mel ? b.mel : null; });
    // 先把节奏放进临时声部 m
    idxs.forEach((i) => { const b = piece.bars[i]; if (b.copyOf == null) b.m = clone(b.mel); });
    const last = fillLine(piece, idxs, 'm', range, { maxLeap, cad: piece.bars[idxs[idxs.length - 1]].cad, prev: ph.melHand === 'rh' ? prevRH : null, startTonic: li <= 1 });
    if (ph.melHand === 'rh') prevRH = last;
  });

  /* ---- 5. 分配声部 + 伴奏 ---- */
  const st = { level: li, t4: key.t4, home: L.home }, stR = { level: li, t4: key.t4 };
  piece.bars.forEach((bar, bi) => {
    const ph = phraseInfo[bar.phrase];
    const isFinal = bi === piece.bars.length - 1;
    const mel = bar.m;
    if (tex === 'rh') { bar.rh = mel; bar.lh = fullRest(); return; }
    if (tex === 'lh') { bar.lh = mel; bar.rh = fullRest(); return; }
    if (tex === 'alt') {
      const lhTurn = Math.floor(bi / 2) % 2 === 1;
      if (lhTurn) { bar.lh = clone(mel); bar.lh.forEach((e) => e.notes.forEach((n) => { n.deg -= 7; })); bar.rh = fullRest(); }
      else { bar.rh = mel; bar.lh = fullRest(); }
      return;
    }
    if (bar.melHand === 'lh') {
      bar.lh = mel;
      const reg = [rhR[0] + 2, Math.min(rhR[1] - 2, rhR[0] + 11)];
      bar.rh = [];
      for (const s of bar.spans) bar.rh.push(...accSpan(isFinal ? 'final' : ph.rhPat, s, ts, reg, stR));
    } else {
      bar.rh = mel;
      bar.lh = [];
      const pat = isFinal ? (CL ? 'chord' : 'final') : ph.pattern;
      if (pat === 'bassLine') {
        let r = '';
        for (let b = 0; b < ts.len; b += ts.beat) r += (ts.comp ? (chance(0.45) ? '8 8 8 ' : 'qd ') : (chance(li >= 8 ? 0.5 : 0.3) ? '8 8 ' : 'q ')) ;
        bar.lh = parseRhythm(r).evs;
      } else for (const s of bar.spans) bar.lh.push(...accSpan(pat, s, ts, lhR, st));
    }
  });
  // 低音线条（复调）——用旋律生成器填写
  phraseInfo.forEach((ph, k) => {
    if (ph.pattern !== 'bassLine' || ph.melHand !== 'rh' || tex !== 'both') return;
    const idxs = piece.bars.map((b, i) => i).filter((i) => piece.bars[i].phrase === k && i !== piece.bars.length - 1);
    fillLine(piece, idxs, 'lh', [lhR[0], lhR[0] + 9], { maxLeap: 4, bass: true });
  });

  /* ---- 6. 半音化装饰（经过音/辅助音） ---- */
  const chromP = L.chrom || 0;
  if (chromP) {
    const seq = [];
    piece.bars.forEach((bar, bi) => { const h = bar.melHand || 'rh'; bar[h].forEach((e) => { if (!e.rest) seq.push({ bar, bi, e, h }); }); });
    for (let i = 1; i + 1 < seq.length; i++) {
      const A = seq[i - 1].e.notes[0], B = seq[i].e.notes[0], C = seq[i + 1].e.notes[0];
      const { bar, e } = seq[i];
      if (ts.strong.includes(e.pos) || !e.nct || !chance(chromP)) continue;
      const sA = noteSemi(key, A.deg, A.chrom), sB = noteSemi(key, B.deg, B.chrom), sC = noteSemi(key, C.deg, C.chrom);
      let nc = null;
      if (A.deg === C.deg && B.deg === A.deg - 1 && sA - sB === 2) nc = B.chrom + 1;
      else if (A.deg === C.deg && B.deg === A.deg + 1 && sB - sA === 2 && chance(0.4)) nc = B.chrom - 1;
      else if (B.deg === C.deg - 1 && A.deg <= B.deg && sC - sB === 2 && (seq[i + 1].e.pos % ts.beat === 0)) nc = B.chrom + 1;
      if (nc === null) continue;
      if (Math.abs(key.sig[mod(key.t4 + B.deg, 7)] + nc) > (li >= 9 ? 2 : 1)) continue;
      // 与另一只手同时发声的同名音冲突则放弃
      const other = seq[i].h === 'rh' ? 'lh' : 'rh';
      const dB = key.t4 + B.deg;
      const clash = bar[other].some((o) => !o.rest && o.pos < e.pos + e.dur && o.pos + o.dur > e.pos && o.notes.some((n) => mod(key.t4 + n.deg, 7) === mod(dB, 7)));
      if (clash) continue;
      B.chrom = nc; e.chromatic = true;
    }
  }

  /* ---- 7. 右手织体：三六度、和弦、八度 ---- */
  piece.bars.forEach((bar) => {
    const ph = phraseInfo[bar.phrase];
    if (bar.melHand !== 'rh' || tex !== 'both' || ph.rhTex === 'single') return;
    const iv = ph.ivl ?? (ph.ivl = chance(0.6) ? 2 : 5);
    bar.rh.forEach((e) => {
      if (e.rest || e.chromatic || !e.notes.length) return;
      const m = e.notes[0].deg, ch = chordAt(bar, e.pos);
      const lowLim = rhR[0] - 2;
      let add = [];
      if (ph.rhTex === 'thirds') {
        if (e.dur >= 12 && chance(e.dur >= 24 ? 0.75 : 0.55)) add = [m - iv];
      } else if (ph.rhTex === 'chordal') {
        if (e.dur >= 24 && e.pos % ts.beat === 0 && !e.nct) {
          const below = tonesIn(ch, m - 7, m - 1, false).reverse();
          add = below.slice(0, L.chordNotes || 2);
        } else if (e.dur >= 12 && chance(0.4)) add = [m - iv];
      } else if (ph.rhTex === 'octaves') {
        if (e.dur >= 12) { add = [m - 7]; if (e.dur >= 24 && !e.nct && li >= 9) { const inner = tonesIn(ch, m - 6, m - 2, true); if (inner.length) add.push(pick(inner)); } }
      }
      add = add.filter((d) => d >= lowLim);
      for (const d of add) e.notes.push({ deg: d, chrom: resolveChrom(d, ch) });
    });
  });

  /* ---- 8. 转换为实际音高，并避免两手交叉 ---- */
  piece.bars.forEach((bar) => {
    for (const h of ['rh', 'lh']) for (const e of bar[h]) {
      const seen = new Set();
      e.notes = e.notes.filter((n) => { if (seen.has(n.deg)) return false; seen.add(n.deg); return true; })
        .map((n) => { const d = key.t4 + n.deg; const a = key.sig[mod(d, 7)] + n.chrom; return respell(d, a); })
        .sort((x, y) => x.d - y.d);
    }
    for (const h of ['rh', 'lh']) for (const e of bar[h]) if (!e.rest && !e.notes.length) e.rest = true;
    const accHand = bar.melHand === 'lh' ? 'rh' : 'lh';
    const melHand = accHand === 'rh' ? 'lh' : 'rh';
    for (const e of bar[accHand]) {
      if (e.rest) continue;
      const ov2 = bar[melHand].filter((o) => !o.rest && o.pos < e.pos + e.dur && o.pos + o.dur > e.pos);
      if (!ov2.length) continue;
      const shift = (n, k) => ({ d: n.d + 7 * k, a: n.a, midi: n.midi + 12 * k });
      const dedupe = (arr) => { const seen = new Set(); return arr.filter((n) => !seen.has(n.d) && seen.add(n.d)).sort((x, y) => x.d - y.d); };
      if (accHand === 'lh') {
        const lim = Math.min(...ov2.map((o) => o.notes[0].d));
        e.notes = dedupe(e.notes.map((n) => (n.d < lim ? n : n.d - 7 >= L.lh[0] - 3 ? shift(n, -1) : null)).filter((n) => n && n.d < lim));
      } else {
        const lim = Math.max(...ov2.map((o) => o.notes[o.notes.length - 1].d));
        e.notes = dedupe(e.notes.map((n) => (n.d > lim ? n : n.d + 7 <= L.rh[1] + 3 ? shift(n, 1) : null)).filter((n) => n && n.d > lim));
      }
      if (!e.notes.length) e.rest = true;
    }
  });

  /* ---- 9. 表情：力度、跳音、重音、指法 ---- */
  const dynSeq = { ant: ['mf', 'p', 'mp'], cons: ['mf', 'f', 'mp'], contrast: ['p', 'f', 'mp', 'mf'] };
  let lastDyn = null;
  piece.bars.forEach((bar, bi) => {
    const ph = phraseInfo[bar.phrase];
    if (L.dyn && bar.idx === 0) {
      let dy = pick(dynSeq[bar.type]); if (dy === lastDyn) dy = pick(dynSeq[bar.type]);
      if (dy !== lastDyn) { const first = bar.rh[0]; first.dyn = dy; lastDyn = dy; }
    }
    if (ph.stacc === undefined) ph.stacc = chance(L.stacc || 0);
    const mel = bar[bar.melHand || 'rh'];
    mel.forEach((e, i) => {
      if (e.rest) return;
      if (ph.stacc && (e.dur === 12 || e.dur === 24) && i < mel.length - 1 && !mel[i + 1].rest && chance(0.5)) e.art = 'a.';
      if (L.accent && !e.art && e.dur >= 24 && e.pos % ts.beat !== 0) e.art = 'a>';
      else if (L.accent && !e.art && ts.strong.includes(e.pos) && chance(0.06)) e.art = 'a>';
    });
  });
  if (L.finger) {
    for (const h of CL ? ['rh'] : ['rh', 'lh']) {
      const first = []; for (const b of piece.bars.slice(0, 2)) for (const e of b[h]) if (!e.rest) first.push(e);
      if (!first.length) continue;
      const ds = first.map((e) => e.notes[0].d), lo = Math.min(...ds), hi = Math.max(...ds);
      if (hi - lo > 4) continue;
      const e0 = first[0], d0 = e0.notes[0].d;
      e0.finger = String(h === 'rh' ? d0 - lo + 1 : hi - d0 + 1);
    }
  }

  /* ---- 10. 篇幅：保证两行能清楚地放下 ---- */
  // 估算每小节宽度（与 VexFlow 实测相近），一行逻辑宽度不超过 ~1650（1366 屏宽约 0.8 倍缩放）
  if (!forceBars) {
    let est = 0;
    piece.bars.forEach((b) => {
      const on = new Set(); let acc = 0;
      for (const h of ['rh', 'lh']) for (const e of b[h]) { if (!e.rest) { on.add(e.pos); acc += e.notes.filter((n) => n.a !== key.sig[mod(n.d, 7)]).length; } }
      est += (34 + 24 * on.size + 7 * acc) * 1.06 + 26;
    });
    est /= piece.bars.length;
    const budget = S.lineBudget || 1550;
    const per = 150 + 4 * est <= budget ? 4 : 150 + 3 * est <= budget ? 3 : 2;
    if (per < 4) return genExercise(li, ei, seed, per * 2, CL);
  }

  /* ---- 11. 速度与标题 ---- */
  // 以“每秒起音数”为难度目标来定速度：保证级别之间密度单调上升
  let onsets = 0;
  piece.bars.forEach((b) => { const on = new Set(); for (const h of ['rh', 'lh']) for (const e of b[h]) if (!e.rest) on.add(e.pos); onsets += on.size; });
  const perQuarter = onsets / (piece.bars.length * ts.len / 24);
  const nextBase = ONSET_RATE[li + 1] ?? ONSET_RATE[li] * 1.12;
  const target = lerp(ONSET_RATE[li], nextBase, clamp(p * 0.85 + (rnd() - 0.5) * 0.15, 0, 1));
  const bpm = clamp(target * 60 / Math.max(0.25, perQuarter), L.tempo[0] * 0.8, L.tempo[1]);
  piece.bpm = CL ? CL.bpm : Math.max(44, Math.round(bpm / 2) * 2);
  piece.title = ov.title || '';
  piece.texName = tex === 'both' ? ({ whole: '长音', halfRoot: '根音五度', block2: '双音', block3: '柱式和弦', quarters: '四分低音', broken: '分解和弦', alberti: '阿尔贝蒂', alberti16: '十六分阿尔贝蒂', waltz: '圆舞曲', stride: '跨步低音', octaves: '八度', brokenOct: '分解八度', arp8: '琶音', arp16: '十六分琶音', triplet: '三连音琶音', bassLine: '复调低音', chord: '柱式和弦', chord2: '柱式和弦 · 一小节两次', chordBeat: '柱式和弦 · 每拍一次', chordBroken: '分解和弦', chordWaltz: '低音加和弦' }[pattern] || '') : '';
  piece.swapped = phraseInfo.some((p2) => p2.melHand === 'lh');
  delete piece.level;
  piece.bars.forEach((b) => { delete b.m; delete b.mel; b.spans.forEach((s) => { s.chSym = s.sym; delete s.ch; }); });
  return piece;
}

/* ======================= 节奏级 =======================
 * 右手只弹 G4、左手只弹 C3，练的只有节奏。198 首分成 16 个阶段：先单手、再轮流、再双手；
 * 节奏型从全音符 / 二分 / 四分，到休止符、八分、附点、切分、十六分、三连音，最后两手节奏不同。
 * 每个阶段开头速度退回去一点，阶段内逐渐加快；整体由慢到快。 */
LEVELS.unshift({ name: '节奏', en: 'Rhythm', rhythm: true, desc: '右手只弹 G、左手只弹 C · 只练节奏：从全音符到十六分音符、三连音，从单手到两手不同节奏，由慢到快' });
const RHY_POOL = {
  '4/4': [
    ['w', 'h h', 'q q h', 'h q q', 'q q q q', 'hd q', 'q h q'],
    ['q rq q rq', 'h rq q', 'rq q q q', 'q q rq q', 'rh h', 'q rq h', 'rq q rq q'],
    ['8 8 q h', 'q 8 8 q q', '8 8 8 8 h', 'q q 8 8 q', '8 8 q 8 8 q', 'h 8 8 q', '8 8 8 8 8 8 q'],
    ['qd 8 h', 'qd 8 q q', 'q qd 8 q', 'qd 8 qd 8', 'h qd 8', 'qd 8 8 8 q'],
    ['8 q 8 h', '8 q 8 q q', 'q 8 q 8 q', 'r8 8 q h', 'r8 8 r8 8 h', '8 q q q 8', 'q r8 8 q q', '8 q 8 8 q 8'],
    ['16 16 16 16 q h', '8 16 16 q h', '16 16 8 q q q', 'q 16 16 16 16 8 8 q', '8 16 16 8 16 16 h', '16 16 16 16 16 16 16 16 h', 'q 8 16 16 q q'],
    ['t t t q h', 'q t t t h', 't t t t t t h', 'q q t t t q', 't t t 8 8 h', '8 8 t t t h'],
    ['8d 16 q h', '8d 16 8d 16 h', 'q 8d 16 q q', '16 8 16 q h', '8d 16 8 8 q q', '16 8 16 16 8 16 h'],
  ],
  '3/4': [
    ['hd', 'h q', 'q h', 'q q q'],
    ['q rq q', 'h rq', 'rq q q', 'q q rq'],
    ['8 8 q q', 'q 8 8 q', '8 8 8 8 q', 'h 8 8', 'q q 8 8'],
    ['qd 8 q', 'q qd 8', 'qd 8 8 8'],
    ['8 q 8 q', 'r8 8 q q', 'q 8 q 8', 'r8 8 r8 8 q'],
    ['16 16 16 16 q q', '8 16 16 q q', 'q 16 16 8 q', '16 16 16 16 8 8 q'],
    ['t t t q q', 'q t t t q', 't t t t t t q'],
    ['8d 16 q q', '8d 16 8d 16 q', 'q 8d 16 q'],
  ],
  '6/8': [
    ['hd', 'qd qd', 'q 8 qd', 'qd q 8', 'q 8 q 8'],
    ['qd rqd', 'q 8 rqd', 'rqd qd'],
    ['8 8 8 qd', 'qd 8 8 8', '8 8 8 8 8 8', '8 8 8 q 8', 'q 8 8 8 8'],
    ['8 q qd', '8 q 8 q', 'qd 8 q'],
    ['r8 8 8 qd', 'r8 8 8 r8 8 8', '8 r8 8 qd'],
    ['16 16 8 8 qd', '8 16 16 8 qd', '8 8 16 16 qd', '16 16 16 16 8 qd'],
  ],
};
const RHY_STEADY = { '4/4': ['w', 'h h', 'q q q q'], '3/4': ['hd', 'q q q'], '6/8': ['hd', 'qd qd'] };
const RHY_FINAL = { '4/4': ['w', 'h h', 'q q h'], '3/4': ['hd', 'q h'], '6/8': ['hd', 'qd qd'] };
// 阶段：tex = 哪只手弹（rh / lh / altbar 一小节一换 / split 一小节里前半右手后半左手 / uni 两手同节奏 /
//            steadyL 左手打稳定的拍、右手弹节奏 / steadyR 反过来 / indep 两手节奏不同）；tier = 新学的节奏型；old = 混进来的旧节奏型最高到哪一档
const RHY_STAGES = [
  { t: '右手 · 全音符、二分、四分', tex: ['rh'], time: '4/4', tier: 0, bpm: [56, 66] },
  { t: '左手 · 全音符、二分、四分', tex: ['lh'], time: '4/4', tier: 0, bpm: [56, 66] },
  { t: '两手轮流', tex: ['altbar', 'split'], time: '4/4', tier: 0, bpm: [60, 72] },
  { t: '两手一起 · 同样的节奏', tex: ['uni'], time: '4/4', tier: 0, bpm: [60, 72] },
  { t: '一只手打拍子，另一只手弹节奏', tex: ['steadyL', 'steadyR'], time: '4/4', tier: 0, bpm: [60, 76] },
  { t: '休止符', tex: ['rh', 'lh', 'altbar', 'uni', 'steadyL'], time: '4/4', tier: 1, bpm: [60, 76] },
  { t: '八分音符', tex: ['rh', 'lh', 'altbar', 'split'], time: '4/4', tier: 2, bpm: [56, 72] },
  { t: '八分音符 · 双手', tex: ['uni', 'steadyL', 'steadyR'], time: '4/4', tier: 2, bpm: [60, 80] },
  { t: '三拍子', tex: ['rh', 'lh', 'altbar', 'uni', 'steadyL', 'steadyR'], time: '3/4', tier: 2, old: 2, bpm: [66, 88] },
  { t: '附点四分音符', tex: ['rh', 'lh', 'altbar', 'steadyL', 'steadyR'], time: '4/4', tier: 3, bpm: [63, 84] },
  { t: '切分音与八分休止符', tex: ['rh', 'lh', 'altbar', 'steadyL', 'steadyR'], time: '4/4', tier: 4, bpm: [63, 88] },
  { t: '6/8 拍', tex: ['rh', 'lh', 'altbar', 'uni', 'steadyL', 'steadyR'], time: '6/8', tier: 4, old: 4, bpm: [72, 108] },
  { t: '十六分音符', tex: ['rh', 'lh', 'altbar', 'steadyL', 'steadyR'], time: '4/4', tier: 5, bpm: [54, 76] },
  { t: '三连音与附点八分', tex: ['rh', 'lh', 'altbar', 'steadyL', 'steadyR'], time: '4/4', tier: 7, newFrom: 6, bpm: [60, 84] },
  { t: '两手节奏不同', tex: ['indep'], time: '4/4', tier: 4, old: 4, bpm: [60, 88] },
  { t: '综合 · 快速', tex: ['indep', 'steadyL', 'steadyR', 'altbar', 'split'], time: ['4/4', '4/4', '3/4', '6/8'], tier: 7, old: 7, bpm: [80, 120] },
];
function genRhythm(ei, seed) {
  seedRng(hash(seed, 9001, ei * 37 + 3));
  const NS = RHY_STAGES.length;
  const si = Math.min(NS - 1, Math.floor(ei * NS / EX_PER_LEVEL));
  const first = Math.ceil(si * EX_PER_LEVEL / NS), nxt = Math.ceil((si + 1) * EX_PER_LEVEL / NS);
  const q = (ei - first) / Math.max(1, nxt - first - 1);   // 这个阶段里走到哪了（0–1）
  const St = RHY_STAGES[si];
  const tsName = Array.isArray(St.time) ? pick(St.time) : St.time;
  const ts = TS[tsName], key = makeKey('C');
  const pools = RHY_POOL[tsName], top = Math.min(St.tier, pools.length - 1);
  const newFrom = Math.min(St.newFrom ?? St.tier, top);
  // 阶段开头每个阶段的第一首用最简单的织体，后面在几种织体里轮换
  const tex = St.tex[ei === first ? 0 : Math.floor(rnd() * St.tex.length)];
  const R = respell(32, 0), Lh = respell(21, 0);
  const NB = 8;
  // 新节奏型的比例随阶段内进度从 35% 升到 65%，其余用学过的
  const pickPat = (maxTier = top) => {
    const useNew = St.old !== undefined ? false : chance(0.35 + 0.3 * q);
    const tier = useNew ? newFrom + Math.floor(rnd() * (Math.min(maxTier, top) - newFrom + 1)) : Math.floor(rnd() * (Math.min(maxTier, St.old ?? top) + 1));
    return pick(pools[clamp(tier, 0, pools.length - 1)]);
  };
  const pats = [];
  for (let i = 0; i < NB; i++) pats.push(i === NB - 1 ? pick(RHY_FINAL[tsName]) : i === 3 ? pick(pools[0]) : (i === 4 || i === 5) && chance(0.6) ? pats[i - 4] : pickPat());
  // 保证这一首里至少有一小节是这个阶段新学的节奏
  if (St.old === undefined && newFrom > 0 && !pats.some((x) => pools.slice(newFrom, top + 1).some((pl) => pl.includes(x)))) pats[1] = pick(pools[newFrom]);
  const evs = (str, n) => parseRhythm(str).evs.map((e) => (e.rest ? e : { ...e, notes: [{ ...n }] }));
  const fullRest = () => [{ pos: 0, dur: ts.len, rest: true, full: true, notes: [] }];
  const steady = pick(RHY_STEADY[tsName].slice(0, 1 + Math.round(q * (RHY_STEADY[tsName].length - 1))));
  const half = ts.split[0];
  const piece = { li: 0, ei, key, ts, tex: 'both', bars: [], p: ei / (EX_PER_LEVEL - 1) };
  pats.forEach((pat, i) => {
    let rh, lh;
    const last = i === NB - 1;
    if (tex === 'rh') { rh = evs(pat, R); lh = fullRest(); }
    else if (tex === 'lh') { lh = evs(pat, Lh); rh = fullRest(); }
    else if (tex === 'altbar') { if (i % 2 === 0) { rh = evs(pat, R); lh = fullRest(); } else { lh = evs(pat, Lh); rh = fullRest(); } if (last) { rh = evs(pat, R); lh = evs(pat, Lh); } }
    else if (tex === 'split') {
      // 一小节里前半右手、后半左手：只有正好能在小节中间断开的节奏才这样分
      const a = parseRhythm(pat).evs;
      if (!last && a.some((e) => e.pos === half) && !a.some((e) => e.tup && e.pos < half && e.pos + e.dur > half)) {
        const restOf = (len) => splitDur(len).map((d) => ({ dur: d, rest: true, notes: [] }));
        const mk = (mine, n) => { const out = []; let pos = 0; const add = (e) => { out.push({ ...e, pos }); pos += e.dur; };
          if (!mine(0)) restOf(half).forEach(add);
          a.filter((e) => mine(e.pos)).forEach((e) => add(e.rest ? e : { ...e, notes: [{ ...n }] }));
          if (!mine(half)) restOf(ts.len - half).forEach(add);
          return out; };
        rh = mk((p0) => p0 < half, R); lh = mk((p0) => p0 >= half, Lh);
      } else { rh = evs(pat, R); lh = last ? evs(pat, Lh) : fullRest(); }
    }
    else if (tex === 'uni') { rh = evs(pat, R); lh = evs(pat, Lh); }
    else if (tex === 'steadyL') { rh = evs(pat, R); lh = evs(last ? pat : steady, Lh); }
    else if (tex === 'steadyR') { lh = evs(pat, Lh); rh = evs(last ? pat : steady, R); }
    else { rh = evs(pat, R); lh = evs(last ? pat : pickPat(Math.max(0, top - 1)), Lh); }
    piece.bars.push({ len: ts.len, phrase: i < 4 ? 0 : 1, idx: i % 4, rh, lh, spans: [] });
  });
  const bpmQ = lerp(St.bpm[0], St.bpm[1], q);   // 表里写的是拍速；6/8 一拍是附点四分
  piece.bpm = Math.round((ts.comp ? bpmQ * 1.5 : bpmQ) / 2) * 2;
  piece.title = St.t;
  piece.texName = { rh: '右手', lh: '左手', altbar: '一小节一换手', split: '半小节一换手', uni: '两手同节奏', steadyL: '左手打拍子', steadyR: '右手打拍子', indep: '两手不同节奏' }[tex];
  piece.swapped = false;
  return piece;
}

/* ======================= 基础和弦级 =======================
 * 左手弹三个音的柱式和弦、右手弹旋律。198 首分 16 个阶段：先只有 C 和弦，再加 G7、F，
 * 然后换节奏（一小节两次、每拍一次）、换拍子、换调（G、F、a 小调…），最后是分解和弦和低音加和弦。
 * 和弦名（C、F、G7…）写在谱表上方。 */
LEVELS.splice(1, 0, { name: '基础和弦', en: 'Basic Chords', chords: true, desc: '左手弹和弦、右手弹旋律 · 从 C 和弦开始，加 G7、F，再到 G、F 大调和 a 小调 · 柱式和弦、分解和弦' });
const CHD_PROG = { M: {
  one: ['I I I I I I I I'],
  dom: ['I I V7 I I V7 V7 I', 'I V7 I V7 I I V7 I', 'I V7 V7 I I V7 V7 I', 'I I V7 V7 I V7 V7 I'],
  sub: ['I I IV I I IV IV I', 'I IV I I I IV I I', 'I IV IV I I I IV I'],
  full: ['I IV V7 I I IV V7 I', 'I I IV V7 I IV V7 I', 'I IV I V7 I IV V7 I', 'I V7 I IV I IV V7 I', 'I IV V7 V7 I IV V7 I', 'I I IV I V7 V7 I I'],
  ext: ['I vi IV V7 I vi V7 I', 'I vi ii V7 I ii V7 I', 'I IV ii V7 I vi V7 I', 'I ii V7 I vi IV V7 I', 'I vi IV V7 I IV V7 I'],
}, m: {} };
for (const [k, arr] of Object.entries(CHD_PROG.M)) CHD_PROG.m[k] = [...new Set(arr.map((s) => s.split(' ').map((x) => ({ I: 'i', IV: 'iv', V7: 'V7', vi: 'VI', ii: 'iv' }[x])).join(' ')))];
const CHD_R4 = ['w', 'h h', 'q q h', 'h q q'], CHD_R4B = ['h h', 'q q h', 'h q q', 'q q q q', 'hd q'], CHD_R3 = ['hd', 'h q', 'q h', 'q q q'];
const CHD_RB = { '4/4': CHD_R4B, '3/4': CHD_R3 };
const CHD_STAGES = [
  { t: 'C 和弦', keys: ['C'], times: ['4/4'], prog: ['one'], pats: ['chord'], rhy: { '4/4': CHD_R4 }, bpm: [60, 72] },
  { t: 'C 和弦与 G7 和弦', keys: ['C'], times: ['4/4'], prog: ['dom'], pats: ['chord'], rhy: CHD_RB, bpm: [60, 76] },
  { t: 'C 和弦与 F 和弦', keys: ['C'], times: ['4/4'], prog: ['sub'], pats: ['chord'], rhy: CHD_RB, bpm: [60, 76] },
  { t: 'C、F、G7 三个和弦', keys: ['C'], times: ['4/4'], prog: ['full'], pats: ['chord'], rhy: CHD_RB, bpm: [63, 80] },
  { t: '一小节弹两次和弦', keys: ['C'], times: ['4/4'], prog: ['full'], pats: ['chord2'], rhy: CHD_RB, bpm: [63, 80] },
  { t: '三拍子', keys: ['C'], times: ['3/4'], prog: ['full'], pats: ['chord'], rhy: CHD_RB, bpm: [72, 92] },
  { t: 'G 大调 · G、C、D7 和弦', keys: ['G'], times: ['4/4', '3/4'], prog: ['dom', 'full', 'full'], pats: ['chord', 'chord2'], rhy: CHD_RB, bpm: [63, 84] },
  { t: 'F 大调 · F、降B、C7 和弦', keys: ['F'], times: ['4/4', '3/4'], prog: ['dom', 'full', 'full'], pats: ['chord', 'chord2'], rhy: CHD_RB, bpm: [63, 84] },
  { t: 'a 小调 · Am、Dm、E7 和弦', keys: ['Am'], times: ['4/4', '3/4'], prog: ['dom', 'full', 'full'], pats: ['chord', 'chord2'], rhy: CHD_RB, bpm: [63, 84] },
  { t: '右手加八分音符', keys: ['C', 'G', 'F'], times: ['4/4'], prog: ['full'], pats: ['chord', 'chord2'], tier: 2, wide: true, bpm: [60, 80] },
  { t: '每拍弹一次和弦', keys: ['C', 'G', 'F', 'Am'], times: ['4/4', '3/4'], prog: ['full'], pats: ['chordBeat'], rhy: CHD_RB, wide: true, bpm: [66, 88] },
  { t: '加入 Am、Dm 这类副三和弦', keys: ['C', 'G', 'F'], times: ['4/4', '3/4'], prog: ['ext'], pats: ['chord', 'chord2'], tier: 2, wide: true, bpm: [66, 88] },
  { t: '一小节换两个和弦', keys: ['C', 'G', 'F', 'Am'], times: ['4/4'], prog: ['full'], pats: ['chord'], split: 0.6, tier: 2, wide: true, bpm: [63, 84] },
  { t: 'D 大调、d 小调、e 小调', keys: ['D', 'Dm', 'Em'], times: ['4/4', '3/4'], prog: ['full'], pats: ['chord', 'chord2', 'chordBeat'], tier: 2, wide: true, bpm: [66, 88] },
  { t: '分解和弦', keys: ['C', 'G', 'F', 'Am'], times: ['4/4', '3/4'], prog: ['full'], pats: ['chordBroken'], tier: 2, wide: true, bpm: [66, 92] },
  { t: '综合', keys: ['C', 'G', 'F', 'D', 'Am', 'Dm', 'Em'], times: ['4/4', '3/4'], prog: ['full', 'ext'], pats: ['chordWaltz', 'chord', 'chord2', 'chordBeat', 'chordBroken', 'chordWaltz'], split: 0.25, tier: 3, wide: true, bpm: [76, 104] },
];
function genChords(ei, seed) {
  seedRng(hash(seed, 9003, ei * 37 + 3));
  const NS = CHD_STAGES.length;
  const si = Math.min(NS - 1, Math.floor(ei * NS / EX_PER_LEVEL));
  const first = Math.ceil(si * EX_PER_LEVEL / NS), nxt = Math.ceil((si + 1) * EX_PER_LEVEL / NS);
  const q = (ei - first) / Math.max(1, nxt - first - 1);   // 这个阶段里走到哪了（0–1）
  const St = CHD_STAGES[si], f0 = ei === first;
  const keyName = f0 ? St.keys[0] : pick(St.keys), tsName = f0 ? St.times[0] : pick(St.times), pat = f0 ? St.pats[0] : pick(St.pats);
  const key = makeKey(keyName);
  // 左手“本位”：主和弦原位，根音在 A2–G3 之间；右手从它上方最近的主音起
  const root = [14, 21, 28].map((b) => b + key.l).find((d) => d >= 19 && d <= 25);
  const rhLo = [28, 35].map((b) => b + key.l).find((d) => d >= Math.max(28, root + 6));
  const CL = {
    keys: [keyName], newKeys: [], times: [tsName], tier: St.tier || 0, chordTier: 0, tempo: St.bpm,
    rh: St.wide ? [rhLo - 1, rhLo + 7] : [rhLo, rhLo + 4], lh: [root - 3, root + 7], maxLeap: St.wide ? 4 : 2,
    lhPat: { [pat]: 1 }, bars: 8, finger: true, split: St.split || 0,
    progs: CHD_PROG[key.mode][f0 ? St.prog[0] : pick(St.prog)], home: [root - key.t4, root - key.t4 + 2, root - key.t4 + 4],
    bpm: Math.round(lerp(St.bpm[0], St.bpm[1], q) / 2) * 2, p: q,
    ov: { key: keyName, time: tsName, tex: 'both', rhythms: St.rhy && St.rhy[tsName], title: St.t },
  };
  return genExercise(0, ei, seed, undefined, CL);
}

/* ======================= 感受和弦进行 =======================
 * 22 种常见的和弦进行，每种 9 首（一共 198 首）：同一个进行先用最简单的柱式和弦慢慢弹，再换音型、换调、换拍子，
 * 让耳朵记住的是“进行”本身而不是某一个调。每首标题写出级数（I、V、vi…），下面一行是这个进行通常被怎样形容。
 * 感受因人而异：这里写的是乐理书和流行音乐教学里常见的说法，不是标准答案。 */
LEVELS.splice(2, 0, { name: '感受和弦进行', en: 'Feel the Progressions', feel: true, desc: '22 种常见和弦进行，每种 9 首：先柱式和弦慢弹，再换音型、换调、换拍子 · 每首写出级数和通常的感受说法（感受因人而异，这里是常见说法，不是标准答案）' });
const FEEL_PROGS = [
  { n: '三个基本和弦', r: 'I – IV – V7 – I', p: 'I IV V7 I I IV V7 I', f: '最基本的“在家 → 出门 → 想回家 → 到家”。I 稳定，IV 像走出去、变开阔，V7 最紧张、最想回 I。明朗、完整、踏实，儿歌、民谣、圣诗里最常见。' },
  { n: '变格进行（阿门）', r: 'I – IV – I – IV', p: 'I IV I IV I IV I I', f: 'IV 回到 I 没有 V 那种紧张，像轻轻叹一口气再放下。通常形容为平和、宽厚、安宁；圣诗结尾唱“阿门”用的就是 IV → I。' },
  { n: '流行“万能”进行', r: 'I – V – vi – IV', p: 'I V vi IV I V vi IV', f: '流行歌里用得最多的四个和弦（《Let It Be》的主歌就是）。从明亮的 I 出发，中途在 vi 暗一下，又被 IV 托起来。通常形容为开阔、温暖、有希望、带一点感伤。' },
  { n: '50 年代进行', r: 'I – vi – IV – V7', p: 'I vi IV V7 I vi IV V7', f: '上世纪五六十年代情歌的招牌（《Stand by Me》）。通常形容为怀旧、甜蜜、单纯，像老电影里的舞会。最后的 V 把你推回开头，可以一直转下去。' },
  { n: '循环进行', r: 'I – vi – ii – V7', p: 'I vi ii V7 I vi ii V7', f: '和 50 年代进行只差一个和弦：IV 换成 ii。根音一路按五度往下落（vi → ii → V → I），听起来更顺、更“滚动”。通常形容为轻快、俏皮、有爵士味。' },
  { n: '五度圈回家', r: 'vi – ii – V7 – I', p: 'vi ii V7 I vi ii V7 I', f: '从小和弦出发，每一步根音都下落五度，最后落在 I。通常形容为顺理成章、一步步解开、终于放下——从忧愁走到明朗。' },
  { n: '二五一', r: 'ii – V7 – I', p: 'ii V7 I I ii V7 I I', f: '爵士里最核心的进行：准备（ii）→ 紧张（V）→ 解决（I）。通常形容为圆满、顺滑、“答案揭晓”。几乎所有爵士标准曲都由一串二五一组成。' },
  { n: '阻碍终止', r: 'I – IV – V7 – vi', p: 'I IV V7 vi I IV V7 I', f: '耳朵等着 V 回到 I，结果落到了 vi：像一句话没说完，或者门打开了却不是你以为的那间屋。通常形容为意外、失落、悬着。这里第一遍落在 vi，第二遍才真正回到 I，对比着听。' },
  { n: '温柔上行', r: 'I – iii – IV – V7', p: 'I iii IV V7 I iii IV V7', f: 'iii 和 I 有两个音相同，所以第一步变化很轻，像光线暗了一点点；然后 IV、V 一级一级往上走。通常形容为温柔、抒情、慢慢升起的期待。' },
  { n: '明亮推进', r: 'I – IV – vi – V', p: 'I IV vi V I IV vi V', f: '“万能进行”的同一组和弦换了顺序：先去 IV 打开，再到 vi 暗一下，最后停在 V 上等着重新开始。通常形容为明亮、向前、带一点不安定，近年流行歌里很常见。' },
  { n: '从 IV 开始', r: 'IV – I – V – vi', p: 'IV I V vi IV I V vi', f: '还是那四个和弦，但不从 I 开始、也不在 I 结束，所以一直“不落地”。通常形容为漂浮、开放、向往、没有说完。' },
  { n: '王道进行', r: 'IV – V – iii – vi', p: 'IV V iii vi IV V iii vi', f: '日本流行音乐里出现极多，所以叫“王道”。前两个大和弦往上推，却没有回到 I，而是落到小和弦 iii、vi。通常形容为甜里带苦、青春、明亮地感伤。' },
  { n: '卡农进行', r: 'I – V – vi – iii – IV – I – IV – V', p: 'I V vi iii IV I IV V', f: '出自帕赫贝尔的《卡农》。低音一步一步往下走，再绕回来。通常形容为温暖、庄重、绵延不断、有仪式感——所以婚礼上常用。' },
  { n: '降七级（摇滚味）', r: 'I – ♭VII – IV – I', p: 'I bVII IV I I bVII IV I', f: '♭VII 是调外的和弦（C 大调里的降 B）。没有 V 那种“必须回家”的拉力，听起来更松、更野。通常形容为豪放、洒脱、阳光里带点粗粝——《Hey Jude》结尾大合唱那一段就是。' },
  { n: '小下属', r: 'I – IV – iv – I', p: 'I IV iv I I IV iv I', f: 'IV 变成小和弦 iv（只降了一个音），像笑容里忽然闪过一点心酸。通常形容为怀旧、惆怅、甜蜜的叹息；老歌和电影配乐的结尾常用。' },
  { n: '大三级的冲击', r: 'I – III – IV – iv', p: 'I III IV iv I III IV iv', f: 'III 是调外的大和弦，第二个和弦一出来就“拧”了一下；后面 IV 再变成小的 iv。通常形容为挣扎、忧郁、渴望又自我怀疑——Radiohead 的《Creep》整首就是这四个和弦。' },
  { n: '小调的基本进行', m: 1, r: 'i – iv – V7 – i', p: 'i iv V7 i i iv V7 i', f: '和“三个基本和弦”是同一个骨架，换到小调：i、iv 都是小和弦，只有 V 是大的。通常形容为严肃、忧郁、古典、庄重。' },
  { n: '小调“史诗”进行', m: 1, r: 'i – VI – III – VII', p: 'i VI III VII i VI III VII', f: '和“万能进行”是同一组和弦，但从小和弦开始、以小调为家（大调里写作 vi – IV – I – V）。通常形容为悲壮、激昂、有史诗感，摇滚和影视配乐的副歌里很多。' },
  { n: '安达卢西亚终止', m: 1, r: 'i – VII – VI – V', p: 'i VII VI V i VII VI V', f: '低音一级一级往下走四个音，最后停在大和弦 V 上。西班牙弗拉门戈的招牌。通常形容为热烈、宿命、异域、带着紧张的骄傲。《Hit the Road Jack》也是这个进行。' },
  { n: '小调摇摆', m: 1, r: 'i – VII – VI – VII', p: 'i VII VI VII i VII VI VII', f: '只在三个相邻的和弦之间下去又上来，没有 V 的强烈拉力。通常形容为冷峻、坚定、一直在路上——《All Along the Watchtower》。' },
  { n: '小调的胜利', m: 1, r: 'i – VI – VII – i', p: 'i VI VII i i VI VII i', f: 'VI、VII 两个大和弦一级一级往上推，再落回小和弦 i。通常形容为英雄、壮阔、出征或凯旋，游戏和电影配乐里很常见。' },
  { n: '秋叶进行', m: 1, r: 'iv – VII – III – VI – ii° – V7 – i', p: 'iv VII III VI iio V7 i i', f: '根音一路按五度下落，先经过明亮的关系大调（III），再落回小调。出自爵士标准曲《秋叶》。通常形容为流动、优雅、秋天般的感伤。' },
];
// 每种进行的 9 首：[调（大调, 小调）, 拍子, 左手音型, 右手节奏档]
const FEEL_VARS = [
  ['C', 'Am', '4/4', 'chord', 0], ['C', 'Am', '4/4', 'chord2', 1], ['C', 'Am', '4/4', 'chordBroken', 1],
  ['G', 'Em', '4/4', 'chord', 1], ['F', 'Dm', '4/4', 'chordBeat', 1], ['C', 'Am', '3/4', 'chordWaltz', 1],
  ['D', 'Dm', '4/4', 'chordBroken', 2], ['G', 'Em', '3/4', 'chord', 1], ['F', 'Am', '4/4', 'chordWaltz', 2],
];
const FEEL_PAT_CN = { chord: '柱式和弦', chord2: '一小节弹两次', chordBroken: '分解和弦', chordBeat: '每拍一次', chordWaltz: '低音加和弦' };
function genFeel(ei, seed) {
  const NV = FEEL_VARS.length;
  const G = FEEL_PROGS[Math.min(FEEL_PROGS.length - 1, Math.floor(ei / NV))];
  const vi = ei % NV, V = FEEL_VARS[vi];
  const keyName = G.m ? V[1] : V[0], tsName = V[2], pat = V[3], lvl = V[4];
  const key = makeKey(keyName);
  const root = [14, 21, 28].map((b) => b + key.l).find((d) => d >= 19 && d <= 25);
  const rhLo = [28, 35].map((b) => b + key.l).find((d) => d >= Math.max(28, root + 6));
  const bpm = [60, 66, 72, 66, 72, 84, 76, 88, 80][vi];
  const CL = {
    keys: [keyName], newKeys: [], times: [tsName], tier: lvl === 2 ? 2 : 0, chordTier: 0, tempo: [bpm, bpm],
    rh: lvl ? [rhLo - 1, rhLo + 7] : [rhLo, rhLo + 4], lh: [root - 3, root + 7], maxLeap: lvl ? 4 : 2,
    lhPat: { [pat]: 1 }, bars: 8, finger: true, split: 0,
    progs: [G.p], home: [root - key.t4, root - key.t4 + 2, root - key.t4 + 4],
    bpm, p: vi / (NV - 1),
    ov: { key: keyName, time: tsName, tex: 'both', rhythms: lvl === 2 ? undefined : lvl === 0 ? CHD_R4 : CHD_RB[tsName], title: `${G.n} · ${G.r}` },
  };
  const pc = genExercise(0, ei, seed, undefined, CL);
  pc.feel = G.f; pc.feelVar = `${vi + 1}/${NV} · ${FEEL_PAT_CN[pat]}`;
  return pc;
}

/* ======================= 曲子视奏级 =======================
 * 把学曲子里的《铁血丹心 · 简易版》（戴尚辉编配，57 小节）切成一段段 8 小节，做成练习，和其他级别一样视奏、评分、过关。
 * 这首曲子 4 小节一句，句子从第 2、6、10…小节开始（前一小节末尾是弱起）：每段从一句的开头弹两句，相邻两段重叠一句。
 * 第一段从第 1 小节（开头的弱起）弹到第 9 小节，最后一段是第 50–57 小节。
 * 每一段按用户要求的顺序练 7 遍，各算一首（原速是原曲的 ♩=80）：左手原速、左手 130%、右手原速、右手 130%，
 * 然后双手原速 3 首：① 左手原谱、右手只弹节奏（每个音都换成 G5，节奏不变）；
 *   ② 右手完整的旋律、左手每个和弦只弹一个低音（根音），按到这个和弦结束（songLH）；③ 原谱。
 * 13 段 × 7 = 91 首：第 1–7 首是第一段，第 8–14 首是第二段……
 * 单手的那几首和其他级别的单手练习一样：另一只手整小节休止，只弹、只判这一只手。 */
const SONG_SEGS = [[1, 9]];
for (let a = 6; a + 7 <= 57; a += 4) SONG_SEGS.push([a, a + 7]);
const SONG_STAGES = [['lh', 1, '左手原速'], ['lh', 1.3, '左手 130%'], ['rh', 1, '右手原速'], ['rh', 1.3, '右手 130%'],
  ['both', 1, '双手 · 右手只弹节奏（G5）', null, true], ['both', 1, '双手 · 左手只弹根音', 'one'], ['both', 1, '双手原谱']];
const SONG_ITEMS = [];
SONG_SEGS.forEach((sg) => SONG_STAGES.forEach(([hand, tempo, nm, lv, rhy]) => SONG_ITEMS.push({ a: sg[0], b: sg[1], hand, tempo, nm, lv, rhy })));
LEVELS.push({ name: '视奏：铁血丹心', en: 'Sight-Read a Song', song: 'easy', segs: SONG_ITEMS,
  desc: `学曲子里的《铁血丹心 · 简易版》（戴尚辉编配）切成 ${SONG_SEGS.length} 段：每段 8 小节（两句），相邻两段重叠 4 小节，第一段从第 1 小节的弱起弹到第 9 小节 · 每段依次练 7 首：左手原速、左手 130%、右手原速、右手 130%，再双手原速 3 首——左手原谱、右手只弹节奏（都弹 G5）；右手旋律、左手每个和弦只弹根音；原谱（原速 ♩=80），共 ${SONG_ITEMS.length} 首` });
const SONG_TXT = {};
function genSong(L, ei) {
  if (!SONG_TXT[L.song]) SONG_TXT[L.song] = decodeText(inflateJS(b64urlToBytes(SONGS[L.song])));
  const pc = parseMusicXML(SONG_TXT[L.song]);   // 每首各解析一份：重叠的小节不共用同一组音符对象
  learnPrepChords(pc);
  const it = L.segs[ei];
  const bars = pc.bars.slice(it.a - 1, it.b);
  const off = { rh: 'lh', lh: 'rh' }[it.hand];
  if (off) bars.forEach((bar) => { bar[off] = [{ pos: 0, dur: bar.len, rest: true, full: true, notes: [] }]; });
  if (it.lv) bars.forEach((bar) => { bar.lh = songLH(bar, it.lv); });
  if (it.rhy) bars.forEach((bar) => {   // 右手只练节奏：每个音（和弦）换成一个 G5，时值不变
    bar.rh.forEach((e) => { if (!e.rest) e.notes = [spellMidi(79, bar.key)]; });
    computeAccidentals([{ key: bar.key, rh: bar.rh, lh: [] }]);
  });
  return { ei, key: bars[0].key, ts: bars[0].ts, tex: it.hand, bars, bpm: Math.round(pc.bpm * it.tempo), title: `第 ${it.a}–${it.b} 小节 · ${it.nm}`, p: ei / Math.max(1, L.segs.length - 1) };
}

// 简化的左手：lv = 'one' 每个和弦（按谱上的和弦名分段）只弹第一个音里最低的那个；48 / 24 只弹落在第 1、3 拍 / 每一拍上的音（现在只用 'one'）。
// 留下的音按到下一个留下的音、原谱里的休止或小节末尾（和弦段末尾）；写不出来的时值用连音线接起来。和弦名挂回到同一位置。
function songLH(bar, lv) {
  const L = bar.len, key = bar.key;
  const ons = bar.lh.filter((e) => !e.rest && e.notes.some((n) => !n.tieStop));
  if (!ons.length) return bar.lh;
  const midisOf = (e) => e.notes.filter((n) => !n.tieStop).map((n) => n.midi);
  const labels = ons.filter((e) => e.chordName).map((e) => ({ pos: e.pos, name: e.chordName }));
  let keep;
  if (lv === 'one') {
    const starts = [...new Set([0, ...labels.map((x) => x.pos)])].sort((a, b) => a - b);
    keep = starts.map((st, i) => { const end = starts[i + 1] ?? L; const e = ons.find((o) => o.pos >= st && o.pos < end); return e && { pos: e.pos, midis: [Math.min(...midisOf(e))], end }; }).filter(Boolean);
  } else keep = ons.filter((e) => e.pos % lv === 0).map((e) => ({ pos: e.pos, midis: midisOf(e), end: L }));
  const rests = bar.lh.filter((e) => e.rest).map((e) => e.pos);
  const out = []; let x = 0;
  keep.forEach((k, i) => {
    const end = Math.min(k.end, keep[i + 1] ? keep[i + 1].pos : L, ...rests.filter((r) => r > k.pos));
    if (k.pos > x) out.push(...skelEvents(null, x, k.pos - x, key));
    out.push(...skelEvents(k.midis, k.pos, end - k.pos, key)); x = end;
  });
  if (x < L) out.push(...skelEvents(null, x, L - x, key));
  labels.forEach((lb, i) => {
    const nx = labels[i + 1] ? labels[i + 1].pos : L;
    const e = out.find((o) => !o.rest && o.pos >= lb.pos && o.pos < nx && !o.notes.every((n) => n.tieStop));
    if (e) e.chordName = lb.name;
  });
  const tmp = [{ key, rh: [], lh: out }]; finishTies(tmp); computeAccidentals(tmp);
  return out;
}

/* ======================= 校验（测试用） ======================= */
function validatePiece(pc) {
  const errs = [];
  pc.bars.forEach((b, i) => {
    for (const h of ['rh', 'lh']) {
      let pos = 0;
      for (const e of b[h]) {
        if (e.pos !== pos) errs.push(`bar ${i} ${h} pos ${e.pos}!=${pos}`);
        if (!e.rest && !e.notes.length) errs.push(`bar ${i} ${h} empty note`);
        pos += e.dur;
      }
      if (pos !== b.len && !(b[h].length === 1 && b[h][0].full)) errs.push(`bar ${i} ${h} len ${pos}!=${b.len}`);
    }
  });
  return errs;
}

/* ======================= 全部乐谱 ======================= */
const S = {
  seed: 0, exs: [], levelStart: [], ev: [], bars: [], systems: [],
  cur: { ex: 0, bar: 0 },
  settings: { speed: 100, metro: false, sound: 'all', hand: 'both', loop: false, cont: true, scroll: true, kbd: true, vol: 80, scale: 100, follow: false, midiSound: false, countIn: 1, fing: true },
};
// 一行谱的逻辑宽度预算：触屏设备按横屏的长边计算，保证横屏时音符不会太小
function lineBudget() {
  const coarse = window.matchMedia && matchMedia('(pointer:coarse)').matches;
  const w = coarse ? Math.max(screen.width || 0, screen.height || 0, window.innerWidth) : window.innerWidth;
  return clamp((w - 60) / 0.78, 900, 1550);
}
function generateAll(seed) {
  S.lineBudget = lineBudget();
  S.seed = seed; S.exs = []; S.levelStart = [];
  LEVELS.forEach((L, li) => {
    S.levelStart.push(S.exs.length);
    for (let ei = 0; ei < exCount(li); ei++) {
      const pc = L.song ? genSong(L, ei) : L.rhythm ? genRhythm(ei, seed) : L.chords ? genChords(ei, seed) : L.feel ? genFeel(ei, seed) : genExercise(li - 3, ei, seed);
      pc.li = li;
      pc.gi = S.exs.length;
      S.exs.push(pc);
    }
  });
  buildTimeline();
}
function spt(ex) { return 60 / (ex.bpm * 24); }
function buildTimeline() {
  let T = 0; const ev = []; S.bars = [];
  S.exs.forEach((ex) => {
    const ts = ex.ts, k = spt(ex);
    ex.countInStart = T;
    // 学曲子模式的分页是同一首曲子，页与页之间不插预备拍（预备拍在开始播放时临时加）
    if (!ex.noCountIn) for (let c = 0; c < (S.settings.countIn || 1); c++) {
      for (let b = 0; b < ts.len; b += ts.beat) ev.push({ t0: T + b * k, kind: 'click', strong: b === 0, countIn: true, ex: ex.gi });
      T += ts.len * k;
    }
    ex.startT0 = T;
    ex.bars.forEach((bar, bi) => {
      bar.t0 = T; bar.t1 = T + bar.len * k; bar.ex = ex.gi; bar.bi = bi;
      S.bars.push(bar);
      const bts = bar.ts || ts;
      for (let b = 0; b < bar.len - 1e-6; b += bts.beat) ev.push({ t0: T + b * k, kind: 'click', strong: b === 0, ex: ex.gi });
      for (const h of ['rh', 'lh']) for (const e of bar[h]) {
        if (e.rest) continue;
        const melody = (bar.melHand || 'rh') === h || ex.tex !== 'both';
        const dynF = { p: 0.62, mp: 0.78, mf: 0.92, f: 1.08 };
        e.hand = h; e.t0 = T + e.pos * k; e.bar = bar;
        e.notes.forEach((n, ni) => {
          if (n.tieStop) return;   // 连音线的后半：不重新发声（前半的时值已经延长）
          let vel = (melody ? 0.82 : 0.52) * (ni < e.notes.length - 1 && melody ? 0.8 : 1);
          if (e.art === 'a>') vel *= 1.22;
          ev.push({ t0: e.t0, kind: 'note', midi: n.midi, dur0: (n.tieDur || e.dur) * k * (e.art === 'a.' ? 0.42 : 0.96), len0: (n.tieDur || e.dur) * k, beat0: 24 * k, vel, hand: h, e, ex: ex.gi });
        });
      }
      T = bar.t1;
    });
    // 力度：从每句开头的记号向后传递
    let dyn = 'mf';
    ev.forEach((x) => { if (x.kind === 'note' && x.ex === ex.gi) { /* 由下面统一处理 */ } });
    ex.endT0 = T;
  });
  // 力度传递
  let curEx = -1, dyn = 'mf';
  const dynF = { p: 0.62, mp: 0.78, mf: 0.92, f: 1.08 };
  ev.sort((a, b) => a.t0 - b.t0 || (a.kind === 'click' ? -1 : 1));
  for (const x of ev) {
    if (x.kind !== 'note') continue;
    if (x.ex !== curEx) { curEx = x.ex; dyn = 'mf'; }
    if (x.e.hand === 'rh' && x.e.dyn) dyn = x.e.dyn;
    else { const rh0 = x.e.bar.rh[0]; if (rh0 && rh0.dyn && rh0.t0 !== undefined && rh0.t0 <= x.t0) dyn = rh0.dyn; }
    x.vel *= dynF[dyn];
  }
  S.ev = ev;
  S.totalT0 = T;
  // 起音点（用于跟随模式）
  const ons = [];
  S.exs.forEach((ex) => ex.bars.forEach((bar) => {
    const map = new Map();
    for (const h of ['rh', 'lh']) for (const e of bar[h]) { if (e.rest || e.notes.every((n) => n.tieStop)) continue; if (!map.has(e.pos)) map.set(e.pos, []); map.get(e.pos).push(e); }
    [...map.keys()].sort((a, b) => a - b).forEach((pos) => ons.push({ t0: bar.t0 + pos * spt(ex), ex: ex.gi, bar, pos, evs: map.get(pos) }));
  }));
  S.ons = ons;
}

/* ======================= 渲染 ======================= */
const ACC = { '-2': 'bb', '-1': 'b', '0': 'n', '1': '#', '2': '##' };
const DUR = { 96: 'w', 72: 'hd', 48: 'h', 36: 'qd', 24: 'q', 18: '8d', 12: '8', 6: '16', 8: '8' };
function keyStr(d) { return LETTERS[mod(d, 7)] + '/' + Math.floor(d / 7); }

// 空档（某个声部中间没有音的地方）用看不见的 GhostNote 占位，保证同一小节里各声部对齐
const GAP_VALS = [[96, 'w'], [48, 'h'], [24, 'q'], [12, '8'], [6, '16'], [3, '32'], [1.5, '64']];
function gapNotes(ticks) {
  const out = []; let r = ticks;
  for (const [v, c] of GAP_VALS) while (r >= v - 1e-6) { out.push(new VF.GhostNote({ duration: c })); r -= v; }
  return out;
}
// 休止符的纵向位置：单声部在中间，多声部时上声部靠上、下声部靠下
const REST_KEY = { treble: ['b/4', 'e/5', 'f/4'], bass: ['d/3', 'g/3', 'a/2'] };
function buildBarVF(ex, bar) {
  const ts = bar.ts || ex.ts;
  const ksig = (bar.key || ex.key).sig;
  const mk = (evs, clef, hand) => {
    const notes = []; const tg = {}; const voices = []; const beams = []; const tuplets = [];
    const byV = new Map();
    for (const e of evs) { const v = e.v || 0; if (!byV.has(v)) byV.set(v, []); byV.get(v).push(e); }
    const vids = [...byV.keys()].sort((a, b) => a - b);
    const multi = vids.length > 1;
    const acc = {};
    vids.forEach((vid, vi) => {
      const list = byV.get(vid).slice().sort((a, b) => a.pos - b.pos);
      const tick = []; let pos = 0;
      for (const e of list) {
        if (e.pos > pos + 1e-6) tick.push(...gapNotes(e.pos - pos));
        let sn;
        const code0 = e.code || DUR[e.dur];
        const base = code0.replace(/d+$/, '');
        const dots = e.dots ?? (code0.length - base.length);
        const dstr = base + 'd'.repeat(dots);
        const rk = REST_KEY[clef] || REST_KEY.treble;
        if (e.rest) {
          const full = e.full && list.length === 1;
          sn = new VF.StaveNote({ clef, keys: [e.restKey || rk[multi ? (vi === 0 ? 1 : 2) : 0]], duration: (full ? 'w' : dstr) + 'r', align_center: !!full });
          if (!full) for (let k = 0; k < dots; k++) VF.Dot.buildAndAttach([sn], { all: true });
        } else {
          const opt = { clef, keys: e.notes.map((n) => keyStr(n.d)), duration: dstr };
          if (multi) opt.stem_direction = vi === 0 ? 1 : -1; else opt.auto_stem = true;
          sn = new VF.StaveNote(opt);
          e.notes.forEach((n, i) => {
            if (n.acc !== undefined) { if (n.acc) sn.addModifier(new VF.Accidental(n.acc), i); return; }   // 导入的曲谱：照原谱标的临时记号
            const cur = (n.d in acc) ? acc[n.d] : ksig[mod(n.d, 7)];
            if (n.a !== cur) { sn.addModifier(new VF.Accidental(ACC[n.a]), i); acc[n.d] = n.a; }
          });
          for (let k = 0; k < dots; k++) VF.Dot.buildAndAttach([sn], { all: true });
        }
        e.sn = sn; notes.push(sn); tick.push(sn);
        if (e.tup) { const key = vi + ':' + e.tup; (tg[key] = tg[key] || []).push(e); }
        pos = Math.max(pos, e.pos + e.dur);
      }
      // 连音（三连音等）要在连符杠之前建：它会改变音符的时值，影响符杠分组
      for (const [key, g] of Object.entries(tg)) {
        if (!key.startsWith(vi + ':')) continue;
        const t0 = g[0];
        // 导入的曲谱：右手的连音数字写在谱表上方、左手写在下方，免得两手的数字挤在两行谱表之间重叠
        if (t0.tupN) { const tp = new VF.Tuplet(g.map((e) => e.sn), { num_notes: t0.tupN, notes_occupied: t0.tupM, ratioed: false, location: hand === 'rh' ? VF.Tuplet.LOCATION_TOP : VF.Tuplet.LOCATION_BOTTOM }); tp._imp = hand; tuplets.push(tp); }
        else if (g.length === 3) tuplets.push(new VF.Tuplet(g.map((e) => e.sn), { num_notes: 3, notes_occupied: 2, bracketed: false, ratioed: false }));
      }
      const voice = new VF.Voice({ num_beats: ts.n, beat_value: ts.d }).setMode(VF.Voice.Mode.SOFT).addTickables(tick);
      voices.push(voice);
      const vnotes = tick.filter((t) => t instanceof VF.StaveNote);
      const opt = { groups: [ts.comp ? new VF.Fraction(3, 8) : new VF.Fraction(1, 4)] };
      if (multi) opt.maintain_stem_directions = true;
      try { beams.push(...VF.Beam.generateBeams(vnotes, opt)); } catch (er) { }
      // 连好符杠后再决定括号：数字正好在符杠那一侧就不要括号，否则加括号标出是哪几个音
      for (const tp of tuplets) {
        if (!tp._imp || tp._bk) continue; tp._bk = 1;
        const ns = tp.getNotes ? tp.getNotes() : tp.notes;
        const beamed = ns.every((n) => n.hasBeam && n.hasBeam());
        const side = ns[0].getStemDirection() === 1 ? VF.Tuplet.LOCATION_TOP : VF.Tuplet.LOCATION_BOTTOM;
        const want = tp._imp === 'rh' ? VF.Tuplet.LOCATION_TOP : VF.Tuplet.LOCATION_BOTTOM;
        tp.setTupletLocation(want);   // 连符杠时 VexFlow 会把位置改回符杠一侧，这里再设回来
        tp.setBracketed(!(beamed && side === want));
      }
    });
    // 修饰：跳音、重音、力度、指法（在符干方向确定后）
    for (const e of evs) {
      const sn = e.sn;
      if (e.rest) { if (e.dyn) sn.addModifier(dynAnno(e.dyn), 0); continue; }
      const up = sn.getStemDirection() === 1;
      if (e.art) sn.addModifier(new VF.Articulation(e.art).setPosition(up ? VF.Modifier.Position.BELOW : VF.Modifier.Position.ABOVE), 0);
      if (e.dyn) sn.addModifier(dynAnno(e.dyn), 0);
      if (e.finger) sn.addModifier(new VF.FretHandFinger(e.finger).setPosition(hand === 'rh' ? VF.Modifier.Position.ABOVE : VF.Modifier.Position.BELOW), hand === 'rh' ? e.notes.length - 1 : 0);
    }
    return { voices, beams, tuplets, notes };
  };
  const T = mk(bar.rh, (bar.clef && bar.clef.rh) || 'treble', 'rh'), B = mk(bar.lh, (bar.clef && bar.clef.lh) || 'bass', 'lh');
  // 和弦名（基础和弦级）：写在同一拍的右手音符上方；右手那一拍没有音符就写在左手和弦上方
  for (const e of bar.lh) {
    if (!e.chordName || !e.sn) continue;
    const r = bar.rh.find((o) => o.pos === e.pos && o.sn && !o.rest && !(o.fgShow && o.fgShow.some(Boolean)));   // 右手那一拍是休止符时写在左手上   // 那个音上要写指法数字时让开
    (r || e).sn.addModifier(new VF.Annotation(e.chordName).setFont('Arial', 13, 'bold').setVerticalJustification(VF.Annotation.VerticalJustify.TOP), 0);
  }
  const fmt = new VF.Formatter();
  fmt.joinVoices(T.voices); fmt.joinVoices(B.voices);
  const minW = fmt.preCalculateMinTotalWidth([...T.voices, ...B.voices]);
  bar.vf = { T, B, fmt, minW };
}
function dynAnno(t) {
  return new VF.Annotation(t).setFont('Times New Roman', 15, 'bold', 'italic').setVerticalJustification(VF.Annotation.VerticalJustify.BOTTOM);
}
const modsCache = {};
function modsWidth(ex, withTime) {
  const k = ex.key.name + '|' + (withTime ? ex.ts.name : '');
  if (modsCache[k]) return modsCache[k];
  const s = new VF.Stave(0, 0, 600); s.addClef('treble').addKeySignature(ex.key.name); if (withTime) s.addTimeSignature(ex.ts.name);
  const s2 = new VF.Stave(0, 0, 600); s2.addClef('bass').addKeySignature(ex.key.name); if (withTime) s2.addTimeSignature(ex.ts.name);
  return (modsCache[k] = Math.max(s.getNoteStartX(), s2.getNoteStartX()) + 4);
}
// 每首练习占一屏：可用高度 = 窗口高度 − 顶栏 − 屏幕键盘
function pageMetrics() {
  return { pageH: Math.max(200, $('wrap').clientHeight) };
}
function renderAll(progressCb) {
  const score = document.getElementById('score');
  score.querySelectorAll('.ex').forEach((n) => n.remove());
  S.systems = [];
  const { pageH } = pageMetrics();
  document.documentElement.style.setProperty('--pageH', pageH + 'px');
  const cw = score.clientWidth;
  const nLines = cw < 700 && window.innerHeight > window.innerWidth ? 4 : 2;   // 只有竖屏窄屏才每屏 4 行
  S.lay = { cw, pageH, nLines };
  S.rendered = new Set();
  if (S.io) S.io.disconnect();
  S.exs.forEach((ex) => {
    const div = document.createElement('section'); div.className = 'ex'; div.id = 'ex' + ex.gi;
    const tm = ex.ts.comp ? `♩. = ${Math.round(ex.bpm / 1.5)}` : `♩ = ${ex.bpm}`;
    if (ex.learn) {
      const tags = (ex.pageIdx === 0 ? [ex.key.cn, ex.ts.name, tm] : []).map((t) => `<span class="tag">${t}</span>`).join('');
      div.innerHTML = `<div class="ex-head"><div class="ex-line"><span class="ex-no"><span class="lv">${escHtml(ex.title)}</span> 第 ${ex.barFrom}–${ex.barTo} 小节<small>/${ex.nBarsTotal}</small></span>${tags}<span class="ex-score" id="sc${ex.gi}"></span></div></div><div class="ex-body"></div>`;
    } else {
      const li = ex.li, ei = ex.ei, L = LEVELS[li];
      const tags = [ex.key.cn, ex.ts.name, tm, ex.texName, ex.swapped ? '左手旋律' : ''].filter(Boolean).map((t) => `<span class="tag">${t}</span>`).join('');
      const lvName = L.name;
      const banner = ei === 0 ? `<div class="lvl-banner"><b>${lvName}</b><span class="en">${L.en}</span><span>${L.desc}</span></div>` : '';
      div.innerHTML = `<div class="ex-head">${banner}<div class="ex-line"><span class="ex-no"><span class="lv">${lvName}</span> 练习 ${ei + 1}<small>/${exCount(li)}</small></span>${ex.title ? `<span class="ex-title">${ex.title}</span>` : ''}${tags}<span class="ex-score" id="sc${ex.gi}"></span></div>${ex.feel ? `<div class="ex-feel" title="点一下看全文"><b>感受</b>${ex.feel}</div>` : ''}</div><div class="ex-body"></div>`;
      if (ex.feel) div.querySelector('.ex-feel').onclick = () => { toast(ex.feel, true); toast._t = setTimeout(toastUnstick, 12000); };
    }
    score.appendChild(div);
  });
  // 一共几百首，全部画出来手机吃不消：只画当前页附近的，滑到哪里画到哪里
  S.io = new IntersectionObserver((ents) => {
    for (const en of ents) if (en.isIntersecting) ensureRendered(+en.target.id.slice(2));
  }, { root: $('wrap'), rootMargin: '150% 0px' });
  score.querySelectorAll('.ex').forEach((n) => S.io.observe(n));
  progressCb && progressCb(1);
  return Promise.resolve();
}
const KEEP_RENDERED = 14;
function ensureRendered(gi) {
  const ex = S.exs[gi]; if (!ex || S.rendered.has(gi)) return;
  const div = document.getElementById('ex' + gi); if (!div) return;
  const { cw, pageH, nLines } = S.lay;
  renderExercise(ex, div, cw, pageH, nLines, ex.li);
  S.rendered.add(gi);
  computeSystemGeometry(ex);
  if (S.rendered.size > KEEP_RENDERED) pruneRendered(gi);
}
// 按滚动位置算出正在看的是第几首
function visibleEx() {
  const a = document.getElementById('ex0'), b = document.getElementById('ex1');
  const step = a && b ? b.offsetTop - a.offsetTop : S.lay.pageH;
  return clamp(Math.round($('wrap').scrollTop / Math.max(1, step)), 0, S.exs.length - 1);
}
// 离当前页太远的谱面清掉（需要时再画）
function pruneRendered(justDrawn) {
  const vis = visibleEx();
  const keep = [vis, justDrawn, S.cur.ex, P.playing ? P.curEx : null, P.playing ? P.visEx : null].filter((x) => x != null);
  const near = (gi) => keep.some((k) => Math.abs(gi - k) <= 3);
  const far = [...S.rendered].filter((gi) => !near(gi)).sort((x, y) => Math.abs(y - vis) - Math.abs(x - vis));
  while (S.rendered.size > KEEP_RENDERED && far.length) unrender(far.shift());
}
function unrender(gi) {
  const ex = S.exs[gi];
  S.systems.forEach((s, i) => { if (s && s.ex === gi) S.systems[i] = null; });
  ex.bars.forEach((b) => { b.sysIdx = undefined; b.anchors = null; ['rh', 'lh'].forEach((h) => b[h].forEach((e) => { e.el = null; e.sn = null; })); });
  const body = document.querySelector('#ex' + gi + ' .ex-body'); if (body) body.innerHTML = '';
  S.rendered.delete(gi);
  if (cursor.lastSys != null && !S.systems[cursor.lastSys]) cursor.lastSys = -1;
}
// 一行（大谱表）的纵向尺寸（逻辑单位）
function lineGeom(ex, ln) {
  let rhMax = 38, rhMin = 30, lhMax = 26, lhMin = 18, dyn = false;
  ln.forEach((i) => {
    const b = ex.bars[i];
    // 上谱表用低音谱号、下谱表用高音谱号时，音在谱表上的位置差 12 个音级
    const offR = b.clef && b.clef.rh === 'bass' ? 12 : 0, offL = b.clef && b.clef.lh === 'treble' ? -12 : 0;
    b.rh.forEach((e) => { if (e.dyn) dyn = true; e.notes.forEach((n) => { rhMax = Math.max(rhMax, n.d + offR); rhMin = Math.min(rhMin, n.d + offR); }); });
    b.lh.forEach((e) => e.notes.forEach((n) => { lhMax = Math.max(lhMax, n.d + offL); lhMin = Math.min(lhMin, n.d + offL); }));
  });
  // VexFlow 的第一线在 y+40；按实际音域留出上下空间
  let above = Math.max(22, (rhMax - 38) * 5 + 20);
  let below = Math.max(18, (18 - lhMin) * 5 + 20);
  // 导入的曲谱：右手连音数字写在上方、左手写在下方，要多留出位置，免得和上下两行挤在一起
  if (ex.learn) {
    const has = (h) => ln.some((i) => ex.bars[i][h].some((e) => e.tupN));
    if (has('rh')) above += 26;
    if (has('lh')) below += 28;
  }
  {
    // 指法数字：右手写在上方、左手写在下方（和弦的几个数字竖着叠）
    const fgN = (h) => Math.max(0, ...ln.map((i) => Math.max(0, ...ex.bars[i][h].map((e) => (e.fgShow ? e.fgShow.filter(Boolean).length : 0)))));
    if (fgN('rh')) above += 4 + 11 * fgN('rh');
    if (fgN('lh')) below += 4 + 11 * fgN('lh');
  }
  // 和弦名：写在右手音符上方，或者左手和弦上方（两行谱表之间）
  const chd = ln.some((i) => ex.bars[i].lh.some((e) => e.chordName));
  if (chd) above += 22;
  const gap = Math.min(150, (chd ? 14 : 0) + 44 + Math.max(0, 30 - rhMin) * 5 + Math.max(0, lhMax - 26) * 5 + (dyn ? 16 : 0));
  const trebleY = above - 40, bassY = trebleY + 40 + gap;
  return { trebleY, bassY, H: above + 80 + gap + below };
}
function renderExercise(ex, div, cw, pageH, nLines, li) {
  if (!ex.learn) fgSightApply(ex, S.settings.fing !== false);
  ex.bars.forEach((bar) => buildBarVF(ex, bar));
  const body = div.querySelector('.ex-body');
  const minMW = li <= 4 ? 130 : 100;
  const widths = ex.bars.map((b) => Math.max(minMW, b.vf.minW * clamp(1.5 - b.vf.minW / 900, 1.06, 1.45) + 26));
  const mods0 = modsWidth(ex, true), mods1 = modsWidth(ex, false);
  // 固定行数：每行小节数相同
  const per = Math.ceil(ex.bars.length / nLines);
  const lines = [];
  for (let i = 0; i < ex.bars.length; i += per) lines.push([...Array(Math.min(per, ex.bars.length - i)).keys()].map((k) => i + k));
  const need = lines.map((ln, k) => (k === 0 ? mods0 : mods1) + ln.reduce((a, i) => a + widths[i], 0) + 18);
  const geo = lines.map((ln) => lineGeom(ex, ln));
  const headH = div.querySelector('.ex-head').offsetHeight;
  const availH = pageH - headH - 18;
  const sumH = geo.reduce((a, g) => a + g.H, 0) + (lines.length - 1) * 6;
  // 默认占满一屏（宽、高都放得下的最大尺寸），“谱面大小”按比例缩小
  const zoom = clamp(Math.min(2, (cw - 8) / Math.max(...need), availH / sumH) * (S.settings.scale || 100) / 100, 0.4, 3);
  const W = (cw - 8) / zoom - 18;
  lines.forEach((ln, lnIdx) => {
    const first = lnIdx === 0;
    const mods = first ? mods0 : mods1;
    const sum = ln.reduce((a, i) => a + widths[i], 0);
    const scale = (W - mods) / sum;
    const { trebleY, bassY, H } = geo[lnIdx];
    const sys = document.createElement('div'); sys.className = 'system';
    body.appendChild(sys);
    const renderer = new VF.Renderer(sys, VF.Renderer.Backends.SVG);
    renderer.resize(Math.ceil((W + 16) * zoom), Math.ceil(H * zoom));
    const ctx = renderer.getContext();
    ctx.scale(zoom, zoom);
    let x = 12;
    const sysObj = { el: sys, ex: ex.gi, bars: ln.map((i) => ex.bars[i]), zoom, trebleTop: trebleY + 40, bassBot: bassY + 80, H };
    ln.forEach((i, k) => {
      const bar = ex.bars[i];
      const w = widths[i] * scale + (k === 0 ? mods : 0);
      const top = new VF.Stave(x, trebleY, w), bot = new VF.Stave(x, bassY, w);
      const prev = ex.bars[i - 1] || ex.prevBar;
      const clefOf = (b, h) => (b && b.clef && b.clef[h]) || (h === 'rh' ? 'treble' : 'bass');
      const keyOf = (b) => ((b && b.key) || ex.key).name, tsOf = (b) => ((b && b.ts) || ex.ts).name;
      if (k === 0) {
        top.addClef(clefOf(bar, 'rh')).addKeySignature(keyOf(bar)); bot.addClef(clefOf(bar, 'lh')).addKeySignature(keyOf(bar));
        const showTs = ex.learn ? (first && ex.showTs) || (prev && tsOf(prev) !== tsOf(bar)) : first;
        if (showTs) { top.addTimeSignature(tsOf(bar)); bot.addTimeSignature(tsOf(bar)); }
        if (!first || ex.learn) top.setMeasure(bar.num || i + 1);
      } else {
        top.setBegBarType(VF.Barline.type.NONE); bot.setBegBarType(VF.Barline.type.NONE);
        // 行中间换谱号、调号、拍号（只有导入的曲谱会出现）
        if (clefOf(prev, 'rh') !== clefOf(bar, 'rh')) top.addClef(clefOf(bar, 'rh'), 'small');
        if (clefOf(prev, 'lh') !== clefOf(bar, 'lh')) bot.addClef(clefOf(bar, 'lh'), 'small');
        if (keyOf(prev) !== keyOf(bar)) { top.addKeySignature(keyOf(bar), keyOf(prev)); bot.addKeySignature(keyOf(bar), keyOf(prev)); }
        if (tsOf(prev) !== tsOf(bar)) { top.addTimeSignature(tsOf(bar)); bot.addTimeSignature(tsOf(bar)); }
      }
      const isEnd = i === ex.bars.length - 1;
      if (isEnd) { top.setEndBarType(VF.Barline.type.END); bot.setEndBarType(VF.Barline.type.END); }
      top.setContext(ctx); bot.setContext(ctx);
      const sx = Math.max(top.getNoteStartX(), bot.getNoteStartX());
      top.setNoteStartX(sx); bot.setNoteStartX(sx);
      top.draw(); bot.draw();
      if (k === 0) {
        new VF.StaveConnector(top, bot).setType('brace').setContext(ctx).draw();
        new VF.StaveConnector(top, bot).setType('singleLeft').setContext(ctx).draw();
      }
      new VF.StaveConnector(top, bot).setType(isEnd ? 'boldDoubleRight' : 'singleRight').setContext(ctx).draw();
      const { T, B, fmt } = bar.vf;
      T.notes.forEach((n) => n.setStave(top)); B.notes.forEach((n) => n.setStave(bot));
      const noteW = top.getNoteEndX() - sx - 14;
      fmt.format([...T.voices, ...B.voices], Math.max(30, noteW));
      // 每只手画在自己的组里（单手练习时另一只手画成浅色）
      for (const [h, V, st] of [['rh', T, top], ['lh', B, bot]]) {
        ctx.openGroup('h' + h);
        V.voices.forEach((v) => v.draw(ctx, st));
        V.beams.forEach((b) => b.setContext(ctx).draw());
        V.tuplets.forEach((t) => t.setContext(ctx).draw());
        drawFingerings(ctx, bar[h], h, st, V.tuplets);
        ctx.closeGroup();
      }
      // 光标锚点：每个起音位置的 x
      const pts = new Map();
      for (const h of ['rh', 'lh']) for (const e of bar[h]) {
        const sn = e.sn; let cx;
        if (e.full) continue;
        try { cx = e.rest ? sn.getAbsoluteX() + 6 : (sn.getNoteHeadBeginX() + sn.getNoteHeadEndX()) / 2; } catch (er) { cx = sn.getAbsoluteX(); }
        if (!pts.has(e.pos) || h === 'rh') pts.set(e.pos, cx);
        e.el = e.rest ? null : sn.getSVGElement();
      }
      if (!pts.has(0)) pts.set(0, sx + 12);
      const anchors = [...pts.entries()].sort((a, b) => a[0] - b[0]);
      anchors.push([bar.len, x + w - 6]);
      // 同一行里，上一小节的终点接到这一小节第一个音上：光标在最后一个音的时值里匀速越过小节线，不在小节线处跳
      if (ancPrev && ancPrev.sys === S.systems.length && ancPrev.ex === ex) ancPrev.a[ancPrev.a.length - 1][1] = anchors[0][1];
      ancPrev = { a: anchors, sys: S.systems.length, ex };
      bar.anchors = anchors; bar.sysIdx = S.systems.length; bar.x0 = x; bar.x1 = x + w;
      x += w;
      bar.vf = null; // 释放
    });
    drawTies(ex, ln, ctx);
    sysObj.idx = S.systems.length;
    S.systems.push(sysObj);
  });
  ex.zoom = zoom;
  if (ex.learn) learnAfterRender(ex);
}
// 指法数字（学曲子模式）：右手在音符上方、左手在下方，躲开符干、符杠和连音数字
function drawFingerings(ctx, evs, h, stave, tuplets) {
  const up = h === 'rh';
  // 连音数字（和括号）的位置：指法要写到它的外面
  const tupY = new Map();
  for (const tp of tuplets || []) { try { const y = tp.getYPosition(); for (const n of (tp.getNotes ? tp.getNotes() : tp.notes)) tupY.set(n, y); } catch (er) { } }
  for (const e of evs) {
    if (!e.fgShow || !e.sn) continue;
    const fs = []; e.fgShow.forEach((f) => { if (f) fs.push(f); });
    if (!fs.length) continue;
    let cx, y0, y1;
    try {
      cx = (e.sn.getNoteHeadBeginX() + e.sn.getNoteHeadEndX()) / 2;
      const ys = e.sn.getYs(); y0 = Math.min(...ys) - 5; y1 = Math.max(...ys) + 5;
      if (e.sn.hasStem()) { const se = e.sn.getStemExtents(); y0 = Math.min(y0, se.topY, se.baseY); y1 = Math.max(y1, se.topY, se.baseY); }
    } catch (er) { continue; }
    if (tupY.has(e.sn)) { const ty = tupY.get(e.sn); if (up) y0 = Math.min(y0, ty - 9); else y1 = Math.max(y1, ty + 9); }
    ctx.save(); ctx.setFont('Arial', 12, 'bold'); ctx.setFillStyle('#1d5fd6');   // 蓝色：和连音的 3 区分开
    if (up) { let y = Math.min(y0, stave.getYForLine(0)) - 4; for (const f of fs) { ctx.fillText(String(f), cx - 3, y); y -= 11; } }
    else { let y = Math.max(y1, stave.getYForLine(4)) + 12; for (const f of fs.reverse()) { ctx.fillText(String(f), cx - 3, y); y += 11; } }
    ctx.restore();
  }
}
// 连音线：同一行内画完整的；跨行、跨页的两头各画半条
function drawTies(ex, ln, ctx) {
  const inLine = new Set(ln.map((i) => ex.bars[i]));
  for (const h of ['rh', 'lh']) { ctx.openGroup('h' + h); for (const i of ln) for (const e of ex.bars[i][h]) {
    if (e.rest || !e.sn) continue;
    e.notes.forEach((n, ni) => {
      try {
        if (n.tieTo) {
          const t = n.tieTo;
          if (inLine.has(t.e.bar) && t.e.sn) new VF.StaveTie({ first_note: e.sn, last_note: t.e.sn, first_indices: [ni], last_indices: [t.i] }).setContext(ctx).draw();
          else new VF.StaveTie({ first_note: e.sn, last_note: null, first_indices: [ni], last_indices: [ni] }).setContext(ctx).draw();
        }
        if (n.tieFrom && !inLine.has(n.tieFrom.e.bar)) new VF.StaveTie({ first_note: null, last_note: e.sn, first_indices: [ni], last_indices: [ni] }).setContext(ctx).draw();
      } catch (er) { }
    });
  } ctx.closeGroup(); }
}
function updateHandDim() { const h = S.settings.hand; document.body.classList.toggle('dim-lh', h === 'rh'); document.body.classList.toggle('dim-rh', h === 'lh'); }
function computeSystemGeometry(ex) {
  S.systems.forEach((s) => {
    if (!s || (ex && s.ex !== ex.gi)) return;
    s.top = s.el.offsetTop;
    s.t0 = s.bars[0].t0; s.t1 = s.bars[s.bars.length - 1].t1;
    if (s.bars[0].bi === 0) s.t0 = S.exs[s.ex].countInStart;
  });
}

/* ======================= 音频 ======================= */
// iOS：静音开关打开时 Web Audio 默认无声。声明为“媒体播放”，并在手指触发时播放一段无声音频以解锁
let _iosAudio = null;
function unlockIOSAudio() {
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { }
  if (_iosAudio) return;
  try {
    const n = 2205, buf = new ArrayBuffer(44 + n), v = new DataView(buf);
    const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 22050, true); v.setUint32(28, 22050, true);
    v.setUint16(32, 1, true); v.setUint16(34, 8, true); w(36, 'data'); v.setUint32(40, n, true);
    for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);
    _iosAudio = new Audio(URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
    _iosAudio.loop = true; _iosAudio.setAttribute('playsinline', '');
    const pr = _iosAudio.play(); if (pr && pr.catch) pr.catch(() => { });
  } catch (e) { }
}

const AU = {
  ctx: null, master: null, buffers: {}, ready: false, live: [],
  async init() {
    unlockIOSAudio();
    if (this.ctx && this.stuck) {   // 上次播放时声音时钟停住了：丢掉这个，换一个新的
      const old = this.ctx; this.ctx = null; this.stuck = false; this.live = [];
      try { old.close(); } catch (e) { }
    }
    if (this.ctx) { if (this.ctx.state !== 'running') { try { await this.ctx.resume(); } catch (e) { } } return; }
    const C = window.AudioContext || window.webkitAudioContext;
    this.ctx = new C({ latencyHint: 'interactive' });
    if (this.ctx.state !== 'running') { try { await this.ctx.resume(); } catch (e) { } }
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4;
    this.master = this.ctx.createGain(); this.master.gain.value = S.settings.vol / 100;
    this.master.connect(comp); comp.connect(this.ctx.destination);
    try {
      const entries = Object.entries(window.PIANO_SAMPLES || {});
      await Promise.all(entries.map(async ([m, b64]) => {
        const bin = atob(b64); const u = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        this.buffers[m] = await new Promise((res, rej) => this.ctx.decodeAudioData(u.buffer, res, rej));
      }));
      this.ready = entries.length > 0;
    } catch (e) { console.warn('采样解码失败，改用合成音色', e); this.ready = false; }
  },
  setVol(v) { if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05); },
  note(midi, when, dur, vel) {
    const c = this.ctx; if (!c) return;
    const g = c.createGain(); g.connect(this.master);
    let src;
    const v = clamp(vel, 0.05, 1.3);
    if (this.ready) {
      const base = clamp(Math.round(midi / 3) * 3, 21, 108);
      src = c.createBufferSource(); src.buffer = this.buffers[base];
      src.playbackRate.value = Math.pow(2, (midi - base) / 12);
      g.gain.setValueAtTime(v * v * 1.1, when);
      src.connect(g);
    } else {
      src = c.createOscillator(); src.type = 'triangle'; src.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2400;
      src.connect(lp); lp.connect(g);
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(v * 0.5, when + 0.008);
      g.gain.exponentialRampToValueAtTime(v * 0.18, when + 0.6);
    }
    const end = when + Math.max(0.06, dur);
    g.gain.setTargetAtTime(0, end, 0.09);
    src.start(when); src.stop(end + 0.8);
    const rec = { src, g, end: end + 0.8 };
    this.live.push(rec);
    if (this.live.length > 400) this.live = this.live.filter((r) => r.end > c.currentTime);
  },
  click(when, strong) {
    const c = this.ctx; if (!c) return;
    const o = c.createOscillator(), g = c.createGain();
    o.type = 'square'; o.frequency.value = strong ? 1760 : 1180;
    g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(strong ? 0.22 : 0.13, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0008, when + 0.05);
    o.connect(g); g.connect(this.master); o.start(when); o.stop(when + 0.07);
  },
  stopAll() {
    const c = this.ctx; if (!c) return; const now = c.currentTime;
    for (const r of this.live) { try { r.g.gain.cancelScheduledValues(now); r.g.gain.setTargetAtTime(0, now, 0.03); r.src.stop(now + 0.25); } catch (e) { } }
    this.live = [];
  },
};

/* ======================= 播放引擎 ======================= */
const P = {
  playing: false, mode: 'play', anchors: [], nextIdx: 0, timer: null, stopAt: null, curEx: 0, vq: [], elCount: new Map(), keyCount: new Map(),
  synthetic: [],
};
function factor() { return S.settings.speed / 100; }
function ctxTimeOf(t0) { const a = P.anchors[P.anchors.length - 1]; return a.ctx + (t0 - a.t0) / a.f; }
function posT0(now) {
  let a = P.anchors[0];
  for (const x of P.anchors) if (x.ctx <= now) a = x;
  return a.t0 + (now - a.ctx) * a.f;
}
function lowerBound(arr, t0) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].t0 < t0) lo = m + 1; else hi = m; } return lo; }
function handPlays(h) { const s = S.settings.sound; if (s === 'none') return false; if (s === 'all') return true; const mine = S.settings.hand === 'both' || S.settings.hand === h; return s === 'mine' ? mine : !mine; }
function practiceHand(h) { return S.settings.hand === 'both' || S.settings.hand === h; }

async function startPlay() {
  await AU.init();
  if (LM.active) return learnStartPlay();
  const { ex: exI, bar: bI } = S.cur;
  const ex = S.exs[exI];
  P.curEx = exI; P.visEx = exI; P.stopAt = null; P.hold = null; P.pendingReset = null; P.vq = []; clearHighlights();
  if (S.settings.scroll) flipTo(exI);
  resetScore(exI, ex.bars[bI].t0);
  if (S.settings.follow && MIDI.connected) return startFollow();
  P.mode = 'play';
  const now = AU.ctx.currentTime + 0.12;
  let startT0;
  if (bI === 0) startT0 = ex.countInStart;
  else {
    const bar = ex.bars[bI]; const k = spt(ex);
    startT0 = bar.t0 - ex.ts.len * k;
    for (let b = 0; b < ex.ts.len; b += ex.ts.beat) AU.click(now + (b * k) / factor(), b === 0);
    P.countIn = { from: startT0, to: bar.t0, ex: exI, bar };
  }
  P.anchors = [{ ctx: now, t0: startT0, f: factor() }];
  P.startT0 = startT0;
  clockWatchReset();
  P.nextIdx = lowerBound(S.ev, bI === 0 ? startT0 : ex.bars[bI].t0);
  P.playing = true;
  P.timer = setInterval(schedule, 25);
  schedule();
  updatePlayBtn();
}
function stopPlay(keepPos = true) {
  if (!P.playing) return;
  if (keepPos && P.mode === 'play' && AU.ctx) {
    const t = posT0(AU.ctx.currentTime);
    const b = P.countIn && t < P.countIn.to ? P.countIn.bar : locateBar(t);
    if (b) S.cur = { ex: b.ex, bar: b.bi };
  }
  P.playing = false; clearInterval(P.timer); P.timer = null; P.countIn = null;
  if (toast.sticky) { clearTimeout(toast._t); toast._t = setTimeout(toastUnstick, 10000); }
  if (FOL.timer) { clearTimeout(FOL.timer); FOL.timer = null; }
  AU.stopAll(); P.vq = []; clearHighlights(); MIDI.down.clear();
  updatePlayBtn(); placeIdleCursor();
}
function schedule() {
  if (!P.playing || P.mode !== 'play') return;
  const horizon = AU.ctx.currentTime + 0.15;
  while (P.nextIdx < S.ev.length) {
    const e = S.ev[P.nextIdx];
    const ex = S.exs[P.curEx];
    if (LM.active && e.t0 >= LM.endT0 - 1e-6) { if (learnWrap()) continue; return; }
    if (e.t0 >= ex.endT0 - 1e-6) {
      if (LM.active) { P.curEx = Math.min(P.curEx + 1, S.exs.length - 1); continue; }
      if (S.settings.loop) {
        const at = ctxTimeOf(ex.endT0);
        P.anchors.push({ ctx: at, t0: ex.startT0, f: P.anchors[P.anchors.length - 1].f });
        P.nextIdx = lowerBound(S.ev, ex.startT0);
        P.pendingReset = { at, ex: ex.gi };
        continue;
      }
      if (!S.settings.cont) { if (P.stopAt === null) P.stopAt = ctxTimeOf(ex.endT0) + 0.3; return; }
      if (P.stopAt !== null) return;
      const last = P.curEx === S.exs.length - 1;
      if (exPct(ex.gi) === null) {   // 没有评分（没接 MIDI 键盘）：照旧直接接下一首
        if (last) { P.stopAt = ctxTimeOf(ex.endT0) + 0.3; return; }
        P.curEx++;
        continue;
      }
      // 有评分：等这一首真正弹完再看正确率，光标先停在末尾
      const at = ctxTimeOf(ex.endT0);
      if (AU.ctx.currentTime < at) { P.hold = { t0: ex.endT0, until: Infinity }; return; }
      const pass = exPass(ex.gi);
      if (pass && last) { P.stopAt = AU.ctx.currentTime + 0.3; return; }
      const c = AU.ctx.currentTime + 0.06;
      P.hold = { t0: ex.endT0, until: c };
      const f = P.anchors[P.anchors.length - 1].f;
      if (pass) { P.anchors.push({ ctx: c, t0: ex.endT0, f }); P.curEx++; continue; }
      P.anchors.push({ ctx: c, t0: ex.countInStart, f });
      P.nextIdx = lowerBound(S.ev, ex.countInStart);
      P.pendingReset = { at: c, ex: ex.gi, again: true };
      continue;
    }
    const tc = ctxTimeOf(e.t0);
    if (tc > horizon) break;
    if (e.kind === 'click') {
      if (e.countIn || S.settings.metro) AU.click(tc, e.strong);
    } else {
      const f = P.anchors[P.anchors.length - 1].f;
      const dur = e.dur0 / f;
      if (handPlays(e.hand)) AU.note(e.midi, tc, dur, e.vel);
      P.vq.push({ on: tc, off: tc + Math.max(0.08, dur * 0.98), n: e.e, midi: e.midi, started: false });
    }
    P.nextIdx++;
  }
  if (LM.active && P.nextIdx >= S.ev.length && ctxTimeOf(LM.endT0) <= horizon) learnWrap();
}
function setSpeed(v) {
  S.settings.speed = v; saveSettings();
  // 已经排好“下一遍从头开始”的时间点时不插新锚点（新速度从下一遍生效）
  if (P.playing && P.mode === 'play') { const now = AU.ctx.currentTime; if (!P.anchors.some((a) => a.ctx > now)) { P.anchors.push({ ctx: now, t0: posT0(now), f: factor() }); P.anchors = P.anchors.filter((a, i, arr) => i >= arr.length - 3); } }
  updateSpeedLabel();
  if (INF.active) infSpeedChanged();
  learnOnSpeed(v);
}
function locateBar(t) {
  const b = barAtT0(t);
  if (b && t >= b.t1 && b.ex + 1 < S.exs.length) return S.exs[b.ex + 1].bars[0];   // 处于下一首的预备拍
  return b;
}
function barAtT0(t) {
  const arr = S.bars; let lo = 0, hi = arr.length - 1;
  if (!arr.length) return null;
  if (t < arr[0].t0) return arr[0];
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (arr[m].t0 <= t) lo = m; else hi = m - 1; }
  return arr[lo];
}

/* ---- 高亮 ---- */
function hl(el, on) {
  if (!el) return;
  const c = (P.elCount.get(el) || 0) + (on ? 1 : -1);
  P.elCount.set(el, Math.max(0, c));
  el.classList.toggle('on', c > 0);
}
function keyHl(m, on, cls = 'play') {
  const k = KBD.keys[m]; if (!k) return;
  const key = cls + m;
  const c = (P.keyCount.get(key) || 0) + (on ? 1 : -1);
  P.keyCount.set(key, Math.max(0, c));
  k.classList.toggle(cls, c > 0);
}
function clearHighlights() {
  document.querySelectorAll('.vf-stavenote.on').forEach((n) => n.classList.remove('on'));
  document.querySelectorAll('.k.play').forEach((n) => n.classList.remove('play'));
  P.elCount.clear(); P.keyCount.clear();
}

/* ---- 光标与滚动 ---- */
const cursor = { el: null, badge: null, x: 0, y: 0, h: 0, tx: 0, ty: 0 };
let ancPrev = null;
function cursorXForBar(bar, tick) {
  const a = bar.anchors; if (!a) return 0;
  for (let i = 0; i < a.length - 1; i++) {
    if (tick >= a[i][0] && tick <= a[i + 1][0]) { const f = (tick - a[i][0]) / Math.max(1, a[i + 1][0] - a[i][0]); return lerp(a[i][1], a[i + 1][1], f); }
  }
  return a[a.length - 1][1];
}
function setCursor(sysIdx, xLogical, idle) {
  const s = S.systems[sysIdx]; if (!s) return;
  const z = s.zoom;
  const left = s.el.offsetLeft + xLogical * z;
  const top = s.top + (s.trebleTop - 22) * z;
  const h = (s.bassBot - s.trebleTop + 44) * z;
  cursor.el.style.transform = `translate(${left - 9}px, ${top}px)`;
  cursor.el.style.height = h + 'px';
  cursor.el.classList.toggle('idle', !!idle);
  cursor.sys = sysIdx;
  if (cursor.lastSys !== sysIdx) {
    S.systems.forEach((x, i) => { if (x && x.ex === s.ex) x.el.classList.toggle('past', i < sysIdx); });
    cursor.lastSys = sysIdx;
  }
}
function placeIdleCursor() {
  const ex = S.exs[S.cur.ex]; if (!ex) return;
  ensureRendered(ex.gi);
  const bar = ex.bars[S.cur.bar];
  if (bar.sysIdx === undefined) return;
  setCursor(bar.sysIdx, bar.anchors[0][1], true);
  updateStatus(bar);
}
// 翻页：把某首练习整屏显示（播放中不滚动，只在换曲时翻页）
function flipTo(exIdx, smooth = false) {
  const el = document.getElementById('ex' + exIdx); if (!el) return;
  ensureRendered(exIdx); ensureRendered(exIdx + 1);
  const wrap = $('wrap');
  const top = el.getBoundingClientRect().top - wrap.getBoundingClientRect().top + wrap.scrollTop;
  P.flipping = performance.now();
  wrap.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' });
  P.shownEx = exIdx;
}

let lastFrame = performance.now(), lastStatusBar = null;
// 声音时钟停住（iPad 上实测：预备拍停在 5 不动）：谱子、光标都跟着这个时钟走，停住就什么都不动了。
// 停住 1 秒：试着让它接着走；再过 1.5 秒还不走：停下来、说清楚，下次按 ▶ 换一个新的声音时钟。
const CLK = { p: 0, c: 0, tried: false };
function clockWatchReset() { CLK.p = performance.now() / 1000; CLK.c = AU.ctx ? AU.ctx.currentTime : 0; CLK.tried = false; }
function clockStuck(pn) {
  const c = AU.ctx.currentTime;
  if (c - CLK.c > 0.02 || document.hidden) { CLK.p = pn; CLK.c = c; CLK.tried = false; return false; }
  if (pn - CLK.p > 3) { CLK.p = pn; return false; }   // 很久没刷新画面（例如切到后台刚回来）：重新计时
  if (!CLK.tried && pn - CLK.p > 1) { CLK.tried = true; CLK.p = pn; try { AU.ctx.resume().catch(() => { }); } catch (e) { } return false; }
  if (CLK.tried && pn - CLK.p > 1.5) {
    const st = AU.ctx.state;
    AU.stuck = true;
    stopPlay(false);
    toast(`声音时钟停住了（${st}），谱子走不动。再按一次 ▶ 试试；还不行就把 App 从后台划掉再打开`, true);
    return true;
  }
  return false;
}
function frame() {
  const nowP = performance.now(); const dt = Math.min(0.1, (nowP - lastFrame) / 1000); lastFrame = nowP;
  if (P.playing && AU.ctx && clockStuck(nowP / 1000)) return requestAnimationFrame(frame);
  if (P.playing && AU.ctx) {
    const now = AU.ctx.currentTime;
    // 高亮队列
    for (const v of P.vq) {
      if (!v.started && v.on <= now) { v.started = true; v.el = v.n.el; hl(v.el, true); keyHl(v.midi, true); }
    }
    P.vq = P.vq.filter((v) => { if (v.started && v.off <= now) { hl(v.el, false); keyHl(v.midi, false); return false; } return true; });
    if (P.mode === 'play') {
      while (P.anchors.length > 1 && P.anchors[1].ctx <= now) P.anchors.shift();
      if (P.pendingReset && now >= P.pendingReset.at) { showScore(P.pendingReset.ex, P.pendingReset.again); resetScore(P.pendingReset.ex); P.pendingReset = null; }
      if (P.pendingPass && now >= P.pendingPass.at) { const pp = P.pendingPass; P.pendingPass = null; if (P.pendingCountIn) { P.countIn = P.pendingCountIn; P.pendingCountIn = null; } learnPassEnd(pp); if (!P.playing) return requestAnimationFrame(frame); }
      let t = posT0(now);
      if (P.hold) { if (now >= P.hold.until) P.hold = null; else t = Math.min(t, P.hold.t0 - 1e-4); }
      if (P.countIn && t >= P.countIn.to) P.countIn = null;
      // 开始后的头 0.12 秒 t 还在起点之前，会落到上一首的最后一小节，这里按起点算
      const bar = P.countIn && t < P.countIn.to ? P.countIn.bar : locateBar(Math.max(t, (P.startT0 ?? -Infinity) + 1e-6));
      if (bar) {
        const ex = S.exs[bar.ex];
        if (!S.rendered.has(bar.ex) || !S.rendered.has(bar.ex + 1)) { ensureRendered(bar.ex); ensureRendered(bar.ex + 1); }
        const inCount = t < bar.t0;
        const x = inCount ? bar.anchors[0][1] : cursorXForBar(bar, (t - bar.t0) / spt(ex));
        if (S.settings.scroll && bar.ex !== P.shownEx) flipTo(bar.ex);
        setCursor(bar.sysIdx, x, false);
        // 预备拍倒数：还剩几拍
        if (inCount) {
          const beatDur = ex.ts.beat * spt(ex);
          cursor.badge.textContent = String(Math.max(1, Math.ceil((bar.t0 - t) / beatDur - 1e-6)));
          cursor.badge.style.display = 'block';
        } else cursor.badge.style.display = 'none';
        if (lastStatusBar !== bar) { lastStatusBar = bar; updateStatus(bar); }
        if (bar.ex !== P.visEx) { if (LM.active) P.visEx = bar.ex; else { showScore(P.visEx); P.visEx = bar.ex; resetScore(bar.ex); } }
        sweepMisses(t);
      }
      if (P.stopAt !== null && now >= P.stopAt) {
        const lastEx = S.exs[P.curEx];
        stopPlay(false);
        if (LM.active) S.cur = learnRangeStartCur();
        else {
          S.cur = { ex: Math.min(P.curEx + (S.settings.cont ? 0 : 1), S.exs.length - 1), bar: 0 };
          if (lastEx) showScore(lastEx.gi);
        }
        placeIdleCursor();
      }
    } else if (P.mode === 'follow') followFrame(dt);
  }
  requestAnimationFrame(frame);
}

/* ======================= MIDI 输入、评分、跟随模式 ======================= */
const MIDI = { connected: false, access: null, held: new Set(), bound: new WeakSet(), seen: new WeakSet(), lastOn: new Map(), down: new Map() };
// 所有 MIDI 输入口共用的处理函数。同一下按键可能送来不止一次（两种挂法各送一次、键盘有两个端口、
// 有的 iOS 实现每次给不同的事件对象）：同一个事件对象只认一次，同一个键 20 毫秒内的重复“按下”也只认一次。
function midiHandle(msg) {
  if (!msg || !msg.data) return;
  if (typeof msg === 'object') { if (MIDI.seen.has(msg)) return; MIDI.seen.add(msg); }
  MIDI.msgs = (MIDI.msgs || 0) + 1;
  const st = msg.data[0], d1 = msg.data[1], d2 = msg.data[2]; const cmd = st & 0xf0;
  if (cmd === 0x90 && d2 > 0) {
    const now = performance.now(), last = MIDI.lastOn.get(d1);
    if (last !== undefined && now - last < 20) return;
    MIDI.lastOn.set(d1, now);
    onNoteOn(d1, d2);
  } else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) onNoteOff(d1);
}
const SC = {}; // 每首练习的分数
function resetScore(gi, fromT0 = -1) {
  if (LM.active) return learnResetScore(fromT0);
  SC[gi] = { hit: 0, miss: 0, wrong: 0, short: 0, exp: [], idx: 0 };
  MIDI.down.clear();
  const ex = S.exs[gi];
  ex.bars.forEach((b) => ['rh', 'lh'].forEach((h) => b[h].forEach((e) => { if (e.el) e.el.classList.remove('hit', 'miss', 'expect', 'early'); e.hitN = 0; })));
  if (!MIDI.connected) return;
  SC[gi].exp = S.ev.filter((e) => e.kind === 'note' && e.ex === gi && e.t0 >= fromT0 - 1e-6 && practiceHand(e.hand)).map((e) => ({ t0: e.t0, midi: e.midi, e: e.e, hit: false, len0: e.len0, beat0: e.beat0, stacc: e.e.art === 'a.' }));
  const el = document.getElementById('sc' + gi); if (el) el.textContent = '';
  hud();
}
// 当前用哪一份分数：学曲子模式按“一遍”统计（跨页），视奏练习按每首统计
function scKey() { return LM.active ? 'L' : (P.mode === 'follow' ? P.curEx : P.visEx); }
function barStat(sc, bar) { if (!sc.bars || !bar) return null; const k = bar.gidx ?? bar.bi; return (sc.bars[k] = sc.bars[k] || { exp: 0, hit: 0, wrong: 0 }); }
function sweepMisses(t) {
  if (!MIDI.connected) return;
  const sc = SC[scKey()]; if (!sc) return;
  const W = 0.25 * factor();
  while (sc.idx < sc.exp.length && sc.exp[sc.idx].t0 < t - W) {
    const x = sc.exp[sc.idx];
    if (!x.hit) { sc.miss++; if (x.e.el) x.e.el.classList.add('miss'); }
    const bs = barStat(sc, x.e.bar); if (bs) { bs.exp++; if (x.hit) bs.hit++; }
    sc.idx++;
  }
}
const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const noteName = (m) => NOTE_NAMES[m % 12] + (Math.floor(m / 12) - 1);
// MIDI 状态小窗：最近收到的音、实时分数、上一首成绩（手机横屏时顶栏状态被隐藏，所以单独放一个）
// 按下的键名：按着的键都显示（和弦一起显示），全部松开后再留 2 秒，方便判断连线、键盘移调有没有问题
const HUD = { note: '', noteT: 0, last: '', held: new Set() };
function hudKeys() { HUD.note = [...HUD.held].sort((a, b) => a - b).map(noteName).join(' ') || HUD.note; HUD.noteT = performance.now(); hud(); }
const hudKeyOn = () => HUD.held.size > 0 || (HUD.note && performance.now() - HUD.noteT < 2000);
function hud() {
  const el = document.getElementById('midiHud'); if (!el) return;
  if (!MIDI.connected && !LM.active) { el.classList.remove('on'); return; }
  const parts = [];
  if (!MIDI.connected) { el.innerHTML = `<span>${LM.hud}</span>`; el.classList.add('on'); return; }   // 学曲子模式、没连 MIDI：只显示练习进度
  if (hudKeyOn()) parts.push('<b class="hudkey">🎹 ' + HUD.note + '</b>'); else parts.push('🎹');
  const sc = SC[scKey()];
  if (P.playing && sc && sc.exp.length) parts.push(`✓${sc.hit} ✗${sc.miss} 错${sc.wrong}` + (sc.short ? ` 抬早${sc.short}` : '') + (P.mode === 'follow' && sc.tim && sc.tim.length ? ` 不准时${sc.tbad}` : ''));
  else if (!P.playing) parts.push('按 ▶ 播放后跟着弹');
  if (LM.active && LM.hud) parts.push(LM.hud);
  else if (HUD.last) parts.push(HUD.last);
  el.innerHTML = parts.map((x) => `<span>${x}</span>`).join('');
  el.classList.add('on');
}
setInterval(() => { if (HUD.note && !hudKeyOn()) { HUD.note = ''; hud(); } }, 250);
function onNoteOn(m, vel) {
  keyHl(m, true, 'user');
  HUD.held.add(m); hudKeys();
  if (!P.playing && !INF.active && !onNoteOn.hinted) { onNoteOn.hinted = true; toast('已收到琴键：按 ▶ 播放后跟着弹，弹对变绿、漏掉变红；想让光标等你，在设置里打开“等待模式”'); }
  if (S.settings.midiSound && AU.ctx) AU.note(m, AU.ctx.currentTime, 0.6, 0.4 + vel / 200);
  if (INF.active) return infNoteOn(m);   // 无限视奏自己判（见 inf.js）
  if (!P.playing) return;
  if (LM.active && planListening()) return;   // “先听一遍”这一步不评分
  if (P.mode === 'follow') return followNote(m);
  const sc = SC[scKey()]; if (!sc) return;
  const t = posT0(AU.ctx.currentTime);
  if (P.countIn && t < P.countIn.to - 0.25 * factor()) return;   // 预备拍里按的键不算
  { const cx = !LM.active && S.exs[P.visEx]; if (cx && t < cx.bars[0].t0 - 0.25 * factor()) return; }   // 接下一首（或重弹）时的预备拍也一样
  const W = 0.25 * factor();
  let found = null;
  for (let i = Math.max(0, lowerBound(sc.exp, t - W)); i < sc.exp.length && sc.exp[i].t0 <= t + W; i++) {
    const x = sc.exp[i]; if (!x.hit && x.midi === m) { found = x; break; }
  }
  if (found) {
    found.hit = true; sc.hit++; toastUnstick();
    // 记下这个键最早什么时候可以抬起来（抬早了算错，见 onNoteOff）
    if (found.len0 && !found.stacc && !LM.active) {
      const f = factor(), need = HOLD_FRAC * found.len0;
      if (found.len0 > found.beat0 * 1.01) MIDI.down.set(m, { sc, x: found, until: AU.ctx.currentTime + (found.t0 + need - t) / f });
    }
    found.e.hitN = (found.e.hitN || 0) + 1;
    if (found.e.el && found.e.hitN >= found.e.notes.length) { found.e.el.classList.remove('miss', 'early'); found.e.el.classList.add('hit'); }
  } else { sc.wrong++; const bs = barStat(sc, locateBar(t)); if (bs) bs.wrong++; }
  updateLiveScore();
}
// 时值没弹够就抬手（例如二分音符弹成四分音符）也算错。判得宽：只查比一拍（四分音符）长的音，
// 从谱上的起拍点算起按够时值的 60% 就算对；四分音符和更短的音、跳音不查；等待模式没有固定速度，也不查。
const HOLD_FRAC = 0.6;
function onNoteOff(m) {
  keyHl(m, false, 'user');
  if (HUD.held.delete(m)) hudKeys();
  if (INF.active) return infNoteOff(m);
  const h = MIDI.down.get(m); if (!h) return;
  MIDI.down.delete(m);
  if (h.follow) {   // 学曲子等待模式（按原速判）：从自己按下去的时刻算
    if (!P.playing || P.mode !== 'follow' || h.sc !== SC[scKey()] || performance.now() / 1000 >= h.until) return;
    h.sc.short++; if (h.e.el) { h.e.el.classList.remove('hit'); h.e.el.classList.add('early'); }
    return updateLiveScore();
  }
  if (!P.playing || P.mode !== 'play' || !AU.ctx || h.sc !== SC[scKey()]) return;
  if (AU.ctx.currentTime >= h.until) return;
  h.sc.short++; h.x.short = true;
  const el = h.x.e.el; if (el) { el.classList.remove('hit'); el.classList.add('early'); }
  updateLiveScore();
}
function updateLiveScore() {
  const sc = SC[scKey()]; if (!sc) return;
  hud();
}
// 这一首的正确率（取整，和显示的一样）；没有评分时返回 null
function exPct(gi) {
  const sc = SC[gi];
  if (LM.active || !MIDI.connected || !sc || !sc.exp.length) return null;
  return sc.hit >= sc.exp.length ? 100 : Math.min(99, Math.round((100 * sc.hit) / sc.exp.length));   // 差一个音也不显示成 100%
}
// 过关：每个该弹的音都弹对，一个错键都没有，也没有哪个音抬早
function exPass(gi) { return exPct(gi) >= PASS_PCT && SC[gi].wrong === 0 && !SC[gi].short; }
function showScore(gi, again) {
  if (LM.active) return;
  const sc = SC[gi]; if (!sc || !MIDI.connected) return;
  const tot = sc.exp.length; if (!tot) return;
  const pct = sc.hit >= tot ? 100 : Math.min(99, Math.round((100 * sc.hit) / tot));
  if (sc.hit + sc.miss === 0) return;
  const el = document.getElementById('sc' + gi);
  const sh = sc.short || 0;
  if (el) el.textContent = `正确率 ${pct}%  错音 ${sc.wrong}` + (sh ? `  抬早 ${sh}` : '');
  const ex = S.exs[gi];
  const name = ex ? `${LEVELS[ex.li].name} 练习 ${ex.ei + 1}` : '上一首';
  HUD.last = `${name}：${pct}%`;
  toast(`${name}：正确率 ${pct}%（弹对 ${sc.hit}/${tot}，错音 ${sc.wrong}${sh ? `，抬早 ${sh}` : ''}）` + (again ? (pct < PASS_PCT ? `，没到 ${PASS_PCT}%` : sc.wrong ? `，有 ${sc.wrong} 个错键` : `，有 ${sh} 个音没弹够时值就抬手了`) + '，再弹一遍' : ''), true);
  if (!P.playing) toast._t = setTimeout(toastUnstick, 10000);
  hud();
}
// 打开页面时自动连（auto），没发现键盘就每 3 秒重新连一次，点屏幕时也重新连一次；点“🎹 连接 MIDI 键盘”每次都重新连
// （不重用上一次的连接：有的 iOS 上的 Web MIDI 实现，连上以后再插的键盘收不到，要重新连才行）
async function connectMidi(auto) {
  if (!navigator.requestMIDIAccess) { toast('当前浏览器不支持 Web MIDI，请用 Chrome / Edge 打开'); return; }
  if (MIDI.pending) return;
  MIDI.pending = true;
  let acc;
  try { acc = await navigator.requestMIDIAccess(); }
  catch (e) {   // 自动连接失败（例如嵌在别的网页里不给用 MIDI）：只写在设置里，不弹提示打扰
    MIDI.pending = false; MIDI.denied = true;
    if (auto) document.getElementById('midiDiag').textContent = 'MIDI：自动连接失败（' + e.message + '），可以点下面的“🎹 连接 MIDI 键盘”再试。';
    else toast('无法访问 MIDI：' + e.message);
    return;
  }
  MIDI.pending = false; MIDI.denied = false;
  if (MIDI.access && MIDI.access !== acc) {   // 放掉上一次的连接，免得同一下按键收到两遍
    const old = MIDI.access;
    try { old.onstatechange = null; old.inputs.forEach((inp) => { inp.onmidimessage = null; try { inp.removeEventListener && inp.removeEventListener('midimessage', midiHandle); } catch (e) { } MIDI.bound.delete(inp); }); } catch (e) { }
  }
  MIDI.access = acc;
  let first = true;
  const bind = () => {
    if (MIDI.access !== acc) return;
    const names = [];
    acc.inputs.forEach((inp) => {
      names.push(inp.name || '键盘');
      // 有些 iOS 上的 Web MIDI 实现只支持其中一种写法，两种都挂上；同一个事件对象只处理一次
      // 设备状态一变 bind 就会再跑一遍：每个输入口只挂一次，否则同一下按键会被处理好几遍（多出来的几遍都被记成错键）
      inp.onmidimessage = midiHandle;
      if (inp.addEventListener && !MIDI.bound.has(inp)) { MIDI.bound.add(inp); try { inp.addEventListener('midimessage', midiHandle); } catch (e) { } }
    });
    const n = names.length, was = MIDI.connected;
    MIDI.connected = n > 0; MIDI.names = names.join('、');
    if (!MIDI.connected) { MIDI.down.clear(); HUD.held.clear(); }
    document.getElementById('bMidi').textContent = n ? `🎹 已连接 ${n} 个 MIDI 设备（点一下重新连接）` : '🎹 未发现 MIDI 设备（插上后会自动连接）';
    midiDiagUpdate();
    if (MIDI.connected !== was) toast(MIDI.connected ? `已连接 MIDI 键盘：${MIDI.names}。按任意键，顶栏会显示键名` : 'MIDI 键盘断开了：重新插上会自动连接');
    else if (first && !auto) toast(MIDI.connected ? `已重新连接：${MIDI.names}` : '没发现 MIDI 键盘：检查线有没有插好，插上后会自动连接');
    first = false;
    document.getElementById('cFollow').disabled = !MIDI.connected;
    if (LM.active) { learnHudUpdate(); learnUpdatePanel(); }
    if (MIDI.connected && P.playing && P.mode === 'play' && AU.ctx && (!SC[P.visEx] || !SC[P.visEx].exp.length)) resetScore(P.visEx, posT0(AU.ctx.currentTime));
    hud();
  };
  bind(); acc.onstatechange = bind;
}
// 设置里的 MIDI 一行：连上了哪些设备、一共收到多少个 MIDI 信号（琴键、踏板等）。
// 连上了、按键时这个数不变，说明信号没到页面（线、转接头、琴的 USB 设置）；数在变但不显示键名，是页面的问题。
function midiDiagUpdate() {
  const el = document.getElementById('midiDiag'); if (!el) return;
  el.textContent = MIDI.connected ? `MIDI：已连接 ${MIDI.names}，收到信号 ${MIDI.msgs || 0} 个` : `MIDI：浏览器支持，还没发现键盘，插上后会自动连接（收到信号 ${MIDI.msgs || 0} 个）`;
}
setInterval(() => {
  if (MIDI.msgsShown !== MIDI.msgs) { MIDI.msgsShown = MIDI.msgs; midiDiagUpdate(); }
  if (MIDI.access && !MIDI.connected && !MIDI.pending && !MIDI.denied && !document.hidden && (MIDI.retryN = (MIDI.retryN || 0) + 1) % 6 === 0) connectMidi(true);   // 没发现键盘：每 3 秒重连一次
}, 500);
document.addEventListener('pointerdown', () => { if (MIDI.access && !MIDI.connected && !MIDI.pending) connectMidi(true); }, true);
const FOL = { idx: 0, need: new Set(), got: new Set(), timer: null, x: 0 };
function startFollow() {
  P.mode = 'follow'; P.playing = true;
  const ex = S.exs[S.cur.ex];
  FOL.idx = lowerBound(S.ons, ex.bars[S.cur.bar].t0);
  if (LM.active) FOL.idx = lowerBound(S.ons, learnFollowStartT0());
  prepFollow();
  updatePlayBtn();
}
function prepFollow() {
  if (FOL.timer) { clearTimeout(FOL.timer); FOL.timer = null; }
  const o = S.ons[FOL.idx];
  if (!o && LM.active) { learnFollowPassEnd(); return; }
  if (!o && !LM.active && !S.settings.loop && S.settings.cont && exPct(P.curEx) !== null && !exPass(P.curEx)) {   // 最后一首没过关：也重弹
    showScore(P.curEx, true); FOL.idx = lowerBound(S.ons, S.exs[P.curEx].startT0); resetScore(P.curEx); return prepFollow();
  }
  if (!o) { showScore(P.curEx); stopPlay(false); return; }   // 整份谱的最后一首弹完：也显示成绩
  ensureRendered(o.ex);
  if (LM.active && (o.t0 >= LM.endT0 - 1e-6 || !o)) { learnFollowPassEnd(); return; }
  if (LM.active && o.ex !== P.curEx) P.curEx = o.ex;
  if (o.ex !== P.curEx) {
    const again = !S.settings.loop && S.settings.cont && exPct(P.curEx) !== null && !exPass(P.curEx);
    showScore(P.curEx, again);
    if (S.settings.loop || again) { const ex = S.exs[P.curEx]; FOL.idx = lowerBound(S.ons, ex.startT0); resetScore(P.curEx); return prepFollow(); }
    if (!S.settings.cont) { S.cur = { ex: o.ex, bar: 0 }; stopPlay(false); return; }
    P.curEx = o.ex; resetScore(o.ex);
  }
  FOL.need = followNeedOf(o); FOL.got = new Set(); FOL.t1 = null;
  for (const e of o.evs) if (practiceHand(e.hand) && e.el) e.el.classList.add('expect');
  updateStatus(o.bar);
  if (FOL.need.size && LM.active) FOL.timer = setTimeout(followHint, 3000);
  if (!FOL.need.size) {
    playOthers(o);
    const nx = S.ons[FOL.idx + 1];
    const gap = nx ? Math.min(2, (nx.t0 - o.t0) / factor()) : 0.5;
    FOL.timer = setTimeout(() => { FOL.idx++; prepFollow(); }, gap * 1000);
  }
}
// 学曲子的等待模式：3 秒没按对，App 轻轻弹一下还没按的音，并在屏幕键盘上亮出来；之后每 4 秒再提示一次
function followHint() {
  FOL.timer = null;
  if (!P.playing || P.mode !== 'follow' || !AU.ctx) return;
  const now = AU.ctx.currentTime;
  for (const m of FOL.need) {
    if (FOL.got.has(m)) continue;
    AU.note(m, now, 0.9, 0.45);
    keyHl(m, true); setTimeout(() => keyHl(m, false), 1200);
  }
  FOL.timer = setTimeout(followHint, 4000);
}
function playOthers(o) {
  if (!AU.ctx) return;
  const now = AU.ctx.currentTime;
  const ex = S.exs[o.ex];
  for (const e of o.evs) {
    if (practiceHand(e.hand) || !handPlays(e.hand)) continue;   // 等待模式：自己弹的手不由 App 出声
    const dur = e.dur * spt(ex) / factor();
    e.notes.forEach((n) => { if (!n.tieStop) AU.note(n.midi, now, (n.tieDur || e.dur) * spt(ex) / factor(), 0.55); });
    P.vq.push({ on: now, off: now + dur, n: e, midi: e.notes[0].midi, started: false });
  }
}
// 这个起音点上自己那只手要按的键（连音线后半不用再按）
function followNeedOf(o) {
  const s = new Set();
  for (const e of o.evs) if (practiceHand(e.hand)) e.notes.forEach((n) => { if (!n.tieStop) s.add(n.midi); });
  return s;
}
function followNote(m) {
  const sc = SC[scKey()];
  // 光标停在自己这只手没有音的地方（例如只练右手时，只有左手有音的拍子）时，App 在按节奏自己往前走；
  // 这时按下的如果正是下一个该弹的音，就直接跳过去算对，不当成错音
  if (!FOL.need.has(m) && !FOL.need.size) {
    const cur = S.ons[FOL.idx];
    for (let j = FOL.idx + 1; cur && j < S.ons.length; j++) {
      const o = S.ons[j];
      if (LM.active ? o.t0 >= LM.endT0 - 1e-6 : o.ex !== cur.ex) break;
      const nd = followNeedOf(o);
      if (!nd.size) continue;
      if (nd.has(m)) { FOL.idx = j; prepFollow(); return followNote(m); }
      break;
    }
  }
  if (FOL.need.has(m)) {
    if (!FOL.got.size) FOL.t1 = performance.now() / 1000;   // 这个起音点按下第一个键的时刻（和弦按得不齐也从第一个算）
    FOL.got.add(m); toastUnstick();
    // 学曲子按原速判：比四分音符长的音（跳音除外）要按够原速时值的六成才能抬手，和分级练习一样（见 onNoteOff）
    if (sc && LM.active && learnTimed()) {
      const o = S.ons[FOL.idx], k = spt(S.exs[o.ex]);
      for (const e of o.evs) if (practiceHand(e.hand) && e.art !== 'a.') for (const n of e.notes) {
        if (n.midi !== m || n.tieStop) continue;
        const len = (n.tieDur || e.dur) * k;
        if (len > 24 * k * 1.01) MIDI.down.set(m, { sc, e, follow: true, until: performance.now() / 1000 + HOLD_FRAC * len });
      }
    }
    if ([...FOL.need].every((x) => FOL.got.has(x))) {
      const o = S.ons[FOL.idx];
      // 学曲子按原速判节拍：和上一个起音点隔的时间与谱上（原速）差太多，这个音画成橙色
      let late = false;
      if (sc && sc.tim && LM.active && learnTimed()) {
        const p = sc.tim[sc.tim.length - 1];
        if (p) { late = Math.abs(FOL.t1 - p.at - (o.t0 - p.t0)) > TIM.win; if (late) sc.tbad++; }
        sc.tim.push({ t0: o.t0, at: FOL.t1 });
      }
      for (const e of o.evs) if (practiceHand(e.hand) && e.el) { e.el.classList.remove('expect'); e.el.classList.add(late ? 'early' : 'hit'); }
      if (sc) { sc.hit += FOL.need.size; const bs = barStat(sc, o.bar); if (bs) { bs.exp += FOL.need.size; bs.hit += FOL.need.size; } }
      playOthers(o);
      FOL.idx++; prepFollow();
    }
  } else { if (sc) { sc.wrong++; const bs = barStat(sc, S.ons[FOL.idx] && S.ons[FOL.idx].bar); if (bs) bs.wrong++; } flashKey(m); }
  updateLiveScore();
}
function flashKey(m) { const k = KBD.keys[m]; if (!k) return; k.classList.add('bad'); setTimeout(() => k.classList.remove('bad'), 250); }
function followFrame(dt) {
  const o = S.ons[FOL.idx]; if (!o) return;
  const bar = o.bar;
  if (!S.rendered.has(bar.ex) || !S.rendered.has(bar.ex + 1)) { ensureRendered(bar.ex); ensureRendered(bar.ex + 1); }
  const x = cursorXForBar(bar, o.pos);
  FOL.x = cursor.sys === bar.sysIdx ? lerp(FOL.x, x, Math.min(1, dt * 14)) : x;
  if (S.settings.scroll && bar.ex !== P.shownEx) flipTo(bar.ex);
  setCursor(bar.sysIdx, FOL.x, false);
  cursor.badge.style.display = 'none';
}

/* ======================= 屏幕键盘 ======================= */
const KBD = { keys: {} };
function buildKeyboard() {
  const box = document.getElementById('kbd'); box.innerHTML = '';
  const inner = document.createElement('div'); inner.className = 'kin'; box.appendChild(inner);
  const whites = []; for (let m = 21; m <= 108; m++) if (![1, 3, 6, 8, 10].includes(m % 12)) whites.push(m);
  const ww = 100 / whites.length;
  whites.forEach((m, i) => { const k = document.createElement('div'); k.className = 'k w' + (m === 60 ? ' c4' : ''); k.style.left = i * ww + '%'; k.style.width = ww + '%'; inner.appendChild(k); KBD.keys[m] = k; });
  for (let m = 21; m <= 108; m++) if ([1, 3, 6, 8, 10].includes(m % 12)) {
    const wi = whites.indexOf(m - 1);
    const k = document.createElement('div'); k.className = 'k b'; k.style.left = (wi + 1) * ww - ww * 0.32 + '%'; k.style.width = ww * 0.64 + '%'; inner.appendChild(k); KBD.keys[m] = k;
  }
}

/* ======================= UI ======================= */
function $(id) { return document.getElementById(id); }
function escHtml(t) { return String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function toast(msg, sticky) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t);
  toast.sticky = !!sticky;
  if (!sticky) toast._t = setTimeout(() => t.classList.remove('show'), 3200);
}
// 一首的成绩留在屏幕上，直到在下一首（或重弹的这一首）里弹对第一个音；没在播放时 10 秒后自己消失
function toastUnstick() { if (!toast.sticky) return; toast.sticky = false; clearTimeout(toast._t); $('toast').classList.remove('show'); }
function updatePlayBtn() { const on = INF.active ? INF.run : P.playing; $('bPlay').innerHTML = on ? '❚❚ 暂停' : (INF.active ? '▶ 开始' : '▶ 播放'); $('bPlay').classList.toggle('on', on); hud(); }
function updateSpeedLabel() {
  const ex = INF.active ? infReadBar()?.ex : S.exs[P.playing ? P.curEx : S.cur.ex];   // 无限视奏：正在读的小节的速度
  const bpm = ex ? Math.round(ex.bpm * factor()) : 0;
  $('spdTxt').innerHTML = `${S.settings.speed}%` + (ex ? `<span class="bpm"> · ♩=${bpm}</span>` : '');
  $('spd').value = S.settings.speed;
}
function updateStatus(bar) {
  const ex = S.exs[bar.ex];
  if (ex.learn) { $('status').innerHTML = `<b>${escHtml(ex.title)}</b> <span class="long">第 </span>${bar.num}/${ex.nBarsTotal}<span class="long"> 小节</span>`; updateSpeedLabel(); return; }
  const L = LEVELS[ex.li];
  $('status').innerHTML = `<b>${L.name}</b> <span class="long">练习 </span>${ex.ei + 1}/${exCount(ex.li)} · <span class="long">第 </span>${bar.bi + 1}/${ex.bars.length}<span class="long"> 小节</span>`;
  levelPosSave(ex);
  if ($('selLevel').value !== String(ex.li)) $('selLevel').value = String(ex.li);
  fillSelEx(ex.li);
  if ($('selEx').value !== String(ex.ei)) $('selEx').value = String(ex.ei);
  updateSpeedLabel();
}
function seek(exI, barI, scroll = true) {
  const was = P.playing;
  if (was) stopPlay(false);
  S.cur = { ex: clamp(exI, 0, S.exs.length - 1), bar: barI };
  placeIdleCursor();
  const bar = S.exs[S.cur.ex].bars[barI];
  if (scroll) flipTo(S.cur.ex);
  saveSettings();
  if (was) startPlay();
}
// 每一级各自记住上次练到第几首（按级别名字记，级别顺序变了也不乱）；换级别、重新打开时回到那一首。
// 弹过关自动进下一首时，记下的就是“下一首”，也就是上次完成的那首的后面一首。
const LPOS = { data: null, last: null };
function levelPosAll() { if (!LPOS.data) { try { LPOS.data = JSON.parse(localStorage.getItem('sr.levelPos') || '{}') || {}; } catch (e) { LPOS.data = {}; } } return LPOS.data; }
function levelPosGet(li) { const v = levelPosAll()[LEVELS[li].name]; return Number.isFinite(v) ? clamp(v | 0, 0, exCount(li) - 1) : 0; }
function levelPosSave(ex) {
  const d = levelPosAll(), name = LEVELS[ex.li].name, prev = LPOS.last;
  LPOS.last = ex.li;
  // 连着弹、从上一级最后一首接到这一级第一首：不把这一级原来记的位置冲掉
  if (P.playing && ex.ei === 0 && prev !== null && prev !== ex.li && d[name] > 0) LPOS.skip = ex.li;
  if (LPOS.skip === ex.li && ex.ei === 0 && P.playing) return;
  LPOS.skip = null;
  if (d[name] === ex.ei) return;
  d[name] = ex.ei;
  try { localStorage.setItem('sr.levelPos', JSON.stringify(d)); } catch (e) { }
}
// 上次停在哪一级。级别前面先后加过“节奏”“基础和弦”两级，旧版记下的编号要往后挪
function lastLevel() {
  try {
    const v4 = localStorage.getItem('sr.lastLevel4');
    if (v4 !== null) return clamp(parseInt(v4, 10) || 0, 0, LEVELS.length - 1);
    const v3 = localStorage.getItem('sr.lastLevel3'), v2 = localStorage.getItem('sr.lastLevel2'), v1 = localStorage.getItem('sr.lastLevel');
    let v = 0;
    if (v3 !== null) v = parseInt(v3, 10) || 0;
    else if (v2 !== null) { v = parseInt(v2, 10) || 0; if (v >= 1) v++; }
    else if (v1 !== null) v = (parseInt(v1, 10) || 0) + 2;
    if (v >= 2) v++;   // 第 3 级插入了“感受和弦进行”
    return clamp(v, 0, LEVELS.length - 1);
  } catch (e) { return 0; }
}
function saveSettings() { try { localStorage.setItem('sr.settings', JSON.stringify(S.settings)); if (!LM.active) localStorage.setItem('sr.lastLevel4', String(S.exs[S.cur.ex]?.li ?? 0)); } catch (e) { } }
function loadSettings() {
  // 矮屏（手机横屏）默认不显示屏幕键盘，把高度留给谱面
  S.settings.kbd = Math.min(window.innerWidth, window.innerHeight) >= 520;
  try { const s = JSON.parse(localStorage.getItem('sr.settings') || 'null'); if (s) Object.assign(S.settings, s); } catch (e) { }
  S.settings.follow = false;
}
function applySettingsToUI() {
  const st = S.settings;
  $('cMetro').checked = st.metro; $('selSound').value = st.sound; $('selHand').value = st.hand; $('cLoop').checked = st.loop;
  $('cCont').checked = st.cont; $('cScroll').checked = st.scroll; $('cKbd').checked = st.kbd; $('cFing').checked = st.fing !== false; $('vol').value = st.vol; $('zoom').value = st.scale;
  $('cMidiSound').checked = st.midiSound; $('selCount').value = String(st.countIn || 1);
  document.body.classList.toggle('nokbd', !st.kbd);
  updateHandDim();
  updateSpeedLabel();
}
async function regenerate(seed, keepLevel) {
  const lvl = keepLevel ?? 0;
  if (P.playing) stopPlay(false);
  $('loading').classList.add('show');
  await new Promise((r) => setTimeout(r, 20));
  const t0 = performance.now();
  generateAll(seed);
  const t1 = performance.now();
  await renderAll((f) => { $('loadBar').style.width = Math.round(f * 100) + '%'; });
  const t2 = performance.now();
  window.__perf = { gen: t1 - t0, render: t2 - t1 };
  $('loading').classList.remove('show');
  $('seedTxt').textContent = `谱号 #${seed}`;
  try { history.replaceState(null, '', '#' + seed); } catch (e) { }
  S.cur = { ex: S.levelStart[lvl] + levelPosGet(lvl), bar: 0 };
  cursor.lastSys = -1;
  placeIdleCursor();
  flipTo(S.cur.ex);
}
// “练习”下拉列表：曲子视奏级的首数和其他级别不同，换级别时按这一级的首数重填
function fillSelEx(li) {
  const selEx = $('selEx'), n = exCount(li);
  if (selEx.options.length === n) return;
  selEx.innerHTML = '';
  for (let i = 0; i < n; i++) { const o = document.createElement('option'); o.value = i; o.textContent = `${i + 1}/${n}`; selEx.appendChild(o); }
}
function initUI() {
  const sel = $('selLevel');
  LEVELS.forEach((L, i) => { const o = document.createElement('option'); o.value = i; o.textContent = L.name; sel.appendChild(o); });
  sel.onchange = () => { fillSelEx(+sel.value); seek(S.levelStart[+sel.value] + levelPosGet(+sel.value), 0); };
  const selEx = $('selEx');
  fillSelEx(0);
  selEx.onchange = () => { seek(S.levelStart[+sel.value] + +selEx.value, 0); selEx.blur(); };
  // 录音分析页：整页嵌在主页里（iframe），和单独打开 record.html 是同一份
  $('bRec').onclick = () => {
    if (P.playing) stopPlay(true);
    const f = $('recFrame');
    if (!f.dataset.on) { f.dataset.on = '1'; f.srcdoc = window.RECORD_HTML; }
    $('recOv').hidden = false;
  };
  $('recClose').onclick = () => { $('recOv').hidden = true; };
  $('bPlay').onclick = () => (INF.active ? infToggle() : P.playing ? stopPlay(true) : startPlay());
  $('bPrev').onclick = () => INF.active || seek((P.playing ? P.curEx : S.cur.ex) - (S.cur.bar > 0 && !P.playing ? 0 : 1), 0);
  $('bNext').onclick = () => INF.active || seek((P.playing ? P.curEx : S.cur.ex) + 1, 0);
  $('spd').oninput = (e) => setSpeed(+e.target.value);
  $('spdDn').onclick = () => setSpeed(clamp(S.settings.speed - 5, 30, 150));
  $('spdUp').onclick = () => setSpeed(clamp(S.settings.speed + 5, 30, 150));
  $('cMetro').onchange = (e) => { S.settings.metro = e.target.checked; saveSettings(); };
  $('selSound').onchange = (e) => { S.settings.sound = e.target.value; saveSettings(); };
  $('selHand').onchange = (e) => { S.settings.hand = e.target.value; saveSettings(); updateHandDim(); };
  $('cLoop').onchange = (e) => { S.settings.loop = e.target.checked; saveSettings(); };
  $('cCont').onchange = (e) => { S.settings.cont = e.target.checked; saveSettings(); };
  $('cScroll').onchange = (e) => { S.settings.scroll = e.target.checked; saveSettings(); };
  $('cFing').onchange = (e) => { S.settings.fing = e.target.checked; saveSettings(); rerender(); };
  $('cKbd').onchange = (e) => { S.settings.kbd = e.target.checked; document.body.classList.toggle('nokbd', !e.target.checked); saveSettings(); rerender(); };
  $('selCount').onchange = (e) => { S.settings.countIn = +e.target.value; saveSettings(); if (P.playing) stopPlay(true); buildTimeline(); computeSystemGeometry(); };
  $('cMidiSound').onchange = (e) => { S.settings.midiSound = e.target.checked; saveSettings(); };
  $('vol').oninput = (e) => { S.settings.vol = +e.target.value; AU.setVol(S.settings.vol / 100); saveSettings(); };
  $('zoom').onchange = (e) => { S.settings.scale = +e.target.value; saveSettings(); rerender(); };
  $('bMidi').onclick = () => connectMidi(false);
  $('cFollow').onchange = (e) => { S.settings.follow = e.target.checked; if (P.playing) { stopPlay(true); } };
  $('bNew').onclick = () => regenerate(Math.floor(Math.random() * 900000) + 100000, S.exs[S.cur.ex].li);
  $('bSet').onclick = () => { $('settings').hidden = !$('settings').hidden; };
  $('bHelp').onclick = () => $('help').classList.add('show');
  $('help').onclick = (e) => { if (e.target.id === 'help' || e.target.classList.contains('close')) $('help').classList.remove('show'); };
  $('score').addEventListener('click', (e) => {
    const sys = e.target.closest('.system'); if (!sys) return;
    const s = S.systems.find((x) => x && x.el === sys); if (!s) return;
    const r = sys.getBoundingClientRect();
    const x = (e.clientX - r.left) / s.zoom;
    let bar = s.bars.find((b) => x >= b.x0 && x < b.x1) || s.bars[s.bars.length - 1];
    if (LM.active && LM.picking) { learnPickBar(bar); return; }
    seek(bar.ex, bar.bi, false);
  });
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' && e.target.type !== 'checkbox' && e.target.type !== 'range') return;
    if (e.target.tagName === 'SELECT') return;
    if (e.code === 'Space') { e.preventDefault(); $('bPlay').click(); }
    else if (e.code === 'ArrowRight' || e.code === 'PageDown') { e.preventDefault(); $('bNext').click(); }
    else if (e.code === 'ArrowLeft' || e.code === 'PageUp') { e.preventDefault(); $('bPrev').click(); }
    else if (e.code === 'ArrowUp') { e.preventDefault(); setSpeed(clamp(S.settings.speed + 5, 30, 150)); }
    else if (e.code === 'ArrowDown') { e.preventDefault(); setSpeed(clamp(S.settings.speed - 5, 30, 150)); }
    else if (e.key === 'm' || e.key === 'M') { $('cMetro').click(); }
    else if (e.key === 'l' || e.key === 'L') { $('cLoop').click(); }
  });
  let rw = window.innerWidth, rh = window.innerHeight, rt = null;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => {
    if (Math.abs(window.innerWidth - rw) > 40 || Math.abs(window.innerHeight - rh) > 60) { rw = window.innerWidth; rh = window.innerHeight; rerender(); }
  }, 400); });
  // 手动滑到哪一页，空闲时“当前练习”就跟到哪一页（按播放即从这一页开始）
  const wrap = $('wrap'); let st = null;
  wrap.addEventListener('scroll', () => { clearTimeout(st); st = setTimeout(() => {
    if (P.playing || performance.now() - (P.flipping || 0) < 400 || !S.exs.length) return;
    const wr = wrap.getBoundingClientRect(); let best = null, bd = 1e9;
    for (const sec of document.querySelectorAll('.ex')) { const d = Math.abs(sec.getBoundingClientRect().top - wr.top); if (d < bd) { bd = d; best = sec; } if (sec.getBoundingClientRect().top > wr.bottom) break; }
    if (!best) return;
    const gi = +best.id.slice(2);
    P.shownEx = gi;
    if (gi !== S.cur.ex) { S.cur = { ex: gi, bar: 0 }; placeIdleCursor(); saveSettings(); }
  }, 160); }, { passive: true });
  // 左右滑动：上一首 / 下一首
  let tx = 0, ty = 0, tt = 0;
  wrap.addEventListener('touchstart', (e) => { const t = e.touches[0]; tx = t.clientX; ty = t.clientY; tt = performance.now(); }, { passive: true });
  wrap.addEventListener('touchend', (e) => {
    const t = e.changedTouches[0]; const dx = t.clientX - tx, dy = t.clientY - ty;
    if (performance.now() - tt < 600 && Math.abs(dx) > 70 && Math.abs(dy) < 45) { (dx < 0 ? $('bNext') : $('bPrev')).click(); }
  }, { passive: true });
  learnInitUI();
  // 切到后台时暂停（iOS 会挂起声音）
  document.addEventListener('visibilitychange', () => { if (document.hidden && P.playing) stopPlay(true); });
}
async function rerender() {
  const was = P.playing; if (was) stopPlay(true);
  if (LM.active) return learnRebuild();
  const cur = { ...S.cur };
  $('loading').classList.add('show');
  await renderAll((f) => { $('loadBar').style.width = Math.round(f * 100) + '%'; });
  $('loading').classList.remove('show');
  S.cur = cur; cursor.lastSys = -1; placeIdleCursor();
  flipTo(cur.ex);
}

async function main() {
  const initHash = location.hash;   // 每首曲子的链接（#pop=… / #z=…），在生成乐谱改写网址之前先记下
  cursor.el = $('cursor'); cursor.badge = $('cbadge');
  // MIDI 状态：设置面板里始终显示一行，方便在 iPhone 等设备上确认浏览器到底有没有提供 Web MIDI
  const midiInfo = () => {
    const g = Object.getOwnPropertyNames(window).filter((n) => /midi/i.test(n));
    const nv = []; for (const k in navigator) if (/midi/i.test(k)) nv.push(k);
    const wk = !!(window.webkit && window.webkit.messageHandlers);
    const ua = (navigator.userAgent.match(/\(([^)]*)\)/) || ['', ''])[1];
    return `req=${typeof navigator.requestMIDIAccess}，nav=${nv.join('/') || '无'}，win=${g.length}，wk=${wk ? '有' : '无'}，${ua}`;
  };
  const midiReady = (late) => {
    document.body.classList.remove('nomidi');
    $('midiDiag').textContent = 'MIDI：浏览器支持' + (late ? '（页面打开后才出现）' : '') + '，正在连接…';
    connectMidi(true);
  };
  if (navigator.requestMIDIAccess) midiReady(false);
  else {
    // iOS 上的 MIDI 浏览器（如 MIDIWeb Browser）可能在页面脚本之后才注入 Web MIDI，这里再等 10 秒
    document.body.classList.add('nomidi');
    $('midiDiag').textContent = 'MIDI：正在检测浏览器是否支持…';
    let tries = 0;
    const poll = setInterval(() => {
      if (navigator.requestMIDIAccess) { clearInterval(poll); midiReady(true); }
      else if (++tries >= 20) { clearInterval(poll); $('midiDiag').textContent = 'MIDI：当前浏览器不支持 Web MIDI（已等 10 秒）。诊断：' + midiInfo(); }
    }, 500);
  }
  $('bRotOk').onclick = () => document.body.classList.add('rot-ok');
  loadSettings();
  buildKeyboard();
  initUI();
  infInitUI();
  $('bClear').onclick = () => {
    if (!confirm('清除这台设备上存的练习进度和设置（每一级练到第几首、无限视奏的水平、学曲子的记录和载入的曲子），恢复成第一次打开的样子？')) return;
    try { for (const k of Object.keys(localStorage)) if (k.startsWith('sr.')) localStorage.removeItem(k); } catch (e) { }
    // 学曲子载入的曲子存在 IndexedDB 里，一起删掉；删完（或 1 秒后）重新打开
    let done = false; const go = () => { if (!done) { done = true; location.reload(); } };
    try { const rq = indexedDB.deleteDatabase('sr-learn'); rq.onsuccess = rq.onerror = rq.onblocked = go; } catch (e) { }
    setTimeout(go, 1000);
  };
  applySettingsToUI();
  const h = parseInt((location.hash || '').slice(1), 10);
  const seed = Number.isFinite(h) && h > 0 ? h : Math.floor(Math.random() * 900000) + 100000;
  const lvl = lastLevel();
  await regenerate(seed, lvl);
  await learnRestore(initHash);
  if (lsGet('sr.mode', 'sight') === 'inf' && !LM.active) await infEnter();   // 上次停在无限视奏：直接回到那里
  requestAnimationFrame(frame);
  // 通过歌曲链接打开时直接看谱，不弹使用说明
  try { if (!localStorage.getItem('sr.seenHelp') && !isSongLink(initHash)) { $('help').classList.add('show'); localStorage.setItem('sr.seenHelp', '1'); } } catch (e) { }
}
window.__SR = { genChords, genFeel, FEEL_PROGS, chordVoice, levelPosGet, onNoteOff, planGo, planStepLabel, planSteps, unrollOrder, pop909ToPiece, pop909clToPiece, get LM() { return LM; }, get INF() { return INF; }, infMap, get SCL() { return SC.L; }, learnPages, parseMusicXML, parseMidi, midiToPiece, unzipMusicXML, inflateJS, learnEnter, learnExit, buildTimeline, renderAll, ensureRendered, AU, MIDI, onNoteOn, FOL, SC, posT0, setSpeed, S, P, genExercise, genRhythm, validatePiece, LEVELS, EX_PER_LEVEL, generateAll, seek, startPlay, stopPlay, buildBarVF, modsWidth };
window.addEventListener('DOMContentLoaded', main);
