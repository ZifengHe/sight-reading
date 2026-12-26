/* ======================= 无限视奏 =======================
 * 和分级练习、学曲子分开的一种练法：谱子每行 4 小节，一行弹完整页往上滚一行（和读谱一样从上往下读），永远弹不完。
 * 1. 正在弹的小节一开始，它的音符就消失（前面弹过的也是），只留下五线谱和光标，逼着眼睛看后面一小节；
 *    光标照样按速度走过空白的小节，光标碰到小节线就是这一小节的第一拍，可以看出自己弹早了还是晚了。
 * 2. 每个小节弹完马上判：全部音准时弹对、没有错键、长音没抬早，才算这一小节弹对。
 *    新小节没弹对，同一个小节过一会儿会再出现（复习）；复习弹对了，下一次隔得更久，弹错又从最短的间隔开始：
 *    间隔 3、8、20、45 个小节（越来越长，按记忆曲线排）。复习的小节不参与调难度。
 * 3. 难度分成 998 个水平（用户要求，定位更准），对到分级练习“入门”到“十级”的谱写方法（11 级 × 198 首，水平 1 是入门第 1 首，998 是十级第 198 首）。
 *    每个第一次见到的小节都调一次水平（加权升降法）：弹对 +步长、弹错 −步长×7/3，长期下来正好停在“七成小节一次弹对”的难度。
 *    步长每次开练从 4 个水平开始，难度每换一次方向（升变降、降变升）减半，最小 1 个水平：先快快找到位置，再细调；
 *    连着 8 个新小节都弹对、或连着 3 个都弹错（水平明显不合适了），步长加倍，最大 4。
 *    谱子每 4 小节谱写一段，用的是写这一段时的水平。
 * 4. 谱子不停：一个小节一个键都没按（看不过来、跟丢了），谱子照样往下走；接着又弹了，那一小节就算没弹对。
 *    连着两个小节以上、并且 6 秒以上一个键都没按，当作手停了（在做别的事）：谱子不停，照样往下走，水平不升不降——
 *    没按键的这几小节和之后没按键的小节都不算，停之前那一小节如果是弹到一半停下的（后面的音都没弹、也没有错键）也不算；
 *    随时接着弹就行，接上的那一小节（多半是从中间接上的）也不算，从下一小节起照常判。
 * 记在这台设备上：水平（下次从这里接着练）、总共弹对的触键次数。 */
const INF_N = 998;
const INF_STEP0 = 4, INF_STEP_MIN = 1, INF_DOWN_K = 0.7 / 0.3;
const INF_GAPS = [3, 8, 20, 45];
const INF_W = 0.25;   // 早晚 0.25 秒内算准时（和分级练习一样）
const INF_PER = 4;    // 每行 4 小节
const INF_IDLE_S = 6; // 连着两小节以上、6 秒以上没按键：手停了
const INF_PAD = 10;   // 当前行离视窗上边多远（像素）
const INF = { active: false, run: false, lv: 1, total: 0, sess: 0, bars: [], rows: [], buf: [], reviews: [], pend: [], appended: 0, chunkId: 0, recent: [], dots: [], step: INF_STEP0, lastDir: 0, runLen: 0, down: new Map(), zoom: 1, cur: 0, timer: null, raf: 0, lastKey: 0, rowShown: null, idle: false, resumeT: -1e9 };

