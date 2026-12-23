/* ======================= 无限视奏 =======================
 * 和分级练习、学曲子分开的一种练法：谱子排成一长条从右往左自己滚动，永远弹不完。
 * 1. 正在弹的小节一开始就变成空白（前面弹过的也是空白），逼着眼睛看后面一小节。
 * 2. 每个小节弹完马上判：全部音准时弹对、没有错键、长音没抬早，才算这一小节弹对。
 *    新小节没弹对，同一个小节过一会儿会再出现（复习）；复习弹对了，下一次隔得更久，弹错又从最短的间隔开始：
 *    间隔 3、8、20、45 个小节（越来越长，按记忆曲线排）。复习的小节不参与调难度。
 * 3. 难度分成 998 个水平（用户要求，定位更准），对到分级练习“入门”到“十级”的谱写方法（11 级 × 198 首，水平 1 是入门第 1 首，998 是十级第 198 首）。
 *    每个第一次见到的小节都调一次水平（加权升降法）：弹对 +步长、弹错 −步长×7/3，长期下来正好停在“七成小节一次弹对”的难度。
 *    步长每次开练从 4 个水平开始，难度每换一次方向（升变降、降变升）减半，最小 1 个水平：先快快找到位置，再细调；
 *    连着 8 个新小节都弹对、或连着 3 个都弹错（水平明显不合适了），步长加倍，最大 4。
 *    谱子每 4 小节谱写一段，用的是写这一段时的水平。
 * 4. 一整个小节一个键都没按：当作手停了（在做别的事），这一小节不判、不降水平，暂停；
 *    如果前一小节是弹到一半停下的（后面的音都没弹、也没有错键），那一小节也不算，回到它重来。弹任意键（或 ▶）继续，先打一小节预备拍。
 * 记在这台设备上：水平（下次从这里接着练）、总共弹对的触键次数。 */
