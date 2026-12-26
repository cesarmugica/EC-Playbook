// EC-Playbook — la ventana: proyectos, reproductor, pizarra, línea de tiempo, modo en vivo y exportación.
'use strict';
const $ = (q, el = document) => el.querySelector(q);
const $$ = (q, el = document) => [...el.querySelectorAll(q)];
const W = PB.W, H = PB.H;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const uid = () => Math.random().toString(36).slice(2, 10);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const fmt = (t, dec = 1) => { t = Math.max(0, t || 0); const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(dec).padStart(dec ? 3 + dec : 2, '0')}`; };

async function api(url, body) {
  const opts = body === undefined ? {} : {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)};
  const res = await fetch(url, opts);
  let data = {};
  try { data = await res.json(); } catch (_) {}
  if (!res.ok || data.ok === false) throw new Error(data.error || `Error ${res.status}`);
  return data;
}
async function upload(url, kind, blob) {
  const res = await fetch(url, {method: 'POST', headers: {'X-EC-Playbook': kind, 'Content-Type': 'application/octet-stream'}, body: blob});
  let data = {};
  try { data = await res.json(); } catch (_) {}
  if (!res.ok || data.ok === false) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

// ---------- avisos y diálogos (nada de alert/confirm) ----------
let toastTimer = 0;
function say(text, err = false, ms = 3800) {
  const el = $('#toast'); el.textContent = text; el.className = err ? 'err' : ''; el.hidden = !text;
  clearTimeout(toastTimer); if (text) toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}
function dialog({title, body = '', input = null, buttons}) {
  return new Promise(resolve => {
    $('#askTitle').textContent = title; $('#askBody').textContent = body;
    const inp = $('#askInput'); inp.hidden = input === null; if (input !== null) inp.value = input;
    const acts = $('#askActs'); acts.innerHTML = '';
    const prev = document.activeElement;
    const done = v => {
      $('#askBack').hidden = true; document.removeEventListener('keydown', key, true);
      if (document.activeElement) document.activeElement.blur();  // que los atajos sigan funcionando al cerrar
      if (prev && prev !== document.body && document.contains(prev) && !prev.closest('#askBack')) try { prev.focus({preventScroll: true}); } catch (_) {}
      resolve(v);
    };
    buttons.forEach(b => {
      const el = document.createElement('button'); el.type = 'button'; el.textContent = b.label; el.className = b.cls || '';
      el.addEventListener('click', () => done(b.value === undefined ? (input !== null ? inp.value : true) : b.value === 'input' ? inp.value : b.value));
      acts.appendChild(el);
    });
    const key = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
      else if (e.key === 'Enter' && input !== null) { e.preventDefault(); done(inp.value); }
    };
    document.addEventListener('keydown', key, true);
    $('#askBack').hidden = false; (input !== null ? inp : acts.lastChild).focus();
    if (input !== null) inp.select();
  });
}
const ask = (title, body, yes = 'Sí', no = 'Cancelar', danger = false) => dialog({title, body, buttons: [{label: no, cls: 'secondary', value: false}, {label: yes, cls: danger ? 'danger' : '', value: true}]});
const prompt2 = (title, body, value = '') => dialog({title, body, input: value, buttons: [{label: 'Cancelar', cls: 'secondary', value: null}, {label: 'Aceptar', value: 'input'}]});

// ---------- estado ----------
let P = null;            // el proyecto abierto
let T = 0;               // tiempo de salida (s)
let playing = false;
let sel = null;          // {kind:'seg'|'mark'|'audio', id}
let undoStack = [], redoStack = [];
let saveTimer = 0, dirty = false;
let FORMS = {bank: [], mine: []};
let SOUNDS = [];
const style = {tool: 'arrow', color: '#ffd400', width: 9, dash: false, fill: false, anim: 'draw'};
const COLORS = ['#ffd400', '#ff3b30', '#2b7bff', '#ffffff', '#34c759', '#ff9500', '#af52de', '#111111'];
const SIZES = [[5, 'Fino'], [9, 'Medio'], [15, 'Grueso']];

// ---------- la secuencia (tramos) y el tiempo ----------
const segDur = s => s.type === 'hold' ? Math.max(0.1, +s.dur || 0) : Math.max(0.04, ((+s.out || 0) - (+s.in || 0)) / Math.max(0.1, +s.speed || 1));
function starts() { let t = 0; return P.seq.map(s => { const a = t; t += segDur(s); return a; }); }
function total() { return P ? P.seq.reduce((a, s) => a + segDur(s), 0) : 0; }
function segIndexAt(t) {
  let a = 0;
  for (let i = 0; i < P.seq.length; i++) { const d = segDur(P.seq[i]); if (t < a + d || i === P.seq.length - 1) return i; a += d; }
  return -1;
}
function segAt(t) { const i = segIndexAt(t); return i < 0 ? null : {seg: P.seq[i], i, start: starts()[i]}; }
function segStart(id) { const st = starts(); const i = P.seq.findIndex(s => s.id === id); return i < 0 ? null : st[i]; }
function srcTime(info, t) { const s = info.seg; return s.type === 'hold' ? +s.at : +s.in + (t - info.start) * (+s.speed || 1); }
// los dibujos y audios se anclan a un tramo (si agregas un intro, todo se recorre con su jugada)
function absT(item) { const a = segStart(item.seg); return a == null ? null : a + (+item.at || 0); }
function anchor(item, t) {
  const info = segAt(clamp(t, 0, Math.max(0, total() - 0.001)));
  if (!info) return;
  item.seg = info.seg.id; item.at = Math.max(0, t - info.start);
}
function marksAbs() {  // lo que dibuja board.js (con T0 absoluto)
  const st = starts(), idx = new Map(P.seq.map((s, i) => [s.id, i]));
  const out = [];
  for (const m of P.marks) { const i = idx.get(m.seg); if (i == null) continue; out.push({...m, T0: st[i] + (+m.at || 0)}); }
  return out;
}
const layoutOf = s => (s && s.layout && PB.LAYOUTS[s.layout]) ? s.layout : 'video';
const boardOf = s => Object.assign({los: 35, togo: 10, zoom: 1, showLos: true, oColor: '#2b7bff', dColor: '#e53935'}, (s && s.board) || {});

// ---------- deshacer / guardar ----------
function snapshot() { undoStack.push(JSON.stringify(P)); if (undoStack.length > 80) undoStack.shift(); redoStack = []; }
function changed() { dirty = true; $('#saved').textContent = 'Sin guardar…'; clearTimeout(saveTimer); saveTimer = setTimeout(save, 900); renderAll(); }
function edit(fn) { snapshot(); fn(); changed(); }
async function save() {
  if (!P || !dirty) return;
  dirty = false;
  try { await api('/api/project/save', {project: P}); $('#saved').textContent = '✓ Guardado'; }
  catch (e) { dirty = true; $('#saved').textContent = '⚠ No se guardó'; say(e.message, true); }
}
function undo() { if (!undoStack.length) return; redoStack.push(JSON.stringify(P)); restore(undoStack.pop()); }
function redo() { if (!redoStack.length) return; undoStack.push(JSON.stringify(P)); restore(redoStack.pop()); }
function restore(json) { const keep = new Map(P.seq.map(s => [s.id, s.token])); P = JSON.parse(json); P.seq.forEach(s => { if (!s.token && keep.get(s.id)) s.token = keep.get(s.id); }); if (sel && !findSel()) sel = null; changed(); }
function findSel() {
  if (!sel || !P) return null;
  const list = sel.kind === 'seg' ? P.seq : sel.kind === 'mark' ? P.marks : P.audio;
  return list.find(x => x.id === sel.id) || null;
}

// ---------- reproductor (vista previa) ----------
const VIDEOS = new Map();
function videoFor(seg) {
  if (!seg || !seg.token) return null;
  let v = VIDEOS.get(seg.token);
  if (!v) {
    v = document.createElement('video'); v.preload = 'auto'; v.playsInline = true; v.crossOrigin = 'anonymous';
    v.src = '/media/' + seg.token; $('#videos').appendChild(v); VIDEOS.set(seg.token, v);
  }
  return v;
}
const AUDIOS = new Map();
function audioFor(a) {
  const url = a.kind === 'voice' ? a.url : '/sonidos/' + a.file;
  if (!url) return null;
  let el = AUDIOS.get(a.id);
  if (!el || el.dataset.url !== url) { el = new Audio(url); el.preload = 'auto'; el.dataset.url = url; AUDIOS.set(a.id, el); }
  return el;
}
let lastNow = 0;
function setT(t, seek = true) { T = clamp(t, 0, total()); if (seek) syncMedia(false); }
function play() {
  if (!P || !P.seq.length) return;
  if (T >= total() - 0.02) T = 0;
  if (Focus) { const [fa, fb] = view(); if (T < fa || T >= fb - 0.02) T = fa + 0.001; }
  playing = true; lastNow = performance.now(); $('#bPlay').textContent = '⏸';
}
function pause() {
  playing = false; $('#bPlay').textContent = '▶';
  VIDEOS.forEach(v => v.pause()); AUDIOS.forEach(a => a.pause());
}
function syncMedia(isPlaying) {
  if (!P || !P.seq.length) return;
  const info = segAt(T); if (!info) return;
  const s = info.seg, v = videoFor(s);
  VIDEOS.forEach(x => { if (x !== v && !x.paused) x.pause(); });
  if (v) {
    const want = srcTime(info, T), rate = s.type === 'hold' ? 1 : (+s.speed || 1);
    v.muted = s.type === 'hold' || !s.srcAudio || (+s.vol === 0) || (Math.abs(rate - 1) > 0.01 && !s.slowAudio);
    v.volume = clamp(s.vol == null ? 1 : +s.vol, 0, 1);
    if (isPlaying && s.type !== 'hold') {
      if (v.playbackRate !== rate) v.playbackRate = rate;
      if (Math.abs(v.currentTime - want) > 0.35 && !v.seeking) v.currentTime = want;
      if (v.paused) v.play().catch(() => {});
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(v.currentTime - want) > 0.02 && !v.seeking) v.currentTime = want;
    }
  }
  for (const a of P.audio) {
    const el = audioFor(a); if (!el) continue;
    const A = absT(a), len = a.len || a.duration || 0;
    const inside = A != null && T >= A && T < A + Math.max(0.05, len || 9e9) - 0.02;
    el.volume = clamp(a.vol == null ? 1 : +a.vol, 0, 1);
    if (isPlaying && inside) {
      const want = (+a.in || 0) + T - A;
      if (el.paused) { el.currentTime = want; el.play().catch(() => {}); }
      else if (Math.abs(el.currentTime - want) > 0.3) el.currentTime = want;
    } else if (!el.paused) el.pause();
  }
}
function tick(now) {
  const dt = Math.min(0.1, (now - lastNow) / 1000); lastNow = now;
  if (Live.on) Live.tick(now);
  else if (playing && P) {
    const info = segAt(T), s = info && info.seg, v = videoFor(s);
    if (s && s.type !== 'hold' && v && !v.paused && v.readyState >= 3 && !v.seeking) {
      const t = info.start + (v.currentTime - s.in) / (+s.speed || 1);  // el video manda (si se traba, el tiempo espera)
      T = Math.abs(t - T) < 0.5 ? Math.max(T, t) : T + dt;
      if (v.currentTime >= s.out - 0.005) T = info.start + segDur(s) + 0.0005;
    } else if (s && s.type === 'hold') {
      T += dt;
      if (Voice.rec && Voice.growId === s.id && T > info.start + segDur(s) - 0.15) s.dur = Math.round((T - info.start + 0.15) * 1000) / 1000;  // 🗣 dura lo que hables
    }
    else if (!v) T += dt;
    if (T >= total()) { T = total(); pause(); }
    if (Focus) { const [fa, fb] = view(); if (T >= fb - 0.005) { if (loopPlay) { T = fa + 0.001; syncMedia(false); } else { T = fb - 0.001; pause(); } } }
    syncMedia(playing);
    if (!playing && Voice.rec && !Voice.stopping) Voice.stop();  // se acabó la línea de tiempo o la jugada: termina la narración
  }
  draw();
  timeUI();
  Cut.tick();
  requestAnimationFrame(tick);
}

// ---------- el escenario (lo que se ve y lo que se exporta) ----------
const stage = $('#stage'), sctx = stage.getContext('2d');
function fitRect(v, rect) {
  const [rx, ry, rw, rh] = rect, vw = v.videoWidth || 16, vh = v.videoHeight || 9, k = Math.min(rw / vw, rh / vh);
  return [rx + (rw - vw * k) / 2, ry + (rh - vh * k) / 2, vw * k, vh * k];
}
function drawVideo(ctx, s, v) {
  const L = PB.LAYOUTS[layoutOf(s)];
  if (!L.video || !v || v.readyState < 2) return;
  const rect = L.video, [rx, ry, rw, rh] = rect, z = s.zoom, k = z ? clamp(+z.s || 1, 1, 4) : 1;
  ctx.save(); ctx.beginPath(); ctx.rect(rx, ry, rw, rh); ctx.clip();
  if (k > 1.001) {  // misma cuenta que FFmpeg: ajustar al lado, recortar y volver a escalar
    const cw = rw / k, ch = rh / k;
    const x = clamp(z.cx * rw - cw / 2, 0, rw - cw), y = clamp(z.cy * rh - ch / 2, 0, rh - ch);
    ctx.translate(rx, ry); ctx.scale(k, k); ctx.translate(-x, -y); ctx.translate(-rx, -ry);
  }
  ctx.drawImage(v, ...fitRect(v, rect));
  ctx.restore();
}
function drawBase(ctx, info, v) {  // fondo: video en su lado + pizarra
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  if (!info) return;
  const s = info.seg, L = PB.LAYOUTS[layoutOf(s)];
  drawVideo(ctx, s, v);
  if (L.board) PB.drawField(ctx, L.board, L.orient, boardOf(s));
}
function draw() {
  const ctx = sctx;
  if (!P) return;
  $('#stageHint').hidden = P.seq.length > 0;
  if (Live.on) { Live.draw(ctx); return; }
  const info = P.seq.length ? segAt(T) : null;
  drawBase(ctx, info, info && videoFor(info.seg));
  const lay = info ? layoutOf(info.seg) : 'video';
  if (info && info.seg.missing) {
    ctx.fillStyle = '#ffb4ab'; ctx.font = '700 44px Segoe UI, Arial'; ctx.textAlign = 'center';
    ctx.fillText('Este video ya no está en su carpeta: ' + (info.seg.name || ''), W / 2, H / 2);
  }
  const hide = Draw.dragging ? null : null;
  PB.drawAll(ctx, marksAbs(), T, {layout: lay, selected: sel && sel.kind === 'mark' ? sel.id : null, hide, still: !playing});
  if (Draw.draft) { const st = {...Draw.draft, T0: T, dur: 9999, anim: 'none'}; PB.drawAll(ctx, [st], T, {layout: lay}); }
  drawTrans(ctx, T);
}
// Transiciones entre tramos (fundido a negro / destello blanco): medio fundido al final del anterior y medio al inicio
function transAt(t) {
  if (!P || P.seq.length < 2) return null;
  const st = starts();
  for (let i = 1; i < P.seq.length; i++) {
    const tin = P.seq[i].tin;
    if (!tin || (tin.type !== 'black' && tin.type !== 'white')) continue;
    const h = Math.min(clamp(+tin.dur || 0.6, 0.1, 3) / 2, segDur(P.seq[i]) / 2, segDur(P.seq[i - 1]) / 2), d = Math.abs(t - st[i]);
    if (d < h) return {color: tin.type === 'white' ? '#ffffff' : '#000000', a: 1 - d / h};
  }
  return null;
}
function drawTrans(ctx, t) {
  const tr = transAt(t); if (!tr) return;
  ctx.save(); ctx.globalAlpha = clamp(tr.a, 0, 1); ctx.fillStyle = tr.color; ctx.fillRect(0, 0, W, H); ctx.restore();
}

// ---------- dibujar sobre el escenario ----------
function stagePoint(e) {
  const r = stage.getBoundingClientRect();
  return [clamp((e.clientX - r.left) / r.width * W, 0, W), clamp((e.clientY - r.top) / r.height * H, 0, H)];
}
function curLayout() { if (Live.on) return Live.layout; const info = P && P.seq.length ? segAt(T) : null; return info ? layoutOf(info.seg) : 'video'; }
function defaultDur() {  // en un congelado: hasta el final de la jugada (se ve a los jugadores irse por tus rutas); en video corriendo: unos segundos
  const info = segAt(T); if (!info) return 4;
  const left = info.start + segDur(info.seg) - T;
  if (info.seg.type === 'hold') { const pl = playAt(T); return Math.max(1, (pl ? pl.end : info.start + segDur(info.seg)) - T); }
  return clamp(left, 1.5, 6);
}
let playerNo = 1;
const Draw = {
  draft: null, start: null, t0: 0, dragging: null, follow: false, group: false,
  down(e) {
    if (!P || (!P.seq.length && !Live.on)) return;
    if (e.button !== 0) return;
    const p = stagePoint(e), tool = PB.TOOLS[style.tool] || {};
    $('#textInput').hidden || Text.commit();
    if (style.tool === 'select') { if (!Live.on) this.pick(p, e); return; }
    const pane = PB.paneAt(curLayout(), p[0], p[1]);
    if (!pane) return;
    const xf = PB.paneXf(curLayout(), pane), lp = PB.toLocal(xf, ...p);
    this.xf = xf;
    if (playing && !Live.on && !Voice.rec) pause();
    stage.setPointerCapture(e.pointerId);
    this.t0 = performance.now();
    const base = {id: uid(), tool: style.tool, color: tool.field || style.color, width: tool.field ? 8 : style.width, dash: !!(tool.dash || style.dash),
      fill: style.fill, head: (style.head && (tool.path || tool.two) && !tool.field && style.tool !== 'zone') ? style.head : (tool.head || 'none'), pane};
    if (tool.dot) {
      if (style.tool === 'text') { Text.open(p, pane, null, lp); return; }
      const m = {...base, pts: [lp], size: style.tool === 'player' ? 50 : 54, label: style.tool === 'player' ? String(playerNo++) : ''};
      this.finish(m); return;
    }
    this.draft = {...base, pts: tool.path ? [lp] : [lp, lp]};
  },
  move(e) {
    const gp = stagePoint(e);
    if (this.boardDrag) { this.dragBoard(gp); return; }
    if (this.dragging) { this.drag(gp); return; }
    if (!this.draft) { this.hover(gp); return; }
    const p = PB.toLocal(this.xf, ...gp);
    const tool = PB.TOOLS[this.draft.tool];
    if (tool.path) { const last = this.draft.pts[this.draft.pts.length - 1]; if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 3) this.draft.pts.push(p); }
    else {
      let q = p;
      if (e.shiftKey) {
        const [a] = this.draft.pts;
        if (tool.box) { const d = Math.max(Math.abs(p[0] - a[0]), Math.abs(p[1] - a[1])); q = [a[0] + Math.sign(p[0] - a[0]) * d, a[1] + Math.sign(p[1] - a[1]) * d]; }
        else { const ang = Math.round(Math.atan2(p[1] - a[1], p[0] - a[0]) / (Math.PI / 12)) * (Math.PI / 12), L = Math.hypot(p[0] - a[0], p[1] - a[1]); q = [a[0] + Math.cos(ang) * L, a[1] + Math.sin(ang) * L]; }
      }
      this.draft.pts[1] = q;
    }
  },
  hover(gp) {
    let c = '';
    if (style.tool === 'select' && P && P.seq.length && !Live.on) {
      if (this.hitAt(gp)) c = 'moving';
      else {
        const lay = curLayout(), L = PB.LAYOUTS[lay];
        if (L.board && PB.paneAt(lay, ...gp) === 'board') {
          const w = PB.fieldHit(L.board, L.orient, boardOf(segAt(T).seg), ...gp);
          c = w === 'field' ? 'grab' : L.orient === 'v' ? 'resizeV' : 'resizeH';
        }
      }
    }
    ['moving', 'grab', 'resizeV', 'resizeH'].forEach(k => stage.classList.toggle(k, k === c));
  },
  dragBoard(p) {
    const d = this.boardDrag, b0 = d.b0, f = PB.fieldMap(d.L.board, d.L.orient, b0), k = 1 / f.ppy * f.dir;
    const dx = p[0] - d.p0[0], dy = p[1] - d.p0[1];
    if (Math.hypot(dx, dy) > 3) d.moved = true;
    if (!d.moved) return;
    const b = {...b0}, v = d.L.orient === 'v';
    if (d.what === 'togo') {
      const t = Math.round((b0.goal ? 100 - b0.los : b0.togo || 10) + (v ? -dy : dx) * k);
      b.goal = false; b.togo = clamp(t, 1, 100 - b.los);
      if (b.los + b.togo >= 100) { b.goal = true; }
    } else {
      // el campo: se agarra y se corre (la línea de golpeo se queda en su lugar de la pantalla, el campo pasa debajo)
      const delta = d.what === 'field' && !f.whole ? (v ? dy : -dx) * k : (v ? -dy : dx) * k;
      b.los = clamp(Math.round(b0.los + delta), 1, 99);
      if (!b.goal) b.togo = clamp(b.togo == null ? 10 : b.togo, b.togo === 0 ? 0 : 1, 100 - b.los);
    }
    d.s.board = b;
    if (sideTab === 'board') { const t = $('#bLosT'); if (t) t.textContent = yardText(b.los); }
    $('#saved').textContent = `${yardText(b.los)} · ${b.goal ? 'y gol' : b.togo ? b.togo + ' por avanzar' : ''}`;
  },
  up() {
    if (this.boardDrag) { const d = this.boardDrag; this.boardDrag = null; if (d.moved) { changed(); renderSide(); } else undoStack.pop(); return; }
    if (this.dragging) { const d = this.dragging; this.dragging = null; if (d.moved) changed(); else undoStack.pop(); return; }
    const d = this.draft; this.draft = null;
    if (!d) return;
    const tool = PB.TOOLS[d.tool];
    const b = PB.bounds(d);
    if (Math.max(b.w, b.h) < 10) return;  // un clic sin arrastrar: no es un trazo
    if (tool.path) d.pts = PB.simplify(d.pts);
    d.animDur = clamp((performance.now() - this.t0) / 1000, 0.25, 2.5);
    this.finish(d);
  },
  finish(m) {
    const tool = PB.TOOLS[m.tool];
    m.anim = tool.dot ? 'pop' : style.anim;
    if (!m.animDur) m.animDur = tool.dot ? 0.3 : 0.6;
    if (Live.on) { Live.addMark(m); return; }
    m.dur = defaultDur();
    const at = Voice.rec && playing ? Math.max(0, T - (m.animDur || 0)) : T;  // narrando: el trazo empieza cuando lo empezaste a dibujar
    if (Voice.rec && Voice.growId && segAt(T).seg.type === 'hold') Voice.marks.push(m.id);  // se reajustan al final de la jugada al terminar
    edit(() => { anchor(m, at); P.marks.push(m); });
    sel = {kind: 'mark', id: m.id}; renderSide();
  },
  hitAt(p) {
    if (!P) return null;
    const lay = curLayout(), all = marksAbs();
    for (let i = all.length - 1; i >= 0; i--) {
      const m = all[i];
      if (m.pane && !PB.LAYOUTS[lay][m.pane]) continue;
      if (PB.hit(m, p[0], p[1], T, lay)) return m;
    }
    return null;
  },
  pick(p, e) {
    const m = this.hitAt(p);
    if (!m) {
      const lay = curLayout(), L = PB.LAYOUTS[lay];
      if (L.board && PB.paneAt(lay, ...p) === 'board') {
        const s = segAt(T).seg, b0 = boardOf(s);
        snapshot();
        this.boardDrag = {what: PB.fieldHit(L.board, L.orient, b0, ...p), p0: p, b0, s, L, moved: false};
        stage.setPointerCapture(e.pointerId);
        return;
      }
      sel = null; renderAll(); return;
    }
    sel = {kind: 'mark', id: m.id}; setSideTab('sel');
    const orig = P.marks.find(x => x.id === m.id);
    snapshot();
    const group = this.group && orig.grp ? P.marks.filter(x => x.grp === orig.grp) : [orig];
    this.dragging = {p0: p, k: (PB.paneXf(curLayout(), orig.pane) || {k: 1}).k, items: group.map(x => ({m: x, pts: x.pts.map(q => [...q]), keys: (x.keys || []).map(k => [...k])})), T0: m.T0, moved: false};
    stage.setPointerCapture(e.pointerId);
    renderAll();
  },
  drag(p) {
    const d = this.dragging, dx = (p[0] - d.p0[0]) / d.k, dy = (p[1] - d.p0[1]) / d.k;
    if (Math.hypot(dx, dy) > 2) d.moved = true;
    for (const it of d.items) {
      if (this.follow) {  // 📍 seguir al jugador: arrastrar pone un punto de seguimiento en este momento
        const t = Math.round((T - d.T0) * 30) / 30, base = PB.offset({keys: it.keys}, t);
        const keys = it.keys.filter(k => Math.abs(k[0] - t) > 1 / 60);
        keys.push([t, Math.round(base[0] + dx), Math.round(base[1] + dy)]); keys.sort((a, b) => a[0] - b[0]);
        it.m.keys = keys;
      } else it.m.pts = it.pts.map(([x, y]) => [Math.round((x + dx) * 10) / 10, Math.round((y + dy) * 10) / 10]);
    }
  },
};
stage.addEventListener('pointerdown', e => Draw.down(e));
stage.addEventListener('pointermove', e => Draw.move(e));
stage.addEventListener('pointerup', () => Draw.up());
stage.addEventListener('pointercancel', () => { Draw.draft = null; Draw.dragging = null; });
stage.addEventListener('dblclick', e => {
  if (style.tool !== 'select' || Live.on) return;
  const m = Draw.hitAt(stagePoint(e));
  if (m && m.tool === 'text') { const xf = PB.paneXf(curLayout(), m.pane); Text.open([xf.x + m.pts[0][0] * xf.k, xf.y + m.pts[0][1] * xf.k], m.pane, P.marks.find(x => x.id === m.id), m.pts[0]); }
});

// texto: se escribe directo sobre el video
const Text = {
  pos: null, pane: null, editing: null,
  open(p, pane, editing = null, local = p) {
    this.pos = local; this.pane = pane; this.editing = editing;
    const ta = $('#textInput'), r = stage.getBoundingClientRect(), wr = $('#stageWrap').getBoundingClientRect();
    ta.style.left = (r.left - wr.left + p[0] / W * r.width) + 'px'; ta.style.top = (r.top - wr.top + p[1] / H * r.height) + 'px';
    ta.style.fontSize = Math.max(14, 46 / W * r.width) + 'px'; ta.style.color = style.color;
    ta.value = editing ? editing.text : ''; ta.hidden = false; ta.rows = Math.max(1, ta.value.split('\n').length);
    setTimeout(() => ta.focus(), 0);
  },
  commit() {
    const ta = $('#textInput'), text = ta.value.trim(); ta.hidden = true;
    if (this.editing) { const m = this.editing; this.editing = null; if (text && text !== m.text) edit(() => { m.text = text; }); return; }
    if (!text) return;
    Draw.finish({id: uid(), tool: 'text', pts: [this.pos], color: style.color, width: 6, fill: style.fill !== false ? true : false, text, size: 46, head: 'none', pane: this.pane});
  },
};
$('#textInput').addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); Text.commit(); }
  else if (e.key === 'Escape') { e.preventDefault(); Text.editing = null; $('#textInput').hidden = true; }
});
$('#textInput').addEventListener('input', e => { e.target.rows = Math.max(1, e.target.value.split('\n').length); });

// barra de herramientas
function renderTools() {
  $('#tgrid').innerHTML = Object.entries(PB.TOOLS).map(([k, t]) => `<button type="button" data-tool="${k}" class="${style.tool === k ? 'on' : ''}" title="${esc(t.name)} (${t.key})">${t.icon}<small>${t.key}</small></button>`).join('');
  $('#colors').innerHTML = COLORS.map(c => `<button type="button" data-color="${c}" class="${style.color === c ? 'on' : ''}" style="background:${c}" title="${c}"></button>`).join('') + `<input type="color" id="cPick" value="${style.color}" title="Otro color">`;
  $('#sizes').innerHTML = SIZES.map(([w, n]) => `<button type="button" data-w="${w}" class="${style.width === w ? 'on' : ''}" title="${n}">${n}</button>`).join('');
  $('#oDash').classList.toggle('on', style.dash); $('#oFill').classList.toggle('on', style.fill);
  const t = PB.TOOLS[style.tool] || {};
  $('#tName').textContent = `${t.icon || ''} ${t.name || ''}`;
  const hd = style.head || '';
  $('#oHead').textContent = {'': '➜ Punta: normal', arrow: '➜ Punta: flecha', block: '⊥ Punta: bloqueo', none: '— Sin punta'}[hd];
  $('#oHead').classList.toggle('on', !!hd);
  $('#oAnim').classList.toggle('on', style.anim === 'draw'); $('#oAnim').textContent = style.anim === 'draw' ? '✍ Se dibuja' : '⚡ Aparece';
  stage.classList.toggle('drawing', style.tool !== 'select');
}
function setStyle(key, value) {
  style[key] = value;
  const m = sel && sel.kind === 'mark' ? findSel() : null;  // si hay un trazo elegido, se le aplica
  if (m && ['color', 'width', 'dash', 'fill'].includes(key) && !(PB.TOOLS[m.tool] || {}).field) edit(() => { m[key] = value; });
  renderTools();
}
$('#tools').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.tool) { style.tool = b.dataset.tool; renderTools(); }
  else if (b.dataset.color) setStyle('color', b.dataset.color);
  else if (b.dataset.w) setStyle('width', +b.dataset.w);
});
$('#tools').addEventListener('input', e => { if (e.target.id === 'cPick') { style.color = e.target.value; const m = sel && sel.kind === 'mark' ? findSel() : null; if (m) { m.color = e.target.value; changed(); } } });
$('#oDash').addEventListener('click', () => setStyle('dash', !style.dash));
$('#oFill').addEventListener('click', () => setStyle('fill', !style.fill));
$('#oHead').addEventListener('click', () => {
  const order = ['', 'arrow', 'block', 'none'], next = order[(order.indexOf(style.head || '') + 1) % order.length];
  style.head = next || null;
  const m = sel && sel.kind === 'mark' ? findSel() : null, tl = m && PB.TOOLS[m.tool];
  if (m && tl && (tl.path || tl.two) && !tl.field && m.tool !== 'zone') edit(() => { m.head = next || tl.head || 'none'; });
  renderTools();
});
$('#oAnim').addEventListener('click', () => { style.anim = style.anim === 'draw' ? 'pop' : 'draw'; renderTools(); });
$('#bUndo').addEventListener('click', undo);
$('#bRedo').addEventListener('click', redo);
$('#bClearNow').addEventListener('click', async () => {
  if (Live.on) { Live.clear(); return; }
  const vis = marksAbs().filter(m => T >= m.T0 && T < m.T0 + m.dur);
  if (!vis.length) { say('No hay dibujos en pantalla en este momento.'); return; }
  const how = await dialog({title: `🧹 ${vis.length} dibujo(s) en pantalla`, body: '«Terminarlos aquí»: siguen saliendo antes de este momento y desaparecen aquí.\n«Borrarlos»: se quitan por completo (también de antes).', buttons: [{label: 'Cancelar', cls: 'secondary', value: null}, {label: '🗑 Borrarlos', cls: 'danger', value: 'del'}, {label: '⏹ Terminarlos aquí', value: 'end'}]});
  if (!how) return;
  const ids = new Set(vis.map(v => v.id));
  if (how === 'del') { edit(() => { P.marks = P.marks.filter(m => !ids.has(m.id)); }); say(`🗑 ${vis.length} dibujo(s) borrados.`); return; }
  edit(() => { for (const v of vis) { const m = P.marks.find(x => x.id === v.id); m.dur = Math.max(0.2, T - v.T0); } });
  say(`🧹 ${vis.length} dibujo(s) terminan aquí (siguen antes de este momento).`);
});

// ---------- línea de tiempo ----------
let pxs = 0, pxsAuto = true;
// ---------- jugadas: cada video o fragmento que agregas es una jugada (con sus congelados, divisiones, etc.) ----------
let Focus = null, loopPlay = false;   // Focus = la jugada que se está editando (su grp); null = ver todo
function plays() {
  const st = starts(), out = [];
  P.seq.forEach((s, i) => {
    const key = s.grp || s.id, last = out[out.length - 1];
    if (last && last.grp === key) { last.i1 = i; last.end = st[i] + segDur(s); return; }
    out.push({grp: key, i0: i, i1: i, start: st[i], end: st[i] + segDur(s), lib: !!s.lib, name: s.name});
  });
  let n = 0;
  out.forEach(p => { if (!p.lib) p.n = ++n; p.title = (P.playNames && P.playNames[p.grp]) || ''; });
  return out;
}
function playAt(t) { const ps = plays(); return ps.find(p => t >= p.start - 1e-6 && t < p.end - 1e-6) || ps[ps.length - 1] || null; }
function playLabel(p) { return p.lib ? '🎬 ' + (p.title || p.name) : `J${p.n}` + (p.title ? ' · ' + p.title : ''); }
function view() {  // [vA, vB]: lo que muestra la línea de tiempo
  if (Focus) { const p = plays().find(x => x.grp === Focus); if (p) return [p.start, p.end, p]; Focus = null; }
  return [0, total(), null];
}
function setFocus(grp, seekStart = true) {
  Focus = grp; pxsAuto = true; Range.clear && (Range.a = Range.b = 0);
  const [a] = view();
  if (seekStart) { pause(); setT(a + 0.001); }
  renderAll();
}
function renderPlays() {
  const bar = $('#playsBar'); if (!P) { bar.innerHTML = ''; return; }
  const ps = plays(), cur = Focus ? ps.find(p => p.grp === Focus) : null;
  bar.innerHTML = `<span class="lbl">🏈 Jugadas</span>
    <button type="button" class="secondary ${Focus ? '' : 'on'}" id="pAll" title="Ver toda la línea de tiempo">Ver todo</button>
    <button type="button" class="secondary" id="pPrev" title="Jugada anterior (RePág)" ${ps.length ? '' : 'disabled'}>◀</button>
    ${ps.map(p => `<button type="button" class="chip ${p.lib ? 'lib' : ''} ${Focus === p.grp ? 'on' : ''}" data-play="${esc(p.grp)}" title="${esc(playLabel(p))} · ${fmt(p.end - p.start)} (doble clic: ponerle nombre)">${esc(playLabel(p))}<small>${fmt(p.end - p.start, 0)}</small></button>`).join('')}
    <button type="button" class="secondary" id="pNext" title="Jugada siguiente (AvPág)" ${ps.length ? '' : 'disabled'}>▶</button>
    <button type="button" class="secondary ${loopPlay ? 'on' : ''}" id="pLoop" title="Repetir la jugada en bucle al reproducir">🔁 Repetir</button>
    ${cur ? `<button type="button" class="secondary" id="pRename" title="Ponerle nombre a esta jugada">✏️ Nombre</button><span class="focus">Editando ${esc(playLabel(cur))}: el tiempo cuenta desde su inicio</span>` : ''}`;
}
$('#playsBar').addEventListener('click', e => {
  const c = e.target.closest('[data-play]'), id = e.target.closest('button') && e.target.closest('button').id;
  if (c) { setFocus(c.dataset.play); return; }
  if (id === 'pAll') { Focus = null; pxsAuto = true; renderAll(); }
  else if (id === 'pPrev' || id === 'pNext') stepPlay(id === 'pNext' ? 1 : -1);
  else if (id === 'pLoop') { loopPlay = !loopPlay; renderPlays(); }
  else if (id === 'pRename') namePlay(Focus);
});
$('#playsBar').addEventListener('dblclick', e => { const c = e.target.closest('[data-play]'); if (c) namePlay(c.dataset.play); });
function stepPlay(dir) {
  const ps = plays(); if (!ps.length) return;
  const cur = Focus ? ps.findIndex(p => p.grp === Focus) : ps.indexOf(playAt(T));
  const next = ps[clamp((cur < 0 ? 0 : cur) + dir, 0, ps.length - 1)];
  setFocus(next.grp);
}
async function namePlay(grp) {
  const p = plays().find(x => x.grp === grp); if (!p) return;
  const name = await prompt2('✏️ Nombre de la jugada', `${playLabel(p)} · ${fmt(p.end - p.start)}\nEj.: «3ra y 5, pase a Metcalf» o «Blitz por el lado débil».`, p.title || '');
  if (name === null) return;
  edit(() => { P.playNames = P.playNames || {}; if (name.trim()) P.playNames[grp] = name.trim().slice(0, 60); else delete P.playNames[grp]; });
}
const tX = t => (t - view()[0]) * pxs;   // de tiempo a píxel en la línea de tiempo
const xT = x => view()[0] + x / pxs;     // de píxel a tiempo
function timeUI() {
  if (!P) return;
  const [a, b, p] = view();
  $('#tTime').textContent = p ? `${fmt(T - a)} / ${fmt(b - a)}` : `${fmt(T)} / ${fmt(total())}`;
  $('#tTime').title = p ? `${playLabel(p)} · en el video final: ${fmt(T)} de ${fmt(total())}` : '';
  $('#tlHead').style.left = tX(T) + 'px';
  $('#tlHead').hidden = p && (T < a - 0.01 || T > b + 0.01);
  if (playing || Live.on) {  // que la aguja no se salga de la vista
    const sc = $('#tlScroll'), x = tX(T);
    if (x < sc.scrollLeft || x > sc.scrollLeft + sc.clientWidth - 40) sc.scrollLeft = Math.max(0, x - 80);
  }
}
function renderTimeline() {
  if (!P) return;
  renderPlays();
  const [vA, vB] = view();
  const sc = $('#tlScroll'), dur = Math.max(0.5, vB - vA);
  if (pxsAuto || !pxs) pxs = Math.max(2, (sc.clientWidth - 30) / dur);
  const width = Math.max(sc.clientWidth, dur * pxs + 60);
  $('#tlInner').style.width = width + 'px';
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  const step = steps.find(s => s * pxs >= 70) || 600;
  let html = '';
  for (let t = 0; t <= dur + step; t += step) html += `<i style="left:${t * pxs}px"></i><span style="left:${t * pxs}px">${fmt(t, step < 1 ? 1 : 0)}</span>`;
  $('#tlRuler').innerHTML = html;
  const inView = (a, b) => b > vA + 0.001 && a < vB - 0.001;
  const st = starts();
  $('#tlVideo').innerHTML = P.seq.map((s, i) => {
    const d = segDur(s); if (!inView(st[i], st[i] + d)) return '';
    const slow = s.type !== 'hold' && Math.abs((+s.speed || 1) - 1) > 0.01;
    const badges = (s.type === 'hold' ? '❄ ' : '') + (slow ? `🐢${(+s.speed).toFixed(2).replace(/0$/, '')}× ` : '') + (layoutOf(s) !== 'video' ? '🏈 ' : '') + (s.zoom && s.zoom.s > 1.001 ? '🔍 ' : '') + (s.tin && s.tin.type ? '🎞 ' : '');
    const name = s.type === 'hold' ? `Congelado ${d.toFixed(1)} s` : (s.lib ? '🎬 ' : '') + (s.name || 'Video');
    return `<div class="blk ${s.type === 'hold' ? 'hold' : ''} ${slow ? 'slow' : ''} ${s.missing ? 'miss' : ''} ${sel && sel.kind === 'seg' && sel.id === s.id ? 'sel' : ''}" data-seg="${s.id}" style="left:${tX(st[i])}px;width:${Math.max(6, d * pxs - 2)}px" title="${esc(name)} · ${fmt(d)}"><span class="grip l" data-grip="l"></span>${badges}${esc(name)}<span class="grip r" data-grip="r"></span></div>`;
  }).join('');
  const lanes = [], ms = marksAbs().filter(m => inView(m.T0, m.T0 + m.dur)).sort((a, b) => a.T0 - b.T0);
  $('#tlMarks').innerHTML = ms.map(m => {
    let lane = lanes.findIndex(end => end <= m.T0 + 0.01); if (lane < 0) { lane = lanes.length; lanes.push(0); } lanes[lane] = m.T0 + m.dur;
    const tool = PB.TOOLS[m.tool] || {}, light = PB.light(m.color || '#fff');
    const label = m.tool === 'text' ? m.text : m.tool === 'player' ? (m.label || '') : tool.name;
    return `<div class="mbar ${sel && sel.kind === 'mark' && sel.id === m.id ? 'sel' : ''}" data-mark="${m.id}" style="left:${tX(m.T0)}px;width:${Math.max(8, m.dur * pxs)}px;top:${3 + lane * 22}px;background:${m.color};color:${light ? '#111' : '#fff'}" title="${esc(tool.name)}${label && label !== tool.name ? ' «' + esc(label) + '»' : ''} · ${fmt(m.T0)} → ${fmt(m.T0 + m.dur)} (clic para elegirlo; Supr lo borra)">${tool.icon || ''} ${esc(label || '')}${m.keys && m.keys.length ? ' 📍' : ''}<span class="grip" data-grip="r"></span></div>`;
  }).join('');
  $('#tlAudio').innerHTML = P.audio.map(a => {
    const A = absT(a); if (A == null) return '';
    const len = a.len || a.duration || 1;
    if (!inView(A, A + len)) return '';
    return `<div class="abar ${a.kind === 'sfx' ? 'sfx' : ''} ${sel && sel.kind === 'audio' && sel.id === a.id ? 'sel' : ''}" data-audio="${a.id}" style="left:${tX(A)}px;width:${Math.max(8, len * pxs)}px" title="${esc(a.name || '')} · ${fmt(A)}">${a.kind === 'voice' ? '🎙' : '🔊'} ${esc(a.name || '')}</div>`;
  }).join('');
  Range.draw();
  timeUI();
}
const Range = {
  a: 0, b: 0,
  on() { return this.b - this.a >= 0.05; },
  set(a, b) { this.a = a; this.b = b; this.draw(); },
  clear() { this.a = this.b = 0; this.draw(); renderSide(); },
  draw() { const el = $('#tlRange'); el.hidden = !this.on(); el.style.left = tX(this.a) + 'px'; el.style.width = (this.b - this.a) * pxs + 'px'; },
  async remove() {
    if (!this.on()) return;
    const a = this.a, b = Math.min(this.b, total());
    const st = starts();
    const doomed = new Set();
    snapshot();
    splitAt(b); splitAt(a);
    const st2 = starts();
    P.seq.forEach((sg, i) => { const s0 = st2[i], s1 = s0 + segDur(sg); if (s0 >= a - 0.01 && s1 <= b + 0.01) doomed.add(sg.id); });
    const lostM = P.marks.filter(m => doomed.has(m.seg)).length, lostA = P.audio.filter(x => doomed.has(x.seg)).length;
    if (!doomed.size) { undoStack.pop(); restore(undoStack.length ? undoStack[undoStack.length - 1] : JSON.stringify(P)); return; }
    if (lostM || lostA) {
      const ok = await ask('¿Quitar este pedazo?', `De ${fmt(a)} a ${fmt(b)} (${fmt(b - a)}).\nSe quitan también: ${lostM ? lostM + ' dibujo(s)' : ''}${lostM && lostA ? ' y ' : ''}${lostA ? lostA + ' audio(s)' : ''} que empiezan dentro.\nTus archivos de video no se tocan. Puedes deshacerlo con ↶.`, '🗑 Quitar', 'Cancelar', true);
      if (!ok) { restore(undoStack.pop()); return; }
    }
    P.seq = P.seq.filter(sg => !doomed.has(sg.id));
    P.marks = P.marks.filter(m => !doomed.has(m.seg)); P.audio = P.audio.filter(x => !doomed.has(x.seg));
    void st;
    this.a = this.b = 0; sel = null; changed(); setT(Math.min(a, total()));
    say(`✂ Pedazo quitado (${fmt(b - a)}). ↶ Deshacer lo regresa.`);
  },
};
const TL = {
  drag: null,
  down(e) {
    if (!P || Live.on) return;
    const [vA, vB] = view();
    const x = e.clientX - $('#tlInner').getBoundingClientRect().left, t = clamp(xT(x), vA, vB);
    const blk = e.target.closest('[data-seg],[data-mark],[data-audio]'), grip = e.target.dataset.grip;
    if (e.shiftKey && (!blk || e.target.closest('#tlRuler'))) {  // Shift + arrastrar: elegir un pedazo para quitarlo
      pause(); Range.set(t, t); this.drag = {kind: 'range', a: t}; $('#tlScroll').setPointerCapture(e.pointerId); return;
    }
    if (!blk) { pause(); if (Range.on()) Range.clear(); setT(t); this.drag = {kind: 'scrub'}; $('#tlScroll').setPointerCapture(e.pointerId); return; }
    if (blk.dataset.seg) {
      const s = P.seq.find(x => x.id === blk.dataset.seg);
      sel = {kind: 'seg', id: s.id}; setSideTab('sel');
      if (grip) { snapshot(); this.drag = {kind: 'segGrip', s, side: grip, x0: x, orig: {...s}, moved: false}; }
      else { pause(); setT(t); this.drag = {kind: 'scrub'}; }
    } else if (blk.dataset.mark) {
      const m = P.marks.find(z => z.id === blk.dataset.mark);
      sel = {kind: 'mark', id: m.id}; setSideTab('sel'); snapshot();
      this.drag = {kind: grip ? 'markDur' : 'markMove', m, x0: x, T0: absT(m), dur: m.dur, moved: false};
      if (!grip) { pause(); setT(absT(m) + 0.01); }
    } else {
      const a = P.audio.find(z => z.id === blk.dataset.audio);
      sel = {kind: 'audio', id: a.id}; setSideTab('sel'); snapshot();
      this.drag = {kind: 'audioMove', a, x0: x, T0: absT(a), moved: false};
    }
    $('#tlScroll').setPointerCapture(e.pointerId);
    renderAll();
  },
  move(e) {
    const d = this.drag; if (!d) return;
    const x = e.clientX - $('#tlInner').getBoundingClientRect().left, dt = (x - (d.x0 || 0)) / pxs;
    const [vA, vB] = view();
    if (d.kind === 'scrub') { setT(clamp(xT(x), vA, vB)); return; }
    if (d.kind === 'range') { const t = clamp(xT(x), vA, vB); Range.set(Math.min(d.a, t), Math.max(d.a, t)); setT(t); return; }
    if (Math.abs(x - d.x0) > 2) d.moved = true;
    if (!d.moved) return;
    if (d.kind === 'segGrip') {
      const s = d.s, o = d.orig;
      if (s.type === 'hold') { if (d.side === 'r') s.dur = Math.round(clamp(o.dur + dt, 0.2, 120) * 10) / 10; }
      else if (d.side === 'l') s.in = Math.round(clamp(o.in + dt * o.speed, 0, o.out - 0.1) * 100) / 100;
      else s.out = Math.round(clamp(o.out + dt * o.speed, o.in + 0.1, o.srcDur || 1e9) * 100) / 100;
      if (s.type !== 'hold') { const st0 = segStart(s.id); setT(d.side === 'l' ? st0 + 0.001 : st0 + segDur(s) - 0.02); }  // ves el cuadro donde queda el corte
      pxsAuto = false; renderTimeline();
    } else if (d.kind === 'markMove') { anchor(d.m, Math.max(0, d.T0 + dt)); setT(absT(d.m) + 0.01); renderTimeline(); }
    else if (d.kind === 'markDur') { d.m.dur = Math.round(Math.max(0.2, d.dur + dt) * 100) / 100; renderTimeline(); }
    else if (d.kind === 'audioMove') { anchor(d.a, Math.max(0, d.T0 + dt)); renderTimeline(); }
  },
  up() {
    const d = this.drag; this.drag = null; if (!d || d.kind === 'scrub') return;
    if (d.kind === 'range') { if (Range.b - Range.a < 0.05) Range.clear(); else { setSideTab('sel'); say('Pedazo elegido: «🗑 Quitar este pedazo» (o Supr) lo quita.'); } return; }
    if (d.moved) { changed(); renderSide(); if (d.kind === 'segGrip' && d.s.type !== 'hold') say(d.side === 'l' ? `✂ Quitaste el inicio: ahora empieza en ${fmt(d.s.in)} del video original.` : `✂ Quitaste el final: ahora termina en ${fmt(d.s.out)} del video original.`); }
    else undoStack.pop();
  },
};
$('#tlScroll').addEventListener('pointerdown', e => TL.down(e));
$('#tlScroll').addEventListener('pointermove', e => TL.move(e));
$('#tlScroll').addEventListener('pointerup', () => TL.up());
$('#zIn').addEventListener('click', () => { pxsAuto = false; pxs = Math.min(400, pxs * 1.6); renderTimeline(); });
$('#zOut').addEventListener('click', () => { pxs = pxs / 1.6; const [za, zb] = view(), fit = ($('#tlScroll').clientWidth - 30) / Math.max(0.5, zb - za); if (pxs <= fit) { pxs = fit; pxsAuto = true; } renderTimeline(); });
window.addEventListener('resize', () => renderTimeline());

// ---------- tramos: agregar, congelar, dividir, cámara lenta ----------
function newClip(c) {
  return {id: uid(), grp: uid(), type: 'clip', path: c.path, name: c.name, token: c.token, playable: c.playable, srcAudio: c.audio, w: c.w, h: c.h, fps: c.fps,
    srcDur: c.duration, in: 0, out: c.duration, speed: 1, vol: 1, zoom: null, layout: 'video'};
}
async function addVideos() {
  if (!P) return;
  let res;
  try { res = await api('/api/pick', {kind: 'video'}); } catch (e) { say(e.message, true); return; }
  const items = res.items || [];
  if (!items.length) return;
  const errs = items.filter(i => !i.ok).map(i => i.error);
  const good = items.filter(i => i.ok);
  if (!good.length) { say(errs.join(' · '), true, 7000); return; }
  if (good.length === 1 && good[0].clip.duration > 180) {  // un partido o resumen largo: lo normal es sacar jugadas de él
    const c = good[0].clip;
    const how = await dialog({title: '¿Qué hago con este video?', body: `«${c.name}» dura ${fmt(c.duration, 0)}.\n\nLo más cómodo: ábrelo en ✂ Cortar, marca solo las jugadas que vas a analizar y cada una queda como su propia jugada (con su propio tiempo).`,
      buttons: [{label: 'Cancelar', cls: 'secondary', value: null}, {label: 'Ponerlo completo', cls: 'secondary', value: 'whole'}, {label: '✂ Sacar jugadas de él', value: 'cut'}]});
    if (!how) return;
    if (how === 'cut') {
      if (good[0].job) { say('⏳ Preparando el video (solo la primera vez)…', false, 120000); for (;;) { await new Promise(r => setTimeout(r, 800)); const j = (await api('/api/job/' + good[0].job)).job; if (j.status === 'done') { c.token = j.clip.token; break; } if (j.status === 'error') { say(j.error, true); return; } } say(''); }
      Cut.open(c); return;
    }
  }
  let where = 'end';
  if (P.seq.length) {
    where = await dialog({title: '¿Dónde lo pongo?', body: good.length > 1 ? `${good.length} videos, en el orden en que los elegiste.` : good[0].clip.name,
      buttons: [{label: 'Cancelar', cls: 'secondary', value: null}, {label: '⏮ Al inicio (intro)', cls: 'secondary', value: 'start'},
        {label: '⤵ Después de la jugada actual', cls: 'secondary', value: 'here'}, {label: 'Al final (outro) ⏭', value: 'end'}]});
    if (!where) return;
  }
  const segs = good.map(i => newClip(i.clip));
  edit(() => {
    if (where === 'start') P.seq.unshift(...segs);
    else if (where === 'here') { const pl = playAt(T); P.seq.splice(pl ? pl.i1 + 1 : P.seq.length, 0, ...segs); }
    else P.seq.push(...segs);
  });
  pxsAuto = true;
  if (P.seq.length === segs.length) { setT(0); sel = {kind: 'seg', id: segs[0].id}; }
  good.filter(i => i.job).forEach(i => waitProxy(i.job, i.clip.path));
  if (errs.length) say(errs.join(' · '), true, 7000);
  renderAll();
}
async function waitProxy(job, path) {
  say('⏳ Preparando el video para verlo aquí (solo la primera vez)…', false, 60000);
  for (;;) {
    await new Promise(r => setTimeout(r, 800));
    let j; try { j = (await api('/api/job/' + job)).job; } catch (_) { return; }
    if (j.status === 'running') { $('#saved').textContent = `⏳ ${Math.round(j.progress * 100)} %`; continue; }
    if (j.status === 'done') { P.seq.forEach(s => { if (s.path === path) { s.token = j.clip.token; delete s.needs_proxy; } }); say('✅ Video listo.'); renderAll(); $('#saved').textContent = dirty ? 'Sin guardar…' : '✓ Guardado'; }
    else say(j.error || 'No se pudo preparar el video.', true, 8000);
    return;
  }
}
function splitAt(t) {  // corta el tramo en t; regresa el tramo de la derecha
  const info = segAt(t); if (!info) return null;
  const s = info.seg, L = t - info.start;
  if (L < 0.05 || L > segDur(s) - 0.05) return null;
  const s2 = {...JSON.parse(JSON.stringify(s)), id: uid()};
  if (s.type === 'hold') { s2.dur = Math.round((s.dur - L) * 100) / 100; s.dur = Math.round(L * 100) / 100; }
  else { const cut = Math.round((s.in + L * s.speed) * 1000) / 1000; s2.in = cut; s.out = cut; }
  s2.token = s.token;
  P.seq.splice(info.i + 1, 0, s2);
  for (const it of [...P.marks, ...P.audio]) if (it.seg === s.id && it.at >= L - 1e-6) { it.seg = s2.id; it.at -= L; }
  return s2;
}
function freezeAt(t, dur = 3) {
  const info = segAt(t); if (!info) return;
  if (info.seg.type === 'hold') { say('Ya está congelado aquí: alarga el congelado en la línea de tiempo.'); return; }
  edit(() => {
    let at = srcTime(info, t), index = info.i + 1;
    const L = t - info.start;
    if (L < 0.05) { index = info.i; at = info.seg.in; }
    else if (L > segDur(info.seg) - 0.05) { at = info.seg.out - 0.02; }
    else splitAt(t);
    const s = info.seg;
    const hold = {id: uid(), grp: s.grp, type: 'hold', path: s.path, name: s.name, token: s.token, playable: s.playable, w: s.w, h: s.h, fps: s.fps, srcDur: s.srcDur,
      at: Math.round(at * 1000) / 1000, dur, zoom: s.zoom ? {...s.zoom} : null, layout: s.layout || 'video', board: s.board ? {...s.board} : undefined};
    P.seq.splice(index, 0, hold);
    sel = {kind: 'seg', id: hold.id};
  });
  setT(segStart(sel.id) + 0.01);
  say('❄ Congelado de 3 s: dibuja y explica. Alárgalo jalando su orilla en la línea de tiempo.');
}
$('#bAdd').addEventListener('click', addVideos);
$('#bFreeze').addEventListener('click', () => { pause(); freezeAt(T); });
$('#bSplit').addEventListener('click', () => { pause(); let ok = false; edit(() => { ok = !!splitAt(T); }); if (!ok) { undoStack.pop(); say('Pon la aguja dentro de un tramo (no en su orilla).'); } });
$('#bPlay').addEventListener('click', () => (playing ? pause() : play()));
const stepBy = dt => { if (!P || !P.seq.length) return; pause(); setT(T + dt); };
$('#bFrameB').addEventListener('click', () => stepBy(-1 / (P.fps || 30)));
$('#bFrameF').addEventListener('click', () => stepBy(1 / (P.fps || 30)));
$('#bBack5').addEventListener('click', () => stepBy(-5));
$('#bFwd5').addEventListener('click', () => stepBy(5));

// bordes que se jalan: ancho del panel derecho y alto de la línea de tiempo (se recuerdan)
const Layout = {
  load() { let v = {}; try { v = JSON.parse(localStorage.getItem('ecpb.layout') || '{}') || {}; } catch (_) {} this.apply(v.side, v.tl); },
  apply(side, tl) {
    const ed = $('#editor'), maxSide = Math.max(260, Math.min(760, window.innerWidth * 0.55)), maxTl = Math.max(140, window.innerHeight * 0.6);
    if (side) ed.style.setProperty('--side', clamp(side, 240, maxSide) + 'px');
    if (tl) ed.style.setProperty('--tl', clamp(tl, 120, maxTl) + 'px');
  },
  save() { try { const ed = getComputedStyle($('#editor')); localStorage.setItem('ecpb.layout', JSON.stringify({side: parseFloat(ed.getPropertyValue('--side')), tl: parseFloat(ed.getPropertyValue('--tl'))})); } catch (_) {} },
  grip(el, axis) {
    el.addEventListener('pointerdown', e => {
      e.preventDefault(); el.setPointerCapture(e.pointerId); el.classList.add('on');
      const r = $('#editor').getBoundingClientRect();
      const move = ev => { if (axis === 'x') this.apply(r.right - ev.clientX - 3); else this.apply(null, r.bottom - ev.clientY - 3); renderTimeline(); };
      const up = () => { el.classList.remove('on'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); this.save(); renderTimeline(); };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
    });
    el.addEventListener('dblclick', () => { $('#editor').style.removeProperty(axis === 'x' ? '--side' : '--tl'); this.save(); renderTimeline(); });
  },
};
Layout.grip($('#vGrip'), 'x'); Layout.grip($('#hGrip'), 'y'); Layout.load();
$('#bStop').addEventListener('click', () => { pause(); setT(view()[0] + (Focus ? 0.001 : 0)); });

// 🏈 pizarra: interruptor + acomodo (por tramo)
$('#layoutSel').innerHTML = Object.entries(PB.LAYOUTS).filter(([k]) => k !== 'video').map(([k, l]) => `<option value="${k}">${esc(l.name)}</option>`).join('');
function setLayout(value) {
  const info = segAt(T); if (!info) { say('Primero agrega un video.'); return; }
  const before = layoutOf(info.seg);
  edit(() => {
    info.seg.layout = value; if (value !== 'video' && !info.seg.board) info.seg.board = boardOf(info.seg);
    if (before !== 'video' && value !== 'video' && before !== value) remapBoard(info.seg, boardOf(info.seg), boardOf(info.seg), before, value);
  });
  if (value !== 'video') setSideTab('board');
}
$('#boardOn').addEventListener('change', e => {
  if (Live.on) { e.target.checked = Live.layout !== 'video'; return; }
  setLayout(e.target.checked ? ($('#layoutSel').value || 'lr') : 'video');
});
$('#layoutSel').addEventListener('change', e => { if ($('#boardOn').checked) setLayout(e.target.value); });
function transportUI() {
  const info = P && P.seq.length ? segAt(T) : null, lay = Live.on ? Live.layout : info ? layoutOf(info.seg) : 'video';
  $('#boardOn').checked = lay !== 'video';
  if (lay !== 'video') $('#layoutSel').value = lay;
  $('#layoutSel').disabled = lay === 'video';
  ['#bFreeze', '#bSplit', '#bVoice', '#bLive', '#boardOn', '#bPlay', '#bStop', '#bFrameB', '#bFrameF', '#bBack5', '#bFwd5'].forEach(q => { $(q).disabled = !P || !P.seq.length; });
  $('#bExport').disabled = $('#bThumb').disabled = !P || !P.seq.length;
}

// ---------- panel derecho ----------
let sideTab = 'sel', formFilter = '', formSide = 'o';
function setSideTab(t) { if (typeof FPrev !== 'undefined') FPrev.hide(); sideTab = t; $$('#sideTabs button').forEach(b => b.classList.toggle('on', b.dataset.t === t)); renderSide(); }
$('#sideTabs').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (b) setSideTab(b.dataset.t); });
const num = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
function yardText(los) { los = Math.round(los); return los === 50 ? 'Medio campo (50)' : los < 50 ? `Tu yarda ${los}` : `Yarda ${100 - los} del rival`; }

function renderSide() {
  const box = $('#sideBody');
  if (!P) { box.innerHTML = ''; return; }
  if (sideTab === 'board') return renderBoard(box);
  if (sideTab === 'snd') return renderSounds(box);
  if (sideTab === 'help') return renderHelp(box);
  if (sideTab === 'chan') return renderChannel(box);
  if (Range.on()) {
    box.innerHTML = `<div class="card"><h3>✂ Pedazo elegido</h3><p>De <b>${fmt(Range.a)}</b> a <b>${fmt(Range.b)}</b> (${fmt(Range.b - Range.a)}). Puede abarcar varios tramos.</p>
      <div class="btnrow"><button type="button" class="danger" id="rDel">🗑 Quitar este pedazo</button><button type="button" class="secondary" id="rNo">Cancelar</button></div>
      <p>Tip: Shift + arrastrar en la regla de tiempo elige otro pedazo.</p></div>`;
    $('#rDel').onclick = () => Range.remove(); $('#rNo').onclick = () => Range.clear();
    return;
  }
  const it = findSel();
  if (!it) {
    box.innerHTML = `<div class="card"><h3>${esc(P.name)}</h3><p>Duración: <b>${fmt(total())}</b> · ${P.seq.length} tramo(s) · ${P.marks.length} dibujo(s) · ${P.audio.length} audio(s)</p>
      <div class="field"><label for="pFps">Cuadros por segundo del video final</label><select id="pFps"><option value="30">30 (recomendado)</option><option value="60">60 (jugadas rápidas, más pesado)</option></select></div>
      <p>Elige un tramo, un dibujo o un audio (en el video o en la línea de tiempo) para ver aquí sus opciones.</p></div>`;
    $('#pFps').value = String(P.fps || 30);
    $('#pFps').onchange = e => edit(() => { P.fps = +e.target.value; });
    return;
  }
  if (sel.kind === 'seg') return renderSeg(box, it);
  if (sel.kind === 'mark') return renderMark(box, it);
  return renderAudio(box, it);
}

function renderSeg(box, s) {
  const clip = s.type !== 'hold', z = s.zoom || {s: 1, cx: 0.5, cy: 0.5};
  box.innerHTML = `<div class="card"><h3>${clip ? '🎞 Tramo de video' : '❄ Congelado'}</h3><p>${esc(s.name || '')}${s.missing ? ' — <span class="warn">ya no está en su carpeta</span>' : ''}</p>
    ${s.missing ? '<button type="button" id="sRelink">📂 Buscar el video</button>' : ''}
    ${clip ? `<div class="row2"><div class="field"><label>Empieza (en el video)</label><input type="number" id="sIn" step="0.1" min="0" value="${num(s.in)}"></div>
      <div class="field"><label>Termina</label><input type="number" id="sOut" step="0.1" min="0" value="${num(s.out)}"></div></div>
      <div class="btnrow"><button type="button" class="secondary" id="sInHere" title="El tramo empieza donde está la aguja">⇤ Empieza aquí</button><button type="button" class="secondary" id="sOutHere" title="El tramo termina donde está la aguja">Termina aquí ⇥</button></div>
      <div class="field"><label>Velocidad</label><select id="sSpeed">${[0.25, 0.5, 0.75, 1, 1.5, 2].map(v => `<option value="${v}" ${+s.speed === v ? 'selected' : ''}>${v === 1 ? 'Normal' : v < 1 ? `🐢 Cámara lenta ${v}×` : `⏩ Rápido ${v}×`}</option>`).join('')}</select></div>
      ${s.srcAudio ? `<div class="field"><label>Sonido del video: <b id="sVolT">${Math.round((s.vol ?? 1) * 100)} %</b></label><input type="range" id="sVol" min="0" max="1.5" step="0.05" value="${s.vol ?? 1}"></div>
      ${+s.speed !== 1 ? `<label class="switch"><input type="checkbox" id="sSlowA" ${s.slowAudio ? 'checked' : ''}><i></i>Sonido también en cámara lenta</label>` : ''}` : '<p>Este video no trae sonido.</p>'}`
    : `<div class="field"><label>Duración del congelado (segundos)</label><input type="number" id="sDur" step="0.5" min="0.2" value="${num(s.dur, 1)}"></div>`}
    </div>
    ${P.seq.indexOf(s) > 0 ? `<div class="card"><h3>🎞 Transición al entrar a este tramo</h3>
      <div class="row2"><div class="field"><label>Tipo</label><select id="sTr"><option value="">Corte directo</option><option value="black">Fundido a negro</option><option value="white">Destello blanco</option></select></div>
      <div class="field"><label>Duración (s)</label><input type="number" id="sTrD" min="0.2" max="3" step="0.1" value="${num((s.tin && s.tin.dur) || 0.6, 1)}"></div></div>
      <button type="button" class="secondary" id="sTrAll" title="Pone esta misma transición en cada cambio entre jugadas (no dentro de una misma jugada)">Usarla en todos los cambios de jugada</button></div>` : ''}
    <div class="card"><h3>🔍 Acercar (zoom)</h3>
      <div class="field"><label>Acercamiento: <b id="zT">${num(z.s, 2)}×</b></label><input type="range" id="zS" min="1" max="3" step="0.05" value="${z.s}"></div>
      <div class="row2"><div class="field"><label>Izquierda ↔ derecha</label><input type="range" id="zX" min="0" max="1" step="0.01" value="${z.cx}"></div><div class="field"><label>Arriba ↕ abajo</label><input type="range" id="zY" min="0" max="1" step="0.01" value="${z.cy}"></div></div>
      <p>Tip: para acercar solo una parte, divide el tramo (✂) o congela (❄) y acerca ese pedazo.</p></div>
    <div class="card"><h3>Tramo</h3><div class="btnrow"><button type="button" class="secondary" id="sLeft">← Antes</button><button type="button" class="secondary" id="sRight">Después →</button></div>
      <div class="btnrow"><button type="button" class="secondary" id="sDup">⧉ Duplicar</button><button type="button" class="danger" id="sDel">🗑 Quitar</button></div></div>`;
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
  if ($('#sTr')) $('#sTr').value = (s.tin && s.tin.type) || '';
  const setTr = () => edit(() => { const ty = $('#sTr').value; s.tin = ty ? {type: ty, dur: clamp(+$('#sTrD').value || 0.6, 0.2, 3)} : null; });
  on('#sTr', 'change', setTr); on('#sTrD', 'change', setTr);
  on('#sTrAll', 'click', () => {
    const ty = $('#sTr').value, d = clamp(+$('#sTrD').value || 0.6, 0.2, 3); let n = 0;
    edit(() => { P.seq.forEach((x, i) => { if (i && (x.grp !== P.seq[i - 1].grp || x.lib || P.seq[i - 1].lib)) { x.tin = ty ? {type: ty, dur: d} : null; n++; } }); });
    say(n ? `🎞 Transición puesta en ${n} cambio(s) de jugada.` : 'No hay cambios entre jugadas distintas todavía.');
  });
  on('#sIn', 'change', e => edit(() => { s.in = clamp(+e.target.value, 0, s.out - 0.1); }));
  on('#sOut', 'change', e => edit(() => { s.out = clamp(+e.target.value, s.in + 0.1, s.srcDur || 1e9); }));
  on('#sInHere', 'click', () => { const info = segAt(T); if (!info || info.seg !== s) { say('Pon la aguja dentro de este tramo.'); return; } const src = srcTime(info, T); edit(() => { s.in = num(src, 3); }); });
  on('#sOutHere', 'click', () => { const info = segAt(T); if (!info || info.seg !== s) { say('Pon la aguja dentro de este tramo.'); return; } const src = srcTime(info, T); edit(() => { s.out = num(src, 3); }); });
  on('#sSpeed', 'change', e => edit(() => { s.speed = +e.target.value; }));
  on('#sVol', 'input', e => { s.vol = +e.target.value; $('#sVolT').textContent = Math.round(s.vol * 100) + ' %'; });
  on('#sVol', 'change', () => { snapshot(); changed(); });
  on('#sSlowA', 'change', e => edit(() => { s.slowAudio = e.target.checked; }));
  on('#sDur', 'change', e => edit(() => { s.dur = clamp(+e.target.value, 0.2, 600); }));
  const zoom = () => { s.zoom = {s: +$('#zS').value, cx: +$('#zX').value, cy: +$('#zY').value}; if (s.zoom.s <= 1.001) s.zoom = null; $('#zT').textContent = num(+$('#zS').value, 2) + '×'; };
  ['#zS', '#zX', '#zY'].forEach(q => { on(q, 'input', zoom); on(q, 'change', () => { snapshot(); changed(); }); });
  on('#sLeft', 'click', () => { const i = P.seq.indexOf(s); if (i > 0) edit(() => { P.seq.splice(i, 1); P.seq.splice(i - 1, 0, s); }); });
  on('#sRight', 'click', () => { const i = P.seq.indexOf(s); if (i < P.seq.length - 1) edit(() => { P.seq.splice(i, 1); P.seq.splice(i + 1, 0, s); }); });
  on('#sDup', 'click', () => edit(() => { const i = P.seq.indexOf(s); const c = {...JSON.parse(JSON.stringify(s)), id: uid(), token: s.token}; P.seq.splice(i + 1, 0, c); }));
  on('#sDel', 'click', async () => {
    const n = P.marks.filter(m => m.seg === s.id).length, a = P.audio.filter(x => x.seg === s.id).length;
    const ok = await ask('¿Quitar este tramo?', `Se quita de la línea de tiempo: el tramo${n ? `, ${n} dibujo(s)` : ''}${a ? ` y ${a} audio(s)` : ''} que empiezan en él.\nNo se borra: el archivo de video de tu PC (sigue en su carpeta).\nPuedes deshacerlo con ↶ Deshacer.`, '🗑 Quitar', 'Cancelar', true);
    if (!ok) return;
    edit(() => { P.seq = P.seq.filter(x => x !== s); P.marks = P.marks.filter(m => m.seg !== s.id); P.audio = P.audio.filter(x => x.seg !== s.id); sel = null; });
    setT(Math.min(T, total()));
  });
  on('#sRelink', 'click', async () => {
    let res; try { res = await api('/api/pick', {kind: 'video'}); } catch (e) { say(e.message, true); return; }
    const it = (res.items || []).find(i => i.ok); if (!it) return;
    edit(() => { P.seq.forEach(x => { if (x.path === s.path) { x.path = it.clip.path; x.token = it.clip.token; x.missing = false; x.playable = it.clip.playable; } }); });
    if (it.job) waitProxy(it.job, it.clip.path);
  });
}

function renderMark(box, m) {
  const tool = PB.TOOLS[m.tool] || {}, A = absT(m);
  const line = tool.path || tool.two;
  box.innerHTML = `<div class="card"><h3>${tool.icon} ${esc(tool.name)}</h3>
    ${m.tool === 'player' ? `<div class="field"><label>Número o posición</label><input type="text" id="mLabel" maxlength="3" value="${esc(m.label || '')}"></div>` : ''}
    ${m.tool === 'text' ? `<div class="field"><label>Texto (doble clic sobre el video también lo edita)</label><textarea id="mText" rows="2" style="background:var(--surface-2);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:7px">${esc(m.text || '')}</textarea></div>` : ''}
    ${!tool.field ? `<div class="colors" id="mColors">${COLORS.map(c => `<button type="button" data-c="${c}" class="${m.color === c ? 'on' : ''}" style="background:${c}"></button>`).join('')}</div>` : ''}
    ${!tool.dot ? `<div class="field"><label>Grosor: <b id="mWT">${m.width}</b></label><input type="range" id="mW" min="2" max="30" step="1" value="${m.width}"></div>` : `<div class="field"><label>Tamaño: <b id="mWT">${m.size || 46}</b></label><input type="range" id="mSize" min="20" max="140" step="2" value="${m.size || 46}"></div>`}
    ${line && !tool.field && m.tool !== 'zone' ? `<div class="row2"><div class="field"><label>Punta</label><select id="mHead"><option value="none">Sin punta</option><option value="arrow">➜ Flecha</option><option value="block">⊥ Bloqueo</option></select></div>
      <label class="switch" style="align-self:end"><input type="checkbox" id="mDash" ${m.dash ? 'checked' : ''}><i></i>Punteada</label></div>` : ''}
    ${tool.box || m.tool === 'text' ? `<label class="switch"><input type="checkbox" id="mFill" ${m.fill ? 'checked' : ''}><i></i>${m.tool === 'text' ? 'Fondo oscuro' : 'Relleno'}</label>` : ''}
    </div>
    <div class="card"><h3>⏱ Cuándo se ve</h3>
      <div class="row2"><div class="field"><label>Aparece (s)</label><input type="number" id="mAt" step="0.1" min="0" value="${num(A, 2)}"></div><div class="field"><label>Dura (s)</label><input type="number" id="mDur" step="0.1" min="0.2" value="${num(m.dur, 2)}"></div></div>
      <div class="btnrow"><button type="button" class="secondary" id="mHere">Aparece aquí</button><button type="button" class="secondary" id="mEndHere">Termina aquí</button><button type="button" class="secondary" id="mSegEnd" title="Hasta que termine el tramo">⇥ Fin del tramo</button><button type="button" class="secondary" id="mPlayEnd" title="Hasta que termine la jugada">⇥ Fin de la jugada</button></div>
      <div class="field"><label>Cómo aparece</label><select id="mAnim"><option value="draw">✍ Se va dibujando</option><option value="pop">⚡ Aparece de golpe</option><option value="fade">🌫 Aparece suave</option><option value="none">Sin animación</option></select></div>
      <div class="field"><label>Rapidez del dibujo: <b id="mADT">${num(m.animDur || 0.6, 1)} s</b></label><input type="range" id="mAD" min="0.1" max="3" step="0.1" value="${m.animDur || 0.6}"></div></div>
    <div class="card"><h3>📍 Seguir al jugador</h3>
      <p>Prende esto, adelanta el video y arrastra el dibujo encima del jugador: cada vez queda un punto, y entre puntos el dibujo se mueve solo con él.</p>
      <label class="switch"><input type="checkbox" id="mFollow" ${Draw.follow ? 'checked' : ''}><i></i>Modo seguir (con 🖐 Seleccionar)</label>
      <p>${(m.keys || []).length} punto(s) de seguimiento.</p>
      ${(m.keys || []).length ? '<button type="button" class="secondary" id="mNoKeys">Quitar el seguimiento</button>' : ''}
      ${m.grp ? `<label class="switch"><input type="checkbox" id="mGroup" ${Draw.group ? 'checked' : ''}><i></i>🔗 Mover toda la formación junta</label>` : ''}</div>
    <div class="card"><div class="btnrow"><button type="button" class="secondary" id="mDup">⧉ Duplicar</button><button type="button" class="danger" id="mDel">🗑 Borrar</button></div></div>`;
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
  if ($('#mHead')) $('#mHead').value = m.head || 'none';
  $('#mAnim').value = m.anim || 'draw';
  on('#mLabel', 'change', e => edit(() => { m.label = e.target.value.trim().slice(0, 3); }));
  on('#mText', 'change', e => edit(() => { m.text = e.target.value; }));
  on('#mColors', 'click', e => { const b = e.target.closest('[data-c]'); if (b) edit(() => { m.color = b.dataset.c; }); });
  on('#mW', 'input', e => { m.width = +e.target.value; $('#mWT').textContent = m.width; });
  on('#mW', 'change', () => { snapshot(); changed(); });
  on('#mSize', 'input', e => { m.size = +e.target.value; $('#mWT').textContent = m.size; });
  on('#mSize', 'change', () => { snapshot(); changed(); });
  on('#mHead', 'change', e => edit(() => { m.head = e.target.value; }));
  on('#mDash', 'change', e => edit(() => { m.dash = e.target.checked; }));
  on('#mFill', 'change', e => edit(() => { m.fill = e.target.checked; }));
  on('#mAt', 'change', e => edit(() => { anchor(m, Math.max(0, +e.target.value)); }));
  on('#mDur', 'change', e => edit(() => { m.dur = Math.max(0.2, +e.target.value); }));
  on('#mHere', 'click', () => edit(() => { anchor(m, T); }));
  on('#mEndHere', 'click', () => { const a = absT(m); if (T <= a + 0.1) { say('La aguja está antes de que aparezca.'); return; } edit(() => { m.dur = num(T - a, 2); }); });
  on('#mSegEnd', 'click', () => { const info = segAt(absT(m)); edit(() => { m.dur = Math.max(0.2, num(info.start + segDur(info.seg) - absT(m), 2)); }); });
  on('#mPlayEnd', 'click', () => { const pl = playAt(absT(m)); if (pl) edit(() => { m.dur = Math.max(0.2, num(pl.end - absT(m), 2)); }); });
  on('#mAnim', 'change', e => edit(() => { m.anim = e.target.value; }));
  on('#mAD', 'input', e => { m.animDur = +e.target.value; $('#mADT').textContent = num(m.animDur, 1) + ' s'; });
  on('#mAD', 'change', () => { snapshot(); changed(); });
  on('#mFollow', 'change', e => { Draw.follow = e.target.checked; if (Draw.follow) { style.tool = 'select'; renderTools(); say('📍 Adelanta el video y arrastra el dibujo encima del jugador.'); } });
  on('#mGroup', 'change', e => { Draw.group = e.target.checked; });
  on('#mNoKeys', 'click', () => edit(() => { m.keys = []; }));
  on('#mDup', 'click', () => edit(() => { const c = {...JSON.parse(JSON.stringify(m)), id: uid(), pts: m.pts.map(([x, y]) => [x + 30, y + 30])}; P.marks.push(c); sel = {kind: 'mark', id: c.id}; }));
  on('#mDel', 'click', () => edit(() => { P.marks = P.marks.filter(x => x !== m); sel = null; }));
}

function renderAudio(box, a) {
  box.innerHTML = `<div class="card"><h3>${a.kind === 'voice' ? '🎙 Tu voz' : '🔊 Sonido'}</h3><p>${esc(a.name || '')} · ${fmt(a.len || a.duration || 0)}</p>
    <div class="row2"><div class="field"><label>Empieza (s)</label><input type="number" id="aAt" step="0.1" min="0" value="${num(absT(a), 2)}"></div>
    <div class="field"><label>Volumen: <b id="aVT">${Math.round((a.vol ?? 1) * 100)} %</b></label><input type="range" id="aVol" min="0" max="2" step="0.05" value="${a.vol ?? 1}"></div></div>
    <div class="btnrow"><button type="button" class="secondary" id="aHere">Empieza aquí</button><button type="button" class="danger" id="aDel">🗑 Quitar</button></div>
    ${a.kind === 'voice' ? '<p>Quitarla de aquí no borra la grabación: se queda en la carpeta del proyecto.</p>' : ''}</div>`;
  $('#aAt').addEventListener('change', e => edit(() => { anchor(a, Math.max(0, +e.target.value)); }));
  $('#aVol').addEventListener('input', e => { a.vol = +e.target.value; $('#aVT').textContent = Math.round(a.vol * 100) + ' %'; });
  $('#aVol').addEventListener('change', () => { snapshot(); changed(); });
  $('#aHere').addEventListener('click', () => edit(() => { anchor(a, T); }));
  $('#aDel').addEventListener('click', () => edit(() => { P.audio = P.audio.filter(x => x !== a); sel = null; }));
}

// 🏈 la pizarra: campo, líneas y banco de formaciones
function renderBoard(box) {
  const info = P.seq.length ? segAt(T) : null;
  if (!info || layoutOf(info.seg) === 'video') {
    box.innerHTML = `<div class="card"><h3>🏈 Pizarra (pantalla dividida)</h3><p>Prende el interruptor <b>🏈 Pizarra</b> (abajo del video) en el tramo donde quieras explicar: de un lado queda el video y del otro el campo visto desde arriba, con las formaciones.</p>
      <p>Se prende y se apaga por tramo: congela (❄), prende la pizarra ahí y al seguir la jugada la apagas.</p>
      ${info ? '<button type="button" id="bOnHere">🏈 Prender la pizarra en este tramo</button>' : ''}</div>`;
    const b = $('#bOnHere'); if (b) b.onclick = () => setLayout('lr');
    return;
  }
  const s = info.seg, b = boardOf(s);
  const groups = new Map();
  const all = [...FORMS.mine.map(f => ({...f, mine: true})), ...FORMS.bank];
  const q = formFilter.trim().toLowerCase();
  const kindOf = f => f.mine ? 'mine' : f.group === 'Equipos especiales' ? 'k' : f.side === 'd' ? 'd' : 'o';
  for (const f of all) {  // buscando, se busca en todas; si no, solo en la pestaña elegida
    if (q ? !(f.name + ' ' + f.group).toLowerCase().includes(q) : kindOf(f) !== formSide) continue;
    const g = f.mine ? '⭐ Mis formaciones' : f.group; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(f);
  }
  const side = b.los <= 50 ? 'own' : 'opp', yard = Math.round(b.los <= 50 ? b.los : 100 - b.los);
  const togoVal = b.goal ? 'goal' : String(b.togo ?? 10);
  const tabs = [['o', 'Ofensivas'], ['d', 'Defensivas'], ['k', 'Especiales'], ['mine', '⭐ Mías']];
  box.innerHTML = `<div class="card"><h3>🏈 Campo</h3>
    <div class="field"><label for="bLayout">Acomodo de la pantalla</label><select id="bLayout">${Object.entries(PB.LAYOUTS).filter(([k]) => k !== 'video').map(([k, l]) => `<option value="${k}" ${layoutOf(s) === k ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
    <p>Con 🖐 <b>arrastra el campo</b> para cambiar de yarda, o la <b>línea amarilla</b> para cambiar las yardas por avanzar. Ponlo igual que en el video.</p>
    <div class="row3"><div class="field"><label>Balón en</label><select id="bSide"><option value="own" ${side === 'own' ? 'selected' : ''}>Propio</option><option value="opp" ${side === 'opp' ? 'selected' : ''}>Rival</option></select></div>
      <div class="field"><label>Yarda</label><input type="number" id="bYard" min="1" max="50" step="1" value="${yard}"></div>
      <div class="field"><label>Por avanzar</label><select id="bTogo">${['goal', 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 20, 25, 0].map(v => `<option value="${v}" ${togoVal === String(v) ? 'selected' : ''}>${v === 'goal' ? 'y gol' : v === 0 ? 'Sin amarilla' : v}</option>`).join('')}</select></div></div>
    <div class="field"><label>Línea de golpeo: <b id="bLosT">${yardText(b.los)}</b></label><input type="range" id="bLos" min="1" max="99" step="1" value="${b.los}"></div>
    <div class="row2"><div class="field"><label>Acercar: <b id="bZT">${num(b.zoom, 1)}×</b></label><input type="range" id="bZoom" min="0.5" max="3" step="0.1" value="${b.zoom}"></div>
      <label class="switch" style="align-self:end" title="Para que coincida con el video: hacia dónde avanza la ofensiva"><input type="checkbox" id="bFlip" ${b.flip ? 'checked' : ''}><i></i>Ataca ${PB.LAYOUTS[layoutOf(s)].orient === 'v' ? (b.flip ? '↓' : '↑') : (b.flip ? '←' : '→')}</label></div>
    <label class="switch"><input type="checkbox" id="bShow" ${b.showLos !== false ? 'checked' : ''}><i></i>Líneas de golpeo y de primera y diez</label>
    <div class="row2"><div class="field"><label>Color ofensiva</label><input type="color" id="bOC" value="${b.oColor}"></div><div class="field"><label>Color defensa</label><input type="color" id="bDC" value="${b.dColor}"></div></div></div>
    <div class="card"><h3>📋 Formaciones</h3><p>Elige una y cae en la pizarra en este momento. Luego muévelos con 🖐 y dibújales rutas.</p>
      <div class="tabs2 ftabs">${tabs.map(([k, n]) => `<button type="button" data-fs="${k}" class="${formSide === k ? 'on' : ''}">${n}</button>`).join('')}</div>
      <input type="search" id="fSearch" placeholder="Buscar (shotgun, 4-3, cover 2…)" value="${esc(formFilter)}">
      <div class="flist" id="fList">${[...groups].map(([g, list]) => `<div class="fg">${esc(g)}</div>` + list.map(f => `<button type="button" data-f="${esc(f.id)}" class="${f.mine ? 'mine' : ''}">${esc(f.name)}<span>${f.side === 'd' ? 'D' : 'O'}</span></button>`).join('')).join('') || `<p>${formSide === 'mine' && !q ? 'Todavía no guardas formaciones. Acomoda una en la pizarra y dale «💾 Guardar la de la pizarra».' : 'No hay formaciones con ese nombre.'}</p>`}</div>
      <div class="btnrow"><button type="button" class="secondary" id="fSave" title="Guarda como formación los jugadores que se ven ahora en la pizarra">💾 Guardar la de la pizarra</button></div>
      ${FORMS.mine.length ? '<div class="btnrow"><button type="button" class="secondary" id="fManage">⭐ Administrar las mías</button></div>' : ''}</div>`;
  const upd = (fn, quiet) => { if (quiet) { fn(); s.board = b; return; } edit(() => { fn(); s.board = {...b}; }); };
  $('#bLos').addEventListener('input', e => { b.los = +e.target.value; $('#bLosT').textContent = yardText(b.los); s.board = {...b}; });
  $('#bLos').addEventListener('change', () => { snapshot(); changed(); renderSide(); });
  $('#bTogo').addEventListener('change', e => upd(() => { const v = e.target.value; b.goal = v === 'goal'; if (!b.goal) b.togo = +v; }));
  const setYard = () => upd(() => { const y = clamp(Math.round(+$('#bYard').value || 1), 1, 50); b.los = $('#bSide').value === 'own' ? y : 100 - y; if (!b.goal && b.togo) b.togo = clamp(b.togo, 1, 100 - b.los); });
  $('#bLayout').addEventListener('change', e => { $('#layoutSel').value = e.target.value; setLayout(e.target.value); });
  $('#bSide').addEventListener('change', setYard); $('#bYard').addEventListener('change', setYard);
  $('#bFlip').addEventListener('change', e => { const old = {...b}; b.flip = e.target.checked; edit(() => { s.board = {...b}; remapBoard(s, old, b); }); });
  box.querySelectorAll('[data-fs]').forEach(bt => bt.addEventListener('click', () => { formSide = bt.dataset.fs; formFilter = ''; renderBoard(box); }));
  let zoomFrom = null;
  $('#bZoom').addEventListener('input', e => { if (!zoomFrom) { zoomFrom = {...b}; snapshot(); } const prev = {...b}; b.zoom = +e.target.value; $('#bZT').textContent = num(b.zoom, 1) + '×'; s.board = {...b}; remapBoard(s, prev, b); });
  $('#bZoom').addEventListener('change', () => { zoomFrom = null; changed(); });
  $('#bShow').addEventListener('change', e => upd(() => { b.showLos = e.target.checked; }));
  $('#bOC').addEventListener('change', e => upd(() => { b.oColor = e.target.value; recolor(s, 'o', b.oColor); }));
  $('#bDC').addEventListener('change', e => upd(() => { b.dColor = e.target.value; recolor(s, 'd', b.dColor); }));
  $('#fSearch').addEventListener('input', e => { formFilter = e.target.value; const pos = e.target.selectionStart; renderBoard(box); const f = $('#fSearch'); f.focus(); f.setSelectionRange(pos, pos); });
  $('#fList').addEventListener('click', e => { const bt = e.target.closest('[data-f]'); if (bt) { FPrev.hide(); placeFormation(all.find(f => f.id === bt.dataset.f)); } });
  $('#fList').addEventListener('mousemove', e => { const bt = e.target.closest('[data-f]'); if (bt) FPrev.show(all.find(f => f.id === bt.dataset.f), bt, b); else FPrev.hide(); });
  $('#fList').addEventListener('mouseleave', () => FPrev.hide());
  $('#fList').addEventListener('scroll', () => FPrev.hide());
  $('#fSave').addEventListener('click', saveFormation);
  const mg = $('#fManage'); if (mg) mg.addEventListener('click', manageFormations);
}
// al acercar o invertir el campo, los jugadores y trazos de la pizarra se reacomodan con él (siguen en su yarda)
function remapBoard(s, oldB, newB, oldLay = layoutOf(s), newLay = layoutOf(s)) {
  const L0 = PB.LAYOUTS[oldLay], L = PB.LAYOUTS[newLay]; if (!L.board || !L0.board) return;
  const [ox, oy] = L0.board, [rx, ry] = L.board, fNew = PB.fieldMap(L.board, L.orient, newB);
  const conv = ([x, y]) => { const [along, across] = PB.fieldPoint(L0.board, L0.orient, oldB, x + ox, y + oy); const [gx, gy] = fNew.to(fNew.los + along, 26.665 + across); return [num(gx - rx, 1), num(gy - ry, 1)]; };
  const k = fNew.ppy / PB.fieldMap(L0.board, L0.orient, oldB).ppy;
  for (const m of P.marks) {
    if (m.pane !== 'board' || m.seg !== s.id) continue;
    const base = m.pts.map(q => [...q]);
    m.pts = base.map(conv);
    if (m.keys && m.keys.length) {
      const b0 = base[0], n0 = m.pts[0];
      m.keys = m.keys.map(([t, dx, dy]) => { const q = conv([b0[0] + dx, b0[1] + dy]); return [t, num(q[0] - n0[0], 1), num(q[1] - n0[1], 1)]; });
    }
    if (m.tool === 'player' || m.tool === 'xmark' || m.tool === 'omark') m.size = Math.round(clamp((m.size || 46) * k, 18, 90));
    if (m.width && !(PB.TOOLS[m.tool] || {}).dot) m.width = Math.max(2, Math.round(m.width * Math.sqrt(k)));
  }
}
// vista previa de una formación al pasar el mouse por el banco
const FPrev = {
  cur: null,
  show(f, btn, b) {
    if (!f) return;
    const box = $('#fPreview'), cv = $('#fPrevCanvas'), ctx = cv.getContext('2d');
    if (this.cur !== f.id) {
      this.cur = f.id;
      // que quepa toda la formación (el pateador del despeje va 14 yardas atrás, el que regresa, 40): se centra y, si no cabe, se aleja
      const W0 = cv.width, H0 = cv.height, fb = {los: 50, togo: 10, zoom: 1.08, showLos: true};
      let pts = PB.formationPoints(f, [0, 0, W0, H0], 'v', fb);
      const span = () => { const ys = pts.map(q => q.y); return [Math.min(...ys), Math.max(...ys)]; };
      let [y0, y1] = span(), room = H0 - 2 * PB.fieldMap([0, 0, W0, H0], 'v', fb).ppy * 1.3 - 12;
      if (y1 - y0 > room) { fb.zoom = Math.max(0.35, fb.zoom * room / (y1 - y0)); pts = PB.formationPoints(f, [0, 0, W0, H0], 'v', fb); [y0, y1] = span(); }
      fb.losAt = 0.6 + (H0 / 2 - (y0 + y1) / 2) / H0;  // la línea de golpeo se recorre para que la formación quede al centro
      const rect = [0, 0, W0, H0];
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W0, H0);
      const fm = PB.drawField(ctx, rect, 'v', fb);
      const r = Math.max(7, fm.ppy * 1.15);
      for (const pl of PB.formationPoints(f, rect, 'v', fb)) {
        ctx.beginPath(); ctx.arc(pl.x, pl.y, r, 0, Math.PI * 2);
        ctx.fillStyle = pl.side === 'd' ? (b.dColor || '#e53935') : (b.oColor || '#2b7bff'); ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = '#ffffff'; ctx.stroke();
        if (pl.label) {
          ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.font = `800 ${Math.round(r * (pl.label.length > 2 ? 0.75 : 0.95))}px "Segoe UI", Arial, sans-serif`;
          ctx.fillText(pl.label, pl.x, pl.y + 0.5);
        }
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      $('#fPrevName').textContent = f.name;
      const nO = f.players.filter(p => p[3] !== 'd').length, nD = f.players.length - nO;
      $('#fPrevInfo').textContent = `${f.mine ? '⭐ Tuya' : f.group} · ${nO ? nO + ' ofensiva' : ''}${nO && nD ? ', ' : ''}${nD ? nD + ' defensa' : ''} · clic para ponerla`;
    }
    box.hidden = false;
    const br = btn.getBoundingClientRect(), side = $('#side').getBoundingClientRect(), h = box.offsetHeight;
    box.style.left = Math.max(8, side.left - box.offsetWidth - 10) + 'px';
    box.style.top = clamp(br.top + br.height / 2 - h / 2, 8, window.innerHeight - h - 8) + 'px';
  },
  hide() { $('#fPreview').hidden = true; },
};
function recolor(s, side, color) { for (const m of P.marks) if (m.tool === 'player' && m.side === side && m.pane === 'board') m.color = color; }
function placeFormation(f) {
  if (!f) return;
  const info = segAt(T), s = info.seg, L = PB.LAYOUTS[layoutOf(s)], b = boardOf(s);
  const pts = PB.formationPoints(f, L.board, L.orient, b), grp = uid(), dur = defaultDur();
  edit(() => {
    pts.forEach((p, k) => {
      const m = {id: uid(), tool: 'player', pane: 'board', pts: [[num(p.x - L.board[0], 1), num(p.y - L.board[1], 1)]], label: p.label, side: p.side, size: Math.round(p.size),
        color: p.side === 'd' ? b.dColor : b.oColor, width: 6, anim: 'pop', animDur: 0.25 + k * 0.03, dur, grp, form: f.name};
      anchor(m, T); P.marks.push(m);
    });
  });
  Draw.group = true; style.tool = 'select'; renderTools();
  say(`📋 ${f.name}: ${pts.length} jugadores. Con 🖐 los mueves (🔗 toda la formación o uno por uno desde «Elegido»).`);
}
function boardPlayersNow() {
  const info = segAt(T), s = info.seg, L = PB.LAYOUTS[layoutOf(s)], b = boardOf(s);
  const vis = marksAbs().filter(m => m.tool === 'player' && m.pane === 'board' && T >= m.T0 && T < m.T0 + m.dur);
  return vis.map(m => {
    const [dx, dy] = PB.offset(m, T - m.T0), x = m.pts[0][0] + L.board[0], y = m.pts[0][1] + L.board[1];
    const [along, across] = PB.fieldPoint(L.board, L.orient, b, x + dx, y + dy);
    return [m.label || '', along, across, m.side === 'd' ? 'd' : 'o'];
  });
}
async function saveFormation() {
  const players = boardPlayersNow();
  if (!players.length) { say('No hay jugadores en la pizarra en este momento. Pon una formación o agrega jugadores (⑦) del lado de la pizarra.'); return; }
  const name = await prompt2('💾 Guardar formación', `${players.length} jugador(es) de la pizarra, tal como están acomodados ahora.\nNombre:`, '');
  if (!name || !name.trim()) return;
  const same = FORMS.mine.find(f => f.name.toLowerCase() === name.trim().toLowerCase());
  let id = '';
  if (same) {
    const r = await dialog({title: 'Ya tienes una con ese nombre', body: `«${same.name}»`, buttons: [{label: 'Cancelar', cls: 'secondary', value: null}, {label: 'Guardar como otra', cls: 'secondary', value: 'new'}, {label: 'Reemplazarla', value: 'replace'}]});
    if (!r) return;
    if (r === 'replace') id = same.id;
  }
  const dCount = players.filter(p => p[3] === 'd').length;
  try {
    await api('/api/formations/save', {id, name: name.trim(), side: dCount > players.length / 2 ? 'd' : 'o', players});
    await loadForms(); say('⭐ Formación guardada en «Mis formaciones».'); renderSide();
  } catch (e) { say(e.message, true); }
}
async function manageFormations() {
  const list = FORMS.mine;
  const r = await dialog({title: '⭐ Mis formaciones', body: 'Elige cuál borrar. Las del banco no se tocan.', buttons: [{label: 'Cerrar', cls: 'secondary', value: null}, ...list.slice(0, 12).map(f => ({label: '🗑 ' + f.name, cls: 'secondary', value: f.id}))]});
  if (!r) return;
  const f = list.find(x => x.id === r);
  if (!(await ask('¿Borrar esta formación?', `Se borra de «Mis formaciones»: «${f.name}».\nNo se borran: los jugadores que ya pusiste en tus proyectos ni las formaciones del banco.`, '🗑 Borrar', 'Cancelar', true))) return;
  try { await api('/api/formations/delete', {id: f.id}); await loadForms(); renderSide(); say('Formación borrada.'); } catch (e) { say(e.message, true); }
}
async function loadForms() { try { const d = await api('/api/formations'); FORMS = {bank: d.bank || [], mine: d.mine || []}; } catch (_) {} }

// 🎬 biblioteca del canal: intros, outros y cortinillas
let CHANNEL = [];
const KIND = {intro: '⏮ Intro', outro: 'Outro ⏭', transicion: '🎞 Cortinilla / transición', otro: '🎬 Otro'};
async function loadChannel() { try { CHANNEL = (await api('/api/channel')).items || []; } catch (_) {} }
function libSeg(it) { const c = newClip({...it, audio: it.audio}); c.lib = it.id; c.name = it.name; return c; }
function insertSegAt(t, seg) {  // en la aguja: si cae a media jugada, la corta ahí
  const info = segAt(t);
  if (!info) { P.seq.push(seg); return; }
  const L = t - info.start;
  if (L < 0.05) P.seq.splice(info.i, 0, seg);
  else if (L > segDur(info.seg) - 0.05) P.seq.splice(info.i + 1, 0, seg);
  else { const right = splitAt(t); if (right) right.grp = uid(); P.seq.splice(info.i + 1, 0, seg); }
}
function renderChannel(box) {
  box.innerHTML = `<div class="card"><h3>🎬 Biblioteca del canal</h3><p>Tus animaciones de siempre: intro, outro y cortinillas para poner entre jugadas. Se guardan aquí una vez y las usas en todos tus proyectos. (Solo se guarda dónde está el archivo; tu video no se mueve.)</p>
    <div class="row2"><select id="chKind">${Object.entries(KIND).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select><button type="button" id="chAdd">➕ Agregar…</button></div></div>
    ${CHANNEL.length ? CHANNEL.map(it => `<div class="chan"><div><b>${esc(it.name)}</b><small>${KIND[it.kind] || ''} · ${fmt(it.duration)}${it.missing ? ' · <span class="warn">ya no está en su carpeta</span>' : ''}</small></div>
      <button type="button" class="secondary" data-cp="${it.id}" title="Verla">▶</button>
      <div class="acts">${it.missing ? '' : `<button type="button" data-ci="${it.id}" title="Donde está la aguja">⤵ Aquí</button><button type="button" class="secondary" data-cs="${it.id}">⏮ Inicio</button><button type="button" class="secondary" data-ce="${it.id}">Final ⏭</button><button type="button" class="secondary" data-cb="${it.id}" title="Entre cada jugada">↔ Entre jugadas</button>`}
      <button type="button" class="secondary" data-cr="${it.id}" title="Cambiar nombre">✏️</button><button type="button" class="secondary" data-cx="${it.id}" title="Quitar de la biblioteca">🗑</button></div></div>`).join('') : '<p class="muted">Todavía no hay animaciones. Agrega tu intro, tu outro o tu cortinilla.</p>'}`;
  $('#chAdd').onclick = async () => {
    let r; try { r = await api('/api/channel/add', {kind: $('#chKind').value}); } catch (e) { say(e.message, true); return; }
    CHANNEL = r.items; renderSide();
    (r.jobs || []).forEach(j => waitChannelProxy(j.job));
    if (r.errors.length) say(r.errors.join(' · '), true, 7000); else if (r.added) say(`🎬 ${r.added} animación(es) en tu biblioteca.`);
  };
  const byId = id => CHANNEL.find(x => x.id === id);
  box.querySelectorAll('[data-cp]').forEach(b => b.onclick = () => { const it = byId(b.dataset.cp); if (it && it.token) Cut.open({...it, audio: it.audio}, true); });
  box.querySelectorAll('[data-ci]').forEach(b => b.onclick = () => { if (!P) return; const it = byId(b.dataset.ci); const sg = libSeg(it); edit(() => insertSegAt(T, sg)); sel = {kind: 'seg', id: sg.id}; renderAll(); });
  box.querySelectorAll('[data-cs]').forEach(b => b.onclick = () => { if (!P) return; const sg = libSeg(byId(b.dataset.cs)); edit(() => { P.seq.unshift(sg); }); });
  box.querySelectorAll('[data-ce]').forEach(b => b.onclick = () => { if (!P) return; const sg = libSeg(byId(b.dataset.ce)); edit(() => { P.seq.push(sg); }); });
  box.querySelectorAll('[data-cb]').forEach(b => b.onclick = async () => {
    if (!P) return;
    const it = byId(b.dataset.cb), cuts = [];
    P.seq.forEach((x, i) => { if (i && x.grp !== P.seq[i - 1].grp && !x.lib && !P.seq[i - 1].lib) cuts.push(i); });
    if (!cuts.length) { say('No hay cambios entre jugadas distintas (cada video o fragmento que agregas cuenta como una jugada).'); return; }
    if (!(await ask('↔ Entre cada jugada', `Pongo «${it.name}» en los ${cuts.length} cambio(s) entre jugadas.\nNo se pone dentro de una misma jugada (congelados, cámara lenta o pedazos de un mismo fragmento).`, 'Ponerla', 'Cancelar'))) return;
    edit(() => { cuts.reverse().forEach(i => P.seq.splice(i, 0, libSeg(it))); });
    say(`🎬 «${it.name}» puesta en ${cuts.length} cambio(s) de jugada.`);
  });
  box.querySelectorAll('[data-cr]').forEach(b => b.onclick = async () => {
    const it = byId(b.dataset.cr), name = await prompt2('✏️ Nombre', 'Nuevo nombre para la animación:', it.name);
    if (!name || !name.trim()) return;
    try { CHANNEL = (await api('/api/channel/update', {id: it.id, name})).items; renderSide(); } catch (e) { say(e.message, true); }
  });
  box.querySelectorAll('[data-cx]').forEach(b => b.onclick = async () => {
    const it = byId(b.dataset.cx);
    if (!(await ask('¿Quitarla de la biblioteca?', `«${it.name}»\nSe quita de la lista de tu canal.\nNo se borra: el archivo de video de tu PC, ni donde ya la pusiste en tus proyectos.`, 'Quitar', 'Cancelar', true))) return;
    try { CHANNEL = (await api('/api/channel/update', {id: it.id, remove: true})).items; renderSide(); } catch (e) { say(e.message, true); }
  });
}
async function waitChannelProxy(job) {
  for (;;) {
    await new Promise(r => setTimeout(r, 1000));
    let j; try { j = (await api('/api/job/' + job)).job; } catch (_) { return; }
    if (j.status !== 'running') { await loadChannel(); if (sideTab === 'chan') renderSide(); return; }
  }
}

// ✂ cortar video: de un video largo, marca los pedazos que quieres y ponlos en la línea de tiempo
const Cut = {
  clip: null, frags: [], a: null, b: null, preview: false,
  v: $('#cutVideo'),
  async open(clip, preview = false) {
    pause();
    if (!clip) {
      const info = P && P.seq.length ? segAt(T) : null;
      const sg = sel && sel.kind === 'seg' ? findSel() : info && info.seg;
      if (sg && sg.token && !sg.missing && !sg.lib) clip = {path: sg.path, name: sg.name, token: sg.token, playable: sg.playable, audio: sg.srcAudio, w: sg.w, h: sg.h, fps: sg.fps, duration: sg.srcDur};
      else { clip = await this.pick(); if (!clip) return; }
    }
    this.preview = preview;
    this.setClip(clip);
    $('#cutBack').hidden = false;
    ['#cutIn', '#cutOut', '#cutAdd', '#cutInsert', '#cutWhere', '#cutPick'].forEach(q => { $(q).hidden = preview; });
    $('.cutside').hidden = preview;
    $('#cutTitle').textContent = preview ? '▶ ' + clip.name : '✂ Cortar video';
  },
  setClip(clip) {
    this.clip = clip; this.a = this.b = null;
    this.v.src = '/media/' + clip.token; this.v.currentTime = 0;
    $('#cutName').textContent = `${clip.name} · ${fmt(clip.duration)}`;
    this.render();
  },
  async pick() {
    let res; try { res = await api('/api/pick', {kind: 'video'}); } catch (e) { say(e.message, true); return null; }
    const it = (res.items || []).find(i => i.ok);
    if (!it) { const bad = (res.items || []).find(i => !i.ok); if (bad) say(bad.error, true); return null; }
    if (it.job) {
      say('⏳ Preparando el video para verlo aquí (solo la primera vez)…', false, 120000);
      for (;;) { await new Promise(r => setTimeout(r, 800)); const j = (await api('/api/job/' + it.job)).job; if (j.status === 'done') { it.clip.token = j.clip.token; break; } if (j.status === 'error') { say(j.error, true); return null; } }
      say('');
    }
    return it.clip;
  },
  close() { this.v.pause(); $('#cutBack').hidden = true; },
  fps() { return this.clip && this.clip.fps ? this.clip.fps : 30; },
  mark(which) {
    const t = Math.round(this.v.currentTime * 1000) / 1000;
    if (which === 'a') { this.a = t; if (this.b != null && this.b <= t) this.b = null; } else { this.b = t; if (this.a == null || this.a >= t) this.a = Math.max(0, t - 5); }
    this.render();
  },
  add() {
    if (this.a == null || this.b == null || this.b - this.a < 0.1) return;
    this.frags.push({clip: this.clip, in: this.a, out: this.b});
    this.a = this.b = null; this.render();
    say(`➕ Fragmento ${this.frags.length} agregado. Marca el siguiente o dale «Poner los fragmentos».`);
  },
  render() {
    const D = this.clip ? this.clip.duration || 1 : 1;
    const mine = this.frags.map((f, i) => [f, i]).filter(([f]) => this.clip && f.clip.path === this.clip.path);
    $('#cutMarks').innerHTML = mine.map(([f, i]) => `<span style="left:${f.in / D * 100}%;width:${Math.max(0.3, (f.out - f.in) / D * 100)}%">${i + 1}</span>`).join('');
    const sel = $('#cutSel');
    sel.hidden = this.a == null;
    if (this.a != null) { const b = this.b ?? this.v.currentTime; sel.style.left = (this.a / D * 100) + '%'; sel.style.width = (Math.max(0, b - this.a) / D * 100) + '%'; }
    $('#cutSelT').textContent = this.a == null ? 'Marca el inicio y el fin' : `${fmt(this.a)} → ${this.b == null ? '…' : fmt(this.b)}${this.b != null ? ` (${fmt(this.b - this.a)})` : ''}`;
    $('#cutAdd').disabled = !(this.a != null && this.b != null && this.b - this.a >= 0.1);
    const multi = new Set(this.frags.map(f => f.clip.path)).size > 1;
    $('#cutList').innerHTML = this.frags.length ? this.frags.map((f, i) => `<div class="cutitem"><b>${i + 1}</b><span>${fmt(f.in)} → ${fmt(f.out)} <span class="muted">(${fmt(f.out - f.in)})${multi ? ' · ' + esc(f.clip.name) : ''}</span></span><button type="button" class="secondary" data-fp="${i}" title="Ver">▶</button><button type="button" class="secondary" data-fx="${i}" title="Quitar de la lista">✕</button></div>`).join('') : '<p class="muted">Marca con <b>[ Inicio aquí</b> (I) y <b>Fin aquí ]</b> (O) y dale <b>➕ Agregar fragmento</b>. Puedes sacar varios de uno o de varios videos.</p>';
    $('#cutCount').textContent = this.frags.length ? `(${this.frags.length} · ${fmt(this.frags.reduce((a, f) => a + f.out - f.in, 0))})` : '';
    $('#cutInsert').disabled = !this.frags.length;
  },
  async insert() {
    if (!P || !this.frags.length) return;
    const segs = this.frags.map(f => { const c = newClip(f.clip); c.in = f.in; c.out = f.out; return c; });
    const where = $('#cutWhere').value;
    const paths = new Set(this.frags.map(f => f.clip.path));
    edit(() => {
      if (where === 'start') P.seq.unshift(...segs);
      else if (where === 'here' && P.seq.length) { const pl = playAt(T); P.seq.splice(pl ? pl.i1 + 1 : P.seq.length, 0, ...segs); }
      else P.seq.push(...segs);
    });
    this.frags = []; this.close();
    say(`✂ ${segs.length} jugada(s) nuevas (${fmt(segs.reduce((a, s) => a + segDur(s), 0))}). Arriba de la línea de tiempo: clic en una para trabajar solo en ella.`, false, 7000);
    // ¿el video completo (la fuente) también está en la línea de tiempo? lo normal es quitarlo y quedarse con las jugadas
    const whole = P.seq.filter(s => s.type !== 'hold' && paths.has(s.path) && !segs.includes(s) && s.in <= 0.5 && s.out >= (s.srcDur || 0) - 0.5);
    if (whole.length) {
      const ids = new Set(whole.map(s => s.id)), nm = P.marks.filter(m => ids.has(m.seg)).length, na = P.audio.filter(a => ids.has(a.seg)).length;
      const ok = await ask('¿Quito el video completo?', `En la línea de tiempo también está el video completo («${whole[0].name}», ${fmt(segDur(whole[0]), 0)}).\nSi lo quito, en tu video final quedan solo las jugadas que cortaste.${nm || na ? `\nSe quitan también ${nm ? nm + ' dibujo(s)' : ''}${nm && na ? ' y ' : ''}${na ? na + ' audio(s)' : ''} que tenías en él.` : ''}\nTu archivo de video no se toca. Se deshace con ↶.`, 'Sí, quitarlo', 'No, dejarlo');
      if (ok) edit(() => { P.seq = P.seq.filter(s => !ids.has(s.id)); P.marks = P.marks.filter(m => !ids.has(m.seg)); P.audio = P.audio.filter(a => !ids.has(a.seg)); });
    }
    sel = {kind: 'seg', id: segs[0].id};
    setFocus(segs[0].grp);
  },
  tick() {
    if ($('#cutBack').hidden || !this.clip) return;
    const D = this.clip.duration || 1;
    $('#cutHead').style.left = (this.v.currentTime / D * 100) + '%';
    $('#cutTime').textContent = `${fmt(this.v.currentTime)} / ${fmt(D)}`;
    $('#cutPlay').textContent = this.v.paused ? '▶' : '⏸';
    if (this.a != null && this.b == null) this.render();
    if (this.stopAt != null && this.v.currentTime >= this.stopAt) { this.v.pause(); this.stopAt = null; }
  },
};
$('#bCut').addEventListener('click', () => Cut.open());
$('#cutClose').addEventListener('click', () => Cut.close());
$('#cutPick').addEventListener('click', async () => { const c = await Cut.pick(); if (c) Cut.setClip(c); });
$('#cutPlay').addEventListener('click', () => (Cut.v.paused ? Cut.v.play().catch(() => {}) : Cut.v.pause()));
$('#cutBackF').addEventListener('click', () => { Cut.v.pause(); Cut.v.currentTime = Math.max(0, Cut.v.currentTime - 1 / Cut.fps()); });
$('#cutFwdF').addEventListener('click', () => { Cut.v.pause(); Cut.v.currentTime = Cut.v.currentTime + 1 / Cut.fps(); });
$('#cutIn').addEventListener('click', () => Cut.mark('a'));
$('#cutOut').addEventListener('click', () => Cut.mark('b'));
$('#cutAdd').addEventListener('click', () => Cut.add());
$('#cutInsert').addEventListener('click', () => Cut.insert());
$('#cutList').addEventListener('click', e => {
  const p = e.target.closest('[data-fp]'), x = e.target.closest('[data-fx]');
  if (p) { const f = Cut.frags[+p.dataset.fp]; if (f.clip.path !== Cut.clip.path) Cut.setClip(f.clip); Cut.v.currentTime = f.in; Cut.stopAt = f.out; Cut.v.play().catch(() => {}); }
  if (x) { Cut.frags.splice(+x.dataset.fx, 1); Cut.render(); }
});
const cutSeek = e => { const r = $('#cutBar').getBoundingClientRect(); Cut.v.currentTime = clamp((e.clientX - r.left) / r.width, 0, 1) * (Cut.clip.duration || 0); };
$('#cutBar').addEventListener('pointerdown', e => { if (!Cut.clip) return; Cut.v.pause(); cutSeek(e); $('#cutBar').setPointerCapture(e.pointerId); $('#cutBar').dataset.drag = '1'; });
$('#cutBar').addEventListener('pointermove', e => { if ($('#cutBar').dataset.drag) cutSeek(e); });
$('#cutBar').addEventListener('pointerup', () => { delete $('#cutBar').dataset.drag; });
document.addEventListener('keydown', e => {
  if ($('#cutBack').hidden || !$('#askBack').hidden || e.target.closest('input, textarea, select')) return;
  const k = e.key;
  if (k === 'Escape') { e.preventDefault(); Cut.close(); }
  else if (k === ' ') { e.preventDefault(); if (e.target.closest('button')) e.target.blur(); $('#cutPlay').click(); }
  else if (Cut.preview) return;
  else if (k === 'i' || k === 'I') Cut.mark('a');
  else if (k === 'o' || k === 'O') Cut.mark('b');
  else if (k === 'Enter') { e.preventDefault(); Cut.add(); }
  else if (k === 'ArrowLeft') { e.preventDefault(); $('#cutBackF').click(); }
  else if (k === 'ArrowRight') { e.preventDefault(); $('#cutFwdF').click(); }
}, true);

// 🔊 sonidos
const preview = new Audio();
function renderSounds(box) {
  box.innerHTML = `<div class="card"><h3>🔊 Sonidos</h3><p>➕ lo pone donde está la aguja. Sonidos libres de uso (CC0).</p>
    ${SOUNDS.map(s => `<div class="snd"><span>${esc(s.name)} <span class="muted">${s.seconds.toFixed(1)} s</span></span><button type="button" class="secondary" data-p="${esc(s.file)}">▶</button><button type="button" data-add="${esc(s.file)}">➕</button></div>`).join('')}</div>`;
  box.querySelectorAll('[data-p]').forEach(b => b.addEventListener('click', () => { preview.src = '/sonidos/' + b.dataset.p; preview.play().catch(() => {}); }));
  box.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => {
    const s = SOUNDS.find(x => x.file === b.dataset.add);
    const a = {id: uid(), kind: 'sfx', file: s.file, name: s.name, len: s.seconds, vol: 1};
    edit(() => { anchor(a, T); P.audio.push(a); }); sel = {kind: 'audio', id: a.id};
  }));
}
function renderHelp(box) {
  box.innerHTML = `<div class="card"><h3>⌨ Atajos</h3><p><b>Espacio</b> reproducir / pausa · <b>← →</b> un cuadro · <b>Shift + ← →</b> 5 segundos · <b>Inicio / Fin</b><br>Los bordes entre el video, el panel y la línea de tiempo se jalan para cambiar su tamaño (doble clic: tamaño normal)<br><b>Ctrl+Z / Ctrl+Y</b> deshacer / rehacer · <b>Supr</b> borra lo elegido<br>Letras de herramientas: ${Object.values(PB.TOOLS).map(t => `<b>${t.key}</b> ${esc(t.name.split(' (')[0])}`).join(' · ')}<br><b>Shift</b> al dibujar: líneas rectas a 15° y figuras parejas.</p></div>
    <div class="card"><h3>🏈 Por jugadas</h3><p>Cada video o fragmento que cortas es una <b>jugada</b> (con sus congelados y cámara lenta). En la barra <b>🏈 Jugadas</b> (arriba de la línea de tiempo) dale clic a una para trabajar solo en ella: su tiempo cuenta desde 0:00, <b>⏮</b> regresa a su inicio, <b>▶</b> se detiene al final y <b>🔁 Repetir</b> la repite. <b>RePág / AvPág</b> cambian de jugada. Doble clic en una jugada para ponerle nombre.</p></div>
    <div class="card"><h3>✂ Cortar y armar</h3><p><b>✂ Cortar video</b>: abre un video largo, marca <b>I</b> (inicio) y <b>O</b> (fin), <b>Enter</b> agrega el fragmento; saca los que quieras y «Poner los fragmentos» los une en la línea de tiempo.<br><b>Quitar un pedazo</b>: <b>Shift + arrastrar</b> en la regla de tiempo y <b>Supr</b> (o «🗑 Quitar este pedazo»).<br><b>🎬 Canal</b>: guarda tu intro, outro y cortinillas y ponlas donde está la aguja o <b>entre cada jugada</b>.<br><b>Transición</b>: elige un tramo y en «Transición al entrar» pon fundido a negro o destello blanco (o en todos los cambios de jugada).</p></div>
    <div class="card"><h3>⏺ Grabar video</h3><p>Es como grabar la pantalla: <b>todo lo que se vea queda en tu video final, segundo a segundo</b>. Pon la aguja en la jugada y dale <b>⏺ Grabar</b>. Empieza <b>congelado</b>: explica y dibuja las rutas (si hablas 20 s, el video final tiene 20 s de cuadro quieto con tu voz). <b>Espacio</b> hace que corra la jugada y la vuelve a congelar, <b>← →</b> 5 s, <b>S</b> cámara lenta, <b>D</b> pizarra, <b>Supr</b> limpia, <b>Esc</b> termina. No se sale del fragmento: al llegar a su final se queda congelado. Al terminar, todo queda en la línea de tiempo por si quieres corregir algo.</p></div>
    <div class="card"><h3>⬆ YouTube</h3><p>Exporta MP4 1080p (H.264 + AAC, como lo recomienda YouTube). Al exportar eliges dónde guardarlo (la próxima vez abre en la última carpeta que usaste). La 🖼 miniatura sale en 1280×720.</p></div>`;
}

