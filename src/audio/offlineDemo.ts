import { computeLogSpectrum, clamp, createPrng, lerp, midiToFreq, quantizeToScale } from '../core/prng';
import { TelemetryFrame } from '../core/types';
import {
  DEMO_BEAT_DROP,
  DEMO_CABLES,
  DEMO_DURATION,
  DEMO_KNOB_AUTOMATIONS,
  DEMO_MODULES,
  DEMO_PATTERN_CHANGES,
  DEMO_SEQ_GATES,
  DEMO_SEQ_START,
  DEMO_STEP_DURATION,
  getDemoDrumPatternAtTime,
  getDemoParamValue,
  getDemoSeqNotesAtTime,
} from '../demo/timeline';
import { generateChamberImpulse, makeSaturationCurve, makeTapeFeedbackCurve } from './impulse';

export const DEMO_SAMPLE_RATE = 48000;
export const SPECTRUM_BANDS = 48;
export const DEMO_BEAT_START = DEMO_BEAT_DROP; // Bar 10 downbeat (18.00 s) right after c-drm-mix plugs in at 17.94 s
const DEMO_SIXTEENTH = DEMO_STEP_DURATION * 0.5; // 0.125 s @ 120 BPM

interface DemoDrumPattern {
  kick: readonly number[];
  snare: readonly number[];
  /** Positive = closed hat velocity, negative = open metallic hat velocity (choked on next closed hat) */
  hat: readonly number[];
  rim: readonly number[];
}

/** 4 selectable 32-step (2-bar x 16th) analog drum grooves matching liveEngine.ts (0:4/4, 1:TECH, 2:BRK, 3:DUB) */
const DEMO_DRUM_PATTERNS: readonly DemoDrumPattern[] = [
  // 0: 4/4 (Classic Analog House / Electro Club Groove — 18–31s & 46–60s peak drop)
  {
    kick: [
      1.0, 0, 0, 0, 0.94, 0, 0, 0, 0.98, 0, 0, 0, 0.94, 0, 0, 0.44,
      1.0, 0, 0, 0, 0.94, 0, 0, 0, 0.98, 0, 0, 0, 0.94, 0, 0.56, 0,
    ],
    snare: [
      0, 0, 0, 0, 0.98, 0, 0, 0, 0, 0, 0, 0, 1.0, 0, 0, 0,
      0, 0, 0, 0, 0.98, 0, 0, 0, 0, 0, 0, 0, 1.0, 0, 0, 0.34,
    ],
    hat: [
      0.54, 0.34, -0.92, 0.46, 0.50, 0.32, -0.94, 0.48, 0.56, 0.34, -0.92, 0.46, 0.50, 0.36, -0.96, 0.48,
      0.54, 0.34, -0.92, 0.46, 0.50, 0.32, -0.94, 0.48, 0.56, 0.34, -0.92, 0.46, 0.52, 0.38, -0.96, 0.50,
    ],
    rim: [
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.28, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.32, 0, 0, 0, 0,
    ],
  },
  // 1: TECH (Driving Berlin Acid Techno — 31–41s Act 3 live groove lift)
  {
    kick: [
      1.0, 0, 0, 0, 0.98, 0, 0, 0, 1.0, 0, 0, 0, 0.98, 0, 0.62, 0,
      1.0, 0, 0, 0, 0.98, 0, 0, 0, 1.0, 0, 0, 0, 0.98, 0, 0.68, 0,
    ],
    snare: [
      0, 0, 0, 0, 0.92, 0, 0, 0, 0, 0, 0, 0, 0.96, 0, 0, 0,
      0, 0, 0, 0, 0.92, 0, 0, 0, 0, 0, 0, 0.46, 0.96, 0, 0, 0,
    ],
    hat: [
      0.42, 0.52, -0.96, 0.54, 0.42, 0.52, -0.98, 0.56, 0.44, 0.54, -0.96, 0.54, 0.42, 0.54, -1.0, 0.60,
      0.42, 0.52, -0.96, 0.54, 0.42, 0.52, -0.98, 0.56, 0.44, 0.54, -0.96, 0.54, 0.44, 0.58, -1.0, 0.62,
    ],
    rim: [
      0, 0, 0, 0.35, 0, 0, 0, 0, 0, 0, 0, 0.35, 0, 0, 0, 0.25,
      0, 0, 0, 0.35, 0, 0, 0, 0, 0, 0, 0, 0.40, 0, 0, 0, 0.30,
    ],
  },
  // 2: BRK (Syncopated Electro Breakbeat)
  {
    kick: [
      1.0, 0, 0, 0, 0, 0, 0.88, 0, 0, 0, 0.96, 0, 0, 0, 0, 0,
      1.0, 0, 0, 0, 0, 0, 0.86, 0, 0, 0, 0.94, 0, 0, 0.62, 0, 0,
    ],
    snare: [
      0, 0, 0, 0, 1.0, 0, 0, 0, 0, 0, 0, 0, 0.98, 0, 0, 0.42,
      0, 0, 0, 0, 1.0, 0, 0, 0.38, 0, 0, 0, 0, 0.98, 0, 0, 0.48,
    ],
    hat: [
      0.72, 0, -0.88, 0.45, 0.68, 0.34, 0.62, 0.40, 0.72, 0, -0.88, 0.44, 0.68, 0.38, 0.64, 0.46,
      0.72, 0, -0.88, 0.45, 0.68, 0.34, 0.62, 0.40, 0.72, 0, 0.62, 0.44, 0.68, 0.38, -0.94, 0.50,
    ],
    rim: [
      0, 0, 0, 0, 0, 0, 0, 0.36, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.38, 0,
    ],
  },
  // 3: DUB (Spacious Dub Techno / Half-Time Breakdown — 41–46s Act 4 tension & build)
  {
    kick: [
      1.0, 0, 0, 0, 0, 0, 0, 0, 0.92, 0, 0, 0, 0, 0, 0.58, 0,
      1.0, 0, 0, 0, 0, 0, 0, 0, 0.92, 0, 0.52, 0, 0, 0, 0, 0,
    ],
    snare: [
      0, 0, 0, 0, 0.72, 0, 0, 0.30, 0, 0, 0, 0, 0.92, 0, 0, 0,
      0, 0, 0, 0, 0.74, 0, 0, 0.34, 0, 0, 0, 0, 0.94, 0, 0, 0,
    ],
    hat: [
      0.50, 0, 0.42, 0.30, 0, 0, -0.82, 0.36, 0.52, 0, 0.42, 0.30, 0, 0, -0.86, 0.38,
      0.50, 0, 0.42, 0.30, 0, 0, -0.82, 0.36, 0.52, 0, 0.42, 0.32, 0, 0, -0.88, 0.40,
    ],
    rim: [
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.42, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.44, 0,
    ],
  },
];

/** Builds deterministic seeded white noise + 6-oscillator 808/909 metallic hi-hat buffers. */
function createDrumSampleBuffers(ctx: BaseAudioContext): {
  noiseBuf: AudioBuffer;
  metalBuf: AudioBuffer;
} {
  const sr = ctx.sampleRate;
  const rand = createPrng(0x90908080);

  const noiseLen = Math.floor(sr * 0.6);
  const noiseBuf = ctx.createBuffer(1, noiseLen, sr);
  const nData = noiseBuf.getChannelData(0);
  for (let i = 0; i < noiseLen; i++) {
    nData[i] = rand() * 2 - 1;
  }

  // Authentic 6-oscillator TR-808/909 inharmonic metallic square cluster + crisp air noise
  const metalLen = Math.floor(sr * 0.5);
  const metalBuf = ctx.createBuffer(1, metalLen, sr);
  const mData = metalBuf.getChannelData(0);
  const freqs = [304, 417, 543, 681, 837, 1022];
  const phases = freqs.map(() => rand() * Math.PI * 2);
  const twoPiOverSr = (2 * Math.PI) / sr;
  for (let i = 0; i < metalLen; i++) {
    let sum = 0;
    for (let k = 0; k < freqs.length; k++) {
      const s = Math.sin(phases[k] + i * freqs[k] * twoPiOverSr);
      sum += s >= 0 ? 1 : -1;
    }
    const metal = sum / freqs.length;
    const air = (rand() * 2 - 1) * 0.45;
    mData[i] = metal * 0.72 + air * 0.38;
  }

  return { noiseBuf, metalBuf };
}

/** Synthesizes a club-grade 909/808 analog Kick (pitch-swept sine + crisp 2.1 kHz beater snap). */
function scheduleAnalogKick(
  ctx: BaseAudioContext,
  dest: AudioNode,
  noiseBuf: AudioBuffer,
  time: number,
  velocity: number,
  punchAmt: number,
  limitTime: number
): void {
  if (time >= limitTime) return;
  const lvl = velocity * (0.45 + punchAmt * 0.75);

  // Massive pitch-swept analog sine body (172 Hz -> 52 Hz in 28ms -> 46 Hz warm sub tail)
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(172, time);
  osc.frequency.exponentialRampToValueAtTime(52, Math.min(limitTime, time + 0.030));
  osc.frequency.exponentialRampToValueAtTime(46, Math.min(limitTime, time + 0.140));

  const bodyEnv = ctx.createGain();
  bodyEnv.gain.setValueAtTime(0.0001, time);
  bodyEnv.gain.linearRampToValueAtTime(1.15 * lvl, Math.min(limitTime, time + 0.0018));
  bodyEnv.gain.exponentialRampToValueAtTime(0.58 * lvl, Math.min(limitTime, time + 0.055));
  bodyEnv.gain.exponentialRampToValueAtTime(0.0001, Math.min(limitTime, time + 0.245));

  osc.connect(bodyEnv).connect(dest);
  osc.start(time);
  osc.stop(Math.min(limitTime, time + 0.255));

  // Crisp 5 ms 909 beater attack click (2.3 kHz bandpass noise) cuts cleanly through laptops & clubs!
  const clickSrc = ctx.createBufferSource();
  clickSrc.buffer = noiseBuf;
  const clickBp = ctx.createBiquadFilter();
  clickBp.type = 'bandpass';
  clickBp.frequency.setValueAtTime(2300, time);
  clickBp.Q.setValueAtTime(1.15, time);
  const clickEnv = ctx.createGain();
  clickEnv.gain.setValueAtTime(0.0001, time);
  clickEnv.gain.linearRampToValueAtTime(0.88 * lvl, Math.min(limitTime, time + 0.001));
  clickEnv.gain.exponentialRampToValueAtTime(0.0001, Math.min(limitTime, time + 0.0085));

  clickSrc.connect(clickBp).connect(clickEnv).connect(dest);
  clickSrc.start(time, 0, 0.014);
}