const INF_N = 998;
const INF_STEP0 = 4, INF_STEP_MIN = 1, INF_DOWN_K = 0.7 / 0.3;
const INF_GAPS = [3, 8, 20, 45];
const INF_W = 0.25;   // 早晚 0.25 秒内算准时（和分级练习一样）
const INF_GEO = { ty: 40, by: 185, H: 335 };
const INF_PLAYX = 178;   // 演奏线离左边多远（未缩放）：线的左边固定画着正在读的小节的谱号、调号、拍号
const INF = { active: false, run: false, lv: 1, total: 0, sess: 0, bars: [], buf: [], reviews: [], appended: 0, chunkId: 0, recent: [], dots: [], step: INF_STEP0, lastDir: 0, runLen: 0, down: new Map(), zoom: 1, cur: 0, timer: null, raf: 0, x: 0 };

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
function infAppend() {
  const last = INF.bars[INF.bars.length - 1];
  let it;
  const due = INF.reviews.filter((r) => r.due <= INF.appended).sort((a, b) => a.due - b.due)[0];
  if (due && !(last && last.review != null)) {   // 复习的小节不连着出两个
    INF.reviews.splice(INF.reviews.indexOf(due), 1);
    const pc = infGen(due.src);
    it = { bar: pc.bars[due.bi], ex: { key: pc.key, ts: pc.ts, bpm: pc.bpm, tex: pc.tex }, src: due.src, bi: due.bi, review: due.stage, runKey: 'r' + (++INF.chunkId) };
  } else { if (!INF.buf.length) infChunk(); it = INF.buf.shift(); }
  INF.appended++;
  it.keyChg = !!last && last.ex.key.name !== it.ex.key.name;
  it.tsChg = !!last && last.ex.ts.name !== it.ex.ts.name;
  it.bpmChg = !last || last.ex.bpm !== it.ex.bpm;
  it.x = last ? last.x + last.w : 0;
  infRender(it);
  if (last && last.t1 != null) infTime(it, last.t1);
  INF.bars.push(it);
}
// 一个小节画成一个 SVG。谱号、调号、拍号固定画在演奏线左边（infSig）；谱条里只在调号、拍号改变的地方画，速度变了写 ♩=
function infRender(it) {
  const { bar, ex } = it, z = INF.zoom;
  if (it.el) it.el.remove();
  buildBarVF(ex, bar);
  const minW = bar.vf.minW;
  const notesW = Math.round(Math.max(120, minW * clamp(1.5 - minW / 900, 1.06, 1.45) + 26) * 1.2);
  const div = document.createElement('div'); div.className = 'infbar'; div.style.left = it.x * z + 'px';
  if (it.blank) div.classList.add('gone');
  $('infStrip').appendChild(div);
  const top = new VF.Stave(0, INF_GEO.ty, 1000), bot = new VF.Stave(0, INF_GEO.by, 1000);
  top.setBegBarType(VF.Barline.type.NONE); bot.setBegBarType(VF.Barline.type.NONE);
  const prev = INF.bars[INF.bars.indexOf(it) - 1] || INF.bars[INF.bars.length - 1];
  if (it.keyChg && prev) { top.addKeySignature(ex.key.name, prev.ex.key.name); bot.addKeySignature(ex.key.name, prev.ex.key.name); }
  if (it.tsChg) { top.addTimeSignature(ex.ts.name); bot.addTimeSignature(ex.ts.name); }
  if (it.bpmChg) { const bpm = Math.round(ex.bpm * factor()); top.setTempo(ex.ts.comp ? { duration: 'q', dots: 1, bpm: Math.round(bpm / 1.5) } : { duration: 'q', bpm }, -6); }
  const sx = Math.max(top.getNoteStartX(), bot.getNoteStartX());
  const w = it.w || Math.round(sx + notesW);
  top.setWidth(w); bot.setWidth(w);
  const r = new VF.Renderer(div, VF.Renderer.Backends.SVG);
  r.resize(Math.ceil((w + 2) * z), Math.ceil(INF_GEO.H * z));
  const ctx = r.getContext(); ctx.scale(z, z);
  top.setContext(ctx); bot.setContext(ctx);
  top.setNoteStartX(sx); bot.setNoteStartX(sx);
  top.draw(); bot.draw();
  new VF.StaveConnector(top, bot).setType('singleRight').setContext(ctx).draw();
  if (it.review != null) { ctx.save(); ctx.setFont('Arial', 13, 'bold'); ctx.setFillStyle('#c26a00'); ctx.fillText('复习', sx, INF_GEO.by + 112); ctx.restore(); }
  const { T, B, fmt } = bar.vf;
  T.notes.forEach((n) => n.setStave(top)); B.notes.forEach((n) => n.setStave(bot));
  fmt.format([...T.voices, ...B.voices], Math.max(30, top.getNoteEndX() - sx - 14));
  for (const [h, V, st] of [['rh', T, top], ['lh', B, bot]]) {
    V.voices.forEach((v) => v.draw(ctx, st));
    V.beams.forEach((b) => b.setContext(ctx).draw());
    V.tuplets.forEach((t) => t.setContext(ctx).draw());
    drawFingerings(ctx, bar[h], h, st, V.tuplets);
  }
  bar.vf = null;
  it.w = w; it.xs = it.x + sx; it.el = div;
}
// 演奏线左边：正在读的那一小节（第一个还没变空白的小节）的谱号、调号、拍号
function infReadBar() { return INF.bars.find((b) => !b.blank) || INF.bars[INF.bars.length - 1]; }
function infSig() {
  const it = infReadBar();
  if (!it) return;
  const clefOf = (h) => (it.bar.clef && it.bar.clef[h]) || (h === 'rh' ? 'treble' : 'bass');
  const bpm = Math.round(it.ex.bpm * factor());
  const k = [it.ex.key.name, it.ex.ts.name, clefOf('rh'), clefOf('lh'), INF.zoom, bpm].join('|');
  if (INF.sigK === k) return;
  INF.sigK = k; updateSpeedLabel();
  const el = $('infSig'), z = INF.zoom; el.innerHTML = '';
  const W = INF_PLAYX - 10;
  const r = new VF.Renderer(el, VF.Renderer.Backends.SVG);
  r.resize(Math.ceil(W * z), Math.ceil(INF_GEO.H * z));
  const ctx = r.getContext(); ctx.scale(z, z);
  const top = new VF.Stave(14, INF_GEO.ty, W - 14), bot = new VF.Stave(14, INF_GEO.by, W - 14);
  top.addClef(clefOf('rh')).addKeySignature(it.ex.key.name).addTimeSignature(it.ex.ts.name);
  bot.addClef(clefOf('lh')).addKeySignature(it.ex.key.name).addTimeSignature(it.ex.ts.name);
  top.setEndBarType(VF.Barline.type.NONE); bot.setEndBarType(VF.Barline.type.NONE);
  top.setContext(ctx).draw(); bot.setContext(ctx).draw();
  new VF.StaveConnector(top, bot).setType('brace').setContext(ctx).draw();
  new VF.StaveConnector(top, bot).setType('singleLeft').setContext(ctx).draw();
}
// 排时间：从 t0 起，按这一小节的速度（乘上速度滑块）
function infTime(it, t0) {
  const f = factor(), spb = 60 / (it.ex.bpm * 24) / f;
  it.spb = spb; it.t0 = t0; it.t1 = t0 + it.bar.len * spb;
  it.exp = [];
  for (const h of ['rh', 'lh']) for (const e of it.bar[h]) {
    if (e.rest) continue;
    for (const n of e.notes) if (!n.tieStop) it.exp.push({ t: t0 + e.pos * spb, midi: n.midi, len: (n.tieDur || e.dur) * spb, beat: 24 * spb, stacc: e.art === 'a.', hit: false });
  }
  it.hit = 0; it.wrong = 0; it.short = 0; it.any = false; it.judged = false; it.clicked = false; it.lastHitT = null;
}
function infNextXs(k) { const b = INF.bars[k], n = INF.bars[k + 1]; return n ? n.xs : b.x + b.w; }
function infXAt(t) {
  const k = INF.cur, b = INF.bars[k];
  if (!b) return 0;
  if (!INF.run || b.t0 == null || t <= b.t0) return b.xs;
  return b.xs + clamp((t - b.t0) / (b.t1 - b.t0), 0, 1) * (infNextXs(k) - b.xs);
}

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
  $('infStrip').innerHTML = ''; INF.bars = [];
  updatePlayBtn();
}
// 清空谱条，从当前水平重新谱写
function infReset() {
  infStop();
  INF.zoom = clamp(($('infView').clientHeight || 400) / INF_GEO.H, 0.55, 1.15);
  $('infStrip').innerHTML = ''; INF.bars = []; INF.buf = []; INF.cur = 0; INF.sigK = null;
  infFill();
  infScroll();
}
function infViewW() { return ($('infView').clientWidth || window.innerWidth) / INF.zoom; }
function infFill() {
  const need = INF.x + infViewW() + 120;
  let guard = 0;
  while (guard++ < 40 && (INF.bars.length < INF.cur + 4 || (() => { const l = INF.bars[INF.bars.length - 1]; return l.x + l.w < need; })())) infAppend();
}
async function infStart() {
  await AU.init();
  if (!INF.active || INF.run) return;
  const k = clamp(INF.cur, 0, INF.bars.length - 1), b = INF.bars[k];
  const now = AU.ctx.currentTime + 0.15;
  const spb = 60 / (b.ex.bpm * 24) / factor();
  for (let x = 0; x < b.bar.len - 1e-6; x += b.ex.ts.beat) AU.click(now + x * spb, x === 0);   // 预备拍：一小节
  let t = now + b.bar.len * spb;
  for (let i = k; i < INF.bars.length; i++) { const it = INF.bars[i]; infTime(it, t); t = it.t1; it.blank = false; it.el.classList.remove('gone'); }
  INF.run = true;
  INF.timer = setInterval(infTick, 25);
  infMsg('');
  updatePlayBtn();
}
function infStop() { if (INF.timer) clearInterval(INF.timer); INF.timer = null; INF.run = false; INF.down.clear(); }
// 暂停在第 k 小节：从它起的小节都还没判，下次从它接着弹
function infPause(k, why) {
  infStop();
  INF.cur = clamp(k, 0, INF.bars.length - 1);
  for (let i = INF.cur; i < INF.bars.length; i++) { const it = INF.bars[i]; it.t0 = it.t1 = null; it.judged = false; it.blank = false; it.el.classList.remove('gone'); }
  infMsg(why);
  updatePlayBtn();
}
function infToggle() { if (INF.run) infPause(INF.cur, '已暂停。按 ▶（或弹任意键）从这一小节接着弹，先打一小节预备拍'); else infStart(); }