function infLoad() { const d = lsGet('sr.inf', {}); INF.lv = clamp(+d.lv || 1, 1, INF_N); INF.total = Math.max(0, d.total | 0); }
function infSave() { lsSet('sr.inf', { lv: INF.lv, total: INF.total }); }
function infLvInt() { return clamp(Math.round(INF.lv), 1, INF_N); }
// 水平 1–998 → 分级练习的级别（0 = 入门 … 10 = 十级）和这一级里的第几首
function infMap(n) { const g = Math.round((n - 1) * (11 * EX_PER_LEVEL - 1) / (INF_N - 1)); return { li: Math.floor(g / EX_PER_LEVEL), ei: g % EX_PER_LEVEL }; }
function infGen(src) {
  const pc = genExercise(src.li, src.ei, src.seed, 4);
  fgSightApply(pc, S.settings.fing !== false);
  return pc;
}
function infChunk() {
  const n = infLvInt(), { li, ei } = infMap(n);
  const src = { li, ei, seed: 1 + Math.floor(Math.random() * 1e9), n };
  const pc = infGen(src), id = ++INF.chunkId;
  pc.bars.forEach((bar, bi) => INF.buf.push({ bar, ex: { key: pc.key, ts: pc.ts, bpm: pc.bpm, tex: pc.tex }, src, bi, runKey: 'c' + id }));
}
// 接上一个小节：到期的复习先出（复习的小节不连着出两个），否则拿新谱写的
function infNextBar() {
  const last = INF.bars[INF.bars.length - 1];
  let it;
  const due = INF.reviews.filter((r) => r.due <= INF.appended).sort((a, b) => a.due - b.due)[0];
  if (due && !(last && last.review != null)) {
    INF.reviews.splice(INF.reviews.indexOf(due), 1);
    const pc = infGen(due.src);
    it = { bar: pc.bars[due.bi], ex: { key: pc.key, ts: pc.ts, bpm: pc.bpm, tex: pc.tex }, src: due.src, bi: due.bi, review: due.stage, runKey: 'r' + (++INF.chunkId) };
  } else { if (!INF.buf.length) infChunk(); it = INF.buf.shift(); }
  INF.appended++;
  it.prevEx = last ? last.ex : null;
  it.prevClef = last ? last.bar.clef : null;
  it.tsShow = !last || last.ex.ts.name !== it.ex.ts.name;
  it.bpmChg = !last || last.ex.bpm !== it.ex.bpm;
  if (last && last.t1 != null) infTime(it, last.t1);
  INF.bars.push(it);
  return it;
}
function infAppendRow() {
  const prev = INF.rows[INF.rows.length - 1];
  const row = { bars: [], y: prev ? prev.y + prev.h + 4 : 0 };
  for (let i = 0; i < INF_PER; i++) { const it = infNextBar(); it.row = row; row.bars.push(it); }
  INF.rows.push(row);
  infRenderRow(row);
}
const infClef = (bar, h) => (bar && bar.clef && bar.clef[h]) || (h === 'rh' ? 'treble' : 'bass');
// 一个小节前面的谱号、调号、拍号：行首画谱号和调号，行中间只在改变的地方画
function infStaves(it, first, x, y1, y2, w) {
  const top = new VF.Stave(x, y1, w), bot = new VF.Stave(x, y2, w);
  const key = it.ex.key.name, pk = it.prevEx && it.prevEx.key.name;
  if (first) {
    top.addClef(infClef(it.bar, 'rh')).addKeySignature(key); bot.addClef(infClef(it.bar, 'lh')).addKeySignature(key);
  } else {
    top.setBegBarType(VF.Barline.type.NONE); bot.setBegBarType(VF.Barline.type.NONE);
    if (infClef(it.bar, 'rh') !== infClef({ clef: it.prevClef }, 'rh')) top.addClef(infClef(it.bar, 'rh'), 'small');
    if (infClef(it.bar, 'lh') !== infClef({ clef: it.prevClef }, 'lh')) bot.addClef(infClef(it.bar, 'lh'), 'small');
    if (pk && pk !== key) { top.addKeySignature(key, pk); bot.addKeySignature(key, pk); }
  }
  if (it.tsShow) { top.addTimeSignature(it.ex.ts.name); bot.addTimeSignature(it.ex.ts.name); }
  return [top, bot];
}
// 一行画成一个 SVG，铺满视窗的宽度；每个小节的音符画在自己的组里（变空白时只藏这个组，五线谱和小节线留着）
function infRenderRow(row) {
  if (row.el) row.el.remove();
  const its = row.bars, Z = INF.zoom, VW = infViewW();
  its.forEach((it) => buildBarVF(it.ex, it.bar));
  const minMW = its[0].src.li <= 1 ? 130 : 100;
  const base = its.map((it) => Math.max(minMW, it.bar.vf.minW * clamp(1.5 - it.bar.vf.minW / 900, 1.06, 1.45) + 26));
  const mods = its.map((it, k) => { const [a, b] = infStaves(it, k === 0, 0, 0, 0, 600); return Math.max(a.getNoteStartX(), b.getNoteStartX()) + (k === 0 ? 4 : 0); });
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  const need = 12 + sum(mods) + sum(base) + 8;
  const LW = Math.max(VW, need), zr = Z * VW / LW;   // 太挤的一行整行缩小一点
  const scale = (LW - 20 - sum(mods)) / sum(base);
  const geo = lineGeom({ bars: its.map((it) => it.bar) }, its.map((_, i) => i));
  if (its.some((it) => it.bpmChg)) { const d = 24; geo.trebleY += d; geo.bassY += d; geo.H += d; }   // 速度记号 ♩= 写在上方，留出位置
  const rv = its.some((it) => it.review != null);
  const H = geo.H + (rv ? 18 : 0);
  const div = document.createElement('div'); div.className = 'infrow'; div.style.top = row.y + 'px';
  $('infStrip').appendChild(div);
  const r = new VF.Renderer(div, VF.Renderer.Backends.SVG);
  r.resize(Math.ceil(LW * zr), Math.ceil(H * zr));
  const ctx = r.getContext(); ctx.scale(zr, zr);
  let x = 12;
  its.forEach((it, k) => {
    const w = base[k] * scale + mods[k];
    const [top, bot] = infStaves(it, k === 0, x, geo.trebleY, geo.bassY, w);
    if (it.bpmChg) { const bpm = Math.round(it.ex.bpm * factor()); top.setTempo(it.ex.ts.comp ? { duration: 'q', dots: 1, bpm: Math.round(bpm / 1.5) } : { duration: 'q', bpm }, -6); }
    top.setContext(ctx); bot.setContext(ctx);
    const sx = Math.max(top.getNoteStartX(), bot.getNoteStartX());
    top.setNoteStartX(sx); bot.setNoteStartX(sx);
    top.draw(); bot.draw();
    if (k === 0) {
      new VF.StaveConnector(top, bot).setType('brace').setContext(ctx).draw();
      new VF.StaveConnector(top, bot).setType('singleLeft').setContext(ctx).draw();
    }
    new VF.StaveConnector(top, bot).setType('singleRight').setContext(ctx).draw();
    const g = ctx.openGroup('infn');
    const { T, B, fmt } = it.bar.vf;
    T.notes.forEach((n) => n.setStave(top)); B.notes.forEach((n) => n.setStave(bot));
    fmt.format([...T.voices, ...B.voices], Math.max(30, top.getNoteEndX() - sx - 14));
    for (const [h, V, st] of [['rh', T, top], ['lh', B, bot]]) {
      V.voices.forEach((v) => v.draw(ctx, st));
      V.beams.forEach((b) => b.setContext(ctx).draw());
      V.tuplets.forEach((t) => t.setContext(ctx).draw());
      drawFingerings(ctx, it.bar[h], h, st, V.tuplets);
    }
    if (it.review != null) { ctx.save(); ctx.setFont('Arial', 13, 'bold'); ctx.setFillStyle('#c26a00'); ctx.fillText('复习', sx, geo.H + 10); ctx.restore(); }
    ctx.closeGroup();
    it.bar.vf = null;
    it.g = g; if (it.blank) g.classList.add('gone');
    it.x0 = x; it.xs = sx; it.x1 = x + w;
    x += w;
  });
  row.el = div; row.zr = zr; row.h = Math.ceil(H * zr); row.geo = geo;
}
// 正在读的那一小节：第一个音符还没消失的小节
function infReadBar() { return INF.bars.find((b) => !b.blank) || INF.bars[INF.bars.length - 1]; }
// 排时间：从 t0 起，按这一小节的速度（乘上速度滑块）
function infTime(it, t0) {
  const f = factor(), spb = 60 / (it.ex.bpm * 24) / f;
  it.spb = spb; it.t0 = t0; it.t1 = t0 + it.bar.len * spb;
  it.exp = [];
  for (const h of ['rh', 'lh']) for (const e of it.bar[h]) {
    if (e.rest) continue;
    for (const n of e.notes) if (!n.tieStop) it.exp.push({ t: t0 + e.pos * spb, midi: n.midi, len: (n.tieDur || e.dur) * spb, beat: 24 * spb, stacc: e.art === 'a.', hit: false });
  }
  it.hit = 0; it.wrong = 0; it.short = 0; it.any = false; it.judged = false; it.clicked = false; it.lastHitT = null; it.dLv = null; it.rev = null; it.applied = false; it.ok = undefined;
}
function infSetBlank(it, on) { it.blank = on; if (it.g) it.g.classList.toggle('gone', on); }

