(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const T = window.T, LOC = window.I18N.LOC[window.I18N.lang];
  const DSP = window.DSP;

  // ---------- Ajustes guardados ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('rod.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('rod.' + k, JSON.stringify(v)); } catch (e) {} }
  };

  // ---------- Constantes ----------
  const FAULTS = [
    { key: 'BPFO', name: 'Pista externa', color: '#f59e0b' },
    { key: 'BPFI', name: 'Pista interna', color: '#a78bfa' },
    { key: 'BSF',  name: 'Bolas / rodillos', color: '#34d399' },
    { key: 'FTF',  name: 'Jaula', color: '#60a5fa' }
  ];
  const SPEC_N = 16384;     // espectro en vivo
  const ROT_N = 65536;      // detección de giro (más resolución)
  const ENV_N = 32768;      // envolvente
  const RING = 65536;
  const BANDS = [[500, 2000], [1500, 4000], [3000, 8000], [6000, 16000]];

  // ---------- Estado ----------
  const S = {
    mode: 'off',            // off | mic | demo
    fs: 48000,
    ring: new Float32Array(RING), w: 0, filled: 0,
    ctx: null, stream: null, node: null, gainNode: null, demoTimer: null,
    spec: null, peakHold: null, noiseDb: -100, levelDb: -100, peakDb: -100,
    rotHist: [], rpmAuto: 0, rpmConf: 0,
    env: null, envFmax: 1000, bandUsed: BANDS[1], kurt: 0,
    snr: { BPFO: -99, BPFI: -99, BSF: -99, FTF: -99 },
    hoverX: null, specFrame: 0
  };
  // Mejora 3: registro lento de la envolvente (200 muestras/s, ~20 s) para ver giros lentos (30-480 RPM),
  // que el micrófono no oye como tono pero sí como golpeteo que sube y baja con cada vuelta.
  const SLOW_FS = 200, SLOW_N = 4096;
  const slow = { buf: new Float32Array(SLOW_N), w: 0, filled: 0, acc: 0, cnt: 0, prev: 0, hp: 0 };
  function slowReset() { slow.buf.fill(0); slow.w = 0; slow.filled = 0; slow.acc = 0; slow.cnt = 0; slow.prev = 0; slow.hp = 0; }
  function slowPush(a) {
    const step = Math.max(1, Math.round(S.fs / SLOW_FS));
    for (let i = 0; i < a.length; i++) {
      // paso alto simple (quita zumbido grave) y valor absoluto = envolvente bruta
      slow.hp = 0.995 * (slow.hp + a[i] - slow.prev); slow.prev = a[i];
      slow.acc += Math.abs(slow.hp); slow.cnt++;
      if (slow.cnt >= step) { slow.buf[slow.w] = slow.acc / slow.cnt; slow.w = (slow.w + 1) % SLOW_N; slow.filled = Math.min(SLOW_N, slow.filled + 1); slow.acc = 0; slow.cnt = 0; }
    }
  }
  const ringPush = a => {
    if (S.rec && S.rec.active) S.rec.onData(Float32Array.from(a));
    for (let i = 0; i < a.length; i++) { S.ring[S.w] = a[i]; S.w = (S.w + 1) % RING; }
    S.filled = Math.min(RING, S.filled + a.length);
    slowPush(a);
  };
  const ringLast = n => {
    const out = new Float32Array(n);
    let idx = (S.w - n + RING * 2) % RING;
    for (let i = 0; i < n; i++) { out[i] = S.ring[idx]; idx = (idx + 1) % RING; }
    return out;
  };

  // ---------- Rodamientos ----------
  const DB = window.bearingDatabase || {};
  function buildBearingList(filter) {
    const sel = $('bearingSelect'); const cur = store.get('bearing', '6205');
    sel.innerHTML = '';
    const o = document.createElement('option'); o.value = 'custom'; o.textContent = T('Personalizado (introducir frecuencias)'); sel.appendChild(o);
    const groups = {};
    Object.keys(DB).forEach(k => {
      const b = DB[k];
      const brandsStr = (b.brands || []).join(' ').toLowerCase();
      const txt = (k + ' ' + b.name + ' ' + brandsStr).toLowerCase();
      if (filter && !txt.includes(filter.toLowerCase())) return;
      (groups[b.type] = groups[b.type] || []).push(k);
    });
    Object.keys(groups).forEach(t => {
      const g = document.createElement('optgroup'); g.label = T(t);
      groups[t].forEach(k => {
        const op = document.createElement('option'); op.value = k;
        const b = DB[k];
        const brandLabel = b.brands && b.brands.length ? ' · ' + b.brands.join('/') : '';
        op.textContent = b.name + brandLabel;
        g.appendChild(op);
      });
      sel.appendChild(g);
    });
    if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
    else if (sel.options.length > 1) sel.value = sel.options[1].value;
    sel.size = filter ? Math.min(8, sel.options.length) : 1;
    onBearingChange();
  }
  function orders() {
    const v = $('bearingSelect').value;
    if (v === 'custom') return { BPFO: +$('cBPFO').value, BPFI: +$('cBPFI').value, BSF: +$('cBSF').value, FTF: +$('cFTF').value };
    return DB[v] ? DB[v].frequencies : { BPFO: 3.05, BPFI: 4.95, BSF: 1.99, FTF: 0.38 };
  }
  function onBearingChange() {
    const v = $('bearingSelect').value; store.set('bearing', v);
    $('customBox').classList.toggle('hidden', v !== 'custom');
    const b = DB[v];
    $('bearingInfo').textContent = b ? T('{0} · {1}×{2}×{3} mm · {4} elementos de {5} mm. ', T(b.type), b.innerDiameter, b.outerDiameter, b.width, b.ballCount, b.ballDiameter) + (b.dataQuality === 'ref' ? T('✔ Geometría de tabla de referencia.') : T('⚠ Geometría estimada: confirma con la ficha del fabricante o usa «Personalizado».')) + (b.brands && b.brands.length ? ' ' + b.brands.join(' · ') + '.' : '') : T('Introduce los múltiplos de la ficha del fabricante.');
    S.snr = { BPFO: -99, BPFI: -99, BSF: -99, FTF: -99 };
    buildLegend();
  }

  // ---------- RPM ----------
  const rpmMode = () => document.querySelector('#rpmMode .on').dataset.m;
  function currentRpm() {
    if (rpmMode() === 'manual') return +$('rpmManual').value || 0;
    return S.rpmAuto;
  }
  // Mejora 1: mínimo de casillas de la envolvente para poder medir una frecuencia de fallo.
  const MIN_BINS = 4;
  // Mejora 6: margen de búsqueda del pico según lo fiables que son las RPM.
  //  manual (escritas o de la cámara): 2 % · auto seguro: 2,5 % · auto dudoso: hasta 4,5 %.
  function faultTol() {
    if (rpmMode() === 'manual') return 0.02;
    const c = Math.max(0, Math.min(1, S.rpmConf || 0));
    const t = 0.025 + (1 - c) * 0.02 + (S.rpmSrc === 'lento' ? 0.01 : 0);
    return Math.min(0.045, t);
  }
  function faultHz() {
    const rpm = currentRpm(), o = orders(), f1 = rpm / 60, r = { '1X': f1 };
    FAULTS.forEach(f => r[f.key] = (o[f.key] || 0) * f1);
    return r;
  }

  // ---------- Audio: micrófono ----------
  const WORKLET = `class P extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(1024);this.i=0}process(i){const c=i[0]&&i[0][0];if(c){for(let k=0;k<c.length;k++){this.b[this.i++]=c[k];if(this.i===1024){this.port.postMessage(this.b.slice());this.i=0}}}return true}}registerProcessor('cap',P)`;

  function micError(e) {
    const m = {
      NotAllowedError: T('Permiso denegado. Permite el micrófono en el navegador y pulsa Iniciar otra vez.'),
      NotFoundError: T('No se encontró ningún micrófono.'),
      NotReadableError: T('El micrófono está ocupado por otra aplicación.'),
      OverconstrainedError: T('Ese micrófono ya no está disponible.'),
      SecurityError: T('El navegador exige HTTPS para usar el micrófono.')
    };
    return m[e && e.name] || T('No se pudo abrir el micrófono: {0}', (e && e.message || e));
  }

  async function listMics(selectedId) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
    const sel = $('micSelect'); sel.innerHTML = '';
    devs.forEach((d, i) => {
      const o = document.createElement('option'); o.value = d.deviceId;
      o.textContent = d.label || T('Micrófono {0}', i + 1); sel.appendChild(o);
    });
    if (!devs.length) sel.innerHTML = '<option value="">' + T('Sin micrófonos') + '</option>';
    if (selectedId && [...sel.options].some(o => o.value === selectedId)) sel.value = selectedId;
  }

  async function openStream(deviceId) {
    const base = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 1 }, sampleRate: { ideal: 48000 } };
    if (deviceId) {
      try { return await navigator.mediaDevices.getUserMedia({ audio: Object.assign({ deviceId: { exact: deviceId } }, base) }); }
      catch (e) { if (e.name !== 'OverconstrainedError' && e.name !== 'NotFoundError') throw e; }
    }
    return navigator.mediaDevices.getUserMedia({ audio: base });
  }

  async function startMic() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw Object.assign(new Error('sin API'), { name: 'SecurityError' });
    }
    const wanted = $('micSelect').value || store.get('mic', '');
    stopAll(true); clearWater();
    const stream = await openStream(wanted);
    const track = stream.getAudioTracks()[0], st = track.getSettings ? track.getSettings() : {};
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC(); if (ctx.state === 'suspended') await ctx.resume();
    S.ctx = ctx; S.stream = stream; S.fs = ctx.sampleRate;
    const src = ctx.createMediaStreamSource(stream);
    const gain = ctx.createGain(); gain.gain.value = +$('gain').value; S.gainNode = gain;
    src.connect(gain);
    const mute = ctx.createGain(); mute.gain.value = 0; mute.connect(ctx.destination);
    let ok = false;
    if (ctx.audioWorklet) {
      try {
        const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
        await ctx.audioWorklet.addModule(url);
        const node = new AudioWorkletNode(ctx, 'cap', { numberOfOutputs: 1, outputChannelCount: [1] });
        node.port.onmessage = e => ringPush(e.data);
        gain.connect(node); node.connect(mute); S.node = node; ok = true;
      } catch (e) { console.warn('AudioWorklet no disponible, uso ScriptProcessor', e); }
    }
    if (!ok) {
      const sp = ctx.createScriptProcessor(2048, 1, 1);
      sp.onaudioprocess = e => ringPush(e.inputBuffer.getChannelData(0));
      gain.connect(sp); sp.connect(mute); S.node = sp;
    }
    track.addEventListener('ended', () => { if (S.mode === 'mic') { stopAll(); setStatus('off', T('Micrófono desconectado')); } });
    S.mode = 'mic'; store.set('mic', st.deviceId || wanted || '');
    await listMics(st.deviceId || wanted);
    const lbl = track.label || T('Micrófono');
    const nch = st.channelCount || 1;
    $('micInfo').textContent = T('{0} · {1} Hz · {2}', lbl, S.fs, nch > 1 ? T('{0} canales', nch) : T('{0} canal', nch)) + (S.fs < 40000 ? T(' · ⚠ frecuencia de muestreo baja') : '');
    setStatus('on', T('Escuchando'));
  }

  // ---------- Audio: simulador ----------
  const demo = { t: 0, last: 0, timer: null, imp: [], next: { BPFO: 0, BPFI: 0, BSF: 0 }, spin: [0, 0, 0] };
  function gauss() { let u = 0, v = 0; while (!u) u = Math.random(); v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  function startDemo() {
    stopAll(true); clearWater();
    S.fs = 48000; S.mode = 'demo'; S.filled = 0; S.w = 0;
    demo.t = 0; demo.last = performance.now(); demo.imp = []; demo.next = { BPFO: 0, BPFI: 0, BSF: 0 };
    demo.timer = setInterval(demoTick, 25);
    $('micInfo').textContent = T('Señal simulada · 48000 Hz');
    setStatus('demo', T('Demo'));
  }
  function demoTick() {
    const now = performance.now(); let n = Math.round((now - demo.last) / 1000 * S.fs); demo.last = now;
    n = Math.min(n, 9600);
    const rpm = +$('demoRpm').value || 1470, f1 = rpm / 60, o = orders();
    const fault = $('demoFault').value, sev = +$('demoSev').value / 100, g = +$('gain').value;
    const fr = { outer: o.BPFO * f1, inner: o.BPFI * f1, ball: o.BSF * f1 }[fault];
    const kind = { outer: 'BPFO', inner: 'BPFI', ball: 'BSF' }[fault];
    const ftf = o.FTF * f1, dt = 1 / S.fs, out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = demo.t + i * dt;
      if (fr && t >= demo.next[kind]) {
        const per = 1 / fr;
        let a = 0.3 * sev;
        if (kind === 'BPFI') a *= 0.55 + 0.45 * Math.cos(2 * Math.PI * f1 * t);
        if (kind === 'BSF') a *= 0.5 + 0.5 * Math.cos(2 * Math.PI * ftf * t);
        demo.imp.push({ t0: t, a });
        demo.next[kind] = t + per * (1 + 0.01 * gauss());
      }
      let x = 0.012 * gauss()
        + 0.05 * Math.sin(2 * Math.PI * f1 * t) + 0.03 * Math.sin(4 * Math.PI * f1 * t) + 0.015 * Math.sin(6 * Math.PI * f1 * t)
        + 0.01 * Math.sin(2 * Math.PI * 50 * t);
      for (let k = demo.imp.length - 1; k >= 0; k--) {
        const m = demo.imp[k], d = t - m.t0;
        if (d > 0.004) { demo.imp.splice(k, 1); continue; }
        x += m.a * Math.exp(-d / 0.0006) * Math.sin(2 * Math.PI * 3200 * d);
      }
      out[i] = Math.max(-1, Math.min(1, x * g));
    }
    demo.t += n * dt;
    ringPush(out);
  }

  function clearWater() { const c = cv.water; g2.water.fillStyle = '#000'; g2.water.fillRect(0, 0, c.width, c.height); S.spec = null; S.peakHold = null; S.env = null; S.yMaxS = undefined; S.rotHist = []; S.rpmAuto = 0; S.levelDb = -100; S.peakDb = -100; S.snr = { BPFO: -99, BPFI: -99, BSF: -99, FTF: -99 }; }

  function stopAll(keepUi) {
    slowReset(); S.rotHist = []; S.rpmAuto = 0; S.rpmConf = 0; S.rpmSrc = ''; S.envAcc = null; S.envCount = 0;
    if (demo.timer) { clearInterval(demo.timer); demo.timer = null; }
    if (S.stream) S.stream.getTracks().forEach(t => t.stop());
    if (S.node) { try { S.node.disconnect(); } catch (e) {} if (S.node.port) S.node.port.onmessage = null; }
    if (S.ctx) { try { S.ctx.close(); } catch (e) {} }
    S.stream = S.ctx = S.node = S.gainNode = null;
    if (!keepUi) {
      S.mode = 'off'; setStatus('off', T('Parado'));
      $('micInfo').textContent = T('Sin conexión');
    }
  }

  function setStatus(cls, txt) {
    const p = $('statusPill'); p.className = 'pill ' + cls; p.textContent = txt;
    const run = S.mode !== 'off' || cls !== 'off';
    const b = $('btnStart');
    b.textContent = (cls === 'on') ? T('■ Parar') : T('🎤 Iniciar'); b.classList.toggle('stop', cls === 'on');
    $('btnDemo').textContent = (cls === 'demo') ? T('■ Parar demo') : T('▶ Demo');
    $('demoCard').style.display = (cls === 'demo') ? '' : 'none';
  }

  // ---------- Análisis ----------
  function analyzeSpectrum() {
    if (S.filled < SPEC_N) return;
    const x = ringLast(SPEC_N);
    const db = DSP.spectrumDb(x, SPEC_N);
    if (!S.spec) { S.spec = db; S.peakHold = Float32Array.from(db); }
    else for (let k = 0; k < db.length; k++) {
      S.spec[k] = S.spec[k] * 0.55 + db[k] * 0.45;
      S.peakHold[k] = Math.max(db[k], S.peakHold[k] - 0.25);
    }
    // nivel (últimas 4096 muestras)
    let sum = 0, pk = 0;
    for (let i = x.length - 4096; i < x.length; i++) { const a = Math.abs(x[i]); sum += x[i] * x[i]; if (a > pk) pk = a; }
    const rms = Math.sqrt(sum / 4096);
    S.levelDb = S.levelDb * 0.6 + 0.4 * (20 * Math.log10(rms + 1e-9));
    S.peakDb = Math.max(20 * Math.log10(pk + 1e-9), S.peakDb - 1.2);
    // ruido de fondo = mediana del espectro
    const cp = Float32Array.from(S.spec).sort();
    S.noiseDb = S.noiseDb * 0.9 + 0.1 * cp[cp.length >> 1];
    S.specFrame++;
    drawWaterColumn();
  }

  function analyzeRotation() {
    if (rpmMode() !== 'auto' || S.filled < ROT_N) return;
    const x = ringLast(ROT_N), db = DSP.spectrumDb(x, ROT_N);
    let r = DSP.detectRotation(db, S.fs, ROT_N, 8, 300);
    S.rpmSrc = 'tono';
    // Mejora 3: si no hay tono de giro claro, se busca un giro lento (0,5-8 Hz = 30-480 RPM) en la envolvente lenta.
    if (!(r.conf > 0.25 && r.hz > 0) && slow.filled >= 2048) {
      const n = slow.filled >= SLOW_N ? SLOW_N : 2048, tmp = new Float32Array(n);
      for (let i = 0; i < n; i++) tmp[i] = slow.buf[(slow.w - n + i + SLOW_N) % SLOW_N];
      const rs = DSP.detectSlowRotation(tmp, SLOW_FS, 0.5, 8);
      if (rs.conf > 0.35 && rs.hz > 0) { r = { hz: rs.hz, conf: rs.conf * 0.8 }; S.rpmSrc = 'lento'; }
    }
    if (r.conf > 0.25 && r.hz > 0) {
      S.rotHist.push(r.hz); if (S.rotHist.length > 7) S.rotHist.shift();
      const s = S.rotHist.slice().sort((a, b) => a - b);
      const med = s[s.length >> 1];
      const close = s.filter(v => Math.abs(v - med) / med < 0.03);
      if (close.length >= 3) { S.rpmAuto = med * 60; S.rpmConf = r.conf; }
    }
  }

  function analyzeEnvelope() {
    if (S.filled < ENV_N) return;
    const x = ringLast(ENV_N);
    const spec = DSP.fullFft(x, ENV_N);
    const bsel = $('band').value, nyq = S.fs / 2 - 200;
    let band;
    if (bsel === 'auto') {
      // elige la banda más impulsiva (mayor curtosis)
      if (!S.bandAutoAt || performance.now() - S.bandAutoAt > 3000) {
        let best = -1, bk = -1;
        BANDS.forEach((b, i) => { if (b[0] >= nyq) return; const r = DSP.bandEnvelope(spec, ENV_N, S.fs, b[0], Math.min(b[1], nyq)); if (r.kurt > bk) { bk = r.kurt; best = i; } });
        S.bandIdx = Math.max(0, best); S.bandAutoAt = performance.now();
      }
      band = BANDS[S.bandIdx || 1];
    } else band = bsel.split(',').map(Number);
    band = [band[0], Math.min(band[1], nyq)];
    if (band[0] >= band[1]) band = [500, 2000];
    const r = DSP.bandEnvelope(spec, ENV_N, S.fs, band[0], band[1]);
    S.kurt = r.kurt; S.bandUsed = band;
    // Mejora 5: promedio del espectro de la envolvente (media real las 5 primeras veces y luego
    // media móvil). Un golpe periódico se suma y el ruido se cancela: más estable que suavizar el resultado.
    const es = DSP.envelopeSpectrum(r.env, ENV_N), bkey = band.join(',');
    if (!S.envAcc || S.envAcc.length !== es.length || S.envBand !== bkey) { S.envAcc = Float32Array.from(es); S.envBand = bkey; S.envCount = 1; }
    else { const a = Math.max(0.2, 1 / (++S.envCount)); for (let k = 0; k < es.length; k++) S.envAcc[k] = S.envAcc[k] * (1 - a) + es[k] * a; }
    S.env = S.envAcc;
    // puntuar fallos
    const fh = faultHz(), sens = +$('sens').value, tol = faultTol();
    // Mejora 1: una frecuencia por debajo de MIN_BINS casillas de la envolvente no se puede separar del fondo.
    const bin = S.fs / ENV_N;
    S.noMed = {}; FAULTS.forEach(f => { if (fh[f.key] && fh[f.key] < MIN_BINS * bin) S.noMed[f.key] = true; });
    // Mejora 2: dos fallos en la misma frecuencia no se pueden distinguir (o las RPM / el modelo están mal).
    S.collide = {};
    FAULTS.forEach((a, i) => FAULTS.forEach((b, j) => {
      if (j <= i || !fh[a.key] || !fh[b.key]) return;
      if (Math.abs(fh[a.key] - fh[b.key]) <= Math.max(tol * Math.max(fh[a.key], fh[b.key]) * 2, 2 * bin)) {
        (S.collide[a.key] = S.collide[a.key] || []).push(b.key); (S.collide[b.key] = S.collide[b.key] || []).push(a.key);
      }
    }));
    // 1ª pasada: puntuación libre. 2ª: se ignoran los armónicos que coinciden con los de otro fallo más fuerte.
    const first = {};
    FAULTS.forEach(f => { first[f.key] = (fh[f.key] && fh[f.key] < S.fs / 2 && !S.noMed[f.key]) ? DSP.faultScore(S.env, S.fs, ENV_N, fh[f.key], tol) : null; });
    FAULTS.forEach(f => {
      if (!first[f.key]) { S.snr[f.key] = -99; return; }
      const skip = [];
      FAULTS.forEach(o => {
        if (o.key === f.key || !first[o.key]) return;
        if (first[o.key].fund > first[f.key].fund + 6) for (let m = 1; m <= 4; m++) skip.push(fh[o.key] * m);
      });
      const sc = skip.length ? DSP.faultScore(S.env, S.fs, ENV_N, fh[f.key], tol, skip) : first[f.key];
      const v = Math.max(-5, sc.snr);
      // el espectro ya va promediado: aquí solo un suavizado ligero para que la barra no tiemble
      S.snr[f.key] = S.snr[f.key] < -50 ? v : S.snr[f.key] * 0.3 + v * 0.7;
    });
    S.envFmax = Math.min(S.fs / 2, Math.max(300, Math.min(2500, (fh.BPFI || 100) * 3.3)));
    $('envInfo').textContent = T('banda {0}–{1} Hz · curtosis {2}', Math.round(band[0]), Math.round(band[1]), S.kurt.toFixed(1));
  }

  function verdict() {
    const sens = +$('sens').value, rpm = currentRpm();
    if (S.mode === 'off') return { cls: '', t: T('Esperando'), s: T('Pulsa Iniciar o Demo') };
    if (S.filled < ENV_N) return { cls: '', t: T('Cargando…'), s: T('Llenando memoria de señal') };
    if (S.levelDb < -75) return { cls: 'warn', t: T('Señal débil'), s: T('Acerca el micrófono o sube la ganancia') };
    if (!rpm) return { cls: '', t: T('Buscando giro'), s: T('Detectando RPM…') };
    let worst = null;
    FAULTS.forEach(f => { const v = S.snr[f.key]; if (v > -50 && (!worst || v > worst.v)) worst = { f, v }; });
    if (!worst) return S.noMed && Object.keys(S.noMed).length
      ? { cls: 'warn', t: T('No medible'), s: T('Giro demasiado lento para este análisis: usa la cámara (Averiguar RPM)') }
      : { cls: '', t: T('Calculando'), s: '' };
    // Mejora 2: si el peor fallo coincide en frecuencia con otro, no se afirma «fallo»: se avisa.
    if (worst.v >= sens * 0.75 && S.collide && S.collide[worst.f.key]) {
      const otros = S.collide[worst.f.key].map(k => T(FAULTS.find(x => x.key === k).name)).join(', ');
      return { cls: 'warn', t: T('Dudoso'), s: T('{0} coincide con {1}: revisa las RPM y el modelo', T(worst.f.name), otros) };
    }
    if (worst.v >= sens) return { cls: 'bad', t: T('Fallo probable'), s: T(worst.f.name) + ' · +' + worst.v.toFixed(0) + ' dB' };
    if (worst.v >= sens * 0.75) return { cls: 'warn', t: T('Atención'), s: T(worst.f.name) + ' · +' + worst.v.toFixed(0) + ' dB' };
    return { cls: 'ok', t: T('Normal'), s: T('Sin firmas de fallo') };
  }

  // ---------- Dibujo ----------
  const dpr = () => Math.min(2.5, window.devicePixelRatio || 1);
  const cv = { spec: $('cSpec'), water: $('cWater'), env: $('cEnv'), wave: $('cWave') };
  const g2 = {};
  function fit(c) {
    const r = c.getBoundingClientRect(), d = dpr();
    const w = Math.max(10, Math.round(r.width * d)), h = Math.max(10, Math.round(r.height * d));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; return true; }
    return false;
  }
  Object.keys(cv).forEach(k => g2[k] = cv[k].getContext('2d'));

  // eje X de frecuencia
  function fx(f, fmin, fmax, w, log) {
    if (log) { const a = Math.log10(Math.max(fmin, 1)), b = Math.log10(fmax); return (Math.log10(Math.max(f, fmin)) - a) / (b - a) * w; }
    return (f - fmin) / (fmax - fmin) * w;
  }
  function xf(x, fmin, fmax, w, log) {
    if (log) { const a = Math.log10(Math.max(fmin, 1)), b = Math.log10(fmax); return Math.pow(10, a + x / w * (b - a)); }
    return fmin + x / w * (fmax - fmin);
  }
  function viewRange() {
    const fmax = Math.min(+$('fmax').value, S.fs / 2), log = $('scale').value === 'log';
    return { fmin: log ? 20 : 0, fmax, log };
  }
  function ticks(fmin, fmax, log) {
    const t = [];
    if (log) [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].forEach(v => { if (v >= fmin && v <= fmax) t.push(v); });
    else { const steps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000]; let st = steps.find(s => (fmax - fmin) / s <= 8) || 5000; for (let v = Math.ceil(fmin / st) * st; v <= fmax; v += st) t.push(v); }
    return t;
  }
  const fmtHz = v => v >= 1000 ? (v / 1000) + 'k' : String(v);

  function drawMarkers(g, fmin, fmax, w, h, log, harmonics, d) {
    const fh = faultHz(); if (!currentRpm()) return;
    g.save(); g.font = (11 * d) + 'px system-ui'; g.textBaseline = 'top';
    const items = [{ key: '1X', color: '#e5e7eb', name: '1×' }].concat(FAULTS.map(f => ({ key: f.key, color: f.color, name: f.key })));
    items.forEach(it => {
      const base = fh[it.key]; if (!base) return;
      for (let m = 1; m <= harmonics; m++) {
        const f = base * m; if (f < fmin || f > fmax) continue;
        const x = fx(f, fmin, fmax, w, log);
        g.strokeStyle = it.color; g.globalAlpha = m === 1 ? 0.9 : 0.4; g.lineWidth = d; g.setLineDash(m === 1 ? [] : [4 * d, 4 * d]);
        g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h - 18 * d); g.stroke();
        if (m === 1) { g.globalAlpha = 1; g.fillStyle = it.color; g.fillText(it.name, x + 3 * d, 3 * d + (items.indexOf(it) % 3) * 12 * d); }
      }
    });
    g.restore();
  }

  function drawSpectrum() {
    const c = cv.spec, g = g2.spec; fit(c); const d = dpr(), W = c.width, H = c.height;
    g.fillStyle = '#070d1a'; g.fillRect(0, 0, W, H);
    const { fmin, fmax, log } = viewRange(), top = 8 * d, bot = H - 18 * d, ph = bot - top;
    let yMax = -10, yMin = -100;
    if (S.spec) {
      let mx = -200; const bin = S.fs / SPEC_N;
      for (let k = Math.max(1, Math.floor(fmin / bin)); k < Math.min(S.spec.length, fmax / bin); k++) if (S.spec[k] > mx) mx = S.spec[k];
      S.yMaxS = S.yMaxS === undefined ? mx : S.yMaxS * 0.9 + mx * 0.1;
      yMax = Math.ceil((S.yMaxS + 8) / 10) * 10; yMin = yMax - 90;
    }
    // rejilla
    g.font = (10 * d) + 'px system-ui'; g.fillStyle = '#5b6b8c'; g.strokeStyle = '#16213a'; g.lineWidth = d;
    for (let v = yMin; v <= yMax; v += 20) { const y = top + (yMax - v) / (yMax - yMin) * ph; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); g.fillText(v + ' dB', 4 * d, y - 2 * d); }
    ticks(fmin, fmax, log).forEach(t => { const x = fx(t, fmin, fmax, W, log); g.beginPath(); g.moveTo(x, top); g.lineTo(x, bot); g.stroke(); g.fillText(fmtHz(t), x + 2 * d, H - 5 * d); });
    if (!S.spec) { g.fillStyle = '#5b6b8c'; g.font = (14 * d) + 'px system-ui'; g.fillText(T('Sin señal. Pulsa Iniciar o Demo.'), 16 * d, H / 2); return; }
    const bin = S.fs / SPEC_N, yv = v => top + Math.max(0, Math.min(1, (yMax - v) / (yMax - yMin))) * ph;
    // curva
    const path = (arr) => {
      g.beginPath(); let first = true, lastX = -1;
      for (let px = 0; px < W; px += d) {
        const f0 = xf(px, fmin, fmax, W, log), f1 = xf(px + d, fmin, fmax, W, log);
        let k0 = Math.floor(f0 / bin), k1 = Math.max(k0, Math.floor(f1 / bin));
        k0 = Math.max(1, k0); let m = -200; for (let k = k0; k <= Math.min(k1, arr.length - 1); k++) if (arr[k] > m) m = arr[k];
        if (k1 === k0 && k0 + 1 < arr.length) { const fr = f0 / bin - k0; m = arr[k0] * (1 - fr) + arr[k0 + 1] * fr; }
        if (m < -190) continue; const y = yv(m);
        if (first) { g.moveTo(px, y); first = false; } else g.lineTo(px, y); lastX = px;
      }
      return lastX;
    };
    g.save(); g.beginPath(); g.rect(0, top, W, ph); g.clip();
    g.strokeStyle = 'rgba(148,163,184,.35)'; g.lineWidth = d; path(S.peakHold); g.stroke();
    const lx = path(S.spec);
    g.lineTo(lx, bot); g.lineTo(0, bot); g.closePath();
    const grad = g.createLinearGradient(0, top, 0, bot); grad.addColorStop(0, 'rgba(34,211,238,.55)'); grad.addColorStop(1, 'rgba(34,211,238,.02)');
    g.fillStyle = grad; g.fill();
    path(S.spec); g.strokeStyle = '#22d3ee'; g.lineWidth = 1.6 * d; g.stroke();
    g.restore();
    drawMarkers(g, fmin, fmax, W, H, log, 1, d);
    // cursor
    if (S.hoverX !== null) {
      const x = S.hoverX * d, f = xf(x, fmin, fmax, W, log), k = Math.round(f / bin), v = S.spec[k] !== undefined ? S.spec[k] : -120;
      g.strokeStyle = '#fff'; g.globalAlpha = .6; g.beginPath(); g.moveTo(x, top); g.lineTo(x, bot); g.stroke(); g.globalAlpha = 1;
      $('specHover').textContent = `${f.toFixed(f < 100 ? 1 : 0)} Hz · ${v.toFixed(1)} dB`;
    }
  }

  // espectrograma
  const LUT = (() => {
    const stops = [[0, 0, 0, 4], [.2, 40, 11, 84], [.4, 101, 21, 110], [.6, 187, 55, 84], [.8, 249, 142, 9], [1, 252, 255, 164]];
    const l = new Uint8ClampedArray(256 * 3);
    for (let i = 0; i < 256; i++) {
      const t = i / 255; let a = 0; while (a < stops.length - 2 && t > stops[a + 1][0]) a++;
      const s0 = stops[a], s1 = stops[a + 1], u = (t - s0[0]) / (s1[0] - s0[0]);
      for (let c = 0; c < 3; c++) l[i * 3 + c] = s0[c + 1] + (s1[c + 1] - s0[c + 1]) * u;
    }
    return l;
  })();
  let waterRange = { lo: -100, hi: -30 };
  function drawWaterColumn() {
    const c = cv.water, g = g2.water;
    if (fit(c)) { g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); }
    if (S.specFrame % 2) return; // una columna cada 2 cuadros ≈ 0.1 s
    const d = dpr(), W = c.width, H = c.height, { fmin, fmax, log } = viewRange(), bin = S.fs / SPEC_N;
    let mx = -200; for (let k = 2; k < S.spec.length; k++) if (S.spec[k] > mx) mx = S.spec[k];
    const med = S.noiseDb;
    waterRange.hi = waterRange.hi * 0.95 + (mx + 3) * 0.05; waterRange.lo = waterRange.lo * 0.95 + (med - 3) * 0.05;
    const colW = Math.max(1, Math.round(d * 1.5));
    g.drawImage(c, -colW, 0);
    const col = g.createImageData(colW, H);
    for (let y = 0; y < H; y++) {
      const fr = 1 - y / H; // arriba = frecuencia alta
      const f = log ? Math.pow(10, Math.log10(fmin) + fr * (Math.log10(fmax) - Math.log10(fmin))) : fmin + fr * (fmax - fmin);
      const k = Math.min(S.spec.length - 1, Math.max(1, Math.round(f / bin)));
      const t = Math.max(0, Math.min(1, (S.spec[k] - waterRange.lo) / (waterRange.hi - waterRange.lo)));
      const i3 = Math.round(t * 255) * 3;
      for (let x = 0; x < colW; x++) { const o = (y * colW + x) * 4; col.data[o] = LUT[i3]; col.data[o + 1] = LUT[i3 + 1]; col.data[o + 2] = LUT[i3 + 2]; col.data[o + 3] = 255; }
    }
    g.putImageData(col, W - colW, 0);
  }
  // etiquetas del espectrograma (capa superpuesta)
  let waterAx = null;
  function drawWaterAxis() {
    const c = cv.water;
    if (!waterAx) {
      const wrap = document.createElement('div'); wrap.style.position = 'relative'; c.parentNode.insertBefore(wrap, c); wrap.appendChild(c);
      waterAx = document.createElement('canvas'); waterAx.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;background:none';
      wrap.appendChild(waterAx);
    }
    fit(waterAx); const g = waterAx.getContext('2d'), d = dpr(), W = waterAx.width, H = waterAx.height, { fmin, fmax, log } = viewRange();
    g.clearRect(0, 0, W, H); g.textAlign = 'left'; g.font = (10 * d) + 'px system-ui'; g.fillStyle = 'rgba(255,255,255,.75)'; g.strokeStyle = 'rgba(255,255,255,.12)'; g.lineWidth = d;
    ticks(fmin, fmax, log).forEach(t => {
      const fr = log ? (Math.log10(t) - Math.log10(fmin)) / (Math.log10(fmax) - Math.log10(fmin)) : (t - fmin) / (fmax - fmin), y = H - fr * H;
      g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); g.fillText(fmtHz(t) + ' Hz', 4 * d, y - 2 * d);
    });
    g.textAlign = 'right'; g.fillText(T('ahora'), W - 4 * d, H - 4 * d);
  }

  function drawEnvelope() {
    const c = cv.env, g = g2.env; fit(c); const d = dpr(), W = c.width, H = c.height;
    g.fillStyle = '#070d1a'; g.fillRect(0, 0, W, H);
    const fmin = 0, fmax = S.envFmax, top = 8 * d, bot = H - 18 * d, ph = bot - top;
    g.font = (10 * d) + 'px system-ui'; g.fillStyle = '#5b6b8c'; g.strokeStyle = '#16213a'; g.lineWidth = d;
    ticks(fmin, fmax, false).forEach(t => { const x = fx(t, fmin, fmax, W, false); g.beginPath(); g.moveTo(x, top); g.lineTo(x, bot); g.stroke(); g.fillText(fmtHz(t) + ' Hz', x + 2 * d, H - 5 * d); });
    if (!S.env) { g.font = (14 * d) + 'px system-ui'; g.fillText(T('Esperando datos…'), 16 * d, H / 2); return; }
    const bin = S.fs / ENV_N, k0 = Math.max(2, Math.floor(3 / bin)), k1 = Math.min(S.env.length - 1, Math.floor(fmax / bin));
    let mx = 1e-9; for (let k = k0; k <= k1; k++) if (S.env[k] > mx) mx = S.env[k];
    S.envMax = S.envMax === undefined ? mx : S.envMax * 0.85 + mx * 0.15;
    const sc = ph / (S.envMax * 1.15);
    g.beginPath(); g.moveTo(0, bot);
    for (let px = 0; px < W; px += d) {
      const fa = xf(px, fmin, fmax, W, false), fb = xf(px + d, fmin, fmax, W, false);
      let m = 0; for (let k = Math.max(k0, Math.floor(fa / bin)); k <= Math.max(k0, Math.floor(fb / bin)) && k <= k1; k++) if (S.env[k] > m) m = S.env[k];
      g.lineTo(px, bot - Math.min(ph, m * sc));
    }
    g.lineTo(W, bot); g.closePath();
    const grad = g.createLinearGradient(0, top, 0, bot); grad.addColorStop(0, 'rgba(52,211,153,.6)'); grad.addColorStop(1, 'rgba(52,211,153,.03)');
    g.fillStyle = grad; g.fill(); g.strokeStyle = '#34d399'; g.lineWidth = 1.4 * d; g.stroke();
    drawMarkers(g, fmin, fmax, W, H, false, 3, d);
  }

  function drawWave() {
    const c = cv.wave, g = g2.wave; fit(c); const W = c.width, H = c.height, d = dpr();
    g.fillStyle = '#070d1a'; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#16213a'; g.lineWidth = d; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
    if (S.filled < 4096) return;
    const n = Math.min(S.filled, Math.round(S.fs * 0.06)), x = ringLast(n);
    g.strokeStyle = '#fbbf24'; g.lineWidth = 1.3 * d; g.beginPath();
    for (let px = 0; px < W; px++) {
      const i0 = Math.floor(px / W * n), i1 = Math.max(i0 + 1, Math.floor((px + 1) / W * n)); let lo = 1, hi = -1;
      for (let i = i0; i < i1 && i < n; i++) { if (x[i] < lo) lo = x[i]; if (x[i] > hi) hi = x[i]; }
      g.moveTo(px, H / 2 - hi * H / 2 * 0.95); g.lineTo(px, H / 2 - lo * H / 2 * 0.95);
    }
    g.stroke();
  }

  function buildLegend() {
    const fh = faultHz(), l = $('legend'); l.innerHTML = '';
    [{ key: '1X', color: '#e5e7eb', name: T('Giro 1×') }].concat(FAULTS).forEach(f => {
      const s = document.createElement('span'); const hz = fh[f.key];
      s.innerHTML = `<i style="background:${f.color}"></i>${T(f.name)}${f.key === '1X' ? '' : ' (' + f.key + ')'}: ${hz ? hz.toFixed(1) + ' Hz' : '—'}`;
      l.appendChild(s);
    });
  }

  function updateUi() {
    const rpm = currentRpm();
    $('kRpm').textContent = rpm ? Math.round(rpm) : '—';
    $('kLevel').textContent = S.mode === 'off' ? '—' : S.levelDb.toFixed(0);
    if (S.spec) {
      const bin = S.fs / SPEC_N; let mx = -200, mk = 0;
      for (let k = Math.ceil(20 / bin); k < S.spec.length; k++) if (S.spec[k] > mx) { mx = S.spec[k]; mk = k; }
      $('kPeak').textContent = (mk * bin).toFixed(0);
    }
    const v = verdict(), ks = $('kState'); ks.className = 'kpi ' + v.cls;
    $('kStateTxt').textContent = v.t; $('kStateSub').textContent = v.s;
    // medidor
    const pct = Math.max(0, Math.min(100, (S.levelDb + 60) / 60 * 100)), pp = Math.max(0, Math.min(100, (S.peakDb + 60) / 60 * 100));
    $('meterBar').style.width = pct + '%'; $('meterPeak').style.left = pp + '%';
    $('levelTxt').textContent = S.mode === 'off' ? '— dBFS' : T('{0} dBFS (pico {1})', S.levelDb.toFixed(0), S.peakDb.toFixed(0));
    $('noiseTxt').textContent = S.mode === 'off' ? T('ruido: —') : T('ruido: {0} dB', S.noiseDb.toFixed(0));
    $('clipWarn').classList.toggle('hidden', !(S.mode !== 'off' && S.peakDb > -1));
    if (rpmMode() === 'auto') $('rpmHint').textContent = S.rpmAuto
      ? T('Auto: {0} RPM detectadas ({1} Hz).', Math.round(S.rpmAuto), (S.rpmAuto / 60).toFixed(1)) + (S.rpmSrc === 'lento' ? ' ' + T('Giro lento: valor orientativo, confírmalo con la cámara.') : '')
      : T('Auto: buscando el tono de giro (1×) y sus armónicos…');
    else $('rpmHint').textContent = T('Manual: usa las RPM que escribes.');
    // tabla
    const fh = faultHz(), sens = +$('sens').value, t = $('faultTable');
    if (!t.children.length) FAULTS.forEach(f => { const r = document.createElement('div'); r.className = 'frow'; r.id = 'fr_' + f.key; r.innerHTML = `<span><b style="color:${f.color}">●</b> ${T(f.name)}</span><span class="hz"></span><span class="bar"><i></i></span><span class="st"></span>`; t.appendChild(r); });
    FAULTS.forEach(f => {
      const r = $('fr_' + f.key), s = S.snr[f.key], ok = s > -50;
      const noMed = S.noMed && S.noMed[f.key], dud = S.collide && S.collide[f.key];
      r.querySelector('.hz').textContent = fh[f.key] ? fh[f.key].toFixed(1) + ' Hz' : '—';
      const bar = r.querySelector('.bar i'); bar.style.width = ok ? Math.max(2, Math.min(100, s / (sens * 1.4) * 100)) + '%' : '0%';
      let cls = !ok ? '' : s >= sens ? 'bad' : s >= sens * 0.75 ? 'warn' : 'ok';
      if (dud && cls === 'bad') cls = 'warn';
      bar.style.background = cls === 'bad' ? 'var(--bad)' : cls === 'warn' ? 'var(--warn)' : 'var(--ok)';
      const st = r.querySelector('.st'); st.className = 'st ' + (noMed ? 'warn' : cls);
      st.textContent = noMed ? T('No medible') : !ok ? '—' : (dud && s >= sens * 0.75) ? T('Dudoso') : cls === 'bad' ? T('FALLO') : cls === 'warn' ? T('Atención') : T('Normal');
      st.title = noMed ? T('Frecuencia demasiado baja: el análisis no distingue menos de {0} Hz', (MIN_BINS * S.fs / ENV_N).toFixed(1)) : dud ? T('Coincide con otro fallo: no se puede distinguir') : '';
    });
    buildLegend();
  }

  function frame() {
    drawSpectrum(); drawEnvelope(); drawWave(); drawWaterAxis();
    requestAnimationFrame(frame);
  }

  // ---------- Eventos ----------
  $('btnStart').addEventListener('click', async () => {
    if (S.mode === 'mic') { stopAll(); return; }
    try { await startMic(); } catch (e) { stopAll(); setStatus('off', T('Error')); $('micInfo').textContent = micError(e); }
  });
  $('btnDemo').addEventListener('click', () => { if (S.mode === 'demo') stopAll(); else startDemo(); });
  $('micSelect').addEventListener('change', async () => {
    store.set('mic', $('micSelect').value);
    if (S.mode === 'mic') { try { S.spec = null; S.filled = 0; S.rotHist = []; S.rpmAuto = 0; await startMic(); } catch (e) { stopAll(); $('micInfo').textContent = micError(e); } }
  });
  $('btnRefresh').addEventListener('click', async () => {
    try {
      if (S.mode !== 'mic') { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop()); }
      await listMics($('micSelect').value);
    } catch (e) { $('micInfo').textContent = micError(e); }
  });
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener)
    navigator.mediaDevices.addEventListener('devicechange', () => { if (S.mode === 'mic') listMics($('micSelect').value); });
  $('gain').addEventListener('input', () => { const v = +$('gain').value; $('gainOut').textContent = v.toFixed(2).replace(/0$/, '') + '×'; store.set('gain', v); if (S.gainNode) S.gainNode.gain.value = v; });
  $('bearingSearch').addEventListener('input', e => buildBearingList(e.target.value.trim()));
  $('bearingSelect').addEventListener('change', e => { onBearingChange(); if (e.target.size > 1) { e.target.size = 1; } });
  ['cBPFO', 'cBPFI', 'cBSF', 'cFTF'].forEach(id => $(id).addEventListener('input', buildLegend));
  document.querySelectorAll('#rpmMode button').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('#rpmMode button').forEach(x => x.classList.toggle('on', x === b)); store.set('rpmMode', b.dataset.m);
    $('rpmManual').disabled = b.dataset.m === 'auto'; S.snr = { BPFO: -99, BPFI: -99, BSF: -99, FTF: -99 };
  }));
  $('rpmManual').addEventListener('input', () => { store.set('rpm', $('rpmManual').value); S.snr = { BPFO: -99, BPFI: -99, BSF: -99, FTF: -99 }; });
  ['fmax', 'scale', 'band'].forEach(id => $(id).addEventListener('change', () => { store.set(id, $(id).value); const c = cv.water; g2.water.fillStyle = '#000'; g2.water.fillRect(0, 0, c.width, c.height); }));
  $('sens').addEventListener('input', () => { $('sensOut').textContent = $('sens').value + ' dB'; store.set('sens', +$('sens').value); });
  $('demoSev').addEventListener('input', () => { $('demoSevOut').textContent = $('demoSev').value + '%'; });
  $('btnMenu').addEventListener('click', () => $('side').classList.toggle('open'));
  const hov = e => { const r = cv.spec.getBoundingClientRect(); const p = e.touches ? e.touches[0] : e; S.hoverX = Math.max(0, Math.min(r.width, p.clientX - r.left)); };
  cv.spec.addEventListener('pointermove', hov); cv.spec.addEventListener('pointerleave', () => { S.hoverX = null; $('specHover').textContent = T('Mueve el dedo o el ratón sobre la gráfica'); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.ctx && S.ctx.state === 'suspended') S.ctx.resume(); });

  // ---------- Inicio ----------
  function restore() {
    $('gain').value = store.get('gain', 1); $('gain').dispatchEvent(new Event('input'));
    ['fmax', 'scale', 'band'].forEach(id => { const v = store.get(id, null); if (v !== null && [...$(id).options].some(o => o.value === v)) $(id).value = v; });
    $('sens').value = store.get('sens', 12); $('sensOut').textContent = $('sens').value + ' dB';
    $('rpmManual').value = store.get('rpm', 1500);
    const m = store.get('rpmMode', 'auto');
    document.querySelectorAll('#rpmMode button').forEach(x => x.classList.toggle('on', x.dataset.m === m));
    $('rpmManual').disabled = m === 'auto';
  }
  restore(); buildBearingList('');
  setInterval(analyzeSpectrum, 50);
  setInterval(analyzeRotation, 1000);
  setInterval(analyzeEnvelope, 600);
  setInterval(updateUi, 200);
  requestAnimationFrame(frame);
  window.__rod = { S, DSP, startDemo, stopAll, currentRpm, verdict, orders };
  window.RodApp = { T, LOC, LANG: window.I18N.lang, S, DSP, DB, FAULTS, ENV_N, ROT_N, BANDS, store, currentRpm, rpmMode, faultTol, MIN_BINS };
})();