/* ---------------- 走时间、判小节 ---------------- */
function infTick() {
  if (!INF.run || !AU.ctx) return;
  const now = AU.ctx.currentTime;
  while (INF.cur < INF.bars.length - 1 && INF.bars[INF.cur].t1 <= now) INF.cur++;
  for (const it of INF.bars) {
    if (it.t0 == null) continue;
    if (!it.clicked && it.t0 < now + 0.2) {
      it.clicked = true;
      if (S.settings.metro) for (let x = 0; x < it.bar.len - 1e-6; x += it.ex.ts.beat) AU.click(it.t0 + x * it.spb, x === 0);
    }
    if (!it.blank && it.t0 <= now + 0.02) { it.blank = true; it.el.classList.add('gone'); }   // 弹到这一小节：变空白
  }
  for (const it of INF.bars) {
    if (!INF.run) break;
    if (it.t1 != null && !it.judged && now > it.t1 + INF_W + 0.05) infJudge(it);
  }
  if (!INF.run) return;
  infFill();
  // 去掉滚出屏幕很久的小节
  while (INF.cur > 4 && INF.bars[0].judged) { const o = INF.bars.shift(); o.el.remove(); INF.cur--; }
}
function infJudge(it) {
  if (!it.exp.length) { it.judged = true; return; }
  if (!it.any) {   // 一整小节一个键都没按：手停了
    const k = INF.bars.indexOf(it), p = INF.bars[k - 1];
    let back = k;
    if (p && p.judged && !p.ok && p.review == null && p.dLv != null && !p.wrong && !p.short && p.lastHitT != null && p.exp.every((x) => x.hit || x.t > p.lastHitT)) {
      INF.lv = clamp(INF.lv - p.dLv, 1, INF_N); p.dLv = null;   // 前一小节是弹到一半停下的：也不算
      INF.recent.pop(); INF.dots.pop();
      if (p.rev) { const i = INF.reviews.indexOf(p.rev); if (i >= 0) INF.reviews.splice(i, 1); }
      back = k - 1; infSave();
    }
    infPause(back, '手停了，已暂停（不算错，水平不降）。弹任意键（或 ▶）从这里接着弹，先打一小节预备拍');
    infHead();
    return;
  }
  it.judged = true;
  const ok = it.hit === it.exp.length && !it.wrong && !it.short;
  it.ok = ok;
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
    if (st < INF_GAPS.length) INF.reviews.push({ src: it.src, bi: it.bi, stage: st, due: INF.appended + INF_GAPS[st] });
  }
  INF.dots.push({ ok, review: it.review != null }); if (INF.dots.length > 24) INF.dots.shift();
  const ln = $('infLine'); ln.classList.remove('ok', 'bad'); void ln.offsetWidth; ln.classList.add(ok ? 'ok' : 'bad');
  infSave(); infHead();
}