/* ---------------- 进入、退出、开始、暂停 ---------------- */
async function infEnter() {
  if (LM.active) await learnExit();
  if (P.playing) stopPlay(false);
  infLoad();
  INF.active = true; INF.run = false; INF.sess = 0; INF.step = INF_STEP0; INF.lastDir = 0; INF.runLen = 0; INF.recent = []; INF.dots = []; INF.reviews = []; INF.buf = []; INF.appended = 0;
  document.body.classList.add('inf');
  lsSet('sr.mode', 'inf');
  $('bInf').innerHTML = '↩<span class="long"> 回到分级练习</span><span class="short">分级</span>';
  infReset();
  infMsg(`从水平 ${infLvInt()} 开始。按 ▶（或弹任意键）开始，先打一小节预备拍`);
  infHead(); updatePlayBtn();
  if (!INF.raf) INF.raf = requestAnimationFrame(infFrame);
}
function infExit() {
  infStop();
  INF.active = false;
  document.body.classList.remove('inf');
  lsSet('sr.mode', 'sight');
  $('bInf').innerHTML = '∞<span class="long"> 无限视奏</span><span class="short">无限</span>';
  infClear();
  updatePlayBtn();
}
function infClear() { INF.rows.forEach((r) => r.el && r.el.remove()); INF.rows = []; INF.bars = []; INF.pend = []; INF.rowShown = null; }
function infZoom() {
  const v = $('infView'), w = v.clientWidth || window.innerWidth, h = v.clientHeight || 400;
  return clamp(Math.min(h / 600, w / 900), 0.5, 1.15);
}
// 清空谱子，从当前水平重新谱写
function infReset() {
  infStop();
  INF.zoom = infZoom();
  infClear(); INF.buf = []; INF.cur = 0;
  infFill();
  infScroll(true);
}
function infViewW() { return ($('infView').clientWidth || window.innerWidth) / INF.zoom; }
// 当前行下面至少再备好两行，并且铺满视窗
function infFill() {
  const vh = $('infView').clientHeight || 400;
  let guard = 0;
  while (guard++ < 12) {
    const cr = INF.bars[INF.cur] ? INF.bars[INF.cur].row : null, ci = cr ? INF.rows.indexOf(cr) : 0;
    const last = INF.rows[INF.rows.length - 1];
    if (last && INF.rows.length - 1 - ci >= 2 && last.y + last.h >= (cr ? cr.y : 0) + vh + 40) break;
    infAppendRow();
  }
}
// 无限视奏的时钟用 performance.now()，不用声音的时钟：声音没开（或被系统挂起）时谱子照样走
function infNow() { return performance.now() / 1000; }
function infClick(t, strong) {
  if (!AU.ctx || AU.ctx.state !== 'running') return;
  const d = t - infNow(); if (d < -0.02) return;
  AU.click(AU.ctx.currentTime + Math.max(0, d), strong);
}
async function infStart() {
  if (!INF.active || INF.run) return;
  // 声音第一次打开要等样本解码，但最多等 0.4 秒（有的设备从琴键触发时打不开声音，不能因此卡住）
  const au = AU.init().catch(() => { });
  if (!AU.ctx || !AU.buffers || !Object.keys(AU.buffers).length) await Promise.race([au, new Promise((r) => setTimeout(r, 400))]);
  if (!INF.active || INF.run) return;
  const k = clamp(INF.cur, 0, INF.bars.length - 1), b = INF.bars[k];
  const now = infNow() + 0.15;
  const spb = 60 / (b.ex.bpm * 24) / factor();
  for (let x = 0; x < b.bar.len - 1e-6; x += b.ex.ts.beat) infClick(now + x * spb, x === 0);   // 预备拍：一小节
  let t = now + b.bar.len * spb;
  for (let i = k; i < INF.bars.length; i++) { const it = INF.bars[i]; infTime(it, t); t = it.t1; infSetBlank(it, false); }
  INF.pend = []; INF.lastKey = INF.bars[k].t0;   // “多久没按键”从第一拍算起
  INF.idle = false; INF.resumeT = -1e9;
  INF.run = true;
  INF.timer = setInterval(infTick, 25);
  infMsg('');
  updatePlayBtn();
}
function infStop() { if (INF.timer) clearInterval(INF.timer); INF.timer = null; INF.run = false; INF.down.clear(); }
// 暂停在第 k 小节：从它起的小节都还没判，下次从它接着弹
function infPause(k, why) {
  infStop();
  INF.cur = clamp(k, 0, INF.bars.length - 1); INF.pend = [];
  for (let i = INF.cur; i < INF.bars.length; i++) { const it = INF.bars[i]; it.t0 = it.t1 = null; it.judged = false; infSetBlank(it, false); }
  infMsg(why);
  updatePlayBtn();
}
function infToggle() { if (INF.run) infPause(INF.cur, '已暂停。按 ▶（或弹任意键）从这一小节接着弹，先打一小节预备拍'); else infStart(); }

