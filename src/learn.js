/* =====================================================================
 * 学曲子模式：载入自己的曲谱（MusicXML / .mxl / MIDI），分段循环、速度阶梯、
 * 从后往前、按小节统计易错处、记录进度。曲谱只存在本机（IndexedDB），不上传。
 * ===================================================================== */
const LM = {
  active: false, id: null, piece: null, bars: [], data: null,
  startT0: 0, endT0: 0, passFull: false, picking: null, hud: '', loop: true,
};

/* ---------------- 本机存储 ---------------- */
const IDB = {
  db: null, mem: new Map(),
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((res) => {
      try {
        const rq = indexedDB.open('sr-learn', 1);
        rq.onupgradeneeded = () => rq.result.createObjectStore('pieces');
        rq.onsuccess = () => { this.db = rq.result; res(this.db); };
        rq.onerror = () => res(null);
      } catch (e) { res(null); }
    });
  },
  async put(k, v) {
    const db = await this.open(); this.mem.set(k, v);
    if (!db) return false;
    return new Promise((res) => { try { const tx = db.transaction('pieces', 'readwrite'); tx.objectStore('pieces').put(v, k); tx.oncomplete = () => res(true); tx.onerror = () => res(false); } catch (e) { res(false); } });
  },
  async get(k) {
    if (this.mem.has(k)) return this.mem.get(k);
    const db = await this.open(); if (!db) return null;
    return new Promise((res) => { try { const rq = db.transaction('pieces').objectStore('pieces').get(k); rq.onsuccess = () => res(rq.result ?? null); rq.onerror = () => res(null); } catch (e) { res(null); } });
  },
  async del(k) {
    this.mem.delete(k);
    const db = await this.open(); if (!db) return;
    return new Promise((res) => { try { const tx = db.transaction('pieces', 'readwrite'); tx.objectStore('pieces').delete(k); tx.oncomplete = () => res(); tx.onerror = () => res(); } catch (e) { res(); } });
  },
};
function lsGet(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } }
const pieceList = () => lsGet('sr.pieces', []);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/* ---------------- 解压 .mxl（zip） ---------------- */
async function inflateRaw(data) {
  if (typeof DecompressionStream !== 'undefined') {
    try {
      const ds = new DecompressionStream('deflate-raw');
      const out = await new Response(new Blob([data]).stream().pipeThrough(ds)).arrayBuffer();
      return new Uint8Array(out);
    } catch (e) { /* 老系统不支持 deflate-raw，用下面的纯 JS 版本 */ }
  }
  return inflateJS(data);
}
const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
function inflateJS(src) {
  let pos = 0, bitbuf = 0, bitcnt = 0;
  let out = new Uint8Array(Math.max(1024, src.length * 4)), n = 0;
  const grow = (need) => { if (n + need <= out.length) return; let len = out.length * 2; while (len < n + need) len *= 2; const nb = new Uint8Array(len); nb.set(out.subarray(0, n)); out = nb; };
  const bit = () => { if (!bitcnt) { if (pos >= src.length) throw new Error('压缩数据不完整'); bitbuf = src[pos++]; bitcnt = 8; } const b = bitbuf & 1; bitbuf >>= 1; bitcnt--; return b; };
  const bits = (k) => { let v = 0; for (let i = 0; i < k; i++) v |= bit() << i; return v; };
  const build = (lens) => {
    const counts = new Uint16Array(16), offs = new Uint16Array(16), symbols = new Uint16Array(lens.length);
    for (const l of lens) counts[l]++;
    counts[0] = 0;
    for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1];
    for (let i = 0; i < lens.length; i++) if (lens[i]) symbols[offs[lens[i]]++] = i;
    return { counts, symbols };
  };
  const decode = (h) => {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bit();
      const count = h.counts[len];
      if (code - count < first) return h.symbols[index + (code - first)];
      index += count; first += count; first <<= 1; code <<= 1;
    }
    throw new Error('压缩数据有误');
  };
  let fixedL = null, fixedD = null;
  let last;
  do {
    last = bit();
    const type = bits(2);
    if (type === 0) {
      bitcnt = 0;
      const len = src[pos] | (src[pos + 1] << 8); pos += 4;
      grow(len); out.set(src.subarray(pos, pos + len), n); n += len; pos += len;
      continue;
    }
    let lt, dt;
    if (type === 1) {
      if (!fixedL) {
        const l = new Uint8Array(288); l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
        fixedL = build(l); fixedD = build(new Uint8Array(30).fill(5));
      }
      lt = fixedL; dt = fixedD;
    } else if (type === 2) {
      const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
      const ORD = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
      const cl = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) cl[ORD[i]] = bits(3);
      const ch = build(cl);
      const lens = new Uint8Array(hlit + hdist);
      for (let i = 0; i < hlit + hdist;) {
        const sym = decode(ch);
        if (sym < 16) lens[i++] = sym;
        else if (sym === 16) { const prev = lens[i - 1]; let r = 3 + bits(2); while (r--) lens[i++] = prev; }
        else if (sym === 17) { let r = 3 + bits(3); while (r--) lens[i++] = 0; }
        else { let r = 11 + bits(7); while (r--) lens[i++] = 0; }
      }
      lt = build(lens.subarray(0, hlit)); dt = build(lens.subarray(hlit));
    } else throw new Error('压缩数据有误');
    for (;;) {
      const sym = decode(lt);
      if (sym < 256) { grow(1); out[n++] = sym; }
      else if (sym === 256) break;
      else {
        const li = sym - 257; const len = LBASE[li] + bits(LEXT[li]);
        const ds = decode(dt); const dist = DBASE[ds] + bits(DEXT[ds]);
        grow(len);
        for (let i = 0; i < len; i++) { out[n] = out[n - dist]; n++; }
      }
    }
  } while (!last);
  return out.subarray(0, n);
}
function decodeText(u8) {
  if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8.subarray(2));
  if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8.subarray(2));
  return new TextDecoder('utf-8').decode(u8);
}
async function unzipMusicXML(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let e = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('压缩包已损坏');
  const cnt = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
  const entries = [];
  for (let k = 0; k < cnt; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const lho = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
    entries.push({ name, method, csize, lho });
    p += 46 + nlen + xlen + clen;
  }
  const read = async (en) => {
    const q = en.lho, nlen = dv.getUint16(q + 26, true), xlen = dv.getUint16(q + 28, true);
    const data = u8.subarray(q + 30 + nlen + xlen, q + 30 + nlen + xlen + en.csize);
    if (en.method === 0) return data;
    if (en.method === 8) return inflateRaw(data);
    throw new Error('不支持的压缩方式');
  };
  let target = null;
  const cont = entries.find((x) => x.name === 'META-INF/container.xml');
  if (cont) {
    const m = /full-path="([^"]+)"/.exec(decodeText(await read(cont)));
    if (m) target = entries.find((x) => x.name === m[1]);
  }
  if (!target) target = entries.find((x) => !x.name.startsWith('META-INF') && /\.(xml|musicxml)$/i.test(x.name));
  if (!target) throw new Error('压缩包里没有找到乐谱');
  return decodeText(await read(target));
}

/* ---------------- 乐理小工具 ---------------- */
const MAJ_BY_FIFTHS = { '-7': 'Cb', '-6': 'Gb', '-5': 'Db', '-4': 'Ab', '-3': 'Eb', '-2': 'Bb', '-1': 'F', 0: 'C', 1: 'G', 2: 'D', 3: 'A', 4: 'E', 5: 'B', 6: 'F#', 7: 'C#' };
const MIN_BY_FIFTHS = { '-6': 'Ebm', '-5': 'Bbm', '-4': 'Fm', '-3': 'Cm', '-2': 'Gm', '-1': 'Dm', 0: 'Am', 1: 'Em', 2: 'Bm', 3: 'F#m', 4: 'C#m', 5: 'G#m', 6: 'D#m' };
function keyFromFifths(f, minor) {
  f = clamp(Math.round(f) || 0, -7, 7);
  return makeKey((minor && MIN_BY_FIFTHS[f]) || MAJ_BY_FIFTHS[f]);
}
const TS_CACHE = {};
function makeTS(n, d) {
  const name = `${n}/${d}`;
  if (TS_CACHE[name]) return TS_CACHE[name];
  const comp = d === 8 && n % 3 === 0 && n >= 6;
  const len = (n * 96) / d;
  return (TS_CACHE[name] = { name, n, d, len, beat: comp ? 36 : 96 / d, strong: [0], comp });
}
const TYPE_CODE = { breve: 'w', whole: 'w', half: 'h', quarter: 'q', eighth: '8', '16th': '16', '32nd': '32', '64th': '64', '128th': '64' };
const TYPE_TICKS = { breve: 192, whole: 96, half: 48, quarter: 24, eighth: 12, '16th': 6, '32nd': 3, '64th': 1.5, '128th': 0.75 };
const ACC_XML = { sharp: '#', flat: 'b', natural: 'n', 'double-sharp': '##', 'sharp-sharp': '##', 'flat-flat': 'bb', 'natural-sharp': '#', 'natural-flat': 'b' };
// 按时值推算记谱（MusicXML 没写 <type> 时用）
function codeFromTicks(t) {
  for (const [v, c, dots] of [[144, 'w', 1], [96, 'w', 0], [72, 'h', 1], [48, 'h', 0], [36, 'q', 1], [24, 'q', 0], [18, '8', 1], [12, '8', 0], [9, '16', 1], [6, '16', 0], [3, '32', 0]]) if (t >= v - 1e-6) return { code: c, dots };
  return { code: '32', dots: 0 };
}
// 根据调号算出每个音要不要标临时记号（MIDI 导入、或 MusicXML 没写 <accidental> 时用）
function computeAccidentals(bars) {
  for (const bar of bars) {
    const sig = bar.key.sig;
    for (const h of ['rh', 'lh']) {
      const st = {};
      const evs = bar[h].filter((e) => !e.rest).sort((a, b) => a.pos - b.pos);
      for (const e of evs) for (const n of e.notes) {
        const cur = n.d in st ? st[n.d] : sig[mod(n.d, 7)];
        if (n.tieStop && n.a === cur) { n.acc = ''; continue; }
        n.acc = n.a !== cur ? ACC[n.a] || '' : '';
        st[n.d] = n.a;
      }
    }
  }
}

/* ---------------- MusicXML ---------------- */
const xKids = (el, name) => { const out = []; for (const c of el.children) if (c.localName === name) out.push(c); return out; };
const xKid = (el, name) => { for (const c of el.children) if (c.localName === name) return c; return null; };
const xTxt = (el, name, d) => { const c = el && xKid(el, name); return c ? c.textContent.trim() : d; };
function clefName(c) {
  if (!c) return null;
  const sign = c.sign, line = c.line;
  if (sign === 'F') return 'bass';
  if (sign === 'C') return line === 4 ? 'tenor' : 'alto';
  return 'treble';
}
function parsePart(partEl) {
  let div = 1, keyF = 0, minor = false, tsN = 4, tsD = 4, staves = 1;
  const clefs = {}; const out = []; let tempo = null;
  for (const m of xKids(partEl, 'measure')) {
    const M = { num: m.getAttribute('number'), implicit: m.getAttribute('implicit') === 'yes', notes: [], maxT: 0, fwd: false, bwd: 0, endNums: null, endStop: false };
    let t = 0, lastStart = 0;
    const tk = (x) => (parseFloat(x) || 0) * 24 / div;
    for (const c of m.children) {
      const nm = c.localName;
      if (nm === 'attributes') {
        const dv = xTxt(c, 'divisions'); if (dv) div = parseFloat(dv) || div;
        const st = xTxt(c, 'staves'); if (st) staves = Math.max(staves, +st);
        const k = xKid(c, 'key'); if (k && xKid(k, 'fifths')) { keyF = +xTxt(k, 'fifths', 0); minor = xTxt(k, 'mode', 'major') === 'minor'; }
        const tm = xKid(c, 'time');
        if (tm && xKid(tm, 'beats')) { const b = xTxt(tm, 'beats', '4').split('+').reduce((a, x) => a + (+x || 0), 0); const bt = +xTxt(tm, 'beat-type', '4'); if (b > 0 && bt > 0) { tsN = b; tsD = bt; } }
        for (const cl of xKids(c, 'clef')) {
          const no = +(cl.getAttribute('number') || 1);
          const info = { sign: xTxt(cl, 'sign', 'G'), line: +xTxt(cl, 'line', 0), oct: +xTxt(cl, 'clef-octave-change', 0) };
          (clefs[no] = clefs[no] || []).push({ t, info });   // 小节中间换谱号：从下一小节起生效
        }
      } else if (nm === 'backup') { t -= tk(xTxt(c, 'duration', 0)); if (t < 0) t = 0; }
      else if (nm === 'forward') { t += tk(xTxt(c, 'duration', 0)); M.maxT = Math.max(M.maxT, t); }
      else if (nm === 'note') {
        if (xKid(c, 'grace') || xKid(c, 'cue')) continue;
        const chord = !!xKid(c, 'chord');
        const dur = tk(xTxt(c, 'duration', 0));
        const start = chord ? lastStart : t;
        if (!chord) { lastStart = t; t += dur; M.maxT = Math.max(M.maxT, t); }
        if (c.getAttribute('print-object') === 'no') continue;   // 看不见的音/休止符：当作空档
        const restEl = xKid(c, 'rest');
        const N = { start, dur, chord, staff: +xTxt(c, 'staff', 1), voice: xTxt(c, 'voice', '1'), rest: !!restEl };
        const ty = xTxt(c, 'type');
        if (ty && TYPE_CODE[ty]) { N.code = TYPE_CODE[ty]; N.typeTicks = TYPE_TICKS[ty]; } else { const cf = codeFromTicks(dur); N.code = cf.code; N.dots = cf.dots; N.typeTicks = dur; }
        if (N.dots === undefined) N.dots = xKids(c, 'dot').length;
        N.normTicks = N.typeTicks;
        N.typeTicks *= N.dots === 1 ? 1.5 : N.dots >= 2 ? 1.75 : 1;
        if (restEl) {
          N.mrest = restEl.getAttribute('measure') === 'yes';
          const ds = xTxt(restEl, 'display-step'), dO = xTxt(restEl, 'display-octave');
          if (ds && dO) N.restKey = ds.toLowerCase() + '/' + dO;
        } else {
          const p = xKid(c, 'pitch'); if (!p) continue;    // 打击乐等无音高的音
          const step = xTxt(p, 'step', 'C').toLowerCase(), oct = +xTxt(p, 'octave', 4), alt = Math.round(parseFloat(xTxt(p, 'alter', 0)) || 0);
          N.d = LETTERS.indexOf(step) + 7 * oct; N.a = alt;
          const ac = xTxt(c, 'accidental'); N.acc = ac === undefined ? undefined : ACC_XML[ac] ?? '';
          for (const ti of xKids(c, 'tie')) { if (ti.getAttribute('type') === 'start') N.tieStart = true; if (ti.getAttribute('type') === 'stop') N.tieStop = true; }
          const stem = xTxt(c, 'stem'); if (stem === 'up' || stem === 'down') N.stem = stem;
        }
        const tmod = xKid(c, 'time-modification');
        if (tmod) { N.tupN = +xTxt(tmod, 'actual-notes', 3); N.tupM = +xTxt(tmod, 'normal-notes', 2); const nt = xTxt(tmod, 'normal-type'); if (nt && TYPE_TICKS[nt]) N.normTicks = TYPE_TICKS[nt]; }
        const nots = xKid(c, 'notations');
        if (nots) {
          for (const tp of xKids(nots, 'tuplet')) { if (tp.getAttribute('type') === 'start') N.tupStart = true; if (tp.getAttribute('type') === 'stop') N.tupStop = true; }
          const tech = xKid(nots, 'technical'); const fg = tech && xTxt(tech, 'fingering'); if (fg) N.finger = fg;
          for (const td of xKids(nots, 'tied')) { if (td.getAttribute('type') === 'start') N.tieStart = true; if (td.getAttribute('type') === 'stop') N.tieStop = true; }
        }
        M.notes.push(N);
      } else if (nm === 'barline') {
        const bs = xTxt(c, 'bar-style', '');
        if ((c.getAttribute('location') || 'right') === 'right' && /light-light|light-heavy|heavy-light|heavy-heavy/.test(bs)) M.dbl = true;
        if (xKid(c, 'segno')) M.segno = true;
        if (xKid(c, 'coda')) M.coda = true;
        const rp = xKid(c, 'repeat');
        if (rp) { if (rp.getAttribute('direction') === 'forward') M.fwd = true; else M.bwd = +(rp.getAttribute('times') || 2); }
        const en = xKid(c, 'ending');
        if (en) {
          const ty = en.getAttribute('type');
          if (ty === 'start') M.endNums = (en.getAttribute('number') || '1').split(/[,\s]+/).map(Number).filter((x) => x > 0);
          else M.endStop = true;
        }
      } else if (nm === 'direction' || nm === 'sound') {
        const snd = nm === 'sound' ? c : xKid(c, 'sound');
        // 跳转记号：D.C. / D.S. / Fine / To Coda / Coda / Segno（优先看 <sound>，再看文字）
        if (snd) {
          if (snd.getAttribute('dacapo') === 'yes') M.dc = true;
          if (snd.getAttribute('dalsegno')) M.ds = true;
          if (snd.getAttribute('fine')) M.fine = true;
          if (snd.getAttribute('tocoda')) M.tocoda = true;
          if (snd.getAttribute('coda')) M.coda = true;
          if (snd.getAttribute('segno')) M.segno = true;
        }
        if (nm === 'direction') {
          if (c.getElementsByTagName('segno').length) M.segno = true;
          if (c.getElementsByTagName('coda').length) M.codaSign = true;
          for (const w of c.getElementsByTagName('words')) {
            const t = w.textContent.replace(/\s+/g, ' ').trim();
            if (/^d\.?\s?c\.?(\s|$)|da\s*capo/i.test(t)) M.dc = true;
            else if (/^d\.?\s?s\.?(\s|$)|dal\s*segno/i.test(t)) M.ds = true;
            else if (/to\s*coda/i.test(t)) M.tocoda = true;
            else if (/^fine\.?$/i.test(t)) M.fine = true;
          }
        }
        if (tempo == null && snd && snd.getAttribute('tempo')) tempo = parseFloat(snd.getAttribute('tempo'));
        if (tempo == null && nm === 'direction') {
          const met = c.querySelector('metronome');
          if (met && xKid(met, 'per-minute')) { const bu = xTxt(met, 'beat-unit', 'quarter'); const dots = xKids(met, 'beat-unit-dot').length; tempo = parseFloat(xTxt(met, 'per-minute')) * (TYPE_TICKS[bu] || 24) * (dots ? 1.5 : 1) / 24; }
        }
      }
    }
    M.ts = makeTS(tsN, tsD); M.keyF = keyF; M.minor = minor;
    M.clefStart = {}; M.clefNext = {};
    for (const no of Object.keys(clefs)) {
      const arr = clefs[no]; const atStart = arr.filter((x) => x.t <= 1e-6);
      if (atStart.length) M.clefStart[no] = atStart[atStart.length - 1].info;
      if (arr.length) M.clefNext[no] = arr[arr.length - 1].info;
      clefs[no] = [{ t: 0, info: arr[arr.length - 1].info }];
    }
    out.push(M);
  }
  return { measures: out, staves, tempo };
}
// 反复记号展开：按实际演奏顺序排列小节。
// 支持：反复记号、1/2 房子、D.C. / D.S.（跳回后不再反复，遇到房子走最后一个）、Fine、To Coda → Coda。
// 没有起始反复记号时，回到前一条双小节线（或前一个反复结束处、全曲开头）。
function unrollOrder(R) {
  const n = R.length;
  const segno = R.findIndex((r) => r.segno);
  // Coda：明确的 tocoda 标记 + coda 目标；只有 coda 符号时，第一个当 “To Coda”，最后一个当目标
  const codaMarks = []; R.forEach((r, i) => { if (r.coda || r.codaSign) codaMarks.push(i); });
  let tocoda = new Set(R.map((r, i) => (r.tocoda ? i : -1)).filter((i) => i >= 0));
  let codaT = -1;
  if (tocoda.size) codaT = codaMarks.filter((i) => i > Math.max(...tocoda)).pop() ?? -1;
  else if (codaMarks.length >= 2) { tocoda = new Set([codaMarks[0]]); codaT = codaMarks[codaMarks.length - 1]; }
  const order = []; let i = 0, start = 0, pass = 1, jumped = false, after = false, guard = 0;
  let dcUsed = false, dsUsed = false;
  const done = new Map();
  while (i < n && guard++ < 20000) {
    const r = R[i];
    if (r.fwd && !jumped && !after) { start = i; pass = 1; }
    jumped = false;
    if (r.endNums) {
      let j = i; while (j < n - 1 && !R[j].endStop) j++;
      const skip = after ? !!(R[j + 1] && R[j + 1].endNums) : !r.endNums.includes(pass);
      if (skip) { i = j + 1; continue; }
    }
    order.push(i);
    if (after && r.fine) break;
    if (after && tocoda.has(i) && codaT > i) { i = codaT; continue; }
    if (r.bwd && !after) {
      const c = done.get(i) || 0;
      if (c < r.bwd - 1) { done.set(i, c + 1); pass++; i = start; jumped = true; continue; }
      done.set(i, 0); pass = 1; start = i + 1;
    }
    if (r.dc && !dcUsed) { dcUsed = true; after = true; i = 0; continue; }
    if (r.ds && !dsUsed && segno >= 0) { dsUsed = true; after = true; i = segno; continue; }
    if (r.dbl && !r.bwd && !after) { start = i + 1; pass = 1; }
    i++;
  }
  return order;
}
function parseMusicXML(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('文件内容不是有效的 MusicXML');
  const root = doc.documentElement;
  if (root.localName === 'score-timewise') throw new Error('暂不支持 timewise 格式的 MusicXML，请导出为普通的 MusicXML');
  if (root.localName !== 'score-partwise') throw new Error('不是 MusicXML 乐谱');
  const wt = root.querySelector('work > work-title'), mt = root.querySelector('movement-title');
  let title = (wt && wt.textContent.trim()) || (mt && mt.textContent.trim()) || '';
  const parts = xKids(root, 'part').map((p) => parsePart(p));
  const hasNotes = (P) => P.measures.some((m) => m.notes.some((n) => !n.rest));
  // 选声部：优先用有两行谱表的钢琴声部；否则按谱号把各声部分给右手（高音）和左手（低音）
  let assign = [];
  const piano = parts.findIndex((P) => P.staves >= 2 && hasNotes(P));
  if (piano >= 0) assign.push({ pi: piano, hand: (st) => (st >= 2 ? 'lh' : 'rh') });
  else {
    parts.forEach((P, pi) => {
      if (!hasNotes(P)) return;
      const c = P.measures[0] && (P.measures[0].clefStart[1] || P.measures[0].clefNext[1]);
      let hand = 'rh';
      if (c && (c.sign === 'F' || (c.sign === 'G' && c.oct < 0))) hand = 'lh';
      else if (c && c.sign === 'C') { const ps = []; P.measures.forEach((m) => m.notes.forEach((n) => { if (!n.rest) ps.push(midiOf(n.d, n.a)); })); hand = ps.reduce((a, x) => a + x, 0) / Math.max(1, ps.length) >= 60 ? 'rh' : 'lh'; }
      assign.push({ pi, hand: () => hand });
    });
  }
  if (!assign.length) throw new Error('乐谱里没有找到音符');
  const P0 = parts[assign[0].pi];
  const nM = Math.min(...assign.map((a) => parts[a.pi].measures.length));
  const order = unrollOrder(P0.measures.slice(0, nM));
  const tempo = assign.map((a) => parts[a.pi].tempo).find((x) => x) || parts.map((p) => p.tempo).find((x) => x) || 80;
  const hasAccTags = /<accidental[\s>]/.test(text);
  // 各小节当前的谱号（按右手、左手）
  const clefFor = (a, mi, staff) => {
    const ms = parts[a.pi].measures;
    for (let j = mi; j >= 0; j--) { if (j < mi && ms[j].clefNext[staff]) return ms[j].clefNext[staff]; if (ms[j].clefStart[staff]) return ms[j].clefStart[staff]; }
    return null;
  };
  const bars = [];
  const openTies = new Map();
  order.forEach((mi, k) => {
    const M0 = P0.measures[mi];
    let len = M0.ts.len;
    const maxT = Math.max(...assign.map((a) => parts[a.pi].measures[mi].maxT));
    if (M0.implicit && maxT > 0 && maxT < len) len = maxT;
    if (maxT > len + 1e-6) len = maxT;
    const bar = { num: k + 1, origNum: M0.num, gidx: k, len, ts: M0.ts, key: keyFromFifths(M0.keyF, M0.minor), clef: { rh: 'treble', lh: 'bass' }, rh: [], lh: [] };
    if (piano >= 0) {
      const c1 = clefName(clefFor(assign[0], mi, 1)), c2 = clefName(clefFor(assign[0], mi, 2));
      bar.clef = { rh: c1 === 'bass' ? 'bass' : 'treble', lh: c2 === 'treble' ? 'treble' : 'bass' };
    }
    // 声部编号（每只手内部按出现顺序排）
    const vkeys = { rh: [], lh: [] };
    const lastEv = new Map(), tupOpen = new Map();
    assign.forEach((a, ai) => {
      const M = parts[a.pi].measures[mi];
      for (const N of M.notes) {
        const hand = a.hand(N.staff);
        const vk = ai + ':' + N.staff + ':' + N.voice;
        if (!vkeys[hand].includes(vk)) vkeys[hand].push(vk);
        if (N.chord && lastEv.has(vk) && !N.rest) {
          const e = lastEv.get(vk);
          if (!e.rest && Math.abs(e.pos - N.start) < 1e-6) { e.notes.push(mkNote(N)); continue; }
        }
        const e = { pos: N.start, dur: N.dur, rest: N.rest, code: N.code, dots: N.dots, notes: N.rest ? [] : [mkNote(N)], vk, hand };
        if (N.restKey) e.restKey = N.restKey;
        if (N.stem) e.stem = N.stem;
        if (N.rest && (N.mrest || (N.dur >= len - 1e-6 && N.code === 'w'))) { e.full = true; e.dur = len; }
        if (N.tupN && N.tupN !== N.tupM) {
          let g = tupOpen.get(vk);
          // 一组三连音（或其他连音）：按记谱时值累加，满 actual × normal-type 就结束
          if (!g || N.tupStart) { g = { id: vk + '@' + N.start, sum: 0, target: N.normTicks * N.tupN }; tupOpen.set(vk, g); }
          e.tup = g.id; e.tupN = N.tupN; e.tupM = N.tupM;
          g.sum += N.typeTicks;
          if (N.tupStop || g.sum >= g.target - 1e-6) tupOpen.delete(vk);
        } else tupOpen.delete(vk);
        bar[hand].push(e); lastEv.set(vk, e);
      }
    });
    for (const h of ['rh', 'lh']) {
      for (const e of bar[h]) { e.v = vkeys[h].indexOf(e.vk); delete e.vk; delete e.hand; }
      bar[h].sort((x, y) => x.pos - y.pos || x.v - y.v);
      if (!bar[h].length) bar[h].push({ pos: 0, dur: len, rest: true, full: true, code: 'w', dots: 0, notes: [], v: 0 });
      for (const e of bar[h]) if (!e.rest) e.notes.sort((x, y) => x.d - y.d);
    }
    // 连音线：把前后两个音连起来
    for (const h of ['rh', 'lh']) for (const e of bar[h]) {
      if (e.rest) continue;
      e.notes.forEach((n, i) => {
        const key = h + ':' + n.midi;
        if (n.tieStop) {
          const o = openTies.get(key);
          if (o && o.k >= k - 1) { o.n.tieTo = { e, i }; n.tieFrom = { e: o.e, i: o.i }; openTies.delete(key); }
          else n.tieStop = false;
        }
        if (n.tieStart) openTies.set(key, { e, i, n, k });
      });
    }
    for (const [key, o] of openTies) if (o.k < k) { o.n.tieStart = false; openTies.delete(key); }
    bars.push(bar);
  });
  for (const [, o] of openTies) o.n.tieStart = false;
  finishTies(bars);
  if (!hasAccTags) computeAccidentals(bars);
  if (!title) title = '';
  return { title, bpm: Math.round(clamp(tempo, 30, 240)), bars };
}
function mkNote(N) {
  const n = { d: N.d, a: N.a, midi: midiOf(N.d, N.a) };
  if (N.acc !== undefined) n.acc = N.acc;
  if (N.finger && /^[1-5]$/.test(String(N.finger).trim())) n.fg = +N.finger;   // 原谱自带的指法
  if (N.tieStart) n.tieStart = true;
  if (N.tieStop) n.tieStop = true;
  return n;
}
// 连音线的头一个音：发声时值 = 整条连线的总长
function finishTies(bars) {
  for (const b of bars) for (const h of ['rh', 'lh']) for (const e of b[h]) {
    if (e.rest) continue;
    for (const n of e.notes) {
      if (!n.tieTo || n.tieStop) { if (!n.tieTo) delete n.tieStart; continue; }
      let dur = e.dur, cur = n, guard = 0;
      while (cur.tieTo && guard++ < 64) { const t = cur.tieTo; dur += t.e.dur; cur = t.e.notes[t.i]; }
      n.tieDur = dur;
    }
  }
}