// ---------- 🔴 modo en vivo (telestrador) ----------
// El video corre; congelar, cámara lenta, regresar y la pizarra van armando tramos; los dibujos guardan su momento;
// tu voz se graba completa. Al terminar, todo se vuelve tramos/dibujos/voz normales y se puede editar.
const Live = {
  on: false, layout: 'video', marks: [], pieces: [], cur: null, rate: 1, paused: false, rec: null, chunks: [], stream: null,
  now() { return (performance.now() - this.wall0) / 1000; },
  async start() {
    if (!P || !P.seq.length) return;
    pause();
    let info = segAt(T);
    if (info.seg.type === 'hold') {  // en un congelado: arranca en el siguiente video
      const next = P.seq.slice(info.i + 1).find(s => s.type !== 'hold');
      if (!next) { say('Pon la aguja sobre un tramo de video (no en un congelado).'); return; }
      setT(segStart(next.id) + 0.01); info = segAt(T);
    }
    if (info.seg.missing || !info.seg.token) { say('Ese video no se puede reproducir todavía.', true); return; }
    const choice = await dialog({title: '⏺ Grabar video', body: `Todo lo que se vea en la pantalla queda en tu video final, segundo a segundo, desde ${fmt(T)} (${info.seg.name}).\n\nEmpieza CONGELADO: explica y dibuja las rutas; el cuadro quieto también se graba.\nEspacio = que corra / congelar · ← → 5 s · S cámara lenta · D pizarra · Supr limpia · Esc termina.`,
      buttons: [{label: 'Cancelar', cls: 'secondary', value: null}, {label: 'Sin voz', cls: 'secondary', value: 'mute'}, {label: '🎙 Con mi voz', value: 'voice'}]});
    if (!choice) return;
    this.stream = null; this.rec = null; this.chunks = [];
    if (choice === 'voice') {
      try { this.stream = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}}); }
      catch (_) { say('No se pudo usar el micrófono (revisa que esté conectado y que Windows le dé permiso). Sigo sin voz.', true, 7000); }
    }
    this.seg = info.seg; this.v = videoFor(info.seg); this.src0 = srcTime(info, T); this.T0 = T; this.layout = layoutOf(info.seg);
    this.board = boardOf(info.seg); this.marks = []; this.pieces = []; this.rate = 1; this.paused = true;
    this.lo = info.seg.type === 'hold' ? 0 : info.seg.in; this.hi = info.seg.type === 'hold' ? (info.seg.srcDur || 1e9) : info.seg.out;  // no se sale del fragmento
    this.v.currentTime = this.src0; this.v.playbackRate = 1;
    this.v.muted = !info.seg.srcAudio || +info.seg.vol === 0; this.v.volume = clamp(info.seg.vol ?? 1, 0, 1);
    $('#liveCount').hidden = false;
    for (const n of ['3', '2', '1']) { $('#liveCount').textContent = n; await new Promise(r => setTimeout(r, 700)); }
    $('#liveCount').hidden = true;
    if (this.stream) {
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
      this.rec = new MediaRecorder(this.stream, mime ? {mimeType: mime} : {});
      this.rec.ondataavailable = e => { if (e.data.size) this.chunks.push(e.data); };
      this.rec.start(500);
    }
    this.on = true; this.wall0 = performance.now();
    this.cur = {type: 'hold', at: this.src0, t: 0, layout: this.layout};  // arranca congelado: tú decides cuándo corre
    $('#liveBar').hidden = false; document.body.classList.add('live');
    if (document.activeElement) document.activeElement.blur();
    this.ui();
  },
  close() {
    const t = this.now(), c = this.cur;
    if (c.type === 'clip') { c.out = this.v.currentTime; if (c.out - c.in > 0.04) this.pieces.push(c); }
    else { c.dur = t - c.t; if (c.dur > 0.05) this.pieces.push(c); }
    this.cur = null;
  },
  open() {
    const t = this.now(), at = this.v.currentTime;
    this.cur = this.paused ? {type: 'hold', at, t, layout: this.layout} : {type: 'clip', in: at, speed: this.rate, t, layout: this.layout};
  },
  pause() {
    if (this.paused && this.v.currentTime >= this.hi - 0.06) { say('Ya llegaste al final de este fragmento: regresa con ← o termina con Esc (⏹).'); return; }
    this.close(); this.paused = !this.paused;
    if (this.paused) this.v.pause(); else { this.v.playbackRate = this.rate; this.v.play().catch(() => {}); }
    this.open(); this.ui();
  },
  slow() {
    this.rate = this.rate === 1 ? 0.5 : 1;
    if (!this.paused) { this.close(); this.v.playbackRate = this.rate; this.v.muted = this.v.muted || this.rate !== 1; this.open(); }
    if (this.rate === 1) this.v.muted = !this.seg.srcAudio || +this.seg.vol === 0; else this.v.muted = true;
    this.ui();
  },
  back() { this.jump(-5); },
  fwd() { this.jump(5); },
  jump(d) { this.close(); this.v.currentTime = clamp(this.v.currentTime + d, this.lo, this.hi - 0.05); this.open(); },
  toggleBoard() {
    this.close();
    this.layout = this.layout === 'video' ? (layoutOf(this.seg) !== 'video' ? layoutOf(this.seg) : ($('#layoutSel').value || 'lr')) : 'video';
    this.open(); this.ui();
  },
  clear() { const t = this.now(); this.marks.forEach(m => { if (m.end == null) m.end = t; }); },
  addMark(m) { const t = this.now(); m.liveT = Math.max(0, t - (m.animDur || 0)); m.end = null; this.marks.push(m); },
  tick() {
    if (!this.on) return;
    const t = this.now();
    T = this.T0 + t;
    $('#liveTime').textContent = fmt(t, 0);
    if (!this.paused && (this.v.ended || this.v.currentTime >= this.hi - 0.03)) this.pause();  // se acabó el fragmento: queda congelado (y se sigue grabando)
  },
  draw(ctx) {
    const fake = {...this.seg, layout: this.layout, board: this.board};
    drawBase(ctx, {seg: fake}, this.v);
    const t = this.now();
    const list = this.marks.map(m => ({...m, T0: m.liveT, dur: (m.end ?? 1e9) - m.liveT}));
    PB.drawAll(ctx, list, t, {layout: this.layout});
    if (Draw.draft) PB.drawAll(ctx, [{...Draw.draft, T0: t, dur: 9999, anim: 'none'}], t, {layout: this.layout});
  },
  ui() {
    $('#lPause').textContent = this.paused ? '▶ Que corra' : '⏸ Congelar';
    $('#liveState').textContent = this.paused ? '❄ congelado' : this.rate !== 1 ? '🐢 lenta' : '▶ corriendo';
    $('#lSlow').classList.toggle('on', this.rate !== 1);
    $('#lBoard').classList.toggle('on', this.layout !== 'video');
    transportUI();
  },
  async stop() {
    if (!this.on) return;
    this.close(); this.on = false; this.v.pause(); const end = this.now();
    $('#liveBar').hidden = true; document.body.classList.remove('live');
    let blob = null;
    if (this.rec) {
      await new Promise(r => { this.rec.onstop = r; this.rec.stop(); });
      blob = new Blob(this.chunks, {type: this.rec.mimeType || 'audio/webm'});
    }
    if (this.stream) this.stream.getTracks().forEach(tr => tr.stop());
    const pieces = this.pieces;
    if (!pieces.length) { say('No se grabó nada.'); return; }
    let voice = null;
    if (blob && blob.size > 2000) {
      say('⏳ Guardando tu voz…', false, 20000);
      try { voice = await upload('/api/voice/upload?project=' + P.id, 'voice', blob); } catch (e) { say('No se pudo guardar la voz: ' + e.message, true, 8000); }
    }
    const s = this.seg, i = P.seq.indexOf(s), lastSrc = this.v.currentTime;
    edit(() => {
      const base = {grp: s.grp || uid(), path: s.path, name: s.name, token: s.token, playable: s.playable, srcAudio: s.srcAudio, w: s.w, h: s.h, fps: s.fps, srcDur: s.srcDur, vol: s.vol ?? 1, zoom: s.zoom ? {...s.zoom} : null};
      const before = this.src0 - s.in > 0.05 ? {...JSON.parse(JSON.stringify(s)), id: uid(), token: s.token, out: num(this.src0, 3)} : null;
      const segs = pieces.map(p => p.type === 'clip'
        ? {...base, id: uid(), type: 'clip', in: num(p.in, 3), out: num(p.out, 3), speed: p.speed, layout: p.layout, board: {...this.board}}
        : {...base, id: uid(), type: 'hold', at: num(p.at, 3), dur: num(p.dur, 2), layout: p.layout, board: {...this.board}});
      const after = s.type !== 'hold' && s.out - lastSrc > 0.05 && lastSrc >= this.src0 ? {...JSON.parse(JSON.stringify(s)), id: uid(), token: s.token, in: num(lastSrc, 3)} : null;
      const beforeDur = before ? segDur(before) : 0;
      for (const it of [...P.marks, ...P.audio]) {  // lo que ya estaba en ese tramo
        if (it.seg !== s.id) continue;
        if (before && it.at < beforeDur) it.seg = before.id;
        else if (after) { it.seg = after.id; it.at = Math.max(0, (s.in + it.at * (s.speed || 1) - lastSrc) / (s.speed || 1)); }
        else { it.seg = segs[segs.length - 1].id; it.at = 0; }
      }
      P.seq.splice(i, 1, ...[before, ...segs, after].filter(Boolean));
      const pieceAt = lt => { let k = pieces.findIndex((p, j) => lt >= p.t && (j === pieces.length - 1 || lt < pieces[j + 1].t)); return k < 0 ? 0 : k; };
      for (const m of this.marks) {
        const k = pieceAt(m.liveT), p = pieces[k];
        const mm = {...m, seg: segs[k].id, at: num(Math.min(m.liveT - p.t, segDur(segs[k]) - 0.05), 3), dur: num(Math.max(0.3, (m.end ?? end) - m.liveT), 2)};
        delete mm.liveT; delete mm.end;
        P.marks.push(mm);
      }
      if (voice) P.audio.push({id: uid(), kind: 'voice', file: voice.file, url: voice.url, name: 'Voz de la grabación', duration: voice.duration, len: voice.duration, vol: 1, seg: segs[0].id, at: 0});
    });
    setT(segStart(P.seq[i + (P.seq[i] && this.src0 - s.in > 0.05 ? 1 : 0)].id) || 0);
    say(`✅ Grabación lista: ${pieces.length} tramo(s), ${this.marks.length} dibujo(s)${voice ? ' y tu voz' : ''}. Ya puedes corregir todo en la línea de tiempo.`, false, 7000);
  },
};
$('#bLive').addEventListener('click', e => { e.currentTarget.blur(); if (!Live.on) Live.start(); });
$('#lPause').addEventListener('click', () => Live.pause());
$('#lSlow').addEventListener('click', () => Live.slow());
$('#lBack').addEventListener('click', () => Live.back());
$('#lFwd').addEventListener('click', () => Live.fwd());
$('#lBoard').addEventListener('click', () => Live.toggleBoard());
$('#lClear').addEventListener('click', () => Live.clear());
$('#lStop').addEventListener('click', () => Live.stop());

