// EC-Playbook — la pizarra: cómo se dibuja cada trazo en el tiempo (vista previa y exportación usan esto mismo).
// Coordenadas en el cuadro de salida 1920×1080. Un trazo (mark):
// {id, tool, pts:[[x,y]…], color, width, dash, fill, head:'arrow'|'block'|'none', text, label,
//  T0 (tiempo absoluto, lo pone la app), dur, anim:'draw'|'pop'|'fade'|'none', animDur, keys:[[t,dx,dy]…] (t relativo al inicio)}
(function () {
  'use strict';
  const W = 1920, H = 1080;
  const TOOLS = {
    select: {name: 'Seleccionar / mover', key: 'V', icon: '🖐'},
    pen: {name: 'Lápiz libre (trazo a mano)', key: 'P', icon: '✏️', path: true},
    arrow: {name: 'Flecha recta', key: 'A', icon: '➜', two: true, head: 'arrow'},
    route: {name: 'Ruta (curva con flecha)', key: 'R', icon: '↪', path: true, head: 'arrow'},
    motion: {name: 'Motion (punteado)', key: 'M', icon: '⇢', path: true, head: 'arrow', dash: true},
    block: {name: 'Bloqueo (⊥)', key: 'B', icon: '⊥', two: true, head: 'block'},
    line: {name: 'Línea', key: 'L', icon: '╱', two: true},
    circle: {name: 'Círculo', key: 'C', icon: '◯', box: true},
    rect: {name: 'Cuadro', key: 'Q', icon: '▭', box: true},
    tri: {name: 'Triángulo', key: 'T', icon: '△', box: true},
    xmark: {name: 'X (defensa)', key: 'X', icon: '✕', dot: true},
    omark: {name: 'O (ofensiva)', key: 'O', icon: '○', dot: true},
    player: {name: 'Jugador con número', key: 'J', icon: '⑦', dot: true},
    spot: {name: 'Reflector (oscurece lo demás)', key: 'F', icon: '🔦', box: true},
    zone: {name: 'Zona (área pintada)', key: 'Z', icon: '▨', path: true, closed: true},
    text: {name: 'Texto', key: 'E', icon: '🅣', dot: true},
    los: {name: 'Línea de golpeo (azul)', key: 'G', icon: '┃', two: true, field: '#2b7bff'},
    fd: {name: 'Primera y diez (amarilla)', key: 'Y', icon: '┃', two: true, field: '#ffd400'},
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ease = t => 1 - Math.pow(1 - clamp(t, 0, 1), 3);

  // dónde está el trazo en el tiempo t (relativo): los «📍 puntos de seguimiento» lo mueven con el jugador
  function offset(m, t) {
    const k = m.keys;
    if (!k || !k.length) return [0, 0];
    if (t <= k[0][0]) return [k[0][1], k[0][2]];
    for (let i = 1; i < k.length; i++) {
      if (t <= k[i][0]) {
        const a = k[i - 1], b = k[i], f = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
        return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
      }
    }
    const z = k[k.length - 1];
    return [z[1], z[2]];
  }

  // qué tanto se ve: progreso de la animación de entrada (0..1) y transparencia (con salida suave)
  function state(m, T) {
    const t = T - m.T0, dur = m.dur == null ? 5 : m.dur;
    if (t < 0 || t > dur) return null;
    const ad = m.anim === 'none' ? 0 : Math.max(0.05, m.animDur || (m.anim === 'draw' ? 0.6 : 0.3));
    const p = ad ? clamp(t / ad, 0, 1) : 1;
    const out = Math.min(0.25, dur / 4);
    const alpha = t > dur - out ? clamp((dur - t) / out, 0, 1) : 1;
    return {t, p, alpha: m.anim === 'fade' ? alpha * ease(p) : alpha};
  }

  function smooth(pts) {  // Chaikin: las rutas a mano se ven como las de la TV
    if (pts.length < 3) return pts;
    let a = pts;
    for (let r = 0; r < 2; r++) {
      const b = [a[0]];
      for (let i = 0; i < a.length - 1; i++) {
        const [x0, y0] = a[i], [x1, y1] = a[i + 1];
        b.push([x0 * 0.75 + x1 * 0.25, y0 * 0.75 + y1 * 0.25], [x0 * 0.25 + x1 * 0.75, y0 * 0.25 + y1 * 0.75]);
      }
      b.push(a[a.length - 1]);
      a = b;
    }
    return a;
  }

  function partial(pts, p) {  // los primeros p (0..1) del recorrido
    if (p >= 1 || pts.length < 2) return pts;
    const L = [0];
    for (let i = 1; i < pts.length; i++) L.push(L[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const goal = L[L.length - 1] * p, out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      if (L[i] >= goal) {
        const f = (goal - L[i - 1]) / Math.max(1e-6, L[i] - L[i - 1]);
        out.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f]);
        return out;
      }
      out.push(pts[i]);
    }
    return out;
  }

  function strokePath(ctx, pts, closed) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    if (closed) ctx.closePath();
  }

  // trazo con borde oscuro debajo: se lee sobre pasto, uniformes y tribuna
  function doubleStroke(ctx, w, color, draw) {
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = w + Math.max(4, w * 0.6); draw(); ctx.stroke();
    ctx.strokeStyle = color; ctx.lineWidth = w; draw(); ctx.stroke();
  }

  function head(ctx, pts, m, w) {
    if (pts.length < 2) return;
    const [x1, y1] = pts[pts.length - 1];
    let j = pts.length - 2;  // dirección de los últimos píxeles (no del último puntito)
    while (j > 0 && Math.hypot(x1 - pts[j][0], y1 - pts[j][1]) < w * 2.5) j--;
    const [x0, y0] = pts[j];
    const a = Math.atan2(y1 - y0, x1 - x0);
    ctx.save(); ctx.translate(x1, y1); ctx.rotate(a);
    if (m.head === 'block') {
      const s = w * 3.2;
      doubleStroke(ctx, w, m.color, () => { ctx.beginPath(); ctx.moveTo(0, -s); ctx.lineTo(0, s); });
    } else {
      const s = w * 3.4;
      ctx.beginPath(); ctx.moveTo(s * 0.9, 0); ctx.lineTo(-s * 0.7, -s * 0.75); ctx.lineTo(-s * 0.35, 0); ctx.lineTo(-s * 0.7, s * 0.75); ctx.closePath();
      ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = Math.max(3, w * 0.5); ctx.stroke();
      ctx.fillStyle = m.color; ctx.fill();
    }
    ctx.restore();
  }

  function box(m) {
    const [a, b] = m.pts;
    const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]);
    return {x, y, w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]), cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2};
  }

  function rgba(hex, a) {
    const n = parseInt((hex || '#ffffff').slice(1), 16);
    return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`;
  }

  function textLines(m) { return String(m.text || '').split('\n').slice(0, 6); }

  function drawOne(ctx, m, st) {
    const tool = TOOLS[m.tool] || {};
    const w = m.width || 8, p = m.anim === 'draw' ? ease(st.p) : 1;
    const pop = m.anim === 'pop' || m.anim === 'draw' ? 0.6 + 0.4 * ease(st.p) + 0.12 * Math.sin(Math.PI * clamp(st.p, 0, 1)) : 1;
    ctx.save();
    ctx.globalAlpha = st.alpha;
    if (m.dash) ctx.setLineDash([w * 2.2, w * 1.8]);
    if (tool.path || tool.two) {
      let pts = tool.two ? m.pts.slice(0, 2) : (m.tool === 'pen' || m.tool === 'zone' ? m.pts : smooth(m.pts));
      if (tool.field) {  // las líneas del campo: anchas, semitransparentes, como en la transmisión
        pts = partial(pts, p);
        ctx.lineCap = 'butt';
        ctx.strokeStyle = rgba(m.color || tool.field, 0.35); ctx.lineWidth = w * 3.2; strokePath(ctx, pts); ctx.stroke();
        ctx.strokeStyle = rgba(m.color || tool.field, 0.9); ctx.lineWidth = w; strokePath(ctx, pts); ctx.stroke();
      } else if (m.tool === 'zone') {
        const part = partial(pts, p);
        if (part.length > 2) {
          strokePath(ctx, part, p >= 1);
          ctx.fillStyle = rgba(m.color, 0.28 * (p >= 1 ? 1 : 0.6)); ctx.fill();
          doubleStroke(ctx, Math.max(3, w * 0.5), m.color, () => strokePath(ctx, part, p >= 1));
        }
      } else {
        const part = partial(pts, p);
        if (part.length > 1) {
          doubleStroke(ctx, w, m.color, () => strokePath(ctx, part));
          ctx.setLineDash([]);
          if (m.head && m.head !== 'none' && (p >= 0.98 || m.anim !== 'draw')) head(ctx, part, m, w);
        }
      }
    } else if (tool.box && m.pts.length >= 2) {
      const b = box(m);
      if (m.tool === 'spot') {  // el oscurecido lo pone drawAll; aquí solo el aro
        ctx.globalAlpha = st.alpha * ease(st.p);
        ctx.beginPath(); ctx.ellipse(b.cx, b.cy, b.w / 2 * pop, b.h / 2 * pop, 0, 0, Math.PI * 2);
        doubleStroke(ctx, Math.max(3, w * 0.5), m.color, () => { ctx.beginPath(); ctx.ellipse(b.cx, b.cy, b.w / 2 * pop, b.h / 2 * pop, 0, 0, Math.PI * 2); });
      } else {
        ctx.translate(b.cx, b.cy);
        const shape = () => {
          ctx.beginPath();
          if (m.tool === 'circle') ctx.ellipse(0, 0, b.w / 2, b.h / 2, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * p);
          else if (m.tool === 'rect') { const pts = partial([[-b.w / 2, -b.h / 2], [b.w / 2, -b.h / 2], [b.w / 2, b.h / 2], [-b.w / 2, b.h / 2], [-b.w / 2, -b.h / 2]], p); ctx.moveTo(...pts[0]); pts.slice(1).forEach(q => ctx.lineTo(...q)); }
          else { const pts = partial([[0, -b.h / 2], [b.w / 2, b.h / 2], [-b.w / 2, b.h / 2], [0, -b.h / 2]], p); ctx.moveTo(...pts[0]); pts.slice(1).forEach(q => ctx.lineTo(...q)); }
        };
        if (m.fill && p >= 1) { shape(); ctx.fillStyle = rgba(m.color, 0.3); ctx.fill(); }
        doubleStroke(ctx, w, m.color, shape);
      }
    } else if (tool.dot && m.pts.length) {
      const [x, y] = m.pts[0];
      const s = (m.size || 46) * pop;
      ctx.translate(x, y);
      if (m.tool === 'xmark') {
        doubleStroke(ctx, w, m.color, () => { ctx.beginPath(); ctx.moveTo(-s / 2, -s / 2); ctx.lineTo(s / 2, s / 2); ctx.moveTo(s / 2, -s / 2); ctx.lineTo(-s / 2, s / 2); });
      } else if (m.tool === 'omark') {
        doubleStroke(ctx, w, m.color, () => { ctx.beginPath(); ctx.arc(0, 0, s / 2, 0, Math.PI * 2); });
      } else if (m.tool === 'player') {
        ctx.beginPath(); ctx.arc(0, 0, s / 2, 0, Math.PI * 2);
        ctx.fillStyle = m.color; ctx.fill();
        ctx.lineWidth = Math.max(3, s * 0.08); ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.stroke();
        ctx.lineWidth = Math.max(2, s * 0.05); ctx.strokeStyle = '#ffffff'; ctx.beginPath(); ctx.arc(0, 0, s / 2 - ctx.lineWidth, 0, Math.PI * 2); ctx.stroke();
        const label = String(m.label || '').slice(0, 3);
        if (label) {
          ctx.font = `800 ${Math.round(s * (label.length > 2 ? 0.36 : 0.5))}px "Segoe UI", Arial, sans-serif`;
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillStyle = light(m.color) ? '#111111' : '#ffffff'; ctx.fillText(label, 0, s * 0.03);
        }
      } else if (m.tool === 'text') {
        const lines = textLines(m), fs = m.size || 46;
        ctx.scale(pop, pop);
        ctx.font = `800 ${fs}px "Segoe UI", Arial, sans-serif`;
        ctx.textBaseline = 'top';
        const tw = Math.max(...lines.map(l => ctx.measureText(l).width), 10), lh = fs * 1.18, pad = fs * 0.35;
        const bh = lines.length * lh + pad * 1.4;
        if (m.fill !== false) {
          ctx.fillStyle = 'rgba(0,0,0,0.72)';
          roundRect(ctx, -pad, -pad * 0.7, tw + pad * 2, bh, fs * 0.25); ctx.fill();
          ctx.fillStyle = m.color; ctx.fillRect(-pad, -pad * 0.7, fs * 0.16, bh);
        }
        lines.forEach((l, i) => {
          if (m.fill === false) { ctx.lineWidth = fs * 0.14; ctx.strokeStyle = 'rgba(0,0,0,0.8)'; ctx.lineJoin = 'round'; ctx.strokeText(l, 0, i * lh); }
          ctx.fillStyle = m.fill === false ? m.color : '#ffffff'; ctx.fillText(l, 0, i * lh);
        });
      }
    }
    ctx.restore();
  }

  function light(hex) {
    const n = parseInt((hex || '#000000').slice(1), 16);
    return ((n >> 16 & 255) * 0.299 + (n >> 8 & 255) * 0.587 + (n & 255) * 0.114) > 170;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  function moved(m, st) {  // el trazo ya desplazado por sus puntos de seguimiento
    const [dx, dy] = offset(m, st.t);
    if (!dx && !dy) return m;
    return {...m, pts: m.pts.map(([x, y]) => [x + dx, y + dy])};
  }

  let spotCanvas = null;
  function drawAll(ctx, marks, T, opts = {}) {
    const vis = [];
    for (const m of marks) {
      if (opts.hide && opts.hide.has(m.id)) continue;
      const st = state(m, T);
      if (st && opts.still) { st.p = 1; if (m.anim === 'fade') st.alpha = Math.max(st.alpha, 0.999); }  // en pausa: completo
      if (st) vis.push([moved(m, st), st]);
    }
    const spots = vis.filter(([m]) => m.tool === 'spot' && m.pts.length >= 2);
    if (spots.length) {  // reflector: todo se oscurece menos los círculos de luz
      if (!spotCanvas) { spotCanvas = document.createElement('canvas'); spotCanvas.width = W; spotCanvas.height = H; }
      const s = spotCanvas.getContext('2d');
      s.setTransform(1, 0, 0, 1, 0, 0); s.clearRect(0, 0, W, H);
      const a = Math.max(...spots.map(([, st]) => st.alpha * ease(st.p)));
      s.globalCompositeOperation = 'source-over'; s.fillStyle = `rgba(0,0,0,${0.58 * a})`;
      const panes = new Set(spots.map(([m]) => m.pane || 'video'));
      for (const pn of panes) { const xf = paneXf(opts.layout, pn); if (xf) s.fillRect(...xf.rect); }
      s.globalCompositeOperation = 'destination-out';
      for (const [m] of spots) {
        const xf = paneXf(opts.layout, m.pane); if (!xf) continue;
        const b = box(m), g = null;
        s.save(); s.beginPath(); s.rect(...xf.rect); s.clip(); s.translate(xf.x, xf.y); s.scale(xf.k, xf.k); s.translate(b.cx, b.cy); s.scale(b.w / 2 || 1, b.h / 2 || 1);
        const gr = s.createRadialGradient(0, 0, 0.85, 0, 0, 1.08); gr.addColorStop(0, 'rgba(0,0,0,1)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
        s.fillStyle = gr; s.beginPath(); s.arc(0, 0, 1.08, 0, Math.PI * 2); s.fill(); s.restore();
        void g;
      }
      s.globalCompositeOperation = 'source-over';
      ctx.drawImage(spotCanvas, 0, 0);
    }
    for (const [m, st] of vis) {
      const xf = paneXf(opts.layout, m.pane);
      if (!xf) continue;  // su lado no está en pantalla (p. ej. la pizarra con «Solo video»)
      const r = xf.rect;
      ctx.save(); ctx.beginPath(); ctx.rect(r[0], r[1], r[2], r[3]); ctx.clip();
      ctx.translate(xf.x, xf.y); ctx.scale(xf.k, xf.k); drawOne(ctx, m, st); ctx.restore();
    }
    if (opts.selected) {
      const sel = vis.find(([m]) => m.id === opts.selected);
      const xf = sel && paneXf(opts.layout, sel[0].pane);
      if (sel && xf) { const b = bounds(sel[0]); ctx.save(); ctx.translate(xf.x, xf.y); ctx.scale(xf.k, xf.k); ctx.setLineDash([10, 8]); ctx.lineWidth = 3; ctx.strokeStyle = '#ffffff'; ctx.strokeRect(b.x - 12, b.y - 12, b.w + 24, b.h + 24); ctx.strokeStyle = '#7c5cff'; ctx.lineDashOffset = 9; ctx.strokeRect(b.x - 12, b.y - 12, b.w + 24, b.h + 24); ctx.restore(); }
    }
    return vis.length;
  }

  // Para exportar: si dos cuadros seguidos tienen la misma firma, se manda solo uno
  function signature(marks, T, layout) {
    let sig = (layout || '') + '#';
    for (const m of marks) {
      const st = state(m, T);
      if (!st) continue;
      if (layout && m.pane && !(LAYOUTS[layout] || {})[m.pane]) continue;
      const [dx, dy] = offset(m, st.t);
      sig += `${m.id}:${Math.round(st.p * 100)}:${Math.round(st.alpha * 50)}:${Math.round(dx)}:${Math.round(dy)}|`;
    }
    return sig;
  }

  function bounds(m) {
    const tool = TOOLS[m.tool] || {};
    if (tool.dot) {
      const [x, y] = m.pts[0] || [0, 0], s = m.size || 46;
      if (m.tool === 'text') {
        const lines = textLines(m), fs = m.size || 46, wmax = Math.max(...lines.map(l => l.length), 1) * fs * 0.6;
        return {x: x - fs * 0.35, y: y - fs * 0.25, w: wmax + fs * 0.7, h: lines.length * fs * 1.18 + fs * 0.5};
      }
      return {x: x - s / 2, y: y - s / 2, w: s, h: s};
    }
    const xs = m.pts.map(p => p[0]), ys = m.pts.map(p => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return {x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y};
  }

  function hit(m, gx, gy, T, layout) {
    const st = state(m, T), xf = paneXf(layout, m.pane);
    if (!st || !xf) return false;
    const [x, y] = toLocal(xf, gx, gy);
    const mm = moved(m, st), tool = TOOLS[m.tool] || {}, r = Math.max(18, (m.width || 8) * 1.5);
    if (tool.path || tool.two) {
      const pts = mm.pts;
      if (m.tool === 'zone') { const b = bounds(mm); if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return true; }
      for (let i = 1; i < pts.length; i++) if (distSeg(x, y, pts[i - 1], pts[i]) < r) return true;
      return pts.length === 1 && Math.hypot(x - pts[0][0], y - pts[0][1]) < r;
    }
    const b = bounds(mm);
    return x >= b.x - r && x <= b.x + b.w + r && y >= b.y - r && y <= b.y + b.h + r;
  }

  function distSeg(x, y, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    const t = L ? clamp(((x - a[0]) * dx + (y - a[1]) * dy) / L, 0, 1) : 0;
    return Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy));
  }

  function simplify(pts, tol = 1.5) {  // quita puntitos casi iguales (el lápiz manda muchos)
    if (pts.length < 3) return pts;
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const last = out[out.length - 1];
      if (Math.hypot(pts[i][0] - last[0], pts[i][1] - last[1]) >= tol * 2) out.push(pts[i]);
    }
    out.push(pts[pts.length - 1]);
    return out.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
  }


  // ---------- Pantalla dividida: video de un lado, pizarra (campo visto desde arriba) del otro ----------
  const LAYOUTS = {
    video: {name: 'Solo video', video: [0, 0, 1920, 1080]},
    lr: {name: 'Video | Pizarra', video: [0, 270, 960, 540], board: [960, 0, 960, 1080], orient: 'v'},
    rl: {name: 'Pizarra | Video', video: [960, 270, 960, 540], board: [0, 0, 960, 1080], orient: 'v'},
    tb: {name: 'Video arriba, pizarra abajo', video: [480, 0, 960, 540], board: [0, 540, 1920, 540], orient: 'h'},
    bt: {name: 'Pizarra arriba, video abajo', video: [480, 540, 960, 540], board: [0, 0, 1920, 540], orient: 'h'},
    board: {name: 'Solo pizarra', board: [0, 0, 1920, 1080], orient: 'h'},
  };
  // Los dibujos se guardan en coordenadas de SU lado: el del video en 1920×1080 «del video» (si el video se
  // encoge a media pantalla, sus dibujos se encogen con él); el de la pizarra en píxeles desde su esquina.
  function paneXf(layout, pane) {
    const L = LAYOUTS[layout || 'video'] || LAYOUTS.video, r = L[pane || 'video'];
    if (!r) return null;
    return {x: r[0], y: r[1], k: (pane || 'video') === 'video' ? r[2] / W : 1, rect: r};
  }
  const toLocal = (xf, x, y) => [(x - xf.x) / xf.k, (y - xf.y) / xf.k];
  function paneAt(layout, x, y) {
    const L = LAYOUTS[layout] || LAYOUTS.video;
    for (const k of ['board', 'video']) { const r = L[k]; if (r && x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3]) return k; }
    return null;
  }

  // El campo: 120 yardas (con diagonales) × 53⅓. fieldMap: de yardas del campo a píxeles del cuadro.
  // b = {los: yarda de la línea de golpeo (0 = diagonal propia … 100 = diagonal rival), togo, zoom, showLos}
  function fieldMap(rect, orient, b) {
    // zoom 1 = la vista buena para explicar (cabe de banda a banda la formación); menos de 1 aleja hasta ver el campo entero.
    // La línea de golpeo se queda en su lugar de la pantalla y el campo corre debajo (así la formación sigue alineada).
    // flip: la ofensiva ataca hacia abajo (vertical) o hacia la izquierda (horizontal), para que coincida con el video.
    const [rx, ry, rw, rh] = rect, zoom = clamp(b.zoom || 1, 0.5, 3), dir = b.flip ? -1 : 1;
    const los = clamp(b.los == null ? 35 : b.los, 0, 100);
    if (orient === 'v') {
      const ppy = rw / 46 * zoom, cx = rx + rw / 2, cy = ry + rh * (b.losAt != null ? b.losAt : (b.flip ? 0.4 : 0.6));
      return {ppy, orient, rect, dir, los, whole: false, to: (along, across) => [cx + (across - 26.665) * ppy * dir, cy - (along - los) * ppy * dir]};
    }
    const ppy = Math.max(Math.min(rh / 60, rw / 128), rh / 40 * zoom), cy = ry + rh / 2;
    const whole = rw / ppy >= 124;  // si cabe todo el campo, centrado; si no, centrado en la jugada
    const cx = rx + rw / 2, center = whole ? 50 : los;
    return {ppy, orient, rect, dir, los, whole, to: (along, across) => [cx + (along - center) * ppy * dir, cy + (across - 26.665) * ppy * dir]};
  }
  function drawField(ctx, rect, orient, b = {}) {
    const f = fieldMap(rect, orient, b), [rx, ry, rw, rh] = rect;
    ctx.save();
    ctx.beginPath(); ctx.rect(rx, ry, rw, rh); ctx.clip();
    ctx.fillStyle = '#1f5f2f'; ctx.fillRect(rx, ry, rw, rh);
    const quad = (a0, a1, c0, c1, color) => {
      const p = [f.to(a0, c0), f.to(a1, c0), f.to(a1, c1), f.to(a0, c1)];
      ctx.beginPath(); ctx.moveTo(...p[0]); p.slice(1).forEach(q => ctx.lineTo(...q)); ctx.closePath(); ctx.fillStyle = color; ctx.fill();
    };
    for (let y = -10; y < 110; y += 5) quad(y, y + 5, 0, 53.33, (Math.floor((y + 10) / 5) % 2) ? '#2c7a3e' : '#2a7339');
    quad(-10, 0, 0, 53.33, '#24497a'); quad(100, 110, 0, 53.33, '#7a2424');  // diagonales
    ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.lineCap = 'butt';
    const line = (a0, c0, a1, c1, w) => { ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(...f.to(a0, c0)); ctx.lineTo(...f.to(a1, c1)); ctx.stroke(); };
    const lw = Math.max(1.5, f.ppy * 0.18);
    line(-10, 0, 110, 0, lw * 2); line(-10, 53.33, 110, 53.33, lw * 2);
    for (let y = 0; y <= 100; y += 5) line(y, 0, y, 53.33, y % 10 ? lw : lw * 1.4);
    line(-10, 0, -10, 53.33, lw * 2); line(110, 0, 110, 53.33, lw * 2);
    for (let y = 1; y < 100; y++) if (y % 5) for (const c of [0.6, 23.58, 29.75, 52.7]) line(y, c - 0.5, y, c + 0.5, lw * 0.8);  // hash marks
    ctx.fillStyle = 'rgba(255,255,255,0.88)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.max(10, f.ppy * 2.4)}px "Segoe UI", Arial, sans-serif`;
    for (let y = 10; y <= 90; y += 10) {
      const n = String(y <= 50 ? y : 100 - y);
      for (const c of [8.5, 44.8]) {
        const [x, yy] = f.to(y, c);
        const left = (orient === 'v' ? x < f.to(50, 26.665)[0] : yy < f.to(50, 26.665)[1]);
        ctx.save(); ctx.translate(x, yy); ctx.rotate(orient === 'v' ? (left ? Math.PI / 2 : -Math.PI / 2) : (left ? Math.PI : 0)); ctx.fillText(n, 0, 0); ctx.restore();
      }
    }
    if (b.showLos !== false) {
      const L = clamp(b.los == null ? 35 : b.los, 0, 100), T = b.goal ? 100 : clamp(L + (b.togo == null ? 10 : b.togo), 0, 100);
      ctx.strokeStyle = 'rgba(43,123,255,0.95)'; line(L, 0, L, 53.33, Math.max(3, f.ppy * 0.45));
      if (b.togo !== 0 || b.goal) { ctx.strokeStyle = 'rgba(255,212,0,0.95)'; line(T, 0, T, 53.33, Math.max(3, f.ppy * 0.45)); }
    }
    ctx.restore();
    return f;
  }

  // Formaciones (banco en formaciones.json + las tuyas): players = [[posición, yardas desde la línea (− ofensiva / + defensa), yardas a lo ancho, 'o'|'d']]
  function formationPoints(form, rect, orient, b) {
    const f = fieldMap(rect, orient, b), los = clamp(b.los == null ? 35 : b.los, 0, 100);
    return (form.players || []).map(([label, dy, across, side]) => {
      const [x, y] = f.to(los + dy, 26.665 + across);
      return {label, side, x, y, size: Math.max(30, Math.min(64, f.ppy * 2.2))};
    });
  }
  function fieldPoint(rect, orient, b, x, y) {  // de píxeles a yardas desde la línea (para guardar una formación que acomodaste)
    const f = fieldMap(rect, orient, b), p = f.ppy * f.dir, [x0, y0] = f.to(f.los, 26.665);
    if (orient === 'v') return [Math.round(-(y - y0) / p * 10) / 10, Math.round((x - x0) / p * 10) / 10];
    return [Math.round((x - x0) / p * 10) / 10, Math.round((y - y0) / p * 10) / 10];
  }
  // ¿qué hay en la pizarra bajo el puntero? la línea amarilla (para moverla) o el campo (para correrlo de yardas)
  function fieldHit(rect, orient, b, x, y) {
    const f = fieldMap(rect, orient, b), tol = Math.max(14, f.ppy * 0.9);
    const L = f.los, T = b.goal ? 100 : clamp(L + (b.togo == null ? 10 : b.togo), 0, 100);
    const [lx, ly] = f.to(L, 26.665), [tx, ty] = f.to(T, 26.665);
    if (b.showLos !== false && (b.togo !== 0 || b.goal) && (orient === 'v' ? Math.abs(y - ty) : Math.abs(x - tx)) < tol) return 'togo';
    if (b.showLos !== false && (orient === 'v' ? Math.abs(y - ly) : Math.abs(x - lx)) < tol) return 'los';
    return 'field';
  }

  window.PB = {LAYOUTS, paneAt, paneXf, toLocal, drawField, fieldMap, formationPoints, fieldPoint, fieldHit, W, H, TOOLS, state, offset, drawAll, signature, bounds, hit, simplify, light};
})();