/* ---------------- MIDI ---------------- */
function parseMidi(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const tag = (p) => String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);
  if (tag(0) !== 'MThd') throw new Error('不是 MIDI 文件');
  const hlen = dv.getUint32(4), ntr = dv.getUint16(10), div = dv.getInt16(12);
  if (div <= 0) throw new Error('不支持 SMPTE 计时的 MIDI 文件');
  let p = 8 + hlen;
  const notes = []; let tempo = null, ts = null, key = null; const names = []; const tempos = []; const tsList = [], keyList = [];
  let tr = 0;
  while (p + 8 <= u8.length && tr < ntr) {
    const len = dv.getUint32(p + 4);
    if (tag(p) !== 'MTrk') { p += 8 + len; continue; }
    let q = p + 8; const end = Math.min(u8.length, q + len); p = q + len;
    let t = 0, run = 0; const open = new Map();
    const vlq = () => { let v = 0, b; do { b = u8[q++]; v = v * 128 + (b & 0x7f); } while (b & 0x80 && q < end); return v; };
    while (q < end) {
      t += vlq();
      let st = u8[q];
      if (st & 0x80) { q++; if (st < 0xf0) run = st; } else st = run;
      if (st === 0xff) {
        const type = u8[q++]; const l = vlq(); const d = u8.subarray(q, q + l); q += l;
        if (type === 0x51 && l >= 3) { const us = (d[0] << 16) | (d[1] << 8) | d[2]; tempos.push({ tick: t, us }); if (tempo === null) tempo = us; }
        else if (type === 0x58 && l >= 2) { const x = { tick: t, n: d[0], d: 1 << d[1] }; tsList.push(x); if (!ts) ts = x; }
        else if (type === 0x59 && l >= 2) { const x = { tick: t, sf: (d[0] << 24) >> 24, mi: d[1] }; keyList.push(x); if (!key) key = x; }
        else if (type === 0x03) names[tr] = new TextDecoder().decode(d);
        continue;
      }
      if (st === 0xf0 || st === 0xf7) { const l = vlq(); q += l; continue; }
      const hi = st & 0xf0, ch = st & 15;
      const d1 = u8[q++]; const d2 = hi === 0xc0 || hi === 0xd0 ? 0 : u8[q++];
      const k = ch * 128 + d1;
      if (hi === 0x90 && d2 > 0) { if (!open.has(k)) open.set(k, []); open.get(k).push(t); }
      else if (hi === 0x80 || (hi === 0x90 && d2 === 0)) {
        const a = open.get(k);
        if (a && a.length) { const s = a.shift(); if (t > s) notes.push({ start: s / div, end: t / div, t0: s, t1: t, midi: d1, track: tr, ch }); }
      }
    }
    tr++;
  }
  tempos.sort((a, b) => a.tick - b.tick); tsList.sort((a, b) => a.tick - b.tick); keyList.sort((a, b) => a.tick - b.tick);
  return { notes, tempo, ts, key, names, tempos, div, tsList, keyList };
}
// MIDI tick → 秒（按速度表）
function midiSecFn(Mi) {
  const tm = Mi.tempos.length ? Mi.tempos : [{ tick: 0, us: 500000 }];
  const seg = []; let sec = 0, lt = 0, us = tm[0].tick === 0 ? tm[0].us : 500000;
  for (const x of tm) { sec += ((x.tick - lt) * us) / 1e6 / Mi.div; seg.push({ tick: x.tick, sec, us: x.us }); lt = x.tick; us = x.us; }
  return (tick) => { let k = 0; while (k + 1 < seg.length && seg[k + 1].tick <= tick) k++; const g = seg[k]; if (!g || tick < g.tick) return (tick * 500000) / 1e6 / Mi.div; return g.sec + ((tick - g.tick) * g.us) / 1e6 / Mi.div; };
}
const MAJ_PCS = [0, 2, 4, 5, 7, 9, 11];
function estimateFifths(notes) {
  const w = new Array(12).fill(0);
  for (const n of notes) w[n.midi % 12] += n.end - n.start;
  let best = 0, bs = -1;
  for (let f = -6; f <= 6; f++) {
    const tonic = mod(f * 7, 12);
    const sc = MAJ_PCS.reduce((a, x) => a + w[(tonic + x) % 12], 0) - Math.abs(f) * 1e-3;
    if (sc > bs) { bs = sc; best = f; }
  }
  return best;
}
// MIDI 音高 → 谱上的音名（按调号决定用升号还是降号）
function spellMidi(m, key) {
  const pc = mod(m, 12);
  let best = null;
  for (let l = 0; l < 7; l++) for (const a of [0, -1, 1]) {
    if (mod(STEP[l] + a, 12) !== pc) continue;
    let score = a === key.sig[l] ? 0 : a === 0 ? 1 : (key.f >= 0 ? a > 0 : a < 0) ? 1.5 : 2.5;
    if (key.f === 0 && (pc === 3 || pc === 10) && a === -1) score = 1.2;   // C 大调里 Eb、Bb 比 D#、A# 常见
    if (!best || score < best.s) best = { l, a, s: score };
  }
  const oct = Math.round((m - STEP[best.l] - best.a) / 12) - 1;
  const d = best.l + 7 * oct;
  return { d, a: best.a, midi: m };
}
const REG_VALS = [[96, 'w', 0, 96], [72, 'h', 1, 24], [48, 'h', 0, 24], [36, 'q', 1, 12], [24, 'q', 0, 12], [18, '8', 1, 6], [12, '8', 0, 6], [9, '16', 1, 3], [6, '16', 0, 3], [3, '32', 0, 3]];
// 分左右手：POP909（MELODY / BRIDGE / PIANO 三轨）右手旋律、左手伴奏；
// 其他：两个以上音轨按音轨（平均音高高的是右手），单轨按声道或中央 C 分
function assignHands(notes, names) {
  const nm = (n) => ((names && names[n.track]) || '').toUpperCase();
  if (notes.some((n) => nm(n) === 'MELODY') && notes.some((n) => nm(n) === 'PIANO')) {
    const mel = notes.filter((n) => nm(n) === 'MELODY');
    const keep = notes.filter((n) => {
      const t = nm(n);
      if (t === 'MELODY') { n.hand = 'rh'; return true; }
      if (t === 'PIANO') { n.hand = 'lh'; return true; }
      // 副旋律：只在主旋律休息的地方放进右手
      n.hand = 'rh';
      return !mel.some((m) => m.start < n.end - 0.05 && m.end > n.start + 0.05);
    });
    return keep;
  }
  const tracks = [...new Set(notes.map((n) => n.track))];
  const avg = (arr) => arr.reduce((a, n) => a + n.midi, 0) / Math.max(1, arr.length);
  if (tracks.length >= 2) {
    const av = tracks.map((t) => ({ t, a: avg(notes.filter((n) => n.track === t)) })).sort((x, y) => y.a - x.a);
    const rhSet = new Set(tracks.length === 2 ? [av[0].t] : av.filter((x) => x.a >= 60).map((x) => x.t));
    if (!rhSet.size) rhSet.add(av[0].t);
    notes.forEach((n) => { n.hand = rhSet.has(n.track) ? 'rh' : 'lh'; });
  } else {
    const chans = [...new Set(notes.map((n) => n.ch))];
    if (chans.length === 2) { const a0 = avg(notes.filter((n) => n.ch === chans[0])), a1 = avg(notes.filter((n) => n.ch === chans[1])); const rc = a0 >= a1 ? chans[0] : chans[1]; notes.forEach((n) => { n.hand = n.ch === rc ? 'rh' : 'lh'; }); }
    else notes.forEach((n) => { n.hand = n.midi >= 60 ? 'rh' : 'lh'; });
  }
  return notes;
}
// 普通 MIDI 文件
function midiToPiece(Mi, fileName) {
  let notes = assignHands(Mi.notes.filter((n) => n.ch !== 9), Mi.names);
  if (!notes.length) throw new Error('MIDI 文件里没有钢琴音符');
  // 整体偏移：有的 MIDI 为了对齐录音，所有音都往后挪了一点；找出偏移量，让音落回十六分音符格点
  const bins = new Array(48).fill(0);
  for (const n of notes) bins[Math.round(mod(n.start, 1) * 48) % 48]++;
  let off = 0, best = -1;
  for (let o = 0; o < 12; o++) { const sc = [0, 12, 24, 36].reduce((a, k) => a + bins[(o + k) % 48] + 0.5 * (bins[(o + k + 47) % 48] + bins[(o + k + 1) % 48]), 0); if (sc > best) { best = sc; off = o; } }
  const base = [0, 12, 24, 36].reduce((a, k) => a + bins[k] + 0.5 * (bins[(k + 47) % 48] + bins[k + 1]), 0);
  const shift = best > base * 1.3 && best > notes.length * 0.5 ? off / 48 : 0;
  if (shift) for (const n of notes) { n.start -= shift; n.end -= shift; }
  // 拍号：没有或是 1/4 这种不可信的，按 4/4，并用低音的位置估计每小节第一拍
  let tsIn = Mi.ts && Mi.ts.n > 1 && [2, 4, 8].includes(Mi.ts.d) ? Mi.ts : null;
  let phase = 0;
  const TSo = tsIn ? makeTS(tsIn.n, tsIn.d) : makeTS(4, 4);
  if (!tsIn) {
    const sc = [0, 0, 0, 0];
    const lows = new Map();
    for (const n of notes) if (n.hand === 'lh') { const q = Math.round(n.start); if (!lows.has(q) || lows.get(q) > n.midi) lows.set(q, n.midi); }
    for (const [q, m] of lows) sc[mod(q, 4)] += m < 52 ? 2 : 1;
    phase = sc.indexOf(Math.max(...sc));
  }
  // 量化：每拍单独判断用十六分音符格还是三连音格
  const allowTrip = TSo.d === 4 || TSo.d === 2;
  const byBeat = new Map();
  for (const n of notes) { const b = Math.floor(n.start + 1e-6); if (!byBeat.has(b)) byBeat.set(b, []); byBeat.get(b).push(n.start - b); }
  const trip = new Set();
  if (allowTrip) for (const [b, fs] of byBeat) {
    const e4 = fs.reduce((a, f) => a + Math.abs(f - Math.round(f * 4) / 4), 0), e3 = fs.reduce((a, f) => a + Math.abs(f - Math.round(f * 3) / 3), 0);
    if (fs.some((f) => Math.abs(f * 3 - Math.round(f * 3)) < 0.06 && Math.abs(f * 4 - Math.round(f * 4)) > 0.15) && e3 < e4 * 0.6) trip.add(b);
  }
  const snap = (x) => { const b = Math.floor(x + 1e-6); const G = trip.has(b) ? 3 : 4; return Math.round((b + Math.round((x - b) * G) / G) * 24); };
  for (const n of notes) { n.s = snap(n.start); n.e = snap(n.end); if (n.e <= n.s) n.e = n.s + (trip.has(Math.floor(n.s / 24)) ? 8 : 6); }
  notes = notes.filter((n) => n.e > 0); notes.forEach((n) => { if (n.s < 0) n.s = 0; });
  const fifths = Mi.key ? Mi.key.sf : estimateFifths(notes);
  const key = keyFromFifths(fifths, Mi.key ? Mi.key.mi === 1 : false);
  // 小节：弱起（phase 拍）+ 等长小节
  const lastEnd = Math.max(...notes.map((n) => n.e));
  const defs = []; let x = 0;
  const pk = (phase * 24) % TSo.len;
  if (pk > 0) { defs.push({ start: 0, len: pk, ts: TSo }); x = pk; }
  while (x < lastEnd) { defs.push({ start: x, len: TSo.len, ts: TSo }); x += TSo.len; }
  const bars = notesToBars(notes, defs, key, (t) => trip.has(Math.floor(t / 24)));
  const bpm = Mi.tempo ? 60e6 / Mi.tempo : 100;
  return { title: (fileName || '').replace(/\.[^.]+$/, ''), bpm: Math.round(clamp(bpm, 30, 240)), bars };
}
// POP909：用数据集自带的节拍文件（beat_midi.txt）对齐、分小节
function pop909ToPiece(Mi, beatText, meta) {
  const rows = beatText.split(/\n/).map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length >= 3 && isFinite(r[0]));
  if (rows.length < 8) throw new Error('节拍文件内容不对');
  const bt = rows.map((r) => r[0]);
  const sec = midiSecFn(Mi);
  const pos = (x) => {
    let i = 0, hi = bt.length - 1;
    if (x <= bt[0]) return (x - bt[0]) / (bt[1] - bt[0]);
    if (x >= bt[hi]) return hi + (x - bt[hi]) / (bt[hi] - bt[hi - 1]);
    while (i < hi) { const m = (i + hi + 1) >> 1; if (bt[m] <= x) i = m; else hi = m - 1; }
    return i + (x - bt[i]) / (bt[i + 1] - bt[i]);
  };
  const trip = meta.F === 3;
  const rowT = trip ? 36 : 24, sub = trip ? 3 : 4;
  let notes = assignHands(Mi.notes.filter((n) => n.ch !== 9), Mi.names);
  for (const n of notes) {
    const a = pos(sec(n.t0)), b = pos(sec(n.t1));
    n.s = Math.round(Math.round(a * sub) * rowT / sub); n.e = Math.round(Math.round(b * sub) * rowT / sub);
    if (n.e <= n.s) n.e = n.s + rowT / sub;
  }
  notes = notes.filter((n) => n.s >= 0);
  // 小节：第三列为 1 的是每小节第一拍
  const db = rows.map((r, i) => (r[2] === 1 ? i : -1)).filter((i) => i >= 0);
  const tsFor = (r) => (trip ? makeTS(r * 3, 8) : makeTS(r, 4));
  const defs = [];
  const add = (r0, r) => {
    if (r <= 0) return;
    if (!trip && (r === 6 || r === 8)) { add(r0, r / 2); add(r0 + r / 2, r / 2); return; }
    defs.push({ start: r0 * rowT, len: r * rowT, ts: tsFor(r) });
  };
  // 弱起：比一个完整小节长时，前面放零头，后面是完整小节
  const addPickup = (r, unit) => { const head = r % unit; if (head) add(0, head); for (let k = head; k < r; k += unit) add(k, unit); };
  const gaps = {}; for (let k = 1; k < db.length; k++) gaps[db[k] - db[k - 1]] = (gaps[db[k] - db[k - 1]] || 0) + 1;
  const common = +Object.entries(gaps).sort((a, b) => b[1] - a[1])[0][0] || 4;
  if (db.length && db[0] > 0) addPickup(db[0], !trip && (common === 6 || common === 8) ? common / 2 : common);
  for (let k = 0; k < db.length; k++) add(db[k], (k + 1 < db.length ? db[k + 1] : db[k] + common) - db[k]);
  const lastEnd = Math.max(...notes.map((n) => n.e));
  let x = defs.length ? defs[defs.length - 1].start + defs[defs.length - 1].len : 0;
  while (x < lastEnd) { add(x / rowT, common); x = defs[defs.length - 1].start + defs[defs.length - 1].len; }
  // 弱起小节沿用常用拍号的名字
  if (defs.length > 1 && db[0] > 0) defs[0].ts = defs[1].ts;
  const key = keyFromFifths(estimateFifths(notes), false);
  const bars = notesToBars(notes, defs, key, () => false);
  const rs = []; for (let k = 1; k < bt.length; k++) rs.push(bt[k] - bt[k - 1]);
  rs.sort((a, b) => a - b);
  const rowSec = rs[rs.length >> 1] || 0.5;
  const bpm = (60 / rowSec) * (trip ? 1.5 : 1);
  return { title: meta.name, bpm: Math.round(clamp(bpm, 30, 240)), bars };
}
// POP909-CL：已经量化、校正过小节线、带拍号和调号（含转调、变拍）。速度用原版 POP909 节拍文件换算
function pop909clToPiece(Mi, beatText, meta) {
  const q24 = (tick) => (tick / Mi.div) * 24;
  let notes = assignHands(Mi.notes.filter((n) => n.ch !== 9 && !/CHORD/i.test(Mi.names[n.track] || '')), Mi.names);
  if (!notes.length) throw new Error('文件里没有音符');
  // 每拍判断是三连音格（8）还是普通格（3 的倍数）
  // 只看起音（结束时间是演奏时值，比较乱）；四舍五入到最近的拍内位置
  const byBeat = new Map();
  for (const n of notes) { const x = q24(n.t0); const b = Math.floor(Math.round(x) / 24); if (!byBeat.has(b)) byBeat.set(b, []); byBeat.get(b).push(x - b * 24); }
  const trip = new Set();
  // 只在 x/4 拍的小节里认三连音（x/8 拍的小节线不一定落在四分音符拍点上）
  const tsAt = (x) => { let r = null; for (const y of Mi.tsList) if ((y.tick / Mi.div) * 24 <= x + 1e-6) r = y; return r || { d: 4 }; };
  for (const [b, fs] of byBeat) {
    if (tsAt(b * 24).d !== 4) continue;
    // 三连音：至少一个音正好（±1）落在 1/3 或 2/3 拍上，而且按三连音格对齐的总误差明显更小
    const hit = fs.some((f) => Math.abs(f - 8) <= 1 || Math.abs(f - 16) <= 1);
    const e6 = fs.reduce((a, f) => a + Math.abs(f - Math.round(f / 6) * 6), 0), e8 = fs.reduce((a, f) => a + Math.abs(f - Math.round(f / 8) * 8), 0);
    if (hit && e8 < e6 * 0.6) trip.add(b);
  }
  // 记谱格：普通拍按十六分音符，三连音拍按三连音八分音符
  const snap = (x) => { const b = Math.floor(Math.round(x) / 24); const g = trip.has(b) ? 8 : 6; return Math.round(x / g) * g; };
  for (const n of notes) { n.s = snap(q24(n.t0)); n.e = snap(q24(n.t1)); if (n.e <= n.s) n.e = n.s + (trip.has(Math.floor(n.s / 24)) ? 8 : 6); }
  // 小节线：从 0 开始，按拍号（含中途变拍）排
  const tsl = (Mi.tsList.length ? Mi.tsList : [{ tick: 0, n: 4, d: 4 }]).map((x) => ({ at: Math.round(q24(x.tick)), ts: makeTS(x.n, x.d) }));
  const kl = (Mi.keyList.length ? Mi.keyList : [{ tick: 0, sf: estimateFifths(notes), mi: 0 }]).map((x) => ({ at: Math.round(q24(x.tick)), key: keyFromFifths(x.sf, x.mi === 1) }));
  const at = (list, x) => { let r = list[0]; for (const y of list) if (y.at <= x + 1e-6) r = y; return r; };
  const lastEnd = Math.max(...notes.map((n) => n.e));
  const defs = []; let x = 0, guard = 0;
  while (x < lastEnd && guard++ < 5000) {
    const ts = at(tsl, x).ts; let len = ts.len;
    const nxt = tsl.find((y) => y.at > x + 1e-6); if (nxt && nxt.at < x + len) len = nxt.at - x;   // 变拍不在小节线上：截短这一小节
    defs.push({ start: x, len, ts: len === ts.len ? ts : len % 24 === 0 ? makeTS(len / 24, 4) : len % 12 === 0 ? makeTS(len / 12, 8) : makeTS(Math.max(1, Math.round(len / 6)), 16), key: at(kl, x).key });
    x += len;
  }
  if (meta.simple) { notes = popSimplify(notes, defs, (Mi.keyList.length ? Mi.keyList : [{ tick: 0, sf: estimateFifths(notes) }]).map((x) => ({ at: Math.round(q24(x.tick)), sf: x.sf })), Mi.names); trip.clear(); }
  const bars = notesToBars(notes, defs, defs[0].key, (t) => trip.has(Math.floor(t / 24)));
  // 速度：原版节拍文件里一拍的秒数（一拍 = 480 个 CL tick）
  let bpm = (60 * 480) / (0.6 * Mi.div);
  const rows = (beatText || '').split(/\n/).map((l) => parseFloat(l)).filter((v) => isFinite(v));
  if (rows.length > 8) { const rs = []; for (let k = 1; k < rows.length; k++) rs.push(rows[k] - rows[k - 1]); rs.sort((a, b) => a - b); const rowSec = rs[rs.length >> 1]; if (rowSec > 0.1) bpm = (60 * 480) / (rowSec * Mi.div); }
  return { title: meta.name, bpm: Math.round(clamp(bpm, 30, 240)), bars };
}
// C 调简化版：整首移到 C 大调 / a 小调（中途转调的段落也各自移回来），右手只留主旋律的单音、节奏归到八分音符，
// 左手每小节（4/4 拍每半小节）只弹一个低音（原编配这一段最低的那个音）。
function popSimplify(notes, defs, kl, names) {
  const nm = (n) => ((names && names[n.track]) || '').toUpperCase();
  // 每个调号段移多少个半音：调号变成没有升降号；相邻两段取最接近的移法，免得旋律突然跳八度
  let prev = null;
  for (const k of kl) { let sh = -((((k.sf * 7) % 12) + 12) % 12); if (sh < -6) sh += 12; if (prev !== null) { while (sh - prev > 6) sh -= 12; while (prev - sh > 6) sh += 12; } k.sh = prev = sh; }
  const shAt = (x) => { let r = kl[0]; for (const y of kl) if (y.at <= x + 1e-6) r = y; return r.sh; };
  const q8 = (x) => Math.round(x / 12) * 12;
  // 右手：主旋律，每个起音位置只留最高的一个音，时值到下一个音为止
  let mel = notes.filter((n) => n.hand === 'rh' && nm(n) === 'MELODY'); if (!mel.length) mel = notes.filter((n) => n.hand === 'rh');
  const by = new Map();
  for (const n of mel) { const s0 = q8(n.s); const m = n.midi + shAt(n.s); const o = by.get(s0); if (!o || m > o.midi) by.set(s0, { hand: 'rh', midi: m, s: s0, e: Math.max(s0 + 12, q8(n.e)) }); }
  const rh = [...by.values()].sort((a, b) => a.s - b.s);
  rh.forEach((n, i) => { if (i + 1 < rh.length && n.e > rh[i + 1].s) n.e = rh[i + 1].s; });
  if (rh.length) { const lo = Math.min(...rh.map((n) => n.midi)), hi = Math.max(...rh.map((n) => n.midi)); const up = 12 * Math.round((68 - (lo + hi) / 2) / 12); rh.forEach((n) => { n.midi += up; }); }
  // 左手：每段一个低音，放在小字组（C3–B3）
  const src = notes.filter((n) => n.hand === 'lh').sort((a, b) => a.s - b.s);
  const lh = [];
  const bass = (a, b) => {
    let c = src.filter((n) => n.s >= a - 1e-6 && n.s < a + 24); if (!c.length) c = src.filter((n) => n.s < b && n.e > a);
    if (!c.length) return null;
    const n = c.reduce((x, y) => (y.midi < x.midi ? y : x));
    return 48 + ((((n.midi + shAt(a)) % 12) + 12) % 12);
  };
  for (const d of defs) {
    const a = d.start, b = d.start + d.len;
    const cuts = d.len === 96 ? [[a, a + 48], [a + 48, b]] : [[a, b]];
    const got = cuts.map(([x, y]) => ({ s: x, e: y, midi: bass(x, y) })).filter((g) => g.midi !== null);
    if (got.length === 2 && got[0].midi === got[1].midi) { got[0].e = got[1].e; got.pop(); }
    for (const g of got) lh.push({ hand: 'lh', midi: g.midi, s: g.s, e: g.e });
  }
  const C = makeKey('C'); defs.forEach((d) => { d.key = C; });
  return [...rh, ...lh];
}
// 公用：把（已量化的）音按小节摆好，拆成谱上能写的时值，加连音线、谱号、临时记号
function notesToBars(notes, defs, key, tripBeat) {
  const bars = defs.map((d, i) => ({ num: i + 1, gidx: i, len: d.len, ts: d.ts, key: d.key || key, clef: { rh: 'treble', lh: 'bass' }, rh: [], lh: [], _start: d.start }));
  const starts = defs.map((d) => d.start);
  const end = defs.length ? defs[defs.length - 1].start + defs[defs.length - 1].len : 0;
  for (const hand of ['rh', 'lh']) {
    const hn = notes.filter((n) => n.hand === hand && n.s < end);
    const onsets = [...new Set(hn.map((n) => n.s))].sort((a, b) => a - b);
    const segs = [];
    onsets.forEach((o, i) => {
      const nx = i + 1 < onsets.length ? onsets[i + 1] : end;
      const ch = []; const seen = new Set();
      for (const n of hn) if (n.s === o && !seen.has(n.midi)) { seen.add(n.midi); ch.push(n); }
      let e = Math.min(nx, Math.max(...ch.map((n) => n.e)), end);
      // 演奏录下来的音往往比记谱短一点：离下一个音只差一点点时，把它延长过去，免得谱上全是小休止符
      const gap = nx - e;
      if (nx < end && gap > 0 && (gap <= 6 || (gap <= 12 && gap <= (e - o) / 2))) e = nx;
      segs.push({ s: o, e, midis: ch.map((n) => n.midi).sort((a, b) => a - b) });
    });
    const full = []; let cur = 0;
    for (const sg of segs) { if (sg.s > cur) full.push({ s: cur, e: sg.s, rest: true }); full.push(sg); cur = sg.e; }
    if (cur < end) full.push({ s: cur, e: end, rest: true });
    for (const sg of full) placeSegment(bars, starts, sg, hand, key, tripBeat);
  }
  let lhTreble = false, rhBass = false;
  for (const bar of bars) {
    for (const h of ['rh', 'lh']) {
      if (bar[h].every((e) => e.rest)) bar[h] = [{ pos: 0, dur: bar.len, rest: true, full: true, code: 'w', dots: 0, notes: [], v: 0 }];
      bar[h].sort((a, b) => a.pos - b.pos);
    }
    // 谱号：左手整小节都在中央 C 以上时用高音谱号，右手整小节都很低时用低音谱号
    const lm = bar.lh.flatMap((e) => e.notes.map((n) => n.midi)), rm = bar.rh.flatMap((e) => e.notes.map((n) => n.midi));
    if (lm.length) lhTreble = Math.min(...lm) >= 60;
    if (rm.length) rhBass = Math.max(...rm) <= 55;
    bar.clef = { rh: rhBass ? 'bass' : 'treble', lh: lhTreble ? 'treble' : 'bass' };
    delete bar._start;
  }
  finishTies(bars);
  computeAccidentals(bars);
  return bars;
}
// 把一段（可能跨小节、跨拍）拆成谱上写得出来的时值，用连音线连起来
function placeSegment(bars, starts, sg, hand, key, tripBeat) {
  const barAt = (x) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= x) lo = m; else hi = m - 1; } return lo; };
  const cuts = new Set([sg.s, sg.e]);
  for (let k = barAt(sg.s) + 1; k < starts.length && starts[k] < sg.e; k++) cuts.add(starts[k]);
  for (let x = Math.ceil(sg.s / 24) * 24; x < sg.e; x += 24) if (tripBeat(x) || tripBeat(x - 1)) cuts.add(x);
  const pts = [...cuts].sort((a, b) => a - b);
  const pieces = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1]; if (b <= a) continue;
    if (tripBeat(a) && (b - a) % 8 === 0) {
      const bs = Math.floor(a / 24) * 24;
      if (b - a === 24) pieces.push({ s: a, len: 24, code: 'q', dots: 0 });
      else { let x = a; while (x < b) { const l = b - x >= 16 && (x - bs) % 8 === 0 ? 16 : 8; pieces.push({ s: x, len: l, code: l === 16 ? 'q' : '8', dots: 0, tup: hand + '@' + bs }); x += l; } }
    } else {
      let x = a;
      const bst = starts[barAt(a)];
      while (x < b - 1e-6) {
        const inBar = x - bst;
        const v = REG_VALS.find(([len, , , al]) => len <= b - x + 1e-6 && inBar % al === 0 && (len < 96 || inBar === 0)) || [Math.max(1, b - x), '32', 0, 1];
        pieces.push({ s: x, len: v[0], code: v[1], dots: v[2] }); x += v[0];
      }
    }
  }
  let prev = null;
  pieces.forEach((pc) => {
    const bi = barAt(pc.s); const bar = bars[bi]; if (!bar) return;
    const e = { pos: pc.s - starts[bi], dur: pc.len, rest: !!sg.rest, code: pc.code, dots: pc.dots, notes: [], v: 0 };
    if (pc.tup) { e.tup = pc.tup; e.tupN = 3; e.tupM = 2; }
    if (!sg.rest) {
      e.notes = sg.midis.map((m) => spellMidi(m, bar.key || key));
      if (prev) e.notes.forEach((n, j) => { n.tieStop = true; n.tieFrom = { e: prev, i: j }; prev.notes[j].tieStart = true; prev.notes[j].tieTo = { e, i: j }; });
      prev = e;
    }
    bar[hand].push(e);
  });
}