/** Synthesizes a hard-cracking 909/808 Analog Snare + Layered Multi-Burst Clap. */
function scheduleAnalogSnareClap(
  ctx: BaseAudioContext,
  dryDest: AudioNode,
  roomDest: AudioNode | null,
  noiseBuf: AudioBuffer,
  time: number,
  velocity: number,
  snareAmt: number,
  limitTime: number
): void {
  if (time >= limitTime) return;
  const lvl = velocity * (0.42 + snareAmt * 0.85);

  const sum = ctx.createGain();
  sum.gain.setValueAtTime(1.0, time);
  sum.connect(dryDest);
  if (roomDest) sum.connect(roomDest);

  // Dual-harmonic analog drum shell body (192 Hz -> 126 Hz tri + 316 Hz resonant pop)
  const body1 = ctx.createOscillator();
  body1.type = 'triangle';
  body1.frequency.setValueAtTime(192, time);
  body1.frequency.exponentialRampToValueAtTime(126, Math.min(limitTime, time + 0.044));
  const b1Gain = ctx.createGain();
  b1Gain.gain.setValueAtTime(0.0001, time);
  b1Gain.gain.linearRampToValueAtTime(0.76 * lvl, Math.min(limitTime, time + 0.0018));
  b1Gain.gain.exponentialRampToValueAtTime(0.0001, Math.min(limitTime, time + 0.130));
  body1.connect(b1Gain).connect(sum);
  body1.start(time);
  body1.stop(Math.min(limitTime, time + 0.140));

  const body2 = ctx.createOscillator();
  body2.type = 'sine';
  body2.frequency.setValueAtTime(316, time);
  body2.frequency.exponentialRampToValueAtTime(222, Math.min(limitTime, time + 0.028));
  const b2Gain = ctx.createGain();
  b2Gain.gain.setValueAtTime(0.0001, time);
  b2Gain.gain.linearRampToValueAtTime(0.38 * lvl, Math.min(limitTime, time + 0.0016));
  b2Gain.gain.exponentialRampToValueAtTime(0.0001, Math.min(limitTime, time + 0.075));
  body2.connect(b2Gain).connect(sum);
  body2.start(time);
  body2.stop(Math.min(limitTime, time + 0.085));

  // Snare wire burst (1.85 kHz bandpass + 3.2 kHz highpass sizzle — cuts cleanly across all speakers!)
  const wireSrc = ctx.createBufferSource();
  wireSrc.buffer = noiseBuf;
  const wireBp = ctx.createBiquadFilter();
  wireBp.type = 'bandpass';
  wireBp.frequency.setValueAtTime(1850, time);
  wireBp.Q.setValueAtTime(0.78, time);
  const wireHp = ctx.createBiquadFilter();
  wireHp.type = 'highpass';
  wireHp.frequency.setValueAtTime(3200, time);

  const wireEnvBp = ctx.createGain();
  wireEnvBp.gain.setValueAtTime(0.0001, time);
  wireEnvBp.gain.linearRampToValueAtTime(1.32 * lvl, Math.min(limitTime, time + 0.0018));
  wireEnvBp.gain.exponentialRampToValueAtTime(0.0001, Math.min(limitTime, time + 0.190));

  const wireEnvHp = ctx.createGain();
  wireEnvHp.gain.setValueAtTime(0.0001, time);
  wireEnvHp.gain.linearRampToValueAtTime(1.08 * lvl, Math.min(limitTime, time + 0.0018));
  wireEnvHp.gain.exponentialRampToValueAtTime(0.0001, Math.min(limitTime, time + 0.165));

  wireSrc.connect(wireBp).connect(wireEnvBp).connect(sum);
  wireSrc.connect(wireHp).connect(wireEnvHp).connect(sum);
  wireSrc.start(time, 0.05, 0.21);

  // Layered 808/909 3-burst analog handclap crack
  const clapSrc = ctx.createBufferSource();
  clapSrc.buffer = noiseBuf;
  const clapBp = ctx.createBiquadFilter();
  clapBp.type = 'bandpass';
  clapBp.frequency.setValueAtTime(1450, time);
  clapBp.Q.setValueAtTime(1.15, time);
  const clapEnv = ctx.createGain();
  clapEnv.gain.setValueAtTime(0.0001, time);
  const bursts = [0, 0.010, 0.020];
  for (let b = 0; b < bursts.length; b++) {
    const bt = time + bursts[b];
    if (bt >= limitTime) break;
    clapEnv.gain.setValueAtTime(0.0001, bt);
    clapEnv.gain.linearRampToValueAtTime(1.18 * lvl, Math.min(limitTime, bt + 0.0015));
    if (b < bursts.length - 1) {
      clapEnv.gain.exponentialRampToValueAtTime(0.08 * lvl, Math.min(limitTime, bt + 0.009));
    } else {
      clapEnv.gain.exponentialRampToValueAtTime(0.0001, Math.min(limitTime, bt + 0.175));
    }
  }
  clapSrc.connect(clapBp).connect(clapEnv).connect(sum);
  clapSrc.start(time, 0.14, 0.22);
}

/** Synthesizes 6-oscillator Metallic Closed / Open Hi-Hat with optional exact choke time. */
function scheduleAnalogHat(
  ctx: BaseAudioContext,
  dest: AudioNode,
  metalBuf: AudioBuffer,
  time: number,
  velocity: number,
  isOpen: boolean,
  chokeTime: number | null,
  panPos: number,
  limitTime: number
): void {
  if (time >= limitTime) return;
  const src = ctx.createBufferSource();
  src.buffer = metalBuf;

  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.setValueAtTime(isOpen ? 5600 : 6400, time);
  hp.Q.setValueAtTime(0.85, time);

  const bp = ctx.createBiquadFilter();
  bp.type = 'peaking';
  bp.frequency.setValueAtTime(9200, time);
  bp.Q.setValueAtTime(1.0, time);
  bp.gain.setValueAtTime(4.5, time);

  const decaySec = isOpen ? 0.195 : 0.036;
  const peakAmp = (isOpen ? 1.55 : 1.18) * velocity;
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, time);
  env.gain.linearRampToValueAtTime(peakAmp, Math.min(limitTime, time + 0.0015));

  const naturalEnd = Math.min(limitTime, time + decaySec);
  if (isOpen && chokeTime !== null && chokeTime > time + 0.01 && chokeTime < naturalEnd) {
    // Exponentially decay until chokeTime, then swiftly choke in 8 ms like real 909 hardware!
    const frac = (chokeTime - time) / decaySec;
    const valAtChoke = peakAmp * Math.pow(0.0001 / Math.max(1e-4, peakAmp), frac);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0005, valAtChoke), chokeTime);
    env.gain.linearRampToValueAtTime(0.0001, Math.min(limitTime, chokeTime + 0.008));
  } else {
    env.gain.exponentialRampToValueAtTime(0.0001, naturalEnd);
  }

  const pan = ctx.createStereoPanner();
  pan.pan.setValueAtTime(panPos, time);

  src.connect(hp).connect(bp).connect(env).connect(pan).connect(dest);
  src.start(time, (time * 0.17) % 0.15, Math.min(0.24, decaySec + 0.03));
}

/** Synthesizes a subtle woody analog rimshot accent for groove texture. */
function scheduleAnalogRim(
  ctx: BaseAudioContext,
  dest: AudioNode,
  noiseBuf: AudioBuffer,
  time: number,
  velocity: number,
  limitTime: number
): void {
  if (time >= limitTime) return;
  const osc = ctx.createOscillator();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(790, time);
  osc.frequency.exponentialRampToValueAtTime(480, Math.min(limitTime, time + 0.016));
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, time);
  env.gain.linearRampToValueAtTime(0.24 * velocity, Math.min(limitTime, time + 0.001));
  env.gain.exponentialRampToValueAtTime(0.0001, Math.min(limitTime, time + 0.024));
  osc.connect(env).connect(dest);
  osc.start(time);
  osc.stop(Math.min(limitTime, time + 0.028));

  const nSrc = ctx.createBufferSource();
  nSrc.buffer = noiseBuf;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(2400, time);
  bp.Q.setValueAtTime(3.2, time);
  const ng = ctx.createGain();
  ng.gain.setValueAtTime(0.18 * velocity, time);
  ng.gain.exponentialRampToValueAtTime(0.0001, Math.min(limitTime, time + 0.014));
  nSrc.connect(bp).connect(ng).connect(dest);
  nSrc.start(time, 0.22, 0.018);
}

export interface OfflineDemoResult {
  buffer: AudioBuffer;
  sampleRate: number;
  duration: number;
  /** Pre-computed mono mix for fast scope/spectrum slicing */
  mono: Float32Array;
  left: Float32Array;
  right: Float32Array;
  /** Normalized gain multiplier applied to hit roughly -16 LUFS before ffmpeg polish */
  gainApplied: number;
}

/** Compute deterministic pan (-0.45..+0.45) from a module's horizontal rack column. */
function moduleColToPan(moduleId: string): number {
  const m = DEMO_MODULES.find((x) => x.id === moduleId);
  if (!m) return 0;
  return clamp(((m.col + 2) / 20) * 0.9 - 0.45, -0.45, 0.45);
}

/**
 * Synthesizes subtle hardware tactile foley directly into the OfflineAudioContext
 * so module drops, jack plugs, and the sequencer switch have exact frame-locked sound.
 */
function scheduleModuleDropFoley(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  time: number,
  pitchOffset: number,
  panPos: number,
  rand: () => number
): void {
  const panner = ctx.createStereoPanner();
  panner.pan.setValueAtTime(panPos, time);
  panner.connect(dest);

  // Anodized aluminum chassis & rail seating thud
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(154 + pitchOffset * 9, time);
  osc.frequency.exponentialRampToValueAtTime(54 + pitchOffset * 2, time + 0.046);
  g.gain.setValueAtTime(0.0001, time);
  g.gain.linearRampToValueAtTime(0.115, time + 0.0035);
  g.gain.exponentialRampToValueAtTime(0.0001, time + 0.064);
  osc.connect(g).connect(panner);
  osc.start(time);
  osc.stop(time + 0.072);

  // Crisp metallic rail latch click (short filtered noise burst)
  const len = Math.floor(ctx.sampleRate * 0.018);
  const noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    d[i] = (rand() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.0032));
  }
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(2650 + pitchOffset * 150, time);
  bp.Q.setValueAtTime(3.4, time);
  const ng = ctx.createGain();
  ng.gain.setValueAtTime(0.082, time);
  src.connect(bp).connect(ng).connect(panner);
  src.start(time);
}

function scheduleJackPlugFoley(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  time: number,
  panPos: number,
  rand: () => number
): void {
  const panner = ctx.createStereoPanner();
  panner.pan.setValueAtTime(panPos, time);
  panner.connect(dest);

  // Two micro-clicks 11ms apart: 3.5mm sleeve contact + brass detent snap
  const offsets = [0, 0.011];
  const freqs = [3200, 5100];
  const amps = [0.052, 0.088];
  for (let k = 0; k < 2; k++) {
    const t = time + offsets[k];
    const len = Math.floor(ctx.sampleRate * 0.011);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      d[i] = (rand() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.0017));
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(freqs[k], t);
    bp.Q.setValueAtTime(4.2, t);
    const g = ctx.createGain();
    g.gain.setValueAtTime(amps[k], t);
    src.connect(bp).connect(g).connect(panner);
    src.start(t);
  }

  // Subtle brass jack collar micro-ping right at detent lock
  const ping = ctx.createOscillator();
  const pg = ctx.createGain();
  ping.type = 'sine';
  ping.frequency.setValueAtTime(1480, time + 0.011);
  ping.frequency.exponentialRampToValueAtTime(1180, time + 0.025);
  pg.gain.setValueAtTime(0.0001, time + 0.011);
  pg.gain.linearRampToValueAtTime(0.018, time + 0.012);
  pg.gain.exponentialRampToValueAtTime(0.0001, time + 0.026);
  ping.connect(pg).connect(panner);
  ping.start(time + 0.011);
  ping.stop(time + 0.028);
}

function scheduleSwitchClickFoley(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  time: number,
  panPos: number,
  rand: () => number
): void {
  const panner = ctx.createStereoPanner();
  panner.pan.setValueAtTime(panPos, time);
  panner.connect(dest);

  const len = Math.floor(ctx.sampleRate * 0.014);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    d[i] = (rand() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.002));
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const hp = ctx.createBiquadFilter();
  hp.type = 'bandpass';
  hp.frequency.setValueAtTime(3800, time);
  hp.Q.setValueAtTime(2.8, time);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.11, time);
  src.connect(hp).connect(g).connect(panner);
  src.start(time);
}

/**
 * Evaluates a click-free ADSR envelope at elapsed time `dt` since `tOn`,
 * properly handling gates shorter than `attack + decay`.
 */
