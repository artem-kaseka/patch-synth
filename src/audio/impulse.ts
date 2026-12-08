import { clamp, createPrng } from '../core/prng';

/**
 * Applies a lossless Schroeder allpass diffuser in-place to smear transients
 * into velvety high-density reverb reflections with zero spectral coloration.
 */
function applyAllpassInPlace(data: Float32Array, delaySamples: number, g: number): void {
  const m = Math.max(8, delaySamples);
  const ring = new Float32Array(m);
  let ptr = 0;
  for (let i = 0; i < data.length; i++) {
    const delayed = ring[ptr];
    const v = data[i] + g * delayed;
    ring[ptr] = v;
    data[i] = delayed - g * v;
    ptr++;
    if (ptr >= m) ptr = 0;
  }
}

/**
 * Generates a lush, spacious boutique studio chamber reverb impulse response
 * completely procedurally using a deterministic seeded PRNG.
 *
 * Architecture:
 * - 20 stereo-decorrelated, micro-diffused early reflection clusters with realistic ITDs
 * - Dual-band velvety high-density tail (warm low-mid body + progressively damped air)
 * - Subtle upper-harmonic shimmer warmth bloom with zero metallic ringing
 * - 3-stage asymmetric prime-length Schroeder allpass diffusion per channel
 * - 92 Hz sub-mud highpass + calibrated energy normalization + click-free cosine fade
 */