/* ---------------- 和弦名、左手骨架 ----------------
 * 每小节分前后两半（3/4 这类不能对半分的小节整小节算一个），看左手在这段时间里响的音：
 * 每个音级按响的时长加权，挑最吻合的和弦（根音 + 类型），最低的音是低音，和根音不同就写成 Em/B 这样。
 * 前后两半是同一个和弦就只写一次。左手骨架：每个和弦先弹低音（一拍），再按住这个和弦的原位柱式和弦。 */
const CH_Q = [['', [0, 4, 7]], ['m', [0, 3, 7]], ['7', [0, 4, 7, 10]], ['m7', [0, 3, 7, 10]], ['maj7', [0, 4, 7, 11]], ['6', [0, 4, 7, 9]], ['sus4', [0, 5, 7]], ['7sus4', [0, 5, 7, 10]], ['sus2', [0, 2, 7]], ['dim', [0, 3, 6]]];
function chordFit(bar, a, b, prevRoot) {
  const w = new Array(12).fill(0); let tot = 0; const ns = [];
  for (const e of bar.lh) {
    if (e.rest) continue;
    const ov = Math.min(b, e.pos + e.dur) - Math.max(a, e.pos);
    if (ov <= 0) continue;
    for (const n of e.notes) { w[mod(n.midi, 12)] += ov; tot += ov; ns.push({ m: n.midi, first: e.pos < a + 24 }); }
  }
  if (!tot) return null;
  const fb = ns.filter((x) => x.first), b0 = Math.min(...(fb.length ? fb : ns).map((x) => x.m));   // 这段第一拍里最低的音
  const mx = Math.max(...w);
  let best = null;
  for (let r = 0; r < 12; r++) for (const [q, iv] of CH_Q) {
    const pcs = iv.map((x) => (r + x) % 12);
    let inT = 0, miss = 0;
    pcs.forEach((pc) => { inT += w[pc]; if (!w[pc]) miss++; });
    const sc = inT - 0.8 * (tot - inT) - 0.4 * mx * miss - (iv.length > 3 ? 0.08 * tot : 0) - (q === 'sus2' ? 0.05 * tot : 0) + (r === mod(b0, 12) ? 0.15 * tot : 0) + (r === prevRoot ? 0.2 * tot : 0);   // 低音上的和弦、和上一段同根的和弦优先
    if (!best || sc > best.sc + 1e-9) best = { sc, r, q, iv };
  }
  // 低音：第一拍里最低的和弦音；第一拍没有和弦音（例如音阶跑动）就用这段里最低的和弦音
  const ct = (m) => best.iv.some((x) => mod(best.r + x, 12) === mod(m, 12));
  const fc = fb.filter((x) => ct(x.m)), ac = ns.filter((x) => ct(x.m));
  const bass = Math.min(...(fc.length ? fc : ac.length ? ac : ns).map((x) => x.m));
  return { root: best.r, q: best.q, iv: best.iv, bass, npc: w.filter(Boolean).length };
}
function pcName(pc, key) { const n = spellMidi(60 + pc, key); return 'CDEFGAB'[mod(n.d, 7)] + (n.a > 0 ? '♯' : n.a < 0 ? '♭' : ''); }
function chordLabel(c, key) { const bp = mod(c.bass, 12); return pcName(c.root, key) + c.q + (bp !== c.root ? '/' + pcName(bp, key) : ''); }
// 一小节的和弦段：[{ pos, len, c }]（c 为 null 表示左手这段没有音）。prev = 上一段（可以是上一小节的）：
// 根音没变时沿用它的低音（例如低音 B 按住、上面从 B7sus4 变到 B7）
function barChordSegs(bar, prev) {
  let halves = bar.len % 48 === 0 && bar.len >= 96 ? [[0, bar.len / 2], [bar.len / 2, bar.len]] : [[0, bar.len]];
  const pr = prev && prev.c ? prev.c.root : -1;
  let fits = [];
  for (const [a, b] of halves) { const c = chordFit(bar, a, b, fits.length && fits[fits.length - 1] ? fits[fits.length - 1].root : pr); fits.push(c); }
  if (halves.length > 1 && fits.some((c) => c && c.npc < 3)) { halves = [[0, bar.len]]; fits = [chordFit(bar, 0, bar.len, pr)]; }   // 半小节里音太少：整小节一起看
  const segs = [];
  halves.forEach(([a, b], i) => {
    const c = fits[i];
    if (c && prev && prev.c && prev.c.root === c.root && prev.c.bass < c.bass) c.bass = prev.c.bass;
    const p = segs[segs.length - 1];
    if (p && c && p.c && p.c.root === c.root && p.c.q === c.q) { p.len += b - a; return; }
    const sg = { pos: a, len: b - a, c };
    segs.push(sg); if (c) prev = sg;
  });
  return segs;
}
// 从 pos 起 len 长：拆成谱上写得出来的时值（按拍对齐）
function skelPieces(pos, len) {
  const out = []; let x = pos; const end = pos + len;
  while (x < end - 1e-6) {
    const v = REG_VALS.find(([l, , , al]) => l <= end - x + 1e-6 && x % al === 0 && (l < 96 || x === 0)) || [end - x, '32', 0, 1];
    out.push({ pos: x, dur: v[0], code: v[1], dots: v[2] }); x += v[0];
  }
  return out;
}
function skelEvents(midis, pos, len, key) {
  const ps = skelPieces(pos, len); let prev = null;
  return ps.map((pc) => {
    const e = { pos: pc.pos, dur: pc.dur, rest: !midis, code: pc.code, dots: pc.dots, notes: [], v: 0 };
    if (midis) {
      e.notes = midis.map((m) => spellMidi(m, key)).sort((x, y) => x.d - y.d);
      if (prev) e.notes.forEach((n, j) => { n.tieStop = true; n.tieFrom = { e: prev, i: j }; prev.notes[j].tieStart = true; prev.notes[j].tieTo = { e, i: j }; });
      prev = e;
    }
    return e;
  });
}
// 给整首曲子算和弦名（写在左手音符上，画谱时显示）、生成左手骨架（bar.lhSkel）
function learnPrepChords(piece) {
  let prev = null;
  for (const bar of piece.bars) {
    bar.lhFull = bar.lh; bar.clefFull = bar.clef;
    const segs = barChordSegs(bar, prev), skel = [];
    for (const sg of segs) if (sg.c) prev = sg;
    for (const sg of segs) {
      if (!sg.c) { skel.push(...skelEvents(null, sg.pos, sg.len, bar.key)); continue; }
      const name = chordLabel(sg.c, bar.key);
      const lab = bar.lh.find((e) => !e.rest && e.pos >= sg.pos && e.pos < sg.pos + sg.len);
      if (lab) lab.chordName = name;
      // 柱式和弦：原位，放在低音上方、B2 以上最近的位置（低音太高时往下挪，不高过 G4）
      let r = Math.max(sg.c.bass + 1, 47); while (mod(r, 12) !== sg.c.root) r++;
      let blk = sg.c.iv.map((x) => r + x);
      while (blk[blk.length - 1] > 67 && blk[0] - 12 > Math.min(sg.c.bass, 47)) blk = blk.map((m) => m - 12);
      const evs = sg.len >= 48 ? [...skelEvents([sg.c.bass], sg.pos, 24, bar.key), ...skelEvents(blk, sg.pos + 24, sg.len - 24, bar.key)] : skelEvents([sg.c.bass], sg.pos, sg.len, bar.key);
      const first = evs.find((e) => !e.rest); if (first) first.chordName = name;
      skel.push(...evs);
    }
    bar.chSegs = segs.filter((sg) => sg.c).map((sg) => ({ pos: sg.pos, len: sg.len, name: chordLabel(sg.c, bar.key) }));
    bar.lhSkel = skel; bar.clefSkel = { rh: bar.clef.rh, lh: 'bass' };
    bar.nSkel = skel.filter((e) => !e.rest).length;
  }
  const tmp = piece.bars.map((b) => ({ key: b.key, rh: [], lh: b.lhSkel }));
  finishTies(tmp); computeAccidentals(tmp);
}
// 谱上显示哪个版本：'full' 原谱；'skel' 左手骨架；'r3' 定制视奏第 3 轮。换了返回 true（要重新排版）
function learnUseView(v) {
  if ((LM.view || 'full') === v) return false;
  const R = v[0] === 'r' ? svBuild(LM.piece, +v.slice(1)) : null;
  LM.bars.forEach((b, i) => {
    b.rh = R ? R.rh[i] : b.rhFull || b.rh;
    b.lh = R ? R.lh[i] : v === 'skel' && b.lhSkel ? b.lhSkel : b.lhFull || b.lh;
    b.clef = v === 'skel' && b.lhSkel ? b.clefSkel : b.clefFull || b.clef;
  });
  LM.view = v; LM.skel = v === 'skel';
  if (LM.piece.course) fingerApply(LM.piece, LM.data.finger !== false);   // 每一轮的谱不一样，指法重新算
  return true;
}
function learnUseSkel(on) { return learnUseView(on ? 'skel' : 'full'); }
function learnWantView() {
  const st = planOn() && !planDone() ? planStep() : null;
  if (!st) return 'full';
  return st.kind === 'skel' ? 'skel' : st.kind === 'sv' ? 'r' + st.round : 'full';
}
function planWantSkel() { const st = planOn() && !planDone() ? planStep() : null; return !!st && st.kind === 'skel'; }