// ---------- 🎙 narrar sobre lo que ya está editado ----------
const Voice = {
  rec: null, stream: null, chunks: [], T0: 0, growId: null, stopping: false, marks: [],
  fixMarks() {  // lo dibujado en el congelado dura hasta el final de la jugada (que se recorrió mientras hablabas)
    for (const id of this.marks) { const m = P.marks.find(x => x.id === id), A = m && absT(m), pl = m && playAt(A); if (pl) m.dur = Math.max(0.3, num(pl.end - A, 2)); }
    this.marks = [];
  },
  // explain = true: «🗣 Explicar aquí»: congela el cuadro en la aguja y el congelado dura lo que hables (Espacio: que siga la jugada)
  async toggle(explain = false) {
    if (this.rec) return this.stop();
    if (!P || !P.seq.length) return;
    try { this.stream = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}}); }
    catch (_) { say('No se pudo usar el micrófono (revisa que esté conectado y que Windows le dé permiso).', true, 7000); return; }
    pause();
    if (T >= total() - 0.1 && !explain) setT(Focus ? view()[0] + 0.001 : 0);
    this.growId = null; this.marks = []; this.explained = false;
    let info = segAt(T);
    if (explain) {
      if (info.seg.type !== 'hold') { freezeAt(T, 0.5); info = segAt(T); }
      if (info.seg.type === 'hold') { snapshot(); this.growId = info.seg.id; }
    } else if (info.seg.type === 'hold' && T - info.start < 0.3) { snapshot(); this.growId = info.seg.id; }  // narrar desde el inicio de un congelado: también crece
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
    this.chunks = []; this.rec = new MediaRecorder(this.stream, mime ? {mimeType: mime} : {});
    this.rec.ondataavailable = e => { if (e.data.size) this.chunks.push(e.data); };
    this.explained = !!this.growId;
    this.T0 = T; this.rec.start(250); play();
    this.ui();
    if (this.growId) say('🎙 Grabando. El cuadro se queda congelado mientras hablas y dibujas las rutas. Dale Espacio cuando quieras que arranque la jugada (sigues grabando); ⏹ para terminar.', false, 9000);
  },
  release() {  // Espacio: termina el congelado justo aquí y la jugada sigue, sin dejar de grabar
    if (!this.growId) return;
    const s = P.seq.find(x => x.id === this.growId), st = s && segStart(s.id);
    if (s && st != null) { s.dur = Math.max(0.3, Math.round((T - st) * 1000) / 1000); T = st + s.dur + 0.0005; }
    this.growId = null; this.fixMarks(); this.ui(); renderTimeline();
  },
  ui() {
    const b = $('#bVoice'), e = $('#bExplain'); if (!e) { b.textContent = this.rec ? '⏹ Terminar narración' : '🎙 Narrar'; b.classList.toggle('rec', !!this.rec); return; }
    b.textContent = this.rec ? '⏹ Terminar narración' : '🎙 Narrar'; b.classList.toggle('rec', !!this.rec);
    e.textContent = this.rec && this.growId ? '▶ Que siga la jugada' : '🗣 Explicar aquí'; e.disabled = !!this.rec && !this.growId;
  },
  async stop() {
    if (!this.rec || this.stopping) return;
    this.stopping = true;
    if (this.growId) { const s = P.seq.find(x => x.id === this.growId), st = s && segStart(s.id); if (s && st != null && T > st) s.dur = Math.max(0.3, Math.round((T - st) * 1000) / 1000); }
    const rec = this.rec, grew = this.explained; this.growId = null; this.fixMarks(); pause();
    await new Promise(r => { rec.onstop = r; rec.stop(); });
    this.rec = null; this.stopping = false;
    this.stream.getTracks().forEach(t => t.stop());
    this.ui();
    const blob = new Blob(this.chunks, {type: rec.mimeType || 'audio/webm'});
    if (blob.size < 2000) { if (grew) changed(); return; }
    try {
      const v = await upload('/api/voice/upload?project=' + P.id, 'voice', blob);
      const a = {id: uid(), kind: 'voice', file: v.file, url: v.url, name: grew ? 'Explicación' : 'Narración', duration: v.duration, len: v.duration, vol: 1};
      if (grew) { anchor(a, this.T0); P.audio.push(a); changed(); } else edit(() => { anchor(a, this.T0); P.audio.push(a); });
      say(grew ? '🗣 Explicación agregada: el congelado dura lo que hablaste.' : '🎙 Narración agregada.');
    } catch (e) { say(e.message, true); if (grew) changed(); }
  },
};
$('#bVoice').addEventListener('click', () => Voice.toggle(false));
$('#bExplain') && $('#bExplain').addEventListener('click', () => { if (Voice.rec && Voice.growId) Voice.release(); else if (!Voice.rec) Voice.toggle(true); });