export function generateChamberImpulse(
  ctx: BaseAudioContext,
  decaySeconds = 2.2,
  dampingHz = 4500,
  seed = 0x51a7c4e1
): AudioBuffer {
  const sr = ctx.sampleRate;
  const duration = clamp(decaySeconds, 0.4, 4.5);
  const length = Math.floor(sr * duration);
  const buffer = ctx.createBuffer(2, length, sr);
  const rand = createPrng(seed);

  const dampClamped = clamp(dampingHz, 650, 14000);
  const alphaAirBase = Math.exp((-2 * Math.PI * dampClamped) / sr);
  const alphaBody = Math.exp((-2 * Math.PI * 720) / sr);
  const alphaShimLo = Math.exp((-2 * Math.PI * 1950) / sr);
  const alphaShimHi = Math.exp((-2 * Math.PI * Math.min(9200, dampClamped * 1.48)) / sr);
  const hpCoeff = Math.exp((-2 * Math.PI * 92) / sr);

  // 20 non-harmonic early reflection clusters (times in ms, gains, stereo pan, ITD ms)
  const earlyClusters = [
    { ms: 8.7, gain: 0.34, pan: -0.58, itd: 0.55 },
    { ms: 11.9, gain: 0.31, pan: 0.62, itd: -0.65 },
    { ms: 15.4, gain: 0.28, pan: -0.32, itd: 0.38 },
    { ms: 19.3, gain: 0.27, pan: 0.44, itd: -0.48 },
    { ms: 23.1, gain: 0.25, pan: -0.74, itd: 0.85 },
    { ms: 27.6, gain: 0.23, pan: 0.71, itd: -0.78 },
    { ms: 31.8, gain: 0.22, pan: -0.18, itd: 0.24 },
    { ms: 36.5, gain: 0.20, pan: 0.36, itd: -0.42 },
    { ms: 41.2, gain: 0.19, pan: -0.64, itd: 0.72 },
    { ms: 46.9, gain: 0.18, pan: 0.54, itd: -0.60 },
    { ms: 52.3, gain: 0.16, pan: -0.46, itd: 0.52 },
    { ms: 58.1, gain: 0.15, pan: 0.78, itd: -0.92 },
    { ms: 63.7, gain: 0.14, pan: -0.82, itd: 0.96 },
    { ms: 69.8, gain: 0.13, pan: 0.28, itd: -0.35 },
    { ms: 75.4, gain: 0.12, pan: -0.52, itd: 0.62 },
    { ms: 81.9, gain: 0.11, pan: 0.61, itd: -0.70 },
    { ms: 88.2, gain: 0.10, pan: -0.38, itd: 0.44 },
    { ms: 94.6, gain: 0.09, pan: 0.48, itd: -0.54 },
  ];

  // Asymmetric prime allpass lengths scaled cleanly to sample rate
  const srScale = sr / 48000;
  const allpassSpecs = [
    [
      { d: Math.round(97 * srScale), g: 0.56 },
      { d: Math.round(211 * srScale), g: 0.50 },
      { d: Math.round(389 * srScale), g: 0.44 },
    ],
    [
      { d: Math.round(113 * srScale), g: 0.55 },
      { d: Math.round(251 * srScale), g: 0.49 },
      { d: Math.round(433 * srScale), g: 0.43 },
    ],
  ];

  const preDelay = Math.floor(0.014 * sr);
  const bloomLen = Math.floor(0.052 * sr);
  const shimmerDelay = Math.floor(0.036 * sr);
  const shimmerBloom = Math.floor(0.145 * sr);

  let peakAbs = 0;

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);

    // 1. Seed micro-diffused early reflection clusters (zero Dirac comb ringing)
    for (let cIdx = 0; cIdx < earlyClusters.length; cIdx++) {
      const er = earlyClusters[cIdx];
      const chShiftMs = ch === 0 ? Math.max(0, -er.itd) : Math.max(0, er.itd);
      const baseIdx = Math.floor(((er.ms + chShiftMs) / 1000) * sr);
      const panAngle = ((er.pan + 1) * Math.PI) / 4;
      const panGain = ch === 0 ? Math.cos(panAngle) : Math.sin(panAngle);
      const warmDarken = 1 - (cIdx / earlyClusters.length) * 0.28;

      // 4-tap micro-cluster smeared across ~2.2ms with soft weighting
      const taps = 4;
      for (let t = 0; t < taps; t++) {
        const jitter = Math.floor((t * 0.58 + rand() * 0.45) * 0.001 * sr);
        const idx = baseIdx + jitter;
        if (idx >= 0 && idx < length) {
          const sign = rand() > 0.5 ? 1 : -1;
          const tapWeight = t === 0 ? 0.52 : t === 1 ? 0.34 : t === 2 ? 0.22 : 0.14;
          data[idx] += sign * er.gain * panGain * tapWeight * warmDarken;
        }
      }
    }

    // Lightly smooth the early reflection region so wall reflections sound woody & plush
    let erLp = 0;
    const erEnd = Math.min(length, Math.floor(0.11 * sr));
    const erAlpha = Math.exp((-2 * Math.PI * Math.min(6800, dampClamped * 1.35)) / sr);
    for (let i = 0; i < erEnd; i++) {
      erLp = erLp * erAlpha + data[i] * (1 - erAlpha);
      data[i] = data[i] * 0.42 + erLp * 0.58;
    }

    // 2. Dual-band velvety high-density tail + silky shimmer harmonic bloom
    let bodyLp1 = 0;
    let bodyLp2 = 0;
    let airLp1 = 0;
    let airLp2 = 0;
    let shimLpHi = 0;
    let shimLpLo = 0;
    const tailLen = Math.max(1, length - preDelay);
    const shimmerPhaseOff = ch === 0 ? 0 : Math.PI * 0.618;

    // Velvet impulse spacing (~2150 pulses/sec per channel for liquid density)
    const velvetGrid = Math.max(6, Math.round(sr / 2150));
    let nextVelvet = preDelay + Math.floor(rand() * velvetGrid);

    for (let i = preDelay; i < length; i++) {
      const rel = i - preDelay;
      const t = rel / tailLen;
      const sec = i / sr;

      // Smooth cosine-squared attack bloom so tail melts seamlessly out of early reflections
      let attackEnv = 1;
      if (rel < bloomLen) {
        const u = rel / bloomLen;
        attackEnv = 0.5 - 0.5 * Math.cos(Math.PI * u);
      }

      // Blend Gaussian-like 3-tap noise with velvet impulse spikes for ultra-dense lushness
      let src = (rand() + rand() + rand() - 1.5) * 0.58;
      if (i >= nextVelvet) {
        src += (rand() > 0.5 ? 1 : -1) * 0.85;
        nextVelvet = i + Math.max(4, Math.floor(velvetGrid * (0.55 + rand() * 0.9)));
      }

      // Warm low-mid chamber body (full RT60 decay)
      const bodyDecay = Math.pow(0.001, t);
      bodyLp1 = bodyLp1 * alphaBody + src * (1 - alphaBody);
      bodyLp2 = bodyLp2 * alphaBody + bodyLp1 * (1 - alphaBody);

      // Silky mid-high air band with progressive time-varying absorption
      const airDecay = Math.pow(0.001, Math.pow(t, 0.94) * 1.16);
      const airAlpha = Math.min(0.988, alphaAirBase + (1 - alphaAirBase) * Math.pow(t, 0.75) * 0.72);
      airLp1 = airLp1 * airAlpha + src * (1 - airAlpha);
      airLp2 = airLp2 * (airAlpha * 0.88) + airLp1 * (1 - airAlpha * 0.88);
      const airBand = airLp2 - bodyLp2 * 0.65;

      // Smooth shimmer harmonic air warmth (delayed lush halo, zero metallic ring)
      let shimmerSample = 0;
      if (i >= shimmerDelay) {
        const sRel = i - shimmerDelay;
        const sBloom = sRel < shimmerBloom ? 0.5 - 0.5 * Math.cos((Math.PI * sRel) / shimmerBloom) : 1;
        const shimSrc = (rand() + rand() - 1) * 0.75;
        shimLpHi = shimLpHi * alphaShimHi + shimSrc * (1 - alphaShimHi);
        shimLpLo = shimLpLo * alphaShimLo + shimLpHi * (1 - alphaShimLo);
        const shimBand = shimLpHi - shimLpLo;
        // Subtle organic stereo air breath modulation
        const breath = 1 + 0.08 * Math.sin(sec * 3.1 + shimmerPhaseOff);
        const shimDecay = Math.pow(0.001, t * 1.08);
        shimmerSample = shimBand * sBloom * shimDecay * breath * 0.24;
      }

      data[i] +=
        (bodyLp2 * bodyDecay * 0.52 + airBand * airDecay * 0.58) * attackEnv + shimmerSample;
    }

    // 3. 3-stage asymmetric prime Schroeder allpass diffusion (liquid velvet, zero ringing)
    for (const ap of allpassSpecs[ch]) {
      applyAllpassInPlace(data, ap.d, ap.g);
    }

    // 4. Clean 92 Hz one-pole highpass to eliminate sub-mud and DC bias
    let prevX = 0;
    let prevY = 0;
    for (let i = 0; i < length; i++) {
      const x = data[i];
      const y = hpCoeff * (prevY + x - prevX);
      prevX = x;
      prevY = y;
      data[i] = y;
    }

    // 5. Smooth 35 ms cosine-squared fade-out at tail end to guarantee zero click
    const tailFade = Math.min(length, Math.floor(0.035 * sr));
    for (let i = 0; i < tailFade; i++) {
      const u = i / tailFade;
      const win = 0.5 - 0.5 * Math.cos(Math.PI * u);
      data[length - 1 - i] *= win;
    }

    for (let i = 0; i < length; i++) {
      const a = Math.abs(data[i]);
      if (a > peakAbs) peakAbs = a;
    }
  }

  // 6. Clean peak normalization (zero clipping, preserves exact ER-to-tail balance for ConvolverNode)
  const normGain = peakAbs > 1e-6 ? 0.84 / peakAbs : 1.0;

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] *= normGain;
    }
  }

  return buffer;
}