/* ---------------- 琴键 ---------------- */
function infNoteOn(m) {
  if (!INF.run) { infStart(); return; }   // 停着的时候弹任意键：开始（这个键不算）
  const t = AU.ctx.currentTime;
  const cur = INF.bars[INF.cur];
  if (cur && cur.t0 != null && t < INF.bars.find((b) => !b.judged && b.t0 != null).t0 - INF_W) return;   // 预备拍里按的不算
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
    const wb = INF.bars.find((it) => it.t0 != null && !it.judged && t >= it.t0 - INF_W && t < it.t1 - INF_W) || INF.bars.find((it) => it.t0 != null && !it.judged);
    if (wb) { wb.wrong++; wb.any = true; }
  }
}
function infNoteOff(m) {
  const h = INF.down.get(m); if (!h) return;
  INF.down.delete(m);
  if (!INF.run || h.it.judged || !AU.ctx) return;
  if (AU.ctx.currentTime < h.until) h.it.short++;   // 长音没按够 60% 就抬手
}

/* ---------------- 画面 ---------------- */
function infScroll() {
  const t = AU.ctx ? AU.ctx.currentTime : 0;
  INF.x = infXAt(t);
  $('infStrip').style.transform = `translateX(${Math.round((INF_PLAYX - INF.x) * INF.zoom)}px)`;
  $('infLine').style.left = INF_PLAYX * INF.zoom + 'px';
  infSig();
}
function infFrame() {
  INF.raf = 0;
  if (!INF.active) return;
  infScroll();
  INF.raf = requestAnimationFrame(infFrame);
}
function infMsg(s) { const el = $('infMsg'); el.textContent = s; el.hidden = !s; }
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
function infRelayout() {
  if (!INF.active) return;
  INF.zoom = clamp(($('infView').clientHeight || 400) / INF_GEO.H, 0.55, 1.15);
  for (const it of INF.bars) { it.w = 0; infRender(it); }
  INF.sigK = null;
  infFill(); infScroll();
}
// 速度滑块动了：已经排好时间的小节按新速度重排（先暂停，弹任意键接着弹），谱上的 ♩= 也跟着改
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
  let rt = null;
  window.addEventListener('resize', () => { if (!INF.active) return; clearTimeout(rt); rt = setTimeout(() => { if (INF.run) infPause(INF.cur, '窗口大小变了，已暂停。按 ▶（或弹任意键）接着弹'); infRelayout(); }, 250); });
}