/* ---------------- 定制视奏 ----------------
 * 把原谱分成 8 小节一段（相邻两段首尾重叠 2 小节，最后一段和结尾对齐），一轮一轮地弹，全部用等待模式：
 * 第 1 轮每小节 4–5 个音，以后每轮每小节多 1 个音（已经和原谱一样的小节不变），最后一轮就是原谱。
 * 每小节留哪些音，按“听起来像不像原曲”排先后：
 *   1. 旋律（右手最高的音；写成八度的取下面那个音）落在第 1、3 拍、第 2、4 拍上的，时值长的优先；
 *   2. 每个和弦的低音（左手在这个和弦里弹的第一个音的最低音）；
 *   3. 旋律落在八分音符上的；
 *   4. 左手伴奏：落在拍子上的、带来新音级（和弦里还没有的音）的优先；
 *   5. 旋律的十六分音符；左手的八分、十六分音符；
 *   6. 右手和弦里旋律下面的音，八度重叠的最后。
 * 留下的音延长到同一只手的下一个留下的音（原谱这只手连着响的地方才延长，休止符照留），
 * 所以少了音也还是连贯的，和原曲的和声、旋律走向一样。整小节一只手的音都留下时直接用原谱（包括原谱的声部写法）。 */
const SV = { first: 5, len: 8, overlap: 2 };
function svMetric(bar, pos) {
  const ts = bar.ts || { len: bar.len, beat: 24 };
  const L = ts.len, bt = ts.beat || 24;
  const p = pos + (bar.gidx === 0 && bar.len < L ? L - bar.len : 0);   // 弱起小节按它在整小节里的位置算
  if (p % L === 0) return 4;
  if ((L / bt) % 2 === 0 && p % (L / 2) === 0) return 3;
  if (p % bt === 0) return 2;
  if (p % (bt / 2) === 0) return 1;
  return 0;
}
// 给每小节的音排好先后（bar.svOrder，每项是一个“音”：一个键，或者一组装饰音），定第 1 轮留几个（bar.svC1）
function svPrep(piece) {
  const bars = piece.bars; let T = 0;
  const all = { rh: [], lh: [] };
  bars.forEach((bar, bi) => {
    bar.rhFull = bar.rh;
    for (const h of ['rh', 'lh']) {
      const seen = new Map();
      for (const e of h === 'rh' ? bar.rhFull : bar.lhFull) {
        if (e.rest) continue;
        e.notes.forEach((n) => {
          if (n.tieStop) return;
          const it = { h, bi, pos: e.pos, t: T + e.pos, end: T + e.pos + (n.tieDur || e.dur), midi: n.midi, n, stac: e.art === 'a.', v: e.v || 0 };
          const k = e.pos + ':' + n.midi, o = seen.get(k);   // 两个声部同一时刻同一个音：只算一个
          if (o) { o.end = Math.max(o.end, it.end); return; }
          seen.set(k, it); all[h].push(it);
        });
      }
    }
    bar.svT0 = T; T += bar.len;
  });
  for (const h of ['rh', 'lh']) {
    const A = all[h]; A.sort((a, b) => a.t - b.t || a.midi - b.midi);
    // 装饰音（比三十二分音符还短、紧接着一个音的一串音）：和后面那个主音一组；去掉时主音挪到装饰音的位置
    for (const x of A) if (x.end - x.t <= 3 + 1e-6) x.orn = true;
    for (const y of A) {
      if (y.orn) continue;
      const g = []; let t = y.t, o;
      while ((o = A.find((z) => z.orn && !z.main && Math.abs(z.end - t) < 1e-6 && z.bi === y.bi))) { g.unshift(o); t = o.t; }
      if (g.length) { g.forEach((z) => { z.main = y; }); y.ornGroup = g; y.ornFrom = t; }
    }
    for (const x of A) if (x.orn && !x.main) x.orn = false;
  }
  // 右手有两个声部的小节：先开始的那个声部是主旋律；另一个声部在主旋律的音还按着时弹的（例如第 3 小节长和弦按着、上面的十六分音符）是装饰声部，排在左手伴奏后面
  for (let bi = 0; bi < bars.length; bi++) {
    const its = all.rh.filter((x) => x.bi === bi && !x.orn);
    const vs = [...new Set(its.map((x) => x.v))];
    if (vs.length < 2) continue;
    const first = (v) => Math.min(...its.filter((x) => x.v === v).map((x) => x.t));
    const main = vs.reduce((a, b) => (first(b) < first(a) ? b : a));
    const mi = its.filter((x) => x.v === main);
    for (const x of its) if (x.v !== main && mi.some((y) => y.t < x.t - 1e-6 && y.end > x.t + 1e-6)) x.deco = true;   // 主声部按着的时候弹的才算装饰
  }
  // 旋律：右手主声部每一刻新弹的最高音（不低于还在响的右手音，低于的话是内声部）。
  // 原谱旋律常写成八度：能取下面那个音（拇指弹的，和过渡版一样）就取下面的，加线少、手不用往高处跑；
  // 但同一句里不来回换八度（换了旋律的走向就变了）：只有中间有休止、或者原谱只有高音的地方才换
  const byT = new Map();
  for (const it of all.rh) { if (it.orn || it.deco) continue; const g = byT.get(it.t); if (g) g.push(it); else byT.set(it.t, [it]); }
  const mo = [];
  for (const [t, g] of [...byT].sort((a, b) => a[0] - b[0])) {
    const top = g.reduce((a, b) => (b.midi > a.midi ? b : a));
    const held = all.rh.filter((x) => !x.orn && !x.deco && x.t < t && x.end > t + 1e-6).reduce((m, x) => Math.max(m, x.midi), -1);
    for (const it of g) it.role = 'inner';
    if (top.midi < held) continue;
    const low = g.find((it) => it.midi === top.midi - 12);
    mo.push({ t, g, c: low ? [top, low] : [top], end: top.end });
  }
  // 动态规划：选高音（有低音可选时）+3；相邻两个旋律音一个取低一个取高（走向变了）+10，中间隔着一拍以上的休止不算
  const INF = 1e9; let cost = [0, INF], back = [];
  mo.forEach((o, i) => {
    const nc = [INF, INF], nb = [0, 0];
    for (let c = 0; c < o.c.length; c++) {
      const own = c === 0 && o.c.length > 1 ? 3 : 0;
      for (let p = 0; p < 2; p++) {
        if (cost[p] >= INF) continue;
        const gap = i > 0 && o.t - mo[i - 1].end >= 24 - 1e-6;
        const v = cost[p] + own + (i > 0 && !gap && p !== c ? 10 : 0);
        if (v < nc[c]) { nc[c] = v; nb[c] = p; }
      }
    }
    cost = nc; back.push(nb);
  });
  for (let i = mo.length - 1, c = cost[1] < cost[0] ? 1 : 0; i >= 0; c = back[i][c], i--) {
    const o = mo[i], mel = o.c[Math.min(c, o.c.length - 1)];
    mel.role = 'mel';
    for (const it of o.g) if (it !== mel && mod(it.midi - mel.midi, 12) === 0) it.oct = true;
  }
  bars.forEach((bar, bi) => {
    const its = [...all.rh, ...all.lh].filter((x) => x.bi === bi && !x.orn);
    const lh = its.filter((x) => x.h === 'lh');
    lh.forEach((x) => { x.role = 'acc'; });
    its.forEach((x) => { if (x.deco) x.role = 'deco'; });
    // 和弦的低音：每个和弦段里左手第一次弹的最低音；第一拍左手的最低音也算
    const firstLow = (a, b) => { const g = lh.filter((x) => x.pos >= a && x.pos < b); if (!g.length) return; const p0 = Math.min(...g.map((x) => x.pos)); g.filter((x) => x.pos === p0).reduce((m, x) => (x.midi < m.midi ? x : m)).role = 'bass'; };
    for (const sg of bar.chSegs || []) firstLow(sg.pos, sg.pos + sg.len);
    firstLow(0, 1);
    const units = its.map((x) => {
      const t = x.ornFrom ?? x.t, m = svMetric(bar, t - bar.svT0), dur = x.end - t;
      const sc = x.role === 'mel' ? (m >= 1 ? 1000 + 60 * m : 800) + Math.min(dur, 48) / 2
        : x.role === 'bass' ? 900 + 60 * m
        : x.role === 'acc' ? 700 + 60 * m - (m === 0 ? 60 : 0)
        : x.role === 'deco' ? 600 + 60 * m - (m === 0 ? 60 : 0)
        : 200 + 60 * m - (x.oct ? 50 : 0);
      return { xs: [x], x, h: x.h, t, m, sc };
    });
    for (const x of its) if (x.ornGroup) units.push({ xs: x.ornGroup, x: x.ornGroup[0], h: x.h, t: x.ornGroup[0].t, m: 0, sc: -1e6, orn: true });   // 装饰音最后加
    // 依次挑分数最高的。伴奏和内声部：带来这只手这小节还没有的音级的 +40；
    // 叠在这只手已经留下的音上（变成和弦）的 −120，和低音同一时刻的八度重叠再 −50——先把音分散到不同的拍子上
    const order = [], left = units.slice(), pcs = { rh: new Set(), lh: new Set() }, at = { rh: new Map(), lh: new Map() };
    const val = (u) => {
      if (u.orn) return u.sc;
      const x = u.x, side = x.role === 'acc' || x.role === 'inner' || x.role === 'deco';
      let v = u.sc;
      if (side && !pcs[u.h].has(mod(x.midi, 12))) v += 40;
      const same = at[u.h].get(x.t);
      if (side && same) { v -= 120; if (same.some((y) => y.role === 'bass' && mod(y.midi - x.midi, 12) === 0)) v -= 50; }
      return v;
    };
    while (left.length) {
      let k = 0;
      for (let i = 1; i < left.length; i++) {
        const a = left[i], b = left[k], va = val(a), vb = val(b);
        if (va > vb + 1e-9 || (Math.abs(va - vb) < 1e-9 && (a.t < b.t || (a.t === b.t && (a.h === 'rh' ? a.x.midi > b.x.midi : a.x.midi < b.x.midi))))) k = i;
      }
      const u = left.splice(k, 1)[0]; order.push(u);
      for (const x of u.xs) { pcs[u.h].add(mod(x.midi, 12)); const g = at[u.h].get(x.t); if (g) g.push(x); else at[u.h].set(x.t, [x]); }
    }
    bar.svOrder = order;
    const tsLen = (bar.ts && bar.ts.len) || bar.len;
    let c1 = bar.len < tsLen - 1e-6 ? Math.max(2, Math.round((SV.first * bar.len) / tsLen)) : SV.first;
    if (c1 === SV.first && order[c1 - 1] && order[c1 - 1].m === 0) c1--;   // 第 5 个音是十六分音符：第 1 轮只留 4 个
    bar.svC1 = Math.min(order.length, c1);
  });
  piece._svAll = all; piece._sv = {};
  piece.svRounds = Math.max(1, ...bars.map((b) => b.svOrder.length - b.svC1 + 1));
}
const svCount = (bar, r) => Math.min(bar.svOrder.length, bar.svC1 + Math.max(0, r - 1));
// 第 r 轮的谱：{ rh: [每小节的事件], lh: [...] }
function svBuild(piece, r) {
  r = clamp(r, 1, piece.svRounds);
  if (piece._sv[r]) return piece._sv[r];
  const bars = piece.bars, N = bars.length, all = piece._svAll;
  const keep = new Set();
  bars.forEach((bar) => bar.svOrder.slice(0, svCount(bar, r)).forEach((u) => u.xs.forEach((x) => keep.add(x))));
  const tOf = (x) => (x.ornGroup ? x.ornFrom : x.t);   // 减过音的小节不写装饰音：主音挪到装饰音的位置（装饰音最后才加，那时这只手这小节已经是原谱）
  // 一只手整小节的音都留下 → 用原谱；有连音线连到相邻小节时，相邻小节也得是原谱（否则这小节也改写）
  const orig = { rh: [], lh: [] };
  for (const h of ['rh', 'lh']) {
    const O = orig[h];
    bars.forEach((bar, i) => { O[i] = bar.svOrder.every((u) => u.h !== h || keep.has(u.xs[0])); });
    const tieIn = bars.map((bar) => { const src = h === 'rh' ? bar.rhFull : bar.lhFull; return src.some((e) => !e.rest && e.notes.some((n) => n.tieStop && n.tieFrom && !src.includes(n.tieFrom.e))); });
    let ch = true;
    while (ch) { ch = false; for (let i = 0; i < N; i++) if (O[i] && ((tieIn[i] && i > 0 && !O[i - 1]) || (i < N - 1 && !O[i + 1] && svTiesOut(bars[i], h)))) { O[i] = false; ch = true; } }
  }
  const out = { rh: [], lh: [] };
  for (const h of ['rh', 'lh']) {
    // 原谱这只手连着响的时间段
    const cov = [];
    for (const x of all[h]) { const c = cov[cov.length - 1]; if (c && x.t <= c[1] + 1e-6) c[1] = Math.max(c[1], x.end); else cov.push([x.t, x.end]); }
    const covEnd = (t) => { for (const c of cov) if (c[0] <= t + 1e-6 && t < c[1] - 1e-6) return c[1]; return t; };
    const ks = all[h].filter((x) => keep.has(x) && !x.orn && !orig[h][x.bi]).sort((a, b) => tOf(a) - tOf(b));
    const ons = []; for (const x of ks) { const o = ons[ons.length - 1], t = tOf(x); if (o && o.t === t) o.xs.push(x); else ons.push({ t, bi: x.bi, xs: [x] }); }
    const spans = ons.map((o, k) => {
      let end = covEnd(o.t);
      if (ons[k + 1]) end = Math.min(end, ons[k + 1].t);
      for (let j = o.bi + 1; j < N && bars[j].svT0 < end; j++) if (orig[h][j]) { end = Math.min(end, bars[j].svT0); break; }   // 不伸进用原谱的小节
      if (o.xs.every((x) => x.stac)) end = Math.min(end, Math.max(...o.xs.map((x) => x.end)));
      end = Math.max(end, Math.max(...o.xs.map((x) => Math.min(x.end, ons[k + 1] ? ons[k + 1].t : x.end))));
      return { t: o.t, end, xs: o.xs.slice().sort((a, b) => a.n.d - b.n.d), stac: o.xs.every((x) => x.stac) };
    });
    let si = 0, prevE = null;
    bars.forEach((bar, i) => {
      const src = h === 'rh' ? bar.rhFull : bar.lhFull;
      if (orig[h][i]) { out[h][i] = src; prevE = null; return; }
      const b0 = bar.svT0, b1 = b0 + bar.len, evs = [];
      let x = b0;
      while (si < spans.length && spans[si].end <= b0 + 1e-6) si++;
      for (let k = si; k < spans.length && spans[k].t < b1 - 1e-6; k++) {
        const sp = spans[k], s = Math.max(sp.t, b0), e = Math.min(sp.end, b1);
        if (s > x + 1e-6) { evs.push(...skelEvents(null, x - b0, s - x, bar.key)); prevE = null; }
        const cont = sp.t < b0 && prevE && prevE.span === sp;
        let last = cont ? prevE.e : null;
        for (const pc of skelPieces(s - b0, e - s)) {
          const ev = { pos: pc.pos, dur: pc.dur, rest: false, code: pc.code, dots: pc.dots, v: 0, notes: sp.xs.map((y) => ({ d: y.n.d, a: y.n.a, midi: y.midi })) };
          if (sp.stac && !last) ev.art = 'a.';
          if (last) ev.notes.forEach((n, j) => { n.tieStop = true; n.tieFrom = { e: last, i: j }; last.notes[j].tieStart = true; last.notes[j].tieTo = { e: ev, i: j }; });
          evs.push(ev); last = ev;
        }
        prevE = { span: sp, e: last };
        x = e;
      }
      if (x < b1 - 1e-6) { evs.push(...skelEvents(null, x - b0, b1 - x, bar.key)); prevE = null; }
      out[h][i] = evs;
    });
  }
  // 和弦名：写在这个和弦段里左手第一个音上（原谱的小节本来就有）
  bars.forEach((bar, i) => {
    if (orig.lh[i]) return;
    for (const sg of bar.chSegs || []) {
      const L = out.lh[i];
      const e = L.find((e) => !e.rest && e.pos >= sg.pos && e.pos < sg.pos + sg.len && e.notes.some((n) => !n.tieStop)) || L.find((e) => e.pos === sg.pos);
      if (e) e.chordName = sg.name;
    }
  });
  const tmp = bars.map((bar, i) => ({ key: bar.key, rh: orig.rh[i] ? [] : out.rh[i], lh: orig.lh[i] ? [] : out.lh[i] }));
  finishTies(tmp); computeAccidentals(tmp);
  return (piece._sv[r] = out);
}
// 这小节这只手有没有连音线连到下一小节
function svTiesOut(bar, h) { return (h === 'rh' ? bar.rhFull : bar.lhFull).some((e) => !e.rest && e.notes.some((n) => n.tieTo && n.tieTo.e !== e && !(h === 'rh' ? bar.rhFull : bar.lhFull).includes(n.tieTo.e))); }
// 定制视奏的步骤：第 1 轮每段都弹；以后每轮只弹这一轮有变化的段
function svPlan(piece) {
  const bars = piece.bars, n = bars.length;
  const tsLen = (b) => (b.ts && b.ts.len) || b.len;
  const pick = n > 1 && bars[0].len < tsLen(bars[0]) - 1e-6 ? 1 : 0;
  const segs = []; let a = 1;
  for (;;) {
    const b = a + SV.len - 1 + (a === 1 ? pick : 0);
    if (b >= n) { segs.push({ a, b: n }); break; }
    segs.push({ a, b }); a = b - SV.overlap + 1;
  }
  const last = segs[segs.length - 1];   // 最后一段不够 8 小节：往前多重叠几小节
  if (segs.length > 1 && last.b - last.a + 1 < SV.len) last.a = Math.max(1, n - SV.len + 1);
  const steps = [];
  for (let r = 1; r <= piece.svRounds; r++) for (const sg of segs) {
    const bs = bars.slice(sg.a - 1, sg.b);
    if (r > 1 && !bs.some((b) => svCount(b, r) > svCount(b, r - 1))) continue;
    steps.push({ kind: 'sv', round: r, a: sg.a, b: sg.b, hand: 'both', wait: true, timed: true, glide: true, need: 1, speed: 100, nmax: Math.max(...bs.map((b) => svCount(b, r))), full: bs.every((b) => svCount(b, r) === b.svOrder.length) });
  }
  return { segs, steps };
}
async function svOpen() {
  const r = await learnLoadBytes(await inflateRaw(b64urlToBytes(SONGS.full)), 'score');
  const id = r.id + 'sv', name = `${r.name} · 定制视奏`;
  if (!(pieceList().some((p) => p.id === id) && (await IDB.get('piece:' + id)))) {
    const rec = await IDB.get('piece:' + r.id);
    await IDB.put('piece:' + id, Object.assign({}, rec, { name, course: 'sv' }));
    const list = pieceList().filter((p) => p.id !== id); list.unshift({ id, name, kind: rec.kind, bars: r.n, added: today() }); lsSet('sr.pieces', list);
  }
  await learnEnter(id);
}