function evalAdsrEnvelope(
  dt: number,
  gateDur: number,
  a: number,
  d: number,
  s: number,
  r: number,
  peak: number,
  floor: number
): number {
  if (dt < 0) return floor;
  const safeA = Math.max(0.002, a);
  const safeD = Math.max(0.01, d);
  const safeR = Math.max(0.01, r);
  const susLevel = Math.max(floor * 1.5, peak * clamp(s, 0.001, 1));

  if (dt < gateDur) {
    if (dt < safeA) {
      return lerp(floor, peak, dt / safeA);
    }
    const decU = clamp((dt - safeA) / safeD, 0, 1);
    return peak * Math.pow(susLevel / Math.max(1e-5, peak), decU);
  }

  // Value reached at exact moment gate closed
  let valAtOff: number;
  if (gateDur < safeA) {
    valAtOff = lerp(floor, peak, gateDur / safeA);
  } else {
    const decU = clamp((gateDur - safeA) / safeD, 0, 1);
    valAtOff = peak * Math.pow(susLevel / Math.max(1e-5, peak), decU);
  }

  const relU = clamp((dt - gateDur) / safeR, 0, 1);
  if (relU >= 1) return floor;
  return valAtOff * Math.pow(floor / Math.max(1e-5, valAtOff), relU);
}

/**
 * Schedules a mathematically exact, click-free ADSR contour onto an AudioParam,
 * handling gates shorter than A+D cleanly and continuing seamlessly from `startVal`.
 */
function scheduleAdsrParam(
  param: AudioParam,
  tOn: number,
  tOff: number,
  tLimit: number,
  a: number,
  d: number,
  s: number,
  r: number,
  peak: number,
  floor: number,
  startVal: number,
  linearRelease = false
): void {
  const safeA = Math.max(0.002, a);
  const safeD = Math.max(0.01, d);
  const safeR = Math.max(0.01, r);
  const safeFloor = linearRelease ? Math.max(0, floor) : Math.max(0.0001, floor);
  const expFloor = Math.max(0.0001, floor);
  const susLevel = Math.max(expFloor * 1.5, peak * clamp(s, 0.001, 1));

  const tPeak = Math.min(tLimit, tOn + safeA);
  const tDecayEnd = Math.min(tLimit, tOn + safeA + safeD);
  const tRelEnd = Math.min(tLimit, tOff + safeR);

  param.cancelScheduledValues(tOn);
  param.setValueAtTime(Math.max(safeFloor, startVal), tOn);

  if (tOff <= tPeak) {
    const valAtOff = lerp(startVal, peak, (tOff - tOn) / safeA);
    param.linearRampToValueAtTime(Math.max(expFloor, valAtOff), tOff);
  } else {
    param.linearRampToValueAtTime(peak, tPeak);
    if (tOff < tDecayEnd) {
      const decU = clamp((tOff - tPeak) / safeD, 0, 1);
      const valAtOff = peak * Math.pow(susLevel / peak, decU);
      param.exponentialRampToValueAtTime(Math.max(expFloor, valAtOff), tOff);
    } else {
      param.exponentialRampToValueAtTime(Math.max(expFloor, susLevel), tDecayEnd);
      if (tOff > tDecayEnd) {
        param.setValueAtTime(Math.max(expFloor, susLevel), tOff);
      }
    }
  }

  if (tRelEnd > tOff) {
    if (linearRelease) {
      param.linearRampToValueAtTime(safeFloor, tRelEnd);
    } else {
      param.exponentialRampToValueAtTime(safeFloor, tRelEnd);
    }
  }
}

/**
 * Renders the complete 60-second Patch Synth 5-Act modular performance deterministically
 * using OfflineAudioContext from the exact same patch graph and timeline events
 * as the visual choreography.
 */
