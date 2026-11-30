/**
 * visuals.js — Dalga formu (Waveform), mikrofon seviye çizimi ve Radix-2 FFT Spektrogram.
 */

function cssVar(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Mikrofon kaydı sırasında canlı ses seviyesi çizgisini çizer. */
export function drawMicWaveform(canvas, analyser) {
  const ctx = canvas.getContext("2d");
  const data = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteTimeDomainData(data);

  ctx.fillStyle = cssVar("--surface-2", "#18181b");
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.lineWidth = 1.6;
  ctx.strokeStyle = cssVar("--danger", "#ef4444");
  ctx.beginPath();
  const slice = canvas.width / data.length;
  for (let i = 0; i < data.length; i++) {
    const y = ((data[i] / 128.0) * canvas.height) / 2;
    if (i === 0) ctx.moveTo(0, y);
    else ctx.lineTo(i * slice, y);
  }
  ctx.stroke();
}

/** 16 kHz PCM örneklerinden sade, yüksek kontrastlı dalga formu çizer. */
export function drawWaveform(canvas, samples) {
  const ctx = canvas.getContext("2d");
  const { width: w, height: h } = canvas;
  ctx.fillStyle = cssVar("--surface-2", "#18181b");
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = cssVar("--text-2", "#d4d4d8");
  const step = Math.max(1, Math.floor(samples.length / w));
  const mid = h / 2;

  for (let x = 0; x < w; x += 2) {
    let min = 1.0;
    let max = -1.0;
    const start = x * step;
    const end = Math.min(samples.length, start + step * 2);
    for (let i = start; i < end; i++) {
      const v = samples[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const barH = Math.max(2, (max - min) * (mid - 5));
    ctx.fillRect(x, mid - barH / 2, 1, barH);
  }
}

/** Kısa zamanlı Fourier dönüşümü (STFT) ile sesin frekans spektrogramını çizer. */
export function drawSpectrogram(canvas, samples) {
  const ctx = canvas.getContext("2d");
  const { width: w, height: h } = canvas;
  const fftSize = 512;
  const bins = fftSize / 2;
  const cols = Math.min(w, 450);
  const hop = Math.max(1, Math.floor((samples.length - fftSize) / cols));

  // Kenar sızıntısını azaltmak için Hann penceresi uygulanır.
  const hann = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }

  const img = ctx.createImageData(cols, bins);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);

  for (let col = 0; col < cols; col++) {
    const start = col * hop;
    for (let i = 0; i < fftSize; i++) {
      re[i] = (samples[start + i] || 0) * hann[i];
      im[i] = 0;
    }
    fftRadix2(re, im);

    for (let b = 0; b < bins; b++) {
      const mag = Math.sqrt(re[b] * re[b] + im[b] * im[b]) / fftSize;
      const db = 20 * Math.log10(mag + 1e-6);
      const norm = Math.max(0, Math.min(1, (db + 95) / 70));
      const [r, g, bl] = infernoColor(norm);

      const y = bins - 1 - b;
      const idx = (y * cols + col) * 4;
      img.data[idx] = r;
      img.data[idx + 1] = g;
      img.data[idx + 2] = bl;
      img.data[idx + 3] = 255;
    }
  }

  const offscreen = document.createElement("canvas");
  offscreen.width = cols;
  offscreen.height = bins;
  offscreen.getContext("2d").putImageData(img, 0, 0);

  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(offscreen, 0, 0, w, h);
}

/** Yerinde (in-place) Cooley-Tukey Radix-2 Hızlı Fourier Dönüşümü. */
function fftRadix2(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < len / 2; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + len / 2] * wRe - im[i + j + len / 2] * wIm;
        const vIm = re[i + j + len / 2] * wIm + im[i + j + len / 2] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + len / 2] = uRe - vRe;
        im[i + j + len / 2] = uIm - vIm;
        const nextRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextRe;
      }
    }
  }
}

/** [0..1] enerji değerini sade ve okunaklı renk haritasına dönüştürür. */
function infernoColor(t) {
  const stops = [
    [9, 9, 11],
    [39, 39, 46],
    [16, 120, 96],
    [52, 211, 153],
    [236, 253, 245],
  ];
  const scaled = t * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const f = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  return [
    Math.round(a[0] + (b[0] - a[0]) * f),
    Math.round(a[1] + (b[1] - a[1]) * f),
    Math.round(a[2] + (b[2] - a[2]) * f),
  ];
}