// ---------- ⬆ exportar para YouTube ----------
let exporting = null;
async function exportVideo() {
  if (!P || !P.seq.length || exporting) return;
  if (P.seq.some(s => s.missing)) { say('Hay videos que ya no están en su carpeta: búscalos (📂) o quítalos antes de exportar.', true, 7000); return; }
  pause(); dirty = true; await save();
  say('💾 Elige dónde guardar el video…', false, 60000);
  let pick;
  try { pick = await api('/api/pick-save', {kind: 'video', name: P.name}); } catch (e) { say(e.message, true); return; }
  say('');
  if (!pick.save) return;  // canceló «Guardar como»
  const fps = P.fps || 30, tot = total(), N = Math.ceil(tot * fps);
  const back = $('#expBack'); back.hidden = false; $('#expTitle').textContent = '⬆ Exportando para YouTube…'; $('#expBar').style.width = '0%';
  $('#expActs').innerHTML = '<button type="button" class="secondary" id="expCancel">Cancelar</button>';
  const job = exporting = {cancel: false, id: null};
  $('#expCancel').onclick = () => { job.cancel = true; if (job.id) api('/api/export/cancel', {id: job.id}).catch(() => {}); };
  const close = () => { back.hidden = true; exporting = null; };
  try {
    job.id = (await api('/api/export/begin', {project: P, fps, save: pick.save})).id;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'), marks = marksAbs(), frames = [];
    let prev = null;
    for (let n = 0; n < N; n++) {
      if (job.cancel) throw new Error('Cancelado.');
      const t = n / fps, info = segAt(t), lay = layoutOf(info.seg), L = PB.LAYOUTS[lay];
      const tr = transAt(t);
      const sig = lay + (L.board ? JSON.stringify(boardOf(info.seg)) : '') + PB.signature(marks, t, lay) + (tr ? tr.color + Math.round(tr.a * 60) : '');
      if (sig !== prev) {
        ctx.clearRect(0, 0, W, H);
        if (L.board) PB.drawField(ctx, L.board, L.orient, boardOf(info.seg));
        PB.drawAll(ctx, marks, t, {layout: lay});
        drawTrans(ctx, t);
        const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
        await upload(`/api/export/frame?id=${job.id}&n=${n}`, 'frame', blob);
        frames.push(n); prev = sig;
      }
      if (n % 20 === 0) {
        $('#expMsg').textContent = `Dibujando la capa de trazos… ${fmt(t, 0)} de ${fmt(tot, 0)}`;
        $('#expBar').style.width = (n / N * 35) + '%';
        await new Promise(r => setTimeout(r, 0));
      }
    }
    await api('/api/export/end', {id: job.id, frames, total: N});
    for (;;) {
      await new Promise(r => setTimeout(r, 700));
      const j = (await api('/api/job/' + job.id)).job;
      $('#expMsg').textContent = j.message || 'Armando el video…';
      $('#expBar').style.width = (35 + j.progress * 65) + '%';
      if (j.status === 'error') throw new Error(j.error);
      if (j.status === 'done') {
        $('#expTitle').textContent = '✅ Listo para YouTube';
        $('#expMsg').innerHTML = `<b>${esc(j.name)}</b><br>en ${esc(j.folder || '')}<br>MP4 1080p · H.264 + AAC · ${fps} cuadros/s. Súbelo tal cual a YouTube.`;
        $('#expBar').style.width = '100%';
        $('#expActs').innerHTML = '<button type="button" class="secondary" id="expClose">Cerrar</button><button type="button" id="expShow">📂 Mostrar en la carpeta</button>';
        $('#expClose').onclick = close;
        $('#expShow').onclick = () => api('/api/reveal', {path: j.file}).catch(() => {});
        exporting = null;
        return;
      }
    }
  } catch (e) {
    $('#expTitle').textContent = job.cancel ? 'Exportación cancelada' : '⚠ No se pudo exportar';
    $('#expMsg').textContent = job.cancel ? 'No se guardó ningún video.' : e.message;
    $('#expActs').innerHTML = '<button type="button" id="expClose">Cerrar</button>';
    $('#expClose').onclick = close;
    exporting = null;
  }
}
$('#bExport').addEventListener('click', exportVideo);
$('#bThumb').addEventListener('click', async () => {
  if (!P || !P.seq.length) return;
  pause();
  say('💾 Elige dónde guardar la miniatura…', false, 60000);
  let pick;
  try { pick = await api('/api/pick-save', {kind: 'thumb', name: P.name}); } catch (e) { say(e.message, true); return; }
  say('');
  if (!pick.save) return;
  const cv = document.createElement('canvas'); cv.width = 1280; cv.height = 720;
  const ctx = cv.getContext('2d'); ctx.scale(1280 / W, 720 / H);
  const info = segAt(T); drawBase(ctx, info, videoFor(info.seg));
  PB.drawAll(ctx, marksAbs(), T, {layout: layoutOf(info.seg)});
  try {
    const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
    const d = await upload('/api/thumb?save=' + encodeURIComponent(pick.save), 'thumb', blob);
    say(`🖼 Miniatura guardada: ${d.name} (en ${d.folder})`, false, 7000);
  } catch (e) { say(e.message, true); }
});