export async function renderOfflineDemoAudio(): Promise<OfflineDemoResult> {
  const totalSamples = Math.round(DEMO_SAMPLE_RATE * DEMO_DURATION);
  const ctx = new OfflineAudioContext(2, totalSamples, DEMO_SAMPLE_RATE);
  const rand = createPrng(0x70617463);

  // ---- Master Summing Bus -> Analog Bus Glue -> Pultec-Style Heavy Bass Console EQ -> Fade Out ----
  // Running glue compression BEFORE the Pultec low-end console EQ prevents sub-bass from pumping mids/echoes!
  const masterBus = ctx.createGain();
  masterBus.gain.setValueAtTime(0.58, 0);

  // Clean 24 Hz highpass lets 36.7 Hz D1 sub roar at full weight while blocking sub-audible DC
  const masterHp = ctx.createBiquadFilter();
  masterHp.type = 'highpass';
  masterHp.frequency.setValueAtTime(24, 0);
  masterHp.Q.setValueAtTime(0.707, 0);

  // Warm Class-A console transformer sheen operating with generous headroom (zero brickwalling!)
  const masterSatPre = ctx.createGain();
  masterSatPre.gain.setValueAtTime(0.36, 0);
  const masterSat = ctx.createWaveShaper();
  masterSat.curve = makeSaturationCurve(0.11);
  masterSat.oversample = '4x';
  const masterSatPost = ctx.createGain();
  masterSatPost.gain.setValueAtTime(3.0, 0);

  // Non-pumping mastering glue compressor with 6 ms WebAudio lookahead + ~2 ms lowpass group delay (compensated via COMP_PDC):
  // preserves snappy kick/snare/bass transient punch while landing -16.0 LUFS and -1.8..-2.5 dBTP
  const COMP_PDC = 0.008;
  const DRUM_PDC = 0.006; // exact 6 ms DynamicsCompressorNode lookahead for dry drum transients
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.setValueAtTime(-11.5, 0);
  comp.knee.setValueAtTime(12, 0);
  comp.ratio.setValueAtTime(2.2, 0);
  comp.attack.setValueAtTime(0.016, 0);
  comp.release.setValueAtTime(0.115, 0);

  // Heavy, warm, club-ready analog console EQ (post-comp Pultec bass weight + crisp snare/hat articulation)
  const masterLowShelf = ctx.createBiquadFilter();
  masterLowShelf.type = 'lowshelf';
  masterLowShelf.frequency.setValueAtTime(105, 0);
  masterLowShelf.gain.setValueAtTime(3.8, 0);

  const masterChestBell = ctx.createBiquadFilter();
  masterChestBell.type = 'peaking';
  masterChestBell.frequency.setValueAtTime(72, 0);
  masterChestBell.Q.setValueAtTime(0.85, 0);
  masterChestBell.gain.setValueAtTime(1.8, 0);

  const masterPresence = ctx.createBiquadFilter();
  masterPresence.type = 'peaking';
  masterPresence.frequency.setValueAtTime(2100, 0);
  masterPresence.Q.setValueAtTime(0.75, 0);
  masterPresence.gain.setValueAtTime(1.2, 0);

  const masterAirShelf = ctx.createBiquadFilter();
  masterAirShelf.type = 'highshelf';
  masterAirShelf.frequency.setValueAtTime(6800, 0);
  masterAirShelf.gain.setValueAtTime(0.6, 0);

  // Clean 16.5 kHz mastering anti-aliasing filter prevents ultrasonic IMD / AAC MDCT overshoot
  const masterUltraLp = ctx.createBiquadFilter();
  masterUltraLp.type = 'lowpass';
  masterUltraLp.frequency.setValueAtTime(16500, 0);
  masterUltraLp.Q.setValueAtTime(0.707, 0);

  const fadeOutGain = ctx.createGain();
  fadeOutGain.gain.setValueAtTime(1.0, 0);
  // Smooth equal-power cosine-squared fade over the last 1.00 s (59.00 s -> 60.00 s)
  const fadeDur = 1.0;
  const fadeStart = DEMO_DURATION - fadeDur;
  const fadeSteps = 128;
  fadeOutGain.gain.setValueAtTime(1.0, fadeStart);
  for (let i = 1; i <= fadeSteps; i++) {
    const u = i / fadeSteps;
    const t = fadeStart + u * fadeDur;
    const g = Math.cos((u * Math.PI) / 2);
    fadeOutGain.gain.linearRampToValueAtTime(g * g, t);
  }
  fadeOutGain.gain.setValueAtTime(0, DEMO_DURATION - 0.0001);

  masterBus
    .connect(masterHp)
    .connect(masterSatPre)
    .connect(masterSat)
    .connect(masterSatPost)
    .connect(comp)
    .connect(masterLowShelf)
    .connect(masterChestBell)
    .connect(masterPresence)
    .connect(masterAirShelf)
    .connect(masterUltraLp)
    .connect(fadeOutGain)
    .connect(ctx.destination);

  // Foley bus (crisp studio hardware clicks, frame-locked & stereo-positioned)
  const foleyBus = ctx.createGain();
  foleyBus.gain.setValueAtTime(1.05, 0);
  foleyBus.connect(fadeOutGain);

  DEMO_MODULES.forEach((m, idx) => {
    scheduleModuleDropFoley(ctx, foleyBus, m.dropTime, idx % 4, moduleColToPan(m.id), rand);
  });
  for (const c of DEMO_CABLES) {
    scheduleJackPlugFoley(ctx, foleyBus, c.plugTime, moduleColToPan(c.toModuleId), rand);
  }
  scheduleSwitchClickFoley(ctx, foleyBus, DEMO_SEQ_START, moduleColToPan('seq-1'), rand);
  // Crisp hardware button clicks at each live DRM-1 pattern change (TECH @ 31s, DUB @ 41s, 4/4 @ 46s)
  for (const ch of DEMO_PATTERN_CHANGES) {
    scheduleSwitchClickFoley(ctx, foleyBus, ch.time, moduleColToPan('drm-1'), rand);
  }

  // ---- VCO-1 (3-Voice Analog Unison Saw + Dual Sub-Octave Foundation + Harmonic Presence) ----
  const oscMain = ctx.createOscillator();
  const oscUnisonL = ctx.createOscillator();
  const oscUnisonR = ctx.createOscillator();
  oscMain.type = 'sawtooth';
  oscUnisonL.type = 'sawtooth';
  oscUnisonR.type = 'sawtooth';
  oscMain.detune.setValueAtTime(-0.8, 0);
  oscUnisonL.detune.setValueAtTime(-7.8, 0);
  oscUnisonR.detune.setValueAtTime(+8.2, 0);

  // Slow organic analog VCO drift (+/- 1.6 cents) so unison shimmer breathes naturally
  const driftLfo = ctx.createOscillator();
  driftLfo.type = 'sine';
  driftLfo.frequency.setValueAtTime(0.21, 0);
  const driftGainL = ctx.createGain();
  const driftGainR = ctx.createGain();
  driftGainL.gain.setValueAtTime(1.7, 0);
  driftGainR.gain.setValueAtTime(-1.5, 0);
  driftLfo.connect(driftGainL).connect(oscUnisonL.detune);
  driftLfo.connect(driftGainR).connect(oscUnisonR.detune);

  const gMain = ctx.createGain();
  const gUnisonL = ctx.createGain();
  const gUnisonR = ctx.createGain();
  gMain.gain.setValueAtTime(0.62, 0);
  gUnisonL.gain.setValueAtTime(0.44, 0);
  gUnisonR.gain.setValueAtTime(0.44, 0);

  // Subtle narrow stereo spread on outer unison voices keeps bass mono-tight & rich
  const panUnisonL = ctx.createStereoPanner();
  const panUnisonR = ctx.createStereoPanner();
  panUnisonL.pan.setValueAtTime(-0.14, 0);
  panUnisonR.pan.setValueAtTime(+0.14, 0);

  // Heavy multi-layer mono sub-octave (-1 oct: pure sine rumble + woody tri + warm lowpassed square harmonics)
  const oscSubSine = ctx.createOscillator();
  const oscSubTri = ctx.createOscillator();
  const oscSubSq = ctx.createOscillator();
  oscSubSine.type = 'sine';
  oscSubTri.type = 'triangle';
  oscSubSq.type = 'square';

  const subSqLp = ctx.createBiquadFilter();
  subSqLp.type = 'lowpass';
  subSqLp.frequency.setValueAtTime(420, 0);
  subSqLp.Q.setValueAtTime(0.85, 0);

  const subWeight = getDemoParamValue('vco-1', 'sub', 0); // 0.62
  const gSubSine = ctx.createGain();
  const gSubTri = ctx.createGain();
  const gSubSq = ctx.createGain();
  gSubSine.gain.setValueAtTime(subWeight * 0.56, 0);
  gSubTri.gain.setValueAtTime(subWeight * 0.30, 0);
  gSubSq.gain.setValueAtTime(subWeight * 0.36, 0);

  // Dedicated saturated fundamental bass core (1x, 73–146 Hz) that hits HARD on headphones & laptops!
  const oscFundSine = ctx.createOscillator();
  const oscFundTri = ctx.createOscillator();
  oscFundSine.type = 'sine';
  oscFundTri.type = 'triangle';
  const gFundSine = ctx.createGain();
  const gFundTri = ctx.createGain();
  gFundSine.gain.setValueAtTime(0.32, 0);
  gFundTri.gain.setValueAtTime(0.18, 0);
  const fundSat = ctx.createWaveShaper();
  fundSat.curve = makeSaturationCurve(0.24);
  fundSat.oversample = '2x';
  const gFundOut = ctx.createGain();
  gFundOut.gain.setValueAtTime(0.42, 0);
  oscFundSine.connect(gFundSine).connect(fundSat);
  oscFundTri.connect(gFundTri).connect(fundSat);
  fundSat.connect(gFundOut);

  // Tamed octave-up presence layer so sub + fundamental bass dominate while sweeps & FM gleam cleanly
  const oscPresence = ctx.createOscillator();
  oscPresence.type = 'sawtooth';
  oscPresence.detune.setValueAtTime(4.0, 0);
  const presHp = ctx.createBiquadFilter();
  presHp.type = 'highpass';
  presHp.frequency.setValueAtTime(280, 0);
  const presLp = ctx.createBiquadFilter();
  presLp.type = 'lowpass';
  presLp.frequency.setValueAtTime(4200, 0);
  const gPresence = ctx.createGain();
  gPresence.gain.setValueAtTime(0.10, 0);

  const vcoSum = ctx.createGain();
  // Proper analog staging keeps summed VCO headroom cleanly inside WaveShaper sweet spot
  vcoSum.gain.setValueAtTime(0.46, 0);
  oscMain.connect(gMain).connect(vcoSum);
  oscUnisonL.connect(gUnisonL).connect(panUnisonL).connect(vcoSum);
  oscUnisonR.connect(gUnisonR).connect(panUnisonR).connect(vcoSum);
  oscSubSine.connect(gSubSine).connect(vcoSum);
  oscSubTri.connect(gSubTri).connect(vcoSum);
  oscSubSq.connect(subSqLp).connect(gSubSq).connect(vcoSum);
  gFundOut.connect(vcoSum);
  oscPresence.connect(presHp).connect(presLp).connect(gPresence).connect(vcoSum);

  // Dedicated analog pitch-envelope bass thump oscillator (25ms 1.85x -> 1.0x kick-bass weight on every note!)
  const oscPunch = ctx.createOscillator();
  oscPunch.type = 'sine';
  const punchGain = ctx.createGain();
  punchGain.gain.setValueAtTime(0.0, 0);
  oscPunch.connect(punchGain);

  // VCA shaped by ENV-1 (opens only after sequencer starts at DEMO_SEQ_START)
  const vcaGain = ctx.createGain();
  vcaGain.gain.setValueAtTime(0.0, 0);
  vcoSum.connect(vcaGain);

  // ---- VCF-1 (Muscular Parallel Bass-Preserving Drive + Cascaded 24dB/oct Resonant Ladder) ----
  const initCutoff = getDemoParamValue('vcf-1', 'cutoff', 0);
  const initReso = getDemoParamValue('vcf-1', 'reso', 0);
  const initDrive = getDemoParamValue('vcf-1', 'drive', 0);

  // Main nonlinear 24dB/oct ladder path with generous analog headroom (sings without flat-topping!)
  const vcfPreDrive = ctx.createGain();
  vcfPreDrive.gain.setValueAtTime(0.72 + initDrive * 0.48, 0);

  const vcfDrive = ctx.createWaveShaper();
  vcfDrive.curve = makeSaturationCurve(initDrive);
  vcfDrive.oversample = '4x';

  const lp1 = ctx.createBiquadFilter();
  const lp2 = ctx.createBiquadFilter();
  lp1.type = 'lowpass';
  lp2.type = 'lowpass';

  // Inter-stage subtle ladder nonlinearity with headroom scaling creams resonant peaks smoothly
  const vcfInterPre = ctx.createGain();
  vcfInterPre.gain.setValueAtTime(0.52, 0);
  const vcfInterSat = ctx.createWaveShaper();
  vcfInterSat.curve = makeSaturationCurve(initDrive * 0.36);
  vcfInterSat.oversample = '2x';
  const vcfInterPost = ctx.createGain();
  vcfInterPost.gain.setValueAtTime(1.85, 0);

  const vcfLadderGain = ctx.createGain();
  vcfLadderGain.gain.setValueAtTime(1.85, 0);

  // Muscular parallel bass-preserving warm foundation path (0.42 -> 0.72 as RESO climbs!)
  const bassPre = ctx.createGain();
  bassPre.gain.setValueAtTime(0.60, 0);
  const bassSat = ctx.createWaveShaper();
  bassSat.curve = makeSaturationCurve(0.24);
  bassSat.oversample = '2x';

  const bassLp = ctx.createBiquadFilter();
  bassLp.type = 'lowpass';
  bassLp.frequency.setValueAtTime(185, 0);
  bassLp.Q.setValueAtTime(0.84, 0);

  const bassPreserveGain = ctx.createGain();
  const resoToBassGain = (r: number) => 0.40 + r * 0.46;
  bassPreserveGain.gain.setValueAtTime(resoToBassGain(initReso), 0);

  const vcfOut = ctx.createGain();
  vcfOut.gain.setValueAtTime(1.0, 0);

  const vcfRumbleHp = ctx.createBiquadFilter();
  vcfRumbleHp.type = 'highpass';
  vcfRumbleHp.frequency.setValueAtTime(24, 0);
  vcfRumbleHp.Q.setValueAtTime(0.707, 0);

  vcaGain
    .connect(vcfPreDrive)
    .connect(vcfDrive)
    .connect(lp1)
    .connect(vcfInterPre)
    .connect(vcfInterSat)
    .connect(vcfInterPost)
    .connect(lp2)
    .connect(vcfLadderGain)
    .connect(vcfOut);

  vcaGain.connect(bassPre).connect(bassSat).connect(bassLp).connect(bassPreserveGain).connect(vcfOut);
  // Route pitch-envelope bass thump into warm sub-foundation stage for coherent Moog chest punch
  punchGain.connect(bassPre);
  vcfOut.connect(vcfRumbleHp);

  // Helper to schedule all chronological automation segments for a param without overwriting earlier ramps
  const scheduleParamAutomations = (
    moduleId: string,
    paramId: string,
    steps: number,
    applyPoint: (time: number, rawVal: number, isStart: boolean) => void
  ) => {
    const matching = DEMO_KNOB_AUTOMATIONS.filter(
      (a) => a.moduleId === moduleId && a.paramId === paramId
    ).sort((a, b) => a.startTime - b.startTime);

    for (const auto of matching) {
      for (let i = 0; i <= steps; i++) {
        const rawT = lerp(auto.startTime, auto.endTime, i / steps);
        const t = Math.max(0, rawT - COMP_PDC);
        const v = getDemoParamValue(moduleId, paramId, rawT);
        applyPoint(t, v, i === 0);
      }
    }
  };

  // Schedule base cutoff (both Act 2a & Act 3a sweeps!) and resonance automations cleanly
  lp1.frequency.setValueAtTime(initCutoff, 0);
  lp2.frequency.setValueAtTime(initCutoff, 0);
  const resoToQ1 = (r: number) => 0.72 + r * r * 10.2;
  const resoToQ2 = (r: number) => 0.72 + r * r * 3.8;
  lp1.Q.setValueAtTime(resoToQ1(initReso), 0);
  lp2.Q.setValueAtTime(resoToQ2(initReso), 0);

  scheduleParamAutomations('vcf-1', 'cutoff', 48, (t, v, isStart) => {
    if (isStart) {
      lp1.frequency.setValueAtTime(v, t);
      lp2.frequency.setValueAtTime(v, t);
    } else {
      lp1.frequency.linearRampToValueAtTime(v, t);
      lp2.frequency.linearRampToValueAtTime(v, t);
    }
  });

  scheduleParamAutomations('vcf-1', 'reso', 32, (t, v, isStart) => {
    if (isStart) {
      lp1.Q.setValueAtTime(resoToQ1(v), t);
      lp2.Q.setValueAtTime(resoToQ2(v), t);
      bassPreserveGain.gain.setValueAtTime(resoToBassGain(v), t);
    } else {
      lp1.Q.linearRampToValueAtTime(resoToQ1(v), t);
      lp2.Q.linearRampToValueAtTime(resoToQ2(v), t);
      bassPreserveGain.gain.linearRampToValueAtTime(resoToBassGain(v), t);
    }
  });

  // ---- ENV-1 CV -> VCF-1 Detune (in cents, exponential 1V/oct analog sweep!) ----
  const envCvSource = ctx.createConstantSource();
  envCvSource.offset.setValueAtTime(0, 0);
  const envToVcfGain = ctx.createGain();
  envToVcfGain.gain.setValueAtTime(3750, 0); // +3.12 octaves snappy singing analog pluck sweep
  envCvSource.connect(envToVcfGain);
  envToVcfGain.connect(lp1.detune);
  envToVcfGain.connect(lp2.detune);

  // ---- LFO-1 CV -> VCF-1 Detune (connects at exact c-lfo-vcf plugTime!) ----
  const lfoPlugRaw = DEMO_CABLES.find((c) => c.id === 'c-lfo-vcf')!.plugTime;
  const lfoPlugTime = Math.max(0, lfoPlugRaw - COMP_PDC);
  const lfoOsc = ctx.createOscillator();
  lfoOsc.type = 'sine';
  lfoOsc.frequency.setValueAtTime(getDemoParamValue('lfo-1', 'rate', 0), 0);

  scheduleParamAutomations('lfo-1', 'rate', 40, (t, v, isStart) => {
    if (isStart) lfoOsc.frequency.setValueAtTime(v, t);
    else lfoOsc.frequency.linearRampToValueAtTime(v, t);
  });

  const lfoConnectGain = ctx.createGain();
  lfoConnectGain.gain.setValueAtTime(0, 0);
  lfoConnectGain.gain.setValueAtTime(0, lfoPlugTime);
  const initLfoDepth = getDemoParamValue('lfo-1', 'depth', lfoPlugRaw);
  lfoConnectGain.gain.linearRampToValueAtTime(initLfoDepth * 2450, lfoPlugTime + 0.018);

  scheduleParamAutomations('lfo-1', 'depth', 32, (t, v, isStart) => {
    if (t < lfoPlugTime + 0.018) return;
    if (isStart) lfoConnectGain.gain.setValueAtTime(v * 2450, t);
    else lfoConnectGain.gain.linearRampToValueAtTime(v * 2450, t);
  });

  lfoOsc.connect(lfoConnectGain);
  lfoConnectGain.connect(lp1.detune);
  lfoConnectGain.connect(lp2.detune);

  // ---- Act 3a: 12th Cable c-lfo-fm (lfo-1:inv -> vco-1:fm, Harmonic FM Climax!) ----
  // Combines inverted-LFO stereo unison detune shimmer + inverted-LFO-modulated 2:1 harmonic FM sidebands
  const fmPlugEvent = DEMO_CABLES.find((c) => c.id === 'c-lfo-fm');
  const fmPlugRaw = fmPlugEvent ? fmPlugEvent.plugTime : DEMO_DURATION + 1;
  const fmPlugTime = Math.max(0, fmPlugRaw - COMP_PDC);

  const oscFmMod = ctx.createOscillator();
  oscFmMod.type = 'sine';

  // Audio-rate 2:1 harmonic FM depth node (base + inverted LFO breathing, gated on c-lfo-fm plugTime)
  const fmCarrierIndex = ctx.createGain();
  fmCarrierIndex.gain.setValueAtTime(0, 0);

  const fmLfoModGain = ctx.createGain();
  fmLfoModGain.gain.setValueAtTime(0, 0);
  lfoOsc.connect(fmLfoModGain).connect(fmCarrierIndex.gain);

  const fmToPresGain = ctx.createGain();
  fmToPresGain.gain.setValueAtTime(2.1, 0);

  oscFmMod.connect(fmCarrierIndex);
  fmCarrierIndex.connect(oscMain.frequency);
  fmCarrierIndex.connect(oscUnisonL.frequency);
  fmCarrierIndex.connect(oscUnisonR.frequency);
  fmCarrierIndex.connect(fmToPresGain).connect(oscPresence.frequency);

  // Inverted-LFO stereo detune vibrato/chorus shimmer (keeps sub-octave rock-solid in tune!)
  const fmDetuneMain = ctx.createGain();
  const fmDetuneL = ctx.createGain();
  const fmDetuneR = ctx.createGain();
  const fmDetunePres = ctx.createGain();
  fmDetuneMain.gain.setValueAtTime(0, 0);
  fmDetuneL.gain.setValueAtTime(0, 0);
  fmDetuneR.gain.setValueAtTime(0, 0);
  fmDetunePres.gain.setValueAtTime(0, 0);

  lfoOsc.connect(fmDetuneMain).connect(oscMain.detune);
  lfoOsc.connect(fmDetuneL).connect(oscUnisonL.detune);
  lfoOsc.connect(fmDetuneR).connect(oscUnisonR.detune);
  lfoOsc.connect(fmDetunePres).connect(oscPresence.detune);

  if (fmPlugEvent) {
    const applyFmDepthAt = (t: number, fmAmt: number, lfoDepth: number, mode: 'set' | 'ramp') => {
      const scaled = fmAmt * lfoDepth;
      const fn = (p: AudioParam, val: number) =>
        mode === 'set' ? p.setValueAtTime(val, t) : p.linearRampToValueAtTime(val, t);
      // Base 2:1 harmonic FM + inverted-LFO breathing (always >= 0 Hz, lush golden sidebands!)
      fn(fmCarrierIndex.gain, fmAmt * 185);
      fn(fmLfoModGain.gain, -scaled * 145);
      // Lush inverted-LFO stereo unison shimmer (cents)
      fn(fmDetuneMain.gain, -scaled * 42);
      fn(fmDetuneL.gain, -scaled * 78);
      fn(fmDetuneR.gain, +scaled * 74);
      fn(fmDetunePres.gain, -scaled * 62);
    };

    const initFmAmt = getDemoParamValue('vco-1', 'fmAmt', fmPlugRaw);
    const fmLfoDepth = getDemoParamValue('lfo-1', 'depth', fmPlugRaw);
    // Hold exact zero until cable snaps in, then smooth 18ms plug-in ramp
    applyFmDepthAt(fmPlugTime, 0, 0, 'set');
    applyFmDepthAt(fmPlugTime + 0.018, initFmAmt, fmLfoDepth, 'ramp');

    scheduleParamAutomations('vco-1', 'fmAmt', 36, (t, v, isStart) => {
      if (t < fmPlugTime + 0.018) return;
      const d = getDemoParamValue('lfo-1', 'depth', t + COMP_PDC);
      applyFmDepthAt(t, v, d, isStart ? 'set' : 'ramp');
    });
  }

  // ---- SEQ-8 Step Scheduling (from DEMO_SEQ_START to DEMO_DURATION with live melody drags!) ----
  const initialNotes = getDemoSeqNotesAtTime(0);
  const initialFreq = midiToFreq(quantizeToScale(Math.round(initialNotes[0]), 0));
  oscMain.frequency.setValueAtTime(initialFreq, 0);
  oscUnisonL.frequency.setValueAtTime(initialFreq, 0);
  oscUnisonR.frequency.setValueAtTime(initialFreq, 0);
  oscSubSine.frequency.setValueAtTime(initialFreq * 0.5, 0);
  oscSubTri.frequency.setValueAtTime(initialFreq * 0.5, 0);
  oscSubSq.frequency.setValueAtTime(initialFreq * 0.5, 0);
  oscFundSine.frequency.setValueAtTime(initialFreq, 0);
  oscFundTri.frequency.setValueAtTime(initialFreq, 0);
  oscPunch.frequency.setValueAtTime(initialFreq, 0);
  oscPresence.frequency.setValueAtTime(initialFreq * 2.0, 0);
  oscFmMod.frequency.setValueAtTime(initialFreq * 2.0, 0);

  const envA = getDemoParamValue('env-1', 'attack', 0);
  const envD = getDemoParamValue('env-1', 'decay', 0);
  const envS = getDemoParamValue('env-1', 'sustain', 0);
  const envR = getDemoParamValue('env-1', 'release', 0);
  const gateFrac = getDemoParamValue('seq-1', 'gateLen', 0);

  // Snappy analog VCA pluck contour: crisp 3.5ms attack transient + lush deep body & breathing pocket!
  const vcaA = 0.0035;
  const vcaD = Math.max(0.145, envD * 0.74);
  const vcaS = clamp(envS * 1.18, 0.28, 0.48);
  const vcaR = Math.max(0.095, envR * 0.68);

  let prevVcaEnd = 0.0001;
  let prevEnvEnd = 0.0;
  let prevStepTime = -10;
  let prevStepGateDur = 0;
  let prevAccent = 1.0;

  const totalSeqSteps = Math.ceil((DEMO_DURATION - DEMO_SEQ_START) / DEMO_STEP_DURATION);
  for (let s = 0; s < totalSeqSteps; s++) {
    const stepIdx = s % 8;
    const rawStepT = DEMO_SEQ_START + s * DEMO_STEP_DURATION;
    const tOn = Math.max(0, rawStepT - COMP_PDC);
    if (tOn >= DEMO_DURATION) break;
    if (!DEMO_SEQ_GATES[stepIdx]) continue;

    // Sample evolving SEQ-8 melody live at step timestamp (captures Act 3 A2->C3 & A2->D3 bar lifts!)
    const liveNotes = getDemoSeqNotesAtTime(rawStepT);
    const midi = quantizeToScale(Math.round(liveNotes[stepIdx]), 0);
    const freq = midiToFreq(midi);

    // Subtle analog pitch-attack transient (+24 ct -> 0 over 9ms on accents) for crisp hardware punch
    const isStrongAccent = stepIdx === 0 || stepIdx === 2;
    const snapMult = Math.pow(2, (isStrongAccent ? 24 : 11) / 1200);
    const snapTime = Math.min(DEMO_DURATION, tOn + 0.009);

    oscMain.frequency.setValueAtTime(freq * snapMult, tOn);
    oscMain.frequency.exponentialRampToValueAtTime(freq, snapTime);
    oscUnisonL.frequency.setValueAtTime(freq * snapMult, tOn);
    oscUnisonL.frequency.exponentialRampToValueAtTime(freq, snapTime);
    oscUnisonR.frequency.setValueAtTime(freq * snapMult, tOn);
    oscUnisonR.frequency.exponentialRampToValueAtTime(freq, snapTime);
    oscSubSine.frequency.setValueAtTime(freq * 0.5, tOn);
    oscSubTri.frequency.setValueAtTime(freq * 0.5, tOn);
    oscSubSq.frequency.setValueAtTime(freq * 0.5, tOn);
    oscFundSine.frequency.setValueAtTime(freq, tOn);
    oscFundTri.frequency.setValueAtTime(freq, tOn);
    oscPresence.frequency.setValueAtTime(freq * 2.0 * snapMult, tOn);
    oscPresence.frequency.exponentialRampToValueAtTime(freq * 2.0, snapTime);
    oscFmMod.frequency.setValueAtTime(freq * 2.0 * snapMult, tOn);
    oscFmMod.frequency.exponentialRampToValueAtTime(freq * 2.0, snapTime);

    // Visceral analog pitch-envelope bass thump (25ms 1.88x -> 1.0x sine punch, heavier on downbeats 0 & 4)
    const punchBase = freq > 110 ? freq * 0.5 : freq;
    const punchPeakAmp = stepIdx === 0 ? 0.38 : stepIdx === 4 ? 0.32 : stepIdx === 2 ? 0.28 : 0.22;
    const punchDropTime = Math.min(DEMO_DURATION, tOn + 0.025);
    const punchEnd = Math.min(DEMO_DURATION, tOn + 0.068);
    oscPunch.frequency.cancelScheduledValues(tOn);
    oscPunch.frequency.setValueAtTime(punchBase * 1.88, tOn);
    oscPunch.frequency.exponentialRampToValueAtTime(punchBase, punchDropTime);
    punchGain.gain.cancelScheduledValues(tOn);
    punchGain.gain.setValueAtTime(0.0001, tOn);
    punchGain.gain.linearRampToValueAtTime(punchPeakAmp, Math.min(DEMO_DURATION, tOn + 0.002));
    punchGain.gain.exponentialRampToValueAtTime(0.0001, punchEnd);

    // Expressive groove accent pattern: punchy downbeat (step 0) & octave pop (step 2), deep body on mid steps
    const accent = stepIdx === 0 ? 1.0 : stepIdx === 2 ? 0.94 : stepIdx === 4 ? 0.84 : 0.72;
    const gateDur = DEMO_STEP_DURATION * gateFrac;
    const tOff = Math.min(DEMO_DURATION, tOn + gateDur);

    if (prevStepTime >= 0) {
      const dtPrev = tOn - prevStepTime;
      prevVcaEnd = evalAdsrEnvelope(dtPrev, prevStepGateDur, vcaA, vcaD, vcaS, vcaR, 1.0 * prevAccent, 0.0001);
      prevEnvEnd = evalAdsrEnvelope(dtPrev, prevStepGateDur, envA, envD, envS, envR, prevAccent, 0.0001);
    }

    // VCA amp envelope (click-free exact ADSR with punchy analog pluck dynamics)
    scheduleAdsrParam(
      vcaGain.gain,
      tOn,
      tOff,
      DEMO_DURATION,
      vcaA,
      vcaD,
      vcaS,
      vcaR,
      1.0 * accent,
      0.0001,
      prevVcaEnd,
      false
    );

    // ENV-1 filter CV envelope (0..1)
    scheduleAdsrParam(
      envCvSource.offset,
      tOn,
      tOff,
      DEMO_DURATION,
      envA,
      envD,
      envS,
      envR,
      accent,
      0.0001,
      prevEnvEnd,
      true
    );

    prevStepTime = tOn;
    prevStepGateDur = gateDur;
    prevAccent = accent;
  }

  // ---- MIX-4 CH1 (Dry VCF-1 + Bass Thunder with Kick sidechain ducking + Act 4 DUB breakdown tension!) ----
  const dubStartRaw = DEMO_PATTERN_CHANGES.find((c) => c.pattern === 3)?.time ?? 41.0;
  const dubEndRaw = DEMO_PATTERN_CHANGES.find((c) => c.time > dubStartRaw)?.time ?? 46.0;
  const dubStartC = Math.max(0, dubStartRaw - COMP_PDC);
  const dubEndC = Math.max(0, dubEndRaw - COMP_PDC);

  const bassSidechainGain = ctx.createGain();
  bassSidechainGain.gain.setValueAtTime(1.0, 0);

  // Subtle dynamic arrangement contour: pulls dry bass back -3.4 dB in Act 4 DUB breakdown,
  // swells into the 44.9–45.95s slingshot riser, and slams back +0.8 dB at 46.00s Peak Drop!
  const bassDubTrim = ctx.createGain();
  bassDubTrim.gain.setValueAtTime(1.0, 0);
  bassDubTrim.gain.setValueAtTime(1.0, dubStartC);
  bassDubTrim.gain.linearRampToValueAtTime(0.66, dubStartC + 0.18);
  bassDubTrim.gain.setValueAtTime(0.66, Math.max(dubStartC + 0.2, dubEndC - 1.25));
  bassDubTrim.gain.linearRampToValueAtTime(0.84, Math.max(dubStartC + 0.3, dubEndC - 0.08));
  bassDubTrim.gain.linearRampToValueAtTime(1.09, dubEndC + 0.010);

  const ch1Gain = ctx.createGain();
  ch1Gain.gain.setValueAtTime(getDemoParamValue('mix-1', 'ch1', 0) * 1.02, 0);
  vcfRumbleHp.connect(bassSidechainGain).connect(bassDubTrim).connect(ch1Gain).connect(masterBus);

  // ---- DRM-1 · PULSE (Club-Grade 909/808 Analog Drum Engine -> MIX-4 CH4, drops at t = 18.00 s!) ----
  const { noiseBuf: drmNoiseBuf, metalBuf: drmMetalBuf } = createDrumSampleBuffers(ctx);

  // Separate analog Kick saturation stage from Top-Kit (Snare/Clap/Hats/Rim) so kick never ducks snare/hats!
  const drmKickBus = ctx.createGain();
  drmKickBus.gain.setValueAtTime(1.0, 0);

  // Matching Act 4 DUB breakdown kick pocket + pre-drop pull-back -> explosive 46.00s 4/4 return!
  const dubStartD = Math.max(0, dubStartRaw - DRUM_PDC);
  const dubEndD = Math.max(0, dubEndRaw - DRUM_PDC);
  const drmDubTrim = ctx.createGain();
  drmDubTrim.gain.setValueAtTime(1.0, 0);
  drmDubTrim.gain.setValueAtTime(1.0, dubStartD);
  drmDubTrim.gain.linearRampToValueAtTime(0.68, dubStartD + 0.16);
  drmDubTrim.gain.setValueAtTime(0.68, Math.max(dubStartD + 0.2, dubEndD - 1.25));
  drmDubTrim.gain.linearRampToValueAtTime(0.38, Math.max(dubStartD + 0.3, dubEndD - 0.55));
  drmDubTrim.gain.setValueAtTime(0.38, Math.max(dubStartD + 0.35, dubEndD - 0.02));
  drmDubTrim.gain.linearRampToValueAtTime(1.09, dubEndD + 0.005);

  const drmSatPre = ctx.createGain();
  drmSatPre.gain.setValueAtTime(0.54, 0);
  const drmSat = ctx.createWaveShaper();
  drmSat.curve = makeSaturationCurve(0.26);
  drmSat.oversample = '2x';
  const drmSatPost = ctx.createGain();
  drmSatPost.gain.setValueAtTime(1.78, 0);

  // Dedicated headroom-staged analog tape drum-top bus (Snare/Clap/Hats/Rim):
  // rounds snare+clap transients musically without hard-clipping masterSat and blocks ultrasonic aliasing!
  const drmTopBus = ctx.createGain();
  drmTopBus.gain.setValueAtTime(1.0, 0);
  const drmTopPre = ctx.createGain();
  drmTopPre.gain.setValueAtTime(0.28, 0);
  const drmTopSat = ctx.createWaveShaper();
  drmTopSat.curve = makeSaturationCurve(0.36);
  drmTopSat.oversample = '4x';
  const drmTopAntiAlias = ctx.createBiquadFilter();
  drmTopAntiAlias.type = 'lowpass';
  drmTopAntiAlias.frequency.setValueAtTime(13500, 0);
  drmTopAntiAlias.Q.setValueAtTime(0.707, 0);
  const drmTopPost = ctx.createGain();
  drmTopPost.gain.setValueAtTime(2.8, 0);

  // Dedicated hi-hat sub-bus scaled dynamically by drm-1:hats automation (0.62 -> 0.88 at 12.25s..13.30s!)
  const drmHatsGain = ctx.createGain();
  const initHats = getDemoParamValue('drm-1', 'hats', 0);
  drmHatsGain.gain.setValueAtTime(initHats * 1.82, 0);
  scheduleParamAutomations('drm-1', 'hats', 32, (t, v, isStart) => {
    if (isStart) drmHatsGain.gain.setValueAtTime(v * 1.82, t);
    else drmHatsGain.gain.linearRampToValueAtTime(v * 1.82, t);
  });
  drmHatsGain.connect(drmTopBus);

  const drmRetPlugRaw = DEMO_CABLES.find((c) => c.id === 'c-drm-mix')?.plugTime ?? 11.96;
  const drmRetPlug = Math.max(0, drmRetPlugRaw - DRUM_PDC);
  const ch4Gain = ctx.createGain();
  ch4Gain.gain.setValueAtTime(0, 0);
  ch4Gain.gain.setValueAtTime(0, drmRetPlug);
  ch4Gain.gain.linearRampToValueAtTime(getDemoParamValue('mix-1', 'ch4', 0) * 1.15, drmRetPlug + 0.014);

  drmKickBus.connect(drmDubTrim).connect(drmSatPre).connect(drmSat).connect(drmSatPost).connect(ch4Gain);
  drmTopBus
    .connect(drmTopPre)
    .connect(drmTopSat)
    .connect(drmTopAntiAlias)
    .connect(drmTopPost)
    .connect(ch4Gain);
  ch4Gain.connect(masterBus);

  // Crisp stereo studio chamber room ambience specifically for Snare/Clap crack (compensates ConvolverNode norm)
  const snareRoomSend = ctx.createGain();
  snareRoomSend.gain.setValueAtTime(1.9, 0);
  const snareRoomHp = ctx.createBiquadFilter();
  snareRoomHp.type = 'highpass';
  snareRoomHp.frequency.setValueAtTime(320, 0);
  const snareRoomConv = ctx.createConvolver();
  snareRoomConv.buffer = generateChamberImpulse(ctx, 1.25, 5600, 0x909c1a9);
  snareRoomSend.connect(snareRoomHp).connect(snareRoomConv).connect(ch4Gain);

  // Schedule 16th-note 120 BPM live-switching drum groove from DEMO_BEAT_DROP (18.00 s) -> 60.00 s!
  // Switches dynamically across 4/4 (18–31s) -> TECH (31–41s) -> DUB (41–46s) -> 4/4 (46–60s)
  // while reading automated drm-1:punch & drm-1:snare dynamically at every hit.
  const totalDrumSteps = Math.floor((DEMO_DURATION - DEMO_BEAT_DROP) / DEMO_SIXTEENTH);

  for (let s16 = 0; s16 < totalDrumSteps; s16++) {
    const rawT = DEMO_BEAT_DROP + s16 * DEMO_SIXTEENTH;
    if (rawT >= DEMO_DURATION - 0.04) break;
    const tHit = Math.max(0, rawT - DRUM_PDC);
    const patStep = s16 % 32;
    const activePatternIdx = getDemoDrumPatternAtTime(rawT);
    const pat = DEMO_DRUM_PATTERNS[activePatternIdx] ?? DEMO_DRUM_PATTERNS[0];
    const punchAmt = getDemoParamValue('drm-1', 'punch', rawT);
    const snareAmt = getDemoParamValue('drm-1', 'snare', rawT);

    const kickVel = pat.kick[patStep];
    if (kickVel > 0) {
      scheduleAnalogKick(ctx, drmKickBus, drmNoiseBuf, tHit, kickVel, punchAmt, DEMO_DURATION);

      // Silky -4.2 dB analog sidechain ducking on dry bass ch1 for strong kick hits -> club lock!
      if (kickVel >= 0.7) {
        const scT = Math.max(0, rawT - COMP_PDC);
        bassSidechainGain.gain.setValueAtTime(1.0, scT);
        bassSidechainGain.gain.linearRampToValueAtTime(0.615, Math.min(DEMO_DURATION, scT + 0.004));
        bassSidechainGain.gain.setValueAtTime(0.615, Math.min(DEMO_DURATION, scT + 0.020));
        bassSidechainGain.gain.linearRampToValueAtTime(1.0, Math.min(DEMO_DURATION, scT + 0.092));
      }
    }

    const snareVel = pat.snare[patStep];
    if (snareVel > 0) {
      scheduleAnalogSnareClap(ctx, drmTopBus, snareRoomSend, drmNoiseBuf, tHit, snareVel, snareAmt, DEMO_DURATION);
    }

    const hatRaw = pat.hat[patStep];
    if (hatRaw !== 0) {
      const isOpen = hatRaw < 0;
      const hatVel = Math.abs(hatRaw);
      const nextPatIdx = getDemoDrumPatternAtTime(rawT + DEMO_SIXTEENTH);
      const nextPat = DEMO_DRUM_PATTERNS[nextPatIdx] ?? DEMO_DRUM_PATTERNS[0];
      const nextRaw = nextPat.hat[(patStep + 1) % 32];
      // Real hardware hi-hat choke: open hat chokes smoothly when the following closed hat strikes!
      const chokeTime = isOpen && nextRaw > 0 ? Math.min(DEMO_DURATION, tHit + DEMO_SIXTEENTH) : null;
      const hatPan = isOpen ? 0.24 : s16 % 2 === 0 ? -0.20 : 0.18;
      scheduleAnalogHat(ctx, drmHatsGain, drmMetalBuf, tHit, hatVel, isOpen, chokeTime, hatPan, DEMO_DURATION);
    }

    const rimVel = pat.rim[patStep];
    if (rimVel > 0) {
      scheduleAnalogRim(ctx, drmTopBus, drmNoiseBuf, tHit, rimVel, DEMO_DURATION);
    }
  }

  // ---- DLY-1 (Stereo-Modulated BBD/Tape Ping-Pong Echo) ----
  const dlySendPlug = Math.max(0, DEMO_CABLES.find((c) => c.id === 'c-vcf-dly')!.plugTime - COMP_PDC);
  const dlyRetPlug = Math.max(0, DEMO_CABLES.find((c) => c.id === 'c-dly-mix')!.plugTime - COMP_PDC);

  const dlySendGate = ctx.createGain();
  dlySendGate.gain.setValueAtTime(0, 0);
  dlySendGate.gain.setValueAtTime(0, dlySendPlug);
  dlySendGate.gain.linearRampToValueAtTime(1.0, dlySendPlug + 0.012);

  // Asymmetric stereo ping-pong input weighting creates wide, hypnotic L->R->L bounces
  const dlyInL = ctx.createGain();
  const dlyInR = ctx.createGain();
  dlyInL.channelCount = 1;
  dlyInL.channelCountMode = 'explicit';
  dlyInR.channelCount = 1;
  dlyInR.channelCountMode = 'explicit';
  dlyInL.gain.setValueAtTime(1.0, 0);
  dlyInR.gain.setValueAtTime(0.14, 0);

  const dlyTimeSec = getDemoParamValue('dly-1', 'time', 0) / 1000; // 0.375 s (dotted-8th at 120 BPM)
  const delayL = ctx.createDelay(1.0);
  const delayR = ctx.createDelay(1.0);
  delayL.delayTime.setValueAtTime(dlyTimeSec, 0);
  delayR.delayTime.setValueAtTime(dlyTimeSec * 1.032, 0);

  // Internal analog tape wow & flutter modulation (stereo opposite polarity for lush width!)
  const wowOsc = ctx.createOscillator();
  wowOsc.type = 'sine';
  wowOsc.frequency.setValueAtTime(0.37, 0);
  const wowDepthL = ctx.createGain();
  const wowDepthR = ctx.createGain();
  wowDepthL.gain.setValueAtTime(0.0014, 0);
  wowDepthR.gain.setValueAtTime(-0.0014, 0);
  wowOsc.connect(wowDepthL).connect(delayL.delayTime);
  wowOsc.connect(wowDepthR).connect(delayR.delayTime);

  const flutterOsc = ctx.createOscillator();
  flutterOsc.type = 'sine';
  flutterOsc.frequency.setValueAtTime(4.3, 0);
  const flutterDepthL = ctx.createGain();
  const flutterDepthR = ctx.createGain();
  flutterDepthL.gain.setValueAtTime(0.00018, 0);
  flutterDepthR.gain.setValueAtTime(-0.00015, 0);
  flutterOsc.connect(flutterDepthL).connect(delayL.delayTime);
  flutterOsc.connect(flutterDepthR).connect(delayR.delayTime);

  // Highpass (165 Hz keeps mono bass spotless!) + warm tape tone lowpass + passive saturation in feedback
  const dlyHpL = ctx.createBiquadFilter();
  const dlyHpR = ctx.createBiquadFilter();
  dlyHpL.type = 'highpass';
  dlyHpR.type = 'highpass';
  dlyHpL.frequency.setValueAtTime(165, 0);
  dlyHpR.frequency.setValueAtTime(165, 0);

  const dlyToneL = ctx.createBiquadFilter();
  const dlyToneR = ctx.createBiquadFilter();
  dlyToneL.type = 'lowpass';
  dlyToneR.type = 'lowpass';
  const dlyToneHz = getDemoParamValue('dly-1', 'tone', 0);
  dlyToneL.frequency.setValueAtTime(dlyToneHz, 0);
  dlyToneR.frequency.setValueAtTime(dlyToneHz * 0.90, 0);
  dlyToneL.Q.setValueAtTime(0.92, 0);
  dlyToneR.Q.setValueAtTime(0.92, 0);

  const dlySatL = ctx.createWaveShaper();
  const dlySatR = ctx.createWaveShaper();
  dlySatL.curve = makeTapeFeedbackCurve(0.36);
  dlySatR.curve = makeTapeFeedbackCurve(0.36);
  dlySatL.oversample = '2x';
  dlySatR.oversample = '2x';

  const fbL = ctx.createGain();
  const fbR = ctx.createGain();
  const initFb = getDemoParamValue('dly-1', 'feedback', 0);
  fbL.gain.setValueAtTime(initFb, 0);
  fbR.gain.setValueAtTime(initFb, 0);

  scheduleParamAutomations('dly-1', 'feedback', 24, (t, v, isStart) => {
    if (isStart) {
      fbL.gain.setValueAtTime(v, t);
      fbR.gain.setValueAtTime(v, t);
    } else {
      fbL.gain.linearRampToValueAtTime(v, t);
      fbR.gain.linearRampToValueAtTime(v, t);
    }
  });

  // Ping-pong cross-feedback loop with progressive tape saturation & darkening
  vcfRumbleHp.connect(dlySendGate);
  // Subtle dub-techno snare echo tap exclusively during Act 4 DUB breakdown (41.00s..45.95s)
  const dubSnareDlyHp = ctx.createBiquadFilter();
  dubSnareDlyHp.type = 'highpass';
  dubSnareDlyHp.frequency.setValueAtTime(420, 0);
  const dubSnareDlySend = ctx.createGain();
  dubSnareDlySend.gain.setValueAtTime(0, 0);
  const dubStart = DEMO_PATTERN_CHANGES.find((c) => c.pattern === 3)?.time ?? 41.0;
  const dubEnd = DEMO_PATTERN_CHANGES.find((c) => c.time > dubStart)?.time ?? 46.0;
  dubSnareDlySend.gain.setValueAtTime(0, Math.max(0, dubStart - DRUM_PDC));
  dubSnareDlySend.gain.linearRampToValueAtTime(0.28, Math.max(0, dubStart - DRUM_PDC + 0.04));
  dubSnareDlySend.gain.setValueAtTime(0.28, Math.max(0, dubEnd - DRUM_PDC - 0.05));
  dubSnareDlySend.gain.linearRampToValueAtTime(0, Math.max(0, dubEnd - DRUM_PDC));
  snareRoomSend.connect(dubSnareDlyHp).connect(dubSnareDlySend).connect(dlySendGate);
  dlySendGate.connect(dlyInL).connect(delayL);
  dlySendGate.connect(dlyInR).connect(delayR);
  delayL.connect(dlyHpL).connect(dlyToneL).connect(dlySatL);
  delayR.connect(dlyHpR).connect(dlyToneR).connect(dlySatR);
  dlySatL.connect(fbL).connect(delayR);
  dlySatR.connect(fbR).connect(delayL);

  const dlyMerger = ctx.createChannelMerger(2);
  dlySatL.connect(dlyMerger, 0, 0);
  dlySatR.connect(dlyMerger, 0, 1);

  const ch2Gain = ctx.createGain();
  ch2Gain.gain.setValueAtTime(0, 0);
  ch2Gain.gain.setValueAtTime(0, dlyRetPlug);
  ch2Gain.gain.linearRampToValueAtTime(getDemoParamValue('mix-1', 'ch2', 0) * 1.78, dlyRetPlug + 0.015);
  dlyMerger.connect(ch2Gain).connect(masterBus);

  // ---- REV-1 (Boutique Studio Chamber Impulse Reverb) ----
  const revSendPlug = Math.max(0, DEMO_CABLES.find((c) => c.id === 'c-dly-rev')!.plugTime - COMP_PDC);
  const revRetPlug = Math.max(0, DEMO_CABLES.find((c) => c.id === 'c-rev-mix')!.plugTime - COMP_PDC);

  const revSendGate = ctx.createGain();
  revSendGate.gain.setValueAtTime(0, 0);
  revSendGate.gain.setValueAtTime(0, revSendPlug);
  revSendGate.gain.linearRampToValueAtTime(0.92, revSendPlug + 0.02);

  // Feed stereo delay + touch of dry VCF into pre-highpassed chamber for crystal-clear bloom
  dlyMerger.connect(revSendGate);
  const dryToRev = ctx.createGain();
  dryToRev.gain.setValueAtTime(0.36, 0);
  vcfRumbleHp.connect(dryToRev).connect(revSendGate);

  const revPreHp = ctx.createBiquadFilter();
  revPreHp.type = 'highpass';
  revPreHp.frequency.setValueAtTime(170, 0);
  revPreHp.Q.setValueAtTime(0.707, 0);

  const convolver = ctx.createConvolver();
  convolver.buffer = generateChamberImpulse(
    ctx,
    getDemoParamValue('rev-1', 'size', 0),
    getDemoParamValue('rev-1', 'damp', 0),
    0x51a7c4e1
  );

  const ch3Gain = ctx.createGain();
  ch3Gain.gain.setValueAtTime(0, 0);
  ch3Gain.gain.setValueAtTime(0, revRetPlug);
  ch3Gain.gain.linearRampToValueAtTime(getDemoParamValue('mix-1', 'ch3', 0) * 2.15, revRetPlug + 0.02);
  revSendGate.connect(revPreHp).connect(convolver).connect(ch3Gain).connect(masterBus);

  // Start all deterministic sources at t = 0
  oscMain.start(0);
  oscUnisonL.start(0);
  oscUnisonR.start(0);
  driftLfo.start(0);
  oscSubSine.start(0);
  oscSubTri.start(0);
  oscSubSq.start(0);
  oscFundSine.start(0);
  oscFundTri.start(0);
  oscPunch.start(0);
  oscPresence.start(0);
  oscFmMod.start(0);
  envCvSource.start(0);
  lfoOsc.start(0);
  wowOsc.start(0);
  flutterOsc.start(0);

  const rendered = await ctx.startRendering();

  // Compute exact RMS over active musical window (12.0s..59.0s) and scale cleanly so
  // integrated loudness lands right near -16.0 LUFS with punchy studio headroom (-2.5 dBTP)
  const rawL = rendered.getChannelData(0);
  const rawR = rendered.getChannelData(1);
  let sumSq = 0;
  let peak = 0;
  const activeStart = Math.floor(DEMO_SEQ_START * DEMO_SAMPLE_RATE);
  const activeEnd = Math.floor((DEMO_DURATION - 1.0) * DEMO_SAMPLE_RATE);
  for (let i = 0; i < rawL.length; i++) {
    const al = Math.abs(rawL[i]);
    const ar = Math.abs(rawR[i]);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
    if (i >= activeStart && i < activeEnd) {
      sumSq += 0.5 * (rawL[i] * rawL[i] + rawR[i] * rawR[i]);
    }
  }
  const activeRms = Math.sqrt(sumSq / Math.max(1, activeEnd - activeStart));
  // Heavy bass + cracking 909/808 drum kit -> ~0.172 RMS lands Raw WAV EBU R128 right around -16.0 LUFS!
  const targetRms = 0.172;
  let gainApplied = activeRms > 1e-5 ? targetRms / activeRms : 1.0;
  // Cap true peak cleanly below -1.75 dBFS (0.818) so beat transients snap hard with zero clipping
  if (peak * gainApplied > 0.818) {
    gainApplied = 0.818 / peak;
  }

  const left = new Float32Array(rawL.length);
  const right = new Float32Array(rawR.length);
  const mono = new Float32Array(rawL.length);
  for (let i = 0; i < rawL.length; i++) {
    const l = clamp(rawL[i] * gainApplied, -0.95, 0.95);
    const r = clamp(rawR[i] * gainApplied, -0.95, 0.95);
    left[i] = l;
    right[i] = r;
    mono[i] = 0.5 * (l + r);
    rawL[i] = l;
    rawR[i] = r;
  }

  return {
    buffer: rendered,
    sampleRate: DEMO_SAMPLE_RATE,
    duration: DEMO_DURATION,
    mono,
    left,
    right,
    gainApplied,
  };
}