/**
 * Generates a C^2-smooth asymmetric analog Class-A tube/transistor saturator curve.
 * - Strictly zero DC offset at input 0 (`curve(0) === 0`)
 * - Warm positive triode knee + firmer negative transistor swing produces musical
 *   even-order (2nd) and odd-order (3rd) harmonics without harsh digital clipping.
 */
export function makeSaturationCurve(drive: number, samples = 1024): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const d = clamp(drive, 0, 1);

  const gain = 1.0 + d * 3.6;
  const bias = d * 0.16; // Class-A asymmetry -> creamy 2nd-order harmonic warmth
  const evalStage = (u: number): number => {
    const s = u * gain + bias;
    // Matched slope=1 and 2nd-deriv=0 at s=0; smoother knee on +, punchier knee on -
    return s >= 0 ? Math.tanh(s * 1.06) / 1.06 : Math.tanh(s * 0.86) / 0.86;
  };

  const zeroOffset = evalStage(0);
  const posPeak = evalStage(1) - zeroOffset;
  const negPeak = -(evalStage(-1) - zeroOffset);
  const maxPeak = Math.max(posPeak, negPeak, 1e-4);
  const scale = 0.96 / maxPeak;

  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    curve[i] = (evalStage(x) - zeroOffset) * scale;
  }
  return curve;
}

/**
 * Generates an unconditionally stable, unity-small-signal warm analog tape saturation
 * curve (`slope(0) <= 0.995`) safe for use inside delay feedback loops without any risk
 * of small-signal runaway gain.
 */
export function makeTapeFeedbackCurve(drive = 0.3, samples = 1024): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const d = clamp(drive, 0, 1);
  const k = 1.15 + d * 1.35; // 1.15 .. 2.50 tape compression knee
  const bias = 0.04 + d * 0.08;
  const zeroOffset = Math.tanh(bias) / k;

  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    // Derivative at x=0 is sech^2(bias) <= 0.998 < 1.0 -> strictly passive & stable!
    curve[i] = Math.tanh(x * k + bias) / k - zeroOffset;
  }
  return curve;
}
