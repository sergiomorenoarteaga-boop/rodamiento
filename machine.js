// Máquina con varios rodamientos, grabación, análisis completo e informe.
(function () {
  'use strict';
  const A = window.RodApp; if (!A) return;
  const { S, DSP, DB, FAULTS, ENV_N, ROT_N, BANDS, store, T, LOC } = A;
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MAX_AUDIO_KEEP = 3;

  let machine = store.get('machine', { name: T('Mi máquina'), bearings: [{ name: T('Rodamiento {0}', 1), model: '6205', ratio: 1 }] });
  let recs = store.get('recs', []);
  const audio = {};             // id -> Float32Array (solo en memoria)
  let busy = false;

  const saveMachine = () => store.set('machine', machine);
  const saveRecs = () => store.set('recs', recs.slice(-20));
  // Mejora 4: medida «sana» de referencia por rodamiento · Mejora 9: historial de mediciones
  let bases = store.get('bases', {});   // clave -> { ts, rpm, snr: { BPFO: dB, ... } }
  let hist = store.get('hist', []);     // [{ ts, key, name, model, rpm, snr, state }]
  const saveBases = () => store.set('bases', bases);
  const saveHist = () => store.set('hist', hist.slice(-300));
  const bKey = (mName, rb) => mName + '#' + rb.i + '#' + rb.model;
  const ORD = { ok: 0, warn: 1, bad: 2 };
  function pointBearings(rec) { return rec.point >= 0 ? rec.results.filter(rb => rb.i === rec.point) : rec.results; }
  function applyBase(rec) {
    pointBearings(rec).forEach(rb => {
      const b = bases[bKey(rec.machine, rb)]; if (!b) return;
      let up = 0;
      rb.faults.forEach(f => {
        if (f.noMed || f.snr <= -50 || b.snr[f.key] === undefined) return;
        f.delta = f.snr - b.snr[f.key];
        if (f.delta >= 10 && f.snr >= rec.sens * 0.75 && !(f.same && f.same.length)) f.state = 'bad';
        else if (f.delta >= 6 && f.state === 'ok') f.state = 'warn';
        if (f.delta > up) up = f.delta;
      });
      rb.baseTs = b.ts;
      if (up >= 6) rb.notes.push({ t: T('Ha subido {0} dB desde la medida sana del {1}.', up.toFixed(0), new Date(b.ts).toLocaleDateString(LOC)), d: up < 10 });
      rb.state = rb.faults.reduce((s, f) => ORD[f.state] > ORD[s] ? f.state : s, 'ok');
    });
    let w = rec.results.reduce((s, r) => ORD[r.state] > ORD[s] ? r.state : s, 'ok');
    if (rec.explore && ORD[rec.explore.state] > ORD[w]) w = rec.explore.state;
    rec.worst = w;
    rec.up = Math.max(0, ...pointBearings(rec).map(rb => Math.max(0, ...rb.faults.map(f => f.delta || 0))));
  }
  function addHist(rec) {
    pointBearings(rec).forEach(rb => {
      const snr = {}; rb.faults.forEach(f => { snr[f.key] = f.noMed || f.snr <= -50 ? null : +f.snr.toFixed(1); });
      hist.push({ ts: rec.ts, key: bKey(rec.machine, rb), name: rb.name, model: rb.model, rpm: Math.round(rec.rpm), snr, state: rb.state });
    });
    saveHist();
  }
  function setBase(rec) {
    pointBearings(rec).forEach(rb => {
      const snr = {}; rb.faults.forEach(f => { if (!f.noMed && f.snr > -50) snr[f.key] = f.snr; });
      bases[bKey(rec.machine, rb)] = { ts: rec.ts, rpm: rec.rpm, snr };
    });
    saveBases();
  }
  const hasBase = rec => pointBearings(rec).some(rb => bases[bKey(rec.machine, rb)]);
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
      r.innerHTML = `<input data-i="${i}" data-k="name" value="${esc(b.name)}" placeholder="${esc(T('Nombre (ej. Motor lado acople)'))}">
        <button class="x" data-del="${i}" title="${esc(T('Quitar'))}">✕</button>
        <div class="two"><select data-i="${i}" data-k="model">${modelOptions(b.model)}</select>
        <input data-i="${i}" data-k="ratio" type="number" step="0.01" min="0.05" value="${b.ratio}" title="${esc(T('Relación de velocidad'))}"></div>`;
      l.appendChild(r);
    });
    const p = $('recPoint'); const cur = p.value;
    p.innerHTML = machine.bearings.map((b, i) => `<option value="${i}">${esc(b.name)} (${esc(DB[b.model] ? DB[b.model].name : b.model)})</option>`).join('') + '<option value="-1">' + T('Toda la máquina (sin punto concreto)') + '</option>';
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
    machine.bearings.push({ name: T('Rodamiento {0}', machine.bearings.length + 1), model: '6205', ratio: 1 }); saveMachine(); renderMachine();
  });
  function renderPoints() {
    $('recPoint').innerHTML = machine.bearings.map((b, i) => `<option value="${i}">${esc(b.name)} (${esc(DB[b.model] ? DB[b.model].name : b.model)})</option>`).join('') + '<option value="-1">' + T('Toda la máquina (sin punto concreto)') + '</option>';
  }

  // ---------- Grabación ----------
  function setMsg(t) { $('recMsg').textContent = t; }
  async function record() {
    if (busy) return;
    if (S.mode === 'off') { setMsg(T('Primero inicia el micrófono (🎤 Iniciar) o la Demo.')); return; }
    if (S.filled < 4096) { setMsg(T('Espera un segundo: el micrófono aún no envía datos.')); return; }
    busy = true; $('btnRec').disabled = true;
    const dur = +$('recDur').value, fs = S.fs, target = Math.round(dur * fs);
    const chunks = []; let n = 0;
    const point = +$('recPoint').value;
    $('recBarWrap').style.display = ''; $('recBar').style.width = '0%';
    const done = new Promise(res => {
      S.rec = { active: true, onData(c) { chunks.push(c); n += c.length; if (n >= target) { S.rec.active = false; res(); } } };
    });
    setMsg(T('Grabando {0} s… mantén el micrófono quieto en el punto elegido.', dur));
    const tick = setInterval(() => { $('recBar').style.width = Math.min(100, n / target * 100) + '%'; }, 150);
    const guard = new Promise(res => setTimeout(res, (dur + 8) * 1000));
    await Promise.race([done, guard]);
    clearInterval(tick); const wasActive = S.rec && S.rec.active; S.rec = null;
    if (n < Math.min(target, fs * 8)) { setMsg(T('La grabación se cortó (no llegaron datos). Revisa el micrófono.')); finish(); return; }
    const x = new Float32Array(Math.min(n, target)); let o = 0;
    for (const c of chunks) { const m = Math.min(c.length, x.length - o); if (m <= 0) break; x.set(c.subarray(0, m), o); o += m; }
    $('recBar').style.width = '100%';
    try {
      const manual = +$('recRpm').value || 0;
      const rec = await analyze(x, fs, { point, manual, onProgress: p => setMsg(T('Analizando lo grabado… {0} %', Math.round(p * 100))) });
      applyBase(rec); addHist(rec);
      recs.push(rec); audio[rec.id] = x;
      Object.keys(audio).slice(0, Math.max(0, Object.keys(audio).length - MAX_AUDIO_KEEP)).forEach(k => delete audio[k]);
      saveRecs(); renderRecs(); showExplore(rec);
      setMsg(T('Listo. Puedes grabar otro punto o abrir el informe.'));
    } catch (e) { console.error(e); setMsg(T('Error al analizar: {0}', e.message)); }
    finish();
    function finish() { busy = false; $('btnRec').disabled = false; setTimeout(() => { $('recBarWrap').style.display = 'none'; }, 800); }
  }


  // ---------- Exploración: máquina sin datos de rodamientos ----------
  // Busca golpes periódicos en la envolvente promedio, sin saber qué rodamiento hay.
  function noiseAt(env, k, bins) {
    const v = []; for (let j = k - 40; j <= k + 40; j++) { if (j < 2 || j >= env.length || Math.abs(j - k) <= bins + 2) continue; v.push(env[j]); }
    v.sort((a, b) => a - b); return (v[v.length >> 1] || 1e-12) + 1e-12;
  }
  function peakSnr(env, fs, n, f, tol) {
    const bin = fs / n, kc = f / bin, w = Math.max(2, Math.ceil(f * tol / bin));
    let pk = 0, pkK = Math.round(kc);
    for (let k = Math.max(2, Math.round(kc) - w); k <= Math.min(env.length - 2, Math.round(kc) + w); k++) if (env[k] > pk) { pk = env[k]; pkK = k; }
    return { snr: 20 * Math.log10((pk + 1e-12) / noiseAt(env, pkK, w)), hz: pkK * bin };
  }
  function explore(env, fs, n, rpm, kurt) {
    const bin = fs / n, f1 = rpm ? rpm / 60 : 0, kmax = Math.min(env.length - 3, Math.floor(Math.min(1200, fs / 2 - 300) / bin));
    const warn = sens() * 0.75;
    let best = null, rotation = false;
    const near = (a, b, t) => Math.abs(a - b) <= t * Math.max(a, b);
    for (let k = Math.ceil(5 / bin); k <= Math.min(kmax, Math.floor(600 / bin)); k++) {
      if (!(env[k] > env[k - 1] && env[k] >= env[k + 1])) continue;
      const f = k * bin, p = peakSnr(env, fs, n, f, 0.02); if (p.snr < 8) continue;
      if (f1) { const m = Math.round(f / f1); if (m >= 1 && m <= 6 && near(f, m * f1, 0.03)) { rotation = true; continue; } }
      let hs = [p.snr], h = 0;
      for (let m = 2; m <= 4; m++) { if (f * m > kmax * bin) break; const q = peakSnr(env, fs, n, f * m, 0.02); if (q.snr >= 6) { h++; hs.push(q.snr); } }
      const score = hs.reduce((a, b) => a + b, 0) + h * 4;
      if (h >= 1 && (!best || score > best.score)) best = { f: p.hz, snr: p.snr, h, score };
    }
    const out = { kurt, rotation, family: null, side: false, cand: {}, rpm };
    if (best) {
      out.family = best;
      if (f1) {
        const a = peakSnr(env, fs, n, best.f - f1, 0.03), b = peakSnr(env, fs, n, best.f + f1, 0.03);
        out.side = a.snr >= 6 && b.snr >= 6;
        const r = best.f / f1; best.ratio = r;
        FAULTS.forEach(ft => {
          const list = [];
          Object.keys(DB).forEach(k => {
            const o = DB[k].frequencies[ft.key]; if (!o) return;
            const dd = Math.min(Math.abs(o - r), ft.key === 'BSF' ? Math.abs(2 * o - r) : 9e9) / r; if (dd <= 0.03) list.push([dd, DB[k].name]);
          });
          if (list.length) out.cand[ft.key] = list.sort((a, b) => a[0] - b[0]).map(x => x[1]);
        });
      }
    }
    const strong = best && best.snr >= sens() && best.h >= 1;
    out.state = strong ? 'bad' : (best && best.snr >= warn) || kurt >= 12 ? 'warn' : 'ok';
    return out;
  }
  function explainExplore(ex) {
    const L = [];
    const kl = ex.kurt >= 12 ? T('alta') : ex.kurt >= 5 ? T('algo alta') : T('normal');
    L.push(T('Impulsividad (curtosis {0}): {1}.', ex.kurt.toFixed(1), kl));
    if (ex.family) {
      const f = ex.family;
      L.push(f.ratio ? T('Golpes periódicos a {0} Hz ({1}× el giro), {2} dB sobre el ruido.', f.f.toFixed(1), f.ratio.toFixed(2), f.snr.toFixed(0))
        : T('Golpes periódicos a {0} Hz, {1} dB sobre el ruido (sin RPM no se puede comparar con rodamientos).', f.f.toFixed(1), f.snr.toFixed(0)));
      if (f.ratio) {
        L.push(ex.side ? T('Tiene bandas laterales a ±1× giro: típico de pista interna.') : T('No tiene bandas laterales del giro: típico de pista externa, bolas o jaula.'));
        const keys = Object.keys(ex.cand);
        if (keys.length) keys.forEach(k => { const ft = FAULTS.find(x => x.key === k); L.push(T('Compatible con {0}: {1}', T(ft.name), ex.cand[k].slice(0, 5).join(', ') + (ex.cand[k].length > 5 ? '…' : ''))); });
        else L.push(T('Ningún modelo de la base coincide con esa frecuencia: puede ser otro rodamiento o un problema distinto.'));
      }
    } else L.push(T('No se ve ningún golpe periódico claro: no hay indicios de fallo de rodamiento.'));
    if (ex.rotation) L.push(T('Hay energía en múltiplos del giro (1×–4×): puede ser desequilibrio o desalineación, no un rodamiento.'));
    L.push(T('Con estos datos no se puede saber cuántos rodamientos hay ni cuál es: solo si hay un fallo y de qué tipo. Para localizarlo, graba pegando el micrófono a cada rodamiento.'));
    return L;
  }

  // ---------- Análisis de lo grabado ----------
  const tick0 = () => new Promise(r => setTimeout(r, 0));
  // Mejora 3: envolvente lenta (200 muestras/s) de la grabación y búsqueda del giro entre 0,5 y 8 Hz.
  function slowRotation(x, fs) {
    const SFS = 200, step = Math.max(1, Math.round(fs / SFS)), len = Math.floor(x.length / step);
    if (len < 1024) return null;
    const e = new Float32Array(len); let hp = 0, prev = 0;
    for (let j = 0; j < len; j++) {
      let acc = 0;
      for (let i = j * step; i < (j + 1) * step; i++) { hp = 0.995 * (hp + x[i] - prev); prev = x[i]; acc += Math.abs(hp); }
      e[j] = acc / step;
    }
    const r = DSP.detectSlowRotation(e, SFS, 0.5, 8);
    return r.hz > 0 && r.conf > 0.35 ? { hz: r.hz, conf: r.conf * 0.8 } : null;
  }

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
      // Mejora 3: giro lento (30-480 RPM) buscado en la envolvente de toda la grabación
      if (!rpm) { const sr = slowRotation(x, fs); if (sr) { rpm = sr.hz * 60; rpmSrc = 'lento'; rpmConf = sr.conf; } }
      if (!rpm) { const live = A.currentRpm(); if (live) { rpm = live; rpmSrc = 'en vivo'; rpmConf = 0.5; } }
    }
    // Mejora 6: margen de búsqueda según lo fiables que son las RPM
    const tol = rpmSrc === 'manual' ? 0.02
      : Math.min(0.045, 0.025 + (1 - Math.max(0, Math.min(1, rpmConf))) * 0.02 + (rpmSrc === 'lento' ? 0.01 : 0));
    // Mejora 1: por debajo de esta frecuencia el análisis no separa el fallo del fondo
    const minHz = (A.MIN_BINS || 4) * fs / n;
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
        faults: FAULTS.map(f => { const hz = (o[f.key] || 0) * f1; return { key: f.key, name: f.name, hz, sum: 0, hit: 0, noMed: hz > 0 && hz < minHz }; }) };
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
        if (!f.hz || f.hz > fs / 2 || f.noMed) return;
        const sc = DSP.faultScore(es, fs, n, f.hz, tol); const v = Math.max(-5, sc.snr);
        f.sum += v; if (v >= warn) f.hit++;
      }));
      if (w % 2 === 1) { opt.onProgress((w + 1) / nw); await tick0(); }
    }
    for (let k = 0; k < avgEnv.length; k++) avgEnv[k] /= nw;
    const envAvg = Float32Array.from(avgEnv);
    const ex = explore(envAvg, fs, n, rpm, kurtSum / nw);
    // 5) resultados por rodamiento sobre el espectro promedio (con reparto de armónicos coincidentes)
    const results = bear.map(b => ({ i: b.i, name: b.name, model: b.model, modelName: b.modelName, quality: b.quality, ratio: b.ratio, faults: [], state: 'ok', notes: [] }));
    if (rpm) {
      const first = bear.map(b => b.faults.map(f => (f.hz && f.hz < fs / 2 && !f.noMed) ? DSP.faultScore(envAvg, fs, n, f.hz, tol) : null));
      bear.forEach((b, bi) => {
        b.faults.forEach((f, fi) => {
          const me = first[bi][fi]; let sc = me;
          if (me) {
            const skip = [];
            b.faults.forEach((o, oi) => { if (oi !== fi && first[bi][oi] && first[bi][oi].fund > me.fund + 6) for (let m = 1; m <= 4; m++) skip.push(o.hz * m); });
            if (skip.length) sc = DSP.faultScore(envAvg, fs, n, f.hz, tol, skip);
          }
          const snr = sc ? Math.max(-5, sc.snr) : -99, pers = f.hit / nw;
          let st = 'ok';
          if (snr >= sens() && pers >= 0.5) st = 'bad'; else if (snr >= warn) st = 'warn';
          results[bi].faults.push({ key: f.key, name: f.name, hz: f.hz, snr, pers, state: st, ambig: [], noMed: !!f.noMed });
        });
      });
      // Mejora 2: dentro del mismo rodamiento, dos fallos con la misma frecuencia no se pueden distinguir
      const binHz0 = fs / n;
      results.forEach(rb => rb.faults.forEach((f, i) => rb.faults.forEach((g, j) => {
        if (j <= i || !f.hz || !g.hz) return;
        if (Math.abs(f.hz - g.hz) <= Math.max(2 * tol * Math.max(f.hz, g.hz), 2 * binHz0)) {
          f.same = (f.same || []).concat(g.key); g.same = (g.same || []).concat(f.key);
          const tf = T(g.name), tg = T(f.name);
          if (!f.ambig.includes(tf)) f.ambig.push(tf); if (!g.ambig.includes(tg)) g.ambig.push(tg);
          if (f.state === 'bad') f.state = 'warn'; if (g.state === 'bad') g.state = 'warn';
        }
      })));
      // ambigüedad entre rodamientos / con el giro
      results.forEach((rb, bi) => rb.faults.forEach(f => {
        if (f.state === 'ok' || !f.hz) return;
        results.forEach((rc, ci) => rc.faults.forEach(g => {
          if ((ci === bi && g.key === f.key) || !g.hz) return;
          if (ci === bi) return; // dentro del mismo rodamiento ya se reparten los armónicos
          for (let m1 = 1; m1 <= 2; m1++) for (let m2 = 1; m2 <= 2; m2++) {
            const a = f.hz * m1, c = g.hz * m2;
            if (Math.abs(a - c) <= 0.03 * Math.max(a, c)) { const t = `${rc.name} (${T(g.name)})`; if (!f.ambig.includes(t)) f.ambig.push(t); }
          }
        }));
        const f1 = bear[bi].f1; for (let m = 1; m <= 4; m++) if (f1 && Math.abs(f.hz - f1 * m) <= 0.03 * f.hz && m > 0) { f.ambig.push(T('{0}× giro del eje', m)); break; }
      }));
      results.forEach(rb => {
        const order = { ok: 0, warn: 1, bad: 2 };
        rb.state = rb.faults.reduce((s, f) => order[f.state] > order[s] ? f.state : s, 'ok');
        const worst = rb.faults.filter(f => f.snr > -50).sort((a, b) => b.snr - a.snr)[0]; rb.worst = worst || null;
        if (rb.state !== 'ok' && worst) {
          if (worst.ambig.length) rb.notes.push({ t: T('Dudoso: la frecuencia coincide con {0}. Mide también cerca del otro rodamiento.', worst.ambig.join(', ')), d: true });
          if (worst.pers < 0.5) rb.notes.push({ t: T('Señal intermitente: aparece en menos de la mitad de la grabación.') });
        }
        if (rb.quality !== 'ref') rb.notes.push({ t: T('Geometría del modelo estimada: confirma las frecuencias con la ficha del fabricante.') });
        // Mejora 1 y 2: avisos claros
        const nm = rb.faults.filter(f => f.noMed).map(f => T(f.name));
        if (nm.length) rb.notes.push({ t: T('No medible: {0}. Con este giro la frecuencia es menor de {1} Hz y el análisis no la separa del fondo.', nm.join(', '), minHz.toFixed(1)), d: true });
        if (rb.faults.some(f => f.same && f.same.length)) rb.notes.push({ t: T('Dos tipos de fallo caen en la misma frecuencia: no se pueden distinguir. Revisa las RPM y el modelo del rodamiento.'), d: true });
      });
    }
    if (rpmSrc === 'lento') results.forEach(rb => rb.notes.push({ t: T('Giro lento detectado en la envolvente: valor orientativo, confírmalo con la cámara (Averiguar RPM).') }));
    // 6) curva de envolvente para el informe (máx. 480 puntos)
    const binHz = fs / n, fmaxEnv = Math.min(2500, Math.max(300, 3.3 * Math.max(0, ...bear.map(b => b.faults[1].hz))), fs / 2);
    const kmax = Math.floor(fmaxEnv / binHz), pts = 480, plot = [];
    let mx = 1e-12; for (let k = 3; k < kmax; k++) if (envAvg[k] > mx) mx = envAvg[k];
    for (let p = 0; p < pts; p++) { let m = 0; const k0 = Math.floor(3 + p * (kmax - 3) / pts), k1 = Math.floor(3 + (p + 1) * (kmax - 3) / pts); for (let k = k0; k <= k1; k++) if (envAvg[k] > m) m = envAvg[k]; plot.push(+(m / mx).toFixed(3)); }
    const order = { ok: 0, warn: 1, bad: 2 };
    let worst = results.reduce((s, r) => order[r.state] > order[s] ? r.state : s, 'ok');
    if (order[ex.state] > order[worst]) worst = ex.state;
    return {
      id: 'r' + Date.now(), ts: new Date().toISOString(), point: opt.point, duration: Math.round(x.length / fs), fs, mode: S.mode,
      mic: $('micInfo').textContent, rpm: rpm || 0, rpmSrc, rpmConf, band, kurt: kurtSum / nw, windows: nw, sens: sens(),
      level: S.levelDb, plot, fmaxEnv, results, worst, machine: machine.name,
      explore: { state: ex.state, lines: explainExplore(ex), f: ex.family ? ex.family.f : 0 }
    };
  }

  // ---------- Lista de grabaciones ----------
  const STX = { ok: T('Normal'), warn: T('Atención'), bad: T('Fallo probable') };
  function pointName(r) { return r.point >= 0 && r.results[r.point] ? r.results[r.point].name : T('Toda la máquina'); }
  function renderRecs() {
    const l = $('recList'); l.innerHTML = '';
    if (!recs.length) { l.innerHTML = '<div class="muted small">' + T('Aún no hay grabaciones.') + '</div>'; return; }
    recs.forEach((r, i) => {
      const d = document.createElement('div'); d.className = 'rrow';
      const t = new Date(r.ts).toLocaleTimeString(LOC, { hour: '2-digit', minute: '2-digit' });
      const up = r.up >= 1 ? ' · ' + T('↑ +{0} dB desde la sana', r.up.toFixed(0)) : '';
      d.innerHTML = `<span><b>${esc(pointName(r))}</b> · ${r.duration} s · ${Math.round(r.rpm)} RPM · ${t}${r.mode === 'demo' ? ' · ' + T('demo') : ''}${up}</span>
        <span class="chip ${r.worst}">${STX[r.worst]}</span>
        <button data-base="${i}" title="${esc(T('Guardar esta medición como referencia de rodamiento sano'))}">${hasBase(r) ? T('Sana ✔') : T('Marcar sana')}</button>
        <button data-wav="${i}" ${audio[r.id] ? '' : 'disabled title="' + esc(T('El audio solo se guarda mientras la página está abierta')) + '"'}>WAV</button>
        <button data-rm="${i}" title="Borrar">✕</button>`;
      l.appendChild(d);
    });
  }
  $('recList').addEventListener('click', e => {
    const w = e.target.dataset.wav, rm = e.target.dataset.rm, bs = e.target.dataset.base;
    if (bs !== undefined) {
      const r = recs[+bs];
      if (r.mode === 'demo') { setMsg(T('Una medición de la demo no sirve como referencia.')); return; }
      if (r.worst === 'bad' && !confirm(T('Esta medición da «Fallo probable». ¿Guardarla igualmente como sana?'))) return;
      setBase(r); renderRecs(); setMsg(T('Guardada como medida sana: {0}. Las próximas mediciones de ese punto se comparan con ella.', pointName(r)));
      return;
    }
    if (w !== undefined) { const r = recs[+w]; if (audio[r.id]) download(`grabacion_${r.id}.wav`, wav(audio[r.id], r.fs), 'audio/wav'); }
    if (rm !== undefined) { const r = recs.splice(+rm, 1)[0]; delete audio[r.id]; saveRecs(); renderRecs(); }
  });
  $('btnRecClear').addEventListener('click', () => { recs = []; Object.keys(audio).forEach(k => delete audio[k]); saveRecs(); renderRecs(); setMsg(T('Grabaciones borradas.')); });
  function showExplore(r) {
    const b = $('exploreBox'); if (!r || !r.explore) { b.innerHTML = ''; return; }
    b.innerHTML = '<b>' + esc(T('Análisis sin conocer el rodamiento')) + '</b><ul>' + r.explore.lines.map(l => '<li>' + esc(l) + '</li>').join('') + '</ul>';
  }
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
      if (!per.length) { state = 'none'; notes.push({ t: T('Sin mediciones.') }); }
      else {
        if (own) {
          state = own.rb.state; where = pointName(own.rec);
          if (state !== 'ok' && best !== own && best.snr > own.snr + 6 && best.rb.state !== 'ok') { state = 'doubt'; notes.push({ t: T('La señal es mucho más fuerte en «{0}» que en su propio punto: puede venir de otro rodamiento.', pointName(best.rec)), d: true }); }
          else if (state === 'ok' && best !== own && best.rb.state !== 'ok') notes.push({ t: T('Se ve una firma parecida en «{0}», pero no en su propio punto: lo más probable es que no sea de este rodamiento.', pointName(best.rec)) });
        } else {
          state = best.rb.state !== 'ok' ? 'doubt' : 'none'; where = pointName(best.rec);
          notes.push({ t: T('No hay medición en su propio punto. Graba con el micrófono pegado a este rodamiento.') });
        }
        ref.rb.notes.forEach(n => { if (!notes.some(m => m.t === n.t)) notes.push(n); });
      }
      return { b, bi, per, own, best, ref, state, notes, where, doubt: notes.some(n => n.d) };
    });
    return out;
  }
  const RECO = {
    ok: T('Sin firmas de fallo. Seguir con el control habitual y repetir la medida en el mismo punto para tener tendencia.'),
    warn: T('Aparece una firma débil. Repetir la medida en 1-2 semanas en el mismo punto y comprobar con un acelerómetro si es posible.'),
    bad: T('Firma clara de fallo. Programar inspección o cambio y confirmar con un analizador de vibraciones.'),
    doubt: T('No se puede asegurar cuál rodamiento es. Medir de nuevo pegando el micrófono a cada uno y comparar.'),
    none: T('Sin datos.')
  };
  const LBL = { ok: T('Normal'), warn: T('Atención'), bad: T('Fallo probable'), doubt: T('Dudoso'), none: T('Sin medir') };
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
    h.push(`<!DOCTYPE html><html lang="${A.LANG}"><head><meta charset="utf-8"><title>${esc(T('Informe {0}', machine.name))}</title><style>
body{font:14px/1.45 system-ui,Segoe UI,Arial,sans-serif;color:#0f172a;max-width:860px;margin:24px auto;padding:0 16px}
h1{font-size:22px;margin:0}h2{font-size:16px;border-bottom:2px solid #e2e8f0;padding-bottom:4px;margin-top:26px}h3{font-size:14px;margin:14px 0 4px}
table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid #cbd5e1;padding:5px 8px;text-align:left;vertical-align:top;font-size:13px}th{background:#f1f5f9}
.pill{display:inline-block;color:#fff;border-radius:99px;padding:1px 10px;font-weight:700;font-size:12px}.muted{color:#64748b;font-size:12px}
.note{background:#fffbeb;border:1px solid #fde68a;padding:6px 10px;border-radius:6px;margin:4px 0;font-size:13px}
.btn{position:fixed;top:10px;right:10px}@media print{.btn{display:none}body{margin:0}h2{break-after:avoid}.rec{break-inside:avoid}}</style></head><body>
<button class="btn" onclick="print()">${esc(T('Imprimir / PDF'))}</button>
<h1>${esc(T('Informe de estado de rodamientos'))}</h1>
<div class="muted">${esc(T('Máquina'))}: <b>${esc(machine.name)}</b> · ${esc(T('Fecha'))}: ${now.toLocaleString(LOC)} · ${esc(T('Grabaciones'))}: ${recs.length} · ${esc(T('Generado por Analizador de Rodamientos Pro v2.3'))}</div>
<h2>${esc(T('Resumen'))}</h2>
<p>${esc(T('Estado general'))}: <span class="pill" style="background:${COL[overall]}">${LBL[overall]}</span></p>
<table><tr><th>${esc(T('Rodamiento'))}</th><th>${esc(T('Modelo'))}</th><th>${esc(T('Estado'))}</th><th>${esc(T('Fallo sospechado'))}</th><th>${esc(T('Medido en'))}</th><th>${esc(T('Qué hacer'))}</th></tr>`);
    sum.forEach(x => {
      const wf = x.ref && x.ref.rb.worst && x.state !== 'ok' && x.state !== 'none' ? `${esc(T(x.ref.rb.worst.name))} (+${x.ref.rb.worst.snr.toFixed(0)} dB)` : '—';
      h.push(`<tr><td><b>${esc(x.b.name)}</b></td><td>${esc((DB[x.b.model] || {}).name || x.b.model)}</td><td><span class="pill" style="background:${COL[x.state]}">${LBL[x.state]}</span></td><td>${wf}</td><td>${esc(x.where || '—')}</td><td>${esc(RECO[x.state])}</td></tr>`);
    });
    h.push('</table>');
    sum.filter(x => x.notes.length).forEach(x => { x.notes.forEach(n => h.push(`<div class="note"><b>${esc(x.b.name)}:</b> ${esc(n.t)}</div>`)); });
    h.push(`<h2>${esc(T('Detalle por grabación'))}</h2>`);
    recs.forEach((r, i) => {
      const src = r.rpmSrc === 'manual' ? T('manual') : r.rpmSrc === 'auto' ? T('auto') : T('en vivo');
      h.push(`<div class="rec"><h3>${i + 1}. ${esc(T('Punto'))}: ${esc(pointName(r))} · ${new Date(r.ts).toLocaleString(LOC)}</h3>
<div class="muted">${r.duration} s · ${esc(T('eje {0} RPM ({1})', Math.round(r.rpm), src))} · ${esc(T('banda {0}–{1} Hz · curtosis {2} · {3} ventanas · umbral {4} dB', Math.round(r.band[0]), Math.round(r.band[1]), r.kurt.toFixed(1), r.windows, r.sens))}${r.mode === 'demo' ? ' · <b>' + esc(T('DATOS SIMULADOS')) + '</b>' : ''}<br>${esc(r.mic)}</div>${svgEnv(r)}
${r.explore ? '<div class="note"><b>' + esc(T('Análisis sin conocer el rodamiento')) + ':</b><ul style="margin:4px 0 0 18px">' + r.explore.lines.map(l => '<li>' + esc(l) + '</li>').join('') + '</ul></div>' : ''}
<table><tr><th>${esc(T('Rodamiento'))}</th><th>${esc(T('Fallo'))}</th><th>${esc(T('Frecuencia'))}</th><th>${esc(T('Señal sobre ruido'))}</th><th>${esc(T('Presencia'))}</th><th>${esc(T('Estado'))}</th></tr>`);
      r.results.forEach(rb => rb.faults.forEach(f => {
        if (f.snr < -50) return;
        h.push(`<tr><td>${esc(rb.name)}</td><td>${esc(T(f.name))}</td><td>${f.hz.toFixed(1)} Hz</td><td>${f.noMed || f.snr <= -50 ? '—' : f.snr.toFixed(0) + ' dB' + (f.delta != null ? ` (${f.delta >= 0 ? '+' : ''}${f.delta.toFixed(0)} ${esc(T('vs sana'))})` : '')}</td><td>${f.state === 'ok' ? '—' : Math.round(f.pers * 100) + ' %'}</td><td style="color:${COL[f.state]};font-weight:700">${f.noMed ? esc(T('No medible')) : LBL[f.state]}${f.ambig.length ? ' (' + esc(T('dudoso: {0}', f.ambig.join(', '))) + ')' : ''}</td></tr>`);
      }));
      h.push('</table></div>');
    });
    // Mejora 9: historial (tendencia) de cada rodamiento de esta máquina
    const mine = hist.filter(e => e.key.indexOf(machine.name + '#') === 0);
    if (mine.length) {
      h.push(`<h2>${esc(T('Historial por rodamiento'))}</h2>`);
      const keys = [...new Set(mine.map(e => e.key))];
      keys.forEach(k => {
        const rows = mine.filter(e => e.key === k).slice(-12), b = bases[k];
        h.push(`<h3>${esc(rows[rows.length - 1].name)} · ${esc(rows[rows.length - 1].model)}${b ? ' · ' + esc(T('sana del {0}', new Date(b.ts).toLocaleDateString(LOC))) : ''}</h3>`);
        h.push(`<table><tr><th>${esc(T('Fecha'))}</th><th>RPM</th>${FAULTS.map(f => `<th>${esc(T(f.name))}</th>`).join('')}<th>${esc(T('Estado'))}</th></tr>`);
        rows.forEach(e => h.push(`<tr><td>${new Date(e.ts).toLocaleString(LOC)}</td><td>${e.rpm}</td>${FAULTS.map(f => {
          const v = e.snr[f.key], d = b && v != null && b.snr[f.key] !== undefined ? v - b.snr[f.key] : null;
          return `<td>${v == null ? '—' : v.toFixed(0) + ' dB' + (d != null ? ` (${d >= 0 ? '+' : ''}${d.toFixed(0)})` : '')}</td>`;
        }).join('')}<td>${esc(STX[e.state] || e.state)}</td></tr>`));
        h.push('</table>');
      });
    }
    h.push(`<h2>${esc(T('Cómo leer este informe'))}</h2>
<ul><li><b>${esc(T('Señal sobre ruido'))}</b>: ${esc(T('cuánto sobresale la frecuencia del fallo respecto al ruido de alrededor en el espectro de la envolvente.'))}</li>
<li><b>${esc(T('Presencia'))}</b>: ${esc(T('porcentaje de la grabación en que aparece. Un fallo real suele estar casi siempre.'))}</li>
<li><b>${esc(T('Dudoso'))}</b>: ${esc(T('la frecuencia de un rodamiento coincide con la de otro o con un armónico del giro.'))}</li></ul>
<div class="note">${esc(T('Este análisis es indicativo. Un micrófono de móvil o PC oye mal las frecuencias bajas y no sustituye a un acelerómetro ni a un analizador certificado. Las frecuencias de modelos con geometría estimada pueden variar según el fabricante.'))}</div>
</body></html>`);
    return h.join('\n');
  }
  $('btnReport').addEventListener('click', () => {
    if (!recs.length) { setMsg(T('Graba al menos un punto para generar el informe.')); return; }
    const w = window.open('', '_blank'); const html = buildReport();
    if (w) { w.document.open(); w.document.write(html); w.document.close(); } else download(`informe_${Date.now()}.html`, html, 'text/html');
  });
  $('btnReportDl').addEventListener('click', () => {
    if (!recs.length) { setMsg(T('Graba al menos un punto para generar el informe.')); return; }
    download(`informe_${machine.name.replace(/[^\w-]+/g, '_')}_${new Date().toISOString().slice(0, 10)}.html`, buildReport(), 'text/html');
  });

  renderMachine(); renderRecs();
  window.__machine = { analyze, buildReport, summarize, get recs() { return recs; }, get machine() { return machine; }, set machine(v) { machine = v; renderMachine(); } };
})();