/* ---------------- 分页 ---------------- */
function learnPages(piece) {
  S.lineBudget = lineBudget();
  const cw = $('score').clientWidth || window.innerWidth;
  const nLines = cw < 700 && window.innerHeight > window.innerWidth ? 4 : 2;
  const bars = piece.bars;
  const est = bars.map((b) => {
    const on = new Set(); let acc = 0;
    for (const h of ['rh', 'lh']) for (const e of b[h]) { if (!e.rest) { on.add(e.pos); acc += e.notes.filter((n) => n.acc).length; } }
    return (34 + 24 * on.size + 7 * acc) * 1.06 + 26;
  });
  const budget = S.lineBudget || 1550;
  const pages = []; let i = 0;
  while (i < bars.length) {
    let per = 1;
    for (const p of [4, 3, 2]) {
      let ok = true;
      for (let l = 0; l < nLines; l++) { const s = i + l * p; if (s >= bars.length) break; const sum = est.slice(s, s + p).reduce((a, x) => a + x, 0); if (150 + sum > budget) { ok = false; break; } }
      if (ok) { per = p; break; }
    }
    const take = Math.min(per * nLines, bars.length - i);
    pages.push(bars.slice(i, i + take)); i += take;
  }
  const exs = pages.map((pb, pi) => {
    pb.forEach((b) => { b.sysIdx = undefined; b.anchors = null; for (const h of ['rh', 'lh']) for (const e of b[h]) { e.el = null; e.sn = null; } });
    return {
      learn: true, li: 3, ei: pi, gi: pi, pageIdx: pi, title: piece.title, key: pb[0].key, ts: pb[0].ts, bpm: piece.bpm, bars: pb,
      noCountIn: true, showTs: pi === 0, barFrom: pb[0].num, barTo: pb[pb.length - 1].num, nBarsTotal: bars.length,
      prevBar: pi > 0 ? pages[pi - 1][pages[pi - 1].length - 1] : null, tex: 'piano',
    };
  });
  return exs;
}

/* ---------------- 练习数据 ---------------- */
function learnDefaults(n) {
  return { a: 1, b: Math.min(n, 8), method: 'plan', plan: { i: 0 }, planV: 5, finger: true, ladder: { start: 60, step: 5, speed: 60 }, back: { chunk: 2, stage: 1 }, need: 3, streak: 0, speed: 80, heat: true, loop: true, stats: {}, log: [], days: {} };
}
function learnSave() { if (LM.id && LM.data) lsSet('sr.learn.' + LM.id, LM.data); }
function learnActiveRange() {
  const D = LM.data, n = LM.bars.length;
  if (planOn() && !planDone()) { const st = planStep(); return { a: st.a, b: st.b }; }
  let a = clamp(D.a, 1, n), b = clamp(D.b, a, n);
  if (D.method === 'back') { const C = D.back.chunk; const stages = Math.ceil((b - a + 1) / C); const s = clamp(D.back.stage, 1, stages); a = Math.max(a, b - s * C + 1); }
  return { a, b };
}
function learnBackStages() { const D = LM.data; return Math.ceil((D.b - D.a + 1) / D.back.chunk); }
function learnSetRangeT0() {
  const R = learnActiveRange();
  LM.startT0 = LM.bars[R.a - 1].t0; LM.endT0 = LM.bars[R.b - 1].t1;
  return R;
}
function learnRangeStartCur() { const R = learnActiveRange(); const b = LM.bars[R.a - 1]; return { ex: b.ex, bar: b.bi }; }
function learnFollowStartT0() { return LM._followFrom ?? LM.startT0; }

/* ---------------- 学习计划：自动切段、分手、提速，按步骤过关 ---------------- */
const HAND_CN = { rh: '右手', lh: '左手', both: '双手' };
// 一小节一只手的内容（用来找重复的小节）
function barSig(bar, h) { return bar[h].filter((e) => !e.rest).map((e) => `${e.pos}:${e.dur}:${e.notes.filter((n) => !n.tieStop).map((n) => n.midi).join('.')}`).join(' '); }
// 切段：每段 4 小节（约一句）；2/4 这类短小节用 8 小节；音特别密时用 2 小节；
// 弱起小节并进第一段；最后剩下太短的并进最后一段
function planSegments(bars) {
  const n = bars.length, segs = [];
  const tsLen = (b) => (b.ts && b.ts.len) || b.len;
  const nEv = (b) => b.rh.filter((e) => !e.rest).length + b.lh.filter((e) => !e.rest).length;
  const pickup = n > 1 && bars[0].len < tsLen(bars[0]) - 1e-6;
  let i = 0;
  while (i < n) {
    let L = tsLen(bars[i]) * 4 < 250 ? 8 : 4;
    const span = bars.slice(i, i + L);
    if (span.reduce((a, b) => a + nEv(b), 0) / span.length > 24) L = L / 2;
    let b = Math.min(n, i + L + (pickup && i === 0 ? 1 : 0));
    if (n - b > 0 && n - b < Math.ceil(L / 2)) b = n;
    segs.push({ a: i + 1, b });
    i = b;
  }
  return segs;
}
// 生成全部步骤。每段：没学过的手先单手（先听一遍 → 等待模式），再双手（等待模式）；
// 每个练习步骤都是等待模式（timed）：光标等你弹对才往前走，但要按原速的节拍弹，连续 3 遍音、节拍、速度都对才过关（见 learnPassEnd）。
// 单手时 App 只在“先听一遍”时弹这只手做示范，另一只手不出声；
// 两只手都和前面学过的小节基本一样时只复习。从第二段起每段和上一段连起来练；
// 每 4 段（约 16 小节）连成一大段；最后整首。
// 左手第一次学的段落，先练“左手骨架”（每个和弦：低音 + 柱式和弦），再听、再弹原谱；左手本来就很稀（音数不到骨架的 2 倍）的段落不加。
// mode：省略 = 现在的计划；'v4' = 2026-12-15 没有骨架的计划；'dyn' = 2026-12-13 的动态速度计划；true = 更早的固定速度计划。旧的只用来把旧进度对到新编号。
function planSteps(piece, mode) {
  const legacy = mode === true, dynMode = mode === 'dyn', noSkel = !!mode;
  const skelUseful = (a, b) => {
    if (noSkel) return false;
    let full = 0, sk = 0;
    for (const bar of bars.slice(a - 1, b)) { if (!bar.lhSkel) return false; full += (bar.lhFull || bar.lh).filter((e) => !e.rest && e.notes.some((n) => !n.tieStop)).length; sk += bar.nSkel; }
    return full >= 2 * sk;
  };
  const bars = piece.bars, segs = planSegments(bars);
  const seen = { rh: new Set(), lh: new Set() };
  const steps = [];
  const add = (s) => steps.push(Object.assign({ wait: false, speed: 100, need: 2, kind: 'learn' }, s));
  // 一组固定速度的步骤（旧）↔ 一步动态速度（新）
  const ramp = (base, speeds) => {
    if (legacy) speeds.forEach((sp, j) => add({ ...base, speed: sp, ...(sp === 100 && base.hand === 'both' && base.kind !== 'run' ? { need: 3 } : {}), ...(base.hand !== 'both' ? (sp < 100 ? { sound: 'mine' } : { metro: true }) : {}) }));
    else if (dynMode) add({ ...base, dyn: true, start: speeds[0], speed: 100 });
    else add({ ...base, wait: true, timed: true, need: 3 });
  };
  let blk = 0;   // 当前大段从第几段开始
  const addRun = (k) => {
    const a = segs[blk].a, b = segs[k].b;
    if (k - blk >= 1 && !(a === 1 && b === bars.length)) ramp({ a, b, seg: k + 1, hand: 'both', kind: 'run' }, [80, 100]);
    blk = k + 1;
  };
  segs.forEach((sg, k) => {
    const bs = bars.slice(sg.a - 1, sg.b);
    const has = {}, isNew = {};
    for (const h of ['rh', 'lh']) {
      const sigs = bs.map((b) => barSig(b, h));
      has[h] = sigs.some((s) => s);
      isNew[h] = has[h] && sigs.filter((s) => s && !seen[h].has(s)).length / bs.length > 0.25;
      sigs.forEach((s) => s && seen[h].add(s));
    }
    if (!has.rh && !has.lh) return;
    const R = { a: sg.a, b: sg.b, seg: k + 1 };
    const both = has.rh && has.lh;
    const hh = both ? 'both' : has.rh ? 'rh' : 'lh';
    if (both) for (const h of ['rh', 'lh']) if (isNew[h]) {
      if (h === 'lh' && skelUseful(sg.a, sg.b)) add({ ...R, hand: 'lh', kind: 'skel', wait: true, timed: true, need: 3 });
      add({ ...R, hand: h, kind: 'listen', need: 1, sound: 'mine' });
      if (legacy || dynMode) add({ ...R, hand: h, wait: true });
      ramp({ ...R, hand: h }, [70, 100]);
    }
    if (isNew.rh || isNew.lh) {
      if (hh === 'lh' && skelUseful(sg.a, sg.b)) add({ ...R, hand: 'lh', kind: 'skel', wait: true, timed: true, need: 3 });
      if (legacy || dynMode) add({ ...R, hand: hh, wait: true });
      ramp({ ...R, hand: hh }, [60, 80, 100]);
    } else ramp({ ...R, hand: hh, kind: 'review' }, [80, 100]);
    if (k > 0) ramp({ a: segs[k - 1].a, b: sg.b, seg: k + 1, hand: 'both', kind: 'join' }, [80, 100]);
    if ((k + 1) % 4 === 0) addRun(k);
  });
  if (blk < segs.length - 1) addRun(segs.length - 1);
  if (segs.length > 2) ramp({ a: 1, b: bars.length, seg: segs.length, hand: 'both', kind: 'whole' }, [80, 100]);
  return { segs, steps };
}
// 旧计划（old 是它的步骤表）第 i 步 → 现在的计划第几步：同一段、同一只手、同一类的那一步
// （旧计划里同一段同一只手的“等待模式”和各个速度，现在都合成一步等待模式）
function planMigrateTo(old, steps, i) {
  if (i >= old.length) return steps.length;
  const o = old[Math.max(0, i)];
  const k = steps.findIndex((st) => st.a === o.a && st.b === o.b && st.hand === o.hand && st.kind === o.kind);
  return k < 0 ? 0 : k;
}
// 旧版计划（没有“先听一遍”）的第 i 步，对应现在的第几步；正要开始单手认音的，从它前面的“先听一遍”开始
function planMigrateIdx(steps, i) {
  const old = []; steps.forEach((st, k) => { if (st.kind !== 'listen') old.push(k); });
  if (i >= old.length) return steps.length;
  const k = old[Math.max(0, i)];
  return k > 0 && steps[k - 1].kind === 'listen' ? k - 1 : k;
}
function planListening() { const st = planOn() && !planDone() ? planStep() : null; return !!st && st.kind === 'listen'; }
// 本步 App 出什么声：示范（只弹我练的手）或不出声。等待模式没连 MIDI 时改成慢速示范
function planSound(st) { if (st.wait) return MIDI.connected ? 'none' : (st.hand === 'both' ? 'none' : 'mine'); return st.sound || 'none'; }
function planMetro(st) { if (st.glide && MIDI.connected) return true; if (st.wait) return !MIDI.connected && st.hand === 'both'; return st.kind !== 'listen' && (st.hand === 'both' || !!st.metro); }
function planOn() { return LM.active && LM.data && LM.data.method === 'plan' && LM.plan && LM.plan.steps.length > 0; }
function planIdx() { return clamp(LM.data.plan.i, 0, LM.plan.steps.length - 1); }
function planStep() { return planOn() ? LM.plan.steps[planIdx()] : null; }
function planDone() { return planOn() && LM.data.plan.i >= LM.plan.steps.length; }
// 本步实际用的速度：等待模式（连着 MIDI）按原速的节拍判；没连 MIDI 时等待模式换成 50% 慢速
function planSpeed(st) { return st.wait ? (MIDI.connected ? 100 : 50) : st.speed; }
function planSpeedText(st) { if (st.kind === 'listen') return '先听一遍'; return st.wait ? (MIDI.connected ? '等待模式' : '50% 慢速') : `${st.speed}%`; }
// 这一步要不要按原速判节拍（等待模式 + MIDI）
function learnTimed() { const st = planOn() && !planDone() ? planStep() : null; return !!(st && st.timed && MIDI.connected); }
// 判定和分级练习一样：每个音都弹对、没有错键、比四分音符长的音按够时值的六成才抬手（HOLD_FRAC），
// 每个音弹下去的时刻和该弹的时刻差不超过 0.25 秒（分级练习的判定窗口）。等待模式没有一直走的拍子，
// 所以“该弹的时刻”从上一个音实际弹下去的时刻按原速往后算；另外整遍平均速度要在原速 ±10% 以内
const TIM = { win: 0.25, tempo: 0.1 };
function pieceBpm() { const ex = S.exs[P.curEx] || S.exs[0]; return ex ? ex.bpm : 80; }
function planStepLabel(st) {
  if (st.kind === 'sv') return `第${st.round}轮 · 第${st.a}–${st.b}小节 · 每小节≤${st.nmax}音${st.full ? '（原谱）' : ''} · ${planSpeedText(st)}`;
  const pre = { join: '连接 ', run: '大段 ', whole: '整首 ', review: '复习 ', learn: '', listen: '', skel: '骨架 ' }[st.kind];
  return `${pre}第${st.a}–${st.b}小节 · ${HAND_CN[st.hand]} · ${planSpeedText(st)}`;
}
function planWhy(st) {
  const other = st.hand === 'rh' ? '左手' : '右手';
  if (st.kind === 'join') return '把上一段和这一段连起来，练段落之间的衔接。';
  if (st.kind === 'run') return `把这几段连成一大段（第 ${st.a}–${st.b} 小节）。`;
  if (st.kind === 'whole') return '所有段落都学过了：整首连起来。';
  if (st.kind === 'review') return '这一段和前面学过的小节基本一样，双手直接复习。';
  if (st.kind === 'sv') return `定制视奏第 ${st.round}/${LM.piece.svRounds} 轮：${st.full ? '这一段已经是原谱了。' : `谱是从原谱里挑音减出来的${st.round === 1 ? '：每小节只留 4–5 个音——旋律的主要音和每个和弦的低音，听起来就是原曲的样子' : '：每小节比上一轮多 1 个音（已经和原谱一样的小节不变）'}，这一段每小节最多 ${st.nmax} 个音。`}8 小节一段，相邻两段首尾重叠 2 小节。双手，等待模式，App 不出声。${MIDI.connected ? glideWhy() : ''}`;
  if (st.kind === 'skel') return `左手骨架：谱上的左手换成了简化版——每个和弦先弹低音，再按住整个和弦（谱上方写着和弦名）。先把这几小节的和弦和低音走向记住，后面再弹原谱的分解和弦。右手不出声，谱上画成浅色。${MIDI.connected ? timedWhy() : ''}`;
  if (st.kind === 'listen') return `先不弹：听 App 把${HAND_CN[st.hand]}这一段原速弹一遍，看着谱和指法，记住它该是什么声音。听完自动进下一步。`;
  if (st.hand !== 'both') {
    const dim = `${other}不出声，谱上画成浅色。`;
    if (st.wait) return MIDI.connected ? `等待模式：你弹对了光标才往前走，App 不出声。${dim}${timedWhy()}` : `单手认音，慢速，App 弹${HAND_CN[st.hand]}做示范。${dim}`;
    if (st.sound === 'mine') return `${HAND_CN[st.hand]}跟着 App 的示范一起弹，把节奏弹稳。${dim}`;
    return `${HAND_CN[st.hand]}自己弹：App 不再示范，只有节拍器。${dim}`;
  }
  if (st.wait) return MIDI.connected ? `双手合起来，等待模式：你弹对了光标才往前走，App 不出声。${timedWhy()}` : '双手合起来，慢速，先找准两只手的配合。';
  return `双手跟着节拍器弹，${planSpeed(st)}%。`;
}
function glideWhy() { return `开头 App 打一小节预备拍，然后光标按原速（♩=${Math.round(pieceBpm())}）往前滑，节拍器跟着打拍子（不想听节拍器可以把“节拍器”勾掉）。光标走到音上时弹下去，前后 ${TIM.win} 秒以内算准时；你还没弹，光标和节拍器就停在那个音上等你，弹对了从那里接着走，这个音算不准时。按分级练习的标准判，弹对 1 遍就过关。不准时或抬早的音画成橙色。`; }
function timedWhy(need = 3) { return `开头 App 按原速打一小节拍子；跟着这个速度弹（♩=${Math.round(pieceBpm())}），按分级练习的标准判，${need > 1 ? `连续弹对 ${need} 遍` : '弹对 1 遍就'}过关。没弹准之前可以慢慢弹，只是那遍不计。不准时或抬早的音画成橙色。`; }
// 把本步的设置套上：范围、哪只手、声音、等待模式、速度、节拍器
function planApply() {
  const st = planStep(); if (!st) return;
  const D = LM.data;
  D.a = st.a; D.b = st.b;
  S.settings.hand = st.hand; S.settings.sound = planSound(st);
  S.settings.follow = !!(st.wait && MIDI.connected);
  S.settings.metro = planMetro(st);
  $('selHand').value = st.hand; $('selSound').value = S.settings.sound; $('cMetro').checked = S.settings.metro;
  const cf = $('cFollow'); if (cf) cf.checked = S.settings.follow;
  updateHandDim();
  if (S.settings.speed !== planSpeed(st)) setSpeed(planSpeed(st)); else saveSettings();
}
// 这一遍是不是按本步的要求弹的（手动改了手或调慢了速度就不计）
function planPassValid() {
  if (!planOn() || planDone()) return true;
  const st = planStep();
  if (S.settings.hand !== st.hand) { toast(`这一步要求${HAND_CN[st.hand]}，这遍不计`); return false; }
  if (!st.wait && S.settings.speed < planSpeed(st)) { toast(`这一步要求速度 ${planSpeed(st)}%，这遍是 ${S.settings.speed}%，不计`); return false; }
  return true;
}
function planGo(i, why) {
  const D = LM.data; const N = LM.plan.steps.length;
  D.plan.i = clamp(i, 0, N); D.streak = 0;
  learnSave();
  if (D.plan.i >= N) { learnRestart(); toast(why || '🎉 学习计划全部完成！'); return; }
  learnRestart(planApply);
  if (why) toast(why);
}
function planJudgeDone() {
  const D = LM.data; const N = LM.plan.steps.length; const i = planIdx(); const st = LM.plan.steps[i];
  learnLog({ d: today(), a: st.a, b: st.b, m: 'plan', st: i + 1, of: N, h: st.hand, sp: st.timed ? '原速节拍' : planSpeedText(st) });
  if (i + 1 >= N) { planGo(N, `🎉 第 ${N}/${N} 步过关，《${LM.piece.title}》整首原速弹下来了！`); return; }
  const nx = LM.plan.steps[i + 1];
  planGo(i + 1, `🎉 第 ${i + 1} 步过关！下一步：${planStepLabel(nx)}`);
}
function planRenderList() {
  const box = $('lPlan'); if (!box) return;
  if (!planOn()) { box.hidden = true; return; }
  box.hidden = false;
  const cur = LM.data.plan.i;
  box.innerHTML = '<ol>' + LM.plan.steps.map((st, i) => `<li class="${i < cur ? 'done' : i === cur ? 'cur' : ''}">${i < cur ? '✓ ' : ''}${planStepLabel(st)}</li>`).join('') + '</ol>';
  const c = box.querySelector('li.cur'); if (c && !box.hidden) box.scrollTop = Math.max(0, c.offsetTop - box.clientHeight / 2);
}

