/**
 * Deterministic PRNG (Mulberry32) so capture mode never touches Math.random.
 */
export function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function easeOutCubic(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u;
}

export function easeInOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function easeOutBack(t: number): number {
  const x = clamp(t, 0, 1);
  const c1 = 1.35;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

/** Convert MIDI note number (e.g. 38 = D2) to frequency in Hz */
export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToNoteName(midi: number): string {
  const n = Math.round(midi);
  const octave = Math.floor(n / 12) - 1;
  const name = NOTE_NAMES[((n % 12) + 12) % 12];
  return `${name}${octave}`;
}

export const SCALES: Record<number, { name: string; intervals: number[] }> = {
  0: { name: 'D Minor', intervals: [0, 2, 3, 5, 7, 8, 10] },
  1: { name: 'D Dorian', intervals: [0, 2, 3, 5, 7, 9, 10] },
  2: { name: 'Pentatonic', intervals: [0, 3, 5, 7, 10] },
  3: { name: 'Chromatic', intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
};

/** Quantize a semitone offset (relative to D2 = 38) to the chosen scale */
export function quantizeToScale(semitoneOffset: number, scaleIndex: number, rootMidi = 38): number {
  const scale = SCALES[scaleIndex] ?? SCALES[0];
  const raw = Math.round(semitoneOffset);
  const oct = Math.floor(raw / 12);
  const rem = ((raw % 12) + 12) % 12;
  let best = scale.intervals[0];
  let bestDist = 99;
  for (const iv of scale.intervals) {
    const d = Math.abs(iv - rem);
    if (d < bestDist) {
      bestDist = d;
      best = iv;
    }
  }
  return rootMidi + oct * 12 + best;
}

/**
 * In-place radix-2 Cooley-Tukey FFT (power-of-two length).
 * Used in capture mode to compute exact FFT spectra from the rendered OfflineAudioContext buffer.
 */
export function fftInPlace(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextRe;
      }
    }
  }
}

/**
 * Compute N logarithmic frequency bands (32 Hz .. 14.5 kHz, e.g. 48 bands)
 * from a 2048-sample PCM slice using a 2x zero-padded 4096-point Hann-windowed FFT,
 * smooth sub-bass bin interpolation, gentle perceptual tilt, and dB scaling into 0..1.
 */
const WINDOW_SIZE = 2048;
const FFT_SIZE = 4096;
const hannWindow = new Float32Array(WINDOW_SIZE);
for (let i = 0; i < WINDOW_SIZE; i++) {
  hannWindow[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (WINDOW_SIZE - 1)));
}
const fftRe = new Float32Array(FFT_SIZE);
const fftIm = new Float32Array(FFT_SIZE);
const fftMag = new Float32Array(FFT_SIZE / 2);

export function computeLogSpectrum(
  samples: Float32Array,
  sampleRate: number,
  outBands: Float32Array
): void {
  const winLen = Math.min(WINDOW_SIZE, samples.length);
  for (let i = 0; i < winLen; i++) {
    fftRe[i] = samples[i] * hannWindow[i];
    fftIm[i] = 0;
  }
  for (let i = winLen; i < FFT_SIZE; i++) {
    fftRe[i] = 0;
    fftIm[i] = 0;
  }
  fftInPlace(fftRe, fftIm);

  const half = FFT_SIZE >> 1;
  const invNorm = 1 / (WINDOW_SIZE * 0.25);
  for (let k = 0; k < half; k++) {
    fftMag[k] = Math.hypot(fftRe[k], fftIm[k]) * invNorm;
  }

  const numBands = outBands.length;
  const minFreq = 32;
  const maxFreq = Math.min(14500, sampleRate * 0.45);
  const logMin = Math.log(minFreq);
  const logMax = Math.log(maxFreq);
  const binHz = sampleRate / FFT_SIZE; // 11.71875 Hz at 48 kHz

  for (let b = 0; b < numBands; b++) {
    const u0 = b / numBands;
    const u1 = (b + 1) / numBands;
    const f0 = Math.exp(lerp(logMin, logMax, u0));
    const f1 = Math.exp(lerp(logMin, logMax, u1));
    const fCenter = Math.sqrt(f0 * f1);

    const exact0 = f0 / binHz;
    const exact1 = f1 / binHz;

    let level = 0;
    if (exact1 - exact0 < 1.25) {
      // Narrow low-frequency band: smoothly interpolate continuous spectral bin
      const exactC = clamp(fCenter / binHz, 1, half - 2);
      const idx = Math.floor(exactC);
      const frac = exactC - idx;
      level = fftMag[idx] * (1 - frac) + fftMag[idx + 1] * frac;
    } else {
      const i0 = Math.max(1, Math.floor(exact0));
      const i1 = Math.min(half - 1, Math.ceil(exact1));
      let peak = 0;
      let sumSq = 0;
      let count = 0;
      for (let k = i0; k <= i1; k++) {
        const m = fftMag[k];
        if (m > peak) peak = m;
        sumSq += m * m;
        count++;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, count));
      // Blend peak & RMS so harmonic partials stay crisp without noisy grass
      level = peak * 0.72 + rms * 0.28;
    }

    // Gentle perceptual tilt (+0 dB in sub-bass up to +4.8 dB in upper brilliance)
    const tiltDb = (b / Math.max(1, numBands - 1)) * 4.8;
    const db = 20 * Math.log10(level + 1e-6) + tiltDb;
    // Map -60 dB .. -4 dB cleanly to 0..1
    outBands[b] = clamp((db + 60) / 56, 0, 1);
  }
}