/* ---------------- 走时间、判小节 ---------------- */
function infTick() {
  if (!INF.run) return;
  const now = infNow();
  while (INF.cur < INF.bars.length - 1 && INF.bars[INF.cur].t1 <= now) INF.cur++;
  for (const it of INF.bars) {
    if (it.t0 == null) continue;
    if (!it.clicked && it.t0 < now + 0.2) {
      it.clicked = true;
      if (S.settings.metro) for (let x = 0; x < it.bar.len - 1e-6; x += it.ex.ts.beat) infClick(it.t0 + x * it.spb, x === 0);
    }
    if (!it.blank && it.t0 <= now + 0.02) infSetBlank(it, true);   // 弹到这一小节：音符消失
  }
  for (const it of INF.bars) {
    if (!INF.run) break;
    if (it.t1 != null && !it.judged && now > it.t1 + INF_W + 0.05) infJudge(it, now);
  }
  if (!INF.run) return;
  infFill();
  // 去掉滚出视窗的行（留着当前行的上两行）
  const ci = INF.rows.indexOf(INF.bars[INF.cur].row);
  for (let n = ci - 2; n > 0; n--) {
    const r = INF.rows[0];
    if (!r.bars.every((it) => it.judged && !INF.pend.includes(it))) break;
    r.el.remove(); INF.rows.shift();
    INF.bars.splice(0, r.bars.length); INF.cur -= r.bars.length;
  }
}
function infJudge(it, now) {
  it.judged = true;
  if (!it.exp.length) return;
  if (!it.any) {   // 一个键都没按
    if (INF.idle || it.t1 <= INF.resumeT + INF_W + 0.01) { infDrop(it); return; }   // 手停着（或刚接着弹之前）：不算
    INF.pend.push(it);   // 先记下来，看后面接着弹了没有
    if (INF.pend.length >= 2 && now - INF.lastKey >= INF_IDLE_S) infIdle();
    return;
  }
  if (it.t0 <= INF.resumeT + INF_W) { infDrop(it); return; }   // 手停以后接着弹的那一小节（多半是从中间接上的）：不算
  for (const p of INF.pend) infApply(p, false);   // 停了一下又接着弹：没按键的小节算没跟上
  INF.pend = [];
  infApply(it, it.hit === it.exp.length && !it.wrong && !it.short);
}
// 不算的小节：不调水平；如果是复习的小节，放回去过两个小节再出
function infDrop(it) {
  it.applied = false;
  if (it.review != null) { it.rev = { src: it.src, bi: it.bi, stage: it.review, due: INF.appended + 2 }; INF.reviews.push(it.rev); }
}
// 手停了：谱子照样往下走（不暂停），水平不升不降。没按键的这几小节不算；停之前那一小节如果是弹到一半停下的，也不算。
// 之后没按键的小节都不算，直到又按了琴键
function infIdle() {
  const k = INF.bars.indexOf(INF.pend[0]);
  const p = INF.bars[k - 1];
  if (p && p.judged && p.applied && !p.ok && !p.wrong && !p.short && p.lastHitT != null && p.exp.every((x) => x.hit || x.t > p.lastHitT)) {
    if (p.dLv != null) { INF.lv = clamp(INF.lv - p.dLv, 1, INF_N); INF.recent.pop(); }
    INF.dots.pop();
    if (p.rev) { const i = INF.reviews.indexOf(p.rev); if (i >= 0) INF.reviews.splice(i, 1); }
    infDrop(p); infSave();
  }
  INF.pend.forEach(infDrop); INF.pend = [];
  INF.idle = true;
  infMsg('手停了：谱子照样往下走，水平不升不降。随时接着弹就行', true);
  infHead();
}
function infApply(it, ok) {
  it.ok = ok; it.applied = true;
  if (it.review == null) {
    const dir = ok ? 1 : -1;
    if (INF.lastDir && dir !== INF.lastDir) { INF.step = Math.max(INF_STEP_MIN, INF.step / 2); INF.runLen = 0; }
    INF.lastDir = dir; INF.runLen++;
    if (INF.runLen >= (ok ? 8 : 3)) { INF.step = Math.min(INF_STEP0, INF.step * 2); INF.runLen = 0; }
    const d = ok ? INF.step : -INF.step * INF_DOWN_K, before = INF.lv;
    INF.lv = clamp(INF.lv + d, 1, INF_N); it.dLv = INF.lv - before;
    INF.recent.push(ok); if (INF.recent.length > 20) INF.recent.shift();
    if (!ok) { it.rev = { src: it.src, bi: it.bi, stage: 0, due: INF.appended + INF_GAPS[0] }; INF.reviews.push(it.rev); }
  } else {
    const st = ok ? it.review + 1 : 0;
    if (st < INF_GAPS.length) { it.rev = { src: it.src, bi: it.bi, stage: st, due: INF.appended + INF_GAPS[st] }; INF.reviews.push(it.rev); }
  }
  INF.dots.push({ ok, review: it.review != null }); if (INF.dots.length > 24) INF.dots.shift();
  infFlash(it, ok);
  infSave(); infHead();
}
// 判完在这一小节上闪一下：绿 = 弹对，红 = 没弹对
function infFlash(it, ok) {
  const row = it.row; if (!row || !row.el) return;
  const d = document.createElement('div'); d.className = 'infflash ' + (ok ? 'ok' : 'bad');
  d.style.left = it.x0 * row.zr + 'px'; d.style.width = (it.x1 - it.x0) * row.zr + 'px';
  row.el.appendChild(d); setTimeout(() => d.remove(), 900);
}