// ---------- proyectos ----------
let INFO = {};
async function renderHome() {
  $('#home').hidden = false; $('#editor').hidden = true; document.body.classList.remove('editing');
  ['#pName', '#bHome', '#bThumb', '#bExport'].forEach(q => { $(q).hidden = true; }); $('#saved').textContent = '';
  let list = [];
  try { list = (await api('/api/projects')).projects; } catch (e) { say(e.message, true); }
  $('#plist').innerHTML = list.length ? list.map(p => `<div class="pcard"><b>${esc(p.name)}</b><small>${new Date(p.updated * 1000).toLocaleString('es-MX', {dateStyle: 'medium', timeStyle: 'short'})} · ${fmt(p.duration, 0)} · ${p.clips} tramo(s) · ${p.marks} dibujo(s)</small>
    <div class="row"><button type="button" data-open="${p.id}">Abrir</button><button type="button" class="secondary" data-del="${p.id}" title="Borrar proyecto">🗑</button></div></div>`).join('')
    : '<div class="empty">Todavía no tienes jugadas. Escribe un nombre arriba y crea la primera.</div>';
  $('#homeInfo').textContent = INFO.projects ? `Tus proyectos se guardan en ${INFO.projects}. Los videos y miniaturas los guardas donde tú elijas.` : '';
}
$('#plist').addEventListener('click', async e => {
  const o = e.target.closest('[data-open]'), d = e.target.closest('[data-del]');
  if (o) openProject(o.dataset.open);
  if (d) {
    const card = d.closest('.pcard'), name = card.querySelector('b').textContent;
    const ok = await ask('¿Borrar este proyecto?', `«${name}»\n\nSe borra: el proyecto (tramos, dibujos, tiempos) y las grabaciones de tu voz.\nNo se borra: tus videos originales ni los videos que ya exportaste.`, '🗑 Borrar', 'Cancelar', true);
    if (!ok) return;
    try { await api('/api/project/delete', {id: d.dataset.del}); renderHome(); } catch (err) { say(err.message, true); }
  }
});
$('#bNew').addEventListener('click', async () => {
  try { const d = await api('/api/project/new', {name: $('#newName').value}); $('#newName').value = ''; openProject(d.project.id); } catch (e) { say(e.message, true); }
});
$('#newName').addEventListener('keydown', e => { if (e.key === 'Enter') $('#bNew').click(); });
async function openProject(id) {
  let d;
  try { d = await api('/api/project?id=' + encodeURIComponent(id)); } catch (e) { say(e.message, true); return; }
  P = d.project; P.marks = P.marks || []; P.audio = P.audio || []; P.seq = P.seq || [];
  T = 0; sel = null; undoStack = []; redoStack = []; dirty = false; pxsAuto = true; playing = false; Focus = null;
  VIDEOS.forEach(v => { v.pause(); v.removeAttribute('src'); v.load(); v.remove(); }); VIDEOS.clear(); AUDIOS.clear();
  $('#home').hidden = true; $('#editor').hidden = false; document.body.classList.add('editing');
  ['#pName', '#bHome', '#bThumb', '#bExport'].forEach(q => { $(q).hidden = false; });
  $('#pName').value = P.name; $('#saved').textContent = '✓ Guardado';
  playerNo = 1 + P.marks.filter(m => m.tool === 'player' && /^\d+$/.test(m.label || '')).reduce((a, m) => Math.max(a, +m.label), 0);
  const paths = [...new Set(P.seq.filter(s => s.needs_proxy).map(s => s.path))];
  for (const p of paths) { try { const r = await api('/api/import', {path: p}); if (r.job) waitProxy(r.job, p); } catch (_) {} }
  setSideTab('sel'); renderAll();
}
$('#bHome').addEventListener('click', async () => { if (Live.on) return; pause(); await save(); P = null; renderHome(); });
$('#pName').addEventListener('change', e => { const v = e.target.value.trim(); if (v) edit(() => { P.name = v.slice(0, 80); }); else e.target.value = P.name; });