/* ---------------- 指法提示 ----------------
 * 原谱（MusicXML）带的指法照用；没有的自动算：把每只手的音按先后排成一串，给每个音（和弦）选手指，
 * 让“手指跨度不舒服、穿指、同指挪位、拇指和小指上黑键”这些代价的总和最小（动态规划）。
 * 手指两两之间能够到的音程用 Parncutt 等 1997 年的表（半音数，右手从小指号到大指号）：
 * [勉强最小, 舒服最小, 放松最小, 放松最大, 舒服最大, 勉强最大]
 * 只在需要提示的地方显示：每段的第一个音，以及手离开“五指原位”的地方（穿指、扩指、换把位、跳）。 */
const FG_SPAN = { 12: [-5, -3, 1, 5, 8, 10], 13: [-4, -2, 3, 7, 10, 12], 14: [-3, -1, 5, 9, 12, 14], 15: [-1, 1, 7, 10, 13, 15], 23: [1, 1, 1, 2, 3, 5], 24: [1, 1, 3, 4, 5, 7], 25: [2, 2, 5, 6, 8, 10], 34: [1, 1, 1, 2, 2, 4], 35: [1, 1, 3, 4, 5, 7], 45: [1, 1, 1, 2, 3, 5] };
const FG_JUMP = 16;
const FG_LAZY = 5;   // 手本来不用动、却提前换了手指的代价：只有后面能省下更多时才值得提前换
const fgBlack = (m) => [1, 3, 6, 8, 10].includes(mod(m, 12));
// 先用 f1 弹 m1、再用 f2 弹 m2（连着弹）的代价
function fgPair(m1, f1, m2, f2, lh) {
  let d = m2 - m1; if (lh) d = -d;
  if (d === 0) return f1 === f2 ? 0 : 4;   // 同音换指
  if (f1 === f2) return 10 + Math.abs(d) * 0.5;   // 同一个手指挪到别的音
  const lo = Math.min(f1, f2), hi = Math.max(f1, f2), T = FG_SPAN[lo * 10 + hi];
  const s = f1 < f2 ? d : -d;
  // 够不着：只能挪手。往哪边挪，就倾向于用那一侧最外面的手指落下（往低音挪，左手落小指、右手落拇指）
  if (s < T[0] || s > T[5]) return FG_JUMP + 0.3 * (d > 0 ? f1 - 1 + 5 - f2 : 5 - f1 + f2 - 1);
  if (s < 0) {   // 穿指（拇指从下面穿，或别的手指从拇指上面跨）
    const tm = f1 === 1 ? m1 : m2, om = f1 === 1 ? m2 : m1;
    return 2 - 1.5 * s + 2 * Math.max(0, T[1] - s) + (hi === 4 ? 0.7 : hi === 5 ? 3 : 0) + (fgBlack(tm) && !fgBlack(om) ? 3 : 0);
  }
  const w = lo === 1 ? 1 : 2;
  let c = 0;
  if (s < T[1]) c += 2 * (T[1] - s); else if (s > T[4]) c += 2 * (s - T[4]);
  if (s < T[2]) c += w * (T[2] - s); else if (s > T[3]) c += w * (s - T[3]);
  return c;
}
// 同时按住几个音（和弦，或一个音按着、另一个音在动）的代价
function fgChord(ns, fs, lh) {
  let c = 0;
  for (let i = 0; i < ns.length; i++) {
    const f = fs[i], m = ns[i].midi;
    if (f >= 4) c += ns.length > 1 ? 0.5 : 0.1;   // 单音时几乎不罚：不然一串同音会为了躲开 4、5 指而提前穿指
    if (fgBlack(m)) c += f === 1 ? 2 : f === 5 ? 1 : 0;
  }
  const pair = (i, j) => {
    let a = i, b = j; if (fs[a] > fs[b]) [a, b] = [b, a];
    const T = FG_SPAN[fs[a] * 10 + fs[b]];
    let sp = ns[b].midi - ns[a].midi; if (lh) sp = -sp;
    if (sp > T[5]) return 30 + 3 * (sp - T[5]);
    let x = 0;
    if (sp > T[4]) x += 2 * (sp - T[4]);
    if (sp > T[3]) x += sp - T[3]; else if (sp < T[2]) x += T[2] - sp;
    return x;
  };
  for (let i = 0; i + 1 < ns.length; i++) c += pair(i, i + 1);
  if (ns.length > 2) c += pair(0, ns.length - 1);
  return c;
}
const FG_COMBOS = (() => { const out = { 0: [[]] }; for (let k = 1; k <= 5; k++) { out[k] = []; const rec = (st, acc) => { if (acc.length === k) { out[k].push(acc); return; } for (let f = st; f <= 5; f++) rec(f + 1, [...acc, f]); }; rec(1, []); } return out; })();
// 一只手的全部起音位置
function fgOnsets(bars, h) {
  const ons = []; let t0 = 0;
  bars.forEach((bar, bi) => {
    const m = new Map();
    for (const e of bar[h]) {
      if (e.rest) continue;
      e.notes.forEach((n, i) => {
        if (n.tieStop) return;
        let o = m.get(e.pos); if (!o) m.set(e.pos, (o = { t: t0 + e.pos, bi, items: [] }));
        o.items.push({ e, i, midi: n.midi, d: n.d, end: t0 + e.pos + (n.tieDur || e.dur), fix: n.fg });
      });
    }
    [...m.keys()].sort((a, b) => a - b).forEach((k) => ons.push(m.get(k)));
    t0 += bar.len;
  });
  return ons;
}
function fgSolveHand(bars, h) {
  const lh = h === 'lh';
  const ons = fgOnsets(bars, h);
  let prev = null;
  for (const o of ons) {
    // 这一刻新弹的音（同音只算一个；一只手最多 5 个）
    const seen = new Map();
    for (const it of o.items) { if (seen.has(it.midi)) { const x = seen.get(it.midi); x.dup.push(it); if (it.fix && !x.fix) x.fix = it.fix; x.end = Math.max(x.end, it.end); } else seen.set(it.midi, { midi: it.midi, d: it.d, end: it.end, fix: it.fix, it, dup: [], held: false }); }
    let nw = [...seen.values()].sort((a, b) => a.midi - b.midi);
    if (nw.length > 5) nw = lh ? nw.slice(0, 5) : nw.slice(-5);
    // 上一刻弹的、现在还按着的音：手指不能动。够不着的（靠踏板延音）不算
    let held = prev ? prev.ns.filter((x) => x.end > o.t + 1e-6 && !seen.has(x.midi)).map((x) => ({ midi: x.midi, d: x.d, end: x.end, held: true })) : [];
    if (held.length) { const all = [...nw, ...held].map((x) => x.midi); if (nw.length + held.length > 5 || Math.max(...all) - Math.min(...all) > 14) held = []; }
    o.ns = [...nw, ...held].sort((a, b) => a.midi - b.midi);
    o.hasHeld = held.length > 0;
    let st = FG_COMBOS[o.ns.length].map((c) => (lh ? c.slice().reverse() : c));
    const fixed = st.filter((fs) => o.ns.every((x, i) => !x.fix || x.fix === fs[i]));
    if (fixed.length) st = fixed;
    o.st = st; o.base = st.map((fs) => fgChord(o.ns, fs, lh));
    prev = o;
  }
  // 动态规划。状态 = （上一刻的手指，这一刻的手指）：这样“穿过去弹一个音再回来”可以按回到原来的手位算，
  // 不会被当成又挪了一次手。
  const N = ons.length; if (!N) return ons;
  const trans = (p, o, tp = p) => {   // p 的每种指法 → o 的每种指法 的代价（来得及挪手的时间按紧挨着的前一刻 tp 算）
    const gap = o.t - Math.max(...tp.ns.map((x) => x.end));
    // 中间有休止、或者前一个音够长，手来得及挪：挪手的代价封顶
    const held0 = o.t - tp.t;
    const cap = gap >= 24 - 1e-6 ? 2 : gap >= 12 - 1e-6 ? 5 : held0 >= 48 - 1e-6 ? 6 : held0 >= 24 - 1e-6 ? 10 : FG_JUMP;
    const tr = (a, fa, b, fb) => (a.midi === b.midi && gap < 48 ? fgPair(a.midi, fa, b.midi, fb, lh) : ((c) => (c >= FG_JUMP ? Math.min(cap, FG_JUMP) + (c - FG_JUMP) : Math.min(cap, c) + 0.05 * c))(fgPair(a.midi, fa, b.midi, fb, lh)));
    const ph = p.ns.length - 1, ch = o.ns.length - 1;
    return p.st.map((pf) => o.st.map((fs) => (tr(p.ns[0], pf[0], o.ns[0], fs[0]) + tr(p.ns[ph], pf[ph], o.ns[ch], fs[ch])) / 2));
  };
  const heldCost = (p, o) => {   // 按着不放的音手指不能换
    const hi = o.ns.map((x) => (x.held ? p.ns.findIndex((y) => y.midi === x.midi) : -1));
    return p.st.map((pf) => o.st.map((fs) => { let c = 0; for (let i = 0; i < fs.length; i++) if (hi[i] >= 0 && pf[hi[i]] !== fs[i]) c += 1000; return c; }));
  };
  // cost[p][s]：上一刻用 p、这一刻用 s 的最小总代价；back[k][p][s] = 再上一刻的指法
  // “不用换就不换”：这个音如果顺着手位就能弹（相邻手指弹相邻的音、同音不换指，或者这个手位里刚用某个手指弹过它），
  // 换成别的手指要多算 FG_LAZY。这样只在后面确实需要时才提前换，而不是为了很远的地方早早挪手。
  const lazy = (p, o, hab) => {
    if (o.hasHeld || p.ns.length !== 1 || o.ns.length !== 1) return null;
    const a = p.ns[0], b = o.ns[0], dd = (b.d - a.d) * (lh ? -1 : 1), near = Math.abs(dd) === 1 && Math.abs(b.midi - a.midi) <= 2;
    return p.st.map((pf) => o.st.map((fs) => {
      const g = a.midi === b.midi ? pf[0] : near && pf[0] + dd >= 1 && pf[0] + dd <= 5 ? pf[0] + dd : 0;
      return (g || hab) && fs[0] !== g && fs[0] !== hab ? FG_LAZY : 0;
    }));
  };
  const run = (habit) => {
  let cost = [ons[0].base.slice()];
  const backs = [null];
  for (let k = 1; k < N; k++) {
    const o = ons[k], p = ons[k - 1];
    const D1 = o.hasHeld ? heldCost(p, o) : trans(p, o);
    const Z = lazy(p, o, habit ? habit[k] : 0);
    // 上一步是穿指（手没挪，只是一个手指穿过去）时，这一步可以按“回到穿指之前的手位”算
    const q0 = k >= 2 ? ons[k - 2] : null;
    const D2 = !o.hasHeld && q0 && !p.hasHeld && q0.ns.length === 1 && p.ns.length === 1 ? trans(q0, o, p) : null;
    const X = D2 ? q0.st.map((qf) => p.st.map((pf) => { const fa = qf[0], fb = pf[0]; if (fa === fb || Math.min(fa, fb) !== 1) return false; const d = (p.ns[0].midi - q0.ns[0].midi) * (lh ? -1 : 1), sp = fa < fb ? d : -d; return sp < 0 && sp >= FG_SPAN[10 + Math.max(fa, fb)][0]; })) : null;
    const next = [], back = [];
    for (let pi = 0; pi < p.st.length; pi++) {
      next.push(new Array(o.st.length)); back.push(new Array(o.st.length));
      for (let si = 0; si < o.st.length; si++) {
        let best = Infinity, bq = 0;
        for (let qi = 0; qi < cost.length; qi++) {
          let t = D1[pi][si]; if (D2 && X[qi][pi]) t = Math.min(t, D2[qi][si] + 1);
          if (Z) t += Z[pi][si];
          const c = cost[qi][pi] + t;
          if (c < best) { best = c; bq = qi; }
        }
        next[pi][si] = best + o.base[si]; back[pi][si] = bq;
      }
    }
    cost = next; backs.push(back);
  }
  let bp = 0, bs = 0, bc = Infinity;
  cost.forEach((row, pi) => row.forEach((c, si) => { if (c < bc) { bc = c; bp = pi; bs = si; } }));
  for (let k = N - 1; k >= 0; k--) {
    ons[k].fs = ons[k].st[bs];
    if (k > 0) { const q = backs[k][bp][bs]; bs = bp; bp = q; }
  }
  };
  // 前面不远处弹过同样的两个音（上一个音 → 这个音）时用的手指：同样的音型尽量用同样的指法。
  // 要先有一遍结果才知道，所以算几遍
  const habits = () => ons.map((o, k) => {
    if (k < 1 || o.ns.length !== 1 || o.hasHeld || ons[k - 1].ns.length !== 1) return 0;
    const a = ons[k - 1].ns[0].midi, b = o.ns[0].midi;
    for (let j = k - 1; j >= 1 && j >= k - 16; j--) {
      const q = ons[j], r = ons[j - 1];
      if (q.ns.length === 1 && r.ns.length === 1 && !q.hasHeld && q.ns[0].midi === b && r.ns[0].midi === a) return q.fs[0];
    }
    return 0;
  });
  run(null);
  for (let it = 0, last = ''; it < 3; it++) {
    const sig = ons.map((o) => o.fs.join('')).join(',');
    if (sig === last) break;
    last = sig; run(habits());
  }
  for (const o of ons) o.st = o.base = null;
  return ons;
}
// 从上一个音到这个音，是不是还在“五指原位”里（相邻的手指弹相邻的音）：是的话不用提示
function fgPredictable(a, fa, b, fb, lh) {
  if (a.midi === b.midi) return fa === fb;
  const dd = (b.d - a.d) * (lh ? -1 : 1);
  return fb - fa === dd && Math.abs(b.midi - a.midi) <= 7;
}
// 穿指 / 跨指：音往上走却换到更靠拇指一侧的手指（拇指从下面穿过去），或者音往下走却换到更靠小指一侧的手指
//（手指从拇指上面跨过去）。中间隔了一拍以上的休止算挪手，不算。
function fgIsCross(p, o, lh) {
  if (!p || o.hasHeld) return false;
  if (o.t - Math.max(...p.ns.map((x) => x.end)) >= 24 - 1e-6) return false;
  const one = (a, fa, b, fb) => { const dd = (b.midi - a.midi) * (lh ? -1 : 1); return dd !== 0 && fa !== fb && (dd > 0) !== (fb > fa); };
  const ph = p.ns.length - 1, ch = o.ns.length - 1;
  return one(p.ns[0], p.fs[0], o.ns[0], o.fs[0]) && one(p.ns[ph], p.fs[ph], o.ns[ch], o.fs[ch]);
}
// 需要标出来的穿指位置：穿之前的那个音和穿过去落下的那个音都标
function fgCrossSet(ons, lh) {
  const set = new Set();
  ons.forEach((o, k) => { if (k && fgIsCross(ons[k - 1], o, lh)) { set.add(k - 1); set.add(k); } });
  return set;
}
// 视奏练习：只在穿指 / 跨指的地方标指法数字
function fgSight(ex) {
  if (ex._fgX) return;
  ex._fgX = true;
  for (const h of ['rh', 'lh']) {
    let ons; try { ons = fgSolveHand(ex.bars, h); } catch (er) { continue; }
    const force = fgCrossSet(ons, h === 'lh');
    force.forEach((k) => { const o = ons[k]; o.ns.forEach((x, i) => { if (x.held) return; const e = x.it.e; (e.fgX = e.fgX || [])[x.it.i] = o.fs[i]; }); });
  }
}
function fgSightApply(ex, on) {
  fgSight(ex);
  for (const b of ex.bars) for (const h of ['rh', 'lh']) for (const e of b[h]) { if (on && e.fgX) e.fgShow = e.fgX; else delete e.fgShow; }
}
function fgCompute(piece, segs) {
  const segStart = new Set(segs.map((s) => s.a - 1));
  const res = {};
  for (const h of ['rh', 'lh']) {
    const lh = h === 'lh';
    const ons = fgSolveHand(piece.bars, h);
    const shown = new Map(); let barOf = -1, inBar = 0, hasSrc = false;
    const force = fgCrossSet(ons, lh);   // 穿指的地方要标，不受“每小节最多 3 处”限制（同样的穿法 8 小节内标过的不重复）
    ons.forEach((o, k) => {
      const nw = []; o.ns.forEach((x, i) => { if (!x.held) nw.push({ x, f: o.fs[i] }); });
      const p = k ? ons[k - 1] : null;
      const first = segStart.has(o.bi) && (!p || p.bi !== o.bi) || !p;
      let show = first;
      if (!show && !o.hasHeld) {
        const ph = p.ns.length - 1, ch = o.ns.length - 1;
        show = !fgPredictable(p.ns[0], p.fs[0], o.ns[0], o.fs[0], lh) || !fgPredictable(p.ns[ph], p.fs[ph], o.ns[ch], o.fs[ch], lh);
      } else if (!show) show = nw.some(({ x, f }) => !o.ns.some((y, i) => y.held && fgPredictable(y, o.fs[i], x, f, lh)));
      // 同样的手型（从哪个手指到哪个手指、隔几个半音；挪手之后落在哪个手指上）前面 8 小节内提示过就不重复
      let key = nw.map(({ x, f }) => f + '@' + (x.midi - nw[0].x.midi)).join(' ');
      if (o.hasHeld) { const hi = o.ns.findIndex((y) => y.held); key = 'H' + o.fs[hi] + '@' + (nw[0].x.midi - o.ns[hi].midi) + '|' + key; }
      else if (p && nw.length === 1) {
        const a = p.ns[0], fa = p.fs[0], b = o.ns[0], fb = o.fs[0];
        const T = fa !== fb ? FG_SPAN[Math.min(fa, fb) * 10 + Math.max(fa, fb)] : null;
        const sp = ((b.midi - a.midi) * (lh ? -1 : 1)) * (fa < fb ? 1 : -1);
        const jump = o.t - Math.max(...p.ns.map((x) => x.end)) >= 24 - 1e-6 || (T ? sp < T[0] || sp > T[5] : a.midi !== b.midi);
        key = (jump ? 'J' : fa + '>' + (b.midi - a.midi)) + '|' + key;
      }
      if (force.has(k)) show = true;
      if (show && !first && shown.has(key) && o.bi - shown.get(key) < 8) show = false;
      // 一小节里一只手最多提示 3 处，免得满谱都是数字
      if (o.bi !== barOf) { barOf = o.bi; inBar = 0; }
      if (show && !first && inBar >= 3 && !force.has(k)) show = false;
      if (show) { shown.set(key, o.bi); inBar++; }
      for (const { x, f } of nw) for (const it of [x.it, ...x.dup]) {
        const e = it.e; (e.fgAll = e.fgAll || [])[it.i] = f;
        if (x.fix) { (e.fgSrc = e.fgSrc || [])[it.i] = x.fix; hasSrc = true; }
        else if (show && it === x.it) (e.fgAuto = e.fgAuto || [])[it.i] = f;
      }
    });
    res[h] = { n: ons.length, src: hasSrc };
  }
  piece._fg = res;
}
// 决定谱上显示哪些指法：原谱的总是显示，自动算的可以关掉
function fingerApply(piece, on) {
  if (piece.course && piece._fgView !== LM.view) {   // 定制视奏：谱上是哪一轮就按哪一轮的音算
    for (const b of piece.bars) for (const h of ['rh', 'lh']) for (const e of b[h]) { delete e.fgAll; delete e.fgAuto; }
    piece._fg = null; piece._fgView = LM.view;
  }
  if (!piece._fg) fgCompute(piece, (LM.plan && LM.piece === piece ? LM.plan.segs : planSegments(piece.bars)));
  for (const b of piece.bars) for (const h of ['rh', 'lh']) for (const e of b[h]) {
    if (e.rest) continue;
    let sh = null;
    e.notes.forEach((n, i) => { const f = (e.fgSrc && e.fgSrc[i]) || (on && e.fgAuto && e.fgAuto[i]); if (f) (sh = sh || [])[i] = f; });
    if (sh) e.fgShow = sh; else delete e.fgShow;
  }
}