/* ---------------- 琴键 ---------------- */
function infNoteOn(m) {
  if (!INF.run) { infStart(); return; }   // 停着的时候弹任意键：开始（这个键不算）
  const t = infNow();
  INF.lastKey = Math.max(INF.lastKey, t);
  if (INF.idle) { INF.idle = false; INF.resumeT = t; infMsg(''); }   // 手停以后又弹了：接着判
  const first = INF.bars.find((b) => !b.judged && b.t0 != null);
  if (!first || t < first.t0 - INF_W) return;   // 预备拍里按的不算
  let best = null, bb = null;
  for (const it of INF.bars) {
    if (it.t0 == null || it.judged || t < it.t0 - INF_W || t > it.t1 + INF_W) continue;
    for (const x of it.exp) if (!x.hit && x.midi === m && Math.abs(x.t - t) <= INF_W && (!best || Math.abs(x.t - t) < Math.abs(best.t - t))) { best = x; bb = it; }
  }
  if (best) {
    best.hit = true; bb.hit++; bb.any = true; bb.lastHitT = Math.max(bb.lastHitT ?? -1e9, best.t);
    INF.total++; INF.sess++; infSave();
    if (best.len > best.beat * 1.01 && !best.stacc) INF.down.set(m, { it: bb, until: best.t + HOLD_FRAC * best.len });
    infHeadTotal();
  } else {
    const wb = INF.bars.find((it) => it.t0 != null && !it.judged && t >= it.t0 - INF_W && t < it.t1 - INF_W) || first;
    wb.wrong++; wb.any = true;
  }
}
function infNoteOff(m) {
  const h = INF.down.get(m); if (!h) return;
  INF.down.delete(m);
  if (!INF.run || h.it.judged) return;
  if (infNow() < h.until) h.it.short++;   // 长音没按够 60% 就抬手
}