function renderAll() { if (!P) return; renderTimeline(); renderSide(); transportUI(); }

// ---------- teclado ----------
document.addEventListener('keyup', e => { if (e.key === ' ' && P && !e.target.closest('input, textarea, select')) e.preventDefault(); });
document.addEventListener('keydown', e => {
  if (!P || !$('#askBack').hidden || !$('#expBack').hidden || !$('#cutBack').hidden) return;
  if (e.target.closest('input, textarea, select')) return;
  const k = e.key;
  if (k === ' ' && e.target.closest('button')) e.target.blur();  // que la barra espaciadora no «presione» el botón que tenía el foco
  if (Live.on) {  // en vivo las letras siguen eligiendo herramienta; los controles usan teclas que no son de herramientas
    if (k === ' ') { e.preventDefault(); Live.pause(); return; }
    if (k === 's' || k === 'S') { Live.slow(); return; }
    if (k === 'ArrowLeft') { e.preventDefault(); Live.back(); return; }
    if (k === 'ArrowRight') { e.preventDefault(); Live.fwd(); return; }
    if (k === 'd' || k === 'D') { Live.toggleBoard(); return; }
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); Live.clear(); return; }
    if (k === 'Escape') { Live.stop(); return; }
    const lt = Object.entries(PB.TOOLS).find(([key, t]) => t.key === k.toUpperCase() && key !== 'select');
    if (lt) { style.tool = lt[0]; renderTools(); }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'Z')) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.ctrlKey || e.metaKey) && (k === 'y' || k === 'Y')) { e.preventDefault(); redo(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (k === ' ' && Voice.rec && Voice.growId) { e.preventDefault(); Voice.release(); return; }  // narrando: Espacio = que siga la jugada (no pausa)
  if (k === ' ') { e.preventDefault(); playing ? pause() : play(); return; }
  if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); pause(); setT(T + (k === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 5 : 1 / (P.fps || 30))); return; }
  if (k === 'Home') { e.preventDefault(); pause(); setT(view()[0] + (Focus ? 0.001 : 0)); return; }
  if (k === 'End') { e.preventDefault(); pause(); setT(view()[1] - (Focus ? 0.001 : 0)); return; }
  if (k === 'PageDown' || k === 'PageUp') { e.preventDefault(); stepPlay(k === 'PageDown' ? 1 : -1); return; }
  if ((k === 'Delete' || k === 'Backspace') && Range.on()) { e.preventDefault(); Range.remove(); return; }
  if ((k === 'Delete' || k === 'Backspace') && sel) {
    e.preventDefault();
    if (sel.kind === 'mark') edit(() => { P.marks = P.marks.filter(m => m.id !== sel.id); sel = null; });
    else if (sel.kind === 'audio') edit(() => { P.audio = P.audio.filter(a => a.id !== sel.id); sel = null; });
    else { const b = $('#sDel'); if (b) b.click(); }
    return;
  }
  if (k === 'Escape') { sel = null; renderAll(); return; }
  const tool = Object.entries(PB.TOOLS).find(([, t]) => t.key === k.toUpperCase());
  if (tool) { style.tool = tool[0]; renderTools(); }
});

