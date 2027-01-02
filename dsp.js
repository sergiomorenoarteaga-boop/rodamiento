// Procesado de señal: FFT, envolvente, RPM y puntuación de fallos.
// Sin dependencias. Funciona en navegador y en Node (module.exports).
(function (root) {
  'use strict';

  const plans = {};
  function plan(n) {
    if (plans[n]) return plans[n];
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
    const rev = new Uint32Array(n);
    let bits = 0; while ((1 << bits) < n) bits++;
    for (let i = 0; i < n; i++) { let r = 0, x = i; for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; } rev[i] = r; }
    return (plans[n] = { cos, sin, rev });
  }

  // FFT en el sitio. inverse=true calcula la inversa (sin dividir por n).
  function fft(re, im, inverse) {
    const n = re.length, p = plan(n), sgn = inverse ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const j = p.rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = p.cos[k], wi = sgn * p.sin[k];
          const a = i + j, b = a + half;
          const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
    }
  }

  const hannCache = {};
  function hann(n) {
    if (hannCache[n]) return hannCache[n];
    const w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
    return (hannCache[n] = w);
  }

  // Espectro de amplitud en dBFS (una senoide de amplitud 1 da 0 dB).
  function spectrumDb(samples, n) {
    const re = new Float64Array(n), im = new Float64Array(n), w = hann(n);
    const off = samples.length - n;
    for (let i = 0; i < n; i++) re[i] = (samples[off + i] || 0) * w[i];
    fft(re, im, false);
    const out = new Float32Array(n / 2);
    for (let k = 0; k < n / 2; k++) {
      const m = 4 * Math.hypot(re[k], im[k]) / n;
      out[k] = 20 * Math.log10(m + 1e-10);
    }
    return out;
  }

  function kurtosis(x) {
    let m = 0; for (let i = 0; i < x.length; i++) m += x[i]; m /= x.length;
    let s2 = 0, s4 = 0;
    for (let i = 0; i < x.length; i++) { const d = x[i] - m, d2 = d * d; s2 += d2; s4 += d2 * d2; }
    s2 /= x.length; s4 /= x.length;
    return s2 > 1e-20 ? s4 / (s2 * s2) : 0;
  }

  // Envolvente de la señal filtrada entre lo y hi (Hz), por señal analítica.
  // Devuelve { env, kurt }.
  function bandEnvelope(spec, n, fs, lo, hi) {
    // spec = {re, im}: FFT de la señal ya calculada (se copia).
    const re = new Float64Array(n), im = new Float64Array(n);
    const bin = fs / n;
    const k0 = Math.max(1, Math.floor(lo / bin)), k1 = Math.min(n / 2 - 1, Math.ceil(hi / bin));
    for (let k = k0; k <= k1; k++) { re[k] = 2 * spec.re[k]; im[k] = 2 * spec.im[k]; }
    fft(re, im, true);
    const env = new Float64Array(n), sig = new Float64Array(n);
    for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; env[i] = Math.hypot(re[i], im[i]); sig[i] = re[i]; }
    return { env, kurt: kurtosis(sig) };
  }

  function fullFft(samples, n) {
    const re = new Float64Array(n), im = new Float64Array(n);
    const off = samples.length - n;
    for (let i = 0; i < n; i++) re[i] = samples[off + i] || 0;
    fft(re, im, false);
    return { re, im };
  }

  // Espectro de la envolvente (amplitud lineal, 0..fs/2), sin componente continua.
  function envelopeSpectrum(env, n) {
    const re = new Float64Array(n), im = new Float64Array(n), w = hann(n);
    let m = 0; for (let i = 0; i < n; i++) m += env[i]; m /= n;
    for (let i = 0; i < n; i++) re[i] = (env[i] - m) * w[i];
    fft(re, im, false);
    const out = new Float32Array(n / 2);
    for (let k = 0; k < n / 2; k++) out[k] = 4 * Math.hypot(re[k], im[k]) / n;
    return out;
  }

  // Busca la frecuencia de giro (1×) en el espectro en dB. Devuelve {hz, conf}.
  // Puntúa cada candidato f por cuánto sobresalen f, 2f, 3f, 4f del ruido de alrededor.
  function detectRotation(db, fs, n, minHz, maxHz) {
    const bin = fs / n, kMin = Math.max(3, Math.floor(minHz / bin)), kMax = Math.floor(maxHz / bin);
    // fondo local (mediana móvil aproximada por media de ±12 bins)
    const N = db.length, base = new Float32Array(N);
    const win = 12; let acc = 0, cnt = 0;
    for (let k = 0; k < Math.min(N, win); k++) { acc += db[k]; cnt++; }
    for (let k = 0; k < N; k++) {
      const add = k + win, rem = k - win - 1;
      if (add < N) { acc += db[add]; cnt++; }
      if (rem >= 0) { acc -= db[rem]; cnt--; }
      base[k] = acc / cnt;
    }
    const prom = new Float32Array(N);
    for (let k = 0; k < N; k++) prom[k] = Math.max(0, db[k] - base[k] - 3);
    let best = 0, bestK = 0, second = 0;
    const score = new Float32Array(kMax + 2);
    for (let k = kMin; k <= kMax; k++) {
      let s = 0, h = 0;
      for (let m = 1; m <= 4; m++) {
        const kk = k * m; if (kk + 1 >= N) break;
        const v = Math.max(prom[kk - 1], prom[kk], prom[kk + 1]);
        s += v * (m === 1 ? 1.4 : 1); if (v > 4) h++;
      }
      if (h < 2) s *= 0.25; // un solo pico no basta: pedimos al menos 2 armónicos
      score[k] = s;
      if (s > best) { best = s; bestK = k; }
    }
    if (best <= 0) return { hz: 0, conf: 0 };
    // ¿es una subarmónica? si 2·k tiene casi la misma puntuación, preferimos k
    // (ya cubierto porque k suma 1..4); evitamos el error contrario: elegir 2f en vez de f
    const half = Math.round(bestK / 2);
    if (half >= kMin && score[half] > best * 0.8) bestK = half, best = score[half];
    for (let k = kMin; k <= kMax; k++) if (Math.abs(k - bestK) > 3 && score[k] > second) second = score[k];
    // interpolación parabólica
    const a = db[bestK - 1], b = db[bestK], c = db[bestK + 1];
    const d = (a - 2 * b + c) !== 0 ? 0.5 * (a - c) / (a - 2 * b + c) : 0;
    const hz = (bestK + Math.max(-0.5, Math.min(0.5, d))) * bin;
    const conf = Math.max(0, Math.min(1, (best - second * 0.8) / (best + 1e-9) * Math.min(1, best / 25)));
    return { hz, conf };
  }

  // Puntúa un fallo: busca picos en la envolvente en f, 2f, 3f (±tol) contra el ruido cercano.
  // Devuelve { snr (dB, el mejor armónico), hz, harmonics:[{hz,snr}] }.
  function faultScore(envSpec, fs, n, f, tol, skip) {
    const bin = fs / n, N = envSpec.length, res = { snr: -99, hz: f, harmonics: [] };
    for (let h = 1; h <= 3; h++) {
      const fc = f * h; if (fc / bin > N - 60) break;
      if (skip && skip.some(s => Math.abs(fc - s) <= tol * fc * 1.5 + 1.5 * bin)) continue; // armónico que pertenece a otro fallo
      const kc = fc / bin, w = Math.max(2, Math.ceil(fc * tol / bin));
      let pk = 0, pkK = Math.round(kc);
      for (let k = Math.max(2, Math.round(kc) - w); k <= Math.round(kc) + w; k++) if (envSpec[k] > pk) { pk = envSpec[k]; pkK = k; }
      const noise = [];
      for (let k = Math.round(kc) - 40; k <= Math.round(kc) + 40; k++) {
        if (k < 2 || k >= N) continue;
        if (Math.abs(k - kc) <= w + 3) continue;
        noise.push(envSpec[k]);
      }
      if (noise.length < 8) continue;
      noise.sort((a, b) => a - b);
      const med = noise[noise.length >> 1] + 1e-12;
      const snr = 20 * Math.log10((pk + 1e-12) / med);
      res.harmonics.push({ hz: pkK * bin, snr });
      if (snr > res.snr) { res.snr = snr; res.hz = pkK * bin; }
    }
    // Una sola raya alta puede ser casualidad: si hay 2º armónico, damos un extra
    res.fund = res.harmonics.length && Math.abs(res.harmonics[0].hz - f) <= f * tol + 2 * bin ? res.harmonics[0].snr : -99;
    if (res.harmonics.length > 1) {
      const strong = res.harmonics.filter(x => x.snr > 6).length;
      res.confirmed = strong >= 2;
    }
    return res;
  }

  // Mejora 3: giro lento (p. ej. 30-480 RPM) a partir de una envolvente lenta e (muestreada a efs Hz).
  // Busca un «peine» de armónicos f, 2f, 3f... que sobresalgan del fondo (mediana). Devuelve {hz, conf}.
  function detectSlowRotation(e, efs, fmin, fmax) {
    let n = 1; while (n * 2 <= e.length) n *= 2;
    if (n < 1024) return { hz: 0, conf: 0 };
    const off = e.length - n, re = new Float64Array(n), im = new Float64Array(n), w = hann(n);
    let m = 0; for (let i = 0; i < n; i++) m += e[off + i]; m /= n;
    for (let i = 0; i < n; i++) re[i] = (e[off + i] - m) * w[i];
    fft(re, im, false);
    const A = new Float64Array(n / 2); for (let k = 0; k < n / 2; k++) A[k] = Math.hypot(re[k], im[k]);
    const bin = efs / n, H = 6;
    const k0 = Math.max(3, Math.ceil(fmin / bin)), k1 = Math.min(Math.floor(fmax / bin), Math.floor((n / 2 - 3) / H));
    if (k1 <= k0) return { hz: 0, conf: 0 };
    // fondo: mediana del espectro en la zona de búsqueda (los picos apenas la mueven)
    const zone = Array.prototype.slice.call(A, k0, Math.min(n / 2 - 2, k1 * H + 2)).sort((a, b) => a - b);
    const floor = zone[zone.length >> 1] + 1e-12;
    const pk = k => Math.max(A[k - 1], A[k], A[k + 1]);
    const sc = new Float64Array(k1 + 1), cnt = new Uint8Array(k1 + 1);
    let best = 0;
    for (let k = k0; k <= k1; k++) {
      let s = 0, c3 = 0, c6 = 0, r1 = 0;
      for (let h = 1; h <= H; h++) { const r = pk(Math.round(k * h)) / floor; if (h === 1) r1 = r; if (r > 3) { c3++; s += Math.min(r, 30); } if (r > 6) c6++; }
      cnt[k] = c3;
      // vale con 3 armónicos claros, o con 2 muy claros (un ruido de fondo casi nunca pasa de 6 veces la mediana),
      // y siempre que la propia frecuencia de giro (1×) sobresalga: así f/2 no se cuela como giro
      sc[k] = r1 > 3 && (c3 >= 3 || c6 >= 2) ? s : 0;
      if (sc[k] > best) best = sc[k];
    }
    if (!best) return { hz: 0, conf: 0 };
    // preferir la fundamental: el giro real es el candidato MÁS BAJO que puntúa casi como el mejor
    // (2f, 3f... también «aciertan» muchos armónicos de f; f/2 solo acierta la mitad)
    let bk = 0;
    for (let k = k0; k <= k1; k++) if (sc[k] >= best * 0.75) { bk = k; break; }
    best = sc[bk];
    // el mejor candidato que no guarde una relación sencilla (p/q) con el elegido
    let second = 0;
    const related = q => { for (let den = 1; den <= 4; den++) for (let num = 1; num <= 12; num++) if (Math.abs(q - num / den) < 0.02) return true; return false; };
    for (let k = k0; k <= k1; k++) if (Math.abs(k - bk) > 2 && !related(k / bk) && sc[k] > second) second = sc[k];
    const a = A[bk - 1], b = A[bk], c2 = A[bk + 1], den = a - 2 * b + c2;
    const d = den !== 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c2) / den)) : 0;
    const conf = Math.max(0, Math.min(1, (1 - second / best) * Math.min(1, cnt[bk] / H + 0.2)));
    return { hz: (bk + d) * bin, conf };
  }

  const api = { fft, hann, spectrumDb, fullFft, bandEnvelope, envelopeSpectrum, detectRotation, detectSlowRotation, faultScore, kurtosis };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DSP = api;
})(typeof self !== 'undefined' ? self : this);