/* ---------------- 画面 ---------------- */
// 光标：按时间匀速走过小节（空白的小节也走），碰到小节线就是下一小节的第一拍；行首的小节从调号后面起步
function infCursorX(b, t) {
  const st = b.row.bars[0] === b ? b.xs : b.x0;
  if (!INF.run || b.t0 == null || t <= b.t0) return st;
  return st + clamp((t - b.t0) / (b.t1 - b.t0), 0, 1) * (b.x1 - st);
}
function infScroll(instant) {
  const b = INF.bars[INF.cur]; if (!b || !b.row) return;
  const row = b.row, t = infNow(), z = row.zr, g = row.geo;
  const c = $('infCur');
  c.style.transform = `translate(${Math.round(infCursorX(b, t) * z - 9)}px, ${Math.round(row.y + (g.trebleY + 18) * z)}px)`;
  c.style.height = Math.round((g.bassY - g.trebleY + 84) * z) + 'px';
  c.classList.toggle('idle', !INF.run || b.t0 == null || t < b.t0);
  // 换到下一行：整页往上滚一行
  if (INF.rowShown !== row || instant) {
    const s = $('infStrip');
    if (instant) s.style.transition = 'none';
    s.style.transform = `translateY(${INF_PAD - row.y}px)`;
    if (instant) { void s.offsetWidth; s.style.transition = ''; }
    INF.rowShown = row;
  }
  if (INF.barShown !== b) { INF.barShown = b; updateSpeedLabel(); }
}
function infFrame() {
  INF.raf = 0;
  if (!INF.active) return;
  infScroll();
  INF.raf = requestAnimationFrame(infFrame);
}
function infMsg(s, low) { const el = $('infMsg'); el.textContent = s; el.hidden = !s; el.classList.toggle('low', !!low); }   // low：写在下边，不挡要读的谱
function infHeadTotal() { $('infTotal').textContent = INF.total.toLocaleString('zh-CN'); $('infSess').textContent = INF.sess ? `（这次 ${INF.sess}）` : ''; }
function infHead() {
  const n = infLvInt(), { li, ei } = infMap(n);
  const sel = $('infLv'); if (sel.value !== String(n)) sel.value = String(n);
  $('infWhere').textContent = `相当于分级练习“${LEVELS[li + 3].name}”第 ${ei + 1} 首的难度`;
  const r = INF.recent, ok = r.filter(Boolean).length;
  $('infRate').textContent = r.length ? `最近 ${r.length} 个新小节一次弹对 ${ok} 个（${Math.round(100 * ok / r.length)}%，目标 70%）` : '目标：七成新小节一次弹对';
  $('infDots').innerHTML = INF.dots.map((d) => `<i class="${d.ok ? 'ok' : 'bad'}${d.review ? ' rv' : ''}"></i>`).join('');
  infHeadTotal();
}
// 窗口大小或速度变了：每一行按新的宽度、速度重画（行里有哪几小节不变）
function infRelayout() {
  if (!INF.active) return;
  INF.zoom = infZoom();
  let y = 0;
  for (const row of INF.rows) { row.y = y; infRenderRow(row); y += row.h + 4; }
  infFill(); infScroll(true);
}
// 速度滑块动了：先暂停（弹任意键按新速度接着弹），谱上的 ♩= 也跟着改
function infSpeedChanged() {
  if (INF.run) infPause(INF.cur, '速度改了，已暂停。按 ▶（或弹任意键）接着弹，先打一小节预备拍');
  infRelayout();
}
function infInitUI() {
  const sel = $('infLv');
  for (let i = 1; i <= INF_N; i++) { const o = document.createElement('option'); o.value = i; o.textContent = i; sel.appendChild(o); }
  sel.onchange = () => {   // 自己选水平：从这个水平重新谱写
    INF.lv = +sel.value; infSave(); INF.recent = []; INF.step = INF_STEP0; INF.lastDir = 0; INF.runLen = 0;
    infReset(); infMsg(`从水平 ${infLvInt()} 开始。按 ▶（或弹任意键）开始，先打一小节预备拍`); infHead(); sel.blur();
  };
  $('bInf').onclick = () => (INF.active ? infExit() : infEnter());
  infWakeInit();
  let rt = null;
  window.addEventListener('resize', () => { if (!INF.active) return; clearTimeout(rt); rt = setTimeout(() => { if (INF.run) infPause(INF.cur, '窗口大小变了，已暂停。按 ▶（或弹任意键）接着弹'); infRelayout(); }, 250); });
}