/**
 * Computes exact, zero-drift TelemetryFrame at timestamp t directly from the rendered
 * OfflineAudioContext PCM buffer + exact deterministic CV/gate equations from timeline.ts.
 */
export function sampleOfflineTelemetry(
  audio: OfflineDemoResult,
  t: number
): TelemetryFrame {
  const sr = audio.sampleRate;
  const centerIdx = clamp(Math.floor(t * sr), 0, audio.mono.length - 1);

  // 1. Oscilloscope (256 points, hysteresis rising zero-crossing triggered for rock-solid trace!)
  const scopeLen = 256;
  const scope = new Float32Array(scopeLen);
  const searchWindow = 960;
  let startIdx = Math.max(0, centerIdx - scopeLen);
  const searchStart = Math.max(1, centerIdx - searchWindow);
  const searchEnd = Math.min(audio.mono.length - scopeLen - 1, centerIdx);

  let localPeak = 0;
  for (let i = searchStart; i < searchEnd; i++) {
    const a = Math.abs(audio.mono[i]);
    if (a > localPeak) localPeak = a;
  }
  const hystThresh = Math.max(0.008, localPeak * 0.14);

  let armed = false;
  let triggered = false;
  for (let i = searchStart; i < searchEnd; i++) {
    const prev = audio.mono[i - 1];
    const cur = audio.mono[i];
    if (prev <= -hystThresh) armed = true;
    if (armed && prev <= 0 && cur > 0) {
      startIdx = i;
      triggered = true;
      break;
    }
  }
  if (!triggered) {
    for (let i = searchStart; i < searchEnd; i++) {
      if (audio.mono[i - 1] <= 0 && audio.mono[i] > 0) {
        startIdx = i;
        break;
      }
    }
  }
  for (let i = 0; i < scopeLen; i++) {
    const idx = clamp(startIdx + i, 0, audio.mono.length - 1);
    scope[i] = clamp(audio.mono[idx] * 1.65, -1, 1);
  }

  // 2. Spectrum (48 crisp log bands from 2048-sample FFT window centered near t)
  const fftSlice = new Float32Array(2048);
  const fftStart = Math.max(0, centerIdx - 1024);
  for (let i = 0; i < 2048; i++) {
    const idx = fftStart + i;
    fftSlice[i] = idx < audio.mono.length ? audio.mono[idx] : 0;
  }
  const spectrum = new Float32Array(SPECTRUM_BANDS);
  computeLogSpectrum(fftSlice, sr, spectrum);

  // 3. Stereo output RMS & Peak meters over 32ms window
  const meterWin = Math.floor(sr * 0.032);
  let sqL = 0;
  let sqR = 0;
  let pkL = 0;
  let pkR = 0;
  const mStart = Math.max(0, centerIdx - meterWin);
  for (let i = mStart; i <= centerIdx; i++) {
    const l = audio.left[i];
    const r = audio.right[i];
    sqL += l * l;
    sqR += r * r;
    if (Math.abs(l) > pkL) pkL = Math.abs(l);
    if (Math.abs(r) > pkR) pkR = Math.abs(r);
  }
  const cnt = Math.max(1, centerIdx - mStart + 1);
  const rmsL = Math.sqrt(sqL / cnt);
  const rmsR = Math.sqrt(sqR / cnt);
  const levelL = clamp(rmsL * 3.1, 0, 1);
  const levelR = clamp(rmsR * 3.1, 0, 1);
  const peakL = clamp(pkL * 1.45, 0, 1);
  const peakR = clamp(pkR * 1.45, 0, 1);

  // 4. Exact sequencer step, ADSR envelope, and LFO phase at time t
  let seqStep = -1;
  let gateHigh = 0;
  let envVal = 0;
  if (t >= DEMO_SEQ_START) {
    const elapsed = t - DEMO_SEQ_START;
    const stepNum = Math.floor(elapsed / DEMO_STEP_DURATION);
    seqStep = stepNum % 8;
    const stepPhase = elapsed - stepNum * DEMO_STEP_DURATION;
    const gateDur = DEMO_STEP_DURATION * getDemoParamValue('seq-1', 'gateLen', t);
    const active = DEMO_SEQ_GATES[seqStep] > 0;
    gateHigh = active && stepPhase < gateDur ? 1 : 0;

    if (active) {
      const a = getDemoParamValue('env-1', 'attack', t);
      const d = getDemoParamValue('env-1', 'decay', t);
      const s = getDemoParamValue('env-1', 'sustain', t);
      const r = getDemoParamValue('env-1', 'release', t);
      const accent = seqStep === 0 ? 1.0 : seqStep === 2 ? 0.94 : seqStep === 4 ? 0.86 : 0.76;
      envVal = clamp(evalAdsrEnvelope(stepPhase, gateDur, a, d, s, r, accent, 0.0001), 0, 1);
    }
  }

  // Integrate LFO phase accurately up to t (360-step midpoint quadrature across full 60s arc)
  let lfoPhase = 0;
  const steps = 360;
  const dt = t / steps;
  for (let i = 0; i < steps; i++) {
    const ti = (i + 0.5) * dt;
    lfoPhase += getDemoParamValue('lfo-1', 'rate', ti) * dt * Math.PI * 2;
  }
  const lfoRaw = Math.sin(lfoPhase);
  const lfoDepthNow = getDemoParamValue('lfo-1', 'depth', t);
  const lfoGlow = (lfoRaw * 0.5 + 0.5) * lfoDepthNow;
  const lfoInvGlow = (-lfoRaw * 0.5 + 0.5) * lfoDepthNow;

  // 5. Exact deterministic DRM-1 drum hit LED envelopes (BD / SD / HH) following live 4/4->TECH->DUB->4/4 switches
  let drumKick = 0;
  let drumSnare = 0;
  let drumHat = 0;
  const drmClocked = t >= (DEMO_CABLES.find((c) => c.id === 'c-seq-drm')?.plugTime ?? 16.95);
  const drmPatchedOut = t >= (DEMO_CABLES.find((c) => c.id === 'c-drm-mix')?.plugTime ?? 17.94);
  if (t >= DEMO_BEAT_DROP && drmClocked) {
    const fadeStartT = DEMO_DURATION - 1.0;
    const fadeScale =
      t > fadeStartT ? Math.pow(Math.cos(((t - fadeStartT) / 1.0) * (Math.PI / 2)), 2) : 1;
    const elapsedBeat = t - DEMO_BEAT_DROP;
    const curStep16 = Math.floor(elapsedBeat / DEMO_SIXTEENTH);
    const hatsAmt = getDemoParamValue('drm-1', 'hats', t);
    // Look back up to 6 sixteenth-notes (0.75 s) using exact pattern active at each hit timestamp
    for (let back = 0; back <= 6; back++) {
      const s = curStep16 - back;
      if (s < 0) break;
      const hitT = DEMO_BEAT_DROP + s * DEMO_SIXTEENTH;
      const dtHit = elapsedBeat - s * DEMO_SIXTEENTH;
      const p = s % 32;
      const pat = DEMO_DRUM_PATTERNS[getDemoDrumPatternAtTime(hitT)] ?? DEMO_DRUM_PATTERNS[0];
      const kv = pat.kick[p];
      if (kv > 0) {
        drumKick = Math.max(drumKick, kv * Math.exp(-dtHit / 0.115));
      }
      const sv = pat.snare[p];
      if (sv > 0) {
        drumSnare = Math.max(drumSnare, sv * Math.exp(-dtHit / 0.095));
      }
      const hv = pat.hat[p];
      if (hv !== 0) {
        const isOpen = hv < 0;
        const tau = isOpen ? 0.11 : 0.048;
        drumHat = Math.max(drumHat, Math.abs(hv) * (0.55 + hatsAmt * 0.55) * Math.exp(-dtHit / tau));
      }
    }
    drumKick = clamp(drumKick * fadeScale, 0, 1);
    drumSnare = clamp(drumSnare * fadeScale, 0, 1);
    drumHat = clamp(drumHat * fadeScale, 0, 1);
  }

  // 6. Jack glow levels matching live signal path state at time t
  const jackLevels: Record<string, number> = {};
  const isPlugged = (id: string) => {
    const c = DEMO_CABLES.find((x) => x.id === id);
    return c ? t >= c.plugTime : false;
  };
  const running = t >= DEMO_SEQ_START;
  const audioGlow = clamp((levelL + levelR) * 0.68, 0, 1);
  const liveSeqNotes = getDemoSeqNotesAtTime(t);

  jackLevels['seq-1:clk'] = running ? (gateHigh ? 0.95 : 0.12) : 0.05;
  jackLevels['seq-1:gate'] = running ? (gateHigh ? 1.0 : 0.08) : 0.04;
  jackLevels['seq-1:pitch'] = running ? 0.35 + ((liveSeqNotes[Math.max(0, seqStep)] + 6) / 24) * 0.6 : 0.08;

  jackLevels['lfo-1:out'] = clamp(0.15 + lfoGlow * 0.85, 0, 1);
  jackLevels['lfo-1:inv'] = clamp(0.15 + lfoInvGlow * 0.85, 0, 1);

  const fmAmtNow = getDemoParamValue('vco-1', 'fmAmt', t);
  jackLevels['vco-1:voct'] = isPlugged('c-pitch') ? jackLevels['seq-1:pitch'] : 0;
  jackLevels['vco-1:fm'] = isPlugged('c-lfo-fm')
    ? clamp(jackLevels['lfo-1:inv'] * (0.45 + fmAmtNow * 1.45), 0, 1)
    : 0;
  jackLevels['vco-1:out'] = running ? clamp(0.28 + envVal * 0.72, 0, 1) : 0.18;
  jackLevels['vco-1:subOut'] = running ? clamp(0.25 + envVal * 0.65, 0, 1) : 0.14;

  jackLevels['env-1:gate'] = isPlugged('c-gate') ? jackLevels['seq-1:gate'] : 0;
  jackLevels['env-1:out'] = clamp(envVal, 0, 1);

  jackLevels['vcf-1:in'] = isPlugged('c-vco-vcf') ? jackLevels['vco-1:out'] : 0;
  jackLevels['vcf-1:cv'] = clamp(
    (isPlugged('c-env-vcf') ? envVal * 0.75 : 0) + (isPlugged('c-lfo-vcf') ? lfoGlow * 0.75 : 0),
    0,
    1
  );
  jackLevels['vcf-1:out'] = running ? clamp(audioGlow * 1.15, 0, 1) : 0;

  jackLevels['drm-1:clk'] = drmClocked && running ? jackLevels['seq-1:clk'] : 0;
  jackLevels['drm-1:out'] =
    drmClocked && t >= DEMO_BEAT_DROP
      ? clamp(Math.max(drumKick, drumSnare * 0.96, drumHat * 0.75), 0.12, 1)
      : 0;

  const dlyActive = isPlugged('c-vcf-dly') && running;
  jackLevels['dly-1:in'] = dlyActive ? jackLevels['vcf-1:out'] : 0;
  jackLevels['dly-1:out'] = dlyActive ? clamp(audioGlow * 0.95, 0, 1) : 0;

  const revActive = isPlugged('c-dly-rev') && running;
  jackLevels['rev-1:in'] = revActive ? jackLevels['dly-1:out'] : 0;
  jackLevels['rev-1:out'] = revActive ? clamp(audioGlow * 0.85, 0, 1) : 0;

  jackLevels['mix-1:ch1'] = isPlugged('c-vcf-mix') ? jackLevels['vcf-1:out'] : 0;
  jackLevels['mix-1:ch2'] = isPlugged('c-dly-mix') ? jackLevels['dly-1:out'] : 0;
  jackLevels['mix-1:ch3'] = isPlugged('c-rev-mix') ? jackLevels['rev-1:out'] : 0;
  jackLevels['mix-1:ch4'] = drmPatchedOut ? jackLevels['drm-1:out'] : 0;
  jackLevels['mix-1:out'] = running ? clamp(audioGlow * 1.1, 0, 1) : 0;

  jackLevels['out-1:inL'] = isPlugged('c-mix-out') ? jackLevels['mix-1:out'] : 0;

  return {
    scope,
    spectrum,
    levelL,
    levelR,
    peakL,
    peakR,
    seqStep,
    jackLevels,
    envValues: { 'env-1': envVal },
    lfoValues: { 'lfo-1': lfoRaw },
    drumHits: { kick: drumKick, snare: drumSnare, hat: drumHat },
  };
}

/**
 * Encodes a stereo Float32 AudioBuffer into an uncompressed 24-bit PCM WAV Uint8Array.
 */
export function encodeStereoWav24(buffer: AudioBuffer): Uint8Array {
  const numChannels = 2;
  const sampleRate = buffer.sampleRate;
  const numSamples = buffer.length;
  const bytesPerSample = 3; // 24-bit PCM
  const dataBytes = numSamples * numChannels * bytesPerSample;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, bytesPerSample * 8, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.getChannelData(Math.min(1, buffer.numberOfChannels - 1));
  let ptr = 44;
  for (let i = 0; i < numSamples; i++) {
    for (let c = 0; c < 2; c++) {
      const sample = clamp(c === 0 ? ch0[i] : ch1[i], -1, 1);
      const val = Math.round(sample * 8388607);
      out[ptr++] = val & 0xff;
      out[ptr++] = (val >> 8) & 0xff;
      out[ptr++] = (val >> 16) & 0xff;
    }
  }
  return out;
}