// ---------- actualizaciones y arranque ----------
// Busca al abrir la app y cada hora; «🔄 Buscar actualización» busca en ese momento y siempre dice el resultado.
let updManual = false, installing = false;
async function pollUpdate() {
  let u;
  try { u = await api('/api/update'); } catch (_) {
    if (installing) {  // como EC-Tube: la app se cerró para actualizarse; la versión nueva abre su propia ventana y esta se cierra
      $('#updateBox').hidden = false; $('#updateButton').hidden = true;
      $('#updateText').textContent = 'Instalando la versión nueva… se abrirá una ventana nueva. Esta se cierra sola.';
      VIDEOS.forEach(v => v.pause());
      setTimeout(() => window.close(), 1500);
    }
    return;
  }
  installing = u.state === 'installing';
  const box = $('#updateBox'), btn = $('#bCheckUpd');
  $('#verLabel').textContent = 'v' + (u.current || INFO.version || '');
  btn.disabled = u.state === 'checking' || u.state === 'downloading' || u.state === 'installing';
  $('#updIcon').textContent = u.state === 'checking' ? '⏳' : '🔄';
  btn.querySelector('.t').textContent = u.state === 'checking' ? ' Buscando…' : u.state === 'error' ? ' Buscar actualización (falló)' : ' Buscar actualización';
  btn.title = u.state === 'error' ? (u.error || '') + ' Dale para intentar otra vez.' : 'Buscar actualización: revisa en internet si hay una versión nueva de EC-Playbook';
  if (u.state === 'available') { box.hidden = false; $('#updateText').textContent = `Hay versión nueva: ${u.latest} (tienes ${u.current})` + (u.busy ? ' ⏳ ' + u.busy : ''); $('#updateButton').hidden = false; $('#updateButton').disabled = !!u.busy; }
  else if (u.state === 'downloading') { box.hidden = false; $('#updateText').textContent = `Bajando ${u.latest}… ${u.percent ?? ''}%`; $('#updateButton').hidden = true; }
  else if (u.state === 'installing') { box.hidden = false; $('#updateText').textContent = `Instalando ${u.latest}… la app se cierra y se vuelve a abrir sola.`; $('#updateButton').hidden = true; }
  else box.hidden = true;
  if (updManual && !['checking', 'downloading', 'installing'].includes(u.state)) {
    updManual = false;
    if (u.state === 'uptodate') say(`✅ Ya tienes la versión más nueva (${u.current}).`);
    else if (u.state === 'available') say(`⬆ Hay versión nueva: ${u.latest}. Dale «⬆ Actualizar» arriba.`, false, 6000);
    else if (u.state === 'error') say(u.error || 'No se pudo buscar actualización (¿sin internet?).', true, 7000);
  } else if (u.error && u.state === 'available') say(u.error, true);
  if (['checking', 'downloading', 'installing'].includes(u.state)) setTimeout(pollUpdate, u.state === 'checking' ? 700 : 1000);
}
async function checkUpdate(manual) {
  updManual = manual;
  try { await api('/api/update/check', {}); } catch (e) { if (manual) say(e.message, true); }
  setTimeout(pollUpdate, 300);
}
$('#bCheckUpd').addEventListener('click', () => checkUpdate(true));
$('#updateButton').addEventListener('click', async () => {
  if (exporting) { say('Espera a que termine de exportar.'); return; }
  if (Live.on) { say('Termina primero el modo en vivo (⏹ Terminar) para no perder la grabación.'); return; }
  if (Voice.rec) { say('Termina primero la narración (⏹ Terminar narración) para no perder tu voz.'); return; }
  pause(); dirty = true; await save();  // tu proyecto queda guardado antes de cerrar
  try { await api('/api/update/install', {}); installing = true; pollUpdate(); } catch (e) { say(e.message, true); }
});
window.addEventListener('beforeunload', () => {
  if (P && dirty) { try { fetch('/api/project/save', {method: 'POST', keepalive: true, headers: {'Content-Type': 'application/json'}, body: JSON.stringify({project: P})}); } catch (_) {} }
});
(async function init() {
  try { INFO = await api('/api/info'); } catch (_) {}
  document.title = 'EC-Playbook ' + (INFO.version || '');
  try { SOUNDS = await (await fetch('/sonidos/sonidos.json')).json(); } catch (_) { SOUNDS = []; }
  await loadForms();
  await loadChannel();
  renderTools();
  renderHome();
  setInterval(() => fetch('/api/ping').catch(() => {}), 20000);
  checkUpdate(false);  // al abrir la app
  setInterval(pollUpdate, 60000);
  requestAnimationFrame(tick);
})();