/* ---------------- 屏幕常亮 ----------------
 * 打开本页就不让屏幕自动变暗、锁屏，分级练习、学曲子、无限视奏都一样（用户要求：几十秒后屏幕变暗会干扰练习）。
 * 1. 浏览器支持 Screen Wake Lock 就用它；切到别的页面时浏览器会自动放掉，回来再要一次。
 * 2. iPhone/iPad（包括 MIDIWeb Browser 这类 App 里的网页）不一定支持或不一定生效，另外循环播放一段 2 秒、看不见的无声视频：
 *    iOS 在播放视频时不会自动变暗。视频要在手指点按时才能开始播放，所以第一次点屏幕（任何按钮都算）时启动。 */
const INF_NOSLEEP_MP4 = 'data:video/mp4;base64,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Y2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0wIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS00IHRocmVhZHM9MSBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTAgd2VpZ2h0cD0wIGtleWludD0yNTAga2V5aW50X21pbj0xIHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NDAgcmM9Y3JmIG1idHJlZT0xIGNyZj0yMy4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4yMACAAAAAD2WIhAXzn///D0UAAVefgAEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHAAAAB0GaOAvnOoABGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBw==';
const WAKE = { lock: null, vid: null, want: false };
const infIsIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
async function infWake(on) {
  WAKE.want = on;
  if (!on) {
    if (WAKE.lock) { try { await WAKE.lock.release(); } catch (e) { } WAKE.lock = null; }
    if (WAKE.vid) WAKE.vid.pause();
    return;
  }
  if (document.hidden) return;
  let ok = false;
  if (navigator.wakeLock && navigator.wakeLock.request) {
    try {
      if (!WAKE.lock) { WAKE.lock = await navigator.wakeLock.request('screen'); WAKE.lock.addEventListener('release', () => { WAKE.lock = null; }); }
      ok = true;
    } catch (e) { ok = false; }   // 例如嵌在别的网页里、没有权限
  }
  if (!ok || infIsIOS()) infWakeVideo();
}
function infWakeVideo() {
  if (!WAKE.vid) {
    const v = document.createElement('video');
    v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', ''); v.setAttribute('aria-hidden', 'true'); v.loop = true; v.preload = 'auto';
    v.src = INF_NOSLEEP_MP4;
    Object.assign(v.style, { position: 'fixed', left: '0', top: '0', width: '1px', height: '1px', opacity: '0.01', pointerEvents: 'none', zIndex: '-1' });
    document.body.appendChild(v);
    WAKE.vid = v;
  }
  if (WAKE.vid.paused) {   // 不是点按触发的会被拒绝：提示点一下屏幕，下次点按再试
    const p = WAKE.vid.play();
    // 刚打开页面时别的提示（例如 MIDI）也在显示：等 3 秒，到时还没点过屏幕再提示，只提示一次
    if (p && p.catch) p.catch(() => setTimeout(() => { if (WAKE.want && WAKE.vid.paused && !WAKE.hinted) { WAKE.hinted = true; toast('点一下屏幕，屏幕就会保持常亮（不会自动变暗）'); } }, 3000));
  }
}
function infWakeInit() {
  WAKE.want = true;
  document.addEventListener('visibilitychange', () => { if (WAKE.want && !document.hidden) infWake(true); });
  // 点按屏幕或按钮：重新要一次（iOS 的视频只能在点按时开始播放）
  const poke = () => { if (WAKE.want && (!WAKE.lock || (WAKE.vid && WAKE.vid.paused))) infWake(true); };
  document.addEventListener('pointerdown', poke, true);
  document.addEventListener('keydown', poke, true);
  infWake(true);
}