/* ---------------- 播放、评分 ---------------- */
function learnStartPlay() {
  if (planOn() && !planDone()) planApply();
  if (learnUseView(learnWantView())) { learnRebuild().then(() => startPlay()); return; }
  const R = learnSetRangeT0();
  let sb = LM.bars[R.a - 1];
  const cex = S.exs[S.cur.ex]; const cb = cex && cex.bars[S.cur.bar];
  if (cb && cb.gidx >= R.a - 1 && cb.gidx <= R.b - 1) sb = cb;
  LM.passFull = sb.gidx === R.a - 1;
  const ex = S.exs[sb.ex];
  P.curEx = sb.ex; P.visEx = sb.ex; P.stopAt = null; P.vq = []; clearHighlights();
  P.pendingPass = null; P.pendingCountIn = null; P.countIn = null;
  if (S.settings.scroll) flipTo(sb.ex);
  learnResetScore(sb.t0);
  if (S.settings.follow && MIDI.connected) {
    LM._followFrom = sb.t0; S.cur = { ex: sb.ex, bar: sb.bi }; startFollow(); LM._followFrom = null; learnFollowCountIn(); learnHudUpdate();
    toast(learnGlide() ? `等待模式（光标按原速走）：App 不出声，开头打一小节预备拍，然后光标按原速（♩=${Math.round(pieceBpm())}）往前滑，节拍器跟着打拍子。光标走到音上就弹；你还没弹，光标和节拍器就停在那个音上等你，弹对了再从那里接着走（这个音算不准时）。按分级练习的标准弹对 1 遍过关；不准时或抬早的音画成橙色。停下来等了 3 秒，App 会弹一下这个音提示你` : learnTimed() ? `等待模式：App 不出声，光标停着等你，弹对了才往前走。开头 App 按原速打一小节拍子，跟着这个速度（♩=${Math.round(pieceBpm())}）弹，按分级练习的标准（音全对、没有错键、长音没抬早、每个音都准时）${planStep() && planStep().need === 1 ? '弹对 1 遍' : '连续 3 遍'}过关；不准时或抬早的音画成橙色。3 秒没按，App 会弹一下这个音提示你` : '等待模式：App 不出声，光标停着等你。按下谱上光标处的音，弹对了才往前走；3 秒没按，App 会弹一下这个音提示你', true);
    return;
  }
  P.mode = 'play';
  const now = AU.ctx.currentTime + 0.12; const k = spt(ex);
  const bts = sb.ts || ex.ts; const cnt = S.settings.countIn || 1;
  const startT0 = sb.t0 - cnt * bts.len * k;
  for (let c = 0; c < cnt; c++) for (let b = 0; b < bts.len - 1e-6; b += bts.beat) AU.click(now + ((c * bts.len + b) * k) / factor(), b === 0);
  P.countIn = { from: startT0, to: sb.t0, ex: sb.ex, bar: sb };
  P.anchors = [{ ctx: now, t0: startT0, f: factor() }];
  P.startT0 = startT0;
  P.nextIdx = lowerBound(S.ev, sb.t0);
  P.playing = true;
  P.timer = setInterval(schedule, 25);
  schedule();
  updatePlayBtn(); learnHudUpdate();
}
// 播到范围末尾：循环时插一小节预备拍，再回到开头
function learnWrap() {
  if (P.stopAt !== null || (P.pendingPass && !LM.loop)) return false;
  const at = ctxTimeOf(LM.endT0);
  P.pendingPass = { at, full: LM.passFull };
  if (!LM.loop) { P.stopAt = at + 0.3; P.nextIdx = S.ev.length; return false; }
  const R = learnActiveRange(); const sb = LM.bars[R.a - 1]; const ex = S.exs[sb.ex];
  const k = spt(ex); const bts = sb.ts || ex.ts; const f = factor();
  const gap = bts.len * k;
  P.anchors.push({ ctx: at, t0: LM.startT0 - gap, f });
  for (let b = 0; b < bts.len - 1e-6; b += bts.beat) AU.click(at + (b * k) / f, b === 0);
  P.pendingCountIn = { from: LM.startT0 - gap, to: LM.startT0, ex: sb.ex, bar: sb };
  P.nextIdx = lowerBound(S.ev, LM.startT0);
  P.curEx = sb.ex;
  LM.passFull = true;
  return true;
}
function learnResetScore(fromT0 = -1) {
  const from = fromT0 < 0 ? LM.startT0 : fromT0;
  SC.L = { hit: 0, miss: 0, wrong: 0, short: 0, exp: [], idx: 0, bars: {}, tim: [], tbad: 0 };
  MIDI.down.clear();
  for (const b of LM.bars) if (b.t1 > LM.startT0 && b.t0 < LM.endT0) for (const h of ['rh', 'lh']) for (const e of b[h]) if (e.el) e.el.classList.remove('hit', 'miss', 'expect', 'early');
  if (MIDI.connected && !planListening()) SC.L.exp = S.ev.filter((e) => e.kind === 'note' && e.t0 >= from - 1e-6 && e.t0 < LM.endT0 - 1e-6 && practiceHand(e.hand)).map((e) => ({ t0: e.t0, midi: e.midi, e: e.e, hit: false }));
  hud();
}
// 一遍结束：统计、判断是否弹对、推进速度阶梯 / 从后往前
function learnPassEnd(pp) {
  const D = LM.data; const sc = SC.L;
  if (sc && MIDI.connected && P.mode === 'play') sweepMisses(LM.endT0 + 60);
  let clean = null;
  if (planListening()) { if (pp.full) planJudgeDone(); }   // 听完一遍就进下一步
  else if (sc && MIDI.connected && sc.exp.length + sc.hit > 0) {
    const exp = P.mode === 'follow' ? sc.hit : sc.exp.length;
    // 60 个音以内：不漏音、错音不超过 1 个；更长的段落每 60 个音允许 1 个错（漏音 + 错音）
    clean = exp <= 60 ? sc.miss === 0 && sc.wrong <= 1 && sc.hit >= exp : sc.miss + sc.wrong <= Math.floor(exp / 60);
    let tdet = '';
    if (P.mode === 'follow' && learnTimed()) {
      // 和分级练习一样：一个错键都没有、没有抬早、没有弹得不准时的音；另外整遍速度在原速 ±10% 以内
      const L = sc.tim, n = L.length - 1;
      let tempoOk = true, bpm = Math.round(pieceBpm());
      if (n >= 1) { const ratio = (L[n].t0 - L[0].t0) / Math.max(1e-3, L[n].at - L[0].at); bpm = Math.round(pieceBpm() * ratio); tempoOk = Math.abs(ratio - 1) <= TIM.tempo; }
      const tgt = Math.round(pieceBpm());
      clean = sc.wrong === 0 && !sc.short && sc.tbad === 0 && tempoOk;
      tdet = `，抬早 ${sc.short || 0}，不准时 ${sc.tbad} 处，速度 ♩=${bpm}` + (tempoOk ? '' : `（${bpm < tgt ? '偏慢' : '偏快'}，要 ♩=${Math.ceil(tgt * (1 - TIM.tempo))}–${Math.floor(tgt * (1 + TIM.tempo))}）`);
    }
    for (const [g, s] of Object.entries(sc.bars || {})) {
      const t = (D.stats[g] = D.stats[g] || { exp: 0, hit: 0, wrong: 0, passes: 0 });
      t.exp += s.exp; t.hit += s.hit; t.wrong += s.wrong; t.passes++;
    }
    const day = (D.days[today()] = D.days[today()] || { passes: 0, clean: 0, best: 0 });
    day.passes++;
    if (clean && pp.full) { day.clean++; day.best = Math.max(day.best, S.settings.speed); }
    const pct = Math.round((100 * sc.hit) / Math.max(1, exp));
    HUD.last = `这遍 ${pct}%`;
    if (pp.full && !planPassValid()) { }
    else if (!pp.full) toast(`这遍从中间开始，不计入过关（弹对 ${sc.hit}/${exp}，错音 ${sc.wrong}${tdet}）`);
    else learnJudge(clean, `弹对 ${sc.hit}/${exp}，错音 ${sc.wrong}${tdet}`);
  }
  learnSave(); learnPaint(); learnUpdatePanel();
  learnResetScore(LM.startT0);
}
// 判断一遍的结果（MIDI 自动判断，或手动点“这遍弹对了”）
function learnJudge(clean, detail) {
  const D = LM.data;
  const ok = clean ? '✓ 弹对' : '✗ 没过';
  if (D.method === 'free' || planDone()) { toast(`${ok}（${detail}）`); learnHudUpdate(); return; }
  const need = planOn() ? planStep().need : D.need;
  if (!clean) { D.streak = 0; toast(`${ok}（${detail}），从 0/${need} 重新数`); learnHudUpdate(); return; }
  D.streak++;
  if (D.streak < need) { toast(`${ok}（${detail}）：连续 ${D.streak}/${need}`); learnHudUpdate(); learnSave(); return; }
  D.streak = 0;
  if (planOn()) { planJudgeDone(); return; }
  const R = learnActiveRange();
  if (D.method === 'ladder') {
    const sp = S.settings.speed;
    learnLog({ d: today(), a: R.a, b: R.b, m: 'ladder', sp });
    if (sp >= 100) { toast(`🎉 原速连续弹对 ${D.need} 遍！第 ${R.a}–${R.b} 小节过关`); learnHudUpdate(); learnSave(); return; }
    const nsp = Math.min(100, sp + D.ladder.step);
    D.ladder.speed = nsp;
    toast(`🎉 ${sp}% 连续弹对 ${D.need} 遍，速度提到 ${nsp}%`);
    learnRestart(() => setSpeed(nsp));
  } else if (D.method === 'back') {
    const stages = learnBackStages();
    learnLog({ d: today(), a: R.a, b: R.b, m: 'back', st: D.back.stage, of: stages, sp: S.settings.speed });
    if (D.back.stage >= stages) { toast(`🎉 第 ${R.a}–${R.b} 小节从头到尾连续弹对 ${D.need} 遍，整段过关！`); learnHudUpdate(); learnSave(); return; }
    D.back.stage++;
    const R2 = learnActiveRange();
    toast(`🎉 过关！往前加一段：现在练第 ${R2.a}–${R2.b} 小节`);
    learnRestart();
  }
  learnSave();
}
// 过关记录：同一天同一项只记一次
function learnLog(x) {
  const D = LM.data; const k = JSON.stringify(x);
  if (D.log.some((y) => JSON.stringify(y) === k)) return;
  D.log.unshift(x); if (D.log.length > 200) D.log.length = 200;
}
function learnRestart(fn) {
  const was = P.playing;
  if (was) stopPlay(false);
  if (fn) fn();
  const after = () => {
    learnSetRangeT0(); S.cur = learnRangeStartCur(); placeIdleCursor(); learnPaint(); learnHudUpdate(); learnUpdatePanel();
    if (was) setTimeout(() => { if (LM.active && !P.playing) startPlay(); }, 900);
  };
  if (LM.active && learnUseView(learnWantView())) learnRebuild().then(after); else after();   // 进出“左手骨架”一步、定制视奏换轮：换谱、重新排版
}
// 按原速判节拍的等待模式：每遍开头打一小节拍子，让你知道原速有多快（光标照样等你）
function learnFollowCountIn() {
  FOL.clk = null; FOL.ending = false;
  if (!learnTimed() || !AU.ctx) return;
  const o = S.ons[FOL.idx]; if (!o) return;
  const ex = S.exs[o.ex]; const bts = o.bar.ts || ex.ts; const k = spt(ex);
  const now = AU.ctx.currentTime + 0.15;
  for (let b = 0; b < bts.len - 1e-6; b += bts.beat) AU.click(now + b * k, b === 0);
  if (learnGlide()) {
    // 光标从这一小节开头按原速走；预备拍打完正好走到小节线。节拍器的拍点：这一小节到练习范围的末尾
    FOL.clk = { w: performance.now() / 1000 + 0.15 + bts.len * k, t: o.bar.t0 };
    FOL.cin = o.bar; FOL.beats = []; FOL.bi = 0;
    for (const bar of S.bars) {
      if (bar.t1 <= o.bar.t0 + 1e-6 || bar.t0 >= LM.endT0 - 1e-6) continue;
      const bt = bar.ts || S.exs[bar.ex].ts, kk = spt(S.exs[bar.ex]);
      const off = bar.gidx === 0 && bar.len < bt.len ? bt.len - bar.len : 0;   // 弱起小节：拍子按它在整小节里的位置
      for (let b = (bt.beat - (off % bt.beat)) % bt.beat; b < bar.len - 1e-6; b += bt.beat) FOL.beats.push({ t: bar.t0 + b * kk, strong: (b + off) % bt.len === 0 });
    }
  }
}
// 这一步是定制视奏：光标和节拍器按原速走（见 app.js 的 glideFrame）
function learnGlide() { const st = planOn() && !planDone() ? planStep() : null; return !!(st && st.glide && MIDI.connected && st.timed); }
function learnFollowPassEnd() {
  learnPassEnd({ full: LM.passFull });
  if (!P.playing) return;
  if (!LM.loop) { stopPlay(false); S.cur = learnRangeStartCur(); placeIdleCursor(); return; }
  learnSetRangeT0();
  FOL.idx = lowerBound(S.ons, LM.startT0); LM.passFull = true;
  const o = S.ons[FOL.idx]; if (o) P.curEx = o.ex;
  learnFollowCountIn();
  prepFollow();
}
function learnHudUpdate() {
  if (!LM.active) { LM.hud = ''; return hud(); }
  const D = LM.data; const R = learnActiveRange();
  const rng = `第${R.a}–${R.b}小节`;
  if (planDone()) LM.hud = '🎉 学习计划已完成 · ' + rng + ' · 循环';
  else if (planOn()) { const st = planStep(); LM.hud = `${planIdx() + 1}/${LM.plan.steps.length}步 ${HAND_CN[st.hand]} ` + (st.kind === 'listen' ? '先听一遍' : `${st.wait && MIDI.connected ? '等待' : planSpeed(st) + '%'} ${D.streak}/${st.need}`); }
  else if (D.method === 'ladder') LM.hud = `${rng} · 阶梯 ${S.settings.speed}% · ${D.streak}/${D.need}`;
  else if (D.method === 'back') LM.hud = `${rng} · 倒练 ${D.back.stage}/${learnBackStages()} 步 · ${D.streak}/${D.need}`;
  else LM.hud = rng + ' · 循环';
  hud();
  const el = $('lStatus'); if (el) el.textContent = learnStatusText();
}
function learnStatusText() {
  const D = LM.data; const R = learnActiveRange();
  const judge = MIDI.connected ? '每遍结束自动判断（60 个音以内：没有漏音、错音不超过 1 个算弹对；更长的段落每 60 个音允许错 1 个）' : '没有连接 MIDI：每弹对一遍，点“✓ 这遍弹对了”';
  if (planDone()) return `学习计划 ${LM.plan.steps.length} 步全部完成。现在是整首自由循环；想再从头走一遍计划，点“从第 1 步重来”。`;
  if (planListening()) { const st = planStep(); return `学习计划第 ${planIdx() + 1}/${LM.plan.steps.length} 步：${planStepLabel(st)}。${planWhy(st)}`; }
  if (planOn()) { const st = planStep(); return `学习计划第 ${planIdx() + 1}/${LM.plan.steps.length} 步：${planStepLabel(st)}。${planWhy(st)}` + `连续弹对 ${st.need} 遍过关，已经 ${D.streak}/${st.need}。` + (learnTimed() ? `弹对一遍 = 和分级练习一样：每个音都弹对、一个错键都没有；比四分音符长的音按够时值的六成才抬手（跳音不查）；每个音弹下去的时刻和该弹的时刻（${learnGlide() ? '光标按原速走到这个音的时刻' : '从上一个音按原速往后算'}）差不超过 ${TIM.win} 秒；另外整遍速度在原速 ±${Math.round(TIM.tempo * 100)}% 以内。` : `${judge}。`); }
  if (D.method === 'ladder') return `速度阶梯：现在 ${S.settings.speed}%，第 ${R.a}–${R.b} 小节已连续弹对 ${D.streak}/${D.need} 遍。${judge}。`;
  if (D.method === 'back') return `从后往前：第 ${D.back.stage}/${learnBackStages()} 步，现在练第 ${R.a}–${R.b} 小节，已连续弹对 ${D.streak}/${D.need} 遍。${judge}。`;
  return `自由循环：第 ${R.a}–${R.b} 小节反复播放。${MIDI.connected ? '每遍结束显示成绩。' : ''}`;
}

/* ---------------- 谱面底色：练习范围、易错小节 ---------------- */
function learnAfterRender(ex) { learnPaint(ex.gi); }
function learnPaint(onlyGi) {
  if (!LM.active || !LM.data) return;
  const R = learnActiveRange(), D = LM.data;
  for (const s of S.systems) {
    if (!s || (onlyGi !== undefined && s.ex !== onlyGi)) continue;
    s.el.querySelectorAll('.lov').forEach((n) => n.remove());
    for (const b of s.bars) {
      const n = b.num; const div = document.createElement('div'); div.className = 'lov';
      const inR = n >= R.a && n <= R.b;
      const st = D.stats[b.gidx];
      let bg = inR ? 'rgba(47,111,222,.07)' : 'transparent';
      if (D.heat && st && st.exp > 0) {
        const rate = clamp((st.exp - st.hit + st.wrong) / st.exp, 0, 1);
        if (rate > 0.02) bg = `rgba(210,63,63,${(0.06 + rate * 0.3).toFixed(3)})`;
      }
      div.style.cssText = `left:${b.x0 * s.zoom}px;width:${(b.x1 - b.x0) * s.zoom}px;background:${bg}` + (inR && n === R.a ? ';border-left:3px solid rgba(47,111,222,.55)' : '') + (inR && n === R.b ? ';border-right:3px solid rgba(47,111,222,.55)' : '');
      s.el.appendChild(div);
    }
  }
}
function learnPickBar(bar) {
  const D = LM.data;
  if (LM.picking === 'a') { D.a = bar.num; D.b = bar.num; LM.picking = 'b'; toast(`起点：第 ${bar.num} 小节。再点终点小节`); }
  else { const x = bar.num; if (x < D.a) { D.b = D.a; D.a = x; } else D.b = x; LM.picking = null; document.body.classList.remove('lpicking'); toast(`练习范围：第 ${D.a}–${D.b} 小节`); }
  D.streak = 0; D.back.stage = 1;
  learnSave(); learnSetRangeT0(); S.cur = learnRangeStartCur(); placeIdleCursor(); learnPaint(); learnUpdatePanel(); learnHudUpdate();
}

