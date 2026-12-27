// Máquina con varios rodamientos, grabación, análisis completo e informe.
(function () {
  'use strict';
  const A = window.RodApp; if (!A) return;
  const { S, DSP, DB, FAULTS, ENV_N, ROT_N, BANDS, store } = A;
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MAX_AUDIO_KEEP = 3;

  let machine = store.get('machine', { name: 'Mi máquina', bearings: [{ name: 'Rodamiento 1', model: '6205', ratio: 1 }] });
  let recs = store.get('recs', []);
  const audio = {};             // id -> Float32Array (solo en memoria)
  let busy = false;

  const saveMachine = () => store.set('machine', machine);
  const saveRecs = () => store.set('recs', recs.slice(-20));
  const sens = () => +$('sens').value;

  // ---------- Máquina ----------
  function modelOptions(sel) {
    return Object.keys(DB).map(k => `<option value="${esc(k)}"${k === sel ? ' selected' : ''}>${esc(DB[k].name)}</option>`).join('');
  }
  function renderMachine() {
    $('mName').value = machine.name;
    const l = $('mList'); l.innerHTML = '';
    machine.bearings.forEach((b, i) => {
      const r = document.createElement('div'); r.className = 'mrow';
      r.innerHTML = `<input data-i="${i}" data-k="name" value="${esc(b.name)}" placeholder="Nombre (ej. Motor lado acople)">
        <button class="x" data-del="${i}" title="Quitar">✕</button>
        <div class="two"><select data-i="${i}" data-k="model">${modelOptions(b.model)}</select>
        <input data-i="${i}" data-k="ratio" type="number" step="0.01" min="0.05" value="${b.ratio}" title="Relación de velocidad"></div>`;
      l.appendChild(r);
    });
    const p = $('recPoint'); const cur = p.value;
    p.innerHTML = machine.bearings.map((b, i) => `<option value="${i}">${esc(b.name)} (${esc(DB[b.model] ? DB[b.model].name : b.model)})</option>`).join('') + '<option value="-1">Toda la máquina (sin punto concreto)</option>';
    if ([...p.options].some(o => o.value === cur)) p.value = cur;
  }
  $('mName').addEventListener('input', () => { machine.name = $('mName').value; saveMachine(); });
  $('mList').addEventListener('input', e => {
    const t = e.target, i = +t.dataset.i, k = t.dataset.k; if (isNaN(i)) return;
    machine.bearings[i][k] = k === 'ratio' ? (+t.value || 1) : t.value; saveMachine();
    if (k !== 'ratio') { const p = $('recPoint'); const cur = p.value; renderPoints(); p.value = cur; }
  });
  $('mList').addEventListener('click', e => {
    const d = e.target.dataset.del; if (d === undefined) return;
    if (machine.bearings.length <= 1) return;
    machine.bearings.splice(+d, 1); saveMachine(); renderMachine();
  });
  $('mAdd').addEventListener('click', () => {
    machine.bearings.push({ name: 'Rodamiento ' + (machine.bearings.length + 1), model: '6205', ratio: 1 }); saveMachine(); renderMachine();
  });
  function renderPoints() {
    $('recPoint').innerHTML = machine.bearings.map((b, i) => `<option value="${i}">${esc(b.name)} (${esc(DB[b.model] ? DB[b.model].name : b.model)})</option>`).join('') + '<option value="-1">Toda la máquina (sin punto concreto)</option>';
  }

  // ---------- Grabación ----------
  function setMsg(t) { $('recMsg').textContent = t; }
  async function record() {
    if (busy) return;
    if (S.mode === 'off') { setMsg('Primero inicia el micrófono (🎤 Iniciar) o la Demo.'); return; }
    if (S.filled < 4096) { setMsg('Espera un segundo: el micrófono aún no envía datos.'); return; }
    busy = true; $('btnRec').disabled = true;
    const dur = +$('recDur').value, fs = S.fs, target = Math.round(dur * fs);
    const chunks = []; let n = 0;
    const point = +$('recPoint').value;
    $('recBarWrap').style.display = ''; $('recBar').style.width = '0%';
    const done = new Promise(res => {
      S.rec = { active: true, onData(c) { chunks.push(c); n += c.length; if (n >= target) { S.rec.active = false; res(); } } };
    });
    setMsg(`Grabando ${dur} s… mantén el micrófono quieto en el punto elegido.`);
    const tick = setInterval(() => { $('recBar').style.width = Math.min(100, n / target * 100) + '%'; }, 150);
    const guard = new Promise(res => setTimeout(res, (dur + 8) * 1000));
    await Promise.race([done, guard]);
    clearInterval(tick); const wasActive = S.rec && S.rec.active; S.rec = null;
    if (n < Math.min(target, fs * 8)) { setMsg('La grabación se cortó (no llegaron datos). Revisa el micrófono.'); finish(); return; }
    const x = new Float32Array(Math.min(n, target)); let o = 0;
    for (const c of chunks) { const m = Math.min(c.length, x.length - o); if (m <= 0) break; x.set(c.subarray(0, m), o); o += m; }
    $('recBar').style.width = '100%';
    try {
      const manual = +$('recRpm').value || 0;
      const rec = await analyze(x, fs, { point, manual, onProgress: p => setMsg(`Analizando lo grabado… ${Math.round(p * 100)} %`) });
      recs.push(rec); audio[rec.id] = x;
      Object.keys(audio).slice(0, Math.max(0, Object.keys(audio).length - MAX_AUDIO_KEEP)).forEach(k => delete audio[k]);
      saveRecs(); renderRecs();
      setMsg('Listo. Puedes grabar otro punto o abrir el informe.');
    } catch (e) { console.error(e); setMsg('Error al analizar: ' + e.message); }
    finish();
    function finish() { busy = false; $('btnRec').disabled = false; setTimeout(() => { $('recBarWrap').style.display = 'none'; }, 800); }
  }

  // ---------- Análisis de lo grabado ----------
  const tick0 = () => new Promise(r => setTimeout(r, 0));
  async function analyze(x, fs, opt) {
    const n = ENV_N, hop = n / 2;
    const nw = Math.max(1, Math.floor((x.length - n) / hop) + 1);
    const nyq = fs / 2 - 200;
    // 1) velocidad del eje
    let rpm = opt.manual, rpmSrc = 'manual', rpmConf = 1;
    if (!rpm) {
      const m = ROT_N; let acc = null, c = 0;
      for (let o = 0; o + m <= x.length && c < 12; o += m / 2) {
        const db = DSP.spectrumDb(x.subarray(o, o + m), m);
        if (!acc) acc = new Float64Array(db.length);
        for (let k = 0; k < db.length; k++) acc[k] += Math.pow(10, db[k] / 10);
        c++; if (c % 3 === 0) await tick0();
      }
      if (acc) {
        const avg = new Float32Array(acc.length); for (let k = 0; k < acc.length; k++) avg[k] = 10 * Math.log10(acc[k] / c + 1e-20);
        const r = DSP.detectRotation(avg, fs, m, 8, 300);
        if (r.hz > 0 && r.conf > 0.2) { rpm = r.hz * 60; rpmSrc = 'auto'; rpmConf = r.conf; }
      }
      if (!rpm) { const live = A.currentRpm(); if (live) { rpm = live; rpmSrc = 'en vivo'; rpmConf = 0.5; } }
    }
    // 2) banda de envolvente (la más impulsiva)
    const lb = $('band').value; let band;
    if (lb !== 'auto') band = lb.split(',').map(Number);
    else {
      const idx = []; for (let i = 0; i < Math.min(6, nw); i++) idx.push(Math.floor(i * (nw - 1) / Math.max(1, Math.min(6, nw) - 1 || 1)));
      const ks = BANDS.map(() => 0);
      for (const w of idx) {
        const sp = DSP.fullFft(x.subarray(w * hop, w * hop + n), n);
        BANDS.forEach((b, i) => { if (b[0] < nyq) ks[i] += DSP.bandEnvelope(sp, n, fs, b[0], Math.min(b[1], nyq)).kurt; });
        await tick0();
      }
      let bi = 1; let bk = -1; ks.forEach((k, i) => { if (BANDS[i][0] < nyq && k > bk) { bk = k; bi = i; } });
      band = BANDS[bi];
    }
    band = [band[0], Math.min(band[1], nyq)];
    // 3) frecuencias de cada rodamiento
    const bear = machine.bearings.map((b, i) => {
      const o = (DB[b.model] || {}).frequencies || { BPFO: 3, BPFI: 5, BSF: 2, FTF: 0.4 };
      const f1 = rpm ? rpm / 60 * b.ratio : 0;
      return { i, name: b.name, model: b.model, modelName: (DB[b.model] || {}).name || b.model, quality: (DB[b.model] || {}).dataQuality || 'approx', ratio: b.ratio, f1,
        faults: FAULTS.map(f => ({ key: f.key, name: f.name, hz: (o[f.key] || 0) * f1, sum: 0, hit: 0 })) };
    });
    const warn = sens() * 0.75;
    // 4) ventanas
    const avgEnv = new Float64Array(n / 2); let kurtSum = 0;
    for (let w = 0; w < nw; w++) {
      const sp = DSP.fullFft(x.subarray(w * hop, w * hop + n), n);
      const r = DSP.bandEnvelope(sp, n, fs, band[0], band[1]); kurtSum += r.kurt;
      const es = DSP.envelopeSpectrum(r.env, n);
      for (let k = 0; k < es.length; k++) avgEnv[k] += es[k];
      if (rpm) bear.forEach(b => b.faults.forEach(f => {
        if (!f.hz || f.hz > fs / 2) return;
        const sc = DSP.faultScore(es, fs, n, f.hz, 0.025); const v = Math.max(-5, sc.snr);
        f.sum += v; if (v >= warn) f.hit++;
      }));
      if (w % 2 === 1) { opt.onProgress((w + 1) / nw); await tick0(); }
    }
    for (let k = 0; k < avgEnv.length; k++) avgEnv[k] /= nw;
    const envAvg = Float32Array.from(avgEnv);
    // 5) resultados por rodamiento sobre el espectro promedio (con reparto de armónicos coincidentes)
    const results = bear.map(b => ({ i: b.i, name: b.name, model: b.model, modelName: b.modelName, quality: b.quality, ratio: b.ratio, faults: [], state: 'ok', notes: [] }));
    if (rpm) {
      const first = bear.map(b => b.faults.map(f => (f.hz && f.hz < fs / 2) ? DSP.faultScore(envAvg, fs, n, f.hz, 0.025) : null));
      bear.forEach((b, bi) => {
        b.faults.forEach((f, fi) => {
          const me = first[bi][fi]; let sc = me;
          if (me) {
            const skip = [];
            b.faults.forEach((o, oi) => { if (oi !== fi && first[bi][oi] && first[bi][oi].fund > me.fund + 6) for (let m = 1; m <= 4; m++) skip.push(o.hz * m); });
            if (skip.length) sc = DSP.faultScore(envAvg, fs, n, f.hz, 0.025, skip);
          }
          const snr = sc ? Math.max(-5, sc.snr) : -99, pers = f.hit / nw;
          let st = 'ok';
          if (snr >= sens() && pers >= 0.5) st = 'bad'; else if (snr >= warn) st = 'warn';
          results[bi].faults.push({ key: f.key, name: f.name, hz: f.hz, snr, pers, state: st, ambig: [] });
        });
      });
      // ambigüedad entre rodamientos / con el giro
      results.forEach((rb, bi) => rb.faults.forEach(f => {
        if (f.state === 'ok' || !f.hz) return;
        results.forEach((rc, ci) => rc.faults.forEach(g => {
          if ((ci === bi && g.key === f.key) || !g.hz) return;
          if (ci === bi) return; // dentro del mismo rodamiento ya se reparten los armónicos
          for (let m1 = 1; m1 <= 2; m1++) for (let m2 = 1; m2 <= 2; m2++) {
            const a = f.hz * m1, c = g.hz * m2;
            if (Math.abs(a - c) <= 0.03 * Math.max(a, c)) { const t = `${rc.name} (${g.name})`; if (!f.ambig.includes(t)) f.ambig.push(t); }
          }
        }));
        const f1 = bear[bi].f1; for (let m = 1; m <= 4; m++) if (f1 && Math.abs(f.hz - f1 * m) <= 0.03 * f.hz && m > 0) { f.ambig.push(`${m}× giro del eje`); break; }
      }));
      results.forEach(rb => {
        const order = { ok: 0, warn: 1, bad: 2 };
        rb.state = rb.faults.reduce((s, f) => order[f.state] > order[s] ? f.state : s, 'ok');
        const worst = rb.faults.filter(f => f.snr > -50).sort((a, b) => b.snr - a.snr)[0]; rb.worst = worst || null;
        if (rb.state !== 'ok' && worst) {
          if (worst.ambig.length) rb.notes.push('Dudoso: la frecuencia coincide con ' + worst.ambig.join(', ') + '. Mide también cerca del otro rodamiento.');
          if (worst.pers < 0.5) rb.notes.push('Señal intermitente: aparece en menos de la mitad de la grabación.');
        }
        if (rb.quality !== 'ref') rb.notes.push('Geometría del modelo estimada: confirma las frecuencias con la ficha del fabricante.');
      });
    }
    // 6) curva de envolvente para el informe (máx. 480 puntos)
    const binHz = fs / n, fmaxEnv = Math.min(2500, Math.max(300, 3.3 * Math.max(0, ...bear.map(b => b.faults[1].hz))), fs / 2);
    const kmax = Math.floor(fmaxEnv / binHz), pts = 480, plot = [];
    let mx = 1e-12; for (let k = 3; k < kmax; k++) if (envAvg[k] > mx) mx = envAvg[k];
    for (let p = 0; p < pts; p++) { let m = 0; const k0 = Math.floor(3 + p * (kmax - 3) / pts), k1 = Math.floor(3 + (p + 1) * (kmax - 3) / pts); for (let k = k0; k <= k1; k++) if (envAvg[k] > m) m = envAvg[k]; plot.push(+(m / mx).toFixed(3)); }
    const order = { ok: 0, warn: 1, bad: 2 };
    const worst = results.reduce((s, r) => order[r.state] > order[s] ? r.state : s, 'ok');
    return {
      id: 'r' + Date.now(), ts: new Date().toISOString(), point: opt.point, duration: Math.round(x.length / fs), fs, mode: S.mode,
      mic: $('micInfo').textContent, rpm: rpm || 0, rpmSrc, rpmConf, band, kurt: kurtSum / nw, windows: nw, sens: sens(),
      level: S.levelDb, plot, fmaxEnv, results, worst, machine: machine.name
    };
  }

  // ---------- Lista de grabaciones ----------
  const STX = { ok: 'Normal', warn: 'Atención', bad: 'Fallo probable' };
  function pointName(r) { return r.point >= 0 && r.results[r.point] ? r.results[r.point].name : 'Toda la máquina'; }
  function renderRecs() {
    const l = $('recList'); l.innerHTML = '';
    if (!recs.length) { l.innerHTML = '<div class="muted small">Aún no hay grabaciones.</div>'; return; }
    recs.forEach((r, i) => {
      const d = document.createElement('div'); d.className = 'rrow';
      const t = new Date(r.ts).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
      d.innerHTML = `<span><b>${esc(pointName(r))}</b> · ${r.duration} s · ${Math.round(r.rpm)} RPM · ${t}${r.mode === 'demo' ? ' · demo' : ''}</span>
        <span class="chip ${r.worst}">${STX[r.worst]}</span>
        <button data-wav="${i}" ${audio[r.id] ? '' : 'disabled title="El audio solo se guarda mientras la página está abierta"'}>WAV</button>
        <button data-rm="${i}" title="Borrar">✕</button>`;
      l.appendChild(d);
    });
  }
  $('recList').addEventListener('click', e => {
    const w = e.target.dataset.wav, rm = e.target.dataset.rm;
    if (w !== undefined) { const r = recs[+w]; if (audio[r.id]) download(`grabacion_${r.id}.wav`, wav(audio[r.id], r.fs), 'audio/wav'); }
    if (rm !== undefined) { const r = recs.splice(+rm, 1)[0]; delete audio[r.id]; saveRecs(); renderRecs(); }
  });
  $('btnRecClear').addEventListener('click', () => { recs = []; Object.keys(audio).forEach(k => delete audio[k]); saveRecs(); renderRecs(); setMsg('Grabaciones borradas.'); });
  $('btnRec').addEventListener('click', record);

  function wav(x, fs) {
    const buf = new ArrayBuffer(44 + x.length * 2), v = new DataView(buf);
    const W = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    W(0, 'RIFF'); v.setUint32(4, 36 + x.length * 2, true); W(8, 'WAVE'); W(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, fs, true); v.setUint32(28, fs * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); W(36, 'data'); v.setUint32(40, x.length * 2, true);
    for (let i = 0; i < x.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i])) * 32767, true);
    return buf;
  }
  function download(name, data, type) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type })); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ---------- Informe ----------
  function summarize() {
    // por rodamiento: mejor medida, punto propio y dudas de localización
    const names = machine.bearings.map(b => b.name);
    const out = machine.bearings.map((b, bi) => {
      const per = recs.map((r, ri) => {
        const rb = r.results.find(x => x.name === b.name && x.model === b.model) || r.results[bi]; if (!rb) return null;
        return { ri, rec: r, rb, own: r.point === bi, snr: rb.worst ? rb.worst.snr : -99 };
      }).filter(Boolean);
      const order = { ok: 0, warn: 1, bad: 2 };
      let best = null; per.forEach(p => { if (!best || p.snr > best.snr) best = p; });
      const own = per.filter(p => p.own).sort((a, b) => b.snr - a.snr)[0] || null;
      let state = 'ok', notes = [], where = '';
      const ref = own || best;
      if (!per.length) { state = 'none'; notes.push('Sin mediciones.'); }
      else {
        if (own) {
          state = own.rb.state; where = pointName(own.rec);
          if (state !== 'ok' && best !== own && best.snr > own.snr + 6 && best.rb.state !== 'ok') { state = 'doubt'; notes.push(`La señal es mucho más fuerte en «${pointName(best.rec)}» que en su propio punto: puede venir de otro rodamiento.`); }
          else if (state === 'ok' && best !== own && best.rb.state !== 'ok') notes.push(`Se ve una firma parecida en «${pointName(best.rec)}», pero no en su propio punto: lo más probable es que no sea de este rodamiento.`);
        } else {
          state = best.rb.state !== 'ok' ? 'doubt' : 'none'; where = pointName(best.rec);
          notes.push('No hay medición en su propio punto. Graba con el micrófono pegado a este rodamiento.');
        }
        ref.rb.notes.forEach(n => { if (!notes.includes(n)) notes.push(n); });
      }
      return { b, bi, per, own, best, ref, state, notes, where, doubt: notes.some(n => n.startsWith('Dudoso') || n.startsWith('La señal es mucho')) };
    });
    return out;
  }
  const RECO = {
    ok: 'Sin firmas de fallo. Seguir con el control habitual y repetir la medida en el mismo punto para tener tendencia.',
    warn: 'Aparece una firma débil. Repetir la medida en 1-2 semanas en el mismo punto y comprobar con un acelerómetro si es posible.',
    bad: 'Firma clara de fallo. Programar inspección o cambio y confirmar con un analizador de vibraciones.',
    doubt: 'No se puede asegurar cuál rodamiento es. Medir de nuevo pegando el micrófono a cada uno y comparar.',
    none: 'Sin datos.'
  };
  const LBL = { ok: 'Normal', warn: 'Atención', bad: 'Fallo probable', doubt: 'Dudoso', none: 'Sin medir' };
  const COL = { ok: '#16a34a', warn: '#d97706', bad: '#dc2626', doubt: '#7c3aed', none: '#6b7280' };

  function svgEnv(r) {
    const W = 700, H = 160, P = 22, n = r.plot.length;
    let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" xmlns="http://www.w3.org/2000/svg"><rect width="${W}" height="${H}" fill="#fff" stroke="#cbd5e1"/>`;
    const x = f => P + f / r.fmaxEnv * (W - 2 * P);
    let d = `M${P},${H - P}`; r.plot.forEach((v, i) => { d += ` L${(P + i / n * (W - 2 * P)).toFixed(1)},${(H - P - v * (H - 2 * P)).toFixed(1)}`; }); d += ` L${W - P},${H - P}Z`;
    s += `<path d="${d}" fill="#bbf7d0" stroke="#16a34a"/>`;
    const rb = r.point >= 0 ? r.results[r.point] : null;
    if (rb) rb.faults.forEach((f, fi) => { const c = FAULTS[fi].color; for (let m = 1; m <= 3; m++) { const fx = f.hz * m; if (!f.hz || fx > r.fmaxEnv) continue; s += `<line x1="${x(fx)}" x2="${x(fx)}" y1="${P / 2}" y2="${H - P}" stroke="${c}" stroke-width="${m === 1 ? 1.6 : 1}" ${m > 1 ? 'stroke-dasharray="4 3"' : ''}/>`; if (m === 1) s += `<text x="${x(fx) + 3}" y="${P / 2 + 8 + fi * 10}" font-size="9" fill="${c}">${f.key}</text>`; } });
    for (let t = 0; t <= r.fmaxEnv; t += r.fmaxEnv > 1000 ? 500 : 100) s += `<text x="${x(t)}" y="${H - 6}" font-size="9" fill="#475569" text-anchor="middle">${t} Hz</text>`;
    return s + '</svg>';
  }

  function buildReport() {
    const sum = summarize(), now = new Date();
    const order = { none: 0, ok: 1, warn: 2, doubt: 3, bad: 4 };
    const overall = sum.reduce((s, x) => order[x.state] > order[s] ? x.state : s, 'none');
    const h = [];
    h.push(`<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Informe ${esc(machine.name)}</title><style>
body{font:14px/1.45 system-ui,Segoe UI,Arial,sans-serif;color:#0f172a;max-width:860px;margin:24px auto;padding:0 16px}
h1{font-size:22px;margin:0}h2{font-size:16px;border-bottom:2px solid #e2e8f0;padding-bottom:4px;margin-top:26px}h3{font-size:14px;margin:14px 0 4px}
table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid #cbd5e1;padding:5px 8px;text-align:left;vertical-align:top;font-size:13px}th{background:#f1f5f9}
.pill{display:inline-block;color:#fff;border-radius:99px;padding:1px 10px;font-weight:700;font-size:12px}.muted{color:#64748b;font-size:12px}
.note{background:#fffbeb;border:1px solid #fde68a;padding:6px 10px;border-radius:6px;margin:4px 0;font-size:13px}
.btn{position:fixed;top:10px;right:10px}@media print{.btn{display:none}body{margin:0}h2{break-after:avoid}.rec{break-inside:avoid}}</style></head><body>
<button class="btn" onclick="print()">Imprimir / PDF</button>
<h1>Informe de estado de rodamientos</h1>
<div class="muted">Máquina: <b>${esc(machine.name)}</b> · Fecha: ${now.toLocaleString('es-ES')} · Grabaciones: ${recs.length} · Generado por Analizador de Rodamientos Pro v2.1</div>
<h2>Resumen</h2>
<p>Estado general: <span class="pill" style="background:${COL[overall]}">${LBL[overall]}</span></p>
<table><tr><th>Rodamiento</th><th>Modelo</th><th>Estado</th><th>Fallo sospechado</th><th>Medido en</th><th>Qué hacer</th></tr>`);
    sum.forEach(x => {
      const wf = x.ref && x.ref.rb.worst && x.state !== 'ok' && x.state !== 'none' ? `${esc(x.ref.rb.worst.name)} (+${x.ref.rb.worst.snr.toFixed(0)} dB)` : '—';
      h.push(`<tr><td><b>${esc(x.b.name)}</b></td><td>${esc((DB[x.b.model] || {}).name || x.b.model)}</td><td><span class="pill" style="background:${COL[x.state]}">${LBL[x.state]}</span></td><td>${wf}</td><td>${esc(x.where || '—')}</td><td>${esc(RECO[x.state])}</td></tr>`);
    });
    h.push('</table>');
    sum.filter(x => x.notes.length).forEach(x => { x.notes.forEach(n => h.push(`<div class="note"><b>${esc(x.b.name)}:</b> ${esc(n)}</div>`)); });
    h.push('<h2>Detalle por grabación</h2>');
    recs.forEach((r, i) => {
      h.push(`<div class="rec"><h3>${i + 1}. Punto: ${esc(pointName(r))} · ${new Date(r.ts).toLocaleString('es-ES')}</h3>
<div class="muted">${r.duration} s · eje ${Math.round(r.rpm)} RPM (${esc(r.rpmSrc)}) · banda ${Math.round(r.band[0])}–${Math.round(r.band[1])} Hz · curtosis ${r.kurt.toFixed(1)} · ${r.windows} ventanas · umbral ${r.sens} dB${r.mode === 'demo' ? ' · <b>DATOS SIMULADOS</b>' : ''}<br>${esc(r.mic)}</div>${svgEnv(r)}
<table><tr><th>Rodamiento</th><th>Fallo</th><th>Frecuencia</th><th>Señal sobre ruido</th><th>Presencia</th><th>Estado</th></tr>`);
      r.results.forEach(rb => rb.faults.forEach(f => {
        if (f.snr < -50) return;
        h.push(`<tr><td>${esc(rb.name)}</td><td>${esc(f.name)}</td><td>${f.hz.toFixed(1)} Hz</td><td>${f.snr.toFixed(0)} dB</td><td>${f.state === 'ok' ? '—' : Math.round(f.pers * 100) + ' %'}</td><td style="color:${COL[f.state]};font-weight:700">${LBL[f.state]}${f.ambig.length ? ' (dudoso: ' + esc(f.ambig.join(', ')) + ')' : ''}</td></tr>`);
      }));
      h.push('</table></div>');
    });
    h.push(`<h2>Cómo leer este informe</h2>
<ul><li><b>Señal sobre ruido</b>: cuánto sobresale la frecuencia del fallo respecto al ruido de alrededor en el espectro de la envolvente.</li>
<li><b>Presencia</b>: porcentaje de la grabación en que aparece. Un fallo real suele estar casi siempre.</li>
<li><b>Dudoso</b>: la frecuencia de un rodamiento coincide con la de otro o con un armónico del giro.</li></ul>
<div class="note">Este análisis es indicativo. Un micrófono de móvil o PC oye mal las frecuencias bajas y no sustituye a un acelerómetro ni a un analizador certificado. Las frecuencias de modelos con geometría estimada pueden variar según el fabricante.</div>
</body></html>`);
    return h.join('\n');
  }
  $('btnReport').addEventListener('click', () => {
    if (!recs.length) { setMsg('Graba al menos un punto para generar el informe.'); return; }
    const w = window.open('', '_blank'); const html = buildReport();
    if (w) { w.document.open(); w.document.write(html); w.document.close(); } else download(`informe_${Date.now()}.html`, html, 'text/html');
  });
  $('btnReportDl').addEventListener('click', () => {
    if (!recs.length) { setMsg('Graba al menos un punto para generar el informe.'); return; }
    download(`informe_${machine.name.replace(/[^\w-]+/g, '_')}_${new Date().toISOString().slice(0, 10)}.html`, buildReport(), 'text/html');
  });

  renderMachine(); renderRecs();
  window.__machine = { analyze, buildReport, summarize, get recs() { return recs; }, get machine() { return machine; }, set machine(v) { machine = v; renderMachine(); } };
})();