/* ---------------- 进入 / 退出 ---------------- */
async function learnLoadPieceData(id) {
  const rec = await IDB.get('piece:' + id);
  if (!rec) throw new Error('这首曲子的数据找不到了（可能被浏览器清理），请重新载入文件');
  const piece = rec.kind === 'xml' ? parseMusicXML(rec.data) : rec.kind === 'pop909cl' ? pop909clToPiece(parseMidi(rec.data), rec.beat, rec) : rec.kind === 'pop909' ? pop909ToPiece(parseMidi(rec.data), rec.beat, rec) : midiToPiece(parseMidi(rec.data), rec.name);
  piece.title = rec.name || piece.title;
  learnPrepChords(piece);
  if (rec.course === 'sv') { piece.course = 'sv'; svPrep(piece); }
  return piece;
}
async function learnEnter(id) {
  if (P.playing) stopPlay(false);
  $('loading').classList.add('show');
  await new Promise((r) => setTimeout(r, 20));
  let piece;
  try { piece = await learnLoadPieceData(id); } catch (e) { $('loading').classList.remove('show'); toast('打不开：' + e.message); return false; }
  // 从视奏练习进来时记下视奏的速度，退出时恢复（刷新页面后直接回到学曲子时不能覆盖它）
  if (!LM.active && lsGet('sr.mode', 'sight') !== 'learn') { lsSet('sr.sightSpeed', S.settings.speed); lsSet('sr.sightPrefs', { hand: S.settings.hand, sound: S.settings.sound, metro: S.settings.metro }); }
  LM.active = true; LM.id = id; LM.piece = piece; LM.bars = piece.bars; LM.skel = false; LM.view = 'full';
  LM.data = Object.assign(learnDefaults(piece.bars.length), lsGet('sr.learn.' + id, {}));
  LM.data.a = clamp(LM.data.a, 1, piece.bars.length); LM.data.b = clamp(LM.data.b, LM.data.a, piece.bars.length);
  if (!LM.data.planV) { LM.data.planV = 1; LM.data.method = 'plan'; LM.data.streak = 0; }   // 旧记录：默认改用学习计划
  if (!LM.data.plan) LM.data.plan = { i: 0 };
  LM.plan = piece.course === 'sv' ? svPlan(piece) : planSteps(piece);
  fingerApply(piece, LM.data.finger !== false);
  if (LM.data.planV < 5 && !piece.course) {   // 旧进度对到新编号（固定速度 / 动态速度 / 没有左手骨架的计划）
    let oi = LM.data.plan.i;
    if (LM.data.planV < 2) oi = planMigrateIdx(planSteps(piece, true).steps, oi);   // 更早的计划没有“先听一遍”
    const old = planSteps(piece, LM.data.planV < 3 ? true : LM.data.planV < 4 ? 'dyn' : 'v4').steps;
    let k = planMigrateTo(old, LM.plan.steps, oi);
    // 正要学某段左手（还没过）的，从这段的左手骨架开始
    const S0 = LM.plan.steps, st = S0[k];
    if (st && st.hand === 'lh' && (st.kind === 'listen' || st.kind === 'learn')) for (let j = k - 1; j >= Math.max(0, k - 2); j--) if (S0[j].kind === 'skel' && S0[j].a === st.a && S0[j].b === st.b) { k = j; break; }
    LM.data.plan = { i: k }; LM.data.planV = 5; LM.data.streak = 0;
  }
  LM.data.plan.i = clamp(LM.data.plan.i, 0, LM.plan.steps.length);
  LM.loop = LM.data.loop !== false;
  lsSet('sr.mode', 'learn'); lsSet('sr.lastPiece', id);
  document.body.classList.add('learning');
  S.settings.speed = LM.data.method === 'ladder' ? LM.data.ladder.speed : LM.data.speed; updateSpeedLabel();
  if (planOn() && !planDone()) planApply();
  learnUseView(learnWantView());
  $('learnPanel').hidden = true;
  await learnRebuild(true);
  if (planOn() && !planDone()) toast(`学习计划第 ${planIdx() + 1}/${LM.plan.steps.length} 步：${planStepLabel(planStep())}。按 ▶ 开始`);
  return true;
}
async function learnRebuild(fresh) {
  const keep = !fresh && S.exs[S.cur.ex] && S.exs[S.cur.ex].bars[S.cur.bar];
  const keepG = keep ? keep.gidx : null;
  $('loading').classList.add('show');
  await new Promise((r) => setTimeout(r, 20));
  S.exs = learnPages(LM.piece);
  buildTimeline();
  await renderAll();
  $('loading').classList.remove('show');
  learnSetRangeT0();
  const b = keepG != null ? LM.bars[keepG] : LM.bars[learnActiveRange().a - 1];
  S.cur = { ex: b.ex, bar: b.bi }; cursor.lastSys = -1; placeIdleCursor(); flipTo(b.ex);
  learnPaint(); learnUpdatePanel(); learnHudUpdate();
}
async function learnExit() {
  if (P.playing) stopPlay(false);
  LM.active = false; LM.picking = null; LM.hud = '';
  document.body.classList.remove('learning', 'lpicking');
  lsSet('sr.mode', 'sight');
  S.settings.speed = lsGet('sr.sightSpeed', 100);
  const sp = lsGet('sr.sightPrefs', null);
  if (sp) { S.settings.hand = sp.hand; S.settings.sound = sp.sound; S.settings.metro = !!sp.metro; $('selHand').value = sp.hand; $('selSound').value = sp.sound; $('cMetro').checked = !!sp.metro; }
  S.settings.follow = false; const cf = $('cFollow'); if (cf) cf.checked = false;
  updateHandDim(); saveSettings();
  $('learnPanel').hidden = true;
  const lvl = lastLevel();
  await regenerate(S.seed, lvl);
  hud();
}
async function learnLoadFile(file) {
  return learnLoadBytes(new Uint8Array(await file.arrayBuffer()), file.name);
}
// 从文件或链接里的数据载入一首曲子；同样的内容只存一份（练习记录保留）
async function learnLoadBytes(u8, fileName, forceName) {
  const id = 'u' + fnv32(u8);
  const have = pieceList().find((p) => p.id === id);
  if (have && (await IDB.get('piece:' + id))) return { id, name: have.name, n: have.bars, existed: true };
  const file = { name: fileName || 'score' };
  let kind, data;
  if (u8[0] === 0x50 && u8[1] === 0x4b) { kind = 'xml'; data = await unzipMusicXML(u8); }
  else if (u8[0] === 0x4d && u8[1] === 0x54 && u8[2] === 0x68 && u8[3] === 0x64) { kind = 'midi'; data = u8; }
  else { const t = decodeText(u8); if (/<score-(partwise|timewise)/.test(t)) { kind = 'xml'; data = t; } else throw new Error('认不出这个文件。请用 MusicXML（.musicxml / .xml / .mxl）或 MIDI（.mid）'); }
  const piece = kind === 'xml' ? parseMusicXML(data) : midiToPiece(parseMidi(data), file.name);
  const name = (forceName || piece.title || file.name.replace(/\.[^.]+$/, '')).slice(0, 60);
  await IDB.put('piece:' + id, { kind, data, name });
  const list = pieceList().filter((p) => p.id !== id); list.unshift({ id, name, kind, bars: piece.bars.length, added: today() }); lsSet('sr.pieces', list);
  return { id, name, n: piece.bars.length };
}
function fnv32(u8) { let h = 2166136261 >>> 0; for (let i = 0; i < u8.length; i++) { h ^= u8[i]; h = Math.imul(h, 16777619) >>> 0; } return h.toString(36); }

/* ---------------- 每首曲子一个链接 ----------------
 * #z=…&n=名字      自己的曲谱：整份谱压缩后放在链接的 # 后面。# 后面的内容浏览器不会发给服务器，
 *                 所以谱子不会上传到任何地方；但拿到链接的人都能打开，只发给自己。 */
function b64urlToBytes(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
function bytesToB64url(u) { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
async function deflateRawBytes(u8) {
  if (typeof CompressionStream === 'undefined') return null;
  try { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()); } catch (e) { return null; }
}
function isSongLink(h) { return /^#?(pop|z|s|e)=/.test(h || ''); }
async function learnFromLink(h) {
  const q = new URLSearchParams((h || '').replace(/^#/, ''));
  $('loading').classList.add('show');
  try {
    let r;
    if (q.has('pop')) throw new Error('POP909 曲库已经移除');
    if (q.has('e')) throw new Error('不再用加密链接了：点“📖 学曲子”里的《铁血丹心》按钮就能打开');
    {
      const raw = q.has('z') ? await inflateRaw(b64urlToBytes(q.get('z'))) : b64urlToBytes(q.get('s'));
      r = await learnLoadBytes(raw, q.get('n') || 'score', q.get('n') || '');
    }
    const ok = await learnEnter(r.id);
    if (ok) { try { history.replaceState(null, '', h.startsWith('#') ? h : '#' + h); } catch (e) { } toast(`已打开《${r.name}》`); }
    return ok;
  } catch (e) { toast('链接打不开：' + e.message); console.error(e); return false; }
  finally { $('loading').classList.remove('show'); }
}
async function learnMakeLink() {
  if (!LM.id) return null;
  const base = location.origin + location.pathname;
  const ent = pieceList().find((p) => p.id === LM.id);
  const rec = await IDB.get('piece:' + LM.id); if (!rec) return null;
  const u8 = rec.kind === 'xml' ? new TextEncoder().encode(rec.data) : rec.data;
  const z = await deflateRawBytes(u8);
  const nm = encodeURIComponent(rec.name || '');
  return { url: z ? `${base}#z=${bytesToB64url(z)}&n=${nm}` : `${base}#s=${bytesToB64url(u8)}&n=${nm}`, private: true };
}

/* ---------------- 内置曲目：只有《铁血丹心》（谱子打包在页面里，见 src/songs.js） ---------------- */
async function builtinOpen(key) {
  if (key === 'sv') return svOpen();
  if (!SONGS[key]) return;
  const r = await learnLoadBytes(await inflateRaw(b64urlToBytes(SONGS[key])), 'score');
  await learnEnter(r.id);
}
// 用户只练《铁血丹心》（2026-12）：把这台设备上存的其他曲子清掉，只做一次；练习记录不删
async function learnPurgeOthers() {
  if (lsGet('sr.onlyTxdx', 0)) return;
  const list = pieceList();
  const keep = list.filter((p) => /铁血丹心/.test(p.name) && !/C调简化版/.test(p.name));
  for (const p of list) if (!keep.includes(p)) { try { await IDB.del('piece:' + p.id); } catch (e) { } }
  lsSet('sr.pieces', keep); lsSet('sr.onlyTxdx', 1);
}

/* ---------------- 界面 ---------------- */
function learnUpdatePanel() {
  const list = pieceList();
  const sel = $('lPiece');
  sel.innerHTML = list.length ? list.map((p) => `<option value="${p.id}">${escHtml(p.name)}（${p.bars} 小节）</option>`).join('') : '<option value="">（还没有曲子）</option>';
  if (LM.id) sel.value = LM.id;
  document.querySelectorAll('.lneed').forEach((n) => { n.hidden = !LM.active; });
  if (!LM.active || LM._linkFor !== LM.id) { $('lLinkBox').hidden = true; $('lLinkNote').hidden = true; }
  $('lIntro').hidden = LM.active;
  if (!LM.active) { $('lPlan').hidden = true; return; }
  const D = LM.data, n = LM.bars.length;
  $('lA').max = n; $('lB').max = n; $('lA').value = D.a; $('lB').value = D.b; $('lTotal').textContent = `共 ${n} 小节`;
  $('lMethod').value = D.method; $('lStep').value = String(D.ladder.step); $('lStart').value = String(D.ladder.start);
  $('lChunk').value = String(D.back.chunk); $('lNeed').value = String(D.need);
  $('lLoop').checked = LM.loop; $('lHeat').checked = D.heat;
  $('lLadderOpts').hidden = D.method !== 'ladder'; $('lBackOpts').hidden = D.method !== 'back';
  document.querySelectorAll('.lmanual').forEach((x) => { x.hidden = D.method === 'plan'; });
  document.querySelectorAll('.lplanonly').forEach((x) => { x.hidden = D.method !== 'plan'; });
  planRenderList();
  $('lOk').hidden = MIDI.connected || D.method === 'free' || planListening();
  $('lFinger').checked = D.finger !== false;
  $('lStatus').textContent = learnStatusText();
  // 进度
  const days = Object.entries(D.days).sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, 5);
  const dayHtml = days.map(([d, x]) => `<li>${d.slice(5)}：练了 ${x.passes} 遍，弹对 ${x.clean} 遍${x.best ? `，弹对时最高速度 ${x.best}%` : ''}</li>`).join('');
  const logHtml = D.log.slice(0, 8).map((x) => `<li>${x.d.slice(5)} 第 ${x.a}–${x.b} 小节：${x.m === 'plan' ? `计划第 ${x.st}/${x.of} 步过关（${HAND_CN[x.h] || ''} ${x.sp}）` : x.m === 'ladder' ? `${x.sp}% 过关` : `从后往前第 ${x.st}/${x.of} 步过关（${x.sp}%）`}</li>`).join('');
  $('lLog').innerHTML = (dayHtml ? `<b>每天</b><ul>${dayHtml}</ul>` : '') + (logHtml ? `<b>过关记录</b><ul>${logHtml}</ul>` : '') || '<span class="muted">还没有记录。连上 MIDI 弹几遍，这里会显示每天的进步。</span>';
}
function learnInitUI() {
  const panel = $('learnPanel');
  $('bLearn').onclick = () => { $('settings').hidden = true; panel.hidden = !panel.hidden; learnUpdatePanel(); };
  $('bSet').addEventListener('click', () => { panel.hidden = true; });
  $('lFile').onchange = async (e) => {
    const f = e.target.files && e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      $('loading').classList.add('show');
      const r = await learnLoadFile(f);
      toast(`已载入《${r.name}》，共 ${r.n} 小节`);
      await learnEnter(r.id);
    } catch (er) { toast('载入失败：' + er.message); console.error(er); }
    finally { $('loading').classList.remove('show'); }
  };
  $('lPiece').onchange = async (e) => { if (e.target.value) await learnEnter(e.target.value); };
  $('lPop').onclick = async (e) => {
    const btn = e.target.closest('button[data-song]'); if (!btn) return;
    try { $('loading').classList.add('show'); await builtinOpen(btn.dataset.song); } catch (er) { toast('打不开：' + er.message); console.error(er); }
    finally { $('loading').classList.remove('show'); }
  };
  $('lOpen').onclick = async () => { const id = $('lPiece').value; if (id) await learnEnter(id); };
  $('lDel').onclick = async () => {
    const id = $('lPiece').value; if (!id) return;
    const p = pieceList().find((x) => x.id === id);
    if (!confirm(`删除《${p ? p.name : ''}》和它的练习记录？`)) return;
    await IDB.del('piece:' + id); lsSet('sr.pieces', pieceList().filter((x) => x.id !== id));
    try { localStorage.removeItem('sr.learn.' + id); } catch (er) { }
    if (LM.id === id) { LM.id = null; await learnExit(); }
    learnUpdatePanel();
  };
  $('lExit').onclick = () => { panel.hidden = true; if (LM.active) learnExit(); };
  $('bBack').onclick = () => { panel.hidden = true; if (LM.active) learnExit(); };
  $('lLink').onclick = async () => {
    const r = await learnMakeLink(); if (!r) return;
    LM._linkFor = LM.id;
    const box = $('lLinkBox'); box.hidden = false; box.value = r.url; box.select();
    let copied = false; try { await navigator.clipboard.writeText(r.url); copied = true; } catch (e) { }
    $('lLinkNote').hidden = false;
    $('lLinkNote').textContent = (copied ? '链接已复制。' : '请长按上面的链接全选复制。') + '整份曲谱压缩在链接里（不上传到任何地方），只发给自己。';
  };
  const rangeChanged = () => {
    const D = LM.data, n = LM.bars.length;
    let a = clamp(parseInt($('lA').value, 10) || 1, 1, n), b = clamp(parseInt($('lB').value, 10) || a, 1, n);
    if (b < a) [a, b] = [b, a];
    D.a = a; D.b = b; D.streak = 0; D.back.stage = 1; learnSave();
    learnRestart();
  };
  $('lA').onchange = rangeChanged; $('lB').onchange = rangeChanged;
  $('lAll').onclick = () => { $('lA').value = 1; $('lB').value = LM.bars.length; rangeChanged(); };
  $('lPick').onclick = () => { LM.picking = 'a'; document.body.classList.add('lpicking'); panel.hidden = true; toast('在谱上点起点小节'); };
  $('lMethod').onchange = (e) => {
    const D = LM.data; D.method = e.target.value; D.streak = 0; D.back.stage = 1;
    if (D.method === 'plan') learnRestart(planApply);
    else if (D.method === 'ladder') learnRestart(() => { D.ladder.speed = D.ladder.start; setSpeed(D.ladder.start); });
    else learnRestart();
    learnSave();
  };
  $('lStart').onchange = (e) => { const D = LM.data; D.ladder.start = +e.target.value; D.ladder.speed = D.ladder.start; D.streak = 0; learnSave(); learnRestart(() => setSpeed(D.ladder.start)); };
  $('lStep').onchange = (e) => { LM.data.ladder.step = +e.target.value; learnSave(); learnHudUpdate(); };
  $('lChunk').onchange = (e) => { const D = LM.data; D.back.chunk = +e.target.value; D.back.stage = 1; D.streak = 0; learnSave(); learnRestart(); };
  $('lNeed').onchange = (e) => { LM.data.need = +e.target.value; LM.data.streak = 0; learnSave(); learnHudUpdate(); learnUpdatePanel(); };
  $('lLoop').onchange = (e) => { LM.loop = e.target.checked; LM.data.loop = LM.loop; learnSave(); };
  $('lHeat').onchange = (e) => { LM.data.heat = e.target.checked; learnSave(); learnPaint(); };
  $('lFinger').onchange = (e) => { LM.data.finger = e.target.checked; learnSave(); fingerApply(LM.piece, LM.data.finger); learnRebuild(); };
  $('lOk').onclick = () => { if (LM.active) { learnJudge(true, '手动确认'); learnSave(); learnUpdatePanel(); } };
  $('lPlanPrev').onclick = () => { if (planOn()) planGo(Math.min(LM.data.plan.i, LM.plan.steps.length) - 1, null); };
  $('lPlanSkip').onclick = () => { if (planOn() && !planDone()) planGo(LM.data.plan.i + 1, null); };
  $('lPlanReset').onclick = () => { if (planOn() && confirm('学习计划从第 1 步重新开始？（易错统计和记录保留）')) planGo(0, null); };
  $('lClear').onclick = () => { if (!confirm('清除这首曲子的易错统计和进度记录？')) return; const D = LM.data; D.stats = {}; D.log = []; D.days = {}; D.streak = 0; learnSave(); learnPaint(); learnUpdatePanel(); };
}
// 速度：学曲子时单独记（不影响视奏练习的速度）
function learnOnSpeed(v) { if (!LM.active || !LM.data) return; if (LM.data.method === 'ladder') LM.data.ladder.speed = v; else LM.data.speed = v; learnSave(); learnHudUpdate(); }
async function learnRestore(initHash) {
  await learnPurgeOthers();
  learnUpdatePanel();
  if (isSongLink(initHash) && (await learnFromLink(initHash))) return;
  if (lsGet('sr.mode', 'sight') !== 'learn') return;
  const id = lsGet('sr.lastPiece', null);
  if (id && pieceList().some((p) => p.id === id)) await learnEnter(id);
}
